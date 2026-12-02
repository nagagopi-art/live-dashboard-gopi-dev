import { driver } from '../neo4j_context.js';
import { nanoid } from 'nanoid';
import { logger } from '../../logger.js';
import { pool } from '../db_context.js';
import { calculateCurrentStage } from '../../../utils/stageUtils.js';

const collectTankIds = (hatcheries) => {
    const ids = new Set();
    for (const h of hatcheries) {
        const units = h.hatcheryUnits || {};
        for (const unit of Object.values(units)) {
            for (const section of unit.sections || []) {
                for (const tank of section.hatcheryTanks || []) {
                    if (tank && tank.id) ids.add(tank.id);
                }
            }
        }
    }
    return [...ids];
};

const getCurrentPlStagesByTankIds = async (tankIds) => {
    if (tankIds.length === 0) return {};

    const { rows } = await pool.query(`
        SELECT DISTINCT ON (tank_id)
            tank_id,
            stocking_stage,
            stocking_date
        FROM hatchery.tank_transfers
        WHERE tank_id = ANY($1) AND is_active = true
        ORDER BY tank_id, created_at DESC
    `, [tankIds]);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const stageMap = {};
    for (const row of rows) {
        const stockingDate = new Date(row.stocking_date);
        stockingDate.setHours(0, 0, 0, 0);
        const daysElapsed = Math.floor((today - stockingDate) / (1000 * 60 * 60 * 24));
        stageMap[row.tank_id] = calculateCurrentStage(row.stocking_stage || 'N3', daysElapsed);
    }
    return stageMap;
};

const attachCurrentPlStages = (hatcheries, stageMap) => {
    for (const h of hatcheries) {
        const units = h.hatcheryUnits || {};
        for (const unit of Object.values(units)) {
            for (const section of unit.sections || []) {
                for (const tank of section.hatcheryTanks || []) {
                    if (tank && tank.id) {
                        tank.currentPlStage = stageMap[tank.id] || null;
                    }
                }
            }
        }
    }
};

export const getAllHatcheriesFromDB = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (h:Hatchery)
            OPTIONAL MATCH (h)-[:HATCHERY_CONTAINS]->(hu:HatcheryUnit)
            OPTIONAL MATCH (hu)-[:HATCHERYUNIT_CONTAINS]->(hs:HatcherySection)
            OPTIONAL MATCH (hs)-[:HATCHERYSECTION_CONTAINS]->(ht:HatcheryTank)
            WITH h, hu, hs, collect({
                nodeType: "HatcheryTank",
                name: ht.name,
                id: ht.id,
                nodeId: id(ht),
                rfId: ht.rfId,
                salinity: ht.salinity,
                status: ht.status
            }) as hatcheryTanks
            WITH h, hu, collect({
                nodeType: "HatcherySection",
                name: hs.name,
                id: hs.id,
                nodeId: id(hs),
                hatcheryTanks: hatcheryTanks
            }) as sections
            WITH h, collect([hu.name, {
                nodeType: "HatcheryUnit",
                name: hu.name,
                id: hu.id,
                nodeId: id(hu),
                sections: sections
            }]) as unitPairs
            WITH h, apoc.map.fromPairs(unitPairs) as hatcheryUnits
            RETURN  collect({
                nodeType: "Hatchery",
                name: h.name,
                id: h.id,
                nodeId: id(h),
                farmId: h.farmId,
                hatcheryUnits: hatcheryUnits
            })
            as result

        `);

        if (result.records.length === 0) {
            return [];
        }

        const hatcheries = result.records[0].get('result');

        const tankIds = collectTankIds(hatcheries);
        const stageMap = await getCurrentPlStagesByTankIds(tankIds);
        attachCurrentPlStages(hatcheries, stageMap);

        return hatcheries;
    } catch (error) {
        logger.error(`Error fetching hatcheries: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};


