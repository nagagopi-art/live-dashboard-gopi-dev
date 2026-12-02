import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const runPumpmonGallonToleranceAggNewJob = async () => {
  try {

    const sql = `
    WITH last_processed AS (
        SELECT DISTINCT ON (device_id)
            device_id,
            start_epoch AS start_epoch_session,
            end_epoch   AS last_epoch
        FROM iot.water_pump_gallon_tolerance_agg_new
        ORDER BY device_id, end_epoch DESC
    ),

    new_readings AS (
        SELECT r.*
        FROM iot.water_pump_readings r
        LEFT JOIN last_processed lp
            ON lp.device_id = r.device_id
        WHERE r.epoch >= COALESCE(lp.start_epoch_session, 0)
        AND (r.type != 1 OR r.type IS NULL)
        AND r.use_litres IS NOT NULL
    ),

    base_readings AS (
        SELECT
            nr.tenant_id,
            nr.location_id,
            nr.location_name,
            nr.device_id,
            nr.epoch,
            nr.epoch_date,
            nr.use_litres,
            LAG(nr.use_litres) OVER (
                PARTITION BY nr.device_id, nr.location_id
                ORDER BY nr.epoch
            ) AS prev_use_litres,
            LAG(nr.epoch) OVER (
                PARTITION BY nr.device_id, nr.location_id
                ORDER BY nr.epoch
            ) AS prev_epoch,
            lp.start_epoch_session
        FROM new_readings nr
        LEFT JOIN last_processed lp ON lp.device_id = nr.device_id
    ),

    pump_state AS (
        SELECT
            *,
            COALESCE(use_litres - prev_use_litres, 0) AS litres_increase,
            CASE
                WHEN epoch = start_epoch_session THEN 1
                WHEN COALESCE(use_litres - prev_use_litres, 0) > 0.5678118 THEN 1                
                ELSE 0
            END AS is_on
        FROM base_readings
    ),

    on_readings_with_gaps AS (
        SELECT
            ps.*,
            ps.epoch - LAG(ps.epoch) OVER (
                    PARTITION BY ps.device_id, ps.location_id
                    ORDER BY ps.epoch
                ) AS gap_from_last_on
        FROM pump_state ps
        WHERE ps.is_on = 1
    ),

    session_markers AS (
        SELECT
            *,
            CASE
                WHEN gap_from_last_on IS NULL THEN 1
                WHEN gap_from_last_on > 300 THEN 1
                ELSE 0
            END AS is_new_session
        FROM on_readings_with_gaps
    ),

    session_ids AS (
        SELECT
            *,
            SUM(is_new_session) OVER (
                PARTITION BY device_id, location_id
                ORDER BY epoch
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS session_id
        FROM session_markers
    ),

    session_boundaries AS (
        SELECT
            tenant_id,
            device_id,
            location_id,
            location_name,
            session_id,
            MIN(epoch) AS session_start_epoch,
            MAX(epoch) AS session_end_epoch,
            MIN(epoch_date) AS session_start_date,
            MAX(epoch_date) AS session_end_date,
            MIN(use_litres) AS start_use_litres,
            MAX(use_litres) AS end_use_litres
        FROM session_ids
        GROUP BY tenant_id, device_id, location_id, location_name, session_id
    ),

    session_stats AS (
        SELECT
            sb.tenant_id,
            sb.device_id,
            sb.location_id,
            sb.location_name,
            sb.session_start_epoch,
            sb.session_end_epoch,
            sb.session_start_date,
            sb.session_end_date,
            sb.session_end_epoch - sb.session_start_epoch AS duration_seconds,
            sb.end_use_litres - sb.start_use_litres AS total_water_pumped,
            MAX(wp.engine_rpm) AS max_rpm,
            COALESCE(AVG(NULLIF(wp.engine_rpm, 0)), 0) AS avg_rpm,
            MAX(wp.engine_temp) AS max_engine_temp,
            COALESCE(AVG(NULLIF(wp.engine_temp, 0)), 0) AS avg_engine_temp,
            MAX(wp.oil_pressure) AS max_oil_pressure,
            COALESCE(AVG(NULLIF(wp.oil_pressure, 0)), 0) AS avg_oil_pressure,
            MAX(wp.run_hrs) AS max_run_hrs,
            MIN(wp.run_hrs) AS min_run_hrs
        FROM session_boundaries sb
        JOIN iot.water_pump_readings wp
            ON wp.device_id = sb.device_id
        AND wp.epoch BETWEEN sb.session_start_epoch AND sb.session_end_epoch
        GROUP BY
            sb.tenant_id,
            sb.device_id,
            sb.location_id,
            sb.location_name,
            sb.session_start_epoch,
            sb.session_end_epoch,
            sb.session_start_date,
            sb.session_end_date,
            sb.start_use_litres,
            sb.end_use_litres
    )

    INSERT INTO iot.water_pump_gallon_tolerance_agg_new (
        tenant_id,
        device_id,
        location_id,
        location_name,
        start_epoch,
        end_epoch,
        event_date,
        duration,
        total_diesel_consumed,
        diesel_consumption_per_hour,
        max_rpm,
        max_engine_temp,
        avg_rpm,
        avg_engine_temp
    )
    SELECT
        tenant_id,
        device_id,
        location_id,
        location_name,
        session_start_epoch AS start_epoch,
        session_end_epoch   AS end_epoch,
        session_start_date  AS event_date,
        duration_seconds    AS duration,
        total_water_pumped  AS total_diesel_consumed,
        CASE
            WHEN duration_seconds > 0
            THEN (total_water_pumped / (duration_seconds / 3600.0))
            ELSE 0
        END AS diesel_consumption_per_hour,
        max_rpm,
        max_engine_temp,
        avg_rpm,
        avg_engine_temp
    FROM session_stats
    WHERE duration_seconds > 900
    AND total_water_pumped > 0

    ON CONFLICT (device_id, start_epoch)
    DO UPDATE SET
        location_id = EXCLUDED.location_id,
        location_name = EXCLUDED.location_name,
        end_epoch = EXCLUDED.end_epoch,
        duration = EXCLUDED.duration,
        total_diesel_consumed = EXCLUDED.total_diesel_consumed,
        diesel_consumption_per_hour = EXCLUDED.diesel_consumption_per_hour,
        max_rpm = EXCLUDED.max_rpm,
        max_engine_temp = EXCLUDED.max_engine_temp,
        avg_rpm = EXCLUDED.avg_rpm,
        avg_engine_temp = EXCLUDED.avg_engine_temp;
        `;

    await pool.query(sql);
    return true;

  } catch (error) {
    logger.error(error.message);
    throw error;
  }
};




