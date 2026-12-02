import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

const addHatcherySessionReadingFromDB = async ({
    tankTransferId,
    sessionId,
    tankId,
    tankName,
    perSpoonCount,
    imgUrl,
    imgUrl1,
    imgUrl2,
    imgUrl3,
    jsonUrl,
    jsonUrl1,
    jsonUrl2,
    jsonUrl3,
    selectedImages,
    noOfSpoons,
    serialNumber,
    quantity,
    tripId
}) => {
    try {
        const query = `
        INSERT INTO hatchery.hatchery_session_readings (
          tank_transfer_id,
          session_id,
          tank_id,
          tank_name,
          per_spoon_count,
          img_url,
          img_url_1,
          img_url_2,
          img_url_3,
          json_url,
          json_url_1,
          json_url_2,
          json_url_3,
          selected_images,
          no_of_spoons,
          serial_number,
          quantity,
          trip_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        RETURNING id, tank_transfer_id AS "hatcheryTankId", session_id AS "sessionId", tank_id AS "tankId", tank_name AS "tankName", per_spoon_count AS "perSpoonCount", img_url AS "imgUrl", img_url_1 AS "imgUrl1", img_url_2 AS "imgUrl2", img_url_3 AS "imgUrl3", json_url AS "jsonUrl", json_url_1 AS "jsonUrl1", json_url_2 AS "jsonUrl2", json_url_3 AS "jsonUrl3", selected_images AS "selectedImages", no_of_spoons AS "noOfSpoons", serial_number AS "serialNumber", quantity AS "quantity", trip_id AS "tripId", created_at AS "createdAt", updated_at AS "updatedAt";
      `;

        const values = [
            tankTransferId,
            sessionId,
            tankId,
            tankName,
            perSpoonCount,
            imgUrl || null,
            imgUrl1 || null,
            imgUrl2 || null,
            imgUrl3 || null,
            jsonUrl || null,
            jsonUrl1 || null,
            jsonUrl2 || null,
            jsonUrl3 || null,
            selectedImages || null,
            noOfSpoons,
            serialNumber,
            quantity,
            tripId || null
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        console.log('Error adding hatchery session reading:', error);
        throw error;
    }
};

const getHatcherySessionReadingsFromDB = async (sessionId) => {
    try {
        const query = `
        SELECT
          id,
          tank_transfer_id as "tankTransferId",
          session_id as "sessionId",
          tank_id as "tankId",
          tank_name as "tankName",
          per_spoon_count as "perSpoonCount",
          img_url as "imgUrl",
          img_url_1 as "imgUrl1",
          img_url_2 as "imgUrl2",
          img_url_3 as "imgUrl3",
          json_url as "jsonUrl",
          json_url_1 as "jsonUrl1",
          json_url_2 as "jsonUrl2",
          json_url_3 as "jsonUrl3",
          selected_images as "selectedImages",
          no_of_spoons as "noOfSpoons",
          serial_number as "serialNumber",
          quantity,
          trip_id as "tripId",
          created_at as "createdAt",
          updated_at as "updatedAt"
        FROM hatchery.hatchery_session_readings
        WHERE session_id = $1
        ORDER BY created_at DESC
      `;

        const result = await pool.query(query, [sessionId]);
        return result.rows;
    } catch (error) {
        logger.error('Error getting hatchery session readings:', error);
        throw error;
    }
};
const getHatcherySessionReadingsByTankIdFromDB = async (sessionId, tankId) => {
    try {
        const query = `
        SELECT
          id,
          tank_transfer_id as "tankTransferId",
          session_id as "sessionId",
          tank_id as "tankId",
          tank_name as "tankName",
          per_spoon_count as "perSpoonCount",
          img_url as "imgUrl",
          img_url_1 as "imgUrl1",
          img_url_2 as "imgUrl2",
          img_url_3 as "imgUrl3",
          json_url as "jsonUrl",
          json_url_1 as "jsonUrl1",
          json_url_2 as "jsonUrl2",
          json_url_3 as "jsonUrl3",
          selected_images as "selectedImages",
          no_of_spoons as "noOfSpoons",
          serial_number as "serialNumber",
          quantity,
          trip_id as "tripId",
          created_at as "createdAt",
          updated_at as "updatedAt"
        FROM hatchery.hatchery_session_readings
        WHERE session_id = $1 AND tank_id = $2
        ORDER BY created_at DESC
      `;

        const result = await pool.query(query, [sessionId, tankId]);
        return result.rows;
    } catch (error) {
        logger.error('Error getting hatchery session readings:', error);
        throw error;
    }
};

const getHatcherySessionReadingByIdFromDB = async (id) => {
    try {
        const query = `
        SELECT
          id,
          tank_transfer_id as "tankTransferId",
          session_id as "sessionId",
          tank_id as "tankId",
          tank_name as "tankName",
          per_spoon_count as "perSpoonCount",
          img_url as "imgUrl",
          img_url_1 as "imgUrl1",
          img_url_2 as "imgUrl2",
          img_url_3 as "imgUrl3",
          json_url as "jsonUrl",
          json_url_1 as "jsonUrl1",
          json_url_2 as "jsonUrl2",
          json_url_3 as "jsonUrl3",
          selected_images as "selectedImages",
          no_of_spoons as "noOfSpoons",
          serial_number as "serialNumber",
          quantity,
          trip_id as "tripId",
          created_at as "createdAt",
          updated_at as "updatedAt"
        FROM hatchery.hatchery_session_readings
        WHERE id = $1
      `;

        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error('Error getting hatchery session reading by ID:', error);
        throw error;
    }
};

const deleteHatcherySessionReadingFromDB = async (id) => {
    try {
        const query = 'DELETE FROM hatchery.hatchery_session_readings WHERE id = $1 RETURNING id';

        const result = await pool.query(query, [id]);
        return result.rowCount > 0;
    } catch (error) {
        logger.error('Error deleting hatchery session reading:', error);
        throw error;
    }
};

const updateHatcherySessionReadingFromDB = async (id, updates) => {
    try {
        const {
            tankTransferId,
            tankId,
            tankName,
            perSpoonCount,
            imgUrl,
            imgUrl1,
            imgUrl2,
            imgUrl3,
            jsonUrl,
            jsonUrl1,
            jsonUrl2,
            jsonUrl3,
            selectedImages,
            noOfSpoons,
            serialNumber,
            quantity,
            tripId
        } = updates;

        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (tankTransferId !== undefined) {
            setClauses.push(`tank_transfer_id = $${paramIndex++}`);
            values.push(tankTransferId);
        }

        if (tankId !== undefined) {
            setClauses.push(`tank_id = $${paramIndex++}`);
            values.push(tankId);
        }

        if (tankName !== undefined) {
            setClauses.push(`tank_name = $${paramIndex++}`);
            values.push(tankName);
        }

        if (perSpoonCount !== undefined) {
            setClauses.push(`per_spoon_count = $${paramIndex++}`);
            values.push(perSpoonCount);
        }

        if (imgUrl !== undefined) {
            setClauses.push(`img_url = $${paramIndex++}`);
            values.push(imgUrl);
        }

        if (imgUrl1 !== undefined) {
            setClauses.push(`img_url_1 = $${paramIndex++}`);
            values.push(imgUrl1);
        }

        if (imgUrl2 !== undefined) {
            setClauses.push(`img_url_2 = $${paramIndex++}`);
            values.push(imgUrl2);
        }

        if (imgUrl3 !== undefined) {
            setClauses.push(`img_url_3 = $${paramIndex++}`);
            values.push(imgUrl3);
        }

        if (jsonUrl !== undefined) {
            setClauses.push(`json_url = $${paramIndex++}`);
            values.push(jsonUrl);
        }

        if (jsonUrl1 !== undefined) {
            setClauses.push(`json_url_1 = $${paramIndex++}`);
            values.push(jsonUrl1);
        }

        if (jsonUrl2 !== undefined) {
            setClauses.push(`json_url_2 = $${paramIndex++}`);
            values.push(jsonUrl2);
        }

        if (jsonUrl3 !== undefined) {
            setClauses.push(`json_url_3 = $${paramIndex++}`);
            values.push(jsonUrl3);
        }

        if (selectedImages !== undefined) {
            setClauses.push(`selected_images = $${paramIndex++}`);
            values.push(selectedImages);
        }

        if (noOfSpoons !== undefined) {
            setClauses.push(`no_of_spoons = $${paramIndex++}`);
            values.push(noOfSpoons);
        }

        if (serialNumber !== undefined) {
            setClauses.push(`serial_number = $${paramIndex++}`);
            values.push(serialNumber);
        }

        if (quantity !== undefined) {
            setClauses.push(`quantity = $${paramIndex++}`);
            values.push(quantity);
        }

        if (tripId !== undefined) {
            setClauses.push(`trip_id = $${paramIndex++}`);
            values.push(tripId);
        }

        if (setClauses.length === 0) {
            throw new Error('No valid fields to update');
        }

        // Always update the updated_at timestamp
        setClauses.push(`updated_at = NOW()`);

        const query = `
        UPDATE hatchery.hatchery_session_readings
        SET ${setClauses.join(', ')}
        WHERE id = $${paramIndex}
        RETURNING *
      `;
        values.push(id);

        const { rows } = await pool.query(query, values);
        if (rows.length === 0) {
            throw new Error('Reading not found');
        }

        // Transform the response to match the same camelCase keys
        const result = rows[0];
        return {
            id: result.id,
            tankTransferId: result.tank_transfer_id,
            sessionId: result.session_id,
            tankId: result.tank_id,
            tankName: result.tank_name,
            perSpoonCount: result.per_spoon_count,
            imgUrl: result.img_url,
            imgUrl1: result.img_url_1,
            imgUrl2: result.img_url_2,
            imgUrl3: result.img_url_3,
            jsonUrl: result.json_url,
            jsonUrl1: result.json_url_1,
            jsonUrl2: result.json_url_2,
            jsonUrl3: result.json_url_3,
            selectedImages: result.selected_images,
            noOfSpoons: result.no_of_spoons,
            serialNumber: result.serial_number,
            quantity: result.quantity,
            tripId: result.trip_id,
            createdAt: result.created_at,
            updatedAt: result.updated_at
        };
    } catch (error) {
        logger.error('Error updating hatchery session reading:', error);
        throw error;
    }
};

export {
    addHatcherySessionReadingFromDB,
    getHatcherySessionReadingsFromDB,
    getHatcherySessionReadingByIdFromDB,
    updateHatcherySessionReadingFromDB,
    deleteHatcherySessionReadingFromDB,
    getHatcherySessionReadingsByTankIdFromDB
};
