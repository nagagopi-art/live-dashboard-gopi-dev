import express from 'express';
import { DateTime } from 'luxon';
import { logger } from '../interfaces/logger.js';
import { driver } from '../interfaces/db/neo4j_context.js';
import { pool } from '../interfaces/db/db_context.js';
import { fetchOmarsaFeederReportData } from '../scripts/reports/lib/omarsa-feeder-data.js';
import { fetchFeederFrameEventsReportData } from '../scripts/reports/lib/feeder-frame-events-data.js';

const { Router } = express;
export const feederMetricsApiRouter = Router();

async function getFarmListByCompanyFromNeo4j(companyId) {
    const session = driver.session();
    try {
        const query = `
            MATCH (:Company {id: $companyId})-[:COMPANY_CONTAINS]->(frm:Farm)
            RETURN frm.id AS farmId, frm.name AS farmName, frm.timezone AS timezone
            ORDER BY frm.name
        `;
        const result = await session.run(query, { companyId: companyId || process.env.COMPANY_ID });
        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
            timezone: r.get('timezone') || 'UTC',
        }));
    } finally {
        await session.close();
    }
}

async function getFarmTimezoneFromNeo4j(farmId) {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (frm:Farm {id: $farmId}) RETURN frm.timezone AS timezone`,
            { farmId }
        );
        if (result.records.length === 0) return 'UTC';
        return result.records[0].get('timezone') || 'UTC';
    } finally {
        await session.close();
    }
}

const getFarms = async (req, res) => {
    try {
        const { companyId } = req.query;
        const farms = await getFarmListByCompanyFromNeo4j(companyId || null);
        return res.status(200).send({ message: 'success', data: farms });
    } catch (error) {
        logger.error(`feeder-metrics /farms error: ${error.message}`);
        return res.status(500).send({ message: 'Internal server error' });
    }
};

const getReport = async (req, res) => {
    try {
        const { farmId, start, end } = req.query;
        if (!farmId || !start || !end) {
            return res.status(400).send({ message: 'farmId, start and end (YYYY-MM-DD) are required' });
        }

        const timezone = req.query.timezone || await getFarmTimezoneFromNeo4j(farmId);

        const startDt = DateTime.fromISO(start, { zone: timezone }).startOf('day');
        const endDt = DateTime.fromISO(end, { zone: timezone }).startOf('day').plus({ days: 1 });
        if (!startDt.isValid || !endDt.isValid) {
            return res.status(400).send({ message: 'Invalid start/end date, expected YYYY-MM-DD' });
        }

        const data = await fetchOmarsaFeederReportData({
            farmId,
            startUtc: startDt.toUTC().toJSDate(),
            endUtc: endDt.toUTC().toJSDate(),
        });

        return res.status(200).send({ message: 'success', data: { ...data, timezone } });
    } catch (error) {
        logger.error(`feeder-metrics /report error: ${error.message}`);
        return res.status(500).send({ message: error.message || 'Internal server error' });
    }
};

// Day-by-day, device-by-device frame-info/status event counts (restarted / motorTest / offLocal)
// over a date range -- the same data as the feeder-frame-events-report.js Excel report
// (Summary sheet + one sheet per day), returned as JSON instead of a workbook.
// farmId is optional; when omitted, devices across all farms are included (matching the
// report script's behavior when run without --farm-id).
const getFrameEventsSummary = async (req, res) => {
    try {
        const { farmId, start, end } = req.query;
        if (!start || !end) {
            return res.status(400).send({ message: 'start and end (YYYY-MM-DD) are required' });
        }

        const timezone = req.query.timezone || (farmId ? await getFarmTimezoneFromNeo4j(farmId) : 'America/Guayaquil');

        const startDt = DateTime.fromISO(start, { zone: timezone }).startOf('day');
        const endDt = DateTime.fromISO(end, { zone: timezone }).startOf('day').plus({ days: 1 });
        if (!startDt.isValid || !endDt.isValid) {
            return res.status(400).send({ message: 'Invalid start/end date, expected YYYY-MM-DD' });
        }

        const data = await fetchFeederFrameEventsReportData({
            farmId,
            startUtc: startDt.toUTC().toJSDate(),
            endUtc: endDt.toUTC().toJSDate(),
            timezone,
        });

        return res.status(200).send({ message: 'success', data });
    } catch (error) {
        logger.error(`feeder-metrics /frame-events-summary error: ${error.message}`);
        return res.status(500).send({ message: error.message || 'Internal server error' });
    }
};

// deviceId -> FeederLocation id via Neo4j, so readings are matched on
// feeder_location_id (stable across device swaps) rather than device_id.
async function getFeederLocationIdFromNeo4j(deviceId) {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Feeder {deviceId: $deviceId})<-[:HAS]-(fl:FeederLocation)
             RETURN fl.id AS feederLocationId LIMIT 1`,
            { deviceId }
        );
        if (result.records.length === 0) return null;
        return result.records[0].get('feederLocationId') || null;
    } finally {
        await session.close();
    }
}

