import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

const checkCrossInventoryItemCode = async (itemCode) => {
    const query = `
        SELECT 1 FROM hatchery.algae_chemical_inventory WHERE item_code = $1
        UNION ALL
        SELECT 1 FROM hatchery.probiotics_inventory WHERE item_code = $1
        UNION ALL
        SELECT 1 FROM hatchery.chemicals_inventory WHERE item_code = $1
        LIMIT 1
    `;
    const result = await pool.query(query, [itemCode]);
    return result.rowCount > 0;
};

// ─────────────────────────────────────────────
// FEED INVENTORY
// ─────────────────────────────────────────────

export const createFeedInventoryInDB = async (data) => {
    try {
        const { itemCode, date, feedTypeId, uomId, quantity, consumedQuantity = 0, status = 'ACTIVE' } = data;
        const query = `
            INSERT INTO hatchery.feed_inventory (item_code, date, feed_type_id, uom_id, quantity, consumed_quantity, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", feed_type_id AS "feedTypeId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, [itemCode, date, feedTypeId, uomId, quantity, consumedQuantity, status]);
        return result.rows[0];
    } catch (error) {
        logger.error(`createFeedInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const getFeedInventoryFromDB = async ({ limit, offset, status } = {}) => {
    try {
        const paginate = limit !== undefined && offset !== undefined;
        const params = [];
        const where = status ? `WHERE fi.status = $${params.push(status)}` : '';
        const select = `
            SELECT
                fi.id, fi.item_code AS "itemCode", TO_CHAR(fi.date, 'YYYY-MM-DD') AS "date", fi.quantity,
                fi.consumed_quantity AS "consumedQuantity", (fi.quantity - fi.consumed_quantity) AS "remainingQuantity", fi.status,
                fi.created_at AS "createdAt", fi.updated_at AS "updatedAt",
                ft.id AS "feedTypeId", ft.name AS "feedTypeName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.feed_inventory fi
            JOIN hatchery.feed_types ft ON ft.id = fi.feed_type_id
            LEFT JOIN hatchery.brands b ON b.id = ft.brand_id
            JOIN hatchery.uom u ON u.id = fi.uom_id
            ${where}
            ORDER BY fi.status ASC, fi.created_at DESC
        `;
        if (paginate) {
            const countResult = await pool.query(`SELECT COUNT(*) FROM hatchery.feed_inventory fi ${where}`, params);
            const dataResult = await pool.query(select + ` LIMIT $${params.push(limit)} OFFSET $${params.push(offset)}`, params);
            return { total: parseInt(countResult.rows[0].count), data: dataResult.rows };
        }
        const dataResult = await pool.query(select, params);
        return dataResult.rows;
    } catch (error) {
        logger.error(`getFeedInventoryFromDB: ${error.message}`);
        throw error;
    }
};

export const getFeedInventoryByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT
                fi.id, fi.item_code AS "itemCode", TO_CHAR(fi.date, 'YYYY-MM-DD') AS "date", fi.quantity,
                fi.consumed_quantity AS "consumedQuantity", (fi.quantity - fi.consumed_quantity) AS "remainingQuantity", fi.status,
                fi.created_at AS "createdAt", fi.updated_at AS "updatedAt",
                ft.id AS "feedTypeId", ft.name AS "feedTypeName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.feed_inventory fi
            JOIN hatchery.feed_types ft ON ft.id = fi.feed_type_id
            LEFT JOIN hatchery.brands b ON b.id = ft.brand_id
            JOIN hatchery.uom u ON u.id = fi.uom_id
            WHERE fi.id = $1
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getFeedInventoryByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateFeedInventoryInDB = async (id, data) => {
    try {
        const fieldMap = {
            itemCode: 'item_code',
            date: 'date',
            feedTypeId: 'feed_type_id',
            uomId: 'uom_id',
            quantity: 'quantity',
            consumedQuantity: 'consumed_quantity',
            status: 'status',
        };
        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }
        if (setClauses.length === 0) return null;
        values.push(id);
        const query = `
            UPDATE hatchery.feed_inventory
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", feed_type_id AS "feedTypeId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`updateFeedInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const deleteFeedInventoryFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM hatchery.feed_inventory WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`deleteFeedInventoryFromDB: ${error.message}`);
        throw error;
    }
};

