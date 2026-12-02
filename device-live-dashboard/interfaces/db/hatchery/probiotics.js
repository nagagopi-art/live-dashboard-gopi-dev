import { pool } from '../db_context.js';

export async function getProbioticNamesFromDB(brandId = null) {
    let query = `
        SELECT
            pn.id,
            pn.brand_id AS "brandId",
            b.name AS "brandName",
            pn.name,
            u.symbol AS unit,
            u.id AS "unitId"
        FROM hatchery.probiotics pn
        LEFT JOIN hatchery.brands b ON b.id = pn.brand_id
        LEFT JOIN hatchery.uom u ON u.id = pn.uom_id
    `;
    const values = [];

    if (brandId) {
        values.push(brandId);
        query += ` WHERE pn.brand_id = $1`;
    }

    query += ` ORDER BY pn.id`;

    const result = await pool.query(query, values);
    return result.rows;
}

export async function addProbioticName({ brandId, name, uomId }) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        let brand = null;
        if (brandId !== null && brandId !== undefined) {
            const brandResult = await client.query(`SELECT id, name FROM hatchery.brands WHERE id = $1`, [brandId]);
            if (brandResult.rows.length === 0) {
                const error = new Error('brandId does not exist');
                error.statusCode = 400;
                throw error;
            }
            brand = brandResult.rows[0];
        }

        const uomResult = await client.query(`SELECT id, name, symbol FROM hatchery.uom WHERE id = $1`, [uomId]);
        if (uomResult.rows.length === 0) {
            const error = new Error('uomId does not exist');
            error.statusCode = 400;
            throw error;
        }
        const uom = uomResult.rows[0];

        // IS NOT DISTINCT FROM so a NULL brand matches an existing NULL-brand row
        const existingCheck = await client.query('SELECT id FROM hatchery.probiotics WHERE name = $1 AND brand_id IS NOT DISTINCT FROM $2', [name, brandId]);

        let probiotic;
        if (existingCheck.rows.length > 0) {
            const updateResult = await client.query(`
                UPDATE hatchery.probiotics
                SET uom_id = $1, updated_at = CURRENT_TIMESTAMP
                WHERE id = $2
                RETURNING id, brand_id, name, uom_id
            `, [uomId, existingCheck.rows[0].id]);
            probiotic = updateResult.rows[0];
        } else {
            const insertResult = await client.query(`
                INSERT INTO hatchery.probiotics (brand_id, name, uom_id)
                VALUES ($1, $2, $3)
                RETURNING id, brand_id, name, uom_id
            `, [brandId, name, uomId]);
            probiotic = insertResult.rows[0];
        }

        await client.query('COMMIT');

        return {
            brand: brand ? { id: brand.id, name: brand.name } : null,
            uom: {
                id: uom.id,
                name: uom.name,
                symbol: uom.symbol
            },
            probiotic: {
                id: probiotic.id,
                brandId: probiotic.brand_id,
                name: probiotic.name,
                uomId: probiotic.uom_id
            }
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function updateProbioticNameInDB(id, { name, uomId, brandId }) {
    const fields = ['updated_at = CURRENT_TIMESTAMP'];
    const values = [];
    let i = 1;

    if (name !== undefined) {
        fields.push(`name = $${i++}`);
        values.push(name);
    }
    if (uomId !== undefined) {
        fields.push(`uom_id = $${i++}`);
        values.push(uomId);
    }
    if (brandId !== undefined) {
        fields.push(`brand_id = $${i++}`);
        values.push(brandId);
    }

    if (values.length === 0) return null;

    values.push(id);
    const query = `
        UPDATE hatchery.probiotics
        SET ${fields.join(', ')}
        WHERE id = $${i}
        RETURNING id, brand_id AS "brandId", name, uom_id AS "uomId";
    `;
    const result = await pool.query(query, values);
    return result.rows[0];
}
