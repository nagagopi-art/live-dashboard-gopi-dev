import { createTubToDB, deleteTubFromDB, getTubsFromDB, updateTubToDB } from "../../interfaces/db/processing-plant/tubs.js";

export const createTub = async (request, response) => {
    try {
        const { id, tubNumber, rfid, epc } = request.body;

        if (!tubNumber) {
            return response.status(400).send({ error: "Missing required fields tubNumber" });
        }

        let tub;
        if (id) {
            tub = await updateTubToDB(id, tubNumber, rfid, epc);
        } else {
            tub = await createTubToDB(tubNumber, rfid, epc);
        }

        return response.status(200).send({ message: "success", data: tub });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTubs = async (request, response) => {
    try {
        const { id, tubNumber, qrcode } = request.query;
        const data = await getTubsFromDB(id, tubNumber, qrcode);
        
        // Check if querying by id and if tub is already assigned
        if (id && data.length > 0) {
            const tub = data[0];
            if (tub.currentTripId !== null || tub.currentPlanId !== null) {
                // Check trip status - allow if trip is in progress (started, atfarm, returning)
                const allowedStatuses = ['started', 'atfarm', 'returning'];
                if (tub.tripStatus && allowedStatuses.includes(tub.tripStatus)) {
                    // Trip is in progress, allow scanning
                    return response.status(200).send(data);
                }
                
                // Trip is completed or no trip status - raise error
                return response.status(400).send({ 
                    error: `This tub is assigned to another lot (${tub.lotId}), so choose another one`
                });
            }
        }
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const deleteTub = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ error: "Missing required param id" });
        }

        await deleteTubFromDB(id);
        return response.status(200).send({ message: "success" });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