export const feedInventoryItemCodeExistsInDB = async (itemCode) => {
    try {
        const result = await pool.query(
            'SELECT 1 FROM hatchery.feed_inventory WHERE item_code = $1 LIMIT 1',
            [itemCode]
        );
        return result.rowCount > 0;
    } catch (error) {
        logger.error(`feedInventoryItemCodeExistsInDB: ${error.message}`);
        throw error;
    }
};

// ─────────────────────────────────────────────
// ALGAE CHEMICAL INVENTORY
// ─────────────────────────────────────────────

export const createAlgaeChemicalInventoryInDB = async (data) => {
    try {
        const { itemCode, date, chemicalId, uomId, grade, quantity, consumedQuantity = 0, status = 'ACTIVE' } = data;
        const exists = await checkCrossInventoryItemCode(itemCode);
        if (exists) return { conflict: true };
        const query = `
            INSERT INTO hatchery.algae_chemical_inventory (item_code, date, chemical_id, uom_id, grade, quantity, consumed_quantity, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", chemical_id AS "chemicalId", uom_id AS "uomId",
                grade, quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, [itemCode, date, chemicalId, uomId, grade, quantity, consumedQuantity, status]);
        return result.rows[0];
    } catch (error) {
        logger.error(`createAlgaeChemicalInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const getAlgaeChemicalInventoryFromDB = async ({ limit, offset, status } = {}) => {
    try {
        const paginate = limit !== undefined && offset !== undefined;
        const params = [];
        const where = status ? `WHERE aci.status = $${params.push(status)}` : '';
        const select = `
            SELECT
                aci.id, aci.item_code AS "itemCode", TO_CHAR(aci.date, 'YYYY-MM-DD') AS "date", aci.grade, aci.quantity,
                aci.consumed_quantity AS "consumedQuantity", (aci.quantity - aci.consumed_quantity) AS "remainingQuantity", aci.status,
                aci.created_at AS "createdAt", aci.updated_at AS "updatedAt",
                c.id AS "chemicalId", c.name AS "chemicalName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.algae_chemical_inventory aci
            JOIN hatchery.algae_chemicals c ON c.id = aci.chemical_id
            LEFT JOIN hatchery.brands b ON b.id = c.brand_id
            JOIN hatchery.uom u ON u.id = aci.uom_id
            ${where}
            ORDER BY aci.status ASC, aci.created_at DESC
        `;
        if (paginate) {
            const countResult = await pool.query(`SELECT COUNT(*) FROM hatchery.algae_chemical_inventory aci ${where}`, params);
            const dataResult = await pool.query(select + ` LIMIT $${params.push(limit)} OFFSET $${params.push(offset)}`, params);
            return { total: parseInt(countResult.rows[0].count), data: dataResult.rows };
        }
        const dataResult = await pool.query(select, params);
        return dataResult.rows;
    } catch (error) {
        logger.error(`getAlgaeChemicalInventoryFromDB: ${error.message}`);
        throw error;
    }
};

export const getAlgaeChemicalInventoryByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT
                aci.id, aci.item_code AS "itemCode", TO_CHAR(aci.date, 'YYYY-MM-DD') AS "date", aci.grade, aci.quantity,
                aci.consumed_quantity AS "consumedQuantity", (aci.quantity - aci.consumed_quantity) AS "remainingQuantity", aci.status,
                aci.created_at AS "createdAt", aci.updated_at AS "updatedAt",
                c.id AS "chemicalId", c.name AS "chemicalName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.algae_chemical_inventory aci
            JOIN hatchery.algae_chemicals c ON c.id = aci.chemical_id
            LEFT JOIN hatchery.brands b ON b.id = c.brand_id
            JOIN hatchery.uom u ON u.id = aci.uom_id
            WHERE aci.id = $1
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getAlgaeChemicalInventoryByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateAlgaeChemicalInventoryInDB = async (id, data) => {
    try {
        const fieldMap = {
            itemCode: 'item_code',
            date: 'date',
            chemicalId: 'chemical_id',
            uomId: 'uom_id',
            grade: 'grade',
            quantity: 'quantity',
            consumedQuantity: 'consumed_quantity',
            status: 'status',
        };
        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }
        if (setClauses.length === 0) return null;
        values.push(id);
        const query = `
            UPDATE hatchery.algae_chemical_inventory
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", chemical_id AS "chemicalId", uom_id AS "uomId",
                grade, quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`updateAlgaeChemicalInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const deleteAlgaeChemicalInventoryFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM hatchery.algae_chemical_inventory WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`deleteAlgaeChemicalInventoryFromDB: ${error.message}`);
        throw error;
    }
};

