import { logger } from '../logger.js';
import { pool } from './db_context.js';

// Try to OPEN a new fault. Dedup is enforced by the partial unique indexes
export const openDeviceFaultIfNew = async (fault) => {
    try {
        const sql = `
            INSERT INTO bo.device_fault
                (fault_type, device_id, location_id, pond_id, pond_name, location_name,
                 farm_id, farm_name, fault_code, fault_name, status, epoch, epoch_date)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'open',$11,$12)
            ON CONFLICT DO NOTHING
            RETURNING id
        `;
        const params = [
            fault.faultType,
            fault.deviceId || '',
            fault.locationId || null,
            fault.pondId || null,
            fault.pondName || null,
            fault.locationName || null,
            fault.farmId || null,
            fault.farmName || null,
            fault.faultCode,
            fault.faultName || null,
            fault.epoch || null,
            fault.epochDate || null,
        ];
        const result = await pool.query(sql, params);
        return result.rows[0] || null; // row => newly opened; null => already open
    } catch (error) {
        logger.error(`[DeviceFault] openDeviceFaultIfNew: ${error.message}`);
        return null;
    }
};

export const resolveAeratorFault = async (locationId) => {
    if (!locationId) return null;
    try {
        const result = await pool.query(
            `UPDATE bo.device_fault
               SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP
             WHERE fault_type = 'aerator' AND location_id = $1 AND status = 'open'
             RETURNING fault_code, fault_name`,
            [locationId]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`[DeviceFault] resolveAeratorFault: ${error.message}`);
        return null;
    }
};
export const getFaultsForReport = async ({ minutes = 30 } = {}) => {
    try {
        const sql = `
            SELECT
                COALESCE(NULLIF(TRIM(farm_name), ''), farm_id, 'Unknown Farm') AS farm_name,
                fault_type,
                COALESCE(NULLIF(TRIM(fault_name), ''), 'Others') AS fault_name,
                CASE WHEN fault_type = 'starter'
                     THEN COALESCE(NULLIF(TRIM(pond_name), ''), '—')
                     ELSE COALESCE(NULLIF(TRIM(pond_name), ''), pond_id, '—')
                END AS pond_name,
                -- "Device Name" column: the aerator's own name (AL1, AJ5_4...) for
                -- aerator faults, the starter's name (ST1, S_6...) for starter faults.
                -- Falls back to the raw id for rows recorded before names were stored;
                -- the report then resolves the real name from Neo4j.
                CASE WHEN fault_type = 'starter'
                     THEN COALESCE(NULLIF(TRIM(location_name), ''), device_id, '—')
                     ELSE COALESCE(NULLIF(TRIM(location_name), ''), location_id, '—')
                END AS device_name,
                -- Emitted so the report can enrich from Neo4j: device_id keys starter
                -- lookups, location_id keys aerator lookups.
                CASE WHEN fault_type = 'starter' THEN device_id ELSE '' END AS device_id,
                CASE WHEN fault_type = 'aerator' THEN COALESCE(location_id, '') ELSE '' END AS location_id,
                -- When this fault started — i.e. how long it has been down. Uses the
                -- EARLIEST open, not the latest, otherwise a 24h outage would report as
                -- minutes old.
                MIN(COALESCE(epoch_date, created_at)) AS since,
                MAX(COALESCE(epoch_date, created_at)) AS latest_at,
                COUNT(*)::int AS occurrences
            FROM bo.device_fault
            WHERE status = 'open'
            GROUP BY 1, 2, 3, 4, 5, 6, 7
            -- Longest-standing first: that is the triage order.
            ORDER BY since ASC NULLS LAST
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(`[DeviceFault] getFaultsForReport: ${error.message}`);
        return [];
    }
};
export const resolveStarterFault = async (deviceId) => {
    if (!deviceId) return null;
    try {
        const result = await pool.query(
            `UPDATE bo.device_fault
               SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP
             WHERE fault_type = 'starter' AND device_id = $1 AND status = 'open'
             RETURNING fault_code, fault_name`,
            [deviceId]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`[DeviceFault] resolveStarterFault: ${error.message}`);
        return null;
    }
};
