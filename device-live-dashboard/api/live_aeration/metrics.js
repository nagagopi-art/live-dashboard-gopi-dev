import { Router } from 'express';
import { logger } from '../../interfaces/logger.js';
import { getAeratorLocationsByFarmIdFromDB, getAerationMetricsByFarmIdFromDB, getAeratorUptimeTodayByLocationFromDB, getAeratorStatesByLocationIdsFromDB, getAeratorsByPondIdFromDB, getAeratorTreeByFarmIdFromDB, getPondCropAndNettingDetailsByFarmId } from '../../interfaces/db/starter.js';
import { getOngoingAeratorOfflineCountsByFarmIdFromDB } from '../../interfaces/db/live_aeration/offline.js';
import { getPondUptimeAndDoTodayFromDB, getFarmIdBySectorIdFromDB } from '../../interfaces/db/live_aeration/metrics.js';

export const aerationMetricsApiRouter = Router();

// LIVE tab scope: farmId and sectorId are interchangeable entry points -- either one
// alone is enough. sectorId on its own resolves its owning farm, because every
// underlying query is farm-rooted; passing both keeps farmId authoritative and
// treats sectorId purely as a filter.
// Returns { farmId, sectorId } to query with, or { error } for the caller to 400/200.
const resolveFarmScope = async (farmId, sectorId) => {
    if (farmId) return { farmId, sectorId };
    if (!sectorId) return { error: 'Missing required param: farmId or sectorId' };

    const resolved = await getFarmIdBySectorIdFromDB(sectorId);
    // Unknown sector -- caller returns its empty payload, matching an unknown farmId.
    if (!resolved) return { notFound: true };
    return { farmId: resolved, sectorId };
};

