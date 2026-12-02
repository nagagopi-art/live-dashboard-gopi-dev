import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkCarrierReadingsToDB, insertBulkCarrierTripsToDB, getCarrierTripStartFromDB } from '../interfaces/db/carrier/carrier.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// Maps the Carrier packet onto the column shape of carrier.readings.
const flattenCarrierReading = (item, epochDate) => {
    return {
        tenantId: item.tenantId ?? 'ax',
        deviceId: item.deviceId,
        deviceType: item.deviceType,
        locationName: item.locationName,
        farmId: item.farmId,
        locationId: item.locationId,
        pondId: item.pondId,
        tz: item.tz,
        updateIntervalMs: item.updateIntervalMs,
        fwVersion: item.fwVersion,
        frameType: item.frameType,
        mode: item.mode,
        epoch: item.epoch,
        epochDate,
        cpuUsage: item.cpuUsage,
        memoryUsage: item.memoryUsage,

        dockingLat: item.dockingPoint?.lat,
        dockingLng: item.dockingPoint?.lng,

        safeLat: item.safePoint?.lat,
        safeLng: item.safePoint?.lng,

        tripId: item.tripId,
        tripStatus: item.tripStatus,
        tripInitiatedBy: item.tripInitiatedBy,
        tripInitiatorMacId: item.tripInitiatorMacId,
        tripInitiatorLocationId: item.tripInitiatorLocationId,
        tripTotalDistance: item.tripTotalDistance,
        tripDistanceTravelled: item.tripDistanceTravelled,
        tripTime: item.tripTime,

        batteryVoltage: item.batteryVoltage,
        batteryCurrent: item.batteryCurrent,
        batteryPercent: item.batteryPercent,

        gpsConnected: item.gpsConnected,
        gpsMode: item.gpsMode,
        satellites: item.satellites,
        hdop: item.hdop,
        lat: item.lat,
        lng: item.lng,
        cogDeg: item.cogDeg,
        sogMps: item.sogMps,
        desiredCogDeg: item.desiredCogDeg,
        desiredSogMps: item.desiredSogMps,
        xtrackM: item.XtrackM,
        pitchDeg: item.pitchDeg,
        rollDeg: item.rollDeg,
        altitudeM: item.altitudeM,

        fcConnected: item.fcConnected,
        fcLastHeartbeat: item.fcLastHeartbeat,

        payloads: item.payloads,
        thrusters: item.thrusters,
        faults: item.faults,
        isHistory: item.isHistory
    };
};

// frameType 'D' means the trip just completed. The 'D' frame only carries the
// end state (tripStatus/tripTotalDistance/tripDistanceTravelled as of now), so
// the trip's start is looked up from its own readings already written to
// carrier.readings by insertBulkCarrierReadingsToDB above. Falls back to the 'D'
// frame's own epoch if no earlier reading is found (e.g. retention already
// dropped it) so a trip row is still written rather than dropped.
const buildCarrierTripRow = async (row) => {
    const { startEpoch, startDate } = await getCarrierTripStartFromDB(row.locationId, row.tripId);
    const effectiveStartEpoch = startEpoch ?? row.epoch;
    return {
        tenant_id: row.tenantId,
        device_id: row.deviceId,
        location_id: row.locationId,
        location_name: row.locationName,
        farm_id: row.farmId,
        pond_id: row.pondId,
        trip_id: row.tripId,
        trip_status: row.tripStatus,
        trip_initiated_by: row.tripInitiatedBy,
        trip_initiator_mac_id: row.tripInitiatorMacId,
        trip_initiator_location_id: row.tripInitiatorLocationId,
        trip_total_distance: row.tripTotalDistance,
        trip_distance_travelled: row.tripDistanceTravelled,
        start_epoch: effectiveStartEpoch,
        start_date: startDate ?? row.epochDate,
        end_epoch: row.epoch,
        end_date: row.epochDate,
        duration_seconds: row.epoch - effectiveStartEpoch
    };
};

// ###################################### Postgres ######################################

await jsm.consumers.add("CARRIER", {
    name: "sync-carrier-pg",
    durable_name: "sync-carrier-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("CARRIER", "sync-carrier-pg");

const syncCarrierToPG = async () => {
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
                dataToInsert.push(flattenCarrierReading(item, epochDate));
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkCarrierReadingsToDB(dataToInsert);
        }

        const completedTrips = dataToInsert.filter(x => x.frameType === 'D' && x.locationId && x.tripId);
        if (completedTrips.length > 0) {
            const tripRows = await Promise.all(completedTrips.map(buildCarrierTripRow));
            await insertBulkCarrierTripsToDB(tripRows);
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
syncCarrierToPG();
setInterval(syncCarrierToPG, 2000);
