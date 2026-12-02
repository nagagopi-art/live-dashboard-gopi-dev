import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { logger } from '../interfaces/logger.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import {
    insertBulkFeederHourDispenseReadingsToDB,
    insertBulkFeederSlotDispenseReadingsToDB,
    insertBulkFeederOnOffReadingsToDB
} from '../interfaces/db/feeder-special-frames.js';

const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "FEEDER_SPECIAL_FRAMES", {
    name: "sync-feeder-special-frames-pg",
    durable_name: "sync-feeder-special-frames-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumer = await js.consumers.get("FEEDER_SPECIAL_FRAMES", "sync-feeder-special-frames-pg");

const toEpochDate = (epoch) => {
    const d = new Date(0);
    d.setUTCSeconds(epoch);
    return d.toISOString();
};

const mapCommon = (item) => ({
    device_id: item.deviceId || "",
    rssi: item.rssi ?? null,
    device_type: item.deviceType || "",
    fdc_fw_version: item.fdcFwVersion ?? null,
    epoch: item.epoch,
    epoch_date: toEpochDate(item.epoch),
    tz: item.tz || "",
    feeder_location_id: item.feederLocationId || "",
    pond_id: item.pondId || "",
    farm_id: item.farmId || "",
    zone_id: item.zoneId || "",
    frame_type: item.frameType || "",
    frame_rsn: item.FrameRsn ?? null,
    schedule_id: item.scheduleId ?? -1,
    tdf_start_feed: item.tdfStartFeed ?? null,
    tdf_end_feed: item.tdfEndFeed ?? null,
    is_reboot: item.isReboot ?? -1,
    today_dispensed_feed: item.todayDispensedFeed ?? null,
    today_expected_feed: item.todayExpectedFeed ?? null,
    is_history: item.isHistory ?? 0,
});

const mapHourFrame = (item) => ({
    ...mapCommon(item),
    hour_of_day: item.hourOfDay ?? null,
    hour_feed: item.hourFeed ?? null,
    operation_mode: item.operationMode || "",
    dispensed_feed_by_mode: JSON.stringify(item.dispensedFeedByMode || []),
});

const mapSlotFrame = (item) => ({
    ...mapCommon(item),
    slot_id: item.slotId != null ? String(item.slotId) : "",
    slot_dispensed_feed: item.slotDispensedFeed ?? null,
    feed_dispensed: item.feedDispensed ?? null,
    slot_start_time: item.slotStartTime ?? null,
    slot_end_time: item.slotEndTime ?? null,
});

const mapOnOffFrame = (item) => ({
    device_id: item.deviceId || "",
    rssi: item.rssi ?? null,
    device_type: item.deviceType || "",
    fw_version: item.fwVersion ?? null,
    fdc_fw_version: item.fdcFwVersion ?? null,
    epoch: item.epoch,
    epoch_date: toEpochDate(item.epoch),
    tz: item.tz || "",
    feeder_location_id: item.feederLocationId || "",
    pond_id: item.pondId || "",
    farm_id: item.farmId || "",
    zone_id: item.zoneId || "",
    frame_type: item.frameType || "",
    frame_rsn: item.FrameRsn ?? null,
    current_state: item.currentState ?? null,
    previous_state: item.previousState ?? null,
    feeder_status: item.feederStatus ?? null,
    prev_feeder_status: item.prevFeederStatus ?? null,
    on_off_by: item.onOffBy ?? null,
    change_src: item.changeSrc ?? null,
    is_reboot: item.isReboot ?? -1,
    is_history: item.isHistory ?? 0,
});

const pull = async () => {
    const iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    const hourRows = [];
    const slotRows = [];
    const onOffRows = [];
    const messagesAck = [];
    for await (const m of iter) {
        messagesAck.push(m);
        try {
            const item = jc.decode(m.msg.data);
            if (!item || !item.epoch || !item.deviceId) continue;

            if (item.frameType === 'H') {
                hourRows.push(mapHourFrame(item));
            } else if (item.frameType === 'S') {
                slotRows.push(mapSlotFrame(item));
            } else if (item.frameType === 'O') {
                onOffRows.push(mapOnOffFrame(item));
            } else {
                logger.error(`[feeder-special-frames] Unknown frameType "${item.frameType}" from ${item.deviceId}`);
            }
        } catch (error) {
            logger.error(`[feeder-special-frames] decode error: ${error.message}`);
        }
    }

    if (hourRows.length > 0) {
        try {
            await insertBulkFeederHourDispenseReadingsToDB(hourRows);
            logger.info(`[feeder-special-frames] inserted ${hourRows.length} hour-dispense rows`);
        } catch (error) {
            logger.error(`[feeder-special-frames] hour-dispense insert failed: ${error.message}`);
        }
    }

    if (slotRows.length > 0) {
        try {
            await insertBulkFeederSlotDispenseReadingsToDB(slotRows);
            logger.info(`[feeder-special-frames] inserted ${slotRows.length} slot-dispense rows`);
        } catch (error) {
            logger.error(`[feeder-special-frames] slot-dispense insert failed: ${error.message}`);
        }
    }

    if (onOffRows.length > 0) {
        try {
            await insertBulkFeederOnOffReadingsToDB(onOffRows);
            logger.info(`[feeder-special-frames] inserted ${onOffRows.length} on-off rows`);
        } catch (error) {
            logger.error(`[feeder-special-frames] on-off insert failed: ${error.message}`);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

pull();
setInterval(pull, 2000);
