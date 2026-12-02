import { insertPackingWeightReadingToDB, getPackingDeviceConfigFromDB, getPackingSessionKgsFromDB } from "../../interfaces/db/processing-plant/packing-readings.js";
import { broadcastPackingWeighingScaleReadingsToSocket } from "../../interfaces/socket.js";

export const getPackingDeviceConfig = async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ error: "Missing required query parameter: deviceId" });
        }

        const result = await getPackingDeviceConfigFromDB(deviceId);

        let config = {};
        if (result.length > 0) {
            const deviceConfig = result[0];
            config.locationId = deviceConfig.locationId || '';
            config.locationName = deviceConfig.locationName || '';
            config.sessionId = deviceConfig.sessionId || '';
            config.clientId = deviceConfig.clientId || '';
            config.packingSectionId = deviceConfig.packingSectionId || '';
            config.packingStyle = deviceConfig.packingStyle || '';

            if(deviceConfig.sessionId) {
                // Get kgs from processing_plant.packing_sessions (value is in grams)
                const kgs = await getPackingSessionKgsFromDB(deviceConfig.sessionId);
                if (kgs !== null) {
                    config.netWeight = kgs;
                }
            }
            config.tolerance = config.packingStyle === 'Chilled' ? 200 : 20;
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createPackingWeightReading = async (request, response) => {
    try {
        const {
            deviceId,
            locationId,
            locationName,
            sessionId,
            clientId,
            packingSectionId,
            packingStyle,
            netWeight,
            tolerance,
            epoch,
            weight,
            fault
        } = request.body;

        if (!deviceId || !locationId || !epoch) {
            return response.status(400).send({ error: "Missing required fields: deviceId, locationId, epoch" });
        }

        // Convert epoch to epochDate
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();

        const inserted = await insertPackingWeightReadingToDB({
            device_id: deviceId,
            location_id: locationId,
            location_name: locationName,
            session_id: sessionId,
            client_id: clientId,
            packing_section_id: packingSectionId,
            packing_style: packingStyle,
            net_weight: netWeight,
            tolerance: tolerance,
            epoch,
            epoch_date: epochDate,
            weight,
            fault
        });

        // Broadcast the reading with sensorType as weighingscale
        broadcastPackingWeighingScaleReadingsToSocket(inserted);

        return response.status(200).send({ message: "success", id: inserted.id });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
