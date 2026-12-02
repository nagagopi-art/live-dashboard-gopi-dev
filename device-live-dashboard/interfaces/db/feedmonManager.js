import { pool } from './db_context.js';
import { logger } from '../logger.js';

// ── FeedMon Manager Admin API — persistence layer (schema version 1) ────────
// Everything is stored immutably in iot.feedmon_manager_operations (see
// migrations/create_feedmon_manager_operations_table.sql). One row per unit per
// operation, upserted on operation_id so a retried POST never double-counts.
// The device list, unit history and daily report are all derived from these
// rows at query time.

const OUTPUT_CAP_BYTES = 8 * 1024;

// ── MAC canonicalisation ───────────────────────────────────────────────────
// The same board reaches the API as 88:A2:9E:98:01:F8, 88-a2-9e-98-01-f8 and
// 88a29e9801f8 depending on where the string came from. Canonicalise on the
// way in and match on the canonical form, or the same unit becomes three.
export function canonicalizeMac(raw) {
  if (typeof raw !== 'string') return null;
  const hex = raw.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(':');
}

// ── Row → wire shape ───────────────────────────────────────────────────────
function shapeOperation(row, { includeDevice = false, includeOutput = false } = {}) {
  const performedBy = { id: row.performed_by_id };
  if (row.performed_by_name != null) performedBy.name = row.performed_by_name;
  if (row.performed_by_employee_id != null) performedBy.employeeId = row.performed_by_employee_id;

  const op = {
    operationId: row.operation_id,
    mac: row.mac,
    kind: row.kind,
    status: row.status,
    performedBy,
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at.toISOString(),
    durationMs: row.duration_ms != null ? Math.round(Number(row.duration_ms)) : null
  };
  if (row.summary != null) op.summary = row.summary;
  if (row.details != null) op.details = row.details;

  if (includeDevice) {
    const device = {};
    if (row.device_name != null) device.name = row.device_name;
    if (row.device_ip != null) device.ip = row.device_ip;
    if (row.device_firmware != null) device.firmware = row.device_firmware;
    if (Object.keys(device).length) op.device = device;
  }
  if (includeOutput && row.output != null) op.output = row.output;

  return op;
}

const OPERATION_COLUMNS = `
  operation_id, mac, kind, status,
  performed_by_id, performed_by_name, performed_by_employee_id,
  started_at, finished_at,
  EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000 AS duration_ms,
  device_name, device_ip, device_firmware,
  summary, details, output
`;

// ── 04 The write endpoint ──────────────────────────────────────────────────
// Idempotent on operation_id: a record whose response was lost is posted
// again, and a pond has bad signal. Insert once; a resend returns the stored
// row with 200 rather than adding to every count in the daily report.
export async function upsertOperation(mac, body) {
  const {
    operationId, kind, status,
    performedBy = {}, startedAt, finishedAt,
    device = {}, summary = null, details = null, output = null
  } = body;

  let storedOutput = typeof output === 'string' ? output : null;
  if (storedOutput != null && Buffer.byteLength(storedOutput, 'utf8') > OUTPUT_CAP_BYTES) {
    // Keep the trailing 8 KB — that is where the failure is.
    storedOutput = Buffer.from(storedOutput, 'utf8').subarray(-OUTPUT_CAP_BYTES).toString('utf8');
  }

  const insert = await pool.query(`
    INSERT INTO iot.feedmon_manager_operations (
      operation_id, mac, kind, status,
      performed_by_id, performed_by_name, performed_by_employee_id,
      started_at, finished_at,
      device_name, device_ip, device_firmware,
      summary, details, output
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    ON CONFLICT (operation_id) DO NOTHING
    RETURNING operation_id
  `, [
    operationId, mac, kind, status,
    performedBy.id ?? null, performedBy.name ?? null, performedBy.employeeId ?? null,
    startedAt, finishedAt,
    device.name ?? null, device.ip ?? null, device.firmware ?? null,
    summary ?? null, details != null ? JSON.stringify(details) : null, storedOutput
  ]);

  const created = insert.rows.length > 0;
  if (!created) {
    logger.warn(`[feedmon-manager] duplicate operation ${operationId} — returning stored record`);
  }
  const record = await getOperation(operationId);
  return { created, record };
}

// ── 06 Reading it back — GET /v1/operations/:operationId ────────────────────
export async function getOperation(operationId) {
  const { rows: [row] } = await pool.query(
    `SELECT ${OPERATION_COLUMNS} FROM iot.feedmon_manager_operations WHERE operation_id = $1`,
    [operationId]
  );
  if (!row) return null;
  return shapeOperation(row, { includeDevice: true, includeOutput: true });
}

