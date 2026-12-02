import { format } from 'date-fns';
import { driver } from './neo4j_context.js';
import { getTimezoneOffset } from '../../api/feeder-sensor.js';
import { getFeederModeV2FromDB } from './feeder-sensor.js';
import { convertTZ, getDaysSinceEpoch, getDayStartEpochUTC, calculateEpochBasedOnResetTime } from '../../utils.js';
import { getScheduleRoutineForDayAndFeederFromLiveFeedDB } from './feeder-scheduler-mode.js';
import { getChecktraySchedulesForDayAndFeederFromLiveFeedDB } from './feeder-checktray-mode.js';
import { getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB } from './live_feed/routine-template-daily.js';
import { broadcastFeederReadingsToSocket, broadcastFeederPacketToFeederSocket } from '../socket.js';
import { saveFeederRedingToKV } from '../kv.js';
import { pushFeederReadingToNATS } from '../nats/publisher.js';
import { sendDeviceLog } from '../device-log-consumer.js';
import { FEEDER_LOG_ACTION_TYPE } from '../../enum.js';

const getFeederConfigByLocationId = async (feederLocationId) => {
    const session = driver.session();
    try {
        let query = `
                MATCH (fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
                WHERE fl.id = $feederLocationId
                OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
                RETURN fl.id as feederLocationId, { tz:coalesce(frm.timezone,""),pondId:p.id,feederLocationId:fl.id,gramsPerRotation:coalesce(fl.gramsPerRotation,0),augerMotorRpm:coalesce(fl.augerMotorRpm,0),spinnerMotorRpm:coalesce(fl.spinnerMotorRpm,0),hydrophoneLocationId:coalesce(hpl.id,""),hydrophoneDeviceId:coalesce(hp.deviceId,""), zoneId: "",feederRole:coalesce(fl.feederRole,""),runOffline:coalesce(hpl.runOffline,0), TdfResetTime:coalesce(frm.resetTime,0), farmId: frm.id, continueFeed:coalesce(frm.continueFeed,true), pondName: p.name, deviceName: fl.name, ampsLimit: coalesce(fl.ampsLimit,3.5), bssid: coalesce(fl.bssid,"")} as result
                UNION
                MATCH (fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
                WHERE fl.id = $feederLocationId
                OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
                RETURN fl.id as feederLocationId, {tz:coalesce(frm.timezone,""),pondId:p.id,feederLocationId:fl.id,gramsPerRotation:coalesce(fl.gramsPerRotation,0),augerMotorRpm:coalesce(fl.augerMotorRpm,0),spinnerMotorRpm:coalesce(fl.spinnerMotorRpm,0),hydrophoneLocationId:coalesce(hpl.id,""),hydrophoneDeviceId:coalesce(hp.deviceId,""),zoneId:coalesce(z.id,""),feederRole:coalesce(fl.feederRole,""),runOffline:coalesce(hpl.runOffline,0), TdfResetTime:coalesce(frm.resetTime,0), farmId: frm.id, continueFeed:coalesce(frm.continueFeed,true), pondName: p.name, deviceName: fl.name, ampsLimit: coalesce(fl.ampsLimit,3.5), bssid: coalesce(fl.bssid,"")} as result
            `;
        const result = await session.run(query, { feederLocationId });
        if (result.records.length === 0) return null;
        return result.records[0].get('result');
    } finally {
        await session.close();
    }
};

const getScheduleModeRoutineVersionV2 = async (feederLocationId, tz, dateStr, farmResetTime, daysSince) => {
    const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
    const schedules = await getScheduleRoutineForDayAndFeederFromLiveFeedDB(dateStr, feederLocationId);
    if (schedules.length === 0) {
        return null;
    }
    const response = {
        feedType: schedules[0].feedType,
        scheduleId: schedules[0].scheduleId,
        isSchAct: schedules.filter(x => x.isSchAct).length > 0,
        daysSince,
        scheduleStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime + 1),
        scheduleEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime - 1),
        routine: schedules.map(schedule => ({
            psid: schedule.psid,
            fsid: schedule.fsid,
            st: schedule.st,
            et: schedule.et,
            slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, schedule.st),
            slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, schedule.et),
            tf: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            isSlotAct: schedule.isSlotAct
        }))
    };
    return JSON.stringify(response || {}).hashCode();
};

