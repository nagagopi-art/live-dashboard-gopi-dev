import 'dotenv/config';
import schedule from "node-schedule";
import moment from 'moment-timezone';
import { pool } from "../../interfaces/db/db_context.js";
import { logger } from "../../interfaces/logger.js";
import { pushAlertsToNATS } from '../../interfaces/nats/publisher.js';
import { SENSOR_TYPE } from '../../enum.js';
import { calculateAerationPercentageToDB, getStarterLookupFromDB, upsertStarterLookup } from "../../interfaces/db/starter.js";
import { format } from "../../utils.js";
import { runAggerateWaterpumpReadingsJob, runAggerateWaterpumpReadingsJobInLitres } from '../../interfaces/db/water_pump_sensor.js';
import { runAggregateFeederReadingsJob } from '../../interfaces/db/feeder-checktray-mode.js';
import { insertFeederReadingsTimewiseAgg } from '../../interfaces/db/feeder-checktray-mode.js';
import { getTruckFeedSessionsFromDB } from '../../interfaces/db/truck-feed.js';
import { getRecentHydrophoneDevicesFromHydrophoneDB } from '../../interfaces/db/hydrophone.js';
import { runPumpmonESessionsJob } from '../../interfaces/db/aggregation_functions/pumpmon_e_sessions.js'
import { runPumpmonGallonToleranceAggNewJob } from '../../interfaces/db/aggregation_functions/water_pump_consemption_sessions.js'
import { runFeederHourlyModeFeedJob } from '../../interfaces/db/aggregation_functions/feeder_hourly_mode_feed.js'
import { getFarmsByTimezone } from '../../interfaces/db/device.js';
import { FARM_TIMEZONES } from '../../utils.js';

export const aerationUptimeCalculations = async () => {
  try {
    let currentDate = new Date();
    let date = format(currentDate.addDays(-1));
    await calculateAerationPercentageToDB(date);
    console.log(`completed aeration up time josb for ${date}`)
  } catch (error) {
    logger.error(error.message);
  }
}

export const syncStarterLookupData = async () => {
  try {
    let aerators = await getStarterLookupFromDB();
    if (aerators.length > 0) {
      let aeratorsObj = aerators[0].get(0);
      await upsertStarterLookup(aeratorsObj);
      console.log(`Starter lookup synced successfully...`)
    }
  } catch (error) {
    logger.error(error.message);
  }
}

export const aggregateWaterpumpReadingsJob = async () => {

  try {
    await runAggerateWaterpumpReadingsJob();
    console.log(`Water pump readings aggregated successfully...`)
  } catch (error) {
    logger.error(error.message);
  }
}

export const aggregateWaterpumpReadingsJobInLitres = async () => {

  try {
    await runPumpmonGallonToleranceAggNewJob();
    console.log(`Water pump session data based on gallon tolerance aggregated successfully...`)
  } catch (error) {
    logger.error(error.message);
  }
}

export const aggregateWaterpumpAmpSessionsJob = async () => {
  try {
    await runPumpmonESessionsJob();
    console.log(`Water pump amp-based sessions aggregated successfully...`)
  } catch (error) {
    logger.error(error.message);
  }
}

export const aggregateFeederHourlyModeFeedJob = async (timezone) => {
  // Scheduled at minute 0 of each farm timezone's own local hour -- see the
  // timezone-aware bucketing note in interfaces/db/aggregation_functions/feeder_hourly_mode_feed.js.
  try {
    const farms = await getFarmsByTimezone(timezone);
    const farmIds = farms.map((farm) => farm.farmId);
    if (farmIds.length === 0) return;
    await runFeederHourlyModeFeedJob(timezone, farmIds);
    console.log(`Feeder hourly mode feed (total_esf) aggregated successfully for ${timezone}...`)
  } catch (error) {
    logger.error(error.message);
  }
}

