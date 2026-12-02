import 'dotenv/config';
import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const runPumpmonESessionsJob = async ({ fullBackfill = false } = {}) => {
  try {

    // Incremental mode only looks at readings newer than each device's last
    // processed session end. Full-backfill mode explicitly ignores that
    // watermark and reprocesses the entire reading history, regardless of
    // what's already in iot.water_pump_amp_sessions.
    const newReadingsFilter = fullBackfill
      ? `r.epoch > 0`
      : `r.epoch > COALESCE(lp.last_epoch, 0) - 3600`;

    const sql = `
    WITH last_processed AS (
        SELECT
            device_id,
            COALESCE(MAX(session_end_epoch), 0) AS last_epoch
        FROM iot.water_pump_amp_sessions
        GROUP BY device_id
    ),

    new_readings AS (
        SELECT r.*
        FROM iot.water_pump_readings r
        LEFT JOIN last_processed lp
            ON lp.device_id = r.device_id
        WHERE r.type = 1
          AND r.amps IS NOT NULL
          AND ${newReadingsFilter}
    ),

    ordered AS (
        SELECT
            *,
            LAG(amps) OVER (PARTITION BY device_id ORDER BY epoch) AS prev_amps
        FROM new_readings
    ),

    events AS (
        SELECT *,
            CASE
                WHEN amps > 300 AND COALESCE(prev_amps,0) <= 300 THEN 'START'
                WHEN amps < 50 AND COALESCE(prev_amps,0) >= 50 THEN 'END'
                ELSE 'RUNNING'
            END AS event_type
        FROM ordered
    ),

    -- Group START/END transitions into "runs" separated by real END events.
    -- Collapses amps flapping around the 300 threshold into a single run
    -- instead of firing a new START every time it re-crosses 300 without
    -- ever actually stopping (<50).
    grouped AS (
        SELECT *,
            SUM(CASE WHEN event_type = 'END' THEN 1 ELSE 0 END)
                OVER (PARTITION BY device_id ORDER BY epoch
                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS run_grp
        FROM events
        WHERE event_type IN ('START','END')
    ),

    -- Only the earliest START within each (device, run_grp) is a "true" start.
    -- Later STARTs in the same run_grp are flapping noise before the run
    -- actually ends, so they're dropped here instead of becoming their own
    -- session rows that later fan out to the same END event.
    true_starts AS (
        SELECT DISTINCT ON (device_id, run_grp) *
        FROM grouped
        WHERE event_type = 'START'
        ORDER BY device_id, run_grp, epoch
    ),

    start_events AS (
        SELECT *
        FROM true_starts e
        WHERE NOT EXISTS (
            SELECT 1
            FROM iot.water_pump_amp_sessions s
            WHERE s.device_id = e.device_id
              AND s.session_end_epoch IS NULL
        )
    ),

    end_events AS (
        SELECT *
        FROM events
        WHERE event_type = 'END'
    ),

    matched AS (
        SELECT
            se.device_id,
            se.tenant_id,
            se.farm_id,
            se.pumping_station_id,
            se.location_id,
            se.location_name,
            se.epoch AS start_epoch,
            MIN(ee.epoch) AS end_epoch
        FROM start_events se
        LEFT JOIN end_events ee
          ON ee.device_id = se.device_id
         AND ee.epoch > se.epoch
        GROUP BY
            se.device_id,
            se.tenant_id,
            se.farm_id,
            se.pumping_station_id,
            se.location_id,
            se.location_name,
            se.epoch
    ),

    stats AS (
        SELECT
            m.device_id,
            m.tenant_id,
            m.farm_id,
            m.pumping_station_id,
            m.location_id,
            m.location_name,
            m.start_epoch,
            m.end_epoch,
            CASE WHEN m.end_epoch IS NOT NULL THEN (m.end_epoch - m.start_epoch) ELSE NULL END AS duration_seconds,
            MAX(r.amps) AS max_amps,
            MIN(r.amps) AS min_amps,
            AVG(NULLIF(r.amps,0)) AS avg_amps,
            MAX(r.voltage) AS max_voltage,
            MIN(r.voltage) AS min_voltage,
            AVG(NULLIF(r.voltage,0)) AS avg_voltage,
            MAX(r.engine_rpm) AS max_rpm,
            AVG(NULLIF(r.engine_rpm,0)) AS avg_rpm,
            MAX(r.engine_temp) AS max_engine_temp,
            AVG(NULLIF(r.engine_temp,0)) AS avg_engine_temp,
            MAX(r.oil_pressure) AS max_oil_pressure,
            AVG(NULLIF(r.oil_pressure,0)) AS avg_oil_pressure,
            MAX(r.run_hrs) - MIN(r.run_hrs) AS total_run_hrs,
            MAX(r.use_litres) - MIN(r.use_litres) AS total_water_consumed,
            MIN(r.epoch_date) AS start_date,
            CASE WHEN m.end_epoch IS NOT NULL THEN MAX(r.epoch_date) ELSE NULL END AS end_date
        FROM matched m
        JOIN iot.water_pump_readings r
          ON r.device_id = m.device_id
         AND r.epoch >= m.start_epoch
         AND (m.end_epoch IS NULL OR r.epoch <= m.end_epoch)
        GROUP BY
            m.device_id,
            m.tenant_id,
            m.farm_id,
            m.pumping_station_id,
            m.location_id,
            m.location_name,
            m.start_epoch,
            m.end_epoch
    )

    INSERT INTO iot.water_pump_amp_sessions (
        tenant_id,
        farm_id,
        pumping_station_id,
        device_id,
        location_id,
        location_name,
        session_start_epoch,
        session_end_epoch,
        session_start_date,
        session_end_date,
        duration_seconds,
        max_amps,
        min_amps,
        avg_amps,
        max_voltage,
        min_voltage,
        avg_voltage,
        max_rpm,
        avg_rpm,
        max_engine_temp,
        avg_engine_temp,
        max_oil_pressure,
        avg_oil_pressure,
        total_run_hrs,
        total_water_consumed,
        water_consumption_per_hour
    )
    SELECT
        tenant_id,
        farm_id,
        pumping_station_id,
        device_id,
        location_id,
        location_name,
        start_epoch,
        end_epoch,
        start_date,
        end_date,
        duration_seconds,
        max_amps,
        min_amps,
        avg_amps,
        max_voltage,
        min_voltage,
        avg_voltage,
        max_rpm,
        avg_rpm,
        max_engine_temp,
        avg_engine_temp,
        max_oil_pressure,
        avg_oil_pressure,
        total_run_hrs,
        total_water_consumed,
        CASE
            WHEN duration_seconds > 0
            THEN total_water_consumed / (duration_seconds / 3600.0)
            ELSE 0
        END
    FROM stats
    WHERE duration_seconds > 0 OR end_epoch IS NULL

    ON CONFLICT (device_id, session_start_epoch)
    DO UPDATE SET
        session_end_epoch = EXCLUDED.session_end_epoch,
        session_end_date = EXCLUDED.session_end_date,
        duration_seconds = EXCLUDED.duration_seconds,
        max_amps = EXCLUDED.max_amps,
        min_amps = EXCLUDED.min_amps,
        avg_amps = EXCLUDED.avg_amps,
        max_voltage = EXCLUDED.max_voltage,
        min_voltage = EXCLUDED.min_voltage,
        avg_voltage = EXCLUDED.avg_voltage,
        max_rpm = EXCLUDED.max_rpm,
        avg_rpm = EXCLUDED.avg_rpm,
        max_engine_temp = EXCLUDED.max_engine_temp,
        avg_engine_temp = EXCLUDED.avg_engine_temp,
        max_oil_pressure = EXCLUDED.max_oil_pressure,
        avg_oil_pressure = EXCLUDED.avg_oil_pressure,
        total_run_hrs = EXCLUDED.total_run_hrs,
        total_water_consumed = EXCLUDED.total_water_consumed,
        water_consumption_per_hour = EXCLUDED.water_consumption_per_hour,
        updated_at = NOW();
    `;

    await pool.query(sql);

    // Close open sessions that now have an END event
    const closeSql = `
    WITH open_sessions AS (
        SELECT s.id, s.device_id, s.session_start_epoch
        FROM iot.water_pump_amp_sessions s
        WHERE s.session_end_epoch IS NULL
    ),
    end_readings AS (
        SELECT
            r.device_id,
            r.epoch,
            r.epoch_date,
            r.amps,
            LAG(r.amps) OVER (PARTITION BY r.device_id ORDER BY r.epoch) AS prev_amps
        FROM iot.water_pump_readings r
        JOIN open_sessions os ON os.device_id = r.device_id
        WHERE r.type = 1
          AND r.amps IS NOT NULL
          AND r.epoch > os.session_start_epoch
    ),
    first_end AS (
        SELECT DISTINCT ON (os.device_id)
            os.id,
            os.device_id,
            os.session_start_epoch,
            er.epoch AS end_epoch,
            er.epoch_date AS end_date
        FROM end_readings er
        JOIN open_sessions os ON os.device_id = er.device_id
        WHERE er.amps < 50 AND COALESCE(er.prev_amps, 0) >= 50
        ORDER BY os.device_id, er.epoch ASC
    ),
    close_stats AS (
        SELECT
            fe.id,
            fe.end_epoch,
            fe.end_date,
            fe.end_epoch - fe.session_start_epoch AS duration_seconds,
            MAX(r.amps) AS max_amps,
            MIN(r.amps) AS min_amps,
            AVG(NULLIF(r.amps,0)) AS avg_amps,
            MAX(r.voltage) AS max_voltage,
            MIN(r.voltage) AS min_voltage,
            AVG(NULLIF(r.voltage,0)) AS avg_voltage,
            MAX(r.engine_rpm) AS max_rpm,
            AVG(NULLIF(r.engine_rpm,0)) AS avg_rpm,
            MAX(r.engine_temp) AS max_engine_temp,
            AVG(NULLIF(r.engine_temp,0)) AS avg_engine_temp,
            MAX(r.oil_pressure) AS max_oil_pressure,
            AVG(NULLIF(r.oil_pressure,0)) AS avg_oil_pressure,
            MAX(r.run_hrs) - MIN(r.run_hrs) AS total_run_hrs,
            MAX(r.use_litres) - MIN(r.use_litres) AS total_water_consumed
        FROM first_end fe
        JOIN iot.water_pump_readings r
            ON r.device_id = fe.device_id
            AND r.epoch BETWEEN fe.session_start_epoch AND fe.end_epoch
        GROUP BY fe.id, fe.end_epoch, fe.end_date, fe.session_start_epoch
    )
    UPDATE iot.water_pump_amp_sessions s
    SET
        session_end_epoch = cs.end_epoch,
        session_end_date = cs.end_date,
        duration_seconds = cs.duration_seconds,
        max_amps = cs.max_amps,
        min_amps = cs.min_amps,
        avg_amps = cs.avg_amps,
        max_voltage = cs.max_voltage,
        min_voltage = cs.min_voltage,
        avg_voltage = cs.avg_voltage,
        max_rpm = cs.max_rpm,
        avg_rpm = cs.avg_rpm,
        max_engine_temp = cs.max_engine_temp,
        avg_engine_temp = cs.avg_engine_temp,
        max_oil_pressure = cs.max_oil_pressure,
        avg_oil_pressure = cs.avg_oil_pressure,
        total_run_hrs = cs.total_run_hrs,
        total_water_consumed = cs.total_water_consumed,
        water_consumption_per_hour = CASE WHEN cs.duration_seconds > 0 THEN cs.total_water_consumed / (cs.duration_seconds / 3600.0) ELSE 0 END,
        updated_at = NOW()
    FROM close_stats cs
    WHERE s.id = cs.id;
    `;

    await pool.query(closeSql);
    return true;

  } catch (error) {
    logger.error(error.message);
    throw error;
  }
};



// runPumpmonESessionsJob({ fullBackfill: true })
//     .then(() => {
//         console.log('runPumpmonESessionsJob completed successfully');
//         process.exit(0);
//     })
//     .catch((error) => {
//         console.error('runPumpmonESessionsJob failed:', error.message);
//         process.exit(1);
//     });

