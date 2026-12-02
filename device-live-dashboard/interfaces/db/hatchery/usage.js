import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

const UPSERT_RETURNING = `
    id,
    TO_CHAR(date, 'YYYY-MM-DD') AS "date",
    tank_id AS "tankId",
    tank_name AS "tankName",
    item_code AS "itemCode",
    item_name AS "itemName",
    quantity_used AS "quantityUsed",
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

// ─────────────────────────────────────────────
// FEED USAGE
// ─────────────────────────────────────────────

const FEED_USAGE_SELECT = `
    fu.id,
    TO_CHAR(fu.date, 'YYYY-MM-DD') AS "date",
    fu.tank_id AS "tankId",
    fu.tank_name AS "tankName",
    fu.item_code AS "itemCode",
    fu.item_name AS "itemName",
    fu.quantity_used AS "quantityUsed",
    fi.quantity AS "quantity",
    fi.consumed_quantity AS "consumedQuantity",
    (fi.quantity - fi.consumed_quantity) AS "remainingQuantity",
    fi.uom_id AS "uomId",
    u.name AS "uomName",
    u.symbol AS "uomSymbol",
    ft.id AS "feedTypeId",
    ft.name AS "feedTypeName",
    b.id AS "brandId",
    b.name AS "brandName",
    fu.created_at AS "createdAt",
    fu.updated_at AS "updatedAt"
`;

// Recomputes feed_inventory.consumed_quantity as the sum of all usage rows for the item.
// Kept as a derived value so it self-heals and never double-counts on edits/re-submits.
const recomputeFeedConsumedQuantity = async (client, itemCode) => {
    await client.query(`
        UPDATE hatchery.feed_inventory fi
        SET consumed_quantity = (
                SELECT COALESCE(SUM(fu.quantity_used), 0)
                FROM hatchery.feed_usage fu
                WHERE fu.item_code = fi.item_code
            ),
            updated_at = now()
        WHERE fi.item_code = $1
    `, [itemCode]);
};

const FEED_USAGE_JOINS = `
    FROM hatchery.feed_usage fu
    JOIN hatchery.feed_inventory fi ON fi.item_code = fu.item_code
    JOIN hatchery.feed_types ft ON ft.id = fi.feed_type_id
    LEFT JOIN hatchery.brands b ON b.id = ft.brand_id
    JOIN hatchery.uom u ON u.id = fi.uom_id
