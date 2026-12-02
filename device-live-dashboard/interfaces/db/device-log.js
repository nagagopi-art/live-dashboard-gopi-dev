import { logger } from '../logger.js';
import { driver } from './neo4j_context.js';

export const getDeviceTypeByIdFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const knownLabels = Object.keys(DEVICE_TYPE_MAP);
        const result = await session.run(
            `MATCH (d) WHERE d.deviceId = $deviceId
             WITH d, [label IN labels(d) WHERE label IN $knownLabels] AS matched
             WHERE size(matched) > 0
             RETURN matched[0] AS deviceType LIMIT 1`,
            { deviceId, knownLabels }
        );
        return result.records[0]?.get('deviceType') || null;
    } catch (error) {
        logger.error(error.message);
        return null;
    } finally {
        await session.close();
    }
};

// Add new device types here to support them in hierarchy queries
const DEVICE_TYPE_MAP = {
    Feeder: { deviceLabel: 'Feeder', locationLabel: 'FeederLocation' },
    Hydrophone: { deviceLabel: 'Hydrophone', locationLabel: 'HydrophoneLocation' },
    Starter: { deviceLabel: 'Starter', locationLabel: 'StarterLocation' },
    // DASLocation sits directly under its Pond, so the standard (non-starter) path applies
    DAS: { deviceLabel: 'DAS', locationLabel: 'DASLocation' },
    // CarrierLocation sits directly under its Pond, so the standard (non-starter) path applies
    Carrier: { deviceLabel: 'Carrier', locationLabel: 'CarrierLocation' },
    // WaterPump: { deviceLabel: 'WaterPump', locationLabel: 'WaterPumpLocation' },
    // WaterLevelMon: { deviceLabel: 'WaterLevelMon', locationLabel: 'WaterLevelMonLocation' },
    // WaterFlow: { deviceLabel: 'WaterFlow', locationLabel: 'WaterFlowLocation' },
    // Powermon: { deviceLabel: 'Powermon', locationLabel: 'PowermonLocation' },
    // DO: { deviceLabel: 'DO', locationLabel: 'DoLocation' },
    // AquaBot: { deviceLabel: 'AquaBot', locationLabel: 'AquaBotLocation' },
};

const buildDeviceHierarchyQuery = (deviceType, { deviceId = null, nodeType = null, nodeId = null } = {}) => {
    const deviceConfig = DEVICE_TYPE_MAP[deviceType];
    if (!deviceConfig) {
        logger.error(`Unsupported deviceType: ${deviceType}. Supported: ${Object.keys(DEVICE_TYPE_MAP).join(', ')}`);
        return null;
    }

    const { deviceLabel, locationLabel } = deviceConfig;

    const directReturnClause = `return d.deviceId as deviceId, coalesce(loc.name, "") as deviceName, "${deviceType}" as deviceType, loc.id as locationId, p.id as pondId, p.name as pondName, null as zoneId, null as zoneName, frm.id as farmId, frm.name as farmName`;

    const zoneReturnClause = `return d.deviceId as deviceId, coalesce(loc.name, "") as deviceName, "${deviceType}" as deviceType, loc.id as locationId, p.id as pondId, p.name as pondName, coalesce(z.id, null) as zoneId, coalesce(z.name, null) as zoneName, frm.id as farmId, frm.name as farmName`;

    // Starter has a special topology: the StarterLocation does not sit directly under a Pond.
    const isStarter = deviceType === 'Starter';
    const directPath = isStarter
        ? `MATCH(d:${deviceLabel})<-[:HAS]-(loc:${locationLabel})-[:OPERATES]->(:AeratorLocation)<-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)`
        : `MATCH(d:${deviceLabel})<-[:HAS]-(loc:${locationLabel})<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)`;

    const zonePath = isStarter
        ? `MATCH(d:${deviceLabel})<-[:HAS]-(loc:${locationLabel})-[:OPERATES]->(:AeratorLocation)<-[:AERATORS_CONTAINS]-(:Aerators)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)`
        : `MATCH(d:${deviceLabel})<-[:HAS]-(loc:${locationLabel})<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)`;

    // If deviceId is provided, search by deviceId directly
    if (deviceId) {
        const whereClause = `WHERE d.deviceId = "${deviceId}"`;
        return `${directPath}\n${whereClause}\n${directReturnClause}\nUNION ALL\n${zonePath}\n${whereClause}\n${zoneReturnClause}`;
    }

    // Otherwise, search by nodeType and nodeId
    if (!nodeType || !nodeId) {
        logger.error('Either deviceId or both nodeType and nodeId must be provided');
        return null;
    }

    const filterMap = {
        Farm: { direct: `WHERE frm.id = "${nodeId}"`, zone: `WHERE frm.id = "${nodeId}"` },
        Pond: { direct: `WHERE p.id = "${nodeId}"`, zone: `WHERE p.id = "${nodeId}"` },
        Zone: { direct: null, zone: `WHERE z.id = "${nodeId}"` },
        [locationLabel]: { direct: `WHERE loc.id = "${nodeId}"`, zone: `WHERE loc.id = "${nodeId}"` },
    };

    const filter = filterMap[nodeType];
    if (!filter) {
        logger.error(`Invalid nodeType: ${nodeType}`);
        return null;
    }

    const queries = [];
    if (filter.direct) {
        queries.push(`${directPath}\n${filter.direct}\n${directReturnClause}`);
    }
    if (filter.zone) {
        queries.push(`${zonePath}\n${filter.zone}\n${zoneReturnClause}`);
    }

    return queries.join('\nUNION ALL\n');
};

export const getDeviceHierarchyFromDB = async (deviceType, { deviceId = null, nodeId = null, nodeType = null } = {}) => {
    const session = driver.session();
    try {
        const query = buildDeviceHierarchyQuery(deviceType, { deviceId, nodeType, nodeId });
        if (!query) return [];
        const result = await session.run(query, {});
        return result.records.map(record => {
            return {
                deviceId: record.get('deviceId'),
                deviceName: record.get('deviceName'),
                deviceType: record.get('deviceType'),
                locationId: record.get('locationId'),
                pondId: record.get('pondId'),
                pondName: record.get('pondName'),
                zoneId: record.get('zoneId'),
                zoneName: record.get('zoneName'),
                farmId: record.get('farmId'),
                farmName: record.get('farmName'),
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};
