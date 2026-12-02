import { updateLotTubPackingStyle, getLotTubTemperatureSummary, getLotTubTemperatureSummaryV2, getHarvestPlanningForkLiftingSummary } from "../../interfaces/db/processing-plant/forklifting.js";

export const updateLotTubPackingStyleApi = async (request, response) => {
    try {
        const { packing_style, tubNumber } = request.body;
        
        if (!packing_style || !tubNumber) {
            return response.status(400).send({ error: "Missing required fields: packing_style and tubNumber" });
        }
        
        const result = await updateLotTubPackingStyle(packing_style, tubNumber);
        
        // Check if result contains an error
        if (result && result.error) {
            return response.status(200).send({ error: result.error });
        }
        
        if (!result) {
            return response.status(404).send({ error: "Lot tub not found or packing style does not exist" });
        }
        
        return response.status(200).send({ message: "Packing style updated successfully", data: result });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};




export const getLotTubTemperatureSummaryApi = async (request, response) => {
    try {
        const { tubNumber } = request.query;
        if (!tubNumber) {
            return response.status(400).send({ error: "Missing required query param tubNumber" });
        }
        const data = await getLotTubTemperatureSummary(tubNumber);
        
        if (!data) {
            return response.status(200).send({ error: "Lot tub not found" });
        }
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const getTripTemperatureSummaryApiV2 = async (request, response) => {
    try {
        const { truck_number } = request.query;
        if (!truck_number) {
            return response.status(400).send({ error: "Missing required query param truck_number" });
        }
        const data = await getLotTubTemperatureSummaryV2(truck_number);
        
        if (!data) {
            return response.status(200).send({ error: "Lot tub not found" });
        }
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const getHarvestPlanningForkLiftingSummaryApi = async (request, response) => {
    try {
        const { harvest_planning_id, status } = request.query;
        const data = await getHarvestPlanningForkLiftingSummary(harvest_planning_id, status);
        
        // Always return array
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
