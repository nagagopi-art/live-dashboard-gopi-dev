import express from 'express';
import { createHydrophoneFeedTemplateSlotsToDB, createHydrophoneFeedTemplateToDB, createHydrophoneFeedTemplateSlotsv2ToDB, updateHydrophoneTemplateSlotv2InDB, getHydrophoneModeSchedulesFromDB, createHydrophoneModeScheduleToDB, updateHydrophoneFeedTemplateInDB, deleteHydrophoneFeedTemplateInDB, updateHydrophoneTemplateSlotInDB, createHydrophoneScheduleToDB, getHydrophoneSchedulesForDayAndFeederFromDB, getHydrophoneSchedulesForPondFromDB, getHydrophoneTemplatesFromDB, getHydrophoneTemplatesV2FromDB, getHydrophoneTemplateSlotsv2FromDB, getHydrophoneTemplateSlotsFromDB, updateHydrophoneScheduleFeedTemplateSlotFeederInDB, updateHydrophoneScheduleFeedTemplateSlotPondInDB, getScheduleHydrophoneFeedsFromDB, updateScheduleHydrophoneFeedsInDB, getHydrophoneFeedDispensedReportFromDB, deleteHydrophoneScheduleToDB, createHydrophoneFeedTemplatev2ToDB } from '../interfaces/db/feeder-hydrophone-mode.js';
import { getFarmResetTimeFromZoneDB } from '../interfaces/db/feeder-sensor.js';
import { getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB } from '../interfaces/db/live_feed/routine-template-daily.js';
import { getLeafNodesFromDB, updateNodeToDB } from '../interfaces/db/bo.js';
import { driver } from '../interfaces/db/neo4j_context.js';
import { logger } from '../interfaces/logger.js';
import { readFile, writeFile } from 'node:fs/promises';
import { logGetConfigToNATS } from '../interfaces/nats/publisher.js';
import { format } from 'date-fns';
import { convertTZ, getDaysSinceEpoch, getDayStartEpochUTC, calculateEpochBasedOnResetTime } from '../utils.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { sendDeviceLogByZone, sendDeviceLogByLocation } from '../interfaces/device-log-consumer.js';
import { FEEDER_LOG_ACTION_TYPE, HYDROPHONE_LOG_ACTION_TYPE } from '../enum.js';
const hydrophoneFeederApiRouter = express.Router();

// API to create a new Hydrophone feed template
hydrophoneFeederApiRouter.post('/hydrophoneFeedTemplate', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { name, farmId, refreshTime = 8, increasePercentage = 20, feedType = '' } = req.body;

        if (!name || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: name, farmId'
            });
        }

        const result = await createHydrophoneFeedTemplateToDB(name, farmId, refreshTime, increasePercentage, feedType);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to create a new Hydrophone feed template
hydrophoneFeederApiRouter.post('/hydrophoneFeedTemplatev2', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const {
            name,
            farmId,
            increasePercentage = null,
            episodeDuration = null,
            breakDuration = null,
            initialCycleSpinDuration = null,
            initialCycleIntervalDuration = null,
            cycleThreshold = null,
            callingThreshold = null,
            minCycleInterval = null,
            minSpinTime = null,
            maxSpinTime = null,
            callingSpinDuration = null,
            callingInterval = null,
            controlAlgorithm = null
        } = req.body;

        if (!name || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: name, farmId'
            });
        }

        const data = {
            name,
            farm_id: farmId,
            increase_percentage: increasePercentage,
            episode_duration: episodeDuration,
            break_duration: breakDuration,
            initial_cycle_spin_duration: initialCycleSpinDuration,
            initial_cycle_interval_duration: initialCycleIntervalDuration,
            cycle_threshold: cycleThreshold,
            calling_threshold: callingThreshold,
            min_cycle_interval: minCycleInterval,
            min_spin_time: minSpinTime,
            max_spin_time: maxSpinTime,
            calling_spin_duration: callingSpinDuration,
            calling_interval: callingInterval,
            control_algorithm: controlAlgorithm
        };

        const result = await createHydrophoneFeedTemplatev2ToDB(data);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to update a Hydrophone feed template (dynamic fields)
