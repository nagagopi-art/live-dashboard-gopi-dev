import { createHarvestPlanningToDB, getGradesFromDB, getHarvestPlanningListFromDB, getHarvestPlanningListV2FromDB, getHarvestPlanningListWithCountDistributionFromDB, getHarvestPlanningListWithCountDistributionV2FromDB, getHarvestPlanningStatusByIdFromDB, insertHarvestPlanningCountDistributionToDB, insertPlanningStatusLogToDB, updateHarvestPlanningToDB, getActiveHarvestLotsFromDB, getHarvestPlanningStatusCountsFromDB, updateHarvestPlanningByIdDB, clearPlanAssignmentsDB, getActiveLotsFromDB, getActiveLotsV2FromDB, getCompletedHarvestLotsFromDB, deleteHarvestPlanningRowByIdFromDB } from "../../interfaces/db/processing-plant/harvest-planning.js";
import { removeHarvestRequestFlagsFromCrop } from "../../interfaces/db/shrimp.js";

const getLotNumberByPondName = (pondNameRaw) => {
    const pondName = String(pondNameRaw ?? '').trim().toLowerCase();
    const match = pondName.match(/^[^a-z0-9]*([a-z])/);
    const code = match?.[1] ?? null;
    console.log(`🔍 getLotNumberByPondName: pondName="${pondName}", match="${match}", code="${code}"`);
    
    if (code === 'h' || code === 'i' || code === 'j') {
        console.log(`📊 Lot number: 2 (code ${code} in group 2)`);
        return 2;
    }
    if (code === 'a' || code === 'b' || code === 'c' || code === 'd' || code === 'e' || code === 'f' || code === 'g' || code === 'x') {
        console.log(`📊 Lot number: 1 (code ${code} in group 1)`);
        return 1;
    }
    console.log(`📊 Lot number: 1 (default, code ${code})`);
    return 1;
};

