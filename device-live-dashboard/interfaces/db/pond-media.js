import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

export const createPondMediaToDB = async (mediaUrl, epoch, pondId, pondName, farmId, message, mediaType, sentBy, className, data, messageId, chatId, senderPhone, timestamp) => {
    try {
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const sql = `
            INSERT INTO bo.pond_media(media_url, epoch, epoch_date, pond_id, pond_name, farm_id, message, media_type, sent_by, class, data, message_id, chat_id, sender_phone, message_timestamp)
            VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING id, media_url AS "mediaUrl", epoch, epoch_date AS "epochDate", pond_id AS "pondId", pond_name AS "pondName", farm_id AS "farmId", message, media_type AS "mediaType", sent_by AS "sentBy", class, data, message_id AS "messageId", chat_id AS "chatId", sender_phone AS "senderPhone", message_timestamp AS "timestamp", created_at AS "createdAt"
        `;
        const values = [mediaUrl, epoch, epochDate, pondId, pondName, farmId, message, mediaType, sentBy, className, data ? JSON.stringify(data) : null, messageId, chatId, senderPhone, timestamp || null];
        const result = await pool.query(sql, values);
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating pond media:', error.message);
        throw error;
    }
};

export const getPondMediaFromDB = async (pondId, farmId, mediaType) => {
  try {
    let predicates = [];
    let params = [];
    let paramIndex = 1;

    if (pondId) {
      predicates.push(`pond_id = $${paramIndex}`);
      params.push(pondId);
      paramIndex++;
    }

    if (farmId) {
      predicates.push(`farm_id = $${paramIndex}`);
      params.push(farmId);
      paramIndex++;
    }

    if (mediaType) {
      predicates.push(`media_type = $${paramIndex}`);
      params.push(mediaType);
      paramIndex++;
    }

    const whereClause = predicates.length > 0 ? `WHERE ${predicates.join(" AND ")}` : "";

    const sql = `
      SELECT
        id,
        media_url AS "mediaUrl",
        epoch,
        epoch_date AS "epochDate",
        pond_id AS "pondId",
        pond_name AS "pondName",
        farm_id AS "farmId",
        message,
        media_type AS "mediaType",
        sent_by AS "sentBy",
        message_id AS "messageId",
        chat_id AS "chatId",
        sender_phone AS "senderPhone",
        message_timestamp AS "timestamp",
        class,
        data,
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM bo.pond_media
      ${whereClause}
      ORDER BY epoch_date DESC
    `;

    logger.info(`getPondMediaFromDB - SQL: ${sql}`);
    logger.info(`getPondMediaFromDB - params: ${JSON.stringify(params)}`);

    const result = await pool.query(sql, params);
    logger.info(`getPondMediaFromDB - Found ${result.rows.length} rows`);

    return result.rows;
  } catch (error) {
    logger.error("Error getting pond media:", error.message);
    throw error;
  }
};

// Farm-level media: rows saved without a pond (pond_id = '')
export const getFarmMediaFromDB = async (farmId, mediaType) => {
  try {
    const params = [farmId];
    let mediaTypeClause = "";
    if (mediaType) {
      params.push(mediaType);
      mediaTypeClause = "AND media_type = $2";
    }

    const sql = `
      SELECT
        id,
        media_url AS "mediaUrl",
        epoch,
        epoch_date AS "epochDate",
        pond_id AS "pondId",
        pond_name AS "pondName",
        farm_id AS "farmId",
        message,
        media_type AS "mediaType",
        sent_by AS "sentBy",
        message_id AS "messageId",
        chat_id AS "chatId",
        sender_phone AS "senderPhone",
        message_timestamp AS "timestamp",
        class,
        data,
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM bo.pond_media
      WHERE farm_id = $1 AND pond_id = '' ${mediaTypeClause}
      ORDER BY epoch_date DESC
    `;
    const result = await pool.query(sql, params);
    return result.rows;
  } catch (error) {
    logger.error("Error getting farm media:", error.message);
    throw error;
  }
};

