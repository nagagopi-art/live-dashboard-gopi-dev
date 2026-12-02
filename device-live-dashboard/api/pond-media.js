import express from 'express';
import { createPondMediaToDB, getPondMediaFromDB, getFarmMediaFromDB, getPondMediaCountByDateFromDB, getFarmPondsMediaCountByDateFromDB, getPondsLatestFeedingChecksFromDB, getPondHourlyFeedingChecksFromDB, updatePondMediaByMessageIdToDB, deletePondMediaByIdToDB } from '../interfaces/db/pond-media.js';
import { resolveDateRange } from './feeder-hourly-dispensed-feed.js';
import { DateTime } from 'luxon';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity as logUserActivityMiddleware } from './auth-platform.js';
import { getTimezoneOffset } from '../utils.js';

const { Router } = express;

export const pondMediaApiRouter = Router();

const createPondMedia = async (request, response) => {
    try {
        const {
            mediaUrl = '',
            epoch,
            pondId = '',
            pondName = '',
            farmId,
            message = '',
            mediaType = '',
            sentBy = '',
            class: className = '',
            data = null,
            messageId,
            chatId = '',
            senderPhone = '',
            timestamp = null
        } = request.body;

        if (!messageId || !epoch || !farmId) {
            return response.status(400).send({
                message: "Missing required fields: messageId, epoch, farmId"
            });
        }

        const result = await createPondMediaToDB(
            mediaUrl || '',
            epoch,
            pondId || '',
            pondName || '',
            farmId,
            message,
            mediaType || '',
            sentBy || '',
            className,
            data,
            messageId,
            chatId || '',
            senderPhone || '',
            timestamp
        );
        return response.status(200).send({ 
            message: "Pond media saved successfully", 
            data: result 
        });

    } catch (error) {
        logger.error("Error creating pond media:", error);
        return response.status(500).send({ 
            error: "Error while saving pond media" 
        });
    }
};

const getPondMedia = async (request, response) => {
  try {
    let { pondId = "", farmId = "", mediaType = "" } = request.query;

    logger.info(
      `getPondMedia - pondId: ${pondId}, farmId: ${farmId}, mediaType: ${mediaType}`
    );

    const result = await getPondMediaFromDB(pondId, farmId, mediaType);

    return response.status(200).send(result);
  } catch (error) {
    logger.error("Error getting pond media:", error);
    return response.status(500).send({
      error: "Error while retrieving pond media",
    });
  }
};

const getFarmMedia = async (request, response) => {
  try {
    const { farmId = "", mediaType = "" } = request.query;

    if (!farmId) {
      return response.status(400).send({
        message: "Missing required field: farmId"
      });
    }

    const result = await getFarmMediaFromDB(farmId, mediaType);

    return response.status(200).send(result);
  } catch (error) {
    logger.error("Error getting farm media:", error);
    return response.status(500).send({
      error: "Error while retrieving farm media",
    });
  }
};

// pondId -> date -> latest feeding_check keyed by language
const groupFeedingChecksByPondDate = (rows) => {
  const byPond = new Map();
  for (const { pondId, date, feedingCheck } of rows) {
    const byLanguage = {};
    for (const { language = "unknown", ...check } of feedingCheck.filter(check => check && typeof check === "object")) {
      byLanguage[language] = check;
    }
    if (!byPond.has(pondId)) byPond.set(pondId, {});
    byPond.get(pondId)[date] = byLanguage;
  }
  return byPond;
};

const getPondMediaCountByDate = async (request, response) => {
  try {
    const { pondId = "", startDate = "", endDate = "", mediaType = "" } = request.query;
    const tz = request.headers.tz || "UTC";
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

    if (!pondId || !dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      return response.status(400).send({
        message: "Missing/invalid fields: pondId, startDate, endDate (YYYY-MM-DD)"
      });
    }
    if (startDate > endDate) {
      return response.status(400).send({ message: "startDate must be <= endDate" });
    }

    const [result, feedingCheckRows] = await Promise.all([
      getPondMediaCountByDateFromDB(pondId, startDate, endDate, tz, mediaType),
      getPondsLatestFeedingChecksFromDB(pondId, "", startDate, endDate, tz, mediaType)
    ]);

    const feedingChecksByDate = groupFeedingChecksByPondDate(feedingCheckRows).get(pondId) || {};

    return response.status(200).send({
      pondId,
      tz,
      total: result.reduce((sum, row) => sum + row.count, 0),
      data: result.map(row => ({ ...row, feedingCheck: feedingChecksByDate[row.date] || {} }))
    });
  } catch (error) {
    logger.error("Error getting pond media count by date:", error);
    return response.status(500).send({
      error: "Error while retrieving pond media count"
    });
  }
};

