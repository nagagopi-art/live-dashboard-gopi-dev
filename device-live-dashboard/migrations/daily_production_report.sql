CREATE TABLE IF NOT EXISTS processing_plant.daily_production_aggregates (
    id             SERIAL PRIMARY KEY,
    farm_id        VARCHAR       NOT NULL DEFAULT '',
    report_date    DATE          NOT NULL,

    -- Kg. NUMERIC keeps monthly sums exact; FLOAT would drift.
    day_fresh      NUMERIC(14,2) NOT NULL DEFAULT 0,
    day_frozen     NUMERIC(14,2) NOT NULL DEFAULT 0,
    night_fresh    NUMERIC(14,2) NOT NULL DEFAULT 0,
    night_frozen   NUMERIC(14,2) NOT NULL DEFAULT 0,

    -- Generated, so a stored total can never disagree with its parts.
    day_total      NUMERIC(14,2) GENERATED ALWAYS AS (day_fresh + day_frozen) STORED,
    night_total    NUMERIC(14,2) GENERATED ALWAYS AS (night_fresh + night_frozen) STORED,
    total_fresh    NUMERIC(14,2) GENERATED ALWAYS AS (day_fresh + night_fresh) STORED,
    total_frozen   NUMERIC(14,2) GENERATED ALWAYS AS (day_frozen + night_frozen) STORED,
    gross_total    NUMERIC(14,2) GENERATED ALWAYS AS (day_fresh + day_frozen + night_fresh + night_frozen) STORED,

    -- "HH:mm-HH:mm | HH:mm-HH:mm" (day | night) as used for THIS row.
    shift_timings  VARCHAR(32),
    timezone       VARCHAR(64),
    remark         TEXT,
    day_first_reading   VARCHAR(5),
    day_last_reading    VARCHAR(5),
    night_first_reading VARCHAR(5),
    night_last_reading  VARCHAR(5),

    aggregated_at  TIMESTAMPTZ   DEFAULT CURRENT_TIMESTAMP,
    created_at     TIMESTAMPTZ   DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMPTZ   DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT daily_production_aggregates_farm_date_key UNIQUE (farm_id, report_date)
);
CREATE INDEX IF NOT EXISTS idx_daily_production_aggregates_farm_date
    ON processing_plant.daily_production_aggregates (farm_id, report_date);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'processing_plant'
                  AND table_name   = 'daily_production_aggregates'
                  AND column_name  = 'day_shift_start') THEN

        EXECUTE $upd$
            UPDATE processing_plant.daily_production_aggregates
               SET shift_timings = day_shift_start || '-' || day_shift_end
                                || ' | ' || night_shift_start || '-' || night_shift_end
             WHERE shift_timings IS NULL
               AND day_shift_start   IS NOT NULL AND day_shift_end   IS NOT NULL
               AND night_shift_start IS NOT NULL AND night_shift_end IS NOT NULL
        $upd$;

        ALTER TABLE processing_plant.daily_production_aggregates
            DROP COLUMN IF EXISTS day_shift_start,
            DROP COLUMN IF EXISTS day_shift_end,
            DROP COLUMN IF EXISTS night_shift_start,
            DROP COLUMN IF EXISTS night_shift_end;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'processing_plant'
                  AND table_name   = 'daily_production_remarks') THEN

        EXECUTE $mig$
            UPDATE processing_plant.daily_production_aggregates a
               SET remark = r.remark
              FROM processing_plant.daily_production_remarks r
             WHERE r.farm_id = a.farm_id
               AND r.report_date = a.report_date
               AND a.remark IS NULL
        $mig$;

        DROP TABLE processing_plant.daily_production_remarks;
    END IF;

    DROP INDEX IF EXISTS processing_plant.idx_daily_production_aggregates_incomplete;
END $$;

-- The unattributable-farm sentinel changed from '__ALL__' to '' (empty string).
-- Convert any rows written under the old sentinel and fix the column default.
DO $$
BEGIN
    ALTER TABLE processing_plant.daily_production_aggregates
        ALTER COLUMN farm_id SET DEFAULT '';

    -- '__ALL__' -> '' ; skip a date that already has an '' row, since the
    -- (farm_id, report_date) unique constraint would reject the duplicate.
    UPDATE processing_plant.daily_production_aggregates a
       SET farm_id = ''
     WHERE a.farm_id = '__ALL__'
       AND NOT EXISTS (
           SELECT 1 FROM processing_plant.daily_production_aggregates b
            WHERE b.farm_id = '' AND b.report_date = a.report_date
       );

    DELETE FROM processing_plant.daily_production_aggregates
     WHERE farm_id = '__ALL__';
END $$;
