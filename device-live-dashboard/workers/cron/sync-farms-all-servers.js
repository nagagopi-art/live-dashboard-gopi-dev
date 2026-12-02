// Cross-server farms sync — populates support.farms from every server's Neo4j, tagged by server_name. Runs on NEXTVUE only (see workers/cron.js).

import 'dotenv/config';
import fetch from 'node-fetch';
import { remoteStatsUrls } from '../../interfaces/db/stats-pools.js';
import { getFarmsFromNeo4j, upsertFarmFromSync } from '../../interfaces/db/support/farms.js';
import { pool } from '../../interfaces/db/db_context.js';
import { logger } from '../../interfaces/logger.js';

const REMOTE_TIMEOUT_MS = 70000;

const fetchRemoteFarms = async (baseUrl) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/support/farms/source`;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        const elapsedMs = Date.now() - startedAt;
        if (!r.ok) {
            logger.error(`Remote farms/source ${url} -> HTTP ${r.status} (${elapsedMs}ms)`);
            return [];
        }
        const body = await r.json();
        logger.info(`Remote farms/source ${url} -> OK (${elapsedMs}ms)`);
        return Array.isArray(body?.farms) ? body.farms : [];
    } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        if (timedOut) {
            logger.error(`Remote farms/source ${url} timed out after ${elapsedMs}ms (limit ${REMOTE_TIMEOUT_MS}ms)`);
        } else {
            logger.error(`Remote farms/source ${url} failed after ${elapsedMs}ms: ${err.message}`);
        }
        return [];
    } finally {
        clearTimeout(timer);
    }
};

export const syncFarmsAcrossServers = async () => {
    let allFarms;
    try {
        const localFarms = (await getFarmsFromNeo4j())
            .map(farm => ({ ...farm, server_name: process.env.SERVER_NAME }));
        const remoteFarmLists = await Promise.all(remoteStatsUrls.map(fetchRemoteFarms));
        allFarms = [localFarms, ...remoteFarmLists].flat().filter(farm => farm.farm_id);
    } catch (err) {
        logger.error(`syncFarmsAcrossServers: failed to gather farms: ${err.message}`);
        return;
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const farm of allFarms) {
            await upsertFarmFromSync(client, farm);
        }
        await client.query('COMMIT');
        logger.info(`syncFarmsAcrossServers: synced ${allFarms.length} farms from ${remoteStatsUrls.length + 1} servers into support.farms`);
    } catch (err) {
        await client.query('ROLLBACK');
        logger.error(`syncFarmsAcrossServers: upsert failed, rolled back: ${err.message}`);
    } finally {
        client.release();
    }
};
