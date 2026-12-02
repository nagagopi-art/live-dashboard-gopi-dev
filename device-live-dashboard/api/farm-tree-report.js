// GET /api/farm-tree-report/excel
//
// Combined Excel report of every farm across every server (this one +
// REMOTE_STATS_SERVERS): one sheet per farm, listing its ponds (with active/
// inactive status), each pond's zones, and each zone's feeders/feedmons with
// their names, ids, statuses and deviceIds.
//
// Follows the same local-source + remote-HTTP-fanout pattern as
// workers/cron/sync-farms-all-servers.js: each server exposes its own tree at
// /api/support/farms/full-tree-source, this endpoint calls that locally and
// over HTTP on every peer, and a dead/slow peer degrades to an empty farm list
// instead of failing the whole report.

import express from 'express';
import fetch from 'node-fetch';
import { remoteStatsUrls } from '../interfaces/db/stats-pools.js';
import { getFarmsFullTreeFromNeo4j } from '../interfaces/db/support/farms.js';
import { generateFarmTreeExcel } from '../interfaces/db/farm-tree-excel.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const farmTreeReportApiRouter = Router();

// The full-tree query walks every farm's pond/zone/device graph, so give
// remote peers more room than the plain farm-list sync (70s).
const REMOTE_TIMEOUT_MS = 150000;

const fetchRemoteFarmTree = async (baseUrl) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/support/farms/full-tree-source`;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        const elapsedMs = Date.now() - startedAt;
        if (!r.ok) {
            logger.error(`Remote farms/full-tree-source ${url} -> HTTP ${r.status} (${elapsedMs}ms)`);
            return { server_name: baseUrl, farms: [] };
        }
        const body = await r.json();
        logger.info(`Remote farms/full-tree-source ${url} -> OK (${elapsedMs}ms)`);
        return { server_name: body?.server_name || baseUrl, farms: Array.isArray(body?.farms) ? body.farms : [] };
    } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        if (timedOut) {
            logger.error(`Remote farms/full-tree-source ${url} timed out after ${elapsedMs}ms (limit ${REMOTE_TIMEOUT_MS}ms)`);
        } else {
            logger.error(`Remote farms/full-tree-source ${url} failed after ${elapsedMs}ms: ${err.message}`);
        }
        return { server_name: baseUrl, farms: [] };
    } finally {
        clearTimeout(timer);
    }
};

const getFarmTreeExcel = async (request, response) => {
    try {
        const [localFarms, ...remoteLists] = await Promise.all([
            getFarmsFullTreeFromNeo4j(),
            ...remoteStatsUrls.map(fetchRemoteFarmTree),
        ]);

        const serverFarmLists = [
            { server_name: process.env.SERVER_NAME, farms: localFarms },
            ...remoteLists,
        ];

        const buffer = await generateFarmTreeExcel(serverFarmLists);

        const dateStamp = new Date().toISOString().slice(0, 10);
        response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        response.setHeader('Content-Disposition', `attachment; filename=farm-tree-report-${dateStamp}.xlsx`);
        return response.status(200).send(Buffer.from(buffer));
    } catch (error) {
        logger.error(`getFarmTreeExcel failed: ${error.message}`);
        return response.status(500).send({ error: 'Internal server error while generating farm tree report' });
    }
};

farmTreeReportApiRouter.get('/excel', getFarmTreeExcel);
