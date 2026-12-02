import { logger } from '../logger.js';
import { pool } from './db_context.js';

export const getReconnectionSummariesByFarm = async ({ farm_id, start_date, end_date }) => {
    const result = await pool.query(
        `SELECT
             s.id,
             s.device_id,
             TO_CHAR(s.date, 'YYYY-MM-DD') AS date,
             s.reported_at,
             s.total_reconnections,
             s.total_wait_states,
             s.longest_downtime_seconds,
             s.average_downtime_seconds,
             s.hydrophone_location_id,
             s.location_name,
             s.pond_id,
             s.pond_name,
             s.zone_id,
             s.zone_name,
             s.farm_id,
             s.farm_name,
             s.created_at,
             s.updated_at,
             e.id              AS event_id,
             e.event_index,
             e.disconnected_at,
             e.connected_at,
             e.duration_seconds,
             e.wait_state,
             e.created_at      AS event_created_at
         FROM iot.device_reconnection_summaries s
         LEFT JOIN iot.device_reconnection_events e ON e.summary_id = s.id
         WHERE s.farm_id = $1
           AND s.date BETWEEN $2 AND $3
         ORDER BY s.date DESC, s.device_id, e.event_index`,
        [farm_id, start_date, end_date]
    );

    const summaryMap = new Map();

    for (const row of result.rows) {
        if (!summaryMap.has(row.id)) {
            summaryMap.set(row.id, {
                id:                      row.id,
                device_id:               row.device_id,
                date:                    row.date,
                reported_at:             row.reported_at,
                total_reconnections:     row.total_reconnections,
                total_wait_states:       row.total_wait_states,
                longest_downtime_seconds: row.longest_downtime_seconds,
                average_downtime_seconds: row.average_downtime_seconds,
                hydrophone_location_id:  row.hydrophone_location_id,
                location_name:           row.location_name,
                pond_id:                 row.pond_id,
                pond_name:               row.pond_name,
                zone_id:                 row.zone_id,
                zone_name:               row.zone_name,
                farm_id:                 row.farm_id,
                farm_name:               row.farm_name,
                created_at:              row.created_at,
                updated_at:              row.updated_at,
                events:                  [],
            });
        }

        if (row.event_id !== null) {
            summaryMap.get(row.id).events.push({
                id:               row.event_id,
                event_index:      row.event_index,
                disconnected_at:  row.disconnected_at,
                connected_at:     row.connected_at,
                duration_seconds: row.duration_seconds,
                wait_state:       row.wait_state,
                created_at:       row.event_created_at,
            });
        }
    }

    return Array.from(summaryMap.values());
};

export const getReconnectionSummariesByLocation = async ({ location_id, start_date, end_date }) => {
    const result = await pool.query(
        `SELECT
             s.id,
             s.device_id,
             TO_CHAR(s.date, 'YYYY-MM-DD') AS date,
             s.reported_at,
             s.total_reconnections,
             s.total_wait_states,
             s.longest_downtime_seconds,
             s.average_downtime_seconds,
             s.hydrophone_location_id,
             s.location_name,
             s.pond_id,
             s.pond_name,
             s.zone_id,
             s.zone_name,
             s.farm_id,
             s.farm_name,
             s.created_at,
             s.updated_at,
             e.id              AS event_id,
             e.event_index,
             e.disconnected_at,
             e.connected_at,
             e.duration_seconds,
             e.wait_state,
             e.created_at      AS event_created_at
         FROM iot.device_reconnection_summaries s
         LEFT JOIN iot.device_reconnection_events e ON e.summary_id = s.id
         WHERE s.hydrophone_location_id = $1
           AND s.date BETWEEN $2 AND $3
         ORDER BY s.date DESC, s.device_id, e.event_index`,
        [location_id, start_date, end_date]
    );

    const summaryMap = new Map();

    for (const row of result.rows) {
        if (!summaryMap.has(row.id)) {
            summaryMap.set(row.id, {
                id:                       row.id,
                device_id:                row.device_id,
                date:                     row.date,
                reported_at:              row.reported_at,
                total_reconnections:      row.total_reconnections,
                total_wait_states:        row.total_wait_states,
                longest_downtime_seconds: row.longest_downtime_seconds,
                average_downtime_seconds: row.average_downtime_seconds,
                hydrophone_location_id:   row.hydrophone_location_id,
                location_name:            row.location_name,
                pond_id:                  row.pond_id,
                pond_name:                row.pond_name,
                zone_id:                  row.zone_id,
                zone_name:                row.zone_name,
                farm_id:                  row.farm_id,
                farm_name:                row.farm_name,
                created_at:               row.created_at,
                updated_at:               row.updated_at,
                events:                   [],
            });
        }

        if (row.event_id !== null) {
            summaryMap.get(row.id).events.push({
                id:               row.event_id,
                event_index:      row.event_index,
                disconnected_at:  row.disconnected_at,
                connected_at:     row.connected_at,
                duration_seconds: row.duration_seconds,
                wait_state:       row.wait_state,
                created_at:       row.event_created_at,
            });
        }
    }

    return Array.from(summaryMap.values());
};

