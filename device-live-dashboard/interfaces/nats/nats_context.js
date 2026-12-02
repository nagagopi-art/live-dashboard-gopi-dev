import nats from 'nats';

const { connect } = nats
console.log("connecting to nats");
export const nc = await connect({ servers: process.env.NATS_HOST || "localhost", timeout: 60 * 1000 });

// Creates a stream, falling back to an update when it already exists with a different config
// (NatsError err_code 10058) instead of crashing the process on startup drift.
export async function ensureStream(jsm, config) {
    try {
        await jsm.streams.add(config);
    } catch (error) {
        if (error?.api_error?.err_code === 10058) {
            await jsm.streams.update(config.name, config);
        } else {
            throw error;
        }
    }
}

// Creates a durable consumer, treating "already exists" (err_code 10148) as success
// instead of crashing the process every time a worker restarts. Deliberately does not
// fall back to an update: ack_policy and some other consumer fields are immutable once
// set, so forcing an update (err_code 10012) would just trade one crash for another.
export async function ensureConsumer(jsm, stream, config) {
    try {
        await jsm.consumers.add(stream, config);
    } catch (error) {
        if (error?.api_error?.err_code !== 10148) {
            throw error;
        }
    }
}