import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const runPumpmonESessionsJob = async () => {
  try {

    const sql = `
    WITH last_processed AS (
        SELECT
            device_id,
            COALESCE(MAX(session_end_epoch), 0) AS last_epoch
        FROM iot.water_pump_amp_sessions
        GROUP BY device_id
    ),

    -- prev_amps must be the true preceding reading, so LAG is computed over the
    -- device's full history BEFORE the incremental window is applied. Windowing
    -- first would leave the earliest row in the window with prev_amps = NULL,
    -- and COALESCE(NULL,0) <= 300 misreads a mid-run reading as a START --
    -- minting a phantom session nested inside the real one on every run.
    ordered AS (
        SELECT
            r.*,
            LAG(r.amps) OVER (PARTITION BY r.device_id ORDER BY r.epoch) AS prev_amps
        FROM iot.pumpmon_e r
        WHERE r.amps IS NOT NULL
    ),

    new_readings AS (
        SELECT o.*
        FROM ordered o
        LEFT JOIN last_processed lp
            ON lp.device_id = o.device_id
        WHERE o.epoch > COALESCE(lp.last_epoch, 0) - 3600
    ),

    events AS (
        SELECT *,
            CASE
                WHEN amps > 300 AND COALESCE(prev_amps,0) <= 300 THEN 'START'
                WHEN amps < 50 AND COALESCE(prev_amps,0) >= 50 THEN 'END'
                ELSE 'RUNNING'
            END AS event_type
        FROM new_readings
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
            MAX(r.ll_voltage) AS max_voltage,
            MIN(r.ll_voltage) AS min_voltage,
            AVG(NULLIF(r.ll_voltage,0)) AS avg_voltage,
            MIN(r.epoch_date) AS start_date,
            CASE WHEN m.end_epoch IS NOT NULL THEN MAX(r.epoch_date) ELSE NULL END AS end_date
        FROM matched m
        JOIN iot.pumpmon_e r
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
        NULL::integer,   -- max_rpm                     : not reported by Pumpmon-E
        NULL::numeric,   -- avg_rpm                     : not reported by Pumpmon-E
        NULL::numeric,   -- max_engine_temp             : not reported by Pumpmon-E
        NULL::numeric,   -- avg_engine_temp             : not reported by Pumpmon-E
        NULL::numeric,   -- max_oil_pressure            : not reported by Pumpmon-E
        NULL::numeric,   -- avg_oil_pressure            : not reported by Pumpmon-E
        NULL::numeric,   -- total_run_hrs               : no run_hrs column on iot.pumpmon_e
        NULL::numeric,   -- total_water_consumed        : no use_litres column on iot.pumpmon_e
        NULL::numeric    -- water_consumption_per_hour  : derived from use_litres, unavailable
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
    -- As in the insert above, LAG is computed over full device history before
    -- the per-session window is applied. Filtering first would null out
    -- prev_amps on the window's first row, and COALESCE(NULL,0) >= 50 is false,
    -- so a genuine END there would be missed and the session left open forever.
    all_readings AS (
        SELECT
            r.device_id,
            r.epoch,
            r.epoch_date,
            r.amps,
            LAG(r.amps) OVER (PARTITION BY r.device_id ORDER BY r.epoch) AS prev_amps
        FROM iot.pumpmon_e r
        WHERE r.amps IS NOT NULL
    ),
    end_readings AS (
        SELECT ar.*
        FROM all_readings ar
        JOIN open_sessions os ON os.device_id = ar.device_id
        WHERE ar.epoch > os.session_start_epoch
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
            MAX(r.ll_voltage) AS max_voltage,
            MIN(r.ll_voltage) AS min_voltage,
            AVG(NULLIF(r.ll_voltage,0)) AS avg_voltage
        FROM first_end fe
        JOIN iot.pumpmon_e r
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



export const runAggregateWaterpumpAmpSessionsJob = async () => {
    try {
        let sql = `
            WITH amp_readings AS (
                SELECT 
                    COALESCE(tenant_id, '') AS tenant_id,
                    COALESCE(farm_id, '') AS farm_id,
                    COALESCE(pumping_station_id, '') AS pumping_station_id,
                    COALESCE(location_id, '') AS location_id,
                    COALESCE(location_name, '') AS location_name,
                    COALESCE(device_id, '') AS device_id,
                    epoch,
                    epoch_date,
                    amps,
                    voltage,
                    use_litres,
                    engine_rpm,
                    engine_temp,
                    oil_pressure,
                    run_hrs,
                    LAG(amps) OVER (PARTITION BY COALESCE(device_id, '') ORDER BY epoch) AS prev_amps,
                    LAG(epoch) OVER (PARTITION BY COALESCE(device_id, '') ORDER BY epoch) AS prev_epoch,
                    LAG(use_litres) OVER (PARTITION BY COALESCE(device_id, '') ORDER BY epoch) AS prev_use_litres,
                    LAG(run_hrs) OVER (PARTITION BY COALESCE(device_id, '') ORDER BY epoch) AS prev_run_hrs
                FROM iot.water_pump_readings
                WHERE type = 1 
                    AND epoch_date >= NOW() - INTERVAL '3 day'
                    AND amps IS NOT NULL
            ),
            session_events AS (
                SELECT 
                    *,
                    CASE 
                        WHEN amps > 300 AND COALESCE(prev_amps, 0) <= 300 THEN 'START'
                        WHEN amps < 50 AND COALESCE(prev_amps, 0) >= 50 THEN 'END'
                        ELSE 'RUNNING'
                    END AS event_type
                FROM amp_readings
            ),
            session_starts AS (
                SELECT 
                    tenant_id,
                    farm_id,
                    pumping_station_id,
                    device_id,
                    location_id,
                    location_name,
                    epoch AS start_epoch,
                    epoch_date AS start_date,
                    amps AS start_amps,
                    use_litres AS start_use_litres,
                    run_hrs AS start_run_hrs,
                    LEAD(epoch) OVER (PARTITION BY device_id ORDER BY epoch) AS next_event_epoch
                FROM session_events
                WHERE event_type = 'START'
            ),
            session_ends AS (
                SELECT 
                    device_id,
                    epoch AS end_epoch,
                    epoch_date AS end_date,
                    amps AS end_amps,
                    use_litres AS end_use_litres,
                    run_hrs AS end_run_hrs,
                    LAG(epoch) OVER (PARTITION BY device_id ORDER BY epoch) AS prev_event_epoch
                FROM session_events
                WHERE event_type = 'END'
            ),
            matched_sessions AS (
                SELECT 
                    ss.tenant_id,
                    ss.farm_id,
                    ss.pumping_station_id,
                    ss.device_id,
                    ss.location_id,
                    ss.location_name,
                    ss.start_epoch,
                    se.end_epoch,
                    ss.start_date,
                    se.end_date,
                    ss.start_amps,
                    se.end_amps,
                    ss.start_use_litres,
                    se.end_use_litres,
                    ss.start_run_hrs,
                    se.end_run_hrs
                FROM session_starts ss
                LEFT JOIN session_ends se 
                    ON ss.device_id = se.device_id
                    AND se.end_epoch > ss.start_epoch
                    AND (se.end_epoch = (
                        SELECT MIN(end_epoch) 
                        FROM session_ends se2 
                        WHERE se2.device_id = ss.device_id 
                        AND se2.end_epoch > ss.start_epoch
                    ))
                WHERE se.end_epoch IS NOT NULL
            ),
            session_stats AS (
                SELECT 
                    ms.tenant_id,
                    ms.farm_id,
                    ms.pumping_station_id,
                    ms.device_id,
                    ms.location_id,
                    ms.location_name,
                    ms.start_epoch,
                    ms.end_epoch,
                    ms.start_date,
                    ms.end_date,
                    ms.end_epoch - ms.start_epoch AS duration_seconds,
                    ms.start_amps,
                    ms.end_amps,
                    MAX(ar.amps) AS max_amps,
                    MIN(ar.amps) AS min_amps,
                    COALESCE(AVG(NULLIF(ar.amps, 0)), 0) AS avg_amps,
                    MAX(ar.voltage) AS max_voltage,
                    MIN(ar.voltage) AS min_voltage,
                    COALESCE(AVG(NULLIF(ar.voltage, 0)), 0) AS avg_voltage,
                    COALESCE(ms.end_use_litres - ms.start_use_litres, 0) AS total_water_consumed,
                    MAX(ar.engine_rpm) AS max_rpm,
                    COALESCE(AVG(NULLIF(ar.engine_rpm, 0)), 0) AS avg_rpm,
                    MAX(ar.engine_temp) AS max_engine_temp,
                    COALESCE(AVG(NULLIF(ar.engine_temp, 0)), 0) AS avg_engine_temp,
                    MAX(ar.oil_pressure) AS max_oil_pressure,
                    COALESCE(AVG(NULLIF(ar.oil_pressure, 0)), 0) AS avg_oil_pressure,
                    ms.start_run_hrs,
                    ms.end_run_hrs,
                    COALESCE(ms.end_run_hrs - ms.start_run_hrs, 0) AS total_run_hrs
                FROM matched_sessions ms
                JOIN amp_readings ar 
                    ON ar.device_id = ms.device_id
                    AND ar.epoch BETWEEN ms.start_epoch AND ms.end_epoch
                GROUP BY 
                    ms.tenant_id,
                    ms.farm_id,
                    ms.pumping_station_id,
                    ms.device_id,
                    ms.location_id,
                    ms.location_name,
                    ms.start_epoch,
                    ms.end_epoch,
                    ms.start_date,
                    ms.end_date,
                    ms.start_amps,
                    ms.end_amps,
                    ms.start_use_litres,
                    ms.end_use_litres,
                    ms.start_run_hrs,
                    ms.end_run_hrs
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
                start_amps,
                end_amps,
                max_voltage,
                min_voltage,
                avg_voltage,
                total_water_consumed,
                water_consumption_per_hour,
                max_rpm,
                avg_rpm,
                max_engine_temp,
                avg_engine_temp,
                max_oil_pressure,
                avg_oil_pressure,
                start_run_hrs,
                end_run_hrs,
                total_run_hrs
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
                start_amps,
                end_amps,
                max_voltage,
                min_voltage,
                avg_voltage,
                total_water_consumed,
                CASE 
                    WHEN duration_seconds > 0 THEN (total_water_consumed / (duration_seconds / 3600.0))
                    ELSE 0
                END AS water_consumption_per_hour,
                max_rpm,
                avg_rpm,
                max_engine_temp,
                avg_engine_temp,
                max_oil_pressure,
                avg_oil_pressure,
                start_run_hrs,
                end_run_hrs,
                total_run_hrs
            FROM session_stats
            WHERE duration_seconds > 0
            ON CONFLICT (device_id, session_start_epoch)
            DO UPDATE SET 
                session_end_epoch = EXCLUDED.session_end_epoch,
                session_end_date = EXCLUDED.session_end_date,
                duration_seconds = EXCLUDED.duration_seconds,
                max_amps = EXCLUDED.max_amps,
                min_amps = EXCLUDED.min_amps,
                avg_amps = EXCLUDED.avg_amps,
                end_amps = EXCLUDED.end_amps,
                max_voltage = EXCLUDED.max_voltage,
                min_voltage = EXCLUDED.min_voltage,
                avg_voltage = EXCLUDED.avg_voltage,
                total_water_consumed = EXCLUDED.total_water_consumed,
                water_consumption_per_hour = EXCLUDED.water_consumption_per_hour,
                max_rpm = EXCLUDED.max_rpm,
                avg_rpm = EXCLUDED.avg_rpm,
                max_engine_temp = EXCLUDED.max_engine_temp,
                avg_engine_temp = EXCLUDED.avg_engine_temp,
                max_oil_pressure = EXCLUDED.max_oil_pressure,
                avg_oil_pressure = EXCLUDED.avg_oil_pressure,
                end_run_hrs = EXCLUDED.end_run_hrs,
                total_run_hrs = EXCLUDED.total_run_hrs,
                updated_at = NOW();
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}
