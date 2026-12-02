import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const createTripToDB = async (payload) => {
    const {
        truckId = null,
        status = null,
        tripStartTime = null,
        tubcount = null,
        harvestPlanningId = null,
        trip_tracking = null,
        remarks = null,
        additionalremarks = null,
        no_of_shrimps_taken = null,
        no_of_soft_pieces = null,
        soft_pieces_percentage = null,
        isremarksupdate = null,
        qc1_status = null,
        qc2_status = null,
        empty_tubs = null,
        waterlevel = null,
        no_shrimps = null,
    } = payload;

    // Default boolean fields to false if null
    const finalQc1Status = qc1_status === null ? false : qc1_status;
    const finalQc2Status = qc2_status === null ? false : qc2_status;
    const finalNoShrimps = no_shrimps === null ? false : no_shrimps;

    try {
        const sql = `
            INSERT INTO "processing_plant"."trips" (
                truck_id,
                status,
                trip_start_time,
                tubcount,
                harvest_planning_id,
                trip_tracking,
                remarks,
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
                created_at
            ) VALUES (
                $1, $2, now(), $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now()
            )
            RETURNING id, truck_id AS "truckId", status, trip_start_time AS "tripStartTime", trip_end_time AS "tripEndTime", trip_duration AS "tripDuration", tubcount, harvest_planning_id AS "harvestPlanningId", trip_tracking, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces, soft_pieces_percentage, isremarksupdate, qc1_status, qc2_status, empty_tubs, waterlevel, no_shrimps, created_at AS "createdAt";
        `;

        const params = [
            truckId,
            status,
            tubcount,
            harvestPlanningId,
            trip_tracking,
            remarks ? JSON.stringify(remarks) : null,
            additionalremarks,
            no_of_shrimps_taken,
            no_of_soft_pieces,
            soft_pieces_percentage,
            isremarksupdate,
            finalQc1Status,
            finalQc2Status,
            empty_tubs,
            waterlevel,
            finalNoShrimps
        ];
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHarvestTripsAndTrucks = async (harvestPlanningId) => {
    const sql = `
        SELECT 
                hp.id AS harvest_planning_id,
                hp.farm_id,
                hp.pond_id,
                hp.pond_name,
                hp.crop_id,
                hp.crop_name,
                hp.lot_id,
                hp.harvest_date,
                hp.harvest_time,
                hp.current_doc,
                hp.current_biomass,
                hp.current_abw,
                hp.projected_doc,
                hp.projected_biomass,
                hp.projected_abw,
                hp.reason,
                hp.status,
                hp.created_at AS hp_created_at,
                hp.updated_at AS hp_updated_at,
                t.id AS truck_id,
                tr.id AS "trip_id",
                t.truck_number,
                t.qrcode,
                t.created_at AS truck_created_at,
                tr.tubcount,
                tr.trip_start_time,
                tr.status

            FROM processing_plant.harvest_planning hp
            LEFT JOIN processing_plant.trips tr
                ON tr.harvest_planning_id = hp.id
            left join processing_plant.trucks t 
            on t.id = tr.truck_id 
            where hp.id = $1
    `;
    const result = await pool.query(sql, [harvestPlanningId]);
    return result.rows;
};

export const getTripByIdFromDB = async ({ id, truckId, truckNumber }) => {

    let sql = `
        WITH trip_counts AS (
            SELECT 
                harvest_planning_id,
                COUNT(*) FILTER (WHERE status != 'cancelled') AS total_non_cancelled_trips
            FROM processing_plant.trips
            GROUP BY harvest_planning_id
        ),
        ordered_trips AS (
            SELECT
                tr.id,
                tr.truck_id,
                t.truck_number,
                tr.status,
                tr.trip_start_time,
                tr.trip_end_time,
                tr.trip_duration,
                tr.created_at,
                tr.tubcount,
                tr.harvest_planning_id,
                tr.trip_tracking,
                hp.lot_id,
                hp.pond_name,
                tr.remarks,
                tr.additionalremarks,
                tr.no_of_shrimps_taken,
                tr.no_of_soft_pieces,
                tr.soft_pieces_percentage,
                tr.isremarksupdate,
                tr.qc1_status,
                tr.qc2_status,
                tr.empty_tubs,
                tr.waterlevel,
                tr.no_shrimps,
                ARRAY_AGG(lt.tub_number ORDER BY lt.tub_number) FILTER (WHERE lt.tub_number IS NOT NULL) AS tub_numbers,
                CASE 
                    WHEN tr.status != 'cancelled' THEN
                        ROW_NUMBER() OVER (
                            PARTITION BY tr.harvest_planning_id
                            ORDER BY CASE WHEN tr.status != 'cancelled' THEN tr.created_at END ASC
                        )
                    ELSE NULL
                END AS current_trip_number,
                tc.total_non_cancelled_trips AS total_trips
            FROM processing_plant.trips tr
            LEFT JOIN processing_plant.trucks t 
                ON tr.truck_id = t.id
            LEFT JOIN processing_plant.harvest_planning hp 
                ON tr.harvest_planning_id = hp.id
            LEFT JOIN processing_plant.lot_tubs lt 
                ON tr.id = lt.trip_id
            LEFT JOIN trip_counts tc
                ON tr.harvest_planning_id = tc.harvest_planning_id
            GROUP BY
                tr.id,
                tr.truck_id,
                t.truck_number,
                tr.status,
                tr.trip_start_time,
                tr.trip_end_time,
                tr.trip_duration,
                tr.created_at,
                tr.tubcount,
                tr.harvest_planning_id,
                tr.trip_tracking,
                hp.lot_id,
                hp.pond_name,
                tr.remarks,
                tr.additionalremarks,
                tr.no_of_shrimps_taken,
                tr.no_of_soft_pieces,
                tr.soft_pieces_percentage,
                tr.isremarksupdate,
                tr.qc1_status,
                tr.qc2_status,
                tr.empty_tubs,
                tr.waterlevel,
                tr.no_shrimps,
                tc.total_non_cancelled_trips
        )
        SELECT
            ot.id,
            ot.truck_id,
            ot.truck_number,
            ot.status,
            ot.trip_start_time,
            ot.trip_end_time,
            ot.trip_duration,
            ot.created_at,
            ot.tubcount,
            ot.harvest_planning_id,
            ot.trip_tracking,
            ot.lot_id,
            ot.pond_name,
            ot.remarks,
            ot.additionalremarks,
            ot.no_of_shrimps_taken,
            ot.no_of_soft_pieces,
            ot.soft_pieces_percentage,
            ot.isremarksupdate,
            ot.qc1_status,
            ot.qc2_status,
            ot.empty_tubs,
            ot.waterlevel,
            ot.no_shrimps,
            ot.tub_numbers,
            ot.total_trips::text AS trip_position
        FROM ordered_trips ot
    `;

    let params = [];

    if (truckNumber) {
        sql += ` WHERE truck_number = $1 AND status NOT IN ('completed', 'cancelled') ORDER BY created_at ASC;`;
        params.push(truckNumber);
    } else if (truckId) {
        sql += ` WHERE truck_id = $1 AND status NOT IN ('completed', 'cancelled') ORDER BY created_at ASC;`;
        params.push(truckId);
    } else {
        sql += ` WHERE id = $1 ORDER BY created_at ASC;`;
        params.push(id);
    }

    const tripResult = await pool.query(sql, params);
    const trip = tripResult.rows[0];
    if (!trip) return null;

    // Get tub info for this trip
    const tubsSql = `
        SELECT 
            tub_number, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces, soft_pieces_percentage
        FROM processing_plant.lot_tubs
        WHERE trip_id = $1
        ORDER BY tub_number ASC
    `;
    const tubsResult = await pool.query(tubsSql, [trip.id]);
    trip.tubs_info = tubsResult.rows;
    return trip;
};



export const updateTripHarvestPlanningIdToDB = async (tripId, newHarvestPlanningId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Get trip details to fetch truck_id and tub_ids
        const tripResult = await client.query(
            `SELECT truck_id FROM processing_plant.trips WHERE id = $1`,
            [tripId]
        );
        if (tripResult.rows.length === 0) {
            throw new Error('Trip not found');
        }
        const { truck_id } = tripResult.rows[0];

        // 2. Get all tub_ids associated with this trip
        const tubsResult = await client.query(
            `SELECT tub_id FROM processing_plant.lot_tubs WHERE trip_id = $1`,
            [tripId]
        );
        const tubIds = tubsResult.rows.map(row => row.tub_id);

        // 3. Update trips table
        await client.query(
            `UPDATE processing_plant.trips SET harvest_planning_id = $1 WHERE id = $2`,
            [newHarvestPlanningId, tripId]
        );

        // 4. Update lot_tubs table
        await client.query(
            `UPDATE processing_plant.lot_tubs SET harvest_planning_id = $1 WHERE trip_id = $2`,
            [newHarvestPlanningId, tripId]
        );

        // 5. Update trucks table (current_plan_id)
        await client.query(
            `UPDATE processing_plant.trucks SET current_plan_id = $1 WHERE id = $2`,
            [newHarvestPlanningId, truck_id]
        );

        // 6. Update tubs table (current_plan_id) for all tubs in this trip
        if (tubIds.length > 0) {
            await client.query(
                `UPDATE processing_plant.tubs SET current_plan_id = $1 WHERE id = ANY($2)`,
                [newHarvestPlanningId, tubIds]
            );
        }

        await client.query('COMMIT');

        // Return updated trip
        const updatedTrip = await client.query(
            `SELECT * FROM processing_plant.trips WHERE id = $1`,
            [tripId]
        );
        return updatedTrip.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

export const updateTripHarvestPlanningIdv2ToDB = async (tripId, newHarvestPlanningId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Get trip details to fetch truck_id and tub_ids
        const tripResult = await client.query(
            `SELECT truck_id FROM processing_plant.trips WHERE id = $1`,
            [tripId]
        );
        if (tripResult.rows.length === 0) {
            throw new Error('Trip not found');
        }
        const { truck_id } = tripResult.rows[0];

        // 3. Update trips table
        await client.query(
            `UPDATE processing_plant.trips SET harvest_planning_id = $1 WHERE id = $2`,
            [newHarvestPlanningId, tripId]
        );

        // 5. Update trucks table (current_plan_id)
        await client.query(
            `UPDATE processing_plant.trucks SET current_plan_id = $1 WHERE id = $2`,
            [newHarvestPlanningId, truck_id]
        );

        await client.query('COMMIT');

        // Return updated trip
        const updatedTrip = await client.query(
            `SELECT * FROM processing_plant.trips WHERE id = $1`,
            [tripId]
        );
        return updatedTrip.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};


export const getTripStatsForHarvestPlanning = async (harvestPlanningId) => {
    const sql = `
        SELECT 
            t.id,
            t.truck_id,
            tr.truck_number,
            t.status,
            t.trip_start_time,
            t.trip_end_time,
            t.trip_duration,
            t.created_at,
            t.tubcount,
            t.harvest_planning_id,
            t.trip_tracking,
            t.remarks,
            t.additionalremarks,
            t.no_of_shrimps_taken,
            t.no_of_soft_pieces,
            t.soft_pieces_percentage,
            t.isremarksupdate,
            t.qc1_status,
            t.qc2_status,
            t.empty_tubs,
            t.no_shrimps,
            (SELECT COUNT(*) FROM processing_plant.trips WHERE harvest_planning_id = $1 AND status != 'cancelled') AS num_trips,
            (SELECT COUNT(*) FROM processing_plant.trips WHERE harvest_planning_id = $1 AND status = 'completed') AS completed_trips,
            (SELECT COALESCE(SUM(tubcount), 0) FROM processing_plant.trips WHERE harvest_planning_id = $1 AND status != 'cancelled') AS total_tubs,
            (SELECT SUM(empty_tubs) FROM processing_plant.trips WHERE harvest_planning_id = $1 AND status != 'cancelled') AS total_empty_tubs,
            (SELECT COALESCE(SUM(trip_duration), 0) FROM processing_plant.trips WHERE harvest_planning_id = $1 AND status != 'cancelled') AS total_duration_min
        FROM processing_plant.trips t
        LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
        WHERE t.harvest_planning_id = $1
        ORDER BY t.created_at ASC
    `;
    
    const result = await pool.query(sql, [harvestPlanningId]);
    
    if (result.rows.length === 0) {
        return {
            number_of_trips: 0,
            total_tubs: 0,
            duration_hours: 0,
            trip_position: "0",
            trips: []
        };
    }

    const firstRow = result.rows[0];
    const totalTrips = Number(firstRow.num_trips);
    const completedTrips = Number(firstRow.completed_trips);
    const totalTubs = Number(firstRow.total_tubs);
    const totalEmptyTubs = firstRow.total_empty_tubs === null || firstRow.total_empty_tubs === undefined
        ? null
        : Number(firstRow.total_empty_tubs);
    const totalDurationMin = Number(firstRow.total_duration_min);

    const tripPosition = completedTrips < totalTrips
        ? `${completedTrips}/${totalTrips}`
        : `${totalTrips}`;

    const trips = result.rows.map(row => ({
        id: row.id,
        truck_id: row.truck_id,
        truck_number: row.truck_number,
        status: row.status,
        trip_start_time: row.trip_start_time,
        trip_end_time: row.trip_end_time,
        trip_duration: row.trip_duration,
        created_at: row.created_at,
        tubcount: row.tubcount,
        empty_tubs: row.empty_tubs,
        harvest_planning_id: row.harvest_planning_id,
        remarks: row.remarks,
        additionalremarks: row.additionalremarks,
        no_of_shrimps_taken: row.no_of_shrimps_taken,
        no_of_soft_pieces: row.no_of_soft_pieces,
        soft_pieces_percentage: row.soft_pieces_percentage,
        isremarksupdate: row.isremarksupdate,
        qc1_status: row.qc1_status,
        qc2_status: row.qc2_status,
        no_shrimps: row.no_shrimps,
        trip_tracking: row.trip_tracking
    }));

    return {
        number_of_trips: totalTrips,
        total_tubs: totalTubs,
        total_empty_tubs: totalEmptyTubs,
        duration_hours: Math.round((totalDurationMin / 60) * 100) / 100,
        trip_position: tripPosition,
        trips: trips
    };
};

export const getTripStatsExtendedFromDB = async (harvestPlanningId = null) => {
    // Aggregate stats
    let sqlStats = `
        SELECT 
            t.harvest_planning_id,
            hp.lot_id,
            COUNT(*) AS num_trips,
            COALESCE(SUM(tubcount),0) AS total_tubs,
            COALESCE(SUM(trip_duration),0) AS total_duration_min
        FROM processing_plant.trips t
        JOIN processing_plant.harvest_planning hp ON hp.id = t.harvest_planning_id
    `;
    const paramsStats = [];
    if (harvestPlanningId) {
        sqlStats += ` WHERE t.harvest_planning_id = $1`;
        paramsStats.push(harvestPlanningId);
    }
    sqlStats += ` GROUP BY t.harvest_planning_id, hp.lot_id`;
    const statsResult = await pool.query(sqlStats, paramsStats);
    // All trips info
    const sqlTrips = `
        WITH ordered_trips AS (
            SELECT 
                t.id,
                t.truck_id,
                tr.truck_number,
                t.status,
                t.trip_start_time,
                t.trip_end_time,
                t.trip_duration,
                t.created_at,
                t.tubcount,
                t.harvest_planning_id,
                t.trip_tracking,
                ROW_NUMBER() OVER (
                    PARTITION BY t.harvest_planning_id
                    ORDER BY t.created_at ASC
                ) AS current_trip_number,
                COUNT(*) OVER (
                    PARTITION BY t.harvest_planning_id
                ) AS total_trips
            FROM processing_plant.trips t
            LEFT JOIN processing_plant.trucks tr
                ON t.truck_id = tr.id
            LEFT JOIN processing_plant.harvest_planning hp
                ON hp.id = t.harvest_planning_id
        )
        SELECT 
            id,
            truck_id,
            truck_number,
            status,
            trip_start_time,
            trip_end_time,
            trip_duration,
            created_at,
            tubcount,
            harvest_planning_id,
            trip_tracking,
            current_trip_number || '/' || total_trips AS trip_position
        FROM ordered_trips
        ORDER BY harvest_planning_id, created_at ASC
    `;
    const tripsResult = await pool.query(sqlTrips, []);
    
    // Get all tubs info for all trips
    const sqlTubs = `
        SELECT 
            lt.trip_id,
            lt.id,
            lt.tub_id,
            lt.tub_number,
            lt.qc1_status,
            lt.qc2_status,
            lt.packing_style_id,
            lt.remarks,
            lt.additionalremarks,
            lt.no_of_shrimps_taken,
            lt.no_of_soft_pieces,
            lt.soft_pieces_percentage,
            lt.created_at,
            lt.updated_at,
            ps.packing_style
        FROM processing_plant.lot_tubs lt
        LEFT JOIN processing_plant.packing_styles ps ON ps.id = lt.packing_style_id
        ORDER BY lt.trip_id, lt.tub_number ASC
    `;
    const tubsResult = await pool.query(sqlTubs, []);
    
    // Group tubs by trip_id
    const tubsByTrip = tubsResult.rows.reduce((acc, tub) => {
        const tripId = tub.trip_id;
        if (!acc[tripId]) acc[tripId] = [];
        const { trip_id, ...tubData } = tub;
        acc[tripId].push(tubData);
        return acc;
    }, {});
    // Group trips by harvest_planning_id
    const tripsByHp = tripsResult.rows.reduce((acc, trip) => {
        const hpId = trip.harvest_planning_id;
        if (!acc[hpId]) acc[hpId] = [];
        acc[hpId].push(trip);
        return acc;
    }, {});
    if (harvestPlanningId) {
        const stats = statsResult.rows[0];
        if (!stats) return null;
        const trips = tripsByHp[harvestPlanningId] || [];
        const activeTripsCount = trips.filter(trip => trip.status !== 'completed').length;
        const totalTrips = Number(stats.num_trips);
        const tripPosition = activeTripsCount > 0 ? `${activeTripsCount}/${totalTrips}` : `${totalTrips}`;
        const tripsClean = trips.map(({ trip_position, ...trip }) => ({
            ...trip,
            tubs_info: tubsByTrip[trip.id] || []
        }));
        return {
            harvest_planning_id: harvestPlanningId,
            lot_id: stats.lot_id,
            number_of_trips: totalTrips,
            total_tubs: Number(stats.total_tubs),
            duration_hours: Math.round((Number(stats.total_duration_min) / 60) * 100) / 100,
            trip_position: tripPosition,
            trips: tripsClean
        };
    } else {
        return statsResult.rows.map(stat => {
            const hpId = stat.harvest_planning_id;
            const trips = tripsByHp[hpId] || [];
            const activeTripsCount = trips.filter(trip => trip.status !== 'completed').length;
            const totalTrips = Number(stat.num_trips);
            const tripPosition = activeTripsCount > 0 ? `${activeTripsCount}/${totalTrips}` : `${totalTrips}`;
            const tripsClean = trips.map(({ trip_position, ...trip }) => ({
                ...trip,
                tubs_info: tubsByTrip[trip.id] || []
            }));
            return {
                harvest_planning_id: hpId,
                lot_id: stat.lot_id,
                number_of_trips: totalTrips,
                total_tubs: Number(stat.total_tubs),
                duration_hours: Math.round((Number(stat.total_duration_min) / 60) * 100) / 100,
                trip_position: tripPosition,
                trips: tripsClean
            };
        });
    }
};

export const updateTripToDB = async (id, payload) => {
    try {
        if (!payload || typeof payload !== 'object') {
            throw new Error('Invalid payload');
        }

        // Convert empty strings to null
        const cleanParams = (val) => val === '' ? null : val;

        const setClauses = [];
        const params = [id];
        let paramIndex = 1;

        const addSet = (sqlFragment, value) => {
            paramIndex += 1;
            setClauses.push(`${sqlFragment} = $${paramIndex}`);
            params.push(value);
        };

        if (Object.prototype.hasOwnProperty.call(payload, 'truckId')) {
            addSet('truck_id', cleanParams(payload.truckId));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'status')) {
            addSet('status', cleanParams(payload.status));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'tubcount')) {
            addSet('tubcount', cleanParams(payload.tubcount));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'harvestPlanningId')) {
            addSet('harvest_planning_id', cleanParams(payload.harvestPlanningId));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'trip_tracking')) {
            addSet('trip_tracking', payload.trip_tracking);
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'remarks')) {
            const remarksVal = payload.remarks === null ? null : JSON.stringify(payload.remarks);
            paramIndex += 1;
            setClauses.push(`remarks = $${paramIndex}::jsonb`);
            params.push(remarksVal);
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'additionalremarks')) {
            addSet('additionalremarks', cleanParams(payload.additionalremarks));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'no_of_shrimps_taken')) {
            addSet('no_of_shrimps_taken', cleanParams(payload.no_of_shrimps_taken));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'no_of_soft_pieces')) {
            addSet('no_of_soft_pieces', cleanParams(payload.no_of_soft_pieces));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'soft_pieces_percentage')) {
            addSet('soft_pieces_percentage', cleanParams(payload.soft_pieces_percentage));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'isremarksupdate')) {
            addSet('isremarksupdate', cleanParams(payload.isremarksupdate));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'qc1_status')) {
            addSet('qc1_status', payload.qc1_status === null ? false : payload.qc1_status);
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'qc2_status')) {
            addSet('qc2_status', payload.qc2_status === null ? false : payload.qc2_status);
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'empty_tubs')) {
            addSet('empty_tubs', cleanParams(payload.empty_tubs));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'waterlevel')) {
            addSet('waterlevel', cleanParams(payload.waterlevel));
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'no_shrimps')) {
            addSet('no_shrimps', payload.no_shrimps === null ? false : payload.no_shrimps);
        }

        // Preserve old behavior: if status is being set to completed, also set end time + duration.
        if (Object.prototype.hasOwnProperty.call(payload, 'status') && payload.status === 'completed') {
            setClauses.push(`trip_end_time = now()`);
            setClauses.push(`trip_duration = CAST(EXTRACT(EPOCH FROM (now() - trip_start_time)) / 60 AS INTEGER)`);
        }

        if (setClauses.length === 0) {
            const noopResult = await pool.query(
                `SELECT 
                    id, 
                    truck_id AS "truckId", 
                    status, 
                    trip_start_time AS "tripStartTime", 
                    trip_end_time AS "tripEndTime", 
                    trip_duration AS "tripDuration", 
                    tubcount, 
                    harvest_planning_id AS "harvestPlanningId", 
                    trip_tracking, 
                    remarks,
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
                    created_at AS "createdAt"
                 FROM processing_plant.trips WHERE id = $1`,
                [id]
            );
            return noopResult.rows[0];
        }

        const sql = `
            UPDATE "processing_plant"."trips"
            SET
                ${setClauses.join(',\n                ')}
            WHERE id = $1
            RETURNING 
                id, 
                truck_id AS "truckId", 
                status, 
                trip_start_time AS "tripStartTime", 
                trip_end_time AS "tripEndTime", 
                trip_duration AS "tripDuration", 
                tubcount, 
                harvest_planning_id AS "harvestPlanningId", 
                trip_tracking, 
                remarks,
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
                created_at AS "createdAt";
        `;

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTruckAndPlanDataForRPC = async (truckId, harvestPlanningId) => {
    try {
        const sql = `
            SELECT 
                t.device_id,
                hp.pond_name,
                hp.pond_id
            FROM processing_plant.trucks t
            LEFT JOIN processing_plant.harvest_planning hp ON hp.id = $2
            WHERE t.id = $1
        `;
        const result = await pool.query(sql, [truckId, harvestPlanningId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTripsWithQcStatusFromDB = async (harvestPlanningId, qc1Status, qc2Status) => {
    try {
        const sql = `
            SELECT
                t.id AS trip_id,
                t.truck_id,
                tr.truck_number,
                t.status,
                t.harvest_planning_id,
                t.qc1_status,
                t.qc2_status
            FROM processing_plant.trips t
            LEFT JOIN processing_plant.trucks tr
                ON tr.id = t.truck_id
            WHERE
                t.status = 'completed'
                AND ($1::int IS NULL OR t.harvest_planning_id = $1)
                AND ($2::boolean IS NULL OR t.qc1_status = $2)
                AND ($3::boolean IS NULL OR t.qc2_status = $3)
            ORDER BY t.id DESC
        `;
        const result = await pool.query(sql, [harvestPlanningId || null, qc1Status !== undefined ? qc1Status : null, qc2Status !== undefined ? qc2Status : null]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createTripTrackingReadingsToDB = async (data) => {
    try {
        const rows = Array.isArray(data) ? data : [data];
        if (rows.length === 0) {
            return [];
        }

        const columns = [
            'device_id', 'rssi', 'epoch', 'epoch_date', 'truck_number', 'truck_id',
            'trip_id', 'lot_id', 'pond_id', 'pond_name', 'lat', 'lng', 'trip_status',
            'reason_for_packet', 'hdop', 'satellites', 'bat_percent',
            'local_offset_time_in_min', 'is_reboot', 'is_history'
        ];
        const colsPerRow = columns.length;

        const placeholders = [];
        const params = [];
        rows.forEach((d, rowIdx) => {
            const base = rowIdx * colsPerRow;
            placeholders.push(`(${columns.map((_, i) => `$${base + i + 1}`).join(', ')}, now())`);
            params.push(
                d.deviceId ?? null,
                d.rssi ?? null,
                d.epoch ?? null,
                d.epochDate ?? null,
                d.truckNumber ?? null,
                d.truckId ?? null,
                d.tripId ?? null,
                d.lotId ?? null,
                d.pondId ?? null,
                d.pondName ?? null,
                d.lat ?? null,
                d.lng ?? null,
                d.tripStatus ?? null,
                d.reasonForPacket ?? null,
                d.HDop ?? null,
                d.Satellites ?? null,
                d.BatPercent ?? null,
                d.localOffsetTimeInMin ?? null,
                d.isReboot ?? null,
                d.isHistory ?? null
            );
        });

        const sql = `
            INSERT INTO processing_plant.trip_tracking_readings (
                ${columns.join(', ')}, created_at
            ) VALUES ${placeholders.join(', ')}
            RETURNING *;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Trip lifecycle order. A status update is only applied when the new status is
// STRICTLY FORWARD of the current one (assigned -> started -> atfarm -> returning -> completed).
const TRIP_STATUS_ORDER = ['assigned', 'started', 'atfarm', 'returning', 'completed'];

// Maps the device's numeric tripStatus to a lifecycle status string.
export const mapTripStatusToStatus = (tripStatus) => {
    switch (Number(tripStatus)) {
        case -1: return 'assigned';
        case 1: return 'started';
        case 2: return 'atfarm';
        case 3: return 'returning';
        case 4: return 'completed';
        default: return null;
    }
};
export const updateTripStatusIfIncrementalToDB = async (tripId, newStatus, eventEpoch = null) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `SELECT id, status, truck_id AS "truckId"
             FROM processing_plant.trips
             WHERE id = $1
             FOR UPDATE`,
            [tripId]
        );

        if (rows.length === 0) {
            await client.query('ROLLBACK');
            return { updated: false, reason: 'trip_not_found' };
        }

        const previousStatus = rows[0].status;
        const truckId = rows[0].truckId;

        const prevIdx = TRIP_STATUS_ORDER.indexOf(previousStatus);
        const newIdx = TRIP_STATUS_ORDER.indexOf(newStatus);

        if (newIdx === -1 || prevIdx === -1 || newIdx <= prevIdx) {
            await client.query('ROLLBACK');
            return { updated: false, reason: 'not_incremental', previousStatus, status: newStatus, truckId };
        }
        // Use the device event time (epoch seconds) for the tracking entry so the recorded
        // transition reflects when the truck actually changed state, not server-receipt time.
        // Falls back to now() when no epoch is supplied.
        await client.query(
            `UPDATE processing_plant.trips
             SET status = $2::text,
                 trip_tracking = CASE
                    WHEN NOT EXISTS (
                        SELECT 1 FROM jsonb_array_elements(COALESCE(trip_tracking, '[]'::jsonb)) elem
                        WHERE elem->>'status' = $2::text
                    )
                    THEN COALESCE(trip_tracking, '[]'::jsonb) || jsonb_build_object(
                        'status', $2::text,
                        'time', to_char(
                            (CASE WHEN $3::bigint IS NULL THEN now() ELSE to_timestamp($3::bigint) END)
                                at time zone 'Asia/Kolkata',
                            'YYYY-MM-DD"T"HH24:MI:SS.MS"+05:30"')
                    )
                    ELSE trip_tracking
                 END
             WHERE id = $1`,
            [tripId, newStatus, eventEpoch]
        );

        if (newStatus === 'completed' && truckId) {
            await client.query(
                `UPDATE processing_plant.trucks
                 SET current_trip_id = NULL, current_plan_id = NULL
                 WHERE id = $1`,
                [truckId]
            );
        }

        await client.query('COMMIT');
        return { updated: true, previousStatus, status: newStatus, truckId };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
export const getTruckTripsByDateRangeFromDB = async (truckId, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                tr.id                       AS "tripId",
                tr.truck_id                 AS "truckId",
                t.truck_number              AS "truckNumber",
                t.qrcode,
                tr.status,
                tr.trip_start_time          AS "tripStartTime",
                tr.trip_end_time            AS "tripEndTime",
                tr.trip_duration            AS "tripDuration",
                tr.tubcount,
                tr.empty_tubs               AS "emptyTubs",
                tr.no_of_shrimps_taken      AS "noOfShrimpsTaken",
                tr.no_of_soft_pieces        AS "noOfSoftPieces",
                tr.soft_pieces_percentage   AS "softPiecesPercentage",
                tr.no_shrimps               AS "noShrimps",
                tr.qc1_status               AS "qc1Status",
                tr.qc2_status               AS "qc2Status",
                tr.remarks,
                tr.additionalremarks        AS "additionalRemarks",
                tr.trip_tracking            AS "tripTracking",
                tr.created_at               AS "createdAt",
                hp.id                       AS "harvestPlanningId",
                hp.lot_id                   AS "lotId",
                hp.farm_id                  AS "farmId",
                hp.pond_id                  AS "pondId",
                hp.pond_name                AS "pondName",
                hp.crop_id                  AS "cropId",
                hp.crop_name                AS "cropName",
                hp.harvest_date             AS "harvestDate",
                hp.harvest_time             AS "harvestTime",
                hp.current_doc              AS "currentDoc",
                hp.current_biomass          AS "currentBiomass",
                hp.current_abw              AS "currentAbw",
                hp.status                   AS "lotStatus"
            FROM processing_plant.trips tr
            LEFT JOIN processing_plant.trucks t
                ON t.id = tr.truck_id
            LEFT JOIN processing_plant.harvest_planning hp
                ON hp.id = tr.harvest_planning_id
            WHERE tr.truck_id = $1
              AND tr.created_at >= $2::date
              AND tr.created_at < ($3::date + INTERVAL '1 day')
            ORDER BY tr.created_at ASC
        `;
        const result = await pool.query(sql, [truckId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getTripTrackingReadingsFromDB = async (tripId) => {
    try {
        const sql = `
            SELECT
                id,
                device_id    AS "deviceId",
                rssi,
                epoch,
                epoch_date   AS "epochDate",
                truck_number AS "truckNumber",
                truck_id     AS "truckId",
                trip_id      AS "tripId",
                lot_id       AS "lotId",
                pond_id      AS "pondId",
                pond_name    AS "pondName",
                lat,
                lng,
                trip_status  AS "tripStatus",
                created_at   AS "createdAt"
            FROM processing_plant.trip_tracking_readings
            WHERE trip_id = $1
            ORDER BY id DESC
        `;
        const result = await pool.query(sql, [tripId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Fetches the latest trip-tracking packet for every truck that has a device_id and
// at least one reading. Joins processing_plant.trucks to trip_tracking_readings on
// device_id, taking the most recent packet (highest id) per device.
export const getLatestTripTrackingReadingsForAllTrucksFromDB = async () => {
    try {
        const sql = `
            SELECT
                t.id            AS "truckId",
                t.truck_number  AS "truckNumber",
                t.device_id     AS "deviceId",
                t.current_trip_id AS "currentTripId",
                t.current_plan_id AS "currentPlanId",
                r.id            AS "readingId",
                r.rssi,
                r.epoch,
                r.epoch_date    AS "epochDate",
                r.trip_id       AS "tripId",
                r.lot_id        AS "lotId",
                r.pond_id       AS "pondId",
                r.pond_name     AS "pondName",
                r.lat,
                r.lng,
                r.trip_status   AS "tripStatus",
                r.created_at    AS "createdAt"
            FROM processing_plant.trucks t
            JOIN LATERAL (
                SELECT *
                FROM processing_plant.trip_tracking_readings tr
                WHERE tr.device_id = t.device_id
                ORDER BY tr.id DESC
                LIMIT 1
            ) r ON TRUE
            WHERE t.device_id IS NOT NULL AND t.device_id <> ''
            ORDER BY r.id DESC
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
