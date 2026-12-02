import { logger } from "../../logger.js";
import { driver } from "../neo4j_context.js";

export async function getPackingSectionsFromGraphDB() {
    const session = driver.session();

    try {
        const query = `
            MATCH (c:Client)-[:CLIENT_CONTAINS]->(p:ProcessingPlant)
                  -[:PROCESSINGPLANT_CONTAINS]->(n)
                  -[:FROZENSECTION_CONTAINS]->(ps:PackingSection)
            WITH DISTINCT n,
                 CASE labels(n)[0]
                     WHEN 'ChilledSection' THEN 'Chilled'
                     WHEN 'FrozenSection'  THEN 'Frozen'
                     ELSE labels(n)[0]
                 END AS packingType,
                 collect([ps.id, [ps.type]]) AS sectionPairs
            WITH packingType, apoc.map.fromPairs(sectionPairs) AS sectionMap
            WITH collect([packingType, sectionMap]) AS pairs
            RETURN apoc.map.fromPairs(pairs) AS json;
        `;
        const result = await session.run(query);
        const record = result.records[0];

        if (!record) {
            return {};
        }

        return record.get('json');
    } catch (error) {
        logger.error(`Error fetching packing sections from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function getFrozenWeighingLocationsFromGraphDB() {
    const session = driver.session();

    try {
        const query = `
            MATCH (:FrozenSection)-[:FROZENSECTION_CONTAINS]->(wl:WeighingLocation)
            RETURN {
                locationName: wl.name,
                locationId: wl.id,
                sessionId: wl.sessionId
            } AS result
        `;
        const result = await session.run(query);
        return result.records.map(record => record.get('result'));
    } catch (error) {
        logger.error(`Error fetching weighing locations from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function getChilledWeighingLocationsFromGraphDB() {
    const session = driver.session();

    try {
        const query = `
            MATCH (:ChilledSection)-[:CHILLEDSECTION_CONTAINS]->(wl:WeighingLocation)
            RETURN {
                locationName: wl.name,
                locationId: wl.id,
                sessionId: wl.sessionId
            } AS result
        `;
        const result = await session.run(query);
        return result.records.map(record => record.get('result'));
    } catch (error) {
        logger.error(`Error fetching weighing locations from graph DB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}
