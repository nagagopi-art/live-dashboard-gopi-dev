// Queries behind /api/feeder/stats (api/feeder-stats.js). Feed figures mostly reuse existing
// calculations (api/feeder-sensor.js, api/feeder-hourly-dispensed-feed.js).
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
import { logger } from '../logger.js';

// Routine edits logged against the pond's routine date, oldest first.
export const getPondRoutineLogsFromDB = async (pondId, date) => {
    try {
        const sql = `
            SELECT
                action, mode, level,
                zone_id                                                AS "zoneId",
                data->>'zoneName'                                      AS "zoneName",
                user_name                                              AS "userName",
                (extract(epoch FROM created_at) * 1000)::float8        AS ms
            FROM live_feed.routine_logs
            WHERE pond_id = $1 AND date = $2::date
            ORDER BY created_at
        `;
        const { rows } = await pool.query(sql, [pondId, date]);
        return rows;
    } catch (error) {
        logger.error(`getPondRoutineLogsFromDB failed: ${error.message}`);
        throw error;
    }
};

// Pond-scoped copy of getPondWithZonesAndFeedersFromDBByZone (interfaces/db/feeder-sensor.js):
// the pond's zones, each with its feeder locations and which one is primary.
export const getPondZonesWithFeedersFromNeo4j = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fd:FeederLocation)
            WITH p, z,
                [x IN collect(DISTINCT {id: fd.id, name: fd.name, isPrimary: fd.feederRole = 'primary'}) WHERE x.id IS NOT NULL] AS feederLocations
            RETURN p.name AS pondName,
                collect({zoneId: z.id, zoneName: z.name, feederLocations: feederLocations}) AS zones
        `;
        const result = await session.run(query, { pondId });
        if (result.records.length === 0) return null;
        const record = result.records[0];
        return { pondName: record.get('pondName'), zones: record.get('zones') };
    } catch (error) {
        logger.error(`getPondZonesWithFeedersFromNeo4j failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Pond + single-date copy of getModewiseFeedByZonesAndPondsFromDBV2 (interfaces/db/feeder-sensor.js):
// dispensed feed and slot target per feeder, mode and routine slot.
export const getPondModewiseFeedBySlotFromDB = async (pondId, date) => {
    try {
        const sql = `
            SELECT
                frta.pond_id AS "pondId",
                frta.pond_name AS "pondName",
                frta.mode,
                frta.feeder_location_id AS "feederLocationId",
                cast(frta.date as varchar) as "date",
                drfs.routine_slot_id AS "slotId",
                frta.mode_start_time AS "modeStartTime",
                frta.mode_end_time AS "modeEndTime",
                SUM(frta.dispensed_feed) AS "dispensedFeed",
                MAX(drfs.total_feed) AS "targetDispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync frta
            LEFT JOIN live_feed.daily_routine_feeder_slots drfs
                ON drfs.id = frta.slot_id
            WHERE frta.pond_id = $1
            AND frta.date = $2::date
            GROUP BY frta.feeder_location_id, frta.date, frta.mode, drfs.routine_slot_id, frta.mode_start_time, frta.mode_end_time, frta.pond_id, frta.pond_name
            ORDER BY frta.feeder_location_id,
                CASE frta.mode
                    WHEN 'schedule' THEN 1
                    WHEN 'hydrophone' THEN 2
                    WHEN 'checktray' THEN 3
                    WHEN 'manual' THEN 4
                    WHEN 'truckFeed' THEN 5
                    ELSE 6
                END;
        `;
        const { rows } = await pool.query(sql, [pondId, date]);
        return rows;
    } catch (error) {
        logger.error(`getPondModewiseFeedBySlotFromDB failed: ${error.message}`);
        throw error;
    }
};
