import { getSqlTimeZoneFromTimezone } from "../../utils.js";
import { logger } from "../logger.js";
import { pool } from "./db_context.js";
import { driver } from "./neo4j_context.js";

export const insertBulkWaterLevelMonReadingsToDB = async (data) => {
    try {
        let sql = `
        insert into iot.water_level_mon_readings(tenant_id, farm_id, monitoring_station_id, device_id, name, router_mac_id, pond_id, pond_name, location_id, location_name, epoch, epoch_date, water_level, is_history, rssi, fw_ver, is_reboot, frame_type, lat, long)
        VALUES`+ data.map(x => {
            return `('${x.tenantId}','${x.farmId}','${x.monitoringStationId}','${x.deviceId}','${x.name}','${x.routerMacId}','${x.pondId}','${x.pondName}','${x.locationId}','${x.locationName}',${x.epoch},'${x.epochDate}',${x.waterLevel},${x.isHistory},${x.rssi},${x.fwVer},${x.isReboot},'${x.frameType}',${x.lat},${x.long})`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getWaterLevelMonConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
         MATCH (wlm:WaterLevelMon{deviceId:"${deviceId}"})<-[:HAS]-(wlml:WaterLevelMonLocation)<-[:WATERPUMPINGSTATION_CONTAINS]-(wlms:WaterPumpingStation)<-[:FARM_CONTAINS]-(f:Farm)<-[:COMPANY_CONTAINS]-(:Company)<-[:TENANT_CONTAINS]-(t:Tenant)        
         return {tenantId:t.id,farmId:f.id,locationId:wlml.id,locationName:wlml.name,monitoringStationId:wlms.id}
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getWaterLevelMonLatestReadingsFromDB = async () => {
    try {
        let sql = `
            SELECT 
            tenant_id AS "tenantId", farm_id AS "farmId", router_mac_id AS "routerMacId", monitoring_station_id AS "monitoringStationId", device_id AS "deviceId", 
            name AS "name", location_id AS "locationId", location_name AS "locationName", epoch, epoch_date AS "epochDate", 
            fw_ver AS "fwVer", rssi AS "rssi", is_reboot AS "isReboot", frame_type AS "frameType", long AS "long", lat AS "lat",
            pond_id AS "pondId", pond_name AS "pondName", water_level AS "waterLevel", is_history AS "isHistory",
            created_at AS "createdAt"
            FROM 
                iot.water_level_mon_readings_lr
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

export const getWaterLevelMonReadingsFromDB = async (tz, locationId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT id,
            tenant_id AS "tenantId", farm_id AS "farmId", router_mac_id AS "routerMacId", monitoring_station_id AS "monitoringStationId", device_id AS "deviceId", 
            name AS "name", location_id AS "locationId", location_name AS "locationName", epoch, epoch_date AS "epochDate", 
            fw_ver AS "fwVer", rssi AS "rssi", is_reboot AS "isReboot", frame_type AS "frameType", long AS "long", lat AS "lat",
            pond_id AS "pondId", pond_name AS "pondName", water_level AS "waterLevel", is_history AS "isHistory"
            FROM
                iot.water_level_mon_readings
            WHERE location_id='${locationId}' and date(created_at ${tz}) >='${startDate}' and date(created_at ${tz}) <='${endDate}'
            ORDER BY created_at desc
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getWaterLevelMonSummaryFromDB = async (tz, tenantId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT id, tenant_id AS "tenantId", device_id AS "deviceId", 
            start_epoch AS "startEpoch", end_epoch AS "endEpoch", event_date AS "eventDate", 
            duration, avg_water_level AS "avgWaterLevel", max_water_level AS "maxWaterLevel", 
            min_water_level AS "minWaterLevel", total_flow AS "totalFlow", avg_flow_rate AS "avgFlowRate",
            location_id AS "locationId", location_name AS "locationName"
            FROM iot.water_level_mon_readings_agg 
            WHERE tenant_id='${tenantId}' and date(event_date ${tz})>='${startDate}' and date(event_date ${tz}) <='${endDate}';
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const runAggregateWaterLevelMonReadingsJob = async () => {
    try {
        let sql = `
        WITH level_readings AS (
            SELECT
                *,
                LAG(water_level) OVER (PARTITION BY device_id ORDER BY epoch) AS prev_level,
                LEAD(water_level) OVER (PARTITION BY device_id ORDER BY epoch) AS next_level
            FROM
                iot.water_level_mon_readings 
            WHERE 
                epoch_date >= now() - interval '2 day'
        ),
        level_intervals AS (
            SELECT
                tenant_id,
                device_id,
                epoch AS start_epoch,
                location_id,
                location_name,
                LEAD(epoch, 1) OVER (PARTITION BY device_id ORDER BY epoch) AS end_epoch,
                epoch_date,
                water_level
            FROM
                level_readings
            WHERE
                water_level IS NOT NULL
        ),
        level_sessions AS (
            SELECT
                ROW_NUMBER() OVER (PARTITION BY d.device_id, d.start_epoch ORDER BY start_epoch DESC) AS row_num,
                d.tenant_id,
                d.device_id,
                d.start_epoch,
                d.end_epoch,
                d.epoch_date,
                location_id,
                location_name,
                EXTRACT(EPOCH FROM (TO_TIMESTAMP(COALESCE(d.end_epoch,0)) - TO_TIMESTAMP(COALESCE(d.start_epoch,0)))) AS duration_seconds,
                AVG(wlm.water_level) AS avg_water_level,
                MAX(wlm.water_level) AS max_water_level,
                MIN(wlm.water_level) AS min_water_level,
                MAX(wlm.total_flow) - MIN(wlm.total_flow) AS total_flow,
                AVG(wlm.flow_rate) AS avg_flow_rate
            FROM
                level_intervals d
            JOIN
                iot.water_level_mon_readings wlm
            ON
                wlm.device_id = d.device_id
                AND wlm.epoch BETWEEN d.start_epoch AND d.end_epoch 
                AND wlm.epoch_date >= now() - interval '2 day'
            WHERE 
                d.end_epoch IS NOT NULL 
                AND d.start_epoch IS NOT NULL
            GROUP BY
                d.tenant_id, d.device_id, d.start_epoch, d.end_epoch, d.epoch_date, location_id, location_name
        )
        INSERT INTO iot.water_level_mon_readings_agg(
            tenant_id, device_id, location_id, location_name, start_epoch, end_epoch, 
            event_date, duration, avg_water_level, max_water_level, min_water_level, 
            total_flow, avg_flow_rate
        )
        (
            SELECT
                tenant_id,
                device_id,
                location_id,
                location_name,
                start_epoch,
                end_epoch,
                epoch_date,
                duration_seconds,
                avg_water_level,
                max_water_level,
                min_water_level,
                total_flow,
                avg_flow_rate
            FROM 
                level_sessions 
            WHERE 
                row_num = 1
        )
        ON CONFLICT (device_id, event_date)
        DO UPDATE SET 
            location_id = excluded.location_id,
            location_name = excluded.location_name,
            end_epoch = excluded.end_epoch,
            event_date = excluded.event_date,
            duration = excluded.duration,
            avg_water_level = excluded.avg_water_level,
            max_water_level = excluded.max_water_level,
            min_water_level = excluded.min_water_level,
            total_flow = excluded.total_flow,
            avg_flow_rate = excluded.avg_flow_rate;
        `;
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}


export const getFixedPointsWaterLevelMonReadingsFromDB = async (tz,locationId,startDate, endDate, bucket) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sqlCommand = `
            select time_bucket('${bucket} seconds', epoch_date) AS bucket,round(avg(water_level),2) AS avg,min(water_level),max(water_level),ROUND(coalesce(stddev(water_level),0),2) AS stddev,ROUND(coalesce(variance(water_level),0),3) AS variance from iot.water_level_mon_readings
                where location_id='${locationId}' and  epoch_date >=timestamptz('${startDate}' ${tz}) and epoch_date <= timestamptz('${endDate}' ${tz})
            group by bucket;
            `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}