// Raw event packets behind the daily counts shown in the frame-events report/dashboard.
// One entry per event occurrence on the requested local day. frame_info and feeder_status
// are both sampled on every reading while the condition persists, so all three metrics use
// LAG() edge detection: restarted -> frame_info becomes 0, motorTest -> frame_info becomes 7,
// offLocal -> feeder_status becomes 0 (previous reading wasn't already that value).
// The scan window starts one day earlier so LAG() has context for a transition on the first
// reading of the day, but only in-day events are returned.
// The query receives a deviceId, resolves it to its feeder_location_id first,
// and searches readings on that; falls back to device_id if no location is found.
// frame_info 9/10 packets are excluded from the scan entirely (not just from the
// output) so they don't get treated as a "previous" value for LAG() edge detection.
const getFrameEvents = async (req, res) => {
    try {
        const { deviceId, date } = req.query;
        if (!deviceId || !date) {
            return res.status(400).send({ message: 'deviceId and date (YYYY-MM-DD) are required' });
        }

        const timezone = req.query.timezone || 'America/Guayaquil';
        const dayStart = DateTime.fromISO(date, { zone: timezone }).startOf('day');
        if (!dayStart.isValid) {
            return res.status(400).send({ message: 'Invalid date, expected YYYY-MM-DD' });
        }
        const dayEnd = dayStart.plus({ days: 1 });
        const scanStart = dayStart.minus({ days: 1 });

        const feederLocationId = await getFeederLocationIdFromNeo4j(deviceId);
        const idColumn = feederLocationId ? 'feeder_location_id' : 'device_id';
        const idValue = feederLocationId || deviceId;
        const alarmIdColumn = feederLocationId ? 'sensor_location_id' : 'device_id';

        const { rows } = await pool.query(`
            WITH scan AS (
                SELECT
                    epoch,
                    epoch_date,
                    frame_info,
                    feeder_status,
                    LAG(frame_info) OVER (ORDER BY epoch) AS prev_frame_info,
                    LAG(feeder_status) OVER (ORDER BY epoch) AS prev_status
                FROM iot.feeder_readings
                WHERE ${idColumn} = $1
                  AND epoch_date >= $2
                  AND epoch_date < $3
                  AND frame_info NOT IN (9, 10)
            )
            SELECT
                epoch,
                epoch_date                                                    AS "epochDate",
                (frame_info = 0 AND prev_frame_info IS DISTINCT FROM 0)       AS "isRestarted",
                (frame_info = 7 AND prev_frame_info IS DISTINCT FROM 7)       AS "isMotorTest",
                (feeder_status = 0 AND prev_status IS DISTINCT FROM 0)        AS "isOffLocal"
            FROM scan
            WHERE epoch_date >= $4 AND epoch_date < $3
              AND ((frame_info = 0 AND prev_frame_info IS DISTINCT FROM 0)
                   OR (frame_info = 7 AND prev_frame_info IS DISTINCT FROM 7)
                   OR (feeder_status = 0 AND prev_status IS DISTINCT FROM 0))
            ORDER BY epoch
        `, [idValue, scanStart.toUTC().toJSDate(), dayEnd.toUTC().toJSDate(), dayStart.toUTC().toJSDate()]);

        // Critical alarms over the same scan window, used to back-fill each event with the
        // Critical-severity alarms that occurred in the 2 hours immediately before it.
        const { rows: alarmRows } = await pool.query(`
            SELECT
                alarm_type        AS "alarmType",
                category,
                sub_category      AS "subCategory",
                alarm_occurred_at AS "alarmOccurredAt"
            FROM iom.monitoring_alarms
            WHERE ${alarmIdColumn} = $1
              AND sensor_type = 'feeder'
              AND LOWER(severity) = 'critical'
              AND alarm_occurred_at >= $2
              AND alarm_occurred_at < $3
            ORDER BY alarm_occurred_at
        `, [idValue, scanStart.toUTC().toJSDate(), dayEnd.toUTC().toJSDate()]);

        const criticalAlarms = alarmRows.map(a => ({
            alarmType: a.alarmType,
            category: a.category,
            subCategory: a.subCategory,
            epoch: Math.floor(new Date(a.alarmOccurredAt).getTime() / 1000),
            alarmOccurredAt: DateTime.fromJSDate(new Date(a.alarmOccurredAt)).setZone(timezone).toFormat('yyyy-LL-dd HH:mm:ss'),
        }));

        const TWO_HOURS_SECONDS = 2 * 60 * 60;
        const events = [];
        for (const row of rows) {
            const epoch = Number(row.epoch);
            const epochDate = row.epochDate instanceof Date ? row.epochDate.toISOString() : row.epochDate;
            const localTime = DateTime.fromJSDate(new Date(epochDate)).setZone(timezone).toFormat('yyyy-LL-dd HH:mm:ss');

            const last2HoursAlarms = criticalAlarms
                .filter(a => a.epoch <= epoch && a.epoch > epoch - TWO_HOURS_SECONDS)
                .map(({ alarmType, category, subCategory, alarmOccurredAt }) => ({ alarmType, category, subCategory, alarmOccurredAt }));
            const criticalAlarmCountLast2Hours = last2HoursAlarms.length;

            if (row.isRestarted) events.push({ eventType: 'restarted', label: 'Feeder Restarted', epoch, epochDate, localTime, criticalAlarmCountLast2Hours, alarms: last2HoursAlarms });
            if (row.isMotorTest) events.push({ eventType: 'motorTest', label: 'Motor Test', epoch, epochDate, localTime, criticalAlarmCountLast2Hours, alarms: last2HoursAlarms });
            if (row.isOffLocal) events.push({ eventType: 'offLocal', label: 'OFF (Local)', epoch, epochDate, localTime, criticalAlarmCountLast2Hours, alarms: last2HoursAlarms });
        }

        return res.status(200).send({
            message: 'success',
            data: { deviceId, feederLocationId, matchedBy: idColumn, date, timezone, count: events.length, events },
        });
    } catch (error) {
        logger.error(`feeder-metrics /frame-events error: ${error.message}`);
        return res.status(500).send({ message: error.message || 'Internal server error' });
    }
};

feederMetricsApiRouter.get('/farms', getFarms);
feederMetricsApiRouter.get('/report', getReport);
feederMetricsApiRouter.get('/frame-events', getFrameEvents);
feederMetricsApiRouter.get('/frame-events-summary', getFrameEventsSummary);