export const createHatcheryHierarchyFromDB = async (hatcheryData) => {
    const session = driver.session();
    const tx = session.beginTransaction();

    try {
        const { hatcheryName, units } = hatcheryData;

        // Generate unique IDs
        const hatcheryId = nanoid();

        // Create the main hatchery node
        await tx.run(`
            MATCH (hs:Hatcheries {id: "${process.env.HATCHERIES_ID}"})
            CREATE (h:Hatchery {
                id: $hatcheryId,
                name: $hatcheryName,
                created_at: datetime()
            })
            CREATE (hs)-[:HATCHERIES_CONTAINS]->(h)
        `, { hatcheryId, hatcheryName });

        // Create units, sections, and tanks
        for (const [unitName, unitData] of Object.entries(units)) {
            const unitId = nanoid();

            // Create unit node
            await tx.run(`
                MATCH (h:Hatchery {id: $hatcheryId})
                CREATE (hu:HatcheryUnit {
                    id: $unitId,
                    name: $unitName,
                    created_at: datetime()
                })
                CREATE (h)-[:HATCHERY_CONTAINS]->(hu)
            `, { hatcheryId, unitId, unitName });

            // Create sections and tanks for this unit
            for (const [sectionName, tanks] of Object.entries(unitData.sections)) {
                const sectionId = nanoid();

                // Create section node
                await tx.run(`
                    MATCH (hu:HatcheryUnit {id: $unitId})
                    CREATE (hs:HatcherySection {
                        id: $sectionId,
                        name: $sectionName,
                        created_at: datetime()
                    })
                    CREATE (hu)-[:HATCHERYUNIT_CONTAINS]->(hs)
                `, { unitId, sectionId, sectionName });

                // Create tank nodes for this section
                for (const tankName of tanks) {
                    const tankId = nanoid();

                    await tx.run(`
                        MATCH (hs:HatcherySection {id: $sectionId})
                        CREATE (ht:HatcheryTank {
                            id: $tankId,
                            name: $tankName,
                            created_at: datetime()
                        })
                        CREATE (hs)-[:HATCHERYSECTION_CONTAINS]->(ht)
                    `, { sectionId, tankId, tankName });
                }
            }
        }

        await tx.commit();

        return {
            success: true
        };

    } catch (error) {
        await tx.rollback();
        logger.error(`Error creating hatchery hierarchy: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getTankTimelineFromDB = async (sessionId) => {
    try {
        let query = `
            WITH nrt_tanks AS (
                SELECT
                    hst.tank_id AS tank_id,
                    hst.tank_name AS tank_name,
                    hsr.tank_transfer_id AS tank_transfer_id,
                    tt.quantity AS quantity,
                    tt.available_quantity AS available_quantity,
                    tt.quantity - tt.available_quantity AS harvest_quantity,
                    ROUND(CASE WHEN tt.quantity > 0 THEN ((tt.quantity - tt.available_quantity)::numeric / tt.quantity) * 100 ELSE 0 END, 2) AS survival,
                    TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS date
                FROM hatchery.hatchery_session_tanks hst
                JOIN hatchery.hatchery_session_readings hsr
                    ON hst.session_id = hsr.session_id
                AND hsr.tank_id = hst.tank_id
                JOIN hatchery.tank_transfers tt ON tt.id = hsr.tank_transfer_id
                JOIN hatchery.hatchery_sessions hs ON hs.id = hst.session_id
                WHERE hs.id = $1
                GROUP BY hsr.tank_transfer_id, hst.session_id, hst.tank_id, hst.tank_name, tt.quantity, tt.available_quantity, tt.stocking_date
            ),
            lrt_tanks_raw AS (
                SELECT
                    tts.source_tank_id AS tank_id,
                    tt2.tank_name AS tank_name,
                    tts.source_transfer_id AS tank_transfer_id,
                    tt2.quantity AS quantity,
                    tt2.available_quantity AS available_quantity,
                    tt.id AS children_tank_transfer_id,
                    tt.batch_id AS batch_id,
                    TO_CHAR(tt2.stocking_date, 'YYYY-MM-DD') AS date
                FROM hatchery.tank_transfer_sources tts
                JOIN hatchery.tank_transfers tt ON tt.id = tts.tank_transfer_id
                LEFT JOIN hatchery.tank_transfers tt2 ON tt2.id = tts.source_transfer_id
                WHERE tt.id IN (SELECT tank_transfer_id FROM nrt_tanks)
            ),
            lrt_tanks AS (
                SELECT
                    tank_id,
                    tank_name,
                    tank_transfer_id,
                    quantity,
                    available_quantity,
                    quantity - available_quantity AS harvest_quantity,
                    ROUND(CASE WHEN quantity > 0 THEN ((quantity - available_quantity)::numeric / quantity) * 100 ELSE 0 END, 2) AS survival,
                    batch_id,
                    date,
                    array_agg(children_tank_transfer_id) AS child_transfer_ids
                FROM lrt_tanks_raw
                GROUP BY tank_id, tank_name, tank_transfer_id, quantity, available_quantity, batch_id, date
            ),
            batches AS (
                SELECT 
                    tt.batch_id,
                    MAX(tt.batch_name) AS batch_name,
                    SUM(tt.quantity) AS batch_quantity,
                    b.epoch_date AS date
                FROM hatchery.tank_transfers tt
                JOIN hatchery.batches b on b.id = tt.batch_id
                WHERE tt.id IN (SELECT DISTINCT tank_transfer_id FROM lrt_tanks)
                GROUP BY tt.batch_id, b.epoch_date
            )
            SELECT jsonb_agg(
                jsonb_build_object(
                    'batchId', b.batch_id,
                    'batchName', b.batch_name,
                    'batchQuantity', b.batch_quantity,
                    'date', b.date,
                    'children', (
                        SELECT jsonb_agg(
                            jsonb_build_object(
                                'tankId', l.tank_id,
                                'tankName', l.tank_name,
                                'tankTransferId', l.tank_transfer_id,
                                'quantity', l.quantity,
                                'availableQuantity', l.available_quantity,
                                'harvestQuantity', l.harvest_quantity,
                                'survival', l.survival,
                                'date', l.date,
                                'children', COALESCE((
                                    SELECT jsonb_agg(
                                        jsonb_build_object(
                                            'tankId', n.tank_id,
                                            'tankName', n.tank_name,
                                            'tankTransferId', n.tank_transfer_id,
                                            'quantity', n.quantity,
                                            'availableQuantity', n.available_quantity,
                                            'harvestQuantity', n.harvest_quantity,
                                            'survival', n.survival,
                                            'date', n.date
                                        )
                                    )
                                    FROM nrt_tanks n
                                    WHERE n.tank_transfer_id = ANY(l.child_transfer_ids)
                                ), '[]'::jsonb)
                            )
                        )
                        FROM lrt_tanks l
                        WHERE l.batch_id = b.batch_id
                    )
                )
            ) AS result
            FROM batches b;
        `;
        const result = await pool.query(query, [sessionId]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error fetching tank timeline: ${error.message}`);
        throw error;
    }
}

