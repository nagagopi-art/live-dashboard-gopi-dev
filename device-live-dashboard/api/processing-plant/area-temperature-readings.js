import { getLatestAreaTemperatureReadingsByLocationFromDB } from "../../interfaces/db/processing-plant/area-temperature-readings.js";

export const getLatestAreaTemperatureReadingsByLocation = async (request, response) => {
    try {
        const data = await getLatestAreaTemperatureReadingsByLocationFromDB();
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
