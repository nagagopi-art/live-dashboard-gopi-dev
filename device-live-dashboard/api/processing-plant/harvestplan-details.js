import { pool } from "../../interfaces/db/db_context.js";
const { getHarvestPlanFullDetailsFromDB, getHarvestPlanFullDetailsV2FromDB } = await import("../../interfaces/db/processing-plant/harvest-planning.js");

export const getHarvestPlanFullDetails = async (request, response) => {
    try {
        const { harvestPlanningId } = request.query;
        const data = await getHarvestPlanFullDetailsFromDB(harvestPlanningId);
        if (!data || (Array.isArray(data) && data.length === 0)) {
            return response.status(404).send({ error: "Harvest planning not found" });
        }
        // Helper to remove null qc1check and reorder keys
        const formatPlan = plan => {
            if (Array.isArray(plan.lot_tubs)) {
                plan.lot_tubs = plan.lot_tubs.map(tub => {
                    // Remove qc1check if all temperature values are null
                    if (tub.qc1check &&
                        tub.qc1check.level1_temp === null &&
                        tub.qc1check.level2_temp === null &&
                        tub.qc1check.level3_temp === null) {
                        delete tub.qc1check;
                    }
                    // Remove qc2_check if it is null
                    if (tub.qc2_check === null) {
                        delete tub.qc2_check;
                    }
                    return tub;
                });
            }
            // Remove trips from the plan
            const {
                trips, // remove
                qc1completed, qc2completed, avg_percent_defect, qc1_temp_stats,
                moved_to_frozen, moved_to_chilled,
                ...rest
            } = plan;
            return {
                qc1completed,
                qc2completed,
                avg_percent_defect,
                qc1_temp_stats,
                moved_to_frozen,
                moved_to_chilled,
                ...rest
            };
        };
        if (Array.isArray(data)) {
            return response.status(200).send(data.map(formatPlan));
        } else {
            return response.status(200).send(formatPlan(data));
        }
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};



export const getHarvestPlanFullDetailsV2 = async (request, response) => {
    try {
        const { harvestPlanningId } = request.query;
        const data = await getHarvestPlanFullDetailsV2FromDB(harvestPlanningId);
        if (!data || (Array.isArray(data) && data.length === 0)) {
            return response.status(404).send({ error: "Harvest planning not found" });
        }
        const formatPlan = plan => {
            const {
                qc1completed, qc2completed, avg_percent_defect, qc1_temp_stats, trip_details,
                ...rest
            } = plan;
            return {
                qc1completed,
                qc2completed,
                avg_percent_defect,
                qc1_temp_stats,
                trip_details,
                ...rest
            };
        };
        if (Array.isArray(data)) {
            return response.status(200).send(data.map(formatPlan));
        } else {
            return response.status(200).send(formatPlan(data));
        }
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
