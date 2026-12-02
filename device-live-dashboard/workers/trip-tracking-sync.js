import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from 'nats';
import { createTripTrackingReadingsToDB } from '../interfaces/db/processing-plant/trips.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: 'localhost' });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// ── Postgres consumer ──────────────────────────────────────────────────────────
await ensureConsumer(jsm, 'TRIP_TRACKING', {
    name: 'sync-trip-tracking-pg',
    durable_name: 'sync-trip-tracking-pg',
    ack_policy: AckPolicy.None,
});
const tripTrackingPgConsumer = await js.consumers.get('TRIP_TRACKING', 'sync-trip-tracking-pg');

const syncTripTrackingToPG = async () => {
    let batch = [];
    try {
        const iter = await tripTrackingPgConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            const item = jc.decode(m.msg.data);
            if (item.deviceId && item.epoch) {
                batch.push(item);
            }
        }
        if (batch.length > 0) {
            await createTripTrackingReadingsToDB(batch);
            console.log(`Synced trip-tracking batch of ${batch.length} records to Postgres`);
        }
    } catch (error) {
        console.log('[trip-tracking-pg]', error);
    } finally {
        batch = null;
    }
};
syncTripTrackingToPG();
setInterval(syncTripTrackingToPG, 2000);