import { pool } from '../../../interfaces/db/db_context.js';
import { driver } from '../../../interfaces/db/neo4j_context.js';
import { logger } from '../../../interfaces/logger.js';

// Sector -> Pond -> (Zone ->) FeederLocation -> Feeder hierarchy, scoped to one farm.
const HIERARCHY_QUERY = `
    MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
    WHERE fl.status IS NULL OR fl.status <> 'Inactive'
    RETURN sec.id AS sectorId, sec.name AS sectorName, p.id AS pondId, p.name AS pondName,
           fl.id AS feederLocationId, fl.name AS feederLocationName, f.deviceId AS deviceId
    UNION ALL
    MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
    WHERE fl.status IS NULL OR fl.status <> 'Inactive'
    RETURN sec.id AS sectorId, sec.name AS sectorName, p.id AS pondId, p.name AS pondName,
           fl.id AS feederLocationId, fl.name AS feederLocationName, f.deviceId AS deviceId
`;

async function fetchFeederHierarchy(farmId) {
    const session = driver.session();
    try {
        const result = await session.run(HIERARCHY_QUERY, { farmId });
        return result.records.map(r => ({
            sectorId: r.get('sectorId'),
            sectorName: r.get('sectorName'),
            pondId: r.get('pondId'),
            pondName: r.get('pondName'),
            feederLocationId: r.get('feederLocationId'),
            feederLocationName: r.get('feederLocationName'),
            deviceId: r.get('deviceId'),
        })).filter(f => f.feederLocationId && f.deviceId);
    } finally {
        await session.close();
    }
}

async function fetchOfflineSessions(feederLocationIds, startUtc, endUtc) {
    if (feederLocationIds.length === 0) return [];
    const { rows } = await pool.query(`
        SELECT
            feeder_location_id AS "feederLocationId",
            went_offline_epoch          AS "wentOfflineEpoch",
            went_offline_at              AS "wentOfflineAt",
            came_online_epoch           AS "cameOnlineEpoch",
            came_online_at               AS "cameOnlineAt",
            duration_seconds::float8    AS "durationSeconds"
        FROM iot.feeder_sessions
        WHERE feeder_location_id = ANY($1::varchar[])
          AND is_ongoing = false
          AND went_offline_at < $3
          AND came_online_at > $2
        ORDER BY feeder_location_id, went_offline_at
    `, [feederLocationIds, startUtc, endUtc]);
    return rows;
}

async function fetchDeviceReboots(deviceIds, startUtc, endUtc) {
    if (deviceIds.length === 0) return [];
    const { rows } = await pool.query(`
        SELECT device_id AS "deviceId", sub_category AS "subCategory", alarm_occurred_at AS "occurredAt"
        FROM iom.monitoring_alarms
        WHERE device_id = ANY($1::varchar[])
          AND category = 'Device Reboot'
          AND alarm_occurred_at >= $2 AND alarm_occurred_at < $3
        ORDER BY device_id, alarm_occurred_at
    `, [deviceIds, startUtc, endUtc]);
    return rows;
}

async function fetchControllerReboots(deviceIds, startUtc, endUtc) {
    if (deviceIds.length === 0) return [];
    const { rows } = await pool.query(`
        SELECT device_id AS "deviceId", sub_category AS "subCategory", alarm_occurred_at AS "occurredAt"
        FROM iom.monitoring_alarms
        WHERE device_id = ANY($1::varchar[])
          AND sub_category = 'Controller Restart'
          AND alarm_occurred_at >= $2 AND alarm_occurred_at < $3
        ORDER BY device_id, alarm_occurred_at
    `, [deviceIds, startUtc, endUtc]);
    return rows;
}

async function fetchSocketDisconnects(deviceIds, startUtc, endUtc) {
    if (deviceIds.length === 0) return [];
    const { rows } = await pool.query(`
        SELECT device_id AS "deviceId", fault_occurred_at AS "occurredAt"
        FROM bo.monitoring_alerts
        WHERE device_id = ANY($1::varchar[])
          AND sub_category = 'Socket Disconnected'
          AND fault_occurred_at >= $2 AND fault_occurred_at < $3
        ORDER BY device_id, fault_occurred_at
    `, [deviceIds, startUtc, endUtc]);
    return rows;
}

