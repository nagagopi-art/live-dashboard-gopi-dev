import { getSqlTimeZoneFromTimezone } from "../../utils.js";
import { logger } from "../logger.js";
import { pool } from "./db_context.js";
import { driver } from "./neo4j_context.js";

export const insertBulkWaterPumpingReadingsToDB = async (data) => {
    try {
        let sql = `
        insert into iot.water_pump_readings(tenant_id, farm_id, pumping_station_id, device_id, location_id, location_name, epoch, epoch_date, in_litres, out_litres, use_litres, in_flow, out_flow, use_flow, in_time, out_time, use_time,oil_pressure, engine_temp, engine_rpm, run_hrs,engine_state,is_history,rssi,controller_mode,on_off_since,controllers_connected,type,amps,voltage,pumpState,ll_voltage,voltage_r,voltage_y,voltage_b)
        VALUES`+ data.map(x => {
            return `('${x.tenantId}','${x.farmId}','${x.pumpingStationId}','${x.deviceId}','${x.locationId}','${x.locationName}',${x.epoch},'${x.epochDate}',${x.inLitres},${x.outLitres},${x.useLitres},${x.inFlow},${x.outFlow},${x.useFlow},${x.inTime},${x.outTime},${x.useTime},${x.oilPressure}, ${x.engineTemp}, ${x.engineRpm}, ${x.runHrs},${x.engineState},${x.isHistory},${x.rssi},${x.controllerMode}, ${x.onOffSince},  ${x.controllersConnected},${x.type},${x.amps},${x.voltage},${x.pumpState},${x.LLVoltage},${x.Voltage_R},${x.Voltage_Y},${x.Voltage_B})`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}


export const getWaterPumpConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (wp:WaterPump {deviceId: "${deviceId}"})<-[:HAS]-(wpl:WaterPumpLocation)
            <-[:WATERPUMPINGSTATION_CONTAINS]-(wps:WaterPumpingStation)
            <-[:FARM_CONTAINS]-(f:Farm)
            <-[:COMPANY_CONTAINS]-(c:Company)
        OPTIONAL MATCH (c)<-[:TENANT_CONTAINS]-(t:Tenant)
        RETURN {
        tenantId: coalesce(t.id, 'ax'),
        farmId: f.id,
        locationId: wpl.id,
        locationName: wpl.name,
        pumpingStationId: wps.id,
        pumpMf: wpl.pumpMf,
        controllerMf: wpl.controllerMf,
        dieselSensorMf: wpl.dieselSensorMf,
        lastMasterMaintenanceDate: wpl.lastMasterMaintenanceDate,
        lastMaintenanceDate: wpl.lastMaintenanceDate,
        installationDate: wpl.installationDate
        };
        `;

        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}



export const getWaterPumpLatestReadingsFromDB = async () => {
    try {
        let sql = `
            SELECT 
            tenant_id AS "tenantId", farm_id AS "farmId", pumping_station_id AS "pumpingStationId", device_id AS "deviceId", location_id AS "locationId", location_name AS "locationName", epoch, epoch_date AS "epochDate", in_litres AS "inLitres", out_litres AS "outLitres", use_litres AS "useLitres", in_flow AS "inFlow", out_flow AS "outFlow", use_flow AS "useFlow", in_time AS "inTime", out_time AS "outTime", use_time AS "useTime",oil_pressure AS "oilPressure", engine_temp AS "engineTemp", engine_rpm AS "engineRpm", run_hrs AS "runHrs",engine_state AS "engineState", created_at AS "createdAt",is_history AS "isHistory",rssi,controller_mode AS "controllerMode",on_off_since AS "onOffSince",controllers_connected AS "controllersConnected",type AS "type",amps AS "amps",voltage AS "voltage",pumpState AS "pumpState"
            FROM 
                iot.water_pump_readings_lr
            WHERE (type != 1 OR type IS NULL)
            ORDER BY
                device_id,
                epoch_date DESC;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}


export const getWaterPumpReadingsFromDB = async (tz, locationId, startDate, endDate) => {

    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT id,
            tenant_id AS "tenantId", farm_id AS "farmId", pumping_station_id AS "pumpingStationId", device_id AS "deviceId", location_id AS "locationId", location_name AS "locationName", epoch, epoch_date AS "epochDate", in_litres AS "inLitres", out_litres AS "outLitres", use_litres AS "useLitres", in_flow AS "inFlow", out_flow AS "outFlow", use_flow AS "useFlow", in_time AS "inTime", out_time AS "outTime", use_time AS "useTime", oil_pressure AS "oilPressure", engine_temp AS "engineTemp", engine_rpm AS "engineRpm", run_hrs AS "runHrs",engine_state AS "engineState",created_at AS "createdAt",is_history AS "isHistory",rssi,type AS "type",amps AS "amps",voltage AS "voltage",pumpState AS "pumpState"
            FROM
                iot.water_pump_readings
            WHERE location_id='${locationId}' and epoch_date >=timestamptz('${startDate}' ${tz}) and epoch_date <= timestamptz('${endDate}' ${tz}) and (type != 1 OR type IS NULL)
            ORDER BY epoch_date desc
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getWaterpumpSummaryFromDB = async (tz, tenanatId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            select id,tenant_id AS "tenantId", device_id AS "deviceId", start_epoch AS "startEpoch", end_epoch AS "endEpoch", event_date AS "eventDate", duration, total_diesel_consumed AS "totalDieselConsumed", diesel_consumption_per_hour AS "dieselConsumptionPerHour", max_rpm AS "maxRpm", max_engine_temp AS "maxEngineTemp",location_id AS "locationId",location_name AS "locationName",avg_rpm as "avgRpm",((-0.000001 * avg_rpm * avg_rpm) + (0.0078 * avg_rpm) - 5.75) as flow_rate,avg_rpm AS "avgRpm",avg_engine_temp AS "avgEngineTemp" from iot.water_pump_readings_agg 
            where tenant_id='${tenanatId}' and date(event_date ${tz})>='${startDate}' and date(event_date ${tz}) <='${endDate}';
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getWaterpumpNewSummaryFromDB = async (tz, tenanatId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            select id,tenant_id AS "tenantId", device_id AS "deviceId", start_epoch AS "startEpoch", end_epoch AS "endEpoch", event_date AS "eventDate", duration, total_diesel_consumed AS "totalDieselConsumed", diesel_consumption_per_hour AS "dieselConsumptionPerHour", max_rpm AS "maxRpm", max_engine_temp AS "maxEngineTemp",location_id AS "locationId",location_name AS "locationName",avg_rpm as "avgRpm",((-0.000001 * avg_rpm * avg_rpm) + (0.0078 * avg_rpm) - 5.75) as flow_rate,avg_rpm AS "avgRpm",avg_engine_temp AS "avgEngineTemp" from iot.water_pump_gallon_tolerance_agg_new 
            where tenant_id='${tenanatId}' and date(event_date ${tz})>='${startDate}' and date(event_date ${tz}) <='${endDate}';
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getWaterpumpAmpSessionsFromDB = async (tz, tenantId, farmId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT DISTINCT ON (device_id, COALESCE(session_end_epoch, session_start_epoch))
                id,
                tenant_id AS "tenantId",
                farm_id AS "farmId",
                pumping_station_id AS "pumpingStationId",
                device_id AS "deviceId",
                location_id AS "locationId",
                location_name AS "locationName",
                session_start_epoch::int AS "sessionStartEpoch",
                session_end_epoch::int AS "sessionEndEpoch",
                session_start_date AS "sessionStartDate",
                session_end_date AS "sessionEndDate",
                duration_seconds AS "durationSeconds",
                max_amps AS "maxAmps",
                min_amps AS "minAmps",
                avg_amps AS "avgAmps",
                start_amps AS "startAmps",
                end_amps AS "endAmps",
                max_voltage AS "maxVoltage",
                min_voltage AS "minVoltage",
                avg_voltage AS "avgVoltage",
                total_water_consumed AS "totalWaterConsumed",
                water_consumption_per_hour AS "waterConsumptionPerHour",
                max_rpm AS "maxRpm",
                avg_rpm AS "avgRpm",
                max_engine_temp AS "maxEngineTemp",
                avg_engine_temp AS "avgEngineTemp",
                max_oil_pressure AS "maxOilPressure",
                avg_oil_pressure AS "avgOilPressure",
                start_run_hrs AS "startRunHrs",
                end_run_hrs AS "endRunHrs",
                total_run_hrs AS "totalRunHrs",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM iot.water_pump_amp_sessions
            WHERE 1=1
                ${tenantId ? `AND tenant_id = '${tenantId}'` : ''}
                ${farmId ? `AND farm_id = '${farmId}'` : ''}
                AND (
                    date(session_start_date ${tz}) BETWEEN '${startDate}' AND '${endDate}'
                    OR (session_end_date IS NOT NULL AND date(session_end_date ${tz}) BETWEEN '${startDate}' AND '${endDate}')
                    OR (session_end_date IS NULL AND date(session_start_date ${tz}) <= '${endDate}')
                    OR (date(session_start_date ${tz}) < '${startDate}' AND session_end_date IS NOT NULL AND date(session_end_date ${tz}) > '${endDate}')
                )
            ORDER BY device_id, COALESCE(session_end_epoch, session_start_epoch), duration_seconds DESC NULLS LAST;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getFarmNameFromDB = async (farmId) => {
    if (!farmId) return '';
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm {id: $farmId}) RETURN f.name AS farmName LIMIT 1`,
            { farmId }
        );
        if (result.records.length === 0) return '';
        return result.records[0].get('farmName') || '';
    } catch (error) {
        logger.error(error.message);
        return '';
    } finally {
        await session.close();
    }
}
export const getWaterpumpAmpSessionsReportFromDB = async (tz, tenantId, farmId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const hasDateRange = !!(startDate && endDate);
        let sql = `
            SELECT DISTINCT ON (device_id, session_start_epoch, COALESCE(session_end_epoch, session_start_epoch))
                id,
                tenant_id AS "tenantId",
                farm_id AS "farmId",
                pumping_station_id AS "pumpingStationId",
                device_id AS "deviceId",
                location_id AS "locationId",
                location_name AS "locationName",
                session_start_epoch::int AS "sessionStartEpoch",
                session_end_epoch::int AS "sessionEndEpoch",
                session_start_date AS "sessionStartDate",
                session_end_date AS "sessionEndDate",
                duration_seconds AS "durationSeconds",
                max_amps AS "maxAmps",
                min_amps AS "minAmps",
                avg_amps AS "avgAmps",
                start_amps AS "startAmps",
                end_amps AS "endAmps",
                max_voltage AS "maxVoltage",
                min_voltage AS "minVoltage",
                avg_voltage AS "avgVoltage",
                total_water_consumed AS "totalWaterConsumed",
                water_consumption_per_hour AS "waterConsumptionPerHour",
                max_rpm AS "maxRpm",
                avg_rpm AS "avgRpm",
                max_engine_temp AS "maxEngineTemp",
                avg_engine_temp AS "avgEngineTemp",
                max_oil_pressure AS "maxOilPressure",
                avg_oil_pressure AS "avgOilPressure",
                start_run_hrs AS "startRunHrs",
                end_run_hrs AS "endRunHrs",
                total_run_hrs AS "totalRunHrs",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM iot.water_pump_amp_sessions
            WHERE 1=1
                ${tenantId ? `AND tenant_id = '${tenantId}'` : ''}
                ${farmId ? `AND farm_id = '${farmId}'` : ''}
                ${hasDateRange ? `AND date(session_start_date ${tz}) <= '${endDate}'
                    AND date(COALESCE(session_end_date, session_start_date) ${tz}) >= '${startDate}'` : ''}
            ORDER BY device_id, session_start_epoch, COALESCE(session_end_epoch, session_start_epoch) DESC, duration_seconds DESC NULLS LAST;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

// External developer API: list every water pump (pumpmon) linked to a farm,
// walking Farm -> WaterPumpingStation -> WaterPumpLocation -> WaterPump.
export const getWaterPumpsByFarmIdFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(wps:WaterPumpingStation)
                  -[:WATERPUMPINGSTATION_CONTAINS]->(wpl:WaterPumpLocation)-[:HAS]->(wp:WaterPump)
            RETURN {
                deviceId: wp.deviceId,
                pumpId: wpl.id,
                pumpName: wpl.name,
                pumpingStationId: wps.id,
                pumpingStationName: wps.name
            } AS pump
            ORDER BY toLower(coalesce(wps.name, '')), toLower(coalesce(wpl.name, ''))
        `;
        const result = await session.run(query, { farmId });
        return result.records.map(r => r.get('pump'));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// Farm display name + IANA timezone (defaults to UTC) for date-bucketing.
export const getFarmTimezoneFromDB = async (farmId) => {
    if (!farmId) return { farmName: '', timezone: 'UTC' };
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm {id: $farmId})
             RETURN f.name AS farmName, coalesce(f.timezone, 'UTC') AS timezone LIMIT 1`,
            { farmId }
        );
        if (result.records.length === 0) return { farmName: '', timezone: 'UTC' };
        return {
            farmName: result.records[0].get('farmName') || '',
            timezone: result.records[0].get('timezone') || 'UTC',
        };
    } catch (error) {
        logger.error(error.message);
        return { farmName: '', timezone: 'UTC' };
    } finally {
        await session.close();
    }
}

// External developer API: pump run/consumption sessions for the given pump
// location ids over a local-date range. Reads the same aggregation table that
// backs GET /api/waterpumping/getWaterpumpSummary/v2.
export const getWaterpumpRunSessionsByLocationIdsFromDB = async (tz, locationIds, startDate, endDate) => {
    try {
        if (!Array.isArray(locationIds) || locationIds.length === 0) return [];
        const sqlTz = getSqlTimeZoneFromTimezone(tz);
        const sql = `
            SELECT
                id,
                tenant_id                    AS "tenantId",
                device_id                    AS "deviceId",
                location_id                  AS "pumpId",
                location_name                AS "pumpName",
                start_epoch                  AS "startEpoch",
                end_epoch                    AS "endEpoch",
                event_date                   AS "sessionStartDate",
                duration                     AS "durationSeconds",
                (duration / 3600.0)          AS "durationHours",
                total_diesel_consumed        AS "totalDieselConsumed",
                diesel_consumption_per_hour  AS "dieselConsumptionPerHour",
                max_rpm                      AS "maxRpm",
                avg_rpm                      AS "avgRpm",
                max_engine_temp              AS "maxEngineTemp",
                avg_engine_temp              AS "avgEngineTemp"
            FROM iot.water_pump_gallon_tolerance_agg_new
            WHERE location_id = ANY($1)
              AND date(event_date ${sqlTz}) >= $2
              AND date(event_date ${sqlTz}) <= $3
            ORDER BY event_date DESC;
        `;
        const result = await pool.query(sql, [locationIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

// External developer API: raw readings for water pumps on a farm within a
// datetime range, optionally scoped to a single device.
export const getWaterPumpReadingsByFarmIdFromDB = async (farmId, deviceId, start, end) => {
    try {
        const params = [farmId, start, end];
        let deviceClause = '';
        if (deviceId) {
            params.push(deviceId);
            deviceClause = `AND device_id = $${params.length}`;
        }
        const sql = `
            SELECT
                device_id      AS "deviceId",
                location_id    AS "pumpId",
                location_name  AS "pumpName",
                farm_id        AS "farmId",
                epoch_date     AS "dateTime",
                engine_rpm     AS "engineRpm",
                run_hrs        AS "runHours",
                use_flow       AS "flow",
                use_litres     AS "gallonsUse",
                in_litres      AS "gallonsIn",
                out_litres     AS "gallonsOut",
                oil_pressure   AS "oilPressure",
                engine_temp    AS "engineTemp"
            FROM iot.water_pump_readings
            WHERE farm_id = $1
              AND epoch_date BETWEEN $2 AND $3
              AND (type != 1 OR type IS NULL)
              ${deviceClause}
            ORDER BY device_id, epoch_date ASC;
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const runAggerateWaterpumpReadingsJob = async () => {
    try {
        let sql = `
                
with filtered_water_pump_readings
         AS (select tenant_id, location_id, location_name, device_id, epoch, epoch_date, engine_rpm
             from iot.water_pump_readings
             where CASE
                       WHEN engine_rpm = 0 THEN 1
                       WHEN engine_rpm > 0 and engine_rpm <= 1500 THEN 0 -- skip less than 1500,as it considered as engine warm up
                       ELSE 1
                       END = 1
             AND epoch_date>=now() - interval '2 day' AND (type != 1 OR type IS NULL)
              -- AND date(epoch_date) = '2024-11-16' and device_id='10:06:1C:07:D4:B0'
             ),
     pump_status AS (SELECT *,
                            LAG(engine_rpm) OVER (PARTITION BY device_id ORDER BY epoch)  AS prev_rpm,
                            LEAD(engine_rpm) OVER (PARTITION BY device_id ORDER BY epoch) AS next_rpm,
                            LAG(epoch) OVER (PARTITION BY device_id ORDER BY epoch)  AS prev_epoch
                     FROM filtered_water_pump_readings),
     pump_intervals AS (SELECT tenant_id,
                               device_id,
                               epoch                                                       AS start_epoch,
                               location_id,
                               location_name,
                               LEAD(epoch, 1) OVER (PARTITION BY device_id ORDER BY epoch) AS end_epoch,
                               LEAD(prev_epoch, 1) OVER (PARTITION BY device_id ORDER BY epoch) AS end_prev_epoch,
                               epoch_date,
                               engine_rpm

                        FROM pump_status
                        WHERE (engine_rpm > 0 AND prev_rpm = 0) -- Engine start
                           OR (engine_rpm = 0 AND prev_rpm > 0) -- Engine stop
     )

     ,
--      pump_durations AS (SELECT tenant_id,
--                                device_id,
--                                epoch_date,
--                                start_epoch,
--                                engine_rpm,
--                                LEAD(start_epoch) OVER (PARTITION BY device_id ORDER BY start_epoch) AS end_epoch
--                         FROM pump_intervals),
     pump_sessions
         AS (SELECT ROW_NUMBER() OVER (PARTITION BY d.device_id,d.start_epoch ORDER BY start_epoch desc)         AS row_num,
                    d.tenant_id,
                    d.device_id,
                    d.start_epoch,
                    d.epoch_date,
                    d.end_prev_epoch,
                    d.location_id,
                    d.location_name,
                    ARRAY_AGG(wp.engine_temp) AS col_B_array,
                    EXTRACT(EPOCH FROM (TO_TIMESTAMP(coalesce(d.end_prev_epoch, 0)) -
                                        TO_TIMESTAMP(coalesce(d.start_epoch, 0))))                               AS duration_seconds,
                    COALESCE(max(wp.use_litres), 0) -
                    COALESCE(min(wp.use_litres), 0)                                                              AS total_diesel_consumed,
                    MAX(wp.engine_rpm)                                                                           AS max_rpm,
                    coalesce(AVG(wp.engine_rpm), 0)                                                              AS avg_rpm,
                    MAX(wp.engine_temp)                                                                          AS max_engine_temp,
                    coalesce(AVG(wp.engine_temp), 0)                                                             AS avg_engine_temp
             FROM pump_intervals d
                      JOIN
                  iot.water_pump_readings wp
                  ON
                      wp.device_id = d.device_id
                          AND wp.epoch BETWEEN d.start_epoch AND d.end_epoch
                          AND wp.epoch_date >= now() - interval '2 day'
             where d.end_epoch is not null
               and d.start_epoch is not null
               and d.engine_rpm > 0
               and d.end_epoch is not null
               AND  wp.engine_rpm>1500
             GROUP BY d.tenant_id, d.device_id, d.start_epoch, d.end_prev_epoch, d.epoch_date, d.location_id, d.location_name)

insert into iot.water_pump_readings_agg(tenant_id, device_id, location_id, location_name, start_epoch, end_epoch, event_date,
                                 duration, total_diesel_consumed, diesel_consumption_per_hour, max_rpm, max_engine_temp,
                                 avg_rpm, avg_engine_temp)

    (SELECT tenant_id,
            device_id,
            location_id,
            location_name,
            start_epoch,
            end_prev_epoch,
            epoch_date,
            duration_seconds,
            total_diesel_consumed,

            CASE
                WHEN total_diesel_consumed > 0 and duration_seconds > 0
                    THEN (total_diesel_consumed / (duration_seconds / 3600.0))
                ELSE 0
                END
                AS diesel_consumption_per_hour,
            max_rpm,
            max_engine_temp,
            avg_rpm,
            avg_engine_temp
     FROM pump_sessions
     where row_num = 1)
on conflict (device_id,event_date)
    DO UPDATE SET location_id=excluded.location_id,
                  location_name=excluded.location_name,
                  end_epoch=excluded.end_epoch,
                  event_date=excluded.event_date,
                  duration=excluded.duration,
                  total_diesel_consumed=excluded.total_diesel_consumed,
                  diesel_consumption_per_hour=excluded.diesel_consumption_per_hour,
                  max_rpm=excluded.max_rpm,
                  max_engine_temp=excluded.max_engine_temp,
                  avg_rpm=excluded.avg_rpm,
                  avg_engine_temp=excluded.avg_engine_temp;
        `;
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const runAggerateWaterpumpReadingsJobInLitres = async () => {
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