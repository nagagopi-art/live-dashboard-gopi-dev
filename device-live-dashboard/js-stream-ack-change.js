import { AckPolicy, connect, StringCodec } from "nats";
(async () => {
    // Connect to NATS
    const nc = await connect({ servers: "nats://localhost:4222" });
    const js = nc.jetstream();
    const jsm = await nc.jetstreamManager();

    const stream = "POWER_MON";
    const durable = "sync-power-mon-pg"; // Reuse the same name

    // 1. Get the old consumer's info
    let oldInfo;
    try {
        oldInfo = await jsm.consumers.info(stream, durable);
    } catch (err) {
        console.error("Old consumer not found, starting from scratch.");
        oldInfo = null;
    }
    // 2. Determine where to start
    let startSeq = 1;
    if (oldInfo) {
        // Use the last acknowledged sequence + 1
        startSeq = oldInfo.ack_floor.stream_seq + 1;
        // 3. Delete the old consumer
        await jsm.consumers.delete(stream, durable);
        console.log(`Deleted old consumer ${durable}`);
    }

    // 4. Create the new consumer with AckAll and same durable name
    await jsm.consumers.add(stream, {
        name:durable,
        durable_name: durable,
        ack_policy: "all", // AckAll policy
        deliver_policy: "by_start_sequence",
        opt_start_seq: startSeq,
    });
    console.log(`Created new consumer ${durable} starting at sequence ${startSeq}`);

})();