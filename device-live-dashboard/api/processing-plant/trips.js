import { createTripToDB, updateTripToDB, getTripStatsForHarvestPlanning, getTripByIdFromDB, updateTripHarvestPlanningIdToDB,updateTripHarvestPlanningIdv2ToDB, getTripStatsExtendedFromDB, getTruckAndPlanDataForRPC, getTripsWithQcStatusFromDB, getTripTrackingReadingsFromDB, getLatestTripTrackingReadingsForAllTrucksFromDB, getTruckTripsByDateRangeFromDB } from "../../interfaces/db/processing-plant/trips.js";
import { insertLotTubsBulkToDB, updateTruckCurrentTripAndPlan, updateTubsCurrentTripAndPlan } from "../../interfaces/db/processing-plant/lot-tubs.js";
import { pool } from "../../interfaces/db/db_context.js";
import { callRPCMethod } from "../../interfaces/rpc.js";
import { processTripTrackingPacket } from "../../interfaces/db/processing-plant/trip_tracking_packet_processing.js";

// Current time as an IST (+05:30) ISO-like string, matching the format the
// trip-tracking sync worker writes for status timeline entries
// (e.g. "2026-06-11T13:15:56.879+05:30").
const nowInIST = () => {
    const istMs = Date.now() + 5.5 * 60 * 60 * 1000;
    return new Date(istMs).toISOString().replace("Z", "+05:30");
};
// Adding assinged status
const allowedStatuses = [
    "assigned",
    "started",
    "atfarm",
    "returning",
    "completed",
];

// Status flow sequence - adding assigned validation
const statusFlow = {
    "assigned": ["started"],
    "started": ["atfarm"],
    "atfarm": ["returning"],
    "returning": ["completed"],
    "completed": [] // No further transitions allowed
};

// Helper: Validate status
const validateStatus = (status, isUpdate) => {
    const isValid = status && allowedStatuses.includes(status);
    if (!isUpdate && !isValid) {
        return { error: "Invalid or missing status", allowedStatuses };
    }
    if (isUpdate && status && !isValid) {
        return { error: "Invalid status value", allowedStatuses };
    }
    return null;
};

// Helper: Validate status flow
const validateStatusFlow = (currentStatus, newStatus) => {
    if (!currentStatus || !newStatus) {
        return null; // No validation if status is not being changed
    }

    if (currentStatus === newStatus) {
        return null; // Same status is allowed
    }

    const allowedNextStatuses = statusFlow[currentStatus];

    if (!allowedNextStatuses) {
        return { error: `Invalid current status: ${currentStatus}` };
    }

    if (allowedNextStatuses.length === 0) {
        return { error: `Trip is already completed. No further status changes allowed.` };
    }

    if (!allowedNextStatuses.includes(newStatus)) {
        return {
            error: `Invalid status transition from '${currentStatus}' to '${newStatus}'. Expected next status: ${allowedNextStatuses.join(' or ')}`,
            currentStatus,
            attemptedStatus: newStatus,
            allowedNextStatuses
        };
    }

    return null;
};

// Helper: Check for duplicate tub numbers
const findDuplicateTubs = (listOfTubs) => {
    const tubNumberCounts = {};
    const duplicates = [];

    listOfTubs.forEach(tub => {
        if (tub.tubNumber) {
            tubNumberCounts[tub.tubNumber] = (tubNumberCounts[tub.tubNumber] || 0) + 1;
            if (tubNumberCounts[tub.tubNumber] === 2) {
                duplicates.push(tub.tubNumber);
            }
        }
    });

    return duplicates;
};

// Helper: Calculate soft pieces percentage
const calculateSoftPiecesPercentage = (shrimps, softPieces) => {
    if (typeof shrimps === 'number' && typeof softPieces === 'number') {
        if (shrimps === 0) {
            return 0;
        }
        return (softPieces / shrimps) * 100;
    }
    return null;
};

