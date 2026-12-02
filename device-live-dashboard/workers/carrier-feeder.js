import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkCarrierFeederReadingsToDB, insertBulkCarrierFeederTripsToDB, getCarrierFeederTripStartFromDB } from '../interfaces/db/carrier/feeder.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// Maps the Carrier Feeder (FDC) packet onto the column shape of carrier.feeder_readings.
const flattenCarrierFeederReading = (item, epochDate) => {
    return {
        tenantId: item.tenantId ?? 'ax',
        deviceId: item.deviceId,
        locationId: item.locationId,
        pondId: item.pondId,
        farmId: item.farmId,
        fdcFwVersion: item.fdcFwVersion,
        epoch: item.epoch,
        epochDate,
        frameType: item.frameType,

        tripId: item.tripId,
        tripTime: item.tripTime,
        lat: item.lat,
        lng: item.lng,
        tripHealth: item.tripHealth,
        distanceStep: item.distanceStep,
        travelledDistance: item.travelledDistance,
        distanceToTravel: item.distanceToTravel,

        targetCycleCnt: item.targetCycleCnt,
        withFeedCurrent: item.withFeedCurrent,
        withoutFeedCurrent: item.withoutFeedCurrent,
        eachSpinFeed: item.eachSpinFeed,
        dispensedSpinFeed: item.dispensedSpinFeed,
        desiredAugerRotations: item.desiredAugerRotations,
        actualAugerRotations: item.actualAugerRotations,
        augerOnTime: item.augerOnTime,
        maxCycleTime: item.maxCycleTime,
        gramsPerRotation: item.gramsPerRotation,
        augerMotorRpm: item.augerMotorRpm,
        spinnerMotorRpm: item.spinnerMotorRpm,
        cyclesFailed: item.cyclesFailed,
        cycleStatus: item.cycleStatus,
        emptyCycles: item.emptyCycles,
        cycleFailReason: item.cycleFailReason,
        cyclesCompleted: item.cyclesCompleted,
        dispensedFeedKg: item.dispensedFeedKg,
        targetFeedKg: item.targetFeedKg,

        fdcStopReason: item.fdcStopReason,
        fdsState: item.fdsState,
        fdcCmdFailCnt: item.fdcCmdFailCnt,
        fdcComFltRsn: item.fdcComFltRsn,
        fdcRestartReason: item.fdcRestartReason,
        spnrFlt: item.spnrFlt,
        agrFlt: item.agrFlt,
        fdcFault: item.fdcFault,
        faultCodes: item.faultCodes,

        isHistory: item.isHistory
    };
};

const toNumberOrNull = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));

// frameType 'D' means the trip just completed. The 'D' frame only carries the
// end state, so the trip's start is looked up from its own readings already
// written to carrier.feeder_readings by insertBulkCarrierFeederReadingsToDB
// above. Falls back to the 'D' frame's own epoch if no earlier reading is found
// (e.g. retention already dropped it) so a trip row is still written rather
// than dropped. Numbers go through toNumberOrNull because these are bound
// parameters -- a stray '' from the FDC would otherwise fail the whole batch.
const buildCarrierFeederTripRow = async (row) => {
    const { startEpoch, startDate } = await getCarrierFeederTripStartFromDB(row.locationId, row.tripId);
    const endEpoch = Number(row.epoch);
    const effectiveStartEpoch = toNumberOrNull(startEpoch) ?? endEpoch;
    return {
        tenant_id: row.tenantId,
        device_id: row.deviceId,
        location_id: row.locationId,
        farm_id: row.farmId,
        pond_id: row.pondId,
        trip_id: row.tripId,
        trip_time: toNumberOrNull(row.tripTime),
        trip_health: toNumberOrNull(row.tripHealth),
        travelled_distance: toNumberOrNull(row.travelledDistance),
        distance_to_travel: toNumberOrNull(row.distanceToTravel),
        target_cycle_cnt: toNumberOrNull(row.targetCycleCnt),
        cycles_completed: toNumberOrNull(row.cyclesCompleted),
        cycles_failed: toNumberOrNull(row.cyclesFailed),
        empty_cycles: toNumberOrNull(row.emptyCycles),
        dispensed_feed_kg: toNumberOrNull(row.dispensedFeedKg),
        target_feed_kg: toNumberOrNull(row.targetFeedKg),
        fdc_stop_reason: toNumberOrNull(row.fdcStopReason),
        fdc_fault: toNumberOrNull(row.fdcFault),
        // Stringified so pg doesn't bind an array as a Postgres array literal.
        fault_codes: row.faultCodes === null || row.faultCodes === undefined ? null : JSON.stringify(row.faultCodes),
        start_epoch: effectiveStartEpoch,
        start_date: startDate ?? row.epochDate,
        end_epoch: endEpoch,
        end_date: row.epochDate,
        duration_seconds: endEpoch - effectiveStartEpoch
    };
};

// A resent 'D' frame can land in the same batch as the original, and one upsert
// statement can't touch the same (location_id, trip_id) twice -- keep the latest.
const latestFramePerTrip = (frames) => {
    const latest = new Map();
    for (const frame of frames) {
        const key = `${frame.locationId}:${frame.tripId}`;
        const current = latest.get(key);
        if (!current || Number(frame.epoch) >= Number(current.epoch)) {
            latest.set(key, frame);
        }
    }
    return [...latest.values()];
};

// ###################################### Postgres ######################################

await jsm.consumers.add("CARRIER_FEEDER", {
    name: "sync-carrier-feeder-pg",
    durable_name: "sync-carrier-feeder-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("CARRIER_FEEDER", "sync-carrier-feeder-pg");

const syncCarrierFeederToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                dataToInsert.push(flattenCarrierFeederReading(item, epochDate));
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkCarrierFeederReadingsToDB(dataToInsert);
        }

        const completedTrips = latestFramePerTrip(dataToInsert.filter(x => x.frameType === 'D' && x.locationId && toNumberOrNull(x.tripId)));
        if (completedTrips.length > 0) {
            const tripRows = await Promise.all(completedTrips.map(buildCarrierFeederTripRow));
            await insertBulkCarrierFeederTripsToDB(tripRows);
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
        messages.length = 0;
        dataToInsert = null;
        messages = null;
    }
};
syncCarrierFeederToPG();
setInterval(syncCarrierFeederToPG, 2000);
