import express from 'express';
import { nanoid } from 'nanoid';
import { logger } from '../interfaces/logger.js';
import { feederToHydrophoneUpdatesToNATS, feederUpdatesToNATS, logGetConfigToNATS, pushMDashFeederReadingToNATS, pushFeederSpecialFrameToNATS } from '../interfaces/nats/publisher.js';
import { processFeederPacket } from '../interfaces/db/feeder_packet_processing.js';
import { getFeederHourDispenseFramesFromDB, getFeederSlotDispenseFramesFromDB, getFeederOnOffFramesFromDB } from '../interfaces/db/feeder-special-frames.js';
import { upsertTruckFeedToTimewiseAggSyncForArray } from '../interfaces/db/truck-feed.js';
import { createFeederReadingsAggToDB, createManualFeederReadingsAggToDB, createFeederRoutineFromDB, getFeedDispensedByPondFromDB, getFeedDispenseRateFromDB, getFeederConfigFromDB, getFeederCountFromDB, getFeederDailyConfigToDayOrPrevFromDB, getFeederDeviceIdUnderNodeHierarchyFromDB, getFeederDeviceIdsUnderNodeHierarchyFromDB, updateFeederToDB, getFeederReadingsAggFromDB, getFeederModeFromDB, getFeederModeDetailsFromDB, getTodayDispensedFeedFromDB, getFeederLatestReadingsFromDB, updateFeederReadingsAggToDB, updateFeederModeToDB, createHopperFeedToDB, getHopperFeedFromDB, getDailyTotalFeedFromDB, getTotalFeedFromDB, deleteFeederReadingsAggToDB, createAdjustedFeedToDB, updateAdjustedFeedToDB, getFeederModeWiseAggregationFromDB, getFeederReadingsAggSyncByDateRangeFromDB, getFeederModesBasedOnPondIdFromDB, migrateManualModeToTimewiseAgg, getManualFeedByFarmIdFromDB, getPondWithZonesAndFeedersFromDB, getPondWithZonesAndFeedersFromDBByZone, getModewiseFeedByZonesAndPondsFromDB, getModewiseFeedByZonesAndPondsFromDBV2, getFeederZoneDetailsFromDB, getAquaBotFeedDataFromDB, getPondMapByFarmIdFromNeo4j, createFeederActivityLogToDB, getFeederActivityLogFromDB, getSchduleModesByDateFromDB, getFeedMetricsFromDB, getFeedMetricsForFarmsFromDB, getChecktrayMetricsByFarmFromDB, getTruckFeedDataFromDB, upsertTruckFeedDataToDB, upsertManualFeedToTimewiseAggSync, getFeederModeV2FromDB, getDispensedFeedGrouped, getFarmResetTimeFromDB, getFarmTimezoneAndResetTimeFromDB, getDispensedFeedBySlotFromDB, getModewiseFeedByZonesAndPondsSyncByDateRangeFromDB, getDispensedFeedByFeederSlotFromDB, updateFeederLocationsByIdsToDB, createFeederLocationAndFeederToDB, getFeederModesBasedOnPondIdFromLiveFeedDB, getFarmFeedersFromGraph, getFarmDayFeederDispensedTotalsFromDB } from '../interfaces/db/feeder-sensor.js';
import { getMaxFeedForChecktrayByFeederAndDateFromDB, getMaxFeedForHydrophoneByZoneAndDateFromDB, getMaxFeedForScheduleByFeederAndDateFromDB, getMaxFeedForHydrophoneByZoneAndDateFromLiveFeedDB, getMaxFeedForScheduleByFeederAndDateFromLiveFeedDB, getMaxFeedForChecktrayByFeederAndDateFromLiveFeedDB } from '../interfaces/db/feeder-checktray-mode.js';
import { callRPCMethod } from '../interfaces/rpc.js';
import { createAlertToDB, sendFeedEmptyPushNotification } from '../interfaces/db/alerts.js';
import { format } from "date-fns";
import { convertTZ, getDayStartEpochUTC, isTimeOverlapping } from '../utils.js';
import { ALERT_TYPE, FEEDER_LOG_ACTION_TYPE } from '../enum.js';
import { sendDeviceLog, sendDeviceLogRaw } from '../interfaces/device-log-consumer.js';
import { proxyToIotServer } from './rpc.js';
import { getAllReadingsFromKV, saveFeederRedingToKV, saveFeederOnOffStatesToKV, getFeederOnOffStateFromKV } from '../interfaces/kv.js';
import { getPondDailyFeedByPondIdsFromDB, getPondDailyFeedFromDB } from '../interfaces/db/pond-daily-feed.js';
import { getFeederHopperStatusDailyRangeFromDB } from '../interfaces/db/feeder-hopper-status.js';
import { getDailyFeederModeFeedFromHourlyDB, getEnteredFeedFromSyncDB } from '../interfaces/db/feeder-hourly-dispensed-feed.js';
import { getPondNamesByIdsFromDB } from '../interfaces/db/do.js';
import { authenticateUser, logUserActivity, authenticateJWT, resolveFarmAccess } from './auth-platform.js';
const { Router } = express;
export const feederApiRouter = Router();
export const feederSensorApiRouter = Router();

// Helper function to calculate timezone offset in hours and minutes
export const getTimezoneOffset = (timezone) => {
    if (!timezone) {
        return { tzHour: 5, tzMin: 30 };
    }

    try {
        // Create a date formatter for the target timezone
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZoneName: 'shortOffset'
        });

        // Format current time and extract offset
        const formatted = formatter.format(new Date());
        const parts = formatter.formatToParts(new Date());

        // Find the timezone offset part (e.g., "GMT-5" or "GMT+5:30")
        const offsetPart = parts.find(p => p.type === 'timeZoneName');

        if (offsetPart && offsetPart.value) {
            // Parse offset like "GMT-5" or "GMT+5:30"
            const match = offsetPart.value.match(/GMT([+-])(\d+)(?::(\d+))?/);
            if (match) {
                const sign = match[1] === '+' ? 1 : -1;
                const hours = parseInt(match[2], 10);
                const minutes = match[3] ? parseInt(match[3], 10) : 0;

                return {
                    tzHour: sign * hours,
                    tzMin: minutes
                };
            }
        }

        // Fallback: calculate manually if timeZoneName parsing fails
        const now = new Date();
        const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
        const tzDate = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
        const offsetMinutes = Math.round((tzDate - utcDate) / 60000);

        return {
            tzHour: Math.floor(offsetMinutes / 60),
            tzMin: Math.abs(offsetMinutes % 60)
        };
    } catch (error) {
        console.error('[ERROR] Failed to calculate timezone offset:', error);
        return { tzHour: 5, tzMin: 30 };
    }
};



const createFeederReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { tenantId = "", pondId = "", farmId = "", deviceId, epoch, feederLocationId, feeddispensed = 0, frameType = "", feederStatus = 0, feedDispensed = 0, fdsState = 0 } = reqData;
        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields,deviceId,epoch')
        }

        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const reponseObject = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from feeder : ${deviceId}`);
            return response.status(200).send(reponseObject);
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();

        // if (frameType === 'V' && (feederStatus === 1 || feederStatus === 3) && fdsState == 3 && feeddispensed === 0) {
        //     await sendFeedEmptyPushNotification(deviceId, feederLocationId, tenantId, epochDate);
        // }

        response.status(200).send(reponseObject);

        setImmediate(async () => processFeederPacket(reqData));
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Same as createFeederReadings, but processes the packet before responding so the
// server-side configVersion and routineVersion can be returned to the feeder.
const createFeederReadingsV2 = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        const { deviceId, epoch } = reqData;
        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields,deviceId,epoch')
        }

        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const reponseObject = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }
        // Future packets still get versions + onOffState back (feeder clock is likely wrong),
        // but aren't broadcast/stored so they can't block the latest reading in KV.
        const isFuturePacket = epoch > serverEpoch;
        if (isFuturePacket) {
            console.log(`Future Packet received from feeder : ${deviceId}`);
        }

        // History packets don't need versions back, so respond immediately with null versions
        if (reqData.isHistory && !isFuturePacket) {
            reponseObject.configVersion = null;
            reponseObject.routineVersion = null;
            reponseObject.onOffState = 1;
            response.status(200).send(reponseObject);
            setImmediate(async () => processFeederPacket(reqData));
            return;
        }

        const [{ configVersion, routineVersion }, onOffDetails] = await Promise.all([
            processFeederPacket(reqData, { versionsOnly: isFuturePacket }),
            getFeederOnOffStateFromKV(reqData.feederLocationId)
        ]);
        reponseObject.configVersion = configVersion;
        reponseObject.routineVersion = routineVersion;
        reponseObject.onOffState = onOffDetails?.onOffState ?? 1; // default ON when no state has been set via operateFeeders

        response.status(200).send(reponseObject);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// 'O' frame: the feeder reports its own on/off state change. currentState becomes the feeder
// location's onOffState in KV (the value createFeederReadingsV2 hands back to the feeder) when KV
// has no state yet or this frame's epoch is newer than the stored one, and only then gets a
// FEEDER_ON_OFF device log.
const applyFeederOnOffFrame = async (frame) => {
    const { deviceId, epoch, feederLocationId, currentState } = frame;
    try {
        const onOffDetails = {
            onOffState: currentState,
            user: 'feeder',
            epoch,
            updatedAt: new Date(epoch * 1000).toISOString(),
            operatedLevel: 'FeederLocation',
            previousState: frame.previousState,
            onOffBy: frame.onOffBy,
            changeSrc: frame.changeSrc
        };
        // Skip (no KV update, no device log) unless nothing is stored yet or this frame is newer.
        const stored = await getFeederOnOffStateFromKV(feederLocationId);
        if (stored?.epoch && epoch < stored.epoch) return;
        await saveFeederOnOffStatesToKV([feederLocationId], onOffDetails);
        await sendDeviceLog(deviceId.toLocaleUpperCase(), 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_ON_OFF, { ...onOffDetails, nodeId: feederLocationId, frame });
    } catch (err) {
        console.log(`[createFeederSpecialFrames] Error applying on/off frame for ${deviceId}: ${err.message}`);
    }
};

const createFeederSpecialFrames = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let {deviceId, epoch, frameType} = reqData;
        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields,deviceId,epoch')
        }

        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const reponseObject = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from feeder : ${deviceId}`);
            return response.status(200).send(reponseObject);
        }

        // frameType 'S' -> slot-dispense frame, 'H' -> hour-dispense frame, 'O' -> on/off frame.
        // All are pushed to the FEEDER_SPECIAL_FRAMES stream and split into their own
        // hypertable by workers/feeder-special-frames.js.
        if (frameType !== 'S' && frameType !== 'H' && frameType !== 'O') {
            return response.status(400).send('Invalid or missing frameType, expected "S", "H" or "O"');
        }

        response.status(200).send(reponseObject);

        setImmediate(async () => {
            try {
                await pushFeederSpecialFrameToNATS(reqData);
            } catch (err) {
                console.log(`[createFeederSpecialFrames] Error publishing frame for ${deviceId}: ${err.message}`);
            }
            if (frameType === 'O') {
                await applyFeederOnOffFrame(reqData);
            }
        });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Shared validation for the special-frame GET endpoints.
// Query: feederLocationId, startTime, endTime  |  Header: tz (IANA zone, optional)
const parseSpecialFrameQuery = (request, response) => {
    const { feederLocationId = "", startTime = "", endTime = "" } = request.query;
    const tz = request.headers.tz || "";

    if (!feederLocationId || !startTime || !endTime) {
        response.status(400).send({ message: 'Missing required query params: feederLocationId, startTime, endTime' });
        return null;
    }

    const start = new Date(startTime);
    const end = new Date(endTime);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        response.status(400).send({ message: 'startTime and endTime must be valid date/time strings' });
        return null;
    }
    if (start > end) {
        response.status(400).send({ message: 'startTime should be less than or equal to endTime' });
        return null;
    }

    return { feederLocationId, startTime, endTime, tz };
};

const getFeederHourDispenseFrames = async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;

        const result = await getFeederHourDispenseFramesFromDB(params.feederLocationId, params.startTime, params.endTime, params.tz);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getFeederSlotDispenseFrames = async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;

        const result = await getFeederSlotDispenseFramesFromDB(params.feederLocationId, params.startTime, params.endTime, params.tz);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getFeederOnOffFrames = async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;

        const result = await getFeederOnOffFramesFromDB(params.feederLocationId, params.startTime, params.endTime, params.tz);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

// GET /getFarmFeedersDispensedFeed?farmId=&date=YYYY-MM-DD -- every feeder on the farm for one
// farm day (date @ resetTime to date+1 @ resetTime, farm-local) with its cumulative slot (S frame)
// feed, cumulative hourly (H frame) feed, and the today_dispensed_feed on its last frame in that day.
// Feeders are grouped by pond, with pond and farm totals.
const FARM_DAY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (n) => Math.round(n * 100) / 100;