// Helper: Update trip tracking
const updateTripTracking = async (tripId, status, timestamp = null) => {
    const time = timestamp || `to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS.MS"+05:30"')`;
    const timeValue = timestamp ? `$3::text` : time;

    await pool.query(`
        UPDATE processing_plant.trips
        SET trip_tracking = CASE
            WHEN NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(trip_tracking) elem WHERE elem->>'status' = $2
            )
            THEN trip_tracking || jsonb_build_object('status', $2, 'time', ${timeValue})
            ELSE trip_tracking
        END
        WHERE id = $1
    `, timestamp ? [tripId, status, timestamp] : [tripId, status]);
};

export const createOrUpdateTripv2 = async (request, response) => {
    try {
        const {
            id = null,
            truckId,
            status,
            tripStartTime = null,
            harvestPlanningId = null,
            tubcount = null,
            remarks,
            additionalremarks,
            no_of_shrimps_taken = null,
            no_of_soft_pieces = null,
            isremarksupdate = null,
            qc1_status = null,
            qc2_status = null,
            empty_tubs = null,
            waterlevel = null,
            no_shrimps = false,
        } = request.body;

        const isUpdate = !!id;

        // Validate status
        const statusError = validateStatus(status, isUpdate);
        if (statusError) {
            return response.status(400).send(statusError);
        }

        // Calculate soft pieces percentage
        const soft_pieces_percentage = (no_of_shrimps_taken == null && no_of_soft_pieces == null)
            ? 0
            : calculateSoftPiecesPercentage(no_of_shrimps_taken, no_of_soft_pieces);

        const hasRemarks = Object.prototype.hasOwnProperty.call(request.body, 'remarks');
        const hasAdditionalRemarks = Object.prototype.hasOwnProperty.call(request.body, 'additionalremarks');

        const remarksArray = remarks
            ? (Array.isArray(remarks) ? remarks : [remarks])
            : [];

        // =========================
        // CREATE TRIP
        // =========================
        if (!isUpdate) {

            if (!harvestPlanningId) {
                return response.status(400).send({
                    error: "Missing required field harvestPlanningId for create"
                });
            }

            if (!truckId) {
                return response.status(400).send({
                    error: "Missing required field truckId for create"
                });
            }

            // Check if previous trip is completed
            const { rows: lastTrips } = await pool.query(
                `
                SELECT status
                FROM processing_plant.trips
                WHERE truck_id = $1
                ORDER BY created_at DESC
                LIMIT 1
                `,
                [truckId]
            );

            if (lastTrips.length > 0) {
                const lastStatus = lastTrips[0].status;
                if (['started', 'atfarm', 'returning'].includes(lastStatus)) {
                    return response.status(400).send({
                        error: "Cannot create new trip: previous trip for this truck is not completed."
                    });
                }
            }

            // Prepare trip tracking
            const trip_tracking = status === 'started'
                ? [{ status: 'started', time: new Date().toISOString() }]
                : [];

            // Create trip
            const payload = {
                truckId,
                status,
                tripStartTime,
                harvestPlanningId,
                tubcount,
                remarks: remarksArray,
                additionalremarks,
                no_of_shrimps_taken,
                no_of_soft_pieces,
                soft_pieces_percentage,
                isremarksupdate,
                qc1_status,
                qc2_status,
                empty_tubs,
                waterlevel,
                no_shrimps,
                trip_tracking: JSON.stringify(trip_tracking)
            };

            const trip = await createTripToDB(payload);

            // Update trip tracking
            if (status === 'started') {
                await updateTripTracking(trip.id, status, trip_tracking[0].time);
            }

            // Update truck current trip & plan
            await updateTruckCurrentTripAndPlan(truckId, trip.id, harvestPlanningId);

            // Send RPC update to truck if device exists
            const rpcData = await getTruckAndPlanDataForRPC(truckId, harvestPlanningId);
            const deviceId = rpcData?.device_id;

            if (deviceId) {
                await callRPCMethod(
                    [deviceId],
                    "setPondData",
                    {
                        pondName: rpcData?.pond_name || "",
                        pondId: rpcData?.pond_id || "",
                        planId: harvestPlanningId
                    }
                );
            }

            return response.status(200).send({ message: "success", data: trip });
        }

        // =========================
        // UPDATE TRIP
        // =========================
        if (status) {
            const currentTrip = await getTripByIdFromDB({ id });
            if (!currentTrip) {
                return response.status(404).send({ error: "Trip not found" });
            }

            const flowError = validateStatusFlow(currentTrip.status, status);
            if (flowError) {
                return response.status(400).send(flowError);
            }

            await updateTripTracking(id, status);
        }

        // Prepare update payload with all fields
        const updatePayload = {
            truckId,
            status,
            tripStartTime,
            harvestPlanningId,
            tubcount,
            no_of_shrimps_taken,
            no_of_soft_pieces,
            soft_pieces_percentage,
            isremarksupdate,
            qc1_status,
            qc2_status,
            empty_tubs,
            waterlevel,
            no_shrimps,
        };

        const explicitNullFields = new Set();

        if (hasRemarks) {
            if (remarks === null) {
                updatePayload.remarks = null;
                explicitNullFields.add('remarks');
            } else {
                updatePayload.remarks = remarksArray;
            }
        }

        if (hasAdditionalRemarks) {
            updatePayload.additionalremarks = additionalremarks;
            if (additionalremarks === null) {
                explicitNullFields.add('additionalremarks');
            }
        }

        // Remove null/undefined fields from payload
        Object.keys(updatePayload).forEach(key => {
            if (updatePayload[key] === undefined) {
                delete updatePayload[key];
            }
            if (updatePayload[key] === null && !explicitNullFields.has(key)) {
                delete updatePayload[key];
            }
        });

        const trip = await updateTripToDB(id, updatePayload);

        // Clear truck data if trip completed
        if (status === 'completed' && trip.truckId) {
            await pool.query(
                `
                UPDATE processing_plant.trucks
                SET current_trip_id = NULL,
                    current_plan_id = NULL
                WHERE id = $1
                `,
                [trip.truckId]
            );

            const rpcData = await getTruckAndPlanDataForRPC(trip.truckId, harvestPlanningId);
            const deviceId = rpcData?.device_id;

            if (deviceId) {
                await callRPCMethod([deviceId], "resetPondData", {});
            }
        }

        return response.status(200).send({ message: "success", data: trip });

    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


// =========================
// V3: Create trip (create-only). Same as createOrUpdateTripv2's create branch,
// except the trip is created with status 'assigned' (not 'started').
// =========================
export const createTripv3 = async (request, response) => {
    try {
        const {
            truckId,
            tripStartTime = null,
            harvestPlanningId = null,
            tubcount = null,
            remarks,
            additionalremarks,
            no_of_shrimps_taken = null,
            no_of_soft_pieces = null,
            isremarksupdate = null,
            qc1_status = null,
            qc2_status = null,
            empty_tubs = null,
            waterlevel = null,
            no_shrimps = false,
        } = request.body;

        // V3 always creates the trip in the 'assigned' status.
        const createStatus = "assigned";

        const soft_pieces_percentage = (no_of_shrimps_taken == null && no_of_soft_pieces == null)
            ? 0
            : calculateSoftPiecesPercentage(no_of_shrimps_taken, no_of_soft_pieces);

        const remarksArray = remarks
            ? (Array.isArray(remarks) ? remarks : [remarks])
            : [];

        if (!harvestPlanningId) {
            return response.status(400).send({
                error: "Missing required field harvestPlanningId for create"
            });
        }

        if (!truckId) {
            return response.status(400).send({
                error: "Missing required field truckId for create"
            });
        }

        // Check if previous trip is completed
        const { rows: lastTrips } = await pool.query(
            `
            SELECT status
            FROM processing_plant.trips
            WHERE truck_id = $1
            ORDER BY created_at DESC
            LIMIT 1
            `,
            [truckId]
        );

        if (lastTrips.length > 0) {
            const lastStatus = lastTrips[0].status;
            if (['started', 'atfarm', 'returning'].includes(lastStatus)) {
                return response.status(400).send({
                    error: "Cannot create new trip: previous trip for this truck is not completed."
                });
            }
        }
        const trip_tracking = [{ status: createStatus, time: nowInIST() }];

        // Create trip
        const payload = {
            truckId,
            status: createStatus,
            tripStartTime,
            harvestPlanningId,
            tubcount,
            remarks: remarksArray,
            additionalremarks,
            no_of_shrimps_taken,
            no_of_soft_pieces,
            soft_pieces_percentage,
            isremarksupdate,
            qc1_status,
            qc2_status,
            empty_tubs,
            waterlevel,
            no_shrimps,
            trip_tracking: JSON.stringify(trip_tracking)
        };

        const trip = await createTripToDB(payload);

        // Update truck current trip & plan
        await updateTruckCurrentTripAndPlan(truckId, trip.id, harvestPlanningId);
        const rpcData = await getTruckAndPlanDataForRPC(truckId, harvestPlanningId);
        const deviceId = rpcData?.device_id;

        if (deviceId) {
            await callRPCMethod([deviceId], "updateConfig", {});
        }

        return response.status(200).send({ message: "success", data: trip });

    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createTripTrackingReadingsV3 = async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object' || reqData === null) {
            return response.status(400).send('Post body should be of type object');
        }

        const { deviceId, epoch } = reqData;
        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields, deviceId, epoch');
        }

        const serverEpoch = Math.round((new Date()).getTime() / 1000);
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from trip device : ${deviceId}`);
            return response.status(200).send({
                statusCode: 200,
                statusMsg: "success.",
                serverEpoch
            });
        }
        await processTripTrackingPacket(reqData);

        return response.status(200).send({
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTripTrackingReadings = async (request, response) => {
    try {
        const { tripId } = request.query;

        if (!tripId) {
            return response.status(400).send({ error: "Missing required query param tripId" });
        }

        const readings = await getTripTrackingReadingsFromDB(tripId);

        return response.status(200).send(readings);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


// Returns the latest trip-tracking packet for every truck that has a device_id.
export const getLatestTripTrackingReadingsForAllTrucks = async (request, response) => {
    try {
        const readings = await getLatestTripTrackingReadingsForAllTrucksFromDB();
        return response.status(200).send(readings);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const createOrUpdateTrip = async (request, response) => {
    try {
        const {
            id = null,
            truckId,
            status,
            tripStartTime = null,
            harvestPlanningId = null,
            listOfTubs = [],
            waterlevel = null
        } = request.body;

        const isUpdate = !!id;

        // Validate status
        const statusError = validateStatus(status, isUpdate);
        if (statusError) {
            return response.status(400).send(statusError);
        }

        // CREATE TRIP
        if (!isUpdate) {
            // Validate required fields
            if (!harvestPlanningId || !Array.isArray(listOfTubs) || listOfTubs.length === 0) {
                return response.status(400).send({
                    error: "Missing required field harvestPlanningId or listOfTubs for create"
                });
            }
            if (!truckId) {
                return response.status(400).send({ error: "Missing required field truckId for create" });
            }

            // Check for duplicate tubs
            const duplicates = findDuplicateTubs(listOfTubs);
            if (duplicates.length > 0) {
                return response.status(400).send({
                    error: `Duplicate tub number(s) detected: ${duplicates.join(', ')}. These tubs were scanned multiple times. Please remove duplicates.`,
                    duplicateTubs: duplicates
                });
            }

            // Check if previous trip is completed
            const { rows: lastTrips } = await pool.query(
                `SELECT status FROM processing_plant.trips WHERE truck_id = $1 ORDER BY created_at DESC LIMIT 1`,
                [truckId]
            );
            if (lastTrips.length > 0) {
                const lastStatus = lastTrips[0].status;
                if (['started', 'atfarm', 'returning'].includes(lastStatus)) {
                    return response.status(400).send({
                        error: "Cannot create new trip: previous trip for this truck is not completed."
                    });
                }
            }

            // Prepare trip tracking
            const trip_tracking = status === 'started'
                ? [{ status: 'started', time: new Date().toISOString() }]
                : [];

            // Create trip
            const payload = {
                truckId,
                status,
                tripStartTime,
                tubcount: listOfTubs.length,
                harvestPlanningId,
                waterlevel,
                trip_tracking: JSON.stringify(trip_tracking)
            };
            const trip = await createTripToDB(payload);

            // Update trip tracking in DB
            if (status) {
                await updateTripTracking(trip.id, status, trip_tracking[0]?.time);
            }

            // Insert tubs
            const tubEntries = listOfTubs.map(tub => ({
                tubId: tub.tubId,
                tubNumber: tub.tubNumber,
                remarks: tub.remarks || null,
                additionalremarks: tub.additionalremarks || null,
                no_of_shrimps_taken: tub.no_of_shrimps_taken || null,
                no_of_soft_pieces: tub.no_of_soft_pieces || null
            }));
            await insertLotTubsBulkToDB({ harvestPlanningId, tripId: trip.id, tubEntries });

            // Update truck and tubs
            await updateTruckCurrentTripAndPlan(truckId, trip.id, harvestPlanningId);
            const tubIds = listOfTubs.map(tub => tub.tubId);
            await updateTubsCurrentTripAndPlan(tubIds, trip.id, harvestPlanningId);

            // Send RPC update to truck if it has a deviceId
            const rpcData = await getTruckAndPlanDataForRPC(truckId, harvestPlanningId);
            
            const deviceId = rpcData?.device_id;
            if (deviceId) {
                const pondName = rpcData?.pond_name || "";
                const pondId = rpcData?.pond_id || "";

                await callRPCMethod([deviceId], "setPondData",
                    {
                        "pondName": pondName,
                        "pondId": pondId,
                        "planId": harvestPlanningId
                    }
                );
            }

            return response.status(200).send({ message: "success", data: trip });
        }

        // UPDATE TRIP
        // Get current trip status to validate flow
        if (status) {
            const currentTrip = await getTripByIdFromDB({ id });
            if (!currentTrip) {
                return response.status(404).send({ error: "Trip not found" });
            }

            // Validate status flow
            const flowError = validateStatusFlow(currentTrip.status, status);
            if (flowError) {
                return response.status(400).send(flowError);
            }
        }


        const updatePayload = { ...request.body };

        // Update trip tracking
        if (status) {
            await updateTripTracking(id, status);
        }

        const trip = await updateTripToDB(id, updatePayload);

        // Update lot_tubs if listOfTubs is provided
        if (Array.isArray(listOfTubs) && listOfTubs.length > 0) {
            const { updateLotTubsFieldsToDB } = await import("../../interfaces/db/processing-plant/lot-tubs.js");

            const tubUpdates = listOfTubs.map(tub => ({
                trip_id: id,
                tub_number: tub.tubNumber || tub.tub_number,
                remarks: tub.remarks,
                additionalremarks: tub.additionalremarks,
                no_of_shrimps_taken: tub.no_of_shrimps_taken,
                no_of_soft_pieces: tub.no_of_soft_pieces
            }));

            await updateLotTubsFieldsToDB(tubUpdates);
        }

        // Clear truck data if trip completed
        if (status === 'completed' && trip.truckId) {
            await pool.query(
                `UPDATE processing_plant.trucks SET current_trip_id = NULL, current_plan_id = NULL WHERE id = $1`,
                [trip.truckId]
            );

            // Send RPC update to truck if it has a deviceId
            const rpcData = await getTruckAndPlanDataForRPC(truckId, harvestPlanningId);
            
            const deviceId = rpcData?.device_id;
            if (deviceId) {
                await callRPCMethod([deviceId], "resetPondData", {});
            }
        }

        return response.status(200).send({ message: "success", data: trip });

    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTripById = async (request, response) => {
    try {
        const { id, harvestPlanningId, truckId, truckNumber } = request.query;

        // If harvestPlanningId is present, return aggregate stats
        if (harvestPlanningId) {
            const stats = await getTripStatsForHarvestPlanning(harvestPlanningId);
            return response.status(200).send(stats);
        }

        // Default: return trip by id, truckId, or truckNumber
        if (!id && !truckId && !truckNumber) {
            return response.status(400).send({ error: "Missing trip id, truckId, or truckNumber" });
        }
        const trip = await getTripByIdFromDB({ id, truckId, truckNumber });
        if (!trip) {
            return response.status(404).send({ error: "Trip not found" });
        }
        // All new fields are already returned by getTripByIdFromDB
        return response.status(200).send(trip);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTripStatsExtended = async (request, response) => {
    try {
        const { harvestPlanningId } = request.query;
        const stats = await getTripStatsExtendedFromDB(harvestPlanningId);
        return response.status(200).send(stats);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const updateTripHarvestPlanningId = async (request, response) => {
    try {
        const { tripId, harvestPlanningId } = request.body;

        // Validate required fields
        if (!tripId || !harvestPlanningId) {
            return response.status(400).send({
                error: "Missing required fields: tripId and harvestPlanningId are required"
            });
        }

        // Validate tripId is a number
        if (typeof tripId !== 'number' || tripId <= 0) {
            return response.status(400).send({
                error: "Invalid tripId: must be a positive number"
            });
        }

        // Validate harvestPlanningId is a number
        if (typeof harvestPlanningId !== 'number' || harvestPlanningId <= 0) {
            return response.status(400).send({
                error: "Invalid harvestPlanningId: must be a positive number"
            });
        }

        // Update harvestPlanningId across all related tables
        const updatedTrip = await updateTripHarvestPlanningIdToDB(tripId, harvestPlanningId);

        return response.status(200).send({
            message: "Harvest planning ID updated successfully",
            data: updatedTrip
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};



export const updateTripHarvestPlanningIdv2 = async (request, response) => {
    try {
        const { tripId, harvestPlanningId } = request.body;

        // Validate required fields
        if (!tripId || !harvestPlanningId) {
            return response.status(400).send({
                error: "Missing required fields: tripId and harvestPlanningId are required"
            });
        }

        // Validate tripId is a number
        if (typeof tripId !== 'number' || tripId <= 0) {
            return response.status(400).send({
                error: "Invalid tripId: must be a positive number"
            });
        }

        // Validate harvestPlanningId is a number
        if (typeof harvestPlanningId !== 'number' || harvestPlanningId <= 0) {
            return response.status(400).send({
                error: "Invalid harvestPlanningId: must be a positive number"
            });
        }

        // Update harvestPlanningId across all related tables
        const updatedTrip = await updateTripHarvestPlanningIdv2ToDB(tripId, harvestPlanningId);

        return response.status(200).send({
            message: "Harvest planning ID updated successfully",
            data: updatedTrip
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTripsWithQcStatus = async (request, response) => {
    try {
        const { harvestPlanningId, qc1Status, qc2Status } = request.query;
        
        const qc1Bool = qc1Status !== undefined ? qc1Status === 'true' : undefined;
        const qc2Bool = qc2Status !== undefined ? qc2Status === 'true' : undefined;
        
        const trips = await getTripsWithQcStatusFromDB(
            harvestPlanningId ? parseInt(harvestPlanningId) : undefined,
            qc1Bool,
            qc2Bool
        );
        
        return response.status(200).send(trips);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTruckTripsByDateRange = async (request, response) => {
    try {
        const { truckId, startDate, endDate } = request.query;

        if (!truckId) {
            return response.status(400).send({ error: "Missing required query param truckId" });
        }
        if (!startDate || !endDate) {
            return response.status(400).send({ error: "Missing required query params startDate and endDate" });
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return response.status(400).send({ error: "startDate and endDate must be in YYYY-MM-DD format" });
        }
        if (startDate > endDate) {
            return response.status(400).send({ error: "startDate cannot be after endDate" });
        }

        const trips = await getTruckTripsByDateRangeFromDB(truckId, startDate, endDate);

        return response.status(200).send({
            truckId,
            startDate,
            endDate,
            total_trips: trips.length,
            trips
        });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};