import { logger } from '../logger.js';
import { pool } from './db_context.js'
export const insertTruckFeedDataToDB = async (tenantId,pondId,pondName,farmId,feederLocationId, date, hour, epoch, epochDate, totalFeed,feedType,aiObservation,userObservation,aiSuggestion,feedPercentage,checktrayCount,shrimpWeight,abw,deadPieceCount,dailyMortalityPct=0) => {
    try {
        let sql = `
        insert into bo.truck_feed(tenant_Id, pond_Id, pond_Name, farm_Id, feeder_location_Id, date, hour, epoch, epoch_date, total_feed, feed_type, ai_observations,user_observations,ai_suggestions, feed_percentage, checktray_count, shrimp_weight, abw, dead_piece_count, daily_mortality_pct, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, current_timestamp)
        ON CONFLICT on constraint unique_feeder_location_id_date_hour
        DO update set total_feed = EXCLUDED.total_feed, feed_percentage = EXCLUDED.feed_percentage, checktray_count = EXCLUDED.checktray_count, shrimp_weight = EXCLUDED.shrimp_weight, abw = EXCLUDED.abw, dead_piece_count = EXCLUDED.dead_piece_count, daily_mortality_pct = EXCLUDED.daily_mortality_pct
        `;
        await pool.query(sql, [tenantId,pondId,pondName,farmId,feederLocationId, date, hour, epoch, epochDate, totalFeed,feedType,aiObservation,userObservation,aiSuggestion,feedPercentage,checktrayCount,shrimpWeight,abw,deadPieceCount,dailyMortalityPct]);
        return true;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const upsertTruckFeedReadingsBulkToDB = async (readings) => {
    try {
        const columnsPerRow = 20;
        const values = [];
        const rowPlaceholders = readings.map((reading, index) => {
            const offset = index * columnsPerRow;
            const placeholders = Array.from({ length: columnsPerRow }, (_, i) => `$${offset + i + 1}`);
            values.push(
                reading.tenantId,
                reading.pondId,
                reading.pondName,
                reading.farmId,
                reading.feederLocationId,
                reading.date,
                reading.hour,
                reading.epoch,
                reading.epochDate,
                reading.totalFeed,
                reading.feedType,
                reading.aiObservation,
                reading.userObservation,
                reading.aiSuggestion,
                reading.feedPercentage,
                reading.checktrayCount,
                reading.shrimpWeight,
                reading.abw,
                reading.deadPieceCount,
                reading.dailyMortalityPct ?? 0
            );
            return `(${placeholders.join(', ')}, current_timestamp)`;
        });

        const sql = `
        insert into bo.truck_feed(tenant_Id, pond_Id, pond_Name, farm_Id, feeder_location_Id, date, hour, epoch, epoch_date, total_feed, feed_type, ai_observations, user_observations, ai_suggestions, feed_percentage, checktray_count, shrimp_weight, abw, dead_piece_count, daily_mortality_pct, created_at)
        VALUES ${rowPlaceholders.join(', ')}
        ON CONFLICT on constraint unique_feeder_location_id_date_hour
        DO update set total_feed = EXCLUDED.total_feed, feed_percentage = EXCLUDED.feed_percentage, checktray_count = EXCLUDED.checktray_count, shrimp_weight = EXCLUDED.shrimp_weight, abw = EXCLUDED.abw, dead_piece_count = EXCLUDED.dead_piece_count, daily_mortality_pct = EXCLUDED.daily_mortality_pct
        `;
        await pool.query(sql, values);
        return true;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getTruckReadingsFromDB = (async (pondId, farmId,startDate,endDate) => {
    try {   
        // Per-reading dailyMortalityPct is stored on each truck_feed row.
        let sql = `select tf.id, tf.pond_id AS "pondId", tf.farm_id AS "farmId", cast(tf.date as varchar) as date, tf.hour, tf.epoch, tf.epoch_date AS "epochDate", tf.total_feed AS "totalFeed", tf.feeder_location_id AS "feederLocationId", tf.ai_observations AS "aiObservation", tf.user_observations AS "userObservation", tf.ai_suggestions AS "aiSuggestion", tf.feed_percentage AS "feedPercentage", tf.checktray_count AS "checktrayCount", tf.shrimp_weight AS "shrimpWeight", tf.abw, tf.dead_piece_count AS "deadPieceCount", COALESCE(tf.daily_mortality_pct, 0) AS "dailyMortalityPct" from bo.truck_feed tf where tf.pond_id = '${pondId}' and tf.date between '${startDate}' and '${endDate}'`;
        if (farmId) {
            sql = `select tf.id, tf.pond_id AS "pondId", tf.farm_id AS "farmId", cast(tf.date as varchar) as date, tf.hour, tf.epoch, tf.epoch_date AS "epochDate", tf.total_feed AS "totalFeed", tf.feeder_location_id AS "feederLocationId", tf.ai_observations AS "aiObservation", tf.user_observations AS "userObservation", tf.ai_suggestions AS "aiSuggestion", tf.feed_percentage AS "feedPercentage", tf.checktray_count AS "checktrayCount", tf.shrimp_weight AS "shrimpWeight", tf.abw, tf.dead_piece_count AS "deadPieceCount", COALESCE(tf.daily_mortality_pct, 0) AS "dailyMortalityPct" from bo.truck_feed tf where tf.farm_id = '${farmId}' and tf.date between '${startDate}' and '${endDate}'`;
        }
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
});

export const getLatestTruckFeedReadingsFromDB = (async (farmId,date) => {
    try {   
        let sql = `
        with latest_truct_feed AS (select *,
                                  row_number() over (PARTITION BY feeder_location_id ORDER BY hour desc) as row_number
                           from bo.truck_feed
                           where farm_id='${farmId}' and  date = '${date}')
select ltf.id, ltf.pond_id AS "pondId", ltf.farm_id AS "farmId", cast(ltf.date as varchar) as date, ltf.hour, ltf.epoch, ltf.epoch_date AS "epochDate", ltf.total_feed AS "totalFeed", ltf.feeder_location_id AS "feederLocationId", ltf.ai_observations AS "aiObservation", ltf.user_observations AS "userObservation", ltf.ai_suggestions AS "aiSuggestion", ltf.feed_percentage AS "feedPercentage", ltf.checktray_count AS "checktrayCount", ltf.shrimp_weight AS "shrimpWeight", ltf.abw, ltf.dead_piece_count AS "deadPieceCount", COALESCE(pm.daily_mortality_pct, 0) AS "dailyMortalityPct"
from latest_truct_feed ltf
left join bo.pond_mortality pm on pm.pond_id = ltf.pond_id and pm.observation_date = ltf.date
where ltf.row_number = 1;
        
        `;
        
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
});

export const getTruckFeedSessionsFromDB = async () => {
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
            WHERE date >= CURRENT_DATE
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

export const upsertTruckFeedToTimewiseAggSync = async (pondId, date) => {
    try {
        // Calculate the aggregation (expecting a single row)
        const aggSql = `
            SELECT 
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                feed_type,
                SUM(total_feed) AS dispensed_feed,
                SUM(total_feed) AS total_feed,
                date,
                0 AS slot_id,
                'truckFeed' AS mode,
                '' AS zone_id,
                MIN(epoch_date) AS mode_start_time,
                MAX(epoch_date) AS mode_end_time,
                0 AS schedule_start_time,
                0 AS schedule_end_time
            FROM bo.truck_feed
            WHERE pond_id = $1 AND date = $2
            GROUP BY
                tenant_id, farm_id, pond_id, pond_name,
                feeder_location_id, date, feed_type
        `;
        const aggResult = await pool.query(aggSql, [pondId, date]);
        if (aggResult.rows.length === 0) {
            return 0; // No data to insert
        }
        const data = aggResult.rows[0]; // Single row

        // Insert/update the aggregated row
        const insertSql = `
            INSERT INTO iot.feeder_readings_timewise_agg_sync (
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                feed_type,
                dispensed_feed,
                total_feed,
                date,
                slot_id,
                mode,
                zone_id,
                mode_start_time,
                mode_end_time,
                schedule_start_time,
                schedule_end_time
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
            )
            ON CONFLICT ON CONSTRAINT feeder_readings_timewise_agg_sync_unique_time_window
            DO UPDATE
            SET
                dispensed_feed = EXCLUDED.dispensed_feed,
                total_feed = EXCLUDED.total_feed,
                mode_end_time = EXCLUDED.mode_end_time,
                updated_at = CURRENT_TIMESTAMP;
        `;
        const result = await pool.query(insertSql, [
            data.tenant_id,
            data.farm_id,
            data.pond_id,
            data.pond_name,
            data.feeder_location_id,
            data.feed_type,
            data.dispensed_feed,
            data.total_feed,
            data.date,
            data.slot_id,
            data.mode,
            data.zone_id,
            data.mode_start_time,
            data.mode_end_time,
            data.schedule_start_time,
            data.schedule_end_time
        ]);
        return result.rowCount;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const upsertTruckFeedToTimewiseAggSyncV2 = async (pondId, date) => {
    try {
        // Calculate the aggregation (one row per feeder_location_id + feed_type)
        const aggSql = `
            SELECT
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                feed_type,
                SUM(total_feed) AS dispensed_feed,
                SUM(total_feed) AS total_feed,
                date,
                0 AS slot_id,
                'truckFeed' AS mode,
                '' AS zone_id,
                MIN(epoch_date) AS mode_start_time,
                MAX(epoch_date) AS mode_end_time,
                0 AS schedule_start_time,
                0 AS schedule_end_time
            FROM bo.truck_feed
            WHERE pond_id = $1 AND date = $2
            GROUP BY
                tenant_id, farm_id, pond_id, pond_name,
                feeder_location_id, date, feed_type
        `;
        const aggResult = await pool.query(aggSql, [pondId, date]);
        if (aggResult.rows.length === 0) {
            return 0; // No data to insert
        }

        const insertSql = `
            INSERT INTO iot.feeder_readings_timewise_agg_sync (
                tenant_id,
                farm_id,
                pond_id,
                pond_name,
                feeder_location_id,
                feed_type,
                dispensed_feed,
                total_feed,
                date,
                slot_id,
                mode,
                zone_id,
                mode_start_time,
                mode_end_time,
                schedule_start_time,
                schedule_end_time
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
            )
            ON CONFLICT ON CONSTRAINT feeder_readings_timewise_agg_sync_unique_time_window
            DO UPDATE
            SET
                dispensed_feed = EXCLUDED.dispensed_feed,
                total_feed = EXCLUDED.total_feed,
                mode_end_time = EXCLUDED.mode_end_time,
                updated_at = CURRENT_TIMESTAMP;
        `;

        // Upsert every aggregated row (one per feeder_location_id + feed_type),
        // instead of only the first row.
        let affectedRows = 0;
        for (const data of aggResult.rows) {
            const result = await pool.query(insertSql, [
                data.tenant_id,
                data.farm_id,
                data.pond_id,
                data.pond_name,
                data.feeder_location_id,
                data.feed_type,
                data.dispensed_feed,
                data.total_feed,
                data.date,
                data.slot_id,
                data.mode,
                data.zone_id,
                data.mode_start_time,
                data.mode_end_time,
                data.schedule_start_time,
                data.schedule_end_time
            ]);
            affectedRows += result.rowCount;
        }
        return affectedRows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const upsertTruckFeedToTimewiseAggSyncForArray = async (truckFeedData) => {
    try {
        const uniquePondDates = [...new Set(truckFeedData.map(r => `${r.pondId}|${r.date}`))];
        
        const promises = uniquePondDates.map(async (pondDate) => {
            const [pondId, date] = pondDate.split('|');
            
            // Get aggregated data for this pond and date
            const aggregatedData = truckFeedData
                .filter(item => item.pondId === pondId && item.date === date)
                .reduce((acc, item) => {
                    const key = `${item.tenantId}|${item.feedType || ''}`;
                    if (!acc[key]) {
                        acc[key] = {
                            tenantId: item.tenantId,
                            farmId: item.farmId,
                            pondId: item.pondId,
                            pondName: item.pondName,
                            feedType: item.feedType || '',
                            totalDispensedFeed: 0,
                            totalFeed: 0,
                            minEpoch: Infinity,
                            maxEpoch: -Infinity
                        };
                    }
                    acc[key].totalDispensedFeed += item.dispensedFeed;
                    acc[key].totalFeed += item.dispensedFeed;
                    acc[key].minEpoch = Math.min(acc[key].minEpoch, item.epoch || 0);
                    acc[key].maxEpoch = Math.max(acc[key].maxEpoch, item.epoch || 0);
                    return acc;
                }, {});
            
            // Insert/update for each tenant
            const tenantPromises = Object.values(aggregatedData).map(async (data) => {
                const sql = `
                    INSERT INTO iot.feeder_readings_timewise_agg_sync (
                        tenant_id,
                        farm_id,
                        pond_id,
                        pond_name,
                        feeder_location_id,
                        feed_type,
                        dispensed_feed,
                        total_feed,
                        date,
                        slot_id,
                        mode,
                        zone_id,
                        mode_start_time,
                        mode_end_time,
                        schedule_start_time,
                        schedule_end_time
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
                    )
                    ON CONFLICT ON CONSTRAINT feeder_readings_timewise_agg_sync_unique_time_window
                    DO UPDATE
                    SET
                        dispensed_feed = EXCLUDED.dispensed_feed,
                        total_feed = EXCLUDED.total_feed,
                        mode_end_time = EXCLUDED.mode_end_time,
                        updated_at = CURRENT_TIMESTAMP;
                `;
                
                const modeStartTime = data.minEpoch !== Infinity ? new Date(data.minEpoch * 1000).toISOString() : new Date().toISOString();
                const modeEndTime = data.maxEpoch !== -Infinity ? new Date(data.maxEpoch * 1000).toISOString() : new Date().toISOString();
                
                return pool.query(sql, [
                    data.tenantId,
                    data.farmId,
                    data.pondId,
                    data.pondName,
                    '', // feeder_location_id
                    data.feedType,
                    data.totalDispensedFeed,
                    data.totalFeed,
                    date,
                    0, // slot_id
                    'truckFeed', // mode
                    '', // zone_id
                    modeStartTime,
                    modeEndTime,
                    0, // schedule_start_time
                    0  // schedule_end_time
                ]);
            });
            
            const results = await Promise.all(tenantPromises);
            return results.reduce((sum, r) => sum + r.rowCount, 0);
        });
        
        const results = await Promise.all(promises);
        return results.reduce((sum, r) => sum + r.rowCount, 0);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};