export const createHarvestPlanning = async (request, response) => {
    try {
        const {
            id = null,
            farmId,
            pondId,
            pondName = "",
            cropId,
            cropName = "",
            userId,
            lotId = null,
            harvestDate,
            harvestTime,
            current_doc,
            current_biomass,
            current_abw,
            projectedDoc = null,
            projectedBiomass = null,
            projectedAbw = null,
            gateLiftEpoch = null,
            gateLiftEpochDate = null,
            harvestStartTime = null,
            is_trips_active = true,
            is_packing_completed = false,
            is_qc_completed = false,
            is_partial_harvest = false,
            reason = "",
            status = "harvestPlanned",
            harvest_duration = null,
            countDistribution = [],
        } = request.body;

        const allowedStatuses = [
            "harvestPlanned",
            "activeHarvest",
            "completed",
            "acknowledged",
            "haltHarvest"
        ];

        const isActiveHarvestUpdate = id && status === 'activeHarvest';
        
        console.log(`🔍 Lot Gen Check: id=${id}, status=${status}, lotId=${lotId}, isActiveHarvestUpdate=${isActiveHarvestUpdate}`);

        if (!isActiveHarvestUpdate && (!status || !allowedStatuses.includes(status))) {
            return response.status(400).send({
                error: "Invalid or missing status",
                allowedStatuses,
            });
        }

        // Generate lotId for activeHarvest updates only (not for new creation)
        const shouldGenerateLotId = isActiveHarvestUpdate && (!lotId || String(lotId).trim() === "");
        
        console.log(`🏭 Should generate lot ID: ${shouldGenerateLotId}`);
        
        if (shouldGenerateLotId) {
            const now = new Date();
            const dateStr = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
            const { pool } = await import("../../interfaces/db/db_context.js");

            let fetchedPondName = pondName;
            if (id && (!pondName || pondName.trim() === "")) {
                const pondResult = await pool.query(
                    `SELECT pond_name FROM processing_plant.harvest_planning WHERE id = $1`,
                    [id]
                );
                if (pondResult.rows.length > 0) {
                    fetchedPondName = pondResult.rows[0].pond_name;
                }
            }

            const nextNum = getLotNumberByPondName(fetchedPondName);
            const generatedLotId = `JSF ${String(nextNum).padStart(2, '0')} ${dateStr} ${fetchedPondName}`;
            console.log(`🏭 Final lot generation: pondName="${fetchedPondName}", nextNum=${nextNum}, lotId="${generatedLotId}"`);
            
            // Always use the generated lot ID (allow duplicates for same pond on same day)
            request.body.lotId = generatedLotId;
        }

        let plan;
        let harvestPlanningId;
        let previousStatus = null;

        // -------------------------------------------------------------------------------------------------------
        //                                UPDATE FLOW (id present)
        // -------------------------------------------------------------------------------------------------------
        if (id) {
            const existingPlan = await getHarvestPlanningStatusByIdFromDB(id);

            // Active harvest time validation
            if (status === 'activeHarvest' && existingPlan) {
                const { gateLiftEpochDate, harvestDuration } = existingPlan;

                if (gateLiftEpochDate && harvestDuration) {
                    const gateLifeDate = new Date(gateLiftEpochDate);
                    const allowedEndTime = new Date(gateLifeDate.getTime() + harvestDuration * 60 * 1000);
                    const currentTime = new Date();

                    if (currentTime <= allowedEndTime) {
                        const totalRemainingMinutes = Math.ceil((allowedEndTime - currentTime) / (60 * 1000));
                        const remainingHours = Math.floor(totalRemainingMinutes / 60);
                        const remainingMinutes = totalRemainingMinutes % 60;

                        return response.status(400).send({
                            error: `Water level reducing. You can start harvest after ${remainingHours} hours ${remainingMinutes} mins.`,
                            allowedEndTime: allowedEndTime.toISOString(),
                            currentTime: currentTime.toISOString()
                        });
                    }
                }
            }

            previousStatus = existingPlan?.status || null;

            // --------------------------------------------------------
            // 🔥 FIXED: UPDATE ANY FIELD SENT IN PAYLOAD
            // --------------------------------------------------------
            const updatePayload = {
                ...request.body
            };

            // Validation: Check if any trips are not completed before setting is_trips_active = false
            if (updatePayload.is_trips_active === false || updatePayload.is_trips_active === 'false') {
                const { pool } = await import("../../interfaces/db/db_context.js");
                const tripsResult = await pool.query(
                    `SELECT COUNT(*) as active_trips_count 
                     FROM processing_plant.trips 
                     WHERE harvest_planning_id = $1 
                     AND status NOT IN ('completed', 'cancelled')`,
                    [id]
                );
                
                const activeTripsCount = parseInt(tripsResult.rows[0].active_trips_count);
                
                if (activeTripsCount > 0) {
                    return response.status(400).send({
                        error: `Cannot set is_trips_active = false. There are ${activeTripsCount} trips with status other than 'completed' or 'cancelled'.`,
                        activeTripsCount: activeTripsCount
                    });
                }
            }

            if (status === "activeHarvest") {
                updatePayload.harvestStartTime = new Date();
            }

            if (gateLiftEpoch !== null && gateLiftEpoch !== undefined) {
                updatePayload.gateLiftEpochDate = new Date();
            }

            plan = await updateHarvestPlanningToDB(id, updatePayload);

            if (!plan) {
                return response.status(404).send({ error: "Harvest plan not found or update failed" });
            }

            harvestPlanningId = plan.id;
        }

        // -------------------------------------------------------------------------------------------------------
        //                                CREATE FLOW (no id)
        // -------------------------------------------------------------------------------------------------------
        else {
            if (!farmId || !pondId || !cropId || !userId || !harvestDate || !harvestTime) {
                return response.status(400).send({
                    error: "Missing required fields: farmId, pondId, cropId, userId, harvestDate, harvestTime",
                });
            }

            plan = await createHarvestPlanningToDB({
                farmId, pondId, pondName, cropId, cropName, userId, lotId,
                harvestDate, harvestTime, current_doc, current_biomass, current_abw,
                projectedDoc, projectedBiomass, projectedAbw,
                gateLiftEpoch, gateLiftEpochDate, reason, status,
                is_packing_completed, is_qc_completed, harvest_duration,
                is_partial_harvest
            });

            harvestPlanningId = plan.id;

            if (countDistribution?.length > 0) {
                await insertHarvestPlanningCountDistributionToDB(harvestPlanningId, countDistribution);
            }
        }

        // Status log
        if (request.body.status !== undefined) {
            await insertPlanningStatusLogToDB(
                harvestPlanningId,
                userId,
                id ? previousStatus : status,
                id ? status : null
            );
        }

        return response.status(200).send({
            message: "success",
            data: plan,
        });

    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getHarvestPlanningList = async (request, response) => {
    try {
        const { farmId, startDate, endDate, statuses, is_trips_active } = request.query;

        let statusList = [];
        if (statuses) {
            statusList = String(statuses)
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s !== "");
        }

        // Parse is_trips_active to boolean if provided
        let isTripsActive = undefined;
        if (is_trips_active !== undefined) {
            isTripsActive = is_trips_active === 'true' || is_trips_active === true;
        }

        const data = await getHarvestPlanningListFromDB(farmId, startDate, endDate, statusList, isTripsActive);
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getHarvestPlanningListV2 = async (request, response) => {
    try {
        const { farmId, startDate, endDate, statuses, is_trips_active } = request.query;

        let statusList = [];
        if (statuses) {
            statusList = String(statuses)
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s !== "");
        }

        // Parse is_trips_active to boolean if provided
        let isTripsActive = undefined;
        if (is_trips_active !== undefined) {
            isTripsActive = is_trips_active === 'true' || is_trips_active === true;
        }

        const data = await getHarvestPlanningListV2FromDB(farmId, startDate, endDate, statusList, isTripsActive);
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const getGrades = async (request, response) => {
    try {
        const data = await getGradesFromDB();
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getHarvestPlanningListWithCountDistribution = async (request, response) => {
    try {
        const { farmId, startDate, endDate, statuses } = request.query;

        let statusList = [];
        if (statuses) {
            statusList = String(statuses)
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s !== "");
        }

        const data = await getHarvestPlanningListWithCountDistributionFromDB(
            farmId,
            startDate,
            endDate,
            statusList
        );
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const getHarvestPlanningListWithCountDistributionV2 = async (request, response) => {
    try {
        const { farmId, startDate, endDate, statuses } = request.query;

        let statusList = [];
        if (statuses) {
            statusList = String(statuses)
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s !== "");
        }

        const data = await getHarvestPlanningListWithCountDistributionV2FromDB(
            farmId,
            startDate,
            endDate,
            statusList
        );
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};


export const getActiveHarvestLots = async (request, response) => {
    try {
        const data = await getActiveHarvestLotsFromDB();
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getHarvestPlanningStatusCounts = async (request, response) => {
    try {
        const data = await getHarvestPlanningStatusCountsFromDB();
        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};



export const updateHarvestPlanning = async (req, res) => {
    const { id } = req.params;
    const { status, lotId } = req.body;

    try {
        const { pool } = await import("../../interfaces/db/db_context.js");
        
        // Check if we're updating to activeHarvest and need to generate a lot ID
        if (status === 'activeHarvest' && (!lotId || String(lotId).trim() === '')) {
            // Get the pond name for the current plan
            const planResult = await pool.query(
                `SELECT pond_name FROM processing_plant.harvest_planning WHERE id = $1`,
                [id]
            );
            
            if (planResult.rows.length > 0) {
                const pondName = planResult.rows[0].pond_name;
                const now = new Date();
                const dateStr = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;

                // Find next available unique lot_id
                let nextNum = getLotNumberByPondName(pondName);
                let generatedLotId;
                let isUnique = false;

                while (!isUnique) {
                    generatedLotId = `JSF ${String(nextNum).padStart(2, '0')} ${dateStr} ${pondName}`;
                    const checkResult = await pool.query(
                        `SELECT 1 FROM processing_plant.harvest_planning WHERE lot_id = $1 AND id != $2`,
                        [generatedLotId, id]
                    );
                    if (checkResult.rows.length === 0) {
                        isUnique = true;
                    } else {
                        nextNum++;
                    }
                }
                
                // Add the generated lotId to the update payload with the correct database column name
                req.body.lot_id = generatedLotId;
            }
        }

        const updated = await updateHarvestPlanningByIdDB(
            id,
            req.body,
            pool
        );

        return res.json({
            message: "Updated successfully",
            data: updated
        });

    } catch (err) {
        console.error("Update Error:", err);

        if (err.message === "NO_FIELDS") {
            return res.status(400).json({ error: "No fields to update" });
        }

        if (err.message === "NOT_FOUND") {
            return res.status(404).json({ error: "Record not found" });
        }

        return res.status(500).json({ error: "Internal server error" });
    }
};

export const putClearPlanAssignments = async (req, res) => {
    const planIdRaw = req.body.planId;
    const planId = planIdRaw !== undefined && planIdRaw !== null ? Number(planIdRaw) : null;
    const truckNumber = req.body.truckNumber;

    if (!truckNumber && (!planId || Number.isNaN(planId))) {
        return res.status(400).json({ error: 'Provide truckNumber or a valid planId' });
    }

    try {
        const result = await clearPlanAssignmentsDB(planId, truckNumber);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

export const getActiveLotsDashboard = async (request, response) => {
    try {
        const {status, id} = request.query;
        
        // Parse id parameter - can be single value or comma-separated list
        let idArray = null;
        if (id) {
            idArray = id.split(',').map(i => parseInt(i.trim())).filter(i => !isNaN(i));
            if (idArray.length === 0) idArray = null;
        }
        
        const result = await getActiveLotsFromDB(status || null, idArray);
        return response.status(200).json(result);   
    } catch (error) {
        console.error("Error fetching active lots dashboard:", error);
        return response.status(500).json({ 
            error: "Failed to fetch active lots dashboard data",
            message: error.message 
        });
    }
};

export const getActiveLotsDashboardV2 = async (request, response) => {
    try {
        const {status, id} = request.query;
        
        // Parse id parameter - can be single value or comma-separated list
        let idArray = null;
        if (id) {
            idArray = id.split(',').map(i => parseInt(i.trim())).filter(i => !isNaN(i));
            if (idArray.length === 0) idArray = null;
        }
        
        const result = await getActiveLotsV2FromDB(status || null, idArray);
        return response.status(200).json(result);   
    } catch (error) {
        console.error("Error fetching active lots dashboard v2:", error);
        return response.status(500).json({ 
            error: "Failed to fetch active lots dashboard v2 data",
            message: error.message 
        });
    }
};

export const getCompletedHarvestLots = async (request, response) => {
    try {
        const { lot_id } = request.query;
        const result = await getCompletedHarvestLotsFromDB(lot_id || null);
        return response.status(200).json(result);
    } catch (error) {
        console.error("Error fetching completed harvest lots:", error);
        return response.status(500).json({
            error: "Failed to fetch completed harvest lots",
            message: error.message
        });
    }
};
export const deleteHarvestPlanningRow = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(Number(id))) {
            return response.status(400).json({ error: "A valid numeric id is required" });
        }

        const result = await deleteHarvestPlanningRowByIdFromDB(Number(id));

        if (result.deleted) {
            // After deleting the planning row, clear the harvest-request flags on the
            // associated Crop node in Neo4j (idempotent — fine if they don't exist).
            const cropId = result.row?.crop_id;
            if (cropId) {
                try {
                    await removeHarvestRequestFlagsFromCrop(cropId);
                } catch (neoError) {
                    // Postgres delete already succeeded; log and continue.
                    console.error(`Deleted harvest planning row ${id} but failed to clear crop flags for crop ${cropId}:`, neoError.message);
                }
            }

            return response.status(200).json({
                message: "Harvest planning row deleted successfully",
                data: result.row
            });
        }

        if (result.reason === "NOT_FOUND") {
            return response.status(404).json({ error: `No harvest planning row found with id ${id}` });
        }

        if (result.reason === "HAS_LOT_ID") {
            return response.status(409).json({
                error: `Cannot delete: harvest planning row ${id} has a lot_id and is not an abandoned plan`
            });
        }

        // PROTECTED_STATUS
        return response.status(409).json({
            error: `Cannot delete: harvest planning row ${id} has status '${result.row?.status}', which is an active or completed harvest`
        });
    } catch (error) {
        console.error("Error deleting harvest planning row:", error);
        return response.status(500).json({
            error: "Failed to delete harvest planning row",
            message: error.message
        });
    }
};
