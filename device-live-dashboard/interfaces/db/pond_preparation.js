import { pool } from './db_context.js';
import { logger } from '../logger.js';

// Get pond preparations by farm ID
export const getPondPreparationsByFarmIdFromDB = async (farmId) => {
    try {
        const query = `
            SELECT 
                id,
                pond_id AS "pondId",
                pond_name AS "pondName",
                farm_id AS "farmId",
                TO_CHAR(agri_lime_date, 'YYYY-MM-DD') AS "agriLimeDate",
                agri_lime_quantity AS "agriLimeQuantity",
                TO_CHAR(hydrate_lime_date, 'YYYY-MM-DD') AS "hydrateLimeDate",
                hydrate_lime_quantity AS "hydrateLimeQuantity",
                TO_CHAR(ghee_dalda_date, 'YYYY-MM-DD') AS "gheeDaldaDate",
                ghee_dalda_quantity AS "gheeDaldaQuantity",
                TO_CHAR(ammonium_date, 'YYYY-MM-DD') AS "ammoniumDate",
                ammonium_quantity AS "ammoniumQuantity",
                epoch,
                status,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.pond_preparation 
            WHERE farm_id = $1 AND status = true
            ORDER BY created_at DESC
        `;

        const result = await pool.query(query, [farmId]);
        return result.rows;
    } catch (error) {
        logger.error(`Error fetching pond preparations by farm ID: ${error.message}`);
        throw error;
    }
};

// Bulk upsert pond preparations
export const bulkUpsertPondPreparationsFromDB = async (pondPreparations) => {
    try {
        for (const prep of pondPreparations) {
            const {
                id = null, // Add id field to support update by ID
                pondId,
                pondName,
                farmId,
                agriLimeDate = null,
                agriLimeQuantity = null,
                hydrateLimeDate = null,
                hydrateLimeQuantity = null,
                gheeDaldaDate = null,
                gheeDaldaQuantity = null,
                ammoniumDate = null,
                ammoniumQuantity = null,
                epoch = Math.floor(Date.now() / 1000)
            } = prep;

            let query;
            let params;

            if (id) {
                // Update existing record by ID
                query = `
                    UPDATE bo.pond_preparation 
                    SET 
                        pond_id = $1,
                        pond_name = $2,
                        farm_id = $3,
                        agri_lime_date = $4,
                        agri_lime_quantity = $5,
                        hydrate_lime_date = $6,
                        hydrate_lime_quantity = $7,
                        ghee_dalda_date = $8,
                        ghee_dalda_quantity = $9,
                        ammonium_date = $10,
                        ammonium_quantity = $11,
                        epoch = $12,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $13;
                    `;

                params = [
                    pondId,
                    pondName,
                    farmId,
                    agriLimeDate,
                    agriLimeQuantity,
                    hydrateLimeDate,
                    hydrateLimeQuantity,
                    gheeDaldaDate,
                    gheeDaldaQuantity,
                    ammoniumDate,
                    ammoniumQuantity,
                    epoch,
                    id
                ];
            } else {
                // Insert new record
                query = `
                    INSERT INTO bo.pond_preparation (
                        pond_id,
                        pond_name,
                        farm_id,
                        agri_lime_date,
                        agri_lime_quantity,
                        hydrate_lime_date,
                        hydrate_lime_quantity,
                        ghee_dalda_date,
                        ghee_dalda_quantity,
                        ammonium_date,
                        ammonium_quantity,
                        epoch
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);
                    `;

                params = [
                    pondId,
                    pondName,
                    farmId,
                    agriLimeDate,
                    agriLimeQuantity,
                    hydrateLimeDate,
                    hydrateLimeQuantity,
                    gheeDaldaDate,
                    gheeDaldaQuantity,
                    ammoniumDate,
                    ammoniumQuantity,
                    epoch
                ];
            }

            await pool.query(query, params);
        }

        logger.info(`Successfully upserted pond preparation records`);
        return;

    } catch (error) {
        logger.error(`Error in bulk upsert pond preparations: ${error.message}`);
        throw error;
    }
};

// Deactivate pond preparations by farm ID (set status to false)
export const deactivatePondPreparationsByFarmIdFromDB = async (farmId) => {
    try {
        const query = `
            UPDATE bo.pond_preparation 
            SET 
                status = false,
                updated_at = CURRENT_TIMESTAMP
            WHERE farm_id = $1 AND status = true
            RETURNING id, pond_id AS "pondId", pond_name AS "pondName", farm_id AS "farmId"
        `;

        await pool.query(query, [farmId]);

        return {
            success: true,
            message: `Successfully deactivated pond preparation records`,
        };
    } catch (error) {
        logger.error(`Error deactivating pond preparations by farm ID: ${error.message}`);
        throw error;
    }
};