const getCheckTrayModeRoutineVersionV2 = async (feederLocationId, tz, dateStr, farmResetTime, daysSince) => {
    const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
    const schedulesAndSlots = await getChecktraySchedulesForDayAndFeederFromLiveFeedDB(dateStr, feederLocationId);

    const schedules = schedulesAndSlots[0].rows;
    const slots = schedulesAndSlots[1].rows;
    if (schedules.length === 0) {
        return null;
    }
    const schedule = schedules[0];
    const response = {
        feedType: "",
        scheduleId: schedule.scheduleId,
        maxDayFeed: schedule.tf,
        esf: schedule.esf,
        fi: schedule.fi,
        fr: schedule.fr,
        isSchAct: schedule.isActive,
        daysSince,
        scheduleStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime + 1),
        scheduleEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime - 1),
        slots: slots.map(slot => ({
            fsid: slot.fsid,
            st: slot.st,
            et: slot.et,
            slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.st),
            slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.et),
            isSlotAct: slot.isSlotAct
        }))
    };
    return JSON.stringify(response || {}).hashCode();
};

const getHydrophoneModeRoutineVersionV2 = async (zoneId, feederId, tz, dateStr, farmResetTime, daysSince) => {
    const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
    const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB(dateStr, zoneId, feederId);
    const schedules = schedulesAndSlots[0].rows;
    const slots = schedulesAndSlots[1].rows;
    if (schedules.length === 0) {
        return null;
    }
    const schedule = schedules[0];
    const response = {
        feedType: schedule.feedType,
        scheduleId: schedule.scheduleId,
        psid: schedule.psid,
        fsid: schedule.fsid,
        st: schedule.st,
        et: schedule.et,
        maxDayFeed: schedule.tf,
        esf: schedule.esf,
        fi: schedule.fi,
        fr: schedule.fr,
        feedStartTime: schedule.feedStartTime,
        feedStopTime: schedule.feedStopTime,
        zoneId: schedule.zoneId,
        isSchAct: schedule.isActive,
        episodeTime: schedule.episodeTime,
        breakTime: schedule.breakTime,
        daysSince,
        scheduleStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime + 1),
        scheduleEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime - 1),
        slots: slots.map(slot => ({
            fsid: slot.fsid,
            st: slot.st,
            et: slot.et,
            slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.st),
            slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.et),
            isSlotAct: slot.isSlotAct
        }))
    };
    return JSON.stringify(response || {}).hashCode();
};

