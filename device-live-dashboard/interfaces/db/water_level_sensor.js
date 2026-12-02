import { logger } from "../logger.js";
import { pool } from "./db_context.js";
import { driver } from "./neo4j_context.js";

export const getWaterLevelSensorConfigFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (ws:WaterLevelSensor{deviceId:"${deviceId}"})<-[:HAS]-(wl:WaterLevelSensorLocation)<-[:WATERLEVELSTATION_CONTAINS]-(:WaterLevelStation)
            RETURN {waterlevelLocationId: wl.id, reportingIntervalSec: wl.reportingIntervalSec, rangeMax_m: wl.rangeMaxMetres, active: wl.active}
        `;
        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getWaterLevelSensorReadingsFromDB = async (locationId, startDateTime, endDateTime) => {
    try {
        const sql = `
            SELECT
                id, device_id AS "deviceId", name, router_mac_id AS "routerMacId",
                local_ip AS "localIp", fw_ver AS "fwVer", is_reboot AS "isReboot",
                wifi_ssid AS "wifiSSId", rssi, epoch, epoch_date AS "epochDate",
                local_offset_time_min AS "localOffsetTimeMin",
                local_offset_time_hour AS "localOffsetTimeHour",
                waterlevel_location_id AS "waterlevelLocationId",
                distance, current_ma AS "current_mA", sensor_status AS "sensorStatus",
                is_history AS "isHistory", is_rtc_synced AS "isRtcSynced",
                reason_for_packet AS "reasonForPacket", created_at AS "createdAt"
            FROM iot.water_level_sensor_readings
            WHERE waterlevel_location_id = '${locationId}'
              AND epoch_date >= '${startDateTime}'
              AND epoch_date <= '${endDateTime}'
            ORDER BY epoch_date DESC
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const insertBulkWaterLevelSensorReadingsToDB = async (data) => {
    try {
        const sql = `
            INSERT INTO iot.water_level_sensor_readings(
                device_id, name, router_mac_id, local_ip, fw_ver, is_reboot, wifi_ssid,
                rssi, epoch, epoch_date, local_offset_time_min, local_offset_time_hour,
                waterlevel_location_id, distance, current_ma, sensor_status,
                is_history, is_rtc_synced, reason_for_packet
            ) VALUES ` + data.map(x => `(
                '${x.deviceId}','${x.name}','${x.routerMacId}','${x.localIp}',
                ${x.fwVer},${x.isReboot},'${x.wifiSSId}',${x.rssi},
                ${x.epoch},'${x.epochDate}',${x.localOffsetTimeMin},${x.localOffsetTimeHour},
                '${x.waterlevelLocationId}',${x.distance},${x.currentMa},'${x.sensorStatus}',
                ${x.isHistory},${x.isRtcSynced},'${x.reasonForPacket}'
            )`).join(',');
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
