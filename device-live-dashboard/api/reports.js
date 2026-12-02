import express from 'express';
import { getAvgDoAndTemperatureFromDB, getMorningEveningDOReportDataFromDB, fetchFilteredSectorsWithPonds, getFeedDispenseReportDataFromDB } from '../interfaces/db/reports.js';
import { getPondObservationsFromDB, getPondCropDetailsByFarmId, getPondDOAMByFarmId } from '../interfaces/db/do.js';
import { getPondCropAndNettingDetailsByFarmId, getAeratorRunningStatusFromDB, getAeratorAggregationsByPondIdsFromDB, getAllAeratorLocationsWithHpFromDB, getLiveAeratorUptimeByPondIdsFromDB, getFarmNameByIdFromNeo4j } from '../interfaces/db/starter.js';
import { getWaterCulturesByFarmIdFromDB } from '../interfaces/db/water_culture.js';
import { getPondPreparationsByFarmIdFromDB } from '../interfaces/db/pond_preparation.js';
import { generateDOExcelReport, generateWaterParameterExcelReport, generateAeratorRunningStatusExcelReport, generateWaterCultureExcelReport, generatePondPreparationExcelReport, generateFeedDispenseExcelReport, generateAeratorAggregationsExcelReport } from '../excel-templates.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const reportsApiRouter = Router();

async function getAvgDoAndTemperature(req, res) {
    try {
        let { pondIds = "" } = req.query;
        pondIds = pondIds.split(',')
        const { tz = "" } = req.headers

        if (!pondIds.length) {
            return response.status(400).send('Missing required field pondIds ')
        }
        let results = await getAvgDoAndTemperatureFromDB(tz, pondIds)
        return res.status(200).send(results);
    } catch (error) {
        console.log(JSON.stringify(error))
        res.status(400).send('Error occured fetching data');
    }

}

const getMorningEveningDOReport = (async (req, res) => {
    try {
        let { farmId = '', startDate, endDate, sectorIds = [] } = req.body;
        if (!farmId || !startDate || !endDate) {
            return res.status(400).send('missing required farmId,startDate,endDate')
        }
        const { tz = "Asia/Kolkata" } = req.headers;
        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));
        let doResponse = [];
        if (pondIds.length > 0) {
            const [_, _doResults, _pondObservationResult, _aerationResults] = await getMorningEveningDOReportDataFromDB(tz, pondIds, startDate, endDate, farmId);
            let doResults = _doResults.rows;
            let pondObservationResult = _pondObservationResult.rows;
            let aerationResults = _aerationResults.rows;
            if (doResults.length > 0) {
                for (const item of doResults) {
                    const { pondId, date, dos } = item;

                    const amsDos = dos.find(x => x.meridiem === 'AM') || {};
                    const pmsDos = dos.find(x => x.meridiem === 'PM') || {};

                    const pondObservation = pondObservationResult.find(x => x.pondId === pondId && x.date === date) || {};
                    let aeration = aerationResults.filter(x => x.pondId === pondId && new Date(x.date) >= new Date(date))?.at(-1);

                    doResponse.push({
                        pondId: pondId,
                        pondName: pondsMap[pondId] || '',
                        date: date,
                        "doAM": amsDos.lastValue,
                        "tempAM": amsDos.lastTemp,
                        "doPM": pmsDos.lastValue,
                        "tempPM": pmsDos.lastTemp,
                        "aerationHp": aeration?.aerationhp || '-',
                        "transparencyAm": pondObservation.transparencyAm || '-',
                        "transparencyPm": pondObservation.transparencyPm || '-',
                        "phAm": pondObservation.phAm || '-',
                        "phPm": pondObservation.phPm || '-',
                        "salinity": pondObservation.salinity || '-',
                        "waterExchange": pondObservation.waterExchange || '-',
                    });
                }
            }
        }


        if (doResponse.length === 0) {
            return res.status(404).send("No data found");
        }

        await generateDOExcelReport(res, doResponse, pondsMap);

    } catch (error) {
        console.log(error);
        res.status(400).send("Internal server error");
    }
});

