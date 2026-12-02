import { pool } from './db_context.js';
import { logger } from '../logger.js';

export const createAquaBotProposal = async (data) => {
    const {
        name,
        farm_name,
        country_code,
        national_number,
        language,
        area_ha,
        total_trip_m,
        proposal_pdf_url,
        file_url
    } = data;

    const client = await pool.connect();
    try {
        const result = await client.query(
            `INSERT INTO dc.aquabot_proposals
                (name, farm_name, country_code, national_number, language, area_ha, total_trip_m, proposal_pdf_url, file_url)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *;`,
            [name, farm_name, country_code, national_number, language, area_ha, total_trip_m, proposal_pdf_url, file_url]
        );
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating aquabot proposal:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getAquaBotProposals = async (filters = {}) => {
    const { id, farm_name, language, whatsapp_sent, limit, offset } = filters;

    let query = `SELECT * FROM dc.aquabot_proposals`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`id = $${paramIndex++}`);
        values.push(id);
    }
    if (farm_name) {
        whereClauses.push(`farm_name ILIKE $${paramIndex++}`);
        values.push(`%${farm_name}%`);
    }
    if (language) {
        whereClauses.push(`language = $${paramIndex++}`);
        values.push(language);
    }
    if (whatsapp_sent !== undefined) {
        whereClauses.push(`whatsapp_sent = $${paramIndex++}`);
        values.push(whatsapp_sent);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` ORDER BY created_at DESC`;

    if (limit) {
        query += ` LIMIT $${paramIndex++}`;
        values.push(limit);
    }
    if (offset) {
        query += ` OFFSET $${paramIndex++}`;
        values.push(offset);
    }

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching aquabot proposals:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateAquaBotProposalRemarks = async (id, remarks) => {
    const client = await pool.connect();
    try {
        const result = await client.query(
            `UPDATE dc.aquabot_proposals
             SET remarks = $1
             WHERE id = $2
             RETURNING *;`,
            [remarks, id]
        );
        return result.rows[0];
    } catch (error) {
        logger.error('Error updating aquabot proposal remarks:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateAquaBotProposalWhatsAppStatus = async (id, { whatsapp_message_id, whatsapp_sent }) => {
    const client = await pool.connect();
    try {
        const result = await client.query(
            `UPDATE dc.aquabot_proposals
             SET whatsapp_message_id = $1, whatsapp_sent = $2
             WHERE id = $3
             RETURNING *;`,
            [whatsapp_message_id || null, whatsapp_sent || false, id]
        );
        return result.rows[0];
    } catch (error) {
        logger.error('Error updating aquabot proposal WhatsApp status:', error);
        throw error;
    } finally {
        client.release();
    }
};
