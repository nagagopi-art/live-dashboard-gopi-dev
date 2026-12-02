import 'dotenv/config';
import {
    getAllAeratorLocationsWithHpFromDB,
    getDailyUptimePerAeratorFromDB,
    bulkInsertAeratorAggregationsToDB,
    getHourlyUptimePerAeratorFromDB,
    bulkInsertAeratorHourlyAggregationsToDB,
    getHourlyUptimeForCompletedHourFromDB,
    rollupDailyFromHourlyAggregationsToDB
} from '../../interfaces/db/starter.js';
import moment from 'moment-timezone';

const BATCH_SIZE = 500;

// ─── Helpers ────────────────────────────────────────────────────────────────

const buildAeratorMap = (aeratorLocations) => {
    const aeratorMap = {};
    const locationIds = [];
    for (const al of aeratorLocations) {
        aeratorMap[al.locationId] = {
            hp: al.hp || 0,
            sequenceNumber: al.sequenceNumber || 0,
            farmId: al.farmId,
            pondId: al.pondId
        };
        locationIds.push(al.locationId);
    }
    return { aeratorMap, locationIds };
}

// ─── Hourly: one completed hour ──────────────────────────────────────────────
// Called every hour. date and hr are passed in farm-local time so that the
// stored aggregation reflects the local calendar, not the UTC clock.

const computeAndInsertCompletedHourAggregation = async (aeratorLocations, hourStart, timezone, date, hr) => {
    const { aeratorMap, locationIds } = buildAeratorMap(aeratorLocations);

    const allRows = [];
    for (let i = 0; i < locationIds.length; i += BATCH_SIZE) {
        const batchLocationIds = locationIds.slice(i, i + BATCH_SIZE);
        const result = await getHourlyUptimeForCompletedHourFromDB(batchLocationIds, hourStart, timezone);

        for (const row of result.rows) {
            const aerator = aeratorMap[row.locationId];
            if (!aerator) continue;

            const uptimeSeconds = Math.min(parseFloat(row.uptimeSeconds) || 0, 3600);
            const hpValue = aerator.hp * (uptimeSeconds / 3600);

            allRows.push({
                date,
                hr,
                hp: parseFloat(hpValue.toFixed(3)),
                uptime: parseFloat(uptimeSeconds.toFixed(2)),
                locationId: row.locationId,
                sequenceNumber: aerator.sequenceNumber,
                farmId: aerator.farmId,
                pondId: aerator.pondId
            });
        }
    }

    for (let i = 0; i < allRows.length; i += BATCH_SIZE) {
        await bulkInsertAeratorHourlyAggregationsToDB(allRows.slice(i, i + BATCH_SIZE));
    }

    return allRows.length;
}

// ─── Hourly: date range (used for backfill) ──────────────────────────────────

const computeAndInsertHourlyAggregations = async (aeratorLocations, startDate, endDate, timezone = 'UTC') => {
    const { aeratorMap, locationIds } = buildAeratorMap(aeratorLocations);

    const allRows = [];
    for (let i = 0; i < locationIds.length; i += BATCH_SIZE) {
        const batchLocationIds = locationIds.slice(i, i + BATCH_SIZE);
        const uptimeResult = await getHourlyUptimePerAeratorFromDB(batchLocationIds, startDate, endDate, timezone);

        for (const row of uptimeResult.rows) {
            const aerator = aeratorMap[row.locationId];
            if (!aerator) continue;

            const uptimeSeconds = Math.min(parseFloat(row.uptimeSeconds) || 0, 3600);
            const hpValue = aerator.hp * (uptimeSeconds / 3600);

            allRows.push({
                date: row.date,
                hr: row.hr,
                hp: parseFloat(hpValue.toFixed(3)),
                uptime: parseFloat(uptimeSeconds.toFixed(2)),
                locationId: row.locationId,
                sequenceNumber: aerator.sequenceNumber,
                farmId: aerator.farmId,
                pondId: aerator.pondId
            });
        }
    }

    for (let i = 0; i < allRows.length; i += BATCH_SIZE) {
        await bulkInsertAeratorHourlyAggregationsToDB(allRows.slice(i, i + BATCH_SIZE));
    }

    return allRows;
}

// ─── Exports ─────────────────────────────────────────────────────────────────

// Runs every hour via cron, once per farm timezone.
// date/hr are stored in local farm time rather than UTC.
export const processAeratorCompletedHourAggregation = async (timezone) => {
    const tz = timezone || 'UTC';
    try {
        const locations = await getAllAeratorLocationsWithHpFromDB(tz);
        if (!locations || locations.length === 0) {
            console.log(`[AERATOR-HOURLY-AGG] [${tz}] No aerator locations for this timezone`);
            return;
        }

        const prevHour = moment().tz(tz).subtract(1, 'hour').startOf('hour');
        const hourStart = prevHour.toISOString(); // UTC anchor for the DB query
        const date = prevHour.format('YYYY-MM-DD'); // local date`
        const hr = prevHour.hour(); // local hour (0-23)

        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Processing ${date} hr=${hr} (UTC: ${hourStart})`);

        const count = await computeAndInsertCompletedHourAggregation(locations, hourStart, tz, date, hr);
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Inserted ${count} rows`);

        await rollupDailyFromHourlyAggregationsToDB(date);
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Daily rollup updated for ${date}`);
    } catch (error) {
        console.error(`[AERATOR-HOURLY-AGG] [${tz}] Hourly job error:`, error);
    }
}

// Backfill: last 2 months. First populates hourly from raw iot.aerator,
// then rolls up each date into aerator_aggregations.
// Called once per farm timezone so date/hr are stored in local farm time.
export const processAeratorHourlyAggregationsBackfill = async (timezone) => {
    const tz = timezone || 'UTC';
    try {
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Starting backfill...`);

        const aeratorLocations = await getAllAeratorLocationsWithHpFromDB(tz);
        if (!aeratorLocations || aeratorLocations.length === 0) {
            console.log(`[AERATOR-HOURLY-AGG] [${tz}] No aerator locations found`);
            return;
        }
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Found ${aeratorLocations.length} aerator locations`);

        const endDate = moment().tz(tz).format('YYYY-MM-DD');
        const startDate = moment().tz(tz).subtract(2, 'months').format('YYYY-MM-DD');
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Date range: ${startDate} to ${endDate}`);

        const hourlyRows = await computeAndInsertHourlyAggregations(aeratorLocations, startDate, endDate, tz);
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Hourly backfill done. Inserted ${hourlyRows.length} rows`);

        // Roll up each local date individually so the SQL stays efficient
        const current = moment.tz(startDate, tz);
        const end = moment.tz(endDate, tz);
        while (current.isSameOrBefore(end, 'day')) {
            await rollupDailyFromHourlyAggregationsToDB(current.format('YYYY-MM-DD'));
            current.add(1, 'day');
        }
        console.log(`[AERATOR-HOURLY-AGG] [${tz}] Daily backfill done for ${startDate} → ${endDate}`);
    } catch (error) {
        console.error(`[AERATOR-HOURLY-AGG] [${tz}] Backfill error:`, error);
    }
}