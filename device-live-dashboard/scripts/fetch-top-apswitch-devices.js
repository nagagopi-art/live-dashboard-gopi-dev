/**
 * fetch-top-apswitch-devices.js
 *
 * Finds the top 20 feeder devices with the most apSwitchRsn > 0 readings
 * (WiFi access-point switch events) in the last two days, from the
 * Elasticsearch `iot-feeder` index. Enriches each device with farm, pond,
 * and location names (via Neo4j) and shows a per-device breakdown of how
 * many times each apSwitchRsn reason code occurred.
 *
 * Usage:
 *   node scripts/fetch-top-apswitch-devices.js
 *
 * Optional overrides:
 *   DAYS=2                    lookback window
 *   TOP_N=20                  number of devices to return
 *   FARM_NAME=Omarsa Puna 2   restrict to a single farm (fuzzy/trimmed name match)
 *
 * Env vars required (.env):
 *   ELK_HOST, ELK_USER, ELK_PASS
 *   NEO_HOST, NEO_HOST_USER, NEO_HOST_PASSWORD
 */

import 'dotenv/config';
import fetch from 'node-fetch';
import { driver } from '../interfaces/db/neo4j_context.js';
import { getFeederDetailsByDeviceIdsFromDB } from '../interfaces/db/device.js';

const ELK_HOST = process.env.ELK_HOST;
const ELK_AUTH = 'Basic ' + Buffer.from(`${process.env.ELK_USER}:${process.env.ELK_PASS}`).toString('base64');
const ELK_INDEX = 'iot-feeder';

const DAYS = parseInt(process.env.DAYS ?? '2', 10);
const TOP_N = parseInt(process.env.TOP_N ?? '20', 10);
const FARM_NAME = process.env.FARM_NAME ?? 'Omarsa Puna 2';

async function getFarmIdByName(name) {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm) WHERE trim(f.name) = trim($name) RETURN f.id AS id, f.name AS name LIMIT 1`,
            { name }
        );
        if (!result.records.length) throw new Error(`No farm found matching name "${name}"`);
        return {
            id: result.records[0].get('id'),
            name: result.records[0].get('name'),
        };
    } finally {
        await session.close();
    }
}

async function fetchTopApSwitchDevices(farmId) {
    const query = {
        size: 0,
        query: {
            bool: {
                filter: [
                    { range: { '@timestamp': { gte: `now-${DAYS}d` } } },
                    { range: { apSwitchRsn: { gt: 0 } } },
                    ...(farmId ? [{ term: { farmId } }] : []),
                ],
            },
        },
        aggs: {
            by_device: {
                terms: { field: 'deviceId', size: TOP_N, order: { _count: 'desc' } },
                aggs: {
                    by_reason: { terms: { field: 'apSwitchRsn', size: 50 } },
                    latest: {
                        top_hits: {
                            size: 1,
                            sort: [{ '@timestamp': 'desc' }],
                            _source: ['farmId', 'pondId', 'feederLocationId', 'zoneId', 'deviceType'],
                        },
                    },
                },
            },
        },
    };

    const res = await fetch(`${ELK_HOST}/${ELK_INDEX}/_search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: ELK_AUTH },
        body: JSON.stringify(query),
    });
    const json = await res.json();
    if (json.error) throw new Error(`ELK query failed: ${JSON.stringify(json.error)}`);

    return (json.aggregations?.by_device?.buckets ?? []).map((bucket) => {
        const latestSource = bucket.latest.hits.hits[0]?._source ?? {};
        return {
            deviceId: bucket.key,
            deviceType: latestSource.deviceType ?? null,
            farmId: latestSource.farmId ?? null,
            pondId: latestSource.pondId ?? null,
            feederLocationId: latestSource.feederLocationId ?? null,
            zoneId: latestSource.zoneId ?? null,
            totalApSwitchEvents: bucket.doc_count,
            reasonCounts: bucket.by_reason.buckets.map((r) => ({ reason: r.key, count: r.doc_count })),
        };
    });
}

async function enrichWithNames(devices) {
    if (!devices.length) return devices;
    const deviceIds = devices.map((d) => d.deviceId);
    const details = await getFeederDetailsByDeviceIdsFromDB(deviceIds);
    const detailsByDeviceId = new Map(details.map((d) => [d.deviceId, d]));

    return devices.map((d) => {
        const info = detailsByDeviceId.get(d.deviceId) ?? {};
        return {
            ...d,
            farmName: info.farmName ?? null,
            pondName: info.pondName ?? null,
            locationName: info.locationName ?? null,
        };
    });
}

async function main() {
    const farm = await getFarmIdByName(FARM_NAME);
    console.log(`Farm: "${farm.name.trim()}" (${farm.id})`);
    console.log(`Fetching top ${TOP_N} devices with apSwitchRsn > 0 in the last ${DAYS} day(s)...`);

    const devices = await fetchTopApSwitchDevices(farm.id);
    console.log(`Found ${devices.length} device(s) with AP switch events.`);

    const enriched = await enrichWithNames(devices);

    console.log('\n=== Top devices by AP switch count ===');
    console.table(
        enriched.map((d) => ({
            deviceId: d.deviceId,
            farm: d.farmName ?? d.farmId,
            pond: d.pondName ?? d.pondId,
            location: d.locationName ?? d.feederLocationId,
            totalApSwitchEvents: d.totalApSwitchEvents,
            reasonCounts: d.reasonCounts.map((r) => `${r.reason}:${r.count}`).join(', '),
        }))
    );

    console.log('\n=== Full detail (JSON) ===');
    console.log(JSON.stringify(enriched, null, 2));

    await driver.close();
}

// main()
//     .then(() => process.exit(0))
//     .catch((err) => {
//         console.error(err);
//         process.exit(1);
//     });
