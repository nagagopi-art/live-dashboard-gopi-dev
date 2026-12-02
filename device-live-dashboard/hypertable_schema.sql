
DO $$
DECLARE
    rec RECORD;
    time_column TEXT;
BEGIN
    FOR rec IN SELECT * FROM timescaledb_information.hypertables LOOP
        -- Get the time column for the current hypertable
        SELECT column_name INTO time_column
        FROM timescaledb_information.dimensions
        WHERE hypertable_name = rec.hypertable_name AND dimension_type = 'Time';

        -- If time_column is still NULL, raise a notice and skip this iteration
        IF time_column IS NULL THEN
            RAISE NOTICE 'No time column found for hypertable: %', rec.hypertable_name;
            CONTINUE; -- Skip to the next iteration
        END IF;


        RAISE NOTICE 'SELECT create_hypertable(''%'' , ''%'' , if_not_exists => TRUE);',
                     rec.hypertable_name, time_column;
    END LOOP;
END $$;