const getWaterParameterReport = (async (request, response) => {
    try {
        let { farmId = '', date, sectorIds = [] } = request.body;
        if (!farmId || !date) {
            return response.status(400).send('missing required fields farmId, date')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        let [pondObservations, pondCropDetailResults] = await Promise.all([getPondObservationsFromDB(tz, farmId, date), getPondCropDetailsByFarmId(farmId)]);

        // Extract the result from Neo4j response
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

        // Check if the requested date is current date (using user's timezone)
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD format
        const isCurrentDate = date === currentDate;

        let waterParameters = [];
        for (const pondId of pondIds) {
            const pondObservation = pondObservations.find(item => item.pondId === pondId) || {};
            const cropDetails = pondCropDetails[pondId] || {};

            // Use cropId and doc from cropDetails if current date, otherwise from pondObservations
            const cropId = isCurrentDate ? cropDetails.cropId : (pondObservation.cropId || cropDetails.cropId);
            const doc = isCurrentDate ? cropDetails.doc : (pondObservation.doc || cropDetails.doc);

            waterParameters.push({
                id: pondObservation.id,
                pondId: pondId,
                pondName: pondObservation.pondName != null ? pondObservation.pondName : cropDetails.pondName || '',
                cropId: cropId,
                doc: doc,
                doAM: pondObservation.doAM,
                doPM: pondObservation.doPM,
                tempAM: pondObservation.tempAM,
                tempPM: pondObservation.tempPM,
                farmId: farmId,
                epoch: pondObservation.epoch,
                epochDate: pondObservation.epochDate,
                salinity: pondObservation.salinity,
                phAm: pondObservation.phAm,
                phPm: pondObservation.phPm,
                transparencyAm: pondObservation.transparencyAm,
                transparencyPm: pondObservation.transparencyPm,
                waterExchange: pondObservation.waterExchange,
            });

        }

        // create template excel template in excel-templates.js
        await generateWaterParameterExcelReport(response, waterParameters, pondsMap);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAeratorRunningStatusReport = (async (request, response) => {
    try {
        let { farmId = '', date, sectorIds = [] } = request.body;
        if (!farmId || !date) {
            return response.status(400).send('missing required fields farmId, date')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        let [aeratorRunningStatus, pondCropDetailResults, pondDOResults] = await Promise.all([getAeratorRunningStatusFromDB(tz, farmId, date), getPondCropAndNettingDetailsByFarmId(farmId), getPondDOAMByFarmId(tz, date, pondIds || [])]);

        // Extract the result from Neo4j response
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

        // Check if the requested date is current date (using user's timezone)
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz });
        const isCurrentDate = date === currentDate;

        // Create a map for quick DO AM lookup by pondId
        const doLookupMap = {};
        pondDOResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            doLookupMap[pondDo.pondId] = {
                doAM: amDo ? amDo.lastValue : null
            };
        });

        let aeratorStatusData = [];
        function fmt(val) {
            if (val === '' || val === undefined || val === null) return '';
            const num = Number(val);
            if (isNaN(num)) return val;
            return Math.round(num * 100) / 100;
        }
        for (const pondId of pondIds) {
            const aeratorStatus = aeratorRunningStatus.find(item => item.pondId === pondId) || {};
            const cropDetails = pondCropDetails[pondId] || {};

            // Use doc from cropDetails if current date, otherwise from aeratorStatus
            const doc = isCurrentDate ? cropDetails.doc : (aeratorStatus.doc || cropDetails.doc);
            const biomass = isCurrentDate ? cropDetails.biomass : (aeratorStatus.biomass || cropDetails.biomass);
            const stockingDensity = isCurrentDate ? cropDetails.stockingDensity : (aeratorStatus.stockingDensity || cropDetails.stockingDensity);

            // Get DO AM value from pondDOResults if available, otherwise use aeratorStatus value
            let doAM = aeratorStatus.doAM;
            if (doLookupMap[pondId]) {
                doAM = doLookupMap[pondId].doAM !== null ? doLookupMap[pondId].doAM : doAM;
            }

            aeratorStatusData.push({
                id: aeratorStatus.id,
                pondId: pondId,
                pondName: aeratorStatus.pondName != null ? aeratorStatus.pondName : cropDetails.pondName || '',
                farmId: farmId,
                doc: doc,
                stockingDensity: stockingDensity,
                doAM: fmt(doAM),
                biomass: biomass,
                aeratorsWorking: aeratorStatus.aeratorsWorking,
                aeratorsNotWorking: aeratorStatus.aeratorsNotWorking,
                leavesNotWorking: aeratorStatus.leavesNotWorking,
                totalHpRunning: aeratorStatus.totalHpRunning,
                requestedHp: aeratorStatus.requestedHp,
                currentCarryingCapacity: aeratorStatus.currentCarryingCapacity,
                requiredCarryingCapacity: aeratorStatus.requiredCarryingCapacity,
                waterExchange: aeratorStatus.waterExchange,
                flowThrough: aeratorStatus.flowThrough || false,
                epoch: aeratorStatus.epoch,
                epochDate: aeratorStatus.epochDate,
                createdAt: aeratorStatus.createdAt
            });
        }

        // create template excel template in excel-templates.js
        await generateAeratorRunningStatusExcelReport(response, aeratorStatusData, pondsMap);

    } catch (error) {
        console.error("Error generating report:", error);
        response.status(400).send("Internal server error");
    }
});

const getWaterCultureReport = (async (request, response) => {
    try {
        let { farmId = '', sectorIds = [] } = request.body;
        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        let waterCultures = await getWaterCulturesByFarmIdFromDB(farmId);

        // Filter water cultures to only include ponds that are in the selected sectors
        if (pondIds.length > 0) {
            waterCultures = waterCultures.filter(wc => pondIds.includes(wc.pondId));
        }

        // create template excel template in excel-templates.js
        await generateWaterCultureExcelReport(response, waterCultures, pondsMap);

    } catch (error) {
        console.error("Error generating water culture report:", error);
        response.status(400).send("Internal server error");
    }
});

const getPondPreparationReport = (async (request, response) => {
    try {
        let { farmId = '', sectorIds = [] } = request.body;
        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        let pondPreparations = await getPondPreparationsByFarmIdFromDB(farmId);

        // Filter pond preparations to only include ponds that are in the selected sectors
        if (pondIds.length > 0) {
            pondPreparations = pondPreparations.filter(pp => pondIds.includes(pp.pondId));
        }

        // create template excel template in excel-templates.js
        await generatePondPreparationExcelReport(response, pondPreparations, pondsMap);

    } catch (error) {
        console.error("Error generating pond preparation report:", error);
        response.status(400).send("Internal server error");
    }
});

const getFeedDispenseReport = (async (request, response) => {
    try {
        let { farmId = '', startDate, endDate, sectorIds = [] } = request.body;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send('missing required fields farmId, startDate, endDate');
        }

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        let feedDispenseData = [];
        if (pondIds.length > 0) {
            feedDispenseData = await getFeedDispenseReportDataFromDB(farmId, pondIds, startDate, endDate);
        }

        if (feedDispenseData.length === 0) {
            return response.status(404).send("No data found");
        }

        await generateFeedDispenseExcelReport(response, feedDispenseData, pondsMap);

    } catch (error) {
        console.error("Error generating feed dispense report:", error);
        response.status(400).send("Internal server error");
    }
});





