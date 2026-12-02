import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushStarterReadingsToNATS } from '../interfaces/nats/publisher.js'
import { broadcastStarterReadingsToSocket } from '../interfaces/socket.js'
import { getAeratorPercentageFromDB, getLatestReadingsFromDB, getStarterConfigFromDB, getStarterDeviceIdUnderNodeHierarchyFromDB, getStarterRoutineForPondsFromDB, getStarterRoutineFromDB, getstarterReadingsFromDB, getAerationUpFromDB, getAerationUpByPondFromDB, getAerationUpByAeratorFromDB, createAeratorActivityLogToDB, getAeratorActivityLogFromDB, getAerationUpByPondFromDBV2, createAerationHpReadingsToDB, upsertAerationHpReadingsToDB, getAerationHpReadingsFromDB, getAeratorRunningStatusFromDB, getPondCropAndNettingDetailsByFarmId, upsertAeratorRunningStatusToDB, upsertAeratorTotalRunningToDB, getAerationHistoryFromDB, getWaterExchangeHistoryFromDB, getPondDetailsByFarmId, bulkUpdateWaterExchangeFromDB, bulkUpsertAeratorTotalRunningToDB, getStarterLocationAndFarmByDeviceIdFromDB, getAeratorLocationAndPondByLocationIdFromDB, insertManualAeratorActivityLogToDB } from '../interfaces/db/starter.js';
import { getPondDOAMByFarmId, updateWaterExchangeFromDB } from '../interfaces/db/do.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const starterApiRouter = Router();
import fetch from 'node-fetch';
import { getLocalISOString, safeParseArray } from '../utils.js';
import { getTimezoneOffset } from './feeder-sensor.js';
import { getAllReadingsFromKV, processAeratorSensorReadingsAndSaveToKV, saveAeratorRedingToKV, saveStarterReadingToKV } from '../interfaces/kv.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { STARTER_LOG_ACTION_TYPE } from '../enum.js';

const createStarterReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epoch) {
            return response.status(400).send('epoch required')
        }

        // Calculate HP per port: P = √3 × V × I × PF × η, HP = P / 746
        const PF = 0.8, EFF = 0.875;
        const voltage = reqData.voltage || 0;
        // reqData.hps = (reqData.currents || []).map(current =>
        //     Math.round(((Math.sqrt(3) * voltage * current * PF * EFF) / 746) * 1000) / 1000
        // );

        const starterMeta = await getStarterLocationAndFarmByDeviceIdFromDB(reqData.deviceId);
        const starterReadingForKV = { ...reqData, locationId: starterMeta?.locationId || '', farmId: starterMeta?.farmId || '' };
        await Promise.all([broadcastStarterReadingsToSocket(reqData), pushStarterReadingsToNATS(reqData), processAeratorSensorReadingsAndSaveToKV(reqData), saveStarterReadingToKV(starterReadingForKV)]);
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

