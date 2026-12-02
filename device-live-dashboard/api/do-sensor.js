import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushDOReadingToNATS, pushHatcheryDoReadingToNATS } from '../interfaces/nats/publisher.js'
import { broadcastDoReadingsToSocket, broadcastHatcheryDoReadingsToSocket } from '../interfaces/socket.js'
import { upsertPondObservationsToDB, createWaterExchangeReadingsToDB, getAllDoStatusFromDB, getAllPondsInFarmFromDB, getDoConfigFromDB, getDoReadingsFromDB, getMorningEveningDOFromDB, getPondObservationsFromDB, getPondsBoundariesFromDB, getWaterExchangeReadingsFromDB, getLastPondObservationsFromDB, updatePondSalinity, getPondCropDetailsByFarmId, updateWaterParametersFromDB, getDOMetricsFromDB, getDOMetricsForFarmsFromDB, getDOMetricsForFarmsWithPondsFromDB, getPondDOMetricsBySectorFromDB, getPondDOMetricsBySectorForFarmsFromDB, createManualDoEntriesInDB } from '../interfaces/db/do.js';
import { getPondDOAMByFarmId } from '../interfaces/db/do.js'
import { getAllReadingsFromKV, saveDoRedingToKV, saveHatcheryDoRedingToKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { logger } from '../interfaces/logger.js';
export const doApiRouter = Router();
const createDOReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { epoch } = reqData;
        if (!epoch) {
            return response.status(400).send('missing required fields epoch')
        }
        await Promise.all([broadcastDoReadingsToSocket(reqData), pushDOReadingToNATS(reqData), saveDoRedingToKV(reqData)]);
        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const errInfo = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }

        return response.status(200).send(errInfo);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const createHatcheryDOReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { epoch } = reqData;
        if (!epoch) {
            return response.status(400).send('missing required fields epoch')
        }
        await Promise.all([broadcastHatcheryDoReadingsToSocket(reqData), pushHatcheryDoReadingToNATS(reqData), saveHatcheryDoRedingToKV(reqData)]);
        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const errInfo = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }

        return response.status(200).send(errInfo);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Simple DO insert for a pond — wraps pushDOReadingToNATS so the worker path
// (bulk insert into iot.do + DO-rule re-evaluation + RPC) runs unchanged.
const createPondDoReading = (async (request, response) => {
    try {
        const {
            pondId,
            farmId = '',
            tenantId = '',
            deviceId = '',
            pondName = '',
            do: doVal,
            temp = 0,
            saturationPCT = 0,
            epoch,
            lat,
            long
        } = request.body || {};

        if (!pondId) {
            return response.status(400).send('missing required field: pondId');
        }
        if (doVal === undefined || doVal === null || isNaN(Number(doVal))) {
            return response.status(400).send('missing required field: do (numeric)');
        }

        const effectiveEpoch = Number(epoch) > 0 ? Number(epoch) : Math.floor(Date.now() / 1000);

        const reqData = {
            pondId,
            farmId,
            tenantId,
            deviceId,
            name: pondName,
            epoch: effectiveEpoch,
            do: Number(doVal),
            temp: Number(temp) || 0,
            saturationPCT: Number(saturationPCT) || 0,
            lat: lat !== undefined && lat !== null ? Number(lat) : 0,
            long: long !== undefined && long !== null ? Number(long) : 0,
            reasonForPacket: 'M'
        };

        await Promise.all([
            broadcastDoReadingsToSocket(reqData),
            pushDOReadingToNATS(reqData),
            saveDoRedingToKV(reqData)
        ]);

        return response.status(200).send({
            statusCode: 200,
            statusMsg: 'DO reading queued',
            pondId,
            do: reqData.do,
            lat: reqData.lat,
            long: reqData.long,
            epoch: effectiveEpoch
        });
    } catch (error) {
        console.error('createPondDoReading error:', error);
        response.status(400).send('Internal server error');
    }
});

