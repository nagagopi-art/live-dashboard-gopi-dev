import { pool } from './db_context.js';
import { logger } from '../logger.js';

// Create new feed monitoring settings
export const createFeedMonSettingsDB = async (settingsData) => {
    try {
        const {
            farm_id,
            pond_id,
            pond_name,
            feedmon_name,
            feedmon_id,
            feedmon_mac_id,
            zone_id,
            feed_limit,
            feeding_mode,
            feed_rate,
            feed_interval,
            esf,
            feed_type,
            feed_start_time,
            feed_end_time,
            pause_start_time,
            pause_end_time
        } = settingsData;

        // Validate required fields
        if (!farm_id || !pond_id || !pond_name || !feedmon_name || !feedmon_id ||
            !feedmon_mac_id || !zone_id || feed_limit === undefined || !feeding_mode ||
            feed_rate === undefined || feed_interval === undefined || esf === undefined ||
            feed_type === undefined || feed_start_time === undefined ||
            feed_end_time === undefined || pause_start_time === undefined ||
            pause_end_time === undefined) {
            throw new Error('Missing required fields');
        }

        const query = `
            INSERT INTO bo.feedmon_settings (
                farm_id, pond_id, pond_name, feedmon_name, feedmon_id, feedmon_mac_id,
                zone_id, feed_limit, feeding_mode, feed_rate, feed_interval, esf,
                feed_type, feed_start_time, feed_end_time, pause_start_time, pause_end_time
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
            RETURNING 
             id, farm_id AS "farmId", pond_id AS "pondId", pond_name AS "pondName", feedmon_name AS "feedmonName", feedmon_id AS "feedmonId", feedmon_mac_id AS "feedmonMacId",
             zone_id AS "zoneId", feed_limit AS "feedLimit", feeding_mode AS "feedingMode", feed_rate AS "feedRate", feed_interval AS "feedInterval", esf AS "esf",
             feed_type AS "feedType", feed_start_time AS "feedStartTime", feed_end_time AS "feedEndTime", pause_start_time AS "pauseStartTime", pause_end_time AS "pauseEndTime",
             created_at AS "createdAt", updated_at AS "updatedAt"
        `;

        const values = [
            farm_id, pond_id, pond_name, feedmon_name, feedmon_id, feedmon_mac_id,
            zone_id, feed_limit, feeding_mode, feed_rate, feed_interval, esf,
            feed_type, feed_start_time, feed_end_time, pause_start_time, pause_end_time
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in createFeedMonSettings: ${error.message}`);
        throw error;
    }
};

// Get feed monitoring settings by ID
export const getFeedMonSettings = async (id) => {
    try {
        const query = 'SELECT * FROM bo.feedmon_settings WHERE id = $1';
        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in getFeedMonSettings: ${error.message}`);
        throw error;
    }
};

// Update feed monitoring settings
export const updateFeedMonSettings = async (id, updates) => {
    try {
        // Build the SET clause dynamically based on provided fields
        const setClause = Object.keys(updates)
            .map((key, index) => `${key} = $${index + 1}`)
            .join(', ');

        // Add updated_at to the updates with proper timestamp
        const updatesWithTimestamp = {
            ...updates
        };

        const values = Object.values(updates);
        const timestamp = new Date();
        values.push(timestamp); // Add updated_at timestamp
        values.push(id); // Add id for the WHERE clause

        const query = `
            UPDATE bo.feedmon_settings
            SET ${setClause}, updated_at = $${values.length - 1}::timestamp with time zone
            WHERE id = $${values.length}
            RETURNING 
             id, farm_id AS "farmId", pond_id AS "pondId", pond_name AS "pondName", feedmon_name AS "feedmonName", feedmon_id AS "feedmonId", feedmon_mac_id AS "feedmonMacId",
             zone_id AS "zoneId", feed_limit AS "feedLimit", feeding_mode AS "feedingMode", feed_rate AS "feedRate", feed_interval AS "feedInterval", esf AS "esf",
             feed_type AS "feedType", feed_start_time AS "feedStartTime", feed_end_time AS "feedEndTime", pause_start_time AS "pauseStartTime", pause_end_time AS "pauseEndTime",
             created_at AS "createdAt", updated_at AS "updatedAt";
        `;

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in updateFeedMonSettings: ${error.message}`);
        throw error;
    }
};

// Delete feed monitoring settings
export const deleteFeedMonSettings = async (id) => {
    try {
        const query = 'DELETE FROM bo.feedmon_settings WHERE id = $1 RETURNING *';
        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in deleteFeedMonSettings: ${error.message}`);
        throw error;
    }
};

