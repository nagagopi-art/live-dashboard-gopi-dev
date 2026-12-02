import { FEEDER_MODE } from '../../enum.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
export const createFeedTemplateToDB = async (name, farmId) => {
    try {
        const sql = `
        insert into bo.feed_template(name, farm_id) values('${name}', '${farmId}')
        RETURNING *;
       `;
        let result = await pool.query(sql, [])
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateFeedTemplateInDB = async (templateId, updates) => {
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
            UPDATE bo.feed_template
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



export const getFeedTemplatesFromDB = async (farmId) => {
    try {
        const sql = `
        SELECT 
            id,
            farm_id AS "farmId",
            name, 
            created_at AS "createdAt" 
        FROM bo.feed_template 
        WHERE farm_id = '${farmId}';
    `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeedTemplateInDB = async (templateId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots first
        await client.query('DELETE FROM bo.feed_template_slot WHERE template_id = $1', [templateId]);
        // Delete the template
        const result = await client.query('DELETE FROM bo.feed_template WHERE id = $1 RETURNING *', [templateId]);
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

export const createFeedTypeToDB = async (name, farmId, calibration) => {
    try {
        const sql = `
            INSERT INTO bo.feed_type (name, farm_id, calibration) 
            VALUES ('${name}', '${farmId}', ${calibration})
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTypesFromDB = async (farmId) => {
    try {
        const sql = `
            SELECT 
                id,
                farm_id AS "farmId",
                calibration,
                name, 
                created_at AS "createdAt" 
            FROM bo.feed_type 
            WHERE farm_id = '${farmId}';
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const deleteFeedTypeInDB = async (id) => {
    try {
        const sql = `
        DELETE FROM bo.feed_type
        WHERE id = '${id}'
        RETURNING *;
    `;
        let result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeedTypeInDB = async (id, updates) => {
    try {
        const fieldMapping = {
            farmId: 'farm_id',
            name: 'name',
            calibration: 'calibration'
        };

        // Build SET clause dynamically
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);

        const sql = `
            UPDATE bo.feed_type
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

export const createFeedTemplateSlotToDB = async (templateId, name, feedRatio, startTime, endTime) => {
    try {
        const sql = `
            INSERT INTO bo.feed_template_slot (template_id, name, feed_ratio, start_time, end_time) 
            VALUES (${templateId}, '${name}', ${feedRatio}, ${startTime}, ${endTime})
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplateSlotsFromDB = async (templateId) => {
    try {
        const sql = `
            SELECT 
                id,
                template_id AS "templateId",
                name, 
                feed_ratio AS "feedRatio", 
                start_time AS "startTime", 
                end_time AS "endTime", 
                created_at AS "createdAt" 
            FROM bo.feed_template_slot 
            WHERE template_id = ${templateId};
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeedTemplateSlotInDB = async (id, updates) => {
    try {
        const fieldMapping = {
            name: 'name',
            feedRatio: 'feed_ratio',
            templateId: 'template_id',
            startTime: 'start_time',
            endTime: 'end_time'
        };
        const fields = Object.keys(updates);
        if (fields.length === 0) throw new Error('No fields to update');
        const setClause = fields.map((key, idx) => `${fieldMapping[key] || key} = $${idx + 1}`).join(', ');
        const values = fields.map(key => updates[key]);
        const sql = `
            UPDATE bo.feed_template_slot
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

export const createScheduleFeedPondToDB = async (tenantId, farmId, pondId, pondName, totalFeed, esf, date, startTime, endTime, feeders, zoneId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const sql = `
            INSERT INTO bo.schedule_feed_template_slot_pond (tenant_id, farm_id, pond_id, pond_name, total_feed, esf,date,start_time,end_time) 
            VALUES ('${tenantId}', '${farmId}','${pondId}', '${pondName}', ${totalFeed}, ${esf},'${date}',${startTime},${endTime})
            RETURNING id;
        `;
        let result = await client.query(sql, []);
        const feederModeValues = feeders.map(f => `(
            '${tenantId}',
            '${pondId}',
            '${date}',
            '${FEEDER_MODE.SCHEDULE}',
            '${zoneId}',
            '${f}'
        )`).join(',');
        const feederModeSql = `
                INSERT INTO bo.feeder_mode (tenant_id, pond_id, date,mode,zone_id,feeder_location_id)
                VALUES ${feederModeValues}
                ON CONFLICT (feeder_location_id,date)
                DO UPDATE SET mode = EXCLUDED.mode, updated_at = CURRENT_TIMESTAMP,zone_id = EXCLUDED.zone_id
                RETURNING *;
            `;
        await client.query(feederModeSql);
        await client.query('COMMIT');

        return result.rows[0].id;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    }
    finally {
        client.release();
    }
};

export const createScheduleFeedTemplateSlotFeederToDB = async (data) => {
    try {
        const values = data.map(d => `(
            '${d.feederId}','${d.zoneId}', ${d.scheduleFeedPondId}, '${d.tenantId}', ${d.totalFeed}, ${d.esf}, ${d.feedInterval}, ${d.isActive}, '${d.date}', ${d.startTime}, ${d.endTime}
        )`).join(',');

        const sql = `
            INSERT INTO bo.schedule_feed_template_slot_feeder (
                feeder_id, zone_id, schedule_feed_template_slot_pond_id, tenant_id, total_feed, esf, feed_interval, is_active, date, start_time, end_time
            ) VALUES ${values}
            RETURNING *;
        `;

        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {

        logger.error(error.message);
        throw error;
    }
};

export const getSchedulesForDayAndFeederFromDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT 
                sfp.id AS "scheduleId",
                sfp.id AS "psid",
                sftsf.id AS "fsid",
                sftsf.start_time AS "st",
                sftsf.end_time AS "et",
                sftsf.total_feed AS "tf",
                sftsf.esf,
                sftsf.feed_interval AS "fi",
                sfp.is_active AS "isSchAct",
                sftsf.is_active AS "isSlotAct"
            FROM bo.schedule_feed_template_slot_feeder sftsf
            JOIN bo.schedule_feed_template_slot_pond sfp ON sftsf.schedule_feed_template_slot_pond_id = sfp.id
            WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederId}' AND sfp.is_active=true;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getScheduleSlotsForDayAndFeederFromDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT 
                sftsf.start_time AS "st",
                sftsf.end_time AS "et",
                sftsf.is_active AS "isSlotAct"
            FROM bo.schedule_feed_template_slot_feeder sftsf
            JOIN bo.schedule_feed_template_slot_pond sfp ON sftsf.schedule_feed_template_slot_pond_id = sfp.id
            WHERE sftsf.date = '${date}' AND sftsf.feeder_id = '${feederId}' AND sfp.is_active=true;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getScheduleRoutineForDayAndFeederFromLiveFeedDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT 
                drfs.routine_slot_id AS "scheduleId",
                drfs.routine_slot_id AS "psid",
                drfs.id AS "fsid",
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drfs.total_feed AS "tf",
                drfs.esf,
                drfs.feed_interval AS "fi",
                rtd.is_active AS "isSchAct",
                drfs.is_active AS "isSlotAct",
                COALESCE(rtd.feed_type, '') AS "feedType"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            JOIN live_feed.feeder_running_mode frm ON frm.routine_template_daily_id = rtd.id
            WHERE drfs.feeder_location_id = '${feederId}' AND frm.feeder_location_id = '${feederId}' AND frm.date = '${date}' AND rtd.mode = 'schedule'
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getScheduleSlotsForDayAndFeederFromLiveFeedDB = async (date, feederId) => {
    try {
        const sql = `
            SELECT 
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drs.is_active AS "isSlotAct"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            JOIN live_feed.feeder_running_mode frm ON frm.routine_template_daily_id = rtd.id
            WHERE drfs.feeder_location_id = '${feederId}' AND frm.feeder_location_id = '${feederId}' AND frm.date = '${date}' AND rtd.mode = 'schedule'
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getSchedulesForPondOrFarmFromDB = async (farmId, pondId, date) => {
    try {
        let pondOrFarmPredicate = ` pond_id = '${pondId}' `;
        if (farmId) {
            pondOrFarmPredicate = ` farm_id = '${farmId}' `;
        }
        const sql = `
    WITH schedule_feed_template_slot_pond AS (select sftsp.pond_id    AS "pondId",
                                                     sftsp.pond_name  AS "pondName",
                                                     sftsp.farm_id    AS "farmId",
                                                     sftsp.id         AS "id",
                                                     sftsp.esf        AS "esf",
                                                     sftsp.total_feed AS "totalFeed",
                                                     sftsp.start_time AS "startTime",
                                                     sftsp.end_time   AS "endTime",
                                                     sftsp.is_active  AS "isActive",
                                                     sftsp.date,
                                                     sftsp.created_at AS "feederScheduleCreatedAt",
                                                     sftsp.updated_at AS "feederScheduleUpdatedAt"
                                              from bo.schedule_feed_template_slot_pond sftsp
                                              where ${pondOrFarmPredicate}
                                                and date = '${date}'),
    slot_group AS (
        select sftsp.date
        , sftsf.zone_id
       , sftsp.id as "scheduleId"
       , sftsp."pondId" AS "pondId"
       , sftsp."pondName"
       , sftsp."farmId"
       , sftsp.esf
       , sftsp."totalFeed"
       , sftsp."startTime"
       , sftsp."endTime"
       , sftsp."isActive"
       , jsonb_agg(jsonb_build_object('slotId'
       , sftsf.id
       , 'feederId'
       , sftsf.feeder_id
       , 'scheduleFeedTemplateSlotPondId'
       , sftsf.schedule_feed_template_slot_pond_id
       , 'feedTemplateSlotId'
       , sftsf.feed_template_slot_id
       , 'startTime'
       , sftsf.start_time
       , 'endTime'
       , sftsf.end_time
       , 'totalFeed'
       , sftsf.total_feed
       , 'esf'
       , sftsf.esf
       , 'feedInterval'
       , sftsf.feed_interval
       , 'isActive'
       , sftsf.is_active
       , 'feederScheduleCreatedAt'
       , sftsf.created_at
        ,'zoneId',
        sftsf.zone_id
        )) AS feedSlots
        from schedule_feed_template_slot_pond sftsp
        INNER JOIN bo.schedule_feed_template_slot_feeder sftsf ON sftsf.schedule_feed_template_slot_pond_id = sftsp.id
        group by sftsf.zone_id,sftsp.date,sftsp."pondId"
       , sftsp.id
       , sftsp."pondName"
       , sftsp."pondName"
       , sftsp."farmId"
       , sftsp.esf
       , sftsp."totalFeed"
       , sftsp."startTime"
       , sftsp."endTime"
       , sftsp."isActive"
        )

    select sg.zone_id AS "zoneId",cast(sg.date as varchar) AS "date",sg."pondId" AS "pondId",sg."pondName" AS "pondName",sg."farmId" AS "farmId",jsonb_agg(jsonb_build_object('scheduleId',sg."scheduleId",'esf',esf,'totalFeed',"totalFeed",'startTime',"startTime",'endTime',"endTime",'isActive',"isActive",'feederSlots',feedSlots)) as "schedules" from slot_group sg
    group by sg.zone_id,sg.date,sg."pondId",sg."pondName",sg."farmId"
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateScheduleFeedTemplateSlotFeederInDB = async (feeders) => {
    try {
        if (!feeders || feeders.length === 0) return [];

        // Build the VALUES string for bulk update  
        const values = feeders.map(f => `(
        ${f.id}, 
        ${f.totalFeed}, 
        ${f.esf}, 
        ${f.feedInterval}, 
        ${f.isActive},
        ${f.startTime},
        ${f.endTime}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_feed_template_slot_feeder AS ff
        SET 
          total_feed     = v.totalFeed,
          esf           = v.esf, 
          feed_interval = v.feedInterval,
          is_active     = v.isActive,
          updated_at    = CURRENT_TIMESTAMP,
          start_time    = v.start_time,
          end_time      = v.end_time
        FROM (
            VALUES ${values}
        ) AS v(id, totalFeed, esf, feedInterval, isActive,start_time,end_time)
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

export const updateScheduleFeedTemplateSlotPondInDB = async (ponds) => {
    try {
        if (!ponds || ponds.length === 0) return [];

        // Build the VALUES string for bulk update
        const values = ponds.map(p => `(
        ${p.id}, 
        ${p.totalFeed}, 
        ${p.esf}, 
        ${p.isActive},
        ${p.startTime},
        ${p.endTime}
    )`).join(',');

        const sql = `
        UPDATE bo.schedule_feed_template_slot_pond AS pp
        SET 
          total_feed  = v.totalFeed,
          esf        = v.esf,
          is_active  = v.isActive, 
          updated_at = CURRENT_TIMESTAMP,
            start_time = v.start_time,
            end_time = v.end_time
        FROM (
            VALUES ${values}
        ) AS v(id, totalFeed, esf, isActive,start_time,end_time)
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


export const getScheduleFeedDispensedReportFromDB = async (tenantId, pondId, startDate, endDate) => {
    try {
        const sql = `
            
            SELECT 
                sftsp.pond_id AS "pondId",
                sftsp.pond_name AS "pondName",
                sftsp.id AS "pondSlotId",
                sftsf.id AS "feederSlotId",
                coalesce(frg.dispensed_feed,0) AS "dispensedFeed",
                coalesce(sftsf.feeder_id,'') AS "feederLocationId",
                coalesce(frg.total_feed,0) AS "totalFeed",
                sftsf.start_time AS "startTime",
                sftsf.end_time AS "endTime" 
            FROM  bo.schedule_feed_template_slot_pond sftsp 
                 INNER JOIN bo.schedule_feed_template_slot_feeder sftsf ON sftsf.schedule_feed_template_slot_pond_id=sftsp.id
                 LEFT JOIN iot.feeder_readings_agg frg ON sftsf.id=frg.slot_id and frg.mode='schedule'
                WHERE  sftsp.tenant_id=$1 
                AND sftsp.pond_id = $2
                AND sftsp.date >= $3
                AND sftsp.date <= $4
        `;
        const result = await pool.query(sql, [tenantId, pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};



export const deleteScheduleToDB = async (tenantId, scheduleId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Delete slots
        const deleteSlotSql = `
            delete from bo.schedule_feed_template_slot_feeder scfs
            using bo.schedule_feed_template_slot_pond scf
            where  scf.id = scfs.schedule_feed_template_slot_pond_id and scf.tenant_id=$1 and scfs.schedule_feed_template_slot_pond_id=$2;
        `;
        await pool.query(deleteSlotSql, [tenantId, scheduleId]);

        //  Delete schedule
        const deleteSchduleSql = `
            delete from bo.schedule_feed_template_slot_pond where  tenant_id=$1 AND id=$2;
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

export const getFeederScheduleModeSessionsFromDB = async () => {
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
        FROM bo.schedule_feed_template_slot_pond shf
        INNER JOIN bo.schedule_feed_template_slot_feeder shfs
            ON shf.id = shfs.schedule_feed_template_slot_pond_id
        INNER JOIN iot.feeder_readings fr
            ON fr.feeder_slot_id = shfs.id
        AND fr.operation_mode = 'schedule'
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
        'schedule' AS mode,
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
};