// Backfill: trailing N months (default 3), run once per farm timezone, chunked into per-day
// calls so each iot.feeder_readings scan stays bounded to the hypertable's day-sized chunks
// instead of one multi-month scan per farm. Not scheduled from cron.js -- invoked by
// scripts/run-feeder-hourly-mode-feed-backfill.js.
export const backfillFeederHourlyModeFeedJob = async (months = 3) => {
  for (const timezone of FARM_TIMEZONES) {
    try {
      const farms = await getFarmsByTimezone(timezone);
      const farmIds = farms.map((farm) => farm.farmId);
      if (farmIds.length === 0) {
        console.log(`[FEEDER-HOURLY-MODE-FEED-BACKFILL] [${timezone}] No farms for this timezone, skipping`);
        continue;
      }

      // Matches runFeederHourlyModeFeedJob's default upper bound (start of the current local
      // hour) so the backfill's last chunk hands off cleanly to the regular hourly job.
      const end = moment().tz(timezone).startOf('hour');
      const start = end.clone().subtract(months, 'months');
      console.log(`[FEEDER-HOURLY-MODE-FEED-BACKFILL] [${timezone}] ${farmIds.length} farm(s), ${start.format('YYYY-MM-DD HH:mm')} -> ${end.format('YYYY-MM-DD HH:mm')}`);

      let cursor = start.clone().startOf('day');
      while (cursor.isBefore(end)) {
        const chunkStart = moment.max(cursor, start);
        const chunkEnd = moment.min(cursor.clone().add(1, 'day'), end);
        try {
          await runFeederHourlyModeFeedJob(timezone, farmIds, chunkStart.toDate(), chunkEnd.toDate());
          console.log(`[FEEDER-HOURLY-MODE-FEED-BACKFILL] [${timezone}] ${chunkStart.format('YYYY-MM-DD HH:mm')} -> ${chunkEnd.format('YYYY-MM-DD HH:mm')} done`);
        } catch (error) {
          logger.error(`[FEEDER-HOURLY-MODE-FEED-BACKFILL] [${timezone}] chunk ${chunkStart.format('YYYY-MM-DD')} failed: ${error.message}`);
        }
        cursor.add(1, 'day');
      }
    } catch (error) {
      logger.error(`[FEEDER-HOURLY-MODE-FEED-BACKFILL] [${timezone}] ${error.message}`);
    }
  }
}

export const aggregateFeederReadingsJob = async () => {
  try {
    await runAggregateFeederReadingsJob();
    console.log(`Feeder readings aggregated successfully...`)
  } catch (error) {
    console.log(error);
    logger.error(error.message);
  }
}
export const aggregateFeederReadingsModeWiseJob = async () => {
  const startTime = new Date();
  console.log(`🕐 Starting feeder mode-wise aggregation at ${startTime.toISOString()}`);

  try {
    let [/* combinedSessions,  liveFeedSessions,*/ truckFeedSessions] = await Promise.all([
      // getCombinedFeederModeSessionsFromDB(),
      // getCombinedFeederModeSessionsFromLiveFeedDB(),
      getTruckFeedSessionsFromDB()
    ]);
    let allSessions = [/* ...combinedSessions,  ...liveFeedSessions,*/ ...truckFeedSessions];

    console.log(`📊 Found ${allSessions.length} total sessions (${truckFeedSessions.length} truck feed)`);

    if (allSessions.length === 0) {
      console.log(`No feeder sessions found for aggregation.`);
      return;
    }

    const insertStartTime = new Date();
    await insertFeederReadingsTimewiseAgg(allSessions);
    const insertEndTime = new Date();
    const insertDuration = (insertEndTime - insertStartTime) / 1000;

    console.log(`✅ Feeder readings mode-wise aggregated successfully. Insert took ${insertDuration.toFixed(2)} seconds`);

    const endTime = new Date();
    const totalDuration = (endTime - startTime) / 1000;
    console.log(`⏱️  Total aggregation time: ${totalDuration.toFixed(2)} seconds`);
  } catch (error) {
    console.log(error);
    logger.error(error.message);
    const errorTime = new Date();
    const errorDuration = (errorTime - startTime) / 1000;
    console.log(`❌ Aggregation failed after ${errorDuration.toFixed(2)} seconds`);
  }
}

