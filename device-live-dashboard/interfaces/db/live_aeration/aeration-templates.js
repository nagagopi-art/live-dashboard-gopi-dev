import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const TEMPLATE_COLS = `
    id,
    farm_id    AS "farmId",
    name,
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

export const createAerationTemplateToDB = async ({ farmId, name }) => {
    try {
        const sql = `
            INSERT INTO live_aeration.aeration_templates (farm_id, name)
            VALUES ($1, $2)
            RETURNING ${TEMPLATE_COLS}
        `;
        const result = await pool.query(sql, [farmId, name]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAerationTemplatesWithSlotsFromDB = async (farmId = null) => {
    try {
        let sql = `
            SELECT
                t.id,
                t.farm_id    AS "farmId",
                t.name,
                t.created_at AS "createdAt",
                t.updated_at AS "updatedAt",
                COALESCE(
                    JSON_AGG(
                        jsonb_build_object(
                            'id',        s.id,
                            'startTime', s.start_time,
                            'endTime',   s.end_time
                        )
                        ORDER BY s.start_time
                    ) FILTER (WHERE s.id IS NOT NULL),
                    '[]'
                ) AS slots
            FROM live_aeration.aeration_templates t
            LEFT JOIN live_aeration.aeration_template_slots s ON t.id = s.template_id
        `;
        const params = [];
        if (farmId) {
            sql += ` WHERE t.farm_id = $1`;
            params.push(farmId);
        }
        sql += ` GROUP BY t.id ORDER BY t.id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAerationTemplateWithSlotsByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT
                t.id,
                t.farm_id    AS "farmId",
                t.name,
                t.created_at AS "createdAt",
                t.updated_at AS "updatedAt",
                COALESCE(
                    JSON_AGG(
                        jsonb_build_object(
                            'id',        s.id,
                            'startTime', s.start_time,
                            'endTime',   s.end_time
                        )
                        ORDER BY s.start_time
                    ) FILTER (WHERE s.id IS NOT NULL),
                    '[]'
                ) AS slots
            FROM live_aeration.aeration_templates t
            LEFT JOIN live_aeration.aeration_template_slots s ON t.id = s.template_id
            WHERE t.id = $1
            GROUP BY t.id
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateAerationTemplateToDB = async (id, { farmId, name }) => {
    try {
        const sql = `
            UPDATE live_aeration.aeration_templates
            SET
                farm_id    = $1,
                name       = $2,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING ${TEMPLATE_COLS}
        `;
        const result = await pool.query(sql, [farmId, name, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteAerationTemplateToDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `DELETE FROM live_aeration.aeration_template_slots WHERE template_id = $1`,
            [id]
        );
        const result = await client.query(
            `DELETE FROM live_aeration.aeration_templates WHERE id = $1 RETURNING ${TEMPLATE_COLS}`,
            [id]
        );
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
