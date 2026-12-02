import { pool } from './db_context.js';
import { logger } from '../logger.js';

// Create transport acclimatization with related seed shipments and acclimatizations
export const createTransportAcclimatizationFromDB = async (data) => {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const {
            pondId,
            pondName,
            farmId,
            cropId,
            transport,
            seedShipments = [],
            acclimatizations = []
        } = data;

        // Insert transport_acclimatization record
        const transportQuery = `
            INSERT INTO bo.transport_acclimatization (
                pond_id, pond_name, farm_id, crop_id, farm_code, serial_no,
                shipment_date, vehicle_number, driver_id, departure_time,
                estimated_arrival, tank_origin_age_1, tank_origin_age_2,
                tank_origin_age_3, tank_origin_age_4
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING id
        `;

        const transportValues = [
            pondId,
            pondName,
            farmId,
            cropId,
            transport.farmCode,
            transport.serialNo,
            transport.shipmentDate,
            transport.vehicleNumber,
            transport.driverId,
            transport.departureTime,
            transport.estimatedArrival,
            transport.tankOriginAge1,
            transport.tankOriginAge2,
            transport.tankOriginAge3,
            transport.tankOriginAge4
        ];

        const transportResult = await client.query(transportQuery, transportValues);
        const transportId = transportResult.rows[0].id;

        // Insert seed shipments
        for (const shipment of seedShipments) {
            const seedQuery = `
                INSERT INTO bo.seed_shipment (
                    transport_id, tub_number, pl_loaded, abw, density,
                    salinity, ph, water_temp_start, water_temp_end,
                    do_start, do_end
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            `;

            const seedValues = [
                transportId,
                shipment.tubNumber,
                shipment.plLoaded,
                shipment.abw,
                shipment.density,
                shipment.salinity,
                shipment.ph,
                shipment.waterTempStart,
                shipment.waterTempEnd,
                shipment.doStart,
                shipment.doEnd
            ];

            await client.query(seedQuery, seedValues);
        }

        // Insert acclimatizations
        for (const acclimatization of acclimatizations) {
            const acclimatizationQuery = `
                INSERT INTO bo.acclimatization (
                    transport_id, tub_number, start_time, start_temperature,
                    start_do, start_ph, start_salinity, end_time,
                    end_temperature, end_do, end_ph, end_salinity
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            `;

            const acclimatizationValues = [
                transportId,
                acclimatization.tubNumber,
                acclimatization.startTime,
                acclimatization.startTemperature,
                acclimatization.startDo,
                acclimatization.startPh,
                acclimatization.startSalinity,
                acclimatization.endTime,
                acclimatization.endTemperature,
                acclimatization.endDo,
                acclimatization.endPh,
                acclimatization.endSalinity
            ];

            await client.query(acclimatizationQuery, acclimatizationValues);
        }

        await client.query('COMMIT');

        return transportId;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error creating transport acclimatization: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// Get transport acclimatization by crop ID with complete details (same structure as creation body)
export const getTransportAcclimatizationByCropIdFromDB = async (cropId) => {
    try {
        // Single query to get all data using JSON aggregation
        const query = `
            WITH latest_transport AS (
                SELECT id FROM bo.transport_acclimatization 
                WHERE crop_id = $1 
                ORDER BY created_at DESC 
                LIMIT 1
            )
            SELECT 
                json_build_object(
                    'id', ta.id,
                    'pondId', ta.pond_id,
                    'pondName', ta.pond_name,
                    'farmId', ta.farm_id,
                    'cropId', ta.crop_id,
                    'transport', json_build_object(
                        'farmCode', ta.farm_code,
                        'serialNo', ta.serial_no,
                        'shipmentDate', TO_CHAR(ta.shipment_date, 'YYYY-MM-DD'),
                        'vehicleNumber', ta.vehicle_number,
                        'driverId', ta.driver_id,
                        'departureTime', ta.departure_time,
                        'estimatedArrival', ta.estimated_arrival,
                        'tankOriginAge1', ta.tank_origin_age_1,
                        'tankOriginAge2', ta.tank_origin_age_2,
                        'tankOriginAge3', ta.tank_origin_age_3,
                        'tankOriginAge4', ta.tank_origin_age_4
                    ),
                    'seedShipments', COALESCE(
                        (
                            SELECT json_agg(
                                json_build_object(
                                    'id', ss.id,
                                    'tubNumber', ss.tub_number,
                                    'plLoaded', ss.pl_loaded,
                                    'abw', ss.abw,
                                    'density', ss.density,
                                    'salinity', ss.salinity,
                                    'ph', ss.ph,
                                    'waterTempStart', ss.water_temp_start,
                                    'waterTempEnd', ss.water_temp_end,
                                    'doStart', ss.do_start,
                                    'doEnd', ss.do_end
                                ) ORDER BY ss.tub_number
                            )
                            FROM bo.seed_shipment ss
                            WHERE ss.transport_id = ta.id
                        ), 
                        '[]'::json
                    ),
                    'acclimatizations', COALESCE(
                        (
                            SELECT json_agg(
                                json_build_object(
                                    'id', a.id,
                                    'tubNumber', a.tub_number,
                                    'startTime', a.start_time,
                                    'startTemperature', a.start_temperature,
                                    'startDo', a.start_do,
                                    'startPh', a.start_ph,
                                    'startSalinity', a.start_salinity,
                                    'endTime', a.end_time,
                                    'endTemperature', a.end_temperature,
                                    'endDo', a.end_do,
                                    'endPh', a.end_ph,
                                    'endSalinity', a.end_salinity
                                ) ORDER BY a.tub_number
                            )
                            FROM bo.acclimatization a
                            WHERE a.transport_id = ta.id
                        ), 
                        '[]'::json
                    ),
                    'createdAt', ta.created_at,
                    'updatedAt', ta.updated_at
                ) as result
            FROM bo.transport_acclimatization ta
            WHERE ta.id = (SELECT id FROM latest_transport)
        `;

        const result = await pool.query(query, [cropId]);

        if (result.rows.length === 0) {
            return null;
        }

        return result.rows[0].result;
    } catch (error) {
        logger.error(`Error fetching transport acclimatization by crop ID: ${error.message}`);
        throw error;
    }
};

// Update transport acclimatization
export const updateTransportAcclimatizationFromDB = async (data) => {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Handle both GET response structure and original create structure
        const {
            id, // This comes from GET response
            pondId,
            pondName,
            farmId,
            cropId,
            transport,
            seedShipments = [],
            acclimatizations = []
        } = data;

        // Update transport_acclimatization record
        const transportQuery = `
            UPDATE bo.transport_acclimatization 
            SET 
                pond_id = $1, pond_name = $2, farm_id = $3, crop_id = $4,
                farm_code = $5, serial_no = $6, shipment_date = $7,
                vehicle_number = $8, driver_id = $9, departure_time = $10,
                estimated_arrival = $11, tank_origin_age_1 = $12,
                tank_origin_age_2 = $13, tank_origin_age_3 = $14,
                tank_origin_age_4 = $15, updated_at = CURRENT_TIMESTAMP
            WHERE id = $16
        `;

        const transportValues = [
            pondId,
            pondName,
            farmId,
            cropId,
            transport.farmCode,
            transport.serialNo,
            transport.shipmentDate,
            transport.vehicleNumber,
            transport.driverId,
            transport.departureTime,
            transport.estimatedArrival,
            transport.tankOriginAge1,
            transport.tankOriginAge2,
            transport.tankOriginAge3,
            transport.tankOriginAge4,
            id
        ];

        await client.query(transportQuery, transportValues);

        // Handle seed shipments - update existing, insert new, delete removed
        const existingSeedShipments = await client.query(
            'SELECT id, tub_number FROM bo.seed_shipment WHERE transport_id = $1',
            [id]
        );

        const existingSeedIds = existingSeedShipments.rows.map(row => row.id);
        const providedSeedIds = seedShipments.filter(s => s.id).map(s => s.id);

        // Delete seed shipments that are not in the provided list
        const seedIdsToDelete = existingSeedIds.filter(id => !providedSeedIds.includes(id));
        if (seedIdsToDelete.length > 0) {
            await client.query(
                'DELETE FROM bo.seed_shipment WHERE id = ANY($1)',
                [seedIdsToDelete]
            );
        }

        // Update or insert seed shipments
        for (const shipment of seedShipments) {
            if (shipment.id) {
                // Update existing seed shipment
                const updateSeedQuery = `
                    UPDATE bo.seed_shipment 
                    SET 
                        tub_number = $1, pl_loaded = $2, abw = $3, density = $4,
                        salinity = $5, ph = $6, water_temp_start = $7, water_temp_end = $8,
                        do_start = $9, do_end = $10, updated_at = CURRENT_TIMESTAMP
                    WHERE id = $11
                `;

                const updateSeedValues = [
                    shipment.tubNumber,
                    shipment.plLoaded,
                    shipment.abw,
                    shipment.density,
                    shipment.salinity,
                    shipment.ph,
                    shipment.waterTempStart,
                    shipment.waterTempEnd,
                    shipment.doStart,
                    shipment.doEnd,
                    shipment.id
                ];

                await client.query(updateSeedQuery, updateSeedValues);
            } else {
                // Insert new seed shipment
                const insertSeedQuery = `
                    INSERT INTO bo.seed_shipment (
                        transport_id, tub_number, pl_loaded, abw, density,
                        salinity, ph, water_temp_start, water_temp_end,
                        do_start, do_end
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                `;

                const insertSeedValues = [
                    id,
                    shipment.tubNumber,
                    shipment.plLoaded,
                    shipment.abw,
                    shipment.density,
                    shipment.salinity,
                    shipment.ph,
                    shipment.waterTempStart,
                    shipment.waterTempEnd,
                    shipment.doStart,
                    shipment.doEnd
                ];

                await client.query(insertSeedQuery, insertSeedValues);
            }
        }

        // Handle acclimatizations - update existing, insert new, delete removed
        const existingAcclimatizations = await client.query(
            'SELECT id, tub_number FROM bo.acclimatization WHERE transport_id = $1',
            [id]
        );

        const existingAcclimatizationIds = existingAcclimatizations.rows.map(row => row.id);
        const providedAcclimatizationIds = acclimatizations.filter(a => a.id).map(a => a.id);

        // Delete acclimatizations that are not in the provided list
        const acclimatizationIdsToDelete = existingAcclimatizationIds.filter(id => !providedAcclimatizationIds.includes(id));
        if (acclimatizationIdsToDelete.length > 0) {
            await client.query(
                'DELETE FROM bo.acclimatization WHERE id = ANY($1)',
                [acclimatizationIdsToDelete]
            );
        }

        // Update or insert acclimatizations
        for (const acclimatization of acclimatizations) {
            if (acclimatization.id) {
                // Update existing acclimatization
                const updateAcclimatizationQuery = `
                    UPDATE bo.acclimatization 
                    SET 
                        tub_number = $1, start_time = $2, start_temperature = $3,
                        start_do = $4, start_ph = $5, start_salinity = $6, end_time = $7,
                        end_temperature = $8, end_do = $9, end_ph = $10, end_salinity = $11,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $12
                `;

                const updateAcclimatizationValues = [
                    acclimatization.tubNumber,
                    acclimatization.startTime,
                    acclimatization.startTemperature,
                    acclimatization.startDo,
                    acclimatization.startPh,
                    acclimatization.startSalinity,
                    acclimatization.endTime,
                    acclimatization.endTemperature,
                    acclimatization.endDo,
                    acclimatization.endPh,
                    acclimatization.endSalinity,
                    acclimatization.id
                ];

                await client.query(updateAcclimatizationQuery, updateAcclimatizationValues);
            } else {
                // Insert new acclimatization
                const insertAcclimatizationQuery = `
                    INSERT INTO bo.acclimatization (
                        transport_id, tub_number, start_time, start_temperature,
                        start_do, start_ph, start_salinity, end_time,
                        end_temperature, end_do, end_ph, end_salinity
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                `;

                const insertAcclimatizationValues = [
                    id,
                    acclimatization.tubNumber,
                    acclimatization.startTime,
                    acclimatization.startTemperature,
                    acclimatization.startDo,
                    acclimatization.startPh,
                    acclimatization.startSalinity,
                    acclimatization.endTime,
                    acclimatization.endTemperature,
                    acclimatization.endDo,
                    acclimatization.endPh,
                    acclimatization.endSalinity
                ];

                await client.query(insertAcclimatizationQuery, insertAcclimatizationValues);
            }
        }

        await client.query('COMMIT');

        return id;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error updating transport acclimatization: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// Delete transport acclimatization
export const deleteTransportAcclimatizationFromDB = async (transportId) => {
    try {
        const query = `
            DELETE FROM bo.transport_acclimatization 
            WHERE id = $1
            RETURNING id
        `;

        const result = await pool.query(query, [transportId]);

        if (result.rows.length === 0) {
            throw new Error('Transport acclimatization not found');
        }

        return {
            success: true,
            message: 'Transport acclimatization deleted successfully'
        };

    } catch (error) {
        logger.error(`Error deleting transport acclimatization: ${error.message}`);
        throw error;
    }
};
