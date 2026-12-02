/**
 * migrate-iot-feeder-data.js
 *
 * Migrates IoT feeder and alert data for a specific farm from the nextvue
 * production server (SOURCE) to the omarsa server (DESTINATION).
 *
 * Steps:
 *   1. Fetch pondIds for the farm from source Neo4j
 *   2. iot.feeder_readings                   ← filtered by farm_id + last 3 months (INSERT, no dedup constraint)
 *   3. iot.feeder_readings_timewise_agg      ← filtered by farm_id (ON CONFLICT unique_time_window)
 *   4. iot.feeder_readings_timewise_agg_sync ← filtered by pondIds (INSERT, no dedup constraint)
 *   5. bo.monitoring_alerts                  ← filtered by farm_id; destination assigns fresh id
 *   6. live_feed.*  (feed templates, routines, daily routines, hydrophone controls, logs)
 *                                            ← filtered by farm_id/pondIds; destination assigns
 *                                              fresh ids, FKs rewritten via id maps (see migrateWithNewIds)
 *   7. iom.*        (monitoring alarms + resolutions/findings/solutions/attachments)
 *                                            ← filtered by farm_id; same fresh-id + FK-remap approach
 *
 * All values loaded from .env — just run:
 *   node scripts/migrate-iot-feeder-data.js
 */

import 'dotenv/config';
import Pool from 'pg-pool';
import neo4j from 'neo4j-driver';

const BATCH_SIZE = 500;

// ---------------------------------------------------------------------------
// Config — loaded from .env
// ---------------------------------------------------------------------------
const FARM_ID = process.env.MIGRATION_FARM_ID;

if (!FARM_ID) {
    console.error('ERROR: MIGRATION_FARM_ID is not set in .env');
    process.exit(1);
}

const srcConfig = {
    user:     process.env.SOURCE_PG_USER,
    password: process.env.SOURCE_PG_PASSWORD,
    host:     process.env.SOURCE_PG_HOST,
    port:     parseInt(process.env.SOURCE_PG_PORT),
    database: process.env.SOURCE_PG_DATABASE,
    ssl: false,
};

const dstConfig = {
    user:     process.env.DEST_PG_USER,
    password: process.env.DEST_PG_PASSWORD,
    host:     process.env.DEST_PG_HOST,
    port:     parseInt(process.env.DEST_PG_PORT),
    database: process.env.DEST_PG_DATABASE,
    ssl: false,
};

const neoHost     = process.env.SOURCE_NEO_HOST;
const neoUser     = process.env.SOURCE_NEO_USER;
const neoPassword = process.env.SOURCE_NEO_PASSWORD;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function fetchRows(client, query, params = []) {
    const { rows } = await client.query(query, params);
    return rows;
}

async function batchUpsert(destClient, rows, upsertFn, label) {
    if (!rows.length) {
        console.log(`  [${label}] No rows found — skipping.`);
        return 0;
    }
    console.log(`  [${label}] ${rows.length} rows to insert...`);
    let total = 0;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE);
        await upsertFn(destClient, batch);
        total += batch.length;
        process.stdout.write(`\r  [${label}] ${total}/${rows.length} rows upserted...`);
    }
    console.log(`\r  [${label}] ✓ Done — ${rows.length} rows total.         `);
    return rows.length;
}