const getAerationMetrics = async (req, res) => {
    try {
        const { farmId } = req.query;
        const tz = req.headers.tz || 'UTC';
        if (!farmId) {
            return res.status(400).json({ error: 'Missing required param: farmId' });
        }

        const [locations, stateRows, uptimeRows] = await Promise.all([
            getAeratorLocationsByFarmIdFromDB(farmId),
            getAerationMetricsByFarmIdFromDB(farmId),
            getAeratorUptimeTodayByLocationFromDB(farmId, tz),
        ]);

        const stateMap  = new Map(stateRows.map(r => [r.locationId, r.state]));
        const uptimeMap = new Map(uptimeRows.map(r => [r.locationId, parseFloat(r.uptimeHours) || 0]));

        let totalAerators  = locations.length;
        let runningAerators = 0;
        let totalHp        = 0;
        let runningHp      = 0;
        let totalUptimeHours = 0;
        let totalHpToday   = 0;

        for (const loc of locations) {
            const uptimeHours = uptimeMap.get(loc.locationId) || 0;
            totalHp          += loc.hp;
            totalUptimeHours += uptimeHours;
            totalHpToday     += uptimeHours * loc.hp;
            if (stateMap.get(loc.locationId) === true) {
                runningAerators++;
                runningHp += loc.hp;
            }
        }

        totalHpToday = Math.round(totalHpToday * 100) / 100;

        res.status(200).json({ totalAerators, runningAerators, totalHp, runningHp, totalUptimeHours, totalHpToday });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

// LIVE tab -> top KPI cells: aerators on, HP on, ponds aerating, uptime today,
// offline starters. Separate from GET / (which stays farm-wide and unchanged) because
// this one is sector-aware -- the dashboard's sector pills filter every cell.
//
// Built on getAeratorTreeByFarmIdFromDB rather than getAeratorLocationsByFarmIdFromDB
// because the tree carries pondId/sectorId, which both the sector filter and the
// per-pond rollups need. Per-aerator hp is the same in both.
//
// No fault cell -- "Active faults" is dropped from the dashboard.
const getLiveKpis = async (req, res) => {
    try {
        const tz = req.headers.tz || 'UTC';
        const scope = await resolveFarmScope(req.query.farmId, req.query.sectorId);
        if (scope.error) {
            return res.status(400).json({ error: scope.error });
        }
        const emptyKpis = {
            totalAerators: 0, runningAerators: 0, totalHp: 0, runningHp: 0,
            totalUptimeHours: 0, totalHpToday: 0,
            pondsAerating: 0, pondsTotal: 0, offlineStarters: 0,
        };
        if (scope.notFound) {
            return res.status(200).json(emptyKpis);
        }
        const { farmId, sectorId } = scope;

        const [treeRows, stateRows, uptimeRows] = await Promise.all([
            getAeratorTreeByFarmIdFromDB(farmId),
            getAerationMetricsByFarmIdFromDB(farmId),
            getAeratorUptimeTodayByLocationFromDB(farmId, tz),
        ]);

        const locations = sectorId ? treeRows.filter(r => r.sectorId === sectorId) : treeRows;
        if (locations.length === 0) {
            return res.status(200).json(emptyKpis);
        }

        const stateMap  = new Map(stateRows.map(r => [r.locationId, r.state]));
        const uptimeMap = new Map(uptimeRows.map(r => [r.locationId, parseFloat(r.uptimeHours) || 0]));

        let totalAerators  = locations.length;
        let runningAerators = 0;
        let totalHp        = 0;
        let runningHp      = 0;
        let totalUptimeHours = 0;
        let totalHpToday   = 0;

        // Installed vs running per pond -- "ponds aerating" is ponds with >= 1 running.
        const pondAerators = new Map();

        for (const loc of locations) {
            const uptimeHours = uptimeMap.get(loc.locationId) || 0;
            const isOn = stateMap.get(loc.locationId) === true;
            totalHp          += loc.hp;
            totalUptimeHours += uptimeHours;
            totalHpToday     += uptimeHours * loc.hp;
            if (isOn) {
                runningAerators++;
                runningHp += loc.hp;
            }

            if (!pondAerators.has(loc.pondId)) pondAerators.set(loc.pondId, { installed: 0, running: 0 });
            const pond = pondAerators.get(loc.pondId);
            pond.installed++;
            if (isOn) pond.running++;
        }

        totalHp          = Math.round(totalHp * 100) / 100;
        runningHp        = Math.round(runningHp * 100) / 100;
        totalUptimeHours = Math.round(totalUptimeHours * 100) / 100;
        totalHpToday     = Math.round(totalHpToday * 100) / 100;

        const pondsTotal = pondAerators.size;
        let pondsAerating = 0;
        for (const pond of pondAerators.values()) {
            if (pond.running > 0) pondsAerating++;
        }

        // A pond counts as one offline starter only when EVERY installed aerator has an
        // ongoing offline session. Ponds absent from the tree are ignored (nothing installed).
        const offlineRows = await getOngoingAeratorOfflineCountsByFarmIdFromDB(farmId, [...pondAerators.keys()]);
        let offlineStarters = 0;
        for (const row of offlineRows) {
            const pond = pondAerators.get(row.pondId);
            if (pond && pond.installed > 0 && row.offlineCount >= pond.installed) offlineStarters++;
        }

        res.status(200).json({
            totalAerators, runningAerators, totalHp, runningHp, totalUptimeHours, totalHpToday,
            pondsAerating, pondsTotal, offlineStarters,
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

// LIVE tab -> "Is each pond getting enough aeration?" -- one row per pond, matching
// the table's columns exactly: POND, DOC, BIOMASS, HP ON, DO NOW, UPTIME TODAY.
//
// hpOn only, with no HP target/need: bo.aerator_running_status.requested_hp is
// user-entered and defaults to 0, so it cannot serve as a derived requirement.
// Deliberately NOT returned (no column for them): stockingDensity, aeratorsOn/
// aeratorsTotal, doAt. Add them back only when the table actually grows a column.
const getLiveAdequacy = async (req, res) => {
    try {
        const tz = req.headers.tz || 'UTC';
        const scope = await resolveFarmScope(req.query.farmId, req.query.sectorId);
        if (scope.error) {
            return res.status(400).json({ error: scope.error });
        }
        if (scope.notFound) {
            return res.status(200).json([]);
        }
        const { farmId, sectorId } = scope;

        const [treeRows, stateRows, cropRecords] = await Promise.all([
            getAeratorTreeByFarmIdFromDB(farmId),
            getAerationMetricsByFarmIdFromDB(farmId),
            getPondCropAndNettingDetailsByFarmId(farmId),
        ]);

        const rows = sectorId ? treeRows.filter(r => r.sectorId === sectorId) : treeRows;
        if (rows.length === 0) {
            return res.status(200).json([]);
        }

        const stateMap = new Map(stateRows.map(r => [r.locationId, r.state === true]));
        const cropMap  = cropRecords[0]?.get('result') || {};

        // Roll the aerator tree up per pond.
        const pondIndex = new Map();
        for (const row of rows) {
            if (!pondIndex.has(row.pondId)) {
                pondIndex.set(row.pondId, {
                    pondId: row.pondId, pondName: row.pondName,
                    sectorId: row.sectorId, sectorName: row.sectorName,
                    hpOn: 0,
                });
            }
            const pond = pondIndex.get(row.pondId);
            if (stateMap.get(row.locationId) === true) {
                pond.hpOn = Math.round((pond.hpOn + row.hp) * 100) / 100;
            }
        }

        const pondIds = [...pondIndex.keys()];
        const uptimeDoRows = await getPondUptimeAndDoTodayFromDB(pondIds, tz);
        const uptimeDoMap = new Map(uptimeDoRows.map(r => [r.pondId, r]));

        // Ponds with no active crop keep doc/biomass null (harvested) rather than being
        // dropped -- the dashboard greys them out instead of hiding them.
        const response = pondIds.map(pondId => {
            const pond = pondIndex.get(pondId);
            const crop = cropMap[pondId] || {};
            const stat = uptimeDoMap.get(pondId) || {};
            return {
                ...pond,
                doc: crop.doc ?? null,
                biomass: crop.biomass ?? null,
                doNow: stat.doNow !== undefined && stat.doNow !== null ? parseFloat(stat.doNow) : null,
                uptimeHoursToday: parseFloat(stat.uptimeHoursToday) || 0,
            };
        });

        res.status(200).json(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getAeratorStatusByFarm = async (req, res) => {
    try {
        const { farmId } = req.query;
        if (!farmId) {
            return res.status(400).json({ error: 'Missing required param: farmId' });
        }

        const [rows, stateRows] = await Promise.all([
            getAeratorTreeByFarmIdFromDB(farmId),
            getAerationMetricsByFarmIdFromDB(farmId),
        ]);

        if (rows.length === 0) {
            return res.status(200).json({ totalAerators: 0, runningAerators: 0, sectors: [] });
        }

        const stateMap = new Map(stateRows.map(r => [r.locationId, r.state === true]));

        // Build nested sector → pond → aerators
        const sectorIndex = new Map();
        const pondIndex   = new Map();

        for (const row of rows) {
            if (!sectorIndex.has(row.sectorId)) {
                sectorIndex.set(row.sectorId, {
                    sectorId: row.sectorId, sectorName: row.sectorName,
                    totalAerators: 0, runningAerators: 0, totalHp: 0, runningHp: 0, ponds: [],
                });
            }
            const sector = sectorIndex.get(row.sectorId);

            const pondKey = `${row.sectorId}:${row.pondId}`;
            if (!pondIndex.has(pondKey)) {
                const pond = { pondId: row.pondId, pondName: row.pondName, totalAerators: 0, runningAerators: 0, totalHp: 0, runningHp: 0, aerators: [] };
                pondIndex.set(pondKey, pond);
                sector.ponds.push(pond);
            }
            const pond = pondIndex.get(pondKey);

            const isOn = stateMap.get(row.locationId) ?? false;
            pond.aerators.push({ locationId: row.locationId, name: row.locationName, status: isOn ? 'ON' : 'OFF', hp: row.hp });
            pond.totalAerators++;
            pond.totalHp = Math.round((pond.totalHp + row.hp) * 100) / 100;
            if (isOn) { pond.runningAerators++; pond.runningHp = Math.round((pond.runningHp + row.hp) * 100) / 100; }
            sector.totalAerators++;
            sector.totalHp = Math.round((sector.totalHp + row.hp) * 100) / 100;
            if (isOn) { sector.runningAerators++; sector.runningHp = Math.round((sector.runningHp + row.hp) * 100) / 100; }
        }

        const sectors = [...sectorIndex.values()];
        const totalAerators   = sectors.reduce((s, x) => s + x.totalAerators, 0);
        const runningAerators = sectors.reduce((s, x) => s + x.runningAerators, 0);
        const totalHp         = Math.round(sectors.reduce((s, x) => s + (x.totalHp || 0), 0) * 100) / 100;
        const runningHp       = Math.round(sectors.reduce((s, x) => s + (x.runningHp || 0), 0) * 100) / 100;

        res.status(200).json({ totalAerators, runningAerators, totalHp, runningHp, sectors });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationMetricsApiRouter.get('/', getAerationMetrics);
aerationMetricsApiRouter.get('/farmStatus', getAeratorStatusByFarm);
// LIVE tab endpoints (new). The routes above are pre-existing -- names unchanged.
aerationMetricsApiRouter.get('/liveKpis', getLiveKpis);
aerationMetricsApiRouter.get('/liveAdequacy', getLiveAdequacy);