const getFarmFeedersDispensedFeed = async (req, res) => {
    try {
        const { farmId, date } = req.query;
        if (!farmId) return res.status(400).json({ error: 'Missing required query param: farmId' });
        if (!FARM_DAY_DATE_RE.test(date || '')) return res.status(400).json({ error: 'date is required as YYYY-MM-DD' });

        const farm = await getFarmFeedersFromGraph(farmId);
        if (!farm) return res.status(404).json({ error: `No feeders found for farm ${farmId}` });

        const feederIds = new Set(farm.feeders.map((f) => f.feederLocationId));
        const { slotRows, hourlyRows, lastFrameRows, targetRows } = await getFarmDayFeederDispensedTotalsFromDB(
            farmId, [...feederIds], farm.timezone, farm.resetTime, date,
        );
        const slotById = new Map(slotRows.map((r) => [r.feederLocationId, r]));
        const hourlyById = new Map(hourlyRows.map((r) => [r.feederLocationId, r]));
        const lastFrameById = new Map(lastFrameRows.map((r) => [r.feederLocationId, r]));
        const targetById = new Map(targetRows.map((r) => [r.feederLocationId, r]));
        const feedDayStartMs = (getDayStartEpochUTC(date, farm.timezone) + farm.resetTime * 60) * 1000;

        // Feeders with slot feed on this farm that are no longer in the graph are kept too.
        const removedFeeders = slotRows
            .filter((r) => !feederIds.has(r.feederLocationId))
            .map((r) => ({
                sectorId: null, sectorName: null, pondId: r.pondId, pondName: r.pondName,
                feederLocationId: r.feederLocationId, feederLocationName: r.feederLocationId,
            }));

        const FEED_KEYS = ['targetDispensedFeed', 'slotDispensedFeed', 'hourlyDispensedFeed', 'todayDispensedFeed'];
        const sumFeed = (rows) => Object.fromEntries(
            FEED_KEYS.map((key) => [key, round2(rows.reduce((sum, row) => sum + row[key], 0))]),
        );

        // One entry per pond (graph order), each with its feeders and their summed feed.
        const pondsById = new Map();
        for (const f of [...farm.feeders, ...removedFeeders]) {
            if (!pondsById.has(f.pondId)) {
                pondsById.set(f.pondId, {
                    sectorId: f.sectorId, sectorName: f.sectorName, pondId: f.pondId, pondName: f.pondName, feeders: [],
                });
            }
            const lastFrame = lastFrameById.get(f.feederLocationId);
            pondsById.get(f.pondId).feeders.push({
                feederLocationId: f.feederLocationId,
                feederLocationName: f.feederLocationName,
                fwVersion: lastFrame?.fwVersion ?? null,
                targetDispensedFeed: targetById.get(f.feederLocationId)?.targetDispensedFeed ?? 0,
                slotDispensedFeed: slotById.get(f.feederLocationId)?.slotDispensedFeed ?? 0,
                hourlyDispensedFeed: hourlyById.get(f.feederLocationId)?.hourlyDispensedFeed ?? 0,
                todayDispensedFeed: lastFrame?.todayDispensedFeed ?? 0,
                lastFrameAt: lastFrame?.lastFrameAt ?? null,
            });
        }
        const ponds = [...pondsById.values()].map(({ feeders, ...pond }) => ({
            ...pond,
            totals: sumFeed(feeders),
            feeders,
        }));

        return res.status(200).json({
            farmId,
            farmName: farm.farmName,
            date,
            timezone: farm.timezone,
            resetTime: farm.resetTime,
            feedDayStart: new Date(feedDayStartMs).toISOString(),
            feedDayEnd: new Date(feedDayStartMs + 24 * 60 * 60 * 1000).toISOString(),
            totals: sumFeed(ponds.map((pond) => pond.totals)),
            ponds,
        });
    } catch (error) {
        logger.error(`getFarmFeedersDispensedFeed failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};


const getconfiguration = (async (request, response) => {
    try {
        let { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        let configResponses = await getFeederConfigFromDB(deviceId);
        let tz = "";
        if (configResponses.length > 0) {
            tz = configResponses[0].get(0).tz;
        }
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        let dateStr = format(date, "yyyy-MM-dd");

        let config = {};
        config.operationMode = '';

        config.zoneId = "";
        if (configResponses.length > 0) {
            config = { ...config, ...configResponses[0].get(0) };
            let modeReponse = await getFeederModeFromDB(config.feederLocationId, dateStr);
            if (modeReponse.length > 0) {
                config.operationMode = modeReponse[0]?.mode;
            }
        }

        // Add timezone offset
        const { tzHour, tzMin } = getTimezoneOffset(tz);
        config.tzHour = tzHour;
        config.tzMin = tzMin;

        let version = JSON.stringify(config || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder", deviceId, ...config, date: dateStr })
        return response.status(200).send({ version, config });
    } catch (error) {
        console.log(error)
        response.status(400).send("Internal server error");
    }
});

const getconfigurationV2 = (async (request, response) => {
    try {
        let { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        let configResponses = await getFeederConfigFromDB(deviceId);
        let tz = "";
        if (configResponses.length > 0) {
            tz = configResponses[0].get(0).tz;
        }
        let date = tz ? convertTZ(new Date(), tz) : new Date();

        let config = {};
        config.operationMode = '';

        config.zoneId = "";
        if (configResponses.length > 0) {
            config = { ...config, ...configResponses[0].get(0) };
            const farmResetTime = await getFarmResetTimeFromDB(config.feederLocationId);
            const currentMinutes = date.getHours() * 60 + date.getMinutes();
            if (currentMinutes < farmResetTime) {
                date.setDate(date.getDate() - 1);
            }
            try {
                let modeReponse = await getFeederModeV2FromDB(config.feederLocationId, format(date, "yyyy-MM-dd"));
                if (modeReponse.length > 0) {
                    config.operationMode = modeReponse[0]?.mode;
                    if (modeReponse[0]?.calibration != null) {
                        config.gramsPerRotation = modeReponse[0].calibration;
                    }
                }
            } catch (modeError) {
                // If feeder_running_mode table doesn't exist, operationMode stays empty
                console.log('[WARN] Could not fetch feeder mode v2:', modeError.message);
            }
        }

        // Add timezone offset
        const { tzHour, tzMin } = getTimezoneOffset(tz);
        config.tzHour = tzHour;
        config.tzMin = tzMin;

        let dateStr = format(date, "yyyy-MM-dd");
        let version = JSON.stringify(config || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder", deviceId, ...config, date: dateStr })
        response.status(200).send({ version, config });

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'Feeder', FEEDER_LOG_ACTION_TYPE.GET_CONFIGURATION, { version, config });
            } catch (err) {
                console.log(`[getconfigurationV2] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.log(error)
        response.status(400).send("Internal server error");
    }
});

const getFeederMode = (async (request, response) => {
    try {
        let { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }
        let responses = await getFeederModeFromDB(deviceId);
        let mode = '';
        if (responses.length > 0) {
            mode = responses[0].get(0).mode;
        }

        return response.status(200).send({ mode });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFeedDispenseRate = (async (request, response) => {
    try {
        let { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }
        let responses = await getFeedDispenseRateFromDB(deviceId);
        let config = {
            rotationsPerDose: 0,
            eachSpinFeed: 0,
            feedInterval: 0,
            tillWhatTime: 0,
            seqNo: 0,
            sendByApp: 0,
            change: 0.0,
            otherParams: ""

        };
        if (responses.length > 0) {
            let feedConfig = responses[0].get(0);
            config.rotationsPerDose = feedConfig.rotationsPerDose;
            config.eachSpinFeed = feedConfig.eachSpinFeed;
            config.feedInterval = feedConfig.feedInterval;
            config.tillWhatTime = feedConfig.tillWhatTime;
            config.sendByApp = feedConfig.sendByApp;
            config.change = feedConfig.change;
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getroutines = (async (request, response) => {
    try {
        let { pondId } = request.query;

        if (!pondId) {
            return response.status(400).send('pondId cant be empty')
        }
        let routine = {};

        let promises = await Promise.all([getFeederCountFromDB(pondId), createFeederRoutineFromDB(pondId), getFeederDailyConfigToDayOrPrevFromDB(pondId)]);
        let [feedsCountInPond, feederRoutine, feederDailyConfig] = promises;
        let { dayFeedWeight = 0, eachSpinFeed = 0, feedType = '', deviation = {} } = (feederDailyConfig.length > 0 ? feederDailyConfig[0] : {})
        let feederRoutineFormatArr = (feederRoutine.length > 0 ? feederRoutine[0]["feeder"] : []).map(x => `${x.startTime}-${x.endTime}-${x.feedPercent}`)
        routine = {
            noOfFeeders: feedsCountInPond[0].get(0),
            slots: feederRoutineFormatArr,
            dayFeedWeight,
            eachSpinFeed,
            feedType,
            deviation
        }
        let version = JSON.stringify(routine || {}).hashCode();
        let slotVersion = JSON.stringify(routine.slots || {}).hashCode();
        return response.status(200).send({ version, slotVersion, routine });
    } catch (error) {
        console.log(error);
        response.status(400).send("Internal server error");
    }
});

const operateFeeders = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        let { nodeId, nodeType, onOff, user = "server", } = reqData;
        if (!nodeId || !nodeType) {
            return response.status(400).send('Missing required fields nodeId, nodeType(Farm,Pond,Sector,Zone,FeederLocation),onOff');
        }

        let rpcDeviceIds;
        try {
            rpcDeviceIds = await getFeederDeviceIdUnderNodeHierarchyFromDB(nodeType, nodeId);
        } catch (err) {
            console.error(`[operateFeeders] Error fetching device IDs from DB for nodeType=${nodeType}, nodeId=${nodeId}:`, err.message);
            return response.status(500).send({ error: `Failed to fetch feeder devices from DB: ${err.message}`, source: 'getFeederDeviceIdUnderNodeHierarchyFromDB' });
        }

        let remoteRpcCallBody = [];
        let feedersActivityLog = [];
        let dt = new Date()
        let epoch = Math.floor(dt.getTime() / 1000);
        let createdAt = dt.toISOString();
        try {
            for (const x of rpcDeviceIds) {
                let deviceDetails = x.get(0);
                remoteRpcCallBody.push({
                    deviceId: deviceDetails.deviceId.toLocaleUpperCase(),
                    method: "setControl",
                    params: {
                        version: epoch,
                        state: onOff,
                        user: user
                    }

                })
                feedersActivityLog.push({
                    location_id: deviceDetails.locationId,
                    location_name: deviceDetails.locationName,
                    pond_id: deviceDetails.pondId,
                    pond_name: deviceDetails.pondName,
                    user: user,
                    status: onOff > 0 ? true : false,
                    operated_level: nodeType,
                    epoch: epoch,
                    created_at: createdAt
                })
            }
        } catch (err) {
            console.error(`[operateFeeders] Error building RPC/activity payload for nodeType=${nodeType}, nodeId=${nodeId}:`, err.message);
            return response.status(500).send({ error: `Failed to build RPC payload: ${err.message}`, source: 'buildRpcPayload' });
        }

        // Remember the requested state (and who/when) per feeder location; returned to feeders in createFeederReadings/v2
        if (onOff != null) {
            const onOffDetails = { onOffState: onOff, user, epoch, updatedAt: createdAt, operatedLevel: nodeType };
            await saveFeederOnOffStatesToKV(feedersActivityLog.map(x => x.location_id).filter(Boolean), onOffDetails);

            const { userName: logUserName = null, userId: logUserId = null } = request.user || {};
            setImmediate(async () => {
                try {
                    await Promise.all(remoteRpcCallBody.map(r =>
                        sendDeviceLog(r.deviceId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_ON_OFF, { ...onOffDetails, nodeId }, logUserId, logUserName)
                    ));
                } catch (err) {
                    console.log(`[operateFeeders] Error sending on/off device logs for nodeType=${nodeType}, nodeId=${nodeId}: ${err.message}`);
                }
            });
        }

        if (remoteRpcCallBody.length > 0) {
            const { userName, userId } = request.user || {};
            let responseData;
            try {
                [responseData] = await Promise.all([
                    proxyToIotServer('/callBulkRpc', request, response, remoteRpcCallBody),
                    createFeederActivityLogToDB(feedersActivityLog)
                ]);
            } catch (err) {
                console.error(`[operateFeeders] Error in bulk RPC call or activity log DB insert for nodeType=${nodeType}, nodeId=${nodeId}:`, err.message);
                if (!response.headersSent) {
                    return response.status(500).send({ error: `Failed during RPC call or activity log: ${err.message}`, source: 'bulkRpcOrActivityLog' });
                }
                return;
            }

            const rpcBodyMap = new Map(remoteRpcCallBody.map(r => [r.deviceId, r]));
            setImmediate(() => {
                for (const item of responseData?.data || []) {
                    if (item.deviceId) {
                        const rpcItem = rpcBodyMap.get(item.deviceId) || {};
                        sendDeviceLogRaw(item.deviceId, { ...rpcItem, response: item }, userName, userId);
                    }
                }
            });
            return;
        }
        return response.status(200).send([]);
    } catch (error) {
        console.error(`[operateFeeders] Unhandled error:`, error.message, error.stack);
        response.status(500).send({ error: `Internal server error: ${error.message}`, source: 'operateFeeders' });
    }
});

const callRpcOnFeedersByHierarchy = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object' || reqData === null) {
            return response.status(400).send('Post body should be of type object');
        }

        const { nodeIds: rawNodeIds, nodeType, method, params = {} } = reqData;
        const nodeIds = Array.isArray(rawNodeIds) ? [...new Set(rawNodeIds.filter(Boolean))] : (rawNodeIds ? [rawNodeIds] : []);
        if (nodeIds.length === 0 || !nodeType || !method) {
            return response.status(400).send('Missing required fields nodeIds (string or array), nodeType(Farm,Pond,Sector,Zone,FeederLocation), method');
        }

        const { userName, userId } = request.user || {};

        let rpcDeviceIds;
        try {
            rpcDeviceIds = await getFeederDeviceIdsUnderNodeHierarchyFromDB(nodeType, nodeIds);
        } catch (err) {
            console.error(`[callRpcOnFeedersByHierarchy] Error fetching device IDs from DB for nodeType=${nodeType}, nodeIds=${nodeIds.join(',')}:`, err.message);
            return response.status(500).send({ error: `Failed to fetch feeder devices from DB: ${err.message}`, source: 'getFeederDeviceIdUnderNodeHierarchyFromDB' });
        }

        let remoteRpcCallBody = [];
        const seenDeviceIds = new Set();
        try {
            for (const x of rpcDeviceIds) {
                const deviceDetails = x.get(0);
                const deviceId = deviceDetails.deviceId.toLocaleUpperCase();
                if (seenDeviceIds.has(deviceId)) continue;
                seenDeviceIds.add(deviceId);
                remoteRpcCallBody.push({
                    deviceId,
                    method,
                    params: { ...params, user: userName }
                });
            }
        } catch (err) {
            console.error(`[callRpcOnFeedersByHierarchy] Error building RPC payload for nodeType=${nodeType}, nodeIds=${nodeIds.join(',')}:`, err.message);
            return response.status(500).send({ error: `Failed to build RPC payload: ${err.message}`, source: 'buildRpcPayload' });
        }

        if (remoteRpcCallBody.length === 0) {
            return response.status(200).send([]);
        }

        let responseData;
        try {
            responseData = await proxyToIotServer('/callBulkRpc', request, response, remoteRpcCallBody);
        } catch (err) {
            console.error(`[callRpcOnFeedersByHierarchy] Error in bulk RPC call for nodeType=${nodeType}, nodeIds=${nodeIds.join(',')}:`, err.message);
            if (!response.headersSent) {
                return response.status(500).send({ error: `Failed during RPC call: ${err.message}`, source: 'bulkRpc' });
            }
            return;
        }

        const rpcBodyMap = new Map(remoteRpcCallBody.map(r => [r.deviceId, r]));
        setImmediate(() => {
            for (const item of responseData?.data || []) {
                if (item.deviceId) {
                    const rpcItem = rpcBodyMap.get(item.deviceId) || {};
                    sendDeviceLogRaw(item.deviceId, { ...rpcItem, response: item }, userName, userId);
                }
            }
        });
    } catch (error) {
        console.error(`[callRpcOnFeedersByHierarchy] Unhandled error:`, error.message, error.stack);
        if (!response.headersSent) {
            response.status(500).send({ error: `Internal server error: ${error.message}`, source: 'callRpcOnFeedersByHierarchy' });
        }
    }
});

