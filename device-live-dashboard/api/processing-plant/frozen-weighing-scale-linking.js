import { updateFrozenWeighingScaleLinkingFromGraphDB, updateChilledWeighingScaleLinkingFromGraphDB, removeChilledWeighingScaleLinkingFromGraphDB, updateFrozenWeighingScaleLinkingFromGraphDBV2, updateChilledWeighingScaleLinkingFromGraphDBV2, removeFrozenWeighingScaleLinkingFromGraphDBV2, removeChilledWeighingScaleLinkingFromGraphDBV2 } from "../../interfaces/db/processing-plant/frozen-weighing-scale-linking.js";
import { notifyUpdateConfig } from "../../interfaces/rpc.js";

const isNullSessionId = (sessionId) => sessionId === null || sessionId === '' || (typeof sessionId === 'string' && sessionId.toLowerCase() === 'null');

export const frozenWeighingScaleLinking = async (request, response) => {
    try {
        const { sessionId } = request.query;

        if (sessionId === undefined) {
            return response.status(400).send({
                error: "Missing required query parameter: sessionId"
            });
        }

        const data = await updateFrozenWeighingScaleLinkingFromGraphDB(sessionId);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const chilledWeighingScaleLinking = async (request, response) => {
    try {
        const { sessionId } = request.query;

        if (sessionId === undefined) {
            return response.status(400).send({
                error: "Missing required query parameter: sessionId"
            });
        }

        const data = isNullSessionId(sessionId)
            ? await removeChilledWeighingScaleLinkingFromGraphDB()
            : await updateChilledWeighingScaleLinkingFromGraphDB(sessionId);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const frozenWeighingScaleLinkingV2 = async (request, response) => {
    try {
        const { sessionId, locationIds } = request.body;

        if (sessionId === undefined) {
            return response.status(400).send({
                error: "Missing required field: sessionId"
            });
        }

        if (!Array.isArray(locationIds) || locationIds.length === 0) {
            return response.status(400).send({
                error: "Missing or invalid required field: locationIds (must be a non-empty array)"
            });
        }

        const data = isNullSessionId(sessionId)
            ? await removeFrozenWeighingScaleLinkingFromGraphDBV2(locationIds)
            : await updateFrozenWeighingScaleLinkingFromGraphDBV2(sessionId, locationIds);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const chilledWeighingScaleLinkingV2 = async (request, response) => {
    try {
        const { sessionId, locationIds } = request.body;

        if (sessionId === undefined) {
            return response.status(400).send({
                error: "Missing required field: sessionId"
            });
        }

        if (!Array.isArray(locationIds) || locationIds.length === 0) {
            return response.status(400).send({
                error: "Missing or invalid required field: locationIds (must be a non-empty array)"
            });
        }

        const data = isNullSessionId(sessionId)
            ? await removeChilledWeighingScaleLinkingFromGraphDBV2(locationIds)
            : await updateChilledWeighingScaleLinkingFromGraphDBV2(sessionId, locationIds);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const removeFrozenWeighingScaleLinkingV2 = async (request, response) => {
    try {
        const { locationIds } = request.body;

        if (!Array.isArray(locationIds) || locationIds.length === 0) {
            return response.status(400).send({
                error: "Missing or invalid required field: locationIds (must be a non-empty array)"
            });
        }

        const data = await removeFrozenWeighingScaleLinkingFromGraphDBV2(locationIds);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const removeChilledWeighingScaleLinkingV2 = async (request, response) => {
    try {
        const { locationIds } = request.body;

        if (!Array.isArray(locationIds) || locationIds.length === 0) {
            return response.status(400).send({
                error: "Missing or invalid required field: locationIds (must be a non-empty array)"
            });
        }

        const data = await removeChilledWeighingScaleLinkingFromGraphDBV2(locationIds);

        // Notify update config to all deviceIds
        await notifyUpdateConfig(data, "updateConfig");

        return response.status(200).send({
            message: "success"
        });
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};
