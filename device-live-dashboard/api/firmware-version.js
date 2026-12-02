import express from 'express';
const { Router } = express;
import multer from 'multer';
import FormData from 'form-data';
import fetch from 'node-fetch';
import fs from 'fs/promises';
import { logger } from '../interfaces/logger.js';
import { pool } from '../interfaces/db/db_context.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import {
    createFirmwareVersion as createFirmwareVersionFromDB,
    getFirmwareVersions as getFirmwareVersionsFromDB,
    updateFirmwareVersion as updateFirmwareVersionFromDB,
    getLatestFirmwareVersions as getLatestFirmwareVersionsFromDB
} from '../interfaces/db/firmware_version_control.js';

const router = Router();
const upload = multer({ dest: 'uploads/' });

const FILEUPLOAD_URL = process.env.FILEUPLOAD_URL || 'http://localhost:9090';

const uploadBinToStorage = async (file) => {
    const form = new FormData();
    const fileBuffer = await fs.readFile(file.path);
    form.append('file', fileBuffer, { filename: file.originalname });
    form.append('path', 'firmware');

    const response = await fetch(`${FILEUPLOAD_URL}/upload`, {
        method: 'POST',
        body: form,
        headers: form.getHeaders()
    });

    const data = await response.json();
    await fs.unlink(file.path);

    if (!data.filename) {
        throw new Error('File upload failed');
    }
    return data.filename.replace('https://', 'http://');
};

// POST - Create firmware version with bin file upload
router.post('/', authenticateUser, logUserActivity, upload.single('binfile'), async (req, res) => {
    try {
        const { version, stable, release_notes, device_type, product_type } = req.body;

        if (!version || !device_type) {
            return res.status(400).send({ error: 'Missing required fields: version, device_type' });
        }

        let binfileUrl = null;
        if (req.file) {
            binfileUrl = await uploadBinToStorage(req.file);
        }

        const result = await createFirmwareVersionFromDB({
            version,
            stable: stable === 'true' || stable === true,
            release_notes,
            binfile: binfileUrl,
            device_type,
            product_type
        });

        res.status(200).send({ message: 'Firmware version created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error while creating firmware version' });
    }
});

// GET - Firmware versions
// No filters → latest version per product_type+device_type with stable fallback and history
// With filters (id, device_type, product_type, stable) → filtered list
router.get('/', async (req, res) => {
    try {
        const { id, device_type, product_type, stable } = req.query;
        const hasFilters = id || device_type || product_type || stable !== undefined;

        if (!hasFilters) {
            const result = await getLatestFirmwareVersionsFromDB();
            return res.status(200).send(result);
        }

        const filters = {
            id,
            device_type,
            product_type,
            stable: stable !== undefined ? stable === 'true' : undefined
        };

        const result = await getFirmwareVersionsFromDB(filters);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error while fetching firmware versions' });
    }
});

// PUT - Update firmware version (with optional new bin file)
router.put('/:id', authenticateUser, logUserActivity, upload.single('binfile'), async (req, res) => {
    try {
        const { id } = req.params;
        const { version, stable, release_notes, device_type, product_type } = req.body;

        if (!id) {
            return res.status(400).send({ error: 'Missing required parameter: id' });
        }

        const updateData = {};
        if (version !== undefined) updateData.version = version;
        if (stable !== undefined) updateData.stable = stable === 'true' || stable === true;
        if (release_notes !== undefined) updateData.release_notes = release_notes;
        if (device_type !== undefined) updateData.device_type = device_type;
        if (product_type !== undefined) updateData.product_type = product_type;

        if (req.file) {
            updateData.binfile = await uploadBinToStorage(req.file);
        }

        if (Object.keys(updateData).length === 0) {
            return res.status(400).send({ error: 'No fields to update' });
        }

        const result = await updateFirmwareVersionFromDB(id, updateData);
        res.status(200).send({ message: 'Firmware version updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return res.status(404).send({ error: error.message });
        }
        res.status(500).send({ error: 'Internal server error while updating firmware version' });
    }
});

// ==================== Master CRUD (Product Type & Device Type) ====================

const MASTER_TABLES = {
    product_type: {
        table: 'dc.product_type',
        requiredFields: ['name'],
        updatableFields: ['name'],
        label: 'Product type'
    },
    device_type: {
        table: 'dc.devicetype',
        requiredFields: ['name', 'product_type_id'],
        updatableFields: ['name', 'product_type_id'],
        label: 'Device type',
        joinQuery: `SELECT dt.*, pt.name as product_type_name FROM dc.devicetype dt LEFT JOIN dc.product_type pt ON dt.product_type_id = pt.id`,
        filterFields: ['id', 'product_type_id'],
        filterPrefix: 'dt'
    }
};

// POST - Create master record
router.post('/master', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { type, ...fields } = req.body;
        const config = MASTER_TABLES[type];
        if (!config) return res.status(400).send({ error: 'Invalid type. Use: product_type or device_type' });

        const missing = config.requiredFields.filter(f => !fields[f]);
        if (missing.length > 0) return res.status(400).send({ error: `Missing required fields: ${missing.join(', ')}` });

        const columns = config.requiredFields.filter(f => fields[f] !== undefined);
        const values = columns.map(f => fields[f]);
        const placeholders = columns.map((_, i) => `$${i + 1}`);

        const result = await pool.query(
            `INSERT INTO ${config.table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`, values
        );
        res.status(200).send({ message: `${config.label} created`, data: result.rows[0] });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: `Error creating record` });
    }
});

