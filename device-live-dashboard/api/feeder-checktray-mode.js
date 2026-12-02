import express from 'express';
import { createCheckTrayFeedTemplateSlotsToDB, createCheckTrayFeedTemplateToDB, updateCheckTrayFeedTemplateInDB, deleteCheckTrayFeedTemplateInDB, updateCheckTrayTemplateSlotInDB, createChecktrayScheduleToDB, getChecktraySchedulesForDayAndFeederFromDB, getChecktraySchedulesForDayAndFeederFromLiveFeedDB, getChecktraySchedulesForPondFromDB, getChecktrayTemplatesFromDB, getChecktrayTemplateSlotsFromDB, updateChecktrayScheduleFeedTemplateSlotFeederInDB, updateChecktrayScheduleFeedTemplateSlotPondInDB, getScheduleChecktrayFeedsFromDB, getScheduleChecktrayFeedsFromLiveFeedDB, updateScheduleChecktrayFeedsInDB, updateScheduleChecktrayFeedsInLiveFeedDB, updateScheduleChecktrayFeedsBulkInLiveFeedDB, getCheckTrayFeedDispensedReportFromDB, deleteCheckTrayScheduleToDB, createChecktrayObservationToDB, getCheckTrayFeedObservationsFromDB } from '../interfaces/db/feeder-checktray-mode.js';
import { logger } from '../interfaces/logger.js';
import { getFarmResetTimeFromDB } from '../interfaces/db/feeder-sensor.js';
import { getFeederRoutineConfigTargetsByLocationIdsFromDB } from '../interfaces/db/device.js';
import { logGetConfigToNATS } from '../interfaces/nats/publisher.js';
import { format } from 'date-fns';
import { convertTZ, getDaysSinceEpoch, getDayStartEpochUTC, calculateEpochBasedOnResetTime } from '../utils.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { sendDeviceLogByLocation } from '../interfaces/device-log-consumer.js';
import { notifyUpdateConfig } from '../interfaces/rpc.js';
import { FEEDER_LOG_ACTION_TYPE } from '../enum.js';

const router = express.Router();

// API to create a new checktray feed template
router.post('/checkTrayFeedTemplate', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { name, farmId } = req.body;

        if (!name || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: name, farmId'
            });
        }

        const result = await createCheckTrayFeedTemplateToDB(name, farmId);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// Update checktray feed template (RESTful style)
