// GET /api/stats/pond-performance[?endDate=YYYY-MM-DD][&servers=nextvue,omarsa][&aggregate=false]
//
// Per-pond performance (DOC, ABW, AWG, survival, weekly feed, E.FCR, E.Biomass, total feed, days at
// max feed, salinity) for every pond on an active farm on the named servers, with ponds that have no
// active crop marked pondStatus 'Inactive' and no metrics. See
// interfaces/db/pond-performance.js for the definitions. Backs static/pond-performance.html.
//
// Peers are resolved by name through SERVER_BASE_URLS, not REMOTE_STATS_SERVERS, because the report
// covers a named subset of servers and that list holds bare URLs. This server computes its own
// slice in-process and HTTP-calls each other server with aggregate=false.
//
// endDate is the last day of the feed week. Without it, each farm's week ends yesterday in that
// farm's timezone.
//
// A server that fails doesn't fail the request, but it is reported under `servers[]` so its missing
// ponds can't be mistaken for it having none.
//
// GET /api/stats/pond-performance-detail?server=omarsa&pondId=...[&endDate=YYYY-MM-DD]
//
// One pond for the page's side panel: the same row as the report, every day of feed since stocking,
// and feed insights. A pond is held by one server, so the call is forwarded there when it isn't this one.

import express from 'express';
import fetch from 'node-fetch';
import { ASSUMPTIONS, getPondPerformanceDetail, getPondPerformanceSlice } from '../interfaces/db/pond-performance.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const pondPerformanceRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REMOTE_TIMEOUT_MS = 70000;
const DEFAULT_SERVERS = ['nextvue', 'omarsa'];
const SERVER_BASE_URLS = JSON.parse(process.env.SERVER_BASE_URLS || '{}');

const fetchRemoteSlice = async (serverName, endDate) => {
    const baseUrl = SERVER_BASE_URLS[serverName];
    if (!baseUrl) throw new Error(`no URL configured in SERVER_BASE_URLS for ${serverName}`);

    const query = new URLSearchParams({ aggregate: 'false' });
    if (endDate) query.set('endDate', endDate);
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/pond-performance?${query}`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.json();
        if (!Array.isArray(body?.ponds)) throw new Error('response has no ponds array');
        logger.info(`Remote pond-performance ${url} -> OK (${Date.now() - startedAt}ms)`);
        return body;
    } catch (err) {
        if (ctrl.signal.aborted) throw new Error(`timed out after ${REMOTE_TIMEOUT_MS}ms`);
        throw err;
    } finally {
        clearTimeout(timer);
    }
};

const fetchSlice = async (serverName, endDate) => {
    const startedAt = Date.now();
    try {
        const slice = serverName === process.env.SERVER_NAME
            ? await getPondPerformanceSlice(endDate)
            : await fetchRemoteSlice(serverName, endDate);
        return { serverName, status: 'ok', elapsedMs: Date.now() - startedAt, ...slice };
    } catch (err) {
        logger.error(`pond-performance slice for ${serverName} failed after ${Date.now() - startedAt}ms: ${err.message}`);
        return { serverName, status: 'error', error: err.message, elapsedMs: Date.now() - startedAt, ponds: [], trend: [] };
    }
};

const getPondPerformance = async (req, res) => {
    const { endDate, servers: serversArg, aggregate } = req.query;
    if (endDate && !ISO_DATE.test(endDate)) {
        return res.status(400).json({ status: 'error', message: 'endDate must be YYYY-MM-DD' });
    }
    // Reloading the page must always show current data.
    res.set('Cache-Control', 'no-store');

    // Peer call: only this server's slice, and a real 500 so the caller reports it.
    if (String(aggregate).toLowerCase() === 'false') {
        try {
            return res.status(200).json(await getPondPerformanceSlice(endDate));
        } catch (err) {
            logger.error(`getPondPerformance failed: ${err.message}`);
            return res.status(500).json({ status: 'error', message: 'Internal server error' });
        }
    }

    const serverNames = serversArg
        ? String(serversArg).split(',').map(s => s.trim()).filter(Boolean)
        : DEFAULT_SERVERS;
    const slices = await Promise.all(serverNames.map(name => fetchSlice(name, endDate)));

    return res.status(200).json({
        status: 'success',
        generatedAt: new Date().toISOString(),
        assumptions: ASSUMPTIONS,
        count: slices.reduce((total, s) => total + s.ponds.length, 0),
        servers: slices.map(({ serverName, status, error, elapsedMs, ponds, trend }) => ({
            serverName, status, ...(error ? { error } : {}), elapsedMs, ponds: ponds.length, trend,
        })),
        ponds: slices.flatMap(s => s.ponds),
    });
};

const fetchRemoteDetail = async (baseUrl, query) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/pond-performance-detail?${query}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        return { httpStatus: r.status, body: await r.json() };
    } catch (err) {
        if (ctrl.signal.aborted) throw new Error(`timed out after ${REMOTE_TIMEOUT_MS}ms`);
        throw err;
    } finally {
        clearTimeout(timer);
    }
};

const getPondDetail = async (req, res) => {
    const { pondId, endDate } = req.query;
    const serverName = req.query.server || process.env.SERVER_NAME;
    if (typeof pondId !== 'string' || !pondId) {
        return res.status(400).json({ status: 'error', message: 'pondId is required' });
    }
    if (endDate && !ISO_DATE.test(endDate)) {
        return res.status(400).json({ status: 'error', message: 'endDate must be YYYY-MM-DD' });
    }
    res.set('Cache-Control', 'no-store');

    try {
        if (serverName !== process.env.SERVER_NAME) {
            const baseUrl = SERVER_BASE_URLS[serverName];
            if (!baseUrl) return res.status(400).json({ status: 'error', message: `Unknown server ${serverName}` });
            const query = new URLSearchParams({ server: serverName, pondId });
            if (endDate) query.set('endDate', endDate);
            const { httpStatus, body } = await fetchRemoteDetail(baseUrl, query);
            return res.status(httpStatus).json(body);
        }
        const detail = await getPondPerformanceDetail(pondId, endDate);
        if (!detail) return res.status(404).json({ status: 'error', message: 'Pond not found on an active farm' });
        return res.status(200).json({ status: 'success', ...detail });
    } catch (err) {
        logger.error(`getPondDetail failed for ${serverName}/${pondId}: ${err.message}`);
        return res.status(502).json({ status: 'error', message: 'Could not load this pond' });
    }
};

pondPerformanceRouter.get('/pond-performance', getPondPerformance);
pondPerformanceRouter.get('/pond-performance-detail', getPondDetail);
