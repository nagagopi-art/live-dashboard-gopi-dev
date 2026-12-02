import 'dotenv/config';
import fetch from "node-fetch";
import { insertBulkWaterLevelMonReadingsToDB } from './interfaces/db/water_level_mon_sensor.js';
import { createFeederReadingsToDB } from './interfaces/db/feeder-sensor.js';
import { insertBulkWaterFlowReadingsToDB } from './interfaces/db/water_flow_mon_sensor.js';
const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64')


async function getDataFromES() {
    try {
        // Calculate date range
        const endDate = new Date();
        endDate.setHours(0, 0, 0, 0);
        const startDate = new Date('2025-02-06');
        startDate.setHours(0, 0, 0, 0);

        // Loop through each day
        let currentDate = new Date(startDate);
        while (currentDate <= endDate) {
            const dayStart = currentDate.toISOString().split('T')[0];
            const nextDay = new Date(currentDate);
            nextDay.setDate(nextDay.getDate() + 1);
            const dayEnd = new Date(nextDay - 1).toISOString().split('T')[0];

            let scrollId = null;
            let totalProcessed = 0;

            while (true) {
                const searchBody = {
                    size: 10000,
                    query: {
                        bool: {
                            must: [
                                {
                                    term: {
                                        locationId: "1c8acU6_li4Xg_R_vbwrL"
                                    }
                                }
                            ],
                            filter: {
                                range: {
                                    "@timestamp": {
                                        gte: dayStart,
                                        lte: dayEnd
                                    }
                                }
                            }
                        }
                    },
                    sort: [
                        { "@timestamp": "asc" }
                    ],
                };
                let url=   scrollId? `${ELK_HOST}/_search/scroll` : `${ELK_HOST}/iot-water-level-mon/_search?scroll=1m`
                const res = await fetch(url
                  ,
                    {
                        method: "POST",
                        headers: {
                            'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                        },
                        body: JSON.stringify(scrollId ? {
                            scroll: '1m',
                            scroll_id: scrollId
                        } : {
                            ...searchBody 
                        })
                    }
                );

                const data = await res.json();
                
                if (!data.hits || !data.hits.hits || data.hits.hits.length === 0) {
                    break;
                }

                // Process batch
                let dataToInsert = [];
                for (const hit of data.hits.hits) {
                    const item = hit._source;
                    if (item.epoch) {
                        let dtFromEpoc = new Date(0);
                        dtFromEpoc.setSeconds(item.epoch);
                        let epochDate = dtFromEpoc.toISOString();
                        const { tenantId = "", farmId = "",  monitoringStationId = "", deviceId = "",name="",routerMacId="", pondId="",pondName = "", locationId = "",locationName = "", epoch=0, waterLevel = 0,  isHistory = false, rssi = 0,fwVer = 0 ,isReboot=0,frameType="",long=0,lat=0} = item;
                        dataToInsert.push(
                            {
                                tenantId, farmId,  monitoringStationId, deviceId,name,routerMacId, pondId,pondName, locationId,locationName ,epoch, epochDate, waterLevel,  isHistory, rssi,fwVer,isReboot,frameType,lat,long
                            }
                        );
                    }
                    totalProcessed++;
                }

                if (dataToInsert.length > 0) {
                    await insertBulkWaterLevelMonReadingsToDB(dataToInsert);
                }

                // Update scroll ID
                scrollId = data._scroll_id;

                console.log(`Processed ${totalProcessed} records for ${dayStart}`);
            }

            // Clear scroll
            if (scrollId) {
                await fetch(`${ELK_HOST}/_search/scroll`, {
                    method: 'DELETE',
                    headers: {
                       'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                    },
                    body: JSON.stringify({
                        scroll_id: scrollId
                    })
                });
            }

            // Move to next day
            currentDate.setDate(currentDate.getDate() + 1);
        }
    } catch (error) {
        console.error('Error:', error);
    }
}

// getDataFromES();


async function getFeederDataFromES() {
    try {
        // Calculate date range
        const endDate = new Date('2025-03-14');
        endDate.setHours(0, 0, 0, 0);
        const startDate = new Date('2025-03-13');
        startDate.setHours(0, 0, 0, 0);

        // Loop through each day
        let currentDate = new Date(startDate);
        while (currentDate <= endDate) {
            const dayStart = currentDate.toISOString().split('T')[0];
            const nextDay = new Date(currentDate);
            nextDay.setDate(nextDay.getDate() + 1);
            const dayEnd = new Date(nextDay - 1).toISOString().split('T')[0];

            let scrollId = null;
            let totalProcessed = 0;

            while (true) {
                const searchBody = {
                    size: 10000,
                    query: {
                        bool: {
                           
                            filter: {
                                range: {
                                    "@timestamp": {
                                        gte: dayStart,
                                        lte: dayEnd
                                    }
                                }
                            }
                        }
                    },
                    sort: [
                        { "@timestamp": "asc" }
                    ],
                };
                let url=   scrollId? `${ELK_HOST}/_search/scroll` : `${ELK_HOST}/iot-feeder/_search?scroll=1m`
                const res = await fetch(url
                  ,
                    {
                        method: "POST",
                        headers: {
                            'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                        },
                        body: JSON.stringify(scrollId ? {
                            scroll: '1m',
                            scroll_id: scrollId
                        } : {
                            ...searchBody 
                        })
                    }
                );

                const data = await res.json();
                
                if (!data.hits || !data.hits.hits || data.hits.hits.length === 0) {
                    break;
                }

                // Process batch
                let dataToInsert = [];
                for (const hit of data.hits.hits) {
                    const item = hit._source;
                    if (item.epoch) {
                        let dtFromEpoc = new Date(0);
                        dtFromEpoc.setSeconds(item.epoch);
                        let epochDate = dtFromEpoc.toISOString();
                        const {
                            deviceId="", rssi=0, epoch, feederLocationId="", pondId="", hydrophoneLocationId="", hydrophoneDeviceId="", frameType="", seqNo=0, lat="", lng="", offsetTime=0, operationMode=0, eachSpinFeed=0, rotationsPerDose=0, feedInterval=0, tillWhatTime=0, feederStatus=0, feedDispensed=0, gramsPerRotation=0, dispenseRate=0, todayDispensedFeed=0, fdcFault=0, systemFault=0, controlledBy=0, fdsState=0, pondSlotId=0, feederSlotId=0, scheduleId=0, totalFeed: maxDayFeed=0, startTime=0, endTime=0,dispensedSpinFeed=0,withFeedCurrent=0,withoutFeedCurrent=0
                        } = item;
                        dataToInsert.push({
                            deviceId, rssi, epoch, epochDate,feederLocationId, pondId, hydrophoneLocationId, hydrophoneDeviceId, frameType, seqNo, lat, lng, offsetTime, operationMode, eachSpinFeed, rotationsPerDose, feedInterval, tillWhatTime, feederStatus, feedDispensed, gramsPerRotation, dispenseRate, todayDispensedFeed, fdcFault, systemFault, controlledBy, fdsState, pondSlotId, feederSlotId, scheduleId, totalFeed: maxDayFeed, startTime, endTime,dispensedSpinFeed,withFeedCurrent,withoutFeedCurrent
                        });
                    }
                    totalProcessed++;
                }

                if (dataToInsert.length > 0) {
                    await createFeederReadingsToDB(dataToInsert);
                }

                // Update scroll ID
                scrollId = data._scroll_id;

                console.log(`Processed ${totalProcessed} records for ${dayStart}`);
            }

            // Clear scroll
            if (scrollId) {
                await fetch(`${ELK_HOST}/_search/scroll`, {
                    method: 'DELETE',
                    headers: {
                       'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                    },
                    body: JSON.stringify({
                        scroll_id: scrollId
                    })
                });
            }

            // Move to next day
            currentDate.setDate(currentDate.getDate() + 1);
        }
    } catch (error) {
        console.error('Error:', error);
    }
}

// getFeederDataFromES();




async function getWaterFlowReadingsFromES() {
    try {
        // Calculate date range
        const endDate = new Date('2025-04-09');
        endDate.setHours(0, 0, 0, 0);
        const startDate = new Date('2025-04-07');
        startDate.setHours(0, 0, 0, 0);

        // Loop through each day
        let currentDate = new Date(startDate);
        while (currentDate <= endDate) {
            const dayStart = currentDate.toISOString().split('T')[0];
            const nextDay = new Date(currentDate);
            nextDay.setDate(nextDay.getDate() + 1);
            const dayEnd = new Date(nextDay - 1).toISOString().split('T')[0];

            let scrollId = null;
            let totalProcessed = 0;

            while (true) {
                const searchBody = {
                    size: 10000,
                    query: {
                        bool: {
                           
                            filter: {
                                range: {
                                    "@timestamp": {
                                        gte: dayStart,
                                        lte: dayEnd
                                    }
                                }
                            }
                        }
                    },
                    sort: [
                        { "@timestamp": "asc" }
                    ],
                };
                let url=   scrollId? `${ELK_HOST}/_search/scroll` : `${ELK_HOST}/iot-water-flow-mon/_search?scroll=1m`
                const res = await fetch(url
                  ,
                    {
                        method: "POST",
                        headers: {
                            'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                        },
                        body: JSON.stringify(scrollId ? {
                            scroll: '1m',
                            scroll_id: scrollId
                        } : {
                            ...searchBody 
                        })
                    }
                );

                const data = await res.json();
                
                if (!data.hits || !data.hits.hits || data.hits.hits.length === 0) {
                    break;
                }

                // Process batch
                let dataToInsert = [];
                for (const hit of data.hits.hits) {
                    const item = hit._source;
                    if (item.epoch) {
                        let dtFromEpoc = new Date(0);
                        dtFromEpoc.setSeconds(item.epoch);
                        let epochDate = dtFromEpoc.toISOString();
                        const {
                            tenantId = "", farmId = "", monitoringStationId = "", deviceId = "", name = "", routerMacId = "", waterFlowLocationId = "", waterFlowLocationName = "", epoch = 0, waterFlow = 0, isHistory = false, rssi = 0, fwVer = 0, isReboot = 0, frameType = "", long = 0, lat = 0,
                            localIp = "", restartReason = 0, waterPumpLocationId = "", waterPumpLocationName = "", waterPumpingStationName = "", isConfig = 0, seqNo = 0, reasonForConfigUpdate = 0, isConfigUpdated = 0
                        } = item;
                        dataToInsert.push({
                            tenantId: tenantId,
                            farmId: farmId,
                            frameType: frameType,
                            monitoringStationId: monitoringStationId,
                            deviceId: deviceId,
                            name: name,
                            routerMacId: routerMacId,
                            localIp: localIp,
                            fwVer: fwVer,
                            isReboot: isReboot,
                            restartReason: restartReason,
                            rssi: rssi,
                            epoch: epoch,
                            epochDate: epochDate,
                            lat: lat,
                            long: long,
                            farmId: farmId,
                            waterFlowLocationId: waterFlowLocationId,
                            waterFlowLocationName: waterFlowLocationName,
                            waterPumpLocationId: waterPumpLocationId,
                            waterPumpLocationName: waterPumpLocationName,
                            monitoringStationId: monitoringStationId,
                            waterPumpingStationName: waterPumpingStationName,
                            tenantId: tenantId,
                            waterFlow: waterFlow,
                            isConfig: isConfig,
                            seqNo: seqNo,
                            isHistory: isHistory,
                            reasonForConfigUpdate: reasonForConfigUpdate,
                            isConfigUpdated: isConfigUpdated
                        });
                    }
                    totalProcessed++;
                }

                if (dataToInsert.length > 0) {
                    await insertBulkWaterFlowReadingsToDB(dataToInsert);
                }

                // Update scroll ID
                scrollId = data._scroll_id;

                console.log(`Processed ${totalProcessed} records for ${dayStart}`);
            }

            // Clear scroll
            if (scrollId) {
                await fetch(`${ELK_HOST}/_search/scroll`, {
                    method: 'DELETE',
                    headers: {
                       'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                    },
                    body: JSON.stringify({
                        scroll_id: scrollId
                    })
                });
            }

            // Move to next day
            currentDate.setDate(currentDate.getDate() + 1);
        }
    } catch (error) {
        console.error('Error:', error);
    }
}


getWaterFlowReadingsFromES()