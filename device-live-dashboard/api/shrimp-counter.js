import express from 'express';
import { commitSessionToDB, createSessionToDB, getSessionReadingsFromDB, getSessionsFromDB, createSessionReadingsTODB, updateSessionToDB, updateSampleScaleToSessionReadingsTODB, getSessionReadingsByReadingIdFromDB, updateShrimpCountToDB, updateBulkReadings, linkSessionToDeviceToDB, getShrimpCounterConfigFromDB, getShrimpCounterSequenceNoFromDB, createCropToDB, getTotalCropsForCurrentYearFromDB, getActiveCropForPond } from '../interfaces/db/shrimp-counter.js';
import { broadcastShrimpCounterReadingsToSocket } from '../interfaces/socket.js';
import { notifyShrimpCounterSessionConfig, notifyUpdateConfig } from '../interfaces/rpc.js';
import { getAlphabetFromNumber } from '../utils.js';
import { nanoid } from 'nanoid';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const shrimpCounter = Router();


export const getConfig = (async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        let result = await getShrimpCounterConfigFromDB(deviceId.toUpperCase());
        let config = {};
        if (result.length > 0) {
            const { sessionId = 0 } = result[0].get(0);
            config.sessionId = sessionId || 0;
            config.fromId = "";
            config.fromName = '';
            config.toId = "";
            config.toName = '';
            config.SequenceNo = 0;
            if (sessionId) {
                let shrimpCounterSequenceNoResult = await getShrimpCounterSequenceNoFromDB(sessionId);
                if (shrimpCounterSequenceNoResult.length > 0) {
                    config.fromId = shrimpCounterSequenceNoResult[0].fromId || '';
                    config.fromName = shrimpCounterSequenceNoResult[0].fromName || '';
                    config.toId = shrimpCounterSequenceNoResult[0].toId || '';
                    config.toName = shrimpCounterSequenceNoResult[0].toName || '';;
                    config.SequenceNo = shrimpCounterSequenceNoResult[0].seqNo || 0;;
                }
            }
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const createSession = (async (request, response) => {
    try {
        const { tenantId = "", samplingScaleDeviceId = "", biomassScaleDeviceId = "", fromId = "", fromName = "", toId = "", toName = "", type = "", targetCount = 0, geneticCode = "", batchNumber = "", geneticName = "", laboratory = "" } = request.body;

        if (!tenantId || !samplingScaleDeviceId || !biomassScaleDeviceId || !fromId || !fromName || !toId || !toName || !type) {
            return response.status(400).send({ "error": "tenantId,samplingScaleDeviceId,biomassScaleDeviceId,fromId,fromName,toId,toName,type cant be empty" });
        }

        const activeCropResult = await getActiveCropForPond(toId);
        if (activeCropResult.length > 0) {
            return response.status(400).send({ "error": "Cant create session for pond with active crop" });
        }

        let totalCropsForPondThisYear = 0;
        const activeCropsResult = await getTotalCropsForCurrentYearFromDB(tenantId, toId);
        if (activeCropsResult.length > 0) {
            const totalCrops = activeCropsResult[0].get("totalCrops");
            totalCropsForPondThisYear = totalCrops + 1;
        }
        const d = new Date();
        const year = d.getFullYear();
        const cropAlphabet = getAlphabetFromNumber(totalCropsForPondThisYear);
        const cropName = `${toName}${cropAlphabet}${year}`;
        const cropId = nanoid();
        await createCropToDB(tenantId, cropId, toId, cropName, geneticCode, batchNumber, geneticName, laboratory)
        const result = await createSessionToDB(tenantId, cropId, fromId, fromName, toId, toName, type, targetCount, cropName, geneticCode, batchNumber, geneticName, laboratory, samplingScaleDeviceId, biomassScaleDeviceId);
        const sessionId = (result[0] || {}).id;
        if (sessionId) {
            await Promise.all([linkSessionToDeviceToDB(samplingScaleDeviceId, sessionId), linkSessionToDeviceToDB(biomassScaleDeviceId, sessionId)]);
            await notifyUpdateConfig([samplingScaleDeviceId, biomassScaleDeviceId], "updateConfig");
        }

        response.status(200).send({ "message": "success", data: { id: sessionId, ...request.body } });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createDirectStocking = (async (request, response) => {
    try {
        const { tenantId = "", toId = "", toName = "", geneticCode = "", batchNumber = "", geneticName = "", laboratory = "",isPreviousCrop = false } = request.body;

        if (!tenantId || !toId || !toName) {
            return response.status(400).send({ "error": "tenantId,toId,toName cant be empty" });
        }

        const activeCropResult = await getActiveCropForPond(toId);
        if (activeCropResult.length > 0 && !isPreviousCrop) {
            return response.status(400).send({ "error": "Cant create session for pond with active crop" });
        }

        let totalCropsForPondThisYear = 0;
        const activeCropsResult = await getTotalCropsForCurrentYearFromDB(tenantId, toId);
        if (activeCropsResult.length > 0) {
            const totalCrops = activeCropsResult[0].get("totalCrops");
            totalCropsForPondThisYear = totalCrops + 1;
        }
        const d = new Date();
        const year = d.getFullYear();
        const cropAlphabet = getAlphabetFromNumber(totalCropsForPondThisYear);
        const cropName = `${toName}${cropAlphabet}${year}`;
        const cropId = nanoid();
        await createCropToDB(isPreviousCrop,tenantId, cropId, toId, cropName, geneticCode, batchNumber, geneticName, laboratory)

        response.status(200).send({ "message": "success",data:{cropId} });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateSession = (async (request, response) => {
    try {
        const { id, samplingScaleDeviceId = "", biomassScaleDeviceId = "", fromId = "", fromName = "", targetCount = 0 } = request.body;

        if (!samplingScaleDeviceId || !biomassScaleDeviceId || !id || !fromId || !fromName || !targetCount) {
            return response.status(400).send({ "error": "id,samplingScaleDeviceId,biomassScaleDeviceId,fromId,fromName,targetCount cant be empty" });
        }
        await updateSessionToDB(id, fromId, fromName, targetCount);
        if (id) {
            await Promise.all([linkSessionToDeviceToDB(samplingScaleDeviceId, id), linkSessionToDeviceToDB(biomassScaleDeviceId, id)]);
            await notifyUpdateConfig([samplingScaleDeviceId, biomassScaleDeviceId], "updateConfig");
        }
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getSessions = (async (request, response) => {
    try {
        const { toId = "", committed = false } = request.query;
        if (!toId) {
            return response.status(400).send({ "error": "toId params missing" });
        }
        let result = await getSessionsFromDB(toId, committed);
        response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateShrimpCount = (async (request, response) => {
    try {
        const { id, plCount = 0, abw = 0, abwMlURL = '', abwMlJson = {}, sampleScale = 0 } = request.body;
        if (!id) {
            return response.status(400).send({ "error": "Required field id missing" });
        }
        let result = await updateShrimpCountToDB(id, abw, abwMlURL, abwMlJson, plCount, sampleScale);
        response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const commitSession = (async (request, response) => {
    try {
        const { sessionId = 0, averageAbw = 0, totalTransferredCount = 0, totalTransferredWeight = 0, units = 'kg' } = request.body;

        if (!sessionId || !sessionId > 0) {
            return response.status(400).send({ "error": "sessionId cant be empty" });
        }
        await commitSessionToDB(sessionId, averageAbw, totalTransferredCount, totalTransferredWeight, units);
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getSessionReadings = (async (request, response) => {
    try {
        const { sessionId = 0 } = request.query;

        if (!sessionId || !sessionId > 0) {
            return response.status(400).send({ "error": "sessionId cant be empty" });
        }
        let result = await getSessionReadingsFromDB(sessionId);
        response.status(200).send(result || []);
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});


const createSessionReadings = (async (request, response) => {
    try {
        const { sessionId = 0, sequenceNumber = 0, fromId = "", fromName = "", biomassScale = 0, sampleScale = 0, units = 'kg' } = request.body;

        if (!sessionId || !sessionId > 0) {
            return response.status(400).send({ "error": "sessionId cant be empty" });
        }
        let readingsId = 0;
        if (biomassScale > 0) {
            const result = await createSessionReadingsTODB(sessionId, sequenceNumber, fromId, fromName, biomassScale, units);
            readingsId = result.length > 0 ? result[0].id : 0;
        }
        if (sampleScale > 0) {
            const result = await updateSampleScaleToSessionReadingsTODB(sessionId, sampleScale);
            readingsId = result.length ? result[0].id : 0;
        }
        if (readingsId > 0) {
            const result = await getSessionReadingsByReadingIdFromDB(readingsId);
            await broadcastShrimpCounterReadingsToSocket(result[0]);
        }
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

// const notifySessionDetailsToDevice = (async (request, response) => {
//     try {
//         const { deviceId = "", sessionId, fromId = "", fromName = "" } = request.body;

//         if (!deviceId || !sessionId || !fromId || !fromName) {
//             return response.status(400).send({ "error": "deviceId, sessionId,fromId,fromName cant be empty" });
//         }
//         let result = await notifyShrimpCounterSessionConfig(deviceId, sessionId, fromId, fromName);
//         response.status(200).send(result);
//     } catch (error) {
//         response.status(400).send({ "error": "Error while saving data" });
//     }
// });

const updateReadings = (async (request, response) => {
    try {
        const recordsToUpdate = request.body;

        if (!Array.isArray(recordsToUpdate)) {
            return response.status(400).send({ "error": "Invalid data" });
        }
        let result = await updateBulkReadings(recordsToUpdate);
        response.status(200).send("updated");
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});



// 
shrimpCounter.post('/createSession', authenticateUser, logUserActivity, createSession);
shrimpCounter.get('/getConfig', getConfig);
shrimpCounter.post('/updateSession', authenticateUser, logUserActivity, updateSession);


shrimpCounter.get('/getSessions', getSessions);
shrimpCounter.post('/updateShrimpCount', authenticateUser, logUserActivity, updateShrimpCount);
shrimpCounter.post('/commitSession', authenticateUser, logUserActivity, commitSession);
// shrimpCounter.post('/notifySessionDetailsToDevice', notifySessionDetailsToDevice);
shrimpCounter.get('/getSessionReadings', getSessionReadings);
shrimpCounter.post('/createSessionReadings', authenticateUser, logUserActivity, createSessionReadings);
shrimpCounter.post('/updateReadings', authenticateUser, logUserActivity, updateReadings);
shrimpCounter.post('/createDirectStocking', authenticateUser, logUserActivity, createDirectStocking);
