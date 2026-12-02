import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const deleteHarvestPlanningDataFromDB = async ({ harvestPlanningId = null, exceptPondNames = null } = {}) => {
    const client = await pool.connect();
    
    try {
        await client.query('BEGIN');

        const deletedCounts = {
            inventoryVoucherItems: 0,
            inventoryVouchers: 0,
            shawarmaColdStoreVoucherItems: 0,
            shawarmaColdStoreVouchers: 0,
            harvestQuality: 0,
            tubTemperatureReadings: 0,
            qc2Checks: 0,
            inwardTemperatureReadings: 0,
            lotTubs: 0,
            planningStatusLogs: 0,
            countDistribution: 0,
            packingSessions: 0,
            trips: 0,
            trucksUpdated: 0,
            tubsUpdated: 0,
            fixedTemperatureReadings: 0,
            areaTemperatureReadings: 0,
            harvestPlanning: 0
        };

        const normalizedHarvestPlanningId = harvestPlanningId !== null && harvestPlanningId !== undefined && harvestPlanningId !== ''
            ? Number(harvestPlanningId)
            : null;

        const normalizedExceptPondNames = Array.isArray(exceptPondNames)
            ? exceptPondNames.map(p => String(p).trim()).filter(Boolean)
            : null;

        if (normalizedHarvestPlanningId && normalizedExceptPondNames && normalizedExceptPondNames.length > 0) {
            throw new Error('Provide either harvestPlanningId or exceptpondname, not both');
        }

        let planIds = null;

        if (normalizedHarvestPlanningId) {
            planIds = [normalizedHarvestPlanningId];
        } else if (normalizedExceptPondNames && normalizedExceptPondNames.length > 0) {
            const planIdResult = await client.query(
                `
                    SELECT id
                    FROM processing_plant.harvest_planning
                    WHERE pond_name IS NOT NULL
                      AND pond_name <> ALL($1::text[])
                `,
                [normalizedExceptPondNames]
            );
            planIds = planIdResult.rows.map(r => Number(r.id)).filter(v => !Number.isNaN(v));
        }

        // Build WHERE clause based on whether planIds are provided
        const hasPlanFilter = Array.isArray(planIds);
        const whereClause = hasPlanFilter ? 'WHERE harvest_planning_id = ANY($1::int[])' : '';
        const params = hasPlanFilter ? [planIds] : [];

        // If we filtered by plan and there are no plans to delete, return early.
        if (hasPlanFilter && planIds.length === 0) {
            await client.query('COMMIT');
            logger.info('No harvest_planning rows matched deletion criteria; nothing deleted.', {
                harvestPlanningId: normalizedHarvestPlanningId,
                exceptPondNames: normalizedExceptPondNames
            });
            return deletedCounts;
        }

        // 1. Delete inventory_finished_product_voucher_items (via voucher)
        const voucherItemsResult = await client.query(`
            DELETE FROM "processing_plant"."inventory_finished_product_voucher_items"
            WHERE voucher_id IN (
                SELECT id FROM "processing_plant"."inventory_finished_product_voucher"
                ${whereClause}
            )
        `, params);
        deletedCounts.inventoryVoucherItems = voucherItemsResult.rowCount;

        // 2. Delete inventory_finished_product_voucher
        const vouchersResult = await client.query(`
            DELETE FROM "processing_plant"."inventory_finished_product_voucher"
            ${whereClause}
        `, params);
        deletedCounts.inventoryVouchers = vouchersResult.rowCount;

        // 2a. Delete shawarma_cold_store_issue_voucher_items (via voucher)
        let shawarmaVoucherIds = null;
        if (hasPlanFilter) {
            const shawarmaVoucherIdsResult = await client.query(
                `
                    SELECT DISTINCT voucher_id
                    FROM "processing_plant"."shawarma_cold_store_issue_voucher_items"
                    ${whereClause}
                `,
                params
            );
            shawarmaVoucherIds = shawarmaVoucherIdsResult.rows
                .map(r => r.voucher_id)
                .filter(v => v !== null && v !== undefined);
        }

        const shawarmaItemsResult = await client.query(`
            DELETE FROM "processing_plant"."shawarma_cold_store_issue_voucher_items"
            ${whereClause}
        `, params);
        deletedCounts.shawarmaColdStoreVoucherItems = shawarmaItemsResult.rowCount;

        // 2b. Delete shawarma_cold_store_issue_voucher
        const shawarmaVouchersResult = hasPlanFilter
            ? (shawarmaVoucherIds && shawarmaVoucherIds.length > 0)
                ? await client.query(
                    `DELETE FROM "processing_plant"."shawarma_cold_store_issue_voucher" WHERE id = ANY($1::int[])`,
                    [shawarmaVoucherIds]
                )
                : { rowCount: 0 }
            : await client.query(`
                DELETE FROM "processing_plant"."shawarma_cold_store_issue_voucher"
            `);
        deletedCounts.shawarmaColdStoreVouchers = shawarmaVouchersResult.rowCount;

        // 3. Delete harvest_quality
        const harvestQualityResult = await client.query(`
            DELETE FROM "processing_plant"."harvest_quality"
            ${whereClause}
        `, params);
        deletedCounts.harvestQuality = harvestQualityResult.rowCount;

        // 4. Delete tub_temperature_readings (via lot_tubs)
        const tubTempResult = await client.query(`
            DELETE FROM "processing_plant"."tub_temperature_readings"
            WHERE lot_tub_id IN (
                SELECT id FROM "processing_plant"."lot_tubs"
                ${whereClause}
            )
        `, params);
        deletedCounts.tubTemperatureReadings = tubTempResult.rowCount;

        // 5. Delete qc2_check (directly linked to harvest_planning - V2)
        const qc2DirectResult = await client.query(`
            DELETE FROM "processing_plant"."qc2_check"
            ${whereClause}
        `, params);
        deletedCounts.qc2Checks = qc2DirectResult.rowCount;

        // 5a. Delete qc2_check (via lot_tubs - V1)
        const qc2LotTubResult = await client.query(`
            DELETE FROM "processing_plant"."qc2_check"
            WHERE lot_tub_id IN (
                SELECT id FROM "processing_plant"."lot_tubs"
                ${whereClause}
            )
        `, params);
        deletedCounts.qc2Checks += qc2LotTubResult.rowCount;

        // 6. Delete inward_temperature_readings (via lot_tubs)
        const lotTubIdsResult = await client.query(`
            SELECT id FROM "processing_plant"."lot_tubs" ${whereClause}
        `, params);
        const lotTubIds = lotTubIdsResult.rows.map(row => row.id);
        let inwardTempResult = { rowCount: 0 };
        if (lotTubIds.length > 0) {
            inwardTempResult = await client.query(
                `DELETE FROM "processing_plant"."inward_temperature_readings" WHERE lot_tub_id = ANY($1)`,
                [lotTubIds]
            );
        }
        deletedCounts.inwardTemperatureReadings = inwardTempResult.rowCount;

        // 6b. Delete inward_temperature_readings (V2 - directly linked to plan_id / trip_id)
        if (hasPlanFilter) {
            const inwardTempV2ByPlanResult = await client.query(
                `DELETE FROM "processing_plant"."inward_temperature_readings" WHERE plan_id = ANY($1::int[])`,
                params
            );
            deletedCounts.inwardTemperatureReadings += inwardTempV2ByPlanResult.rowCount;
        }

        // 7. Delete lot_tubs
        const lotTubsResult = await client.query(`
            DELETE FROM "processing_plant"."lot_tubs"
            ${whereClause}
        `, params);
        deletedCounts.lotTubs = lotTubsResult.rowCount;
        // 8. Delete planning_status_logs
        const statusLogsResult = await client.query(`
            DELETE FROM "processing_plant"."planning_status_logs"
            ${whereClause}
        `, params);
        deletedCounts.planningStatusLogs = statusLogsResult.rowCount;

        // 9. Delete harvest_planning_count_distribution
        const countDistResult = await client.query(`
            DELETE FROM "processing_plant"."harvest_planning_count_distribution"
            ${whereClause}
        `, params);
        deletedCounts.countDistribution = countDistResult.rowCount;

        // 10. Delete packing_sessions
        const packingSessionsResult = await client.query(`
            DELETE FROM "processing_plant"."packing_sessions"
            ${whereClause}
        `, params);
        deletedCounts.packingSessions = packingSessionsResult.rowCount;

        // 11. Delete trips
        const tripsResult = await client.query(`
            DELETE FROM "processing_plant"."trips"
            ${whereClause}
        `, params);
        deletedCounts.trips = tripsResult.rowCount;

        // 12. Update trucks - reset current_trip_id and current_plan_id
        const trucksUpdateClause = hasPlanFilter ? 'WHERE current_plan_id = ANY($1::int[])' : '';
        const trucksUpdateResult = await client.query(`
            UPDATE "processing_plant"."trucks"
            SET current_trip_id = NULL, current_plan_id = NULL
            ${trucksUpdateClause}
        `, params);
        deletedCounts.trucksUpdated = trucksUpdateResult.rowCount;

        // 13. Update tubs - reset current_trip_id and current_plan_id
        const tubsUpdateClause = hasPlanFilter ? 'WHERE current_plan_id = ANY($1::int[])' : '';
        const tubsUpdateResult = await client.query(`
            UPDATE "processing_plant"."tubs"
            SET current_trip_id = NULL, current_plan_id = NULL
            ${tubsUpdateClause}
        `, params);
        deletedCounts.tubsUpdated = tubsUpdateResult.rowCount;

        // 15. Delete fixed_temperature_readings (only when deleting all harvest data)
        if (!hasPlanFilter) {
            const fixedTempResult = await client.query(`
                DELETE FROM "processing_plant"."fixed_temperature_readings"
            `);
            deletedCounts.fixedTemperatureReadings = fixedTempResult.rowCount;
        }

        // 16. Delete area_temperature_readings (only when deleting all harvest data)
        if (!hasPlanFilter) {
            const areaTempResult = await client.query(`
                DELETE FROM "processing_plant"."area_temperature_readings"
            `);
            deletedCounts.areaTemperatureReadings = areaTempResult.rowCount;
        }

        // 17. Delete harvest_planning (parent table)
        const harvestPlanningWhereClause = hasPlanFilter ? 'WHERE id = ANY($1::int[])' : '';
        const harvestPlanningResult = await client.query(`
            DELETE FROM "processing_plant"."harvest_planning"
            ${harvestPlanningWhereClause}
        `, params);
        deletedCounts.harvestPlanning = harvestPlanningResult.rowCount;

        await client.query('COMMIT');
        
        logger.info(
            `Successfully deleted harvest planning data`,
            {
                criteria: {
                    harvestPlanningId: normalizedHarvestPlanningId,
                    exceptPondNames: normalizedExceptPondNames
                },
                deletedCounts
            }
        );
        return deletedCounts;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error deleting harvest planning data: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};