// Builds the Sector -> Pond -> Feeder tree with each feeder's offline sessions,
// reboots and socket disconnects for the given [startUtc, endUtc) range.
export async function fetchOmarsaFeederReportData({ farmId, startUtc, endUtc }) {
    if (!farmId) {
        throw new Error('OMARSA_FARM_ID env var is not set (or --farm-id not provided)');
    }

    logger.info(`Fetching feeder hierarchy for Omarsa farm ${farmId} from Neo4j...`);
    const hierarchy = await fetchFeederHierarchy(farmId);
    if (hierarchy.length === 0) {
        throw new Error(`No feeders found in Neo4j for farm ${farmId}`);
    }
    logger.info(`Found ${hierarchy.length} feeders across ${new Set(hierarchy.map(h => h.sectorId)).size} sectors`);

    const feederLocationIds = [...new Set(hierarchy.map(h => h.feederLocationId))];
    const deviceIds = [...new Set(hierarchy.map(h => h.deviceId))];

    const [offlineSessions, deviceReboots, controllerReboots, socketDisconnects] = await Promise.all([
        fetchOfflineSessions(feederLocationIds, startUtc, endUtc),
        fetchDeviceReboots(deviceIds, startUtc, endUtc),
        fetchControllerReboots(deviceIds, startUtc, endUtc),
        fetchSocketDisconnects(deviceIds, startUtc, endUtc),
    ]);

    const sessionsByLocation = groupBy(offlineSessions, r => r.feederLocationId);
    const deviceRebootsByDevice = groupBy(deviceReboots, r => r.deviceId);
    const controllerRebootsByDevice = groupBy(controllerReboots, r => r.deviceId);
    const socketDisconnectsByDevice = groupBy(socketDisconnects, r => r.deviceId);

    const sectorsMap = new Map();
    for (const f of hierarchy) {
        if (!sectorsMap.has(f.sectorId)) {
            sectorsMap.set(f.sectorId, { sectorId: f.sectorId, sectorName: f.sectorName || f.sectorId, ponds: new Map() });
        }
        const sector = sectorsMap.get(f.sectorId);
        if (!sector.ponds.has(f.pondId)) {
            sector.ponds.set(f.pondId, { pondId: f.pondId, pondName: f.pondName || f.pondId, feeders: [] });
        }
        sector.ponds.get(f.pondId).feeders.push({
            feederLocationId: f.feederLocationId,
            feederLocationName: f.feederLocationName || f.feederLocationId,
            deviceId: f.deviceId,
            offlineSessions: sessionsByLocation.get(f.feederLocationId) || [],
            deviceReboots: deviceRebootsByDevice.get(f.deviceId) || [],
            controllerReboots: controllerRebootsByDevice.get(f.deviceId) || [],
            socketDisconnects: socketDisconnectsByDevice.get(f.deviceId) || [],
        });
    }

    const sectors = [...sectorsMap.values()]
        .map(sector => ({
            sectorId: sector.sectorId,
            sectorName: sector.sectorName,
            ponds: [...sector.ponds.values()].sort((a, b) => a.pondName.localeCompare(b.pondName)),
        }))
        .sort((a, b) => a.sectorName.localeCompare(b.sectorName));

    return {
        farmId,
        range: { startUtc, endUtc },
        sectors,
        counts: {
            sectors: sectors.length,
            ponds: hierarchy.reduce((set, f) => set.add(f.pondId), new Set()).size,
            feeders: feederLocationIds.length,
            offlineSessions: offlineSessions.length,
            deviceReboots: deviceReboots.length,
            controllerReboots: controllerReboots.length,
            socketDisconnects: socketDisconnects.length,
        },
    };
}

function groupBy(rows, keyFn) {
    const map = new Map();
    for (const row of rows) {
        const key = keyFn(row);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(row);
    }
    return map;
}
