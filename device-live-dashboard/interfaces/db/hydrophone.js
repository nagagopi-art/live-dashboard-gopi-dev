import { logger } from '../logger.js';
import { pool, hydrophonePool } from './db_context.js'
import { driver } from './neo4j_context.js';
export const upsertHydrophoneConfigToDB = async (deviceid, dataObj) => {
    try {
        let sql = `
            INSERT INTO iot.hydrophone_config(
                deviceid,
                data,
                createdat
            )
            VALUES(
                '${deviceid}',
                '${JSON.stringify(dataObj || [])}',
                current_timestamp
                )
            ON CONFLICT (deviceid) DO UPDATE
            SET data=EXCLUDED.data,
            updatedat=current_timestamp;
        `;
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const insertHydrophoneIntakeToDB = async (dataObj) => {
    try {
        let sql = `
            INSERT INTO iot.hydrophone_intake(
                deviceId,
                control_decision,
                frequency,
                cycle_start,
                cycle_end,
                spinner_time,
                graph_area,
                graph_class,
                control_quantity ,
                createdAt
            )
            VALUES(
                '${dataObj.device_id}',
                '${dataObj.control_decision}',
                '${dataObj.frequency}',
                '${dataObj.cycle_start}',
                '${dataObj.cycle_end}',
                ${dataObj.spinner_time},
                ${dataObj.graph_area},
                ${dataObj.graph_class},
                ${dataObj.control_quantity},
                current_timestamp
                );
        `;
        // console.log(sql)
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const updateLabelsToDB = async (id, humanCycleStart, humanGraphClass, humanControlDecision, humanControlQuantity) => {
    try {
        let sql = `
            update iot.hydrophone_intake set human_cycle_start='${JSON.stringify(humanCycleStart)}' ,human_graph_class='${JSON.stringify(humanGraphClass)}',human_control_decision='${JSON.stringify(humanControlDecision)}',human_control_quantity='${JSON.stringify(humanControlQuantity)}' where id=${id}
        `;
        // console.log(sql)
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const insertHydrophoneReadingsToDB = async (bulkInsertValues) => {
    try {

        if (bulkInsertValues.length > 0) {
            const sqlCommand = `
            insert into iot.hydrophone_readings(id,deviceid,epoch,frequency,timestamp,reading,createdat,location_id,algo,is_history)
            values ${bulkInsertValues.join(',')}
            ON CONFLICT on constraint hydrophone_readings_id_timestamp_key do nothing
            `;
            await pool.query(sqlCommand, [])
        }
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const insertHydrophoneResponseReadingsToDB = async (bulkInsertValues) => {
    try {

        if (bulkInsertValues.length > 0) {
            const sqlCommand = `
            insert into iot.hydrophone_response_readings(deviceid,epoch,frequency,timestamp,reading,createdat,location_id,algo,is_history)
            values ${bulkInsertValues.join(',')}
            ON CONFLICT on constraint hydrophone_response_readings_unique do nothing
            `;
            await pool.query(sqlCommand, [])
        }
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}




export const getHydrophoneReadingsFromDB = async (deviceId, startepoch, endepoch, frequency) => {
    try {

        const sqlCommand = `
            SELECT deviceid,epoch,frequency,timestamp,reading,is_history AS "isHistory" from iot.hydrophone_response_readings
            where timestamp>=to_timestamp($2::bigint) and timestamp<=to_timestamp($3::bigint) and deviceid=$1::text and frequency=$4::text;
            `;
        return await pool.query(sqlCommand, [deviceId, startepoch, endepoch, frequency])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getFixedPointsHydrophoneReadingsFromDB = async (deviceId, startepoch, endepoch, frequency, bucket, algo) => {
    try {

        const sqlCommand = `
            select time_bucket('${bucket} seconds', timestamp) AS bucket,round(avg(reading),2) AS avg,min(reading),max(reading),ROUND(coalesce(stddev(reading),0),2) AS stddev,ROUND(coalesce(variance(reading),0),3) AS variance,(count(*) FILTER (WHERE is_history) * 2 > count(*)) AS "isHistory" from iot.hydrophone_response_readings
                where deviceid=$1::text and frequency=$4::text and timestamp>=to_timestamp($2::bigint) and timestamp<=to_timestamp($3::bigint) and algo=$5::text
            group by bucket;
            `;
        return await pool.query(sqlCommand, [deviceId, startepoch, endepoch, frequency, algo])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

// Same buckets/aggregates as getFixedPointsHydrophoneReadingsFromDB for [startepoch, endepoch], plus
// padding buckets either side (inRange=false, padAvg only) used as context by the v2 spike filter.
export const getFixedPointsHydrophoneReadingsV2FromDB = async (deviceId, startepoch, endepoch, frequency, bucket, algo, padSeconds) => {
    try {
        const sqlCommand = `
            WITH r AS (
                select timestamp, reading, is_history,
                    (timestamp>=to_timestamp($2::bigint) and timestamp<=to_timestamp($3::bigint)) AS in_range
                from iot.hydrophone_response_readings
                where deviceid=$1::text and frequency=$4::text and algo=$5::text
                    and timestamp>=to_timestamp($2::bigint - $6::bigint) and timestamp<=to_timestamp($3::bigint + $6::bigint)
            )
            select time_bucket('${bucket} seconds', timestamp) AS bucket,
                round(avg(reading) FILTER (WHERE in_range),2) AS avg,
                min(reading) FILTER (WHERE in_range) AS min,
                max(reading) FILTER (WHERE in_range) AS max,
                ROUND(coalesce(stddev(reading) FILTER (WHERE in_range),0),2) AS stddev,
                ROUND(coalesce(variance(reading) FILTER (WHERE in_range),0),3) AS variance,
                (count(*) FILTER (WHERE in_range AND is_history) * 2 > count(*) FILTER (WHERE in_range)) AS "isHistory",
                bool_or(in_range) AS "inRange",
                round(avg(reading),2) AS "padAvg"
            from r
            group by bucket
            order by bucket;
            `;
        return await pool.query(sqlCommand, [deviceId, startepoch, endepoch, frequency, algo, padSeconds])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getHydrophoneDataFromDB = async (deviceId, startepoch, endepoch, frequency, bucket, algo) => {
    try {

        const sqlCommand = `
            select time_bucket('${bucket} seconds', timestamp) AS bucket,round(avg(reading),2) AS avg,min(reading),max(reading),ROUND(coalesce(stddev(reading),0),2) AS stddev,ROUND(coalesce(variance(reading),0),3) AS variance,(count(*) FILTER (WHERE is_history) * 2 > count(*)) AS "isHistory" from iot.hydrophone_response_readings
                where deviceid=$1::text and frequency=$4::text and timestamp>=to_timestamp($2::bigint) and timestamp<=to_timestamp($3::bigint) and algo=$5::text
            group by bucket;
            `;
        return await hydrophonePool.query(sqlCommand, [deviceId, startepoch, endepoch, frequency, algo])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getHydrophonesByPondNameFromDB = async (pondName) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)
            where p.name="${pondName}"
            return {name:hpl.name,macid:hp.deviceId}
        `;
        let result = await session.run(query, {});
        const devices = result.records.map(record => record.get(0));
        return {
            count: devices.length,
            devices: devices
        };
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
}

export const getHydrophoneIntakesFromDB = async (deviceId, startdate, enddate, frequency) => {
    try {

        const sqlCommand = `
        select id,deviceid AS "deviceId", control_decision AS "controlDecision", frequency, cycle_start AS "cycleStart", cycle_end AS "cycleEnd", spinner_time AS "spinnerTime", graph_area AS "graphArea", graph_class AS "graphClass", control_quantity AS "controlQuantity", createdat, human_cycle_start AS "humanCycleStart", human_graph_class AS "humanGraphClass",human_control_decision AS "humanControlDecision",human_control_quantity AS "humanControlQuantity" from iot.hydrophone_intake
            where deviceid=$1::text and cycle_start>=$2::timestamp and cycle_end<=$3::timestamp and frequency=$4::text;
            `;
        return await pool.query(sqlCommand, [deviceId, startdate, enddate, frequency])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getRecentHydrophoneDevicesFromHydrophoneDB = async () => {
    try {
        // let epoch = parseInt(Date.now()/1000)-300;

        const sqlCommand = `
        select distinct  deviceid from iot.hydrophone_response_readings where timestamp > now() - interval '15 minutes';
            `;
        return await hydrophonePool.query(sqlCommand, []);
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}


export const getHydrophoneConfigFromDB = async (deviceId) => {
    try {
        const sqlCommand = `
                select data from iot.hydrophone_config where deviceid='${deviceId}' limit 1;
            `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}


export const getHydrophoneFeedrDetailsFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone{deviceId:"${deviceId}"})<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm) 
            OPTIONAL MATCH(hpl)-[:OPERATES]->(fd:FeederLocation)-[:HAS]->(f:Feeder) 
            WITH frm,z,p,hpl,collect({hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,feederLocationId:fd.id,feederLocationName:fd.name,feederId:f.id,feederDeviceId:f.deviceId}) as feeders
            RETURN { tz:coalesce(frm.timezone,""),farmId:coalesce(frm.id,""),farmName:coalesce(frm.name,""),pondId:coalesce(p.id,""),pondName:coalesce(p.name,""),zoneId:coalesce(z.id,""),hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,noiseCancellation:coalesce(hpl.noiseCancellation,'{}'),hydrophoneConfigJson:coalesce(hpl.configJson,'{}'),feeders:feeders,hydrophoneFeedingConfig:coalesce(hpl.feedingConfig,'{}'), hydrophoneFeedingConfigV2:coalesce(hpl.feedingconfigV2,'{}'), resetTime: coalesce(frm.resetTime, 0)} as config
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getHydrophoneFeedrDetailsByLocationIdFromDB = async (hydrophoneLocationId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation{id: "${hydrophoneLocationId}"})<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm) 
            OPTIONAL MATCH(hpl)-[:OPERATES]->(fd:FeederLocation)-[:HAS]->(f:Feeder) 
            WITH frm,z,p,hpl,collect({hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,feederLocationId:fd.id,feederLocationName:fd.name,feederId:f.id,feederDeviceId:f.deviceId}) as feeders
            RETURN { tz:coalesce(frm.timezone,""),farmId:coalesce(frm.id,""),farmName:coalesce(frm.name,""),pondId:coalesce(p.id,""),pondName:coalesce(p.name,""),zoneId:coalesce(z.id,""),hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,noiseCancellation:coalesce(hpl.noiseCancellation,'{}'),hydrophoneConfigJson:coalesce(hpl.configJson,'{}'),feeders:feeders,hydrophoneFeedingConfig:coalesce(hpl.feedingConfig,'{}'), hydrophoneFeedingConfigV2:coalesce(hpl.feedingconfigV2,'{}'), resetTime: coalesce(frm.resetTime, 0)} as config
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getHydrophoneDetailsByDeviceIds = async (deviceIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation{status: "ACTIVE"})<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm) 
            where hp.deviceId in [${deviceIds.map(x => `"${x}"`).join(',')}]
            return {
                deviceId:hp.deviceId, pondId:p.id,pondName:p.name,hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,farmId:frm.id,farmName:frm.name
          }
        `;
        const result = await session.run(query, {});
        return result.records.map(record => {
            const { deviceId, pondId, pondName, hydrophoneLocationId, hydrophoneLocationName, farmId, farmName } = record.get(0);
            return {
                deviceId,
                pondId,
                pondName,
                hydrophoneLocationId,
                hydrophoneLocationName,
                farmId,
                farmName
            };
        });
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
}

export const updateHydrophoneFeederConfigToDB = async (hydrophoneLocationId, eachSpinFeed, feedInterval, tillWhatTime, rotationsPerDose, sendByApp, change, otherParams) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(hpl:HydrophoneLocation{id:"${hydrophoneLocationId}"})
          set hpl.eachSpinFeed=${eachSpinFeed},hpl.feedInterval=${feedInterval},hpl.tillWhatTime=${tillWhatTime},hpl.rotationsPerDose=${rotationsPerDose},hpl.sendByApp=${sendByApp},hpl.change=${change},hpl.otherParams='${otherParams}'
          WITH hpl
          MATCH(hpl)-[:OPERATES]->(fd:FeederLocation)-[:HAS]->(f:Feeder) RETURN collect(f.deviceId) as feeders
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const deleteHydrophoneIntakeToDb = async (id) => {
    try {
        const sqlCommand = `
        delete from iot.hydrophone_intake where id=${id};
            `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const setFeederConfigToZoneToDB = async (zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime) => {
    try {
        const sqlCommand = `
            update bo.schedule_hydrophone_feed set 
            esf=${esf}, 
            feed_interval=${fi},
            feed_rate=${fr},
            feed_start_time=${feedStartTime},
            feed_stop_time=${feedStopTime},
            episode_time=${episodeTime},
            break_time=${breakTime}
            where zone_id='${zoneId}' and date='${date}';
        `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const setFeederConfigToZoneV2ToDB = async (zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime) => {
    try {
        const sqlCommand = `
            update live_feed.daily_routine_feeder_slots drfs set
            esf=${esf},
            feed_interval=${fi},
            feed_rate=${fr},
            feed_start_time=${feedStartTime},
            feed_end_time=${feedStopTime},
            episode_time=${episodeTime},
            break_time=${breakTime}
            where drfs.zone_id = '${zoneId}' AND drfs.routine_slot_id in (
                select distinct drs.id from live_feed.daily_routine_slots drs
                join live_feed.routine_template_daily rtd on drs.routine_template_daily_id = rtd.id
                join live_feed.feeder_running_mode frm on frm.routine_template_daily_id = rtd.id
                where frm.mode = 'hydrophone' and frm.zone_id = '${zoneId}' and frm.date = '${date}'
            );
        `;
        return await pool.query(sqlCommand, [])
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getHydrophoneZoneFeedersFromDB = async (zoneId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)
            WHERE z.id="${zoneId}" 
            return {feederDeviceId:f.deviceId}
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}


export const getHydrophoneDetailsByLocationIdsFromDB = async (locationIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where hpl.id in [${locationIds.map(x => `"${x}"`).join(',')}] AND (hpl.status IS NULL OR hpl.status <> 'Inactive')
            return {
                deviceId:hp.deviceId, pondId:p.id,pondName:p.name,hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,farmId:frm.id,farmName:frm.name,timezone:coalesce(frm.timezone,'UTC')
          }
        `;
        const result = await session.run(query, {});
        return result.records.map(record => {
            const { deviceId, pondId, pondName, hydrophoneLocationId, hydrophoneLocationName, farmId, farmName, timezone } = record.get(0);
            return {
                deviceId,
                pondId,
                pondName,
                hydrophoneLocationId,
                hydrophoneLocationName,
                farmId,
                farmName,
                timezone
            };
        });
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
}

// Unlike the *ByLocationIds lookups this one includes inactive locations, and takes its ids as
// query parameters because they come straight from the request.
export const getHydrophoneLocationsByDeviceOrLocationIdFromDB = async ({ deviceId, locationId }) => {
    const session = driver.session()
    try {
        const where = deviceId ? 'toUpper(hp.deviceId) = toUpper($deviceId)' : 'hpl.id = $locationId';
        const query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where ${where}
            return {
                deviceId:hp.deviceId, pondId:p.id,pondName:p.name,hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,status:hpl.status,farmId:frm.id,farmName:frm.name,timezone:coalesce(frm.timezone,'UTC')
          }
        `;
        const result = await session.run(query, { deviceId: deviceId || null, locationId: locationId || null });
        return result.records.map(record => record.get(0));
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getAllHydrophoneDetailsByLocationIdsFromDB = async (locationIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where hpl.id in [${locationIds.map(x => `"${x}"`).join(',')}]
            return {
                deviceId:hp.deviceId, pondId:p.id,pondName:p.name,hydrophoneLocationId:hpl.id,hydrophoneLocationName:hpl.name,farmId:frm.id,farmName:frm.name,timezone:coalesce(frm.timezone,'UTC')
          }
        `;
        const result = await session.run(query, {});
        return result.records.map(record => {
            const { deviceId, pondId, pondName, hydrophoneLocationId, hydrophoneLocationName, farmId, farmName, timezone } = record.get(0);
            return {
                deviceId,
                pondId,
                pondName,
                hydrophoneLocationId,
                hydrophoneLocationName,
                farmId,
                farmName,
                timezone
            };
        });
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
}

export const createHydrophoneMonitoringAlertToDB = async (deviceId, sensorType, sensorLocationId, hydrophoneLocationName, pondName, farmName, pondId, farmId, faultGroup, faultCause, faultOccurredAt) => {
    try {
        const sqlCommand = `
        insert into bo.monitoring_alerts (device_id, sensor_type, sensor_location_id, sensor_location, pond_name, farm_name, pond_id, farm_id, fault_group, fault_cause, fault_occurred_at)
        values ('${deviceId}', '${sensorType}', '${sensorLocationId}', '${hydrophoneLocationName}', '${pondName}', '${farmName}', '${pondId}', '${farmId}', '${faultGroup}', '${faultCause}', '${faultOccurredAt}')
        returning id;
        `;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const updateHydrophoneMonitoringAlertToDB = async (id, sensorType, resolvedBy) => {
    try {
        const sqlCommand = `
        update bo.monitoring_alerts set 
        fault_resolved_at=current_timestamp,
        resolved_by='${resolvedBy}',
        is_resolved=true
        where id=${id} and sensor_type='${sensorType}';
        `;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

// Create hydrophone offline alert in monitoring_alerts table
export const createHydrophoneOfflineAlertToDB = async (deviceId, sensorLocationId, sensorLocationName, farmId, farmName, pondId, pondName, faultOccurredAt) => {
    try {
        const sqlCommand = `
        INSERT INTO bo.monitoring_alerts (device_id, sensor_type, sensor_location_id, sensor_location, farm_id, farm_name, pond_id, pond_name, fault_group, fault_cause, fault_occurred_at, category, sub_category, alert_type)
        VALUES ($1, 'HYDROPHONE', $2, $3, $4, $5, $6, $7, 'Network', 'offline', $8, 'Network', 'offline', 'device')
        RETURNING id;
        `;
        let result = await pool.query(sqlCommand, [deviceId, sensorLocationId, sensorLocationName, farmId, farmName, pondId, pondName, faultOccurredAt]);
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating hydrophone offline alert:', error);
        throw error;
    }
}

// Resolve hydrophone offline alert when device comes back online
export const resolveHydrophoneOfflineAlertToDB = async (deviceId) => {
    try {
        const sqlCommand = `
        UPDATE bo.monitoring_alerts 
        SET is_resolved = true, 
            fault_resolved_at = current_timestamp, 
            resolved_by = 'Automatic'
        WHERE device_id = $1 
            AND sensor_type = 'HYDROPHONE' 
            AND alert_type = 'device'
            AND sub_category = 'offline'
            AND is_resolved = false
        RETURNING id;
        `;
        let result = await pool.query(sqlCommand, [deviceId]);
        return result.rows;
    } catch (error) {
        logger.error('Error resolving hydrophone offline alert:', error);
        throw error;
    }
}

// Window aggregate of raw hydrophone readings — used by feedmon-monitor to
// reconstruct the device-side intake estimate during a cycle interval.
// export const getHydrophoneReadingsAggInWindow = async (deviceId, startEpoch, endEpoch, frequency = '5000to15000nr', algo = 'FMC') => {
//     try {
//         const sqlCommand = `
//             select count(*)::int as "count",
//                    coalesce(sum(reading), 0)::float as "sum",
//                    coalesce(avg(reading), 0)::float as "avg",
//                    coalesce(min(reading), 0)::float as "min",
//                    coalesce(max(reading), 0)::float as "max",
//                    coalesce(stddev(reading), 0)::float as "stddev",
//                    coalesce(variance(reading), 0)::float as "variance",
//                    extract(epoch from min(timestamp))::float as "firstTs",
//                    extract(epoch from max(timestamp))::float as "lastTs"
//             from iot.hydrophone_readings
//             where deviceid = $1::text
//               and frequency = $2::text
//               and algo = $3::text
//               and timestamp >= to_timestamp($4::bigint)
//               and timestamp <  to_timestamp($5::bigint);
//         `;
//         const result = await pool.query(sqlCommand, [deviceId, frequency, algo, startEpoch, endEpoch]);
//         return result.rows[0] || null;
//     } catch (error) {
//         logger.error(`getHydrophoneReadingsAggInWindow error: ${error.message}`);
//         throw error;
//     }
// };

// Latest reading timestamp for a device — used to flag stale ingestion.
// export const getLatestHydrophoneReadingTs = async (deviceId, frequency = '5000to15000nr') => {
//     try {
//         const sqlCommand = `
//             select extract(epoch from max(timestamp))::float as "lastTs"
//             from iot.hydrophone_readings
//             where deviceid = $1::text and frequency = $2::text
//               and timestamp >= now() - interval '15 minutes';
//         `;
//         const result = await pool.query(sqlCommand, [deviceId, frequency]);
//         return (result.rows[0] && result.rows[0].lastTs) || null;
//     } catch (error) {
//         logger.error(`getLatestHydrophoneReadingTs error: ${error.message}`);
//         throw error;
//     }
// };

export const getHydrphoneReadingsGap = async () => {
    try {
        const sqlCommand = `
        
with hydrophone_response_readings as (select deviceid,timestamp,
                                    LAG(timestamp) OVER (
                                        PARTITION BY deviceid
                                        ORDER BY timestamp
                                        ) as lagTimestamp
                             from iot.hydrophone_response_readings
                             where timestamp >= current_timestamp - interval '1 hour'
                               and frequency = '5000to15000nr'

                               )
select deviceid,to_char(lagTimestamp,'YYYY-MM-DD HH24:MI:SS.US TZH:TZM') as start,to_char(timestamp,'YYYY-MM-DD HH24:MI:SS.US TZH:TZM') as "end" from hydrophone_response_readings where (timestamp-lagTimestamp)> INTERVAL '5 minutes';
        `;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const getHydrphoneReadingsGapByDateRange = async (date) => {
    try {
        const sqlCommand = `
        
with hydrophone_response_readings as (select deviceid,timestamp,
                                    LAG(timestamp) OVER (
                                        PARTITION BY deviceid
                                        ORDER BY timestamp
                                        ) as lagTimestamp
                             from iot.hydrophone_response_readings
                             where timestamp >= '${date}'
                               and timestamp < '${date}'::date + interval '1 day'
                               and frequency = '5000to15000nr'
                               )
select deviceid,to_char(lagTimestamp,'YYYY-MM-DD HH24:MI:SS.US TZH:TZM') as start,to_char(timestamp,'YYYY-MM-DD HH24:MI:SS.US TZH:TZM') as "end" from hydrophone_response_readings where (timestamp-lagTimestamp)> INTERVAL '5 minutes' and lagTimestamp is not null;
        `;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}

export const createHydrophoneReadingsGapToDB = async (records) => {
    try {
        const sqlCommand = `
        insert into iot.hydrophone_readings_gaps (farm_id, farm_name, pond_id, pond_name, location_id, location_name, device_id, gap_start, gap_end)
        values`+ records.map((record) => {
            return `('${record.farmId}', '${record.farmName}', '${record.pondId}', '${record.pondName}', '${record.locationId}', '${record.locationName}', '${record.deviceId}', '${record.gapStart}', '${record.gapEnd}')`;
        }).join(',') +
            `ON CONFLICT (location_id,gap_start,gap_end) DO NOTHING;`;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}


export const getHydrophoneDevicesByFarmIdFromDB = async (farmId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm{id:"${farmId}"})
            RETURN hp.deviceId as deviceId, hpl.id as hydrophoneLocationId
        `;
        const result = await session.run(query, {});
        return result.records.map(record => ({
            deviceId: record.get('deviceId'),
            hydrophoneLocationId: record.get('hydrophoneLocationId')
        }));
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
}

export const getHydrophoneReadingsGapFromDb = async (farmId, startDate, endDate) => {
    try {
        const sqlCommand = `
        select farm_id AS "farmId", farm_name AS "farmName", pond_id AS "pondId", pond_name AS "pondName", location_id AS "locationId", location_name AS "locationName", device_id AS "deviceId", gap_start AS "gapStart", gap_end AS "gapEnd" from iot.hydrophone_readings_gaps 
        where gap_start>='${startDate}' and  gap_start<'${endDate}'::date + interval '1 day';
        `;
        let result = await pool.query(sqlCommand, [])
        return result.rows;
    } catch (error) {
        logger.error(JSON.stringify(error));
        throw error;
    }
}
const fuStr = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const fuNum = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const fuBool = (v) => (v === null || v === undefined || v === '' ? 'NULL' : (v ? 'true' : 'false'));
const fuJsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);
const fuDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? `'${v}'` : 'NULL');

// updateFeeder bodies (camelCase + a few snake_case keys, as the hydrophone sends
// them) mapped onto iot.hydrophone_feeder_updates. epoch_date comes from epoch,
// same as the ELK @timestamp.
export const insertBulkHydrophoneFeederUpdatesToDB = async (data) => {
    try {
        let sql = `
      insert into iot.hydrophone_feeder_updates(hydrophone_location_id, device_id, epoch, epoch_date, epoch_time, date, local_time, timezone, fw_version, version, frame_info, frame_type, packet_type, cycle_type, what_changed, mode, feeding_mode, status, constraint_status, rotations_per_dose, till_what_time, change, each_spin_feed, current_feed_interval, current_till_what_time, feed_rate, feed_start_time, feed_stop_time, send_by_app, decision_taken, cycles_for_trend, cycle_in_episode, intake, feeding_present, trend, slope, episode_start, time_till_break, insufficient_response, intake_sufficient, episode_duration, calling_spin_duration, calling_interval, calling_threshold, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, break_duration, feed_trend_decision_cycles, esf, fi, tau_threshold, min_spin_time, max_spin_time, min_interval_time, max_interval_time, highpositive_spintime, highpositive_interval, mediumpositive_spintime, mediumpositive_interval, flat_spintime, flat_interval, mediumnegative_spintime, mediumnegative_interval, highnegative_spintime, highnegative_interval, constraints, adjustments, fault_codes, fault_active, active_fault_count, rssi, router_mac_id, is_socket_connected, satellites, gps_time, latitude, longitude)
      VALUES` + data.map(x => {
            return `(${fuStr(x.hydrophoneLocationId)},${fuStr(x.deviceID ?? x.deviceId)},${fuNum(x.epoch)},to_timestamp(${fuNum(x.epoch)}),${fuNum(x.epochTime)},${fuDate(x.date)},${fuStr(x.localTime)},${fuStr(x.timezone)},${fuNum(x.fwVersion)},${fuNum(x.version)},${fuStr(x.frameInfo)},${fuStr(x.frameType)},${fuStr(x.type)},${fuStr(x.cycleType)},${fuStr(x.whatChanged)},${fuStr(x.mode)},${fuStr(x.feeding_mode)},${fuStr(x.status)},${fuStr(x.constraint_status)},${fuNum(x.rotationsPerDose)},${fuNum(x.tillWhatTime)},${fuNum(x.change)},${fuNum(x.eachSpinFeed)},${fuNum(x.current_feed_interval)},${fuNum(x.current_till_what_time)},${fuNum(x.feed_rate)},${fuNum(x.feedStartTime)},${fuNum(x.feedStopTime)},${fuNum(x.sendByApp)},${fuBool(x.decisionTaken)},${fuNum(x.cyclesForTrend)},${fuNum(x.cycleInEpisode)},${fuNum(x.intake)},${fuNum(x.feedingPresent)},${fuNum(x.trend)},${fuNum(x.slope)},${fuStr(x.episodeStart)},${fuNum(x.timeTillBreak)},${fuBool(x.insufficientResponse)},${fuBool(x.intakeSufficient)},${fuNum(x.episode_duration)},${fuNum(x.calling_spin_duration)},${fuNum(x.calling_interval)},${fuNum(x.calling_threshold)},${fuNum(x.initial_cycle_spin_duration)},${fuNum(x.initial_cycle_interval_duration)},${fuNum(x.cycle_threshold)},${fuNum(x.break_duration)},${fuNum(x.feed_trend_decision_cycles)},${fuNum(x.esf)},${fuNum(x.fi)},${fuNum(x.tau_threshold)},${fuNum(x.min_spin_time)},${fuNum(x.max_spin_time)},${fuNum(x.min_interval_time)},${fuNum(x.max_interval_time)},${fuNum(x.highpositive_spintime)},${fuNum(x.highpositive_interval)},${fuNum(x.mediumpositive_spintime)},${fuNum(x.mediumpositive_interval)},${fuNum(x.flat_spintime)},${fuNum(x.flat_interval)},${fuNum(x.mediumnegative_spintime)},${fuNum(x.mediumnegative_interval)},${fuNum(x.highnegative_spintime)},${fuNum(x.highnegative_interval)},${fuJsonb(x.constraints)},${fuJsonb(x.adjustments)},${fuJsonb(x.faultCodes)},${fuBool(x.faultActive)},${fuNum(x.activeFaultCount)},${fuNum(x.rssi)},${fuStr(x.routerMacID)},${fuBool(x.isSocket_connected)},${fuNum(x.satellites)},${fuStr(x.gpsTime)},${fuNum(x.latitude)},${fuNum(x.longitude)})`;
        }).join(',') + `
      ON CONFLICT (hydrophone_location_id, epoch_date) DO NOTHING`;
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

// Every zone of the pond that has a hydrophone location, with the farm timezone/resetTime and the
// zone's active primary feeder location (feederRole 'primary'; null when the zone has none)
export const getPondHydrophoneZonesFromDB = async (pondId) => {
    const session = driver.session()
    try {
        const query = `
            MATCH (frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            WITH frm, p, z, collect(DISTINCT hpl.id) AS hydrophoneLocationIds
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fl:FeederLocation {feederRole: 'primary'})
            WITH frm, p, z, hydrophoneLocationIds, head(collect(fl.id)) AS primaryFeederLocationId
            RETURN {timezone: coalesce(frm.timezone, 'UTC'), resetTime: coalesce(frm.resetTime, 0),
                    zoneId: z.id, zoneName: z.name, hydrophoneLocationIds: hydrophoneLocationIds,
                    primaryFeederLocationId: primaryFeederLocationId}
            ORDER BY z.name
        `;
        const result = await session.run(query, { pondId });
        return result.records.map(record => record.get(0));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// Per zone intake median and average for farm days today / yesterday / last 3 (yesterday..today-3),
// for calling_end packets (callingEnd*) and cycle_end packets (allCycles*).
// A farm day D runs from D @ resetTime (minutes past local midnight) to (D+1) @ resetTime.
// Only intake packets at feeding time count: the zone's primary feeder (primaryFeederLocationIds, aligned
// with locationIds) sent a feeding packet (frame_type 'V', feed_dispensed 1, with_feed_current != -1)
// within feedingBufferMinutes after the intake packet. Intake and feeding packets are merged per primary
// feeder newest first, so a running min over the feeding times gives each intake packet's next feeding time.
export const getZoneIntakeSummaryFromDB = async (locationIds, zoneIds, primaryFeederLocationIds, timezone, resetTime, today, callingEndType, cycleEndType, feedingBufferMinutes) => {
    try {
        if (!locationIds || locationIds.length === 0) return [];
        const sql = `
            WITH loc AS (
                SELECT * FROM unnest($1::varchar[], $2::varchar[], $8::varchar[]) AS l(hydrophone_location_id, zone_id, primary_feeder_location_id)
            ), bounds AS (
                SELECT (($5::date - 3) + make_interval(mins => $4::int)) AT TIME ZONE $3::text AS start_date,
                       (($5::date + 1) + make_interval(mins => $4::int)) AT TIME ZONE $3::text AS end_date
            ), events AS (
                SELECT l.primary_feeder_location_id AS feeder_location_id,
                       u.epoch_date,
                       true AS is_intake,
                       l.zone_id,
                       u.cycle_type = $6::varchar AS is_calling_end,
                       u.intake,
                       $5::date - ((u.epoch_date AT TIME ZONE $3::text) - make_interval(mins => $4::int))::date AS day_offset
                FROM iot.hydrophone_feeder_updates u
                JOIN loc l ON l.hydrophone_location_id = u.hydrophone_location_id
                CROSS JOIN bounds b
                WHERE u.hydrophone_location_id = ANY($1::varchar[])
                  AND u.epoch_date >= b.start_date
                  AND u.epoch_date <  b.end_date
                  AND u.cycle_type IN ($6::varchar, $7::varchar)
                  AND u.intake IS NOT NULL
                UNION ALL
                SELECT f.feeder_location_id, f.epoch_date, false, NULL, NULL, NULL, NULL
                FROM iot.feeder_readings f
                CROSS JOIN bounds b
                WHERE f.feeder_location_id = ANY($8::varchar[])
                  AND f.epoch_date >= b.start_date
                  AND f.epoch_date <= b.end_date + make_interval(mins => $9::int)
                  AND f.frame_type = 'V'
                  AND f.feed_dispensed = 1
                  AND f.with_feed_current <> -1
            ), with_next_feeding AS (
                SELECT *,
                       min(epoch_date) FILTER (WHERE NOT is_intake) OVER (
                           PARTITION BY feeder_location_id ORDER BY epoch_date DESC, is_intake
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                       ) AS next_feeding_date
                FROM events
            ), packets AS (
                SELECT zone_id, is_calling_end, intake, day_offset
                FROM with_next_feeding
                WHERE is_intake
                  AND next_feeding_date <= epoch_date + make_interval(mins => $9::int)
            )
            SELECT zone_id AS "zoneId",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE is_calling_end AND day_offset = 0)            AS "callingEndTodayMedian",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE is_calling_end AND day_offset = 1)            AS "callingEndYesterdayMedian",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE is_calling_end AND day_offset BETWEEN 1 AND 3) AS "callingEndLast3DaysMedian",
                   avg(intake) FILTER (WHERE is_calling_end AND day_offset = 0)                                                     AS "callingEndTodayAverage",
                   avg(intake) FILTER (WHERE is_calling_end AND day_offset = 1)                                                     AS "callingEndYesterdayAverage",
                   avg(intake) FILTER (WHERE is_calling_end AND day_offset BETWEEN 1 AND 3)                                         AS "callingEndLast3DaysAverage",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE NOT is_calling_end AND day_offset = 0)                               AS "allCyclesTodayMedian",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE NOT is_calling_end AND day_offset = 1)                               AS "allCyclesYesterdayMedian",
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY intake) FILTER (WHERE NOT is_calling_end AND day_offset BETWEEN 1 AND 3)                   AS "allCyclesLast3DaysMedian",
                   avg(intake) FILTER (WHERE NOT is_calling_end AND day_offset = 0)                                                                       AS "allCyclesTodayAverage",
                   avg(intake) FILTER (WHERE NOT is_calling_end AND day_offset = 1)                                                                       AS "allCyclesYesterdayAverage",
                   avg(intake) FILTER (WHERE NOT is_calling_end AND day_offset BETWEEN 1 AND 3)                                                           AS "allCyclesLast3DaysAverage"
            FROM packets
            GROUP BY zone_id
        `;
        const result = await pool.query(sql, [locationIds, zoneIds, timezone, Number(resetTime), today, callingEndType, cycleEndType,
            primaryFeederLocationIds, Number(feedingBufferMinutes)]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// Hydrophone locations of a zone, with the farm timezone/resetTime and the zone's active primary feeder
// location (feederRole 'primary'; null when the zone has none); null when the zone has no hydrophone location
export const getZoneHydrophoneLocationsFromDB = async (zoneId) => {
    const session = driver.session()
    try {
        const query = `
            MATCH (frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)-[:POND_CONTAINS]->(z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            WITH frm, z, collect(DISTINCT hpl.id) AS hydrophoneLocationIds
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fl:FeederLocation {feederRole: 'primary'})
            WHERE coalesce(fl.status, '') <> 'Inactive'
            WITH frm, hydrophoneLocationIds, head(collect(fl.id)) AS primaryFeederLocationId
            RETURN {timezone: coalesce(frm.timezone, 'UTC'), resetTime: coalesce(frm.resetTime, 0),
                    hydrophoneLocationIds: hydrophoneLocationIds, primaryFeederLocationId: primaryFeederLocationId}
        `;
        const result = await session.run(query, { zoneId });
        return result.records[0]?.get(0) || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// epoch_date, farm date, cycle_type and intake of the given cycle types for farm days today-3..today, oldest
// first: the intake packets getZoneIntakeSummaryFromDB counts. Same window (a farm day D runs from D @ resetTime
// to (D+1) @ resetTime) and same feeding check: the primary feeder sent a feeding packet (frame_type 'V',
// feed_dispensed 1, with_feed_current != -1) within feedingBufferMinutes after the intake packet.
export const getZoneIntakeReadingsFromDB = async (locationIds, primaryFeederLocationId, timezone, resetTime, today, cycleTypes, feedingBufferMinutes) => {
    try {
        if (!locationIds || locationIds.length === 0 || !primaryFeederLocationId) return [];
        const sql = `
            WITH bounds AS (
                SELECT (($5::date - 3) + make_interval(mins => $4::int)) AT TIME ZONE $3::text AS start_date,
                       (($5::date + 1) + make_interval(mins => $4::int)) AT TIME ZONE $3::text AS end_date
            ), events AS (
                SELECT u.epoch_date, true AS is_intake, u.cycle_type, u.intake
                FROM iot.hydrophone_feeder_updates u
                CROSS JOIN bounds b
                WHERE u.hydrophone_location_id = ANY($1::varchar[])
                  AND u.epoch_date >= b.start_date
                  AND u.epoch_date <  b.end_date
                  AND u.cycle_type = ANY($6::varchar[])
                  AND u.intake IS NOT NULL
                UNION ALL
                SELECT f.epoch_date, false, NULL, NULL
                FROM iot.feeder_readings f
                CROSS JOIN bounds b
                WHERE f.feeder_location_id = $2::varchar
                  AND f.epoch_date >= b.start_date
                  AND f.epoch_date <= b.end_date + make_interval(mins => $7::int)
                  AND f.frame_type = 'V'
                  AND f.feed_dispensed = 1
                  AND f.with_feed_current <> -1
            ), with_next_feeding AS (
                SELECT *,
                       min(epoch_date) FILTER (WHERE NOT is_intake) OVER (
                           ORDER BY epoch_date DESC, is_intake
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                       ) AS next_feeding_date
                FROM events
            )
            SELECT epoch_date AS "epochDate",
                   cast(((epoch_date AT TIME ZONE $3::text) - make_interval(mins => $4::int))::date AS varchar) AS "date",
                   cycle_type AS "cycleType",
                   intake::float8 AS intake
            FROM with_next_feeding
            WHERE is_intake
              AND next_feeding_date <= epoch_date + make_interval(mins => $7::int)
            ORDER BY epoch_date
        `;
        const result = await pool.query(sql, [locationIds, primaryFeederLocationId, timezone, Number(resetTime), today, cycleTypes, Number(feedingBufferMinutes)]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
