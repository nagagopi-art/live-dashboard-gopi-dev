import { insertPackingSessionToDB, updatePackingSessionToDB, getPackingSessionSummaryByLotFromDB, getPackingSessionSummaryByLotV2FromDB, getPackingSessionsByTypeFromDB, getAllPackingSessionWeightsFromDB, getPackingWeightSummaryByLotFromDB, updatePackingSessionTotalsToDB } from "../../interfaces/db/processing-plant/packing.js";

const ALLOWED_PACKING_TYPES = ["frozen", "chilled"];
const ALLOWED_STATUSES = ["Created", "Started", "Inprogress", "Paused", "Closed"];

export const createOrUpdatePackingSession = async (request, response) => {
    try {
        const {
            id,
            harvest_planning_id,
            packing_type,
            kgs,
            grade_id,
            packing_area,
            quality,
            status,
            location_id,
            device_id,
            total_weight,
            box
        } = request.body;

        const isUpdate = !!id;

        // Validate required fields for creation only
        if (!isUpdate) {
            if (!harvest_planning_id) {
                return response.status(400).send({ 
                    error: "Missing required field: harvest_planning_id" 
                });
            }

            if (!packing_type) {
                return response.status(400).send({ 
                    error: "Missing required field: packing_type" 
                });
            }

            if (kgs === undefined || kgs === null) {
                return response.status(400).send({ 
                    error: "Missing required field: kgs" 
                });
            }

            // Check if packing is already completed for this harvest planning
            const { pool } = await import("../../interfaces/db/db_context.js");
            const harvestPlanResult = await pool.query(
                `SELECT is_packing_completed, lot_id FROM processing_plant.harvest_planning WHERE id = $1`,
                [harvest_planning_id]
            );

            if (harvestPlanResult.rows.length === 0) {
                return response.status(404).send({ 
                    error: "Harvest planning not found" 
                });
            }

            const { is_packing_completed, lot_id } = harvestPlanResult.rows[0];
            if (is_packing_completed === true) {
                return response.status(400).send({ 
                    error: `Packing is already completed for Lot ${lot_id || 'N/A'}. Cannot create new packing session.`
                });
            }
        }

        // Validate packing_type if provided
        if (packing_type && !ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        // Validate status if provided
        if (status && !ALLOWED_STATUSES.includes(status)) {
            return response.status(400).send({ 
                error: `Invalid status. Allowed values: ${ALLOWED_STATUSES.join(", ")}` 
            });
        }

        let packingSession;
        let message;

        if (isUpdate) {
            // Update existing packing session
            packingSession = await updatePackingSessionToDB(id, {
                harvest_planning_id,
                packing_type,
                kgs,
                grade_id,
                packing_area,
                quality,
                status,
                location_id,
                device_id,
                total_weight,
                box
            });
            message = "Packing session updated successfully";
        } else {
            // Insert new packing session
            packingSession = await insertPackingSessionToDB({
                harvest_planning_id,
                packing_type,
                kgs,
                grade_id,
                packing_area,
                quality,
                status,
                location_id,
                device_id,
                total_weight,
                box
            });
            message = "Packing session created successfully";
        }

        return response.status(200).send({
            message,
            data: packingSession
        });
    } catch (error) {
        return response.status(400).send({ 
            error: error.message || error 
        });
    }
};

export const getPackingSessionSummary = async (request, response) => {
    try {
        const { harvest_planning_id, packing_type } = request.query;

        // Validate packing_type if provided
        if (packing_type && !ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        const data = await getPackingSessionSummaryByLotFromDB(harvest_planning_id, packing_type);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ 
            error: error.message || error 
        });
    }
};

export const getPackingSessionsByType = async (request, response) => {
    try {
        const { packing_type, harvest_planning_id } = request.query;

        if (!packing_type) {
            return response.status(400).send({ 
                error: "Missing required query parameter: packing_type" 
            });
        }

        if (!ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        const data = await getPackingSessionsByTypeFromDB(packing_type, harvest_planning_id);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ 
            error: error.message || error 
        });
    }
};

export const getPackingWeightSummaryByLot = async (request, response) => {
    try {
        const data = await getPackingWeightSummaryByLotFromDB();

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ 
            error: error.message || error 
        });
    }
};

export const getPackingReadingsBySession = async (request, response) => {
    try {
        const { sessionId } = request.params;

        if (!sessionId) {
            return response.status(400).send({
                error: "Missing required parameter: sessionId"
            });
        }

        const sessionIdNum = parseInt(sessionId);
        if (isNaN(sessionIdNum)) {
            return response.status(400).send({
                error: "Invalid sessionId: must be a number"
            });
        }

        const data = await getAllPackingSessionWeightsFromDB(sessionIdNum);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const updatePackingSessionTotals = async (request, response) => {
    try {
        const { sessionId, totalWeight, totalBoxes } = request.body;

        if (!sessionId) {
            return response.status(400).send({
                error: "Missing required field: sessionId"
            });
        }

        if (totalWeight === undefined || totalWeight === null) {
            return response.status(400).send({
                error: "Missing required field: totalWeight"
            });
        }

        if (totalBoxes === undefined || totalBoxes === null) {
            return response.status(400).send({
                error: "Missing required field: totalBoxes"
            });
        }

        const sessionIdNum = parseInt(sessionId, 10);
        if (isNaN(sessionIdNum)) {
            return response.status(400).send({
                error: "Invalid sessionId: must be a number"
            });
        }

        const data = await updatePackingSessionTotalsToDB(sessionIdNum, totalWeight, totalBoxes);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
}

export const getPackingSessionSummaryV2 = async (request, response) => {
    try {
        const { harvest_planning_id } = request.query;

        const data = await getPackingSessionSummaryByLotV2FromDB(harvest_planning_id);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ 
            error: error.message || error 
        });
    }
};
