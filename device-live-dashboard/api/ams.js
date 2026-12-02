import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getmotorHoursPlansFromDB, getMotorTasksFromDB, upsertMotorHoursPlanToDB, upsertMotorTaskToDB } from '../interfaces/db/ams.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const amsApiRouter = Router();

const upsertMotorTask = (async (request, response) => {
    try {
        let { id, tenantId = "", name = "" } = request.body;
        if (!tenantId || !name) {
            return response.status(400).send('tenantId,name cant be empty')
        }
        const result = await upsertMotorTaskToDB(id, tenantId, name);
        id = (result[0] || {}).id;
        response.status(200).send({ "message": "success", data: { id, ...request.body } });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getMotorTasks = (async (request, response) => {
    try {
        let { tenantId = "" } = request.query;
        if (!tenantId) {
            return response.status(400).send('tenantId cant be empty')
        }
        const result = await getMotorTasksFromDB(tenantId);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const upsertMotorHoursPlan = (async (request, response) => {
    try {
        let { id, tenantId = "", name = "", sequence = 0, hours = 0 } = request.body;
        if (!tenantId || !name || !sequence || !hours) {
            return response.status(400).send('tenantId,name,sequence,hours cant be empty')
        }
        const result = await upsertMotorHoursPlanToDB(id, tenantId, name, sequence, hours);
        id = (result[0] || {}).id;
        response.status(200).send({ "message": "success", data: { id, ...request.body } });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getmotorHoursPlans = (async (request, response) => {
    try {
        let { tenantId = "" } = request.query;
        if (!tenantId) {
            return response.status(400).send('tenantId cant be empty')
        }
        const result = await getmotorHoursPlansFromDB(tenantId);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

amsApiRouter.post('/upsertMotorTask', authenticateUser, logUserActivity, upsertMotorTask);
amsApiRouter.get('/getMotorTasks', getMotorTasks);
amsApiRouter.post('/upsertMotorHoursPlan', authenticateUser, logUserActivity, upsertMotorHoursPlan);
amsApiRouter.get('/getmotorHoursPlans', getmotorHoursPlans);