// Generic helper for tables keyed by a serial `id` PK that is NOT safe to
// carry over as-is: these serial sequences are shared across every farm on
// the destination server, so a source id could already belong to a
// completely different farm's row there. Instead the destination always
// assigns a fresh id (RETURNING id), and this returns a Map of
// sourceId -> destinationId so child tables can rewrite their foreign keys
// before inserting (see `remapRow`). No deletes, no ON CONFLICT — plain
// inserts only, since a fresh id can never collide.
async function migrateWithNewIds(src, dest, { schema, table, columns, where, params, label, remapRow }) {
    const colList = columns.join(', ');
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(',');

    const rows = await fetchRows(src,
        `SELECT id, ${colList} FROM ${schema}.${table} WHERE ${where} ORDER BY id`,
        params);

    const idMap = new Map();
    if (!rows.length) {
        console.log(`  [${label}] No rows found — skipping.`);
        return idMap;
    }
    console.log(`  [${label}] ${rows.length} rows to insert...`);

    let total = 0;
    for (const r of rows) {
        const row = remapRow ? remapRow(r) : r;
        const { rows: [inserted] } = await dest.query(
            `INSERT INTO ${schema}.${table} (${colList}) VALUES (${placeholders}) RETURNING id`,
            columns.map(c => row[c])
        );
        idMap.set(r.id, inserted.id);
        total++;
        if (total % 50 === 0 || total === rows.length) {
            process.stdout.write(`\r  [${label}] ${total}/${rows.length} rows inserted...`);
        }
    }
    console.log(`\r  [${label}] ✓ Done — ${rows.length} rows total.         `);
    return idMap;
}

// Looks up a foreign key value in an id map, passing through NULL untouched.
function mapFk(map, sourceId) {
    return sourceId == null ? null : (map.get(sourceId) ?? null);
}

