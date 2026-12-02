import { broadcastTripTrackingReadingsToSocket } from '../../socket.js';
import { saveTripTrackingReadingToKV } from '../../kv.js';
import { mapTripStatusToStatus, updateTripStatusIfIncrementalToDB, getTruckAndPlanDataForRPC } from './trips.js';
import { pushTripTrackingReadingToNATS } from '../../nats/publisher.js';
import { callRPCMethod } from '../../rpc.js';

export const processTripTrackingPacket = async (item) => {
    if (!item || !item.epoch || !item.deviceId) {
        throw new Error('Missing required fields: deviceId, epoch');
    }
    const dtFromEpoch = new Date(0);
    dtFromEpoch.setSeconds(item.epoch);
    item.epochDate = dtFromEpoch.toISOString();

    await Promise.all([
        broadcastTripTrackingReadingsToSocket(item),
        saveTripTrackingReadingToKV(item),
        pushTripTrackingReadingToNATS(item),
    ]);

    let statusUpdate = null;
    if (item.reasonForPacket === 'V' && item.tripId != null && item.tripStatus != null) {
        const mappedStatus = mapTripStatusToStatus(item.tripStatus);
        if (mappedStatus && mappedStatus !== 'assigned') {
            statusUpdate = await updateTripStatusIfIncrementalToDB(item.tripId, mappedStatus, item.epoch);
        }
        if (statusUpdate?.updated && statusUpdate.status === 'completed') {
            const truckId = statusUpdate.truckId ?? item.truckId;
            if (truckId) {
                const rpcData = await getTruckAndPlanDataForRPC(truckId, item.harvestPlanningId ?? null);
                const deviceId = rpcData?.device_id;
                if (deviceId) {
                    await callRPCMethod([deviceId], "updateConfig", {});
                }
            }
        }
    }

    return { ...item, statusUpdate };
};