router.put('/checkTrayFeedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        const { ...updates } = req.body;

        if (Object.keys(updates).length === 0) {
            return res.status(400).send({ error: 'Required at least one field to update' });
        }
        const result = await updateCheckTrayFeedTemplateInDB(templateId, updates);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get all checktray templates by farmId
router.get('/checktrayFeedTemplate/:farmId', async (req, res) => {
    try {
        const { farmId } = req.params;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const result = await getChecktrayTemplatesFromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to delete a feed template by id
router.delete('/checktrayFeedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        const result = await deleteCheckTrayFeedTemplateInDB(templateId);
        res.status(200).send({ success: true, result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create a new checktray template slot
router.post('/checktrayFeedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }
        for (const slot of body) {
            const { templateId = 0, startTime = 0, endTime = 0 } = slot;
            await createCheckTrayFeedTemplateSlotsToDB(templateId, startTime, endTime);
        }
        res.status(201).send({ success: true, message: 'Slots created successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get feed template slots by  templateId
router.get('/checktrayFeedTemplateSlots/:templateId', async (req, res) => {
    try {
        const { templateId } = req.params;

        if (!templateId) {
            return res.status(400).send({ error: 'Missing required field templateId' });
        }

        const result = await getChecktrayTemplateSlotsFromDB(templateId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.put('/checktrayFeedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }

        for (const slot of body) {
            if ('id' in slot && slot.id) {
                // Update existing record
                const { id, ...updates } = slot;
                await updateCheckTrayTemplateSlotInDB(id, updates);
            } else {
                // Insert new record
                const { templateId = 0, startTime = 0, endTime = 0 } = slot;
                await createCheckTrayFeedTemplateSlotsToDB(templateId, startTime, endTime);
            }
        }
        res.status(200).send({ success: true, message: 'Slots processed successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create checktray schedule
router.post('/createChecktrayFeedSchedule', authenticateUser, logUserActivity, async (req, res) => {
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
                date, tenantId, slots, pondId, feederId
            } = schedule;

            if (!date || !tenantId || !slots || !pondId || !feederId) {
                return res.status(400).send({
                    error: 'Missing required fields in schedule'
                });
            }

            const result = await createChecktrayScheduleToDB(schedule);
            results.push(result);
        }

        res.status(201).send(results);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific day and feeder ID
router.get('/getchecktrayFeederSchedules', async (req, res) => {
    try {
        const { feederId, day } = req.query;
        const { tz } = req.headers;

        if (!feederId) {
            return res.status(400).send({ error: 'Missing required fields  feederId' });
        }
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        const dateStr = day || format(date, "yyyy-MM-dd");
        const daysSince = getDaysSinceEpoch(tz);
        const schedulesAndSlots = await getChecktraySchedulesForDayAndFeederFromDB(dateStr, feederId);
        const schedules = schedulesAndSlots[0].rows;
        const slots = schedulesAndSlots[1].rows;
        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "ChecktrayFeederSchedules", deviceId: feederId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }

        const schedule = schedules[0];
        const response = {
            feedType: schedule.feedType || "",
            scheduleId: schedule.scheduleId,
            psid: schedule.psid,
            fsid: schedule.fsid,
            st: schedule.st,
            et: schedule.et,
            maxDayFeed: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            fr: schedule.fr,
            isSchAct: schedule.isActive,
            daysSince,
            slots: slots
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "ChecktrayFeederSchedules", deviceId: feederId, ...response, tz, date: dateStr });
        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to get schedules for a specific day and feeder ID
router.get('/getChecktrayFeederSchedules/v2', async (req, res) => {
    try {
        const { feederId, day } = req.query;
        const { tz } = req.headers;

        if (!feederId) {
            return res.status(400).send({ error: 'Missing required fields  feederId' });
        }
        const farmResetTime = await getFarmResetTimeFromDB(feederId);
        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        if (currentMinutes < farmResetTime) {
            date.setDate(date.getDate() - 1);
        }

        const dateStr = day ? day : format(date, "yyyy-MM-dd");
        const daysSince = getDaysSinceEpoch(tz, farmResetTime);
        const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
        const schedulesAndSlots = await getChecktraySchedulesForDayAndFeederFromLiveFeedDB(dateStr, feederId);
        const schedules = schedulesAndSlots[0].rows;
        const slots = schedulesAndSlots[1].rows;
        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "ChecktrayFeederSchedules", deviceId: feederId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }

        const schedule = schedules[0];
        const response = {
            feedType: "",
            scheduleId: schedule.scheduleId,
            maxDayFeed: schedule.tf,
            esf: schedule.esf,
            fi: schedule.fi,
            fr: schedule.fr,
            isSchAct: schedule.isActive,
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
        await logGetConfigToNATS({ device: "ChecktrayFeederSchedules", deviceId: feederId, ...response, tz, date: dateStr });
        res.status(200).send(response);

        setImmediate(async () => {
            try {
                await sendDeviceLogByLocation(feederId, 'Feeder', FEEDER_LOG_ACTION_TYPE.GET_CHECKTRAY_ROUTINE, { ...response});
            } catch (err) {
                console.log(`[getChecktrayFeederSchedules/v2] Error sending device log for ${feederId}: ${err.message}`);
            }
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific pond
router.get('/getChecktrayPondSchedules', async (req, res) => {
    try {
        let { pondId, siteId, date } = req.query;
        const { tz } = req.headers;
        // pondId  or siteId and date are required
        if (!pondId && !siteId || !date) {
            return res.status(400).send({ error: 'Missing required field pondId or siteId and date' });
        }

        date = tz ? convertTZ(new Date(date), tz) : new Date(date);
        let dateStr = format(date, "yyyy-MM-dd");

        const [pondSlots = [], feederSlots = []] = await getChecktraySchedulesForPondFromDB(pondId, siteId, dateStr);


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

router.post('/updateChecktrayFeedSchedules', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { feeders = [], feedersSlots = [] } = req.body;

        let feedersReponse = [], feedersSlots_reponse = [];
        if (Array.isArray(feeders) && feeders.length > 0) {
            feedersReponse = await updateChecktrayScheduleFeedTemplateSlotFeederInDB(feeders);
        }
        if (Array.isArray(feedersSlots) && feedersSlots.length > 0) {
            feedersSlots_reponse = await updateChecktrayScheduleFeedTemplateSlotPondInDB(feedersSlots);
        }

        return res.status(200).send({
            message: 'Schedules updated successfully',
            feeders: feedersReponse,
            ponds: feedersSlots_reponse
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
});

router.get('/getScheduleChecktrayFeeds', async (req, res) => {
    try {
        const { tenantId, date, farmId } = req.query;

        if (!tenantId || !date || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, date'
            });
        }

        const result = await getScheduleChecktrayFeedsFromDB(tenantId, date, farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.get('/getScheduleChecktrayFeeds/v2', async (req, res) => {
    try {
        const { date, farmId } = req.query;

        if (!date || !farmId) {
            return res.status(400).send({
                error: 'Missing required fields: date & farmId'
            });
        }

        const result = await getScheduleChecktrayFeedsFromLiveFeedDB(date, farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.post('/updateScheduleChecktrayFeed', authenticateUser, logUserActivity, async (req, res) => {
    try {

        const { id, feedRate, feedInterval, esf } = req.body;

        if (!id || feedRate == null || feedInterval == null || esf == null) {
            return res.status(400).send({
                error: 'Missing required fields: id, feedRate, feedInterval, esf'
            });
        }

        const result = await updateScheduleChecktrayFeedsInDB(id, feedRate, feedInterval, esf);

        if (!result) {
            return res.status(404).send({ error: 'Record not found' });
        }

        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.post('/updateScheduleChecktrayFeed/v2', authenticateUser, logUserActivity, async (req, res) => {
    try {

        const { id, feedRate, feedInterval, esf } = req.body;

        if (!id || feedRate == null || feedInterval == null || esf == null) {
            return res.status(400).send({
                error: 'Missing required fields: id, feedRate, feedInterval, esf'
            });
        }

        const result = await updateScheduleChecktrayFeedsInLiveFeedDB(id, feedRate, feedInterval, esf);

        if (!result) {
            return res.status(404).send({ error: 'Record not found' });
        }

        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.post('/updateScheduleChecktrayFeed/v2/bulk', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const updates = req.body;

        if (!Array.isArray(updates) || updates.length === 0) {
            return res.status(400).send({ error: 'Request body must be a non-empty array' });
        }
        for (const update of updates) {
            if (!update.id || update.feedRate == null || update.feedInterval == null || update.esf == null) {
                return res.status(400).send({
                    error: 'Each entry must have: id, feedRate, feedInterval, esf'
                });
            }
        }

        const results = await updateScheduleChecktrayFeedsBulkInLiveFeedDB(updates);

        res.status(200).send(results);

        setImmediate(async () => {
            try {
                const feederLocationIds = [...new Set(results.map(r => r.feederId).filter(Boolean))];
                if (feederLocationIds.length === 0) return;

                const targets = await getFeederRoutineConfigTargetsByLocationIdsFromDB(feederLocationIds);
                const deviceIds = targets.map(t => t.deviceId).filter(Boolean);
                if (deviceIds.length > 0) {
                    await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                }
            } catch (error) {
                logger.error('Error in async notification after bulk checktray feed update: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.get('/getCheckTrayFeedDispensedReport', async (req, res) => {
    try {
        const { tenantId, pondId, startDate, endDate } = req.query;

        if (!tenantId || !pondId || !startDate || !endDate) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, pondId, startDate, endDate'
            });
        }

        const result = await getCheckTrayFeedDispensedReportFromDB(tenantId, pondId, startDate, endDate);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.delete('/deleteCheckTraySchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { tenantId, scheduleId } = req.query;

        if (!tenantId || !scheduleId) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, scheduleId'
            });
        }

        const result = await deleteCheckTrayScheduleToDB(tenantId, scheduleId);
        res.status(200).send("Schedule deleted successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.post('/createChecktrayObservation', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const {
            tenantId, pondId, farmId, feederId, epochCT1, epochCT2, feedRateChanged, beforeFeedRate, afterFeedRate, feedRateChangedEpoch, leftOverFeed, remarks, rightDecisionTaken, type, isChecktrayReceived, ct1Url, ct2Url, aiObservation = "", isObservationDone = false, feedPercentage = 0
        } = req.body;

        if (
            !tenantId || !pondId || !farmId || !feederId || epochCT1 == null || epochCT2 == null || feedRateChanged == null || beforeFeedRate == null || afterFeedRate == null || feedRateChangedEpoch == null || leftOverFeed == null || remarks == null || rightDecisionTaken == null || isChecktrayReceived == null
        ) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, pondId, farmId, feederId, epochCT1, epochCT2, feedRateChanged, beforeFeedRate, afterFeedRate, feedRateChangedEpoch, leftOverFeed, remarks, rightDecisionTaken, isChecktrayReceived'
            });
        }

        const result = await createChecktrayObservationToDB(
            tenantId, pondId, farmId, feederId, epochCT1, epochCT2, feedRateChanged, beforeFeedRate, afterFeedRate, feedRateChangedEpoch, leftOverFeed, remarks, rightDecisionTaken, type, isChecktrayReceived, ct1Url, ct2Url, aiObservation, isObservationDone, feedPercentage
        );
        res.status(200).send("Observation created successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.get('/getCheckTrayFeedObservations', async (req, res) => {
    try {
        const { tenantId, farmId, startDate, endDate } = req.query;
        const { tz } = req.headers;

        if (!tenantId || !farmId || !startDate || !endDate) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, farmId, startDate, endDate'
            });
        }

        const result = await getCheckTrayFeedObservationsFromDB(tz, tenantId, farmId, startDate, endDate);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});
export default router;