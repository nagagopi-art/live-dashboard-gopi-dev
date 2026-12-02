import { format } from 'date-fns';
import express from 'express';
import { createFeedTemplateSlotToDB, createFeedTemplateToDB, createFeedTypeToDB, createScheduleFeedPondToDB, createScheduleFeedTemplateSlotFeederToDB, deleteFeedTemplateInDB, deleteFeedTypeInDB, deleteScheduleToDB, getFeedTemplatesFromDB, getFeedTemplateSlotsFromDB, getFeedTypesFromDB, getScheduleFeedDispensedReportFromDB, getScheduleRoutineForDayAndFeederFromLiveFeedDB, getSchedulesForDayAndFeederFromDB, getSchedulesForPondOrFarmFromDB, updateFeedTemplateInDB, updateFeedTemplateSlotInDB, updateFeedTypeInDB, updateScheduleFeedTemplateSlotFeederInDB, updateScheduleFeedTemplateSlotPondInDB } from '../interfaces/db/feeder-scheduler-mode.js';
import { getFarmResetTimeFromDB } from '../interfaces/db/feeder-sensor.js';
import { logger } from '../interfaces/logger.js';
import { logGetConfigToNATS } from '../interfaces/nats/publisher.js';
import { convertTZ, getDaysSinceEpoch, getDayStartEpochUTC, calculateEpochBasedOnResetTime } from '../utils.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { sendDeviceLogByLocation } from '../interfaces/device-log-consumer.js';
import { FEEDER_LOG_ACTION_TYPE } from '../enum.js';

const router = express.Router();

const getDatesInRange = (startDate, endDate) => {
    const date = new Date(startDate);
    const dates = [];

    while (date <= new Date(endDate)) {
        dates.push(new Date(date));
        date.setDate(date.getDate() + 1);
    }

    return dates;
};

