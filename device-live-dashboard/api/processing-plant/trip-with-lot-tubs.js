import { getHarvestTripsAndTrucks } from "../../interfaces/db/processing-plant/trips.js";
import { updateLotTubsQc2StatusInDB } from "../../interfaces/db/processing-plant/lot-tubs.js";

export const getTripWithLotTubs = async (request, response) => {
    try {
        const { harvestPlanningId } = request.query;

        if (!harvestPlanningId) {
            return response.status(400).send({ error: "Missing required query param harvestPlanningId" });
        }

        // Use provided SQL to join harvest_planning, trips, and trucks
        const rows = await getHarvestTripsAndTrucks(harvestPlanningId);

        // Structure response: one harvest object, array of trips (with truck info)
        let harvest = null;
        const trips = [];
        for (const row of rows) {
            if (!harvest) {
                harvest = {
                    harvestPlanningId: row.harvest_planning_id,
                    farmId: row.farm_id,
                    pondId: row.pond_id,
                    pondName: row.pond_name,
                    cropId: row.crop_id,
                    cropName: row.crop_name,
                    lotId: row.lot_id,
                    harvestDate: row.harvest_date,
                    harvestTime: row.harvest_time,
                    currentDoc: row.current_doc,
                    currentBiomass: row.current_biomass,
                    currentAbw: row.current_abw,
                    projectedDoc: row.projected_doc,
                    projectedBiomass: row.projected_biomass,
                    projectedAbw: row.projected_abw,
                    reason: row.reason,
                    status: row.status,
                    createdAt: row.hp_created_at,
                    updatedAt: row.hp_updated_at
                };
            }
            if (row.truck_id) {
                trips.push({
                    tripId: row.trip_id,
                    truckId: row.truck_id,
                    truckNumber: row.truck_number,
                    qrcode: row.qrcode,
                    tubCount: row.tubcount,
                    tripStartTime: row.trip_start_time,
                    status: row.status
                });
            }
        }
        return response.status(200).send({ harvest, trips });

    } catch (error) {
        return response.status(400).send("Internal server error");
    }
};





export const updateLotTubsQc2Status = async (request, response) => {
    try {
        const { lotTubIds } = request.body;
        if (!Array.isArray(lotTubIds) || lotTubIds.length === 0) {
            return response.status(400).send({ error: "Missing or invalid lotTubIds array" });
        }
        const updatedRows = await updateLotTubsQc2StatusInDB(lotTubIds);
        return response.status(200).send({ updated: updatedRows });
    } catch (error) {
        return response.status(400).send("Internal server error");
    }
};
