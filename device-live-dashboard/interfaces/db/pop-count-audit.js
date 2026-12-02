import { logger } from '../logger.js';
import { pool } from './db_context.js';

// One bo.pop_count_audit row per pop count edit / delete (see migrations/pop_count_audit.sql).
// oldValues / newValues are stored as jsonb.
export const insertPopCountAuditToDB = async ({
    action, nettingId, cropId, farmId, pondId, pondName, date,
    userId, userName, oldValues, newValues,
}) => {
    try {
        const result = await pool.query(
            `INSERT INTO bo.pop_count_audit (
                action, netting_id, crop_id, farm_id, pond_id, pond_name, date,
                user_id, user_name, old_values, new_values, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, current_timestamp)
             RETURNING id`,
            [
                action, nettingId ?? null, cropId ?? null, farmId ?? null, pondId, pondName ?? null, date,
                userId, userName ?? null,
                oldValues == null ? null : JSON.stringify(oldValues),
                newValues == null ? null : JSON.stringify(newValues),
            ]
        );
        return result.rows[0];
    } catch (error) {
        logger.error(`insertPopCountAuditToDB: ${error.message}`);
        throw error;
    }
};

const AUDIT_COLUMNS = `
    id,
    action,
    netting_id  AS "nettingId",
    crop_id     AS "cropId",
    farm_id     AS "farmId",
    pond_id     AS "pondId",
    pond_name   AS "pondName",
    cast(date as varchar) AS date,
    user_id     AS "userId",
    user_name   AS "userName",
    old_values  AS "oldValues",
    new_values  AS "newValues",
    created_at  AS "createdAt"`;

// Audit rows, newest first. Every filter is optional (the API requires at least one
// of farmId / pondId / userId / nettingId). startDate/endDate filter the pop count's
// sampling `date`, not when the change was made. Returns { total, rows }.
export const getPopCountAuditFromDB = async ({
    farmId, pondId, userId, nettingId, action, startDate, endDate, limit = 50, offset = 0,
} = {}) => {
    try {
        const conditions = [];
        const params = [];
        const add = (sql, value) => { params.push(value); conditions.push(sql.replace('?', `$${params.length}`)); };
        if (farmId)    add('farm_id = ?', farmId);
        if (pondId)    add('pond_id = ?', pondId);
        if (userId)    add('user_id = ?', userId);
        if (nettingId) add('netting_id = ?', nettingId);
        if (action)    add('action = ?', action);
        if (startDate) add('date >= ?', startDate);
        if (endDate)   add('date <= ?', endDate);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const [rowsRes, countRes] = await Promise.all([
            pool.query(
                `SELECT ${AUDIT_COLUMNS} FROM bo.pop_count_audit ${where}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
                [...params, limit, offset]
            ),
            pool.query(`SELECT COUNT(*)::int AS total FROM bo.pop_count_audit ${where}`, params),
        ]);
        return { total: countRes.rows[0].total, rows: rowsRes.rows };
    } catch (error) {
        logger.error(`getPopCountAuditFromDB: ${error.message}`);
        throw error;
    }
};
