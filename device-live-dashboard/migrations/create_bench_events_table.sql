-- ============================================================
--  FeedMon Bench API — append-only event store (schema version 1)
--  Every event the bench tablets post lands here, immutably.
--  All read-side views (live board, device history, run detail,
--  stage/daily stats) are derived from this table at query time.
-- ============================================================

CREATE TABLE iot.bench_events
(
    event_id                text NOT NULL,               -- runId#seq, derived by the tablet
    run_id                  text NOT NULL,
    seq                     integer NOT NULL,
    type                    text NOT NULL,               -- run.started | stage.started | stage.finished | run.heartbeat | run.finished
    at                      timestamptz NOT NULL,         -- when the tablet recorded the event; hypertable partitioning column
    sent_at                 timestamptz,                  -- when the batch containing it was POSTed

    device_mac              text NOT NULL,                -- canonical lowercase, colon separated
    device_name             text,
    device_ip               text,
    device_firmware         text,

    bench_id                text,
    app_version             text,

    operator_id             text,
    operator_name           text,

    batch_sheet             text,
    batch_device_name       text,
    batch_controller_serial text,

    -- run.started only
    run_planned_stages      integer,

    -- stage.started / stage.finished
    stage_id                text,
    stage_number            text,
    stage_step_label        text,
    stage_title             text,
    stage_report_key        text,
    stage_blocking          boolean,
    stage_interactive       boolean,
    stage_status            text,
    stage_summary           text,
    stage_attempts          integer,
    stage_started_at        timestamptz,
    stage_finished_at       timestamptz,
    stage_duration_ms       bigint,

    -- run.heartbeat
    progress_stage_id       text,
    progress_number         text,
    progress_completed      integer,
    progress_planned        integer,
    progress_state          text,       -- running | awaitingInput | stoppedOnFailure

    -- run.finished
    outcome_state           text,       -- completed | abandoned
    outcome_overall         text,       -- PASS | FAIL
    outcome_passed          integer,
    outcome_warned          integer,
    outcome_failed          integer,
    outcome_skipped         integer,
    outcome_not_reached     integer,
    outcome_stages_planned  integer,
    outcome_stages_reached  integer,
    outcome_duration_ms     bigint,
    outcome_artifact_csv    text,
    outcome_artifact_log    text,
    outcome_artifact_audio  text,

    raw                     jsonb NOT NULL,               -- full original event, for fields not broken out above
    created_at              timestamptz NOT NULL DEFAULT now(),

    -- TimescaleDB requires every unique index on a hypertable to include the
    -- partitioning column, so the natural key is (event_id, at) rather than
    -- event_id alone. at is derived from the same source event as event_id,
    -- so a resend of the same logical event always carries the same pair —
    -- idempotency on event_id is preserved in practice.
    PRIMARY KEY (event_id, at)
);

SELECT create_hypertable('iot.bench_events', by_range('at'), migrate_data := true);

-- event_id lookups (e.g. ON CONFLICT) use this as a leading-column prefix of the PK.
-- Rebuilding one run in execution order.
CREATE INDEX IF NOT EXISTS idx_bench_events_run_seq
    ON iot.bench_events (run_id, seq);

-- Per-unit history — the query the device page runs on every load.
CREATE INDEX IF NOT EXISTS idx_bench_events_mac_at
    ON iot.bench_events (device_mac, at DESC);

-- Stage aggregates (stats/stages, device stage rollups).
CREATE INDEX IF NOT EXISTS idx_bench_events_stage
    ON iot.bench_events (stage_id, type) WHERE stage_id IS NOT NULL;

-- Live board / run listing: latest event per run.
CREATE INDEX IF NOT EXISTS idx_bench_events_run_type_at
    ON iot.bench_events (run_id, type, at DESC);
