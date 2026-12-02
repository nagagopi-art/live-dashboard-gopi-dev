import fetch from "node-fetch";
const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64')
export const indexBulkDataToELK = async (index, batch) => {
    try {
        let batchtBody = '';
        batch.forEach((data) => {
            batchtBody += JSON.stringify(data) + '\n';
        });
        const res = await fetch(
            `${ELK_HOST}/${index}/_bulk`,
            {
                method: "PUT",
                body: batchtBody,
                headers: { "Content-Type": "application/json", 'Authorization': ELK_BASIC_AUTH },
            }
        );
            let resut = await res.json();
        if (resut.errors) {
            console.error(`ELK bulk errors for ${index}:`, JSON.stringify(resut.items.filter(i => i.index && i.index.error), null, 2));
        }
        return resut;

    } catch (err) {
        console.log(err.message); //can be console.error
        throw (err)
    }
};


export const getDataFromELK = async (index, query) => {
    try {
        const res = await fetch(
            `${ELK_HOST}/${index}/_search`,
            {
                method: "POST",
                body:query,
                headers: { "Content-Type": "application/json", 'Authorization': ELK_BASIC_AUTH },
            }
        );
        let resut = await res.json();
        return resut;
    } catch (err) {
        console.log(err.message); //can be console.error
        throw (err)
    }
};

const HYDROPHONE_TO_FEEDER_UPDATES_INDEX = 'iot-hydrophone-to-feeder-updates';

// The raw hydrophone_to_feeder_updates packet live at a given instant for a hydrophone
// location, matched on hydrophoneLocationId + @timestamp (epochDate). Mirrors
// getFeederReadingByLocationAndEpochDateFromDB, but the hydrophone stream only lands in
// Elastic (index iot-hydrophone-to-feeder-updates), not Postgres.
export const getHydrophoneToFeederUpdatePacketByLocationAndEpochDateFromELK = async (hydrophoneLocationId, epochDate) => {
    const body = {
        size: 1,
        query: {
            bool: {
                must: [
                    { match: { hydrophoneLocationId } },
                    { match: { '@timestamp': epochDate } }
                ]
            }
        },
        sort: [{ '@timestamp': 'desc' }]
    };
    const result = await getDataFromELK(HYDROPHONE_TO_FEEDER_UPDATES_INDEX, JSON.stringify(body));
    return result?.hits?.hits?.[0]?._source || null;
};

// The most recently reported fwVersion for every hydrophone that has posted an update
// within the last `lookbackDays` days, keyed by hydrophoneLocationId. Used to decide which
// hydrophones still need a firmware update rather than blasting the RemoteIoT job at all of them.
// Pass `locationIds` to only look up those hydrophone locations.
export const getLatestHydrophoneFwVersionsFromELK = async (lookbackDays = 14, locationIds = null) => {
    const range = { range: { '@timestamp': { gte: `now-${lookbackDays}d` } } };
    const body = {
        size: 0,
        query: locationIds
            ? { bool: { filter: [range, { terms: { hydrophoneLocationId: locationIds } }] } }
            : range,
        aggs: {
            by_location: {
                terms: { field: 'hydrophoneLocationId', size: 10000 },
                aggs: {
                    latest: {
                        top_hits: {
                            size: 1,
                            sort: [{ '@timestamp': 'desc' }],
                            _source: ['fwVersion', '@timestamp']
                        }
                    }
                }
            }
        }
    };
    const result = await getDataFromELK(HYDROPHONE_TO_FEEDER_UPDATES_INDEX, JSON.stringify(body));
    const buckets = result?.aggregations?.by_location?.buckets || [];

    const fwVersionByLocationId = new Map();
    for (const bucket of buckets) {
        const source = bucket.latest?.hits?.hits?.[0]?._source;
        if (source && source.fwVersion !== undefined && source.fwVersion !== null) {
            fwVersionByLocationId.set(bucket.key, {
                fwVersion: Number(source.fwVersion),
                timestamp: source['@timestamp']
            });
        }
    }
    return fwVersionByLocationId;
};

const FW_VERSION_SCAN_PAGE_SIZE = 5000;

// Every point where a hydrophone location's reported fwVersion differs from its previous packet,
// oldest first. fwVersion is mapped as `long` in this index, so doc values, aggregations and range
// queries truncate 8.1 and 8.5 to 8 - changes have to be detected from _source, in time order.
// _id is `${hydrophoneLocationId}_${epoch}`, so @timestamp is unique within one location and is
// safe as the only search_after key.
export const getHydrophoneFwVersionChangesFromELK = async (hydrophoneLocationId, startDate, endDate) => {
    const search = async (body) => {
        const result = await getDataFromELK(HYDROPHONE_TO_FEEDER_UPDATES_INDEX, JSON.stringify(body));
        if (result?.error) throw new Error(JSON.stringify(result.error));
        if (result?._shards?.failed > 0 || result?.timed_out) {
            throw new Error(`Incomplete ELK response for ${hydrophoneLocationId}`);
        }
        return result?.hits?.hits || [];
    };
    const filterFor = (range) => [
        { term: { hydrophoneLocationId } },
        { exists: { field: 'fwVersion' } },
        { range: { '@timestamp': range } }
    ];
    const _source = ['fwVersion', 'epoch', '@timestamp'];

    // The packet before the window, so a change on the window's first packet is still detected
    const [seed] = await search({
        size: 1,
        sort: [{ '@timestamp': 'desc' }],
        _source,
        query: { bool: { filter: filterFor({ lt: startDate }) } }
    });

    let previous = seed?._source || null;
    let searchAfter;
    const changes = [];

    while (true) {
        const hits = await search({
            size: FW_VERSION_SCAN_PAGE_SIZE,
            sort: [{ '@timestamp': 'asc' }],
            _source,
            ...(searchAfter && { search_after: searchAfter }),
            query: { bool: { filter: filterFor({ gte: startDate, lte: endDate }) } }
        });

        for (const { _source: packet } of hits) {
            if (previous && Number(packet.fwVersion) !== Number(previous.fwVersion)) {
                changes.push({
                    previousFwVersion: Number(previous.fwVersion),
                    fwVersion: Number(packet.fwVersion),
                    changedAt: packet['@timestamp'],
                    epoch: packet.epoch,
                    lastSeenOnPreviousAt: previous['@timestamp']
                });
            }
            previous = packet;
        }

        if (hits.length < FW_VERSION_SCAN_PAGE_SIZE) break;
        searchAfter = hits[hits.length - 1].sort;
    }

    return {
        changes,
        latestFwVersion: previous ? Number(previous.fwVersion) : null,
        lastReportedAt: previous ? previous['@timestamp'] : null
    };
};