export const upsertHydrophoneOnlineStatus = async ({
    device_id, is_online, last_online_at = null, last_offline_at = null,
    hydrophone_location_id = null, location_name = null,
    pond_id = null, pond_name = null,
    zone_id = null, zone_name = null,
    farm_id = null, farm_name = null,
}) => {
    await pool.query(
        `INSERT INTO iot.hydrophone_online_status
             (device_id, is_online, last_online_at, last_offline_at,
              hydrophone_location_id, location_name,
              pond_id, pond_name, zone_id, zone_name, farm_id, farm_name,
              updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
         ON CONFLICT (device_id) DO UPDATE SET
             is_online              = EXCLUDED.is_online,
             last_online_at         = COALESCE(EXCLUDED.last_online_at,  iot.hydrophone_online_status.last_online_at),
             last_offline_at        = COALESCE(EXCLUDED.last_offline_at, iot.hydrophone_online_status.last_offline_at),
             hydrophone_location_id = COALESCE(EXCLUDED.hydrophone_location_id, iot.hydrophone_online_status.hydrophone_location_id),
             location_name          = COALESCE(EXCLUDED.location_name,          iot.hydrophone_online_status.location_name),
             pond_id                = COALESCE(EXCLUDED.pond_id,                iot.hydrophone_online_status.pond_id),
             pond_name              = COALESCE(EXCLUDED.pond_name,              iot.hydrophone_online_status.pond_name),
             zone_id                = COALESCE(EXCLUDED.zone_id,                iot.hydrophone_online_status.zone_id),
             zone_name              = COALESCE(EXCLUDED.zone_name,              iot.hydrophone_online_status.zone_name),
             farm_id                = COALESCE(EXCLUDED.farm_id,                iot.hydrophone_online_status.farm_id),
             farm_name              = COALESCE(EXCLUDED.farm_name,              iot.hydrophone_online_status.farm_name),
             updated_at             = NOW()`,
        [device_id, is_online, last_online_at, last_offline_at,
         hydrophone_location_id, location_name,
         pond_id, pond_name, zone_id, zone_name, farm_id, farm_name]
    );
};

export const getHydrophoneOnlineStatusByFarm = async (farm_id) => {
    const result = await pool.query(
        `SELECT
             device_id,
             is_online,
             last_online_at,
             last_offline_at,
             hydrophone_location_id,
             location_name,
             pond_id,
             pond_name,
             zone_id,
             zone_name,
             farm_id,
             farm_name,
             updated_at
         FROM iot.hydrophone_online_status
         WHERE farm_id = $1
         ORDER BY location_name, device_id`,
        [farm_id]
    );
    return result.rows;
};