const getAeratorAggregationsReport = (async (req, res) => {
    try {
        let { farmId = '', startDate, endDate, sectorIds = [] } = req.body;
        if (!farmId || !startDate || !endDate) {
            return res.status(400).send('missing required farmId, startDate, endDate');
        }

        let results = await fetchFilteredSectorsWithPonds(farmId, sectorIds);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.values(pondsMap).flatMap(sector => Object.keys(sector.ponds));

        if (pondIds.length === 0) {
            return res.status(404).send("No ponds found");
        }

        // Get fixed HP from Neo4j for each aerator location
        const aeratorLocations = await getAllAeratorLocationsWithHpFromDB();
        const hpMap = {};
        const seqMap = {};
        const farmMap = {};
        const pondMap = {};
        for (const al of aeratorLocations) {
            hpMap[al.locationId] = al.hp || 0;
            seqMap[al.locationId] = al.sequenceNumber || 0;
            farmMap[al.locationId] = al.farmId;
            pondMap[al.locationId] = al.pondId;
        }

        const today = new Date().toISOString().split('T')[0];
        const includesCurrentDate = endDate >= today;

        // For past dates: get from aggregations table
        const pastEndDate = includesCurrentDate ? new Date(new Date(today).getTime() - 86400000).toISOString().split('T')[0] : endDate;
        let data = [];

        if (startDate <= pastEndDate) {
            const aggResult = await getAeratorAggregationsByPondIdsFromDB(pondIds, startDate, pastEndDate);
            data = aggResult.rows.map(row => ({
                ...row,
                fixedHp: hpMap[row.locationId] || 0
            }));
        }

        // For current date: calculate on-the-fly from iot.aerator
        if (includesCurrentDate) {
            const liveResult = await getLiveAeratorUptimeByPondIdsFromDB(pondIds, today);
            for (const row of liveResult.rows) {
                const fixedHp = hpMap[row.locationId] || 0;
                const uptimeSeconds = parseFloat(row.uptimeSeconds) || 0;
                const uptimeHours = uptimeSeconds / 3600;
                data.push({
                    date: row.date,
                    hp: parseFloat((fixedHp * uptimeHours).toFixed(3)),
                    uptime: parseFloat(uptimeSeconds.toFixed(2)),
                    locationId: row.locationId,
                    sequenceNumber: seqMap[row.locationId] || 0,
                    farmId: farmMap[row.locationId] || '',
                    pondId: row.pondId,
                    fixedHp: fixedHp
                });
            }
        }

        if (data.length === 0) {
            return res.status(404).send("No data found");
        }

        // Build summary: per-sector if sectorIds given, else overall farm
        const pondToSector = {};
        for (const sectorId in pondsMap) {
            const sector = pondsMap[sectorId];
            if (sector.ponds) {
                for (const pondId in sector.ponds) {
                    pondToSector[pondId] = { sectorId, sectorName: sector.name };
                }
            }
        }

        const groupBySector = Array.isArray(sectorIds) && sectorIds.length > 0;
        const farmName = groupBySector ? '' : await getFarmNameByIdFromNeo4j(farmId);
        const summary = {};
        for (const row of data) {
            let key, label;
            if (groupBySector) {
                const s = pondToSector[row.pondId];
                key = s?.sectorId || 'unknown';
                label = s?.sectorName || 'Unknown Sector';
            } else {
                key = 'farm';
                label = `Farm: ${farmName || row.farmId || farmId}`;
            }
            if (!summary[key]) summary[key] = { label, uptimeSeconds: 0, hp: 0 };
            summary[key].uptimeSeconds += parseFloat(row.uptime) || 0;
            summary[key].hp += parseFloat(row.hp) || 0;
        }

        const summaryRows = Object.values(summary).map(s => ({
            label: s.label,
            uptimeHours: parseFloat((s.uptimeSeconds / 3600).toFixed(2)),
            hp: parseFloat(s.hp.toFixed(2))
        }));

        // Build pond + day-wise aggregation: one row per (pondId, date)
        const pondDayMap = {};
        for (const row of data) {
            const key = `${row.pondId}|${row.date}`;
            if (!pondDayMap[key]) {
                pondDayMap[key] = {
                    pondId: row.pondId,
                    date: row.date,
                    uptimeSeconds: 0,
                    hp: 0,
                    aeratorCount: 0
                };
            }
            pondDayMap[key].uptimeSeconds += parseFloat(row.uptime) || 0;
            pondDayMap[key].hp += parseFloat(row.hp) || 0;
            pondDayMap[key].aeratorCount += 1;
        }

        const pondDayRows = Object.values(pondDayMap)
            .map(r => ({
                date: r.date,
                pondId: r.pondId,
                aeratorCount: r.aeratorCount,
                uptimeHours: parseFloat((r.uptimeSeconds / 3600).toFixed(2)),
                hp: parseFloat(r.hp.toFixed(2))
            }))
            .sort((a, b) => {
                if (a.date !== b.date) return a.date.localeCompare(b.date);
                return a.pondId.localeCompare(b.pondId);
            });

        await generateAeratorAggregationsExcelReport(res, data, pondsMap, summaryRows, groupBySector, pondDayRows);

    } catch (error) {
        console.error("Error generating aerator aggregations report:", error);
        res.status(400).send("Internal server error");
    }
});

reportsApiRouter.get('/getAvgDoAndTemperature', getAvgDoAndTemperature);
reportsApiRouter.post('/getMorningEveningDOReport', authenticateUser, logUserActivity, getMorningEveningDOReport);
reportsApiRouter.post('/getWaterParameterReport', authenticateUser, logUserActivity, getWaterParameterReport);
reportsApiRouter.post('/getAeratorRunningStatusReport', authenticateUser, logUserActivity, getAeratorRunningStatusReport);
reportsApiRouter.post('/getWaterCultureReport', authenticateUser, logUserActivity, getWaterCultureReport);
reportsApiRouter.post('/getPondPreparationReport', authenticateUser, logUserActivity, getPondPreparationReport);
reportsApiRouter.post('/getFeedDispenseReport', authenticateUser, logUserActivity, getFeedDispenseReport);
reportsApiRouter.post('/getAeratorAggregationsReport', authenticateUser, logUserActivity, getAeratorAggregationsReport);