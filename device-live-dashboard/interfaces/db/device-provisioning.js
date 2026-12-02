import neo4j from 'neo4j-driver';
import { logger } from '../logger.js';
import { driver } from './neo4j_context.js';
import { pool } from './db_context.js';

const buildBoundaries = (deviceName, location, neoId) => {
    const [lat, lng] = location.split(',').map(s => parseFloat(s.trim()));
    return JSON.stringify({ deviceName, devicePosition: [lat, lng], id: neoId.toString() });
};

export const createHydrophoneLocationAndDeviceToDB = async (pondId, zoneId, deviceName, deviceId, location, locationId, hydrophoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})<-[:POND_CONTAINS]-(p:Pond {id: $pondId})
            CREATE (hpl:HydrophoneLocation {id: $locationId, name: $deviceName, location: $location, createdAt: datetime()})
            CREATE (hp:Hydrophone {id: $hydrophoneId, deviceId: $deviceId, createdAt: datetime()})
            CREATE (hpl)-[:HAS]->(hp)
            CREATE (z)-[:ZONE_CONTAINS]->(hpl)
            RETURN hpl.id AS locationId, hp.deviceId AS deviceId, hp.id AS hydrophoneId, z.id AS zoneId, p.id AS pondId, id(hpl) AS neoId
        `;
        const result = await session.run(query, { pondId, zoneId, deviceName, deviceId, location, locationId, hydrophoneId });
        if (result.records.length === 0) return null;
        const r = result.records[0];
        const boundaries = buildBoundaries(deviceName, location, r.get('neoId'));
        await session.run(
            `MATCH (hpl:HydrophoneLocation {id: $locationId}) SET hpl.boundaries = $boundaries`,
            { locationId, boundaries }
        );
        return {
            locationId: r.get('locationId'),
            hydrophoneId: r.get('hydrophoneId'),
            deviceName,
            location,
            boundaries,
            deviceId: r.get('deviceId'),
            zoneId: r.get('zoneId'),
            pondId: r.get('pondId')
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const createDoLocationAndDeviceToDB = async (pondId, deviceName, deviceId, location, locationId, doId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            CREATE (dl:DoLocation {id: $locationId, name: $deviceName, location: $location, createdAt: datetime()})
            CREATE (d:DO {id: $doId, deviceId: $deviceId, createdAt: datetime()})
            CREATE (dl)-[:HAS]->(d)
            CREATE (p)-[:POND_CONTAINS]->(dl)
            RETURN dl.id AS locationId, d.deviceId AS deviceId, d.id AS doId, p.id AS pondId, id(dl) AS neoId
        `;
        const result = await session.run(query, { pondId, deviceName, deviceId, location, locationId, doId });
        if (result.records.length === 0) return null;
        const r = result.records[0];
        const boundaries = buildBoundaries(deviceName, location, r.get('neoId'));
        await session.run(
            `MATCH (dl:DoLocation {id: $locationId}) SET dl.boundaries = $boundaries`,
            { locationId, boundaries }
        );
        return {
            locationId: r.get('locationId'),
            doId: r.get('doId'),
            deviceName,
            location,
            boundaries,
            deviceId: r.get('deviceId'),
            pondId: r.get('pondId')
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getZoneHydrophoneLocationFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone {id: $zoneId})
            RETURN hpl.id AS hydrophoneLocationId
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(r => r.get('hydrophoneLocationId'));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getZoneFeederLocationsFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone {id: $zoneId})
            RETURN fl.id AS feederLocationId
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(r => r.get('feederLocationId'));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const createStarterLocationAndStarterToDB = async (sectorId, deviceName, deviceId, location, locationId, starterId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (s:Sector {id: $sectorId})
            MERGE (s)-[:SECTOR_CONTAINS]->(pb:PanelBoard)
            CREATE (sl:StarterLocation {id: $locationId, name: $deviceName, location: $location, createdAt: datetime()})
            CREATE (starter:Starter {id: $starterId, name: $deviceName, deviceId: $deviceId, createdAt: datetime()})
            CREATE (sl)-[:HAS]->(starter)
            CREATE (pb)-[:PANELBOARD_CONTAINS]->(sl)
            RETURN sl.id AS locationId, starter.deviceId AS deviceId, starter.id AS starterId, s.id AS sectorId, id(sl) AS slNeoId
        `;
        const result = await session.run(query, { sectorId, deviceName, deviceId, location, locationId, starterId });
        if (result.records.length === 0) return null;
        const r = result.records[0];

        const boundaries = buildBoundaries(deviceName, location, r.get('slNeoId'));
        await session.run(
            `MATCH (sl:StarterLocation {id: $locationId}) SET sl.boundaries = $boundaries`,
            { locationId, boundaries }
        );

        return {
            locationId: r.get('locationId'),
            starterId: r.get('starterId'),
            deviceName,
            location,
            boundaries,
            deviceId: r.get('deviceId'),
            sectorId: r.get('sectorId')
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const createAeratorLocationToDB = async (pondId, deviceName, sequenceNumber, hp, locationId, location) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            MERGE (p)-[:POND_CONTAINS]->(aerators:Aerators)
            CREATE (al:AeratorLocation {id: $locationId, name: $deviceName, location: $location, sequenceNumber: $sequenceNumber, hp: $hp, createdAt: datetime()})
            CREATE (aerators)-[:AERATORS_CONTAINS]->(al)
            RETURN al.id AS locationId, p.id AS pondId, id(al) AS neoId
        `;
        const result = await session.run(query, { pondId, deviceName, location, sequenceNumber, hp, locationId });
        if (result.records.length === 0) return null;
        const r = result.records[0];
        const boundaries = buildBoundaries(deviceName, location, r.get('neoId'));
        await session.run(
            `MATCH (al:AeratorLocation {id: $locationId}) SET al.boundaries = $boundaries`,
            { locationId, boundaries }
        );
        return {
            locationId: r.get('locationId'),
            deviceName,
            location,
            boundaries,
            sequenceNumber,
            hp,
            pondId: r.get('pondId')
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const linkAeratorsToStarterToDB = async (starterId, connections) => {
    const session = driver.session();
    try {
        const aeratorIds = connections.map(c => c.aeratorId);

        // Step 1: Remove OPERATES relationships for aerators not in the new connections
        await session.run(
            `MATCH (sl:StarterLocation {id: $starterId})-[r:OPERATES]->(al:AeratorLocation)
             WHERE NOT al.id IN $aeratorIds
             SET al.port = null, al.updatedAt = datetime()
             DELETE r`,
            { starterId, aeratorIds }
        );

        // Step 2: Get StarterLocation info and merge OPERATES relationships
        const dataResult = await session.run(
            `MATCH (sl:StarterLocation {id: $starterId})
             WITH sl, keys(sl) AS slKeys
             UNWIND $connections AS conn
             MATCH (al:AeratorLocation {id: conn.aeratorId})
             MERGE (sl)-[:OPERATES]->(al)
             SET al.port = toInteger(conn.port), al.updatedAt = datetime()
             RETURN slKeys, id(al) AS alNeoId, al.id AS alId, al.name AS alName, conn.port AS port`,
            { starterId, connections }
        );

        if (dataResult.records.length === 0) return null;

        const first = dataResult.records[0];
        const slKeys = first.get('slKeys');

        // Build port map for new connections
        const newPortKeys = new Set();
        const portMap = {};

        for (const record of dataResult.records) {
            const port = parseInt(record.get('port'));
            const portKey = `port${port}`;
            newPortKeys.add(portKey);
            portMap[portKey] = JSON.stringify({
                id: record.get('alNeoId').toString(),
                nodeId: record.get('alId'),
                name: record.get('alName'),
                port: String(port)
            });
        }

        // Step 3: Set new port properties
        await session.run(
            `MATCH (sl:StarterLocation {id: $starterId})
             SET sl += $portMap, sl.updatedAt = datetime()`,
            { starterId, portMap }
        );

        // Step 4: Explicitly remove portX properties not in new connections
        // SET n.key = null is the reliable way to remove properties in all Neo4j versions
        const existingPortKeys = slKeys.filter(k => /^port\d+$/.test(k));
        const removedPortKeys = existingPortKeys.filter(k => !newPortKeys.has(k));
        if (removedPortKeys.length > 0) {
            const removeClause = removedPortKeys.map(k => `sl.${k}`).join(', ');
            await session.run(
                `MATCH (sl:StarterLocation {id: $starterId}) REMOVE ${removeClause}`,
                { starterId }
            );
        }

        return {
            starterId,
            ports: portMap
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const linkHydrophoneToFeedersToDB = async (hydrophoneLocationId, feederLocationIds) => {
    if (!feederLocationIds || feederLocationIds.length === 0) return;
    const session = driver.session();
    try {
        const query = `
            MATCH (hpl:HydrophoneLocation {id: $hydrophoneLocationId})
            UNWIND $feederLocationIds AS fId
            MATCH (fl:FeederLocation {id: fId})
            MERGE (hpl)-[:OPERATES]->(fl)
        `;
        await session.run(query, { hydrophoneLocationId, feederLocationIds });
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

// ---------------------------------------------------------------------------
// Device delete / restore
// ---------------------------------------------------------------------------
// deleteDevice snapshots everything it removes into bo.deleted_devices (see
// migrations/deleted_devices.sql) so restoreDevice can recreate the same nodes, ids,
// properties and links.

// Neo4j property types that JSON would flatten, with the fields needed to rebuild them.
const SNAPSHOT_TYPES = [
    ['datetime', neo4j.isDateTime, neo4j.types.DateTime, ['year', 'month', 'day', 'hour', 'minute', 'second', 'nanosecond', 'timeZoneOffsetSeconds', 'timeZoneId']],
    ['localdatetime', neo4j.isLocalDateTime, neo4j.types.LocalDateTime, ['year', 'month', 'day', 'hour', 'minute', 'second', 'nanosecond']],
    ['date', neo4j.isDate, neo4j.types.Date, ['year', 'month', 'day']],
    ['time', neo4j.isTime, neo4j.types.Time, ['hour', 'minute', 'second', 'nanosecond', 'timeZoneOffsetSeconds']],
    ['localtime', neo4j.isLocalTime, neo4j.types.LocalTime, ['hour', 'minute', 'second', 'nanosecond']],
    ['duration', neo4j.isDuration, neo4j.types.Duration, ['months', 'days', 'seconds', 'nanoseconds']],
    ['point', neo4j.isPoint, neo4j.types.Point, ['srid', 'x', 'y', 'z']]
];

const toPlainNumber = (v) => (neo4j.isInt(v) ? v.toNumber() : v);

const toSnapshotValue = (value) => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map(toSnapshotValue);
    if (neo4j.isInt(value)) return { $neo4j: 'int', value: value.toString() };
    for (const [type, isType, , fields] of SNAPSHOT_TYPES) {
        if (isType(value)) {
            const out = { $neo4j: type };
            for (const f of fields) out[f] = value[f] === undefined ? null : toPlainNumber(value[f]);
            return out;
        }
    }
    return value;
};

const fromSnapshotValue = (value) => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map(fromSnapshotValue);
    if (typeof value === 'object' && value.$neo4j) {
        if (value.$neo4j === 'int') return neo4j.int(value.value);
        const entry = SNAPSHOT_TYPES.find(([type]) => type === value.$neo4j);
        if (entry) {
            const [, , Ctor, fields] = entry;
            const args = fields.map(f => (value[f] === null ? undefined : value[f]));
            // Rebuild every numeric field as a Neo4j Integer, except the floats of a Point
            return new Ctor(...args.map((a, i) => (typeof a === 'number' && !(entry[0] === 'point' && i > 0) ? neo4j.int(a) : a)));
        }
    }
    return value;
};

const toSnapshotProps = (props = {}) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, toSnapshotValue(v)]));
const fromSnapshotProps = (props = {}) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, fromSnapshotValue(v)]));

