import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

const COLS = `
    id,
    TO_CHAR(date, 'YYYY-MM-DD') AS "date",
    section_id   AS "sectionId",
    section_name AS "sectionName",
    tank_id      AS "tankId",
    tank_name    AS "tankName",
    ph_am        AS "phAm",
    ph_pm        AS "phPm",
    ammonia_am   AS "ammoniaAm",
    ammonia_pm   AS "ammoniaPm",
    created_at   AS "createdAt",
    updated_at   AS "updatedAt"
`;

// Upserts water-quality readings for one or more tanks of a section on a date.
// One row per (tank_id, date). On conflict, only the fields actually sent are
// overwritten (COALESCE keeps previously saved values) — so AM and PM readings
// can be sent in separate requests. All reading fields are optional.
//
// Expected data shape:
//   { date, sectionId, sectionName?, tanks: [
//       { tankId, tankName?, phAm?, phPm?, ammoniaAm?, ammoniaPm? }, ...
//   ] }
export const upsertWaterQualityInDB = async (data) => {
    const client = await pool.connect();
    try {
        const { date, sectionId, sectionName, tanks } = data;
        const list = Array.isArray(tanks) ? tanks : [];

        await client.query('BEGIN');

        const saved = [];
        for (const t of list) {
            const result = await client.query(`
                INSERT INTO hatchery.water_quality (
                    date, section_id, section_name, tank_id, tank_name,
                    ph_am, ph_pm, ammonia_am, ammonia_pm
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                ON CONFLICT (tank_id, date) DO UPDATE SET
                    section_id   = EXCLUDED.section_id,
                    -- Labels keep their previous value when not sent (avoid wiping names).
                    section_name = COALESCE(EXCLUDED.section_name, hatchery.water_quality.section_name),
                    tank_name    = COALESCE(EXCLUDED.tank_name,    hatchery.water_quality.tank_name),
                    -- Reading values overwrite directly: a field not sent (null) sets null,
                    -- it does NOT retain the previous reading.
                    ph_am        = EXCLUDED.ph_am,
                    ph_pm        = EXCLUDED.ph_pm,
                    ammonia_am   = EXCLUDED.ammonia_am,
                    ammonia_pm   = EXCLUDED.ammonia_pm,
                    updated_at   = now()
                RETURNING ${COLS}
            `, [
                date,
                sectionId,
                sectionName ?? null,
                t.tankId,
                t.tankName ?? null,
                t.phAm ?? null,
                t.phPm ?? null,
                t.ammoniaAm ?? null,
                t.ammoniaPm ?? null,
            ]);
            saved.push(result.rows[0]);
        }

        await client.query('COMMIT');
        return saved;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`upsertWaterQualityInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getWaterQualityFromDB = async ({ date, startDate, endDate, tankId, sectionId } = {}) => {
    try {
        const conditions = [];
        const params = [];
        const add = (value, clause) => {
            params.push(value);
            conditions.push(clause.replace('$?', `$${params.length}`));
        };

        if (date !== undefined && date !== '') add(date, 'date = $?');
        if (startDate !== undefined && startDate !== '') add(startDate, 'date >= $?');
        if (endDate !== undefined && endDate !== '') add(endDate, 'date <= $?');
        if (tankId !== undefined && tankId !== '') add(tankId, 'tank_id = $?');
        if (sectionId !== undefined && sectionId !== '') add(sectionId, 'section_id = $?');

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const result = await pool.query(
            `SELECT ${COLS} FROM hatchery.water_quality ${where} ORDER BY date DESC, tank_name, tank_id`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`getWaterQualityFromDB: ${error.message}`);
        throw error;
    }
};
