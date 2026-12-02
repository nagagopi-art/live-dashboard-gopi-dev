import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const COLS = `
    id,
    template_id AS "templateId",
    start_time  AS "startTime",
    end_time    AS "endTime"
`;

export const getAerationTemplateSlotsFromDB = async (templateId) => {
    try {
        const sql = `
            SELECT ${COLS}
            FROM live_aeration.aeration_template_slots
            WHERE template_id = $1
            ORDER BY start_time
        `;
        const result = await pool.query(sql, [templateId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAerationTemplateSlotByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${COLS} FROM live_aeration.aeration_template_slots WHERE id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteAerationTemplateSlotToDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_aeration.aeration_template_slots
            WHERE id = $1
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteAerationTemplateSlotsByTemplateIdFromDB = async (templateId) => {
    try {
        await pool.query(
            `DELETE FROM live_aeration.aeration_template_slots WHERE template_id = $1`,
            [templateId]
        );
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Upsert: update slots with id, create slots without id, delete slots missing from payload
export const upsertAerationTemplateSlotsToDB = async (templateId, slots) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existingResult = await client.query(
            `SELECT id FROM live_aeration.aeration_template_slots WHERE template_id = $1`,
            [templateId]
        );
        const existingIds = new Set(existingResult.rows.map(r => r.id));
        const incomingIds = new Set(slots.filter(s => s.id).map(s => s.id));

        const toDelete = [...existingIds].filter(id => !incomingIds.has(id));
        if (toDelete.length > 0) {
            await client.query(
                `DELETE FROM live_aeration.aeration_template_slots WHERE id = ANY($1) AND template_id = $2`,
                [toDelete, templateId]
            );
        }

        const result = [];
        for (const slot of slots) {
            if (slot.id) {
                const r = await client.query(
                    `UPDATE live_aeration.aeration_template_slots
                     SET start_time = $1, end_time = $2
                     WHERE id = $3 AND template_id = $4
                     RETURNING ${COLS}`,
                    [slot.startTime, slot.endTime, slot.id, templateId]
                );
                if (r.rows.length > 0) result.push(r.rows[0]);
            } else {
                const r = await client.query(
                    `INSERT INTO live_aeration.aeration_template_slots (template_id, start_time, end_time)
                     VALUES ($1, $2, $3)
                     RETURNING ${COLS}`,
                    [templateId, slot.startTime, slot.endTime]
                );
                result.push(r.rows[0]);
            }
        }

        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
