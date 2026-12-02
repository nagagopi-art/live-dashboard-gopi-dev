import 'dotenv/config';
import fetch from "node-fetch";
import { pool } from "../interfaces/db/db_context.js";
import { logger } from "../interfaces/logger.js";

const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64');

const BATCH_SIZE = 1000;
const INDEX_NAME = 'iot-feeder';
const LOOKBACK_DAYS = 15;

async function fetchHistoryDocsFromElasticsearch(scrollId = null) {
    let url, body;

    if (!scrollId) {
        url = `${ELK_HOST}/${INDEX_NAME}/_search?scroll=5m`;
        body = JSON.stringify({
            size: BATCH_SIZE,
            _source: ['feederLocationId', 'epoch'],
            query: {
                bool: {
                    must: [
                        { term: { isHistory: 1 } }
                    ],
                    filter: [
                        {
                            range: {
                                "@timestamp": {
                                    gte: `now-${LOOKBACK_DAYS}d/d`
                                }
                            }
                        }
                    ]
                }
            }
        });
    } else {
        url = `${ELK_HOST}/_search/scroll`;
        body = JSON.stringify({
            scroll: "5m",
            scroll_id: scrollId
        });
    }

    const response = await fetch(url, {
        method: "POST",
        body: body,
        headers: {
            "Content-Type": "application/json",
            "Authorization": ELK_BASIC_AUTH
        }
    });

    if (!response.ok) {
        throw new Error(`Elasticsearch request failed: ${response.statusText}`);
    }

    return response.json();
}

async function clearScrollContext(scrollId) {
    try {
        await fetch(`${ELK_HOST}/_search/scroll`, {
            method: "DELETE",
            body: JSON.stringify({ scroll_id: scrollId }),
            headers: {
                "Content-Type": "application/json",
                "Authorization": ELK_BASIC_AUTH
            }
        });
    } catch (error) {
        logger.error(`Error clearing scroll context: ${error.message}`);
    }
}

async function updateBatchInPostgres(pairs) {
    if (pairs.length === 0) return 0;

    const locationIds = pairs.map(p => p.locationId);
    const epochDates = pairs.map(p => p.epochDate);

    // Joins on (feeder_location_id, epoch_date) to use idx_feeder_readings_location_epoch.
    const sql = `
        UPDATE iot.feeder_readings fr
        SET is_history = true
        FROM (
            SELECT unnest($1::text[]) AS feeder_location_id, unnest($2::timestamptz[]) AS epoch_date
        ) v
        WHERE fr.feeder_location_id = v.feeder_location_id
          AND fr.epoch_date = v.epoch_date
          AND fr.is_history IS DISTINCT FROM true;
    `;

    const result = await pool.query(sql, [locationIds, epochDates]);
    return result.rowCount;
}

async function updateFeederIsHistory() {
    let scrollId = null;
    let totalScanned = 0;
    let totalUpdated = 0;
    let batchNumber = 0;
    let pending = [];

    console.log(`Scanning ${INDEX_NAME} for isHistory=1 packets from the last ${LOOKBACK_DAYS} days...`);

    try {
        while (true) {
            const response = await fetchHistoryDocsFromElasticsearch(scrollId);

            if (!response.hits || response.hits.hits.length === 0) {
                console.log('No more documents to process.');
                break;
            }

            scrollId = response._scroll_id;
            const hits = response.hits.hits;
            batchNumber++;
            totalScanned += hits.length;

            for (const hit of hits) {
                const source = hit._source;
                if (source.feederLocationId && source.epoch != null) {
                    const dtFromEpoch = new Date(0);
                    dtFromEpoch.setSeconds(source.epoch);
                    pending.push({ locationId: source.feederLocationId, epochDate: dtFromEpoch.toISOString() });
                }
            }

            if (pending.length >= BATCH_SIZE) {
                const updated = await updateBatchInPostgres(pending);
                totalUpdated += updated;
                console.log(`Batch ${batchNumber}: scanned ${totalScanned}, updated ${totalUpdated} rows so far`);
                pending = [];
            }

            if (hits.length < BATCH_SIZE) {
                console.log('Reached end of results (partial batch).');
                break;
            }
        }

        if (pending.length > 0) {
            const updated = await updateBatchInPostgres(pending);
            totalUpdated += updated;
        }

        if (scrollId) {
            await clearScrollContext(scrollId);
        }

        console.log('\n=== Update Complete ===');
        console.log(`Total isHistory=1 packets scanned: ${totalScanned}`);
        console.log(`Total Postgres rows updated: ${totalUpdated}`);

    } catch (error) {
        logger.error(`Update failed: ${error.message}`);
        console.error('Update error:', error);

        if (scrollId) {
            await clearScrollContext(scrollId);
        }

        throw error;
    } finally {
        await pool.end();
    }
}

// updateFeederIsHistory()
//     .then(() => {
//         console.log('Update script completed successfully');
//         process.exit(0);
//     })
//     .catch((error) => {
//         console.error('Update script failed:', error);
//         process.exit(1);
//     });