export const getCombinedFeederModeSessionsFromDB = async () => {
    try {
        const sql = `
        WITH feeder_base AS (
            -- Hydrophone Mode
            SELECT 
                shfs.id AS slot_id,
                shf.tenant_id, shf.farm_id, shf.pond_id, shf.pond_name,
                fr.feeder_location_id,
                shf.date, shf.total_feed, shf.zone_id,
                shfs.start_time, shfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                'hydrophone' AS mode
            FROM bo.schedule_hydrophone_feed shf
            JOIN bo.schedule_hydrophone_feed_slot shfs 
                ON shf.id = shfs.schedule_hydrophone_feed_id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = shfs.id
                AND fr.operation_mode='hydrophone'
                AND fr.frame_info IN (4, 5)
                AND fr.pond_id = shf.pond_id
            WHERE shf.date >= CURRENT_DATE - interval '1 days'

            UNION ALL

            -- Schedule Mode
            SELECT
                shfs.id AS slot_id,
                shf.tenant_id, shf.farm_id, shf.pond_id, shf.pond_name,
                fr.feeder_location_id,
                shf.date, shf.total_feed, '' AS zone_id,
                shfs.start_time, shfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                'schedule' AS mode
            FROM bo.schedule_feed_template_slot_pond shf
            JOIN bo.schedule_feed_template_slot_feeder shfs
                ON shf.id = shfs.schedule_feed_template_slot_pond_id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = shfs.id
                AND fr.operation_mode='schedule'
                AND fr.frame_info IN (4, 5)
            WHERE shf.date >= CURRENT_DATE - interval '1 days'

            UNION ALL

            -- CheckTray Mode
            SELECT
                scfs.id AS slot_id,
                scf.tenant_id, scf.farm_id, scf.pond_id, scf.pond_name,
                fr.feeder_location_id,
                scf.date, scf.total_feed, '' AS zone_id,
                scfs.start_time, scfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                'checktray' AS mode
            FROM bo.schedule_checktray_feed scf
            JOIN bo.schedule_checktray_feed_slot scfs
                ON scf.id = scfs.schedule_checktray_feed_id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = scfs.id
                AND fr.operation_mode='checktray'
                AND fr.frame_info IN (4, 5)
                AND fr.pond_id = scf.pond_id
            WHERE scf.date >= CURRENT_DATE - interval '1 days'
        ),

        -- Order chronologically per feeder
        ordered AS (
            SELECT * 
            FROM feeder_base
            ORDER BY feeder_location_id, epoch_date
        ),

        -- Session break when MODE changes for same feeder
        feeder_with_breaks AS (
            SELECT fb.*,
                CASE 
                    WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id
                            ORDER BY fb.epoch_date
                        ) IS DISTINCT FROM fb.mode
                    THEN 1 ELSE 0
                END AS session_break
            FROM ordered fb
        ),

        -- Session numbers only by feeder_location_id
        feeder_sessions AS (
            SELECT fwb.*,
                SUM(session_break) OVER (
                    PARTITION BY fwb.feeder_location_id
                    ORDER BY fwb.epoch_date
                ) AS session_num
            FROM feeder_with_breaks fwb
        ),
        -- First dispensed_spin_feed per session
        with_first_spin AS (
            SELECT fs.*,
                FIRST_VALUE(dispensed_spin_feed) OVER (
                    PARTITION BY feeder_location_id, session_num 
                    ORDER BY epoch_date
                ) AS first_spin_feed
            FROM feeder_sessions fs
        )
        -- Final aggregated result
        SELECT 
            slot_id, tenant_id, farm_id, pond_id, pond_name,
            feeder_location_id, date, mode, zone_id,

            -- dispensed feed logic
            COALESCE(MAX(today_dispensed_feed),0) -
            CASE
                WHEN MIN(today_dispensed_feed)=0 THEN 0
                ELSE MIN(today_dispensed_feed) - ROUND((MAX(first_spin_feed)/1000)::numeric, 2)
            END AS dispensed_feed,

            MIN(epoch_date) AS mode_start_time,
            MAX(epoch_date) AS mode_end_time,
            MIN(start_time) AS schedule_start_time,
            MAX(end_time) AS schedule_end_time,
            session_num

        FROM with_first_spin
        GROUP BY slot_id, tenant_id, farm_id, pond_id, pond_name,
                feeder_location_id, date, zone_id, mode, session_num
        ORDER BY feeder_location_id, session_num, mode_start_time;
        `;

        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const getCombinedFeederModeSessionsFromLiveFeedDB = async () => {
    try {
        const sql = `
        WITH feeder_base AS (
            SELECT
                drfs.id AS slot_id,
                drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name,
                fr.feeder_location_id,
                drfs.date, drfs.total_feed, drfs.zone_id,
                drfs.start_time, drfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                rtd.mode
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs
                ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd
                ON drs.routine_template_daily_id = rtd.id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = drfs.id
                AND fr.operation_mode = rtd.mode
                AND fr.frame_info IN (4, 5)
                AND fr.pond_id = drfs.pond_id
            WHERE drfs.date >= CURRENT_DATE - interval '1 days'
            AND fr.epoch_date >= rtd.routine_date - interval '2 days' 
            AND fr.epoch_date <= rtd.routine_date + interval '2 days'
        ),

        -- Order chronologically per feeder
        ordered AS (
            SELECT *
            FROM feeder_base
            ORDER BY feeder_location_id, epoch_date
        ),

        -- Session break when MODE changes for same feeder
        feeder_with_breaks AS (
            SELECT fb.*,
                case
	                WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id, fb.slot_id
                            ORDER BY fb.epoch_date
                        ) IS NULL THEN 0
                    WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id, fb.slot_id
                            ORDER BY fb.epoch_date
                        ) IS DISTINCT FROM fb.mode
                    THEN 1 ELSE 0
                END AS session_break
            FROM ordered fb
        ),

        -- Session numbers only by feeder_location_id
        feeder_sessions AS (
            SELECT fwb.*,
                SUM(session_break) OVER (
                    PARTITION BY fwb.feeder_location_id, fwb.slot_id
                    ORDER BY fwb.epoch_date
                ) AS session_num
            FROM feeder_with_breaks fwb
        ),

        -- First dispensed_spin_feed per session
        with_first_spin AS (
            SELECT fs.*,
                FIRST_VALUE(dispensed_spin_feed) OVER (
                    PARTITION BY feeder_location_id, session_num, slot_id
                    ORDER BY epoch_date
                ) AS first_spin_feed
            FROM feeder_sessions fs
        ),

        session_level AS (
            SELECT
                slot_id, tenant_id, farm_id, pond_id, pond_name,
                feeder_location_id, date, mode, zone_id,
                session_num,
                COALESCE(MAX(today_dispensed_feed), 0) -
                CASE
                    WHEN MIN(today_dispensed_feed)=0 THEN 0
                    ELSE MIN(today_dispensed_feed) - ROUND((MAX(first_spin_feed)/1000)::numeric, 2)
                END AS dispensed_feed,
                MIN(epoch_date) AS mode_start_time,
                MAX(epoch_date) AS mode_end_time,
                MIN(start_time) AS schedule_start_time,
                MAX(end_time) AS schedule_end_time
            FROM with_first_spin
            GROUP BY slot_id, tenant_id, farm_id, pond_id, pond_name,
                    feeder_location_id, date, zone_id, mode, session_num
        )
        SELECT
            slot_id, tenant_id, farm_id, pond_id, pond_name,
            feeder_location_id, date, mode, zone_id,
            dispensed_feed,
            mode_start_time,
            mode_end_time,
            schedule_start_time,
            schedule_end_time,
            session_num
        FROM session_level
        ORDER BY feeder_location_id, session_num, mode_start_time;
        `;

        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const dailyfeedJob = async () => {
  try {
    const sql = `
        WITH feed_dispensed_by_device as (
            select pond_id, device_id,max(today_dispensed_feed) as feed_dispensed_today, date(current_timestamp) as date
            from iot.feeder_readings
            where date(epoch_date) = CURRENT_DATE - 1
            group by pond_id,device_id
        ),
         total_feed_dispensed_to_pond as (
             select pond_id as pond_id,sum(feed_dispensed_today) as feed_dispensed_today,max(date) as date
             from feed_dispensed_by_device group by pond_id
         )
        update bo.pond_daily_config pdc  SET feed_dispensed=tfdtp.feed_dispensed_today
        FROM total_feed_dispensed_to_pond tfdtp
        where pdc.pond_id=tfdtp.pond_id and pdc.date=tfdtp.date;
       `;
    await pool.query(sql, [])
    console.log(`Feed dispensed updated successfully...`)
  } catch (error) {
    logger.error(error.message);
  }
}

export const alertFeedNotSendingDataJob = async () => {
  try {
    // Feeder
    const sqlFeeder = `
            select deviceid from dc.devicestatus where type='AF_FDC' and isonline=true and deviceid not in(
                    select device_id from iot.feeder_readings_lr where epoch_date>now() - interval '15 minutes'
            );
        `;
    let resultsFeeder = await pool.query(sqlFeeder, [])
    if (resultsFeeder.rows.length > 0) {
      for (const row of resultsFeeder.rows) {
        await pushAlertsToNATS({ deviceId: row.deviceid, epochDate: (new Date()).toISOString(), device: SENSOR_TYPE.FEEDER, alertType: "FEEDER_NOT_SENDING_DATA" });
      }
    }

    // Hydrophone
    const sqlHydrophone = `select deviceid from dc.devicestatus where type='FM';`;
    let resultsHydrophone = await pool.query(sqlHydrophone, [])
    if (resultsHydrophone.rows.length > 0) {
      let resultsHydrophoneFromDB = await getRecentHydrophoneDevicesFromHydrophoneDB();
      let hydrophoneIds = resultsHydrophoneFromDB.rows.map((row) => row.deviceid);
      let hydrophoneIdsNotSendingData = resultsHydrophone.rows.filter((row) => !hydrophoneIds.includes(row.deviceid));
      let hydrophoneIdsSendingData = resultsHydrophone.rows.filter((row) => hydrophoneIds.includes(row.deviceid));
      if (hydrophoneIdsNotSendingData.length > 0) {
        for (const row of hydrophoneIdsNotSendingData) {
          await pushAlertsToNATS({ deviceId: row.deviceid, epochDate: (new Date()).toISOString(), device: SENSOR_TYPE.HYDROPHONE, alertType: "HYDROPHONE_NOT_SENDING_DATA" });
        }
      }
      if (hydrophoneIdsSendingData.length > 0) {
        for (const row of hydrophoneIdsSendingData) {
          await pushAlertsToNATS({ deviceId: row.deviceid, epochDate: (new Date()).toISOString(), device: SENSOR_TYPE.HYDROPHONE, alertType: "HYDROPHONE_SENDING_DATA" });
        }
      }
    }
    console.log(`Alerts sent successfully...`)
  } catch (error) {
    logger.error(error.message);
  }
  return;
}

const API_BASE = `http://localhost:${process.env.PORT || 3000}`;

export const broadcastRecentHydrophoneDevicesJob = async () => {
  try {
    const result = await getRecentHydrophoneDevicesFromHydrophoneDB();
    const deviceIds = result.rows.map(row => row.deviceid);
    await fetch(`${API_BASE}/api/pushToSocket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'live', data: [{ sensorType: 'hydrophoneResponse', deviceIds }] }),
    });
    console.log(`Recent hydrophone devices broadcasted to socket: ${deviceIds.length} devices`);
  } catch (error) {
    logger.error(error.message);
  }
}
