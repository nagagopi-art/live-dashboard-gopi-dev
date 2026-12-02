import { logger } from '../../logger.js';
import { pool } from '../db_context.js';
import { driver } from '../neo4j_context.js';

export const getStarterAeratorLocationsFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH(s:Starter{deviceId:$deviceId})<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)
        RETURN {
            al: al.name,
            alId: al.id,
            portNo: al.port,
            pondId: p.id,
            sequenceNumber: coalesce(al.sequenceNumber, 0)
        }
        `;
        const result = await session.run(query, { deviceId });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getAerationRoutineForPondsFromDB = async (pondIds, date) => {
    try {
        pondIds = [...new Set(pondIds)];
        if (!pondIds.length) return [];

        const sql = `
            SELECT
    crr.pond_id,
    rtd.farm_id          AS "farmId",
    rtd.is_do_based      AS "isDoBase",
    COALESCE(
        (
            SELECT JSON_AGG(jsonb_build_object(
                'id',              s.id,
                'startTime',       s.start_time,
                'endTime',         s.end_time,
                'mode',            s.mode,
                'sequence',        s.sequence,
                'configSnapshot',  CASE WHEN s.mode = 'config' THEN (
                    SELECT jsonb_build_object('sequence', cs.sequence)
                    FROM live_aeration.routine_daily_slot_config_snapshot cs
                    WHERE cs.daily_slot_id = s.id
                ) ELSE NULL END,
                'doRuleSnapshots', CASE WHEN s.mode = 'do_based' THEN (
                    SELECT COALESCE(JSON_AGG(jsonb_build_object(
                        'condition', dr.condition,
                        'value',     dr.value,
                        'minValue',  dr.min_value,
                        'maxValue',  dr.max_value,
                        'sequence',  dr.sequence
                    )), '[]'::json)
                    FROM live_aeration.routine_daily_slot_do_rule_snapshot dr
                    WHERE dr.daily_slot_id = s.id
                ) ELSE NULL END
            ) ORDER BY s.start_time)
            FROM live_aeration.routine_template_daily_slots s
            WHERE s.routine_template_daily_id = rtd.id
        ),
        '[]'::json
    ) AS slots
FROM live_aeration.current_running_routine crr
JOIN live_aeration.routine_template_daily rtd ON rtd.id = crr.routine_template_daily_id
            WHERE crr.pond_id = ANY($1)
              AND crr.date = $2::date
        `;
        const result = await pool.query(sql, [pondIds, date]);
        return result.rows;
    } catch (error) {
        logger.error(`[Aeration Starter] getAerationRoutineForPondsFromDB: ${error.message}`);
        throw error;
    }
};

export const getPondFarmTimezoneFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (p:Pond {id: $pondId})<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
             RETURN f.timezone AS timezone LIMIT 1`,
            { pondId }
        );
        return result.records[0]?.get('timezone') || null;
    } catch (error) {
        logger.error(`[Aeration Starter] getPondFarmTimezoneFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getStarterDevicesByPondId = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS*1..6]->(al:AeratorLocation)<-[:OPERATES]-(sl:StarterLocation)-[:HAS]->(s:Starter)
            RETURN DISTINCT s.deviceId as deviceId
        `, { pondId });
        return result.records.map(r => r.get('deviceId')).filter(Boolean);
    } finally {
        await session.close();
    }
};
