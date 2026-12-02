import { createAreaToDB, getAreasFromDB, updateAreaToDB, deleteAreaFromDB } from "../../interfaces/db/processing-plant/areas.js";

export const getAreas = async (request, response) => {
    try {
        const { id } = request.params;
        const data = await getAreasFromDB(id);
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createArea = async (request, response) => {
    try {
        const { section_type, area_name, rfid } = request.body;
        if (!area_name) {
            return response.status(400).send({ error: "Missing required field: area_name" });
        }
        const data = await createAreaToDB({ section_type, area_name, rfid });
        return response.status(200).send({ message: "success", data });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const updateArea = async (request, response) => {
    try {
        const { id } = request.params;
        const { section_type, area_name, rfid } = request.body;
        if (!area_name) {
            return response.status(400).send({ error: "Missing required field: area_name" });
        }
        const data = await updateAreaToDB(id, { section_type, area_name, rfid });
        if (!data) {
            return response.status(404).send({ error: "Area not found" });
        }
        return response.status(200).send({ message: "success", data });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const deleteArea = async (request, response) => {
    try {
        const { id } = request.params;
        const data = await deleteAreaFromDB(id);
        if (!data) {
            return response.status(404).send({ error: "Area not found" });
        }
        return response.status(200).send({ message: "success", data });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
