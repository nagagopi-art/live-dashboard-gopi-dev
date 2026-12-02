import { createTruckToDB, deleteTruckFromDB, getTrucksFromDB, updateTruckToDB } from "../../interfaces/db/processing-plant/trucks.js";
import { notifyUpdateConfig } from "../../interfaces/rpc.js";

export const createTruck = async (request, response) => {
    try {
        const { id, truckNumber, deviceId } = request.body;

        if (!truckNumber) {
            return response.status(400).send({ error: "Missing required field truckNumber" });
        }

        let truck;
        if (id) {
            truck = await updateTruckToDB(id, truckNumber, deviceId);
        } else {
            const domain = String(process.env.DOMAIN || '').trim().toLowerCase();
            const farmId = domain === 'jazadco'
                ? 'KxT8bnqBCDXK4M2clWPWk'
                : domain === 'nextvue'
                    ? 'bf174e3f-5279-484c-a1ba-3d9b4463577f'
                    : null;

            truck = await createTruckToDB(truckNumber, deviceId, farmId);
        }

        if(!!deviceId) {
            await notifyUpdateConfig([deviceId], "updateConfig");
        }

        return response.status(200).send({ message: "success", data: truck });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTrucks = async (request, response) => {
    try {
        const { id, truckNumber } = request.query;
        const data = await getTrucksFromDB(id, truckNumber);
        
        // Check if querying by id and if truck is already assigned
        if (id && data.length > 0) {
            const truck = data[0];
            if (truck.currentTripId !== null || truck.currentPlanId !== null) {
                // Check trip status - allow if trip is in progress (started, atfarm, returning)
                const allowedStatuses = ['started', 'atfarm', 'returning'];
                if (truck.tripStatus && allowedStatuses.includes(truck.tripStatus)) {
                    // Trip is in progress, allow scanning
                    return response.status(200).send(data);
                }
                
                // Trip is completed or no trip status - raise error
                return response.status(400).send({ 
                    error: `This truck is assigned to another lot (${truck.lotId}), so choose another one`
                });
            }
        }
        
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const deleteTruck = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ error: "Missing required param id" });
        }

        await deleteTruckFromDB(id);
        return response.status(200).send({ message: "success" });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
