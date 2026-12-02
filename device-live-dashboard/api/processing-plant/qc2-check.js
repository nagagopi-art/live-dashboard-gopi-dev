import { insertQc2CheckToDB, updateQc2CheckToDB, insertQc2Checkv2ToDB, updateQc2Checkv2ToDB, getQc2CheckByTripIdFromDB, updateQc2CheckByTripIdToDB } from "../../interfaces/db/processing-plant/qc2-check.js";
import { pool } from "../../interfaces/db/db_context.js";


export const createQc2Check = async (request, response) => {
    try {
        const data = { ...request.body };
        const { lot_tub_id, foreign_matter, major_colour } = data;
        if (!lot_tub_id) {
            return response.status(400).send({ error: "Missing required field: lot_tub_id" });
        }
        if (typeof foreign_matter !== 'undefined' && !ALLOWED_FOREIGN_MATTER.includes(foreign_matter)) {
            return response.status(400).send({ error: "Invalid foreign_matter. Allowed: nil, crab, fish" });
        }
        if (typeof major_colour !== 'undefined' && !ALLOWED_MAJOR_COLOUR.includes(major_colour)) {
            return response.status(400).send({ error: "Invalid major_colour. Allowed: green, lightgreen, white, lightbrown, black" });
        }

        // Check if record exists for lot_tub_id
        const { rows: existingRows } = await pool.query('SELECT id FROM processing_plant.qc2_check WHERE lot_tub_id = $1', [lot_tub_id]);
        let savedData;
        if (existingRows.length > 0) {
            savedData = await updateQc2CheckToDB(data);
        } else {
            savedData = await insertQc2CheckToDB(data);
        }

        // Update qc2_status to true in lot_tubs table
        await pool.query("UPDATE processing_plant.lot_tubs SET qc2_status = true WHERE id = $1", [lot_tub_id]);
                        
        return response.status(200).send({ message: "qc2 check successfully upserted", data: savedData });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};



export const createQc2Checkv2 = async (request, response) => {
    try {
        const data = { ...request.body };
        const { id, harvest_planning_id, trip_id } = data;
        if (!trip_id || !harvest_planning_id) {
            return response.status(400).send({ error: "Missing required field: trip_id or harvest_planning_id" });
        }

        let savedData;
        if (id) {
            // If id is provided, check if record exists and update
            const { rows: existingRows } = await pool.query('SELECT id FROM processing_plant.qc2_check WHERE id = $1', [id]);
            if (existingRows.length > 0) {
                savedData = await updateQc2Checkv2ToDB(data);
            } else {
                return response.status(404).send({ error: "QC2 check record not found with the provided id" });
            }
        } else {
            // If no id provided, insert new record
            savedData = await insertQc2Checkv2ToDB(data);
        }

        // Update qc2_status to true in lot_tubs table
        await pool.query("UPDATE processing_plant.trips SET qc2_status = true WHERE id = $1", [trip_id]);
                        
        return response.status(200).send({ message: "qc2 check successfully upserted", data: savedData });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getQc2CheckByTripId = async (request, response) => {
    try {
        const {planId } = request.query;
        const rows = await getQc2CheckByTripIdFromDB(planId);
        return response.status(200).send(rows);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const updateQc2CheckByTripId = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ error: "Missing required URL param: id" });
        }
        const { rows: existingRows } = await pool.query('SELECT id FROM processing_plant.qc2_check WHERE id = $1', [id]);
        if (existingRows.length === 0) {
            return response.status(404).send({ error: "QC2 check record not found with the provided id" });
        }
        const data = { ...request.body, id };
        const savedData = await updateQc2CheckByTripIdToDB(data);
        return response.status(200).send({ message: "qc2 check successfully updated", data: savedData });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