// Labels / relationship types read back from a snapshot are interpolated into Cypher,
// so only plain identifiers are accepted.
const safeName = (name) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name || '')) throw new Error(`Unsafe Neo4j name in snapshot: ${name}`);
    return `\`${name}\``;
};

// `boundaries` and StarterLocation `portN` hold JSON with the node's internal Neo4j id
// (see buildBoundaries / linkAeratorsToStarterToDB). Restored nodes get new internal
// ids, so point those references at them. Returns only the keys that changed.
const remapNeoIdRefs = (props, neoIdMap) => {
    const changed = {};
    for (const [key, value] of Object.entries(props || {})) {
        if (typeof value !== 'string' || !(key === 'boundaries' || /^port\d+$/.test(key))) continue;
        try {
            const parsed = JSON.parse(value);
            if (parsed && parsed.id !== undefined && neoIdMap[String(parsed.id)] !== undefined) {
                changed[key] = JSON.stringify({ ...parsed, id: neoIdMap[String(parsed.id)] });
            }
        } catch (e) { /* not JSON: leave as is */ }
    }
    return changed;
};

const CONTAINS_RELS = 'FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS|PANELBOARD_CONTAINS';

// Farm / sector / pond / zone of a location (any device type, incl. PanelBoard starters).
const getLocationContextQuery = (locationLabel) => `
    MATCH (l:${locationLabel} {id: $locationId})
    OPTIONAL MATCH (l)<-[:${CONTAINS_RELS}*1..5]-(frm:Farm)
    OPTIONAL MATCH (l)<-[:${CONTAINS_RELS}*1..4]-(s:Sector)
    OPTIONAL MATCH (l)<-[:POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS*1..3]-(p:Pond)
    OPTIONAL MATCH (l)<-[:ZONE_CONTAINS|AERATORS_CONTAINS*1..2]-(z:Zone)
    RETURN head(collect(DISTINCT frm {.id, .name})) AS farm, head(collect(DISTINCT s {.id, .name})) AS sector,
           head(collect(DISTINCT p {.id, .name})) AS pond, head(collect(DISTINCT z {.id, .name})) AS zone
`;

