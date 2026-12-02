import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkPumpmonDReadingsToDB, insertBulkPumpmonDSessionsToDB } from '../interfaces/db/pumpmon-d.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// Converts epoch seconds to an ISO timestamp, the same way epoch -> epochDate is done below.
const epochSecondsToISO = (epochSeconds) => {
    if (epochSeconds === undefined || epochSeconds === null) return null;
    let dt = new Date(0);
    dt.setSeconds(epochSeconds);
    return dt.toISOString();
};

// Maps the (now flat) PUMPMON-D packet onto the column shape of iot.pumpmon_d.
const flattenPumpmonDReading = (item, epochDate) => {
    return {
        tenantId: item.tenantId ?? 'ax',
        frameType: item.frameType,
        deviceType: item.deviceType,
        deviceId: item.deviceId,
        fwVersion: item.fwVer ?? item.fwVersn ?? item.fwVersion,
        lastFirmwareUpdateEpoch: item.lastFWUpdated ?? item.lastFirmwareUpdateEpoch,
        localIp: item.localIp,
        wifiSsid: item.wifiSsid ?? item.wifiSSId,
        rssi: item.rssi,
        batteryVoltage: item.batteryVoltage,
        epoch: item.epoch,
        epochDate,
        tzHr: item.tzHr,
        tzMin: item.tzMin,
        localOffsetTimeMin: item.localOffsetTimeMin,
        isHistory: item.isHistory,
        framesInBackup: item.framesInBackup,
        isReboot: item.isReboot,
        locationId: item.locationId,
        locationName: item.locationName,
        farmId: item.farmId,
        farmName: item.farmName,
        pumpingStationId: item.pumpingStationId,
        pumpingStationName: item.pumpingStationName,
        pumpModel: item.pumpmodel ?? item.pumpModel,

        engineState: item.engineState,
        engineSubState: item.engineSubState,
        engineRpm: item.rpm,

        temp1: item.temp1,
        temp2: item.temp2,
        pressure1: item.pressure1,
        pressure2: item.pressure2,

        dieselIn: item.fuelIn,
        dieselOut: item.fuelOut,
        dieselUsed: item.fuelUsed,

        lifetimeHours: item.lifetimeHours,
        lifetimeFuelUsed: item.lifetimeFuelUsed,
        lifetimeStartCount: item.lifetimeStartCount,
        lifetimeMileage: item.lifetimeMileage,
        maxRpm: item.maxRpm,
        maxTemperature: item.maxTemp,
        maxPressure: item.maxPressure,
        tripHours: item.tripHours,
        tripFuelUsed: item.tripFuelUsed,
        tripStartCount: item.tripStartCount,
        serviceHours: item.serviceHours,
        remainingServiceHours: item.remainingServiceHours,

        sessionActive: item.sessionActive,
        sessionStartTime: item.sessionST,
        sessionEndTime: item.sessionET,
        sessionDuration: item.sessionDurationSec,
        sessionFuelUsed: item.sessionFuelUsed,
        sessionMileage: item.sessionMileage,
        lastStopReason: item.sessionLastStopReason,

        shutdownArmed: item.shutdownArmed,
        faultCodes: item.faultCodes
    };
};

// A frameType 'S' packet closes an engine run and carries that session's totals.
// Those totals also go to the narrow iot.pumpmon_d_sessions table, keyed by
// location + epoch, so session history can be read without scanning telemetry.
// The 'S' frame still writes its full row to iot.pumpmon_d as well.
const mapPumpmonDSession = (item, epochDate) => {
    return {
        tenant_id: item.tenantId ?? 'ax',
        device_id: item.deviceId,
        device_type: item.deviceType,
        frame_type: item.frameType,
        location_id: item.locationId,
        location_name: item.locationName,
        farm_id: item.farmId,
        farm_name: item.farmName,
        pumping_station_id: item.pumpingStationId,
        pumping_station_name: item.pumpingStationName,

        epoch: item.epoch,
        epoch_date: epochDate,
        tz_hr: item.tzHr,
        tz_min: item.tzMin,
        is_history: item.isHistory ?? 0,

        session_start_time: item.sessionST,
        session_end_time: item.sessionET,
        session_start_date: epochSecondsToISO(item.sessionST),
        session_end_date: epochSecondsToISO(item.sessionET),
        session_duration: item.sessionDurationSec,
        session_fuel_used: item.sessionFuelUsed,
        session_mileage: item.sessionMileage,
        last_stop_reason: item.sessionLastStopReason
    };
};

// ###################################### Postgres ######################################

await jsm.consumers.add("PUMPMON_D", {
    name: "sync-pumpmon-d-pg",
    durable_name: "sync-pumpmon-d-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("PUMPMON_D", "sync-pumpmon-d-pg");

const syncPumpmonDToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let sessionsToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                dataToInsert.push(flattenPumpmonDReading(item, epochDate));
                if (item.frameType === 'S') {
                    sessionsToInsert.push(mapPumpmonDSession(item, epochDate));
                }
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkPumpmonDReadingsToDB(dataToInsert);
        }
        if (sessionsToInsert.length > 0) {
            await insertBulkPumpmonDSessionsToDB(sessionsToInsert);
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
            console.log(`Batch of ${messages.length} messages acknowledged.`);
        }
    } catch (error) {
        console.log(error);
    }
    finally {
        dataToInsert.length = 0;
        sessionsToInsert.length = 0;
        messages.length = 0;
        dataToInsert = null;
        sessionsToInsert = null;
        messages = null;
    }
};
syncPumpmonDToPG();
setInterval(syncPumpmonDToPG, 2000);