// Per local-date media count for a pond; every date in the range is returned (0 when no media)
export const getPondMediaCountByDateFromDB = async (pondId, startDate, endDate, tz, mediaType) => {
  try {
    const params = [pondId, startDate, endDate, tz];
    let mediaTypeClause = "";
    if (mediaType) {
      params.push(mediaType);
      mediaTypeClause = "AND media_type = $5";
    }

    // epoch_date is timestamptz in the DB (not the TIMESTAMP in migrations/pond_media.sql)
    const sql = `
      WITH counts AS (
        SELECT (epoch_date AT TIME ZONE $4)::date AS local_date, COUNT(*)::int AS count
        FROM bo.pond_media
        WHERE pond_id = $1
          AND epoch_date >= ($2::date::timestamp AT TIME ZONE $4)
          AND epoch_date < (($3::date + 1)::timestamp AT TIME ZONE $4)
          ${mediaTypeClause}
        GROUP BY 1
      )
      SELECT to_char(d, 'YYYY-MM-DD') AS date, COALESCE(c.count, 0) AS count
      FROM generate_series($2::date, $3::date, interval '1 day') AS d
      LEFT JOIN counts c ON c.local_date = d::date
      ORDER BY d
    `;
    const result = await pool.query(sql, params);
    return result.rows;
  } catch (error) {
    logger.error("Error getting pond media count by date:", error.message);
    throw error;
  }
};

// Every pond of a farm (Neo4j, with acres) plus its per local-date media
// count (farm-level rows with pond_id = '' excluded). Counts start one day
// before startDate so the first date has a previous-day count to compare
// against; only dates with media are in `counts`.
export const getFarmPondsMediaCountByDateFromDB = async (farmId, startDate, endDate, tz, mediaType) => {
  const session = driver.session();
  try {
    const pondsResult = await session.run(
      `MATCH (:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
       RETURN DISTINCT p.id AS pondId, p.name AS pondName, p.acres AS acres
       ORDER BY pondName`,
      { farmId }
    );
    const ponds = pondsResult.records.map(record => {
      const acres = record.get('acres');
      const value = acres === null || acres === undefined ? null : Number(acres.toNumber ? acres.toNumber() : acres);
      return { pondId: record.get('pondId'), pondName: record.get('pondName'), acres: Number.isFinite(value) ? value : null };
    });

    const params = [farmId, startDate, endDate, tz];
    let mediaTypeClause = "";
    if (mediaType) {
      params.push(mediaType);
      mediaTypeClause = "AND media_type = $5";
    }

    // epoch_date is timestamptz in the DB (not the TIMESTAMP in migrations/pond_media.sql)
    const sql = `
      SELECT
        pond_id AS "pondId",
        MAX(pond_name) AS "pondName",
        to_char((epoch_date AT TIME ZONE $4)::date, 'YYYY-MM-DD') AS date,
        COUNT(*)::int AS count
      FROM bo.pond_media
      WHERE farm_id = $1 AND pond_id <> ''
        AND epoch_date >= (($2::date - 1)::timestamp AT TIME ZONE $4)
        AND epoch_date < (($3::date + 1)::timestamp AT TIME ZONE $4)
        ${mediaTypeClause}
      GROUP BY pond_id, 3
      ORDER BY pond_id, 3
    `;
    const result = await pool.query(sql, params);

    return { ponds, counts: result.rows };
  } catch (error) {
    logger.error("Error getting farm ponds media count by date:", error.message);
    throw error;
  } finally {
    await session.close();
  }
};