const toLocationContext = (record) => {
    const farm = record?.get('farm'), sector = record?.get('sector'), pond = record?.get('pond'), zone = record?.get('zone');
    return {
        farmId: farm?.id || null, farmName: farm?.name || null,
        sectorId: sector?.id || null, sectorName: sector?.name || null,
        pondId: pond?.id || null, pondName: pond?.name || null,
        zoneId: zone?.id || null, zoneName: zone?.name || null
    };
};

// Locations linked to this one by OPERATES (hydrophone <-> feeders, starter <-> aerators),
// with the device each HAS, for the snapshot and the per-device logs.
const getLinkedLocationsQuery = (locationLabel) => `
    MATCH (l:${locationLabel} {id: $locationId})-[:OPERATES]-(m)
    OPTIONAL MATCH (m)-[:HAS]->(md)
    RETURN DISTINCT m.id AS locationId, labels(m)[0] AS locationLabel, m.name AS locationName, head(collect(md.deviceId)) AS deviceId
`;

// Deletes a device location and only the device(s) it HAS. Every other relationship
// (parent *_CONTAINS, hydrophone/starter OPERATES, ...) is just detached, so feeders,
// aerators and the rest of the hierarchy stay intact. deviceLabel null (Aerator)
// deletes the location alone. Side effects, mirroring linkAeratorsToStarterToDB:
//   StarterLocation delete -> its aerators lose `port`
//   AeratorLocation delete -> its starter loses the `portN` JSON pointing at it
// Everything removed or changed is snapshotted to bo.deleted_devices first.
// Labels come from DELETE_DEVICE_NODE_TYPES (enum.js), never from the request.
export const deleteDeviceLocationAndDeviceToDB = async (deviceType, locationLabel, deviceLabel, locationId, userId = null, userName = null) => {
    const session = driver.session();
    const tx = session.beginTransaction();
    let deletionId = null;
    try {
        const nodeResult = await tx.run(`
            MATCH (l:${locationLabel} {id: $locationId})
            ${deviceLabel ? `OPTIONAL MATCH (l)-[:HAS]->(d:${deviceLabel})` : 'WITH l, null AS d'}
            RETURN l, collect(DISTINCT d) AS devices
        `, { locationId });
        if (nodeResult.records.length === 0) {
            await tx.rollback();
            return null;
        }
        const location = nodeResult.records[0].get('l');
        const devices = nodeResult.records[0].get('devices');
        const nodes = [location, ...devices];
        const neoIds = nodes.map(n => n.identity);

        const contextResult = await tx.run(getLocationContextQuery(locationLabel), { locationId });
        const context = toLocationContext(contextResult.records[0]);

        const linkedResult = await tx.run(getLinkedLocationsQuery(locationLabel), { locationId });
        const linkedLocations = linkedResult.records.map(r => ({
            locationId: r.get('locationId'), locationLabel: r.get('locationLabel'),
            locationName: r.get('locationName'), deviceId: r.get('deviceId')
        }));

        // Every relationship touching the deleted nodes. An endpoint without an `id`
        // (Aerators / PanelBoard containers) is located through its parent instead.
        const relResult = await tx.run(`
            MATCH (n) WHERE id(n) IN $neoIds
            MATCH (n)-[r]-()
            WITH DISTINCT r
            WITH r, startNode(r) AS s, endNode(r) AS e
            OPTIONAL MATCH (sp)-[spr]->(s) WHERE s.id IS NULL AND sp.id IS NOT NULL
            OPTIONAL MATCH (ep)-[epr]->(e) WHERE e.id IS NULL AND ep.id IS NOT NULL
            RETURN type(r) AS type, properties(r) AS props,
                   id(s) AS sNeoId, labels(s) AS sLabels, s.id AS sId,
                   id(e) AS eNeoId, labels(e) AS eLabels, e.id AS eId,
                   head(collect(CASE WHEN sp IS NULL THEN null ELSE {labels: labels(sp), id: sp.id, type: type(spr)} END)) AS sAnchor,
                   head(collect(CASE WHEN ep IS NULL THEN null ELSE {labels: labels(ep), id: ep.id, type: type(epr)} END)) AS eAnchor
        `, { neoIds });
        const relationships = relResult.records.map(r => ({
            type: r.get('type'),
            props: toSnapshotProps(r.get('props')),
            start: { neoId: r.get('sNeoId').toString(), labels: r.get('sLabels'), id: r.get('sId'), anchor: r.get('sAnchor') },
            end: { neoId: r.get('eNeoId').toString(), labels: r.get('eLabels'), id: r.get('eId'), anchor: r.get('eAnchor') }
        }));

        // Properties this delete changes on nodes that stay, with their old values.
        const propertyChanges = [];
        if (locationLabel === 'StarterLocation') {
            const aerators = await tx.run(`
                MATCH (:StarterLocation {id: $locationId})-[:OPERATES]->(al:AeratorLocation)
                RETURN al.id AS id, al.port AS port, al.updatedAt AS updatedAt
            `, { locationId });
            for (const r of aerators.records) {
                propertyChanges.push({ label: 'AeratorLocation', id: r.get('id'), props: toSnapshotProps({ port: r.get('port'), updatedAt: r.get('updatedAt') }) });
            }
            await tx.run(`
                MATCH (:StarterLocation {id: $locationId})-[:OPERATES]->(al:AeratorLocation)
                SET al.port = null, al.updatedAt = datetime()
            `, { locationId });
        }
        if (locationLabel === 'AeratorLocation') {
            const starters = await tx.run(`
                MATCH (sl:StarterLocation)-[:OPERATES]->(:AeratorLocation {id: $locationId})
                RETURN DISTINCT sl.id AS id, properties(sl) AS props
            `, { locationId });
            for (const r of starters.records) {
                const slProps = r.get('props');
                const portKeys = Object.keys(slProps).filter(k => {
                    if (!/^port\d+$/.test(k)) return false;
                    try { return JSON.parse(slProps[k])?.nodeId === locationId; } catch (e) { return false; }
                });
                if (portKeys.length === 0) continue;
                const oldProps = { updatedAt: slProps.updatedAt ?? null };
                portKeys.forEach(k => { oldProps[k] = slProps[k]; });
                propertyChanges.push({ label: 'StarterLocation', id: r.get('id'), props: toSnapshotProps(oldProps) });
                // portN keys are validated by the regex above
                await tx.run(
                    `MATCH (sl:StarterLocation {id: $starterId}) REMOVE ${portKeys.map(k => `sl.${k}`).join(', ')} SET sl.updatedAt = datetime()`,
                    { starterId: r.get('id') }
                );
            }
        }

        const snapshot = {
            version: 1,
            nodes: nodes.map(n => ({ neoId: n.identity.toString(), labels: n.labels, props: toSnapshotProps(n.properties) })),
            relationships,
            propertyChanges,
            linkedLocations
        };
        const deviceIds = devices.map(d => d.properties.deviceId).filter(Boolean);

        const inserted = await pool.query(
            `INSERT INTO bo.deleted_devices
                (device_type, location_id, location_name, device_ids, farm_id, pond_id, context, snapshot, deleted_by_user_id, deleted_by_user_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            [deviceType, locationId, location.properties.name || null, deviceIds, context.farmId, context.pondId,
                JSON.stringify(context), JSON.stringify(snapshot), userId, userName]
        );
        deletionId = inserted.rows[0].id;

        await tx.run(`MATCH (n) WHERE id(n) IN $neoIds DETACH DELETE n`, { neoIds });
        await tx.commit();

        return {
            deletionId,
            locationId,
            deviceName: location.properties.name || null,
            deletedDevices: devices.map(d => ({ id: d.properties.id, deviceId: d.properties.deviceId || null })),
            unlinked: linkedLocations,
            propertyChanges: propertyChanges.map(c => ({ label: c.label, id: c.id, keys: Object.keys(c.props).filter(k => k !== 'updatedAt') })),
            context
        };
    } catch (error) {
        logger.error(error.message);
        if (tx.isOpen()) await tx.rollback();
        // Neo4j rolled back, so the snapshot row must not stay behind
        if (deletionId) await pool.query(`DELETE FROM bo.deleted_devices WHERE id = $1`, [deletionId]).catch(e => logger.error(e.message));
        throw error;
    } finally {
        await session.close();
    }
};

export const getDeletedDeviceByIdFromDB = async (deletionId) => {
    try {
        const result = await pool.query(`SELECT * FROM bo.deleted_devices WHERE id = $1`, [deletionId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDeletedDevicesFromDB = async ({ farmId = '', pondId = '', deviceType = '', locationId = '', deviceId = '', includeRestored = false, limit = 100 }) => {
    try {
        const conditions = [];
        const values = [];
        if (farmId) { values.push(farmId); conditions.push(`farm_id = $${values.length}`); }
        if (pondId) { values.push(pondId); conditions.push(`pond_id = $${values.length}`); }
        if (deviceType) { values.push(deviceType); conditions.push(`device_type = $${values.length}`); }
        if (locationId) { values.push(locationId); conditions.push(`location_id = $${values.length}`); }
        if (deviceId) { values.push(deviceId); conditions.push(`$${values.length} = ANY(device_ids)`); }
        if (!includeRestored) conditions.push(`restored_at IS NULL`);
        values.push(limit);
        const result = await pool.query(
            `SELECT id, device_type, location_id, location_name, device_ids, farm_id, pond_id, context,
                    deleted_by_user_id, deleted_by_user_name, deleted_at,
                    restored_by_user_id, restored_by_user_name, restored_at
             FROM bo.deleted_devices
             ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
             ORDER BY deleted_at DESC
             LIMIT $${values.length}`,
            values
        );
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Cypher that binds `alias` to a snapshot relationship endpoint, or null when it
// cannot be located: a restored node by its new internal id, an existing node by
// label + id, an id-less container by MERGE under its parent (as addDevice creates it).
const buildEndpointClause = (endpoint, alias, neoIdMap, params) => {
    const restoredNeoId = neoIdMap[endpoint.neoId];
    if (restoredNeoId !== undefined) {
        params[`${alias}NeoId`] = neo4j.int(restoredNeoId);
        return `MATCH (${alias}) WHERE id(${alias}) = $${alias}NeoId`;
    }
    if (endpoint.id) {
        params[`${alias}Id`] = endpoint.id;
        return `MATCH (${alias}:${safeName(endpoint.labels[0])} {id: $${alias}Id})`;
    }
    if (endpoint.anchor?.id) {
        params[`${alias}ParentId`] = endpoint.anchor.id;
        return `MATCH (${alias}Parent:${safeName(endpoint.anchor.labels[0])} {id: $${alias}ParentId})
                MERGE (${alias}Parent)-[:${safeName(endpoint.anchor.type)}]->(${alias}:${safeName(endpoint.labels[0])})`;
    }
    return null;
};

// Recreates a deleted device from its bo.deleted_devices snapshot: same labels, ids and
// properties, every relationship whose other end still exists, and the properties the
// delete changed on other nodes. Returns { error } for a missing / already restored row
// or when the location id is in use again.
export const restoreDeletedDeviceToDB = async (deletionId, userId = null, userName = null) => {
    const row = await getDeletedDeviceByIdFromDB(deletionId);
    if (!row) return { error: 'NOT_FOUND' };
    if (row.restored_at) return { error: 'ALREADY_RESTORED', row };

    const snapshot = row.snapshot;
    const locationNode = snapshot.nodes[0];
    const session = driver.session();
    const tx = session.beginTransaction();
    try {
        const existing = await tx.run(
            `MATCH (n:${safeName(locationNode.labels[0])} {id: $id}) RETURN count(n) AS c`,
            { id: row.location_id }
        );
        if (toPlainNumber(existing.records[0].get('c')) > 0) {
            await tx.rollback();
            return { error: 'LOCATION_EXISTS', row };
        }

        // 1. Nodes, with every original property; old internal id -> new internal id
        const neoIdMap = {};
        const restoredNodes = [];
        for (const node of snapshot.nodes) {
            node.labels.forEach(safeName);
            const created = await tx.run(
                `CALL apoc.create.node($labels, $props) YIELD node RETURN id(node) AS neoId`,
                { labels: node.labels, props: fromSnapshotProps(node.props) }
            );
            neoIdMap[node.neoId] = created.records[0].get('neoId').toString();
            restoredNodes.push({ labels: node.labels, id: node.props.id ?? null });
        }
        for (const node of snapshot.nodes) {
            const fixed = remapNeoIdRefs(node.props, neoIdMap);
            if (Object.keys(fixed).length) {
                await tx.run(`MATCH (n) WHERE id(n) = $neoId SET n += $fixed`, { neoId: neo4j.int(neoIdMap[node.neoId]), fixed });
            }
        }

        // 2. Relationships
        let restoredRelationships = 0;
        const skippedRelationships = [];
        for (const rel of snapshot.relationships) {
            const params = { type: rel.type, props: fromSnapshotProps(rel.props) };
            safeName(rel.type);
            const startClause = buildEndpointClause(rel.start, 's', neoIdMap, params);
            const endClause = buildEndpointClause(rel.end, 'e', neoIdMap, params);
            const result = startClause && endClause
                ? await tx.run(`
                    ${startClause}
                    WITH s
                    ${endClause}
                    WITH s, e
                    CALL apoc.create.relationship(s, $type, $props, e) YIELD rel
                    RETURN count(rel) AS c
                `, params)
                : null;
            if (result && result.records.length && toPlainNumber(result.records[0].get('c')) > 0) {
                restoredRelationships++;
            } else {
                skippedRelationships.push({ type: rel.type, start: { labels: rel.start.labels, id: rel.start.id }, end: { labels: rel.end.labels, id: rel.end.id } });
            }
        }

        // 3. Properties the delete changed on other nodes (null old value removes the key again)
        const restoredPropertyChanges = [];
        for (const change of snapshot.propertyChanges || []) {
            const props = { ...fromSnapshotProps(change.props), ...remapNeoIdRefs(change.props, neoIdMap) };
            const result = await tx.run(
                `MATCH (x:${safeName(change.label)} {id: $id}) SET x += $props RETURN count(x) AS c`,
                { id: change.id, props }
            );
            if (toPlainNumber(result.records[0].get('c')) > 0) {
                restoredPropertyChanges.push({ label: change.label, id: change.id, keys: Object.keys(change.props).filter(k => k !== 'updatedAt') });
            }
        }

        await tx.commit();

        await pool.query(
            `UPDATE bo.deleted_devices SET restored_at = now(), restored_by_user_id = $2, restored_by_user_name = $3 WHERE id = $1`,
            [deletionId, userId, userName]
        );

        return {
            row,
            result: {
                deletionId: Number(deletionId),
                deviceType: row.device_type,
                locationId: row.location_id,
                deviceName: row.location_name,
                restoredNodes,
                restoredRelationships,
                skippedRelationships,
                restoredPropertyChanges
            }
        };
    } catch (error) {
        logger.error(error.message);
        if (tx.isOpen()) await tx.rollback();
        throw error;
    } finally {
        await session.close();
    }
};
