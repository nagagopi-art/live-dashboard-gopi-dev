import { pool } from './db_context.js';
import { logger } from '../logger.js';

// ── FeedMon Bench API — persistence layer (schema version 1) ──────────────
// Everything is stored immutably in iot.bench_events (see
// migrations/create_bench_events_table.sql) and every read below derives
// its view from those raw events at query time.

const REQUIRED_EVENT_FIELDS = ['eventId', 'seq', 'type', 'at', 'runId', 'deviceMac'];

const INSERT_COLUMNS = [
  'event_id', 'run_id', 'seq', 'type', 'at', 'sent_at',
  'device_mac', 'device_name', 'device_ip', 'device_firmware',
  'bench_id', 'app_version',
  'operator_id', 'operator_name',
  'batch_sheet', 'batch_device_name', 'batch_controller_serial',
  'run_planned_stages',
  'stage_id', 'stage_number', 'stage_step_label', 'stage_title', 'stage_report_key',
  'stage_blocking', 'stage_interactive', 'stage_status', 'stage_summary', 'stage_attempts',
  'stage_started_at', 'stage_finished_at', 'stage_duration_ms',
  'progress_stage_id', 'progress_number', 'progress_completed', 'progress_planned', 'progress_state',
  'outcome_state', 'outcome_overall',
  'outcome_passed', 'outcome_warned', 'outcome_failed', 'outcome_skipped', 'outcome_not_reached',
  'outcome_stages_planned', 'outcome_stages_reached', 'outcome_duration_ms',
  'outcome_artifact_csv', 'outcome_artifact_log', 'outcome_artifact_audio',
  'raw'
];

const INSERT_SQL = `
  INSERT INTO iot.bench_events (${INSERT_COLUMNS.join(', ')})
  VALUES (${INSERT_COLUMNS.map((_, i) => `$${i + 1}`).join(', ')})
  ON CONFLICT (event_id, at) DO NOTHING
  RETURNING event_id
`;

// source sits on the batch, not on the event — copy benchId/appVersion onto every row.
function eventToRow(event, source, sentAt) {
  const device = event.device || {};
  const operator = event.operator || {};
  const batch = event.batch || {};
  const progress = event.progress || {};
  const stage = event.stage || {};
  const outcome = event.outcome || {};
  const counts = outcome.counts || {};
  const artifacts = outcome.artifacts || {};

  const row = {
    event_id: event.eventId,
    run_id: event.runId,
    seq: event.seq,
    type: event.type,
    at: event.at,
    sent_at: sentAt,
    device_mac: event.deviceMac,
    device_name: device.name ?? null,
    device_ip: device.ip ?? null,
    device_firmware: device.firmware ?? null,
    bench_id: source.benchId ?? null,
    app_version: source.appVersion ?? null,
    operator_id: operator.id ?? null,
    operator_name: operator.name ?? null,
    batch_sheet: batch.sheet ?? null,
    batch_device_name: batch.deviceName ?? null,
    batch_controller_serial: batch.controllerSerial ?? null,
    run_planned_stages: event.type === 'run.started' ? (progress.planned ?? null) : null,
    stage_id: stage.id ?? null,
    stage_number: stage.number ?? null,
    stage_step_label: stage.stepLabel ?? null,
    stage_title: stage.title ?? null,
    stage_report_key: stage.reportKey ?? null,
    stage_blocking: stage.blocking ?? null,
    stage_interactive: stage.interactive ?? null,
    stage_status: stage.status ?? null,
    stage_summary: stage.summary ?? null,
    stage_attempts: stage.attempts ?? null,
    stage_started_at: stage.startedAt ?? null,
    stage_finished_at: stage.finishedAt ?? null,
    stage_duration_ms: stage.durationMs ?? null,
    progress_stage_id: progress.stageId ?? null,
    progress_number: progress.number ?? null,
    progress_completed: progress.completed ?? null,
    progress_planned: event.type === 'run.heartbeat' ? (progress.planned ?? null) : null,
    progress_state: progress.state ?? null,
    outcome_state: outcome.state ?? null,
    outcome_overall: outcome.overall ?? null,
    outcome_passed: counts.passed ?? null,
    outcome_warned: counts.warned ?? null,
    outcome_failed: counts.failed ?? null,
    outcome_skipped: counts.skipped ?? null,
    outcome_not_reached: counts.notReached ?? null,
    outcome_stages_planned: outcome.stagesPlanned ?? null,
    outcome_stages_reached: outcome.stagesReached ?? null,
    outcome_duration_ms: outcome.durationMs ?? null,
    outcome_artifact_csv: artifacts.csv ?? null,
    outcome_artifact_log: artifacts.log ?? null,
    outcome_artifact_audio: artifacts.audio ?? null,
    raw: JSON.stringify(event)
  };

  return INSERT_COLUMNS.map((col) => row[col]);
}

