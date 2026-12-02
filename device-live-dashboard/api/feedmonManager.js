import express from 'express';
import { logger } from '../interfaces/logger.js';
import {
  canonicalizeMac,
  upsertOperation,
  listDevices,
  getDevice,
  listOperations,
  getOperation,
  dailyReports
} from '../interfaces/db/feedmonManager.js';

// ── FeedMon Manager Admin API — v1 ─────────────────────────────────────────
// Records what was done to each FeedMon unit, when, and by whom. One record
// per unit per operation, posted when the operation ends. No auth by request.
// Mounted at /api/feedmonManager, so routes below carry the /v1 prefix from
// the contract.

const { Router } = express;
export const feedmonManagerApiRouter = Router();

const DEFAULT_DEVICES_LIMIT = 100;
const MAX_DEVICES_LIMIT = 500;
const DEFAULT_OPERATIONS_LIMIT = 100;
const MAX_OPERATIONS_LIMIT = 500;
const MAX_REPORT_DAYS = 92;

const VALID_STATUS = new Set(['success', 'failed', 'abandoned']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const todayUtc = () => new Date().toISOString().slice(0, 10);

// ── 04 The write endpoint ──────────────────────────────────────────────────
feedmonManagerApiRouter.post('/v1/devices/:mac/operations', async (request, response) => {
  const mac = canonicalizeMac(request.params.mac);
  if (!mac) {
    return response.status(400).json({ error: 'mac must be 12 hex digits (any separator)' });
  }

  const body = request.body || {};
  const { operationId, kind, status, performedBy, startedAt, finishedAt } = body;

  const missing = [];
  if (typeof operationId !== 'string' || !operationId) missing.push('operationId');
  if (typeof kind !== 'string' || !kind) missing.push('kind');
  if (typeof status !== 'string' || !status) missing.push('status');
  if (!performedBy || typeof performedBy !== 'object' || !performedBy.id) missing.push('performedBy.id');
  if (!startedAt) missing.push('startedAt');
  if (!finishedAt) missing.push('finishedAt');
  if (missing.length) {
    return response.status(400).json({ error: `missing or invalid: ${missing.join(', ')}` });
  }

  // status is the enum grouped and counted by — reject an unknown one.
  // kind is additive: an unrecognised kind is stored, not rejected.
  if (!VALID_STATUS.has(status)) {
    return response.status(400).json({ error: `status must be one of: ${[...VALID_STATUS].join(', ')}` });
  }
  if (Number.isNaN(Date.parse(startedAt)) || Number.isNaN(Date.parse(finishedAt))) {
    return response.status(400).json({ error: 'startedAt and finishedAt must be ISO-8601 timestamps' });
  }

  try {
    const { created, record } = await upsertOperation(mac, body);
    return response.status(created ? 201 : 200).json(record);
  } catch (error) {
    logger.error(`[feedmon-manager] POST /v1/devices/${mac}/operations failed: ${error.message}`);
    // Anything but 2xx means the phone keeps the record queued and retries.
    return response.status(500).json({ error: 'Internal server error' });
  }
});

// ── 06 Reading it back ─────────────────────────────────────────────────────
feedmonManagerApiRouter.get('/v1/devices', async (request, response) => {
  try {
    const q = (request.query.q || '').trim();
    const limit = Math.min(Number(request.query.limit) || DEFAULT_DEVICES_LIMIT, MAX_DEVICES_LIMIT);
    const devices = await listDevices(q || null, limit);
    return response.status(200).json({ devices });
  } catch (error) {
    logger.error(`[feedmon-manager] /v1/devices failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

feedmonManagerApiRouter.get('/v1/devices/:mac', async (request, response) => {
  try {
    const mac = canonicalizeMac(request.params.mac);
    if (!mac) return response.status(400).json({ error: 'mac must be 12 hex digits (any separator)' });
    const device = await getDevice(mac);
    if (!device) return response.status(404).json({ error: 'Unit not found' });
    return response.status(200).json(device);
  } catch (error) {
    logger.error(`[feedmon-manager] /v1/devices/:mac failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

feedmonManagerApiRouter.get('/v1/operations', async (request, response) => {
  try {
    const { kind, status, performedBy, from, to, cursor } = request.query;
    let mac = null;
    if (request.query.mac) {
      mac = canonicalizeMac(request.query.mac);
      if (!mac) return response.status(400).json({ error: 'mac must be 12 hex digits (any separator)' });
    }
    const limit = Math.min(Number(request.query.limit) || DEFAULT_OPERATIONS_LIMIT, MAX_OPERATIONS_LIMIT);
    const result = await listOperations({
      mac,
      kind: kind ?? null,
      status: status ?? null,
      performedBy: performedBy ?? null,
      from: from ?? null,
      to: to ?? null,
      cursor: cursor ?? null,
      limit
    });
    return response.status(200).json(result);
  } catch (error) {
    logger.error(`[feedmon-manager] /v1/operations failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

feedmonManagerApiRouter.get('/v1/operations/:operationId', async (request, response) => {
  try {
    const record = await getOperation(request.params.operationId);
    if (!record) return response.status(404).json({ error: 'Operation not found' });
    return response.status(200).json(record);
  } catch (error) {
    logger.error(`[feedmon-manager] /v1/operations/:operationId failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});

// ── 07 Daily report ───────────────────────────────────────────────────────
feedmonManagerApiRouter.get('/v1/reports/daily', async (request, response) => {
  try {
    const { date, from, to } = request.query;

    if (from || to) {
      const start = from || to;
      const end = to || from;
      if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) {
        return response.status(400).json({ error: 'from and to must be YYYY-MM-DD' });
      }
      if (start > end) {
        return response.status(400).json({ error: 'from must be on or before to' });
      }
      const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
      if (span > MAX_REPORT_DAYS) {
        return response.status(400).json({ error: `range too wide: ${MAX_REPORT_DAYS} days max` });
      }
      const days = await dailyReports(start, end);
      return response.status(200).json({ from: start, to: end, days });
    }

    const day = date || todayUtc();
    if (!ISO_DATE.test(day)) {
      return response.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }
    const [report] = await dailyReports(day, day);
    return response.status(200).json(report);
  } catch (error) {
    logger.error(`[feedmon-manager] /v1/reports/daily failed: ${error.message}`);
    return response.status(500).json({ error: 'Internal server error' });
  }
});