export const getPondTransferForTimelineFromDB = async (sessionId) => {
    try {
        let query = `
                WITH session_data AS (
                SELECT 
                    hs.id AS session_id,
                    hs.pond_id,
                    hs.pond_name,
                    TO_CHAR(hs.updated_at, 'YYYY-MM-DD') AS date
                FROM hatchery.hatchery_sessions hs 
                WHERE hs.id = $1
            ),
            tank_data AS (
                SELECT 
                    hst.id AS tank_record_id,
                    hst.session_id,
                    hst.tank_id,
                    hst.tank_name,
                    hst.quantity AS tank_quantity
                FROM hatchery.hatchery_session_tanks hst
                JOIN session_data sd ON sd.session_id = hst.session_id
            ),
            total_quantity AS (
                SELECT
                    hsr.session_id,
                    COALESCE(SUM(hsr.quantity), 0) AS target_quantity
                FROM hatchery.hatchery_session_readings hsr
                JOIN session_data sd ON sd.session_id = hsr.session_id
                GROUP BY hsr.session_id
            ),
            tank_with_readings AS (
                SELECT 
                    td.session_id,
                    jsonb_agg(
                        jsonb_build_object(
                            'tankId', td.tank_id,
                            'tankName', td.tank_name,
                            'tankQuantity', td.tank_quantity,
                            'tankTransferId', (
                                SELECT hsr.tank_transfer_id
                                FROM hatchery.hatchery_session_readings hsr
                                WHERE hsr.session_id = td.session_id
                                AND hsr.tank_id = td.tank_id
                                ORDER BY hsr.serial_number
                                LIMIT 1
                            ),
                            'readings', COALESCE(
                                (
                                    SELECT jsonb_agg(
                                        jsonb_build_object(
                                            'serialNumber', hsr.serial_number,
                                            'perSpoonCount', hsr.per_spoon_count,
                                            'noOfSpoons', hsr.no_of_spoons,
                                            'quantity', hsr.quantity,
                                            'selectedImages', hsr.selected_images,
                                            'tripId', hsr.trip_id,
                                            'detection1', jsonb_build_object('imgUrl', hsr.img_url, 'jsonUrl', hsr.json_url),
                                            'detection2', jsonb_build_object('imgUrl', hsr.img_url_1, 'jsonUrl', hsr.json_url_1),
                                            'detection3', jsonb_build_object('imgUrl', hsr.img_url_2, 'jsonUrl', hsr.json_url_2),
                                            'detection4', jsonb_build_object('imgUrl', hsr.img_url_3, 'jsonUrl', hsr.json_url_3),
                                            'createdAt', TO_CHAR(hsr.created_at, 'YYYY-MM-DD')
                                        )
                                        ORDER BY hsr.serial_number
                                    )
                                    FROM hatchery.hatchery_session_readings hsr
                                    WHERE hsr.session_id = td.session_id
                                    AND hsr.tank_id = td.tank_id
                                ), '[]'::jsonb
                            )
                        )
                    ) AS tanks
                FROM tank_data td
                GROUP BY td.session_id
            ) 
            SELECT jsonb_build_object(
                    'pondId', sd.pond_id,
                    'pondName', sd.pond_name,
                    'targetQuantity', COALESCE(tq.target_quantity, 0),
                    'date', sd.date,
                    'tanks', COALESCE(twr.tanks, '[]'::jsonb)
                ) AS obj
            FROM session_data sd
                LEFT JOIN tank_with_readings twr ON sd.session_id = twr.session_id
                LEFT JOIN total_quantity tq ON sd.session_id = tq.session_id;
        `;
        const result = await pool.query(query, [sessionId]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error fetching tank timeline: ${error.message}`);
        throw error;
    }
};

export const getHatcherySessionDataFromDB = async () => {
    try {
        let query = `
            SELECT distinct on (pond_id)
                id AS "sessionId",
                pond_id AS "pondId"
            FROM hatchery.hatchery_sessions hs
            order by pond_id,created_at desc;
        `;
        const result = await pool.query(query, []);
        return result.rows;
    } catch (error) {
        logger.error(`Error fetching tank timeline: ${error.message}`);
        throw error;
    }
};

// Update crop session in crops table by sessionId and pondId (Neo4j, ensure int type)
export const updateCropSessionInDB = async (sessionId, pondId) => {
    const session = driver.session();
    try {
        let query = `
            MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop{status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
            SET c.hatcherySessionId = toInteger($sessionId)
        `;
        await session.run(query, { sessionId, pondId });
    } catch (error) {
        logger.error(`Error updating crop session: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
