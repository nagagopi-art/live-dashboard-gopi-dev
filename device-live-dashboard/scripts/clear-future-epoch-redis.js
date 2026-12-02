import 'dotenv/config';
import { createClient } from 'redis';

const redisClient = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379'
});

redisClient.on('error', (err) => console.error('Redis Client Error', err));
redisClient.on('connect', () => console.log('Redis Client Connected'));
redisClient.on('reconnecting', () => console.log('Redis Client Reconnecting'));
redisClient.on('ready', () => console.log('Redis Client Ready'));

await redisClient.connect();

async function clearFutureEpochData() {
    try {
        const currentEpoch = Math.round((new Date()).getTime() / 1000) + 10;
        console.log(`Current server epoch (with 10s buffer): ${currentEpoch}`);
        console.log(`Starting to scan for future epoch data...`);

        const deviceTypes = [/* 'aerator', */ 'feeder', /* 'do', 'aquabot', 'powermon', 'waterflow', 'waterlevel', 'waterpump', 'hydrophone' */];

        let totalKeysScanned = 0;
        let totalKeysDeleted = 0;
        let deletedKeys = [];

        for (const deviceType of deviceTypes) {
            console.log(`\n--- Processing ${deviceType} devices ---`);

            let cursor = 0;
            let keysForType = 0;
            let deletedForType = 0;

            do {
                const reply = await redisClient.scan(cursor, {
                    MATCH: `${deviceType}:*:epoch`,
                    COUNT: 100
                });

                cursor = reply.cursor;
                const epochKeys = reply.keys;
                keysForType += epochKeys.length;

                for (const epochKey of epochKeys) {
                    const epochValue = await redisClient.get(epochKey);

                    if (epochValue) {
                        const epoch = parseInt(epochValue);

                        if (epoch > currentEpoch) {
                            const baseKey = epochKey.replace(':epoch', '');
                            const dataKey = `${baseKey}:data`;

                            console.log(`Found future epoch: ${epochKey} = ${epoch} (${epoch - currentEpoch}s in future)`);

                            await redisClient.del(epochKey);
                            await redisClient.del(dataKey);

                            deletedKeys.push({
                                deviceType,
                                baseKey,
                                epoch,
                                futureSeconds: epoch - currentEpoch
                            });

                            deletedForType += 2;
                            totalKeysDeleted += 2;
                        }
                    }
                }
            } while (cursor !== 0);

            console.log(`${deviceType}: Scanned ${keysForType} epoch keys, deleted ${deletedForType} keys (${deletedForType / 2} devices)`);
            totalKeysScanned += keysForType;
        }

        console.log(`\n=== Summary ===`);
        console.log(`Total epoch keys scanned: ${totalKeysScanned}`);
        console.log(`Total keys deleted: ${totalKeysDeleted} (${totalKeysDeleted / 2} devices)`);

        if (deletedKeys.length > 0) {
            console.log(`\nDeleted devices with future epochs:`);
            deletedKeys.forEach(item => {
                console.log(`  - ${item.baseKey} (epoch: ${item.epoch}, ${item.futureSeconds}s in future)`);
            });
        } else {
            console.log(`\nNo future epoch data found.`);
        }

        await redisClient.quit();
        console.log('\nRedis connection closed.');

    } catch (error) {
        console.error('Error clearing future epoch data:', error);
        await redisClient.quit();
        process.exit(1);
    }
}

clearFutureEpochData();
