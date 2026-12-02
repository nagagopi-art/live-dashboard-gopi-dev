import express from 'express';
import fetch from 'node-fetch';
import { logger } from '../interfaces/logger.js';
import { getActiveFarmsStatsFromDB } from '../interfaces/db/user-farms.js';

const { Router } = express;
export const statsApiRouter = Router();

// Local-only endpoint — called by other servers to get this server's DB data
const getLocalActiveFarmsStats = async (_request, response) => {
    try {
        const stats = await getActiveFarmsStatsFromDB();
        return response.status(200).send({ message: 'success', data: stats });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ message: 'Internal server error' });
    }
};

const fetchRemoteActiveFarmsStats = async (serverUrl) => {
    try {
        const response = await fetch(`${serverUrl}/api/stats/localActiveFarmsStats`);
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const body = await response.json();
        return body.data ?? { farms: 0, ponds: 0, acres: 0 };
    } catch (error) {
        logger.error(`Failed to fetch stats from ${serverUrl}: ${error.message}`);
        return { farms: 0, ponds: 0, acres: 0 };
    }
};

const getActiveFarmsStats = async (_request, response) => {
    try {
        const remoteServers = (process.env.REMOTE_STATS_SERVERS ?? '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);

        const [localStats, ...remoteStats] = await Promise.all([
            getActiveFarmsStatsFromDB(),
            ...remoteServers.map(fetchRemoteActiveFarmsStats)
        ]);

        const merged = [localStats, ...remoteStats].reduce(
            (acc, s) => ({
                farms: acc.farms + s.farms,
                ponds: acc.ponds + s.ponds,
                acres: acc.acres + s.acres
            }),
            { farms: 0, ponds: 0, acres: 0 }
        );

        merged.farms = parseFloat(merged.farms.toFixed(2));
        merged.ponds = parseFloat(merged.ponds.toFixed(2));
        merged.acres = parseFloat(merged.acres.toFixed(2));

        return response.status(200).send({ message: 'success', data: merged });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ message: 'Internal server error' });
    }
};

statsApiRouter.get('/localActiveFarmsStats', getLocalActiveFarmsStats);
statsApiRouter.get('/getActiveFarmsStats', getActiveFarmsStats);