// Latest data.feeding_check per pond per local date (one pond, or every pond
// of a farm excluding farm-level rows) within startDate..endDate local dates
export const getPondsLatestFeedingChecksFromDB = async (pondId, farmId, startDate, endDate, tz, mediaType) => {
  try {
    const params = [startDate, endDate, tz];
    const predicates = [];
    if (pondId) {
      params.push(pondId);
      predicates.push(`pond_id = $${params.length}`);
    }
    if (farmId) {
      params.push(farmId);
      predicates.push(`farm_id = $${params.length} AND pond_id <> ''`);
    }
    if (mediaType) {
      params.push(mediaType);
      predicates.push(`media_type = $${params.length}`);
    }

    const sql = `
      SELECT DISTINCT ON (pond_id, 2)
        pond_id AS "pondId",
        to_char((epoch_date AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS date,
        data->'feeding_check' AS "feedingCheck"
      FROM bo.pond_media
      WHERE epoch_date >= ($1::date::timestamp AT TIME ZONE $3)
        AND epoch_date < (($2::date + 1)::timestamp AT TIME ZONE $3)
        AND jsonb_typeof(data->'feeding_check') = 'array'
        ${predicates.map(predicate => `AND ${predicate}`).join(' ')}
      ORDER BY pond_id, 2, epoch_date DESC, id DESC
    `;
    const result = await pool.query(sql, params);
    return result.rows;
  } catch (error) {
    logger.error("Error getting pond feeding checks:", error.message);
    throw error;
  }
};

// English data.feeding_check entry of every pond media in start..end, with the
// farm-local hour it falls in (bucket = that local hour's start instant)
export const getPondHourlyFeedingChecksFromDB = async (pondId, start, end, tz) => {
  try {
    const sql = `
      SELECT bucket, "feedingCheck"
      FROM (
        SELECT
          date_trunc('hour', epoch_date AT TIME ZONE $4) AT TIME ZONE $4 AS bucket,
          (SELECT fc FROM jsonb_array_elements(data->'feeding_check') fc
           WHERE fc->>'language' = 'en' LIMIT 1) AS "feedingCheck"
        FROM bo.pond_media
        WHERE pond_id = $1
          AND epoch_date >= $2
          AND epoch_date <= $3
          AND jsonb_typeof(data->'feeding_check') = 'array'
      ) media
      WHERE "feedingCheck" IS NOT NULL
      ORDER BY bucket
    `;
    const result = await pool.query(sql, [pondId, start, end, tz]);
    return result.rows;
  } catch (error) {
    logger.error("Error getting pond hourly feeding checks:", error.message);
    throw error;
  }
};

// Partial update of every row with this message_id: only keys present in
// `fields` are set; epoch also refreshes epoch_date
export const updatePondMediaByMessageIdToDB = async (messageId, fields) => {
    try {
        const columns = {
            mediaUrl: 'media_url',
            epoch: 'epoch',
            pondId: 'pond_id',
            pondName: 'pond_name',
            farmId: 'farm_id',
            message: 'message',
            mediaType: 'media_type',
            sentBy: 'sent_by',
            class: 'class',
            data: 'data',
            chatId: 'chat_id',
            senderPhone: 'sender_phone',
            timestamp: 'message_timestamp'
        };

        const sets = [];
        const values = [messageId];
        for (const [key, column] of Object.entries(columns)) {
            if (fields[key] === undefined) continue;
            values.push(key === 'data' && fields[key] !== null ? JSON.stringify(fields[key]) : fields[key]);
            sets.push(`${column} = $${values.length}`);
        }
        if (fields.epoch !== undefined) {
            values.push(new Date(Number(fields.epoch) * 1000).toISOString());
            sets.push(`epoch_date = $${values.length}`);
        }

        const sql = `
            UPDATE bo.pond_media
            SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE message_id = $1
            RETURNING id, media_url AS "mediaUrl", epoch, epoch_date AS "epochDate", pond_id AS "pondId", pond_name AS "pondName", farm_id AS "farmId", message, media_type AS "mediaType", sent_by AS "sentBy", class, data, message_id AS "messageId", chat_id AS "chatId", sender_phone AS "senderPhone", message_timestamp AS "timestamp", created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(sql, values);
        return result.rows;
    } catch (error) {
        logger.error('Error updating pond media:', error.message);
        throw error;
    }
};

export const deletePondMediaByIdToDB = async (id) => {
    try {
        const sql = `
            DELETE FROM bo.pond_media WHERE id = $1
            RETURNING id, media_url AS "mediaUrl", pond_id AS "pondId", farm_id AS "farmId"
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting pond media:', error.message);
        throw error;
    }
};
