-- ============================================================
--  FeedMon Manager Admin API — operation records (schema version 1)
--  One immutable row per unit per operation, upserted on operation_id.
--  The device list, unit history and daily report are all derived
--  from this table at query time — there is no separate device table.
-- ============================================================

CREATE TABLE IF NOT EXISTS iot.feedmon_manager_operations
(
    operation_id             text PRIMARY KEY,          -- built by the phone from mac + startedAt + kind; the idempotency key
    mac                      text NOT NULL,             -- canonical: aa:bb:cc:dd:ee:ff, lowercase, colon separated
    kind                     text NOT NULL,             -- firmware_update | wifi_add | ... ; additive — unknown kinds are stored, never rejected
    status                   text NOT NULL,             -- success | failed | abandoned
    performed_by_id          text NOT NULL,             -- the signed-in account; stable across shifts and phones
    performed_by_name        text,
    performed_by_employee_id text,
    started_at               timestamptz NOT NULL,
    finished_at              timestamptz NOT NULL,      -- when the work happened, never when the server heard about it
    device_name              text,                      -- name / ip / firmware as they were at the time
    device_ip                text,
    device_firmware          text,
    summary                  text,                      -- what the technician saw, verbatim; display only, never parsed for outcome
    details                  jsonb,                     -- free-form, per kind; stored without interpretation
    output                   text,                      -- trailing console output, capped at 8 KB by the API; omitted on success
    received_at              timestamptz NOT NULL DEFAULT now(),  -- when this POST actually arrived
    created_at               timestamptz NOT NULL DEFAULT now()
);

-- Per-unit history — the query the unit page runs on every load.
CREATE INDEX IF NOT EXISTS idx_feedmon_manager_operations_mac_finished
    ON iot.feedmon_manager_operations (mac, finished_at DESC);

-- Operation list / daily report window scans, newest first.
CREATE INDEX IF NOT EXISTS idx_feedmon_manager_operations_finished
    ON iot.feedmon_manager_operations (finished_at DESC);

-- Filterable list facets.
CREATE INDEX IF NOT EXISTS idx_feedmon_manager_operations_kind
    ON iot.feedmon_manager_operations (kind);

CREATE INDEX IF NOT EXISTS idx_feedmon_manager_operations_status
    ON iot.feedmon_manager_operations (status);

CREATE INDEX IF NOT EXISTS idx_feedmon_manager_operations_performer
    ON iot.feedmon_manager_operations (performed_by_id);
