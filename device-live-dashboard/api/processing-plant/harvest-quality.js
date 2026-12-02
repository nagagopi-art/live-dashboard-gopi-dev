import { insertHarvestQualityToDB, updateHarvestQualityToDB, getHarvestQualitySummaryFromDB, getHarvestQualitySummaryWithSamplesFromDB, getHarvestQualitySummaryV2FromDB, getHarvestQualitySummaryWithSamplesV2FromDB } from "../../interfaces/db/processing-plant/harvest-quality.js";

const ALLOWED_REPORT_TYPES = ["postgrade_qc", "infeed_qc", "finished_product_qc", "freezing_loss_qc"];
const ALLOWED_PACKING_TYPES = ["frozen", "chilled"];

export const createHarvestQuality = async (request, response) => {
    try {
        const data = { ...request.body };
        const { id, harvest_planning_id, packing_type, report_type } = data;

        // Validate required fields
        if (!harvest_planning_id) {
            return response.status(400).send({ error: "Missing required field: harvest_planning_id" });
        }

        // Validate report_type
        if (!report_type) {
            return response.status(400).send({ error: "Missing required field: report_type" });
        }
        if (!ALLOWED_REPORT_TYPES.includes(report_type)) {
            return response.status(400).send({ 
                error: `Invalid report_type. Allowed values: ${ALLOWED_REPORT_TYPES.join(", ")}` 
            });
        }

        // Validate packing_type
        if (!packing_type) {
            return response.status(400).send({ error: "Missing required field: packing_type" });
        }
        if (!ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        let savedData;
        let message;
        
        if (id) {
            // Update existing record
            savedData = await updateHarvestQualityToDB(data);
            message = "Harvest quality record updated successfully";
        } else {
            // Insert new record
            savedData = await insertHarvestQualityToDB(data);
            message = "Harvest quality record created successfully";
        }
        
        return response.status(200).send({ 
            message, 
            data: savedData 
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getHarvestQualitySummary = async (request, response) => {
    try {
        const { harvest_planning_id, report_type, packing_type } = request.query;

        // Validate report_type if provided
        if (report_type && !ALLOWED_REPORT_TYPES.includes(report_type)) {
            return response.status(400).send({ 
                error: `Invalid report_type. Allowed values: ${ALLOWED_REPORT_TYPES.join(", ")}` 
            });
        }

        // Validate packing_type if provided
        if (packing_type && !ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        // If all three params are provided, return summary + details for single lot
        if (harvest_planning_id && report_type && packing_type) {
            const result = await getHarvestQualitySummaryWithSamplesFromDB(report_type, packing_type);
            
            // Filter for the specific harvest_planning_id
            const singleLot = result.find(lot => lot.harvest_planning_id === parseInt(harvest_planning_id));
            
            if (singleLot) {
                return response.status(200).send(singleLot);
            }
            
            return response.status(404).send({ error: "Harvest planning not found" });
        }

        // If report_type and packing_type provided (without harvest_planning_id), use optimized single query
        if (report_type && packing_type) {
            const result = await getHarvestQualitySummaryWithSamplesFromDB(report_type, packing_type);
            return response.status(200).send(result);
        }

        // Otherwise, just return summary
        const data = await getHarvestQualitySummaryFromDB(harvest_planning_id, report_type, packing_type);
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const updateHarvestQualityByIdV2 = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ error: "Missing required URL param: id" });
        }

        const { report_type, packing_type } = request.body;

        if (report_type && !ALLOWED_REPORT_TYPES.includes(report_type)) {
            return response.status(400).send({
                error: `Invalid report_type. Allowed values: ${ALLOWED_REPORT_TYPES.join(", ")}`
            });
        }
        if (packing_type && !ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}`
            });
        }

        const data = { ...request.body, id };
        const savedData = await updateHarvestQualityToDB(data);
        return response.status(200).send({
            message: "Harvest quality record updated successfully",
            data: savedData
        });
    } catch (error) {
        const msg = error.message || String(error);
        if (msg === "Record not found") {
            return response.status(404).send({ error: "Harvest quality record not found with the provided id" });
        }
        if (msg === "No fields to update") {
            return response.status(400).send({ error: "No fields provided to update" });
        }
        return response.status(400).send({ error: msg });
    }
};

export const getHarvestQualitySummaryV2 = async (request, response) => {
    try {
        const { harvest_planning_id, report_type, packing_type } = request.query;

        // Validate report_type if provided
        if (report_type && !ALLOWED_REPORT_TYPES.includes(report_type)) {
            return response.status(400).send({ 
                error: `Invalid report_type. Allowed values: ${ALLOWED_REPORT_TYPES.join(", ")}` 
            });
        }

        // Validate packing_type if provided
        if (packing_type && !ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({ 
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}` 
            });
        }

        // If both params are provided, return summary + details for single lot
        if (harvest_planning_id && report_type) {
            const result = await getHarvestQualitySummaryWithSamplesV2FromDB(report_type, packing_type);
            
            // Filter for the specific harvest_planning_id
            const singleLot = result.find(lot => lot.harvest_planning_id === parseInt(harvest_planning_id));
            
            if (singleLot) {
                return response.status(200).send(singleLot);
            }
            
            return response.status(404).send({ error: "Harvest planning not found" });
        }

        // If only report_type provided, use optimized single query
        if (report_type) {
            const result = await getHarvestQualitySummaryWithSamplesV2FromDB(report_type, packing_type);
            return response.status(200).send(result);
        }

        // Otherwise, just return summary
        const data = await getHarvestQualitySummaryV2FromDB(harvest_planning_id, report_type, packing_type);
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
