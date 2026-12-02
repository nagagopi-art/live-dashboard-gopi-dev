import 'dotenv/config';
import fetch from "node-fetch";
import { pool } from "../interfaces/db/db_context.js";
import { logger } from "../interfaces/logger.js";

const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64');

const BATCH_SIZE = 1000;
const INDEX_NAME = 'iot-feeder';

async function fetchFeederDataFromElasticsearch(scrollId = null) {
    try {
        let url, body;

        if (!scrollId) {
            url = `${ELK_HOST}/${INDEX_NAME}/_search?scroll=5m`;
            body = JSON.stringify({
                size: BATCH_SIZE,
                query: {
                    match_all: {}
                },
                sort: [
                    { "@timestamp": "asc" }
                ]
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

        const data = await response.json();
        return data;
    } catch (error) {
        logger.error(`Error fetching from Elasticsearch: ${error.message}`);
        throw error;
    }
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

function transformElkDocToPostgresRow(doc) {
    const source = doc._source;
    
    return {
        zoneId: source.zoneId || '',
        deviceId: source.deviceId || '',
        rssi: source.rssi || 0,
        epoch: source.epoch || 0,
        epochDate: source['@timestamp'] || new Date().toISOString(),
        feederLocationId: source.feederLocationId || '',
        pondId: source.pondId || '',
        hydrophoneLocationId: source.hydrophoneLocationId || '',
        hydrophoneDeviceId: source.hydrophoneDeviceId || '',
        frameType: source.frameType || '',
        seqNo: source.seqNo || 0,
        lat: source.lat || '',
        lng: source.lng || '',
        offsetTime: source.offsetTime || 0,
        operationMode: source.operationMode || '',
        eachSpinFeed: source.eachSpinFeed || 0,
        rotationsPerDose: source.rotationsPerDose || 0,
        feedInterval: source.feedInterval || 0,
        tillWhatTime: source.tillWhatTime || 0,
        feederStatus: source.feederStatus || 0,
        feedDispensed: source.feedDispensed || 0,
        gramsPerRotation: source.gramsPerRotation || 0,
        dispenseRate: source.dispenseRate || 0,
        todayDispensedFeed: source.todayDispensedFeed || 0,
        fdcFault: source.fdcFault || 0,
        controlledBy: source.controlledBy || 0,
        fdsState: source.fdsState || 0,
        pondSlotId: source.pondSlotId || 0,
        feederSlotId: source.feederSlotId || 0,
        scheduleId: source.scheduleId || 0,
        totalFeed: source.totalFeed || 0,
        startTime: source.startTime || 0,
        endTime: source.endTime || 0,
        dispensedSpinFeed: source.dispensedSpinFeed || 0,
        withFeedCurrent: source.withFeedCurrent || 0,
        withoutFeedCurrent: source.withoutFeedCurrent || 0,
        slotDispensedFeed: source.slotDispensedFeed || 0,
        frameInfo: source.frameInfo || 0
    };
}

async function insertBatchToPostgres(records) {
    if (records.length === 0) return 0;

    try {
        const values = records.map(d => `(
            '${d.zoneId}','${d.deviceId}', ${d.rssi}, ${d.epoch}, '${d.epochDate}','${d.feederLocationId}', '${d.pondId}', '${d.hydrophoneLocationId}', '${d.hydrophoneDeviceId}', '${d.frameType}', ${d.seqNo}, '${d.lat}', '${d.lng}', ${d.offsetTime}, '${d.operationMode}', ${d.eachSpinFeed}, ${d.rotationsPerDose}, ${d.feedInterval}, ${d.tillWhatTime}, ${d.feederStatus}, ${d.feedDispensed}, ${d.gramsPerRotation}, ${d.dispenseRate}, ${d.todayDispensedFeed}, ${d.fdcFault}, ${d.controlledBy}, ${d.fdsState}, ${d.pondSlotId}, ${d.feederSlotId}, ${d.scheduleId}, ${d.totalFeed}, ${d.startTime}, ${d.endTime}, ${d.dispensedSpinFeed},${d.withFeedCurrent},${d.withoutFeedCurrent},${d.slotDispensedFeed},${d.frameInfo}
        )`).join(',');

        const sql = `
            INSERT INTO iot.feeder_readings (
                zone_id, device_id, rssi, epoch, epoch_date, feeder_location_id, pond_id, 
                hydrophone_location_id, hydrophone_device_id, frame_type, seq_no, lat, lng, 
                offset_time, operation_mode, each_spin_feed, rotations_per_dose, feed_interval, 
                till_what_time, feeder_status, feed_dispensed, grams_per_rotation, dispense_rate, 
                today_dispensed_feed, fdc_fault, controlled_by, fds_state, pond_slot_id, 
                feeder_slot_id, schedule_id, total_feed, start_time, end_time, dispensed_spin_feed,
                with_feed_current, without_feed_current, slot_dispensed_feed, frame_info
            ) VALUES ${values}
            ON CONFLICT DO NOTHING;
        `;

        const result = await pool.query(sql, []);
        return records.length;
    } catch (error) {
        logger.error(`Error inserting batch to Postgres: ${error.message}`);
        throw error;
    }
}

async function migrateFeederData() {
    let scrollId = null;
    let totalProcessed = 0;
    let totalInserted = 0;
    let batchNumber = 0;

    console.log(`Starting migration from ${INDEX_NAME} to iot.feeder_readings...`);
    console.log(`Batch size: ${BATCH_SIZE}`);

    try {
        while (true) {
            const response = await fetchFeederDataFromElasticsearch(scrollId);
            
            if (!response.hits || response.hits.hits.length === 0) {
                console.log('No more documents to process.');
                break;
            }

            scrollId = response._scroll_id;
            const hits = response.hits.hits;
            batchNumber++;

            console.log(`\nProcessing batch ${batchNumber}: ${hits.length} documents`);

            const transformedRecords = hits.map(hit => transformElkDocToPostgresRow(hit));
            
            const inserted = await insertBatchToPostgres(transformedRecords);
            totalProcessed += hits.length;
            totalInserted += inserted;

            console.log(`Batch ${batchNumber} complete. Inserted: ${inserted}, Total processed: ${totalProcessed}, Total inserted: ${totalInserted}`);

            if (hits.length < BATCH_SIZE) {
                console.log('Reached end of results (partial batch).');
                break;
            }
        }

        if (scrollId) {
            await clearScrollContext(scrollId);
        }

        console.log('\n=== Migration Complete ===');
        console.log(`Total documents processed: ${totalProcessed}`);
        console.log(`Total documents inserted: ${totalInserted}`);
        console.log(`Duplicates skipped: ${totalProcessed - totalInserted}`);

    } catch (error) {
        logger.error(`Migration failed: ${error.message}`);
        console.error('Migration error:', error);
        
        if (scrollId) {
            await clearScrollContext(scrollId);
        }
        
        throw error;
    } finally {
        await pool.end();
    }
}

migrateFeederData()
    .then(() => {
        console.log('Migration script completed successfully');
        process.exit(0);
    })
    .catch((error) => {
        console.error('Migration script failed:', error);
        process.exit(1);
    });
