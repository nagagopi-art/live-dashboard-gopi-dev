import { deleteHarvestPlanningDataFromDB } from "../../interfaces/db/processing-plant/delete-harvest.js";

export const deleteHarvestPlanningData = async (request, response) => {
    try {
        const { harvestPlanningId, exceptpondname, exceptPondNames } = request.query;

        const rawExceptPondNames = exceptpondname ?? exceptPondNames;

        const exceptPondNamesArray = rawExceptPondNames
            ? String(rawExceptPondNames)
                .split(',')
                .map(s => s.trim())
                .filter(Boolean)
            : null;

        const result = await deleteHarvestPlanningDataFromDB({
            harvestPlanningId: harvestPlanningId || null,
            exceptPondNames: exceptPondNamesArray
        });
        
        const message = harvestPlanningId
            ? "Successfully deleted harvest planning data"
            : (exceptPondNamesArray && exceptPondNamesArray.length > 0)
                ? "Successfully deleted harvest planning data (excluding specified pond_name)"
                : "Successfully deleted all harvest planning data";
        
        return response.status(200).send({ 
            message, 
            data: result 
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
