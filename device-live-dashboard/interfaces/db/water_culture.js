import { pool } from './db_context.js';
import { logger } from '../logger.js';

// Get water cultures by farm ID
export const getWaterCulturesByFarmIdFromDB = async (farmId) => {
    try {
        const query = `
            SELECT 
                id,
                pond_id AS "pondId",
                pond_name AS "pondName",
                farm_id AS "farmId",
                TO_CHAR(water_fill_date, 'YYYY-MM-DD') AS "waterFillDate",
                TO_CHAR(water_end_date, 'YYYY-MM-DD') AS "waterEndDate",
                TO_CHAR(cu_so4_date, 'YYYY-MM-DD') AS "cuSo4Date",
                cu_so4_quantity AS "cuSo4Quantity",
                TO_CHAR(tricholorofon_date, 'YYYY-MM-DD') AS "tricholorofonDate",
                tricholorofon_quantity AS "tricholorofonQuantity",
                TO_CHAR(baccosafe_date, 'YYYY-MM-DD') AS "baccosafeDate",
                baccosafe_quantity AS "baccosafeQuantity",
                TO_CHAR(em_date, 'YYYY-MM-DD') AS "emDate",
                em_quantity AS "emQuantity",
                TO_CHAR(molasses_date, 'YYYY-MM-DD') AS "molassesDate",
                molasses_quantity AS "molassesQuantity",
                TO_CHAR(urea_first_dose_date, 'YYYY-MM-DD') AS "ureaFirstDoseDate",
                urea_first_dose_quantity AS "ureaFirstDoseQuantity",
                TO_CHAR(dap_first_dose_date, 'YYYY-MM-DD') AS "dapFirstDoseDate",
                dap_first_dose_quantity AS "dapFirstDoseQuantity",
                TO_CHAR(urea_second_dose_date, 'YYYY-MM-DD') AS "ureaSecondDoseDate",
                urea_second_dose_quantity AS "ureaSecondDoseQuantity",
                TO_CHAR(dap_second_dose_date, 'YYYY-MM-DD') AS "dapSecondDoseDate",
                dap_second_dose_quantity AS "dapSecondDoseQuantity",
                epoch,
                status,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.water_culture 
            WHERE farm_id = $1 AND status = true
            ORDER BY created_at DESC
        `;

        const result = await pool.query(query, [farmId]);
        return result.rows;
    } catch (error) {
        logger.error(`Error fetching water cultures by farm ID: ${error.message}`);
        throw error;
    }
};

// Bulk upsert water cultures
export const bulkUpsertWaterCulturesFromDB = async (waterCultures) => {
    try {

        for (const culture of waterCultures) {
            const {
                id = null, // Add id field to support update by ID
                pondId,
                pondName,
                farmId,
                waterFillDate = null,
                waterEndDate = null,
                cuSo4Date = null,
                cuSo4Quantity = null,
                tricholorofonDate = null,
                tricholorofonQuantity = null,
                baccosafeDate = null,
                baccosafeQuantity = null,
                emDate = null,
                emQuantity = null,
                molassesDate = null,
                molassesQuantity = null,
                ureaFirstDoseDate = null,
                ureaFirstDoseQuantity = null,
                dapFirstDoseDate = null,
                dapFirstDoseQuantity = null,
                ureaSecondDoseDate = null,
                ureaSecondDoseQuantity = null,
                dapSecondDoseDate = null,
                dapSecondDoseQuantity = null,
                epoch = Math.floor(Date.now() / 1000)
            } = culture;

            let query;
            let params;

            if (id) {
                // Update existing record by ID
                query = `
                    UPDATE bo.water_culture 
                    SET 
                        pond_id = $1,
                        pond_name = $2,
                        farm_id = $3,
                        water_fill_date = $4,
                        water_end_date = $5,
                        cu_so4_date = $6,
                        cu_so4_quantity = $7,
                        tricholorofon_date = $8,
                        tricholorofon_quantity = $9,
                        baccosafe_date = $10,
                        baccosafe_quantity = $11,
                        em_date = $12,
                        em_quantity = $13,
                        molasses_date = $14,
                        molasses_quantity = $15,
                        urea_first_dose_date = $16,
                        urea_first_dose_quantity = $17,
                        dap_first_dose_date = $18,
                        dap_first_dose_quantity = $19,
                        urea_second_dose_date = $20,
                        urea_second_dose_quantity = $21,
                        dap_second_dose_date = $22,
                        dap_second_dose_quantity = $23,
                        epoch = $24,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $25;
                    `;

                params = [
                    pondId,
                    pondName,
                    farmId,
                    waterFillDate,
                    waterEndDate,
                    cuSo4Date,
                    cuSo4Quantity,
                    tricholorofonDate,
                    tricholorofonQuantity,
                    baccosafeDate,
                    baccosafeQuantity,
                    emDate,
                    emQuantity,
                    molassesDate,
                    molassesQuantity,
                    ureaFirstDoseDate,
                    ureaFirstDoseQuantity,
                    dapFirstDoseDate,
                    dapFirstDoseQuantity,
                    ureaSecondDoseDate,
                    ureaSecondDoseQuantity,
                    dapSecondDoseDate,
                    dapSecondDoseQuantity,
                    epoch,
                    id
                ];
            } else {
                // Insert new record
                query = `
                    INSERT INTO bo.water_culture (
                        pond_id,
                        pond_name,
                        farm_id,
                        water_fill_date,
                        water_end_date,
                        cu_so4_date,
                        cu_so4_quantity,
                        tricholorofon_date,
                        tricholorofon_quantity,
                        baccosafe_date,
                        baccosafe_quantity,
                        em_date,
                        em_quantity,
                        molasses_date,
                        molasses_quantity,
                        urea_first_dose_date,
                        urea_first_dose_quantity,
                        dap_first_dose_date,
                        dap_first_dose_quantity,
                        urea_second_dose_date,
                        urea_second_dose_quantity,
                        dap_second_dose_date,
                        dap_second_dose_quantity,
                        epoch
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24);
                    `;

                params = [
                    pondId,
                    pondName,
                    farmId,
                    waterFillDate,
                    waterEndDate,
                    cuSo4Date,
                    cuSo4Quantity,
                    tricholorofonDate,
                    tricholorofonQuantity,
                    baccosafeDate,
                    baccosafeQuantity,
                    emDate,
                    emQuantity,
                    molassesDate,
                    molassesQuantity,
                    ureaFirstDoseDate,
                    ureaFirstDoseQuantity,
                    dapFirstDoseDate,
                    dapFirstDoseQuantity,
                    ureaSecondDoseDate,
                    ureaSecondDoseQuantity,
                    dapSecondDoseDate,
                    dapSecondDoseQuantity,
                    epoch
                ];
            }

            await pool.query(query, params);
        }

        logger.info(`Successfully upserted water culture records`);
        return;

    } catch (error) {
        logger.error(`Error in bulk upsert water cultures: ${error.message}`);
        throw error;
    }
};

// Deactivate water cultures by farm ID (set status to false)
export const deactivateWaterCulturesByFarmIdFromDB = async (farmId) => {
    try {
        const query = `
            UPDATE bo.water_culture 
            SET 
                status = false,
                updated_at = CURRENT_TIMESTAMP
            WHERE farm_id = $1 AND status = true
            RETURNING id, pond_id AS "pondId", pond_name AS "pondName", farm_id AS "farmId"
        `;

        await pool.query(query, [farmId]);

        return {
            success: true,
            message: `Successfully deactivated water culture records`,
        };
    } catch (error) {
        logger.error(`Error deactivating water cultures by farm ID: ${error.message}`);
        throw error;
    }
};