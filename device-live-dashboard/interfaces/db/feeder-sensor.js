import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
import { clickhouseClient } from './clickhouse_context.js';
import { FEEDER_MODE, SENSOR_TYPE } from '../../enum.js';
import { getSqlTimeZoneFromTimezone, getDaysSinceEpoch } from '../../utils.js';
import { nanoid } from 'nanoid';
const feederReadingKey = (feederLocationId, epoch, frameType) => `${feederLocationId}|${epoch}|${frameType || ''}`;

// Drops readings already stored (same feeder location + epoch + frame type) and repeats within the batch,
// so a resent packet doesn't create a duplicate row. Looked up via idx_feeder_readings_location_epoch.
const filterNewFeederReadings = async (data) => {
    const result = await pool.query(`
        SELECT feeder_location_id, epoch, frame_type
        FROM iot.feeder_readings
        WHERE epoch_date BETWEEN $3::timestamptz AND $4::timestamptz
          AND (feeder_location_id, epoch_date) IN (SELECT * FROM unnest($1::text[], $2::timestamptz[]))
    `, [
        data.map(d => d.feederLocationId),
        data.map(d => d.epochDate),
        data.reduce((min, d) => d.epochDate < min ? d.epochDate : min, data[0].epochDate),
        data.reduce((max, d) => d.epochDate > max ? d.epochDate : max, data[0].epochDate)
    ]);
    const seen = new Set(result.rows.map(r => feederReadingKey(r.feeder_location_id, r.epoch, r.frame_type)));
    return data.filter(d => {
        const key = feederReadingKey(d.feederLocationId, d.epoch, d.frameType);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

export const createFeederReadingsToDB = async (readings) => {
    try {
        const data = readings.length > 0 ? await filterNewFeederReadings(readings) : [];
        if (data.length === 0) return [];
        const values = data.map(d => `(
            '${d.zoneId}','${d.deviceId}', ${d.rssi}, ${d.epoch}, '${d.epochDate}','${d.feederLocationId}', '${d.pondId}', '${d.hydrophoneLocationId}', '${d.hydrophoneDeviceId}', '${d.frameType}', ${d.seqNo}, '${d.lat}', '${d.lng}', ${d.offsetTime}, '${d.operationMode}', ${d.eachSpinFeed}, ${d.rotationsPerDose}, ${d.feedInterval}, ${d.tillWhatTime}, ${d.feederStatus}, ${d.feedDispensed}, ${d.gramsPerRotation}, ${d.dispenseRate}, ${d.todayDispensedFeed}, ${d.fdcFault}, ${d.systemFault}, ${d.controlledBy}, ${d.fdsState}, ${d.pondSlotId}, ${d.feederSlotId}, ${d.scheduleId}, ${d.totalFeed}, ${d.startTime}, ${d.endTime}, ${d.dispensedSpinFeed}, ${d.withFeedCurrent}, ${d.withoutFeedCurrent}, ${d.slotDispensedFeed}, ${d.frameInfo}, ${d.fdcFwVersion},
            '${d.wifiSsid || ''}', ${d.wifiCredMode || 0}, '${d.routerMac || ''}', '${d.defaultBSSID || ''}', ${d.isFwUpdated ? true : false}, ${d.fwVersion || 0}, '${d.deviceType || ''}', ${d.motorType || 0}, ${d.timeSource || 0}, '${d.tz || ''}', ${d.tzHour || 0}, ${d.tzMin || 0}, ${d.timeInMin || 0}, ${d.day || 0}, ${d.lastResetday || 0}, '${d.farmId || ''}', ${d.satelliteCount || 0}, ${d.isReboot != null ? d.isReboot : -1}, ${d.getCfgRsn || 0}, ${d.battVolt || 0}, ${d.minVolt || 0}, ${d.liveCurr || 0}, ${d.spinnerMotorRpm || 0}, ${d.desiredAugerRotations || 0}, ${d.actualAugerRotations || 0}, ${d.augerOnTime || 0}, ${d.maxCycleTime || 0}, ${d.backupFeed || 0}, ${d.maxFeedLimit || 0}, ${d.batteryState || 0}, ${d.configVer || 0}, ${d.routineVer || 0}, ${d.feedStartTime != null ? d.feedStartTime : -1}, ${d.feedStopTime != null ? d.feedStopTime : -1}, ${d.maxDayFeed != null ? d.maxDayFeed : -1}, ${d.isSlotAct ? true : false}, ${d.isSchAct ? true : false}, ${d.feedRate != null ? d.feedRate : -1}, ${d.fdcStopReason || 0}, ${d.fdcComFltCnt || 0}, ${d.fdcComFltRsn || 0}, ${d.configStatus || 0}, ${d.routineStatus || 0}, ${d.FdcRstTrigRsn || 0}, ${d.fdcRestartReason || 0}, ${d.fdsFltRstCnt || 0}, ${d.spnrFlt || 0}, ${d.agrFlt || 0},
            '${JSON.stringify(d.faultCodes || []).replace(/'/g, "''")}'::jsonb, ${d.isHistory === true},
            ${d.tdfRstTime || 0}, ${d.totalCycleCnt || 0}, ${d.cyclesFailed || 0}, ${d.cycleStatus || 0}, ${d.emptyCycles || 0}, ${d.cycleFailReason || 0}, ${d.continueFeed === false ? false : true}, ${d.todayExpectedFeed || 0}, '${JSON.stringify(d.mismatches || []).replace(/'/g, "''")}'::jsonb,
            ${d.apSwitchRsn || 0}, ${d.prevApSwitchRsn || 0}, '${d.prevApBssid || ''}', ${d.freeHeap || 0}, ${d.minHeap || 0}, ${d.maxBlock || 0}, ${d.prefSwSt || 0}, ${d.freeRam || 0},
            ${d.prefScanSt || 0}, ${d.todayEmptyCyclesFeed || 0}, ${d.hourOfDay || 0}, ${d.hourFeed || 0}
        )`).join(',');

        const sql = `
            INSERT INTO iot.feeder_readings (
                zone_id, device_id, rssi, epoch, epoch_date, feeder_location_id, pond_id, hydrophone_location_id, hydrophone_device_id, frame_type, seq_no, lat, lng, offset_time, operation_mode, each_spin_feed, rotations_per_dose, feed_interval, till_what_time, feeder_status, feed_dispensed, grams_per_rotation, dispense_rate, today_dispensed_feed, fdc_fault, systemfault, controlled_by, fds_state, pond_slot_id, feeder_slot_id, schedule_id, total_feed, start_time, end_time, dispensed_spin_feed, with_feed_current, without_feed_current, slot_dispensed_feed, frame_info, fdc_fw_version,
                wifi_ssid, wifi_cred_mode, router_mac, default_bssid, is_fw_updated, fw_version, device_type, motor_type, time_source, tz, tz_hour, tz_min, time_in_min, day, last_reset_day, farm_id, satellite_count, is_reboot, get_cfg_rsn, batt_volt, min_volt, live_curr, spinner_motor_rpm, desired_auger_rotations, actual_auger_rotations, auger_on_time, max_cycle_time, backup_feed, max_feed_limit, battery_state, config_ver, routine_ver, feed_start_time, feed_stop_time, max_day_feed, is_slot_act, is_sch_act, feed_rate, fdc_stop_reason, fdc_com_flt_cnt, fdc_com_flt_rsn, config_status, routine_status, fdc_rst_trig_rsn, fdc_restart_reason, fds_flt_rst_cnt, spnr_flt, agr_flt,
                fault_codes, is_history,
                tdf_rst_time, total_cycle_cnt, cycles_failed, cycle_status, empty_cycles, cycle_fail_reason, continue_feed, today_expected_feed, mismatches,
                ap_switch_rsn, prev_ap_switch_rsn, prev_ap_bssid, free_heap, min_heap, max_block, pref_sw_st, free_ram,
                pref_scan_st, today_empty_cycles_feed, hour_of_day, hour_feed
            ) VALUES ${values}
            RETURNING *;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Mirrors createFeederReadingsToDB's columns for iot.feeder_readings on ClickHouse.
// Note: Timescale's "systemfault" column is named "system_fault" in ClickHouse.
export const createFeederReadingsToClickHouse = async (data) => {
    try {
        const rows = data.map(d => ({
            zone_id: d.zoneId || '',
            device_id: d.deviceId || '',
            rssi: d.rssi || 0,
            epoch: d.epoch,
            epoch_date: d.epoch,
            feeder_location_id: d.feederLocationId || '',
            pond_id: d.pondId || '',
            hydrophone_location_id: d.hydrophoneLocationId || '',
            hydrophone_device_id: d.hydrophoneDeviceId || '',
            frame_type: d.frameType || '',
            seq_no: String(d.seqNo ?? ''),
            lat: d.lat || '',
            lng: d.lng || '',
            offset_time: d.offsetTime || 0,
            operation_mode: String(d.operationMode ?? ''),
            each_spin_feed: d.eachSpinFeed || 0,
            rotations_per_dose: d.rotationsPerDose || 0,
            feed_interval: d.feedInterval || 0,
            till_what_time: d.tillWhatTime || 0,
            feeder_status: d.feederStatus || 0,
            feed_dispensed: d.feedDispensed || 0,
            grams_per_rotation: d.gramsPerRotation || 0,
            dispense_rate: d.dispenseRate || 0,
            today_dispensed_feed: d.todayDispensedFeed || 0,
            fdc_fault: d.fdcFault || 0,
            system_fault: d.systemFault || 0,
            controlled_by: d.controlledBy || 0,
            fds_state: d.fdsState || 0,
            pond_slot_id: d.pondSlotId ?? -1,
            feeder_slot_id: d.feederSlotId ?? -1,
            schedule_id: d.scheduleId ?? -1,
            total_feed: d.totalFeed || 0,
            start_time: d.startTime ?? -1,
            end_time: d.endTime ?? -1,
            dispensed_spin_feed: d.dispensedSpinFeed || 0,
            with_feed_current: d.withFeedCurrent ?? -1,
            without_feed_current: d.withoutFeedCurrent ?? -1,
            slot_dispensed_feed: d.slotDispensedFeed || 0,
            frame_info: d.frameInfo ?? 0,
            fw_version: d.fwVersion || 0,
            fdc_fw_version: d.fdcFwVersion || 0,
            wifi_ssid: d.wifiSsid || '',
            wifi_cred_mode: d.wifiCredMode || 0,
            router_mac: d.routerMac || '',
            default_bssid: d.defaultBSSID || '',
            is_fw_updated: d.isFwUpdated ? 1 : 0,
            device_type: d.deviceType || '',
            motor_type: d.motorType || 0,
            time_source: d.timeSource || 0,
            tz: d.tz || '',
            tz_hour: d.tzHour || 0,
            tz_min: d.tzMin || 0,
            time_in_min: d.timeInMin || 0,
            day: d.day || 0,
            last_reset_day: d.lastResetday || 0,
            farm_id: d.farmId || '',
            satellite_count: d.satelliteCount || 0,
            is_reboot: d.isReboot != null ? d.isReboot : -1,
            get_cfg_rsn: d.getCfgRsn || 0,
            batt_volt: d.battVolt || 0,
            min_volt: d.minVolt || 0,
            live_curr: d.liveCurr || 0,
            spinner_motor_rpm: d.spinnerMotorRpm || 0,
            desired_auger_rotations: d.desiredAugerRotations || 0,
            actual_auger_rotations: d.actualAugerRotations || 0,
            auger_on_time: d.augerOnTime || 0,
            max_cycle_time: d.maxCycleTime || 0,
            backup_feed: d.backupFeed || 0,
            max_feed_limit: d.maxFeedLimit || 0,
            battery_state: d.batteryState || 0,
            config_ver: d.configVer || 0,
            routine_ver: d.routineVer || 0,
            feed_start_time: d.feedStartTime != null ? d.feedStartTime : -1,
            feed_stop_time: d.feedStopTime != null ? d.feedStopTime : -1,
            max_day_feed: d.maxDayFeed != null ? d.maxDayFeed : -1,
            is_slot_act: d.isSlotAct ? 1 : 0,
            is_sch_act: d.isSchAct ? 1 : 0,
            feed_rate: d.feedRate != null ? d.feedRate : -1,
            fdc_stop_reason: d.fdcStopReason || 0,
            fdc_com_flt_cnt: d.fdcComFltCnt || 0,
            fdc_com_flt_rsn: d.fdcComFltRsn || 0,
            config_status: d.configStatus || 0,
            routine_status: d.routineStatus || 0,
            fdc_rst_trig_rsn: d.FdcRstTrigRsn || 0,
            fdc_restart_reason: d.fdcRestartReason || 0,
            fds_flt_rst_cnt: d.fdsFltRstCnt || 0,
            spnr_flt: d.spnrFlt || 0,
            agr_flt: d.agrFlt || 0,
            fault_codes: JSON.stringify(d.faultCodes || []),
            is_history: d.isHistory === true ? 1 : 0,
            tdf_rst_time: d.tdfRstTime || 0,
            total_cycle_cnt: d.totalCycleCnt || 0,
            cycles_failed: d.cyclesFailed || 0,
            cycle_status: d.cycleStatus || 0,
            empty_cycles: d.emptyCycles || 0,
            cycle_fail_reason: d.cycleFailReason || 0,
            continue_feed: d.continueFeed === false ? 0 : 1,
            today_expected_feed: d.todayExpectedFeed || 0,
            mismatches: d.mismatches || [],
            ap_switch_rsn: d.apSwitchRsn || 0,
            prev_ap_switch_rsn: d.prevApSwitchRsn || 0,
            prev_ap_bssid: d.prevApBssid || '',
            free_heap: d.freeHeap || 0,
            min_heap: d.minHeap || 0,
            max_block: d.maxBlock || 0,
            pref_sw_st: d.prefSwSt || 0,
            free_ram: d.freeRam || 0,
            pref_scan_st: d.prefScanSt || 0,
            today_empty_cycles_feed: d.todayEmptyCyclesFeed || 0,
            hour_of_day: d.hourOfDay || 0,
            hour_feed: d.hourFeed || 0,
        }));

        await clickhouseClient.insert({
            table: 'feeder_readings',
            values: rows,
            format: 'JSONEachRow',
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        const _isZoneFeeder = await isZoneFeeder(deviceId);
        let query = `
          MATCH(f:Feeder{deviceId:"${deviceId}"})<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
          return {
          tz:coalesce(frm.timezone,""),pondId:p.id,feederLocationId:fl.id,gramsPerRotation:coalesce(fl.gramsPerRotation,0),augerMotorRpm:coalesce(fl.augerMotorRpm,0),spinnerMotorRpm:coalesce(fl.spinnerMotorRpm,0),hydrophoneLocationId:coalesce(hpl.id,""),hydrophoneDeviceId:coalesce(hp.deviceId,""),feederRole:coalesce(fl.feederRole,""),runOffline:coalesce(hpl.runOffline,0), TdfResetTime:coalesce(frm.resetTime,0), farmId: frm.id, continueFeed:coalesce(frm.continueFeed,true), pondName: p.name, deviceName: fl.name, ampsLimit: coalesce(fl.ampsLimit,3.5), bssid: coalesce(fl.bssid,"")
          }
          `;

        if (_isZoneFeeder) {
            query = `
        MATCH(f:Feeder{deviceId:"${deviceId}"})<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
        OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
        return {tz:coalesce(frm.timezone,""),pondId:p.id,feederLocationId:fl.id,gramsPerRotation:coalesce(fl.gramsPerRotation,0),augerMotorRpm:coalesce(fl.augerMotorRpm,0),spinnerMotorRpm:coalesce(fl.spinnerMotorRpm,0),hydrophoneLocationId:coalesce(hpl.id,""),hydrophoneDeviceId:coalesce(hp.deviceId,""),zoneId:coalesce(z.id,""),feederRole:coalesce(fl.feederRole,""),runOffline:coalesce(hpl.runOffline,0), TdfResetTime:coalesce(frm.resetTime,0), farmId: frm.id, continueFeed:coalesce(frm.continueFeed,true), pondName: p.name, deviceName: fl.name, ampsLimit: coalesce(fl.ampsLimit,3.5), bssid: coalesce(fl.bssid,"")
        }
            `
        }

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

export const getFeederConfigByLocationIdFromDB = async (locationId) => {
    const session = driver.session()
    try {
        // Optimized single query that handles both zone and non-zone feeders
        const query = `
        MATCH(fl:FeederLocation{id:"${locationId}"})
        OPTIONAL MATCH(fl)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
        OPTIONAL MATCH(fl)<-[:POND_CONTAINS]-(p2:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm2:Farm)
        WHERE z IS NULL
        OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
        OPTIONAL MATCH(fl)-[:HAS]->(f:Feeder)
        WITH fl, z, 
             CASE WHEN z IS NOT NULL THEN p ELSE p2 END AS pond,
             CASE WHEN z IS NOT NULL THEN frm ELSE frm2 END AS farm,
             hpl, hp, f
        RETURN {
            tz: coalesce(farm.timezone, ""),
            pondId: pond.id,
            feederLocationId: fl.id,
            gramsPerRotation: coalesce(fl.gramsPerRotation, 0),
            augerMotorRpm: coalesce(fl.augerMotorRpm, 0),
            spinnerMotorRpm: coalesce(fl.spinnerMotorRpm, 0),
            hydrophoneLocationId: coalesce(hpl.id, ""),
            hydrophoneDeviceId: coalesce(hp.deviceId, ""),
            zoneId: coalesce(z.id, ""),
            feederRole: coalesce(fl.feederRole, ""),
            runOffline: coalesce(hpl.runOffline, 0),
            TdfResetTime: coalesce(farm.resetTime, 0),
            farmId: farm.id,
            deviceId: coalesce(f.deviceId, "")
        }
        `;

        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const isZoneFeederByLocationId = async (locationId) => {
    const session = driver.session()
    try {
        let query = `
       MATCH(fl:FeederLocation{id:"${locationId}"})<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)
        RETURN p
        `;
        let reslut = await session.run(query, {});
        return reslut.records.length > 0;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getFeederIdByLocationIdFromDB = async (feederLocationId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(fl:FeederLocation{id:"${feederLocationId}"})-[:HAS]->(f:Feeder)
        RETURN f.deviceId AS feederId
        `;
        let result = await session.run(query, {});
        if (result.records.length > 0) {
            return result.records[0].get('feederId');
        }
        return null;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const isZoneFeeder = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
       MATCH(f:Feeder{deviceId:"${deviceId}"})<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)
        RETURN p
        
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records.length > 0;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getFeederCountFromDB = async (pondId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(p:Pond{id:"${pondId}"})-[:POND_CONTAINS]->(:FeederLocation)-[:HAS]-(f:Feeder)
        return count(f)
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

export const getFeedDispenseRateFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
         MATCH (f:Feeder{deviceId:"${deviceId}"})<-[:HAS]-(fd:FeederLocation)<-[:OPERATES]-(hpl:HydrophoneLocation)
        return {rotationsPerDose:coalesce(hpl.rotationsPerDose,0),eachSpinFeed:coalesce(hpl.eachSpinFeed,0),feedInterval:coalesce(hpl.feedInterval,0),tillWhatTime:coalesce(hpl.tillWhatTime,0),rotationsPerDose:coalesce(hpl.rotationsPerDose,0),sendByApp:coalesce(hpl.sendByApp,0),change:coalesce(hpl.change,0.0)} as config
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
export const createFeederRoutineFromDB = async (pondId) => {
    try {

        let sql = `
        select sr.id as "scheduleRoutineId",r.id AS "routineId",r.feeder from bo.schedule_routine sr
        INNER JOIN bo.schedule_routine_pond srp on sr.id=srp.schedule_routine_id
        INNER JOIN bo.routine r on r.id = sr.routine_id
        where sr.start_date <= date(current_timestamp) and sr.end_data>=date(current_timestamp) and srp.pond_id='${pondId}' limit 1;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getFeederDailyConfigToDayOrPrevFromDB = async (pondId) => {
    try {

        let sql = `
        select day_feed_weight AS "dayFeedWeight", each_spin_feed AS "eachSpinFeed", feed_type AS "feedType", deviation from bo.pond_daily_config where pond_id='${pondId}' and date=date(current_timestamp);
       `;
        let reslut = await pool.query(sql, []);
        if (reslut.rows.length > 0) {
            return reslut.rows;
        }
        //Get prev config
        let createAndSelectQuery = `
            insert into bo.pond_daily_config(pond_id, date, day_feed_weight, each_spin_feed, feed_type, deviation) 
            select pond_id,CURRENT_DATE,day_feed_weight AS "dayFeedWeight", each_spin_feed AS "eachSpinFeed", feed_type AS "feedType", deviation from bo.pond_daily_config where pond_id='${pondId}' order by date desc limit 1
            ON CONFLICT on CONSTRAINT pond_daily_config_pond_id_date do nothing;

            ${sql}
            `;

        reslut = await pool.query(createAndSelectQuery, []);
        return (reslut[0] || {}).rows || [];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getFeederDeviceIdUnderNodeHierarchyFromDB = async (nodeType, nodeId) => {
    const session = driver.session()
    try {
        let query = '';
        switch (nodeType) {
            case "FeederLocation":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation{id:"${nodeId}"})-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation{id:"${nodeId}"})-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Pond":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond{id:"${nodeId}"})-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond{id:"${nodeId}"})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Farm":
                query = `
                MATCH(frm:Farm{id:"${nodeId}"})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm{id:"${nodeId}"})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Sector":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(s:Sector{id:"${nodeId}"})-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(s:Sector{id:"${nodeId}"})-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Zone":
                query = `
                MATCH (frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone{id:"${nodeId}"})-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            default:
                return [];
                break;
        }


        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
};

export const getFeederDeviceIdsUnderNodeHierarchyFromDB = async (nodeType, nodeIds) => {
    const session = driver.session()
    try {
        const ids = Array.isArray(nodeIds) ? nodeIds.filter(Boolean) : (nodeIds ? [nodeIds] : []);
        if (ids.length === 0) {
            return [];
        }

        let query = '';
        switch (nodeType) {
            case "FeederLocation":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE fl.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE fl.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Pond":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE p.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE p.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Farm":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE frm.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE frm.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Sector":
                query = `
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE s.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:null,zoneName:null,farmId:frm.id,farmName:frm.name} AS details
                UNION
                MATCH(frm:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE s.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            case "Zone":
                query = `
                MATCH (frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
                WHERE z.id IN $nodeIds
                RETURN {deviceId:f.deviceId,pondId:p.id,pondName:p.name,locationId:fl.id,locationName:fl.name,zoneId:z.id,zoneName:z.name,farmId:frm.id,farmName:frm.name} AS details
                `
                break;
            default:
                return [];
        }

        let reslut = await session.run(query, { nodeIds: ids });
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
};

export const getFeedDispensedByPondFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
        with feed as (
            select day_feed_weight,
                   feed_dispensed_today,
                   feeder_location_id,
                   row_number() over (PARTITION BY pond_id,feeder_location_id,slotid ORDER BY epoch desc) as row_number
            from iot.feeder where pond_id='${pondId}' and epoch_date::date>='${startDate}' and epoch_date::date<='${endDate}'
        ) select  day_feed_weight AS "dayFeedWeight",
                   feed_dispensed_today AS "feedDispensedToday",
                   feeder_location_id AS "feederLocationId" from feed where row_number=1;
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}
export const updateFeederToDB = async (feederLocation, eachSpinFeed, feedInterval, tillWhatTime, rotationsPerDose, sendByApp, change, otherParams) => {
    const session = driver.session()
    try {
        let query = `MATCH(fdl:FeederLocation{id:"${feederLocation}"})
        set fdl.eachSpinFeed=${eachSpinFeed},fdl.feedInterval=${feedInterval},fdl.tillWhatTime=${tillWhatTime},fdl.rotationsPerDose=${rotationsPerDose},fdl.sendByApp=${sendByApp},fdl.change=${change},fdl.otherParams='${otherParams}'
        WITH fdl
        MATCH(fdl)-[:HAS]->(f:Feeder) RETURN collect(f.deviceId) as feeders
      `;
        const reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const createFeederLocationAndFeederToDB = async (pondId, zoneId, deviceName, deviceId, location, locationId, feederId) => {
    const session = driver.session();
    try {
        let query;
        if (zoneId) {
            query = `
            MATCH (z:Zone {id: $zoneId})<-[:POND_CONTAINS]-(p:Pond {id: $pondId})
            CREATE (fl:FeederLocation {id: $locationId, name: $deviceName, location: $location, createdAt: datetime()})
            CREATE (f:Feeder {id: $feederId, deviceId: $deviceId, createdAt: datetime()})
            CREATE (fl)-[:HAS]->(f)
            CREATE (z)-[:ZONE_CONTAINS]->(fl)
            RETURN fl.id AS locationId, fl.name AS deviceName, fl.location AS location, f.deviceId AS deviceId, f.id AS feederId, z.id AS zoneId, p.id AS pondId, id(fl) AS neoId
            `;
        } else {
            zoneId = nanoid();
            query = `
            MATCH (p:Pond {id: $pondId})
            CREATE (z:Zone {id: $zoneId, name: "Zone 1", createdAt: datetime()})
            CREATE (fl:FeederLocation {id: $locationId, name: $deviceName, location: $location, createdAt: datetime()})
            CREATE (f:Feeder {id: $feederId, name: $deviceName, deviceId: $deviceId, createdAt: datetime()})
            CREATE (fl)-[:HAS]->(f)
            CREATE (z)-[:ZONE_CONTAINS]->(fl)
            CREATE (p)-[:POND_CONTAINS]->(z)
            RETURN fl.id AS locationId, fl.name AS deviceName, fl.location AS location, f.deviceId AS deviceId, f.id AS feederId, z.id AS zoneId, p.id AS pondId, id(fl) AS neoId
            `;
        }
        const result = await session.run(query, { pondId, zoneId, deviceName, deviceId, location, locationId, feederId });
        if (result.records.length === 0) return null;
        const r = result.records[0];
        const [lat, lng] = location.split(',').map(s => parseFloat(s.trim()));
        const boundaries = JSON.stringify({ deviceName, devicePosition: [lat, lng], id: r.get('neoId').toString() });
        await session.run(
            `MATCH (fl:FeederLocation {id: $locationId}) SET fl.boundaries = $boundaries`,
            { locationId, boundaries }
        );
        return {
            locationId: r.get('locationId'),
            feederId: r.get('feederId'),
            deviceName: r.get('deviceName'),
            location: r.get('location'),
            boundaries,
            deviceId: r.get('deviceId'),
            zoneId: r.get('zoneId'),
            pondId: r.get('pondId')
        };
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const updateFeederLocationsByIdsToDB = async (feeders) => {
    const session = driver.session();
    try {
        const query = `
        UNWIND $feeders AS feeder
        MATCH (fdl:FeederLocation {id: feeder.locationId})
        SET fdl.location = feeder.location
        RETURN fdl.id AS locationId, fdl.location AS location
        `;
        const result = await session.run(query, { feeders });
        return result.records.map(r => ({ locationId: r.get('locationId'), location: r.get('location') }));
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const createFeederReadingsAggToDB = async (readings) => {
    try {

        const values = readings.map(r => `(
            '${r.tenantId}', '${r.farmId}', '${r.pondId}', 
            '${r.pondName}',
            '${r.feedType}',
            ${r.dispensedFeed},
            ${r.dispensedFeed},
            '${r.date}',    
            '${FEEDER_MODE.MANUAL}'
        )`).join(',');

        const sql = `
            INSERT INTO iot.feeder_readings_agg (
                tenant_id, farm_id, pond_id, pond_name,
                feed_type, total_feed, dispensed_feed,
                date,
                mode
            ) VALUES ${values}
            on conflict on constraint unique_tenant_id_feeder_location_id_date_slot_id_date_mode do update
            set total_feed = EXCLUDED.total_feed,
            dispensed_feed = EXCLUDED.dispensed_feed,
            mode = EXCLUDED.mode,
            updated_at = current_timestamp
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const createManualFeederReadingsAggToDB = async (readings) => {
    try {

        const values = readings.map(r => `(
            '${r.tenantId}', '${r.farmId}', '${r.pondId}', 
            '${r.pondName}',
            '${r.feedType}',
            ${r.dispensedFeed},
            ${r.dispensedFeed},
            '${r.date}',  
            '${FEEDER_MODE.MANUAL}'
        )`).join(',');

        const sql = `
            INSERT INTO iot.feeder_readings_timewise_agg (
                tenant_id, farm_id, pond_id, pond_name,
                feed_type, dispensed_feed, total_feed,
                date,
                mode
            ) VALUES ${values}
            ON CONFLICT ON CONSTRAINT unique_time_window 
            DO UPDATE SET 
                feed_type = EXCLUDED.feed_type,
                total_feed = EXCLUDED.dispensed_feed,
                dispensed_feed = EXCLUDED.dispensed_feed,
                updated_at = CURRENT_TIMESTAMP;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const upsertManualFeedToTimewiseAggSync = async (readings) => {
    try {
        if (!Array.isArray(readings) || readings.length === 0) {
            throw new Error('readings must be a non-empty array');
        }

        const uniquePondDates = [...new Set(readings.map(r => `${r.pondId}|${r.date}`))];
        
        const promises = uniquePondDates.map(async (pondDate) => {
            const [pondId, date] = pondDate.split('|');
            
            // Aggregate data for this pond and date by feedType
            const aggregatedData = readings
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
                    acc[key].totalDispensedFeed += item.dispensedFeed || 0;
                    acc[key].totalFeed += item.dispensedFeed || 0;
                    acc[key].minEpoch = Math.min(acc[key].minEpoch, item.epoch || 0);
                    acc[key].maxEpoch = Math.max(acc[key].maxEpoch, item.epoch || 0);
                    return acc;
                }, {});
            
            // Insert/update for each tenant-feedType combination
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
                    'manual', // mode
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
        return results.reduce((sum, r) => sum + r, 0);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createTruckFeedReadingsAggToDB = async (tenantId, farmId, pondId, pondName, feedType, dispensedFeed, date) => {
    try {

        const values = `(
            '${tenantId}', '${farmId}', '${pondId}', 
            '${pondName}',
            '${feedType}',
            ${dispensedFeed},
            ${dispensedFeed},
            '${date}',  
            '${FEEDER_MODE.TRUCK_FEED}'
        )`;

        const sql = `
            INSERT INTO iot.feeder_readings_timewise_agg (
                tenant_id, farm_id, pond_id, pond_name,
                feed_type, dispensed_feed, total_feed,
                date,
                mode
            ) VALUES ${values}
            ON CONFLICT ON CONSTRAINT unique_time_window 
            DO UPDATE SET 
                feed_type = EXCLUDED.feed_type,
                total_feed = EXCLUDED.dispensed_feed,
                dispensed_feed = EXCLUDED.dispensed_feed,
                updated_at = CURRENT_TIMESTAMP;
        `;
        await pool.query(sql, []);
        return true;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createAdjustedFeedToDB = async (tenantId, farmId, pondId, pondName, feedType, dispensedFeed, date) => {
    try {
        const sql = `
            INSERT INTO iot.feeder_readings_agg (
                tenant_id, farm_id, pond_id, pond_name,
                feed_type, total_feed, dispensed_feed,
                date,
                mode
            ) VALUES ('${tenantId}', '${farmId}', '${pondId}', '${pondName}', '${feedType}', 0, ${dispensedFeed}, '${date}', '${FEEDER_MODE.ADJUSTED_FEED}')
            on conflict on constraint unique_tenant_id_feeder_location_id_date_slot_id_date_mode DO UPDATE
            SET
            dispensed_feed = iot.feeder_readings_agg.dispensed_feed + EXCLUDED.dispensed_feed,
            updated_at = current_timestamp
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeederReadingsAggToDB = async (tenantId, id) => {
    try {
        const sql = `
          delete from iot.feeder_readings_agg where id='${id}' and tenant_id='${tenantId}';   
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateFeederReadingsAggToDB = async (id, tenantId, dispensedFeed) => {
    try {

        const sql = `
          update iot.feeder_readings_agg set dispensed_feed=${dispensedFeed},updated_at=current_timestamp where id=${id} and tenant_id='${tenantId}' RETURNING *;   
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const updateFeederModeToDB = async (modeupdates) => {
    try {
        const modeValues = modeupdates.map(m => `(
            '${m.feederId}',
            '${m.date}',
            '${m.mode}'
        )`).join(',');
        const sql = `
            UPDATE bo.feeder_mode fm
            SET mode = source.mode, updated_at = CURRENT_TIMESTAMP
            FROM (VALUES ${modeValues}) AS source (feederId, date, mode)
            WHERE fm.feeder_location_id = source.feederId AND fm.date = source.date::date;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getFeederReadingsAggFromDB = async (filters) => {
    try {
        let whereClause = '';
        if (filters.pondId) {
            whereClause = `WHERE pond_id = '${filters.pondId}'`;
        } else if (filters.farmId) {
            whereClause = `WHERE farm_id = '${filters.farmId}'`;
        }

        const sql = `
            SELECT

                first(tenant_id,1) AS "tenantId",
                first(farm_id,1) AS "farmId",
                pond_id AS "pondId",
                first(pond_name,1) AS "pondName",
                sum(dispensed_feed) AS "dispensedFeed",
                sum(total_feed) AS "totalFeed",
                cast(date as varchar) as date,
                ARRAY_AGG(DISTINCT jsonb_build_object(
                    'mode', mode,
                    'modeStartTime', mode_start_time,
                    'modeEndTime', mode_end_time,
                    'zoneId', zone_id,
                    'totalFeed', total_feed,
                    'feedType', feed_type,
                    'feederLocationId',feeder_location_id,
                    'scheduleStartTime',schedule_start_time,
                    'scheduleEndTime',schedule_end_time,
                    'dispensedFeed',dispensed_feed
                )) AS "modes"
            FROM iot.feeder_readings_agg
            ${whereClause} AND date >= '${filters.startDate}' AND date <= '${filters.endDate}'
            GROUP BY pond_id,date
            ORDER BY date DESC;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeByZoneFromDB = async (zoneId, date) => {
    try {
        const sql = `
            SELECT DISTINCT ON (zone_id) mode FROM bo.feeder_mode WHERE zone_id = $1 AND date = $2 ORDER BY zone_id, created_at DESC;
        `;
        const result = await pool.query(sql, [zoneId, date]);
        return result.rows[0]?.mode || "";
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeFromDB = async (feederLocationId, date) => {
    try {
        const sql = `
            select mode from bo.feeder_mode where feeder_location_id='${feederLocationId}' and date='${date}';
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeV2FromDB = async (feederLocationId, date) => {
    try {
        const sql = `
            SELECT frm.mode, ft.calibration
            FROM live_feed.feeder_running_mode frm
            LEFT JOIN live_feed.routine_template_daily rtd ON rtd.id = frm.routine_template_daily_id
            LEFT JOIN live_feed.feed_type ft ON ft.id = rtd.feed_type_id
            WHERE frm.feeder_location_id = $1 AND frm.date = $2
        `;
        const result = await pool.query(sql, [feederLocationId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTodayDispensedFeedFromDB = async (feederLocationId, date) => {
    try {
        const sql = `
            select today_dispensed_feed AS "dispensedSpinFeed" from iot.feeder_readings_lr where feeder_location_id='${feederLocationId}' and epoch_date::date='${date}';
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeDetailsFromDB = async (tenantId, farmId, startDate, endDate) => {
    try {
        const sql = `
         select cast(fm.date as varchar) as "date",
       fm.mode,
       fm.zone_id AS "zoneId",
       fm.pond_id AS "pondId",
       first(cftsp.pond_name,fm.date) AS "pondName",
       first(cftsp.farm_id,fm.date) AS "farmId",
        ARRAY_AGG(DISTINCT jsonb_build_object(
                    'scheduleId', cftsp.id,
                    'totalFeed',cftsp.total_feed,
                    'feederId',cftsp.feeder_id,
                    'feedRate', cftsp.feed_rate,
                    'feedInterval', cftsp.feed_interval,
                    'esf', cftsp.esf
                )) AS "feeders"

        from bo.feeder_mode fm
                INNER JOIN bo.schedule_checktray_feed cftsp on fm.pond_id = cftsp.pond_id AND fm.date=cftsp.date
        where mode = 'checktray'
        AND fm.date >= '${startDate}'
        AND fm.date <= '${endDate}'
        and fm.tenant_id = '${tenantId}'
        AND cftsp.farm_id = '${farmId}'
        and cftsp.tenant_id = '${tenantId}'
        and cftsp.is_active = true
        GROUP by  fm.date, fm.mode, fm.zone_id,fm.pond_id

        union all

     select cast(fm.date as varchar) as "date",
       fm.mode,
       fm.zone_id AS "zoneId",
       fm.pond_id AS "pondId",
       first(shf.pond_name,fm.date) AS "pondName",
       first(shf.farm_id,fm.date) AS "farmId",
       ARRAY_AGG(DISTINCT jsonb_build_object(
                    'scheduleId', shf.id,
                    'feederId',shf.feeder_id,
                    'esf',    shf.esf,
                    'totalFeed',shf.total_feed,
                    'feedInterval', shf.feed_interval,
                    'feed_rate', shf.feed_rate
                )) AS "feeders"
        from bo.feeder_mode fm
                INNER JOIN bo.schedule_hydrophone_feed shf on fm.pond_id = shf.pond_id AND fm.date=shf.date
        where mode = 'hydrophone'
         AND fm.date >= '${startDate}'
        AND fm.date <= '${endDate}'
        and fm.tenant_id = '${tenantId}'
        AND shf.farm_id = '${farmId}'
        and shf.tenant_id = '${tenantId}'
        and shf.is_active = true
        GROUP by fm.date, fm.mode, fm.zone_id,fm.pond_id

        union all

        select  cast(fm.date as varchar) as "date",
       fm.mode AS  mode,
       fm.zone_id AS "zoneId",
       fm.pond_id AS "pondId",
       first(sftsp.pond_name,fm.date) AS "pondName",
       first(sftsp.farm_id,fm.date) AS "farmId",

        ARRAY_AGG( jsonb_build_object(
                    'scheduleId', sftsp.id,
                    'slotId', sftsf.id,
                    'feederId',fm.feeder_location_id,
                    'esf',    sftsp.esf,
                    'totalFeed',sftsf.total_feed
                )) AS "feeders"
        from bo.feeder_mode fm
                INNER JOIN bo.schedule_feed_template_slot_pond sftsp on fm.pond_id = sftsp.pond_id AND fm.date=sftsp.date 
                INNER JOIN bo.schedule_feed_template_slot_feeder sftsf on sftsf.schedule_feed_template_slot_pond_id = sftsp.id and sftsf.feeder_id = fm.feeder_location_id 
        where fm.mode = 'schedule'
         AND fm.date >= '${startDate}'
        AND fm.date <= '${endDate}'

        and fm.tenant_id = '${tenantId}'
        AND sftsp.farm_id = '${farmId}'
        and sftsp.tenant_id = '${tenantId}'
        and sftsp.is_active = true
        GROUP by fm.date, fm.mode, fm.zone_id, fm.pond_id;
        
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getFeederZoneDetailsFromDB = async (tenantId, farmId, startDate, endDate) => {
    try {
        const sql = `
         select TO_CHAR(date::date, 'YYYY-MM-DD') as "date",pond_id AS "pondId",'' AS "zoneId",
                'checktray' as mode,
                ARRAY_AGG(distinct jsonb_build_object(
                        'feedInterval', feed_interval,
                        'feedRate', feed_rate,
                        'esf', esf,
                        'feederId',feeder_id
                )) as config
            from bo.schedule_checktray_feed
            where tenant_id='${tenantId}' and date >= '${startDate}' and date <= '${endDate}'
            and farm_id = '${farmId}'
            group by date,pond_id

            UNION ALL

            select TO_CHAR(sftsp.date::date, 'YYYY-MM-DD') as "date",pond_id AS "pondId",coalesce(zone_id,'') AS "zoneId",
                            'schedule' as mode,
                            ARRAY_AGG(jsonb_build_object(
                                    'totalFeed', sftspf.total_feed,
                                    'esf', sftspf.esf,
                                    'feederId',sftspf.feeder_id
                            )) as config
            from bo.schedule_feed_template_slot_pond sftsp
                    INNER JOIN bo.schedule_feed_template_slot_feeder sftspf
                                ON sftspf.schedule_feed_template_slot_pond_id = sftsp.id
            where sftsp.date >= '${startDate}' and sftsp.date <= '${endDate}'
            and sftsp.tenant_id = '${tenantId}'
            and sftsp.farm_id = '${farmId}'
            group by zone_id,sftsp.date,pond_id

            UNION ALL

            select TO_CHAR(date::date, 'YYYY-MM-DD') as "date",pond_id AS "pondId",coalesce(zone_id,'') AS "zoneId",
                'hydrophone' as mode,
                ARRAY_AGG(distinct jsonb_build_object(
                        'feedInterval', feed_interval,
                        'feedRate', feed_rate,
                        'esf', esf,
                        'feederId',feeder_id
                )) as config
            from bo.schedule_Hydrophone_feed
            where date  >= '${startDate}' and date <= '${endDate}'
            and tenant_id = '${tenantId}'
            and farm_id = '${farmId}'
            group by zone_id,date,pond_id
            ;
        
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederLatestReadingsFromDB = async () => {
    try {
        const sql = `
            SELECT 
                device_id AS "deviceId",
                rssi,
                epoch,
                epoch_date AS "epochDate",
                feeder_location_id AS "feederLocationId",
                pond_id AS "pondId",
                hydrophone_location_id AS "hydrophoneLocationId",
                hydrophone_device_id AS "hydrophoneDeviceId",
                frame_type AS "frameType",
                seq_no AS "seqNo",
                lat,
                lng,
                offset_time AS "offsetTime",
                operation_mode AS "operationMode",
                each_spin_feed AS "eachSpinFeed",
                rotations_per_dose AS "rotationsPerDose",
                feed_interval AS "feedInterval",
                till_what_time AS "tillWhatTime",
                feeder_status AS "feederStatus",
                feed_dispensed AS "feedDispensed",
                grams_per_rotation AS "gramsPerRotation",
                fdc_fault AS "fdcFault",
                systemfault AS "systemFault",
                dispense_rate AS "dispenseRate",
                today_dispensed_feed AS "todayDispensedFeed",
                controlled_by AS "controlledBy",
                fds_state AS "fdsState",
                pond_slot_id AS "pondSlotId",
                feeder_slot_id AS "feederSlotId",
                schedule_id AS "scheduleId",
                total_feed AS "totalFeed",
                start_time AS "startTime",
                end_time AS "endTime",
                dispensed_spin_feed AS "dispensedSpinFeed",
                created_at AS "createdAt"
            FROM iot.feeder_readings_lr
            ;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// The exact iot.feeder_readings packet (raw frame, camelCase to match the original NATS payload
// field names) that produced an alarm -- matched on (feeder_location_id, epoch_date), the same
// pair an iom.monitoring_alarms row for sensor_type='feeder' is stamped with
// (sensor_location_id, alarm_occurred_at) when the alarm is raised off a live frame. Returns null
// when no packet matches (e.g. OFFLINE alarms, whose alarm_occurred_at comes from
// iot.feeder_sessions rather than a specific frame).
export const getFeederReadingByLocationAndEpochDateFromDB = async (feederLocationId, epochDate) => {
    try {
        const sql = `
            SELECT
                zone_id AS "zoneId", device_id AS "deviceId", rssi, epoch, epoch_date AS "epochDate",
                feeder_location_id AS "feederLocationId", pond_id AS "pondId",
                hydrophone_location_id AS "hydrophoneLocationId", hydrophone_device_id AS "hydrophoneDeviceId",
                frame_type AS "frameType", seq_no AS "seqNo", lat, lng, offset_time AS "offsetTime",
                operation_mode AS "operationMode", each_spin_feed AS "eachSpinFeed", rotations_per_dose AS "rotationsPerDose",
                feed_interval AS "feedInterval", till_what_time AS "tillWhatTime", feeder_status AS "feederStatus",
                feed_dispensed AS "feedDispensed", grams_per_rotation AS "gramsPerRotation", dispense_rate AS "dispenseRate",
                today_dispensed_feed AS "todayDispensedFeed", fdc_fault AS "fdcFault", systemfault AS "systemFault",
                controlled_by AS "controlledBy", fds_state AS "fdsState", pond_slot_id AS "pondSlotId",
                feeder_slot_id AS "feederSlotId", schedule_id AS "scheduleId", total_feed AS "totalFeed",
                start_time AS "startTime", end_time AS "endTime", dispensed_spin_feed AS "dispensedSpinFeed",
                with_feed_current AS "withFeedCurrent", without_feed_current AS "withoutFeedCurrent",
                slot_dispensed_feed AS "slotDispensedFeed", frame_info AS "frameInfo", fdc_fw_version AS "fdcFwVersion",
                wifi_ssid AS "wifiSsid", wifi_cred_mode AS "wifiCredMode", router_mac AS "routerMac",
                default_bssid AS "defaultBSSID", is_fw_updated AS "isFwUpdated", fw_version AS "fwVersion",
                device_type AS "deviceType", motor_type AS "motorType", time_source AS "timeSource",
                tz, tz_hour AS "tzHour", tz_min AS "tzMin", time_in_min AS "timeInMin", day,
                last_reset_day AS "lastResetday", farm_id AS "farmId", satellite_count AS "satelliteCount",
                is_reboot AS "isReboot", get_cfg_rsn AS "getCfgRsn", batt_volt AS "battVolt", min_volt AS "minVolt",
                live_curr AS "liveCurr", spinner_motor_rpm AS "spinnerMotorRpm",
                desired_auger_rotations AS "desiredAugerRotations", actual_auger_rotations AS "actualAugerRotations",
                auger_on_time AS "augerOnTime", max_cycle_time AS "maxCycleTime", backup_feed AS "backupFeed",
                max_feed_limit AS "maxFeedLimit", battery_state AS "batteryState", config_ver AS "configVer",
                routine_ver AS "routineVer", feed_start_time AS "feedStartTime", feed_stop_time AS "feedStopTime",
                max_day_feed AS "maxDayFeed", is_slot_act AS "isSlotAct", is_sch_act AS "isSchAct",
                feed_rate AS "feedRate", fdc_stop_reason AS "fdcStopReason", fdc_com_flt_cnt AS "fdcComFltCnt",
                fdc_com_flt_rsn AS "fdcComFltRsn", config_status AS "configStatus", routine_status AS "routineStatus",
                fdc_rst_trig_rsn AS "FdcRstTrigRsn", fdc_restart_reason AS "fdcRestartReason",
                fds_flt_rst_cnt AS "fdsFltRstCnt", spnr_flt AS "spnrFlt", agr_flt AS "agrFlt",
                fault_codes AS "faultCodes", is_history AS "isHistory",
                tdf_rst_time AS "tdfRstTime", total_cycle_cnt AS "totalCycleCnt", cycles_failed AS "cyclesFailed",
                cycle_status AS "cycleStatus", empty_cycles AS "emptyCycles", cycle_fail_reason AS "cycleFailReason",
                continue_feed AS "continueFeed", today_expected_feed AS "todayExpectedFeed", mismatches,
                ap_switch_rsn AS "apSwitchRsn", prev_ap_switch_rsn AS "prevApSwitchRsn", prev_ap_bssid AS "prevApBssid",
                free_heap AS "freeHeap", min_heap AS "minHeap", max_block AS "maxBlock", pref_sw_st AS "prefSwSt", free_ram AS "freeRam",
                created_at AS "createdAt"
            FROM iot.feeder_readings
            WHERE feeder_location_id = $1 AND epoch_date = $2::TIMESTAMPTZ
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const result = await pool.query(sql, [feederLocationId, epochDate]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederDetailsByLocationId = async (locationId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(fl:FeederLocation{id:"${locationId}"})<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          return {
                pondId:p.id,pondName:p.name,feederLocationId:fl.id,feederLocationName:fl.name,farmId:frm.id,farmName:frm.name
          }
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

export const getFeederDetailsByLocationIds = async (locationIds) => {
    const session = driver.session()
    try {
        if (!locationIds || locationIds.length === 0) {
            return [];
        }
        let query = `
          MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[]-()<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          where fl.id in [${locationIds.map(x => `\"${x}\"`).join(',')}]
          return {
                pondId:p.id,pondName:p.name,feederLocationId:fl.id,feederLocationName:fl.name,farmId:frm.id,farmName:frm.name
          }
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

export const getFeederDetailsByDeviceIds = async (deviceIds) => {
    const session = driver.session()
    try {
        if (!deviceIds || deviceIds.length === 0) {
            return [];
        }
        let query = `
          MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[]-()<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          where f.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]
          return {
                deviceId:f.deviceId, pondId:p.id,pondName:p.name,feederLocationId:fl.id,feederLocationName:fl.name,farmId:frm.id,farmName:frm.name
          }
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

export const createHopperFeedToDB = async (data) => {
    try {
        const sql = `
            INSERT INTO bo.hopper_feed (
                tenant_id,
                feeder_location_id, feeder_name, pond_id, pond_name, farm_id,  
                date, bags, img_url, epoch, created_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW()
            ) RETURNING *;
        `;
        const result = await pool.query(sql, [
            data.tenantId,
            data.feederLocationId,
            data.feederName,
            data.pondId,
            data.pondName,
            data.farmId,
            data.date,
            data.bags,
            data.imgUrl,
            data.epoch
        ]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHopperFeedFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
            SELECT id,feeder_location_id as "feederLocationId",feeder_name as "feederName",pond_id as "pondId",pond_name as "pondName",farm_id as "farmId",cast(date as varchar) as "date",bags,created_at,img_url as "imgUrl",epoch
            FROM bo.hopper_feed
            WHERE pond_id = $1
            AND date BETWEEN $2 AND $3
            ORDER BY date DESC;
        `;
        const result = await pool.query(sql, [pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDailyTotalFeedFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
            SELECT cast(date as varchar) as "date",SUM(dispensed_feed) AS totalDispensedFeed,sum(total_feed) AS totalFeed FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = $1
            AND date BETWEEN $2 AND $3
            group by date   
            ORDER BY date DESC;
        `;
        const result = await pool.query(sql, [pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTotalFeedFromDB = async (pondId, farmId, startDate, endDate) => {
    try {
        let sql = `
            SELECT coalesce(SUM(dispensed_feed),0) AS totalDispensedFeed FROM iot.feeder_readings_agg
            WHERE pond_id = '${pondId}'
            AND date BETWEEN '${startDate}' AND '${endDate}';
        `;
        if (farmId) {
            sql = `
                SELECT coalesce(SUM(dispensed_feed),0) AS totalDispensedFeed FROM iot.feeder_readings_agg
                WHERE farm_id = '${farmId}'
                AND date BETWEEN '${startDate}' AND '${endDate}';
            `;
        }

        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTotalCumulativeFeedFromTimewiseAgg = async (pondId, farmId, startDate, endDate) => {
    try {
        let sql = `
            SELECT coalesce(SUM(dispensed_feed),0) AS "totalDispensedFeed" FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = '${pondId}'
            AND date BETWEEN '${startDate}' AND '${endDate}';
        `;
        if (farmId) {
            sql = `
                SELECT coalesce(SUM(dispensed_feed),0) AS "totalDispensedFeed" FROM iot.feeder_readings_timewise_agg_sync
                WHERE farm_id = '${farmId}'
                AND date BETWEEN '${startDate}' AND '${endDate}';
            `;
        }

        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateAdjustedFeedToDB = async (pondId, date, adjustedFeed) => {
    try {
        const sql = `
            UPDATE iot.pond_daily_feed 
            SET adjusted_feed = ${adjustedFeed}, 
                is_feed_adjusted = TRUE, 
                updated_at = CURRENT_TIMESTAMP 
            WHERE pond_id = '${pondId}' AND date = '${date}' 
            RETURNING *;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeWiseAggregationFromDB = async (farmId, pondId, startDate, endDate) => {
    try {
        let whereClause = '';

        // Priority: farmId first, then pondId
        if (farmId) {
            whereClause = `WHERE fta.farm_id = '${farmId}'`;
        } else if (pondId) {
            whereClause = `WHERE fta.pond_id = '${pondId}'`;
        } else {
            throw new Error('Either farmId or pondId is required');
        }

        const sql = `
            WITH slot_totals AS (
                SELECT 
                    pond_id,
                    date,
                    mode,
                    slot_id,
                    feeder_location_id,
                    MAX(total_feed) as slot_total_feed
                FROM iot.feeder_readings_timewise_agg_sync fta
                ${whereClause}
                AND fta.date >= '${startDate}' 
                AND fta.date <= '${endDate}'
                AND fta.mode IN ('checktray', 'hydrophone', 'schedule', 'truckFeed')
                AND fta.slot_id IS NOT NULL
                GROUP BY pond_id, date, mode, slot_id, feeder_location_id
            ),
            manual_totals AS (
                SELECT 
                    pond_id,
                    date,
                    mode,
                    feeder_location_id,
                    SUM(total_feed) as manual_total_feed
                FROM iot.feeder_readings_timewise_agg_sync fta
                ${whereClause}
                AND fta.date >= '${startDate}' 
                AND fta.date <= '${endDate}'
                AND fta.mode = 'manual'
                GROUP BY pond_id, date, mode, feeder_location_id
            )
            SELECT 
                first(fta.tenant_id, 1) AS "tenantId",
                fta.farm_id AS "farmId",
                fta.pond_id AS "pondId",
                first(fta.pond_name, 1) AS "pondName",
                cast(fta.date as varchar) as "date",
                fta.mode,
                fta.zone_id AS "zoneId",
                fta.feed_type AS "feedType",
                CASE 
                    WHEN fta.mode = 'manual' THEN COALESCE(mt.manual_total_feed, fta.total_feed)
                    ELSE COALESCE(st.slot_total_feed, fta.total_feed)
                END AS "totalFeed",
                fta.mode_start_time AS "modeStartTime",
                fta.mode_end_time AS "modeEndTime",
                fta.dispensed_feed AS "dispensedFeed",
                fta.schedule_start_time AS "scheduleStartTime",
                fta.schedule_end_time AS "scheduleEndTime",
                fta.feeder_location_id AS "feederLocationId"
            FROM iot.feeder_readings_timewise_agg_sync fta
            LEFT JOIN slot_totals st ON fta.pond_id = st.pond_id 
                AND fta.date = st.date 
                AND fta.mode = st.mode
                AND fta.feeder_location_id = st.feeder_location_id
                AND fta.slot_id = st.slot_id
            LEFT JOIN manual_totals mt ON fta.pond_id = mt.pond_id 
                AND fta.date = mt.date 
                AND fta.mode = mt.mode
                AND fta.feeder_location_id = mt.feeder_location_id
            ${whereClause}
            AND fta.date >= '${startDate}' 
            AND fta.date <= '${endDate}'
            GROUP BY fta.farm_id, fta.pond_id, fta.date, fta.mode, fta.zone_id, fta.feed_type, fta.mode_start_time, fta.mode_end_time, fta.dispensed_feed, fta.schedule_start_time, fta.schedule_end_time, fta.feeder_location_id, st.slot_total_feed, mt.manual_total_feed, fta.total_feed
            ORDER BY fta.date DESC, fta.pond_id, fta.feeder_location_id,
                CASE fta.mode 
                    WHEN 'schedule' THEN 1
                    WHEN 'hydrophone' THEN 2
                    WHEN 'checktray' THEN 3
                    WHEN 'manual' THEN 4
                    WHEN 'truckFeed' THEN 5
                    ELSE 6
                END;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTotalFeedDispensedByModeFromDB = async (farmId = "", pondId = "", startDate, endDate) => {
    try {
        if (!farmId && !pondId) {
            throw new Error('Either farmId or pondId is required');
        }

        // Use parameterized queries to prevent SQL injection and enable query plan caching
        // Optimized to use single table scan instead of multiple CTEs
        const sql = `
            WITH aggregated_data AS (
                SELECT 
                    pond_id,
                    pond_name,
                    date,
                    mode,
                    slot_id,
                    SUM(dispensed_feed) as total_dispensed,
                    MAX(total_feed) as max_total_feed
                FROM iot.feeder_readings_timewise_agg_sync
                WHERE (
                    CASE 
                        WHEN $1::text != '' THEN pond_id = $1::text
                        ELSE farm_id = $2::text
                    END
                )
                AND date >= $3::date
                AND date <= $4::date
                AND mode IN ('checktray', 'hydrophone', 'schedule', 'manual', 'truckFeed')
                GROUP BY pond_id, pond_name, date, mode, slot_id
            )
            SELECT 
                pond_id AS "pondId",
                first(pond_name, 1) AS "pondName",
                cast(date as varchar) as "date",
                mode,
                SUM(total_dispensed) AS "totalDispensedFeed",
                CASE 
                    WHEN mode = 'manual' THEN SUM(max_total_feed)
                    ELSE SUM(CASE WHEN slot_id IS NOT NULL THEN max_total_feed ELSE 0 END)
                END AS "totalFeedByMode"
            FROM aggregated_data
            GROUP BY pond_id, date, mode
            ORDER BY date DESC, pond_id,
                CASE mode 
                    WHEN 'schedule' THEN 1
                    WHEN 'hydrophone' THEN 2
                    WHEN 'checktray' THEN 3
                    WHEN 'manual' THEN 4
                    WHEN 'truckFeed' THEN 5
                    ELSE 6
                END;
        `;
        
        const params = [pondId, farmId, startDate, endDate];
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Dedicated to getTotalFeedDispensedByMode (api/feeder-sensor.js) only — do not
// repoint other callers at this one. Raw slot-level rows (not collapsed to
// mode level) for the date range, in the same shape as getDispensedFeedBySlotFromDB
// so the two can be merged and aggregated to pond+date+mode totals in JS.
export const getFeederReadingsAggSyncByDateRangeFromDB = async (farmId = "", pondId = "", startDate, endDate) => {
    try {
        if (!farmId && !pondId) {
            throw new Error('Either farmId or pondId is required');
        }

        const sql = `
            SELECT
                pond_id AS "pondId",
                pond_name AS "pondName",
                cast(date as varchar) AS "date",
                mode,
                slot_id AS "slotId",
                SUM(dispensed_feed) AS "totalDispensed",
                MAX(total_feed) AS "maxTotalFeed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE (
                CASE
                    WHEN $1::text != '' THEN pond_id = $1::text
                    ELSE farm_id = $2::text
                END
            )
            AND date >= $3::date
            AND date <= $4::date
            AND mode IN ('checktray', 'hydrophone', 'schedule', 'manual', 'truckFeed')
            GROUP BY pond_id, pond_name, date, mode, slot_id;
        `;

        const params = [pondId, farmId, startDate, endDate];
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const migrateManualModeToTimewiseAgg = async () => {
    try {
        const sql = `
            INSERT INTO iot.feeder_readings_timewise_agg (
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
                mode_start_time,
                mode_end_time,
                zone_id,
                schedule_start_time,
                schedule_end_time,
                created_at
            )
            SELECT 
                fra.tenant_id,
                fra.farm_id,
                fra.pond_id,
                fra.pond_name,
                fra.feeder_location_id,
                fra.feed_type,
                fra.dispensed_feed,
                fra.total_feed,
                fra.date,
                NULL as slot_id,
                fra.mode,
                fra.created_at as mode_start_time,
                fra.updated_at as mode_end_time,
                fra.zone_id,
                NULL as schedule_start_time,
                NULL as schedule_end_time,
                CURRENT_TIMESTAMP as created_at
            FROM iot.feeder_readings_agg fra
            WHERE fra.mode = 'manual'
            AND NOT EXISTS (
                SELECT 1 
                FROM iot.feeder_readings_timewise_agg fta 
                WHERE fta.tenant_id = fra.tenant_id 
                AND fta.pond_id = fra.pond_id 
                AND fta.feeder_location_id = fra.feeder_location_id 
                AND fta.date = fra.date 
                AND fta.mode = fra.mode
                AND fta.mode_start_time = fra.created_at
            );
        `;
        const result = await pool.query(sql, []);
        return result.rowCount; // Returns number of rows inserted
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getManualFeedByFarmIdFromDB = async (farmId, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                tenant_id AS "tenantId",
                farm_id AS "farmId",
                pond_id AS "pondId",
                pond_name AS "pondName",
                mode,
                feed_type AS "feedType",
                dispensed_feed AS "dispensedFeed",
                cast(date as varchar) as "date"
            FROM iot.feeder_readings_timewise_agg_sync frta 
            WHERE farm_id = $1
            AND date >= $2::date
            AND date <= $3::date
            AND mode = 'manual'
            ORDER BY date DESC, pond_id
        `;
        const result = await pool.query(sql, [farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getPondWithZonesAndFeedersFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Farm {id: $farmId})
                  -[:FARM_CONTAINS]->(:Sector)
                  -[:SECTOR_CONTAINS]->(p:Pond)
                  -[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fd:FeederLocation)
            WITH p, z,
                collect(DISTINCT {id: fd.id, name: fd.name}) AS feederLocations
            WITH p,
                collect({
                zoneId: z.id,
                zoneName: z.name,
                feederLocations: feederLocations
                }) AS zones
            RETURN {
            pondId: p.id,
            pondName: p.name,
            zones: zones
            }
            ORDER BY p.name;
        `;

        const result = await session.run(query, { farmId });
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getPondWithZonesAndFeedersFromDBByZone = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Farm {id: $farmId})
                  -[:FARM_CONTAINS]->(:Sector)
                  -[:SECTOR_CONTAINS]->(p:Pond)
                  -[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fd:FeederLocation)
            WITH p, z,
                collect(DISTINCT {id: fd.id, isPrimary: fd.feederRole = 'primary'}) AS feederLocations
            WITH p,
                collect({
                zoneId: z.id,
                zoneName: z.name,
                feederLocations: feederLocations
                }) AS zones
            RETURN {
            pondId: p.id,
            pondName: p.name,
            zones: zones
            }
            ORDER BY p.name;
        `;

        const result = await session.run(query, { farmId });
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getModewiseFeedByZonesAndPondsFromDB = async (farmId, startDate, endDate) => {
    try {
        const sql = `
            SELECT 
                frta.pond_id AS "pondId",
                frta.pond_name AS "pondName",
                frta.mode,
                frta.feeder_location_id AS "feederLocationId",
                cast(frta.date as varchar) as "date",
                frta.mode_start_time AS "modeStartTime",
                frta.mode_end_time AS "modeEndTime",
                SUM(frta.dispensed_feed) AS "dispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync frta
            WHERE frta.farm_id = $1
            AND frta.date >= $2 
            AND frta.date <= $3
            GROUP BY frta.feeder_location_id, frta.date, frta.mode, frta.mode_start_time, frta.mode_end_time, frta.pond_id, frta.pond_name
            ORDER BY frta.pond_id, frta.date, frta.feeder_location_id,
                CASE frta.mode 
                    WHEN 'schedule' THEN 1
                    WHEN 'hydrophone' THEN 2
                    WHEN 'checktray' THEN 3
                    WHEN 'manual' THEN 4
                    WHEN 'truckFeed' THEN 5
                    ELSE 6
                END;
        `;
        const result = await pool.query(sql, [farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getModewiseFeedByZonesAndPondsFromDBV2 = async (farmId, startDate, endDate) => {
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
            WHERE frta.farm_id = $1
            AND frta.date >= $2
            AND frta.date <= $3
            GROUP BY frta.feeder_location_id, frta.date, frta.mode, drfs.routine_slot_id, frta.mode_start_time, frta.mode_end_time, frta.pond_id, frta.pond_name
            ORDER BY frta.pond_id, frta.date, frta.feeder_location_id,
                CASE frta.mode
                    WHEN 'schedule' THEN 1
                    WHEN 'hydrophone' THEN 2
                    WHEN 'checktray' THEN 3
                    WHEN 'manual' THEN 4
                    WHEN 'truckFeed' THEN 5
                    ELSE 6
                END;
        `;
        const result = await pool.query(sql, [farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Dedicated to getModewiseFeedByZonesAndPonds (api/feeder-sensor.js) only — do not
// repoint other callers at this one (getModewiseFeedByZonesAndPondsFromDBV2 is
// shared by other handlers and is left untouched). Same source/JOIN as that
// function, but grouped by the real per-feeder slot id (frta.slot_id, i.e.
// live_feed.daily_routine_feeder_slots.id) instead of its routine_slot_id label,
// and without the modeStartTime/modeEndTime columns this handler doesn't use —
// so a slotId here lines up with getDispensedFeedByFeederSlotFromDB's slotId for
// the current-day live/sync merge.
// A feeder can get re-assigned to a new live_feed.routine_template_daily mid-day
// (mode switch, routine edit) without the old one being removed, so a feeder+date
// can have slots from more than one generation. The dispensed feed from every
// generation still counts (it was physically dispensed), but the *target*
// (drfs.total_feed) must only come from the feeder's LATEST routine_template_daily
// that day -- otherwise summing total_feed across generations overstates the target.
export const getModewiseFeedByZonesAndPondsSyncByDateRangeFromDB = async (farmId, startDate, endDate) => {
    try {
        const sql = `
            WITH latest_feeder_rtd AS (
                SELECT DISTINCT ON (drfs.feeder_location_id, drfs.date)
                    drfs.feeder_location_id,
                    drfs.date,
                    rtd.id AS rtd_id
                FROM live_feed.daily_routine_feeder_slots drfs
                JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
                JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
                WHERE drfs.farm_id = $1
                AND drfs.date >= $2
                AND drfs.date <= $3
                ORDER BY drfs.feeder_location_id, drfs.date, rtd.updated_at DESC, rtd.id DESC
            )
            SELECT
                frta.pond_id AS "pondId",
                frta.pond_name AS "pondName",
                cast(frta.date as varchar) as "date",
                frta.mode,
                frta.feeder_location_id AS "feederLocationId",
                frta.slot_id AS "slotId",
                SUM(frta.dispensed_feed) AS "totalDispensed",
                MAX(CASE WHEN lfr.rtd_id IS NOT NULL THEN drfs.total_feed END) AS "maxTotalFeed"
            FROM iot.feeder_readings_timewise_agg_sync frta
            LEFT JOIN live_feed.daily_routine_feeder_slots drfs
                ON drfs.id = frta.slot_id
            LEFT JOIN live_feed.daily_routine_slots drs
                ON drs.id = drfs.routine_slot_id
            LEFT JOIN latest_feeder_rtd lfr
                ON lfr.feeder_location_id = frta.feeder_location_id
                AND lfr.date = frta.date
                AND lfr.rtd_id = drs.routine_template_daily_id
            WHERE frta.farm_id = $1
            AND frta.date >= $2
            AND frta.date <= $3
            GROUP BY frta.pond_id, frta.pond_name, frta.date, frta.mode, frta.feeder_location_id, frta.slot_id;
        `;
        const result = await pool.query(sql, [farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Live counterpart to getModewiseFeedByZonesAndPondsSyncByDateRangeFromDB, for a
// single date. Same session-break/first-spin method as
// getDispensedFeedWithSessionsByDateFromDB, grouped by feeder_location_id + slot_id
// (drfs.id) + mode, so rows line up with that function's slotId for the current-day
// live/sync merge in getModewiseFeedByZonesAndPonds. Same latest-routine_template_daily
// gating on total_feed as that function, for the same reason (a feeder can get
// re-assigned to a new routine mid-day without the old one being removed).
export const getDispensedFeedByFeederSlotFromDB = async (farmId, date) => {
    try {
        const sql = `
            WITH latest_feeder_rtd AS (
                SELECT DISTINCT ON (drfs.feeder_location_id)
                    drfs.feeder_location_id,
                    rtd.id AS rtd_id
                FROM live_feed.daily_routine_feeder_slots drfs
                JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
                JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
                WHERE drfs.farm_id = $1
                AND drfs.date = $2::date
                ORDER BY drfs.feeder_location_id, rtd.updated_at DESC, rtd.id DESC
            ),
            feeder_base AS (
                SELECT
                    drfs.id AS slot_id,
                    drfs.pond_id,
                    drfs.pond_name,
                    CASE WHEN lfr.rtd_id = drs.routine_template_daily_id THEN drfs.total_feed END AS total_feed,
                    fr.feeder_location_id,
                    fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                    rtd.mode
                FROM live_feed.daily_routine_feeder_slots drfs
                JOIN live_feed.daily_routine_slots drs
                    ON drfs.routine_slot_id = drs.id
                JOIN live_feed.routine_template_daily rtd
                    ON drs.routine_template_daily_id = rtd.id
                LEFT JOIN latest_feeder_rtd lfr
                    ON lfr.feeder_location_id = drfs.feeder_location_id
                JOIN iot.feeder_readings fr
                    ON fr.feeder_slot_id = drfs.id
                    AND fr.operation_mode = rtd.mode
                    AND fr.frame_info IN (4, 5)
                    AND fr.pond_id = drfs.pond_id
                WHERE drfs.farm_id = $1
                    AND drfs.date = $2::date
                    AND fr.epoch_date >= $2::date - interval '2 days'
                    AND fr.epoch_date <= $2::date + interval '2 days'
            ),
            ordered AS (
                SELECT * FROM feeder_base ORDER BY feeder_location_id, epoch_date
            ),
            feeder_with_breaks AS (
                SELECT fb.*,
                    CASE
                        WHEN LAG(mode) OVER (
                                PARTITION BY fb.feeder_location_id, fb.slot_id
                                ORDER BY fb.epoch_date
                            ) IS NULL THEN 0
                        WHEN LAG(mode) OVER (
                                PARTITION BY fb.feeder_location_id, fb.slot_id
                                ORDER BY fb.epoch_date
                            ) IS DISTINCT FROM fb.mode
                        THEN 1 ELSE 0
                    END AS session_break
                FROM ordered fb
            ),
            feeder_sessions AS (
                SELECT fwb.*,
                    SUM(session_break) OVER (
                        PARTITION BY fwb.feeder_location_id, fwb.slot_id
                        ORDER BY fwb.epoch_date
                    ) AS session_num
                FROM feeder_with_breaks fwb
            ),
            with_first_spin AS (
                SELECT fs.*,
                    FIRST_VALUE(dispensed_spin_feed) OVER (
                        PARTITION BY feeder_location_id, session_num, slot_id
                        ORDER BY epoch_date
                    ) AS first_spin_feed
                FROM feeder_sessions fs
            ),
            session_level AS (
                SELECT
                    slot_id, pond_id, pond_name, feeder_location_id, mode, total_feed, session_num,
                    COALESCE(MAX(today_dispensed_feed), 0) -
                    CASE
                        WHEN MIN(today_dispensed_feed) = 0 THEN 0
                        ELSE MIN(today_dispensed_feed) - ROUND((MAX(first_spin_feed) / 1000)::numeric, 2)
                    END AS dispensed_feed
                FROM with_first_spin
                GROUP BY slot_id, pond_id, pond_name, feeder_location_id, mode, total_feed, session_num
            )
            SELECT
                pond_id AS "pondId",
                first(pond_name, 1) AS "pondName",
                $2::text AS "date",
                mode,
                feeder_location_id AS "feederLocationId",
                slot_id AS "slotId",
                ROUND(SUM(dispensed_feed)::numeric, 2) AS "totalDispensed",
                MAX(total_feed) AS "maxTotalFeed"
            FROM session_level
            GROUP BY pond_id, feeder_location_id, slot_id, mode;
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAquaBotFeedDataFromDB = async (tz, startDate, endDate, pondIds = []) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        
        // Return early if no pondIds provided
        if (!pondIds || pondIds.length === 0) {
            return [];
        }

        // Quick existence check by pond_id only (uses composite index, avoids expensive TimescaleDB chunk planning)
        const pondCheckPlaceholders = pondIds.map((_, index) => `$${index + 1}`).join(', ');
        const existsCheck = await pool.query(
            `SELECT 1 FROM iot.aqua_bot WHERE pond_id IN (${pondCheckPlaceholders}) LIMIT 1`,
            [...pondIds]
        );
        if (existsCheck.rows.length === 0) {
            return [];
        }

        const pondIdPlaceholders = pondIds.map((_, index) => `$${index + 3}`).join(', ');

        const sql = `
            with trips_with_duplicate_d as (
                select
                    pond_id as "pondId",
                    TO_CHAR(date(epoch_date ${tz}), 'YYYY-MM-DD') as "date",
                    weight_to_disburse as "weightToDisburse",
                    current_weight as "currentWeight",
                    row_number() over (
                        partition by trip_id
                        order by trip_time desc
                    ) as row_number
                from iot.aqua_bot
                where pond_id IN (${pondIdPlaceholders})
                  and frame_type = 'D'
                  and epoch_date >= ($1::date)::timestamp
                  and epoch_date < (($2::date) + interval '1 day')::timestamp
                  and trip_id != 0
            )
            select
                "date",
                "pondId",
                'aquabot' as mode,
                sum("weightToDisburse") as "totalFeedByMode",
                sum("currentWeight") as "totalDispensedFeed"
            from trips_with_duplicate_d
            where row_number = 1
            group by "date", "pondId"
            order by "date", "pondId";
        `;
        const result = await pool.query(sql, [startDate, endDate, ...pondIds]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getPondMapByFarmIdFromNeo4j = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (frm:Farm {id: "${farmId}"})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WITH collect([p.id, coalesce(p.name,'')]) AS pairs
            RETURN apoc.map.fromPairs(pairs) AS ponds;
        `;

        const result = await session.run(query, {});
        return result.records[0]?.get('ponds') || {};
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};


export const createFeederActivityLogToDB = async (jsonObjArray) => {
    try {
        let sql = `
            INSERT INTO bo.feeder_activity_log(location_id, location_name, pond_id, pond_name, "user", status, operated_level, epoch, created_at)
            select x.location_id, x.location_name, x.pond_id, x.pond_name, x.user, x.status, x.operated_level, x.epoch, x.created_at
            from jsonb_to_recordset('${JSON.stringify(jsonObjArray)}') as x(
                location_id varchar,
                location_name varchar,
                pond_id varchar,
                pond_name varchar,
                "user" varchar,
                status boolean,
                operated_level varchar,
                epoch bigint,
                created_at timestamptz
            )
        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const getFeederActivityLogFromDB = async (tz, pondId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sql = `
            SELECT id,location_id as "locationId",location_name as "locationName",pond_id as "pondId",pond_name as "pondName","user",status,operated_level as "operatedLevel",epoch,created_at
            FROM bo.feeder_activity_log
            WHERE pond_id = '${pondId}'
            AND date(created_at ${tz})>='${startDate}' and  date(created_at ${tz})<='${endDate}'
            ORDER BY created_at DESC;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        console.log(error);
        throw error;
    }
};


export const getSchduleModesByDateFromDB = async (pondId, date) => {
    try {
        const sql = `
            (select 'checktray' as mode from bo.schedule_checktray_feed where pond_id='${pondId}' and date='${date}' limit 1)
        UNION ALL
            (select 'hydrophone' as mode from bo.schedule_hydrophone_feed where pond_id='${pondId}' and date='${date}' limit 1)
        UNION ALL
            (select 'schedule' as mode from bo.schedule_feed_template_slot_pond where pond_id='${pondId}' and date='${date}' limit 1);
            `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        console.log(error);
        throw error;
    }
}


export const getFeedMetricsFromDB = async (farmId, date) => {
    try {
        const sql = `
            -- Ponds active
            select count(*) as "totalPonds" from  pond where farm_id='${farmId}' and is_crop_active=true;

            -- CT not uploaded
            SELECT
                p.pond_id,
                p.pond_name,
                p.sector_id,
                p.sector_name
            FROM pond p
            WHERE p.farm_id = '${farmId}' and p.is_crop_active = true
            AND NOT EXISTS (
                SELECT 1
                FROM bo.checktray_observation co
                WHERE co.pond_id = p.pond_id
                    AND co.farm_id = p.farm_id
                    AND (co.created_at AT TIME ZONE COALESCE(NULLIF(p.timezone, ''), 'UTC'))::date = '${date}'
            );



            -- CT feedback not given
            WITH observations AS (
                SELECT DISTINCT
                    co.farm_id,
                    co.pond_id
                FROM bo.checktray_observation co
                JOIN pond p
                    ON p.pond_id = co.pond_id
                WHERE co.farm_id = '${farmId}'
                AND (co.created_at AT TIME ZONE COALESCE(NULLIF(p.timezone, ''), 'UTC'))::date = '${date}'
                AND co.is_observation_done = false
                AND NOT EXISTS (
                    SELECT 1
                    FROM bo.checktray_observation co2
                    WHERE co2.farm_id = co.farm_id
                        AND co2.pond_id = co.pond_id
                        AND (co2.created_at AT TIME ZONE COALESCE(NULLIF(p.timezone, ''), 'UTC'))::date = '${date}'
                        AND co2.is_observation_done = true
                )
            )
            SELECT DISTINCT
                p.pond_id,
                p.pond_name,
                p.sector_id,
                p.sector_name
            FROM observations o
            JOIN pond p
                ON p.pond_id = o.pond_id;


            -- CT Feed Rate Not Given
            WITH observations AS (
                SELECT DISTINCT
                    co.farm_id,
                    co.pond_id
                FROM bo.checktray_observation co
                JOIN pond p
                    ON p.pond_id = co.pond_id
                WHERE co.farm_id = '${farmId}'
                AND (co.created_at AT TIME ZONE COALESCE(NULLIF(p.timezone, ''), 'UTC'))::date = '${date}'
                AND (co.feed_rate_changed IS NULL OR co.feed_rate_changed = '')
                AND NOT EXISTS (
                    SELECT 1
                    FROM bo.checktray_observation co2
                    WHERE co2.farm_id = co.farm_id
                        AND co2.pond_id = co.pond_id
                        AND (co2.created_at AT TIME ZONE COALESCE(NULLIF(p.timezone, ''), 'UTC'))::date = '${date}'
                        AND (co2.feed_rate_changed IS NOT NULL AND co2.feed_rate_changed != '')
                )
            )
            SELECT DISTINCT
                p.pond_id,
                p.pond_name,
                p.sector_id,
                p.sector_name
            FROM observations o
            JOIN pond p 
                ON p.pond_id = o.pond_id;

            -- CT feedback deviation
            select 0 as "ctFeedbackDeviation";

            -- Feed Drop
            with filtered_feeder_readings_agg AS (
            select pond_id, sum(dispensed_feed) AS total_feed,date from iot.feeder_readings_timewise_agg_sync fra
                where date>='${date}'::date - interval '3 days' and date<='${date}'::date and farm_id='${farmId}'
                group by pond_id,date
            ),
            with_prev_ata AS ( select
                pond_id,
                date,
                total_feed,
                coalesce(LAG(total_feed) OVER (PARTITION BY pond_id ORDER BY date),0) AS previous_day_total_feed
                from filtered_feeder_readings_agg as ffra
                )
            select p.pond_id AS "pondId",p.pond_name AS "pondName",p.sector_id AS "sectorId",p.sector_name AS "sectorName",cast(date as varchar) as date,total_feed,previous_day_total_feed from with_prev_ata  wpa
            INNER JOIN pond AS p ON p.pond_id=wpa.pond_id
            where date=current_date- interval'1 day' and previous_day_total_feed > 0 and ((total_feed-previous_day_total_feed)/previous_day_total_feed)*100< -5;



            -- Yesterday feed
            with filtered_feeder_readings_agg AS (
            select pond_id, sum(dispensed_feed) AS total_feed,date from iot.feeder_readings_timewise_agg_sync fra
                where date='${date}'::date - interval '1 days' and farm_id='${farmId}'
                group by pond_id,date
            )
            select  p.pond_id AS "pondId",p.pond_name AS "pondName",p.sector_id AS "sectorId",p.sector_name AS "sectorName",cast(date as varchar) as date,ffra.total_feed from  filtered_feeder_readings_agg ffra
            INNER JOIN pond p on p.pond_id=ffra.pond_id;
            `;
        return await pool.query(sql, []);
    } catch (error) {
        console.log(error);
        throw error;
    }
}

// Active ponds + farm name/timezone come from Neo4j (the source of truth for
// crop status), not the Postgres `pond` table — that table's is_crop_active
// and timezone columns can be stale/blank (see the "" timezone crash this
// replaced). OPTIONAL MATCH keeps a row for every requested farm even when it
// has zero active ponds, so farmName/timezone still resolve for it.
export const getActivePondsForFarmsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        OPTIONAL MATCH (f)-[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone, coalesce(f.resetTime, 0) AS resetTime,
               p.id AS pondId, p.name AS pondName, s.id AS sectorId, s.name AS sectorName
        `;
        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// Neo4j Integer results (anything that came through as a non-JS-safe int)
// expose .toNumber(); plain numbers pass through as-is.
const toNum = (v) => (v && typeof v === 'object' && typeof v.toNumber === 'function') ? v.toNumber() : (v || 0);

// "Yesterday" and "the day before" as feeding-day date labels (YYYY-MM-DD),
// not calendar-day-minus-1: a farm's day runs from `resetTime` minutes-past-
// local-midnight to the same minute the next day (see utils.js
// getDaysSinceEpoch), so for a farm whose day resets at 08:00 local, 07:00
// local on the 18th is still "the 17th". getDaysSinceEpoch already applies
// that resetTime adjustment to "now" in the farm's timezone; converting the
// resulting day-count back to a date is pure calendar arithmetic (no further
// timezone handling needed since a day-count is timezone-agnostic).
const feedingDayLabel = (daysSinceEpoch) => new Date(daysSinceEpoch * 86400000).toISOString().slice(0, 10);

// Multi-statement simple-protocol query (see getFeedMetricsFromDB) can't take
// bind parameters, so the active-pond list/date are inlined as escaped
// literals rather than passed as $1/$2 — same trust model as the existing
// single-farm version above. The active-pond set (with its name/sector/farm/
// timezone/resetTime) is fetched once from Neo4j and inlined as a VALUES
// list, so these Postgres statements never touch the `pond` table at all.
export const getFeedMetricsForFarmsFromDB = async (farmIds, date) => {
    try {
        const safeDate = String(date).replace(/'/g, "''");
        const escStr = (val) => `'${String(val ?? '').replace(/'/g, "''")}'`;

        const pondRecords = await getActivePondsForFarmsFromDB(farmIds);

        const farmMeta = new Map(farmIds.map(id => [id, { farmName: null, totalPonds: 0, timezone: 'UTC', resetTime: 0 }]));
        const activePonds = [];

        pondRecords.forEach(record => {
            const farmId = record.get('farmId');
            const farmName = record.get('farmName');
            const rawTimezone = record.get('timezone');
            const timezone = (typeof rawTimezone === 'string' && rawTimezone.trim() !== '') ? rawTimezone : 'UTC';
            const resetTime = toNum(record.get('resetTime'));

            farmMeta.set(farmId, {
                farmName,
                timezone,
                resetTime,
                totalPonds: (farmMeta.get(farmId)?.totalPonds) || 0
            });

            const pondId = record.get('pondId');
            if (!pondId) return; // farm has no active ponds

            activePonds.push({
                pondId,
                pondName: record.get('pondName'),
                sectorId: record.get('sectorId'),
                sectorName: record.get('sectorName'),
                farmId,
                timezone
            });
            farmMeta.get(farmId).totalPonds++;
        });

        // Per-farm "today" / "yesterday" feeding-day labels, computed from
        // each farm's own timezone + resetTime as of right now — independent
        // of the `date` query param, which only scopes the CT (checktray)
        // metrics below.
        farmMeta.forEach((meta) => {
            const todayDays = getDaysSinceEpoch(meta.timezone, meta.resetTime);
            meta.todayDate = feedingDayLabel(todayDays);
            meta.yesterdayDate = feedingDayLabel(todayDays - 1);
        });

        const emptyResult = { rows: [] };
        if (activePonds.length === 0) {
            return {
                farmMeta,
                ctNotUploaded: emptyResult,
                ctFeedBackNotGiven: emptyResult,
                ctFeedRateNotGiven: emptyResult,
                feedDrop: emptyResult,
                yesterdayFeed: emptyResult
            };
        }

        const activePondsValues = activePonds.map(p => {
            const meta = farmMeta.get(p.farmId);
            return `(${escStr(p.pondId)}, ${escStr(p.pondName)}, ${escStr(p.sectorId)}, ${escStr(p.sectorName)}, ${escStr(p.farmId)}, ${escStr(p.timezone)}, ${escStr(meta.yesterdayDate)}::date, ${escStr(meta.todayDate)}::date)`;
        }).join(',\n                ');

        const activePondsCte = `active_ponds AS (
                SELECT * FROM (VALUES
                ${activePondsValues}
                ) AS v(pond_id, pond_name, sector_id, sector_name, farm_id, timezone, yesterday_date, today_date)
            )`;

        const sql = `
            -- CT not uploaded
            WITH ${activePondsCte}
            SELECT
                ap.farm_id AS "farmId",
                ap.pond_id,
                ap.pond_name,
                ap.sector_id,
                ap.sector_name
            FROM active_ponds ap
            WHERE NOT EXISTS (
                SELECT 1
                FROM bo.checktray_observation co
                WHERE co.pond_id = ap.pond_id
                    AND co.farm_id = ap.farm_id
                    AND (co.created_at AT TIME ZONE ap.timezone)::date = '${safeDate}'
            );

            -- CT feedback not given
            WITH ${activePondsCte},
            observations AS (
                SELECT DISTINCT
                    co.farm_id,
                    co.pond_id
                FROM bo.checktray_observation co
                JOIN active_ponds ap
                    ON ap.pond_id = co.pond_id
                WHERE (co.created_at AT TIME ZONE ap.timezone)::date = '${safeDate}'
                AND co.is_observation_done = false
                AND NOT EXISTS (
                    SELECT 1
                    FROM bo.checktray_observation co2
                    WHERE co2.farm_id = co.farm_id
                        AND co2.pond_id = co.pond_id
                        AND (co2.created_at AT TIME ZONE ap.timezone)::date = '${safeDate}'
                        AND co2.is_observation_done = true
                )
            )
            SELECT DISTINCT
                ap.farm_id AS "farmId",
                ap.pond_id,
                ap.pond_name,
                ap.sector_id,
                ap.sector_name
            FROM observations o
            JOIN active_ponds ap
                ON ap.pond_id = o.pond_id;


            -- CT Feed Rate Not Given
            WITH ${activePondsCte},
            observations AS (
                SELECT DISTINCT
                    co.farm_id,
                    co.pond_id
                FROM bo.checktray_observation co
                JOIN active_ponds ap
                    ON ap.pond_id = co.pond_id
                WHERE (co.created_at AT TIME ZONE ap.timezone)::date = '${safeDate}'
                AND (co.feed_rate_changed IS NULL OR co.feed_rate_changed = '')
                AND NOT EXISTS (
                    SELECT 1
                    FROM bo.checktray_observation co2
                    WHERE co2.farm_id = co.farm_id
                        AND co2.pond_id = co.pond_id
                        AND (co2.created_at AT TIME ZONE ap.timezone)::date = '${safeDate}'
                        AND (co2.feed_rate_changed IS NOT NULL AND co2.feed_rate_changed != '')
                )
            )
            SELECT DISTINCT
                ap.farm_id AS "farmId",
                ap.pond_id,
                ap.pond_name,
                ap.sector_id,
                ap.sector_name
            FROM observations o
            JOIN active_ponds ap
                ON ap.pond_id = o.pond_id;

            -- Feed Drop: per-farm current (feeding-so-far) day vs. yesterday,
            -- both feeding-day labels (resetTime/timezone-aware, computed in
            -- JS above), not Postgres's server-local current_date.
            WITH ${activePondsCte},
            filtered_feeder_readings_agg AS (
                SELECT
                    ap.farm_id, ap.pond_id, ap.today_date,
                    sum(CASE WHEN fra.date = ap.today_date THEN fra.dispensed_feed ELSE 0 END) AS total_feed,
                    sum(CASE WHEN fra.date = ap.yesterday_date THEN fra.dispensed_feed ELSE 0 END) AS previous_day_total_feed
                FROM iot.feeder_readings_timewise_agg_sync fra
                JOIN active_ponds ap ON ap.pond_id = fra.pond_id
                WHERE fra.date = ap.today_date OR fra.date = ap.yesterday_date
                GROUP BY ap.farm_id, ap.pond_id, ap.today_date
            )
            SELECT ap.farm_id AS "farmId", ap.pond_id AS "pondId", ap.pond_name AS "pondName", ap.sector_id AS "sectorId", ap.sector_name AS "sectorName",
                   cast(ffra.today_date as varchar) as date, ffra.total_feed, ffra.previous_day_total_feed
            FROM filtered_feeder_readings_agg ffra
            JOIN active_ponds ap ON ap.pond_id = ffra.pond_id
            WHERE ffra.previous_day_total_feed > 0
              AND ((ffra.total_feed - ffra.previous_day_total_feed) / ffra.previous_day_total_feed) * 100 < -5;



            -- Yesterday feed: per-farm feeding-day label from JS above.
            WITH ${activePondsCte},
            filtered_feeder_readings_agg AS (
                SELECT ap.farm_id, ap.pond_id, ap.yesterday_date, sum(fra.dispensed_feed) AS total_feed
                FROM iot.feeder_readings_timewise_agg_sync fra
                JOIN active_ponds ap ON ap.pond_id = fra.pond_id
                WHERE fra.date = ap.yesterday_date
                GROUP BY ap.farm_id, ap.pond_id, ap.yesterday_date
            )
            SELECT ap.farm_id AS "farmId", ap.pond_id AS "pondId", ap.pond_name AS "pondName", ap.sector_id AS "sectorId", ap.sector_name AS "sectorName",
                   cast(ffra.yesterday_date as varchar) as date, ffra.total_feed
            FROM filtered_feeder_readings_agg ffra
            JOIN active_ponds ap ON ap.pond_id = ffra.pond_id;
            `;

        const result = await pool.query(sql, []);
        const [ctNotUploaded, ctFeedBackNotGiven, ctFeedRateNotGiven, feedDrop, yesterdayFeed] = result;

        return { farmMeta, ctNotUploaded, ctFeedBackNotGiven, ctFeedRateNotGiven, feedDrop, yesterdayFeed };
    } catch (error) {
        console.log(error);
        throw error;
    }
}


export const getChecktrayMetricsByFarmFromDB = async (timezone,farmId, date) => {
    try {
        const sql = `
                ${timezone? 'set timezone to \'${timezone}\';':''}
                select count(distinct pond_id) as "totalPonds" from pond where farm_id='${farmId}' and is_crop_active=true;
                with checktray_pond as (
                    select distinct pond_id from bo.check_try_images where farm_id='${farmId}' and epoch_date>='${date}'::date  and epoch_date<'${date}'::date + interval '1 days'
                )
                select sector_id AS "sectorId",sector_name AS "sectorName",count(p.pond_id) as "totalPonds",SUM(CASE WHEN cp.pond_id IS NULL THEN 0 ELSE 1 END) as "checkTrayTotalPonds" from pond p  LEFT JOIN checktray_pond as cp ON cp.pond_id=p.pond_id
                where p.is_Crop_Active=true
                group by sector_id,sector_name;
                ;
            `;
        return await pool.query(sql, []);
    } catch (error) {
        console.log(error);
        throw error;
    }
}

export const getFarmPondsWithZonesAndFeedersFromDB = async (farmId, sensorType = SENSOR_TYPE.FEEDER) => {
    const session = driver.session();
    try {
        const isFeedmon = sensorType === SENSOR_TYPE.FEEDMON;

        const query = isFeedmon ? `
            MATCH (frm:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
            WITH
                p,
                z,
                collect(
                    DISTINCT CASE
                        WHEN hpl IS NOT NULL THEN {
                            name: hpl.name,
                            deviceId: hp.deviceId,
                            locationId: hpl.id,
                            status: coalesce(hpl.status, 'Active')
                        }
                    END
                ) AS feedmons,
                max(CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) AS isActiveFlag
            WITH
                p,
                isActiveFlag,
                collect(
                    DISTINCT CASE
                        WHEN z IS NOT NULL THEN {
                            zoneId: z.id,
                            zoneName: z.name,
                            feedmon: head([fm IN feedmons WHERE fm IS NOT NULL])
                        }
                    END
                ) AS zones
            WITH
                collect(
                    DISTINCT {
                        pondId: p.id,
                        pondName: p.name,
                        isActive: (isActiveFlag = 1),
                        zones: [z IN zones WHERE z IS NOT NULL]
                    }
                ) AS ponds,
                sum(CASE WHEN isActiveFlag = 1 THEN 1 ELSE 0 END) AS activePonds,
                sum(CASE WHEN isActiveFlag = 0 THEN 1 ELSE 0 END) AS inactivePonds
            RETURN {
                activePonds: activePonds,
                inactivePonds: inactivePonds,
                ponds: ponds
            } AS result
        ` : `
            MATCH (frm:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(f:Feeder)
            WITH
                p,
                z,
                collect(
                    DISTINCT CASE
                        WHEN fl IS NOT NULL THEN {
                            feederLocationId: fl.id,
                            name: fl.name,
                            deviceId: f.deviceId,
                            status: coalesce(fl.status, 'Active')
                        }
                    END
                ) AS feeders,
                max(CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) AS isActiveFlag
            WITH
                p,
                isActiveFlag,
                collect(
                    DISTINCT CASE
                        WHEN z IS NOT NULL THEN {
                            zoneId: z.id,
                            zoneName: z.name,
                            feeders: [f IN feeders WHERE f IS NOT NULL]
                        }
                    END
                ) AS zones
            WITH
                collect(
                    DISTINCT {
                        pondId: p.id,
                        pondName: p.name,
                        isActive: (isActiveFlag = 1),
                        zones: [z IN zones WHERE z IS NOT NULL]
                    }
                ) AS ponds,
                sum(CASE WHEN isActiveFlag = 1 THEN 1 ELSE 0 END) AS activePonds,
                sum(CASE WHEN isActiveFlag = 0 THEN 1 ELSE 0 END) AS inactivePonds
            RETURN {
                activePonds: activePonds,
                inactivePonds: inactivePonds,
                ponds: ponds
            } AS result
        `;

        const result = await session.run(query, { farmId });
        
        if (result.records.length > 0) {
            return result.records[0].get('result');
        }
        
        return {
            activePonds: 0,
            inactivePonds: 0,
            ponds: []
        };
    } catch (error) {
        logger.error(`Error fetching farm ponds with zones and feeders: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getTruckFeedDataFromDB = async (farmId, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                tenant_id AS "tenantId",
                farm_id AS "farmId",
                pond_id AS "pondId",
                pond_name AS "pondName",
                mode,
                SUM(dispensed_feed) AS "dispensedFeed",
                cast(date as varchar) as "date"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE farm_id = $1
            AND date >= $2::date
            AND date <= $3::date
            AND mode = 'truckFeed'
            GROUP BY tenant_id, farm_id, pond_id, pond_name, mode, date
            ORDER BY date DESC, pond_id
        `;
        const result = await pool.query(sql, [farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const upsertTruckFeedDataToDB = async (truckFeedData) => {
    try {
        if (!Array.isArray(truckFeedData) || truckFeedData.length === 0) {
            throw new Error('truckFeedData must be a non-empty array');
        }

        // Aggregate all data by unique constraint fields
        const aggregatedData = truckFeedData.reduce((acc, data) => {
            const key = `${data.tenantId || ''}|${data.farmId}|${data.pondId}|${data.date}|${data.feedType || ''}`;
            if (!acc[key]) {
                acc[key] = {
                    tenantId: data.tenantId || '',
                    farmId: data.farmId,
                    pondId: data.pondId,
                    pondName: data.pondName || '',
                    feedType: data.feedType || '',
                    dispensedFeed: 0,
                    date: data.date
                };
            }
            acc[key].dispensedFeed += data.dispensedFeed || 0;
            return acc;
        }, {});

        const values = Object.values(aggregatedData).map(data => `(
            '${data.tenantId}',
            '${data.farmId}',
            '${data.pondId}',
            '${data.pondName}',
            '${data.feedType}',
            ${data.dispensedFeed},
            ${data.dispensedFeed},
            '${data.date}',
            '${FEEDER_MODE.TRUCK_FEED}'
        )`).join(',');

        const insertSql = `
            INSERT INTO iot.feeder_readings_timewise_agg (
                tenant_id, farm_id, pond_id, pond_name,
                feed_type, dispensed_feed, total_feed,
                date, mode
            ) VALUES ${values}
            ON CONFLICT ON CONSTRAINT unique_time_window
            DO UPDATE SET
                dispensed_feed = EXCLUDED.dispensed_feed,
                total_feed = EXCLUDED.total_feed,
                updated_at = CURRENT_TIMESTAMP;
        `;
        await pool.query(insertSql, []);

        return true;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDispensedFeedGrouped = async (farmId, startTime, endTime) => {
    try {
        const sql = `
        WITH feeder_base AS (
            SELECT
                drfs.id AS slot_id,
                drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name,
                fr.feeder_location_id,
                fr.device_id,
                drfs.date, drfs.total_feed, drfs.zone_id,
                drfs.start_time, drfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                rtd.mode
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs
                ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd
                ON drs.routine_template_daily_id = rtd.id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = drfs.id
                AND fr.operation_mode = rtd.mode
                AND fr.frame_info IN (4, 5)
                AND fr.pond_id = drfs.pond_id
                AND fr.epoch_date >= '${startTime}'
                AND fr.epoch_date <= '${endTime}'
            WHERE rtd.farm_id = '${farmId}'
        ),

        -- Order chronologically per feeder
        ordered AS (
            SELECT * 
            FROM feeder_base
            ORDER BY feeder_location_id, epoch_date
        ),

        -- Session break when MODE changes for same feeder
        feeder_with_breaks AS (
            SELECT fb.*,
                CASE 
                    WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id
                            ORDER BY fb.epoch_date
                        ) IS DISTINCT FROM fb.mode
                    THEN 1 ELSE 0
                END AS session_break
            FROM ordered fb
        ),

        -- Session numbers only by feeder_location_id
        feeder_sessions AS (
            SELECT fwb.*,
                SUM(session_break) OVER (
                    PARTITION BY fwb.feeder_location_id
                    ORDER BY fwb.epoch_date
                ) AS session_num
            FROM feeder_with_breaks fwb
        ),
        -- First dispensed_spin_feed per session
        with_first_spin AS (
            SELECT fs.*,
                FIRST_VALUE(dispensed_spin_feed) OVER (
                    PARTITION BY feeder_location_id, session_num 
                    ORDER BY epoch_date
                ) AS first_spin_feed
            FROM feeder_sessions fs
        ),
        -- Aggregated by session
        session_aggregated AS (
            SELECT 
                device_id, pond_id, pond_name, mode,
                COALESCE(MAX(today_dispensed_feed),0) -
                CASE
                    WHEN MIN(today_dispensed_feed)=0 THEN 0
                    ELSE MIN(today_dispensed_feed) - (MAX(first_spin_feed)/1000)
                END AS dispensed_feed
            FROM with_first_spin
            GROUP BY device_id, pond_id, pond_name, mode, feeder_location_id, session_num
        ),
        -- Group by mode and sum dispensed_feed values
        mode_grouped AS (
            SELECT 
                device_id, pond_id, pond_name, mode,
                SUM(dispensed_feed) AS dispensed_feed
            FROM session_aggregated
            GROUP BY device_id, pond_id, pond_name, mode
        )
        -- Final grouped result
        SELECT 
            device_id AS "deviceId",
            pond_name,
            pond_id,
            json_agg(
                json_build_object(
                    'mode', mode,
                    'dispensed_feed', ROUND(dispensed_feed::numeric, 3)
                )
            ) AS feedData
        FROM mode_grouped
        GROUP BY device_id, pond_id, pond_name
        ORDER BY device_id, pond_id;
        `;

        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFarmResetTimeFromDB = async (feederLocationId) => {
    const session = driver.session();
    try {
        const result = await session.run(`MATCH (fl:FeederLocation{id:"${feederLocationId}"})<-[:FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS|ZONE_CONTAINS*1..6]-(f:Farm) RETURN f.resetTime as resetTime LIMIT 1`);
        const resetTime = result.records.length > 0 ? result.records[0].get('resetTime') || 0 : 0;
        return resetTime;
    } finally {
        await session.close();
    }
};

export const getFarmResetTimeFromZoneDB = async (zoneId) => {
    const session = driver.session();
    try {
        const result = await session.run(`MATCH (z:Zone{id:"${zoneId}"})<-[:FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS*1..6]-(f:Farm) RETURN f.resetTime as resetTime LIMIT 1`);
        const resetTime = result.records.length > 0 ? result.records[0].get('resetTime') || 0 : 0;
        return resetTime;
    } finally {
        await session.close();
    }
};

// Resolves farm timezone + resetTime from either a farmId directly, or by
// walking up from a pondId when only a pond is given (e.g. getTotalFeedDispensedByMode).
export const getFarmTimezoneAndResetTimeFromDB = async (farmId, pondId) => {
    const session = driver.session();
    try {
        const query = farmId
            ? `MATCH (f:Farm {id: $farmId}) RETURN coalesce(f.timezone, 'UTC') AS timezone, coalesce(f.resetTime, 0) AS resetTime LIMIT 1`
            : `MATCH (p:Pond {id: $pondId})<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm) RETURN coalesce(f.timezone, 'UTC') AS timezone, coalesce(f.resetTime, 0) AS resetTime LIMIT 1`;
        const result = await session.run(query, { farmId, pondId });
        if (result.records.length === 0) return { timezone: 'UTC', resetTime: 0 };
        const record = result.records[0];
        return {
            timezone: record.get('timezone') || 'UTC',
            resetTime: record.get('resetTime') || 0
        };
    } finally {
        await session.close();
    }
};

// Slot-level dispensed feed computed live: the slot_dispensed_feed of each slot's
// latest packet (any frame_info, no sessions), for a single date. Row shape matches getFeederReadingsAggSyncByDateRangeFromDB
// (pondId/pondName/date/mode/slotId/totalDispensed/maxTotalFeed) so the two can be
// merged in JS to fill in slots iot.feeder_readings_timewise_agg_sync hasn't synced
// yet for the farm's current running (still in-progress) feeding day. maxTotalFeed is
// gated to each feeder's latest live_feed.routine_template_daily for that date (see
// getDispensedFeedByFeederSlotFromDB) so a mid-day routine switch doesn't overstate it.
export const getDispensedFeedBySlotFromDB = async (farmId = "", pondId = "", date) => {
    try {
        const sql = `
            WITH latest_feeder_rtd AS (
                SELECT DISTINCT ON (drfs.feeder_location_id)
                    drfs.feeder_location_id,
                    rtd.id AS rtd_id
                FROM live_feed.daily_routine_feeder_slots drfs
                JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
                JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
                WHERE (
                    CASE
                        WHEN $1::text != '' THEN drfs.pond_id = $1::text
                        ELSE drfs.farm_id = $2::text
                    END
                )
                AND drfs.date = $3::date
                ORDER BY drfs.feeder_location_id, rtd.updated_at DESC, rtd.id DESC
            ),
            -- A slot's dispensed feed is the slot_dispensed_feed of its latest packet,
            -- read straight from that one packet.
            session_level AS (
                SELECT
                    drfs.id AS slot_id,
                    drfs.pond_id,
                    drfs.pond_name,
                    CASE WHEN lfr.rtd_id = drs.routine_template_daily_id THEN drfs.total_feed END AS total_feed,
                    rtd.mode,
                    COALESCE(lp.slot_dispensed_feed, 0) AS dispensed_feed
                FROM live_feed.daily_routine_feeder_slots drfs
                JOIN live_feed.daily_routine_slots drs
                    ON drfs.routine_slot_id = drs.id
                JOIN live_feed.routine_template_daily rtd
                    ON drs.routine_template_daily_id = rtd.id
                LEFT JOIN latest_feeder_rtd lfr
                    ON lfr.feeder_location_id = drfs.feeder_location_id
                CROSS JOIN LATERAL (
                    SELECT fr.slot_dispensed_feed
                    FROM iot.feeder_readings fr
                    WHERE fr.feeder_slot_id = drfs.id
                        AND fr.operation_mode = rtd.mode
                        AND fr.pond_id = drfs.pond_id
                        AND fr.epoch_date >= $3::date - interval '2 days'
                        AND fr.epoch_date <= $3::date + interval '2 days'
                    ORDER BY fr.epoch_date DESC
                    LIMIT 1
                ) lp
                WHERE (
                    CASE
                        WHEN $1::text != '' THEN drfs.pond_id = $1::text
                        ELSE drfs.farm_id = $2::text
                    END
                )
                AND drfs.date = $3::date
            )
            SELECT
                pond_id AS "pondId",
                first(pond_name, 1) AS "pondName",
                $3::text AS "date",
                mode,
                slot_id AS "slotId",
                ROUND(SUM(dispensed_feed)::numeric, 2) AS "totalDispensed",
                MAX(total_feed) AS "maxTotalFeed"
            FROM session_level
            GROUP BY pond_id, slot_id, mode;
        `;
        const result = await pool.query(sql, [pondId, farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModesBasedOnPondIdFromDB = async (pondIds, startDate, endDate) => {
    try {
        const sql = `
            SELECT feeder_location_id AS "feederLocationId", cast(date as varchar) as "date", mode, zone_id AS "zoneId", pond_id AS "pondId"
            FROM bo.feeder_mode
            WHERE pond_id = ANY($1)
            AND date >= $2
            AND date <= $3;
        `;
        const result = await pool.query(sql, [pondIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModesBasedOnPondIdFromLiveFeedDB = async (pondIds, startDate, endDate) => {
    try {
        const sql = `
            SELECT feeder_location_id AS "feederLocationId", cast(date as varchar) as "date", mode, zone_id AS "zoneId", pond_id AS "pondId"
            FROM live_feed.feeder_running_mode
            WHERE pond_id = ANY($1)
            AND date >= $2
            AND date <= $3;
        `;
        const result = await pool.query(sql, [pondIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Every feeder location on a farm (directly under a pond or under one of its zones), with the
// farm's timezone/resetTime so the caller can work out the farm's feed day.
const FARM_FEEDERS_QUERY = `
    MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
    OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl1:FeederLocation)
    OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl2:FeederLocation)
    WITH f, s, p, collect(DISTINCT fl1) + collect(DISTINCT fl2) AS fls
    UNWIND fls AS fl
    RETURN f.name AS farmName, f.timezone AS timezone, coalesce(f.resetTime, 0) AS resetTime,
           s.id AS sectorId, s.name AS sectorName, p.id AS pondId, p.name AS pondName,
           fl.id AS feederLocationId, fl.name AS feederLocationName
`;

const naturalNameCompare = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });

export const getFarmFeedersFromGraph = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(FARM_FEEDERS_QUERY, { farmId });
        if (result.records.length === 0) return null;

        const first = result.records[0];
        const seen = new Set();
        const feeders = [];
        for (const r of result.records) {
            const feederLocationId = r.get('feederLocationId');
            if (!feederLocationId || seen.has(feederLocationId)) continue;
            seen.add(feederLocationId);
            feeders.push({
                sectorId: r.get('sectorId'),
                sectorName: r.get('sectorName'),
                pondId: r.get('pondId'),
                pondName: r.get('pondName') || r.get('pondId'),
                feederLocationId,
                feederLocationName: r.get('feederLocationName') || feederLocationId,
            });
        }
        feeders.sort((a, b) => naturalNameCompare(a.sectorName, b.sectorName)
            || naturalNameCompare(a.pondName, b.pondName)
            || naturalNameCompare(a.feederLocationName, b.feederLocationName));

        return {
            farmId,
            farmName: first.get('farmName'),
            timezone: first.get('timezone') || 'America/Guayaquil',
            resetTime: toNum(first.get('resetTime')) || 0,
            feeders,
        };
    } catch (error) {
        logger.error(`getFarmFeedersFromGraph failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Per-feeder totals for one farm day, D @ resetTime to (D+1) @ resetTime farm-local:
//   slotDispensedFeed   -- S-frame feed summed from iot.feeder_readings_timewise_agg_sync, whose
//                          date is the slot's routine (feed) date. Rows with no feeder (manual /
//                          truck feed) are left out.
//                          The routine date already runs reset-to-reset, so no time filter is needed.
//   hourlyDispensedFeed -- H-frame feed summed from iot.feeder_hourly_mode_feed over the
//                          feed day's hour buckets, every operation_mode.
//   todayDispensedFeed  -- today_dispensed_feed (TDF) on the feeder's last frame in
//                          iot.feeder_readings inside the feed day. TDF resets at resetTime, so
//                          the last frame before the next reset carries the day's total.
//                          fwVersion comes from that same last frame.
//   targetDispensedFeed -- the feeder's planned feed for the routine date, from its latest
//                          feeder_running_mode routine: schedule sums its slots' total_feed,
//                          hydrophone/checktray take the max (each slot carries the day's cap),
//                          same rule as queryMaxFeed in pond-performance.js.
export const getFarmDayFeederDispensedTotalsFromDB = async (farmId, feederLocationIds, timezone, resetTime, date) => {
    try {
        const resetMinutes = Number(resetTime) || 0;
        const slotSql = `
            SELECT
                feeder_location_id                    AS "feederLocationId",
                MAX(pond_id)                          AS "pondId",
                MAX(pond_name)                        AS "pondName",
                ROUND(SUM(dispensed_feed)::numeric, 2)::float8 AS "slotDispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE farm_id = $1
              AND date = $2::date
              AND COALESCE(feeder_location_id, '') <> ''
            GROUP BY feeder_location_id
        `;
        const hourlySql = `
            SELECT
                feeder_location_id                    AS "feederLocationId",
                ROUND(SUM(total_esf)::numeric, 2)::float8 AS "hourlyDispensedFeed"
            FROM iot.feeder_hourly_mode_feed
            WHERE feeder_location_id = ANY($1::varchar[])
              AND bucket >= (($4::date + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
              AND bucket <  ((($4::date + 1) + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
            GROUP BY feeder_location_id
        `;
        const lastFrameSql = `
            SELECT DISTINCT ON (feeder_location_id)
                feeder_location_id                    AS "feederLocationId",
                ROUND(today_dispensed_feed::numeric, 2)::float8 AS "todayDispensedFeed",
                NULLIF(fw_version, 0)                 AS "fwVersion",
                epoch_date                            AS "lastFrameAt"
            FROM iot.feeder_readings
            WHERE feeder_location_id = ANY($1::varchar[])
              AND epoch_date >= (($4::date + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
              AND epoch_date <  ((($4::date + 1) + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
              AND today_dispensed_feed IS NOT NULL
            ORDER BY feeder_location_id, epoch_date DESC
        `;
        const targetSql = `
            WITH running AS (
                SELECT DISTINCT ON (feeder_location_id)
                    feeder_location_id, routine_template_daily_id, mode
                FROM live_feed.feeder_running_mode
                WHERE farm_id = $1 AND date = $2::date AND feeder_location_id IS NOT NULL
                ORDER BY feeder_location_id, updated_at DESC
            )
            SELECT
                r.feeder_location_id                  AS "feederLocationId",
                ROUND((CASE WHEN r.mode = 'schedule' THEN SUM(drfs.total_feed)
                            ELSE MAX(drfs.total_feed) END)::numeric, 2)::float8 AS "targetDispensedFeed"
            FROM running r
            JOIN live_feed.daily_routine_slots drs ON drs.routine_template_daily_id = r.routine_template_daily_id
            JOIN live_feed.daily_routine_feeder_slots drfs
              ON drfs.routine_slot_id = drs.id AND drfs.feeder_location_id = r.feeder_location_id
            GROUP BY r.feeder_location_id, r.mode
        `;
        const windowParams = [feederLocationIds, timezone, resetMinutes, date];
        const [slotResult, hourlyResult, lastFrameResult, targetResult] = await Promise.all([
            pool.query(slotSql, [farmId, date]),
            feederLocationIds.length ? pool.query(hourlySql, windowParams) : { rows: [] },
            feederLocationIds.length ? pool.query(lastFrameSql, windowParams) : { rows: [] },
            pool.query(targetSql, [farmId, date]),
        ]);
        return {
            slotRows: slotResult.rows,
            hourlyRows: hourlyResult.rows,
            lastFrameRows: lastFrameResult.rows,
            targetRows: targetResult.rows,
        };
    } catch (error) {
        logger.error(`getFarmDayFeederDispensedTotalsFromDB failed: ${error.message}`);
        throw error;
    }
};