// Change vs previous day: null percent when yesterday had none but today has some
const compareWithYesterday = (count, yesterdayCount) => {
  if (yesterdayCount === 0) {
    return { changePercent: count === 0 ? 0 : null, trend: count === 0 ? "same" : "increased" };
  }
  const changePercent = Math.round(((count - yesterdayCount) / yesterdayCount) * 10000) / 100;
  return { changePercent, trend: count > yesterdayCount ? "increased" : count < yesterdayCount ? "decreased" : "same" };
};

const getFarmPondsMediaCountByDate = async (request, response) => {
  try {
    const { farmId = "", startDate = "", endDate = "", mediaType = "" } = request.query;
    const tz = request.headers.tz || "UTC";
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

    if (!farmId || !dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      return response.status(400).send({
        message: "Missing/invalid fields: farmId, startDate, endDate (YYYY-MM-DD)"
      });
    }
    if (startDate > endDate) {
      return response.status(400).send({ message: "startDate must be <= endDate" });
    }

    const [{ ponds: farmPonds, counts: rows }, feedingCheckRows] = await Promise.all([
      getFarmPondsMediaCountByDateFromDB(farmId, startDate, endDate, tz, mediaType),
      getPondsLatestFeedingChecksFromDB("", farmId, startDate, endDate, tz, mediaType)
    ]);
    const feedingChecksByPond = groupFeedingChecksByPondDate(feedingCheckRows);

    // startDate - 1 .. endDate, the first entry only feeds startDate's yesterday count
    const dates = [];
    for (let d = DateTime.fromISO(startDate).minus({ days: 1 }); d.toISODate() <= endDate; d = d.plus({ days: 1 })) {
      dates.push(d.toISODate());
    }

    // Every farm pond is listed (0 counts when no media); media for a pond id
    // not found under the farm in Neo4j is still kept, with acres null
    const pondMap = new Map(farmPonds.map(pond => [pond.pondId, { ...pond, counts: {} }]));
    for (const row of rows) {
      if (!pondMap.has(row.pondId)) {
        pondMap.set(row.pondId, { pondId: row.pondId, pondName: row.pondName, acres: null, counts: {} });
      }
      pondMap.get(row.pondId).counts[row.date] = row.count;
    }

    const ponds = [...pondMap.values()].map(({ pondId, pondName, acres, counts }) => {
      const feedingChecksByDate = feedingChecksByPond.get(pondId) || {};
      const data = dates.slice(1).map((date, i) => {
        const count = counts[date] || 0;
        const yesterdayCount = counts[dates[i]] || 0;
        const feedingCheck = feedingChecksByDate[date] || {};
        return { date, count, yesterdayCount, ...compareWithYesterday(count, yesterdayCount), feedingCheck };
      });
      return { pondId, pondName, acres, total: data.reduce((sum, row) => sum + row.count, 0), data };
    });

    return response.status(200).send({ farmId, tz, startDate, endDate, ponds });
  } catch (error) {
    logger.error("Error getting farm ponds media count by date:", error);
    return response.status(500).send({
      error: "Error while retrieving farm ponds media count"
    });
  }
};

// One bucket per farm-local hour that has feeding checks: the English entries'
// count objects (drag_samples, check_trays, mortality) summed field by field;
// observation fields are not counts and are left out
const HOURLY_EXCLUDED_FEEDING_CHECK_FIELDS = new Set(["all_empty", "activity", "soil", "leftovers", "molt"]);

const groupFeedingChecksByHour = (rows) => {
  const byBucket = new Map();
  for (const { bucket, feedingCheck } of rows) {
    const key = bucket.toISOString();
    if (!byBucket.has(key)) byBucket.set(key, { bucket: key, mediaCount: 0, feedingCheck: {} });
    const bucketEntry = byBucket.get(key);
    bucketEntry.mediaCount++;
    for (const [section, value] of Object.entries(feedingCheck)) {
      if (HOURLY_EXCLUDED_FEEDING_CHECK_FIELDS.has(section)) continue;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const totals = bucketEntry.feedingCheck[section] ??= {};
      for (const [field, fieldValue] of Object.entries(value)) {
        const number = Number(fieldValue);
        if (Number.isFinite(number)) totals[field] = (totals[field] || 0) + number;
      }
    }
  }
  return Array.from(byBucket.values());
};

