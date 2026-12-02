import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

import { nanoid } from 'nanoid';

export const createTubToDB = async (tubNumber, rfid, epc = null) => {
    try {
        const qrcode = nanoid(8);
        const sql = `
            INSERT INTO "processing_plant"."tubs" (tub_number, qrcode, created_at, rfid, epc)
            VALUES ($1, $2, now(), $3, $4)
            RETURNING id, tub_number AS "tubNumber", qrcode, rfid, epc, current_trip_id AS "currentTripId", current_plan_id AS "currentPlanId", created_at AS "createdAt";
        `;
        const result = await pool.query(sql, [tubNumber, qrcode, rfid, epc]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateTubToDB = async (id, tubNumber, rfid, epc) => {
    try {
        const updates = [];
        const params = [id];
        let idx = 2;

        if (tubNumber !== undefined) {
            updates.push(`tub_number = $${idx++}`);
            params.push(tubNumber);
        }
        if (rfid !== undefined) {
            updates.push(`rfid = $${idx++}`);
            params.push(rfid);
        }
        if (epc !== undefined) {
            updates.push(`epc = $${idx++}`);
            params.push(epc);
        }

        if (updates.length === 0) {
            throw new Error('No fields to update');
        }

        const sql = `
            UPDATE "processing_plant"."tubs"
            SET ${updates.join(', ')}
            WHERE id = $1
            RETURNING id, tub_number AS "tubNumber", qrcode, rfid, epc, current_trip_id AS "currentTripId", current_plan_id AS "currentPlanId", created_at AS "createdAt";
        `;
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTubsFromDB = async (id, tubNumber, qrcode) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        if (tubNumber) {
            conditions.push(`t.tub_number = $${idx++}`);
            params.push(tubNumber);
        }
        if (qrcode) {
            conditions.push(`t.qrcode = $${idx++}`);
            params.push(qrcode);
        }
        if (id) {
            conditions.push(`t.id = $${idx++}`);
            params.push(id);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : '';

        const sql = `
            SELECT
                t.id,
                t.tub_number AS "tubNumber",
                t.qrcode,
                t.rfid,
                t.epc,
                t.current_trip_id AS "currentTripId",
                t.current_plan_id AS "currentPlanId",
                t.created_at AS "createdAt",
                hp.lot_id AS "lotId",
                hp.pond_name AS "pondName",
                tr.status AS "tripStatus"
            FROM "processing_plant"."tubs" t
            LEFT JOIN "processing_plant"."harvest_planning" hp ON hp.id = t.current_plan_id
            LEFT JOIN "processing_plant"."trips" tr ON tr.id = t.current_trip_id
            ${whereClause}
            ORDER BY t.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteTubFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM "processing_plant"."tubs"
            WHERE id = $1 AND current_trip_id IS NULL AND current_plan_id IS NULL;
        `;
        await pool.query(sql, [id]);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAllTubs = async () => {
    try {
        const sql = `
            SELECT
                t.tub_number AS "tubNumber",
                t.rfid,
                t.epc
            FROM "processing_plant"."tubs" t
            WHERE t.rfid IS NOT NULL
            ORDER BY t.tub_number::int;
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
