#!/usr/bin/env node

/**
 * Optimized Script to run the aggregateFeederReadingsModeWiseJob
 * This script aggregates feeder readings from different modes (CheckTray, Schedule, Hydrophone, Truck Feed)
 * using a single combined query for better performance
 * 
 * Usage: node scripts/run-aggregate-feeder-readings-modewise-optimized.js
 */

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { pool } from '../interfaces/db/db_context.js';

const main = async () => {
    try {
        let totalDays = 1;
        console.log(`Starting optimized aggregateFeederReadingsModeWiseJob for days ${totalDays} to 1...`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        for (let days = totalDays; days >= 0; days--) {
            console.log(`\n📊 Processing day ${days} (${totalDays - days + 1}/${totalDays})...`);

            try {
                await aggregateFeederReadingsModeWise(days);
                console.log(`✅ Day ${days} completed successfully`);
            } catch (dayError) {
                console.error(`❌ Error processing day ${days}:`, dayError.message);
                logger.error(`aggregateFeederReadingsModeWiseJob failed for day ${days}: ${dayError.message}`, {
                    error: dayError.stack,
                    day: days
                });
                continue;
            }
        }

        console.log(`\n🎉 All days (${totalDays} to 1) processed successfully`);
        process.exit(0);
    } catch (error) {
        console.error('❌ Error running aggregateFeederReadingsModeWiseJob:', error.message);
        logger.error(`aggregateFeederReadingsModeWiseJob failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    }
};

process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error.message);
    logger.error(`Uncaught Exception in aggregateFeederReadingsModeWiseJob script: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
    logger.error(`Unhandled Rejection in aggregateFeederReadingsModeWiseJob script: ${reason}`, { promise, reason });
    process.exit(1);
});

export const getCombinedFeederModeSessionsFromDB = async (days) => {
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
            WHERE shf.date >= CURRENT_DATE - interval '${days} days'
                    AND shf.date < CURRENT_DATE - interval '${days - 1} days'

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
            WHERE shf.date >= CURRENT_DATE - interval '${days} days'
                    AND shf.date < CURRENT_DATE - interval '${days - 1} days'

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
            WHERE scf.date >= CURRENT_DATE - interval '${days} days'
                    AND scf.date < CURRENT_DATE - interval '${days - 1} days'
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
                ELSE MIN(today_dispensed_feed) - (MAX(first_spin_feed)/1000)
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

export const getTruckFeedSessionsFromDB = async (days) => {
    try {
        const sql = `
        WITH truck_feed_base AS (
            SELECT 
                0 AS slot_id,
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                date,
                total_feed,
                epoch_date,
                total_feed AS dispensed_feed
            FROM bo.truck_feed
            WHERE date >= CURRENT_DATE - interval '${days} days' 
              AND date < CURRENT_DATE - interval '${days - 1} days'
        )
        SELECT 
            slot_id,
            tenant_id,
            farm_id,
            pond_id,
            pond_name,
            feeder_location_id,
            date,
            SUM(dispensed_feed) AS total_feed,
            SUM(dispensed_feed) AS dispensed_feed,
            date AS created_at,
            'truckFeed' AS mode,
            MIN(epoch_date) AS mode_start_time,
            MAX(epoch_date) AS mode_end_time,
            '' AS zone_id,
            0 AS schedule_start_time,
            0 AS schedule_end_time
        FROM truck_feed_base
        GROUP BY
            slot_id, tenant_id, farm_id, pond_id, pond_name,
            feeder_location_id, date
        ORDER BY feeder_location_id;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getManualFeedSessionsFromDB = async (days) => {
    try {
        const sql = `
        WITH manual_feed_base AS (
            SELECT 
                0 AS slot_id,
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                '' AS feeder_location_id,
                date,
                feed_type,
                dispensed_feed,
                created_at AS epoch_date
            FROM iot.feeder_readings_agg
            WHERE mode = 'manual'
              AND date >= CURRENT_DATE - interval '${days} days' 
              AND date < CURRENT_DATE - interval '${days - 1} days'
        )
        SELECT 
            slot_id,
            tenant_id,
            farm_id,
            pond_id,
            pond_name,
            feeder_location_id,
            date,
            feed_type,
            SUM(dispensed_feed) AS total_feed,
            SUM(dispensed_feed) AS dispensed_feed,
            'manual' AS mode,
            MIN(epoch_date) AS mode_start_time,
            MAX(epoch_date) AS mode_end_time,
            '' AS zone_id,
            0 AS schedule_start_time,
            0 AS schedule_end_time
        FROM manual_feed_base
        GROUP BY
            slot_id, tenant_id, farm_id, pond_id, pond_name,
            feeder_location_id, date, feed_type
        ORDER BY pond_id, date;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const aggregateFeederReadingsModeWise = async (days) => {
    try {
        let [combinedSessions, liveFeedSessions, truckFeedSessions, manualFeedSessions] = await Promise.all([
            getCombinedFeederModeSessionsFromDB(days),
            getCombinedFeederModeSessionsFromLiveFeedDB(days),
            getTruckFeedSessionsFromDB(days),
            getManualFeedSessionsFromDB(days)
        ]);

        let allSessions = [...combinedSessions, ...liveFeedSessions, /* ...truckFeedSessions, ...manualFeedSessions */];

        if (allSessions.length === 0) {
            console.log(`No feeder sessions found for aggregation.`);
            return;
        } else {
            console.log(`Found ${allSessions.length} sessions to aggregate (Combined: ${combinedSessions.length}, LiveFeed: ${liveFeedSessions.length}, Truck: ${truckFeedSessions.length})`);
        }

        await insertFeederReadingsTimewiseAgg(allSessions);

        console.log(`Feeder readings mode-wise aggregated successfully...`)
    } catch (error) {
        logger.error(`Error in aggregateFeederReadingsModeWise: ${error.message}`, { error: error.stack });
        throw error;
    }
};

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
                updated_at = CURRENT_TIMESTAMP
            RETURNING *;
        `;

        const result = await pool.query(sql, []);
        console.log('Insert completed. Affected rows:', result.rowCount);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getCombinedFeederModeSessionsFromLiveFeedDB = async (days) => {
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
            WHERE drfs.date = CURRENT_DATE - interval '${days} days'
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


// main();
