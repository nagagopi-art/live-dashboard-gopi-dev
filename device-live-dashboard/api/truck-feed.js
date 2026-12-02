import express from 'express';
const { Router } = express;
export const truckApiRouter = Router();
import { format, getLocalISOString, safeParseArray } from '../utils.js';
import { insertTruckFeedDataToDB,getTruckReadingsFromDB, getLatestTruckFeedReadingsFromDB, upsertTruckFeedToTimewiseAggSync, upsertTruckFeedToTimewiseAggSyncV2, upsertTruckFeedReadingsBulkToDB } from '../interfaces/db/truck-feed.js';
import { createTruckFeedReadingsAggToDB } from '../interfaces/db/feeder-sensor.js';
import { getCropContextForPond } from '../interfaces/db/crop.js';
import { insertPondMortalityToDB, getPondMortalityFromDB, getPondMortalityExcelDataByDate, getDailyMortalityGridData, computeDoc } from '../interfaces/db/pond-mortality.js';
import { generatePondMortalityExcelByDate, generateDailyMortalityGridExcel } from '../interfaces/db/pond-mortality-excel.js';
import { getFarmNameById } from '../interfaces/db/truck-feed-report.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const createTruckFeedReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        const requiredFields = ['tenantId','pondId','pondName', 'farmId','feederLocationId', 'date', 'hour', 'epoch', 'totalFeed','feedType'];
        const missingFields = requiredFields.filter(field => !reqData[field]);
        
        if (missingFields.length > 0) {
            return response.status(400).send(`Missing required fields: ${missingFields.join(', ')}`);
        }
        let {tenantId, farmId,pondId,pondName,feederLocationId, date, hour, epoch, totalFeed,feedType,aiObservation="",userObservation="",aiSuggestion="",feedPercentage=0 } = reqData;
        // shrimpWeight/checktrayCount default to 0 when absent/null; dead pieces are then 0.
        const checktrayCount = Number(reqData.checktrayCount) || 0;
        const shrimpWeight = Number(reqData.shrimpWeight) || 0;
        // observationDate for the mortality row; falls back to the feed reading date.
        const observationDate = reqData.observationDate || date;

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        // Crop context (cropId, pondName, acres, stocking, doc, abw, fcr, biomass) from the
        // pond's active (else latest) crop's latest netting node in Neo4j. One Neo4j call.
        const ctx = await getCropContextForPond(pondId);
        const abw = ctx.abw;
        // Dead piece count = shrimpWeight(kg) * 1000 / abw(g) -> dead shrimp count
        // (fractional; 0 when abw is unavailable).
        const deadPieceCount = abw > 0 ? (shrimpWeight * 1000) / abw : 0;
        // Per-reading daily mortality % = (this reading's dead pieces / stocking) * 100.
        const readingDeadPiece = deadPieceCount + checktrayCount;
        const dailyMortalityPct = ctx.stocking > 0 ? (readingDeadPiece / ctx.stocking) * 100 : 0;

        await insertTruckFeedDataToDB(tenantId,pondId,pondName,farmId,feederLocationId, date, hour, epoch, epochDate, totalFeed,feedType,aiObservation,userObservation,aiSuggestion,feedPercentage,checktrayCount,shrimpWeight,abw,deadPieceCount,dailyMortalityPct);
        await upsertTruckFeedToTimewiseAggSync(pondId, date);

        // Also record/refresh the pond mortality observation for this day. The day's
        // total dead pieces is summed from all truck_feed rows inside insertPondMortalityToDB,
        // so posting readings one-by-one accumulates rather than overwrites.
        await insertPondMortalityToDB({
            cropId: ctx.cropId,
            pondId,
            pondName: pondName || ctx.pondName,
            acres: ctx.acres,
            stocking: ctx.stocking,
            // DOC rolled forward from the latest netting to this observation date.
            doc: computeDoc(ctx.doc, ctx.nettingEpoch, observationDate),
            abw,
            fcr: ctx.fcr,
            biomass: ctx.biomass,
            checktrayCount,
            shrimpWeight,
            deadPieceCount,
            observationDate
        });

        return response.status(200).send({ statusCode: 200, statusMsg: "success." });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const createTruckFeedReadingsBulk = (async (request, response) => {
    try {
        const reqData = request.body;
        const readings = Array.isArray(reqData) ? reqData : reqData.readings;

        if (!Array.isArray(readings) || readings.length === 0) {
            return response.status(400).send("Request body must be a non-empty array of readings.");
        }

        const requiredFields = ['tenantId','pondId','pondName', 'farmId','feederLocationId', 'date', 'hour', 'epoch', 'totalFeed','feedType'];

        // Validate first, then fetch crop context once per unique pond (one Neo4j
        // call each) so we don't hit Neo4j per reading.
        for (let i = 0; i < readings.length; i++) {
            const missingFields = requiredFields.filter(field => !readings[i][field]);
            if (missingFields.length > 0) {
                return response.status(400).send(`Missing required fields at index ${i}: ${missingFields.join(', ')}`);
            }
        }

        const uniquePondIds = [...new Set(readings.map(r => r.pondId))];
        const ctxByPond = new Map();
        await Promise.all(uniquePondIds.map(async (pid) => {
            ctxByPond.set(pid, await getCropContextForPond(pid));
        }));

        const preparedReadings = [];
        // Aggregate mortality inputs per pond+day (sum across that day's readings).
        const mortalityByPondDate = new Map();
        for (let i = 0; i < readings.length; i++) {
            const reading = readings[i];
            const ctx = ctxByPond.get(reading.pondId);
            const abw = ctx.abw;
            const checktrayCount = Number(reading.checktrayCount) || 0;
            const shrimpWeight = Number(reading.shrimpWeight) || 0;
            const deadPieceCount = abw > 0 ? (shrimpWeight * 1000) / abw : 0;
            // Per-reading daily mortality % = (this reading's dead pieces / stocking) * 100.
            const readingDeadPiece = deadPieceCount + checktrayCount;
            const dailyMortalityPct = ctx.stocking > 0 ? (readingDeadPiece / ctx.stocking) * 100 : 0;

            let dtFromEpoc = new Date(0);
            dtFromEpoc.setSeconds(reading.epoch);
            preparedReadings.push({
                tenantId: reading.tenantId,
                pondId: reading.pondId,
                pondName: reading.pondName,
                farmId: reading.farmId,
                feederLocationId: reading.feederLocationId,
                date: reading.date,
                hour: reading.hour,
                epoch: reading.epoch,
                epochDate: dtFromEpoc.toISOString(),
                totalFeed: reading.totalFeed,
                feedType: reading.feedType,
                aiObservation: reading.aiObservation ?? "",
                userObservation: reading.userObservation ?? "",
                aiSuggestion: reading.aiSuggestion ?? "",
                feedPercentage: reading.feedPercentage ?? 0,
                checktrayCount,
                shrimpWeight,
                abw,
                deadPieceCount,
                dailyMortalityPct
            });

            const observationDate = reading.observationDate || reading.date;
            const key = `${reading.pondId}|${observationDate}`;
            if (!mortalityByPondDate.has(key)) {
                mortalityByPondDate.set(key, {
                    pondId: reading.pondId,
                    pondName: reading.pondName,
                    observationDate,
                    checktrayCount: 0,
                    shrimpWeight: 0
                });
            }
            const agg = mortalityByPondDate.get(key);
            agg.checktrayCount += checktrayCount;
            agg.shrimpWeight += shrimpWeight;
        }

        await upsertTruckFeedReadingsBulkToDB(preparedReadings);

        const uniquePondDates = [...new Set(preparedReadings.map(r => `${r.pondId}|${r.date}`))];
        await Promise.all(uniquePondDates.map(pondDate => {
            const [pondId, date] = pondDate.split('|');
            return upsertTruckFeedToTimewiseAggSyncV2(pondId, date);
        }));

        // One pond mortality upsert per pond+day, using the summed inputs.
        await Promise.all([...mortalityByPondDate.values()].map((agg) => {
            const ctx = ctxByPond.get(agg.pondId);
            const abw = ctx.abw;
            const deadPieceCount = abw > 0 ? (agg.shrimpWeight * 1000) / abw : 0;
            // total_dead_piece is summed from truck_feed rows inside insertPondMortalityToDB.
            return insertPondMortalityToDB({
                cropId: ctx.cropId,
                pondId: agg.pondId,
                pondName: agg.pondName || ctx.pondName,
                acres: ctx.acres,
                stocking: ctx.stocking,
                // DOC rolled forward from the latest netting to this observation date.
                doc: computeDoc(ctx.doc, ctx.nettingEpoch, agg.observationDate),
                abw,
                fcr: ctx.fcr,
                biomass: ctx.biomass,
                checktrayCount: agg.checktrayCount,
                shrimpWeight: agg.shrimpWeight,
                deadPieceCount,
                observationDate: agg.observationDate
            });
        }));

        return response.status(200).send({ statusCode: 200, statusMsg: "success." });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getTruckFeedReadings = (async (request, response) => {
    try {
        const { pondId, farmId,startDate,endDate } = request.query;
        if (!(pondId || farmId) || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields (pondId or farmId), startDate, endDate" });
        }
        const result = await getTruckReadingsFromDB(pondId, farmId,startDate,endDate);
        return response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getLatestTruckFeedReadings = (async (request, response) => {
    try {
        const {farmId,date } = request.query;
        if (!farmId || !date) {
            return response.status(400).send({ "error": "Missing required fields farmId, and date" });
        }
        const result = await getLatestTruckFeedReadingsFromDB(farmId,date);
        return response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getPondMortality = (async (request, response) => {
    try {
        const { pondId, cropId, startDate, endDate } = request.query;
        if (!pondId && !cropId) {
            return response.status(400).send({ error: "Missing required field: pondId or cropId" });
        }
        const result = await getPondMortalityFromDB({ pondId, cropId, startDate, endDate });
        return response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Download the pond mortality report as an Excel file. One row per active-crop pond
// in the farm, using that pond's latest observation within [startDate, endDate].
const getPondMortalityExcel = (async (request, response) => {
    try {
        const { farmId, startDate, endDate } = request.query;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send({ error: "Missing required fields: farmId, startDate, endDate" });
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        const [dateData, farmName] = await Promise.all([
            getPondMortalityExcelDataByDate(farmId, startDate, endDate, tz),
            getFarmNameById(farmId),
        ]);

        const buffer = await generatePondMortalityExcelByDate(dateData, { farmName });

        response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        response.setHeader('Content-Disposition', `attachment; filename=pond-mortality-${startDate}_to_${endDate}.xlsx`);
        return response.status(200).send(Buffer.from(buffer));
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Download the daily-mortality date grid as Excel: rows = active-crop ponds,
// one column per date (that day's dead pieces, heat-shaded), plus Cum. Mort %.
const getDailyMortalityGridExcel = (async (request, response) => {
    try {
        const { farmId, startDate, endDate } = request.query;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send({ error: "Missing required fields: farmId, startDate, endDate" });
        }

        const [data, farmName] = await Promise.all([
            getDailyMortalityGridData(farmId, startDate, endDate),
            getFarmNameById(farmId),
        ]);

        const buffer = await generateDailyMortalityGridExcel(data, { farmName, startDate, endDate });

        response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        response.setHeader('Content-Disposition', `attachment; filename=daily-mortality-${startDate}_to_${endDate}.xlsx`);
        return response.status(200).send(Buffer.from(buffer));
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

truckApiRouter.post('/createTruckFeedReadings', authenticateUser, logUserActivity, createTruckFeedReadings);
truckApiRouter.post('/createTruckFeedReadingsBulk', authenticateUser, logUserActivity, createTruckFeedReadingsBulk);
truckApiRouter.get('/getTruckFeedReadings', getTruckFeedReadings);
truckApiRouter.get('/getLatestTruckFeedReadings', getLatestTruckFeedReadings);
truckApiRouter.get('/getPondMortality', getPondMortality);
truckApiRouter.get('/getPondMortality/excel', getPondMortalityExcel);
truckApiRouter.get('/getDailyMortalityGrid/excel', getDailyMortalityGridExcel);
