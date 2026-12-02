import { DateTime } from 'luxon';
import { pool } from '../../../interfaces/db/db_context.js';
import { driver } from '../../../interfaces/db/neo4j_context.js';

// Each metric counts edge transitions in iot.feeder_readings per (device, day): frame_info
// and feeder_status are both sampled on every reading while the condition persists, so all
// three metrics use LAG() to count only the reading where the value *becomes* that value
// (previous reading wasn't already it) -- matching api/feeder-metrics.js getFrameEvents.
// frame_info 9/10 packets are excluded from the scan entirely so they don't act as a
// "previous" value for LAG() edge detection.
export const TRACKED_METRICS = [
    { key: 'restarted', label: 'Feeder Restarted' },
    { key: 'motorTest', label: 'Motor Test' },
    { key: 'offLocal', label: 'OFF (Local)' },
];

// Sector -> Pond -> FeederLocation -> Feeder hierarchy, scoped to one farm, flattened to deviceIds.
export async function fetchFarmDeviceIds(farmId) {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)-[:POND_CONTAINS]->(:FeederLocation)-[:HAS]->(f:Feeder)
            RETURN DISTINCT f.deviceId AS deviceId
            UNION
            MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(:FeederLocation)-[:HAS]->(f:Feeder)
            RETURN DISTINCT f.deviceId AS deviceId
        `, { farmId });
        return result.records.map(r => r.get('deviceId')).filter(Boolean);
    } finally {
        await session.close();
    }
}

// Resolves deviceId -> feeder/pond/farm names via OPTIONAL MATCH at every hop, so devices
// with an incomplete hierarchy (orphaned FeederLocation, no Zone/Pond/Farm link, or no
// Feeder node at all -- common for retired/swapped hardware) still return whatever is known
// instead of being dropped entirely.
export async function fetchFeederInfo(deviceIds) {
    if (deviceIds.length === 0) return new Map();
    const session = driver.session();
    try {
        const result = await session.run(`
            UNWIND $deviceIds AS deviceId
            OPTIONAL MATCH (f:Feeder {deviceId: deviceId})
            OPTIONAL MATCH (f)<-[:HAS]-(fl:FeederLocation)
            OPTIONAL MATCH (fl)<-[:POND_CONTAINS]-(pondDirect:Pond)
            OPTIONAL MATCH (fl)<-[:ZONE_CONTAINS]-(:Zone)<-[:POND_CONTAINS]-(pondViaZone:Pond)
            WITH deviceId, f, fl, coalesce(pondDirect, pondViaZone) AS pond
            OPTIONAL MATCH (pond)<-[:SECTOR_CONTAINS]-(sector:Sector)<-[:FARM_CONTAINS]-(farm:Farm)
            RETURN deviceId,
                   f.name AS feederName,
                   fl.name AS locationName,
                   pond.name AS pondName,
                   sector.name AS sectorName,
                   farm.name AS farmName
        `, { deviceIds });
        const map = new Map();
        for (const record of result.records) {
            map.set(record.get('deviceId'), {
                feederName: record.get('feederName') || '',
                locationName: record.get('locationName') || '',
                pondName: record.get('pondName') || '',
                sectorName: record.get('sectorName') || '',
                farmName: record.get('farmName') || '',
            });
        }
        return map;
    } finally {
        await session.close();
    }
}

export async function fetchFrameEventCounts({ startUtc, endUtc, timezone, deviceIds }) {
    const params = [startUtc, endUtc, timezone];
    let deviceFilter = '';
    if (deviceIds) {
        deviceFilter = 'AND device_id = ANY($4::varchar[])';
        params.push(deviceIds);
    }

    const { rows } = await pool.query(`
        WITH ordered AS (
            SELECT
                device_id,
                epoch_date,
                frame_info,
                feeder_status,
                LAG(frame_info) OVER (PARTITION BY device_id ORDER BY epoch) AS prev_frame_info,
                LAG(feeder_status) OVER (PARTITION BY device_id ORDER BY epoch) AS prev_status
            FROM iot.feeder_readings
            WHERE epoch_date >= $1 AND epoch_date < $2
              AND frame_info NOT IN (9, 10)
              ${deviceFilter}
        )
        SELECT
            to_char(epoch_date AT TIME ZONE $3, 'YYYY-MM-DD') AS day,
            device_id AS "deviceId",
            count(*) FILTER (WHERE frame_info = 0 AND prev_frame_info IS DISTINCT FROM 0) AS restarted,
            count(*) FILTER (WHERE frame_info = 7 AND prev_frame_info IS DISTINCT FROM 7) AS "motorTest",
            count(*) FILTER (WHERE feeder_status = 0 AND prev_status IS DISTINCT FROM 0) AS "offLocal"
        FROM ordered
        GROUP BY 1, 2
        HAVING count(*) FILTER (WHERE frame_info = 0 AND prev_frame_info IS DISTINCT FROM 0) > 0
            OR count(*) FILTER (WHERE frame_info = 7 AND prev_frame_info IS DISTINCT FROM 7) > 0
            OR count(*) FILTER (WHERE feeder_status = 0 AND prev_status IS DISTINCT FROM 0) > 0
        ORDER BY 1, 2
    `, params);
    return rows;
}

export function groupByDayAndDevice(rows) {
    const byDay = new Map();
    for (const row of rows) {
        const dayKey = row.day;
        if (!byDay.has(dayKey)) byDay.set(dayKey, new Map());
        byDay.get(dayKey).set(row.deviceId, {
            restarted: Number(row.restarted),
            motorTest: Number(row.motorTest),
            offLocal: Number(row.offLocal),
        });
    }
    return byDay;
}

export function buildAllDates(startUtc, endUtc, timezone) {
    const dates = [];
    let cursor = DateTime.fromJSDate(startUtc).setZone(timezone).startOf('day');
    const end = DateTime.fromJSDate(endUtc).setZone(timezone).startOf('day');
    while (cursor < end) {
        dates.push(cursor.toFormat('yyyy-LL-dd'));
        cursor = cursor.plus({ days: 1 });
    }
    return dates;
}

// Builds the day-by-day, device-by-device frame-info/status event counts for [startUtc, endUtc)
// in the given timezone, optionally scoped to one farm. JSON-friendly (no Maps), shared by the
// Excel report script and the /frame-events-summary API route.
export async function fetchFeederFrameEventsReportData({ farmId, startUtc, endUtc, timezone }) {
    let deviceIds = null;
    if (farmId) {
        deviceIds = await fetchFarmDeviceIds(farmId);
    }

    const rows = await fetchFrameEventCounts({ startUtc, endUtc, timezone, deviceIds });
    const byDay = groupByDayAndDevice(rows);
    const dates = buildAllDates(startUtc, endUtc, timezone);

    const allDeviceIds = [...new Set(rows.map(r => r.deviceId))];
    const feederInfoByDevice = await fetchFeederInfo(allDeviceIds);

    const summary = dates.map(date => {
        const devices = byDay.get(date) || new Map();
        const metrics = {};
        for (const m of TRACKED_METRICS) {
            let feeders = 0, total = 0;
            for (const counts of devices.values()) {
                if (counts[m.key] > 0) {
                    feeders++;
                    total += counts[m.key];
                }
            }
            metrics[m.key] = { feeders, total };
        }
        return { date, metrics };
    });

    const days = [...byDay.keys()].sort().map(date => {
        const devices = byDay.get(date);
        const feeders = [...devices.entries()]
            .map(([deviceId, counts]) => ({
                deviceId,
                ...(feederInfoByDevice.get(deviceId) || { feederName: '', locationName: '', pondName: '', sectorName: '', farmName: '' }),
                ...counts,
            }))
            .sort((a, b) => (a.locationName || a.deviceId).localeCompare(b.locationName || b.deviceId));
        return { date, feeders };
    });

    return {
        farmId: farmId || null,
        timezone,
        range: { startUtc, endUtc },
        dates,
        deviceCount: allDeviceIds.length,
        summary,
        days,
    };
}