export const runAggerateWaterpumpReadingsJobInLitresOld = async () => {
    try {
        let sql = `
            WITH base_readings AS (
                SELECT 
                    tenant_id,
                    location_id,
                    location_name,
                    device_id,
                    epoch,
                    epoch_date,
                    use_litres,
                    LAG(use_litres) OVER (PARTITION BY device_id, location_id ORDER BY epoch) AS prev_use_litres,
                    LAG(epoch) OVER (PARTITION BY device_id, location_id ORDER BY epoch) AS prev_epoch
                FROM iot.water_pump_readings
                WHERE epoch_date >= NOW() - INTERVAL '2 day' AND (type != 1 OR type IS NULL)
            ),
            pump_state AS (
                SELECT 
                    *,
                    COALESCE(use_litres - prev_use_litres, 0) AS litres_increase,
                    CASE 
                        WHEN COALESCE(use_litres - prev_use_litres, 0) > 0.5678118 THEN 1
                        ELSE 0
                    END AS is_on
                FROM base_readings
            ),
            on_readings_with_gaps AS (
                SELECT 
                    *,
                    epoch - LAG(epoch) OVER (PARTITION BY device_id, location_id, is_on ORDER BY epoch) AS gap_from_last_on
                FROM pump_state
                WHERE is_on = 1
            ),
            session_markers AS (
                SELECT 
                    *,
                    CASE 
                        WHEN gap_from_last_on IS NULL THEN 1
                        WHEN gap_from_last_on > 300 THEN 1
                        ELSE 0
                    END AS is_new_session
                FROM on_readings_with_gaps
            ),
            session_ids AS (
                SELECT 
                    *,
                    SUM(is_new_session) OVER (PARTITION BY device_id, location_id ORDER BY epoch ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS session_id
                FROM session_markers
            ),
            session_boundaries AS (
                SELECT 
                    tenant_id,
                    device_id,
                    location_id,
                    location_name,
                    session_id,
                    MIN(epoch) AS session_start_epoch,
                    MAX(epoch) AS session_end_epoch,
                    MIN(epoch_date) AS session_start_date,
                    MAX(epoch_date) AS session_end_date,
                    MIN(use_litres) AS start_use_litres,
                    MAX(use_litres) AS end_use_litres
                FROM session_ids
                GROUP BY tenant_id, device_id, location_id, location_name, session_id
            ),
            session_stats AS (
                SELECT 
                    sb.tenant_id,
                    sb.device_id,
                    sb.location_id,
                    sb.location_name,
                    sb.session_start_epoch,
                    sb.session_end_epoch,
                    sb.session_start_date,
                    sb.session_end_date,
                    sb.session_end_epoch - sb.session_start_epoch AS duration_seconds,
                    sb.end_use_litres - sb.start_use_litres AS total_water_pumped,
                    MAX(wp.engine_rpm) AS max_rpm,
                    COALESCE(AVG(NULLIF(wp.engine_rpm, 0)), 0) AS avg_rpm,
                    MAX(wp.engine_temp) AS max_engine_temp,
                    COALESCE(AVG(NULLIF(wp.engine_temp, 0)), 0) AS avg_engine_temp,
                    MAX(wp.oil_pressure) AS max_oil_pressure,
                    COALESCE(AVG(NULLIF(wp.oil_pressure, 0)), 0) AS avg_oil_pressure,
                    MAX(wp.run_hrs) AS max_run_hrs,
                    MIN(wp.run_hrs) AS min_run_hrs
                FROM session_boundaries sb
                JOIN iot.water_pump_readings wp 
                    ON wp.device_id = sb.device_id
                    AND wp.epoch BETWEEN sb.session_start_epoch AND sb.session_end_epoch
                GROUP BY 
                    sb.tenant_id,
                    sb.device_id,
                    sb.location_id,
                    sb.location_name,
                    sb.session_start_epoch,
                    sb.session_end_epoch,
                    sb.session_start_date,
                    sb.session_end_date,
                    sb.start_use_litres,
                    sb.end_use_litres
            )
            INSERT INTO iot.water_pump_gallon_tolerance_agg (
                tenant_id,
                device_id,
                location_id,
                location_name,
                start_epoch,
                end_epoch,
                event_date,
                duration,
                total_diesel_consumed,
                diesel_consumption_per_hour,
                max_rpm,
                max_engine_temp,
                avg_rpm,
                avg_engine_temp
            )
            SELECT 
                tenant_id,
                device_id,
                location_id,
                location_name,
                session_start_epoch AS start_epoch,
                session_end_epoch AS end_epoch,
                session_start_date AS event_date,
                duration_seconds AS duration,
                total_water_pumped AS total_diesel_consumed,
                CASE 
                    WHEN duration_seconds > 0 THEN (total_water_pumped / (duration_seconds / 3600.0))
                    ELSE 0
                END AS diesel_consumption_per_hour,
                max_rpm,
                max_engine_temp,
                avg_rpm,
                avg_engine_temp
            FROM session_stats
            WHERE duration_seconds > 900
                AND total_water_pumped > 0
            ON CONFLICT (device_id, event_date)
            DO UPDATE SET 
                location_id = EXCLUDED.location_id,
                location_name = EXCLUDED.location_name,
                end_epoch = EXCLUDED.end_epoch,
                duration = EXCLUDED.duration,
                total_diesel_consumed = EXCLUDED.total_diesel_consumed,
                diesel_consumption_per_hour = EXCLUDED.diesel_consumption_per_hour,
                max_rpm = EXCLUDED.max_rpm,
                max_engine_temp = EXCLUDED.max_engine_temp,
                avg_rpm = EXCLUDED.avg_rpm,
                avg_engine_temp = EXCLUDED.avg_engine_temp;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}
