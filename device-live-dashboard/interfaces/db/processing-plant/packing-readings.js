import { logger } from "../../logger.js";
import { pool } from "../db_context.js";
import { driver } from "../neo4j_context.js";

export async function insertPackingWeightReadingToDB(payload) {
    const {
        device_id,
        location_id,
        location_name,
        session_id,
        client_id,
        packing_section_id,
        packing_style,
        net_weight,
        tolerance,
        epoch,
        epoch_date,
        weight,
        fault
    } = payload;

    try {
        const sql = `
            INSERT INTO processing_plant.packing_readings (
                device_id,
                location_id,
                location_name,
                session_id,
                client_id,
                packing_section_id,
                packing_style,
                net_weight,
                tolerance,
                epoch,
                epoch_date,
                weight,
                fault,
                created_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now()
            )
            RETURNING *;
        `;

        const params = [
            device_id,
            location_id,
            location_name,
            session_id,
            client_id,
            packing_section_id,
            packing_style,
            net_weight,
            tolerance,
            epoch,
            epoch_date,
            weight,
            fault
        ];

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPackingDeviceConfigFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (c:Client)
              -[:CLIENT_CONTAINS]->(p:ProcessingPlant)
              -[:PROCESSINGPLANT_CONTAINS]->(n)
              -[]->(wl:WeighingLocation)
              -[:HAS]->(ws:WeighingScale {deviceId: $deviceId})
            RETURN {
                locationId: wl.id,
                locationName: wl.name,
                sessionId: wl.sessionId,
                clientId: c.id,
                packingStyle: CASE labels(n)[0]
                                WHEN 'ChilledSection' THEN 'Chilled'
                                WHEN 'FrozenSection'  THEN 'Frozen'
                                ELSE labels(n)[0]
                              END
            } AS result;
        `;
        const result = await session.run(query, { deviceId });
        return result.records.map(record => record.get('result'));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        session.close();
    }
};

export const getPackingSessionKgsFromDB = async (sessionId) => {
    try {
        const sql = `SELECT kgs FROM processing_plant.packing_sessions WHERE id = $1`;
        const result = await pool.query(sql, [sessionId]);
        return result.rows.length > 0 ? result.rows[0].kgs : null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
