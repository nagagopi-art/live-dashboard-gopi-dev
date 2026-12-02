import { getTubTemperatureReadingsFromDB, insertTubTemperatureReadingToDB } from "../../interfaces/db/processing-plant/tub-temperature-readings.js";
import { broadcastthermosensereadings } from "../../interfaces/socket.js";

export const getTubTemperatureReadings = async (request, response) => {
    try {
        const rows = await getTubTemperatureReadingsFromDB();
        return response.status(200).send(rows);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createTubTemperatureReading = async (request, response) => {
    try {
        const {
            lot_tub_id, tub_id, location_id, device_id, temperature, epoch, level
        } = request.body;
        if (
            lot_tub_id == null || tub_id == null || location_id == null || device_id == null ||
            temperature == null || epoch == null  || level == null
        ) {
            return response.status(400).send({ error: "Missing required fields" });
        }
        const inserted = await insertTubTemperatureReadingToDB({
            lot_tub_id, tub_id, location_id, device_id, temperature, epoch, level
        });
        broadcastthermosensereadings(inserted);
        return response.status(200).send({ message: "success", data: inserted });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


