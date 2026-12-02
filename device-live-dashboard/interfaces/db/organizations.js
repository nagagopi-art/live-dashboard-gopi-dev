import { logger } from '../logger.js';
import { driver } from './neo4j_context.js';

// Properties we surface for an organization beyond id/name. A Company node that
// doesn't carry one simply won't have the key in the response.
const OPTIONAL_FIELDS = ['shortName', 'logoUrl', 'countryId'];

const buildOrganization = (properties, farms) => {
    const organization = {
        id: properties.id ?? null,
        name: properties.name ?? null,
    };

    for (const field of OPTIONAL_FIELDS) {
        const value = properties[field];
        if (value !== undefined && value !== null) organization[field] = value;
    }

    organization.farms = farms;
    return organization;
};

export const getOrganizationsFromNeo4j = async (page, pageSize) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (c:Company)
            OPTIONAL MATCH (c)-[:COMPANY_CONTAINS]->(f:Farm)
            WITH c, count(DISTINCT f) AS farms
            ORDER BY c.name ASC
            WITH collect({properties: properties(c), farms: farms}) AS organizations
            RETURN size(organizations) AS total,
                   organizations[$skip..$skip + $limit] AS page
        `, {
            skip: (page - 1) * pageSize,
            limit: pageSize,
        });

        const record = result.records[0];
        const total = record ? record.get('total') : 0;
        const rows = record ? record.get('page') : [];

        return {
            total,
            data: rows.map(row => buildOrganization(row.properties, row.farms)),
        };
    } catch (error) {
        logger.error(`Error fetching organizations from Neo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getOrganizationFarmsFromNeo4j = async (organizationId) => {
    const session = driver.session();
    try {
        // Feeders and feedmons hang off a pond either directly or via a Zone,
        // so both paths are counted. Counting one alone undercounts.
        const result = await session.run(`
            MATCH (c:Company {id: $organizationId})
            OPTIONAL MATCH (c)-[:COMPANY_CONTAINS]->(f:Farm)
            WITH c, f
            ORDER BY f.name ASC

            OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(s:Sector)
            OPTIONAL MATCH (s)-[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(fd1:Feeder)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl2:FeederLocation)-[:HAS]->(fd2:Feeder)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(hl:HydrophoneLocation)-[:HAS]->(hp1:Hydrophone)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(hl2:HydrophoneLocation)-[:HAS]->(hp2:Hydrophone)

            WITH c, f,
                 count(DISTINCT s) AS sectors,
                 count(DISTINCT p) AS ponds,
                 count(DISTINCT z) AS zones,
                 count(DISTINCT fd1) + count(DISTINCT fd2) AS feeders,
                 count(DISTINCT hp1) + count(DISTINCT hp2) AS feedmons

            RETURN c.id AS companyId,
                   collect(CASE WHEN f IS NULL THEN NULL ELSE {
                       properties: properties(f),
                       counts: {
                           sectors: sectors,
                           ponds: ponds,
                           zones: zones,
                           feeders: feeders,
                           feedmons: feedmons
                       }
                   } END) AS farms
        `, { organizationId });

        if (result.records.length === 0) return null;

        const rows = result.records[0].get('farms').filter(Boolean);
        return rows.map(row => {
            const properties = row.properties;
            const farm = {
                id: properties.id ?? null,
                name: properties.name ?? null,
            };

            if (properties.acres !== undefined && properties.acres !== null) {
                farm.acres = Number(properties.acres);
            }
            if (properties.timezone !== undefined && properties.timezone !== null) {
                farm.timezone = properties.timezone;
            }
            if (properties.status !== undefined && properties.status !== null) {
                farm.operationalStatus = properties.status;
            }

            farm.counts = row.counts;
            return farm;
        });
    } catch (error) {
        logger.error(`Error fetching farms for organization ${organizationId}: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmBoardFromNeo4j = async (farmId) => {
    const session = driver.session();
    try {
        // Same dual-path rule as the farm counts: feeders and feedmons reach a
        // pond either directly or through a Zone, so both are counted.
        const result = await session.run(`
            MATCH (f:Farm {id: $farmId})
            OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(s:Sector)
            OPTIONAL MATCH (s)-[:SECTOR_CONTAINS]->(p:Pond)

            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:FeederLocation)-[:HAS]->(fd1:Feeder)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(:FeederLocation)-[:HAS]->(fd2:Feeder)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:HydrophoneLocation)-[:HAS]->(hp1:Hydrophone)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(:HydrophoneLocation)-[:HAS]->(hp2:Hydrophone)

            WITH f, s, p,
                 count(DISTINCT z) AS zones,
                 count(DISTINCT fd1) + count(DISTINCT fd2) AS feeders,
                 count(DISTINCT hp1) + count(DISTINCT hp2) AS feedmons
            ORDER BY p.name ASC

            WITH f, s,
                 collect(CASE WHEN p IS NULL THEN NULL ELSE {
                     properties: properties(p),
                     counts: {zones: zones, feeders: feeders, feedmons: feedmons}
                 } END) AS ponds
            ORDER BY s.name ASC

            RETURN properties(f) AS farm,
                   collect(CASE WHEN s IS NULL THEN NULL ELSE {
                       properties: properties(s),
                       ponds: ponds
                   } END) AS sectors
        `, { farmId });

        if (result.records.length === 0) return null;

        const record = result.records[0];
        const farmProperties = record.get('farm');

        const farm = {
            id: farmProperties.id ?? null,
            name: farmProperties.name ?? null,
        };
        if (farmProperties.acres !== undefined && farmProperties.acres !== null) {
            farm.acres = Number(farmProperties.acres);
        }
        if (farmProperties.timezone !== undefined && farmProperties.timezone !== null) {
            farm.timezone = farmProperties.timezone;
        }
        if (farmProperties.status !== undefined && farmProperties.status !== null) {
            farm.operationalStatus = farmProperties.status;
        }

        const sectors = record.get('sectors').filter(Boolean).map(sectorRow => {
            const sectorProperties = sectorRow.properties;
            const sector = {
                id: sectorProperties.id ?? null,
                name: sectorProperties.name ?? null,
            };
            if (sectorProperties.acres !== undefined && sectorProperties.acres !== null) {
                sector.acres = Number(sectorProperties.acres);
            }

            sector.ponds = sectorRow.ponds.filter(Boolean).map(pondRow => {
                const pondProperties = pondRow.properties;
                const pond = {
                    id: pondProperties.id ?? null,
                    name: pondProperties.name ?? null,
                };
                if (pondProperties.acres !== undefined && pondProperties.acres !== null) {
                    pond.acres = Number(pondProperties.acres);
                }
                pond.counts = pondRow.counts;
                return pond;
            });

            return sector;
        });

        return { farm, sectors };
    } catch (error) {
        logger.error(`Error fetching board for farm ${farmId}: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Device location labels we surface on a pond board, mapped to the type name
// used in the response.
const DEVICE_LOCATION_TYPES = {
    FeederLocation: 'feeder',
    HydrophoneLocation: 'feedmon',
};

const buildDeviceLocation = (row) => {
    const properties = row.properties;
    const location = {
        id: properties.id ?? null,
        name: properties.name ?? null,
        type: DEVICE_LOCATION_TYPES[row.label] ?? null,
    };

    // Stored as-is: locations carry 'Inactive'/'Active'/'ACTIVE' or nothing.
    location.operationalStatus = properties.status ?? null;
    location.location = properties.location ?? null;

    if (row.device) {
        location.device = {
            deviceId: row.device.deviceId ?? null,
            deviceType: DEVICE_LOCATION_TYPES[row.label] ?? null,
            serialNumber: row.device.serialNumber ?? null,
        };
    } else {
        location.device = null;
    }

    return location;
};

export const getPondBoardFromNeo4j = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (p:Pond {id: $pondId})
            OPTIONAL MATCH (p)<-[:SECTOR_CONTAINS]-(s:Sector)
            OPTIONAL MATCH (s)<-[:FARM_CONTAINS]-(f:Farm)

            // Zones with the device locations hanging off them.
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(zl)-[:HAS]->(zd)
            WHERE any(lbl IN labels(zl) WHERE lbl IN $labels)
            WITH p, s, f, z, zl, zd
            ORDER BY zl.name ASC
            WITH p, s, f, z,
                 collect(CASE WHEN zl IS NULL THEN NULL ELSE {
                     label: [lbl IN labels(zl) WHERE lbl IN $labels][0],
                     properties: properties(zl),
                     device: CASE WHEN zd IS NULL THEN NULL ELSE properties(zd) END
                 } END) AS zoneLocations
            ORDER BY z.name ASC
            WITH p, s, f,
                 collect(CASE WHEN z IS NULL THEN NULL ELSE {
                     properties: properties(z),
                     deviceLocations: zoneLocations
                 } END) AS zones

            // Device locations attached straight to the pond, outside any zone.
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(dl)-[:HAS]->(dd)
            WHERE any(lbl IN labels(dl) WHERE lbl IN $labels)
            WITH p, s, f, zones, dl, dd
            ORDER BY dl.name ASC

            RETURN properties(p) AS pond,
                   CASE WHEN s IS NULL THEN NULL ELSE properties(s) END AS sector,
                   CASE WHEN f IS NULL THEN NULL ELSE properties(f) END AS farm,
                   zones,
                   collect(CASE WHEN dl IS NULL THEN NULL ELSE {
                       label: [lbl IN labels(dl) WHERE lbl IN $labels][0],
                       properties: properties(dl),
                       device: CASE WHEN dd IS NULL THEN NULL ELSE properties(dd) END
                   } END) AS unzonedLocations
        `, { pondId, labels: Object.keys(DEVICE_LOCATION_TYPES) });

        if (result.records.length === 0) return null;

        const record = result.records[0];
        const pondProperties = record.get('pond');
        const sectorProperties = record.get('sector');
        const farmProperties = record.get('farm');

        const pond = {
            id: pondProperties.id ?? null,
            name: pondProperties.name ?? null,
        };
        if (pondProperties.acres !== undefined && pondProperties.acres !== null) {
            pond.acres = Number(pondProperties.acres);
        }
        pond.salinity = pondProperties.salinity ?? null;
        pond.isHorizontal = pondProperties.isHorizontal ?? null;

        if (sectorProperties) {
            pond.sector = {
                id: sectorProperties.id ?? null,
                name: sectorProperties.name ?? null,
            };
        }
        if (farmProperties) {
            pond.farm = {
                id: farmProperties.id ?? null,
                name: farmProperties.name ?? null,
            };
        }

        const zones = record.get('zones').filter(Boolean).map(zoneRow => ({
            id: zoneRow.properties.id ?? null,
            name: zoneRow.properties.name ?? null,
            deviceLocations: zoneRow.deviceLocations.filter(Boolean).map(buildDeviceLocation),
        }));

        const unzoned = record.get('unzonedLocations').filter(Boolean).map(buildDeviceLocation);

        const board = { pond, zones };
        // Only surface the bucket when the pond actually has zone-less devices.
        if (unzoned.length > 0) board.deviceLocations = unzoned;

        return board;
    } catch (error) {
        logger.error(`Error fetching board for pond ${pondId}: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