hydrophoneFeederApiRouter.put('/hydrophoneFeedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        const { ...updates } = req.body;

        if (Object.keys(updates).length === 0) {
            return res.status(400).send({ error: 'Required at least one field to update' });
        }

        const result = await updateHydrophoneFeedTemplateInDB(templateId, updates);
        res.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to delete a Hydrophone feed template by id
hydrophoneFeederApiRouter.delete('/hydrophoneFeedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        if (!templateId) {
            return res.status(400).send({ error: 'Missing required field templateId' });
        }
        const result = await deleteHydrophoneFeedTemplateInDB(templateId);
        res.status(200).send({ success: true, result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get all Hydrophone templates by tenantId
hydrophoneFeederApiRouter.get('/hydrophoneFeedTemplateV2/:farmId', async (req, res) => {
    try {
        const { farmId } = req.params;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const result = await getHydrophoneTemplatesV2FromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});




// API to get all Hydrophone templates by tenantId
hydrophoneFeederApiRouter.get('/hydrophoneFeedTemplate/:farmId', async (req, res) => {
    try {
        const { farmId } = req.params;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const result = await getHydrophoneTemplatesFromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to create a new Hydrophone template slot
hydrophoneFeederApiRouter.post('/hydrophoneFeedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }
        for (const slot of body) {
            const { templateId = 0, startTime = 0, endTime = 0 } = slot;
            await createHydrophoneFeedTemplateSlotsToDB(templateId, startTime, endTime);
        }
        res.status(201).send({ success: true, message: 'Slots created successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to create a new Hydrophone template slot
hydrophoneFeederApiRouter.post('/hydrophoneFeedTemplateSlotsV2', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }
        for (const slot of body) {
            const { templateId = 0, startTime = 0, endTime = 0 } = slot;
            await createHydrophoneFeedTemplateSlotsv2ToDB(templateId, startTime, endTime);
        }
        res.status(201).send({ success: true, message: 'Slots created successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});



// API to get feed template slots by tenantId and templateId
hydrophoneFeederApiRouter.get('/hydrophoneFeedTemplateSlots/:templateId', async (req, res) => {
    try {
        const { templateId } = req.params;

        if (!templateId) {
            return res.status(400).send({ error: 'Missing required field templateId' });
        }

        const result = await getHydrophoneTemplateSlotsFromDB(templateId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to get feed template slots by tenantId and templateId
hydrophoneFeederApiRouter.get('/hydrophoneFeedTemplateSlotsV2/:templateId', async (req, res) => {
    try {
        const { templateId } = req.params;

        if (!templateId) {
            return res.status(400).send({ error: 'Missing required field templateId' });
        }

        const result = await getHydrophoneTemplateSlotsv2FromDB(templateId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.put('/hydrophoneFeedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }

        for (const slot of body) {
            if ('id' in slot && slot.id) {
                // Update existing record
                const { id, ...updates } = slot;
                await updateHydrophoneTemplateSlotInDB(id, updates);
            } else {
                // Insert new record
                const { templateId = 0, startTime = 0, endTime = 0 } = slot;
                await createHydrophoneFeedTemplateSlotsToDB(templateId, startTime, endTime);
            }
        }
        res.status(200).send({ success: true, message: 'Slots processed successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.put('/hydrophoneFeedTemplateSlotsV2', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }

        for (const slot of body) {
            if ('id' in slot && slot.id) {
                // Update existing record
                const { id, ...updates } = slot;
                await updateHydrophoneTemplateSlotv2InDB(id, updates);
            } else {
                // Insert new record
                const { templateId = 0, startTime = 0, endTime = 0 } = slot;
                await createHydrophoneFeedTemplateSlotsv2ToDB(templateId, startTime, endTime);
            }
        }
        res.status(200).send({ success: true, message: 'Slots processed successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create Hydrophone schedule
hydrophoneFeederApiRouter.post('/createHydrophoneFeedSchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const schedules = req.body;

        if (!Array.isArray(schedules) || schedules.length === 0) {
            return res.status(400).send({
                error: 'Request body must be a non-empty array'
            });
        }

        const results = [];
        for (const schedule of schedules) {
            const {
                date, tenantId, slots, pondId, zoneId, esf, feedInterval // fi is FeedInterval
            } = schedule;

            if (!date || !tenantId || !slots || !pondId || !zoneId) {
                return res.status(400).send({
                    error: 'Missing required fields in schedule'
                });
            }

            const result = await createHydrophoneScheduleToDB(schedule);
            results.push(result);

            // Update HydrophoneLocation feedingConfig
            try {
                // Query HydrophoneLocation directly using the exact query that works
                const session = driver.session();
                let locationId = null;
                let locationNode = null;

                try {
                    const query = `MATCH path=(p:Zone{id:"${zoneId}"})-[*]->(c:HydrophoneLocation{}) RETURN c`;
                    logger.info(`Querying HydrophoneLocation: ${query}`);
                    const result = await session.run(query, {});
                    logger.info(`Found ${result.records.length} HydrophoneLocation nodes for zoneId: ${zoneId}`);

                    if (result.records.length > 0) {
                        locationNode = result.records[0].get('c');
                        locationId = locationNode?.properties?.id;
                        logger.info(`HydrophoneLocation ID: ${locationId}`, locationNode?.properties);
                    }
                } finally {
                    await session.close();
                }

                if (locationId) {
                    // Get existing feedingConfig and merge with new values
                    const existingConfig = locationNode?.properties?.feedingConfig || {};
                    const parsedConfig = typeof existingConfig === 'string' ? JSON.parse(existingConfig) : existingConfig;
                    const updatedConfig = {
                        ...parsedConfig,
                        initial_cycle_spin_duration: esf / 50,
                        initial_cycle_interval_duration: feedInterval
                    };
                    logger.info(`Updating feedingConfig for HydrophoneLocation ${locationId}:`, updatedConfig);
                    await updateNodeToDB('HydrophoneLocation', locationId, {
                        feedingConfig: updatedConfig
                    });
                } else {
                    logger.warn(`No HydrophoneLocation found for zoneId: ${zoneId}`);
                }
            } catch (err) {
                logger.error('Failed to update HydrophoneLocation feedingConfig:', err.message, err.stack);
            }
        }

        res.status(201).send(results);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});



hydrophoneFeederApiRouter.post('/createHydrophoneModeSchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const schedules = req.body;
        if (!Array.isArray(schedules) || schedules.length === 0) {
            return res.status(400).send({ error: 'Body should be a non-empty array' });
        }

        const enrichedSchedules = [];
        const session = driver.session();

        try {
            // Pre-fetch farmIds for improved performance or do it one by one
            // Doing one by one for simplicity as volume is likely low
            for (const schedule of schedules) {
                const { date, tenantId, pondId, zoneId, mode, farmId, level } = schedule;

                if (!date || !tenantId || !pondId || !zoneId || !mode || !level) {
                    return res.status(400).send({ error: 'Missing required fields: date, tenantId, pondId, zoneId, mode, level' });
                }

                let finalFarmId = farmId;
                if (!finalFarmId) {
                    const query = `MATCH (f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: "${pondId}"}) RETURN f.id as farmId`;
                    const result = await session.run(query);
                    if (result.records.length > 0) {
                        finalFarmId = result.records[0].get('farmId');
                    } else {
                        // Fallback check or error
                        return res.status(400).send({ error: `Could not determine farmId for pondId: ${pondId}` });
                    }
                }
                enrichedSchedules.push({ ...schedule, farmId: finalFarmId });
            }
        } finally {
            await session.close();
        }

        const result = await createHydrophoneModeScheduleToDB(enrichedSchedules);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get Hydrophone Mode Schedules by farmId
hydrophoneFeederApiRouter.get('/getHydrophoneModeSchedules', async (req, res) => {
    try {
        const { farmId } = req.query;
        if (!farmId) {
            return res.status(400).send({ error: 'Missing required param: farmId' });
        }

        const result = await getHydrophoneModeSchedulesFromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// Sensor calling API
hydrophoneFeederApiRouter.get('/getHydrophoneFeederSchedules', async (req, res) => {
    try {
        const filePath = './.hydrophone-config.json';
        const data = await readFile(filePath, 'utf8');
        let config = JSON.parse(data || {});
        config.version = JSON.stringify(config || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder-hydrophone-mode", deviceId: "all", ...config });
        res.status(200).send(config);
        return

        const { feederId } = req.query;
        const { tz } = req.headers;

        if (!feederId) {
            return res.status(400).send({ error: 'Missing required fields  feederId' });
        }
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        const dateStr = format(date, "yyyy-MM-dd");
        const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromDB(dateStr, feederId);
        const schedules = schedulesAndSlots[0].rows;
        const slots = schedulesAndSlots[1].rows;
        if (schedules.length === 0) {
            return res.status(404).send({ error: 'No schedules found' });
        }

        const schedule = schedules[0];
        const response = {
            feedType: schedule.feedType,
            scheduleId: schedule.scheduleId,

            psid: schedule.psid,
            fsid: schedule.fsid,
            st: schedule.st,
            et: schedule.et,
            maxDayFeed: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            fr: schedule.fr,
            zoneId: schedule.zoneId,
            isSchAct: schedule.isActive,
            slots: slots
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder-hydrophone-mode", deviceId: feederId, ...response, tz, date: dateStr });
        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// Sensor calling API
hydrophoneFeederApiRouter.get('/getHydrophoneFeederSchedules/v2', async (req, res) => {
    try {
        const { zoneId, feederId, day, deviceType = "Feeder" } = req.query;
        const { tz } = req.headers;

        if (!zoneId) {
            return res.status(400).send({ error: 'Missing required fields zoneId' });
        }
        const farmResetTime = await getFarmResetTimeFromZoneDB(zoneId);
        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        if (currentMinutes < farmResetTime) {
            date.setDate(date.getDate() - 1);
        }

        const dateStr = day ? day : format(date, "yyyy-MM-dd");
        const daysSince = getDaysSinceEpoch(tz, farmResetTime);
        const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
        const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB(dateStr, zoneId, feederId);
        const schedules = schedulesAndSlots[0].rows;
        const slots = schedulesAndSlots[1].rows;
        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "HydrophoneFeederSchedules", deviceId: zoneId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }

        const schedule = schedules[0];
        const response = {
            feedType: schedule.feedType,
            scheduleId: schedule.scheduleId,
            psid: schedule.psid,
            fsid: schedule.fsid,
            st: schedule.st,
            et: schedule.et,
            maxDayFeed: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            fr: schedule.fr,
            feedStartTime: schedule.feedStartTime,
            feedStopTime: schedule.feedStopTime,
            zoneId: schedule.zoneId,
            isSchAct: schedule.isActive,
            episodeTime: schedule.episodeTime,
            breakTime: schedule.breakTime,
            daysSince,
            scheduleStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime + 1),
            scheduleEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime - 1),
            slots: slots.map(slot => ({
                fsid: slot.fsid,
                st: slot.st,
                et: slot.et,
                slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.st),
                slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.et),
                isSlotAct: slot.isSlotAct
            }))
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "HydrophoneFeederSchedules", deviceId: zoneId, ...response, tz, date: dateStr });
        res.status(200).send(response);

        setImmediate(async () => {
            try {
                await Promise.all([
                    deviceType === 'Feeder' && feederId
                        ? sendDeviceLogByLocation(feederId, 'Feeder', FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE, { ...response })
                        : deviceType === 'Feeder'
                            ? sendDeviceLogByZone(zoneId, 'Feeder', FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE, { ...response })
                            : Promise.resolve(),
                    deviceType !== 'Feeder'
                        ? sendDeviceLogByZone(zoneId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.GET_ROUTINE, { ...response })
                        : Promise.resolve(),
                ]);
            } catch (err) {
                console.log(`[getHydrophoneFeederSchedules/v2] Error sending device log for zone ${zoneId}: ${err.message}`);
            }
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.get('/v2/getHydrophoneFeederSchedules', async (req, res) => {
    try {

        const { zoneId } = req.query;
        const { tz } = req.headers;

        if (!zoneId) {
            return res.status(400).send({ error: 'Missing required fields  zoneId' });
        }
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        const dateStr = format(date, "yyyy-MM-dd");
        const daysSince = getDaysSinceEpoch(tz);
        const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromDB(dateStr, zoneId);
        const schedules = schedulesAndSlots[0].rows;
        const slots = schedulesAndSlots[1].rows;
        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "HydrophoneFeederSchedules", deviceId: zoneId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }

        const schedule = schedules[0];
        const response = {
            feedType: schedule.feedType,
            scheduleId: schedule.scheduleId,
            psid: schedule.psid,
            fsid: schedule.fsid,
            st: schedule.st,
            et: schedule.et,
            maxDayFeed: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            fr: schedule.fr,
            feedStartTime: schedule.feedStartTime,
            feedStopTime: schedule.feedStopTime,
            episodeTime: schedule.episodeTime,
            breakTime: schedule.breakTime,
            zoneId: schedule.zoneId,
            isSchAct: schedule.isActive,
            daysSince,
            slots: slots
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "HydrophoneFeederSchedules", deviceId: zoneId, ...response, tz, date: dateStr });
        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific pond
hydrophoneFeederApiRouter.get('/getHydrophonePondSchedules', async (req, res) => {
    try {
        let { pondId, farmId, date } = req.query;
        const { tz } = req.headers;
        // pondId  or farmId and date are required
        if ((!pondId && !farmId) || !date) {
            return res.status(400).send({ error: 'Missing required field pondId or farmId and date' });
        }

        date = tz ? convertTZ(new Date(date), tz) : new Date(date);
        const dateStr = format(date, "yyyy-MM-dd");
        const [pondSlots = [], feederSlots = []] = await getHydrophoneSchedulesForPondFromDB(pondId, farmId, dateStr);


        const response = {
            pondSlots: pondSlots.rows,
            feederSlots: feederSlots.rows
        };

        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.post('/updateHydrophoneFeedSchedules', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { hydrophoneFeeds = [], hydrophoneFeedSlots = [] } = req.body;

        let hydrophoneFeedsReponse = [], hydrophoneFeedSlotsReponse = [];
        if (Array.isArray(hydrophoneFeeds) && hydrophoneFeeds.length > 0) {
            hydrophoneFeedsReponse = await updateHydrophoneScheduleFeedTemplateSlotFeederInDB(hydrophoneFeeds);
        }
        if (Array.isArray(hydrophoneFeedSlots) && hydrophoneFeedSlots.length > 0) {
            hydrophoneFeedSlotsReponse = await updateHydrophoneScheduleFeedTemplateSlotPondInDB(hydrophoneFeedSlots);
        }

        return res.status(200).send({
            message: 'Schedules updated successfully',
            hydrophoneFeeds: hydrophoneFeedsReponse,
            hydrophoneFeedSlots: hydrophoneFeedSlotsReponse
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.get('/getScheduleHydrophoneFeeds', async (req, res) => {
    try {
        const { tenantId, date, farmId } = req.query;

        if (!tenantId || !date || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, date'
            });
        }

        const result = await getScheduleHydrophoneFeedsFromDB(tenantId, date, farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.post('/updateScheduleHydrophoneFeed', authenticateUser, logUserActivity, async (req, res) => {
    try {

        const { id, feedRate, feedInterval, esf } = req.body;

        if (!id || feedRate == null || feedInterval == null || esf == null) {
            return res.status(400).send({
                error: 'Missing required fields: id, feedRate, feedInterval, esf'
            });
        }

        const result = await updateScheduleHydrophoneFeedsInDB(id, feedRate, feedInterval, esf);

        if (!result) {
            return res.status(404).send({ error: 'Record not found' });
        }

        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

hydrophoneFeederApiRouter.get('/getHydrophoneFeedSummaryByFeeder', async (req, res) => {
    try {
        const { feederLocationId, startEpoch, endEpoch } = req.query;
        if (!feederLocationId || !startEpoch || !endEpoch) {
            return res.status(400).json({
                success: false,
                error: 'Missing required fields: feederLocationId, startEpoch, endEpoch'
            });
        }
        const db = await import('../interfaces/db/feeder-hydrophone-mode.js');
        const result = await db.getHydrophoneFeedSummaryByFeederFromDB(
            feederLocationId,
            parseInt(startEpoch, 10),
            parseInt(endEpoch, 10)
        );
        res.status(200).json({ success: true, ...result });
    } catch (error) {
        logger.error('Error in getHydrophoneFeedSummaryByFeederAndEpoch:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch feed summary',
            details: error.message
        });
    }
});

hydrophoneFeederApiRouter.get('/getHydrophoneFeedDispensedReport', async (req, res) => {
    try {
        const { tenantId, pondId, startDate, endDate } = req.query;

        if (!tenantId || !pondId || !startDate || !endDate) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, pondId, startDate, endDate'
            });
        }

        const result = await getHydrophoneFeedDispensedReportFromDB(tenantId, pondId, startDate, endDate);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


hydrophoneFeederApiRouter.delete('/deleteHydrophoneSchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { tenantId, scheduleId } = req.query;

        if (!tenantId || !scheduleId) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, scheduleId'
            });
        }

        const result = await deleteHydrophoneScheduleToDB(tenantId, scheduleId);
        res.status(200).send("Schedule deleted successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});
export default hydrophoneFeederApiRouter;