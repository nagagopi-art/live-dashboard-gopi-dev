import { getPackingSectionsFromGraphDB, getChilledWeighingLocationsFromGraphDB, getFrozenWeighingLocationsFromGraphDB } from "../../interfaces/db/processing-plant/packing-graph.js";

export const getPackingSections = async (request, response) => {
    try {
        const data = await getPackingSectionsFromGraphDB();

        return response.status(200).send({
            message: "Packing sections retrieved successfully",
            data
        });
    } catch (error) {
        return response.status(500).send({
            error: error.message || "Internal server error"
        });
    }
};

export const getChilledWeighingLocations = async (request, response) => {
    try {

        const data = await getChilledWeighingLocationsFromGraphDB();

        return response.status(200).send({
            message: "Weighing locations retrieved successfully",
            data
        });
    } catch (error) {
        return response.status(500).send({
            error: error.message || "Internal server error"
        });
    }
};

export const getFrozenWeighingLocations = async (request, response) => {
    try {

        const data = await getFrozenWeighingLocationsFromGraphDB();

        return response.status(200).send({
            message: "Weighing locations retrieved successfully",
            data
        });
    } catch (error) {
        return response.status(500).send({
            error: error.message || "Internal server error"
        });
    }
};