// ─────────────────────────────────────────────
// PROBIOTICS INVENTORY
// ─────────────────────────────────────────────

export const createProbioticsInventoryInDB = async (data) => {
    try {
        const { itemCode, date, probioticId, uomId, quantity, consumedQuantity = 0, status = 'ACTIVE' } = data;
        const exists = await checkCrossInventoryItemCode(itemCode);
        if (exists) return { conflict: true };
        const query = `
            INSERT INTO hatchery.probiotics_inventory (item_code, date, probiotic_id, uom_id, quantity, consumed_quantity, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", probiotic_id AS "probioticId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, [itemCode, date, probioticId, uomId, quantity, consumedQuantity, status]);
        return result.rows[0];
    } catch (error) {
        logger.error(`createProbioticsInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const getProbioticsInventoryFromDB = async ({ limit, offset, status } = {}) => {
    try {
        const paginate = limit !== undefined && offset !== undefined;
        const params = [];
        const where = status ? `WHERE pi.status = $${params.push(status)}` : '';
        const select = `
            SELECT
                pi.id, pi.item_code AS "itemCode", TO_CHAR(pi.date, 'YYYY-MM-DD') AS "date", pi.quantity,
                pi.consumed_quantity AS "consumedQuantity", (pi.quantity - pi.consumed_quantity) AS "remainingQuantity", pi.status,
                pi.created_at AS "createdAt", pi.updated_at AS "updatedAt",
                p.id AS "probioticId", p.name AS "probioticName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.probiotics_inventory pi
            JOIN hatchery.probiotics p ON p.id = pi.probiotic_id
            LEFT JOIN hatchery.brands b ON b.id = p.brand_id
            JOIN hatchery.uom u ON u.id = pi.uom_id
            ${where}
            ORDER BY pi.status ASC, pi.created_at DESC
        `;
        if (paginate) {
            const countResult = await pool.query(`SELECT COUNT(*) FROM hatchery.probiotics_inventory pi ${where}`, params);
            const dataResult = await pool.query(select + ` LIMIT $${params.push(limit)} OFFSET $${params.push(offset)}`, params);
            return { total: parseInt(countResult.rows[0].count), data: dataResult.rows };
        }
        const dataResult = await pool.query(select, params);
        return dataResult.rows;
    } catch (error) {
        logger.error(`getProbioticsInventoryFromDB: ${error.message}`);
        throw error;
    }
};

export const getProbioticsInventoryByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT
                pi.id, pi.item_code AS "itemCode", TO_CHAR(pi.date, 'YYYY-MM-DD') AS "date", pi.quantity,
                pi.consumed_quantity AS "consumedQuantity", (pi.quantity - pi.consumed_quantity) AS "remainingQuantity", pi.status,
                pi.created_at AS "createdAt", pi.updated_at AS "updatedAt",
                p.id AS "probioticId", p.name AS "probioticName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.probiotics_inventory pi
            JOIN hatchery.probiotics p ON p.id = pi.probiotic_id
            LEFT JOIN hatchery.brands b ON b.id = p.brand_id
            JOIN hatchery.uom u ON u.id = pi.uom_id
            WHERE pi.id = $1
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getProbioticsInventoryByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateProbioticsInventoryInDB = async (id, data) => {
    try {
        const fieldMap = {
            itemCode: 'item_code',
            date: 'date',
            probioticId: 'probiotic_id',
            uomId: 'uom_id',
            quantity: 'quantity',
            consumedQuantity: 'consumed_quantity',
            status: 'status',
        };
        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }
        if (setClauses.length === 0) return null;
        values.push(id);
        const query = `
            UPDATE hatchery.probiotics_inventory
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", probiotic_id AS "probioticId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`updateProbioticsInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const deleteProbioticsInventoryFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM hatchery.probiotics_inventory WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`deleteProbioticsInventoryFromDB: ${error.message}`);
        throw error;
    }
};

// ─────────────────────────────────────────────
// CHEMICALS INVENTORY
// ─────────────────────────────────────────────

