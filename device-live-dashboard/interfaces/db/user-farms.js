import { logger } from '../logger.js';
import { driver } from './neo4j_context.js';
import neo4j from 'neo4j-driver';

export const getFarmsByUserIdFromDB = async (userId) => {
    const session = driver.session();
    let filter = userId != null ? `MATCH (u:User {id: "${userId}"})<-[:ASSIGNED_TO]-(:Tester)-[:ACCESS_TO]->(frm:Farm)<-[:COMPANY_CONTAINS]-(:Company{id: "${process.env.COMPANY_ID}"})` : `MATCH (:Company{id: "${process.env.COMPANY_ID}"})-[:COMPANY_CONTAINS]->(frm:Farm)`;
    try {
        const query = `
            ${filter}
            MATCH (frm)
                -[:FARM_CONTAINS]->(:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)

            // Feeders - both direct and zone paths
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl2:FeederLocation)-[:HAS]->(f2:Feeder)
            WITH frm, p, c,
                 collect(DISTINCT CASE WHEN fl IS NOT NULL THEN {location: fl, device: f} END) +
                 collect(DISTINCT CASE WHEN fl2 IS NOT NULL THEN {location: fl2, device: f2} END) AS feederData

            // Hydrophones - both direct and zone paths
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(hpl2:HydrophoneLocation)-[:HAS]->(hp2:Hydrophone)
            WITH frm, p, c, feederData,
                 collect(DISTINCT CASE WHEN hpl IS NOT NULL THEN {location: hpl, device: hp} END) +
                 collect(DISTINCT CASE WHEN hpl2 IS NOT NULL THEN {location: hpl2, device: hp2} END) AS hydrophoneData

            // Other devices
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(:AeratorLocation)<-[:OPERATES]->(sl:StarterLocation)-[:HAS]->(s:Starter)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(dol:DOLocation)-[:HAS]->(do:DO)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(abl:AquaBotLocation)-[:HAS]->(ab:AquaBot)

            WITH
                frm,
                p,
                feederData,
                hydrophoneData,
                al, sl, s, dol, do, abl, ab,
                max(CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) AS isActiveFlag

            WITH
                frm,
                p,
                isActiveFlag,
                [fd IN feederData WHERE fd.location IS NOT NULL | {
                    devicename: fd.location.name,
                    locationid: fd.location.id,
                    deviceid: fd.device.deviceId
                }] AS feeders,
                [h IN hydrophoneData WHERE h.location IS NOT NULL | {
                    devicename: h.location.name,
                    locationid: h.location.id,
                    deviceid: h.device.deviceId
                }] AS hydrophones,
                collect(
                    DISTINCT CASE
                        WHEN al IS NOT NULL THEN {
                            devicename: al.name,
                            locationid: al.id
                        }
                    END
                ) AS aerators,
                collect(
                    DISTINCT CASE
                        WHEN dol IS NOT NULL THEN {
                            devicename: do.name,
                            locationid: dol.id,
                            deviceid: do.deviceId
                        }
                    END
                ) AS dos,
                collect(
                    DISTINCT CASE
                        WHEN abl IS NOT NULL THEN {
                            devicename: abl.name,
                            locationid: abl.id,
                            deviceid: ab.deviceId
                        }
                    END
                ) AS aquabots,
                collect(
                    DISTINCT CASE
                        WHEN sl IS NOT NULL THEN {
                            devicename: sl.name,
                            locationid: sl.id,
                            deviceid: s.deviceId
                        }
                    END
                ) AS starters

            WITH
                frm,
                collect(
                    DISTINCT {
                        pondname: p.name,
                        nodeid: id(p),
                        status: CASE WHEN isActiveFlag = 1 THEN 'ACTIVE' ELSE 'INACTIVE' END,
                        pondid: p.id,
                        devices: {
                            feeders: feeders,
                            aerators: [ar IN aerators WHERE ar IS NOT NULL],
                            dos: [d IN dos WHERE d IS NOT NULL],
                            hydrophones: hydrophones,
                            aquabots: [aq IN aquabots WHERE aq IS NOT NULL],
                            starters: [st IN starters WHERE st IS NOT NULL]
                        }
                    }
                ) AS ponds

            RETURN collect(
                DISTINCT {
                    farmname: frm.name,
                    timezone: frm.timezone,
                    nodeid: id(frm),
                    farmid: frm.id,
                    ponds: ponds
                }
            ) AS farms
        `;
        
        const result = await session.run(query);
        
        if (result.records.length > 0) {
            return result.records[0].get('farms');
        }
        
        return [];
    } catch (error) {
        logger.error(`Error fetching farms by userId: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmsWithPondsFromNeo4j = async ({ userId = null, farmIds = null } = {}) => {
    const session = driver.session();
    try {
        const userClause = userId
            ? `MATCH (u:User {id: $userId})<-[:ASSIGNED_TO]-(:Tester)-[:ACCESS_TO]->(frm:Farm)<-[:COMPANY_CONTAINS]-(:Company {id: $companyId})`
            : `MATCH (:Company {id: $companyId})-[:COMPANY_CONTAINS]->(frm:Farm)`;
        const farmIdFilter = (Array.isArray(farmIds) && farmIds.length > 0)
            ? `WHERE frm.id IN $farmIds`
            : ``;
        const query = `
            ${userClause}
            ${farmIdFilter}
            // Traverse every pond, then require an ACTIVE crop on it.
            // EXISTS keeps the pond row even if other crops exist as long as at least one is ACTIVE.
            OPTIONAL MATCH (frm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WHERE p IS NULL OR EXISTS {
                MATCH (p)<-[:HAS]-(c:Crop)
                WHERE c.status = 'ACTIVE'
            }
            WITH frm,
                 collect(DISTINCT CASE WHEN p IS NOT NULL THEN { pondId: p.id, pondName: p.name } END) AS ponds
            RETURN
                frm.id   AS farmId,
                frm.name AS farmName,
                [pp IN ponds WHERE pp IS NOT NULL] AS ponds
            ORDER BY frm.name
        `;
        const result = await session.run(query, {
            userId,
            companyId: process.env.COMPANY_ID,
            farmIds,
        });
        return result.records.map(r => ({
            farmId:   r.get('farmId'),
            farmName: r.get('farmName'),
            ponds:    r.get('ponds'),
        }));
    } catch (error) {
        logger.error(`Error fetching farms-with-ponds from Neo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmIdsByUserIdFromDB = async (userId) => {
    const session = driver.session();
    try {
        const query = userId != null 
            ? `MATCH (u:User {id: $userId})<-[:ASSIGNED_TO]-(:Tester)-[:ACCESS_TO]->(frm:Farm)<-[:COMPANY_CONTAINS]-(:Company{id: $companyId})
               RETURN frm.id AS farm_id`
            : `MATCH (:Company{id: $companyId})-[:COMPANY_CONTAINS]->(frm:Farm)
               RETURN frm.id AS farm_id`;
        
        const result = await session.run(query, {
            userId: userId,
            companyId: process.env.COMPANY_ID
        });
        
        return result.records.map(record => record.get('farm_id'));
    } catch (error) {
        logger.error(`Error fetching farm IDs by userId: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getUserDeviceStatsFromDB = async ({ name }) => {
    const session = driver.session(); 
    try {
        const cypherQuery = `
            MATCH (u:User)
            WHERE ($name IS NULL) OR ($name IS NOT NULL AND toLower(u.name) CONTAINS toLower($name))
            
            OPTIONAL MATCH (u)-[:USER_HAS]->(d:DisplayDevice)
            OPTIONAL MATCH (u)<-[:ASSIGNED_TO]-(t:Tester)
            
            RETURN 
                u.id AS id, 
                u.name AS name, 
                t.name as role,
                COUNT(d) AS linkedDevicesCount
        `;

        const result = await session.run(cypherQuery, { 
            name: name || null 
        });

        return result.records.map(record => {
            const count = record.get('linkedDevicesCount');
            return {
                id: record.get('id'),
                name: record.get('name'),
                role: record.get('role'),
                linkedDevicesCount: neo4j.isInt(count) ? count.toNumber() : Number(count)
            };
        });
    } finally {
        await session.close();
    }
};

export const getFarmNamesByIdsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (frm:Farm)
            WHERE frm.id IN $farmIds
            RETURN frm.id AS farmId, frm.name AS farmName
        `;
        const result = await session.run(query, { farmIds });
        return result.records.map(record => ({
            farmId: record.get('farmId'),
            farmName: record.get('farmName')
        }));
    } catch (error) {
        logger.error(`Error fetching farm names by ids: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getActiveFarmsStatsFromDB = async () => {
    const query = `
        MATCH (f:Farm {status: 'ACTIVE'})
        OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)

        WITH
            collect(distinct f) AS farms,
            count(distinct p) AS ponds

        RETURN
            size(farms) AS farms,
            ponds,
            reduce(acres = 0.0, farm IN farms | acres + coalesce(farm.acres,0)) AS acres
    `;

    const session = driver.session();
    try {
        const result = await session.run(query);
        if (result.records.length > 0) {
            const record = result.records[0];
            return {
                farms: neo4j.isInt(record.get('farms')) ? record.get('farms').toNumber() : Number(record.get('farms')),
                ponds: neo4j.isInt(record.get('ponds')) ? record.get('ponds').toNumber() : Number(record.get('ponds')),
                acres: neo4j.isInt(record.get('acres')) ? record.get('acres').toNumber() : Number(record.get('acres'))
            };
        }
        return { farms: 0, ponds: 0, acres: 0 };
    } catch (error) {
        logger.error(`Error fetching active farms stats: ${error.message}`);
        return { farms: 0, ponds: 0, acres: 0 };
    } finally {
        await session.close();
    }
};