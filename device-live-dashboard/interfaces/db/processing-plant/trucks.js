import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

import { nanoid } from 'nanoid';

export const createTruckToDB = async (truckNumber, deviceId = null, farmId = null) => {
    try {
        const qrcode = nanoid(8);
        const sql = `
            INSERT INTO "processing_plant"."trucks" (truck_number, qrcode, device_id, farmid, created_at)
            VALUES ($1, $2, $3, $4, now())
            RETURNING id, truck_number AS "truckNumber", qrcode, device_id AS "deviceId", farmid as "farmId", current_trip_id AS "currentTripId", current_plan_id AS "currentPlanId", created_at AS "createdAt";
        `;
        const result = await pool.query(sql, [truckNumber, qrcode, deviceId, farmId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateTruckToDB = async (id, truckNumber, deviceId) => {
    try {
        const updates = [];
        const params = [id];
        let idx = 2;

        if (truckNumber !== undefined) {
            updates.push(`truck_number = $${idx++}`);
            params.push(truckNumber);
        }
        if (deviceId !== undefined) {
            updates.push(`device_id = $${idx++}`);
            params.push(deviceId);
        }

        if (updates.length === 0) {
            throw new Error('No fields to update');
        }

        const sql = `
            UPDATE "processing_plant"."trucks"
            SET ${updates.join(', ')}
            WHERE id = $1
            RETURNING id, truck_number AS "truckNumber", qrcode, device_id AS "deviceId", current_trip_id AS "currentTripId", current_plan_id AS "currentPlanId", created_at AS "createdAt";
        `;
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTrucksFromDB = async (id, truckNumber) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        if (truckNumber) {
            conditions.push(`tr.truck_number = $${idx++}`);
            params.push(truckNumber);
        }
        if (id) {
            conditions.push(`tr.id = $${idx++}`);
            params.push(id);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : '';

        const sql = `
            SELECT
                tr.id,
                tr.truck_number AS "truckNumber",
                tr.qrcode,
                tr.device_id AS "deviceId",
                tr.current_trip_id AS "currentTripId",
                tr.current_plan_id AS "currentPlanId",
                hp.lot_id AS "lotId",
                hp.pond_name AS "pondName",
                tr.created_at AS "createdAt",
                t.status AS "tripStatus",
                t.tubcount as "totalTubs"
            FROM "processing_plant"."trucks" tr
            LEFT JOIN "processing_plant"."harvest_planning" hp ON hp.id = tr.current_plan_id
            LEFT JOIN "processing_plant"."trips" t ON t.id = tr.current_trip_id
            ${whereClause}
            ORDER BY tr.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteTruckFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM "processing_plant"."trucks"
            WHERE id = $1 AND current_trip_id IS NULL AND current_plan_id IS NULL;
        `;
        await pool.query(sql, [id]);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