export const insertReconnectionReportToDB = async ({ device_id, reported_at, date, summary = {}, events = [] }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const summaryResult = await client.query(
            `INSERT INTO iot.device_reconnection_summaries
                (device_id, reported_at, date, total_reconnections, total_wait_states, longest_downtime_seconds, average_downtime_seconds)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING *`,
            [
                device_id,
                reported_at,
                date,
                summary.total_reconnections ?? 0,
                summary.total_wait_states ?? 0,
                summary.longest_downtime_seconds ?? 0,
                summary.average_downtime_seconds ?? 0
            ]
        );

        const summaryRow = summaryResult.rows[0];

        const insertedEvents = [];
        for (const event of events) {
            const eventResult = await client.query(
                `INSERT INTO iot.device_reconnection_events
                    (summary_id, event_index, disconnected_at, connected_at, duration_seconds, wait_state)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING *`,
                [
                    summaryRow.id,
                    event.index,
                    event.disconnected_at,
                    event.connected_at ?? null,
                    event.duration_seconds ?? null,
                    event.wait_state ?? false
                ]
            );
            insertedEvents.push(eventResult.rows[0]);
        }

        await client.query('COMMIT');
        return { summary: summaryRow, events: insertedEvents };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const insertHydrophoneStatusSnapshots = async (devices) => {
    if (!devices.length) return;
    const now = new Date().toISOString();
    const placeholders = devices.map((_, i) => {
        const b = i * 11;
        return `($${b+1},$${b+2},$${b+3},$${b+4},$${b+5},$${b+6},$${b+7},$${b+8},$${b+9},$${b+10},$${b+11})`;
    }).join(',');

    const params = devices.flatMap((d) => [
        now,
        d.device_id,
        d.is_online,
        d.farm_id   || null,
        d.farm_name || null,
        d.pond_id   || null,
        d.pond_name || null,
        d.zone_id   || null,
        d.zone_name || null,
        d.hydrophone_location_id || null,
        d.location_name          || null,
    ]);

    await pool.query(
        `INSERT INTO iot.hydrophone_status_snapshots
             (time, device_id, is_online,
              farm_id, farm_name, pond_id, pond_name,
              zone_id, zone_name, hydrophone_location_id, location_name)
         VALUES ${placeholders}`,
        params
    );
};

export const getHydrophoneStatusHistory = async ({ farm_id, from, to, bucket = '5 minutes' }) => {
    const result = await pool.query(
        `SELECT
             time_bucket($1::interval, time) AS bucket,
             device_id,
             location_name,
             pond_id,
             pond_name,
             zone_id,
             zone_name,
             BOOL_OR(is_online) AS is_online
         FROM iot.hydrophone_status_snapshots
         WHERE farm_id = $2
           AND time >= $3
           AND time <= $4
         GROUP BY bucket, device_id, location_name, pond_id, pond_name, zone_id, zone_name
         ORDER BY bucket, device_id`,
        [bucket, farm_id, from, to]
    );
    return result.rows;
};

export const getHydrophoneStatusDashboard = async ({ farm_id, bucket = '5 minutes', from, to }) => {
    const result = await pool.query(
        `WITH buckets AS (
             SELECT
                 time_bucket($2::interval, time) AS bucket,
                 device_id,
                 location_name,
                 pond_id, pond_name,
                 zone_id, zone_name,
                 hydrophone_location_id,
                 BOOL_OR(is_online) AS is_online
             FROM iot.hydrophone_status_snapshots
             WHERE farm_id = $1
               AND time >= $3::timestamptz - $2::interval
               AND time <= $4::timestamptz
             GROUP BY 1, device_id, location_name,
                      pond_id, pond_name, zone_id, zone_name, hydrophone_location_id
         ),
         with_prev AS (
             SELECT *,
                 LAG(is_online) OVER (PARTITION BY device_id ORDER BY bucket) AS prev_is_online
             FROM buckets
         )
         SELECT
             bucket,
             device_id,
             location_name,
             pond_id, pond_name,
             zone_id, zone_name,
             hydrophone_location_id,
             is_online,
             (is_online = true  AND (prev_is_online IS NULL OR prev_is_online = false)) AS transitioned_to_online,
             (is_online = false AND  prev_is_online = true)                             AS transitioned_to_offline
         FROM with_prev
         WHERE bucket >= $3::timestamptz
         ORDER BY bucket, device_id`,
        [farm_id, bucket, from, to]
    );
    return result.rows;
};

export const recordReconnectionEventToDB = async ({
    device_id, date, reported_at,
    disconnected_at, connected_at, duration_seconds, wait_state = false,
    hydrophone_location_id = null, location_name = null,
    pond_id = null, pond_name = null,
    zone_id = null, zone_name = null,
    farm_id = null, farm_name = null,
}) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existing = await client.query(
            `SELECT id, total_reconnections, longest_downtime_seconds, average_downtime_seconds
             FROM iot.device_reconnection_summaries
             WHERE device_id = $1 AND date = $2
             LIMIT 1`,
            [device_id, date]
        );

        let summaryId;

        if (existing.rows.length > 0) {
            const row      = existing.rows[0];
            const newCount   = row.total_reconnections + 1;
            const dur        = duration_seconds ?? 0;
            const newLongest = Math.max(row.longest_downtime_seconds, dur);
            const newAvg     = Math.round(
                (row.average_downtime_seconds * row.total_reconnections + dur) / newCount
            );

            const result = await client.query(
                `UPDATE iot.device_reconnection_summaries
                 SET total_reconnections      = $1,
                     total_wait_states        = total_wait_states + $2,
                     longest_downtime_seconds = $3,
                     average_downtime_seconds = $4,
                     reported_at              = $5,
                     updated_at               = CURRENT_TIMESTAMP,
                     hydrophone_location_id   = COALESCE($7, hydrophone_location_id),
                     location_name            = COALESCE($8, location_name),
                     pond_id                  = COALESCE($9, pond_id),
                     pond_name                = COALESCE($10, pond_name),
                     zone_id                  = COALESCE($11, zone_id),
                     zone_name                = COALESCE($12, zone_name),
                     farm_id                  = COALESCE($13, farm_id),
                     farm_name                = COALESCE($14, farm_name)
                 WHERE id = $6
                 RETURNING id`,
                [newCount, wait_state ? 1 : 0, newLongest, newAvg, reported_at, row.id,
                 hydrophone_location_id, location_name,
                 pond_id, pond_name, zone_id, zone_name, farm_id, farm_name]
            );
            summaryId = result.rows[0].id;
        } else {
            const dur    = duration_seconds ?? 0;
            const result = await client.query(
                `INSERT INTO iot.device_reconnection_summaries
                    (device_id, reported_at, date, total_reconnections, total_wait_states,
                     longest_downtime_seconds, average_downtime_seconds,
                     hydrophone_location_id, location_name,
                     pond_id, pond_name, zone_id, zone_name, farm_id, farm_name)
                 VALUES ($1, $2, $3, 1, $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                 RETURNING id`,
                [device_id, reported_at, date, wait_state ? 1 : 0, dur,
                 hydrophone_location_id, location_name,
                 pond_id, pond_name, zone_id, zone_name, farm_id, farm_name]
            );
            summaryId = result.rows[0].id;
        }

        const countResult = await client.query(
            `SELECT COUNT(*) AS cnt FROM iot.device_reconnection_events WHERE summary_id = $1`,
            [summaryId]
        );
        const eventIndex = parseInt(countResult.rows[0].cnt, 10);

        const eventResult = await client.query(
            `INSERT INTO iot.device_reconnection_events
                (summary_id, event_index, disconnected_at, connected_at, duration_seconds, wait_state)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING *`,
            [summaryId, eventIndex, disconnected_at, connected_at, duration_seconds ?? null, wait_state]
        );

        await client.query('COMMIT');
        return eventResult.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