// API to create a new feed template
router.post('/feedTemplate', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { name, farmId } = req.body;

        if (!name || !farmId) {
            return res.status(400).send({ error: 'Missing required fields name and farmId' });
        }

        const result = await createFeedTemplateToDB(name, farmId);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


router.put('/feedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        const { ...updates } = req.body;

        if (Object.keys(updates).length === 0) {
            return res.status(400).send({ error: 'Required at least one field to update' });
        }

        const result = await updateFeedTemplateInDB(templateId, updates);
        res.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get all feed templates by farmId
router.get('/feedTemplate/:farmId', async (req, res) => {
    try {
        const { farmId } = req.params;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const result = await getFeedTemplatesFromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to delete a feed template by id
router.delete('/feedTemplate/:templateId', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { templateId } = req.params;
        const result = await deleteFeedTemplateInDB(templateId);
        res.status(200).send({ success: true, result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create a new feed type
router.post('/feedType', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { name, farmId, calibration } = req.body;

        if (!name || !farmId || !calibration) {
            return res.status(400).send({ error: 'Missing required fields name, farmId, and calibration' });
        }

        const result = await createFeedTypeToDB(name, farmId, calibration);
        res.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get all feed types by farmId
router.get('/feedType/:farmId', async (req, res) => {
    try {
        const { farmId } = req.params;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const result = await getFeedTypesFromDB(farmId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to delete a feedType by id
router.delete('/feedType/:id', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteFeedTypeInDB(id);
        res.status(200).send({ success: true, result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

router.put('/feedType/:id', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { id } = req.params;
        const { ...updates } = req.body;

        if (Object.keys(updates).length === 0) {
            return res.status(400).send({ error: 'Required at least one field to update' });
        }

        const result = await updateFeedTypeInDB(id, updates);
        res.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create a new feed template slot
router.post('/feedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }
        for (const slot of body) {
            const { templateId = 0, name = "", feedRatio = 0, startTime = 0, endTime = 0 } = slot;
            await createFeedTemplateSlotToDB(templateId, name, feedRatio, startTime, endTime);
        }
        res.status(201).send({ success: true, message: 'Slots created successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get feed template slots by  templateId
router.get('/feedTemplateSlots/:templateId', async (req, res) => {
    try {
        const { templateId } = req.params;

        if (!templateId) {
            return res.status(400).send({ error: 'Missing required field templateId' });
        }

        const result = await getFeedTemplateSlotsFromDB(templateId);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


// API to update feed template slots by id
router.put('/feedTemplateSlots', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const body = req.body;
        if (!Array.isArray(body)) {
            return res.status(400).send({ error: 'Body should be an array' });
        }

        for (const slot of body) {
            if ('id' in slot && slot.id) {
                // Update existing record
                const { id, ...updates } = slot;
                await updateFeedTemplateSlotInDB(id, updates);
            } else {
                // Insert new record
                const { templateId = 0, name = "", feedRatio = 0, startTime = 0, endTime = 0 } = slot;
                await createFeedTemplateSlotToDB(templateId, name, feedRatio, startTime, endTime);
            }
        }
        res.status(200).send({ success: true, message: 'Slots processed successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to create schedule feed pond and schedule feed template slot feeder
router.post('/createFeedSchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const schedules = req.body;

        if (!Array.isArray(schedules) || schedules.length === 0) {
            return res.status(400).send({ error: 'Missing required fields' });
        }

        const feedersData = [];

        // Loop through each schedule in the array
        for (const schedule of schedules) {
            const { date, esf, tenantId, pond, farmId } = schedule;

            if (!date || !esf || !tenantId || !pond || !farmId) {
                return res.status(400).send({ error: 'Missing required fields date, esf, tenantId, pond,farmId' });
            }

            // Loop through each slot in the pond
            for (const slot of pond.slots) {
                const scheduleFeedTemplateSlotPondId = await createScheduleFeedPondToDB(
                    tenantId, farmId || '', pond.pondId, pond.pondName, slot.pondTotalFeed, esf, date, slot.pondStartTime, slot.pondEndTime, slot.feeders, slot.zoneId || ''
                );

                for (const feederId of slot.feeders) {
                    feedersData.push({
                        feederId: feederId,
                        zoneId: slot.zoneId || '',
                        scheduleFeedPondId: scheduleFeedTemplateSlotPondId,
                        tenantId,
                        totalFeed: slot.feederTotalFeed,
                        esf,
                        feedInterval: slot.feederFeedInterval,
                        isActive: true,
                        startTime: slot.feederStartTime,
                        endTime: slot.feederEndTime,
                        date: date
                    });
                }
            }
        }

        await createScheduleFeedTemplateSlotFeederToDB(feedersData);
        res.status(201).send({ message: 'Schedule feed created successfully' });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific day and feeder ID
router.get('/getFeederSchedules', async (req, res) => {
    try {
        const { feederId } = req.query;
        const { tz } = req.headers;

        if (!feederId) {
            return res.status(400).send({ error: 'Missing required fields  feederId' });
        }
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        const dateStr = format(date, "yyyy-MM-dd");
        const daysSince = getDaysSinceEpoch(tz);
        const schedules = await getSchedulesForDayAndFeederFromDB(dateStr, feederId);

        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "feeder-scheduler-mode", deviceId: feederId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }


        const response = {
            feedType: schedules[0].feedType,
            scheduleId: schedules[0].scheduleId,
            isSchAct: schedules.filter(x => x.isSchAct).length > 0,
            daysSince,
            routine: schedules.map(schedule => ({
                psid: schedule.psid,
                fsid: schedule.fsid,
                st: schedule.st,
                et: schedule.et,
                tf: schedule.tf,
                esf: schedule.esf,
                fi: schedule.fi,
                isSlotAct: schedule.isSlotAct
            }))
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder-scheduler-mode", deviceId: feederId, ...response, tz, date: dateStr })
        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific day and feeder ID for schedule mode V2
router.get('/getFeederSchedules/v2', async (req, res) => {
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
        const schedules = await getScheduleRoutineForDayAndFeederFromLiveFeedDB(dateStr, feederId);
 
        if (schedules.length === 0) {
            await logGetConfigToNATS({ device: "feeder-scheduler-mode", deviceId: feederId, error: 'No schedules found', tz, date: dateStr });
            return res.status(200).send({ error: 'No schedules found' });
        }
        const response = {
            feedType: schedules[0].feedType,
            scheduleId: schedules[0].scheduleId,
            isSchAct: schedules.filter(x => x.isSchAct).length > 0,
            daysSince,
            scheduleStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime + 1),
            scheduleEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, farmResetTime - 1),
            routine: schedules.map(schedule => ({
                psid: schedule.psid,
                fsid: schedule.fsid,
                st: schedule.st,
                et: schedule.et,
                slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, schedule.st),
                slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, schedule.et),
                tf: schedule.tf,
                esf: schedule.esf,
                fi: schedule.fi,
                isSlotAct: schedule.isSlotAct
            }))
        };
        response.version = JSON.stringify(response || {}).hashCode();
        await logGetConfigToNATS({ device: "feeder-scheduler-mode", deviceId: feederId, ...response, tz, date: dateStr })
        res.status(200).send(response);

        setImmediate(async () => {
            try {
                await sendDeviceLogByLocation(feederId, 'Feeder', FEEDER_LOG_ACTION_TYPE.GET_SCHEDULE_ROUTINE, { ...response});
            } catch (err) {
                console.log(`[getFeederSchedules/v2] Error sending device log for ${feederId}: ${err.message}`);
            }
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

// API to get schedules for a specific pond
router.get('/getPondOrFarmSchedules', async (req, res) => {
    try {
        let { pondId, date, farmId } = req.query;
        const { tz } = req.headers;

        if (!(pondId || farmId) || !date) {
            return res.status(400).send({ error: 'Missing required field (pondId or farmId) ,date' });
        }

        date = tz ? convertTZ(new Date(date), tz) : new Date(date);
        let dateStr = format(date, "yyyy-MM-dd");
        const response = await getSchedulesForPondOrFarmFromDB(farmId, pondId, dateStr);
        // let response = []
        // for (const pondSlot of pondSlots.rows) {
        //     let feederSlotsOfApond = feederSlots.rows.filter(x => x.scheduleFeedTemplateSlotPondId === pondSlot.id)
        //     response.push({ ...pondSlot, feederSlots: feederSlotsOfApond });
        // }

        res.status(200).send(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});


router.post('/updateFeedSchedules', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { feeders = [], ponds = [] } = req.body;

        let updatedFeeders = [], updatedPonds = [];
        if (Array.isArray(feeders) && feeders.length > 0) {
            updatedFeeders = await updateScheduleFeedTemplateSlotFeederInDB(feeders);
        }
        if (Array.isArray(ponds) && ponds.length > 0) {
            updatedPonds = await updateScheduleFeedTemplateSlotPondInDB(ponds);
        }

        return res.status(200).send({
            message: 'Schedules updated successfully',
            feeders: updatedFeeders,
            ponds: updatedPonds
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).send('Internal server error');
    }
});


router.get('/getScheduleFeedDispensedReport', async (req, res) => {
    try {
        const { tenantId, pondId, startDate, endDate } = req.query;

        if (!tenantId || !pondId || !startDate || !endDate) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, pondId, startDate, endDate'
            });
        }

        const result = await getScheduleFeedDispensedReportFromDB(tenantId, pondId, startDate, endDate);
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});



router.delete('/deleteSchedule', authenticateUser, logUserActivity, async (req, res) => {
    try {
        const { tenantId, scheduleId } = req.query;

        if (!tenantId || !scheduleId) {
            return res.status(400).send({
                error: 'Missing required fields: tenantId, scheduleId'
            });
        }

        const result = await deleteScheduleToDB(tenantId, scheduleId);
        res.status(200).send("Schedule deleted successfully");
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
});

export default router;