import express from 'express';
import {
    getThrowsFromDB,
    insertThrowToDB,
    updateThrowToDB,
    deleteThrowByIdFromDB,
    getUserThrowCountsFromDB,
    getPopCountFromDB,
    getSamplingReportData,
    deletePondPopCountFromDB,
    MIN_THROWS_FOR_POP_COUNT
} from '../interfaces/db/throws.js';
import { editThrowsNettingPopCount } from '../interfaces/db/throws-netting.js';
import { insertPopCountAuditToDB, getPopCountAuditFromDB } from '../interfaces/db/pop-count-audit.js';
import { generateSamplingReportExcel } from '../interfaces/db/throws-excel.js';
import { getFarmNameById } from '../interfaces/db/truck-feed-report.js';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const { Router } = express;

export const throwsApiRouter = Router();

const getThrows = async (request, response) => {
    try {
        const { farmId, pondId, location, userId, startDate, endDate } = request.query;
        if (!farmId && !pondId && !userId) {
            return response.status(400).send({ error: "Missing required field: farmId, pondId or userId" });
        }
        const result = await getThrowsFromDB({ farmId, pondId, location, userId, startDate, endDate });
        return response.status(200).send(result || []);
    } catch (error) {
        logger.error("Error getting throws:", error);
        return response.status(500).send({ error: "Error while retrieving throws" });
    }
};

const createThrow = async (request, response) => {
    try {
        const { farmId, pondId, location, pondName, throwCount, throwWeight, date } = request.body;
        const { userId, userName } = request.user || {};
        if (!userId) {
            return response.status(401).send({ error: "Unable to identify user; displaydeviceid and appversion headers are required" });
        }

        const requiredFields = { farmId, pondId, location, throwCount, date };
        const missingFields = Object.keys(requiredFields).filter(field => requiredFields[field] === undefined || requiredFields[field] === null || requiredFields[field] === '');
        if (missingFields.length > 0) {
            return response.status(400).send({ error: `Missing required fields: ${missingFields.join(', ')}` });
        }
        if (Number(throwCount) <= 0) {
            return response.status(400).send({ error: "throwCount must be greater than 0" });
        }

        const result = await insertThrowToDB({ farmId, pondId, location, pondName, userId, userName, throwCount, throwWeight, date });
        return response.status(200).send({ message: "Throw saved successfully", data: result });
    } catch (error) {
        if (error.isLimitExceeded) {
            return response.status(409).send({
                error: error.message,
                scope: error.scope,
                limit: error.limit,
                currentCount: error.currentCount
            });
        }
        if (error.isDuplicate) {
            return response.status(409).send({ error: error.message });
        }
        if (error.isNoActiveCrop) {
            return response.status(400).send({ error: error.message });
        }
        logger.error("Error creating throw:", error);
        return response.status(500).send({ error: "Error while saving throw" });
    }
};

