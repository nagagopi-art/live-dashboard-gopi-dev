import { createTruckPondLoad, getTruckPondLoadByTruckId } from "../../interfaces/db/processing-plant/truck-pond-load.js";
import { broadcastTruckLoadDetails } from "../../interfaces/socket.js";

export const getTruckPondLoadByTruckIdApi = async (request, response) => {
    try {
        const { truckId } = request.query;

        if (!truckId) {
            return response.status(400).send({ error: "Missing required query param truckId" });
        }

        const data = await getTruckPondLoadByTruckId(truckId);

        if (!data) {
            return response.status(404).send({ error: "No truck pond load found for the given truckId" });
        }

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createTruckPondLoadApi = async (request, response) => {
    try {
        const { deviceId, isReboot, lat, lng, PondName, pondId, NearestPonds } = request.body;

        if (!deviceId) {
            return response.status(400).send({ error: "Missing required field: deviceId" });
        }

        const data = await createTruckPondLoad({
            deviceId,
            isReboot,
            latitude: lat,
            longitude: lng,
            pondName: PondName,
            pondId,
            nearestPonds: NearestPonds
        });

        broadcastTruckLoadDetails(data);

        return response.status(200).send({ message: "success", id: data.id });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
