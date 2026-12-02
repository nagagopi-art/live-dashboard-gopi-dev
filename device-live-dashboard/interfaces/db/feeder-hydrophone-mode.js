import { pool } from './db_context.js';
import { logger } from '../logger.js';
import { FEEDER_MODE } from '../../enum.js'
export const createHydrophoneFeedTemplateToDB = async (name, farmId, refreshTime = 0, increasePercentage = 0, feedType = '') => {
    try {
        const sql = `
            INSERT INTO bo.Hydrophone_feed_template (name, farm_id, refresh_time, increase_percentage, feed_type)
            VALUES ('${name}', '${farmId}', ${refreshTime}, ${increasePercentage}, '${feedType}')
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createHydrophoneFeedTemplatev2ToDB = async (data) => {
    try {
        const {
            name,
            farm_id,
            increase_percentage = null,
            episode_duration = null,
            break_duration = null,
            initial_cycle_spin_duration = null,
            initial_cycle_interval_duration = null,
            cycle_threshold = null,
            calling_threshold = null,
            min_cycle_interval = null,
            min_spin_time = null,
            max_spin_time = null,
            calling_spin_duration = null,
            calling_interval = null,
            control_algorithm = null
        } = data;

        const sql = `
            INSERT INTO bo.hydrophone_feed_template_v2 (
                name, 
                farm_id, 
                increase_percentage, 
                episode_duration, 
                break_duration, 
                initial_cycle_spin_duration, 
                initial_cycle_interval_duration, 
                cycle_threshold, 
                calling_threshold, 
                min_cycle_interval, 
                min_spin_time, 
                max_spin_time, 
                calling_spin_duration, 
                calling_interval, 
                control_algorithm,
                created_at,
                updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())
            RETURNING 
                id,
                farm_id AS "farmId",
                name,
                increase_percentage AS "increasePercentage",
                episode_duration AS "episodeDuration",
                break_duration AS "breakDuration",
                initial_cycle_spin_duration AS "initialCycleSpinDuration",
                initial_cycle_interval_duration AS "initialCycleIntervalDuration",
                cycle_threshold AS "cycleThreshold",
                calling_threshold AS "callingThreshold",
                min_cycle_interval AS "minCycleInterval",
                min_spin_time AS "minSpinTime",
                max_spin_time AS "maxSpinTime",
                calling_spin_duration AS "callingSpinDuration",
                calling_interval AS "callingInterval",
                control_algorithm AS "controlAlgorithm",
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        const result = await pool.query(sql, [
            name,
            farm_id,
            increase_percentage,
            episode_duration,
            break_duration,
            initial_cycle_spin_duration,
            initial_cycle_interval_duration,
            cycle_threshold,
            calling_threshold,
            min_cycle_interval,
            min_spin_time,
            max_spin_time,
            calling_spin_duration,
            calling_interval,
            control_algorithm ? JSON.stringify(control_algorithm) : null
        ]);

        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHydrophoneFeedTemplateInDB = async (templateId, updates) => {
    try {
        const fieldMapping = {
            farmId: 'farm_id',
            name: 'name',
            refreshTime: 'refresh_time',
            increasePercentage: 'increase_percentage',
            feedType: 'feed_type'
        };

        // Build SET clause dynamically
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);

        const sql = `
            UPDATE bo.Hydrophone_feed_template
            SET ${setClause}
            WHERE id = $${fields.length + 1}
            RETURNING *;
        `;
        const result = await pool.query(sql, [...values, templateId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Delete Hydrophone Feed Template and its slots
export const deleteHydrophoneFeedTemplateInDB = async (templateId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots associated with the template
        const deleteSlotsSql = `
            DELETE FROM bo.Hydrophone_feed_template_slot WHERE template_id = $1;
        `;
        await client.query(deleteSlotsSql, [templateId]);

        // Delete the template itself
        const deleteTemplateSql = `
            DELETE FROM bo.Hydrophone_feed_template WHERE id = $1 RETURNING *;
        `;
        const result = await client.query(deleteTemplateSql, [templateId]);

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const createHydrophoneFeedTemplateSlotsToDB = async (templateId, startTime, endTime) => {
    try {
        const sql = `
            INSERT INTO bo.Hydrophone_feed_template_slot (template_id, start_time, end_time) 
            VALUES ( ${templateId},  ${startTime}, ${endTime})
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createHydrophoneFeedTemplateSlotsv2ToDB = async (templateId, startTime, endTime) => {
    try {
        const sql = `
            INSERT INTO bo.hydrophone_feed_template_slot_v2 (template_id, start_time, end_time) 
            VALUES ( ${templateId},  ${startTime}, ${endTime})
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHydrophoneTemplateSlotv2InDB = async (id, updates) => {
    try {
        const fieldMapping = {
            templateId: 'template_id',
            startTime: 'start_time',
            endTime: 'end_time'
        };
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);
        const sql = `
            UPDATE bo.hydrophone_feed_template_slot_v2
            SET ${setClause}
            WHERE id = $${fields.length + 1}
            RETURNING *;
        `;
        const result = await pool.query(sql, [...values, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHydrophoneTemplateSlotInDB = async (id, updates) => {
    try {
        const fieldMapping = {
            templateId: 'template_id',
            startTime: 'start_time',
            endTime: 'end_time'
        };
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);
        const sql = `
            UPDATE bo.Hydrophone_feed_template_slot
            SET ${setClause}
            WHERE id = $${fields.length + 1}
            RETURNING *;
        `;
        const result = await pool.query(sql, [...values, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};



export const getHydrophoneTemplateSlotsFromDB = async (templateId) => {
    try {
        const sql = `
            SELECT 
                id,
                template_id AS "templateId", 
                start_time AS "startTime", 
                end_time AS "endTime", 
                created_at AS "createdAt" 
            FROM bo.Hydrophone_feed_template_slot 
            WHERE template_id = ${templateId};
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getHydrophoneTemplateSlotsv2FromDB = async (templateId) => {
    try {
        const sql = `
            SELECT 
                id,
                template_id AS "templateId", 
                start_time AS "startTime", 
                end_time AS "endTime", 
                created_at AS "createdAt" 
            FROM bo.hydrophone_feed_template_slot_v2 
            WHERE template_id = ${templateId};
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const createHydrophoneFeedTemplatePondToDB = async (tenantId, templateId, pond, date) => {
    try {
        const sql = `
            INSERT INTO bo.Hydrophone_feed_template_slot_pond (
                tenant_id, template_id, pond_id, pond_name, 
                total_feed, start_feed, date
            )
            VALUES (
                '${tenantId}', ${templateId}, '${pond.pondId}', 
                '${pond.pondName}', ${pond.totalFeed}, ${pond.startFeed}, 
                '${date}'
            )
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createHydrophoneFeedTemplateFeedersToDB = async (feeders, pondScheduleId, tenantId, date) => {
    try {
        const values = feeders.map(feeder =>
            `('${feeder.feederId}', ${pondScheduleId}, '${tenantId}', 
              ${feeder.totalFeed}, ${feeder.startFeed}, true, '${date}')`
        ).join(',');

        const sql = `
            INSERT INTO bo.Hydrophone_feed_template_slot_feeder (
                feeder_id, pond_schedule_id, tenant_id, 
                total_feed, start_feed, is_active, date
            )
            VALUES ${values}
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createHydrophoneScheduleToDB = async (schedule) => {

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Create main schedule entry
        const scheduleSql = `
                INSERT INTO bo.schedule_Hydrophone_feed 
                (tenant_id,zone_id, farm_id, pond_id, pond_name, total_feed, feed_rate, 
                 feed_interval, esf, date)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                RETURNING *;
            `;
        const scheduleResult = await client.query(scheduleSql, [
            schedule.tenantId,
            schedule.zoneId,
            schedule.farmId,
            schedule.pondId,
            schedule.pondName,
            schedule.totalFeed,
            schedule.feedRate,
            schedule.feedInterval,
            schedule.esf,
            schedule.date
        ]);
        const scheduleId = scheduleResult.rows[0].id;

        // 2. Create slot entries
        const slotValues = schedule.slots.map(slot =>
            `(${scheduleId}, ${slot.startTime}, ${slot.endTime})`
        ).join(',');

        const slotsSql = `
                INSERT INTO bo.schedule_Hydrophone_feed_slot 
                (schedule_Hydrophone_feed_id, start_time, end_time)
                VALUES ${slotValues}
                RETURNING *;
            `;
        const slotsResult = await client.query(slotsSql);

        const hydrophoneFeedsValues = schedule.feederIds.map(f => `(
            '${schedule.tenantId}',
            '${schedule.pondId}',
            '${FEEDER_MODE.HYDROPHONE}',
            '${schedule.zoneId}',
            '${f}',
            '${schedule.date}'
        )`).join(',');
        // 3. Update feeder mode
        const feederModeSql = `
                INSERT INTO bo.feeder_mode (tenant_id, pond_id, mode,zone_id, feeder_location_id,date)
                VALUES ${hydrophoneFeedsValues}
                ON CONFLICT (feeder_location_id,date)
                DO UPDATE SET mode = EXCLUDED.mode, updated_at = CURRENT_TIMESTAMP,zone_id = EXCLUDED.zone_id
                RETURNING *;
            `;
        await client.query(feederModeSql);

        await client.query('COMMIT');
        return {
            schedule: scheduleResult.rows[0],
            slots: slotsResult.rows
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

};

export const getHydrophoneTemplatesFromDB = async (farmId) => {
    try {
        const sql = `
        SELECT 
            id,
            farm_id AS "farmId",
            name,
            refresh_time AS "refreshTime",
            increase_percentage AS "increasePercentage",
            feed_type AS "feedType",
            created_at AS "createdAt" 
        FROM bo.Hydrophone_feed_template 
        WHERE farm_id = '${farmId}';
    `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneTemplatesV2FromDB = async (farmId) => {
    try {
        const sql = `
            SELECT 
                id::INTEGER,
                farm_id AS "farmId",
                name,
                increase_percentage AS "increasePercentage",
                episode_duration AS "episodeDuration",
                break_duration AS "breakDuration",
                initial_cycle_spin_duration AS "initialCycleSpinDuration",
                initial_cycle_interval_duration AS "initialCycleIntervalDuration",
                cycle_threshold AS "cycleThreshold",
                calling_threshold AS "callingThreshold",
                min_cycle_interval AS "minCycleInterval",
                min_spin_time AS "minSpinTime",
                max_spin_time AS "maxSpinTime",
                calling_spin_duration AS "callingSpinDuration",
                calling_interval AS "callingInterval",
                control_algorithm AS "controlAlgorithm",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.hydrophone_feed_template_v2 
            WHERE farm_id = $1;
        `;
        const result = await pool.query(sql, [farmId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};



export const getHydrophoneSchedulesForDayAndFeederFromDB = async (date, zoneId) => {
    try {
        const sql = `
         SELECT
                sftsf.id AS "scheduleId",
                sftsf.date ,
                sftsf.total_feed AS "tf",
                sftsf.feed_rate AS "fr",
                sftsf.is_active AS "isActive",
                sftsf.esf,
                sftsf.feed_interval AS "fi",
                sftsf.zone_id AS "zoneId",
                sftsf.feed_start_time AS "feedStartTime",
                sftsf.feed_stop_time AS "feedStopTime",
                sftsf.zone_id AS "zoneId",
                sftsf.episode_time AS "episodeTime",
                sftsf.break_time AS "breakTime"
            FROM bo.schedule_Hydrophone_feed sftsf
             WHERE sftsf.date = '${date}' AND sftsf.zone_id = '${zoneId}' AND sftsf.is_active=true
             ;

            SELECT
                sfp.id AS "fsid",
                sfp.start_time AS "st",
                sfp.end_time AS "et",
                sfp.is_active AS "isSlotAct"
            FROM bo.schedule_Hydrophone_feed sftsf
            JOIN bo.schedule_Hydrophone_feed_slot sfp ON sfp.schedule_Hydrophone_feed_id = sftsf.id
            WHERE sftsf.date = '${date}' AND sftsf.zone_id = '${zoneId}' AND sftsf.is_active=true;

        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneSlotsForDayAndFeederFromDB = async (date, zoneId) => {
    try {
        const sql = `
         SELECT
                sftsf.feed_start_time AS "feedStartTime",
                sftsf.feed_stop_time AS "feedStopTime"
            FROM bo.schedule_Hydrophone_feed sftsf
             WHERE sftsf.date = '${date}' AND sftsf.zone_id = '${zoneId}' AND sftsf.is_active=true
             ;

            SELECT
                sfp.start_time AS "st",
                sfp.end_time AS "et",
                sfp.is_active AS "isSlotAct"
            FROM bo.schedule_Hydrophone_feed sftsf
            JOIN bo.schedule_Hydrophone_feed_slot sfp ON sfp.schedule_Hydrophone_feed_id = sftsf.id
            WHERE sftsf.date = '${date}' AND sftsf.zone_id = '${zoneId}' AND sftsf.is_active=true;

        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getHydrophoneSchedulesForPondFromDB = async (pondId, farmId, date) => {
    try {
        let filter = ''
        if (farmId) {
            filter = `and farm_id = '${farmId}'`
        }
        else {
            filter = `and pond_id = '${pondId}'`
        }
        const sql = `
     
with Hydrophone_feed_template_slot_pond AS (select *
                                          from bo.schedule_Hydrophone_feed
                                           where  date='${date}' ${filter}
                                          )
select
                sftsp.id AS "id",
                sftsp.esf AS "esf",
                sftsp.total_feed AS "totalFeed",
                sftsp.zone_id as "zoneId",
                sftsp.is_active AS "isActive",
                sftsp.feed_interval as "feedInterval",
                sftsp.feed_rate as "feedRate",
                sftsp.date,
                sftsp.farm_id AS "farmId",
                sftsp.pond_id AS "pondId",
                sftsp.pond_name AS "pondName",
                sftsp.created_at AS "feederScheduleCreatedAt",
                sftsp.updated_at AS "feederScheduleUpdatedAt"

       from  Hydrophone_feed_template_slot_pond sftsp;



with Hydrophone_feed_template_slot_pond AS (select id
                                          from bo.schedule_Hydrophone_feed
                                          where date='${date}' ${filter} )
select
                sftsf.id AS "id",
                sftsf.schedule_Hydrophone_feed_id AS "scheduleHydrophoneFeedId",
                sftsf.start_time as "startTime",
                sftsf.end_time as "endTime",
                sftsf.is_active as "isActive"

    from bo.schedule_Hydrophone_feed_slot sftsf
    INNER JOIN Hydrophone_feed_template_slot_pond sftsp on  sftsf.schedule_Hydrophone_feed_id=sftsp.id;

 
 ;
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const updateHydrophoneScheduleFeedTemplateSlotFeederInDB = async (hydrophoneFeeds) => {
    try {
        if (!hydrophoneFeeds || hydrophoneFeeds.length === 0) return [];

        const values = hydrophoneFeeds.map(f => `(
        ${f.id}, 
        ${f.totalFeed}, 
        ${f.feedRate},
        ${f.esf}, 
        ${f.feedInterval},
        ${f.isActive},
        ${f.feedStartTime},
        ${f.feedStopTime}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_Hydrophone_feed AS ff
        SET 
          total_feed     = v.totalFeed,
          feed_rate     = v.feedRate,
          esf           = v.esf, 
          feed_interval = v.feedInterval,
          is_active     = v.isActive,
          updated_at    = CURRENT_TIMESTAMP,
          feed_start_time = v.feed_start_time,
          feed_stop_time = v.feed_stop_time
        FROM (
            VALUES ${values}
        ) AS v(id, totalFeed,feedRate, esf, feedInterval, isActive,feed_start_time,feed_stop_time)
        WHERE ff.id = v.id
        RETURNING ff.*;
    `
        console.log(sql);

        const { rows } = await pool.query(sql);
        return rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHydrophoneScheduleFeedTemplateSlotPondInDB = async (hydrophoneFeedSlots) => {
    try {
        if (!hydrophoneFeedSlots || hydrophoneFeedSlots.length === 0) return [];

        const values = hydrophoneFeedSlots.map(p => `(
        ${p.id}, 
        
        ${p.isActive},
        ${p.startTime},
        ${p.endTime}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_Hydrophone_feed_slot AS pp
        SET 
          
          is_active  = v.isActive, 
          updated_at = CURRENT_TIMESTAMP,
          start_time = v.start_time,
          end_time = v.end_time
        FROM (
            VALUES ${values}
        ) AS v(id, isActive,start_time,end_time)
        WHERE pp.id = v.id
        RETURNING pp.*;
    `;

        const { rows } = await pool.query(sql);
        return rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }

};

export const getScheduleHydrophoneFeedsFromDB = async (tenantId, date, farmId) => {
    try {
        const sql = `
            SELECT 
                id,
                feeder_id AS "feederId",
                pond_name AS "pondName",
                farm_id AS "farmId",
                pond_id AS "pondId",
                total_feed AS "totalFeed",
                feed_rate AS "feedRate",
                feed_interval AS "feedInterval",
                esf,
                is_active AS "isActive",
                zone_id AS "zoneId"
            FROM bo.schedule_Hydrophone_feed
            WHERE tenant_id = $1 AND date = $2 AND farm_id = $3;
        `;
        const result = await pool.query(sql, [tenantId, date, farmId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateScheduleHydrophoneFeedsInDB = async (id, feedRate, feedInterval, esf) => {
    try {
        const sql = `
            UPDATE bo.schedule_Hydrophone_feed 
            SET 
                feed_rate = $2,
                feed_interval = $3,
                esf = $4,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING 
                id,
                feeder_id AS "feederId",
                pond_name AS "pondName",
                pond_id AS "pondId",
                zone_id AS "zoneId",
                total_feed AS "totalFeed",
                feed_rate AS "feedRate",
                feed_interval AS "feedInterval",
                esf,
                is_active AS "isActive",
                updated_at AS "updatedAt"
        `;
        const result = await pool.query(sql, [id, feedRate, feedInterval, esf]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneFeedDispensedReportFromDB = async (tenantId, pondId, startDate, endDate) => {
    try {
        const sql = `
             SELECT 
                frg.pond_id AS "pondId",
                frg.pond_name AS "pondName",
                frg.feeder_location_id AS "feederLocationId",
                frg.slot_id AS "slot_id",
                frg.dispensed_feed AS "dispensedFeed",
                frg.total_feed AS "totalFeed",
                sftsf.start_time AS "startTime",
                sftsf.end_time AS "endTime"
            FROM iot.feeder_readings_agg frg INNER JOIN bo.schedule_hydrophone_feed_slot sftsf ON frg.slot_id=sftsf.id 
             WHERE 
                frg.mode='hydrophone'
                AND frg.tenant_id=$1 
                AND frg.pond_id = $2
                AND frg.date >= $3
                AND frg.date <= $4
        `;
        const result = await pool.query(sql, [tenantId, pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneFeedSummaryByFeederFromDB = async (feederLocationIds, startEpoch, endEpoch) => {
    try {
        // Accept array or comma-separated string
        let feederIds = Array.isArray(feederLocationIds)
            ? feederLocationIds
            : (typeof feederLocationIds === 'string' ? feederLocationIds.split(',').map(id => id.trim()).filter(Boolean) : []);

        let totalDispensedFeed = 0;
        let totalTotalFeed = 0;
        let details = [];
        let totalFeed = 0;
        const maxEpoch = endEpoch;
        const aggDate = new Date(maxEpoch * 1000).toISOString().slice(0, 10);

        for (const feederLocationId of feederIds) {
            // 1. Get sum of dispensedFeed and max(epoch) from feeder_readings
            const dispensedResult = await pool.query(`
    SELECT
        COALESCE(
            (SELECT today_dispensed_feed FROM iot.feeder_readings
             WHERE feeder_location_id = $1 AND epoch <= $3
             ORDER BY epoch DESC LIMIT 1), 0
        ) -
        COALESCE(
            (SELECT today_dispensed_feed FROM iot.feeder_readings
             WHERE feeder_location_id = $1 AND epoch < $2
             ORDER BY epoch DESC LIMIT 1), 0
        ) AS feedDispensed,
        (SELECT COALESCE(AVG(dispense_rate), 0) FROM (
            SELECT DISTINCT dispense_rate 
            FROM iot.feeder_readings
            WHERE feeder_location_id = $1 
            AND epoch >= $2 
            AND epoch <= $3
            AND dispense_rate IS NOT NULL
        ) AS unique_rates) AS last_feed_rate,
        (SELECT today_dispensed_feed FROM iot.feeder_readings
            WHERE feeder_location_id = $1
              AND to_char(TO_TIMESTAMP(epoch), 'YYYY-MM-DD') = $4
            ORDER BY epoch DESC
            LIMIT 1) AS totalFeed,
        (SELECT operation_mode FROM iot.feeder_readings
            WHERE feeder_location_id = $1 AND epoch <= $3
            ORDER BY epoch DESC LIMIT 1) AS operation_mode
`, [feederLocationId, startEpoch, endEpoch, aggDate]);
            console.log(dispensedResult);
            const dispensedFeed = parseFloat(dispensedResult.rows[0].feeddispensed || 0);
            const lastFeedRate = parseFloat(dispensedResult.rows[0].last_feed_rate || 0);
            const operationMode = dispensedResult.rows[0].operation_mode || 'unknown';
            // const maxEpoch = endEpoch;

            // let aggDate = null;
            // let totalFeed = 0;
            // if (maxEpoch) {
            //     // Convert maxEpoch to date string (UTC, YYYY-MM-DD)
            //     aggDate = new Date(maxEpoch * 1000).toISOString().slice(0, 10);
            // }
            if (dispensedResult.rows[0]?.totalfeed !== undefined) {
                totalFeed = parseFloat(dispensedResult.rows[0].totalfeed || 0);
            }

            totalDispensedFeed += dispensedFeed;
            totalTotalFeed += totalFeed;
            details.push({
                feederLocationId,
                dispensedFeed: dispensedFeed.toFixed(2),
                totalFeed: totalFeed.toFixed(2),
                date: aggDate,
                lastFeedRate: lastFeedRate.toFixed(2),
                operationMode: operationMode
            });
        }

        return {
            feederLocationIds: feederIds.join(','),
            totalDispensedFeed: totalDispensedFeed.toFixed(2),
            totalTotalFeed: totalTotalFeed.toFixed(2),
            details
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteHydrophoneScheduleToDB = async (tenantId, scheduleId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots
        const deleteSlotSql = `
            delete from bo.schedule_hydrophone_feed_slot scfs
            using bo.schedule_hydrophone_feed scf
            where  scf.id = scfs.schedule_hydrophone_feed_id and scf.tenant_id=$1 and scfs.schedule_hydrophone_feed_id=$2;
        `;
        await pool.query(deleteSlotSql, [tenantId, scheduleId]);

        //  Delete schedule
        const deleteSchduleSql = `
            delete from bo.schedule_hydrophone_feed where  tenant_id=$1 AND id=$2;
        `;
        await pool.query(deleteSchduleSql, [tenantId, scheduleId]);

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getFeederHydrophoneModeSessionsFromDB = async () => {
    try {

        const sql = `    
    WITH feeder_base AS (
    SELECT 
           shfs.id AS slot_id,
           shf.tenant_id,
           shf.farm_id,
           shf.pond_id,
           shf.pond_name,
           fr.feeder_location_id,
           shf.date,
           shf.total_feed,
           shf.zone_id,
           shfs.start_time,
           shfs.end_time,
           fr.epoch_date,
           fr.today_dispensed_feed,
           fr.dispensed_spin_feed,
           CASE 
			    WHEN LEAD(fr.operation_mode) OVER (
			            PARTITION BY fr.feeder_slot_id
			            ORDER BY fr.epoch_date
			         ) <> fr.operation_mode
			      AND LEAD(fr.operation_mode) OVER (
			            PARTITION BY fr.feeder_slot_id
			            ORDER BY fr.epoch_date
			         ) IS NOT  NULL
			    THEN 1
			    ELSE 0
			END AS session_break
    FROM bo.schedule_hydrophone_feed shf
    INNER JOIN bo.schedule_hydrophone_feed_slot shfs
      ON shf.id = shfs.schedule_hydrophone_feed_id
    INNER JOIN iot.feeder_readings fr
      ON fr.feeder_slot_id = shfs.id
     AND fr.operation_mode = 'hydrophone'
        AND fr.frame_type  IN ('V','F','C')
    WHERE shf.date >= CURRENT_DATE - interval '1 days'
),
feeder_sessions AS (
    SELECT fb.*,
           SUM(session_break) OVER (
               PARTITION BY fb.feeder_location_id, fb.slot_id 
               ORDER BY fb.epoch_date
           ) AS session_num
    FROM feeder_base fb
),
with_first_spin AS (
    SELECT fs.*,
           FIRST_VALUE(dispensed_spin_feed) OVER (
               PARTITION BY slot_id, session_num 
               ORDER BY epoch_date
           ) AS first_dispensed_spin_feed
    FROM feeder_sessions fs
)
SELECT 
       slot_id,
       tenant_id,
       farm_id,
       pond_id,
       pond_name,
       feeder_location_id,
       date,
       FIRST(total_feed, slot_id) AS total_feed,
       COALESCE(MAX(today_dispensed_feed), 0)
		-
		CASE
		    WHEN COALESCE(MIN(today_dispensed_feed), 0) = 0
		    THEN 0
		    ELSE
		        COALESCE(MIN(today_dispensed_feed), 0)
		        - COALESCE(FIRST(first_dispensed_spin_feed, session_num) / 1000, 0)
		END
		AS dispensed_feed,
       date AS created_at,
       'hydrophone' AS mode,
       MIN(epoch_date) AS mode_start_time,
       MAX(epoch_date) AS mode_end_time,
       zone_id,
       MIN(start_time) AS schedule_start_time,
       MAX(end_time) AS schedule_end_time,
       session_num
FROM with_first_spin
GROUP BY slot_id, tenant_id, farm_id, pond_id,
         pond_name, feeder_location_id, date, total_feed, zone_id, session_num
ORDER BY slot_id, session_num;
    `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const createHydrophoneModeScheduleToDB = async (schedules) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const values = schedules.map(s => `(
            '${s.tenantId}',
            '${s.farmId}',
            '${s.pondId}',
            '${s.zoneId}',
            '${s.mode}',
            '${s.date}',
            '${s.level}'
        )`).join(',');

        const insertSql = `
            INSERT INTO bo.hydrophone_mode_schedule (tenant_id, farm_id, pond_id, zone_id, mode, date, level)
            VALUES ${values}
            ON CONFLICT (pond_id, zone_id, date)
            DO UPDATE SET 
                mode = EXCLUDED.mode,
                tenant_id = EXCLUDED.tenant_id,
                farm_id = EXCLUDED.farm_id,
                level = EXCLUDED.level,
                updated_at = CURRENT_TIMESTAMP
            RETURNING *;
        `;

        const result = await client.query(insertSql);
        await client.query('COMMIT');
        return result.rows;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getHydrophoneModeSchedulesFromDB = async (farmId) => {
    try {
        const sql = `
            SELECT 
                zone_id AS "zoneId",
                json_agg(json_build_object('date', to_char(date, 'YYYY-MM-DD'), 'mode', mode, 'level', level) ORDER BY date) AS schedules
            FROM bo.hydrophone_mode_schedule
            WHERE farm_id = $1
            GROUP BY zone_id;
        `;
        const result = await pool.query(sql, [farmId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};