const getFeedDispensedByPond = (async (request, response) => {
    try {
        let { pondId, startDate, endDate } = request.query;
        if (!pondId || !startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required pondId,startDate,endDate" });
        }
        let result = await getFeedDispensedByPondFromDB(pondId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateFeedDetailsToHydrophone = (async (request, response) => {
    try {
        const reqData = request.body;
        let { hydrophoneDeviceId } = reqData;
        if (!hydrophoneDeviceId) {
            return response.status(400).send({ "message": "Missing required hydrophoneDeviceId" });
        }
        await Promise.all([callRPCMethod([hydrophoneDeviceId], "feederResponse", reqData), feederToHydrophoneUpdatesToNATS(reqData)]); //pushAquaBotReadingToNATS(reqData)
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

const createMdashFeederReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        await pushMDashFeederReadingToNATS(reqData)
        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const reponseObject = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }

        return response.status(200).send(reponseObject);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
const updateFeeder = (async (request, response) => {
    try {
        const { feederLocationId = "", eachSpinFeed = 0, feedInterval = 0, tillWhatTime = 0, rotationsPerDose = 0, sendByApp = 0, change = 0.0, otherParams = "" } = request.body;
        let body = { ...request.body, sendByApp, change }

        if (!feederLocationId) {
            return response.status(400).send('Missing required field feederLocationId ')
        }

        const presult = await Promise.all([updateFeederToDB(feederLocationId, eachSpinFeed, feedInterval, tillWhatTime, rotationsPerDose, sendByApp, change, otherParams)
            , feederUpdatesToNATS({ epoch: Math.round(new Date() / 1000), ...body })
        ]);
        const updatedResult = presult[0];
        if (updatedResult.length > 0) {
            const deviceId = updatedResult[0].get('feeders')
            //Remove callRPCMethod before sending 
            // const { otherParams, ...rest } = body;
            await callRPCMethod(deviceId, "updateConfig", {})
        }
        return response.status(200).send(body);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});



const getFeederReadingsAgg = async (request, response) => {
    try {
        const { pondId, farmId, startDate, endDate } = request.query;

        if (!pondId && !farmId) {
            return response.status(400).send({
                error: 'Either pondId or farmId is required'
            });
        }

        if (!startDate || !endDate) {
            return response.status(400).send({
                error: 'startDate and endDate are required'
            });
        }

        const result = await getFeederReadingsAggFromDB({ pondId, farmId, startDate, endDate });
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getFeederModeDetails = async (request, response) => {
    try {
        const { tenantId, startDate, endDate, farmId } = request.query;

        if (!tenantId || !startDate || !endDate || !farmId) {
            return response.status(400).send({
                error: 'Missing required fields: tenantId, startDate, endDate, farmId'
            });
        }

        const result = await getFeederModeDetailsFromDB(tenantId, farmId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getFeederZoneDetails = async (request, response) => {
    try {
        const { tenantId, startDate, endDate, farmId } = request.query;

        if (!tenantId || !startDate || !endDate || !farmId) {
            return response.status(400).send({ message: 'Missing required fields: tenantId, startDate, endDate, farmId' });
        }

        const result = await getFeederZoneDetailsFromDB(tenantId, farmId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const createFeederReadingsAgg = async (req, res) => {
    try {
        const readings = req.body;

        if (!Array.isArray(readings) || readings.length === 0) {
            return res.status(400).send({
                error: 'Request body must be a non-empty array'
            });
        }

        // Validate required fields
        for (const reading of readings) {
            const { tenantId, farmId, pondId, pondName, feedType, dispensedFeed, date } = reading;
            if (!tenantId || !farmId || !pondId || !pondName || !feedType || !dispensedFeed || !date) {
                return res.status(400).send({
                    error: 'Missing required fields in readings tenantId,farmId,pondId,pondName,feedType,dispensedFeed,date'
                });
            }
        }

        const [result1, result2] = await Promise.all([createFeederReadingsAggToDB(readings), createManualFeederReadingsAggToDB(readings)]);
        res.status(201).send(result1);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const createAdjustedFeed = async (req, res) => {
    try {
        const { tenantId, farmId, pondId, pondName, feedType, dispensedFeed, date } = req.body;

        if (!tenantId || !farmId || !pondId || !pondName || !feedType || !dispensedFeed || !date) {
            return res.status(400).send({
                error: 'Missing required fields tenantId,farmId,pondId,pondName,feedType,dispensedFeed,date'
            });
        }

        const result = await createAdjustedFeedToDB(tenantId, farmId, pondId, pondName, feedType, dispensedFeed, date);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const deleteFeederReadingsAgg = async (req, res) => {
    try {
        const { tenantId, id } = req.query;

        if (!tenantId || !id) {
            return res.status(400).send({
                error: 'Missing required fields tenantId and id'
            });
        }

        const result = await deleteFeederReadingsAggToDB(tenantId, id);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const migrateManualModeData = async (req, res) => {
    try {
        const insertedRows = await migrateManualModeToTimewiseAgg();

        return res.status(200).send({
            statusCode: 200,
            statusMsg: "success",
            data: {
                message: `Successfully migrated ${insertedRows} manual mode records`,
                insertedRows
            }
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send("Internal server error");
    }
};

const updateFeederReadingsAgg = async (req, res) => {
    try {
        const { id, tenantId, dispensedFeed } = req.body;
        if (!id || !dispensedFeed || !tenantId) {
            return res.status(400).send({
                error: 'Missing required fields id,tenantId and dispensedFeed'
            });
        }

        const result = await updateFeederReadingsAggToDB(id, tenantId, dispensedFeed);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const getFeederLatestReadings = async (req, res) => {
    try {
        // const { tenantId } = req.query;

        // if (!tenantId) {
        //     return res.status(400).send({
        //         error: 'Missing required field: tenantId'
        //     });
        // }

        const result = await getAllReadingsFromKV('feeder:*:data');// getFeederLatestReadingsFromDB();
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const cacheFeederLatestReadings = async (req, res) => {
    try {
        const result = await getFeederLatestReadingsFromDB();
        for (const reading of result) {
            await saveFeederRedingToKV(reading);
        }
        res.status(201).send("Updated mode successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const updateFeederMode = async (req, res) => {
    try {
        const body = req.body;
        // check mode is one of checktray, hydrophone, schedule
        if (!Array.isArray(body)) {
            return res.status(400).send('Request body must be an array.');
        }
        if (!body.every(item => item.feederId && item.mode && item.date)) {
            return res.status(400).send({
                error: 'Missing required fields: feederId, mode, and date'
            });
        }
        await updateFeederModeToDB(body);

        res.status(201).send("Updated mode successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const updateAdjustedFeed = async (req, res) => {
    try {
        const { pondId, date, adjustedFeed } = req.body;

        if (!pondId || !date || adjustedFeed === undefined || adjustedFeed === null) {
            return res.status(400).send({
                error: 'Missing required fields: pondId, date, and adjustedFeed'
            });
        }

        if (typeof adjustedFeed !== 'number' || adjustedFeed < 0) {
            return res.status(400).send({
                error: 'adjustedFeed must be a non-negative number'
            });
        }

        const result = await updateAdjustedFeedToDB(pondId, date, adjustedFeed);

        if (result.length === 0) {
            return res.status(404).send({
                error: 'No record found for the specified pondId and date'
            });
        }

        res.status(200).send({
            message: 'Adjusted feed updated successfully',
            data: result[0]
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const createHopperFeed = async (req, res) => {
    try {
        const { tenantId, feederLocationId, feederName, pondId, pondName, farmId, date, bags, imgUrl, epoch } = req.body;

        if (!tenantId || !feederLocationId || !pondId || !date || !bags || !epoch) {
            return res.status(400).send('Missing required fields: tenantId, feederLocationId, pondId, date, bags,epoch');
        }

        const result = await createHopperFeedToDB({
            tenantId,
            feederLocationId,
            feederName,
            pondId,
            pondName,
            farmId,
            date,
            bags,
            imgUrl,
            epoch
        });

        return res.status(201).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
};

const getHopperFeed = async (req, res) => {
    try {
        const { pondId } = req.query;
        const { startDate, endDate } = req.query;

        if (!pondId) {
            return res.status(400).send('pondId is required');
        }

        const result = await getHopperFeedFromDB(pondId, startDate || '2000-01-01', endDate || '2099-12-31');
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
};

const getDailyTotalFeed = async (req, res) => {
    try {
        const { pondId } = req.query;
        const { startDate, endDate } = req.query;

        if (!pondId || !startDate || !endDate) {
            return res.status(400).send('pondId, startDate, and endDate are required');
        }

        const result = await getDailyTotalFeedFromDB(pondId, startDate, endDate);
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
};

const getTotalFeed = async (req, res) => {
    try {
        const { pondId = "", farmId = "" } = req.query;
        const { startDate, endDate } = req.query;
        // farmid or pondId is required

        if ((!pondId && !farmId) || !startDate || !endDate) {
            return res.status(400).send('pondId or farmId is required, startDate, and endDate are required');
        }

        const result = await getTotalFeedFromDB(pondId, farmId, startDate, endDate);
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
};

const getFeederModeWiseAggregation = async (req, res) => {
    try {
        const { pondId, date } = req.query;

        // Check if pondId is provided
        if (!pondId) {
            return res.status(400).json({
                error: 'pondId is required',
                message: 'Please provide pondId in the query parameters'
            });
        }

        if (!date) {
            return res.status(400).json({
                error: 'date is required parameter',
                message: 'Please provide date in the query parameters'
            });
        }

        // Validate date format (YYYY-MM-DD)
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(date)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Date should be in YYYY-MM-DD format'
            });
        }

        const result = await getFeederModeWiseAggregationFromDB(null, pondId, date, date);

        // Group results by date and pond
        const groupedData = result.reduce((acc, row) => {
            const key = `${row.date}_${row.pondId}`;

            if (!acc[key]) {
                acc[key] = {
                    tenantId: row.tenantId,
                    farmId: row.farmId,
                    pondId: row.pondId,
                    pondName: row.pondName,
                    dispensedFeed: 0,
                    totalFeed: 0,
                    date: row.date,
                    modes: [],
                    uniqueTotalFeeds: new Set() // Track unique total feeds to avoid double counting
                };
            }

            // Add individual mode entry
            acc[key].modes.push({
                mode: row.mode,
                zoneId: row.zoneId || "",
                feedType: row.feedType,
                totalFeed: parseFloat(row.totalFeed) || 0,
                modeEndTime: row.modeEndTime,
                dispensedFeed: parseFloat(row.dispensedFeed) || 0,
                modeStartTime: row.modeStartTime,
                scheduleEndTime: row.scheduleEndTime,
                feederLocationId: row.feederLocationId,
                scheduleStartTime: row.scheduleStartTime
            });

            // Update totals
            acc[key].dispensedFeed += parseFloat(row.dispensedFeed) || 0;

            // For totalFeed, use the value from database which already handles unique slots
            // Only add if this specific totalFeed hasn't been seen for this combination
            const totalFeedKey = `${row.mode}_${row.feederLocationId}_${row.totalFeed}`;
            if (!acc[key].uniqueTotalFeeds.has(totalFeedKey)) {
                acc[key].totalFeed += parseFloat(row.totalFeed) || 0;
                acc[key].uniqueTotalFeeds.add(totalFeedKey);
            }

            return acc;
        }, {});

        // Convert to array format and clean up tracking sets
        const response = Object.values(groupedData).map(item => {
            const { uniqueTotalFeeds, ...cleanItem } = item;
            return cleanItem;
        });

        return res.status(200).json(response);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching mode-wise totals'
        });
    }
};

const getTotalCumulativeFeed = async (req, res) => {
    try {
        const { pondId = "", farmId = "" } = req.query;
        const { startDate, endDate } = req.query;

        // farmId or pondId is required
        if ((!pondId && !farmId) || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'pondId or farmId is required, along with startDate and endDate'
            });
        }

        // Validate date format (assuming YYYY-MM-DD format)
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        const start = new Date(startDate);
        const end = new Date(endDate);

        if (start > end) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be less than or equal to endDate'
            });
        }

        // Farm-local "running" date: today in the farm's timezone, rolled back a day
        // while the current time is still before the farm's resetTime (same feeding-day
        // boundary as getTotalFeedDispensedByMode/getModewiseFeedByZonesAndPonds).
        const { timezone: farmTimezone, resetTime: farmResetTime } = await getFarmTimezoneAndResetTimeFromDB(farmId, pondId);
        const currentRunningDateObj = farmTimezone ? convertTZ(new Date(), farmTimezone) : new Date();
        const currentRunningMinutes = currentRunningDateObj.getHours() * 60 + currentRunningDateObj.getMinutes();
        if (farmResetTime && currentRunningMinutes < farmResetTime) {
            currentRunningDateObj.setDate(currentRunningDateObj.getDate() - 1);
        }
        const currentRunningDate = format(currentRunningDateObj, 'yyyy-MM-dd');
        const isCurrentDateInRange = currentRunningDate >= startDate && currentRunningDate <= endDate;

        // syncRows (one scan of iot.feeder_readings_timewise_agg_sync for the whole range)
        // doubles as both the daily pond+date totals (aggregated in JS below, replacing a
        // separate getDailyDispensedFeedFromTimewiseAgg query) and the slot-level data used
        // to tell which of liveSlotRows' slots for currentRunningDate are already synced.
        const [syncRows, adjustedFeedRows, liveSlotRows] = await Promise.all([
            getFeederReadingsAggSyncByDateRangeFromDB(farmId, pondId, startDate, endDate),
            getPondDailyFeedFromDB(pondId || null, farmId || null, startDate, endDate),
            isCurrentDateInRange ? getDispensedFeedBySlotFromDB(farmId, pondId, currentRunningDate) : Promise.resolve([])
        ]);

        const adjustedFeedMap = adjustedFeedRows.reduce((acc, row) => {
            acc[`${row.pondId}_${row.date}`] = { pondId: row.pondId, date: row.date, adjustedFeed: row.adjustedFeed != null ? parseFloat(row.adjustedFeed) : null };
            return acc;
        }, {});

        // pond+date -> total dispensed feed, seeded from syncRows, then topped up with
        // any live-only slot (not yet in the sync) for currentRunningDate.
        const dispensedByPondDate = new Map();
        for (const row of syncRows) {
            const key = `${row.pondId}_${row.date}`;
            dispensedByPondDate.set(key, (dispensedByPondDate.get(key) || 0) + (parseFloat(row.totalDispensed) || 0));
        }

        if (isCurrentDateInRange && liveSlotRows.length > 0) {
            const syncSlotKeys = new Set(
                syncRows.filter(row => row.date === currentRunningDate && row.slotId != null).map(row => `${row.pondId}_${row.date}_${row.slotId}`)
            );
            for (const row of liveSlotRows) {
                if (syncSlotKeys.has(`${row.pondId}_${row.date}_${row.slotId}`)) continue;
                const additionalFeed = parseFloat(row.totalDispensed) || 0;
                if (!additionalFeed) continue;
                const key = `${row.pondId}_${row.date}`;
                dispensedByPondDate.set(key, (dispensedByPondDate.get(key) || 0) + additionalFeed);
            }
        }

        let tcf = 0;
        const dailyRowKeys = new Set(dispensedByPondDate.keys());
        for (const [key, dispensedFeed] of dispensedByPondDate) {
            const entry = adjustedFeedMap[key];
            tcf += (entry && entry.adjustedFeed != null) ? entry.adjustedFeed : dispensedFeed;
        }

        // Include adjusted_feed for pond+dates that have no mode-based data
        for (const [key, entry] of Object.entries(adjustedFeedMap)) {
            if (!dailyRowKeys.has(key) && entry.adjustedFeed != null) {
                tcf += entry.adjustedFeed;
            }
        }

        return res.status(200).json({
            farmId: farmId || null,
            pondId: pondId || null,
            startDate,
            endDate,
            tcf: parseFloat(tcf.toFixed(2))
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching total cumulative feed'
        });
    }
};


// The pond / date / mode feed rows behind getTotalFeedDispensedByMode (one entry per pond per
// date with feedByModes, totals and maxFeed). Shared with api/feeder-stats.js so both use the
// same feed calculation. See buildGetTotalFeedDispensedByMode below for useHourlyFeed.
export const getTotalFeedDispensedByModeData = async ({ farmId = "", pondId = "", startDate, endDate, tz = "", useHourlyFeed = false }) => {
    let pondIds = [];
    let pondMap = {};

    // Resolve the farm's timezone + resetTime first: the main queries below
    // don't need it, but it determines currentRunningDate, which decides how
    // the current day's slot data gets reconciled further down.
    const { timezone: farmTimezone, resetTime: farmResetTime } = await getFarmTimezoneAndResetTimeFromDB(farmId, pondId);

    // Farm-local "running" date: today in the farm's timezone, rolled back a
    // day while the current time is still before the farm's resetTime (same
    // feeding-day boundary as getFarmLocalRoutineDate/getconfigurationV2).
    const currentRunningDateObj = farmTimezone ? convertTZ(new Date(), farmTimezone) : new Date();
    const currentRunningMinutes = currentRunningDateObj.getHours() * 60 + currentRunningDateObj.getMinutes();
    if (farmResetTime && currentRunningMinutes < farmResetTime) {
        currentRunningDateObj.setDate(currentRunningDateObj.getDate() - 1);
    }
    const currentRunningDate = format(currentRunningDateObj, 'yyyy-MM-dd');
    const isCurrentDateInRange = !useHourlyFeed && currentRunningDate >= startDate && currentRunningDate <= endDate;

    // Run Neo4j + main DB queries in parallel. syncRows is the raw slot-level data
    // from iot.feeder_readings_timewise_agg_sync for the whole range; liveSlotRows
    // is the same shape computed live for just currentRunningDate (only fetched
    // when that date falls in range), used to fill in slots the sync hasn't
    // caught up on yet for the farm's still-in-progress feeding day.
    const [pondMapResult, syncRows, liveSlotRows] = await Promise.all([
        farmId && !pondId ? getPondMapByFarmIdFromNeo4j(farmId) : Promise.resolve({}),
        getFeederReadingsAggSyncByDateRangeFromDB(farmId, pondId, startDate, endDate),
        isCurrentDateInRange ? getDispensedFeedBySlotFromDB(farmId, pondId, currentRunningDate) : Promise.resolve([])
    ]);

    // Merge: a slotId already present in syncRows is authoritative; a slotId only
    // seen in liveSlotRows means the sync hasn't caught up yet, so it's added in.
    // Then aggregate the merged slot-level rows up to pond+date+mode totals in JS
    // (the same GROUP BY/SUM/MAX that getTotalFeedDispensedByModeFromDB does in SQL).
    const syncSlotKeys = new Set(
        syncRows.filter(row => row.slotId != null).map(row => `${row.pondId}_${row.date}_${row.slotId}`)
    );
    const combinedSlotRows = [
        ...syncRows,
        ...liveSlotRows.filter(row => !syncSlotKeys.has(`${row.pondId}_${row.date}_${row.slotId}`))
    ];

    let feedRows = combinedSlotRows;
    if (useHourlyFeed) {
        const hourlyPondIds = pondId ? [pondId] : Object.keys(pondMapResult);
        const [hourlyRows, enteredRows, pondNameRecords] = await Promise.all([
            getDailyFeederModeFeedFromHourlyDB(hourlyPondIds, farmTimezone, farmResetTime, startDate, endDate),
            getEnteredFeedFromSyncDB(farmId, pondId, startDate, endDate),
            pondId ? getPondNamesByIdsFromDB([pondId]) : Promise.resolve([])
        ]);
        const pondNames = pondId ? (pondNameRecords[0]?.get('ponds') || {}) : pondMapResult;
        feedRows = [
            ...combinedSlotRows.map(row => ({ ...row, totalDispensed: 0 })),
            ...hourlyRows.map(row => ({ ...row, pondName: pondNames[row.pondId] || '' })),
            ...enteredRows
        ];
    }

    const modeAggMap = new Map(); // `${pondId}_${date}_${mode}` -> aggregated row
    for (const row of feedRows) {
        const key = `${row.pondId}_${row.date}_${row.mode}`;
        if (!modeAggMap.has(key)) {
            modeAggMap.set(key, { pondId: row.pondId, pondName: row.pondName, date: row.date, mode: row.mode, totalDispensedFeed: 0, totalFeedByMode: 0 });
        }
        const entry = modeAggMap.get(key);
        entry.totalDispensedFeed += parseFloat(row.totalDispensed) || 0;
        if (row.mode === 'manual' || row.slotId != null) {
            entry.totalFeedByMode += parseFloat(row.maxTotalFeed) || 0;
        }
    }
    // Preserve the row order the old SQL ORDER BY guaranteed (date desc, pondId, mode priority).
    const modeOrder = { schedule: 1, hydrophone: 2, checktray: 3, manual: 4, truckFeed: 5 };
    const result = Array.from(modeAggMap.values()).sort((a, b) =>
        (b.date.localeCompare(a.date)) ||
        a.pondId.localeCompare(b.pondId) ||
        ((modeOrder[a.mode] || 6) - (modeOrder[b.mode] || 6))
    );

    pondMap = pondMapResult;
    if (farmId && !pondId) {
        pondIds = Object.keys(pondMap);
    } else if (pondId) {
        pondIds = [pondId];
    }

    // Fetch aquabot data with pondIds (aqua_bot table doesn't have farm_id column)
    const [aquabotResults, pondFeederModes, pondAdjustedFeedRows] = await Promise.all([
        getAquaBotFeedDataFromDB(tz, startDate, endDate, pondIds),
        getFeederModesBasedOnPondIdFromLiveFeedDB(pondIds, startDate, endDate),
        getPondDailyFeedByPondIdsFromDB(pondIds, startDate, endDate)
    ]);

    const adjustedFeedMap = pondAdjustedFeedRows.reduce((acc, row) => {
        acc[`${row.pondId}_${row.date}`] = { pondId: row.pondId, date: row.date, adjustedFeed: row.adjustedFeed != null ? parseFloat(row.adjustedFeed.toFixed(2)) : null };
        return acc;
    }, {});

    const feederModesMap = pondFeederModes.reduce((acc, row) => {
        const key = `${row.pondId}_${row.date}`;
        if (!acc[key]) {
            acc[key] = {
                hydrophone: new Set(),
                hydrophoneMaxFeed: 0,
                hydrophoneCount: new Map(),
                checktray: new Set(),
                checktrayMaxFeed: 0,
                schedule: new Set(),
                scheduleMaxFeed: 0,
            };
        }

        if (row.mode === 'hydrophone') {
            acc[key].hydrophone.add(row.zoneId);
            if (acc[key].hydrophoneCount.has(row.zoneId)) {
                acc[key].hydrophoneCount.set(row.zoneId, acc[key].hydrophoneCount.get(row.zoneId) + 1);
            } else {
                acc[key].hydrophoneCount.set(row.zoneId, 1);
            }
        } else if (row.mode === 'checktray') {
            acc[key].checktray.add(row.feederLocationId);
        } else if (row.mode === 'schedule') {
            acc[key].schedule.add(row.feederLocationId);
        }

        return acc;
    }, {});

    // Convert Sets to Arrays
    Object.keys(feederModesMap).forEach(key => {
        feederModesMap[key].hydrophone = Array.from(feederModesMap[key].hydrophone);
        feederModesMap[key].checktray = Array.from(feederModesMap[key].checktray);
        feederModesMap[key].schedule = Array.from(feederModesMap[key].schedule);
    });

    // Calculate max feeds for each mode
    for (const [pondDateKey, modeData] of Object.entries(feederModesMap)) {
        const keySplit = pondDateKey.split('_');
        const date = keySplit.pop();

        // Calculate hydrophone max feed
        if (modeData.hydrophone.length > 0) {
            const hydrophonePromises = modeData.hydrophone.map(zoneId =>
                getMaxFeedForHydrophoneByZoneAndDateFromLiveFeedDB(zoneId, date)
            );
            const hydrophoneResults = await Promise.all(hydrophonePromises);
            const hydrophoneZoneIds = [...modeData.hydrophone];
            modeData.hydrophoneMaxFeed = hydrophoneResults.reduce((sum, result, index) => {
                const maxFeed = parseFloat(result[0]?.maxFeed || 0);
                const count = modeData.hydrophoneCount.get(hydrophoneZoneIds[index]) || 1;
                return sum + (maxFeed * count);
            }, 0);
        } else {
            modeData.hydrophoneMaxFeed = 0;
        }

        // Calculate checktray max feed
        if (modeData.checktray.length > 0) {
            const checktrayPromises = modeData.checktray.map(feederLocationId =>
                getMaxFeedForChecktrayByFeederAndDateFromLiveFeedDB(feederLocationId, date)
            );
            const checktrayResults = await Promise.all(checktrayPromises);
            modeData.checktrayMaxFeed = checktrayResults.reduce((sum, result) => sum + parseFloat(result[0]?.maxFeed || 0), 0);
        } else {
            modeData.checktrayMaxFeed = 0;
        }

        // Calculate schedule max feed
        if (modeData.schedule.length > 0) {
            const schedulePromises = modeData.schedule.map(feederLocationId =>
                getMaxFeedForScheduleByFeederAndDateFromLiveFeedDB(feederLocationId, date)
            );
            const scheduleResults = await Promise.all(schedulePromises);
            modeData.scheduleMaxFeed = scheduleResults.reduce((sum, result) => sum + parseFloat(result[0]?.maxFeed || 0), 0);
        } else {
            modeData.scheduleMaxFeed = 0;
        }
    }

    // Group by pond and date
    const groupedData = result.reduce((acc, row) => {
        const key = `${row.pondId}_${row.date}`;

        if (!acc[key]) {
            const modeData = feederModesMap[key] || { hydrophoneMaxFeed: 0, checktrayMaxFeed: 0, scheduleMaxFeed: 0 };
            acc[key] = {
                pondId: row.pondId,
                pondName: row.pondName,
                date: row.date,
                totalFeedDispensed: 0,
                totalFeed: 0,
                feedByModes: [],
                maxFeed: parseFloat((modeData.hydrophoneMaxFeed + modeData.checktrayMaxFeed + modeData.scheduleMaxFeed).toFixed(2))
            };
        }

        const dispensedFeed = parseFloat(row.totalDispensedFeed) || 0;
        const totalFeedByMode = parseFloat(row.totalFeedByMode) || 0;

        acc[key].feedByModes.push({
            mode: row.mode,
            dispensedFeed: parseFloat(dispensedFeed.toFixed(2)),
            totalFeed: parseFloat(totalFeedByMode.toFixed(2))
        });

        // Add to total feed dispensed for this pond/date
        acc[key].totalFeedDispensed += dispensedFeed;
        acc[key].totalFeed += totalFeedByMode;

        return acc;
    }, {});

    // Add aquabot results to feedByModes
    if (aquabotResults && aquabotResults.length > 0) {
        aquabotResults.forEach(aquabotRow => {
            const key = `${aquabotRow.pondId}_${aquabotRow.date}`;

            if (!groupedData[key]) {
                groupedData[key] = {
                    pondId: aquabotRow.pondId,
                    pondName: pondMap[aquabotRow.pondId] || "",
                    date: aquabotRow.date,
                    totalFeedDispensed: 0,
                    totalFeed: 0,
                    feedByModes: []
                };
            }

            const dispensedFeed = parseFloat(aquabotRow.totalDispensedFeed) || 0;
            const totalFeedByMode = parseFloat(aquabotRow.totalFeedByMode) || 0;

            // Add aquabot mode to feedByModes
            groupedData[key].feedByModes.push({
                mode: aquabotRow.mode,
                dispensedFeed: parseFloat(dispensedFeed.toFixed(2)),
                totalFeed: parseFloat(totalFeedByMode.toFixed(2))
            });

            // Add to total feed dispensed for this pond/date
            groupedData[key].totalFeedDispensed += dispensedFeed;
            groupedData[key].totalFeed += totalFeedByMode;
        });
    }

    // Round the totalFeedDispensed to 2 decimal places and attach adjusted feed (only when mode data exists)
    Object.entries(groupedData).forEach(([key, item]) => {
        item.totalFeedDispensed = adjustedFeedMap[key] !== undefined ? adjustedFeedMap[key].adjustedFeed : parseFloat(item.totalFeedDispensed.toFixed(2));
        item.totalFeed = parseFloat(item.totalFeed.toFixed(2));
    });

    // Add entries for pond+dates that have adjusted_feed but no mode-based data
    Object.entries(adjustedFeedMap).forEach(([key, entry]) => {
        if (!groupedData[key] && entry.adjustedFeed != null) {
            groupedData[key] = {
                pondId: entry.pondId,
                pondName: pondMap[entry.pondId] || '',
                date: entry.date,
                totalFeedDispensed: entry.adjustedFeed,
                totalFeed: 0,
                feedByModes: [],
                maxFeed: 0
            };
        }
    });

    // Convert to array format
    return Object.values(groupedData);
};

// useHourlyFeed (the /v2 route): totalDispensedFeed comes from iot.feeder_hourly_mode_feed,
// grouped into reset-to-reset farm days, plus farm-entered manual/truck feed from the sync
// table. Targets (totalFeed) come from the sync table only, with no live slot top-up for
// the current day.
const buildGetTotalFeedDispensedByMode = (useHourlyFeed) => async (req, res) => {
    try {
        const { farmId = "", pondId = "", startDate, endDate } = req.query;
        const { tz = "" } = req.headers

        // At least one of farmId or pondId should be provided
        if (!farmId && !pondId) {
            return res.status(400).json({
                error: 'At least one parameter required',
                message: 'Please provide either farmId or pondId in the query parameters'
            });
        }

        if (!startDate || !endDate) {
            return res.status(400).json({
                error: 'startDate and endDate are required parameters',
                message: 'Please provide startDate and endDate in the query parameters'
            });
        }

        // Validate date format (YYYY-MM-DD)
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        // Validate date range
        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be less than or equal to endDate'
            });
        }
        const response = await getTotalFeedDispensedByModeData({ farmId, pondId, startDate, endDate, tz, useHourlyFeed });

        return res.status(200).json(response);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching total feed dispensed by mode'
        });
    }
};

const getTotalFeedDispensedByMode = buildGetTotalFeedDispensedByMode(false);
const getTotalFeedDispensedByModeV2 = buildGetTotalFeedDispensedByMode(true);

const upsertManualFeed = async (req, res) => {
    try {
        const readings = req.body;

        // Validate that body is an array
        if (!Array.isArray(readings) || readings.length === 0) {
            return res.status(400).json({
                error: 'Invalid request body',
                message: 'Request body must be a non-empty array of readings'
            });
        }

        // Validate each reading in the array
        for (let i = 0; i < readings.length; i++) {
            const reading = readings[i];
            const { farmId, date, pondId, pondName, feedType, dispensedFeed, tenantId } = reading;

            if (!farmId || !date || !pondId || !pondName || !feedType || dispensedFeed === undefined || dispensedFeed === null || !tenantId) {
                return res.status(400).json({
                    error: 'Missing required fields',
                    message: `Reading at index ${i} is missing required fields: farmId, date, pondId, pondName, feedType, dispensedFeed, and tenantId`
                });
            }

            if (typeof dispensedFeed !== 'number' || dispensedFeed < 0) {
                return res.status(400).json({
                    error: 'Invalid dispensedFeed value',
                    message: `Reading at index ${i} has invalid dispensedFeed. It must be a non-negative number`
                });
            }

            // Validate date format (YYYY-MM-DD)
            const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
            if (!dateRegex.test(date)) {
                return res.status(400).json({
                    error: 'Invalid date format',
                    message: `Reading at index ${i} has invalid date format. Date should be in YYYY-MM-DD format`
                });
            }
        }
        await Promise.all([createManualFeederReadingsAggToDB(readings), upsertManualFeedToTimewiseAggSync(readings)]);

        return res.status(201).json({
            success: true,
            message: `Successfully upserted manual feed records`,
        });

    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while upserting manual feed records'
        });
    }
};

const getManualFeedByFarmId = async (req, res) => {
    try {
        const { farmId = "", startDate, endDate } = req.query;

        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'farmId, startDate and endDate are required'
            });
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be less than or equal to endDate'
            });
        }

        const result = await getManualFeedByFarmIdFromDB(farmId, startDate, endDate);

        return res.status(200).json(result);

    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching manual feed by farmId'
        });
    }
};

// Plain calendar-date arithmetic on a YYYY-MM-DD label, kept away from Date's
// local-vs-UTC parsing quirks.
const addDaysToDateLabel = (dateStr, n) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// (today - yesterday) / today, expressed as a rounded percentage.
const computeFeedChangePercentage = (today, yesterday) => {
    if (!today) return null;
    return Math.round(((today - yesterday) / today) * 100);
};

// useHourlyFeed (the /v2 route): feeder dispensed feed comes from iot.feeder_hourly_mode_feed,
// grouped into reset-to-reset farm days. Farm-entered manual/truck rows (no feeder) and all
// targets keep their existing source, so only feeder dispensed feed differs.
const buildGetModewiseFeedByZonesAndPonds = (useHourlyFeed) => async (req, res) => {
    try {
        const { farmId, startDate, endDate } = req.query;
        const { tz = "" } = req.headers;

        // Validate required parameters
        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'farmId, startDate, and endDate are required'
            });
        }

        // Validate date format (YYYY-MM-DD)
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        // Validate date range
        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be less than or equal to endDate'
            });
        }

        let pondIds = [];
        let pondMap = {};
        if (farmId) {
            pondMap = await getPondMapByFarmIdFromNeo4j(farmId);
            pondIds = Object.keys(pondMap);
        }

        // Pull one extra day before startDate so totalFeedDispensed at every
        // level can be compared against the previous calendar day.
        const previousDayStartDate = addDaysToDateLabel(startDate, -1);

        // Farm-local "running" date: today in the farm's timezone, rolled back a day
        // while the current time is still before the farm's resetTime (same feeding-day
        // boundary as getFarmLocalRoutineDate/getconfigurationV2/getTotalFeedDispensedByMode).
        const { timezone: farmTimezone, resetTime: farmResetTime } = await getFarmTimezoneAndResetTimeFromDB(farmId, '');
        const currentRunningDateObj = farmTimezone ? convertTZ(new Date(), farmTimezone) : new Date();
        const currentRunningMinutes = currentRunningDateObj.getHours() * 60 + currentRunningDateObj.getMinutes();
        if (farmResetTime && currentRunningMinutes < farmResetTime) {
            currentRunningDateObj.setDate(currentRunningDateObj.getDate() - 1);
        }
        const currentRunningDate = format(currentRunningDateObj, 'yyyy-MM-dd');
        const isCurrentDateInRange = currentRunningDate >= previousDayStartDate && currentRunningDate <= endDate;

        // Get pond-zone-feeder structure from Neo4j and feed data from PostgreSQL. syncRows
        // is the raw per-feeder-slot data from iot.feeder_readings_timewise_agg_sync for the
        // whole range; liveSlotRows is the same shape computed live for just
        // currentRunningDate, used to fill in slots the sync hasn't caught up on yet.
        const [pondStructureResult, syncRows, aquabotResults, pondAdjustedFeedRows, hopperStatusRows, liveSlotRows, hourlyRows] = await Promise.all([
            getPondWithZonesAndFeedersFromDB(farmId),
            getModewiseFeedByZonesAndPondsSyncByDateRangeFromDB(farmId, previousDayStartDate, endDate),
            getAquaBotFeedDataFromDB(tz, previousDayStartDate, endDate, pondIds),
            getPondDailyFeedByPondIdsFromDB(pondIds, previousDayStartDate, endDate),
            getFeederHopperStatusDailyRangeFromDB(startDate, endDate, farmId),
            isCurrentDateInRange ? getDispensedFeedByFeederSlotFromDB(farmId, currentRunningDate) : Promise.resolve([]),
            useHourlyFeed ? getDailyFeederModeFeedFromHourlyDB(pondIds, farmTimezone, farmResetTime, previousDayStartDate, endDate) : Promise.resolve([])
        ]);

        // Merge: a slotId already present in syncRows is authoritative; a slotId only
        // seen in liveSlotRows means the sync hasn't caught up yet, so it's added in.
        // feedDataResult keeps the field names the grouping logic below expects.
        const syncSlotKeys = new Set(
            syncRows.filter(row => row.slotId != null).map(row => `${row.feederLocationId}_${row.date}_${row.slotId}`)
        );
        const combinedSlotRows = [
            ...syncRows,
            ...liveSlotRows.filter(row => !syncSlotKeys.has(`${row.feederLocationId}_${row.date}_${row.slotId}`))
        ];
        const feedDataResult = combinedSlotRows.map(row => ({
            pondId: row.pondId,
            pondName: row.pondName,
            date: row.date,
            mode: row.mode,
            feederLocationId: row.feederLocationId,
            dispensedFeed: useHourlyFeed && row.feederLocationId ? 0 : row.totalDispensed,
            targetDispensedFeed: row.maxTotalFeed
        }));
        hourlyRows.forEach(row => feedDataResult.push({
            pondId: row.pondId,
            pondName: pondMap[row.pondId] || '',
            date: row.date,
            mode: row.mode,
            feederLocationId: row.feederLocationId,
            dispensedFeed: row.totalDispensed,
            targetDispensedFeed: 0
        }));

        // isHopperEmpty per (feederLocationId, date) -- iot.feeder_hopper_status_daily
        // only has a row once a farm-day's last scheduled slot is resolved, so a
        // feeder/date with no row (not yet computed, or genuinely no schedule
        // that day) defaults to false rather than surfacing as null/unknown here.
        const hopperEmptyByFeederDate = {};
        hopperStatusRows.forEach(row => {
            hopperEmptyByFeederDate[`${row.feederLocationId}_${row.reportDate}`] = row.isHopperEmpty === true;
        });

        const adjustedFeedMap = pondAdjustedFeedRows.reduce((acc, row) => {
            acc[`${row.pondId}_${row.date}`] = { pondId: row.pondId, date: row.date, adjustedFeed: row.adjustedFeed != null ? parseFloat(parseFloat(row.adjustedFeed).toFixed(2)) : null };
            return acc;
        }, {});

        // Create a mapping of feederLocationId to zone information
        const feederToZoneMap = {};
        pondStructureResult.forEach(record => {
            const pond = record.get(0);
            pond.zones.forEach(zone => {
                zone.feederLocations.forEach(feeder => {
                    if (!feeder || !feeder.id) return;
                    feederToZoneMap[feeder.id] = {
                        pondId: pond.pondId,
                        pondName: pond.pondName,
                        zoneId: zone.zoneId,
                        zoneName: zone.zoneName,
                        locationName: feeder.name
                    };
                });
            });
        });

        // Group the feed data by pond, date, zone, and mode
        const groupedData = feedDataResult.reduce((acc, row) => {
            const feederLocationId = row.feederLocationId;
            const zoneInfo = feederToZoneMap[feederLocationId];

            // If feeder is not mapped to a zone, assign to 'unknown' zone
            const pondId = row.pondId;
            const zoneId = zoneInfo ? zoneInfo.zoneId : '';
            const zoneName = zoneInfo ? zoneInfo.zoneName : '';
            const locationName = zoneInfo ? zoneInfo.locationName : '';
            const date = row.date;

            // Create unique key for pond-date combination
            const pondDateKey = `${pondId}_${date}`;

            // Initialize pond-date if not exists
            if (!acc[pondDateKey]) {
                acc[pondDateKey] = {
                    pondId: row.pondId,
                    pondName: row.pondName,
                    date: date,
                    totalFeedDispensed: 0,
                    targetDispensedFeed: 0,
                    zones: {}
                };
            }

            // Initialize zone if not exists
            if (!acc[pondDateKey].zones[zoneId]) {
                acc[pondDateKey].zones[zoneId] = {
                    zoneId: zoneId,
                    zoneName: zoneName,
                    totalFeedDispensed: 0,
                    targetDispensedFeed: 0,
                    feedByModes: {},
                    feeders: {}
                };
            }

            // Initialize mode if not exists
            if (!acc[pondDateKey].zones[zoneId].feedByModes[row.mode]) {
                acc[pondDateKey].zones[zoneId].feedByModes[row.mode] = {
                    mode: row.mode,
                    dispensedFeed: 0,
                };
            }

            // Initialize feeder if not exists
            if (!acc[pondDateKey].zones[zoneId].feeders[feederLocationId]) {
                acc[pondDateKey].zones[zoneId].feeders[feederLocationId] = {
                    feederLocationId: feederLocationId,
                    locationName: locationName,
                    totalFeedDispensed: 0,
                    targetDispensedFeed: 0,
                    feedByModes: {}
                };
            }

            // Initialize feeder-mode if not exists
            if (!acc[pondDateKey].zones[zoneId].feeders[feederLocationId].feedByModes[row.mode]) {
                acc[pondDateKey].zones[zoneId].feeders[feederLocationId].feedByModes[row.mode] = {
                    mode: row.mode,
                    dispensedFeed: 0,
                };
            }

            const dispensedFeed = parseFloat(row.dispensedFeed) || 0;
            const targetDispensedFeed = parseFloat(row.targetDispensedFeed) || 0;

            // Add to pond-date totals
            acc[pondDateKey].totalFeedDispensed += dispensedFeed;
            acc[pondDateKey].targetDispensedFeed += targetDispensedFeed;

            // Add to zone totals
            acc[pondDateKey].zones[zoneId].totalFeedDispensed += dispensedFeed;
            acc[pondDateKey].zones[zoneId].targetDispensedFeed += targetDispensedFeed;

            // Add to zone-mode totals
            acc[pondDateKey].zones[zoneId].feedByModes[row.mode].dispensedFeed += dispensedFeed;

            // Add to feeder totals
            acc[pondDateKey].zones[zoneId].feeders[feederLocationId].totalFeedDispensed += dispensedFeed;
            acc[pondDateKey].zones[zoneId].feeders[feederLocationId].targetDispensedFeed += targetDispensedFeed;

            // Add to feeder-mode totals
            acc[pondDateKey].zones[zoneId].feeders[feederLocationId].feedByModes[row.mode].dispensedFeed += dispensedFeed;

            return acc;
        }, {});

        // Create a map for aquabot data by pond and date
        const aquabotDataMap = {};
        if (aquabotResults && aquabotResults.length > 0) {
            aquabotResults.forEach(aquabotRow => {
                const key = `${aquabotRow.pondId}_${aquabotRow.date}`;
                if (!aquabotDataMap[key]) {
                    aquabotDataMap[key] = {
                        dispensedFeed: 0,
                        totalFeed: 0
                    };
                }
                aquabotDataMap[key].dispensedFeed += parseFloat(aquabotRow.totalDispensedFeed) || 0;
                aquabotDataMap[key].totalFeed += parseFloat(aquabotRow.totalFeedByMode) || 0;
            });
        }

        // Add ponds that only exist in AquaBot data (no feeder data)
        Object.keys(aquabotDataMap).forEach(pondDateKey => {
            if (!groupedData[pondDateKey]) {
                // Split from the right to handle pond IDs that contain underscores
                // Date format is always YYYY-MM-DD (10 characters)
                const lastUnderscoreIndex = pondDateKey.lastIndexOf('_');
                const pondId = pondDateKey.substring(0, lastUnderscoreIndex);
                const date = pondDateKey.substring(lastUnderscoreIndex + 1);
                const pondName = pondMap[pondId] || '';

                groupedData[pondDateKey] = {
                    pondId: pondId,
                    pondName: pondName,
                    date: date,
                    totalFeedDispensed: 0,
                    targetDispensedFeed: 0,
                    zones: {}
                };
            }
        });

        // Add entries for pond+dates that have adjusted_feed but no mode-based or aquabot data
        Object.entries(adjustedFeedMap).forEach(([pondDateKey, entry]) => {
            if (!groupedData[pondDateKey] && entry.adjustedFeed != null) {
                groupedData[pondDateKey] = {
                    pondId: entry.pondId,
                    pondName: pondMap[entry.pondId] || '',
                    date: entry.date,
                    totalFeedDispensed: 0,
                    targetDispensedFeed: 0,
                    zones: {}
                };
            }
        });

        // Convert nested objects to arrays and format the response
        const response = Object.values(groupedData).map(pondDate => {
            const pondDateKey = `${pondDate.pondId}_${pondDate.date}`;
            const aquabotData = aquabotDataMap[pondDateKey] || null;

            // Calculate total feed dispensed including AquaBot data
            const aquabotDispensedFeed = aquabotData ? aquabotData.dispensedFeed : 0;
            const totalFeedDispensed = pondDate.totalFeedDispensed + aquabotDispensedFeed;

            return {
                pondId: pondDate.pondId,
                pondName: pondDate.pondName,
                date: pondDate.date,
                totalFeedDispensed: adjustedFeedMap[pondDateKey] !== undefined ? adjustedFeedMap[pondDateKey].adjustedFeed : parseFloat(totalFeedDispensed.toFixed(2)),
                targetDispensedFeed: parseFloat(pondDate.targetDispensedFeed.toFixed(2)),
                zones: Object.values(pondDate.zones).map(zone => ({
                    zoneId: zone.zoneId,
                    zoneName: zone.zoneName,
                    totalFeedDispensed: parseFloat(zone.totalFeedDispensed.toFixed(2)),
                    targetDispensedFeed: parseFloat(zone.targetDispensedFeed.toFixed(2)),
                    feedByModes: Object.values(zone.feedByModes).map(mode => ({
                        mode: mode.mode,
                        dispensedFeed: parseFloat(mode.dispensedFeed.toFixed(2))
                    })),
                    feeders: Object.values(zone.feeders).map(feeder => ({
                        feederLocationId: feeder.feederLocationId,
                        locationName: feeder.locationName,
                        totalFeedDispensed: parseFloat(feeder.totalFeedDispensed.toFixed(2)),
                        targetDispensedFeed: parseFloat(feeder.targetDispensedFeed.toFixed(2)),
                        isHopperEmpty: hopperEmptyByFeederDate[`${feeder.feederLocationId}_${pondDate.date}`] ?? false,
                        feedByModes: Object.values(feeder.feedByModes).map(mode => ({
                            mode: mode.mode,
                            dispensedFeed: parseFloat(mode.dispensedFeed.toFixed(2))
                        }))
                    }))
                })),
                aquabot: aquabotData ? {
                    dispensedFeed: parseFloat(aquabotData.dispensedFeed.toFixed(2)),
                    totalFeed: parseFloat(aquabotData.totalFeed.toFixed(2))
                } : null
            };
        });

        // Compute feedChangePercentage at pond, zone, and feeder level by
        // comparing each date's totalFeedDispensed against the previous day's.
        const responseMap = {};
        response.forEach(entry => {
            responseMap[`${entry.pondId}_${entry.date}`] = entry;
        });

        response.forEach(entry => {
            const previousDate = addDaysToDateLabel(entry.date, -1);
            const previousEntry = responseMap[`${entry.pondId}_${previousDate}`];

            entry.feedChangePercentage = computeFeedChangePercentage(
                entry.totalFeedDispensed,
                previousEntry ? previousEntry.totalFeedDispensed : 0
            );

            entry.zones.forEach(zone => {
                const previousZone = previousEntry ? previousEntry.zones.find(z => z.zoneId === zone.zoneId) : undefined;
                zone.feedChangePercentage = computeFeedChangePercentage(
                    zone.totalFeedDispensed,
                    previousZone ? previousZone.totalFeedDispensed : 0
                );

                zone.feeders.forEach(feeder => {
                    const previousFeeder = previousZone ? previousZone.feeders.find(f => f.feederLocationId === feeder.feederLocationId) : undefined;
                    feeder.feedChangePercentage = computeFeedChangePercentage(
                        feeder.totalFeedDispensed,
                        previousFeeder ? previousFeeder.totalFeedDispensed : 0
                    );
                });
            });
        });

        // Drop the extra leading day that was only fetched for comparison
        const filteredResponse = response.filter(entry => entry.date >= startDate);

        // Sort by pond name and date
        filteredResponse.sort((a, b) => {
            if (a.pondName !== b.pondName) {
                return a.pondName.localeCompare(b.pondName);
            }
            return new Date(a.date) - new Date(b.date);
        });

        return res.status(200).json(filteredResponse);

    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching modewise feed by zones and ponds'
        });
    }
};

const getModewiseFeedByZonesAndPonds = buildGetModewiseFeedByZonesAndPonds(false);
const getModewiseFeedByZonesAndPondsV2 = buildGetModewiseFeedByZonesAndPonds(true);

const getFeedersActivityLog = (async (request, response) => {
    try {
        let { pondId, startDate, endDate } = request.query;
        const { tz = "" } = request.headers;
        if (!pondId || !startDate || !endDate) {
            return response.status(400).send('Missing required fields,pondId,startDate and endDate');
        }
        let aeration = await getFeederActivityLogFromDB(tz, pondId, startDate, endDate);
        return response.status(200).send(aeration);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getSchduleModesByDate = (async (request, response) => {
    try {
        let { pondId, date } = request.query;
        if (!pondId || !date) {
            return response.status(400).send('Missing required fields,pondId and date');
        }
        let cumulativeFeedResponse = await getSchduleModesByDateFromDB(pondId, date);
        return response.status(200).send(cumulativeFeedResponse.map(item => item.mode));
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFeederMetrics = (async (request, response) => {
    try {
        let { farmId, date } = request.query;
        if (!farmId || !date) {
            return response.status(400).send('Missing required fields,farmId and date');
        }
        let [totalPonds, ctNotUploaded, ctFeedBackNotGiven, ctFeedRateNotGiven, ctFeedbackDeviation, feedDrop, yesterdayFeed] = await getFeedMetricsFromDB(farmId, date);
        let result = {
            totalPonds: totalPonds.rows[0].totalPonds,
            ctNotUploaded: ctNotUploaded.rows,
            ctFeedBackNotGiven: ctFeedBackNotGiven.rows,
            ctFeedRateNotGiven: ctFeedRateNotGiven.rows,
            ctFeedbackDeviation: [],
            feedDrop: feedDrop.rows,
            yesterdayFeed: yesterdayFeed.rows
        }
        return response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFeederMetricsV2 = (async (request, response) => {
    try {
        let { farmIds, date } = request.query;
        if (!farmIds || !date) {
            return response.status(400).send('Missing required fields,farmIds and date');
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(date)) {
            return response.status(400).send('Invalid date format, expected YYYY-MM-DD');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);
        if (farmIdList.length === 0) {
            return response.status(400).send('Missing required fields,farmIds and date');
        }

        const { farmMeta, ctNotUploaded, ctFeedBackNotGiven, ctFeedRateNotGiven, feedDrop, yesterdayFeed } = await getFeedMetricsForFarmsFromDB(farmIdList, date);

        const groupByFarm = (rows) => {
            const map = new Map();
            for (const row of rows) {
                if (!map.has(row.farmId)) map.set(row.farmId, []);
                map.get(row.farmId).push(row);
            }
            return map;
        };

        const ctNotUploadedByFarm = groupByFarm(ctNotUploaded.rows);
        const ctFeedBackNotGivenByFarm = groupByFarm(ctFeedBackNotGiven.rows);
        const ctFeedRateNotGivenByFarm = groupByFarm(ctFeedRateNotGiven.rows);
        const feedDropByFarm = groupByFarm(feedDrop.rows);
        const yesterdayFeedByFarm = groupByFarm(yesterdayFeed.rows);

        const data = farmIdList.map((farmId) => {
            const meta = farmMeta.get(farmId) || { farmName: null, totalPonds: 0 };
            return {
                farmId,
                farmName: meta.farmName || null,
                data: {
                    totalPonds: meta.totalPonds || 0,
                    ctNotUploaded: ctNotUploadedByFarm.get(farmId) || [],
                    ctFeedBackNotGiven: ctFeedBackNotGivenByFarm.get(farmId) || [],
                    ctFeedRateNotGiven: ctFeedRateNotGivenByFarm.get(farmId) || [],
                    ctFeedbackDeviation: [],
                    feedDrop: feedDropByFarm.get(farmId) || [],
                    yesterdayFeed: yesterdayFeedByFarm.get(farmId) || []
                }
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

const getChecktrayMetricsByFarm = (async (request, response) => {
    try {
        let { farmId, date } = request.query;
        if (!farmId || !date) {
            return response.status(400).send('Missing required fields,farmId and date');
        }
        let reponse = {
            totalPonds: 0,
            checktrayUploadPonds: [],
        }
        let tz = request.headers.tz || '';
        let result = await getChecktrayMetricsByFarmFromDB(tz, farmId, date);
        reponse.totalPonds = result[0].rows[0].totalPonds;
        reponse.checktrayUploadPonds = result[1].rows;
        return response.status(200).send(reponse);
    } catch (error) {
        console.log(error);
        response.status(400).send("Internal server error");
    }
});

const getTruckFeedData = async (req, res) => {
    try {
        const { farmId, startDate, endDate } = req.query;

        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'farmId, startDate and endDate are required'
            });
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be less than or equal to endDate'
            });
        }

        const result = await getTruckFeedDataFromDB(farmId, startDate, endDate);

        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while fetching truck feed data'
        });
    }
};

const upsertTruckFeedData = async (req, res) => {
    try {
        const truckFeedData = req.body;

        if (!Array.isArray(truckFeedData) || truckFeedData.length === 0) {
            return res.status(400).json({
                error: 'Invalid request body',
                message: 'Request body must be a non-empty array of truck feed data'
            });
        }

        // Validate required fields for each item
        for (let i = 0; i < truckFeedData.length; i++) {
            const data = truckFeedData[i];
            if (!data.farmId || !data.pondId || !data.dispensedFeed || !data.date) {
                return res.status(400).json({
                    error: 'Missing required fields',
                    message: `Item at index ${i} is missing required fields: farmId, pondId, dispensedFeed, date`
                });
            }

            // Validate date format
            const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
            if (!dateRegex.test(data.date)) {
                return res.status(400).json({
                    error: 'Invalid date format',
                    message: `Item at index ${i} has invalid date format. Date should be in YYYY-MM-DD format`
                });
            }

            // Validate dispensedFeed is a number
            if (typeof data.dispensedFeed !== 'number' || data.dispensedFeed < 0) {
                return res.status(400).json({
                    error: 'Invalid dispensedFeed value',
                    message: `Item at index ${i} has invalid dispensedFeed. It must be a non-negative number`
                });
            }
        }

        const result = await Promise.all([upsertTruckFeedDataToDB(truckFeedData), upsertTruckFeedToTimewiseAggSyncForArray(truckFeedData)]);

        return res.status(200).json({
            message: 'Truck feed data upserted successfully',
            success: true
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'An error occurred while upserting truck feed data'
        });
    }
};


const getModewiseFeedByZones = async (req, res) => {
    try {
        const { farmId, startDate, endDate } = req.query;

        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'farmId, startDate, and endDate are required'
            });
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be <= endDate'
            });
        }

        const [pondStructureResult, feedDataResult] = await Promise.all([
            getPondWithZonesAndFeedersFromDBByZone(farmId),
            getModewiseFeedByZonesAndPondsFromDB(farmId, startDate, endDate)
        ]);

        /* -------------------------------
           Map feeder -> zone + primary
        -------------------------------- */
        const feederToZoneMap = {};
        pondStructureResult.forEach(record => {
            const pond = record.get(0);
            pond.zones.forEach(zone => {
                zone.feederLocations.forEach(feeder => {
                    feederToZoneMap[feeder.id] = {
                        pondId: pond.pondId,
                        pondName: pond.pondName,
                        zoneId: zone.zoneId,
                        zoneName: zone.zoneName,
                        isPrimary: feeder.isPrimary
                    };
                });
            });
        });

        /* -------------------------------
           Group by pond + date + zone
        -------------------------------- */
        const grouped = {};

        feedDataResult.forEach(row => {
            const zoneInfo = feederToZoneMap[row.feederLocationId];
            if (!zoneInfo) return;

            const key = `${row.pondId}_${row.date}_${zoneInfo.zoneId}`;

            if (!grouped[key]) {
                grouped[key] = {
                    pondId: row.pondId,
                    pondName: row.pondName,
                    date: row.date,
                    zoneId: zoneInfo.zoneId,
                    zoneName: zoneInfo.zoneName,
                    feeders: []
                };
            }

            grouped[key].feeders.push({
                feederLocationId: row.feederLocationId,
                isPrimary: zoneInfo.isPrimary,
                mode: row.mode,
                modeStartTime: row.modeStartTime,
                modeEndTime: row.modeEndTime,
                dispensedFeed: parseFloat(row.dispensedFeed) || 0
            });
        });

        /* -------------------------------
           Build response using
           PRIMARY feeder timelines
        -------------------------------- */
        const pondDateMap = {};

        Object.values(grouped).forEach(group => {
            const primaryRows = group.feeders
                .filter(f => f.isPrimary)
                .sort(
                    (a, b) =>
                        new Date(a.modeStartTime) -
                        new Date(b.modeStartTime)
                );

            const feedByModes = [];

            primaryRows.forEach(primary => {
                let totalFeed = 0;

                group.feeders.forEach(f => {
                    if (
                        f.mode === primary.mode &&
                        isTimeOverlapping(primary, f)
                    ) {
                        totalFeed += f.dispensedFeed;
                    }
                });

                feedByModes.push({
                    mode: primary.mode,
                    startTime: primary.modeStartTime,
                    endTime: primary.modeEndTime,
                    dispensedFeed: parseFloat(totalFeed.toFixed(2))
                });
            });

            const pondDateKey = `${group.pondId}_${group.date}`;

            if (!pondDateMap[pondDateKey]) {
                pondDateMap[pondDateKey] = {
                    pondId: group.pondId,
                    pondName: group.pondName,
                    date: group.date,
                    totalFeedDispensed: 0,
                    zones: []
                };
            }

            const zoneTotal = feedByModes.reduce(
                (s, m) => s + m.dispensedFeed,
                0
            );

            pondDateMap[pondDateKey].zones.push({
                zoneId: group.zoneId,
                zoneName: group.zoneName,
                totalFeedDispensed: parseFloat(zoneTotal.toFixed(2)),
                feedByModes
            });

            pondDateMap[pondDateKey].totalFeedDispensed += zoneTotal;
        });

        /* -------------------------------
           Final formatting + sorting
        -------------------------------- */
        const response = Object.values(pondDateMap).map(p => ({
            pondId: p.pondId,
            pondName: p.pondName,
            date: p.date,
            totalFeedDispensed: parseFloat(
                p.totalFeedDispensed.toFixed(2)
            ),
            zones: p.zones
        }));

        response.sort((a, b) => {
            if (a.pondName !== b.pondName) {
                return a.pondName.localeCompare(b.pondName);
            }
            return new Date(a.date) - new Date(b.date);
        });

        return res.status(200).json(response);

    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'Failed to fetch modewise feed by zones'
        });
    }
};

// The pond / date / zone response behind getModewiseFeedByZones/v2 and getModewiseFeedByZonesHourly,
// built from the zone structure and the getModewiseFeedByZonesAndPondsFromDBV2 rows. Shared with
// api/feeder-stats.js so both build it the same way.
//   ponds: [{ pondId, pondName, zones: [{ zoneId, zoneName, feederLocations: [{ id, isPrimary }] }] }]
export const buildModewiseFeedByZones = ({ ponds, feedRows, hourlyRows = [], useHourlyFeed = false }) => {
    /* -------------------------------
       Map feeder -> zone + primary
    -------------------------------- */
    const feederToZoneMap = {};
    ponds.forEach(pond => {
        pond.zones.forEach(zone => {
            zone.feederLocations.forEach(feeder => {
                feederToZoneMap[feeder.id] = {
                    pondId: pond.pondId,
                    pondName: pond.pondName,
                    zoneId: zone.zoneId,
                    zoneName: zone.zoneName,
                    isPrimary: feeder.isPrimary
                };
            });
        });
    });

    /* -------------------------------
       Group by pond + date + zone + slotId
    -------------------------------- */
    const grouped = {};

    feedRows.forEach(row => {
        const zoneInfo = feederToZoneMap[row.feederLocationId];
        if (!zoneInfo) return;

        const slotKey = row.slotId != null ? row.slotId : `noSlot_${row.mode}_${row.feederLocationId}`;
        const key = `${row.pondId}_${row.date}_${zoneInfo.zoneId}_${slotKey}`;

        if (!grouped[key]) {
            grouped[key] = {
                pondId: row.pondId,
                pondName: row.pondName,
                date: row.date,
                zoneId: zoneInfo.zoneId,
                zoneName: zoneInfo.zoneName,
                slotId: row.slotId,
                mode: row.mode,
                feeders: []
            };
        }

        grouped[key].feeders.push({
            feederLocationId: row.feederLocationId,
            isPrimary: zoneInfo.isPrimary,
            modeStartTime: row.modeStartTime,
            modeEndTime: row.modeEndTime,
            dispensedFeed: parseFloat(row.dispensedFeed) || 0,
            targetDispensedFeed: parseFloat(row.targetDispensedFeed) || 0
        });
    });

    /* -------------------------------
       Build response using
       PRIMARY feeder start/end times
    -------------------------------- */
    const pondDateMap = {};

    const getPondDateEntry = (pondId, pondName, date) => {
        const pondDateKey = `${pondId}_${date}`;
        if (!pondDateMap[pondDateKey]) {
            pondDateMap[pondDateKey] = {
                pondId,
                pondName,
                date,
                totalFeedDispensed: 0,
                totalTargetDispensedFeed: 0,
                zones: {}
            };
        }
        return pondDateMap[pondDateKey];
    };

    const getZoneEntry = (pondDateEntry, zoneId, zoneName) => {
        const zoneKey = `${pondDateEntry.pondId}_${pondDateEntry.date}_${zoneId}`;
        if (!pondDateEntry.zones[zoneKey]) {
            pondDateEntry.zones[zoneKey] = {
                zoneId,
                zoneName,
                totalFeedDispensed: 0,
                totalTargetDispensedFeed: 0,
                feedByModes: []
            };
        }
        return pondDateEntry.zones[zoneKey];
    };

    Object.values(grouped).forEach(group => {
        const primaryFeeder = group.feeders.find(f => f.isPrimary);

        const totalFeed = group.feeders.reduce((sum, f) => sum + f.dispensedFeed, 0);
        const totalTargetFeed = group.feeders.reduce((sum, f) => sum + f.targetDispensedFeed, 0);

        const startTime = primaryFeeder ? primaryFeeder.modeStartTime : group.feeders[0]?.modeStartTime;
        const endTime = primaryFeeder ? primaryFeeder.modeEndTime : group.feeders[0]?.modeEndTime;

        const pondDateEntry = getPondDateEntry(group.pondId, group.pondName, group.date);
        const zoneEntry = getZoneEntry(pondDateEntry, group.zoneId, group.zoneName);

        const roundedFeed = parseFloat(totalFeed.toFixed(2));
        const roundedTargetFeed = parseFloat(totalTargetFeed.toFixed(2));

        zoneEntry.feedByModes.push({
            mode: group.mode,
            slotId: group.slotId,
            startTime,
            endTime,
            dispensedFeed: roundedFeed,
            targetDispensedFeed: roundedTargetFeed
        });

        if (!useHourlyFeed) {
            zoneEntry.totalFeedDispensed += roundedFeed;
            pondDateEntry.totalFeedDispensed += roundedFeed;
        }
        zoneEntry.totalTargetDispensedFeed += roundedTargetFeed;
        pondDateEntry.totalTargetDispensedFeed += roundedTargetFeed;
    });

    hourlyRows.forEach(row => {
        const zoneInfo = feederToZoneMap[row.feederLocationId];
        if (!zoneInfo) return;

        const dispensedFeed = parseFloat(row.totalDispensed) || 0;
        const pondDateEntry = getPondDateEntry(zoneInfo.pondId, zoneInfo.pondName, row.date);
        getZoneEntry(pondDateEntry, zoneInfo.zoneId, zoneInfo.zoneName).totalFeedDispensed += dispensedFeed;
        pondDateEntry.totalFeedDispensed += dispensedFeed;
    });

    /* -------------------------------
       Final formatting + sorting
    -------------------------------- */
    const response = Object.values(pondDateMap).map(p => ({
        pondId: p.pondId,
        pondName: p.pondName,
        date: p.date,
        totalFeedDispensed: parseFloat(p.totalFeedDispensed.toFixed(2)),
        totalTargetDispensedFeed: parseFloat(p.totalTargetDispensedFeed.toFixed(2)),
        zones: Object.values(p.zones).map(z => ({
            ...z,
            totalFeedDispensed: parseFloat(z.totalFeedDispensed.toFixed(2)),
            totalTargetDispensedFeed: parseFloat(z.totalTargetDispensedFeed.toFixed(2)),
            feedByModes: z.feedByModes.sort(
                (a, b) => new Date(a.startTime) - new Date(b.startTime)
            )
        }))
    }));

    response.sort((a, b) => {
        if (a.pondName !== b.pondName) {
            return a.pondName.localeCompare(b.pondName);
        }
        return new Date(a.date) - new Date(b.date);
    });

    return response;
};

// useHourlyFeed (the /v2/getModewiseFeedByZonesHourly route): zone and pond totalFeedDispensed come
// from iot.feeder_hourly_mode_feed, grouped into reset-to-reset farm days. feedByModes and the
// targets still come from getModewiseFeedByZonesAndPondsFromDBV2, so a zone's feedByModes
// needn't add up to its total.
const buildGetModewiseFeedByZonesV2 = (useHourlyFeed) => async (req, res) => {
    try {
        const { farmId, startDate, endDate } = req.query;

        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({
                error: 'Missing required parameters',
                message: 'farmId, startDate, and endDate are required'
            });
        }

        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
            return res.status(400).json({
                error: 'Invalid date format',
                message: 'Dates should be in YYYY-MM-DD format'
            });
        }

        if (new Date(startDate) > new Date(endDate)) {
            return res.status(400).json({
                error: 'Invalid date range',
                message: 'startDate should be <= endDate'
            });
        }

        const [pondStructureResult, feedDataResult] = await Promise.all([
            getPondWithZonesAndFeedersFromDBByZone(farmId),
            getModewiseFeedByZonesAndPondsFromDBV2(farmId, startDate, endDate)
        ]);

        let hourlyRows = [];
        if (useHourlyFeed) {
            const { timezone: farmTimezone, resetTime: farmResetTime } = await getFarmTimezoneAndResetTimeFromDB(farmId, '');
            hourlyRows = await getDailyFeederModeFeedFromHourlyDB(
                pondStructureResult.map(record => record.get(0).pondId),
                farmTimezone, farmResetTime, startDate, endDate
            );
        }

        const response = buildModewiseFeedByZones({
            ponds: pondStructureResult.map(record => record.get(0)),
            feedRows: feedDataResult,
            hourlyRows,
            useHourlyFeed,
        });

        return res.status(200).json(response);

    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'Failed to fetch modewise feed by zones'
        });
    }
};

const getModewiseFeedByZonesV2 = buildGetModewiseFeedByZonesV2(false);
const getModewiseFeedByZonesHourly = buildGetModewiseFeedByZonesV2(true);

const getDispensedFeedGroupedAPI = async (request, response) => {
    try {
        const { start, end } = request.query;
        if (!start || !end) {
            return response.status(400).json({ error: 'Missing required query parameters: start, end' });
        }
        const result = await getDispensedFeedGrouped(request.farmId, start, end);
        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ error: 'Internal server error' });
    }
};

const createFeederLocation = async (request, response) => {
    try {
        const { pondId, zoneId = '', deviceName, deviceId, location = '' } = request.body;
        if (!pondId || !deviceName || !deviceId) {
            return response.status(400).send({ message: 'Missing required fields: pondId, deviceName, deviceId' });
        }
        const locationId = nanoid();
        const feederId = nanoid();
        const result = await createFeederLocationAndFeederToDB(pondId, zoneId, deviceName, deviceId, location, locationId, feederId);
        if (!result) {
            return response.status(404).send({ message: 'Pond or Zone not found' });
        }
        return response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const updateFeedersLocation = async (request, response) => {
    try {
        const { feeders } = request.body;
        if (!Array.isArray(feeders) || feeders.length === 0) {
            return response.status(400).send({ message: 'feeders must be a non-empty array of {locationId, location}' });
        }
        for (const f of feeders) {
            if (!f.locationId || f.location === undefined || f.location === null) {
                return response.status(400).send({ message: 'Each feeder entry must have locationId and location' });
            }
        }
        const result = await updateFeederLocationsByIdsToDB(feeders);
        return response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

feederApiRouter.get('/getModewiseFeedByZones', getModewiseFeedByZones);
feederApiRouter.get('/getFeedDispensedByPond', getFeedDispensedByPond);
feederApiRouter.post('/createFeederReadings', createFeederReadings);
feederApiRouter.post('/createFeederReadings/v2', createFeederReadingsV2);
feederApiRouter.post('/createFeederSpecialFrames', createFeederSpecialFrames);
feederApiRouter.get('/getFeederHourDispenseFrames', getFeederHourDispenseFrames);
feederApiRouter.get('/getFeederSlotDispenseFrames', getFeederSlotDispenseFrames);
feederApiRouter.get('/getFeederOnOffFrames', getFeederOnOffFrames);
feederApiRouter.get('/getFarmFeedersDispensedFeed', getFarmFeedersDispensedFeed);
feederApiRouter.get('/getconfiguration', getconfiguration);
feederApiRouter.get('/getconfiguration/v2', getconfigurationV2);
feederApiRouter.get('/getroutines', getroutines);
feederApiRouter.post('/operateFeeders', authenticateUser, logUserActivity, operateFeeders);
feederApiRouter.post('/callRpcOnFeedersByHierarchy', authenticateUser, logUserActivity, callRpcOnFeedersByHierarchy);
feederApiRouter.post('/updateFeedDetailsToHydrophone', authenticateUser, logUserActivity, updateFeedDetailsToHydrophone);
feederApiRouter.post('/createMdashFeederReadings', authenticateUser, logUserActivity, createMdashFeederReadings);
feederApiRouter.get('/getFeedDispenseRate', getFeedDispenseRate);
feederApiRouter.post('/updateFeeder', authenticateUser, logUserActivity, updateFeeder);
feederApiRouter.post('/updateFeedersLocation', authenticateUser, logUserActivity, updateFeedersLocation);
feederApiRouter.post('/createFeederLocation', authenticateUser, logUserActivity, createFeederLocation);
feederApiRouter.post('/createFeederReadingsAgg', authenticateUser, logUserActivity, createFeederReadingsAgg);
feederApiRouter.post('/createAdjustedFeed', authenticateUser, logUserActivity, createAdjustedFeed);
feederApiRouter.get('/getFeederReadingsAgg', getFeederReadingsAgg);
feederApiRouter.post('/updateFeederReadingsAgg', authenticateUser, logUserActivity, updateFeederReadingsAgg);

feederApiRouter.get('/getFeederModeDetails', getFeederModeDetails);
feederApiRouter.get('/getFeederZoneDetails', getFeederZoneDetails);

feederApiRouter.get('/getFeederLatestReadings', getFeederLatestReadings);
feederApiRouter.post('/updateFeederMode', authenticateUser, logUserActivity, updateFeederMode);
feederApiRouter.post('/updateAdjustedFeed', authenticateUser, logUserActivity, updateAdjustedFeed);

feederApiRouter.post('/createHopperFeed', authenticateUser, logUserActivity, createHopperFeed);
feederApiRouter.get('/getHopperFeed', getHopperFeed);
feederApiRouter.get('/getDailyTotalFeed', getDailyTotalFeed);
feederApiRouter.get('/getTotalFeed', getTotalFeed);
feederApiRouter.get('/getTotalCumulativeFeed', getTotalCumulativeFeed);
feederApiRouter.get('/getFeederModeWiseAggregation', getFeederModeWiseAggregation);
feederApiRouter.get('/getTotalFeedDispensedByMode', getTotalFeedDispensedByMode);
feederApiRouter.get('/v2/getTotalFeedDispensedByMode', getTotalFeedDispensedByModeV2);
feederApiRouter.delete('/deleteFeederReadingsAgg', authenticateUser, logUserActivity, deleteFeederReadingsAgg);
feederApiRouter.post('/migrateManualModeData', authenticateUser, logUserActivity, migrateManualModeData);
feederApiRouter.get('/getManualFeedByFarmId', getManualFeedByFarmId);
feederApiRouter.post('/upsertManualFeed', authenticateUser, logUserActivity, upsertManualFeed);
feederApiRouter.get('/getModewiseFeedByZonesAndPonds', getModewiseFeedByZonesAndPonds);
feederApiRouter.get('/v2/getModewiseFeedByZonesAndPonds', getModewiseFeedByZonesAndPondsV2);
feederApiRouter.get('/getModewiseFeedByZones', getModewiseFeedByZones);
feederApiRouter.get('/getModewiseFeedByZones/v2', getModewiseFeedByZonesV2);
feederApiRouter.get('/v2/getModewiseFeedByZonesHourly', getModewiseFeedByZonesHourly);
feederApiRouter.get('/getFeedersActivityLog', getFeedersActivityLog);
feederApiRouter.get('/getSchduleModesByDate', getSchduleModesByDate);
feederApiRouter.get('/cacheLatestRecords', cacheFeederLatestReadings);
feederApiRouter.get('/getFeederMetrics', getFeederMetrics);
feederApiRouter.get('/V2/getFeederMetrics', getFeederMetricsV2);
feederApiRouter.get('/getChecktrayMetricsByFarm', getChecktrayMetricsByFarm);
feederApiRouter.get('/getTruckFeedData', getTruckFeedData);
feederApiRouter.post('/upsertTruckFeedData', authenticateUser, logUserActivity, upsertTruckFeedData);
feederSensorApiRouter.get('/getDispensedFeedGrouped', authenticateJWT, resolveFarmAccess, getDispensedFeedGroupedAPI);
