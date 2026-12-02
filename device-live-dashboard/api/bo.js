import express from 'express';
import {
    addRelationBetweenNodesToDB,
    createChecktryImageToDB,
    createNodeInDB,
    checkDeviceIdExists,
    createNodeWithRelationInDB,
    deleteChecktryImageByIdToDB,
    deletePondDailyConfigToDB,
    deletePondsFromScheduleRoutinePond,
    deleteRelationBetweenNodesToDB,
    deleteNodeAndHasChildrenFromDB,
    deleteRoutineFromDB,
    getAlarmsFromDB,
    getChecktryImageByIdFomDB,
    getChecktryImagesCountFromDB,
    getChecktryImagesFomDB,
    getChecktryImagesForFiltersFromDB,
    getPondNamesByIdsFromDB,
    getDeviceIdUnderNodeHierarchyFromDB,
    getLatestChecktryImagesFomDB,
    getLeafNodesFromDB,
    getNodeHierarchyFromDB,
    getFarmFlatHierarchyFromDB,
    getPondsRoutinesAndConfig,
    getPondsUnderFarmDB,
    getRoutinesFromDB,
    getScheduleRoutinePondFromDB,
    getScheduleRoutinesFromDB,
    getUserActivityFromDB,
    logUserActivityToDB,
    updateAlarmStatusToDB,
    updateDayFeedWeightInPondDailyConfigToDB,
    updateDeviationInPondDailyConfigToDB,
    updateEachSpinFeedInPondDailyConfigToDB,
    updateNodeToDB,
    upsertPondDailyConfigToDB,
    upsertRoutineToDB,
    upsertScheduleRoutinePondToDB,
    upsertScheduleRoutineToDB,
    getNodeLabelFromDB,
    createAndLinkNodeFromDB,
    getDisplayDeviceInfoFromDB,
    updateChecktrayImageFeedDetectionToDB,
    getRolesWithUsersFromDB,
    createSupportTicketToDB,
    deleteSupportTicketFromDB,
    getSupportTicketByIdFromDB,
    getSupportTicketsFromDB,
    updateSupportTicketToDB,
    updateSupportTicketStatusByParentMessageIdToDB,
    getSupportMessageInfoByMessageIdFromDB,
    createSupportMessageInfoToDB, saveSupportTicketInfoToDB,
    getSupportTicketInfoByMessageIdFromDB,
    deleteUserAndDisplayDevicesFromDB
} from '../interfaces/db/bo.js';
import { getPondDataForTruckFeed, getFeedDataForTruckFeed, processTruckFeedReport, generateTruckFeedExcel, getFarmNameById } from "../interfaces/db/truck-feed-report.js";
import { buildImageDays, buildChecktrayImagesHTML, renderChecktrayImagesPDF, inlineThumbnails } from '../utils/checktray-images-pdf.js';
import { logger } from '../interfaces/logger.js';
import { remoteStatsUrls } from '../interfaces/db/stats-pools.js';
import { nanoid } from 'nanoid'

import { MINIO, nodeTypeList, relationList, CANVAS_SCALE, CANVAS_DEVICE_POSITION_LABELS } from '../enum.js';
import fetch from 'node-fetch';
import { createChecktrayObservationFromCheckTryImaagesToDB, createChecktrayObservationToDB } from '../interfaces/db/feeder-checktray-mode.js';
import { createChecktrayObservationWithImageToDB, getChecktrayObservationsFromDB, getLatestChecktrayObservationImagesFromDB } from '../interfaces/db/checktray-observation-v2.js';
import { uploadFileToMinio, gzipResponse } from '../utils.js';
import { sendDeviceLog, sendDeviceLogRaw, sendDeviceLogByLocation } from '../interfaces/device-log-consumer.js';
import { authenticateUser, logUserActivity as logUserActivityMiddleware } from './auth-platform.js';
const { Router } = express;

export const boApiRouter = Router();

// nodeTypes with device log hierarchy support in interfaces/device-log-consumer.js
const DEVICE_LOG_NODE_TYPES = ['FeederLocation', 'HydrophoneLocation', 'StarterLocation'];
const DEVICE_LOG_SUPPORTED_TYPES = {
    'FeederLocation': 'Feeder',
    'HydrophoneLocation': 'Hydrophone',
    'StarterLocation': 'Starter'
};

