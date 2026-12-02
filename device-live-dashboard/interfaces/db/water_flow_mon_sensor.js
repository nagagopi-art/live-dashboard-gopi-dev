import { getSqlTimeZoneFromTimezone } from "../../utils.js";
import { logger } from "../logger.js";
import { pool } from "./db_context.js";
import { driver } from "./neo4j_context.js";

export const insertBulkWaterFlowReadingsToDB = async (data) => {
    try {
        let sql = `
        INSERT INTO iot.water_flow_mon_readings(
            tenant_id, frame_type,farm_id, monitoring_station_id, device_id, name, fw_ver, is_reboot, restart_reason, rssi, epoch, epoch_date, lat, long, water_flow_location_id, water_flow_location_name, water_pump_location_id, water_pump_location_name, water_pumping_station_name, water_flow, is_config, seq_no, is_history
        ) VALUES ` + data.map(x => {
            return `('${x.tenantId}', '${x.frameType}','${x.farmId}', '${x.monitoringStationId}', '${x.deviceId}', '${x.name}', ${x.fwVer}, ${x.isReboot}, ${x.restartReason}, ${x.rssi}, ${x.epoch}, '${x.epochDate}', ${x.lat}, ${x.long}, '${x.waterFlowLocationId}', '${x.waterFlowLocationName}', '${x.waterPumpLocationId}', '${x.waterPumpLocationName}',  '${x.waterPumpingStationName}', ${x.waterFlow}, ${x.isConfig}, ${x.seqNo}, ${x.isHistory})`;
        }).join(',');
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getWaterFlowConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
         MATCH (wf:WaterFlow{deviceId:"${deviceId}"})<-[:HAS]-(wfl:WaterFlowLocation)<-[:WATERPUMPLOCATION_CONTAINS]-(wpl:WaterPumpLocation)<-[:WATERPUMPINGSTATION_CONTAINS]-(wps:WaterPumpingStation)<-[:FARM_CONTAINS]-(f:Farm)<-[:COMPANY_CONTAINS]-(:Company)<-[:TENANT_CONTAINS]-(t:Tenant)        
         return {tenantId:t.id,farmId:f.id,waterFlowLocationId:wfl.id,waterFlowLocationName:wfl.name,waterPumpLocationId:wpl.id,waterPumpLocationName:wpl.name,waterPumpingStationId:wps.id,waterPumpingStationName:wps.name}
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

export const getWaterFlowLatestReadingsFromDB = async () => {
    try {
        let sql = `
            SELECT 
                id AS id,
                frame_type AS "frameType",
                name AS "name",
                device_id AS "deviceId",
                fw_ver AS "fwVer",
                is_reboot AS "isReboot",
                restart_reason AS "restartReason",
                rssi AS "rssi",
                epoch AS "epoch",
                epoch_date AS "epochDate",
                lat AS "lat",
                long AS "longitude",
                farm_id AS "farmId",
                water_flow_location_id AS "waterFlowLocationId",
                water_flow_location_name AS "waterFlowLocationName",
                water_pump_location_id AS "waterPumpLocationId",
                water_pump_location_name AS "waterPumpLocationName",
                monitoring_station_id AS "monitoringStationId",
                water_pumping_station_name AS "waterPumpingStationName",
                tenant_id AS "tenantId",
                water_flow AS "waterFlow",
                is_config AS "isConfig",
                seq_no AS "seqNo",
                is_history AS "isHistory",
                created_at AS "createdAt"
            FROM iot.water_flow_mon_readings_lr
            ORDER BY created_at DESC`;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        throw error;
    }
}

export const getWaterFlowReadingsFromDB = async (tz, waterFlowLocationId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT id AS id,
                frame_type AS frameType,
                name AS name,
                device_id AS deviceId,
                fw_ver AS fwVer,
                is_reboot AS isReboot,
                restart_reason AS restartReason,
                rssi AS rssi,
                epoch AS epoch,
                epoch_date AS epochDate,
                lat AS lat,
                long AS longitude,
                farm_id AS farmId,
                water_flow_location_id AS waterFlowLocationId,
                water_flow_location_name AS waterFlowLocationName,
                water_pump_location_id AS waterPumpLocationId,
                water_pump_location_name AS waterPumpLocationName,
                monitoring_station_id AS monitoringStationId,
                water_pumping_station_name AS waterPumpingStationName,
                tenant_id AS tenantId,
                water_flow AS waterFlow,
                is_config AS isConfig,
                seq_no AS seqNo,
                is_history AS isHistory,
                created_at AS createdAt
            FROM
                iot.water_flow_mon_readings
            WHERE water_flow_location_id='${waterFlowLocationId}' and date(created_at ${tz}) >='${startDate}' and date(created_at ${tz}) <='${endDate}'
            ORDER BY created_at DESC`;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        throw error;
    }
}

export const getWaterFlowSummaryFromDB = async (tz, tenantId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
            SELECT location_id AS "locationId",
                   location_name AS "locationName",
                   count(*) AS "totalReadings",
                   min(flow_rate) AS "minFlowRate",
                   max(flow_rate) AS "maxFlowRate",
                   avg(flow_rate) AS "avgFlowRate",
                   min(total_flow) AS "minTotalFlow",
                   max(total_flow) AS "maxTotalFlow",
                   avg(total_flow) AS "avgTotalFlow"
            FROM iot.water_flow_readings
            WHERE tenant_id='${tenantId}' and date(created_at ${tz}) >='${startDate}' and date(created_at ${tz}) <='${endDate}'
            GROUP BY location_id, location_name
            ORDER BY location_name`;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        throw error;
    }
}


export const getFixedPointsWaterFlowReadingsFromDB = async (tz,locationId,startDate, endDate, bucket) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sqlCommand = `
            select time_bucket('${bucket} seconds', epoch_date) AS bucket,round(avg(water_flow),2) AS avg,min(water_flow),max(water_flow),ROUND(coalesce(stddev(water_flow),0),2) AS stddev,ROUND(coalesce(variance(water_flow),0),3) AS variance from iot.water_flow_mon_readings
                where water_flow_location_id='${locationId}' and  epoch_date >=timestamptz('${startDate}' ${tz}) and epoch_date <=timestamptz('${endDate}' ${tz})
            group by bucket;
            `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(error);
        throw error;
    }
}