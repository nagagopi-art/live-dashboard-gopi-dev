import { pool } from './db_context.js';
import { logger } from '../logger.js';
import { FEEDER_MODE } from '../../enum.js'
import { getSqlTimeZoneFromTimezone } from '../../utils.js';
export const createCheckTrayFeedTemplateToDB = async (name, farmId) => {
    try {
        const sql = `
            INSERT INTO bo.checktray_feed_template (name, farm_id)
            VALUES ('${name}', '${farmId}')
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateCheckTrayFeedTemplateInDB = async (templateId, updates) => {
    try {
        const fieldMapping = {
            farmId: 'farm_id',
            name: 'name'
        };

        // Build SET clause dynamically
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);

        const sql = `
            UPDATE bo.checktray_feed_template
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

export const createCheckTrayFeedTemplateSlotsToDB = async (templateId, startTime, endTime) => {
    try {
        const sql = `
            INSERT INTO bo.checktray_feed_template_slot (template_id, start_time, end_time) 
            VALUES (${templateId}, ${startTime}, ${endTime})
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};



export const getChecktrayTemplateSlotsFromDB = async (templateId) => {
    try {
        const sql = `
            SELECT 
                id,
                template_id AS "templateId", 
                start_time AS "startTime", 
                end_time AS "endTime", 
                created_at AS "createdAt" 
            FROM bo.checktray_feed_template_slot 
            WHERE template_id = ${templateId};
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateCheckTrayTemplateSlotInDB = async (id, updates) => {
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
            UPDATE bo.checktray_feed_template_slot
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

export const createCheckTrayFeedTemplatePondToDB = async (tenantId, templateId, pond, date) => {
    try {
        const sql = `
            INSERT INTO bo.checktray_feed_template_slot_pond (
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

export const createCheckTrayFeedTemplateFeedersToDB = async (feeders, pondScheduleId, tenantId, date) => {
    try {
        const values = feeders.map(feeder =>
            `('${feeder.feederId}', ${pondScheduleId}, '${tenantId}', 
              ${feeder.totalFeed}, ${feeder.startFeed}, true, '${date}')`
        ).join(',');

        const sql = `
            INSERT INTO bo.checktray_feed_template_slot_feeder (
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

export const createChecktrayScheduleToDB = async (schedule) => {
    try {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // 1. Create main schedule entry
            const scheduleSql = `
                INSERT INTO bo.schedule_checktray_feed 
                (tenant_id, farm_id, pond_id, pond_name, feeder_id, total_feed, feed_rate, 
                 feed_interval, esf, date)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                RETURNING *;
            `;
            const scheduleResult = await client.query(scheduleSql, [
                schedule.tenantId,
                schedule.farmId,
                schedule.pondId,
                schedule.pondName,
                schedule.feederId,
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
                INSERT INTO bo.schedule_checktray_feed_slot 
                (schedule_checktray_feed_id, start_time, end_time)
                VALUES ${slotValues}
                RETURNING *;
            `;
            const slotsResult = await client.query(slotsSql);

            // 3. Update feeder mode
            const feederModeSql = `
                INSERT INTO bo.feeder_mode (tenant_id, pond_id, feeder_location_id, mode, date,zone_id)
                VALUES ($1, $2, $3, $4, $5,$6)
                ON CONFLICT (feeder_location_id, date)
                DO UPDATE SET mode = EXCLUDED.mode, updated_at = CURRENT_TIMESTAMP,zone_id = EXCLUDED.zone_id
                RETURNING *;
            `;
            await client.query(feederModeSql, [
                schedule.tenantId,
                schedule.pondId,
                schedule.feederId,
                FEEDER_MODE.CHECKTRAY,
                schedule.date,
                ''
            ]);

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
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktrayTemplatesFromDB = async (farmId) => {
    try {
        const sql = `
        SELECT 
            id,
            farm_id AS "farmId",
            name, 
            created_at AS "createdAt" 
        FROM bo.checktray_feed_template 
        WHERE farm_id = '${farmId}';
    `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteCheckTrayFeedTemplateInDB = async (templateId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots first
        await client.query('DELETE FROM bo.checktray_feed_template_slot WHERE template_id = $1', [templateId]);
        // Delete the template
        const result = await client.query('DELETE FROM bo.checktray_feed_template WHERE id = $1 RETURNING *', [templateId]);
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

export const getCheckTrayTemplateSlotsFromDB = async (tenantId, templateId) => {
    try {
        const sql = `
            SELECT 
               id,
                template_id AS "templateId",
                farm_id AS "farmId",
                start_time AS "startTime",
                end_time AS "endTime",
                created_at AS "createdAt"
            FROM bo.checktray_feed_template_slot  
            WHERE tenant_id = '${tenantId}' AND template_id = ${templateId};
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktraySchedulesForDayAndFeederFromDB = async (date, feederId) => {
    try {
        const sql = `
         SELECT
                sftsf.id AS "scheduleId",
                sftsf.date ,
                sftsf.total_feed AS "tf",
                sftsf.feed_rate AS "fr",
                sftsf.is_active AS "isActive",
                sftsf.esf,
                sftsf.feed_interval AS "fi"
            FROM bo.schedule_checktray_feed sftsf
             WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederId}' AND sftsf.is_active=true
             ;

            SELECT
                sfp.id AS "fsid",
                sfp.start_time AS "st",
                sfp.end_time AS "et",
                sfp.is_active AS "isSlotAct"
            FROM bo.schedule_checktray_feed sftsf
            JOIN bo.schedule_checktray_feed_slot sfp ON sfp.schedule_checktray_feed_id = sftsf.id
            WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederId}' AND sftsf.is_active=true;
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktraySlotsForDayAndFeederFromDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT
                sfp.start_time AS "st",
                sfp.end_time AS "et",
                sfp.is_active AS "isSlotAct"
            FROM bo.schedule_checktray_feed sftsf
            JOIN bo.schedule_checktray_feed_slot sfp ON sfp.schedule_checktray_feed_id = sftsf.id
            WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederId}' AND sftsf.is_active=true;
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getChecktraySchedulesForDayAndFeederFromLiveFeedDB = async (date, feederId) => {
    try {
        const sql = `
         SELECT
                rtd.id AS "scheduleId",
                rtd.pond_id AS "psid",
                '' AS "fsid",
                MIN(drfs.start_time) AS "st",
                MAX(drfs.end_time) AS "et",
                MAX(drfs.total_feed) AS "tf",
                drfs.feed_rate AS "fr",
                drfs.esf,
                drfs.feed_interval AS "fi",
                rtd.is_active AS "isActive",
                rtd.feed_type AS "feedType"
            FROM live_feed.routine_template_daily rtd
            JOIN live_feed.daily_routine_slots drs ON rtd.id = drs.routine_template_daily_id
            JOIN live_feed.daily_routine_feeder_slots drfs ON drs.id = drfs.routine_slot_id
            WHERE drfs.feeder_location_id = '${feederId}' AND rtd.id = (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE feeder_location_id = '${feederId}' AND date = '${date}' AND mode = 'checktray')
            GROUP BY rtd.id, rtd.pond_id, rtd.today_dispensed_feed, drfs.feed_rate, drfs.esf, drfs.feed_interval, rtd.is_active, rtd.feed_type
            ;

            SELECT
                drfs.id AS "fsid",
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drfs.is_active AS "isSlotAct"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            WHERE drfs.feeder_location_id = '${feederId}' AND drs.routine_template_daily_id = (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE feeder_location_id = '${feederId}' AND date = '${date}' AND mode = 'checktray');
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktraySLotsForDayAndFeederFromLiveFeedDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drs.is_active AS "isSlotAct"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            WHERE drfs.feeder_location_id = '${feederId}' AND drs.routine_template_daily_id = (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE feeder_location_id = '${feederId}' AND date = '${date}' AND mode = 'checktray');
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktraySchedulesForPondFromDB = async (pondId, siteId, date) => {
    try {
        let filter = ''
        if (siteId) {
            filter = `and site_id = '${siteId}'`
        }
        else {
            filter = `and pond_id = '${pondId}'`
        }
        const sql = `
     
with checktray_feed_template_slot_pond AS (select *
                                          from bo.schedule_checktray_feed
                                           where  date='${date}' ${filter}
                                          )
select
                sftsp.id AS "id",
                sftsp.esf AS "esf",
                sftsp.total_feed AS "totalFeed",
                sftsp.feeder_id as "feederId",
                sftsp.is_active AS "isActive",
                sftsp.feed_interval as "feedInterval",
                sftsp.feed_rate as "feedRate",
                sftsp.date,
                sftsp.created_at AS "feederScheduleCreatedAt",
                sftsp.updated_at AS "feederScheduleUpdatedAt"
       from  checktray_feed_template_slot_pond sftsp;



with checktray_feed_template_slot_pond AS (select id
                                          from bo.schedule_checktray_feed
                                          where date='${date}' ${filter} )
select
                sftsf.id AS "id",
                sftsf.schedule_checktray_feed_id AS "scheduleChecktrayFeedId",
                sftsf.start_time as "startTime",
                sftsf.end_time as "endTime",
                sftsf.is_active as "isActive"

    from bo.schedule_checktray_feed_slot sftsf
    INNER JOIN checktray_feed_template_slot_pond sftsp on  sftsf.schedule_checktray_feed_id=sftsp.id;

 
 ;
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const updateChecktrayScheduleFeedTemplateSlotFeederInDB = async (feeders) => {
    try {
        if (!feeders || feeders.length === 0) return [];

        // Build the VALUES string for bulk update  
        const values = feeders.map(f => `(
        ${f.id}, 
        ${f.totalFeed}, 
        ${f.feedRate},
        ${f.esf}, 
        ${f.feedInterval},
        ${f.isActive}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_checktray_feed AS ff
        SET 
          total_feed     = v.totalFeed,
          feed_rate     = v.feedRate,
          esf           = v.esf, 
          feed_interval = v.feedInterval,
          is_active     = v.isActive,
          updated_at    = CURRENT_TIMESTAMP
        FROM (
            VALUES ${values}
        ) AS v(id, totalFeed,feedRate, esf, feedInterval, isActive)
        WHERE ff.id = v.id
        RETURNING ff.*;
    `;

        const { rows } = await pool.query(sql);
        return rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateChecktrayScheduleFeedTemplateSlotPondInDB = async (ponds) => {
    try {
        if (!ponds || ponds.length === 0) return [];

        // Build the VALUES string for bulk update
        const values = ponds.map(p => `(
        ${p.id}, 
        
        ${p.isActive},
        ${p.startTime},
        ${p.endTime}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_checktray_feed_slot AS pp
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

export const getScheduleChecktrayFeedsFromDB = async (tenantId, date, farmId) => {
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
                is_active AS "isActive"
            FROM bo.schedule_checktray_feed
            WHERE tenant_id = $1 AND date = $2 AND farm_id = $3;
        `;
        const result = await pool.query(sql, [tenantId, date, farmId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getScheduleChecktrayFeedsFromLiveFeedDB = async ( date, farmId) => {
    try {
        const sql = `
            SELECT DISTINCT ON (drfs.feeder_location_id)
                drfs.id,
                drfs.feeder_location_id AS "feederId",
                drfs.pond_name AS "pondName",
                drfs.farm_id AS "farmId",
                drfs.pond_id AS "pondId",
                drfs.total_feed AS "totalFeed",
                drfs.feed_rate AS "feedRate",
                drfs.feed_interval AS "feedInterval",
                drfs.esf
            FROM live_feed.daily_routine_feeder_slots drfs
            INNER JOIN live_feed.daily_routine_slots drs
                ON drs.id = drfs.routine_slot_id
            INNER JOIN live_feed.routine_template_daily rtd
                ON rtd.id = drs.routine_template_daily_id
                AND rtd.mode = 'checktray'
            WHERE drfs.date = $1
            AND drfs.farm_id = $2
            ORDER BY drfs.feeder_location_id, drfs.created_at DESC;
        `;
        const result = await pool.query(sql, [date, farmId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateScheduleChecktrayFeedsInLiveFeedDB = async (id, feedRate, feedInterval, esf) => {
    try {
        const sql = `
            UPDATE live_feed.daily_routine_feeder_slots
            SET 
                feed_rate = $2,
                feed_interval = $3,
                esf = $4,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING 
                id,
                feeder_location_id AS "feederId",
                pond_name AS "pondName",
                pond_id AS "pondId",
                total_feed AS "totalFeed",
                feed_rate AS "feedRate",
                feed_interval AS "feedInterval",
                esf,
                updated_at AS "updatedAt"
        `;
        const result = await pool.query(sql, [id, feedRate, feedInterval, esf]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateScheduleChecktrayFeedsBulkInLiveFeedDB = async (updates) => {
    try {
        const ids = updates.map(u => u.id);
        const feedRates = updates.map(u => u.feedRate);
        const feedIntervals = updates.map(u => u.feedInterval);
        const esfs = updates.map(u => u.esf);

        const sql = `
            UPDATE live_feed.daily_routine_feeder_slots AS d
            SET
                feed_rate = v.feed_rate,
                feed_interval = v.feed_interval,
                esf = v.esf,
                updated_at = CURRENT_TIMESTAMP
            FROM unnest($1::int[], $2::float8[], $3::int[], $4::int[]) AS v(id, feed_rate, feed_interval, esf)
            WHERE d.id = v.id
            RETURNING
                d.id,
                d.feeder_location_id AS "feederId",
                d.pond_name AS "pondName",
                d.pond_id AS "pondId",
                d.total_feed AS "totalFeed",
                d.feed_rate AS "feedRate",
                d.feed_interval AS "feedInterval",
                d.esf,
                d.updated_at AS "updatedAt"
        `;
        const result = await pool.query(sql, [ids, feedRates, feedIntervals, esfs]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateScheduleChecktrayFeedsInDB = async (id, feedRate, feedInterval, esf) => {
    try {
        const sql = `
            UPDATE bo.schedule_checktray_feed 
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

export const getCheckTrayFeedDispensedReportFromDB = async (tenantId, pondId, startDate, endDate) => {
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
            FROM iot.feeder_readings_agg frg INNER JOIN bo.schedule_checktray_feed_slot sftsf ON frg.slot_id=sftsf.id 
            INNER JOIN bo.schedule_checktray_feed scf ON scf.id=sftsf.schedule_checktray_feed_id
             WHERE 
                frg.mode='checktray'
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



export const runAggregateFeederReadingsJob = async () => {
    try {
        const sql = `
        INSERT INTO iot.feeder_readings_agg (
    slot_id,
    tenant_id,
    farm_id,
    pond_id,
    pond_name,
    feeder_location_id,
    date,
    total_feed,
    dispensed_feed,
    created_at,
    mode,
    mode_start_time,
    mode_end_time,
    zone_id,
    schedule_start_time,
    schedule_end_time
)
SELECT *
FROM (
    (SELECT
        scfs.id AS slot_id,
        scf.tenant_id,
        scf.farm_id,
        scf.pond_id,
        scf.pond_name,
        fr.feeder_location_id,
        scf.date,
        first(scf.total_feed, scfs.id),
        COALESCE(MAX(fr.today_dispensed_feed), 0)
          - (COALESCE(MIN(fr.today_dispensed_feed), 0)
          - COALESCE(MIN(fr.slot_dispensed_feed), 0)),
        scf.date,
        'checktray',
        MIN(fr.epoch_date),
        MAX(fr.epoch_date),
        '' AS zone_id,
        MIN(scfs.start_time),
        MAX(scfs.end_time)
    FROM bo.schedule_checktray_feed scf
    INNER JOIN bo.schedule_checktray_feed_slot scfs
        ON scf.id = scfs.schedule_checktray_feed_id
    INNER JOIN iot.feeder_readings fr
        ON fr.feeder_slot_id = scfs.id
       AND fr.operation_mode = 'checktray'
    WHERE fr.frame_type NOT IN ('T','C')
      AND scf.date >= current_date - interval '2 days'
    GROUP BY scfs.id, scf.tenant_id, scf.farm_id, scf.pond_id,
             scf.pond_name, fr.feeder_location_id, scf.date, scf.total_feed)
    UNION ALL
    (SELECT
        scfs.id AS slot_id,
        scf.tenant_id,
        scf.farm_id,
        scf.pond_id,
        scf.pond_name,
        fr.feeder_location_id,
        scf.date,
        first(scfs.total_feed, scfs.id),
        MAX(fr.slot_dispensed_feed),
        scf.date,
        'schedule',
        MIN(fr.epoch_date),
        MAX(fr.epoch_date),
        '' AS zone_id,
        MIN(scfs.start_time),
        MAX(scfs.end_time)
    FROM bo.schedule_feed_template_slot_pond scf
    INNER JOIN bo.schedule_feed_template_slot_feeder scfs
        ON scf.id = scfs.schedule_feed_template_slot_pond_id
    INNER JOIN iot.feeder_readings fr
        ON fr.feeder_slot_id = scfs.id
       AND fr.operation_mode = 'schedule'
    WHERE fr.frame_type NOT IN ('T','C')
      AND scf.date >= current_date - interval '2 days'
    GROUP BY scfs.id, scf.tenant_id, scf.farm_id, scf.pond_id,
             scf.pond_name, fr.feeder_location_id, scf.date)
    UNION ALL
    (SELECT
        shfs.id AS slot_id,
        shf.tenant_id,
        shf.farm_id,
        shf.pond_id,
        shf.pond_name,
        fr.feeder_location_id,
        shf.date,
        first(shf.total_feed, shfs.id),
        COALESCE(MAX(fr.today_dispensed_feed), 0)
          - (COALESCE(MIN(fr.today_dispensed_feed), 0)
          - COALESCE(MIN(fr.slot_dispensed_feed), 0)),
        shf.date,
        'hydrophone',
        MIN(fr.epoch_date),
        MAX(fr.epoch_date),
        shf.zone_id,
        MIN(shfs.start_time),
        MAX(shfs.end_time)
    FROM bo.schedule_hydrophone_feed shf
    INNER JOIN bo.schedule_hydrophone_feed_slot shfs
        ON shf.id = shfs.schedule_hydrophone_feed_id
    INNER JOIN iot.feeder_readings fr
        ON fr.feeder_slot_id = shfs.id
       AND fr.operation_mode = 'hydrophone'
    WHERE fr.frame_type NOT IN ('T','C')
      AND shf.date >= current_date - interval '2 days'
    GROUP BY shfs.id, shf.tenant_id, shf.farm_id, shf.pond_id,
             shf.pond_name, fr.feeder_location_id, shf.date, shf.zone_id, shf.total_feed)
    UNION ALL
    (SELECT
        0 AS slot_id,
        tf.tenant_id,
        tf.farm_id,
        tf.pond_id,
        tf.pond_name,
        tf.feeder_location_id,
        tf.date,
        COALESCE(SUM(tf.total_feed), 0),
        COALESCE(SUM(tf.total_feed), 0),
        tf.date,
        'truck_feed',
        MIN(tf.epoch_date),
        MAX(tf.epoch_date),
        '' AS zone_id,
        0,
        0
    FROM bo.truck_feed tf
    WHERE tf.date >= current_date - interval '2 days'
    GROUP BY tf.tenant_id, tf.farm_id, tf.pond_id,
             tf.pond_name, tf.feeder_location_id, tf.date)
) AS ssffssff
ON CONFLICT ON CONSTRAINT unique_tenant_id_feeder_location_id_date_slot_id_date_mode
DO UPDATE
SET total_feed         = EXCLUDED.total_feed,
    dispensed_feed     = EXCLUDED.dispensed_feed,
    mode_start_time    = EXCLUDED.mode_start_time,
    mode_end_time      = EXCLUDED.mode_end_time,
    feeder_location_id = EXCLUDED.feeder_location_id,
    schedule_start_time= EXCLUDED.schedule_start_time,
    schedule_end_time  = EXCLUDED.schedule_end_time
RETURNING id;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteCheckTrayScheduleToDB = async (tenantId, scheduleId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots
        const deleteSlotSql = `
            delete from bo.schedule_checktray_feed_slot scfs
            using bo.schedule_checktray_feed scf
            where  scf.id = scfs.schedule_checktray_feed_id and scf.tenant_id=$1 and scfs.schedule_checktray_feed_id=$2;
        `;
        await pool.query(deleteSlotSql, [tenantId, scheduleId]);

        //  Delete schedule
        const deleteSchduleSql = `
            delete from bo.schedule_checktray_feed where  tenant_id=$1 AND id=$2;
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

export const createChecktrayObservationToDB = async (
    tenantId, pondId, farmId, feederId, epochCT1, epochCT2, feedRateChanged, beforeFeedRate, afterFeedRate, feedRateChangedEpoch, leftOverFeed, remarks, rightDecisionTaken, type, isChecktrayReceived, ct1Url, ct2Url, aiObservation, isObservationDone, feedPercentage
) => {
    try {
        let server_epoch = Math.floor(Date.now() / 1000);
        let max_epoch = Math.max(epochCT1 || 0, epochCT2 || 0);
        let diff = server_epoch - max_epoch;
        let epoch = epochCT1||epochCT2||0;
        if (diff >= 7200) {
            const query1_sql = `
            WITH insert_values AS (VALUES ('${tenantId}', '${pondId}', '${farmId}', '${feederId}', ${epochCT1}, ${epochCT2}, '${feedRateChanged}', ${beforeFeedRate}, ${afterFeedRate}, ${feedRateChangedEpoch}, '${leftOverFeed}', '${remarks}', ${rightDecisionTaken}, '${type}', ${isChecktrayReceived}, '${ct1Url}', '${ct2Url}', '${aiObservation}', ${isObservationDone}, ${feedPercentage}, to_timestamp(${epochCT1||0})::date))
            INSERT INTO bo.checktray_observation(
                tenant_id, pond_id, farm_id, feeder_id, epoch_ct1, epoch_ct2, feed_rate_changed,
                before_feed_rate, after_feed_rate, feed_rate_changed_epoch, left_over_feed, remarks, right_decision_taken, type, 
                is_checktray_received, ct1_url, ct2_url, ai_observation, is_observation_done, feed_percentage,
                observation_date
            )
            SELECT * FROM insert_values
            `;

            const result = await pool.query(query1_sql);
            return result.rows[0];
        } else {
            const query2_sql = `
        update bo.checktray_observation
            SET
                epoch_ct1 = ${epochCT1},
                epoch_ct2 = ${epochCT2},
                feed_rate_changed = '${feedRateChanged}',
                before_feed_rate = ${beforeFeedRate},
                after_feed_rate = ${afterFeedRate},
                feed_rate_changed_epoch = ${feedRateChangedEpoch},
                left_over_feed = '${leftOverFeed}',
                remarks = '${remarks}',
                right_decision_taken = ${rightDecisionTaken},
                type = '${type}',
                is_checktray_received = ${isChecktrayReceived},
                ct1_url = '${ct1Url}',
                ct2_url = '${ct2Url}',
                ai_observation = '${aiObservation}',
                is_observation_done = ${isObservationDone},
                feed_percentage = ${feedPercentage}
            where feeder_id = '${feederId}' AND observation_date = to_timestamp(${epoch})::date AND (ct1_url='${ct1Url}' OR ct2_url='${ct2Url}')
            ;
        `
            const result = await pool.query(query2_sql);
            return result.rows[0];
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const createChecktrayObservationFromCheckTryImaagesToDB = async (pondId, feederId, checkTryName, imageUrl, farmId, epoch) => {
    try {
        const tenantId = "ax",
            epochCT1 = epoch,
            epochCT2 = epoch,
            ct1Url = imageUrl,
            ct2Url = imageUrl,
            isChecktrayReceived = true,
            feedRateChanged = "",
            beforeFeedRate = 0,
            afterFeedRate = 0,
            feedRateChangedEpoch = 0,
            leftOverFeed = "",
            remarks = "",
            rightDecisionTaken = true,
            type = 'Checktray',
            aiObservation = "",
            isObservationDone = false;
            

        if (checkTryName == 'CT1') {
            let sql = `
            UPDATE bo.checktray_observation SET 
                tenant_id='${tenantId}', pond_id='${pondId}', farm_id='${farmId}', feeder_id='${feederId}', epoch_ct1=${epochCT1}, feed_rate_changed='${feedRateChanged}',
                before_feed_rate=${beforeFeedRate}, after_feed_rate=${afterFeedRate}, feed_rate_changed_epoch=${feedRateChangedEpoch}, left_over_feed='${leftOverFeed}', remarks='${remarks}', right_decision_taken=${rightDecisionTaken}, type='${type}', is_checktray_received=${isChecktrayReceived}, 
                ct1_url='${ct1Url}', is_observation_done=${isObservationDone}
            WHERE feeder_id = '${feederId}' AND observation_date = to_timestamp(${epochCT1})::date AND ((epoch_ct1 IS NOT NULL AND  (ABS(${epochCT1}- coalesce(epoch_ct1,0))/60) BETWEEN 0 AND 60) OR (epoch_ct2 IS NOT NULL AND  (ABS(${epochCT1}- coalesce(epoch_ct2,0))/60) BETWEEN 0 AND 60))
            RETURNING *;
            
            INSERT INTO bo.checktray_observation(
                tenant_id, pond_id, farm_id, feeder_id, epoch_ct1, feed_rate_changed,
                before_feed_rate, after_feed_rate, feed_rate_changed_epoch, left_over_feed, remarks, right_decision_taken, type, is_checktray_received, ct1_url, ai_observation,is_observation_done,observation_date
            ) SELECT '${tenantId}', '${pondId}', '${farmId}', '${feederId}', ${epochCT1}, '${feedRateChanged}',
            ${beforeFeedRate}, ${afterFeedRate}, ${feedRateChangedEpoch}, '${leftOverFeed}', '${remarks}', ${rightDecisionTaken}, '${type}', ${isChecktrayReceived}, '${ct1Url}', '${aiObservation}',${isObservationDone},to_timestamp(${epochCT1})::date
            WHERE NOT EXISTS (
                SELECT 1 FROM bo.checktray_observation WHERE feeder_id = '${feederId}' AND observation_date = to_timestamp(${epochCT1})::date AND ((epoch_ct1 IS NOT NULL AND  (ABS(${epochCT1}- coalesce(epoch_ct1,0))/60) BETWEEN 0 AND 60) OR (epoch_ct2 IS NOT NULL AND  (ABS(${epochCT1}- coalesce(epoch_ct2,0))/60) BETWEEN 0 AND 60))
            )
            RETURNING *;
        `;
            const result = await pool.query(sql);
            return result.rows;
        } else if (checkTryName == 'CT2') {
            let sql = `
             UPDATE bo.checktray_observation SET 
                tenant_id='${tenantId}', pond_id='${pondId}', farm_id='${farmId}', feeder_id='${feederId}', epoch_ct2=${epochCT2}, feed_rate_changed='${feedRateChanged}',
                before_feed_rate=${beforeFeedRate}, after_feed_rate=${afterFeedRate}, feed_rate_changed_epoch=${feedRateChangedEpoch}, left_over_feed='${leftOverFeed}', remarks='${remarks}', right_decision_taken=${rightDecisionTaken}, type='${type}', is_checktray_received=${isChecktrayReceived}, 
                ct2_url='${ct2Url}', is_observation_done=${isObservationDone}
            WHERE feeder_id = '${feederId}' AND observation_date = to_timestamp(${epochCT2})::date AND ((epoch_ct1 IS NOT NULL AND  (ABS(${epochCT2}- coalesce(epoch_ct1,0))/60) BETWEEN 0 AND 60) OR (epoch_ct2 IS NOT NULL AND  (ABS(${epochCT2}- coalesce(epoch_ct2,0))/60) BETWEEN 0 AND 60))
            RETURNING *;
            
            INSERT INTO bo.checktray_observation(
                tenant_id, pond_id, farm_id, feeder_id, epoch_ct2, feed_rate_changed,
                before_feed_rate, after_feed_rate, feed_rate_changed_epoch, left_over_feed, remarks, right_decision_taken, type, is_checktray_received, ct2_url, ai_observation,is_observation_done,observation_date
            ) SELECT '${tenantId}', '${pondId}', '${farmId}', '${feederId}', ${epochCT2}, '${feedRateChanged}',
            ${beforeFeedRate}, ${afterFeedRate}, ${feedRateChangedEpoch}, '${leftOverFeed}', '${remarks}', ${rightDecisionTaken}, '${type}', ${isChecktrayReceived}, '${ct2Url}', '${aiObservation}',${isObservationDone},to_timestamp(${epochCT2})::date
            WHERE NOT EXISTS (
                SELECT 1 FROM bo.checktray_observation WHERE feeder_id = '${feederId}' AND observation_date = to_timestamp(${epochCT2})::date AND ((epoch_ct1 IS NOT NULL AND  (ABS(${epochCT2}- coalesce(epoch_ct1,0))/60) BETWEEN 0 AND 60) OR (epoch_ct2 IS NOT NULL AND  (ABS(${epochCT2}- coalesce(epoch_ct2,0))/60) BETWEEN 0 AND 60))
            )
            RETURNING *;
        `;
            const result = await pool.query(sql);
            return result.rows;
        }

        return []
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getCheckTrayFeedObservationsFromDB = async (tz, tenantId, farmId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sql = `
            select id,tenant_id AS tenantId,farm_id AS farmId,pond_id AS pondId,feeder_id AS feederId,epoch_ct1 AS epochCT1,epoch_ct2 AS epochCT2,feed_rate_changed AS feedRateChanged,before_feed_rate AS beforeFeedRate,after_feed_rate AS afterFeedRate,feed_rate_changed_epoch AS feedRateChangedEpoch,left_over_feed AS leftOverFeed,remarks,right_decision_taken AS rightDecisionTaken,created_at AS createdAt, type, is_checktray_received AS isChecktrayReceived, ct1_url AS ct1Url, ct2_url AS ct2Url,ai_observation AS aiObservation,is_observation_done AS isObservationDone,feed_percentage AS feedPercentage,ct1_shrimp_count AS "ct1ShrimpCount",ct2_shrimp_count AS "ct2ShrimpCount" from bo.checktray_observation
            WHERE tenant_id='${tenantId}' and farm_id='${farmId}'and date(created_at ${tz}) >='${startDate}' and date(created_at ${tz}) <='${endDate}'
            ORDER BY created_at DESC
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getFeederCheckTrayModeSessionsFromDB = async () => {
    try {

        const sql = `
       WITH feeder_base AS (
        SELECT 
            scfs.id AS slot_id,
            scf.tenant_id,
            scf.farm_id,
            scf.pond_id,
            scf.pond_name,
            fr.feeder_location_id,
            scf.date,
            scf.total_feed,
            scfs.start_time,
            scfs.end_time,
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
        FROM bo.schedule_checktray_feed scf
        INNER JOIN bo.schedule_checktray_feed_slot scfs
            ON scf.id = scfs.schedule_checktray_feed_id
        INNER JOIN iot.feeder_readings fr
            ON fr.feeder_slot_id = scfs.id
        AND fr.operation_mode = 'checktray'
        AND fr.frame_type  IN ('V','F','C')
        WHERE scf.date >= CURRENT_DATE - interval '1 days'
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
        'checktray' AS mode,
        MIN(epoch_date) AS mode_start_time,
        MAX(epoch_date) AS mode_end_time,
        '' AS zone_id,
        MIN(start_time) AS schedule_start_time,
        MAX(end_time) AS schedule_end_time,
        session_num
    FROM with_first_spin
    GROUP BY
        slot_id, tenant_id, farm_id, pond_id, pond_name,
        feeder_location_id, date, total_feed, session_num
    ORDER BY slot_id, session_num;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const insertFeederReadingsTimewiseAgg = async (sessionData) => {
    try {
        if (!sessionData || sessionData.length === 0) {
            return [];
        }

        // Build the VALUES string for bulk insert
        const values = sessionData.map(session => {
            // Extract date part only (YYYY-MM-DD) regardless of whether it's a Date object or string
            const d = session.date;
            const dateValue = d.getFullYear() + "-" +
                String(d.getMonth() + 1).padStart(2, '0') + "-" +
                String(d.getDate()).padStart(2, '0');

            const modeStartTime = session.mode_start_time instanceof Date ? session.mode_start_time.toISOString() : session.mode_start_time;
            const modeEndTime = session.mode_end_time instanceof Date ? session.mode_end_time.toISOString() : session.mode_end_time; return `(
            '${session.tenant_id}',
            '${session.farm_id}',
            '${session.pond_id}',
            '${session.pond_name}',
            '${session.feeder_location_id}',
            '${session.feed_type || ''}',
            ${session.dispensed_feed || 0},
            ${session.total_feed || 0},
            '${dateValue}'::date,
            '${session.slot_id}',
            '${session.mode}',
            '${session.zone_id || ''}',
            '${modeStartTime}',
            '${modeEndTime}',
            ${session.schedule_start_time || 'NULL'},
            ${session.schedule_end_time || 'NULL'}
        )`;
        }).join(',');

        const sql = `
            INSERT INTO iot.feeder_readings_timewise_agg (
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                feed_type,
                dispensed_feed,
                total_feed,
                "date",
                slot_id,
                "mode",
                zone_id,
                mode_start_time,
                mode_end_time,
                schedule_start_time,
                schedule_end_time
            )
            VALUES ${values}
            ON CONFLICT ON CONSTRAINT unique_time_window
            DO UPDATE
            SET
                dispensed_feed = EXCLUDED.dispensed_feed,
                total_feed = EXCLUDED.total_feed,
                mode_end_time = EXCLUDED.mode_end_time,
                schedule_end_time = EXCLUDED.schedule_end_time,
                updated_at = CURRENT_TIMESTAMP;
        `;

        const result = await pool.query(sql, []);
        console.log('Insert completed. Affected rows:', result.rows.length);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getTotalDispensedFeedFromTimewiseAggDB = async (pondId, startDate, endDate) => {
    try {
        // Query 1: Get data from feeder_readings_timewise_agg
        const timewiseSql = `
            SELECT 
                cast(date as varchar) AS "date",
                pond_id AS "pondId",
                first(pond_name, date) AS "pondName",
                SUM(dispensed_feed) AS "automaticDispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = $1  
            AND date >= $2 AND date <= $3
            AND mode != 'manual'
            GROUP BY date, pond_id
            ORDER BY date ASC;
        `;

        // Query 2: Get manual feed data from feeder_readings_agg
        const manualSql = `
            SELECT 
                cast(date as varchar) AS "date",
                pond_id AS "pondId",
                first(pond_name, date) AS "pondName",
                SUM(dispensed_feed) AS "manualDispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = $1
            AND date >= $2 AND date <= $3
            AND mode = 'manual'
            GROUP BY date, pond_id
            ORDER BY date ASC;
        `;

        const [timewiseResult, manualResult] = await Promise.all([
            pool.query(timewiseSql, [pondId, startDate, endDate]),
            pool.query(manualSql, [pondId, startDate, endDate])

        ]);

        // Create a map for easy merging
        const manualDataMap = new Map();
        manualResult.rows.forEach(row => {
            manualDataMap.set(row.date, parseFloat(row.manualDispensedFeed || 0));
        });

        const timewiseDataMap = new Map();
        timewiseResult.rows.forEach(row => {
            timewiseDataMap.set(row.date, parseFloat(row.automaticDispensedFeed || 0));
        });

        // Get all unique dates from both sources
        const allDates = new Set([
            ...timewiseResult.rows.map(row => row.date),
            ...manualResult.rows.map(row => row.date)
        ]);

        const mergedData = Array.from(allDates).sort().map(date => {
            const automaticFeed = timewiseDataMap.get(date) || 0;
            const manualFeed = manualDataMap.get(date) || 0;
            return {
                date,
                feederDispensedFeed: automaticFeed,
                manualDispensedFeed: manualFeed,
                totalDispensedFeed: automaticFeed + manualFeed
            };
        });

        if (mergedData.length > 0) {
            const pondName = timewiseResult.rows[0]?.pondName ||
                manualResult.rows[0]?.pondName || null;

            const summary = {
                pondId,
                pondName,
                dailyData: mergedData
            };
            return summary;
        } else {
            return {
                pondId,
                pondName: null,
                dateRange: { startDate, endDate },
                totalSummary: {
                    feederDispensedFeed: 0,
                    manualDispensedFeed: 0,
                },
                dailyData: []
            };
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForChecktrayByFeederAndDateFromDB = async (feederLocationId, date) => {
    try {
        const sql = `
            SELECT
                sftsf.total_feed AS "maxFeed"
            FROM bo.schedule_checktray_feed sftsf
             WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederLocationId}' AND sftsf.is_active=true;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForChecktrayByFeederAndDateFromLiveFeedDB = async (feederId, date) => {
    try {
        const sql = `
             SELECT
                MAX(drfs.total_feed) AS "maxFeed"
            FROM live_feed.routine_template_daily rtd
            JOIN live_feed.daily_routine_slots drs ON rtd.id = drs.routine_template_daily_id
            JOIN live_feed.daily_routine_feeder_slots drfs ON drs.id = drfs.routine_slot_id
            WHERE drfs.feeder_location_id = '${feederId}' AND rtd.id = (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE feeder_location_id = '${feederId}' AND date = '${date}' AND mode = 'checktray')
            GROUP BY rtd.id, rtd.pond_id, rtd.today_dispensed_feed, drfs.feed_rate, drfs.esf, drfs.feed_interval, rtd.is_active, rtd.feed_type
            ;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForHydrophoneByZoneAndDateFromDB = async (zoneId, date) => {
    try {
        const sql = `
            SELECT
                sftsf.total_feed AS "maxFeed"
            FROM bo.schedule_hydrophone_feed sftsf
             WHERE sftsf.date = '${date}' AND sftsf.zone_id = '${zoneId}' AND sftsf.is_active=true;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForHydrophoneByZoneAndDateFromLiveFeedDB = async (zoneId, date) => {
    try {
        const sql = `
            SELECT
                    drfs.total_feed as "maxFeed"
                FROM live_feed.feeder_running_mode frm  
                join live_feed.routine_template_daily rtd on rtd.id = frm.routine_template_daily_id
                join live_feed.daily_routine_slots drs on drs.routine_template_daily_id  = frm.routine_template_daily_id 
                join live_feed.daily_routine_feeder_slots drfs on drfs.routine_slot_id = drs.id and drfs.zone_id = frm.zone_id and drfs.feeder_location_id = frm.feeder_location_id
             WHERE frm.date = '${date}' AND frm.zone_id = '${zoneId}' AND frm.mode = 'hydrophone' AND rtd.is_active = true;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForScheduleByFeederAndDateFromDB = async (feederLocationId, date) => {
    try {
        const sql = `
            SELECT 
                SUM(sftsf.total_feed) AS "maxFeed"
            FROM bo.schedule_feed_template_slot_feeder sftsf
            JOIN bo.schedule_feed_template_slot_pond sfp ON sftsf.schedule_feed_template_slot_pond_id = sfp.id
            WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederLocationId}' AND sfp.is_active=true;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getMaxFeedForScheduleByFeederAndDateFromLiveFeedDB = async (feederId, date) => {
    try {
        const sql = `
            SELECT 
                SUM(drfs.total_feed) AS "maxFeed"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            JOIN live_feed.feeder_running_mode frm ON frm.routine_template_daily_id = rtd.id
            WHERE drfs.feeder_location_id = '${feederId}' AND frm.feeder_location_id = '${feederId}' AND frm.date = '${date}' AND rtd.mode = 'schedule'
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
