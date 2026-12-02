import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { createRoutineTemplateWithControlsToDB, getRoutineTemplatesWithControlsFromDB, getRoutineTemplateWithControlsByIdFromDB, updateRoutineTemplateWithControlsToDB, checkConflictingRoutineTemplateFromDB, deleteRoutineTemplateFromDB, deleteRoutineTemplateDatesToDB } from '../../interfaces/db/live_feed/routine-template-v2.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { processSpecificRoutineTemplateV2 } from '../../workers/cron/process_dialy_routine_templates_v2.js';
import { formatInTimeZone } from 'date-fns-tz';

const { Router } = express;
export const routineTemplateV2ApiRouter = Router();

const getRoutineTemplates = async (request, response) => {
    try {
        const { farmId, tenantId, pondId, startDate, endDate } = request.query;
        const result = await getRoutineTemplatesWithControlsFromDB(farmId, tenantId, pondId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const getRoutineTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await getRoutineTemplateWithControlsByIdFromDB(id);
        if (!result) {
            return response.status(404).send('Routine template not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createRoutineTemplate = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, controls } = request.body;
        if (!tenantId || !farmId || !pondId || !modeId || !mode) {
            return response.status(400).send('tenantId, farmId, pondId, modeId, mode are required');
        }
        const conflict = await checkConflictingRoutineTemplateFromDB(pondId, zoneId, startDate, endDate);
        if (conflict) {
            const isPondLevel = !zoneId;
            const conflictLevel = !conflict.zone_id ? 'pond' : 'zone';
            let message;
            if (isPondLevel) {
                message = conflict.zone_id
                    ? `A routine already exists for zone "${conflict.zone_name}" of pond "${conflict.pond_name}" for the selected date range (${conflict.start_date} to ${conflict.end_date})`
                    : `A pond-level routine already exists for pond "${conflict.pond_name}" for the selected date range (${conflict.start_date} to ${conflict.end_date})`;
            } else {
                message = conflictLevel === 'pond'
                    ? `A pond-level routine already exists for pond "${conflict.pond_name}" for the selected date range (${conflict.start_date} to ${conflict.end_date})`
                    : `A routine already exists for zone "${conflict.zone_name}" of pond "${conflict.pond_name}" for the selected date range (${conflict.start_date} to ${conflict.end_date})`;
            }
            return response.status(409).send({ success: false, message });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;
        const result = await createRoutineTemplateWithControlsToDB(tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName, controls || null);
        response.status(201).send(result);

        setImmediate(async () => {
            try {
                const timezone = tz || 'UTC';
                const now = new Date();
                const currentDateStr = formatInTimeZone(now, timezone, 'yyyy-MM-dd');
                const timeStr = formatInTimeZone(now, timezone, 'HH:mm');
                const [hours, minutes] = timeStr.split(':').map(Number);
                const minutesOfDay = hours * 60 + minutes;
                const startDateStr = result.start_date;
                const endDateStr = result.end_date;
                if (currentDateStr >= startDateStr && currentDateStr <= endDateStr) {
                    await processSpecificRoutineTemplateV2(result.id, currentDateStr);
                } else if (currentDateStr < startDateStr && currentDateStr <= endDateStr && minutesOfDay >= 1430) {
                    await processSpecificRoutineTemplateV2(result.id, startDateStr);
                }
            } catch (error) {
                logger.error('Error in async processing after routine template creation: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateRoutineTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, controls } = request.body;
        if (!id || !tenantId || !farmId || !pondId || !modeId || !mode) {
            return response.status(400).send('id, tenantId, farmId, pondId, modeId, mode are required');
        }
        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;
        const result = await updateRoutineTemplateWithControlsToDB(id, tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName, controls || null);
        if (!result) {
            return response.status(404).send('Routine template not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteRoutineTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        const { dates } = request.body;

        if (!id) {
            return response.status(400).send({ success: false, message: 'id is required' });
        }

        if (!dates || !Array.isArray(dates) || dates.length === 0) {
            const result = await deleteRoutineTemplateFromDB(id);
            if (!result) {
                return response.status(404).send({ success: false, message: 'Routine template not found' });
            }
            return response.status(200).send({
                success: true,
                message: 'Routine template deleted successfully',
                deleted: true,
                routine: result
            });
        }

        const result = await deleteRoutineTemplateDatesToDB(id, dates);
        if (!result.success) {
            return response.status(result.message === 'Routine template not found' ? 404 : 400).send(result);
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: "Internal server error" });
    }
};

routineTemplateV2ApiRouter.get('/', getRoutineTemplates);
routineTemplateV2ApiRouter.get('/:id', getRoutineTemplate);
routineTemplateV2ApiRouter.post('/', authenticateUser, logUserActivity, createRoutineTemplate);
routineTemplateV2ApiRouter.put('/:id', authenticateUser, logUserActivity, updateRoutineTemplate);
routineTemplateV2ApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteRoutineTemplate);
