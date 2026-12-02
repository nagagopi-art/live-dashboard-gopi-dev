import 'dotenv/config';
import { pool } from '../../interfaces/db/db_context.js';
import { logger } from '../../interfaces/logger.js';
import { getFarmsByTimezoneFromDB } from '../../interfaces/db/live_aeration/sessions-bucket.js';

// Recomputes iot.aerator_sessions_bucket -- one row per aerator ON session per
// local day. See aggregations/aerator-sessions-bucket-view.sql for the table and
// function.
//
// Runs per farm timezone rather than once globally: the table's `date` column is
// the farm-local day, so "yesterday" and "today" only mean something relative to
// a timezone. Farm.timezone comes from Neo4j (the master for the hierarchy), so
// adding a farm in a new timezone needs no code change here.
//
// The farm ids for each timezone are passed through to the SQL, which restricts
// the scan to them. Without that restriction each timezone's iteration clips
// EVERY farm's sessions to its own local-day window, and since the upsert key is
// (location_id, started_epoch) the differently-clipped starts do not collide --
// so a pond ends up with one duplicate set of segments per configured timezone,
// each with a bogus midnight start and a full-day duration.
//
// Each (day, timezone) pair is recomputed, not appended: the SQL upserts on
// (location_id, started_epoch), so re-running is safe and repairs any day whose
// earlier run was partial.
export const computeAeratorSessionsBucketJob = async ({ daysBack = 1 } = {}) => {
    try {
        const farmsByTz = await getFarmsByTimezoneFromDB();
        if (farmsByTz.length === 0) {
            console.log('[AERATOR-SESSIONS-BUCKET] no farm timezones found, nothing to do');
            return;
        }

        for (const { tz, farmIds } of farmsByTz) {
            if (!farmIds || farmIds.length === 0) {
                console.log(`[AERATOR-SESSIONS-BUCKET] tz=${tz} has no farms, skipping`);
                continue;
            }
            // Local "today" for this timezone, then step back the requested days.
            // daysBack = 1 recomputes today and yesterday: today is still being
            // written to (sessions may be ongoing) and yesterday may have gained
            // late-arriving packets since its last run.
            for (let back = 0; back <= daysBack; back++) {
                try {
                    const result = await pool.query(
                        `SELECT iot.compute_aerator_sessions_bucket(
                                    ((CURRENT_TIMESTAMP AT TIME ZONE $1)::date - $2::int),
                                    $1,
                                    $3::varchar[]
                                ) AS rows_written`,
                        [tz, back, farmIds]
                    );
                    const rows = result.rows[0]?.rows_written ?? 0;
                    console.log(`[AERATOR-SESSIONS-BUCKET] tz=${tz} farms=${farmIds.length} day=-${back} rows=${rows}`);
                } catch (error) {
                    // One bad timezone/day must not stop the rest.
                    logger.error(`[AERATOR-SESSIONS-BUCKET] tz=${tz} day=-${back} failed: ${error.message}`);
                }
            }
        }
        console.log('Aerator session buckets computed successfully...');
    } catch (error) {
        logger.error(error);
    }
};