const createNodeRelation = (async (request, response) => {
    try {
        let { parentNodeType, parentNodeId, nodeType, nodeRelation, properties } = request.body;
        if (!parentNodeId || !parentNodeType || !nodeType || !nodeRelation || !properties) {
            return response.status(400).send({ "message": "Missing required fields" });
        }
        if (nodeTypeList.indexOf(parentNodeType) < 0 || relationList.indexOf(nodeRelation) < 0) {
            return response.status(400).send({ "error": `parentNodeType and nodeType should be of [${nodeTypeList.join(",")}]. childnoderelation should be one [${relationList.join(',')}]` });
        }
        //Save parent child and relation between them 

        let nodeId = nanoid();
        let reslut = await createNodeWithRelationInDB(parentNodeType, parentNodeId, nodeType, nodeId, nodeRelation, properties);
        return response.status(200).send({ "message": "Data saved successfully", data: reslut.properties || {} });

    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

export const createNode = async (request, response) => {
    try {
        const { nodeType, properties } = request.body;

        if (!nodeType || !properties) {
            return response.status(400).send({
                message: "Missing required fields"
            });
        }

        if (nodeTypeList.indexOf(nodeType) < 0) {
            return response.status(400).send({
                error: `nodeType should be of [${nodeTypeList.join(", ")}]`
            });
        }

        // ✅ Only validate deviceId for DisplayDevice
        if (nodeType === "DisplayDevice") {

            if (!properties.deviceId) {
                return response.status(400).send({
                    error: "deviceId is required for DisplayDevice"
                });
            }

            // ✅ Strict duplicate check only for DisplayDevice
            const exists = await checkDeviceIdExists(properties.deviceId, nodeType);
            if (exists) {
                return response.status(409).send({
                    error: "deviceId already exists. Node creation blocked."
                });
            }
        }

        const nodeId = nanoid();
        const result = await createNodeInDB(nodeId, nodeType, properties);

        return response.status(200).send({
            message: "Data saved successfully",
            data: result || {}
        });

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            error: "Error while saving data"
        });
    }
};


const updateNode = (async (request, response) => {
    try {
        let { nodeId, properties, nodeType } = request.body;
        if (!nodeId || !properties || !nodeType) {
            return response.status(400).send({ "message": "Missing required fields" });
        }

        let result = await updateNodeToDB(nodeType, nodeId, properties);
        response.status(200).send({ "message": "Data saved successfully", data: result.properties || {} });

        if (DEVICE_LOG_NODE_TYPES.includes(nodeType)) {
            const { userId, userName } = request.user || {};
            setImmediate(() => sendDeviceLogByLocation(nodeId, DEVICE_LOG_SUPPORTED_TYPES[nodeType], 'CONTROLS_UPDATED', properties, userId, userName));
        }
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});


const getNodeHierarchy = (async (request, response) => {
    try {
        let { nodeType, nodeId, hierarchyDepth, include = '' } = request.query;
        if (nodeType === "") {
            response.status(400).send({ "message": "nodeType cant be empty" });
        }
        if (!nodeTypeList.indexOf(nodeType > -1)) {
            response.status(400).send({ "error": `nodeType should be of [${nodeTypeList.join(",")}]` });
        }
        include = include ? include.split(",") : [];
        let result = await getNodeHierarchyFromDB(nodeType, nodeId, hierarchyDepth || 10, include);
        response.status(200).send({ "message": "", data: result });
    } catch (error) {
        console.log(error);
        response.status(400).send({ "error": "Internal server error" });
    }
});

const getFarmFlatHierarchy = (async (request, response) => {
    try {
        const { farmId, hierarchyDepth } = request.query;
        if (!farmId) {
            return response.status(400).send({ success: false, error: "farmId is required" });
        }
        const { dbId, nodes, rels } = await getFarmFlatHierarchyFromDB(farmId, hierarchyDepth || 10);
        if (nodes.length === 0) {
            return response.status(404).send({ success: false, error: `Farm ${farmId} not found` });
        }
        const canvasOrigin = addCanvasCoordinates(farmId, nodes);
        response.status(200).send({ success: true, rootId: farmId, dbId, ...(canvasOrigin && { canvasOrigin }), nodes, rels });
    } catch (error) {
        logger.error(error);
        response.status(500).send({ success: false, error: "Internal server error" });
    }
});

// Canvas Coordinates Contract: x/y integers relative to the farm reference, half rounded away from zero.
// Adds node.canvas { points, pos, stock } in place and returns canvasOrigin (null when the farm has no reference).
const addCanvasCoordinates = (farmId, nodes) => {
    const farm = nodes.find(n => n.props.id === farmId && n.labels.includes('Farm'));
    const origin = farm && parseLatLng(farm.props.reference);
    if (!origin) return null;
    const cosLat = Math.cos(origin[0] * Math.PI / 180);
    const rnd = v => Math.sign(v) * Math.round(Math.abs(v));
    const xy = (lat, lng) => {
        const x = (Number(lng) - origin[1]) * CANVAS_SCALE * cosLat;
        const y = -(Number(lat) - origin[0]) * CANVAS_SCALE;
        return Number.isFinite(x) && Number.isFinite(y) ? [rnd(x), rnd(y)] : null;
    };
    const xyOf = pos => (Array.isArray(pos) && pos.length >= 2 ? xy(pos[0], pos[1]) : null);
    const pointsOf = list => {
        const pts = list.map(e => (Array.isArray(e) ? xy(e[0], e[1]) : xy(e?.lat, e?.lng)));
        return pts.length && pts.every(Boolean) ? pts : null;
    };

    for (const n of nodes) {
        const p = n.props, label = n.labels[0], c = {};
        let b = null;
        try { b = p.boundaries ? JSON.parse(p.boundaries) : null; } catch (e) { b = null; }
        const objPoints = b?.points && typeof b.points === 'object' && !Array.isArray(b.points) ? Object.values(b.points) : null;

        if ((label === 'Farm' || label === 'Sector') && Array.isArray(b?.points)) {
            c.points = pointsOf(b.points);
        } else if ((label === 'Pond' || label === 'Nursery') && objPoints) {
            c.points = pointsOf(objPoints);
            c.pos = xyOf(b.pondPosition);
            if (p.reference != null) c.stock = xyOf(parseLatLng(p.reference));
        } else if (label === 'AquaBotLocation' && objPoints) {
            c.points = pointsOf(objPoints);
            c.pos = xyOf(b.aquabotPosition);
        } else if (CANVAS_DEVICE_POSITION_LABELS.includes(label)) {
            c.pos = xyOf(b?.devicePosition);
        } else if (label === 'CarrierLocation' || label === 'DASLocation') {
            c.pos = xyOf(b?.devicePosition ?? b?.position) || xyOf(parseLatLng(p.location));
        } else if (label === 'AccessPoint') {
            c.pos = xyOf(parseLatLng(p.location));
        }
        for (const k of Object.keys(c)) if (!c[k]) delete c[k];
        if (Object.keys(c).length) n.canvas = c;
    }
    return { lat: origin[0], lng: origin[1], scale: CANVAS_SCALE };
};

// "lat,lng" -> [lat, lng] numbers, null when missing/invalid
const parseLatLng = s => {
    if (s == null || s === '') return null;
    const parts = String(s).split(',');
    const lat = Number(parts[0]), lng = Number(parts[parts.length - 1]);
    return parts.length >= 2 && Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
};

const addRelationBetweenNodes = (async (request, response) => {
    try {
        let { fromNodeType, fromNodeId, toNodeType, toNodeId, relation } = request.body;
        if (!fromNodeType || !fromNodeId || !toNodeType || !toNodeId || !relation) {
            return response.status(400).send({ "message": "Missing required fields" });
        }

        if (nodeTypeList.indexOf(fromNodeType) < 0 || nodeTypeList.indexOf(toNodeType) < 0 || relationList.indexOf(relation) < 0) {
            return response.status(400).send({ "error": `fromNodeType and toNodeId should be of [${nodeTypeList.join(",")}]. relation should be one [${relationList.join(',')}]` });
        }

        let result = await addRelationBetweenNodesToDB(fromNodeType, fromNodeId, toNodeType, toNodeId, relation);
        response.status(200).send({ "message": "", data: result });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const deleteRelationBetweenNodes = (async (request, response) => {
    try {
        let { fromNodeType, fromNodeId, toNodeType, toNodeId, relation } = request.body;
        if (!fromNodeType || !fromNodeId || !toNodeType || !toNodeId || !relation) {
            return response.status(400).send({ "message": "Missing required fields" });
        }

        if (nodeTypeList.indexOf(fromNodeType) < 0 || nodeTypeList.indexOf(toNodeType) < 0 || relationList.indexOf(relation) < 0) {
            return response.status(400).send({ "error": `fromNodeType and toNodeId should be of [${nodeTypeList.join(",")}]. relation should be one [${relationList.join(',')}]` });
        }

        let result = await deleteRelationBetweenNodesToDB(fromNodeType, fromNodeId, toNodeType, toNodeId, relation);
        response.status(200).send({ "message": "", data: result });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const deleteNode = (async (request, response) => {
    try {
        let { nodeType, nodeId } = request.body;
        if (!nodeType || !nodeId) {
            return response.status(400).send({ "message": "Missing required fields nodeType, nodeId" });
        }
        if (nodeTypeList.indexOf(nodeType) < 0) {
            return response.status(400).send({ "error": `nodeType should be of [${nodeTypeList.join(",")}]` });
        }

        let result = await deleteNodeAndHasChildrenFromDB(nodeType, nodeId);
        if (!result.length) {
            return response.status(404).send({ "error": `${nodeType} with id ${nodeId} not found` });
        }

        response.status(200).send({
            "message": "Node deleted successfully",
            deletedId: result[0].get('deletedId'),
            deletedChildrenCount: result[0].get('deletedChildrenCount')
        });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while deleting node" });
    }
});

const upsertRoutine = (async (request, response) => {
    try {
        let { id, name, category = '', aeration = [], feeder = [] } = request.body;
        if (!name) {
            return response.status(400).send({ "message": "Missing required fields, name" });
        }
        let result = await upsertRoutineToDB(id, name, category, aeration, feeder);
        response.status(200).send({ "message": "success", data: { id: (result[0] || {}).id, ...request.body } });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getRoutines = (async (_request, response) => {
    try {
        let result = await getRoutinesFromDB();
        response.status(200).send(result || []);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const upsertScheduleRoutine = (async (request, response) => {
    try {
        let { id, routineId, name, category = '', startDate, endDate } = request.body;
        if (!routineId || !name || !startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required fields, routineId,name,category,startDate,endData" });
        }
        let result = await upsertScheduleRoutineToDB(id, routineId, name, category, startDate, endDate);
        response.status(200).send({ "message": "success", data: { id: (result[0] || {}).id, ...request.body } });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getScheduleRoutines = (async (_request, response) => {
    try {
        let result = await getScheduleRoutinesFromDB();
        response.status(200).send(result || []);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const upsertScheduleRoutinePond = (async (request, response) => {
    try {
        let { scheduleRoutineId, add = [], del = [] } = request.body;
        if (scheduleRoutineId) {
            let saveCallArr = [];
            for (const item of add) {
                const { pondId, name = '' } = item;
                if (pondId) {
                    saveCallArr.push(upsertScheduleRoutinePondToDB(scheduleRoutineId, pondId, name))
                }
            }
            if (saveCallArr.length > 0) {
                await Promise.all(saveCallArr);
            }
        }
        if (del.length > 0) {
            let saveCallArr = [];
            for (const item of del) {
                if (item) {
                    saveCallArr.push(deletePondsFromScheduleRoutinePond(scheduleRoutineId, item))
                }
            }
            if (saveCallArr.length > 0) {
                await Promise.all(saveCallArr);
            }
        }

        response.status(200).send({ "message": "Saved successfully" });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const deleteRoutine = (async (request, response) => {
    try {
        let { id } = request.body;
        if (!id) {
            return response.status(400).send({ "message": "Missing required fields, id" });
        }
        let resutl = await deleteRoutineFromDB(id);

        response.status(200).send({ "message": "Saved successfully" });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getScheduleRoutinePonds = (async (request, response) => {
    try {
        let { scheduleRoutineId } = request.query;
        if (!scheduleRoutineId) {
            return response.status(400).send({ "message": "Missing required scheduleRoutineId int the query string" });
        }
        let resutl = await getScheduleRoutinePondFromDB(scheduleRoutineId);
        response.status(200).send(resutl || []);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const upsertPondDailyConfig = (async (request, response) => {
    try {
        let { id, pondId, date, dayFeedWeight, eachSpinFeed, feedType, deviation = {} } = request.body;
        if (!pondId || !date || !dayFeedWeight || !eachSpinFeed || !feedType) {
            return response.status(400).send({ "message": "Missing required fields pondId, date, dayFeedWeight, eachSpinFeed, feedType" });
        }
        let resutl = await upsertPondDailyConfigToDB(id, pondId, date, dayFeedWeight, eachSpinFeed, feedType, deviation);
        response.status(200).send(request.body || {});
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const notifyRoutineChange = (async (request, response) => {
    try {
        let { nodeIds, nodeType, user = "server" } = request.body;
        if (!nodeIds || !nodeType) {
            return response.status(400).send({ "message": "Missing required fields nodeIds nodeType" });
        }
        let result = await getDeviceIdUnderNodeHierarchyFromDB(nodeType, nodeIds.split(','));
        let remoteRpcCallBody = [];
        for (const item of result) {
            let deviceId = item.get(0);
            remoteRpcCallBody.push({
                deviceId: deviceId.toUpperCase(),
                user: user,
                method: "updateRoutine",
                params: {
                    version: Date.now(),
                }
            })
        }
        const bulkRpcResponse = await fetch('http://localhost:5000/api/callBulkRpc', {
            method: 'post',
            body: JSON.stringify(remoteRpcCallBody),
            headers: { 'Content-Type': 'application/json' }
        });
        const bulkRpcResponseBody = await bulkRpcResponse.json();

        return response.status(bulkRpcResponse.status).send(bulkRpcResponseBody);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Internal server error" });
    }
});
const notifyConfigChange = (async (request, response) => {
    try {
        let { nodeIds, nodeType, user = "server" } = request.body;
        if (!nodeIds || !nodeType) {
            return response.status(400).send({ "message": "Missing required fields nodeIds nodeType" });
        }
        const userName = request.user?.userName || user;
        let result = await getDeviceIdUnderNodeHierarchyFromDB(nodeType, nodeIds.split(','));
        let remoteRpcCallBody = [];
        for (const item of result) {
            let deviceId = item.get(0);
            remoteRpcCallBody.push({
                deviceId: deviceId.toUpperCase(),
                method: "updateConfig",
                user: userName,
                params: {
                    version: Date.now(),
                }
            })
        }
        const bulkRpcResponse = await fetch('http://localhost:5000/api/callBulkRpc', {
            method: 'post',
            body: JSON.stringify(remoteRpcCallBody),
            headers: { 'Content-Type': 'application/json' }
        });
        const bulkRpcResponseBody = await bulkRpcResponse.json();

        response.status(bulkRpcResponse.status).send(bulkRpcResponseBody);

        const { userId, userName: uName } = request.user || {};
        const rpcBodyMap = new Map(remoteRpcCallBody.map(r => [r.deviceId, r]));
        setImmediate(() => {
            for (const item of bulkRpcResponseBody.data || []) {
                if (item.deviceId) {
                    const rpcItem = rpcBodyMap.get(item.deviceId) || {};
                    sendDeviceLogRaw(item.deviceId, { ...rpcItem, response: item }, uName, userId);
                }
            }
        });
        return;
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getPondsRoutinesAndItsDailyConfig = (async (request, response) => {
    try {
        let { farmId, pondId = '', startDate, endDate } = request.query;
        if ((!farmId && !pondId) || !startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required (farmId or pondId), startDate, endDate in query string" });
        }
        let pondIds = [];
        if (pondId) {
            pondIds = [pondId]
        }
        else {
            let resutl = await getPondsUnderFarmDB(farmId);
            pondIds = resutl.map(x => x.get(0)["id"]);
        }


        let reponseObj = { routines: [], dailyConfigs: [] }
        if (pondIds.length > 0) {
            let dailyRoutinesAndConfigData = await getPondsRoutinesAndConfig(pondIds, startDate, endDate);
            reponseObj = { routines: dailyRoutinesAndConfigData[0].rows, dailyConfigs: dailyRoutinesAndConfigData[1].rows }
        }
        response.status(200).send(reponseObj);

    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});
const updateDeviationInPondDailyConfig = (async (request, response) => {
    try {
        let { pondId, date, deviation } = request.body;
        if (!pondId || !date || !deviation) {
            return response.status(400).send({ "message": "Missing required pondId, date, deviation" });
        }
        let dailyPondConfigData = await updateDeviationInPondDailyConfigToDB(pondId, date, deviation)
        response.status(200).send(dailyPondConfigData);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateEachSpinFeedInPondDailyConfig = (async (request, response) => {
    try {
        let { pondId, date, eachSpinFeed } = request.body;
        if (!pondId || !date || !eachSpinFeed) {
            return response.status(400).send({ "message": "Missing required pondId, date, eachSpinFeed" });
        }
        let dailyPondConfigData = await updateEachSpinFeedInPondDailyConfigToDB(pondId, date, eachSpinFeed)
        response.status(200).send(dailyPondConfigData);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateDayFeedWeighInPondDailyConfig = (async (request, response) => {
    try {
        let { pondId, date, dayFeedWeight } = request.body;
        if (!pondId || !date || !dayFeedWeight) {
            return response.status(400).send({ "message": "Missing required pondId, date, eachSpinFeed" });
        }
        let dailyPondConfigData = await updateDayFeedWeightInPondDailyConfigToDB(pondId, date, dayFeedWeight)
        response.status(200).send(dailyPondConfigData);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const deletePondDailyConfig = (async (request, response) => {
    try {
        let { id } = request.body;
        if (!id) {
            return response.status(400).send({ "message": "Missing required id" });
        }
        await deletePondDailyConfigToDB(id);
        response.status(200).send({ "message": "data deleted" });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const logUserActivity = (async (request, response) => {
    try {
        let { userId, screenId, type, screenIdType = "" } = request.body;
        if (!userId || !screenId || !type) {
            return response.status(400).send({ "message": "Missing required fields userId,  screenId,  type" });
        }
        let userActivitySaveResult = await logUserActivityToDB(userId, screenId, type, screenIdType);
        response.status(200).send(userActivitySaveResult);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});


const getUserActivity = (async (request, response) => {
    try {
        let { userId, startDate, endDate } = request.query;
        if (!userId || !startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required fields userId,startDate,endDate" });
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let userActivityData = await getUserActivityFromDB(userId, startDate.toISOString(), endDate.toISOString());
        response.status(200).send(userActivityData);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getAlarms = (async (request, response) => {
    try {
        let { deviceType, isOpen = true, startDate, endDate } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required fields isOpen,startDate,endDate" });
        }
        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let userActivityData = await getAlarmsFromDB(deviceType, isOpen, startDate.toISOString(), endDate.toISOString());
        response.status(200).send(userActivityData);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateAlarmStatus = (async (request, response) => {
    try {
        let { id, isOpen = true, category, remarks, subCategory, acknowledgeBy, priority } = request.body;
        if (!id || !category || !remarks) {
            return response.status(400).send({ "message": "Missing required fields id, isOpen, category, remarks,subCategory,acknowledgeBy,priority" });
        }
        await updateAlarmStatusToDB(id, isOpen, category, remarks, subCategory, acknowledgeBy, priority);
        response.status(200).send("Data seved succesfully");
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getLeafNodes = (async (request, response) => {
    try {
        let { parentNodeType = "", parentNodeFilters = {}, childNodeType = "", childNodeFilters = {} } = request.body;
        if (!parentNodeType || !childNodeType) {
            return response.status(400).send({ "message": "Missing required fields parentNodeType, childNodeType" });
        }
        let result = await getLeafNodesFromDB(parentNodeType, parentNodeFilters, childNodeType, childNodeFilters);
        response.status(200).send(result.map(x => x.get(0).properties));
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createChecktrayImage = (async (request, response) => {
    try {
        let { pondId = "", feederId = "", checkTryId = "", checkTryName = "", imageUrl = "", farmId = "", sectorId = "", feedRate = 0.0, epoch = 0 } = request.body;
        if (!pondId || !feederId || !checkTryId || !checkTryName || !imageUrl || !epoch) {
            return response.status(400).send({ "message": "Missing required fields pondId, feederId,checkTryId,checkTryName,imageUrl,epoch" });
        }
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        await createChecktryImageToDB(pondId, feederId, checkTryId, checkTryName, imageUrl, farmId, sectorId, feedRate, epochDate, epoch);
        await createChecktrayObservationFromCheckTryImaagesToDB(pondId, feederId, checkTryName, imageUrl, farmId, epoch);
        response.status(200).send("saved successfully");
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createChecktrayObservationImage = (async (request, response) => {
    try {
        let { pondId = "", farmId = "", checkTryId = "", checkTryName = "", imageUrl = "", epoch = 0, remarks = null } = request.body;
        if (!pondId || !farmId || !imageUrl || !epoch) {
            return response.status(400).send({ "message": "Missing required fields pondId, farmId, imageUrl, epoch" });
        }
        const { tz = "UTC" } = request.headers;
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const result = await createChecktrayObservationWithImageToDB({
            farmId, pondId, checkTryId, checkTryName, imageUrl, epoch, epochDate, remarks, tz
        });

        response.status(200).send({
            message: "saved successfully",
            observationId: result.observationId,
            imageId: result.imageId,
            mealSlot: result.mealSlot,
            checkTrayType: result.checkTrayType
        });
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

/**
 * v2 check-tray read: every image for a pond's observations within a date
 * range - one row per image, not reduced to the latest.
 */
const getChecktrayObservations = (async (request, response) => {
    try {
        let { farmId = "", pondId = "", startDate = "", endDate = "" } = request.query;
        if (!farmId || !pondId || !startDate || !endDate) {
            return response.status(400).send({ "message": "Missing required fields farmId, pondId, startDate, endDate" });
        }

        const result = await getChecktrayObservationsFromDB({ farmId, pondId, startDate, endDate });
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while fetching data" });
    }
});

/**
 * v2 check-tray read: latest image per distinct checktrayId for a farm - not
 * scoped to a pond or date, unlike getChecktrayObservations.
 */
const getLatestChecktrayObservationImages = (async (request, response) => {
    try {
        let { farmId = "" } = request.query;
        if (!farmId) {
            return response.status(400).send({ "message": "Missing required field farmId" });
        }

        const result = await getLatestChecktrayObservationImagesFromDB({ farmId });
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while fetching data" });
    }
});

const getChecktrayImages = (async (request, response) => {
    try {
        let { startDate, endDate, pondId = "", feederId = "", farmId = "", sectorId = "" } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send('startDate,endDate cant be empty')
        }
        const { tz = "" } = request.headers

        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let result = await getChecktryImagesFomDB(tz, startDate.toISOString(), endDate.toISOString(), pondId, feederId, farmId, sectorId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

/**
 * Checktray images PDF — every photo in the range as a card grid, grouped by
 * module (sector), each card captioned with checktray name, pond name and the
 * upload date/time.
 *
 * GET /bo/getChecktrayImagesPdf?startDate=&endDate=[&pondId=&sectorId=&farmId=&feederId=]
 * Header: tz (IANA timezone, e.g. Asia/Kolkata) — required, used for the date
 * window and for rendering timestamps.
 *
 * Only startDate/endDate are required; every other filter is optional and they
 * compose (AND across filter types, OR within one). Each accepts multiple ids
 * as a comma-separated list or a repeated param:
 *   pondId=a,b        pondId=a&pondId=b        pondIds=a,b
 */
const getChecktrayImagesPdf = (async (request, response) => {
    try {
        let { startDate, endDate } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send({ error: 'startDate,endDate cant be empty' });
        }
        const { tz = "" } = request.headers;
        if (!tz) {
            return response.status(400).send({ error: 'tz header is required' });
        }

        // Each filter accepts a single id, a comma-separated list, or a repeated
        // query param: pondId=a,b  /  pondId=a&pondId=b  /  pondIds=a,b
        const idList = (...keys) => keys
            .flatMap(key => {
                const raw = request.query[key];
                if (raw === undefined) return [];
                return Array.isArray(raw) ? raw : [raw];
            })
            .flatMap(value => String(value).split(','))
            .map(value => value.trim())
            .filter(Boolean);

        const pondIds = idList('pondId', 'pondIds');
        const feederIds = idList('feederId', 'feederIds');
        const farmIds = idList('farmId', 'farmIds');
        const sectorIds = idList('sectorId', 'sectorIds');

        const startISO = new Date(startDate).toISOString();
        const endISO = new Date(endDate).toISOString();

        const images = await getChecktryImagesForFiltersFromDB(tz, startISO, endISO,
            { pondIds, feederIds, farmIds, sectorIds });

        // Resolve names for exactly the ponds that have images, so the lookup
        // needs no farm scope and still covers harvested ponds.
        const pondDetails = await getPondNamesByIdsFromDB(images.map(row => row.pondId));

        // Title the report after the farm only when the results are from one.
        const farmNames = [...new Set(pondDetails.map(p => p.farmName).filter(Boolean))];
        const farmName = farmNames.length === 1 ? farmNames[0] : '';

        // Date first, then module within each date.
        const { days, totalImages, unmappedCount } = buildImageDays(pondDetails, images, tz);
        if (unmappedCount > 0) {
            logger.warn(`[checktray-pdf] ${unmappedCount} image(s) had no pond match; grouped under "Unmapped"`);
        }

        // Fetch + downscale every photo up front. Originals are ~1MB each, so
        // this is what keeps the PDF small and the render fast.
        const fetchStart = Date.now();
        const { byUrl: inlined, failed } = await inlineThumbnails(
            days.flatMap(day => day.modules.flatMap(mod => mod.images))
        );
        logger.info(`[checktray-pdf] inlined ${totalImages - failed}/${totalImages} thumbnails in ${Date.now() - fetchStart}ms`);
        if (failed > 0) {
            logger.warn(`[checktray-pdf] ${failed} image(s) could not be fetched; rendered blank`);
        }

        const html = buildChecktrayImagesHTML({
            days,
            farmName,
            startDate: String(startDate).slice(0, 10),
            endDate: String(endDate).slice(0, 10),
            totalImages,
            resizeBase: `${process.env.FILEUPLOAD_URL || 'http://localhost:9090'}/img/resize`,
            inlined,
        });

        // ?format=html renders in the browser — useful for tuning the layout
        // without paying for a puppeteer render.
        if (request.query.format === 'html') {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            return response.status(200).send(html);
        }

        const pdfBuffer = await renderChecktrayImagesPDF(html);
        // Name the file after the narrowest filter used; list a couple of ids
        // then fall back to a count so the name stays reasonable.
        const scopePart = (label, ids) => {
            if (ids.length === 0) return '';
            if (ids.length <= 2) return `${label}-${ids.join('-')}`;
            return `${ids.length}-${label}s`;
        };
        const scopeLabel = [farmName, scopePart('sector', sectorIds), scopePart('pond', pondIds)]
            .filter(Boolean).join('-') || 'all';
        const filename = `checktray-images-${scopeLabel.replace(/[^A-Za-z0-9_-]/g, '_')}-${String(startDate).slice(0, 10)}.pdf`;

        response.setHeader('Content-Type', 'application/pdf');
        response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        response.setHeader('Content-Length', pdfBuffer.length);
        return response.status(200).end(pdfBuffer);
    } catch (error) {
        logger.error(`[checktray-pdf] ${error.message}`);
        response.status(500).send({ "error": "Error while generating checktray images PDF" });
    }
});

const getChecktrayImagesCount = (async (request, response) => {
    try {
        let { startDate, endDate, farmId = "" } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send('startDate,endDate cant be empty')
        }
        const { tz = "" } = request.headers

        startDate = new Date(startDate);
        endDate = new Date(endDate);
        let result = await getChecktryImagesCountFromDB(tz, startDate.toISOString(), endDate.toISOString(), farmId);
        response.status(200).send(result?.[0]);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getLatestChecktrayImages = (async (request, response) => {
    try {
        let { farmId = "" } = request.query;
        if (!farmId) {
            return response.status(400).send('farmId cant be empty')
        }
        let result = await getLatestChecktryImagesFomDB(farmId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const updateChecktrayImageFeedDetection = (async (request, response) => {
    try {
        let { id = 0 } = request.query;
        let feedDetection = request.body;
        if (!id) {
            return response.status(400).send('id cant be empty')
        }

        if (feedDetection.timestamped_filename) {
            const fileName = MINIO.ANNOTATION_FOLDER + "/" + feedDetection.timestamped_filename;
            const imageUrl = await uploadFileToMinio(fileName, feedDetection.annotated_image_base64);
            feedDetection.annotated_image_base64 = imageUrl;
        }

        let result = await updateChecktrayImageFeedDetectionToDB(id, feedDetection);
        response.status(200).send("Feed detection updated successfully");
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const deleteChecktrayImage = (async (request, response) => {
    try {
        let { id = "" } = request.query;
        if (!id) {
            return response.status(400).send('id cant be empty')
        }
        let result = await getChecktryImageByIdFomDB(id);
        if (result.length > 0) {
            let { image_url } = result[0];
            let filePath = new URL(image_url).pathname;
            filePath = filePath.replace(/^\/+/, '');
            const fileDeleteResponse = await fetch('http://localhost:9090/delete', {
                method: 'delete',
                body: JSON.stringify(
                    {
                        path: filePath,
                    }
                ),
                headers: { 'Content-Type': 'application/json' }
            });
            await deleteChecktryImageByIdToDB(id);
        }
        response.status(200).send("Image deleted successfully");
    } catch (error) {
        logger.error(error);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const createAndLinkNode = async (req, res) => {
    try {
        const { existingNodeId, label, properties } = req.body;

        // Validate input
        if (!existingNodeId) {
            return res.status(400).json({ error: "Existing node ID is required." });
        }
        if (!label || typeof label !== "string") {
            return res.status(400).json({ error: "Label must be provided and must be a string." });
        }
        if (nodeTypeList.indexOf(label) < 0) {
            return response.status(400).send({ "error": `label should be of [${nodeTypeList.join(",")}]` });
        }
        if (!properties || typeof properties !== "object") {
            return res.status(400).json({ error: "Properties must be provided and must be an object." });
        }

        // Fetch the label of the existing node
        const existingNodeLabel = await getNodeLabelFromDB(existingNodeId);
        if (!existingNodeLabel) {
            return res.status(400).json({ error: `Invalid or unsupported existing node label: ${existingNodeLabel}.` });
        }

        // Validate the relationship
        const expectedRelationship = existingNodeLabel.toUpperCase() + "_CONTAINS";
        const relationIndex = relationList.indexOf(expectedRelationship);
        if (relationIndex < 0) {
            return res.status(400).json({
                error: `Invalid relationship. Expected: ${existingNodeLabel} -- ${expectedRelationship} --> ${label}.`
            });
        }

        // Generate a random ID for the node if not provided
        properties.id = nanoid();

        // Create and link the node
        const result = await createAndLinkNodeFromDB(existingNodeId, label, properties, expectedRelationship);
        return res.status(200).json({ message: "Node created and linked successfully.", data: result });
    } catch (error) {
        console.error("Error creating and linking node:", error);
        return res.status(500).json({ error: "An error occurred while creating and linking the node." });
    }
};

const getDisplayDeviceInfo = async (request, response) => {
    try {
        const { deviceId } = request.params;

        if (!deviceId) {
            return response.status(400).json({
                error: "Device ID is required"
            });
        }

        const result = await getDisplayDeviceInfoFromDB(deviceId);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Display device not found or no associated user/role data"
            });
        }

        return response.status(200).json({
            success: true,
            data: result
        });

    } catch (error) {
        logger.error("Error getting display device info:", error);
        return response.status(500).json({
            success: false,
            error: "An error occurred while retrieving display device information"
        });
    }
};

// GET /api/bo/getDisplayDeviceInfoAllServers/:deviceId
//
// Same data as /getDisplayDeviceInfo/:deviceId, but looked up on every server:
// this one (local Neo4j) plus each peer in REMOTE_STATS_SERVERS, called in
// parallel through their plain /getDisplayDeviceInfo/:deviceId endpoint (which
// only reads that peer's own DB, so there is no re-fan-out). Same fan-out shape
// as getActiveFarmCrops in api/active-farms.js.
//
// `data` is the first match (local first, then peers in REMOTE_STATS_SERVERS
// order), tagged with the server it came from. `servers[]` reports each
// server's outcome (found / not_found / error) so a peer that is down can't be
// mistaken for one that doesn't have the device.
const DISPLAY_DEVICE_REMOTE_TIMEOUT_MS = 15_000;

const fetchRemoteDisplayDeviceInfo = async (baseUrl, deviceId) => {
    const url = `${baseUrl}/api/bo/getDisplayDeviceInfo/${encodeURIComponent(deviceId)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DISPLAY_DEVICE_REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (r.status === 404) return { url: baseUrl, status: 'not_found', data: null };
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.json();
        if (!body?.data) throw new Error('response has no data');
        return { url: baseUrl, status: 'found', data: body.data };
    } catch (err) {
        const error = ctrl.signal.aborted ? `timed out after ${DISPLAY_DEVICE_REMOTE_TIMEOUT_MS}ms` : err.message;
        logger.error(`Remote getDisplayDeviceInfo ${url} failed after ${Date.now() - startedAt}ms: ${error}`);
        return { url: baseUrl, status: 'error', error, data: null };
    } finally {
        clearTimeout(timer);
    }
};

const getDisplayDeviceInfoAllServers = async (request, response) => {
    const { deviceId } = request.params;
    if (!deviceId) {
        return response.status(400).json({ error: "Device ID is required" });
    }

    const localSlice = getDisplayDeviceInfoFromDB(deviceId)
        .then(data => ({ url: 'local', status: data ? 'found' : 'not_found', data }))
        .catch(err => {
            logger.error(`Local getDisplayDeviceInfo failed: ${err.message}`);
            return { url: 'local', status: 'error', error: 'local query failed', data: null };
        });

    const slices = await Promise.all([
        localSlice,
        ...remoteStatsUrls.map(url => fetchRemoteDisplayDeviceInfo(url, deviceId)),
    ]);
    slices[0].serverName = process.env.SERVER_NAME || null;

    const servers = slices.map(({ data: _data, ...server }) => server);
    const match = slices.find(s => s.status === 'found');

    if (!match) {
        return response.status(404).json({
            success: false,
            error: "Display device not found on any server or no associated user/role data",
            servers,
        });
    }

    return response.status(200).json({
        success: true,
        data: { ...match.data, server: match.serverName || match.url },
        servers,
    });
};


const getRolesWithUsers = async (request, response) => {
    try {
        const result = await getRolesWithUsersFromDB();

        // Transform the result into a dictionary format grouped by roleType
        const rolesDict = {};
        for (const role of result) {
            const roleType = role.roleType;
            if (!rolesDict[roleType]) {
                rolesDict[roleType] = [];
            }
            rolesDict[roleType].push({
                roleId: role.roleId,
                roleName: role.roleName,
                users: role.users
            });
        }

        return response.status(200).json({
            success: true,
            data: rolesDict
        });

    } catch (error) {
        logger.error("Error getting roles with users:", error);
        return response.status(500).json({
            success: false,
            error: "An error occurred while retrieving roles and users"
        });
    }
};


const createSupportTicket = async (request, response) => {
    try {
        const data = { ...request.body };
        const saved = await createSupportTicketToDB(data);
        return response.status(200).send({ message: 'Saved successfully', data: saved });
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const updateSupportTicket = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ message: 'Missing required field: id' });
        }
        const { userid, ...updateData } = request.body;
        const updated = await updateSupportTicketToDB(id, updateData);
        if (!updated) {
            return response.status(404).send({ error: 'Support ticket not found' });
        }

        try {
            const { status, remarks } = updateData;
            let message = "";
            let userSuffix = userid ? ` ${userid}` : "";
            if (status === "closed") {
                message = `Fixed by ${userSuffix}`;
            } else if (status === "inprogress") {
                message = `Inprogress by ${userSuffix}`;
            } else if (remarks) {
                message = `${remarks} by ${userSuffix}`;
            }

            if (message && updated.chat_id && updated.message_id) {
                let headers = {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                    'x-phone': process.env.PERISKCOPE_NUMBER
                };
                let result = await fetch('https://api.periskope.app/v1/message/send', {
                    method: 'post',
                    body: JSON.stringify({
                        chat_id: updated.chat_id,
                        message: message,
                        reply_to: updated.message_id
                    }),
                    headers: headers
                });
                console.log(result);
            }
        } catch (e) {
            logger.error("Error sending message to Periskope " + e);
        }

        return response.status(200).send({ message: 'Saved successfully', data: updated });
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const updateTicketStatus = async (request, response) => {
    try {
        const { parentMessageId, status } = request.body;
        if (!parentMessageId || !status) {
            return response.status(400).send({ message: 'Missing required fields: parentMessageId and status' });
        }
        const updated = await updateSupportTicketStatusByParentMessageIdToDB(parentMessageId, status);
        if (!updated) {
            return response.status(404).send({ error: 'Support ticket not found' });
        }
        return response.status(200).send({ message: 'Status updated successfully', data: updated });
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const deleteSupportTicket = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ message: 'Missing required field: id' });
        }
        const deleted = await deleteSupportTicketFromDB(id);
        if (!deleted) {
            return response.status(404).send({ error: 'Support ticket not found' });
        }
        return response.status(200).send({ message: 'Deleted successfully', data: deleted });
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const getSupportTickets = async (request, response) => {
    try {
        const { userid, status } = request.query;
        const rows = await getSupportTicketsFromDB(userid, status);
        return response.status(200).send(rows || []);
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const getSupportTicketById = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ message: 'Missing required field: id' });
        }
        const row = await getSupportTicketByIdFromDB(id);
        if (!row) {
            return response.status(404).send({ error: 'Support ticket not found' });
        }
        return response.status(200).send(row);
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};


const createSupportMessageInfo = async (request, response) => {
    try {
        // Accepts: parentmessageId, mesageId, chartid, phonenumber
        // Mapping to DB: parent_message_id, message_id, chat_id, phone_number
        const { parentmessageId, mesageId, chartid, phonenumber } = request.body;

        // Also support standard camelCase if provided
        const parentId = parentmessageId || request.body.parentMessageId;
        const msgId = mesageId || request.body.messageId;
        const chatId = chartid || request.body.chatId || request.body.chat_id;
        const phone = phonenumber || request.body.phoneNumber || request.body.phone_number;

        if (!msgId) {
            return response.status(400).send({ message: 'Missing required field: messageId (or mesageId)' });
        }

        const saved = await createSupportMessageInfoToDB({
            parent_message_id: parentId,
            message_id: msgId,
            chat_id: chatId,
            phone_number: phone
        });
        return response.status(200).send({ message: 'Saved successfully', data: saved });
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const getSupportMessageInfo = async (request, response) => {
    try {
        const { messageId } = request.params;
        if (!messageId) {
            return response.status(400).send({ message: 'Missing required parameter: messageId' });
        }
        const info = await getSupportMessageInfoByMessageIdFromDB(messageId);
        if (!info) {
            return response.status(404).send({ error: 'Message info not found' });
        }
        return response.status(200).send(info);
    } catch (error) {
        logger.error(error);
        return response.status(400).send({ error: error.message || error });
    }
};

const saveSupportTicketInfo = async (request, response) => {
    try {
        const data = request.body;
        // Validate required fields
        if (!data.message_id) {
            return response.status(400).send({ message: 'Missing required field: message_id' });
        }

        const result = await saveSupportTicketInfoToDB(data);
        return response.status(200).send({
            success: true,
            data: result,
            message: 'Support ticket info saved successfully.'
        });
    } catch (error) {
        logger.error('Error in saveSupportTicketInfo API: ' + error.message);
        return response.status(500).send({
            success: false,
            message: 'Failed to save support ticket info',
            error: error.message
        });
    }
};

const sendSupportTicketReply = async (request, response) => {
    try {
        const { parent_id, message, chat_id } = request.body;

        // Validate required fields
        if (!parent_id || !message || !chat_id) {
            return response.status(400).send({
                success: false,
                message: 'Missing required fields: parent_id, message, chat_id'
            });
        }

        // Verify parent_id exists in bo.supporttickets and retrieve parent info
        const ticketInfo = await getSupportTicketInfoByMessageIdFromDB(parent_id);

        if (!ticketInfo) {
            return response.status(404).send({
                success: false,
                message: 'Parent ticket not found with the provided parent_id'
            });
        }

        // Verify chat_id matches receiver_chat_id
        if (ticketInfo.receiver_chat_id !== chat_id) {
            return response.status(400).send({
                success: false,
                message: 'chat_id does not match the receiver_chat_id in the ticket'
            });
        }

        // Prepare Periskope API request
        const periskopeUrl = 'https://api.periskope.app/v1/message/send';
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
            'x-phone': process.env.PERISKCOPE_NUMBER
        };

        const body = {
            chat_id: ticketInfo.parent_chat_id,
            message: message,
            reply_to: ticketInfo.parent_message_id
        };

        // Send message via Periskope API
        const periskopeResponse = await fetch(periskopeUrl, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(body)
        });

        const periskopeData = await periskopeResponse.json();

        if (!periskopeResponse.ok) {
            logger.error('Periskope API error: ' + JSON.stringify(periskopeData));
            return response.status(periskopeResponse.status).send({
                success: false,
                message: 'Failed to send message via Periskope',
                error: periskopeData
            });
        }

        // Update reply_sent flag to true
        await saveSupportTicketInfoToDB({
            message_id: parent_id,
            parent_message_id: ticketInfo.parent_message_id,
            receiver_chat_id: ticketInfo.receiver_chat_id,
            parent_chat_id: ticketInfo.parent_chat_id,
            reply_sent: true
        });

        return response.status(200).send({
            success: true,
            message: 'Reply sent successfully via Periskope',
            data: {
                periskope_response: periskopeData,
                ticket_info: ticketInfo
            }
        });

    } catch (error) {
        logger.error('Error in sendSupportTicketReply API: ' + error.message);
        return response.status(500).send({
            success: false,
            message: 'Failed to send support ticket reply',
            error: error.message
        });
    }
};

const sendSupportTicketMessage = async (request, response) => {
    try {
        const { message, category, media_url } = request.body;

        if (!message || !category) {
            return response.status(400).send({
                success: false,
                message: 'Missing required fields: message, category'
            });
        }

        const defaultChatId = "918374686110@c.us";
        const categoryChatIdMap = {
            "Feeder": process.env.FEEDER_CHAT_ID || defaultChatId,
            "HydroPhone": process.env.HYDROPHONE_CHAT_ID || defaultChatId,
            "DO": process.env.DO_CHAT_ID || defaultChatId,
            "SW": process.env.SW_CHAT_ID || defaultChatId
        };

        const chat_id = categoryChatIdMap[category] || defaultChatId;

        const periskopeUrl = 'https://api.periskope.app/v1/message/send';
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
            'x-phone': process.env.PERISKCOPE_NUMBER
        };

        const body = {
            chat_id: chat_id,
            message: message
        };

        if (media_url) {
            body.media = {
                type: "image",
                url: media_url,
                filedata: "",
                filename: ""
            };
        }

        const periskopeResponse = await fetch(periskopeUrl, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(body)
        });

        const periskopeData = await periskopeResponse.json();

        if (!periskopeResponse.ok) {
            logger.error('Periskope API error: ' + JSON.stringify(periskopeData));
            return response.status(periskopeResponse.status).send({
                success: false,
                message: 'Failed to send message via Periskope',
                error: periskopeData
            });
        }

        return response.status(200).send({
            success: true,
            message: 'Message sent successfully via Periskope',
            data: {
                periskope_response: periskopeData,
                sent_params: { message, category, chat_id }
            }
        });

    } catch (error) {
        logger.error('Error in sendSupportTicketMessage API: ' + error.message);
        return response.status(500).send({
            success: false,
            message: 'Failed to send support ticket message',
            error: error.message
        });
    }
};


const deleteUserAndDisplayDevices = async (request, response) => {
    try {
        const { userId } = request.body;
        if (!userId) {
            return response.status(400).send({ message: 'Missing required field: userId' });
        }
        const deletedCount = await deleteUserAndDisplayDevicesFromDB(userId);
        if (deletedCount === 0) {
            return response.status(404).send({ error: 'User not found' });
        }
        return response.status(200).send({ success: true, message: 'User and associated display devices deleted successfully' });
    } catch (error) {
        logger.error(error);
        return response.status(500).send({ error: 'Error while deleting user' });
    }
};

export const gettruckfeedreport = async (req, res) => {
    try {
        const { farmId, date, sectorIds = [] } = req.body;
        const { tz = "Asia/Kolkata" } = req.headers;

        if (!farmId || !date) {
            return res.status(400).send('farmId and date required');
        }

        const pondData = await getPondDataForTruckFeed(farmId, sectorIds);
        const feedResult = await getFeedDataForTruckFeed(farmId, date, sectorIds, tz);

        const reportResult = processTruckFeedReport(
            pondData,
            feedResult,
            tz
        );

        const farmName = await getFarmNameById(farmId);

        const excelBuffer = await generateTruckFeedExcel(
            reportResult,
            date,
            farmName,
            farmId
        );

        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );

        res.setHeader(
            'Content-Disposition',
            `attachment; filename=truck-feed-${date}.xlsx`
        );

        res.send(excelBuffer);

    } catch (error) {
        console.error(error);
        res.status(500).send(error.message);
    }
};


boApiRouter.post('/createNodeRelation', authenticateUser, logUserActivityMiddleware, createNodeRelation);
boApiRouter.post('/updateNode', authenticateUser, logUserActivityMiddleware, updateNode);
boApiRouter.post('/addRelationBetweenNodes', authenticateUser, logUserActivityMiddleware, addRelationBetweenNodes);
boApiRouter.post('/deleteRelationBetweenNodes', authenticateUser, logUserActivityMiddleware, deleteRelationBetweenNodes);
boApiRouter.post('/getLeafNodes', authenticateUser, logUserActivityMiddleware, getLeafNodes);

boApiRouter.post('/createNode', authenticateUser, logUserActivityMiddleware, createNode);
boApiRouter.delete('/deleteNode', authenticateUser, logUserActivityMiddleware, deleteNode);
boApiRouter.post('/createAndLinkNode', authenticateUser, logUserActivityMiddleware, createAndLinkNode);
boApiRouter.post('/upsertRoutine', authenticateUser, logUserActivityMiddleware, upsertRoutine);
boApiRouter.post('/upsertScheduleRoutine', authenticateUser, logUserActivityMiddleware, upsertScheduleRoutine);
boApiRouter.post('/upsertScheduleRoutinePond', authenticateUser, logUserActivityMiddleware, upsertScheduleRoutinePond);
boApiRouter.post('/gettruckfeedreport', authenticateUser, logUserActivityMiddleware, gettruckfeedreport);
boApiRouter.delete('/deleteRoutine', authenticateUser, logUserActivityMiddleware, deleteRoutine);
boApiRouter.post('/notifyRoutineChange', authenticateUser, logUserActivityMiddleware, notifyRoutineChange);
boApiRouter.post('/notifyConfigChange', authenticateUser, logUserActivityMiddleware, notifyConfigChange);
boApiRouter.post('/upsertPondDailyConfig', authenticateUser, logUserActivityMiddleware, upsertPondDailyConfig);
boApiRouter.delete('/deletePondDailyConfig', authenticateUser, logUserActivityMiddleware, deletePondDailyConfig);

boApiRouter.post('/updateDeviationInPondDailyConfig', authenticateUser, logUserActivityMiddleware, updateDeviationInPondDailyConfig);
boApiRouter.post('/updateEachSpinFeedInPondDailyConfig', authenticateUser, logUserActivityMiddleware, updateEachSpinFeedInPondDailyConfig);
boApiRouter.post('/updateDayFeedWeighInPondDailyConfig', authenticateUser, logUserActivityMiddleware, updateDayFeedWeighInPondDailyConfig);
boApiRouter.post('/logUserActivity', logUserActivity);
boApiRouter.get('/getUserActivity', getUserActivity);
boApiRouter.get('/getNodesHierarchy', gzipResponse, getNodeHierarchy);
boApiRouter.get('/getFarmFlatHierarchy', gzipResponse, getFarmFlatHierarchy);
boApiRouter.get('/getRoutines', getRoutines);
boApiRouter.get('/getScheduleRoutines', getScheduleRoutines);
boApiRouter.get('/getScheduleRoutinePonds', getScheduleRoutinePonds);
boApiRouter.get('/getPondsRoutinesAndItsDailyConfig', getPondsRoutinesAndItsDailyConfig);
boApiRouter.get('/getAlarms', getAlarms);
boApiRouter.get('/getDisplayDeviceInfo/:deviceId', getDisplayDeviceInfo);
boApiRouter.get('/getDisplayDeviceInfoAllServers/:deviceId', getDisplayDeviceInfoAllServers);
boApiRouter.post('/updateAlarmStatus', authenticateUser, logUserActivityMiddleware, updateAlarmStatus);

boApiRouter.get('/getChecktrayImages', getChecktrayImages);
boApiRouter.get('/getChecktrayImagesCount', getChecktrayImagesCount);
boApiRouter.get('/getChecktrayImagesPdf', getChecktrayImagesPdf);
boApiRouter.get('/getLatestChecktrayImages', getLatestChecktrayImages);
boApiRouter.post('/createChecktrayImage', authenticateUser, logUserActivityMiddleware, createChecktrayImage);

boApiRouter.get('/getChecktryImages', getChecktrayImages);
boApiRouter.get('/getLatestChecktryImages', getLatestChecktrayImages);
boApiRouter.post('/createChecktryImage', authenticateUser, logUserActivityMiddleware, createChecktrayImage);
boApiRouter.post('/createChecktrayObservationImage', authenticateUser, logUserActivityMiddleware, createChecktrayObservationImage);
boApiRouter.get('/getChecktrayObservations', authenticateUser, logUserActivityMiddleware, getChecktrayObservations);
boApiRouter.get('/getLatestChecktrayObservationImages', authenticateUser, logUserActivityMiddleware, getLatestChecktrayObservationImages);
boApiRouter.delete('/deleteChecktrayImage', authenticateUser, logUserActivityMiddleware, deleteChecktrayImage);
boApiRouter.post('/updateChecktrayImageFeedDetection', authenticateUser, logUserActivityMiddleware, updateChecktrayImageFeedDetection);
boApiRouter.get('/getRolesWithUsers', getRolesWithUsers);

boApiRouter.get('/supporttickets', getSupportTickets);
boApiRouter.get('/supporttickets/:id', getSupportTicketById);
boApiRouter.post('/supporttickets', authenticateUser, logUserActivityMiddleware, createSupportTicket);
boApiRouter.put('/supporttickets/updateTicketStatus', authenticateUser, logUserActivityMiddleware, updateTicketStatus);
boApiRouter.put('/supporttickets/:id', authenticateUser, logUserActivityMiddleware, updateSupportTicket);
boApiRouter.delete('/supporttickets/:id', authenticateUser, logUserActivityMiddleware, deleteSupportTicket);
boApiRouter.post('/supporttickets/messageInfo', authenticateUser, logUserActivityMiddleware, createSupportMessageInfo);
boApiRouter.get('/supporttickets/messageInfo/:messageId', getSupportMessageInfo);
boApiRouter.post('/supporttickets/saveInfo', authenticateUser, logUserActivityMiddleware, saveSupportTicketInfo);
boApiRouter.post('/supporttickets/sendReply', authenticateUser, logUserActivityMiddleware, sendSupportTicketReply);
boApiRouter.post('/supporttickets/sendMessage', authenticateUser, logUserActivityMiddleware, sendSupportTicketMessage);
boApiRouter.delete('/deleteUser', authenticateUser, logUserActivityMiddleware, deleteUserAndDisplayDevices);