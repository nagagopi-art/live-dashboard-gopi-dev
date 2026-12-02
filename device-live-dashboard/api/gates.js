import express from 'express';
const { Router } = express;
import { getGatesDB, getOutletGateByPondDB, updateWaterExchangeSessionDB, getWaterExchangeSessionsDB } from '../interfaces/db/gates.js';
export const gatesApiRouter = Router();

const getGates = async (request, response) => {
    try {
        const gates = await getGatesDB();
        response.status(200).json(gates);
    } catch (error) {
        console.error('Error fetching gates:', error);
        response.status(500).send("Internal server error");
    }
};

const updateWaterExchangeSession = async (request, response) => {
    try {
        let { gateId: gate_id, gateType, areaId, areaName, areaType, farmId, epoch, status, waterLevel } = request.body;
        if (!gate_id && areaId) {
            const outletGate = await getOutletGateByPondDB(areaId);
            if (!outletGate) {
                return response.status(404).send('No outlet gate found for the given pond');
            }
            gate_id = outletGate.id;
            gateType = gateType || outletGate.gateType;
            areaName = areaName || outletGate.areaName;
            areaType = areaType || outletGate.areaType;
        }
        if (!gate_id || !epoch || !status) {
            return response.status(400).send('Missing required fields: gateId, epoch, status');
        }
        if (!['open', 'close'].includes(status)) {
            return response.status(400).send('Status must be "open" or "close"');
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        await updateWaterExchangeSessionDB(gate_id, gateType, areaId, areaName, areaType, farmId, epoch, status, waterLevel, epochDate);

        return response.status(200).send('Session updated successfully');
    } catch (error) {
        console.error('Error updating water exchange session:', error);
        response.status(500).send("Internal server error");
    }
};

const getWaterExchangeSessions = async (request, response) => {
    try {
        const { farmId, areaType, gateType, pondId, startDate, endDate } = request.query;
        const { tz = 'Asia/Kolkata' } = request.headers;

        const sessions = await getWaterExchangeSessionsDB(tz, farmId, areaType, gateType, pondId, startDate, endDate);

        return response.status(200).json(sessions);
    } catch (error) {
        console.error('Error fetching water exchange sessions:', error);
        response.status(500).send("Internal server error");
    }
};

gatesApiRouter.get('/getGates', getGates);
gatesApiRouter.post('/updateWaterExchangeSession', updateWaterExchangeSession);
gatesApiRouter.get('/getWaterExchangeSessions', getWaterExchangeSessions);
