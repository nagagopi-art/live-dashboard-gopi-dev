import express from 'express';
import { logger } from '../interfaces/logger.js';
import {
  insertBenchEvents,
  getLiveBoard,
  listRuns,
  getRun,
  getDeviceHistory,
  getStatsStages,
  getStatsDaily,
  searchDevices
} from '../interfaces/db/bench.js';

const { Router } = express;
export const benchApiRouter = Router();

const DEFAULT_STALE_AFTER_MS = 120000;
const MAX_EVENTS_PER_BATCH = 200;
const DEFAULT_RUNS_LIMIT = 100;
const MAX_RUNS_LIMIT = 500;

// ── 02 The write endpoint ──────────────────────────────────────────────────
benchApiRouter.post('/bench-events', async (request, response) => {
  const body = request.body || {};
  const { events } = body;

  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS_PER_BATCH) {
    return response.status(400).json({ error: `events must be an array of 1 to ${MAX_EVENTS_PER_BATCH} items` });
  }

  try {
    const { stored, duplicates, runs } = await insertBenchEvents(body);
    return response.status(202).json({ stored, duplicates, runs });
  } catch (error) {
    logger.error(`[bench-events] failed to store batch: ${error.message}`);
    // Anything but 2xx means the tablet keeps the batch and retries — safe by design.
    return response.status(500).json({ error: 'Internal server error' });
  }
});

// ── 05 The read endpoints ───────────────────────────────────────────────────
benchApiRouter.get('/live', async (request, response) => {
  try {
    const staleAfterMs = Number(request.query.staleAfterMs) || DEFAULT_STALE_AFTER_MS;
    const board = await getLiveBoard(staleAfterMs);
    return response.status(200).json(board);
  } catch (error) {
    logger.error(`[bench-api] /live failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/devices/:mac', async (request, response) => {
  try {
    const mac = request.params.mac.toLowerCase();
    const device = await getDeviceHistory(mac);
    if (!device) return response.status(404).json({ error: 'Unit not found' });
    return response.status(200).json(device);
  } catch (error) {
    logger.error(`[bench-api] /devices/:mac failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/runs/:runId', async (request, response) => {
  try {
    const result = await getRun(request.params.runId);
    if (!result) return response.status(404).json({ error: 'Run not found' });
    return response.status(200).json(result);
  } catch (error) {
    logger.error(`[bench-api] /runs/:runId failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/runs', async (request, response) => {
  try {
    const { mac, state, overall, operator, bench, from, to } = request.query;
    const limit = Math.min(Number(request.query.limit) || DEFAULT_RUNS_LIMIT, MAX_RUNS_LIMIT);
    const runs = await listRuns({
      mac: mac ? mac.toLowerCase() : null,
      state: state ?? null,
      overall: overall ?? null,
      operator: operator ?? null,
      bench: bench ?? null,
      from: from ?? null,
      to: to ?? null,
      limit
    });
    return response.status(200).json({ runs });
  } catch (error) {
    logger.error(`[bench-api] /runs failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/stats/stages', async (request, response) => {
  try {
    const to = request.query.to ? new Date(request.query.to) : new Date();
    const from = request.query.from ? new Date(request.query.from) : new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const stages = await getStatsStages(from.toISOString(), to.toISOString());
    return response.status(200).json({ from: from.toISOString(), to: to.toISOString(), stages });
  } catch (error) {
    logger.error(`[bench-api] /stats/stages failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/stats/daily', async (request, response) => {
  try {
    const to = request.query.to ? new Date(request.query.to) : new Date();
    const from = request.query.from ? new Date(request.query.from) : new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const { days, operators, benches } = await getStatsDaily(from.toISOString(), to.toISOString());
    return response.status(200).json({ from: from.toISOString(), to: to.toISOString(), days, operators, benches });
  } catch (error) {
    logger.error(`[bench-api] /stats/daily failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

benchApiRouter.get('/search', async (request, response) => {
  try {
    const q = (request.query.q || '').trim();
    if (q.length < 2) return response.status(200).json({ devices: [] });
    const devices = await searchDevices(q);
    return response.status(200).json({ devices });
  } catch (error) {
    logger.error(`[bench-api] /search failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});