const getPondHourlyFeedingCheck = async (request, response) => {
  try {
    const { pondId, startDate, endDate } = request.query;
    const tz = request.headers.tz || "UTC";
    if (!pondId) {
      return response.status(400).send({ message: "Missing required query param: pondId" });
    }

    const { start, end } = resolveDateRange(startDate, endDate, tz);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return response.status(400).send({ message: "Invalid startDate/endDate" });
    }

    const rows = await getPondHourlyFeedingChecksFromDB(pondId, start, end, tz);

    return response.status(200).send({
      pondId,
      tz,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      buckets: groupFeedingChecksByHour(rows)
    });
  } catch (error) {
    logger.error("Error getting pond hourly feeding check:", error);
    return response.status(500).send({
      error: "Error while retrieving pond hourly feeding check"
    });
  }
};

const UPDATABLE_POND_MEDIA_FIELDS = ['mediaUrl', 'epoch', 'pondId', 'pondName', 'farmId', 'message', 'mediaType', 'sentBy', 'class', 'data', 'chatId', 'senderPhone', 'timestamp'];

const updatePondMedia = async (request, response) => {
    try {
        const { messageId, ...body } = request.body;

        if (!messageId) {
            return response.status(400).send({
                message: "Missing required field: messageId"
            });
        }

        const fields = Object.fromEntries(
            UPDATABLE_POND_MEDIA_FIELDS.filter(key => body[key] !== undefined).map(key => [key, body[key]])
        );
        if (Object.keys(fields).length === 0) {
            return response.status(400).send({
                message: `No fields to update. Allowed: ${UPDATABLE_POND_MEDIA_FIELDS.join(', ')}`
            });
        }
        if (fields.epoch !== undefined && !Number.isFinite(Number(fields.epoch))) {
            return response.status(400).send({ message: "Invalid epoch" });
        }

        const result = await updatePondMediaByMessageIdToDB(messageId, fields);
        if (result.length === 0) {
            return response.status(404).send({ message: "Pond media not found" });
        }
        return response.status(200).send({
            message: "Pond media updated successfully",
            data: result
        });

    } catch (error) {
        logger.error("Error updating pond media:", error);
        return response.status(500).send({
            error: "Error while updating pond media"
        });
    }
};

const deletePondMedia = async (request, response) => {
    try {
        const { id } = request.query;

        if (!id) {
            return response.status(400).send({
                message: "Missing required field: id"
            });
        }

        if (!/^\d+$/.test(id)) {
            return response.status(400).send({ message: "Invalid id" });
        }

        const result = await deletePondMediaByIdToDB(Number(id));
        if (!result) {
            return response.status(404).send({ message: "Pond media not found" });
        }
        return response.status(200).send({
            message: "Pond media deleted successfully",
            data: result
        });

    } catch (error) {
        logger.error("Error deleting pond media:", error);
        return response.status(500).send({ 
            error: "Error while deleting pond media" 
        });
    }
};

pondMediaApiRouter.post('/createPondMedia', authenticateUser, logUserActivityMiddleware, createPondMedia);
pondMediaApiRouter.get('/getPondMedia', authenticateUser, logUserActivityMiddleware, getPondMedia);
pondMediaApiRouter.get('/getFarmMedia', authenticateUser, logUserActivityMiddleware, getFarmMedia);
pondMediaApiRouter.get('/getPondMediaCountByDate', authenticateUser, logUserActivityMiddleware, getPondMediaCountByDate);
pondMediaApiRouter.get('/getFarmPondsMediaCountByDate', authenticateUser, logUserActivityMiddleware, getFarmPondsMediaCountByDate);
pondMediaApiRouter.get('/getPondHourlyFeedingCheck', authenticateUser, logUserActivityMiddleware, getPondHourlyFeedingCheck);
pondMediaApiRouter.put('/updatePondMedia', authenticateUser, logUserActivityMiddleware, updatePondMedia);
pondMediaApiRouter.delete('/deletePondMedia', authenticateUser, logUserActivityMiddleware, deletePondMedia);