// GET - Get master records
router.get('/master', async (req, res) => {
    try {
        const { type, id, product_type_id } = req.query;

        // If no type specified, return all product types with their device types
        if (!type) {
            const result = await pool.query(`
                SELECT pt.id as product_type_id, pt.name as product_type_name, pt.created_at as product_type_created_at,
                       dt.id as device_type_id, dt.name as device_type_name, dt.created_at as device_type_created_at
                FROM dc.product_type pt
                LEFT JOIN dc.devicetype dt ON dt.product_type_id = pt.id
                ORDER BY pt.name, dt.name
            `);

            const grouped = {};
            for (const row of result.rows) {
                const key = row.product_type_id;
                if (!grouped[key]) {
                    grouped[key] = {
                        id: row.product_type_id,
                        name: row.product_type_name,
                        created_at: row.product_type_created_at,
                        device_types: []
                    };
                }
                if (row.device_type_id) {
                    grouped[key].device_types.push({
                        id: row.device_type_id,
                        name: row.device_type_name,
                        created_at: row.device_type_created_at
                    });
                }
            }
            return res.status(200).send(Object.values(grouped));
        }

        const config = MASTER_TABLES[type];
        if (!config) return res.status(400).send({ error: 'Invalid type. Use: product_type or device_type' });

        let query = config.joinQuery || `SELECT * FROM ${config.table}`;
        const whereClauses = [];
        const values = [];
        let paramIndex = 1;
        const prefix = config.filterPrefix ? `${config.filterPrefix}.` : '';

        if (id) { whereClauses.push(`${prefix}id = $${paramIndex++}`); values.push(id); }
        if (product_type_id && config.filterFields?.includes('product_type_id')) {
            whereClauses.push(`${prefix}product_type_id = $${paramIndex++}`); values.push(product_type_id);
        }

        if (whereClauses.length > 0) query += ` WHERE ${whereClauses.join(' AND ')}`;
        query += ` ORDER BY ${prefix}created_at DESC`;

        const result = await pool.query(query, values);

        // Group device_type results by product_type
        if (type === 'device_type') {
            const grouped = {};
            for (const row of result.rows) {
                const key = row.product_type_id;
                if (!grouped[key]) {
                    grouped[key] = {
                        product_type_id: row.product_type_id,
                        product_type_name: row.product_type_name,
                        device_types: []
                    };
                }
                grouped[key].device_types.push({
                    id: row.id,
                    name: row.name,
                    created_at: row.created_at
                });
            }
            return res.status(200).send(Object.values(grouped));
        }

        res.status(200).send(result.rows);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: `Error fetching records` });
    }
});

// PUT - Update master record
router.put('/master/:id', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { id } = req.params;
        const { type, ...fields } = req.body;
        const config = MASTER_TABLES[type];
        if (!config) return res.status(400).send({ error: 'Invalid type. Use: product_type or device_type' });

        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        for (const field of config.updatableFields) {
            if (fields[field] !== undefined) {
                setClauses.push(`${field} = $${paramIndex++}`);
                values.push(fields[field]);
            }
        }

        if (setClauses.length === 0) return res.status(400).send({ error: 'No fields to update' });

        values.push(id);
        const result = await pool.query(
            `UPDATE ${config.table} SET ${setClauses.join(', ')} WHERE id = $${paramIndex} RETURNING *`, values
        );
        if (result.rows.length === 0) return res.status(404).send({ error: `${config.label} not found` });
        res.status(200).send({ message: `${config.label} updated`, data: result.rows[0] });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: `Error updating record` });
    }
});

// DELETE - Delete master record
router.delete('/master/:id', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { id } = req.params;
        const { type } = req.query;
        const config = MASTER_TABLES[type];
        if (!config) return res.status(400).send({ error: 'Invalid type. Use: product_type or device_type' });

        const result = await pool.query(
            `DELETE FROM ${config.table} WHERE id = $1 RETURNING *`, [id]
        );
        if (result.rows.length === 0) return res.status(404).send({ error: `${config.label} not found` });
        res.status(200).send({ message: `${config.label} deleted`, data: result.rows[0] });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: `Error deleting record` });
    }
});

export default router;
