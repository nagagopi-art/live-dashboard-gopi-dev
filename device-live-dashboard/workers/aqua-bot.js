import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertAquabotBulkDataToDB, insertAquabotLastReadingBulkDataToDB } from '../interfaces/db/aqua_bot.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "AQUA_BOT", {
    name: "sync-aqua-bot-pg",
    durable_name: "sync-aqua-bot-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("AQUA_BOT", "sync-aqua-bot-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    try {
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                if (item.aquabotLocationId && item.pondId) {
                    let {
                        deviceId = "",
                        rssi = 0,
                        epoch,
                        frameType = "",
                        aquabotLocationId = "",
                        pondId = "",
                        mode = 0,
                        tripId = 0,
                        tripStatus = 0,
                        tripTime = 0,
                        lat = "",
                        lng = "",
                        weightToDisburse = 0,
                        currentWeight = 0,
                        bVolt = 0,
                        bCurr = 0,
                        bSoc = 0,
                        feederStatus = 0,
                        etestState = 0,
                        eCur = 0,
                        pCur = 0,
                        tCnt = 0,
                        cCnt = 0,
                        faults = 0,
                        currentPost = 0,
                        desiredSog = 0,
                        cog = 0,
                        sog = 0,
                        stuckCnt = 0,
                        isReverse = 0,
                        distanceStep = 0,
                        distanceBetweenPosts = 0,
                        distanceFrmPost = 0,
                        driveDecision = 0,
                        bearingBtnStations = 0,
                        driveMotorSpeed = 0,
                        driveMotorDirection = 0,
                        travelledDistance = 0,
                        distanceToTravel = 0,
                        spinCounter = 0,
                        scheduleId = 0,
                        reasonStop = 0,
                        reasonStart = 0,
                        isHandfeed = false,
                        fdcReset = 0,
                        driveReset = 0
                    } = item
                    dataToInsert.push(
                        {
                            deviceId,
                            rssi,
                            epoch,
                            frameType,
                            aquabotLocationId,
                            pondId,
                            mode,
                            tripId,
                            tripStatus,
                            tripTime,
                            reasonStop,
                            reasonStart,
                            lat,
                            lng,
                            weightToDisburse,
                            currentWeight,
                            bVolt,
                            bCurr,
                            bSoc,
                            feederStatus,
                            etestState,
                            eCur,
                            pCur,
                            tCnt,
                            cCnt,
                            faults,
                            currentPost,
                            desiredSog,
                            cog,
                            sog,
                            stuckCnt,
                            isReverse,
                            distanceStep,
                            distanceBetweenPosts,
                            distanceFrmPost,
                            driveDecision,
                            bearingBtnStations,
                            driveMotorSpeed,
                            driveMotorDirection,
                            travelledDistance,
                            distanceToTravel,
                            epochDate,
                            spinCounter,
                            scheduleId,
                            isHandfeed,
                            fdcReset,
                            driveReset
                        }
                    );
                }
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await Promise.all([insertAquabotBulkDataToDB(dataToInsert), insertAquabotLastReadingBulkDataToDB(dataToInsert)]);
        }
    } catch (error) {
        console.log(error);
    }
    finally {
        dataToInsert.length = 0;
        dataToInsert = null;
    }


};
pull();
setInterval(pull, 2000);

