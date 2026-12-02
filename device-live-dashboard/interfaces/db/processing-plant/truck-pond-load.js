import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const createTruckPondLoad = async ({ deviceId, isReboot, latitude, longitude, pondName, pondId, nearestPonds }) => {
    try {
        const sql = `
            INSERT INTO processing_plant.truck_pond_loads (device_id, isreboot, latitude, longitude, pond_name, pond_id, nearestponds)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *;
        `;
        const result = await pool.query(sql, [
            deviceId,
            isReboot,
            latitude,
            longitude,
            pondName,
            pondId,
            nearestPonds ? JSON.stringify(nearestPonds) : null
        ]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTruckPondLoadByTruckId = async (truckId) => {
    try {
        const sql = `
            SELECT l.*,
                   json_agg(json_build_object('epc', t.epc, 'tub_number', t.tub_number, 'current_trip_id', t.current_trip_id, 'current_plan_id', t.current_plan_id, 'tub_id', t.tub_id)) as tubs
            FROM processing_plant.truck_pond_loads l
            LEFT JOIN processing_plant.truck_pond_load_tubs t ON t.truck_pond_load_id = l.id
            WHERE l.truck_id = $1
            GROUP BY l.id
            ORDER BY l.created_at DESC
            LIMIT 1;
        `;
        const result = await pool.query(sql, [truckId]);
        if (result.rows.length === 0) {
            return null;
        }
        const row = result.rows[0];
        const loadData = { ...row };
        delete loadData.tubs;
        const tubs = row.tubs || [];
        return {
            success: true,
            loadData,
            tubs
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};