// Get all feed monitoring settings for a farm
export const getAllFeedMonSettings = async (farmId) => {
    try {
        const query = 'SELECT * FROM bo.feedmon_settings' + (farmId ? ' WHERE farm_id = $1' : '');
        const params = farmId ? [farmId] : [];
        const result = await pool.query(query, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getAllFeedMonSettings: ${error.message}`);
        throw error;
    }
};

// Get all feed monitoring settings in cron job format
export const getFeedMonSettingsForCron = async () => {
    try {
        const query = 'SELECT * FROM bo.feedmon_settings';
        const result = await pool.query(query);

        // Get tomorrow's date in YYYY-MM-DD format
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowFormatted = tomorrow.toISOString().split('T')[0];

        return result.rows.map(item => ({
            date: tomorrowFormatted,
            tenantId: 'ax',
            feedTypeId: 0,
            zoneId: item.zone_id,
            farmId: item.farm_id,
            mode: 'hydrophone',
            pondId: item.pond_id,
            pondName: item.pond_name,
            totalFeed: item.feed_limit,
            feedRate: item.feed_rate,
            esf: item.esf,
            feedInterval: item.feed_interval,
            slots: [{
                startTime: item.feed_start_time,
                endTime: item.feed_end_time
            }]
        }));
    } catch (error) {
        logger.error(`Error in getFeedMonSettingsForCron: ${error.message}`);
        throw error;
    }
};

export const getFeedMonSettingsByFarmDB = async (farmId) => {
    try {
        const query = `
            SELECT * 
            FROM bo.feedmon_settings 
            WHERE farm_id = $1 
            ORDER BY created_at DESC
        `;
        const result = await pool.query(query, [farmId]);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getFeedMonSettingsByFarmDB: ${error.message}`);
        throw error;
    }
};

// Get feed monitoring settings by zone ID
export const getFeedMonSettingsByZoneId = async (zoneId) => {
    try {
        const query = `
            SELECT 
                feed_start_time as "feedStartTime",
                feed_end_time as "feedEndTime",
                pause_start_time as "pauseStartTime",
                pause_end_time as "pauseEndTime",
                esf,
                feed_interval as "feedInterval",
                feed_rate as "feedRate"
            FROM bo.feedmon_settings 
            WHERE feedmon_id = $1
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const result = await pool.query(query, [zoneId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in getFeedMonSettingsByZoneId: ${error.message}`);
        throw error;
    }
};

export const createFeedMonMedia = async (mediaData) => {
    try {
        const { feedmonLocationId, mediaUrl, mediaType, epoch } = mediaData;

        const query = `
            INSERT INTO bo.feedmon_media (
                feedmon_location_id, media_url, media_type, epoch
            )
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (feedmon_location_id)
            DO UPDATE SET
                media_url = EXCLUDED.media_url,
                media_type = EXCLUDED.media_type,
                epoch = EXCLUDED.epoch,
                updated_at = NOW()
            RETURNING *;
        `;

        const values = [feedmonLocationId, mediaUrl, mediaType, epoch];
        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in createFeedMonMedia: ${error.message}`);
        throw error;
    }
};

export const getFeedMonMediaByLocationId = async (feedmonLocationId) => {
    try {
        const query = `
            SELECT 
                feedmon_location_id AS "feedmonLocationId",
                media_url AS "mediaUrl",
                media_type AS "mediaType",
                epoch,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.feedmon_media
            WHERE feedmon_location_id = $1;
        `;

        const result = await pool.query(query, [feedmonLocationId]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error in getFeedMonMediaByLocationId: ${error.message}`);
        throw error;
    }
};
