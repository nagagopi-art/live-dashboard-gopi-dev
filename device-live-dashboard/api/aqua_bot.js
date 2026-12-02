import express from 'express';
import { logger } from '../interfaces/logger.js';
import { broadcastAquaBotReadingsToSocket } from '../interfaces/socket.js';
import { logGetConfigToNATS, pushAquaBotReadingToNATS } from '../interfaces/nats/publisher.js';
import { deleteAquaBotDailyConfigFromDB, deleteMealFromDB, getAquaBotConfigFromDB, getAquaBotDailyConfigForPondFromDB, getAquaBotDailyConfigFromDB, getFeedDispensedByPondFromDB, getTotalFeedFromDB, getTripSummaryFromDB, getTripsDetailsFromDB, getTripsFromDB, getTripsByPondIdFromDB, getmealsFromDB, upsertAquaBotDailyConfigToDB, upsertmealToDB, getAquabotLatestReadingsFromDB, getAllAquaBotPondsInFarmFromDB, getTripDetailsByDateFromDB } from '../interfaces/db/aqua_bot.js';
import { format, getDateInTimeZone } from '../utils.js';
import { callRPCMethod } from '../interfaces/rpc.js';
import { getAllReadingsFromKV, saveAquabotRedingToKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const aquaBotApiRouter = Router();

const createAquaBotReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epoch) {
            return response.status(400).send('epoch required')
        }
        await Promise.all([broadcastAquaBotReadingsToSocket(reqData), pushAquaBotReadingToNATS(reqData),saveAquabotRedingToKV(reqData)]);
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

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        let responses = await getAquaBotConfigFromDB(deviceId);
        let config = responses.map(x => x.get(0))[0] || {};
        if (config.posts) {
            config.posts = JSON.parse(config.posts);
        }
        response.setHeader('version', JSON.stringify(config || {}).hashCode());
        let version = JSON.stringify(config || {}).hashCode();
        await logGetConfigToNATS({ device: "AquaBot-Config", deviceId, ...config });
        return response.status(200).send({ version, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getTrips = (async (request, response) => {
    try {
        let { startDate, endDate, aquaBotLocationId } = request.query;
        const { tz = "" } = request.headers

        if (!startDate || !endDate || !aquaBotLocationId) {
            return response.status(400).send('startDate,endDate,aquaBotLocationId cant be empty')
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let result = await getTripsFromDB(tz, format(startDate), format(endDate), aquaBotLocationId);

        return response.status(200).send(result.rows);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
const getTripsByPondId = (async (request, response) => {
    try {
        let { startDate, endDate, pondId } = request.query;
        const { tz = "" } = request.headers

        if (!startDate || !endDate || !pondId) {
            return response.status(400).send('startDate,endDate,pondId cant be empty')
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let result = await getTripsByPondIdFromDB(tz, format(startDate), format(endDate), pondId);

        return response.status(200).send(result.rows);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getTripDetails = (async (request, response) => {
    try {
        let { tripId, aquaBotLocationId } = request.query;
        const { tz = "" } = request.headers;
        if (!tripId) {
            return response.status(400).send('tripId cant be empty')
        }
        ;
        let result = await getTripsDetailsFromDB(tz, tripId, aquaBotLocationId);

        return response.status(200).send(result.rows);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const upsertmeal = (async (request, response) => {
    try {
        let { id = 0, name = "", seconds = 0 } = request.body;

        if (!name || !seconds > 0) {
            return response.status(400).send('Missign required fields name and seconds')
        }

        let result = await upsertmealToDB(id, name, seconds);
        return response.status(200).send({ ...request.body, id: result[0]["id"] });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const deleteMeal = (async (request, response) => {
    try {
        let { id = 0 } = request.query;
        if (!id) {
            return response.status(400).send('Missign required fields name and seconds')
        }
        await deleteMealFromDB(id);
        return response.status(200).send({ "message": "Meal deleted" });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const getmeals = (async (request, response) => {
    try {
        let result = await getmealsFromDB();
        return response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const upsertAquaBotDailyConfig = (async (request, response) => {
    try {
        let { id = 0, mealId, date, weight, pondId = "", remarks = "" } = request.body;

        if (!mealId || !date || !weight || !pondId) {
            return response.status(400).send('Missign required mealId, date, weight,pondId')
        }

        let result = await upsertAquaBotDailyConfigToDB(id, mealId, date, weight, pondId, remarks);
        return response.status(200).send({ ...request.body, id: (result[0] || {})["id"] || 0 });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const getAquaBotDailyConfig = (async (request, response) => {
    try {
        const { pondId, startDate, endDate } = request.query;
        if (!pondId || !startDate || !endDate) {
            return response.status(400).send('Missign required fields pondId, startDate, endDate')
        }
        let result = await getAquaBotDailyConfigFromDB(pondId, startDate, endDate);
        return response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFeedDispensedByPond = (async (request, response) => {
    try {
        let { pondId, date } = request.query;
        if (!pondId || !date) {
            return response.status(400).send({ "message": "Missing required pondId,date" });
        }
        let result = await getFeedDispensedByPondFromDB(pondId, date);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});


const getroutines = (async (request, response) => {
    try {
        let { pondId } = request.query;
        const { tz = "" } = request.headers
        if (!pondId) {
            return response.status(400).send('pondId cant be empty')
        }

        let date = (new Date());
        if (tz) {
            date = getDateInTimeZone(tz);
        }

        let pondRoutine = await getAquaBotDailyConfigForPondFromDB(pondId, format(date));
        let config = {};
        config.meals = pondRoutine;
        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        console.log(error);
        response.status(400).send("Internal server error");
    }
});

const deleteAquaBotDailyConfig = (async (request, response) => {
    try {
        let { id } = request.body;
        if (!id) {
            return response.status(400).send({ "message": "Missing required id" });
        }
        await deleteAquaBotDailyConfigFromDB(id);
        response.status(200).send({ "message": "data deleted" });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getTripSummary = (async (request, response) => {
    try {
        const { aquaBotLocationId, startDate, endDate } = request.query;
        if (!aquaBotLocationId || !startDate || !endDate) {
            return response.status(400).send('Missign required fields aquaBotLocationId, startDate, endDate')
        }
        const { tz = "" } = request.headers
        let tripSummaryData = await getTripSummaryFromDB(tz, aquaBotLocationId, startDate, endDate);
        return response.status(200).send(tripSummaryData?.rows || []);
    } catch (error) {
        console.log(error);
        response.status(400).send("Internal server error");
    }
});

const getTotalFeed = (async (request, response) => {
    try {
        let { startDate, endDate, aquaBotLocationId } = request.query;
        const { tz = "" } = request.headers

        if (!startDate || !endDate || !aquaBotLocationId) {
            return response.status(400).send('startDate,endDate,aquaBotLocationId cant be empty')
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let result = await getTotalFeedFromDB(tz, format(startDate), format(endDate), aquaBotLocationId);

        return response.status(200).send(result.rows[0]);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const updateFeeder = (async (request, response) => {
    try {
        const reqData = request.body;

        await Promise.all([callRPCMethod(["10:06:1C:07:D6:A4"], "setFeedDispenseRate", reqData),]); //pushAquaBotReadingToNATS(reqData)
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

const updateFeedDetailsToHydrophone = (async (request, response) => {
    try {
        const reqData = request.body;
        await Promise.all([callRPCMethod(["D8:3A:DD:3A:B6:33"], "feederResponse", reqData),]); //pushAquaBotReadingToNATS(reqData)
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

const getAquabotLatestReadings = (async (request, response) => {
    try {
        let result = await  getAllReadingsFromKV('aquabot:*:data');//getAquabotLatestReadingsFromDB();
        return response.status(200).send(result|| []);
    } catch (error) {
        console.log(error);
        response.status(400).send("Internal server error");
    }
});

const cacheAquabotLatestReadings = (async (request, response) => {
    try {
        const latestReadings = await getAquabotLatestReadingsFromDB();
        for (const reading of latestReadings) {
            await saveAquabotRedingToKV(reading);
        }
        return response.status(200).send("cached successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getTripDetailsByDate = (async (request, response) => {
    try {
        let { date, farmId } = request.query;
        if (!date || !farmId) {
            return response.status(400).send('date,farmId cant be empty')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        const results = await getAllAquaBotPondsInFarmFromDB(farmId);
        const pondIds = results.map(x => x.get(0).pondId);

        const [_, tripDetails, lastTripDetails] = await getTripDetailsByDateFromDB(tz, pondIds, date);
        return response.status(200).send({ tripDetails: tripDetails.rows, lastTripDetails: lastTripDetails.rows });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

aquaBotApiRouter.post('/createAquaBotReadings', authenticateUser, logUserActivity, createAquaBotReadings);
aquaBotApiRouter.get('/cacheLatestReadings', cacheAquabotLatestReadings);
aquaBotApiRouter.get('/getconfiguration', getconfiguration);
aquaBotApiRouter.get('/getTrips', getTrips);
aquaBotApiRouter.get('/getTripsByPondId', getTripsByPondId);
aquaBotApiRouter.get('/getTripDetails', getTripDetails);

aquaBotApiRouter.post('/upsertmeal', authenticateUser, logUserActivity, upsertmeal);
aquaBotApiRouter.get('/getmeals', getmeals);
aquaBotApiRouter.delete('/deleteMeal', authenticateUser, logUserActivity, deleteMeal);

aquaBotApiRouter.post('/upsertAquaBotDailyConfig', authenticateUser, logUserActivity, upsertAquaBotDailyConfig);
aquaBotApiRouter.get('/getAquaBotDailyConfig', getAquaBotDailyConfig);
aquaBotApiRouter.get('/getroutines', getroutines);
aquaBotApiRouter.get('/getFeedDispensedByPond', getFeedDispensedByPond);
aquaBotApiRouter.delete('/deleteAquaBotDailyConfig', authenticateUser, logUserActivity, deleteAquaBotDailyConfig);
aquaBotApiRouter.get('/getTripSummary', getTripSummary);
aquaBotApiRouter.get('/getTotalFeed', getTotalFeed);
aquaBotApiRouter.post('/updateFeeder', authenticateUser, logUserActivity, updateFeeder);
aquaBotApiRouter.post('/updateFeedDetailsToHydrophone', authenticateUser, logUserActivity, updateFeedDetailsToHydrophone);
aquaBotApiRouter.get('/getAquabotLatestReadings', getAquabotLatestReadings);
aquaBotApiRouter.get('/getTripDetailsByDate', getTripDetailsByDate);