export async function insertBenchEvents(batch) {
  const { source = {}, sentAt = null, events = [] } = batch;
  const client = await pool.connect();
  let stored = 0;
  let duplicates = 0;
  const runIds = new Set();

  try {
    await client.query('BEGIN');
    for (const event of events) {
      const missing = REQUIRED_EVENT_FIELDS.filter((f) => event[f] === undefined || event[f] === null);
      if (missing.length) {
        logger.warn(`[bench-events] skipping malformed event, missing: ${missing.join(',')}`);
        continue;
      }
      runIds.add(event.runId);
      const values = eventToRow(event, source, sentAt);
      const result = await client.query(INSERT_SQL, values);
      if (result.rows.length) stored += 1;
      else duplicates += 1;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  return { stored, duplicates, runs: [...runIds] };
}

// ── Shared "run row" — one row per run_id, current state derived from the
// latest event of each kind. Reused by /v1/live, /v1/runs and /v1/runs/:runId.
//
// Every CTE is forced MATERIALIZED: left un-pinned, Postgres inlines a
// single-use CTE into the outer query, and TimescaleDB's SkipScan plan for
// the DISTINCT ON hypertable scans doesn't survive being folded into an
// outer JOIN + WHERE — it fails at planning time with "ORDER/GROUP BY
// expression not found in targetlist". Materializing keeps each DISTINCT ON
// query planned and executed on its own.
const RUN_ROWS_CTE = `
  started AS MATERIALIZED (
    SELECT DISTINCT ON (run_id)
      run_id, device_mac, device_name, operator_id, operator_name, bench_id,
      batch_sheet, batch_device_name, batch_controller_serial,
      run_planned_stages, at AS started_at
    FROM iot.bench_events
    WHERE type = 'run.started'
    ORDER BY run_id, seq
  ),
  finished AS MATERIALIZED (
    SELECT DISTINCT ON (run_id)
      run_id, device_firmware, outcome_state, outcome_overall,
      outcome_passed, outcome_warned, outcome_failed, outcome_skipped, outcome_not_reached,
      outcome_stages_planned, outcome_stages_reached, outcome_duration_ms,
      outcome_artifact_csv, outcome_artifact_log, outcome_artifact_audio,
      at AS finished_at
    FROM iot.bench_events
    WHERE type = 'run.finished'
    ORDER BY run_id, seq DESC
  ),
  last_progress AS MATERIALIZED (
    SELECT DISTINCT ON (run_id)
      run_id, progress_stage_id, progress_number,
      COALESCE(progress_completed, 0) AS completed,
      progress_planned, progress_state, at AS last_progress_at
    FROM iot.bench_events
    WHERE type IN ('run.heartbeat', 'run.started')
    ORDER BY run_id, seq DESC
  ),
  last_stage AS MATERIALIZED (
    SELECT DISTINCT ON (run_id)
      run_id, stage_title, stage_step_label
    FROM iot.bench_events
    WHERE type IN ('stage.started', 'stage.finished')
    ORDER BY run_id, seq DESC
  ),
  last_event AS MATERIALIZED (
    SELECT run_id, MAX(at) AS last_at
    FROM iot.bench_events
    GROUP BY run_id
  ),
  run_rows AS MATERIALIZED (
    SELECT
      s.run_id, s.device_mac, s.device_name, s.operator_id, s.operator_name, s.bench_id,
      s.batch_sheet, s.batch_device_name, s.batch_controller_serial,
      s.started_at, f.finished_at, le.last_at,
      COALESCE(f.outcome_stages_planned, s.run_planned_stages, lp.progress_planned) AS stages_planned,
      COALESCE(f.outcome_stages_reached, lp.completed) AS stages_reached,
      f.outcome_state, f.outcome_overall,
      f.outcome_passed, f.outcome_warned, f.outcome_failed, f.outcome_skipped, f.outcome_not_reached,
      f.outcome_duration_ms,
      f.outcome_artifact_csv, f.outcome_artifact_log, f.outcome_artifact_audio,
      f.device_firmware,
      lp.progress_stage_id, lp.progress_number, lp.progress_state,
      lst.stage_title AS current_title, lst.stage_step_label AS current_step_label,
      CASE
        WHEN f.run_id IS NOT NULL THEN f.outcome_state
        WHEN lp.progress_state = 'stoppedOnFailure' THEN 'stopped'
        WHEN lp.progress_state = 'awaitingInput' THEN 'awaiting_input'
        ELSE 'running'
      END AS state
    FROM started s
    LEFT JOIN finished f USING (run_id)
    LEFT JOIN last_progress lp USING (run_id)
    LEFT JOIN last_stage lst USING (run_id)
    LEFT JOIN last_event le USING (run_id)
  )
`;

export async function getLiveBoard(staleAfterMs) {
  const { rows } = await pool.query(`
    WITH ${RUN_ROWS_CTE}
    SELECT * FROM run_rows WHERE finished_at IS NULL ORDER BY started_at ASC
  `);

  const now = Date.now();
  const counts = { running: 0, needsAttention: 0, stale: 0 };
  const runs = rows.map((row) => {
    const quietMs = now - new Date(row.last_at).getTime();
    const stale = quietMs > staleAfterMs;
    const needsAttention = !stale && (row.progress_state === 'awaitingInput' || row.progress_state === 'stoppedOnFailure');
    if (stale) counts.stale += 1;
    else if (needsAttention) counts.needsAttention += 1;
    else counts.running += 1;

    return {
      ...row,
      current_title: row.current_title,
      current_step_label: row.current_step_label,
      stale,
      quiet_ms: quietMs
    };
  });

  const { rows: [today] } = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE outcome_state = 'completed') AS completed,
      COUNT(*) FILTER (WHERE outcome_state = 'abandoned') AS abandoned,
      COUNT(*) FILTER (WHERE outcome_overall = 'PASS') AS passed,
      COUNT(*) FILTER (WHERE outcome_overall = 'FAIL') AS failed,
      COUNT(DISTINCT device_mac) AS units
    FROM iot.bench_events
    WHERE type = 'run.finished' AND at >= date_trunc('day', now() AT TIME ZONE 'UTC')
  `);

  return {
    staleAfterMs,
    counts: {
      running: counts.running,
      needsAttention: counts.needsAttention,
      stale: counts.stale,
      today: {
        completed: Number(today.completed),
        abandoned: Number(today.abandoned),
        passed: Number(today.passed),
        failed: Number(today.failed),
        units: Number(today.units)
      }
    },
    runs
  };
}

export async function listRuns(filters) {
  const { mac, state, overall, operator, bench, from, to, limit } = filters;
  const { rows } = await pool.query(`
    WITH ${RUN_ROWS_CTE}
    SELECT * FROM run_rows
    WHERE ($1::text IS NULL OR device_mac = $1)
      AND ($2::text IS NULL OR state = $2)
      AND ($3::text IS NULL OR outcome_overall = $3)
      AND ($4::text IS NULL OR operator_id = $4)
      AND ($5::text IS NULL OR bench_id = $5)
      AND ($6::timestamptz IS NULL OR started_at >= $6)
      AND ($7::timestamptz IS NULL OR started_at <= $7)
    ORDER BY started_at DESC
    LIMIT $8
  `, [mac ?? null, state ?? null, overall ?? null, operator ?? null, bench ?? null, from ?? null, to ?? null, limit]);
  return rows;
}

export async function getRun(runId) {
  const { rows: [run] } = await pool.query(`
    WITH ${RUN_ROWS_CTE}
    SELECT * FROM run_rows WHERE run_id = $1
  `, [runId]);
  if (!run) return null;

  const { rows: stages } = await pool.query(`
    WITH stage_events AS (
      SELECT *,
        ROW_NUMBER() OVER (PARTITION BY stage_id ORDER BY seq DESC) AS rn,
        MIN(seq) OVER (PARTITION BY stage_id) AS first_seq
      FROM iot.bench_events
      WHERE run_id = $1 AND type IN ('stage.started', 'stage.finished')
    )
    SELECT
      stage_id, stage_number AS number, stage_title AS title, stage_report_key AS report_key,
      stage_blocking AS blocking, stage_interactive AS interactive,
      stage_status AS status, stage_summary AS summary, stage_attempts AS attempts,
      stage_started_at AS started_at, stage_finished_at AS finished_at, stage_duration_ms AS duration_ms
    FROM stage_events
    WHERE rn = 1
    ORDER BY first_seq
  `, [runId]);

  return {
    run,
    stages: stages.map((stage, index) => ({ ...stage, ordinal: index + 1 }))
  };
}

export async function getDeviceHistory(mac) {
  const { rows: [exists] } = await pool.query(
    `SELECT 1 FROM iot.bench_events WHERE device_mac = $1 AND type = 'run.started' LIMIT 1`,
    [mac]
  );
  if (!exists) return null;

  const { rows: deviceFactRows } = await pool.query(`
    SELECT device_name, device_ip, device_firmware, batch_sheet, batch_device_name, batch_controller_serial
    FROM iot.bench_events
    WHERE device_mac = $1 AND type IN ('run.started', 'run.finished')
    ORDER BY at DESC
  `, [mac]);
  // Newest row wins per field — a run.finished's firmware shouldn't be
  // shadowed by an older run.started that predates step 9 reading it.
  const device = deviceFactRows.reduce((merged, row) => ({
    device_name: merged.device_name ?? row.device_name,
    device_ip: merged.device_ip ?? row.device_ip,
    device_firmware: merged.device_firmware ?? row.device_firmware,
    batch_sheet: merged.batch_sheet ?? row.batch_sheet,
    batch_device_name: merged.batch_device_name ?? row.batch_device_name,
    batch_controller_serial: merged.batch_controller_serial ?? row.batch_controller_serial
  }), {});

  const { rows: [summary] } = await pool.query(`
    SELECT
      COUNT(DISTINCT run_id) FILTER (WHERE type = 'run.started') AS total_runs,
      BOOL_OR(outcome_overall = 'PASS') AS ever_passed
    FROM iot.bench_events
    WHERE device_mac = $1
  `, [mac]);

  const { rows: [last] } = await pool.query(`
    SELECT outcome_overall AS last_result, at AS last_tested_at, operator_name AS last_tested_by, bench_id AS last_bench
    FROM iot.bench_events
    WHERE device_mac = $1 AND type = 'run.finished'
    ORDER BY at DESC LIMIT 1
  `, [mac]);

  const runs = await listRuns({ mac, limit: 500 });

  const { rows: stages } = await pool.query(`
    WITH device_stage_events AS MATERIALIZED (
      SELECT * FROM iot.bench_events
      WHERE device_mac = $1 AND type IN ('stage.started', 'stage.finished')
    ),
    latest_per_run AS MATERIALIZED (
      SELECT DISTINCT ON (run_id, stage_id) *
      FROM device_stage_events
      ORDER BY run_id, stage_id, seq DESC
    ),
    retries_per_run AS MATERIALIZED (
      SELECT run_id, stage_id, MAX(stage_attempts) - 1 AS retries
      FROM device_stage_events
      GROUP BY run_id, stage_id
    )
    SELECT
      l.stage_id, MAX(l.stage_number) AS number, MAX(l.stage_title) AS title,
      COUNT(DISTINCT l.run_id) AS runs,
      COUNT(DISTINCT l.run_id) FILTER (WHERE l.stage_status = 'failed') AS failures,
      COALESCE(SUM(GREATEST(r.retries, 0)), 0) AS retries,
      (ARRAY_AGG(l.stage_status ORDER BY l.seq DESC))[1] AS latest_status,
      (ARRAY_AGG(l.stage_summary ORDER BY l.seq DESC))[1] AS latest_summary
    FROM latest_per_run l
    LEFT JOIN retries_per_run r USING (run_id, stage_id)
    GROUP BY l.stage_id
    ORDER BY MIN(l.seq)
  `, [mac]);

  return {
    mac,
    device,
    summary: {
      totalRuns: Number(summary.total_runs),
      everPassed: !!summary.ever_passed,
      lastResult: last?.last_result ?? null,
      lastTestedAt: last?.last_tested_at ?? null,
      lastTestedBy: last?.last_tested_by ?? null,
      lastBench: last?.last_bench ?? null
    },
    runs,
    stages
  };
}

export async function getStatsStages(from, to) {
  const { rows } = await pool.query(`
    WITH window_events AS MATERIALIZED (
      SELECT * FROM iot.bench_events
      WHERE type = 'stage.finished' AND at >= $1 AND at < $2
    ),
    latest AS MATERIALIZED (
      SELECT DISTINCT ON (run_id, stage_id)
        run_id, stage_id, stage_status, stage_number, stage_title, stage_blocking, stage_interactive
      FROM window_events
      ORDER BY run_id, stage_id, seq DESC
    ),
    latest_agg AS (
      SELECT
        stage_id,
        MAX(stage_number) AS number, MAX(stage_title) AS title,
        BOOL_OR(stage_blocking) AS blocking, BOOL_OR(stage_interactive) AS interactive,
        COUNT(*) AS reached,
        COUNT(*) FILTER (WHERE stage_status = 'passed') AS passed,
        COUNT(*) FILTER (WHERE stage_status = 'warning') AS warned,
        COUNT(*) FILTER (WHERE stage_status = 'failed') AS failed,
        COUNT(*) FILTER (WHERE stage_status = 'skipped') AS skipped
      FROM latest
      GROUP BY stage_id
    ),
    retries_agg AS (
      SELECT stage_id, SUM(GREATEST(max_attempts - 1, 0)) AS retries
      FROM (
        SELECT run_id, stage_id, MAX(stage_attempts) AS max_attempts
        FROM window_events GROUP BY run_id, stage_id
      ) per_run
      GROUP BY stage_id
    ),
    duration_agg AS (
      SELECT stage_id,
        ROUND(AVG(stage_duration_ms)) AS avg_ms,
        PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY stage_duration_ms) AS p95_ms,
        MAX(stage_duration_ms) AS max_ms
      FROM window_events
      GROUP BY stage_id
    )
    SELECT
      la.stage_id, la.number, la.title, la.blocking, la.interactive,
      la.reached, la.passed, la.warned, la.failed, la.skipped,
      COALESCE(ra.retries, 0) AS retries,
      da.avg_ms, da.p95_ms, da.max_ms
    FROM latest_agg la
    LEFT JOIN retries_agg ra USING (stage_id)
    LEFT JOIN duration_agg da USING (stage_id)
    ORDER BY la.stage_id
  `, [from, to]);

  return rows.map((row) => ({
    ...row,
    failureRate: row.reached > 0 ? Number((row.failed / row.reached).toFixed(3)) : 0
  }));
}

export async function getStatsDaily(from, to) {
  const [days, operators, benches] = await Promise.all([
    pool.query(`
      SELECT
        TO_CHAR(DATE_TRUNC('day', at), 'YYYY-MM-DD') AS day,
        COUNT(*) AS runs,
        COUNT(DISTINCT device_mac) AS units,
        COUNT(*) FILTER (WHERE outcome_overall = 'PASS') AS passed,
        COUNT(*) FILTER (WHERE outcome_overall = 'FAIL') AS failed,
        COUNT(*) FILTER (WHERE outcome_state = 'abandoned') AS abandoned,
        ROUND(AVG(outcome_duration_ms)) AS avg_ms
      FROM iot.bench_events
      WHERE type = 'run.finished' AND at >= $1 AND at < $2
      GROUP BY 1 ORDER BY 1
    `, [from, to]),
    pool.query(`
      SELECT
        operator_id, MAX(operator_name) AS operator_name,
        COUNT(*) AS runs, COUNT(DISTINCT device_mac) AS units,
        COUNT(*) FILTER (WHERE outcome_overall = 'PASS') AS passed,
        ROUND(AVG(outcome_duration_ms)) AS avg_ms
      FROM iot.bench_events
      WHERE type = 'run.finished' AND at >= $1 AND at < $2
      GROUP BY operator_id ORDER BY runs DESC
    `, [from, to]),
    pool.query(`
      SELECT
        bench_id,
        COUNT(*) AS runs,
        COUNT(*) FILTER (WHERE outcome_overall = 'PASS') AS passed,
        ROUND(AVG(outcome_duration_ms)) AS avg_ms
      FROM iot.bench_events
      WHERE type = 'run.finished' AND at >= $1 AND at < $2
      GROUP BY bench_id ORDER BY runs DESC
    `, [from, to])
  ]);

  return { days: days.rows, operators: operators.rows, benches: benches.rows };
}

export async function searchDevices(q) {
  const like = `%${q}%`;
  const { rows } = await pool.query(`
    WITH matched AS MATERIALIZED (
      SELECT DISTINCT device_mac
      FROM iot.bench_events
      WHERE type IN ('run.started', 'run.finished')
        AND (device_mac ILIKE $1 OR device_name ILIKE $1 OR batch_device_name ILIKE $1 OR batch_controller_serial ILIKE $1)
      LIMIT 50
    ),
    device_name_latest AS MATERIALIZED (
      SELECT DISTINCT ON (device_mac) device_mac, device_name
      FROM iot.bench_events
      WHERE device_mac IN (SELECT device_mac FROM matched) AND device_name IS NOT NULL
      ORDER BY device_mac, at DESC
    ),
    last_result AS MATERIALIZED (
      SELECT DISTINCT ON (device_mac) device_mac, outcome_overall, at AS last_tested_at
      FROM iot.bench_events
      WHERE device_mac IN (SELECT device_mac FROM matched) AND type = 'run.finished'
      ORDER BY device_mac, at DESC
    ),
    run_counts AS MATERIALIZED (
      SELECT device_mac, COUNT(DISTINCT run_id) AS runs
      FROM iot.bench_events
      WHERE device_mac IN (SELECT device_mac FROM matched) AND type = 'run.started'
      GROUP BY device_mac
    )
    SELECT
      m.device_mac,
      dn.device_name,
      lr.last_tested_at,
      COALESCE(rc.runs, 0) AS runs,
      lr.outcome_overall AS last_result
    FROM matched m
    LEFT JOIN device_name_latest dn USING (device_mac)
    LEFT JOIN last_result lr USING (device_mac)
    LEFT JOIN run_counts rc USING (device_mac)
    ORDER BY lr.last_tested_at DESC NULLS LAST
    LIMIT 20
  `, [like]);
  return rows;
}
