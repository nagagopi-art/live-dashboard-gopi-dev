import { pool } from '../db_context.js';

export async function createBrandInDB(brandName) {
    const result = await pool.query(`
        INSERT INTO hatchery.brands (name)
        VALUES ($1)
        ON CONFLICT (name) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
        RETURNING id, name, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [brandName]);
    return result.rows[0];
}

export async function createUomInDB(uomSymbol) {
    const result = await pool.query(`
        INSERT INTO hatchery.uom (name, symbol)
        VALUES ($1, $1)
        ON CONFLICT (symbol) DO UPDATE SET name = EXCLUDED.name, updated_at = CURRENT_TIMESTAMP
        RETURNING id, name, symbol, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [uomSymbol]);
    return result.rows[0];
}

export async function createFeedTypeWithUomInDB({ brandId, feedTypeName, uomId }) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const brandResult = await client.query(`SELECT id, name FROM hatchery.brands WHERE id = $1`, [brandId]);
        if (brandResult.rows.length === 0) {
            const error = new Error('brandId does not exist');
            error.statusCode = 400;
            throw error;
        }
        const brand = brandResult.rows[0];

        const uomResult = await client.query(`SELECT id, name, symbol FROM hatchery.uom WHERE id = $1`, [uomId]);
        if (uomResult.rows.length === 0) {
            const error = new Error('uomId does not exist');
            error.statusCode = 400;
            throw error;
        }
        const uom = uomResult.rows[0];

        const existingCheck = await client.query('SELECT id FROM hatchery.feed_types WHERE name = $1 AND brand_id = $2', [feedTypeName, brandId]);

        let feedType;
        if (existingCheck.rows.length > 0) {
            const updateResult = await client.query(`
                UPDATE hatchery.feed_types
                SET uom_id = $1, updated_at = CURRENT_TIMESTAMP
                WHERE id = $2
                RETURNING id, brand_id, name, uom_id
            `, [uomId, existingCheck.rows[0].id]);
            feedType = updateResult.rows[0];
        } else {
            const insertResult = await client.query(`
                INSERT INTO hatchery.feed_types (brand_id, name, uom_id)
                VALUES ($1, $2, $3)
                RETURNING id, brand_id, name, uom_id
            `, [brandId, feedTypeName, uomId]);
            feedType = insertResult.rows[0];
        }

        await client.query('COMMIT');

        return {
            brand: {
                id: brand.id,
                name: brand.name
            },
            uom: {
                id: uom.id,
                name: uom.name,
                symbol: uom.symbol
            },
            feedType: {
                id: feedType.id,
                brandId: feedType.brand_id,
                name: feedType.name,
                uomId: feedType.uom_id
            }
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function updateBrandInDB(id, name) {
    const result = await pool.query(`
        UPDATE hatchery.brands
        SET name = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        RETURNING id, name, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [name, id]);
    return result.rows[0];
}

export async function updateUomInDB(id, name) {
    const result = await pool.query(`
        UPDATE hatchery.uom
        SET name = $1, symbol = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        RETURNING id, name, symbol, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [name, id]);
    return result.rows[0];
}

export async function updateFeedTypeInDB(id, { feedTypeName, uomId, brandId }) {
    const fields = ['updated_at = CURRENT_TIMESTAMP'];
    const values = [];
    let i = 1;

    if (feedTypeName !== undefined) {
        fields.push(`name = $${i++}`);
        values.push(feedTypeName);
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
    const result = await pool.query(`
        UPDATE hatchery.feed_types
        SET ${fields.join(', ')}
        WHERE id = $${i}
        RETURNING id, brand_id AS "brandId", name, uom_id AS "uomId"
    `, values);
    return result.rows[0];
}

export async function getBrandsFromDB() {
    const result = await pool.query(`
        SELECT id, name, created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.brands
        ORDER BY id
    `);
    return result.rows;
}

export async function getUomsFromDB() {
    const result = await pool.query(`
        SELECT id, name, symbol, created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.uom
        ORDER BY id
    `);
    return result.rows;
}

export async function getFeedTypesFromDB(brandId = null) {
    let query = `
        SELECT
            ft.id,
            ft.brand_id AS "brandId",
            b.name AS "brandName",
            ft.name,
            ft.uom_id AS "uomId",
            u.symbol AS "uomSymbol",
            ft.created_at AS "createdAt",
            ft.updated_at AS "updatedAt"
        FROM hatchery.feed_types ft
        JOIN hatchery.brands b ON b.id = ft.brand_id
        JOIN hatchery.uom u ON u.id = ft.uom_id
    `;
    const values = [];

    if (brandId) {
        values.push(brandId);
        query += ` WHERE ft.brand_id = $1`;
    }

    query += ` ORDER BY ft.id`;

    const result = await pool.query(query, values);
    return result.rows;
}