// Returns { configVersion, routineVersion } (null when they can't be calculated) so callers can echo them back to the feeder.
// versionsOnly: only calculate the versions, don't broadcast/store the packet (used for future-epoch packets).
export const processFeederPacket = async (item, { versionsOnly = false } = {}) => {
    const versions = { configVersion: null, routineVersion: null };
    try {
        if (!item || !item.epoch || !item.deviceId) return versions;

        // Skip config/routine version calculation for frameType C
        if (item.frameType === 'C') {
            if (versionsOnly) return versions;
            item.mismatches = [];
            await Promise.all([broadcastFeederReadingsToSocket(item), broadcastFeederPacketToFeederSocket(item), saveFeederRedingToKV(item), pushFeederReadingToNATS(item)]);
            if (item.wifiCredMode === 1 || item.wifiCredMode === 2) {
                const source = item.wifiCredMode === 1 ? 'RPC' : 'SmartConfig';
                setImmediate(() => sendDeviceLog(item.deviceId, 'Feeder', FEEDER_LOG_ACTION_TYPE.WIFI_CRED_UPDATE, { wifiCredMode: item.wifiCredMode, wifiSsid: item.wifiSsid, wifiMac: item.wifiMac, source }));
            }
            return versions;
        }

        const feederConfig = await getFeederConfigByLocationId(item.feederLocationId);
        if (!feederConfig) {
            if (versionsOnly) return versions;
            item.mismatches = [];
            await Promise.all([broadcastFeederReadingsToSocket(item), broadcastFeederPacketToFeederSocket(item), pushFeederReadingToNATS(item)]);
            return versions;
        };

        const today = new Date();
        const date = feederConfig.tz ? convertTZ(today, feederConfig.tz) : today;
        // Same feed-day rollover as getconfiguration/v2 and the routine v2 APIs, so versions match
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        if (currentMinutes < feederConfig.TdfResetTime) {
            date.setDate(date.getDate() - 1);
        }
        const dateStr = format(date, "yyyy-MM-dd");
        const { tzHour, tzMin } = getTimezoneOffset(feederConfig.tz);

        const modeResponse = await getFeederModeV2FromDB(item.feederLocationId, dateStr);
        feederConfig.operationMode = modeResponse.length > 0 ? modeResponse[0]?.mode : '';
        if (modeResponse.length > 0 && modeResponse[0]?.calibration != null) {
            feederConfig.gramsPerRotation = modeResponse[0].calibration;
        }

        let config = {};
        config.operationMode = feederConfig.operationMode;
        config.zoneId = feederConfig.zoneId || '';
        config = { ...config, ...feederConfig };
        config.tzHour = tzHour;
        config.tzMin = tzMin;
        let configVersion = JSON.stringify(config || {}).hashCode();
        config.configVersion = configVersion;
        const daysSince = getDaysSinceEpoch(feederConfig.tz, feederConfig.TdfResetTime);

        if (feederConfig.operationMode === '') {
            config.routineVersion = null;
        } else if (feederConfig.operationMode === 'schedule') {
            config.routineVersion = await getScheduleModeRoutineVersionV2(feederConfig.feederLocationId, feederConfig.tz, dateStr, feederConfig.TdfResetTime, daysSince);
        } else if (feederConfig.operationMode === 'checktray') {
            config.routineVersion = await getCheckTrayModeRoutineVersionV2(feederConfig.feederLocationId, feederConfig.tz, dateStr, feederConfig.TdfResetTime, daysSince);
        } else if (feederConfig.operationMode === 'hydrophone') {
            config.routineVersion = await getHydrophoneModeRoutineVersionV2(feederConfig.zoneId, feederConfig.feederLocationId, feederConfig.tz, dateStr, feederConfig.TdfResetTime, daysSince);
        } else {
            config.routineVersion = null;
        }
        versions.configVersion = config.configVersion;
        versions.routineVersion = config.routineVersion;
        if (versionsOnly) return versions;

        // Mismatch check
        const mismatches = [];
        if ('tz' in item) {
            if (config.tz !== item.tz
                || ('tzHour' in item && config.tzHour !== (item.tzHour || 0))
                || ('tzMin' in item && config.tzMin !== (item.tzMin || 0))) {
                mismatches.push('timezone');
            }
        }
        if ('configVer' in item) {
            if (config.configVersion !== (item.configVer || 0)) {
                mismatches.push('config');
            }
        }
        if ('routineVer' in item) {
            if (config.routineVersion !== (item.routineVer || 0)) {
                mismatches.push('routine');
            }
        }
        if ('lastResetday' in item) {
            if (item.lastResetday !== (daysSince || 0)) {
                mismatches.push('lastReset');
            }
        }
        item.mismatches = mismatches;
        item.farmId = feederConfig.farmId;

        await Promise.all([broadcastFeederReadingsToSocket(item), broadcastFeederPacketToFeederSocket(item), saveFeederRedingToKV(item), pushFeederReadingToNATS(item)]);

        if (item.wifiCredMode === 1 || item.wifiCredMode === 2) {
            const source = item.wifiCredMode === 1 ? 'RPC' : 'SmartConfig';
            setImmediate(() => sendDeviceLog(item.deviceId, 'Feeder', FEEDER_LOG_ACTION_TYPE.WIFI_CRED_UPDATE, { wifiCredMode: item.wifiCredMode, wifiSsid: item.wifiSsid, wifiMac: item.wifiMac, source }));
        }
    } catch (error) {
        console.log('[feeder-packet-processing] Error processing packet:', error.message);
    }
    return versions;
};