const getStarterReadings = (async (request, response) => {
    try {
        const { deviceId, limit = 20 } = request.query;
        if (!limit) {
            return response.status(400).send('Missing required fields deviceId and limit ');
        }
        let responses = await getstarterReadingsFromDB(deviceId, limit);
        return response.status(200).send(responses || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
const getconfiguration = (async (request, response) => {
    try {
        let { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        let responses = await getStarterConfigFromDB(deviceId);
        let config = responses.map(x => x.get(0));
        // locationId is the StarterLocation id — one per device, so it sits
        // alongside farmId rather than inside the per-port config entries.
        let finalConfig = [], minVoltage = 0, maxVoltage = 0, farmId = '', tz = '', locationId = '';
        if (config) {
            for (const item of config) {
                minVoltage = item.minVoltage;
                maxVoltage = item.maxVoltage;
                farmId = item.farmId || farmId;
                locationId = item.locationId || locationId;
                tz = item.tz || tz;
                let maxCurrents = safeParseArray(item.maxCurrents);
                let minCurrents = safeParseArray(item.minCurrents);
                finalConfig.push({
                    portNo: item.portNo,
                    alId: item.alId,
                    alName: item.alName,
                    pndId: item.pndId,
                    pondName: item.pondName,
                    maxCurrent: maxCurrents[item.portNo - 1] || 0,
                    minCurrent: minCurrents[item.portNo - 1] || 0
                });
            }
        }
        // Add timezone offset
        const { tzHour, tzMin } = getTimezoneOffset(tz);

        response.setHeader('version', JSON.stringify(finalConfig || {}).hashCode());
        let version = `${JSON.stringify(finalConfig || {})}+${minVoltage}+${maxVoltage}`.hashCode();
        await logGetConfigToNATS({ device: "Starter-Config", deviceId, ...finalConfig });
        const body = { version, farmId, locationId, minVoltage, maxVoltage, tz, tzHour, tzMin, config: finalConfig };
        response.status(200).send(body);

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.GET_CONFIGURATION, body);
            } catch (err) {
                console.log(`[getconfiguration] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getroutines = (async (request, response) => {
    try {
        let { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        let routine = {};
        let routineName = '';
        let routinesDBResponse = await getStarterRoutineFromDB(deviceId);
        let pondsObjects = routinesDBResponse.map(x => x.get(0));
        if (pondsObjects.length > 0) {
            let routineConfigs = await getStarterRoutineForPondsFromDB(pondsObjects.map(x => x.pondId))
            if (routineConfigs.length > 0) {
                routineName = routineConfigs[0].routineName || '';
                for (const pondsObject of pondsObjects) {
                    let areationConfig = routineConfigs.filter(x => x.pond_id === pondsObject.pondId)[0] || {};
                    if (areationConfig.pond_id === pondsObject.pondId) {
                        for (const item of areationConfig.aeration || []) {
                            if (item.onList.indexOf(pondsObject.al) > -1) {
                                routine[pondsObject.portNo] = [...routine[pondsObject.portNo] || [], `${item.startTime}-${item.endTime}`]
                            }
                        }
                    }

                }
            }
        }

        let version = JSON.stringify(routine || {}).hashCode();
        const body = { version, routine, routineName };
        response.status(200).send(body);

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.GET_ROUTINE, body);
            } catch (err) {
                console.log(`[getroutines] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.error(error);
        response.status(400).send("Internal server error");
    }
});

const getAeratorsStatus = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        let routinesDBResponse = await getAllReadingsFromKV('aerator:*:data');//getLatestReadingsFromDB();
        return response.status(200).send(routinesDBResponse);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getStarterLatestReadings = (async (request, response) => {
    try {
        const { farmId } = request.query;
        let readings = await getAllReadingsFromKV('starter:*:data');
        if (farmId) {
            readings = readings.filter(r => r && r.farmId === farmId);
        }
        return response.status(200).send(readings);
    } catch (error) {
        console.log('[getStarterLatestReadings] error:', error);
        response.status(400).send("Internal server error");
    }
});

const operateAerators = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { nodeId, nodeType, onOff, user = "server" } = reqData;
        if (!nodeId || !nodeType) {
            return response.status(400).send('Missing required fields nodeId, nodeType,onOff');
        }

        let rpcDeviceIds = await getStarterDeviceIdUnderNodeHierarchyFromDB(nodeType, nodeId);
        let remoteRpcCallBody = [];
        let aeratorActivityLog = [];
        let dt = new Date()
        let epoch = Math.floor(dt.getTime() / 1000);
        let createdAt = dt.toISOString();

        // Group by deviceId to combine ports
        let deviceMap = new Map();
        for (const x of rpcDeviceIds) {
            let deviceDetails = x.get(0);
            let deviceId = deviceDetails.deviceId.toUpperCase();
            if (!deviceMap.has(deviceId)) {
                deviceMap.set(deviceId, { details: deviceDetails, ports: [] });
            }
            deviceMap.get(deviceId).ports.push(...(deviceDetails.port || []));
        }

        // Create RPC calls for each unique deviceId with combined ports
        for (let [deviceId, { details, ports }] of deviceMap) {
            remoteRpcCallBody.push({
                deviceId: deviceId,
                method: "operatePorts",
                user: user,
                params: {
                    version: epoch,
                    portsOn: onOff > 0 ? ports : [],
                    portsOff: onOff === 0 ? ports : [],
                }
            });
        }

        // Create activity log entries for each record
        for (const x of rpcDeviceIds) {
            let deviceDetails = x.get(0);
            aeratorActivityLog.push({
                location_id: deviceDetails.locationId,
                location_name: deviceDetails.locationName,
                pond_id: deviceDetails.pondId,
                pond_name: deviceDetails.pondName,
                user: user,
                aerator_status: onOff > 0 ? 'on' : 'off',
                operated_level: nodeType,
                epoch: epoch,
                created_at: createdAt,
                starter_location_id: deviceDetails.starterLocationId,
                starter_name: deviceDetails.starterName
            })
        }

        if (remoteRpcCallBody.length > 0) {
            const promises = await Promise.all([fetch('http://localhost:5000/api/callBulkRpc', {
                method: 'post',
                body: JSON.stringify(remoteRpcCallBody),
                headers: { 'Content-Type': 'application/json' }
            }), createAeratorActivityLogToDB(aeratorActivityLog)])
            const [bulkRpcResponse] = promises;
            const bulkRpcResponseBody = await bulkRpcResponse.json();

            response.status(bulkRpcResponse.status).send(bulkRpcResponseBody);

            setImmediate(async () => {
                for (const [deviceId, { ports }] of deviceMap) {
                    try {
                        await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.OPERATE_AERATOR, {
                            nodeId,
                            nodeType,
                            onOff,
                            ports,
                            epoch,
                        }, null, user);
                    } catch (err) {
                        console.log(`[operateAerators] Error sending device log for ${deviceId}: ${err.message}`);
                    }
                }
            });
            return;
        }

        return response.status(200).send([]);
    } catch (error) {
        console.log('[operateAerators] error:', error);
        response.status(400).send(`Internal server error: ${error.message}`);
    }
});

const getAerationPecentage = (async (request, response) => {
    try {
        let { startDate, endDate, pondIds } = request.query;
        if (!startDate || !endDate || !pondIds) {
            return response.status(400).send('Missing required fields,startDate and endDate,pondIds');
        }
        pondIds = pondIds.split(',');
        let aeration = await getAeratorPercentageFromDB(new Date(startDate).toISOString(), new Date(endDate).toISOString(), pondIds);
        let aerationPecentage = 0;
        if (aeration.rowCount > 0) {
            aerationPecentage = aeration.rows[0]["aerationPecentage"];
        }

        return response.status(200).send({ aerationPecentage });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAerationUp = (async (request, response) => {
    try {
        let { startDate, endDate } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send('Missing required fields,startDate and endDate');
        }
        const { tz = "" } = request.headers;
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let aeration = await getAerationUpFromDB(startDate.toISOString(), endDate.toISOString());
        let aerationupPercentage = 0;
        let kvah = 0;
        if (aeration.rowCount > 0) {
            let aerationup = aeration.rows[0]["aerationUp"] || 0;
            let noOfAerator = aeration.rows[0]["noOfAerator"] || 0;
            kvah = aeration.rows[0]["KVAH"] || 0;
            var seconds = (endDate.getTime() - startDate.getTime()) / 1000;
            aerationupPercentage = Math.round(((aerationup / (seconds * noOfAerator)) * 100) || 0);
            aerationupPercentage = aerationupPercentage > 100 ? 100 : aerationupPercentage;
        }

        return response.status(200).send({ aerationUp: aerationupPercentage, kvah: kvah });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAerationUpByPonds = (async (request, response) => {
    try {
        let { pondIds, startDate, endDate } = request.query;
        if (!pondIds || !startDate || !endDate) {
            return response.status(400).send('Missing required fields,pondIds,startDate and endDate');
        }
        const { tz = process.env.TZ } = request.headers;
        pondIds = pondIds.split(',');
        let aeration = await getAerationUpByPondFromDBV2(tz, startDate, endDate, pondIds);
        let aerationupForEachpond = [];
        for (const item of aeration.rows) {
            let aerationUpPercentage = Math.round((((item.aerationSeconds || 0) / ((parseInt(item.noOfAerators) || 0) * (60 * 60))) * 100) || 0);
            aerationUpPercentage = aerationUpPercentage > 100 ? 100 : aerationUpPercentage;
            aerationupForEachpond.push({ aerationUpPercentage, ...item });
        }

        return response.status(200).send(aerationupForEachpond);
    } catch (error) {
        console.error('getAerationUpByPonds error:', error);
        response.status(400).send("Internal server error");
    }
});


const getAeratorUpByAerator = (async (request, response) => {
    try {
        let { startDate, endDate, locationId } = request.query;
        const { tz = "Asia/Kolkata" } = request.headers;
        if (!startDate || !endDate || !locationId) {
            return response.status(400).send('Missing required fields,localtionId,startDate and endDate');
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);

        console.log('getAeratorUpByAerator tz:', tz);
        let aeration = await getAerationUpByAeratorFromDB(getLocalISOString(startDate), getLocalISOString(endDate), locationId, tz);
        let aerationupForEachpond = [];
        var seconds = (endDate.getTime() - startDate.getTime()) / 1000;
        for (const item of aeration.rows) {
            let aerationUpPercentage = Math.round((((item.aerationSeconds || 0) / ((60 * 60))) * 100) || 0);
            aerationUpPercentage = aerationUpPercentage > 100 ? 100 : aerationUpPercentage;
            aerationupForEachpond.push({ aerationUpPercentage, ...item });
        }

        return response.status(200).send(aerationupForEachpond);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAeratorActivityLog = (async (request, response) => {
    try {
        let { pondId, startDate, endDate } = request.query;
        const { tz = "" } = request.headers;
        if (!pondId || !startDate || !endDate) {
            return response.status(400).send('Missing required fields,pondId,startDate and endDate');
        }
        let aeration = await getAeratorActivityLogFromDB(tz, pondId, startDate, endDate);
        return response.status(200).send(aeration);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const createAerationHpReadings = (async (request, response) => {
    try {
        let { pondId, farmId, pondName, aerationHP, epoch } = request.body;
        if (!pondId || !farmId || !pondName || !aerationHP || !epoch) {
            return response.status(400).send('Missing required fields,pondId,farmId,pondName,aerationHP,epoch');
        }
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        let aeration = await createAerationHpReadingsToDB(pondId, farmId, pondName, aerationHP, epoch, epochDate);
        return response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const createManualAeratorActivityLog = (async (request, response) => {
    try {
        const { epoch, locationId, aeratorStatus, level = 'Manual', user = 'Manual'} = request.body;

        if (!locationId || epoch === undefined || aeratorStatus === undefined) {
            return response.status(400).send('Missing required fields: epoch, locationId, aeratorStatus');
        }

        const epochNum = Number(epoch);
        if (!Number.isFinite(epochNum)) {
            return response.status(400).send('Invalid epoch: must be a number (seconds)');
        }

        // aeratorStatus comes in as 1 (on) / 0 (off);
        const statusNum = Number(aeratorStatus);
        if (statusNum !== 1 && statusNum !== 0) {
            return response.status(400).send('Invalid aeratorStatus: must be 1 (on) or 0 (off)');
        }
        const status = statusNum === 1 ? 'on' : 'off';

        // Resolve location name + pond details from Neo4j.
        const details = await getAeratorLocationAndPondByLocationIdFromDB(locationId);
        if (!details) {
            return response.status(404).send(`No aerator location found for locationId: ${locationId}`);
        }

        // created_at from the provided epoch (seconds).
        const createdAt = new Date(epochNum * 1000).toISOString();

        const entry = {
            locationId: details.locationId,
            locationName: details.locationName,
            pondId: details.pondId,
            pondName: details.pondName,
            user: user,
            aeratorStatus: status,
            operatedLevel: level,
            epoch: epochNum,
            createdAt,
            starterLocationId: details.starterLocationId,
            starterName: details.starterName,
        };

        await insertManualAeratorActivityLogToDB(entry);

        return response.status(200).send({ message: 'success', data: entry });
    } catch (error) {
        console.log(error);
        return response.status(400).send('Internal server error');
    }
});

const upsertAerationHpReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        //check reqData is array
        if (!Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type array');
        }
        const readingsToSave = [];
        for (const item of reqData) {
            let { id = 0, epoch, pondId = "", farmId = "", pondName = "", aerationHP = 0 } = item;
            if (epoch && pondId) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();
                readingsToSave.push({ id, pondId, farmId, pondName, aerationHP, epoch, epochDate });
            }
        }
        if (readingsToSave.length > 0) {
            await upsertAerationHpReadingsToDB(readingsToSave);
        }
        return response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAerationHpReadings = (async (request, response) => {
    try {
        let { farmId, startDate, endDate } = request.query;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send('Missing required fields,farmId,startDate and endDate');
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let aeration = await getAerationHpReadingsFromDB(tz, farmId, startDate, endDate);
        return response.status(200).send(aeration);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAeratorRunningStatus = (async (request, response) => {
    try {
        const reqData = request.query;

        let { farmId, date } = reqData;
        if (!farmId || !date) {
            return response.status(400).send('missing required fields farmId, date')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let [aeratorRunningStatus, pondCropDetailResults] = await Promise.all([getAeratorRunningStatusFromDB(tz, farmId, date), getPondCropAndNettingDetailsByFarmId(farmId)]);

        // Extract the result from Neo4j response
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

        // Check if the requested date is current date (using user's timezone)
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz });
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
                doPM: pmDo ? pmDo.lastValue : null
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
            const aeratorStatus = aeratorRunningStatus.find(item => item.pondId === pondId) || {};
            const cropDetails = pondCropDetails[pondId] || {};

            // Use cropId and doc from cropDetails if current date, otherwise from aeratorStatus
            const cropId = isCurrentDate ? cropDetails.cropId : (aeratorStatus.cropId || cropDetails.cropId);
            const doc = isCurrentDate ? cropDetails.doc : (aeratorStatus.doc || cropDetails.doc);
            const nettingId = isCurrentDate ? cropDetails.nettingId : (aeratorStatus.nettingId || cropDetails.nettingId);
            const biomass = isCurrentDate ? cropDetails.biomass : (aeratorStatus.biomass || cropDetails.biomass);
            const stockingDensity = isCurrentDate ? cropDetails.stockingDensity : (aeratorStatus.stockingDensity || cropDetails.stockingDensity);

            // Get DO values from pondDOResults if available, otherwise use aeratorStatus values
            let doAM = aeratorStatus.doAM;
            let doPM = aeratorStatus.doPM;
            if (doLookupMap[pondId]) {
                doAM = doLookupMap[pondId].doAM !== null ? doLookupMap[pondId].doAM : doAM;
                doPM = doLookupMap[pondId].doPM !== null ? doLookupMap[pondId].doPM : doPM;
            }

            results.push({
                id: aeratorStatus.id,
                pondId: pondId,
                pondName: aeratorStatus.pondName != null ? aeratorStatus.pondName : cropDetails.pondName || '',
                farmId: farmId,
                cropId: cropId,
                doc: doc,
                nettingId: nettingId,
                stockingDensity: stockingDensity,
                doAM: fmt(doAM),
                doPM: fmt(doPM),
                biomass: biomass,
                aeratorsWorking: aeratorStatus.aeratorsWorking,
                aeratorsNotWorking: aeratorStatus.aeratorsNotWorking,
                leavesNotWorking: aeratorStatus.leavesNotWorking,
                totalHpRunning: aeratorStatus.totalHpRunning,
                requestedHp: aeratorStatus.requestedHp,
                currentCarryingCapacity: aeratorStatus.currentCarryingCapacity,
                requiredCarryingCapacity: aeratorStatus.requiredCarryingCapacity,
                waterExchange: aeratorStatus.waterExchange,
                flowThrough: aeratorStatus.flowThrough,
                date: aeratorStatus.date,
                epoch: aeratorStatus.epoch,
                epochDate: aeratorStatus.epochDate,
                createdAt: aeratorStatus.createdAt
            });
        }

        return response.status(200).send(results);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getAerationHistory = (async (request, response) => {
    try {
        const reqData = request.query;

        let { farmId, date } = reqData;
        if (!farmId || !date) {
            return response.status(400).send('missing required fields farmId, date')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let [aerationHistoryResult, waterExchangeHistoryResult, pondDetailsResult] = await Promise.all([getAerationHistoryFromDB(tz, farmId, date), getWaterExchangeHistoryFromDB(tz, farmId, date), getPondDetailsByFarmId(farmId)]);
        const pondDetails = pondDetailsResult[0]?.get('result') || {};
        const pondIds = Object.keys(pondDetails);

        const pondHpMap = aerationHistoryResult[0]?.pondHpMap || {};
        const pondWaterExchangeMap = waterExchangeHistoryResult[0]?.pondWaterExchangeMap || {};

        let result = pondIds.map(pondId => ({
            pondId: pondId,
            farmId: farmId,
            pondName: pondDetails[pondId] || '',
            totalHpRunning: pondHpMap[pondId] || null,
            waterExchange: pondWaterExchangeMap[pondId] || null,
            date: date
        }));
        return response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});




const updateAerationHp = (async (request, response) => {
    try {
        let { farmId, pondId, date, totalHpRunning, waterExchange, epoch } = request.body;
        if (!farmId || !pondId || !date || !totalHpRunning || !waterExchange || !epoch) {
            return response.status(400).send('Missing required fields farmId, pondId, date, epoch, totalHpRunning, waterExchange.');
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let [pondDOResults, pondCropDetailResults] = await Promise.all([getPondDOAMByFarmId(tz, date, [pondId]), getPondCropAndNettingDetailsByFarmId(farmId, pondId)]);
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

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

        const cropDetails = pondCropDetails[pondId] || {};

        // Use cropId and doc from cropDetails if current date, otherwise from aeratorStatus
        const cropId = cropDetails.cropId;
        const doc = cropDetails.doc;
        const nettingId = cropDetails.nettingId;
        const biomass = cropDetails.biomass;
        const stockingDensity = cropDetails.stockingDensity;
        const pondName = cropDetails.pondName;

        // Get DO values from pondDOResults if available, otherwise use aeratorStatus values
        let doAM = null;
        let doPM = null;
        let tempAM = null;
        let tempPM = null;
        if (doLookupMap[pondId]) {
            doAM = doLookupMap[pondId].doAM !== null ? doLookupMap[pondId].doAM : doAM;
            doPM = doLookupMap[pondId].doPM !== null ? doLookupMap[pondId].doPM : doPM;
            tempAM = doLookupMap[pondId].tempAM !== null ? doLookupMap[pondId].tempAM : tempAM;
            tempPM = doLookupMap[pondId].tempPM !== null ? doLookupMap[pondId].tempPM : tempPM;
        }
        await Promise.all([updateWaterExchangeFromDB(pondId,
            farmId,
            pondName,
            cropId,
            doc,
            date,
            epoch,
            epochDate,
            waterExchange,
            doAM,
            doPM,
            tempAM,
            tempPM), upsertAeratorTotalRunningToDB(pondId, farmId, pondName, cropId, doc, nettingId, stockingDensity, doAM, doPM, biomass, totalHpRunning, date, epoch, epochDate)]);
        return response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error: " + error.message);
    }
});


const bulkUpdateAerationHp = (async (request, response) => {
    try {
        const reqData = request.body;
        if (!Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type array');
        }
        if (reqData.length === 0) {
            return response.status(400).send('Array cannot be empty');
        }
        const { tz = "Asia/Kolkata" } = request.headers;

        // Assume all have same farmId and date
        const farmId = reqData[0].farmId;
        const date = reqData[0].date;
        const pondIds = [...new Set(reqData.map(item => item.pondId))];

        let [pondDOResults, pondCropDetailResults] = await Promise.all([
            getPondDOAMByFarmId(tz, date, pondIds),
            getPondCropAndNettingDetailsByFarmId(farmId)
        ]);
        const pondCropDetails = pondCropDetailResults[0]?.get('result') || {};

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

        // Prepare data arrays
        const waterExchangeData = [];
        const aeratorData = [];
        reqData.forEach(item => {
            const { pondId, totalHpRunning, waterExchange, epoch } = item;
            // convert epoch to epochDate
            const epochDate = new Date(epoch * 1000).toISOString();

            const cropDetails = pondCropDetails[pondId] || {};

            // Use cropId and doc from cropDetails
            const cropId = cropDetails.cropId;
            const doc = cropDetails.doc;
            const nettingId = cropDetails.nettingId;
            const biomass = cropDetails.biomass;
            const stockingDensity = cropDetails.stockingDensity;
            const pondName = cropDetails.pondName;

            // Get DO values
            let doAM = null;
            let doPM = null;
            let tempAM = null;
            let tempPM = null;
            if (doLookupMap[pondId]) {
                doAM = doLookupMap[pondId].doAM !== null ? doLookupMap[pondId].doAM : doAM;
                doPM = doLookupMap[pondId].doPM !== null ? doLookupMap[pondId].doPM : doPM;
                tempAM = doLookupMap[pondId].tempAM !== null ? doLookupMap[pondId].tempAM : tempAM;
                tempPM = doLookupMap[pondId].tempPM !== null ? doLookupMap[pondId].tempPM : tempPM;
            }

            waterExchangeData.push({
                pondId, farmId, pondName, cropId, doc, date, epoch, epochDate, waterExchange, doAM, doPM, tempAM, tempPM
            });
            aeratorData.push({
                pondId, farmId, pondName, cropId, doc, nettingId, stockingDensity, doAM, doPM, biomass, totalHpRunning, date, epoch, epochDate
            });
        });

        // Bulk updates
        await Promise.all([
            bulkUpdateWaterExchangeFromDB(waterExchangeData),
            bulkUpsertAeratorTotalRunningToDB(aeratorData)
        ]);
        return response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error: " + error.message);
    }
});


const upsertAeratorRunningStatus = (async (request, response) => {
    try {
        const reqData = request.body;
        //check reqData is array
        if (!Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type array');
        }

        const statusToSave = [];
        for (const item of reqData) {
            let {
                id = 0,
                epoch,
                pondId = "",
                farmId = "",
                pondName = "",
                cropId = "",
                doc = 0,
                nettingId = "",
                stockingDensity = 0,
                doAM = 0,
                doPM = 0,
                biomass = 0,
                aeratorsWorking = 0,
                aeratorsNotWorking = 0,
                leavesNotWorking = 0,
                totalHpRunning = 0,
                requestedHp = 0,
                currentCarryingCapacity = 0,
                requiredCarryingCapacity = 0,
                waterExchange = false,
                flowThrough = false,
                date
            } = item;

            if (epoch && pondId) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();

                statusToSave.push({
                    id,
                    pondId,
                    farmId,
                    pondName,
                    cropId,
                    doc,
                    nettingId,
                    stockingDensity,
                    doAM,
                    doPM,
                    biomass,
                    aeratorsWorking,
                    aeratorsNotWorking,
                    leavesNotWorking,
                    totalHpRunning,
                    requestedHp,
                    currentCarryingCapacity,
                    requiredCarryingCapacity,
                    waterExchange,
                    flowThrough,
                    date,
                    epoch,
                    epochDate
                });
            }
        }

        if (statusToSave.length > 0) {
            await upsertAeratorRunningStatusToDB(statusToSave);
        }
        return response.status(200).send("saved successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const cacheAeratorsLatestRecords = (async (request, response) => {
    try {
        const latestReadings = await getLatestReadingsFromDB();
        for (const reading of latestReadings) {
            await saveAeratorRedingToKV(reading);
        }
        return response.status(200).send("cached successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
starterApiRouter.post('/createStarterReadings', authenticateUser, logUserActivity, createStarterReadings);
starterApiRouter.post('/operateAerators', authenticateUser, logUserActivity, operateAerators);
starterApiRouter.get('/getAeratorsStatus', getAeratorsStatus);
starterApiRouter.get('/getStarterLatestReadings', getStarterLatestReadings);
starterApiRouter.get('/cacheLatestReadings', cacheAeratorsLatestRecords);
starterApiRouter.get('/getconfiguration', getconfiguration);
starterApiRouter.get('/getStarterReadings', getStarterReadings);
starterApiRouter.get('/getroutines', getroutines);
starterApiRouter.get('/getAerationPecentage', getAerationPecentage);
starterApiRouter.get('/getAerationUp', getAerationUp);
starterApiRouter.get('/getAerationUpByPonds', getAerationUpByPonds);
starterApiRouter.get('/getAeratorUpByAerator', getAeratorUpByAerator);
starterApiRouter.get('/getAeratorActivityLog', getAeratorActivityLog);
starterApiRouter.post('/createManualAeratorActivityLog', authenticateUser, logUserActivity, createManualAeratorActivityLog);
starterApiRouter.post('/createAerationHpReadings', authenticateUser, logUserActivity, createAerationHpReadings);
starterApiRouter.post('/upsertAerationHpReadings', authenticateUser, logUserActivity, upsertAerationHpReadings);
starterApiRouter.get('/getAerationHpReadings', getAerationHpReadings);
starterApiRouter.get('/getAeratorRunningStatus', getAeratorRunningStatus);
starterApiRouter.post('/upsertAeratorRunningStatus', authenticateUser, logUserActivity, upsertAeratorRunningStatus);
starterApiRouter.post('/updateAerationHp', authenticateUser, logUserActivity, updateAerationHp);
starterApiRouter.post('/bulkUpdateAerationHp', authenticateUser, logUserActivity, bulkUpdateAerationHp);
starterApiRouter.get('/getAerationHistory', getAerationHistory);

