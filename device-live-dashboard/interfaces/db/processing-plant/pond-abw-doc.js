import { driver } from '../neo4j_context.js';
import { logger } from '../../logger.js';

export const getLatestNettingAbwDocByPondIds = async (pondIds) => {
    if (!Array.isArray(pondIds) || pondIds.length === 0) {
        logger.info(`[PondAbwDoc] No pond IDs supplied — returning empty list`);
        return [];
    }
    logger.info(`[PondAbwDoc] Looking up abw/doc for ${pondIds.length} pond(s): ${JSON.stringify(pondIds)}`);
    const session = driver.session();
    try {
        const query = `
            UNWIND $pondIds AS pondId
            MATCH (p:Pond {id: pondId})<-[:HAS]-(:Crop)-[:HAS]->(n:Netting)
            WITH pondId, n
            ORDER BY coalesce(n.createdDateTime, n.updatedAt, 0) DESC
            WITH pondId, collect(n)[0] AS latestNetting
            RETURN pondId, latestNetting.abw AS abw, latestNetting.doc AS doc
        `;
        const result = await session.run(query, { pondIds });
        const rows = result.records.map(r => ({
            pondId: r.get('pondId'),
            abw: r.get('abw'),
            doc: r.get('doc'),
        }));
        logger.info(`[PondAbwDoc] Neo4j returned ${rows.length} netting row(s): ${JSON.stringify(rows)}`);
        const returnedPondSet = new Set(rows.map(r => r.pondId));
        const missing = pondIds.filter(id => !returnedPondSet.has(id));
        if (missing.length > 0) {
            logger.warn(`[PondAbwDoc] No active/latest crop+netting found for pond(s): ${JSON.stringify(missing)}`);
        }
        return rows;
    } catch (error) {
        logger.error(`[PondAbwDoc] Failed to fetch abw/doc for ponds: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