// jsonb columns must be explicitly JSON.stringify'd before binding as a
// query parameter. node-postgres auto-serializes plain JS objects to JSON,
// but serializes JS Arrays using Postgres array-literal syntax ({a,b,c})
// instead — which corrupts a jsonb column whose stored value happens to be
// a JSON array (e.g. iot.feeder_readings.fault_codes), producing
// "invalid input syntax for type json" on insert.
function toJsonb(value) {
    return value == null ? null : JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// Step 1: Get pondIds for the farm from source Neo4j
// ---------------------------------------------------------------------------
async function getPondIdsFromNeo4j(farmId) {
    const driver = neo4j.driver(neoHost, neo4j.auth.basic(neoUser, neoPassword), {
        disableLosslessIntegers: true,
    });
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
             RETURN collect(DISTINCT p.id) AS pondIds`,
            { farmId }
        );
        const pondIds = result.records[0]?.get('pondIds') ?? [];
        return pondIds.filter(Boolean);
    } finally {
        await session.close();
        await driver.close();
    }
}

// ---------------------------------------------------------------------------
// Step 2: iot.feeder_readings
//   Filtered by farm_id, limited to the last 3 months (this table is high
//   volume and older readings aren't needed on the destination). No unique
//   constraint, so plain INSERT.
// ---------------------------------------------------------------------------
const FEEDER_READINGS_COLUMNS = [
    'device_id', 'rssi', 'epoch', 'epoch_date', 'feeder_location_id', 'pond_id',
    'hydrophone_location_id', 'hydrophone_device_id', 'frame_type', 'seq_no', 'lat', 'lng',
    'offset_time', 'operation_mode', 'each_spin_feed', 'rotations_per_dose', 'feed_interval',
    'till_what_time', 'feeder_status', 'feed_dispensed', 'grams_per_rotation', 'fdc_fault',
    'systemfault', 'created_at', 'today_dispensed_feed', 'dispense_rate', 'controlled_by',
    'fds_state', 'pond_slot_id', 'feeder_slot_id', 'schedule_id', 'total_feed', 'start_time',
    'end_time', 'dispensed_spin_feed', 'with_feed_current', 'without_feed_current',
    'slot_dispensed_feed', 'frame_info', 'zone_id', 'fdc_fw_version',
    'wifi_ssid', 'wifi_cred_mode', 'router_mac', 'default_bssid', 'is_fw_updated', 'fw_version',
    'device_type', 'motor_type', 'time_source', 'tz', 'tz_hour', 'tz_min', 'time_in_min',
    'day', 'last_reset_day', 'farm_id', 'satellite_count', 'is_reboot', 'get_cfg_rsn',
    'batt_volt', 'min_volt', 'live_curr', 'spinner_motor_rpm', 'desired_auger_rotations',
    'actual_auger_rotations', 'auger_on_time', 'max_cycle_time', 'backup_feed', 'max_feed_limit',
    'battery_state', 'config_ver', 'routine_ver', 'feed_start_time', 'feed_stop_time',
    'max_day_feed', 'is_slot_act', 'is_sch_act', 'feed_rate', 'fdc_stop_reason',
    'fdc_com_flt_cnt', 'fdc_com_flt_rsn', 'config_status', 'routine_status', 'fdc_rst_trig_rsn',
    'fdc_restart_reason', 'fds_flt_rst_cnt', 'spnr_flt', 'agr_flt', 'fault_codes', 'is_history',
];

// This table has no primary key and can hold millions of rows across 3
// months, so it's paged from the source (LIMIT/OFFSET, BATCH_SIZE rows at a
// time) instead of pulling the whole result set into memory before
// inserting. Each page is fetched, inserted, then the next page is fetched.
export async function migrateFeederReadings(src, dest, farmId) {
    const colList = FEEDER_READINGS_COLUMNS.join(', ');
    const placeholders = FEEDER_READINGS_COLUMNS.map((_, i) => `$${i + 1}`).join(',');
    const label = 'feeder_readings';

    let offset = 0;
    let total = 0;
    for (;;) {
        const rows = await fetchRows(src,
            `SELECT ${colList}
             FROM iot.feeder_readings
             WHERE farm_id = $1
               AND epoch_date >= NOW() - INTERVAL '3 months'
             ORDER BY epoch_date, device_id
             LIMIT $2 OFFSET $3`,
            [farmId, BATCH_SIZE, offset]);

        if (!rows.length) break;

        for (const r of rows) {
            await dest.query(
                `INSERT INTO iot.feeder_readings (${colList}) VALUES (${placeholders})`,
                FEEDER_READINGS_COLUMNS.map(c => c === 'fault_codes' ? toJsonb(r[c]) : r[c])
            );
        }

        total += rows.length;
        offset += rows.length;
        process.stdout.write(`\r  [${label}] ${total} rows migrated...`);

        if (rows.length < BATCH_SIZE) break;
    }

    if (total === 0) {
        console.log(`  [${label}] No rows found — skipping.`);
    } else {
        console.log(`\r  [${label}] ✓ Done — ${total} rows total.         `);
    }
    return total;
}

// ---------------------------------------------------------------------------
// Step 3: iot.feeder_readings_timewise_agg
//   Filtered by farm_id. Has unique_time_window constraint — use ON CONFLICT
// ---------------------------------------------------------------------------
export async function migrateFeederReadingsTimewiseAgg(src, dest, farmId) {
    const rows = await fetchRows(src,
        `SELECT tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
                dispensed_feed, total_feed, date, slot_id, mode, zone_id,
                mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
                created_at, updated_at
         FROM iot.feeder_readings_timewise_agg
         WHERE farm_id = $1
         ORDER BY date`,
        [farmId]);

    return batchUpsert(dest, rows, async (client, batch) => {
        for (const r of batch) {
            await client.query(`
                INSERT INTO iot.feeder_readings_timewise_agg (
                    tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
                    dispensed_feed, total_feed, date, slot_id, mode, zone_id,
                    mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
                    created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
                ON CONFLICT ON CONSTRAINT unique_time_window DO UPDATE SET
                    tenant_id          = EXCLUDED.tenant_id,
                    farm_id            = EXCLUDED.farm_id,
                    pond_name          = EXCLUDED.pond_name,
                    feed_type          = EXCLUDED.feed_type,
                    dispensed_feed     = EXCLUDED.dispensed_feed,
                    total_feed         = EXCLUDED.total_feed,
                    zone_id            = EXCLUDED.zone_id,
                    mode_start_time    = EXCLUDED.mode_start_time,
                    mode_end_time      = EXCLUDED.mode_end_time,
                    schedule_start_time = EXCLUDED.schedule_start_time,
                    schedule_end_time  = EXCLUDED.schedule_end_time,
                    updated_at         = EXCLUDED.updated_at
            `, [
                r.tenant_id, r.farm_id, r.pond_id, r.pond_name, r.feeder_location_id, r.feed_type,
                r.dispensed_feed, r.total_feed, r.date, r.slot_id, r.mode, r.zone_id,
                r.mode_start_time, r.mode_end_time, r.schedule_start_time, r.schedule_end_time,
                r.created_at, r.updated_at,
            ]);
        }
    }, 'feeder_readings_timewise_agg');
}

// ---------------------------------------------------------------------------
// Step 4: iot.feeder_readings_timewise_agg_sync
//   Mirror of timewise_agg — DELETE existing rows for pondIds, then INSERT
// ---------------------------------------------------------------------------
export async function migrateFeederReadingsTimewiseAggSync(src, dest, pondIds) {
    if (!pondIds.length) { console.log('  [feeder_readings_timewise_agg_sync] No pondIds — skipping.'); return 0; }

    // console.log(`  [feeder_readings_timewise_agg_sync] Deleting existing rows on destination for ${pondIds.length} ponds...`);
    // await dest.query(
    //     'DELETE FROM iot.feeder_readings_timewise_agg_sync WHERE pond_id = ANY($1)',
    //     [pondIds]
    // );

    const rows = await fetchRows(src,
        `SELECT tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
                dispensed_feed, total_feed, date, slot_id, mode, zone_id,
                mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
                created_at, updated_at
         FROM iot.feeder_readings_timewise_agg_sync
         WHERE pond_id = ANY($1)
         ORDER BY date`,
        [pondIds]);

    return batchUpsert(dest, rows, async (client, batch) => {
        for (const r of batch) {
            await client.query(`
                INSERT INTO iot.feeder_readings_timewise_agg_sync (
                    tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
                    dispensed_feed, total_feed, date, slot_id, mode, zone_id,
                    mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
                    created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
            `, [
                r.tenant_id, r.farm_id, r.pond_id, r.pond_name, r.feeder_location_id, r.feed_type,
                r.dispensed_feed, r.total_feed, r.date, r.slot_id, r.mode, r.zone_id,
                r.mode_start_time, r.mode_end_time, r.schedule_start_time, r.schedule_end_time,
                r.created_at, r.updated_at,
            ]);
        }
    }, 'feeder_readings_timewise_agg_sync');
}

// ---------------------------------------------------------------------------
// Step 5: bo.monitoring_alerts
//   Filtered by farm_id. Same collision risk as the tables below — `id` is a
//   serial shared across every farm on the destination — so it's not carried
//   over; the destination assigns a fresh id via migrateWithNewIds. Nothing
//   else in this script references bo.monitoring_alerts.id, so no remap needed.
// ---------------------------------------------------------------------------
export async function migrateMonitoringAlerts(src, dest, farmId) {
    return migrateWithNewIds(src, dest, {
        schema: 'bo', table: 'monitoring_alerts', label: 'monitoring_alerts',
        columns: [
            'device_id', 'sensor_type', 'sensor_location_id', 'sensor_location',
            'farm_id', 'farm_name', 'pond_id', 'pond_name',
            'fault_group', 'fault_cause', 'fault_value', 'fault_occurred_at', 'fault_resolved_at',
            'resolution_reason', 'fault_description', 'category', 'sub_category', 'alert_type',
            'is_resolved', 'resolved_by', 'remarks', 'created_at',
        ],
        where: 'farm_id = $1', params: [farmId],
    });
}

// ---------------------------------------------------------------------------
// Step 6: live_feed schema — feed templates, routines, and their children
//   Migrated in FK dependency order (parents before children). Every table
//   gets a fresh destination id; foreign keys are rewritten via the id maps
//   returned from each parent step. mode_id / feed_type lookups to
//   live_feed.feeder_modes are left unmapped — confirmed identical on both
//   servers. feed_templates is self-referential (parent_template_id), so
//   it's migrated in two passes: insert with parent_template_id NULL, then
//   patch it once every row's new id is known.
// ---------------------------------------------------------------------------
export async function migrateLiveFeedData(src, dest, farmId, pondIds) {
    const feedTypeIdMap = await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'feed_type', label: 'live_feed.feed_type',
        columns: ['farm_id', 'feed_name', 'calibration', 'created_at', 'updated_at'],
        where: 'farm_id = $1', params: [farmId],
    });

    const feedTemplateRows = await fetchRows(src,
        `SELECT id, tenant_id, farm_id, template_name, mode_id, mode, feed_type_id,
                created_at, updated_at, reset_time, parent_template_id, version_number, is_fixed
         FROM live_feed.feed_templates
         WHERE farm_id = $1
         ORDER BY id`,
        [farmId]);

    const feedTemplatesIdMap = new Map();
    if (feedTemplateRows.length) {
        console.log(`  [live_feed.feed_templates] ${feedTemplateRows.length} rows to insert...`);
        for (const r of feedTemplateRows) {
            const { rows: [inserted] } = await dest.query(`
                INSERT INTO live_feed.feed_templates (
                    tenant_id, farm_id, template_name, mode_id, mode, feed_type_id,
                    created_at, updated_at, reset_time, parent_template_id, version_number, is_fixed
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                RETURNING id
            `, [
                r.tenant_id, r.farm_id, r.template_name, r.mode_id, r.mode,
                mapFk(feedTypeIdMap, r.feed_type_id),
                r.created_at, r.updated_at, r.reset_time, null, r.version_number, r.is_fixed,
            ]);
            feedTemplatesIdMap.set(r.id, inserted.id);
        }
        for (const r of feedTemplateRows) {
            if (r.parent_template_id != null) {
                await dest.query(
                    'UPDATE live_feed.feed_templates SET parent_template_id = $1 WHERE id = $2',
                    [mapFk(feedTemplatesIdMap, r.parent_template_id), feedTemplatesIdMap.get(r.id)]
                );
            }
        }
        console.log(`  [live_feed.feed_templates] ✓ Done — ${feedTemplateRows.length} rows total.         `);
    } else {
        console.log('  [live_feed.feed_templates] No rows found — skipping.');
    }

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'feed_template_slots', label: 'live_feed.feed_template_slots',
        columns: ['feed_template_id', 'feed_ratio', 'start_time', 'end_time', 'created_at', 'updated_at'],
        where: 'feed_template_id IN (SELECT id FROM live_feed.feed_templates WHERE farm_id = $1)', params: [farmId],
        remapRow: r => ({ ...r, feed_template_id: mapFk(feedTemplatesIdMap, r.feed_template_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'hydrophone_controlls', label: 'live_feed.hydrophone_controlls',
        columns: [
            'feed_template_id', 'increase_percentage', 'episode_duration', 'break_duration',
            'initial_cycle_spin_duration', 'initial_cycle_interval_duration', 'cycle_threshold',
            'calling_threshold', 'calling_spin_duration', 'calling_interval', 'control_algorithm',
            'created_at', 'updated_at', 'trend_decision_cycles', 'feed_rate_down_percentage',
            'feed_rate_up_percentage', 'control_mode',
        ],
        where: 'feed_template_id IN (SELECT id FROM live_feed.feed_templates WHERE farm_id = $1)', params: [farmId],
        remapRow: r => ({
            ...r,
            feed_template_id: mapFk(feedTemplatesIdMap, r.feed_template_id),
            control_algorithm: toJsonb(r.control_algorithm),
        }),
    });

    const routineTemplateIdMap = await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'routine_template', label: 'live_feed.routine_template',
        columns: [
            'tenant_id', 'farm_id', 'pond_id', 'pond_name', 'zone_id', 'zone_name', 'mode_id', 'mode',
            'level', 'feed_template_id', 'today_dispensed_feed', 'feed_rate', 'esf', 'feed_interval',
            'feed_type_id', 'feed_type', 'start_date', 'end_date', 'created_at', 'updated_at', 'user_id', 'user_name',
        ],
        where: 'farm_id = $1', params: [farmId],
        remapRow: r => ({
            ...r,
            feed_template_id: mapFk(feedTemplatesIdMap, r.feed_template_id),
            feed_type_id: mapFk(feedTypeIdMap, r.feed_type_id),
        }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'routine_hydrophone_controlls', label: 'live_feed.routine_hydrophone_controlls',
        columns: [
            'routine_template_id', 'increase_percentage', 'episode_duration', 'break_duration',
            'initial_cycle_spin_duration', 'initial_cycle_interval_duration', 'cycle_threshold',
            'calling_threshold', 'calling_spin_duration', 'calling_interval', 'control_algorithm',
            'trend_decision_cycles', 'feed_rate_down_percentage', 'feed_rate_up_percentage',
            'created_at', 'updated_at', 'control_mode',
        ],
        where: 'routine_template_id IN (SELECT id FROM live_feed.routine_template WHERE farm_id = $1)', params: [farmId],
        remapRow: r => ({
            ...r,
            routine_template_id: mapFk(routineTemplateIdMap, r.routine_template_id),
            control_algorithm: toJsonb(r.control_algorithm),
        }),
    });

    const routineTemplateDailyIdMap = await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'routine_template_daily', label: 'live_feed.routine_template_daily',
        columns: [
            'routine_template_id', 'tenant_id', 'farm_id', 'pond_id', 'pond_name', 'zone_id', 'zone_name',
            'mode_id', 'mode', 'level', 'feed_template_id', 'feed_rate', 'esf', 'feed_interval', 'feed_type_id',
            'feed_type', 'today_dispensed_feed', 'routine_date', 'created_at', 'updated_at', 'is_active',
            'feed_start_time', 'feed_end_time', 'episode_time', 'break_time', 'is_soft_deleted',
        ],
        where: 'farm_id = $1', params: [farmId],
        remapRow: r => ({
            ...r,
            routine_template_id: mapFk(routineTemplateIdMap, r.routine_template_id),
            feed_template_id: mapFk(feedTemplatesIdMap, r.feed_template_id),
            feed_type_id: mapFk(feedTypeIdMap, r.feed_type_id),
        }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'daily_hydrophone_controlls', label: 'live_feed.daily_hydrophone_controlls',
        columns: [
            'routine_template_daily_id', 'increase_percentage', 'episode_duration', 'break_duration',
            'initial_cycle_spin_duration', 'initial_cycle_interval_duration', 'cycle_threshold',
            'calling_threshold', 'calling_spin_duration', 'calling_interval', 'control_algorithm',
            'created_at', 'updated_at', 'trend_decision_cycles', 'feed_rate_down_percentage',
            'feed_rate_up_percentage', 'control_mode',
        ],
        where: 'routine_template_daily_id IN (SELECT id FROM live_feed.routine_template_daily WHERE farm_id = $1)',
        params: [farmId],
        remapRow: r => ({
            ...r,
            routine_template_daily_id: mapFk(routineTemplateDailyIdMap, r.routine_template_daily_id),
            control_algorithm: toJsonb(r.control_algorithm),
        }),
    });

    const dailyRoutineSlotsIdMap = await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'daily_routine_slots', label: 'live_feed.daily_routine_slots',
        columns: [
            'tenant_id', 'farm_id', 'pond_id', 'zone_id', 'level', 'routine_template_daily_id',
            'start_time', 'end_time', 'total_feed', 'feed_rate', 'esf', 'feed_interval', 'feed_ratio',
            'date', 'created_at', 'updated_at', 'is_active',
        ],
        where: 'farm_id = $1', params: [farmId],
        remapRow: r => ({ ...r, routine_template_daily_id: mapFk(routineTemplateDailyIdMap, r.routine_template_daily_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'daily_routine_feeder_slots', label: 'live_feed.daily_routine_feeder_slots',
        columns: [
            'tenant_id', 'farm_id', 'pond_id', 'pond_name', 'zone_id', 'feeder_location_id',
            'routine_slot_id', 'total_feed', 'esf', 'feed_interval', 'start_time', 'end_time', 'feed_type_id',
            'date', 'created_at', 'updated_at', 'feed_rate', 'feed_start_time', 'feed_end_time',
            'episode_time', 'break_time',
        ],
        where: 'farm_id = $1', params: [farmId],
        remapRow: r => ({
            ...r,
            routine_slot_id: mapFk(dailyRoutineSlotsIdMap, r.routine_slot_id),
            feed_type_id: mapFk(feedTypeIdMap, r.feed_type_id),
        }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'feeder_running_mode', label: 'live_feed.feeder_running_mode',
        columns: [
            'tenant_id', 'farm_id', 'pond_id', 'zone_id', 'feeder_location_id',
            'routine_template_daily_id', 'mode_id', 'mode', 'date', 'created_at', 'updated_at',
        ],
        where: 'farm_id = $1', params: [farmId],
        remapRow: r => ({ ...r, routine_template_daily_id: mapFk(routineTemplateDailyIdMap, r.routine_template_daily_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'live_feed', table: 'routine_logs', label: 'live_feed.routine_logs',
        columns: ['mode', 'level', 'pond_id', 'zone_id', 'user_id', 'user_name', 'date', 'action', 'data', 'created_at'],
        where: 'pond_id = ANY($1)', params: [pondIds],
        remapRow: r => ({ ...r, data: toJsonb(r.data) }),
    });
}

// ---------------------------------------------------------------------------
// Step 7: iom schema — monitoring alarms and their resolutions
//   alarm_type_id / finding_id / solution_id FKs point at lookup tables
//   confirmed identical on both servers, so those are left unmapped; the
//   monitoring_alarm_id / resolution_id chain is rewritten via id maps.
// ---------------------------------------------------------------------------
export async function migrateIomData(src, dest, farmId) {
    const monitoringAlarmsIdMap = await migrateWithNewIds(src, dest, {
        schema: 'iom', table: 'monitoring_alarms', label: 'iom.monitoring_alarms',
        columns: [
            'device_id', 'sensor_type', 'sensor_location_id', 'sensor_location_name',
            'farm_id', 'farm_name', 'pond_id', 'pond_name', 'category', 'sub_category',
            'alarm_type_id', 'alarm_type', 'severity', 'alarm_occurred_at', 'fault_value',
            'is_alarm_resolved', 'created_at', 'date', 'epoch', 'alarm_resolved_at',
        ],
        where: 'farm_id = $1', params: [farmId],
    });

    const alarmResolutionsIdMap = await migrateWithNewIds(src, dest, {
        schema: 'iom', table: 'alarm_resolutions', label: 'iom.alarm_resolutions',
        columns: ['monitoring_alarm_id', 'catalog_helpful', 'closed_via', 'notes', 'resolution_updated_by', 'resolution_updated_at'],
        where: 'monitoring_alarm_id IN (SELECT id FROM iom.monitoring_alarms WHERE farm_id = $1)',
        params: [farmId],
        remapRow: r => ({ ...r, monitoring_alarm_id: mapFk(monitoringAlarmsIdMap, r.monitoring_alarm_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'iom', table: 'alarm_resolution_findings', label: 'iom.alarm_resolution_findings',
        columns: ['resolution_id', 'finding_id', 'custom_finding'],
        where: `resolution_id IN (
            SELECT id FROM iom.alarm_resolutions WHERE monitoring_alarm_id IN (
                SELECT id FROM iom.monitoring_alarms WHERE farm_id = $1
            )
        )`,
        params: [farmId],
        remapRow: r => ({ ...r, resolution_id: mapFk(alarmResolutionsIdMap, r.resolution_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'iom', table: 'alarm_resolution_solutions', label: 'iom.alarm_resolution_solutions',
        columns: ['resolution_id', 'solution_id', 'custom_solution'],
        where: `resolution_id IN (
            SELECT id FROM iom.alarm_resolutions WHERE monitoring_alarm_id IN (
                SELECT id FROM iom.monitoring_alarms WHERE farm_id = $1
            )
        )`,
        params: [farmId],
        remapRow: r => ({ ...r, resolution_id: mapFk(alarmResolutionsIdMap, r.resolution_id) }),
    });

    await migrateWithNewIds(src, dest, {
        schema: 'iom', table: 'alarm_resolution_attachments', label: 'iom.alarm_resolution_attachments',
        columns: ['resolution_id', 'file_name', 'file_url', 'uploaded_by', 'created_at'],
        where: `resolution_id IN (
            SELECT id FROM iom.alarm_resolutions WHERE monitoring_alarm_id IN (
                SELECT id FROM iom.monitoring_alarms WHERE farm_id = $1
            )
        )`,
        params: [farmId],
        remapRow: r => ({ ...r, resolution_id: mapFk(alarmResolutionsIdMap, r.resolution_id) }),
    });
}

// ---------------------------------------------------------------------------
// Exported migration function
// ---------------------------------------------------------------------------
/**
 * Migrate all IoT feeder + alert data for a farm from source to destination.
 *
 * @param {string} farmId
 * @param {{ user, password, host, port, database, ssl }} srcPgConfig
 * @param {{ user, password, host, port, database, ssl }} dstPgConfig
 */
export async function migrateIotFeederData(farmId, srcPgConfig, dstPgConfig) {
    console.log('=== IoT Feeder Data Migration ===');
    console.log(`    Farm ID : ${farmId}`);
    console.log(`    Source  : ${srcPgConfig.user}@${srcPgConfig.host}:${srcPgConfig.port}/${srcPgConfig.database}`);
    console.log(`    Dest    : ${dstPgConfig.user}@${dstPgConfig.host}:${dstPgConfig.port}/${dstPgConfig.database}`);
    console.log(`    Neo4j   : ${neoHost}\n`);

    // Step 1 — get pondIds from Neo4j
    console.log('Step 1/7: Fetching pondIds from source Neo4j...');
    const pondIds = await getPondIdsFromNeo4j(farmId);
    if (!pondIds.length) {
        console.error(`ERROR: No ponds found for farm "${farmId}" in Neo4j. Aborting.`);
        process.exit(1);
    }
    console.log(`         → ${pondIds.length} ponds: ${pondIds.join(', ')}\n`);

    const srcPool = new Pool({ ...srcPgConfig, max: 3 });
    const dstPool = new Pool({ ...dstPgConfig, max: 3 });

    // A dropped connection mid-migration used to crash the whole process
    // (unhandled 'error' event on a single long-lived client). Querying
    // through the pool instead of a checked-out client means each query
    // independently borrows/returns a connection, so one dead socket only
    // fails that one query — and idle-client errors get logged instead of
    // taking down the process.
    srcPool.on('error', err => console.error('[srcPool] connection error:', err.message));
    dstPool.on('error', err => console.error('[dstPool] connection error:', err.message));

    const src = srcPool;
    const dst = dstPool;

    try {
        console.log('Step 2/7: Migrating iot.feeder_readings...');
        await migrateFeederReadings(src, dst, farmId);

        // console.log('Step 3/7: Migrating iot.feeder_readings_timewise_agg...');
        // await migrateFeederReadingsTimewiseAgg(src, dst, farmId);

        // console.log('Step 4/7: Migrating iot.feeder_readings_timewise_agg_sync...');
        // await migrateFeederReadingsTimewiseAggSync(src, dst, pondIds);

        // console.log('Step 5/7: Migrating bo.monitoring_alerts...');
        // await migrateMonitoringAlerts(src, dst, farmId);

        // console.log('Step 6/7: Migrating live_feed schema...');
        // await migrateLiveFeedData(src, dst, farmId, pondIds);

        // console.log('Step 7/7: Migrating iom schema...');
        // await migrateIomData(src, dst, farmId);

        // console.log('\n✅ Migration completed successfully!');

    } finally {
        await srcPool.end();
        await dstPool.end();
    }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
// migrateIotFeederData(FARM_ID, srcConfig, dstConfig).catch(err => {
//     console.error('\n❌ Migration failed:', err.message);
//     console.error(err);
//     process.exit(1);
// });