const getDoStatus = (async (request, response) => {
    try {
        let redings = await getAllReadingsFromKV('do:*:data');//getDoReadingsFromDB();

        return response.status(200).send(redings);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const cacheDoLatestReadings = (async (request, response) => {
    try {
        const latestReadings = await getDoReadingsFromDB();
        for (const reading of latestReadings) {
            await saveDoRedingToKV(reading);
        }
        return response.status(200).send("cached successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId = '', isCommonDevice = false, isHatcheryDevice = false } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }
        let responses = await getDoConfigFromDB(deviceId, isCommonDevice);
        let configs = [];
        let doOperationMode = 0;
        for (const item of responses) {
            let { posts = "", pondName = "", pondId = "", tankName = "", tankId = "", salinity, locationId = "", operationMode, isActive, hatcheryId = "", rfId = "" } = item.get(0);
            doOperationMode = operationMode;
            if (operationMode === 2) {
                configs.push(`${tankName}|${tankId}|${salinity}|${locationId}|${hatcheryId}|${isActive}|${rfId}`);
            } else {
                configs.push(`${posts.hashCode()}|${pondName}|${pondId}|${salinity}|${locationId}|${isActive}`);
            }
        }
        await logGetConfigToNATS({ device: "DO-Config", deviceId: deviceId, isCommonDevice: isCommonDevice, isHatcheryDevice: isHatcheryDevice, configs: configs, operationMode: doOperationMode });
        let version = JSON.stringify(configs || {}).hashCode();
        return response.status(200).send({ version, operationMode: doOperationMode, config: configs });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAllDoStatus = (async (request, response) => {
    try {
        let responses = await getAllReadingsFromKV('do:*:data');// getAllDoStatusFromDB();

        return response.status(200).send(responses || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getLatestHatcheryDoReadings = (async (request, response) => {
    try {
        let responses = await getAllReadingsFromKV('hatcheryDo:*:data');

        return response.status(200).send(responses || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getPondsBoundaries = (async (request, response) => {
    try {
        let { pondId = '' } = request.query;
        if (!pondId) {
            return response.status(400).send('missing required pondId')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let results = await getPondsBoundariesFromDB(pondId);
        const { posts = '[]' } = results[0]?.get(0) || {};
        let config = {
            posts: JSON.parse(posts)
        }
        const locationVersion = posts.hashCode();
        const version = JSON.stringify(config).hashCode()
        await logGetConfigToNATS({ device: "DO-Pond-Boundaries", deviceId: pondId, pondId: pondId, ...config });
        return response.status(200).send({ version, locationVersion, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getMorningEveningDO = (async (request, response) => {
    try {
        let { farmId = '', pondId = '', startDate, endDate } = request.query;
        if ((!farmId && !pondId) || !startDate || !endDate) {
            return response.status(400).send('missing required fields: at least farmId or pondId, startDate, endDate')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        // If pondId is provided, use it as priority
        let pondIds = [];
        let pondsMap = {};
        let results = await getAllPondsInFarmFromDB(farmId);
        pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        pondIds = pondId ? [pondId] : Object.keys(pondsMap);

        let doResponse = [];
        if (pondIds.length > 0) {
            const [_, _doResults, _waterExchangeResults, _aerationResults] = await getMorningEveningDOFromDB(tz, farmId || '', pondIds, startDate, endDate);
            let doResults = _doResults.rows;
            let waterExchangeResults = _waterExchangeResults.rows;
            let aerationResults = _aerationResults.rows;
            if (doResults.length > 0) {
                for (const item of doResults) {
                    const { pondId, date, dos } = item;

                    const amsDos = dos.find(x => x.meridiem === 'AM') || {};
                    const pmsDos = dos.find(x => x.meridiem === 'PM') || {};

                    const pondObservations = waterExchangeResults.find(x => x.pondId === pondId && x.date === date) || {};
                    let aeration = aerationResults.filter(x => x.pondId === pondId && new Date(x.date) >= new Date(date))?.at(-1);

                    doResponse.push({
                        pondId: pondId,
                        pondName: pondsMap[pondId] || '',
                        date: date,
                        "doAM": amsDos.lastValue,
                        "epochAM": amsDos.lastEpoch,
                        "tempAM": amsDos.lastTemp,
                        "doPM": pmsDos.lastValue,
                        "epochPM": pmsDos.lastEpoch,
                        "tempPM": pmsDos.lastTemp,
                        "waterExchange": pondObservations.waterExchange || 0,
                        "transparencyAm": pondObservations.transparencyAm || 0,
                        "transparencyPm": pondObservations.transparencyPm || 0,
                        "phAm": pondObservations.phAm || 0,
                        "phPm": pondObservations.phPm || 0,
                        "salinity": pondObservations.salinity || 0,
                        "aerationHp": aeration?.aerationhp || 0,
                        "waterExchangeEpoch": pondObservations.epoch || 0,
                        "aerationEpoch": aeration?.epoch || 0,
                    });
                }
            }
        }

        return response.status(200).send(doResponse);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const createWaterExchangeReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { epoch, pondId, farmId, pondName, waterexchange } = reqData;
        if (!epoch || !pondId || !farmId || !pondName || !waterexchange) {
            return response.status(400).send('missing required fields epoch,pondId,farmId,pondName,waterexchange')
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const result = await createWaterExchangeReadingsToDB(pondId, farmId, pondName, waterexchange, epoch, epochDate);
        return response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getWaterExchangeReadings = (async (request, response) => {
    try {
        const reqData = request.query;

        let { farmId, startDate, endDate } = reqData;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send('missing required fields farmId,startDate,endDate')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let results = await getWaterExchangeReadingsFromDB(tz, farmId, startDate, endDate);
        return response.status(200).send(results);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getPondObservations = (async (request, response) => {
    try {
        const reqData = request.query;

        let { farmId, date } = reqData;
        if (!farmId || !date) {
            return response.status(400).send('missing required fields farmId, date')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let [pondObservations, pondCropDetailResults] = await Promise.all([getPondObservationsFromDB(tz, farmId, date), getPondCropDetailsByFarmId(farmId)]);

        // Extract the result from Neo4j response
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

        // Check if the requested date is current date (using user's timezone)
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD format
        const isCurrentDate = date === currentDate;

        const pondIds = Object.keys(pondCropDetails);
        const pondDOResults = await getPondDOAMByFarmId(tz, date, pondIds);

        // Create a map for quick DO lookup by pondId
        const doLookupMap = {};
        pondDOResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                doAM: amDo ? amDo.lastValue : null,
                doPM: pmDo ? pmDo.lastValue : null,
                tempAM: amDo ? amDo.lastTemp : null,
                tempPM: pmDo ? pmDo.lastTemp : null
            };
        });
        let results = [];

        function fmt(val) {
            if (val === '' || val === undefined || val === null) return '';
            const num = Number(val);
            if (isNaN(num)) return val;
            return Math.round(num * 100) / 100;
        }

        for (const pondId of pondIds) {
            const pondObservation = pondObservations.find(item => item.pondId === pondId) || {};
            const cropDetails = pondCropDetails[pondId] || {};

            // Use cropId and doc from cropDetails if current date, otherwise from pondObservations
            const cropId = isCurrentDate ? cropDetails.cropId : (pondObservation.cropId || cropDetails.cropId);
            const doc = isCurrentDate ? cropDetails.doc : (pondObservation.doc || cropDetails.doc);

            // Get DO values from pondDOResults if available, otherwise use aeratorStatus values
            let doAM = pondObservation.doAM;
            let doPM = pondObservation.doPM;
            let tempAM = pondObservation.tempAM;
            let tempPM = pondObservation.tempPM;

            if (doLookupMap[pondId]) {
                doAM = doLookupMap[pondId].doAM !== null ? doLookupMap[pondId].doAM : doAM;
                doPM = doLookupMap[pondId].doPM !== null ? doLookupMap[pondId].doPM : doPM;
                tempAM = doLookupMap[pondId].tempAM !== null ? doLookupMap[pondId].tempAM : tempAM;
                tempPM = doLookupMap[pondId].tempPM !== null ? doLookupMap[pondId].tempPM : tempPM;
            }


            results.push({
                id: pondObservation.id,
                pondId: pondId,
                pondName: pondObservation.pondName != null ? pondObservation.pondName : cropDetails.pondName || '',
                cropId: cropId,
                doc: doc,
                doAm: fmt(doAM),
                doPm: fmt(doPM),
                tempAm: fmt(tempAM),
                tempPm: fmt(tempPM),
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

        return response.status(200).send(results);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const upsertPondObservations = (async (request, response) => {
    try {
        const reqData = request.body;
        //check reqData is array
        if (!Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type array');
        }

        // get list of pondIds from reqData
        let pondIds = reqData.map(item => item.pondId).filter(pondId => pondId);
        if (pondIds.length === 0) {
            return response.status(400).send('missing required fields pondId in request body');
        }

        const pondLastObservationResult = await getLastPondObservationsFromDB(pondIds);
        const pondLastObservations = pondLastObservationResult.reduce((acc, row) => {
            acc[row.pondId] = {
                epoch: row.epoch,
                salinity: row.salinity
            };
            return acc;
        }, {});

        const observationsToSave = [];
        const salinityToUpdate = [];
        for (const item of reqData) {
            let { id = 0, epoch, pondId = "", farmId = "", pondName = "", aerationHp = 0, phAm = 0, phPm = 0, transparencyAm = 0, transparencyPm = 0, salinity = 0, waterExchange = 0, date, cropId = "", doc = 0, doAm = 0,
                doPm = 0, tempAm = 0, tempPm = 0 } = item;
            if (epoch && pondId) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();
                observationsToSave.push({ id, pondId, farmId, pondName, aerationHp, phAm, phPm, transparencyAm, transparencyPm, salinity, waterExchange, epoch, epochDate, date, cropId, doc, doAm, doPm, tempAm, tempPm });

                if (!pondLastObservations[pondId] || pondLastObservations[pondId].epoch <= epoch) {
                    salinityToUpdate.push({
                        pondId: pondId,
                        salinity: salinity || (pondLastObservations[pondId] ? pondLastObservations[pondId].salinity : 0)
                    });
                }
            }
        }
        if (observationsToSave.length > 0) {
            await Promise.all([upsertPondObservationsToDB(observationsToSave), updatePondSalinity(salinityToUpdate)]);
        }
        return response.status(200).send("saved successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const updateWaterParameters = (async (request, response) => {
    try {
        const { pondId, pondName, farmId, date, AMOrPM, epoch, ph, transparency, waterExchange, salinity } = request.body;
        if (!pondId || !farmId || !date || !AMOrPM) {
            return response.status(400).send('Missing required fields: pondId, farmId, date, or AMOrPM');
        }

        const tz = process.env.TZ || "Asia/Kolkata";

        const [pondDOResults, pondCropDetailResults] = await Promise.all([getPondDOAMByFarmId(tz, date, [pondId]), getPondCropDetailsByFarmId(farmId)]);

        // Extract cropDetails result from Neo4j response
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};
        const cropDetails = pondCropDetails[pondId] || {};
        const cropId = cropDetails?.cropId || null;
        const doc = cropDetails?.doc || null;

        // conert epoch to epochDate
        const epochDate = new Date(epoch * 1000).toISOString();

        // Create a map for quick DO lookup by pondId
        const doLookupMap = {};
        pondDOResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                doAM: amDo ? amDo.lastValue : null,
                doPM: pmDo ? pmDo.lastValue : null,
                tempAM: amDo ? amDo.lastTemp : null,
                tempPM: pmDo ? pmDo.lastTemp : null
            };
        });
        const doData = doLookupMap[pondId] || {};

        // Initialize AM/PM specific fields
        let phAM = null, phPM = null;
        let transparencyAM = null, transparencyPM = null;

        // Assign based on AMOrPM
        if (AMOrPM === "AM") {
            phAM = ph ?? null;
            transparencyAM = transparency ?? null;
        } else if (AMOrPM === "PM") {
            phPM = ph ?? null;
            transparencyPM = transparency ?? null;
        }

        // Merge final observations
        const observationsToSave = {
            pondId,
            pondName,
            farmId,
            cropId,
            doc,
            date,
            epoch,
            epochDate,
            phAM,
            phPM,
            transparencyAM,
            transparencyPM,
            waterExchange,
            salinity,
            doAM: doData.doAM,
            doPM: doData.doPM,
            tempAM: doData.tempAM,
            tempPM: doData.tempPM
        };

        var result = await updateWaterParametersFromDB(observationsToSave);
        return response.status(200).send("saved successfully");


    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getDOMetrics = (async (request, response) => {
    try {
        let { farmId } = request.params;
        if (!farmId) {
            return response.status(400).send('missing required field: farmId')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        let metrics = await getDOMetricsFromDB(tz, farmId);
        return response.status(200).send(metrics);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getDOMetricsV2 = (async (request, response) => {
    try {
        const { farmIds } = request.query;
        if (!farmIds) {
            return response.status(400).send('missing required field: farmIds')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);
        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field: farmIds')
        }

        const metricsByFarm = await getDOMetricsForFarmsFromDB(tz, farmIdList);

        const data = farmIdList.map((farmId) => {
            const { farmName, ...metrics } = metricsByFarm[farmId] || { farmName: null, farmLevel: { AM: {}, PM: {} }, sectorLevel: {} };
            return {
                farmId,
                farmName,
                data: metrics
            };
        });

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getDOMetricsV3 = (async (request, response) => {
    try {
        const { farmIds } = request.query;
        if (!farmIds) {
            return response.status(400).send('missing required field: farmIds')
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);
        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field: farmIds')
        }

        const metricsByFarm = await getDOMetricsForFarmsWithPondsFromDB(tz, farmIdList);

        const data = farmIdList.map((farmId) => {
            const { farmName, ...metrics } = metricsByFarm[farmId] || { farmName: null, farmLevel: { AM: {}, PM: {} }, sectors: [] };
            return {
                farmId,
                farmName,
                data: metrics
            };
        });

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getPondDOMetricsBySector = async (request, response) => {
    try {
        const { farmId, sectorId } = request.query;

        if (!farmId || !sectorId) {
            return response.status(400).send('missing required fields: farmId and sectorId');
        }

        const { tz = "Asia/Kolkata" } = request.headers;

        const result = await getPondDOMetricsBySectorFromDB(farmId, sectorId, tz);

        return response.status(200).send({
            message: "success",
            data: result
        });
    } catch (error) {
        console.error("Error fetching pond DO metrics by sector:", error);
        return response.status(500).send("Internal server error");
    }
};

const getPondDOMetricsBySectorV2 = async (request, response) => {
    try {
        const { farmIds } = request.query;

        if (!farmIds) {
            return response.status(400).send('missing required field: farmIds');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);
        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field: farmIds');
        }

        const { tz = "Asia/Kolkata" } = request.headers;

        const resultsByFarm = await getPondDOMetricsBySectorForFarmsFromDB(farmIdList, tz);

        const data = farmIdList.map((farmId) => {
            const { farmName, sectors } = resultsByFarm[farmId] || { farmName: null, sectors: [] };
            return {
                farmId,
                farmName,
                sectors
            };
        });

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching pond DO metrics by sector v2:", error);
        return response.status(500).send("Internal server error");
    }
};

// POST /api/do/manualEntry
// Body: [{ pondId, do, temp, epoch }]  — each row carries its own epoch (Unix seconds)
const createManualDoEntries = async (request, response) => {
    try {
        const readings = request.body;
        if (!Array.isArray(readings) || readings.length === 0) {
            return response.status(400).send({ statusCode: 400, statusMsg: 'body must be a non-empty array of { pondId, do, temp, epoch }' });
        }
        for (const [i, r] of readings.entries()) {
            if (!r.pondId) return response.status(400).send({ statusCode: 400, statusMsg: `readings[${i}].pondId is required` });
            if (r.do === undefined || r.do === null || isNaN(Number(r.do))) return response.status(400).send({ statusCode: 400, statusMsg: `readings[${i}].do must be numeric` });
            if (!r.epoch || isNaN(Number(r.epoch))) return response.status(400).send({ statusCode: 400, statusMsg: `readings[${i}].epoch is required (Unix seconds)` });
        }
        const inserted = await createManualDoEntriesInDB(readings);
        return response.status(200).send({ statusCode: 200, statusMsg: 'success', inserted });
    } catch (err) {
        logger.error(`createManualDoEntries failed: ${err.message}`);
        return response.status(500).send({ statusCode: 500, statusMsg: 'Internal server error' });
    }
};

doApiRouter.post('/createDoReadings', authenticateUser, logUserActivity, createDOReadings);
doApiRouter.post('/createHatcheryDoReadings', authenticateUser, logUserActivity, createHatcheryDOReadings);
doApiRouter.post('/createPondDoReading', authenticateUser, logUserActivity, createPondDoReading);
doApiRouter.post('/manualEntry', authenticateUser, logUserActivity, createManualDoEntries);
doApiRouter.get('/getDoStatus', getDoStatus);
doApiRouter.get('/cacheLatestReadings', cacheDoLatestReadings);
doApiRouter.get('/getconfiguration', getconfiguration);
doApiRouter.get('/getAllDoStatus', getAllDoStatus);
doApiRouter.get('/getLatestHatcheryDoReadings', getLatestHatcheryDoReadings);
doApiRouter.get('/getPondsBoundaries', getPondsBoundaries);
doApiRouter.get('/getMorningEveningDO', getMorningEveningDO);
doApiRouter.post('/createWaterExchangeReadings', authenticateUser, logUserActivity, createWaterExchangeReadings);
doApiRouter.get('/getWaterExchangeReadings', getWaterExchangeReadings);
doApiRouter.post('/upsertPondObservations', authenticateUser, logUserActivity, upsertPondObservations);
doApiRouter.post('/updateWaterParameters', authenticateUser, logUserActivity, updateWaterParameters);
doApiRouter.get('/getPondObservations', getPondObservations);
doApiRouter.get('/getDOMetrics/:farmId', getDOMetrics);
doApiRouter.get('/V2/getDOMetrics', getDOMetricsV2);
doApiRouter.get('/V3/getDOMetrics', getDOMetricsV3);
doApiRouter.get('/getPondDOMetricsBySector', getPondDOMetricsBySector);
doApiRouter.get('/V2/getPondDOMetricsBySector', getPondDOMetricsBySectorV2);

