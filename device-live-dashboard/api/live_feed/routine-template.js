import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { createRoutineTemplateToDB, getRoutineTemplatesFromDB, getRoutineTemplateByIdFromDB, updateRoutineTemplateToDB, deleteRoutineTemplateFromDB, deleteRoutineTemplateDatesToDB, checkConflictingRoutineTemplateFromDB } from '../../interfaces/db/live_feed/routine-template.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { processSpecificRoutineTemplate } from '../../workers/cron/process_dialy_routine_templates.js';
import { formatInTimeZone } from 'date-fns-tz';
const { Router } = express;
export const routineTemplateApiRouter = Router();

const getRoutineTemplates = async (request, response) => {
    try {
        const { farmId, tenantId, pondId, startDate, endDate } = request.query;
        const result = await getRoutineTemplatesFromDB(farmId, tenantId, pondId, startDate, endDate);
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
        const result = await getRoutineTemplateByIdFromDB(id);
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
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate } = request.body;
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
        const result = await createRoutineTemplateToDB(tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName);
        response.status(201).send(result);

        // Asynchronously process the new routine if the current date is within its range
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
                    await processSpecificRoutineTemplate(result.id, currentDateStr);
                } else if (currentDateStr < startDateStr && currentDateStr <= endDateStr && minutesOfDay >= 1430) {
                    await processSpecificRoutineTemplate(result.id, startDateStr);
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
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate } = request.body;
        if (!id || !tenantId || !farmId || !pondId || !modeId || !mode) {
            return response.status(400).send('id, tenantId, farmId, pondId, modeId, mode are required');
        }
        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;
        const result = await updateRoutineTemplateToDB(id, tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName);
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

routineTemplateApiRouter.get('/', getRoutineTemplates);
routineTemplateApiRouter.get('/:id', getRoutineTemplate);
routineTemplateApiRouter.post('/', authenticateUser, logUserActivity, createRoutineTemplate);
routineTemplateApiRouter.put('/:id', authenticateUser, logUserActivity, updateRoutineTemplate);
routineTemplateApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteRoutineTemplate);
