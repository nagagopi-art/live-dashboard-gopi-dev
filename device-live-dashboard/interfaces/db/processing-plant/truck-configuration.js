import { logger } from "../../logger.js";
import { pool } from "../db_context.js";
import { driver } from "../neo4j_context.js";


export const getTruckConfigurationFromDB = async(deviceId) => {
    try {
        const sql = `
            select t.id, t.truck_number from processing_plant.trucks t 
            where t.device_id = $1
        `;
        const result = await pool.query(sql, [deviceId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getAllTubs = async () => {
    try {
        const sql = `
            SELECT
                t.tub_number AS "tubNumber",
                t.epc
            FROM "processing_plant"."tubs" t
            WHERE t.epc IS NOT NULL and t.epc != ''
            ORDER BY t.tub_number::int;
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const gettruckconfigfromdb = async(deviceId) => {
    try {
        const sql = `
            select t.farmid as farm_id from processing_plant.trucks t 
            where t.device_id = $1
            limit 1
        `;
        const result = await pool.query(sql, [deviceId]);
        const farmId = result.rows?.[0]?.farm_id;

        if (!farmId) {
            return [];
        }

        const session = driver.session();
        try {
            const query = `
                MATCH (f:Farm {id: "${farmId}"})
                    -[:FARM_CONTAINS]->(:Sector)
                    -[:SECTOR_CONTAINS]->(p:Pond)
                OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
                WITH p, collect(c.status) AS cropStatuses
                RETURN {
                    pondId: p.id,
                    pondName: p.name,
                    posts: COALESCE(p.posts, "[]")
                }
                ORDER BY toInteger(substring(p.name, 2));
            `;

            const neoResult = await session.run(query, {});
            return neoResult.records;
        } finally {
            await session.close();
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}




export const getTruckPlanConfigFromDB = async (deviceId) => {
    try {
        const sql = `
            SELECT
                t.id AS "truckId",
                t.truck_number AS "truckNumber",
                COALESCE(t.current_trip_id, 0) AS "tripId",
                COALESCE(hp.lot_id, '') AS "lotId",
                COALESCE(hp.pond_id, '') AS "pondId",
                COALESCE(hp.pond_name, '') AS "pondName"
            FROM processing_plant.trucks t
            LEFT JOIN processing_plant.harvest_planning hp ON hp.id = t.current_plan_id
            WHERE t.device_id = $1
        `;
        const result = await pool.query(sql, [deviceId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPlantConfigFromDB = async () => {
    const session = driver.session();
    try {
        const query = `
            MATCH (c:Client)-[:CLIENT_CONTAINS]->(p:ProcessingPlant)
            RETURN {
                pondDistance: p.pondDistance,
                periodicInterval: p.periodicInterval,
                plantDistance: p.plantDistance,
                plantLocation: p.plantLocation
            } AS plantConfig
            LIMIT 1
        `;
        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getPondsBoundariesFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH(p:Pond) where p.id = "${pondId}" return {posts:COALESCE(p.posts,"[]")}
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}