// ── 06 Reading it back — GET /v1/devices ───────────────────────────────────
// A "device" is derived from its operations: latest resolvable name and
// firmware, when it was last touched, how many operations it has, and the
// outcome of the most recent one.
export async function listDevices(q, limit) {
  const params = [];
  let filter = '';

  if (q) {
    const hex = q.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    params.push(`%${q}%`);
    const text = `$${params.length}`;
    let macClause = '';
    if (hex.length >= 2) {
      params.push(`%${hex}%`);
      macClause = ` OR REPLACE(mac, ':', '') ILIKE $${params.length}`;
    }
    filter = `WHERE device_name ILIKE ${text} OR device_ip ILIKE ${text}${macClause}`;
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const { rows } = await pool.query(`
    WITH matched AS (
      SELECT DISTINCT mac FROM iot.feedmon_manager_operations ${filter} LIMIT ${limitParam}
    ),
    agg AS (
      SELECT o.mac, COUNT(*) AS operation_count, MAX(o.finished_at) AS last_seen_at
      FROM iot.feedmon_manager_operations o
      JOIN matched m USING (mac)
      GROUP BY o.mac
    ),
    latest AS (
      SELECT DISTINCT ON (o.mac) o.mac, o.status AS last_status
      FROM iot.feedmon_manager_operations o
      JOIN matched m USING (mac)
      ORDER BY o.mac, o.finished_at DESC, o.operation_id DESC
    ),
    name_latest AS (
      SELECT DISTINCT ON (o.mac) o.mac, o.device_name
      FROM iot.feedmon_manager_operations o
      JOIN matched m USING (mac)
      WHERE o.device_name IS NOT NULL
      ORDER BY o.mac, o.finished_at DESC
    ),
    firmware_latest AS (
      SELECT DISTINCT ON (o.mac) o.mac, o.device_firmware
      FROM iot.feedmon_manager_operations o
      JOIN matched m USING (mac)
      WHERE o.device_firmware IS NOT NULL
      ORDER BY o.mac, o.finished_at DESC
    )
    SELECT
      a.mac,
      n.device_name AS name,
      f.device_firmware AS firmware,
      a.last_seen_at,
      a.operation_count,
      l.last_status
    FROM agg a
    LEFT JOIN latest l USING (mac)
    LEFT JOIN name_latest n USING (mac)
    LEFT JOIN firmware_latest f USING (mac)
    ORDER BY a.last_seen_at DESC
  `, params);

  return rows.map((row) => ({
    mac: row.mac,
    name: row.name ?? null,
    firmware: row.firmware ?? null,
    lastSeenAt: row.last_seen_at.toISOString(),
    operationCount: Number(row.operation_count),
    lastStatus: row.last_status ?? null
  }));
}

// ── 06 Reading it back — GET /v1/devices/:mac ──────────────────────────────
export async function getDevice(mac) {
  const { rows: [meta] } = await pool.query(`
    SELECT
      COUNT(*) AS operation_count,
      MAX(finished_at) AS last_seen_at,
      (ARRAY_AGG(device_name ORDER BY finished_at DESC) FILTER (WHERE device_name IS NOT NULL))[1] AS name,
      (ARRAY_AGG(device_firmware ORDER BY finished_at DESC) FILTER (WHERE device_firmware IS NOT NULL))[1] AS firmware
    FROM iot.feedmon_manager_operations
    WHERE mac = $1
  `, [mac]);

  if (!meta || Number(meta.operation_count) === 0) return null;

  const { rows } = await pool.query(`
    SELECT ${OPERATION_COLUMNS}
    FROM iot.feedmon_manager_operations
    WHERE mac = $1
    ORDER BY finished_at DESC, operation_id DESC
  `, [mac]);

  return {
    device: {
      mac,
      name: meta.name ?? null,
      firmware: meta.firmware ?? null,
      lastSeenAt: meta.last_seen_at ? meta.last_seen_at.toISOString() : null
    },
    operations: rows.map((row) => shapeOperation(row))
  };
}

// ── 06 Reading it back — GET /v1/operations ────────────────────────────────
// Keyset pagination on (finished_at DESC, operation_id DESC).
function encodeCursor(finishedAtISO, operationId) {
  return Buffer.from(JSON.stringify([finishedAtISO, operationId]), 'utf8').toString('base64url');
}
function decodeCursor(cursor) {
  try {
    const [finishedAt, operationId] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof finishedAt === 'string' && typeof operationId === 'string') return { finishedAt, operationId };
  } catch (error) {
    logger.warn(`[feedmon-manager] ignoring unreadable cursor: ${error.message}`);
  }
  return null;
}