export const createChemicalsInventoryInDB = async (data) => {
    try {
        const { itemCode, date, chemicalId, uomId, quantity, consumedQuantity = 0, status = 'ACTIVE' } = data;
        const exists = await checkCrossInventoryItemCode(itemCode);
        if (exists) return { conflict: true };
        const query = `
            INSERT INTO hatchery.chemicals_inventory (item_code, date, chemical_id, uom_id, quantity, consumed_quantity, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", chemical_id AS "chemicalId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, [itemCode, date, chemicalId, uomId, quantity, consumedQuantity, status]);
        return result.rows[0];
    } catch (error) {
        logger.error(`createChemicalsInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const getChemicalsInventoryFromDB = async ({ limit, offset, status } = {}) => {
    try {
        const paginate = limit !== undefined && offset !== undefined;
        const params = [];
        const where = status ? `WHERE ci.status = $${params.push(status)}` : '';
        const select = `
            SELECT
                ci.id, ci.item_code AS "itemCode", TO_CHAR(ci.date, 'YYYY-MM-DD') AS "date", ci.quantity,
                ci.consumed_quantity AS "consumedQuantity", (ci.quantity - ci.consumed_quantity) AS "remainingQuantity", ci.status,
                ci.created_at AS "createdAt", ci.updated_at AS "updatedAt",
                c.id AS "chemicalId", c.name AS "chemicalName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.chemicals_inventory ci
            JOIN hatchery.chemicals c ON c.id = ci.chemical_id
            LEFT JOIN hatchery.brands b ON b.id = c.brand_id
            JOIN hatchery.uom u ON u.id = ci.uom_id
            ${where}
            ORDER BY ci.status ASC, ci.created_at DESC
        `;
        if (paginate) {
            const countResult = await pool.query(`SELECT COUNT(*) FROM hatchery.chemicals_inventory ci ${where}`, params);
            const dataResult = await pool.query(select + ` LIMIT $${params.push(limit)} OFFSET $${params.push(offset)}`, params);
            return { total: parseInt(countResult.rows[0].count), data: dataResult.rows };
        }
        const dataResult = await pool.query(select, params);
        return dataResult.rows;
    } catch (error) {
        logger.error(`getChemicalsInventoryFromDB: ${error.message}`);
        throw error;
    }
};

export const getChemicalsInventoryByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT
                ci.id, ci.item_code AS "itemCode", TO_CHAR(ci.date, 'YYYY-MM-DD') AS "date", ci.quantity,
                ci.consumed_quantity AS "consumedQuantity", (ci.quantity - ci.consumed_quantity) AS "remainingQuantity", ci.status,
                ci.created_at AS "createdAt", ci.updated_at AS "updatedAt",
                c.id AS "chemicalId", c.name AS "chemicalName",
                b.id AS "brandId", b.name AS "brandName",
                u.id AS "uomId", u.name AS "uomName", u.symbol AS "uomSymbol"
            FROM hatchery.chemicals_inventory ci
            JOIN hatchery.chemicals c ON c.id = ci.chemical_id
            LEFT JOIN hatchery.brands b ON b.id = c.brand_id
            JOIN hatchery.uom u ON u.id = ci.uom_id
            WHERE ci.id = $1
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getChemicalsInventoryByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updateChemicalsInventoryInDB = async (id, data) => {
    try {
        const fieldMap = {
            itemCode: 'item_code',
            date: 'date',
            chemicalId: 'chemical_id',
            uomId: 'uom_id',
            quantity: 'quantity',
            consumedQuantity: 'consumed_quantity',
            status: 'status',
        };
        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }
        if (setClauses.length === 0) return null;
        values.push(id);
        const query = `
            UPDATE hatchery.chemicals_inventory
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING
                id, item_code AS "itemCode", TO_CHAR(date, 'YYYY-MM-DD') AS "date", chemical_id AS "chemicalId", uom_id AS "uomId",
                quantity, consumed_quantity AS "consumedQuantity", status,
                created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`updateChemicalsInventoryInDB: ${error.message}`);
        throw error;
    }
};

export const deleteChemicalsInventoryFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM hatchery.chemicals_inventory WHERE id = $1 RETURNING id, item_code AS "itemCode"`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`deleteChemicalsInventoryFromDB: ${error.message}`);
        throw error;
    }
};
