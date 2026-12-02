import { logger } from "../../logger.js";
import { driver } from "../neo4j_context.js";

export async function updateFrozenWeighingScaleLinkingFromGraphDB(sessionId) {
    const session = driver.session();

    try {
        const query = `
            MATCH (f:FrozenSection)-[:FROZENSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            SET wl.sessionId = $sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, { sessionId });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error updating frozen weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function updateFrozenWeighingScaleLinkingFromGraphDBV2(sessionId, locationIds) {
    const session = driver.session();

    try {
        const query = `
            MATCH (f:FrozenSection)-[:FROZENSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            WHERE wl.id IN $locationIds
            SET wl.sessionId = $sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, { sessionId, locationIds });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error updating frozen weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function removeFrozenWeighingScaleLinkingFromGraphDBV2(locationIds) {
    const session = driver.session();

    try {
        const query = `
            MATCH (f:FrozenSection)-[:FROZENSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            WHERE wl.id IN $locationIds
            REMOVE wl.sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, { locationIds });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error removing frozen weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function updateChilledWeighingScaleLinkingFromGraphDB(sessionId) {
    const session = driver.session();

    try {
        const query = `
            MATCH (:ChilledSection)-[:CHILLEDSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            SET wl.sessionId = $sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, {sessionId });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error updating chilled weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function removeChilledWeighingScaleLinkingFromGraphDB() {
    const session = driver.session();

    try {
        const query = `
            MATCH (:ChilledSection)-[:CHILLEDSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            REMOVE wl.sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query);
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error removing chilled weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function updateChilledWeighingScaleLinkingFromGraphDBV2(sessionId, locationIds) {
    const session = driver.session();

    try {
        const query = `
            MATCH (:ChilledSection)-[:CHILLEDSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            WHERE wl.id IN $locationIds
            SET wl.sessionId = $sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, { sessionId, locationIds });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error updating chilled weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function removeChilledWeighingScaleLinkingFromGraphDBV2(locationIds) {
    const session = driver.session();

    try {
        const query = `
            MATCH (:ChilledSection)-[:CHILLEDSECTION_CONTAINS]->(wl:WeighingLocation)-[:HAS]->(ws:WeighingScale)
            WHERE wl.id IN $locationIds
            REMOVE wl.sessionId
            RETURN ws.deviceId
        `;
        const result = await session.run(query, { locationIds });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(`Error removing chilled weighing scale linking from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}
