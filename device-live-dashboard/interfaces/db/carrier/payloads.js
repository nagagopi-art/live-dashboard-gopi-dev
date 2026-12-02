import { nanoid } from 'nanoid';
import { driver } from '../neo4j_context.js';

// Full data for every payload node a CarrierLocation OPERATES -- unlike
// getCarrierConfigFromDB in ./carrier.js (which only projects locationId/type/
// enabled/priority for the lightweight config response), this returns every
// property each payload node carries, since those differ by type (e.g. the
// Feeder payload's gramsPerRotation/augerMotorRpm, see api/carrier/feeder.js).
// Keyed by the CarrierLocation's own id (not the Carrier device's deviceId).
export const getCarrierPayloadsFromDB = async (carrierLocationId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(crl:CarrierLocation{id:"${carrierLocationId}"})
          OPTIONAL MATCH (crl)-[:OPERATES]->(pl:Payload)
          WITH collect(pl) AS plNodes
          RETURN [x IN plNodes WHERE x IS NOT NULL | properties(x)] AS payloads
          `;

        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

// Upserts a CarrierLocation's payload list. A payload that already carries
// an `id` (i.e. one the caller already fetched from /getCarrierPayloads) is
// assumed unchanged and left untouched. Every id-less payload is matched by
// its `type` against whatever the CarrierLocation already operates -- a
// CarrierLocation operates at most one Payload per type, so MERGE on the
// (crl)-[:OPERATES]->(pl) pattern reuses (and updates) that existing node if
// one of that type is already linked -- including one just created earlier
// in this same call, since each session.run() commits before the next runs
// -- rather than creating a duplicate; only a genuinely new type gets a
// brand-new node with a fresh id. Either way every other field in the
// payload (priority, enabled, and any type-specific properties like the
// Feeder payload's gramsPerRotation) is written onto it.
export const upsertCarrierPayloadsToDB = async (carrierLocationId, payloads) => {
    const session = driver.session()
    try {
        const results = [];
        for (const payload of payloads) {
            if (payload.id) {
                results.push(payload);
                continue;
            }

            const { type, ...props } = payload;
            const query = `
              MATCH (crl:CarrierLocation {id: $carrierLocationId})
              MERGE (crl)-[:OPERATES]->(pl:Payload {type: $type})
              ON CREATE SET pl.id = $newId
              SET pl += $props
              RETURN properties(pl) AS payload
              `;
            const result = await session.run(query, { carrierLocationId, type, newId: nanoid(), props });
            if (result.records.length > 0) {
                results.push(result.records[0].get('payload'));
            }
        }
        return results;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}
