-- =============================================================================
-- live_aeration schema migration (idempotent)
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS live_aeration;

-- =============================================================================
-- ENUMS
-- =============================================================================

DO $$ BEGIN
  CREATE TYPE live_aeration.do_rule_condition AS ENUM (
    'less_than',
    'less_than_equal',
    'greater_than',
    'greater_than_equal',
    'between'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE live_aeration.slot_mode AS ENUM (
    'all_on',
    'custom',
    'do_based',
    'config'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- =============================================================================
-- AERATION CONFIGS (e.g. 50%)
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.aeration_configs (
  id         SERIAL      PRIMARY KEY,
  farm_id    VARCHAR     NOT NULL,
  name       VARCHAR     NOT NULL,
  sequence   integer[]   NOT NULL DEFAULT ARRAY[]::integer[],
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_aeration_configs_farm_id
  ON live_aeration.aeration_configs (farm_id);

-- =============================================================================
-- DO RULES
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.do_rules (
  id         SERIAL                          PRIMARY KEY,
  farm_id    VARCHAR                         NOT NULL,
  name       VARCHAR                         NOT NULL,
  condition  live_aeration.do_rule_condition NOT NULL,
  value      NUMERIC(5,2)                    NULL,
  min_value  NUMERIC(5,2)                    NULL,
  max_value  NUMERIC(5,2)                    NULL,
  sequence   integer[]                       NOT NULL DEFAULT ARRAY[]::integer[],
  created_at TIMESTAMPTZ                     DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ,

  CONSTRAINT chk_do_rule_values CHECK (
    (condition = 'between'
      AND min_value IS NOT NULL
      AND max_value IS NOT NULL
      AND value IS NULL)
    OR
    (condition <> 'between'
      AND value IS NOT NULL
      AND min_value IS NULL
      AND max_value IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_do_rules_farm_id
  ON live_aeration.do_rules (farm_id);

-- =============================================================================
-- AERATION TEMPLATES
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.aeration_templates (
  id         SERIAL      PRIMARY KEY,
  farm_id    VARCHAR     NOT NULL,
  name       VARCHAR     NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_aeration_templates_farm_id
  ON live_aeration.aeration_templates (farm_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_aeration_templates_farm_name
  ON live_aeration.aeration_templates (farm_id, name);

-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS live_aeration.aeration_template_slots (
  id          SERIAL  PRIMARY KEY,
  template_id INTEGER NOT NULL REFERENCES live_aeration.aeration_templates (id),
  start_time  INTEGER NOT NULL CHECK (start_time >= 0 AND start_time <= 1440),
  end_time    INTEGER NOT NULL CHECK (end_time   >= 0 AND end_time   <= 1440)
);

CREATE INDEX IF NOT EXISTS idx_aeration_template_slots_template_id
  ON live_aeration.aeration_template_slots (template_id);

-- =============================================================================
-- ROUTINE TEMPLATES
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_templates (
  id            SERIAL      PRIMARY KEY,
  farm_id       VARCHAR     NOT NULL,
  pond_id       VARCHAR     NOT NULL,
  pond_name     VARCHAR     NOT NULL,
  template_id   INTEGER     NULL REFERENCES live_aeration.aeration_templates (id),
  template_name VARCHAR     NULL,
  is_do_based   BOOLEAN     NOT NULL DEFAULT FALSE,
  start_date    DATE        NOT NULL,
  end_date      DATE        NULL,
  user_id       VARCHAR     NULL,
  user_name     VARCHAR     NULL,
  created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_routine_templates_farm_id
  ON live_aeration.routine_templates (farm_id);

CREATE INDEX IF NOT EXISTS idx_routine_templates_farm_pond
  ON live_aeration.routine_templates (farm_id, pond_id);

CREATE INDEX IF NOT EXISTS idx_routine_templates_pond_date
  ON live_aeration.routine_templates (pond_id, start_date);

-- -----------------------------------------------------------------------------
-- Slot data convention:
--   is_do_based ON  → 1 slot: start=0, end=1440, mode=do_based, do_rule_ids=[...]
--   is_do_based OFF → N slots each with their own start/end/mode
--
--   mode=all_on   → sequence={},      do_rule_ids={},    aeration_config_id=null
--   mode=custom   → sequence={1,2,4}, do_rule_ids={},    aeration_config_id=null
--   mode=do_based → sequence={},      do_rule_ids={3,7}, aeration_config_id=null
--   mode=config   → sequence={},      do_rule_ids={},    aeration_config_id=42
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS live_aeration.routine_template_slots (
  id                  SERIAL                  PRIMARY KEY,
  routine_template_id INTEGER                 NOT NULL REFERENCES live_aeration.routine_templates (id),
  start_time          INTEGER                 NOT NULL CHECK (start_time >= 0 AND start_time <= 1440),
  end_time            INTEGER                 NOT NULL CHECK (end_time   >= 0 AND end_time   <= 1440),
  mode                live_aeration.slot_mode NOT NULL DEFAULT 'all_on',
  sequence            integer[]               NOT NULL DEFAULT ARRAY[]::integer[],
  do_rule_ids         integer[]               NOT NULL DEFAULT ARRAY[]::integer[],
  aeration_config_id  INTEGER                 NULL REFERENCES live_aeration.aeration_configs (id),

  CONSTRAINT chk_routine_slot_mode CHECK (
    (mode = 'all_on'   AND sequence = '{}' AND do_rule_ids = '{}' AND aeration_config_id IS NULL)
    OR (mode = 'custom'   AND cardinality(sequence) > 0 AND do_rule_ids = '{}' AND aeration_config_id IS NULL)
    OR (mode = 'do_based' AND sequence = '{}' AND cardinality(do_rule_ids) > 0 AND aeration_config_id IS NULL)
    OR (mode = 'config'   AND sequence = '{}' AND do_rule_ids = '{}' AND aeration_config_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_routine_slots_routine_id
  ON live_aeration.routine_template_slots (routine_template_id);

-- =============================================================================
-- ROUTINE TEMPLATE DAILY
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_template_daily (
  id                    SERIAL      PRIMARY KEY,
  routine_template_id   INTEGER     NULL REFERENCES live_aeration.routine_templates (id),
  farm_id               VARCHAR     NOT NULL,
  pond_id               VARCHAR     NOT NULL,
  pond_name             VARCHAR     NOT NULL,
  template_id           INTEGER     NULL REFERENCES live_aeration.aeration_templates (id),
  template_name         VARCHAR     NULL,
  date                  DATE        NOT NULL,
  is_do_based           BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_routine_daily_pond_date
  ON live_aeration.routine_template_daily (pond_id, date);

CREATE INDEX IF NOT EXISTS idx_routine_daily_farm_id
  ON live_aeration.routine_template_daily (farm_id);

CREATE INDEX IF NOT EXISTS idx_routine_daily_farm_date
  ON live_aeration.routine_template_daily (farm_id, date);

-- =============================================================================
-- ROUTINE TEMPLATE DAILY SLOTS
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_template_daily_slots (
  id                        SERIAL                  PRIMARY KEY,
  routine_template_daily_id INTEGER                 NOT NULL REFERENCES live_aeration.routine_template_daily (id),
  start_time                INTEGER                 NOT NULL CHECK (start_time >= 0 AND start_time <= 1440),
  end_time                  INTEGER                 NOT NULL CHECK (end_time   >= 0 AND end_time   <= 1440),
  mode                      live_aeration.slot_mode NOT NULL DEFAULT 'all_on',
  sequence                  integer[]               NOT NULL DEFAULT ARRAY[]::integer[],
  do_rule_ids               integer[]               NOT NULL DEFAULT ARRAY[]::integer[],
  aeration_config_id        INTEGER                 NULL REFERENCES live_aeration.aeration_configs (id)
);

CREATE INDEX IF NOT EXISTS idx_routine_daily_slots_daily_id
  ON live_aeration.routine_template_daily_slots (routine_template_daily_id);

-- =============================================================================
-- SNAPSHOT: aeration_config (one per slot, mode = config)
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_daily_slot_config_snapshot (
  id                 SERIAL    PRIMARY KEY,
  daily_slot_id      INTEGER   NOT NULL UNIQUE REFERENCES live_aeration.routine_template_daily_slots (id),
  aeration_config_id INTEGER   NOT NULL,
  name               VARCHAR   NOT NULL,
  sequence           integer[] NOT NULL DEFAULT ARRAY[]::integer[]
);

CREATE INDEX IF NOT EXISTS idx_daily_slot_config_snap_slot_id
  ON live_aeration.routine_daily_slot_config_snapshot (daily_slot_id);

-- =============================================================================
-- SNAPSHOT: do_rules (one row per rule per slot, mode = do_based)
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_daily_slot_do_rule_snapshot (
  id            SERIAL                          PRIMARY KEY,
  daily_slot_id INTEGER                         NOT NULL REFERENCES live_aeration.routine_template_daily_slots (id),
  do_rule_id    INTEGER                         NOT NULL,
  condition     live_aeration.do_rule_condition NOT NULL,
  value         NUMERIC(5,2)                    NULL,
  min_value     NUMERIC(5,2)                    NULL,
  max_value     NUMERIC(5,2)                    NULL,
  sequence      integer[]                       NOT NULL DEFAULT ARRAY[]::integer[]
);

CREATE INDEX IF NOT EXISTS idx_daily_slot_do_rule_snap_slot_id
  ON live_aeration.routine_daily_slot_do_rule_snapshot (daily_slot_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_slot_do_rule_snap
  ON live_aeration.routine_daily_slot_do_rule_snapshot (daily_slot_id, do_rule_id);

-- =============================================================================
-- CURRENT RUNNING ROUTINE
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.current_running_routine (
  id                        SERIAL      PRIMARY KEY,
  pond_id                   VARCHAR     NOT NULL,
  farm_id                   VARCHAR     NOT NULL,
  pond_name                 VARCHAR     NOT NULL,
  date                      DATE        NOT NULL,
  routine_template_daily_id INTEGER     NOT NULL REFERENCES live_aeration.routine_template_daily (id),
  created_at                TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at                TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_current_running_routine_pond_date
  ON live_aeration.current_running_routine (pond_id, date);

CREATE INDEX IF NOT EXISTS idx_current_running_routine_farm_id
  ON live_aeration.current_running_routine (farm_id);

CREATE INDEX IF NOT EXISTS idx_current_running_routine_farm_date
  ON live_aeration.current_running_routine (farm_id, date);

-- =============================================================================
-- ROUTINE LOGS (append-only audit trail)
-- =============================================================================

CREATE TABLE IF NOT EXISTS live_aeration.routine_logs (
  id         SERIAL      PRIMARY KEY,
  mode       VARCHAR     NOT NULL,
  pond_id    VARCHAR     NOT NULL,
  farm_id    VARCHAR     NOT NULL,
  user_id    VARCHAR     NOT NULL,
  user_name  VARCHAR     NOT NULL,
  date       DATE        NOT NULL,
  action     VARCHAR     NOT NULL,
  data       JSONB       NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_routine_logs_pond_date
  ON live_aeration.routine_logs (pond_id, date);

CREATE INDEX IF NOT EXISTS idx_routine_logs_farm_date
  ON live_aeration.routine_logs (farm_id, date);

CREATE INDEX IF NOT EXISTS idx_routine_logs_user_id
  ON live_aeration.routine_logs (user_id);