const updateThrow = async (request, response) => {
    try {
        const { id } = request.params;
        const { farmId, pondId, location, pondName, throwCount, throwWeight, date } = request.body;

        if (!/^\d+$/.test(id)) {
            return response.status(400).send({ error: "Invalid id: must be a number" });
        }
        if (throwCount !== undefined && Number(throwCount) <= 0) {
            return response.status(400).send({ error: "throwCount must be greater than 0" });
        }
        const { userId, userName } = request.user || {};

        const result = await updateThrowToDB(id, { farmId, pondId, location, pondName, userId, userName, throwCount, throwWeight, date });
        if (!result) {
            return response.status(404).send({ error: "Throw not found" });
        }
        return response.status(200).send({ message: "Throw updated successfully", data: result });
    } catch (error) {
        if (error.isLimitExceeded) {
            return response.status(409).send({
                error: error.message,
                scope: error.scope,
                limit: error.limit,
                currentCount: error.currentCount
            });
        }
        if (error.isDuplicate) {
            return response.status(409).send({ error: error.message });
        }
        if (error.isNoActiveCrop) {
            return response.status(400).send({ error: error.message });
        }
        logger.error("Error updating throw:", error);
        return response.status(500).send({ error: "Error while updating throw" });
    }
};
const getUserThrowCounts = async (request, response) => {
    try {
        const { userId, startDate, endDate, farmId, pondId } = request.query;

        const requiredFields = { startDate, endDate };
        const missingFields = Object.keys(requiredFields).filter(field => !requiredFields[field]);
        if (missingFields.length > 0) {
            return response.status(400).send({ error: `Missing required fields: ${missingFields.join(', ')}` });
        }
        if (!userId && !pondId && !farmId) {
            return response.status(400).send({ error: "Missing required field: userId, pondId or farmId" });
        }

        const result = await getUserThrowCountsFromDB({ userId, startDate, endDate, farmId, pondId });
        return response.status(200).send(result);
    } catch (error) {
        logger.error("Error getting user throw counts:", error);
        return response.status(500).send({ error: "Error while retrieving user throw counts" });
    }
};
const getPopCount = async (request, response) => {
    try {
        const { userId, date, farmId, pondId } = request.query;

        if (!date) {
            return response.status(400).send({ error: "Missing required field: date" });
        }
        if (!pondId && !farmId && !userId) {
            return response.status(400).send({ error: "Missing required field: pondId, farmId or userId" });
        }

        const result = await getPopCountFromDB({ userId, date, farmId, pondId });
        return response.status(200).send({
            minThrowsRequired: MIN_THROWS_FOR_POP_COUNT,
            data: result || []
        });
    } catch (error) {
        logger.error("Error getting pop count:", error);
        return response.status(500).send({ error: "Error while calculating pop count" });
    }
};
const getSamplingReportExcel = async (request, response) => {
    try {
        const { farmId, pondId, date } = request.query;
        if (!date) {
            return response.status(400).send({ error: "Missing required field: date" });
        }
        if (!farmId && !pondId) {
            return response.status(400).send({ error: "Missing required field: farmId or pondId" });
        }

        const [data, farmName] = await Promise.all([
            getSamplingReportData({ farmId, pondId, date }),
            farmId ? getFarmNameById(farmId) : '',
        ]);

        const buffer = await generateSamplingReportExcel(data, { farmName });

        response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        response.setHeader('Content-Disposition', `attachment; filename=Pond_POP_Count_Report.xlsx`);
        return response.status(200).send(Buffer.from(buffer));
    } catch (error) {
        logger.error("Error generating sampling report:", error);
        return response.status(500).send({ error: "Error while generating sampling report" });
    }
};