`;

export const upsertFeedUsageInDB = async (data) => {
    const client = await pool.connect();
    try {
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = data;
        await client.query('BEGIN');
        const result = await client.query(`
            INSERT INTO hatchery.feed_usage (date, tank_id, tank_name, item_code, item_name, quantity_used)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tank_id, date, item_code)
            DO UPDATE SET
                quantity_used = EXCLUDED.quantity_used,
                item_name = EXCLUDED.item_name,
                tank_name = EXCLUDED.tank_name,
                updated_at = now()
            RETURNING ${UPSERT_RETURNING}
        `, [date, tankId, tankName, itemCode, itemName, quantityUsed]);
        await recomputeFeedConsumedQuantity(client, itemCode);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`upsertFeedUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getFeedUsageFromDB = async ({ tankId, date, limit, offset } = {}) => {
    try {
        const params = [];
        const conditions = [];
        if (tankId !== undefined) conditions.push(`fu.tank_id = $${params.push(tankId)}`);
        if (date) conditions.push(`fu.date = $${params.push(date)}`);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const paginate = limit !== undefined && offset !== undefined;
        const base = `SELECT ${FEED_USAGE_SELECT} ${FEED_USAGE_JOINS} ${where} ORDER BY fu.date DESC, fu.created_at DESC`;
        if (paginate) {
            const dataParams = [...params, limit, offset];
            const [countRes, dataRes] = await Promise.all([
                pool.query(`SELECT COUNT(*) FROM hatchery.feed_usage fu ${where}`, params),
                pool.query(`${base} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, dataParams),
            ]);
            return { total: parseInt(countRes.rows[0].count), data: dataRes.rows };
        }
        const dataRes = await pool.query(base, params);
        return dataRes.rows;
    } catch (error) {
        logger.error(`getFeedUsageFromDB: ${error.message}`);
        throw error;
    }
};

export const getFeedUsageByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `SELECT ${FEED_USAGE_SELECT} ${FEED_USAGE_JOINS} WHERE fu.id = $1`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getFeedUsageByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateFeedUsageInDB = async (id, quantityUsed) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE hatchery.feed_usage SET quantity_used = $1, updated_at = now() WHERE id = $2 RETURNING ${UPSERT_RETURNING}`,
            [quantityUsed, id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeFeedConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`updateFeedUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteFeedUsageFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `DELETE FROM hatchery.feed_usage WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeFeedConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`deleteFeedUsageFromDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// ─────────────────────────────────────────────
// CHEMICAL USAGE
// ─────────────────────────────────────────────

const CHEMICAL_USAGE_SELECT = `
    cu.id,
    TO_CHAR(cu.date, 'YYYY-MM-DD') AS "date",
    cu.tank_id AS "tankId",
    cu.tank_name AS "tankName",
    cu.item_code AS "itemCode",
    cu.item_name AS "itemName",
    cu.quantity_used AS "quantityUsed",
    ci.quantity AS "quantity",
    ci.consumed_quantity AS "consumedQuantity",
    (ci.quantity - ci.consumed_quantity) AS "remainingQuantity",
    ci.uom_id AS "uomId",
    u.name AS "uomName",
    u.symbol AS "uomSymbol",
    c.id AS "chemicalId",
    c.name AS "chemicalName",
    cu.created_at AS "createdAt",
    cu.updated_at AS "updatedAt"
`;

const CHEMICAL_USAGE_JOINS = `
    FROM hatchery.chemical_usage cu
    JOIN hatchery.chemicals_inventory ci ON ci.item_code = cu.item_code
    JOIN hatchery.chemicals c ON c.id = ci.chemical_id
    JOIN hatchery.uom u ON u.id = ci.uom_id
`;

// Recomputes chemicals_inventory.consumed_quantity as the sum of all usage rows for the item.
const recomputeChemicalConsumedQuantity = async (client, itemCode) => {
    await client.query(`
        UPDATE hatchery.chemicals_inventory ci
        SET consumed_quantity = (
                SELECT COALESCE(SUM(cu.quantity_used), 0)
                FROM hatchery.chemical_usage cu
                WHERE cu.item_code = ci.item_code
            ),
            updated_at = now()
        WHERE ci.item_code = $1
    `, [itemCode]);
};

export const upsertChemicalUsageInDB = async (data) => {
    const client = await pool.connect();
    try {
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = data;
        await client.query('BEGIN');
        const result = await client.query(`
            INSERT INTO hatchery.chemical_usage (date, tank_id, tank_name, item_code, item_name, quantity_used)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tank_id, date, item_code)
            DO UPDATE SET
                quantity_used = EXCLUDED.quantity_used,
                item_name = EXCLUDED.item_name,
                tank_name = EXCLUDED.tank_name,
                updated_at = now()
            RETURNING ${UPSERT_RETURNING}
        `, [date, tankId, tankName, itemCode, itemName, quantityUsed]);
        await recomputeChemicalConsumedQuantity(client, itemCode);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`upsertChemicalUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getChemicalUsageFromDB = async ({ tankId, date, limit, offset } = {}) => {
    try {
        const params = [];
        const conditions = [];
        if (tankId !== undefined) conditions.push(`cu.tank_id = $${params.push(tankId)}`);
        if (date) conditions.push(`cu.date = $${params.push(date)}`);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const paginate = limit !== undefined && offset !== undefined;
        const base = `SELECT ${CHEMICAL_USAGE_SELECT} ${CHEMICAL_USAGE_JOINS} ${where} ORDER BY cu.date DESC, cu.created_at DESC`;
        if (paginate) {
            const dataParams = [...params, limit, offset];
            const [countRes, dataRes] = await Promise.all([
                pool.query(`SELECT COUNT(*) FROM hatchery.chemical_usage cu ${where}`, params),
                pool.query(`${base} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, dataParams),
            ]);
            return { total: parseInt(countRes.rows[0].count), data: dataRes.rows };
        }
        const dataRes = await pool.query(base, params);
        return dataRes.rows;
    } catch (error) {
        logger.error(`getChemicalUsageFromDB: ${error.message}`);
        throw error;
    }
};

export const getChemicalUsageByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `SELECT ${CHEMICAL_USAGE_SELECT} ${CHEMICAL_USAGE_JOINS} WHERE cu.id = $1`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getChemicalUsageByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateChemicalUsageInDB = async (id, quantityUsed) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE hatchery.chemical_usage SET quantity_used = $1, updated_at = now() WHERE id = $2 RETURNING ${UPSERT_RETURNING}`,
            [quantityUsed, id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeChemicalConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`updateChemicalUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteChemicalUsageFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `DELETE FROM hatchery.chemical_usage WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeChemicalConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`deleteChemicalUsageFromDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// ─────────────────────────────────────────────
// ALGAE CHEMICAL USAGE
// ─────────────────────────────────────────────

const ALGAE_CHEMICAL_USAGE_SELECT = `
    acu.id,
    TO_CHAR(acu.date, 'YYYY-MM-DD') AS "date",
    acu.tank_id AS "tankId",
    acu.tank_name AS "tankName",
    acu.item_code AS "itemCode",
    acu.item_name AS "itemName",
    acu.quantity_used AS "quantityUsed",
    aci.quantity AS "quantity",
    aci.consumed_quantity AS "consumedQuantity",
    (aci.quantity - aci.consumed_quantity) AS "remainingQuantity",
    aci.uom_id AS "uomId",
    u.name AS "uomName",
    u.symbol AS "uomSymbol",
    aci.grade AS "grade",
    c.id AS "chemicalId",
    c.name AS "chemicalName",
    acu.created_at AS "createdAt",
    acu.updated_at AS "updatedAt"
`;

const ALGAE_CHEMICAL_USAGE_JOINS = `
    FROM hatchery.algae_chemical_usage acu
    JOIN hatchery.algae_chemical_inventory aci ON aci.item_code = acu.item_code
    JOIN hatchery.algae_chemicals c ON c.id = aci.chemical_id
    JOIN hatchery.uom u ON u.id = aci.uom_id
`;

// Recomputes algae_chemical_inventory.consumed_quantity as the sum of all usage rows for the item.
const recomputeAlgaeChemicalConsumedQuantity = async (client, itemCode) => {
    await client.query(`
        UPDATE hatchery.algae_chemical_inventory aci
        SET consumed_quantity = (
                SELECT COALESCE(SUM(acu.quantity_used), 0)
                FROM hatchery.algae_chemical_usage acu
                WHERE acu.item_code = aci.item_code
            ),
            updated_at = now()
        WHERE aci.item_code = $1
    `, [itemCode]);
};

export const upsertAlgaeChemicalUsageInDB = async (data) => {
    const client = await pool.connect();
    try {
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = data;
        await client.query('BEGIN');
        const result = await client.query(`
            INSERT INTO hatchery.algae_chemical_usage (date, tank_id, tank_name, item_code, item_name, quantity_used)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tank_id, date, item_code)
            DO UPDATE SET
                quantity_used = EXCLUDED.quantity_used,
                item_name = EXCLUDED.item_name,
                tank_name = EXCLUDED.tank_name,
                updated_at = now()
            RETURNING ${UPSERT_RETURNING}
        `, [date, tankId, tankName, itemCode, itemName, quantityUsed]);
        await recomputeAlgaeChemicalConsumedQuantity(client, itemCode);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`upsertAlgaeChemicalUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getAlgaeChemicalUsageFromDB = async ({ tankId, date, limit, offset } = {}) => {
    try {
        const params = [];
        const conditions = [];
        if (tankId !== undefined) conditions.push(`acu.tank_id = $${params.push(tankId)}`);
        if (date) conditions.push(`acu.date = $${params.push(date)}`);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const paginate = limit !== undefined && offset !== undefined;
        const base = `SELECT ${ALGAE_CHEMICAL_USAGE_SELECT} ${ALGAE_CHEMICAL_USAGE_JOINS} ${where} ORDER BY acu.date DESC, acu.created_at DESC`;
        if (paginate) {
            const dataParams = [...params, limit, offset];
            const [countRes, dataRes] = await Promise.all([
                pool.query(`SELECT COUNT(*) FROM hatchery.algae_chemical_usage acu ${where}`, params),
                pool.query(`${base} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, dataParams),
            ]);
            return { total: parseInt(countRes.rows[0].count), data: dataRes.rows };
        }
        const dataRes = await pool.query(base, params);
        return dataRes.rows;
    } catch (error) {
        logger.error(`getAlgaeChemicalUsageFromDB: ${error.message}`);
        throw error;
    }
};

export const getAlgaeChemicalUsageByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `SELECT ${ALGAE_CHEMICAL_USAGE_SELECT} ${ALGAE_CHEMICAL_USAGE_JOINS} WHERE acu.id = $1`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getAlgaeChemicalUsageByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateAlgaeChemicalUsageInDB = async (id, quantityUsed) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE hatchery.algae_chemical_usage SET quantity_used = $1, updated_at = now() WHERE id = $2 RETURNING ${UPSERT_RETURNING}`,
            [quantityUsed, id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeAlgaeChemicalConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`updateAlgaeChemicalUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteAlgaeChemicalUsageFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `DELETE FROM hatchery.algae_chemical_usage WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeAlgaeChemicalConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`deleteAlgaeChemicalUsageFromDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// ─────────────────────────────────────────────
// PROBIOTIC USAGE
// ─────────────────────────────────────────────

const PROBIOTIC_USAGE_SELECT = `
    pu.id,
    TO_CHAR(pu.date, 'YYYY-MM-DD') AS "date",
    pu.tank_id AS "tankId",
    pu.tank_name AS "tankName",
    pu.item_code AS "itemCode",
    pu.item_name AS "itemName",
    pu.quantity_used AS "quantityUsed",
    pi.quantity AS "quantity",
    pi.consumed_quantity AS "consumedQuantity",
    (pi.quantity - pi.consumed_quantity) AS "remainingQuantity",
    pi.uom_id AS "uomId",
    u.name AS "uomName",
    u.symbol AS "uomSymbol",
    p.id AS "probioticId",
    p.name AS "probioticName",
    pu.created_at AS "createdAt",
    pu.updated_at AS "updatedAt"
`;

const PROBIOTIC_USAGE_JOINS = `
    FROM hatchery.probiotic_usage pu
    JOIN hatchery.probiotics_inventory pi ON pi.item_code = pu.item_code
    JOIN hatchery.probiotics p ON p.id = pi.probiotic_id
    JOIN hatchery.uom u ON u.id = pi.uom_id
`;

// Recomputes probiotics_inventory.consumed_quantity as the sum of all usage rows for the item.
const recomputeProbioticConsumedQuantity = async (client, itemCode) => {
    await client.query(`
        UPDATE hatchery.probiotics_inventory pi
        SET consumed_quantity = (
                SELECT COALESCE(SUM(pu.quantity_used), 0)
                FROM hatchery.probiotic_usage pu
                WHERE pu.item_code = pi.item_code
            ),
            updated_at = now()
        WHERE pi.item_code = $1
    `, [itemCode]);
};

export const upsertProbioticUsageInDB = async (data) => {
    const client = await pool.connect();
    try {
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = data;
        await client.query('BEGIN');
        const result = await client.query(`
            INSERT INTO hatchery.probiotic_usage (date, tank_id, tank_name, item_code, item_name, quantity_used)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tank_id, date, item_code)
            DO UPDATE SET
                quantity_used = EXCLUDED.quantity_used,
                item_name = EXCLUDED.item_name,
                tank_name = EXCLUDED.tank_name,
                updated_at = now()
            RETURNING ${UPSERT_RETURNING}
        `, [date, tankId, tankName, itemCode, itemName, quantityUsed]);
        await recomputeProbioticConsumedQuantity(client, itemCode);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`upsertProbioticUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getProbioticUsageFromDB = async ({ tankId, date, limit, offset } = {}) => {
    try {
        const params = [];
        const conditions = [];
        if (tankId !== undefined) conditions.push(`pu.tank_id = $${params.push(tankId)}`);
        if (date) conditions.push(`pu.date = $${params.push(date)}`);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const paginate = limit !== undefined && offset !== undefined;
        const base = `SELECT ${PROBIOTIC_USAGE_SELECT} ${PROBIOTIC_USAGE_JOINS} ${where} ORDER BY pu.date DESC, pu.created_at DESC`;
        if (paginate) {
            const dataParams = [...params, limit, offset];
            const [countRes, dataRes] = await Promise.all([
                pool.query(`SELECT COUNT(*) FROM hatchery.probiotic_usage pu ${where}`, params),
                pool.query(`${base} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, dataParams),
            ]);
            return { total: parseInt(countRes.rows[0].count), data: dataRes.rows };
        }
        const dataRes = await pool.query(base, params);
        return dataRes.rows;
    } catch (error) {
        logger.error(`getProbioticUsageFromDB: ${error.message}`);
        throw error;
    }
};

export const getProbioticUsageByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `SELECT ${PROBIOTIC_USAGE_SELECT} ${PROBIOTIC_USAGE_JOINS} WHERE pu.id = $1`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getProbioticUsageByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateProbioticUsageInDB = async (id, quantityUsed) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE hatchery.probiotic_usage SET quantity_used = $1, updated_at = now() WHERE id = $2 RETURNING ${UPSERT_RETURNING}`,
            [quantityUsed, id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeProbioticConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`updateProbioticUsageInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteProbioticUsageFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `DELETE FROM hatchery.probiotic_usage WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        const row = result.rows[0] || null;
        if (row) {
            await recomputeProbioticConsumedQuantity(client, row.itemCode);
        }
        await client.query('COMMIT');
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`deleteProbioticUsageFromDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};