export async function listOperations(filters) {
  const { mac, kind, status, performedBy, from, to, cursor, limit } = filters;
  const conditions = [];
  const params = [];
  const bind = (value) => { params.push(value); return `$${params.length}`; };

  if (mac) conditions.push(`mac = ${bind(mac)}`);
  if (kind) conditions.push(`kind = ${bind(kind)}`);
  if (status) conditions.push(`status = ${bind(status)}`);
  if (performedBy) conditions.push(`performed_by_id = ${bind(performedBy)}`);
  if (from) conditions.push(`finished_at >= ${bind(from)}`);
  if (to) conditions.push(`finished_at <= ${bind(to)}`);

  const page = cursor ? decodeCursor(cursor) : null;
  if (page) {
    const fa = bind(page.finishedAt);
    const oid = bind(page.operationId);
    conditions.push(`(finished_at < ${fa} OR (finished_at = ${fa} AND operation_id < ${oid}))`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const limitParam = bind(limit + 1); // one extra row tells us whether more remain

  const { rows } = await pool.query(`
    SELECT ${OPERATION_COLUMNS}
    FROM iot.feedmon_manager_operations
    ${where}
    ORDER BY finished_at DESC, operation_id DESC
    LIMIT ${limitParam}
  `, params);

  let nextCursor = null;
  if (rows.length > limit) {
    const last = rows[limit - 1];
    nextCursor = encodeCursor(last.finished_at.toISOString(), last.operation_id);
    rows.length = limit;
  }

  return { operations: rows.map((row) => shapeOperation(row)), nextCursor };
}

// ── 07 Daily report ───────────────────────────────────────────────────────
// A day's work grouped by unit and by technician, bucketed on finished_at in
// UTC. fromDate / toDate are inclusive 'YYYY-MM-DD' strings; a single date is
// passed as both.
function buildDay(date, ops) {
  const deviceMap = new Map();
  const techMap = new Map();
  const byKind = {};
  let failed = 0;

  for (const op of ops) {
    if (op.status === 'failed') failed += 1;
    byKind[op.kind] = (byKind[op.kind] || 0) + 1;

    let device = deviceMap.get(op.mac);
    if (!device) {
      device = { mac: op.mac, name: null, firstAt: op.finished_at, lastAt: op.finished_at, operations: [] };
      deviceMap.set(op.mac, device);
    }
    if (op.device_name != null) device.name = op.device_name;
    if (op.finished_at < device.firstAt) device.firstAt = op.finished_at;
    if (op.finished_at > device.lastAt) device.lastAt = op.finished_at;
    const entry = {
      kind: op.kind,
      status: op.status,
      finishedAt: op.finished_at.toISOString()
    };
    if (op.summary != null) entry.summary = op.summary;
    if (op.details != null) entry.details = op.details;
    device.operations.push(entry);

    let tech = techMap.get(op.performed_by_id);
    if (!tech) {
      tech = { id: op.performed_by_id, name: op.performed_by_name ?? null, devices: new Set(), operations: 0 };
      techMap.set(op.performed_by_id, tech);
    }
    if (op.performed_by_name != null) tech.name = op.performed_by_name;
    tech.devices.add(op.mac);
    tech.operations += 1;
  }

  return {
    date,
    totals: { devices: deviceMap.size, operations: ops.length, failed },
    byTechnician: [...techMap.values()]
      .map((t) => ({ id: t.id, name: t.name, devices: t.devices.size, operations: t.operations }))
      .sort((a, b) => b.operations - a.operations),
    byKind,
    devices: [...deviceMap.values()].map((d) => ({
      mac: d.mac,
      name: d.name,
      firstAt: d.firstAt.toISOString(),
      lastAt: d.lastAt.toISOString(),
      operations: d.operations
    }))
  };
}

export async function dailyReports(fromDate, toDate) {
  const start = new Date(`${fromDate}T00:00:00.000Z`);
  const endExclusive = new Date(`${toDate}T00:00:00.000Z`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

  const { rows } = await pool.query(`
    SELECT
      mac, kind, status, finished_at,
      performed_by_id, performed_by_name,
      device_name, summary, details
    FROM iot.feedmon_manager_operations
    WHERE finished_at >= $1 AND finished_at < $2
    ORDER BY finished_at ASC
  `, [start.toISOString(), endExclusive.toISOString()]);

  const byDay = new Map();
  for (const row of rows) {
    const day = row.finished_at.toISOString().slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(row);
  }

  const days = [];
  for (let d = new Date(start); d < endExclusive; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    days.push(buildDay(day, byDay.get(day) || []));
  }
  return days;
}