const deleteThrow = async (request, response) => {
    try {
        const { id } = request.params;
        if (!/^\d+$/.test(id)) {
            return response.status(400).send({ error: "Invalid id: must be a number" });
        }
        const result = await deleteThrowByIdFromDB(id);
        if (!result) {
            return response.status(404).send({ error: "Throw not found" });
        }
        return response.status(200).send({ message: "Throw deleted successfully", data: result });
    } catch (error) {
        logger.error("Error deleting throw:", error);
        return response.status(500).send({ error: "Error while deleting throw" });
    }
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Writes the bo.pop_count_audit row for an edit/delete. The Neo4j change has already
// happened by now and cannot be rolled back with it, so a failed audit write does not
// fail the request: the full row is logged instead so it can be re-inserted by hand.
// Returns the audit id, or null when the write failed.
const recordPopCountAudit = async (row) => {
    try {
        const saved = await insertPopCountAuditToDB(row);
        return saved?.id ?? null;
    } catch (error) {
        logger.error(`[pop-count-audit] audit write failed, row not saved: ${JSON.stringify(row)}`);
        return null;
    }
};

// Hand-sets the pop count of a pond+date's throws netting. The throw counts are not
// changed, so pieces/m² x pond area will no longer equal the stored pop count -- by
// design. The edited value is shown by getPopCount and the Excel until the next
// throw add/edit/delete for that pond+date recalculates it from throws.
const updatePopCount = async (request, response) => {
    try {
        const { pondId, date, popCount } = request.body;
        const { userId, userName } = request.user || {};
        if (!userId) {
            return response.status(401).send({ error: "Unable to identify user; displaydeviceid and appversion headers are required" });
        }
        if (!pondId || !date) {
            return response.status(400).send({ error: "Missing required fields: pondId, date" });
        }
        if (!DATE_RE.test(date)) {
            return response.status(400).send({ error: "date must be YYYY-MM-DD" });
        }
        const value = Number(popCount);
        if (popCount === undefined || popCount === null || popCount === '' || !Number.isFinite(value) || value <= 0) {
            return response.status(400).send({ error: "popCount must be a number greater than 0" });
        }

        const result = await editThrowsNettingPopCount(pondId, date, value);
        if (!result) {
            return response.status(404).send({ error: "No pop count netting found for this pond and date" });
        }
        const auditId = await recordPopCountAudit({
            action: 'EDIT',
            nettingId: result.nettingId, cropId: result.cropId, farmId: result.farmId,
            pondId, pondName: result.pondName, date,
            userId, userName,
            oldValues: result.oldValues, newValues: result.newValues,
        });
        return response.status(200).send({
            message: "Pop count updated successfully",
            data: { pondId, date, nettingId: result.nettingId, ...result.newValues, auditId },
        });
    } catch (error) {
        logger.error("Error updating pop count:", error);
        return response.status(500).send({ error: "Error while updating pop count" });
    }
};

// Deletes the pond+date's pop count everywhere: the throws in bo.throws (so getPopCount
// and the Excel have nothing to recalculate from) and the throws-created Netting in
// Neo4j. The audit row keeps the Netting snapshot plus the deleted throws under
// oldValues.throws, so nothing is lost from history.
const deletePopCount = async (request, response) => {
    try {
        const { pondId, date } = request.query;
        const { userId, userName } = request.user || {};
        if (!userId) {
            return response.status(401).send({ error: "Unable to identify user; displaydeviceid and appversion headers are required" });
        }
        if (!pondId || !date) {
            return response.status(400).send({ error: "Missing required fields: pondId, date" });
        }
        if (!DATE_RE.test(date)) {
            return response.status(400).send({ error: "date must be YYYY-MM-DD" });
        }

        const deleted = await deletePondPopCountFromDB(pondId, date);
        if (!deleted) {
            return response.status(404).send({ error: "No pop count or throws found for this pond and date" });
        }
        const { throws, nettings } = deleted;
        // One audit row per deleted Netting, holding everything the node had plus the
        // deleted throws. With no Netting (e.g. fewer than 3 throws), one row for the throws.
        const snapshots = nettings.length > 0
            ? nettings
            : [{ nettingId: null, cropId: null, farmId: throws[0]?.farmId ?? null, pondName: throws[0]?.pondName ?? null, values: {} }];
        const auditIds = [];
        for (const d of snapshots) {
            auditIds.push(await recordPopCountAudit({
                action: 'DELETE',
                nettingId: d.nettingId, cropId: d.cropId, farmId: d.farmId ?? throws[0]?.farmId ?? null,
                pondId, pondName: d.pondName ?? throws[0]?.pondName ?? null, date,
                userId, userName,
                oldValues: { ...d.values, throws }, newValues: null,
            }));
        }
        return response.status(200).send({
            message: "Pop count deleted successfully",
            data: {
                pondId, date,
                deletedThrows: throws.length,
                deletedNettings: nettings.length,
                auditIds,
            },
        });
    } catch (error) {
        logger.error("Error deleting pop count:", error);
        return response.status(500).send({ error: "Error while deleting pop count" });
    }
};

const AUDIT_ACTIONS = ['EDIT', 'DELETE'];
const MAX_AUDIT_LIMIT = 500;

// survivalNumber always equals popCount on a throws Netting, so the logs show them as
// one field. The whole-number popCount is the value kept; survivalNumber is the fallback.
// Only the API response is reshaped; the jsonb stored in bo.pop_count_audit is untouched.
const POP_COUNT_LABEL = 'Survival Number / Popcount';
const mergePopCountFields = (values) => {
    if (!values || (!('popCount' in values) && !('survivalNumber' in values))) return values;
    const merged = {};
    for (const [field, value] of Object.entries(values)) {
        if (field === 'survivalNumber') continue;
        if (field === 'popCount') merged[POP_COUNT_LABEL] = value ?? values.survivalNumber ?? null;
        else merged[field] = value;
    }
    if (!(POP_COUNT_LABEL in merged)) merged[POP_COUNT_LABEL] = values.survivalNumber ?? null;
    return merged;
};

// The Netting screen shows Biomass in tons, but the Netting node stores it in kg.
// The logs convert it to tons (2 decimals, as on the screen) under the screen's label.
// Weekly Biomass stays in kg, as it is on the Netting screen.
const BIOMASS_LABEL = 'Biomass (Tons)';
const biomassToTons = (values) => {
    if (!values || !('biomass' in values)) return values;
    const converted = {};
    for (const [field, value] of Object.entries(values)) {
        if (field !== 'biomass') converted[field] = value;
        else converted[BIOMASS_LABEL] = value === null || value === undefined || value === ''
            ? null
            : Number((Number(value) / 1000).toFixed(2));
    }
    return converted;
};

const formatLogValues = (values) => biomassToTons(mergePopCountFields(values));

// EDIT rows: the fields whose value actually changed, as { field, from, to }.
// DELETE rows have no new values, so nothing is listed.
const changedFields = (row) => {
    if (row.action !== 'EDIT' || !row.newValues) return [];
    const before = row.oldValues || {};
    return Object.keys(row.newValues)
        .filter(field => before[field] !== row.newValues[field])
        .map(field => ({ field, from: before[field] ?? null, to: row.newValues[field] }));
};

// History of pop count edits/deletes (bo.pop_count_audit), newest first.
// Query: farmId | pondId | userId | nettingId (at least one), optional action
// (EDIT/DELETE), startDate/endDate (YYYY-MM-DD, on the pop count's date), limit, offset.
const getPopCountLogs = async (request, response) => {
    try {
        const { farmId, pondId, userId, nettingId, startDate, endDate } = request.query;
        const action = request.query.action ? String(request.query.action).toUpperCase() : undefined;
        if (!farmId && !pondId && !userId && !nettingId) {
            return response.status(400).send({ error: "Missing required field: farmId, pondId, userId or nettingId" });
        }
        if (action && !AUDIT_ACTIONS.includes(action)) {
            return response.status(400).send({ error: "action must be EDIT or DELETE" });
        }
        if ((startDate && !DATE_RE.test(startDate)) || (endDate && !DATE_RE.test(endDate))) {
            return response.status(400).send({ error: "startDate and endDate must be YYYY-MM-DD" });
        }
        const limit = Math.min(Math.max(parseInt(request.query.limit, 10) || 50, 1), MAX_AUDIT_LIMIT);
        const offset = Math.max(parseInt(request.query.offset, 10) || 0, 0);

        const { total, rows } = await getPopCountAuditFromDB({
            farmId, pondId, userId, nettingId, action, startDate, endDate, limit, offset,
        });
        return response.status(200).send({
            total, limit, offset,
            data: rows.map((raw) => {
                const row = {
                    ...raw,
                    oldValues: formatLogValues(raw.oldValues),
                    newValues: formatLogValues(raw.newValues),
                };
                return { ...row, changes: changedFields(row) };
            }),
        });
    } catch (error) {
        logger.error("Error getting pop count logs:", error);
        return response.status(500).send({ error: "Error while retrieving pop count logs" });
    }
};

throwsApiRouter.get('/getThrows', getThrows);
throwsApiRouter.get('/getUserThrowCounts', getUserThrowCounts);
throwsApiRouter.get('/getPopCount', getPopCount);
throwsApiRouter.get('/getPopCountLogs', getPopCountLogs);
throwsApiRouter.get('/getSamplingReport/excel', getSamplingReportExcel);
throwsApiRouter.post('/createThrow', authenticateUser, logUserActivity, createThrow);
throwsApiRouter.put('/updateThrow/:id', authenticateUser, logUserActivity, updateThrow);
throwsApiRouter.delete('/deleteThrow/:id', authenticateUser, logUserActivity, deleteThrow);
throwsApiRouter.put('/updatePopCount', authenticateUser, logUserActivity, updatePopCount);
throwsApiRouter.delete('/deletePopCount', authenticateUser, logUserActivity, deletePopCount);
