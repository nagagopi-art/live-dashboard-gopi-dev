import { pool } from './db_context.js';
import { logger } from '../logger.js';

export const createFirmwareVersion = async (data) => {
    const { version, stable, release_notes, binfile, device_type, product_type } = data;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        if (stable === true) {
            await client.query(
                `UPDATE dc.firmware_version_control SET stable = false WHERE device_type = $1 AND product_type = $2 AND stable = true`,
                [device_type, product_type]
            );
        }

        const result = await client.query(
            `INSERT INTO dc.firmware_version_control (version, stable, release_notes, binfile, device_type, product_type)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING *;`,
            [version, stable || false, release_notes, binfile, device_type, product_type]
        );

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error creating firmware version:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getFirmwareVersions = async (filters = {}) => {
    const { id, device_type, product_type, stable } = filters;

    let query = `
        SELECT
            f.id, f.version, f.stable, f.release_notes, f.binfile,
            CASE WHEN f.binfile IS NOT NULL THEN (regexp_match(f.binfile, '\\d+-([^/]+)$'))[1] ELSE NULL END AS file_extension,
            f.device_type, f.product_type, f.created_at, f.updated_at,
            (
                SELECT json_agg(
                    json_build_object(
                        'id', h.id,
                        'version', h.version,
                        'stable', h.stable,
                        'release_notes', h.release_notes,
                        'binfile', h.binfile,
                        'file_extension', CASE WHEN h.binfile IS NOT NULL THEN (regexp_match(h.binfile, '\\d+-([^/]+)$'))[1] ELSE NULL END,
                        'created_at', h.created_at,
                        'updated_at', h.updated_at
                    ) ORDER BY h.id DESC
                )
                FROM dc.firmware_version_control h
                WHERE h.device_type = f.device_type AND h.product_type = f.product_type
            ) AS history
        FROM dc.firmware_version_control f`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`f.id = $${paramIndex++}`);
        values.push(id);
    }
    if (device_type) {
        whereClauses.push(`f.device_type = $${paramIndex++}`);
        values.push(device_type);
    }
    if (product_type) {
        whereClauses.push(`f.product_type = $${paramIndex++}`);
        values.push(product_type);
    }
    if (stable !== undefined) {
        whereClauses.push(`f.stable = $${paramIndex++}`);
        values.push(stable);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` ORDER BY f.created_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching firmware versions:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getLatestFirmwareVersions = async () => {
    const query = `
        WITH all_ranked AS (
            SELECT
                f.id,
                f.version,
                f.stable,
                f.release_notes,
                f.binfile,
                f.device_type,
                f.product_type,
                f.created_at,
                f.updated_at,
                dt.id AS device_type_id,
                dt.name AS device_type_name,
                pt.id AS product_type_id,
                pt.name AS product_type_name,
                ROW_NUMBER() OVER (PARTITION BY f.product_type, f.device_type ORDER BY f.stable DESC, f.id DESC) AS rn
            FROM dc.firmware_version_control f
            LEFT JOIN dc.devicetype dt ON dt.name = f.device_type
            LEFT JOIN dc.product_type pt ON pt.name = f.product_type
        ),
        latest AS (
            SELECT * FROM all_ranked WHERE rn = 1
        ),
        history AS (
            SELECT
                r.product_type,
                r.device_type,
                json_agg(
                    json_build_object(
                        'id', r.id,
                        'version', r.version,
                        'stable', r.stable,
                        'release_notes', r.release_notes,
                        'binfile', r.binfile,
                        'file_extension', CASE WHEN r.binfile IS NOT NULL THEN (regexp_match(r.binfile, '\\d+-([^/]+)$'))[1] ELSE NULL END,
                        'created_at', r.created_at,
                        'updated_at', r.updated_at
                    ) ORDER BY r.id DESC
                ) AS versions
            FROM all_ranked r
            WHERE r.rn >= 1
            GROUP BY r.product_type, r.device_type
        )
        SELECT
            l.id,
            l.version,
            l.stable,
            l.release_notes,
            l.binfile,
            CASE WHEN l.binfile IS NOT NULL THEN (regexp_match(l.binfile, '\\d+-([^/]+)$'))[1] ELSE NULL END AS file_extension,
            l.device_type,
            l.product_type,
            l.created_at,
            l.updated_at,
            h.versions AS history
        FROM latest l
        LEFT JOIN history h ON h.product_type = l.product_type AND h.device_type = l.device_type
        ORDER BY l.product_type_name, l.device_type_name;
    `;

    const client = await pool.connect();
    try {
        const result = await client.query(query);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching latest firmware versions:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateFirmwareVersion = async (id, data) => {
    const { version, stable, release_notes, binfile, device_type, product_type } = data;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // If setting stable = true, first unset stable for all other records of the same device_type
        if (stable === true) {
            const deviceTypeToUse = device_type || (await client.query(
                `SELECT device_type FROM dc.firmware_version_control WHERE id = $1`, [id]
            )).rows[0]?.device_type;

            if (deviceTypeToUse) {
                await client.query(
                    `UPDATE dc.firmware_version_control SET stable = false WHERE device_type = $1 AND id != $2 AND stable = true`,
                    [deviceTypeToUse, id]
                );
            }
        }

        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (version !== undefined) {
            setClauses.push(`version = $${paramIndex++}`);
            values.push(version);
        }
        if (stable !== undefined) {
            setClauses.push(`stable = $${paramIndex++}`);
            values.push(stable);
        }
        if (release_notes !== undefined) {
            setClauses.push(`release_notes = $${paramIndex++}`);
            values.push(release_notes);
        }
        if (binfile !== undefined) {
            setClauses.push(`binfile = $${paramIndex++}`);
            values.push(binfile);
        }
        if (device_type !== undefined) {
            setClauses.push(`device_type = $${paramIndex++}`);
            values.push(device_type);
        }
        if (product_type !== undefined) {
            setClauses.push(`product_type = $${paramIndex++}`);
            values.push(product_type);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE dc.firmware_version_control
            SET ${setClauses.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Firmware version with ID ${id} not found`);
        }

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating firmware version:', error);
        throw error;
    } finally {
        client.release();
    }
};
