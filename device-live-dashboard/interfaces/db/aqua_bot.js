import { getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

export const getAquaBotConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(ab:AquaBot{deviceId:"${deviceId}"})<-[:HAS]-(abl:AquaBotLocation)<-[:POND_CONTAINS]-(p:Pond)-[:SECTOR_CONTAINS]-(:Sector)-[:FARM_CONTAINS]-(f:Farm)
        RETURN {tz:coalesce(f.timezone,""),pondId:p.id,posts:abl.pathList,aquabotLocationId:abl.id,rotationsPerDose:coalesce(abl.rotationsPerDose,0),gramsPerRotation:coalesce(abl.gramsPerRotation,0),motorRpm:coalesce(abl.motorRpm,0), farmId:f.id }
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

export const insertAquabotBulkDataToDB = async (data) => {
    try {
        let sql = `
        insert into iot.aqua_bot(device_id, rssi, epoch, frame_type, aqua_bot_location_id, pond_id, mode, trip_id, trip_status, trip_time, reason_stop, reason_start,lat, lng, weight_to_disburse, current_weight, b_volt, b_curr, b_soc, feeder_status, e_test_state, e_cur, p_cur, t_cnt, c_cnt, faults, current_post, desired_sog, cog, sog, stuck_cnt, is_reverse, distance_step, distance_between_posts, distance_frm_post, drive_decision, bearing_btn_stations, drive_motor_speed, drive_motor_direction, travelled_distance, distance_to_travel, epoch_date,spin_counter,schedule_id,is_handfeed,fdc_reset,drive_reset)
        VALUES`+ data.map(x => {
            return `('${x.deviceId}', ${x.rssi}, ${x.epoch}, '${x.frameType}', '${x.aquabotLocationId}', '${x.pondId}', ${x.mode}, ${x.tripId}, ${x.tripStatus}, ${x.tripTime}, ${x.reasonStop}, ${x.reasonStart},'${x.lat}', '${x.lng}', ${x.weightToDisburse}, ${x.currentWeight}, ${x.bVolt}, ${x.bCurr}, ${x.bSoc}, ${x.feederStatus}, ${x.etestState}, ${x.eCur}, ${x.pCur}, ${x.tCnt}, ${x.cCnt}, ${x.faults}, ${x.currentPost}, ${x.desiredSog}, ${x.cog}, ${x.sog}, ${x.stuckCnt}, ${x.isReverse}, ${x.distanceStep}, ${x.distanceBetweenPosts}, ${x.distanceFrmPost}, ${x.driveDecision}, ${x.bearingBtnStations}, ${x.driveMotorSpeed}, ${x.driveMotorDirection}, ${x.travelledDistance}, ${x.distanceToTravel}, '${x.epochDate}',${x.spinCounter},${x.scheduleId},${x.isHandfeed},${x.fdcReset},${x.driveReset})`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const insertAquabotLastReadingBulkDataToDB = async (data) => {
    try {
        let sql = `
        insert into iot.aqua_bot_lr(device_id, rssi, epoch, frame_type, aqua_bot_location_id, pond_id, mode, trip_id, trip_status, trip_time, reason_stop, reason_start,lat, lng, weight_to_disburse, current_weight, b_volt, b_curr, b_soc, feeder_status, e_test_state, e_cur, p_cur, t_cnt, c_cnt, faults, current_post, desired_sog, cog, sog, stuck_cnt, is_reverse, distance_step, distance_between_posts, distance_frm_post, drive_decision, bearing_btn_stations, drive_motor_speed, drive_motor_direction, travelled_distance, distance_to_travel, epoch_date,spin_counter,schedule_id,is_handfeed,fdc_reset,drive_reset)
        VALUES`+ data.map(x => {
            return `('${x.deviceId}', ${x.rssi}, ${x.epoch}, '${x.frameType}', '${x.aquabotLocationId}', '${x.pondId}', ${x.mode}, ${x.tripId}, ${x.tripStatus}, ${x.tripTime}, ${x.reasonStop}, ${x.reasonStart},'${x.lat}', '${x.lng}', ${x.weightToDisburse}, ${x.currentWeight}, ${x.bVolt}, ${x.bCurr}, ${x.bSoc}, ${x.feederStatus}, ${x.etestState}, ${x.eCur}, ${x.pCur}, ${x.tCnt}, ${x.cCnt}, ${x.faults}, ${x.currentPost}, ${x.desiredSog}, ${x.cog}, ${x.sog}, ${x.stuckCnt}, ${x.isReverse}, ${x.distanceStep}, ${x.distanceBetweenPosts}, ${x.distanceFrmPost}, ${x.driveDecision}, ${x.bearingBtnStations}, ${x.driveMotorSpeed}, ${x.driveMotorDirection}, ${x.travelledDistance}, ${x.distanceToTravel}, '${x.epochDate}',${x.spinCounter},${x.scheduleId},${x.isHandfeed},${x.fdcReset},${x.driveReset})`;
        }).join(',') + `
        ON CONFLICT (aqua_bot_location_id) 
        DO UPDATE SET
        device_id = EXCLUDED.device_id, rssi = EXCLUDED.rssi, epoch = EXCLUDED.epoch, frame_type = EXCLUDED.frame_type, pond_id = EXCLUDED.pond_id, mode = EXCLUDED.mode, trip_id = EXCLUDED.trip_id,
        trip_status = EXCLUDED.trip_status, trip_time = EXCLUDED.trip_time, reason_stop = EXCLUDED.reason_stop, reason_start = EXCLUDED.reason_start, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
        weight_to_disburse = EXCLUDED.weight_to_disburse, current_weight = EXCLUDED.current_weight, b_volt = EXCLUDED.b_volt, b_curr = EXCLUDED.b_curr, b_soc = EXCLUDED.b_soc, feeder_status = EXCLUDED.feeder_status,
        e_test_state = EXCLUDED.e_test_state, e_cur = EXCLUDED.e_cur, p_cur = EXCLUDED.p_cur, t_cnt = EXCLUDED.t_cnt, c_cnt = EXCLUDED.c_cnt, faults = EXCLUDED.faults, current_post = EXCLUDED.current_post,
        desired_sog = EXCLUDED.desired_sog, cog = EXCLUDED.cog, sog = EXCLUDED.sog, stuck_cnt = EXCLUDED.stuck_cnt, is_reverse = EXCLUDED.is_reverse, distance_step = EXCLUDED.distance_step,
        distance_between_posts = EXCLUDED.distance_between_posts, distance_frm_post = EXCLUDED.distance_frm_post, drive_decision = EXCLUDED.drive_decision, bearing_btn_stations = EXCLUDED.bearing_btn_stations,
        drive_motor_speed = EXCLUDED.drive_motor_speed, drive_motor_direction = EXCLUDED.drive_motor_direction, travelled_distance = EXCLUDED.travelled_distance, distance_to_travel = EXCLUDED.distance_to_travel,
        epoch_date = EXCLUDED.epoch_date, spin_counter = EXCLUDED.spin_counter, schedule_id = EXCLUDED.schedule_id, is_handfeed = EXCLUDED.is_handfeed, fdc_reset = EXCLUDED.fdc_reset, drive_reset = EXCLUDED.drive_reset
        WHERE iot.aqua_bot_lr.epoch <= EXCLUDED.epoch;
        `;
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        // throw (error);
    }
}

export const getTripsFromDB = async (tz = "", startDate, endDate, aquaBotLocationId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
        with trips_with_duplicate_d AS
         (
            select distinct trip_id AS "tripId",
            weight_to_disburse AS "weightToDisburse",
            current_weight AS "currentWeight",
            trip_time AS "tripTime",
            epoch_date,
            epoch, 
            distance_to_travel,
            travelled_distance,
            schedule_id,
            reason_stop,
            reason_start,
            is_handfeed,
            fdc_reset,
            drive_reset,
            row_number() over (PARTITION BY trip_id ORDER BY trip_time desc) as row_number  
          
          from iot.aqua_bot where aqua_bot_location_id='${aquaBotLocationId}' AND frame_type='D' and  date(epoch_date ${tz})>='${startDate}' and  date(epoch_date ${tz})<='${endDate}' and trip_id != 0
         ) select    "tripId",distance_to_travel AS "distanceToTravel",travelled_distance AS "travelledDistance",reason_stop AS "reasonStop",reason_start AS "reasonStart", "weightToDisburse", "currentWeight","tripTime",schedule_id AS "scheduleId" ,epoch, epoch_date ${tz} AS "epochDate",is_handfeed AS "isHandfeed" ,fdc_reset AS "fdcReset",drive_reset AS "driveReset" from trips_with_duplicate_d where row_number=1
        ;
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getTripsByPondIdFromDB = async (tz = "", startDate, endDate, pondId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
        with trips_with_duplicate_d AS
         (
            select distinct trip_id AS "tripId",
            weight_to_disburse AS "weightToDisburse",
            current_weight AS "currentWeight",
            trip_time AS "tripTime",
            epoch_date,
            epoch, 
            distance_to_travel,
            travelled_distance,
            schedule_id,
            reason_stop,
            reason_start,
            is_handfeed,
            fdc_reset,
            drive_reset,
            row_number() over (PARTITION BY trip_id ORDER BY trip_time desc) as row_number  
          
          from iot.aqua_bot where pond_id='${pondId}' AND frame_type='D' and  date(epoch_date ${tz})>='${startDate}' and  date(epoch_date ${tz})<='${endDate}' and trip_id != 0
         ) select    "tripId",distance_to_travel AS "distanceToTravel",travelled_distance AS "travelledDistance",reason_stop AS "reasonStop",reason_start AS "reasonStart", "weightToDisburse", "currentWeight","tripTime",schedule_id AS "scheduleId" ,epoch, epoch_date ${tz} AS "epochDate",is_handfeed AS "isHandfeed" ,fdc_reset AS "fdcReset",drive_reset AS "driveReset" from trips_with_duplicate_d where row_number=1
        ;
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getTotalFeedFromDB = async (tz = "", startDate, endDate, aquaBotLocationId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
        select 
            sum(current_weight) as "totalWeight"
        from iot.aqua_bot where aqua_bot_location_id='${aquaBotLocationId}'  and date(epoch_date ${tz})>='${startDate}' and  date(epoch_date ${tz})<='${endDate}'
        ;
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}
export const getTripsDetailsFromDB = async (tz, tripId, aquaBotLocationId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
        select device_id AS "deviceId", rssi, epoch, frame_type AS "frameType", aqua_bot_location_id AS "aquabotLocationId", pond_id AS "pondId", mode, trip_id AS "tripId", trip_status AS "tripStatus", trip_time AS "tripTime", reason_stop AS "reasonStop", lat, lng, weight_to_disburse AS "weightToDisburse", current_weight AS "currentWeight", b_volt AS "bVolt", b_curr AS "bCurr", b_soc AS "bSoc", feeder_status AS "feederStatus", e_test_state AS "etestState", e_cur AS "eCur", p_cur AS "pCur", t_cnt AS "tCnt", c_cnt AS "cCnt", faults AS "faults", current_post AS "currentPost", desired_sog AS "desiredSog", cog, sog, stuck_cnt AS "stuckCnt", is_reverse AS "isReverse", distance_step AS "distanceStep", distance_between_posts AS "distanceBetweenPosts", distance_frm_post AS "distanceFrmPost", drive_decision AS "driveDecision", bearing_btn_stations AS "bearingBtnStations", drive_motor_speed AS "driveMotorSpeed", drive_motor_direction AS "driveMotorDirection", travelled_distance AS "travelledDistance", distance_to_travel AS "distanceToTravel", epoch_date ${tz} AS "epochDate",spin_counter AS "spinCounter" from iot.aqua_bot where trip_status=3 and  trip_id=${tripId} and aqua_bot_location_id = '${aquaBotLocationId}';
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const upsertmealToDB = async (id, name, seconds) => {
    try {
        let sql = ``;
        if (id > 0) {
            sql = `UPDATE bo.aqua_bot_meal set name='${name}',seconds=${seconds},updated_at=current_timestamp where id=${id} returning id;`;
        }
        else {
            sql = `INSERT INTO bo.aqua_bot_meal(name,seconds) values('${name}',${seconds}) returning id;`;
        }

        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const deleteMealFromDB = async (id) => {
    try {
        let sql = `delete from bo.aqua_bot_meal where id=${id}`;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}
export const getmealsFromDB = async (tripId) => {
    try {
        let sql = `
        select id,name,seconds,created_at As "createdAt",updated_at AS "updatedAt" from bo.aqua_bot_meal
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}


export const upsertAquaBotDailyConfigToDB = async (id, mealId, date, weight, pondId, remarks) => {
    try {
        let sql = ``;
        if (id > 0) {
            sql = `UPDATE bo.aqua_bot_daily_config set meal_id=${mealId},date='${date}',weight=${weight},pond_id='${pondId}',remarks='${remarks}',updated_at=current_timestamp where id=${id} returning id;`;
        }
        else {
            sql = `INSERT INTO bo.aqua_bot_daily_config(meal_id,date,weight,pond_id,remarks) values(${mealId},'${date}',${weight},'${pondId}','${remarks}') returning id;`;
        }

        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getAquaBotDailyConfigFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
        select id,pond_id as "pondId",meal_id AS "mealId",cast(date as varchar) date,weight,created_at AS "createdAt",updated_at AS "updatedAt" from bo.aqua_bot_daily_config
        where pond_id='${pondId}' and date>='${startDate}' and date<='${endDate}'
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getAquaBotDailyConfigForPondFromDB = async (pondId, date) => {
    try {
        const sql = `
        select abdc.id as id, abdc.weight AS weight,abm.seconds AS start from bo.aqua_bot_daily_config abdc INNER JOIN bo.aqua_bot_meal abm on abm.id = abdc.meal_id where abdc.pond_id='${pondId}' and date='${date}' 
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getFeedDispensedByPondFromDB = async (pondId, date) => {
    try {
        const sql = `
            select aqua_bot_location_id,sum(weight_to_disburse) as weightToDisburse,sum(current_weight) as currentWeight from iot.aqua_bot where frame_type='D' and pond_id='${pondId}' and created_at::date='${date}'
            group by aqua_bot_location_id
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}



export const deleteAquaBotDailyConfigFromDB = async (id) => {
    try {
        let sql = `
        delete from bo.aqua_bot_daily_config where id=${id}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const getTripSummaryFromDB = async (tz = "", aquaBotLocationId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let sql = `
        select cast(date(epoch_date ${tz}) as varchar) AS date,count(distinct trip_id) AS "numberOfTrips",sum(current_weight) AS "feedDispensed",sum(weight_to_disburse) as "totalFeed",sum(travelled_distance) AS "travelledDistance",sum(distance_to_travel) AS "totalDistance"  from iot.aqua_bot
        where  date(epoch_date ${tz})>= '${startDate}' and date(epoch_date ${tz}) <= '${endDate}' and aqua_bot_location_id='${aquaBotLocationId}' and frame_type='D'
        group by date(epoch_date ${tz})
        ;
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getAquabotLatestReadingsFromDB = async () => {
    //  List of all aquabots latest reading
    try {
        let sql = `
        SELECT 
            device_id AS "deviceId", rssi, epoch, frame_type AS "frameType", aqua_bot_location_id AS "aquabotLocationId", pond_id AS "pondId", mode, trip_id AS "tripId", trip_status AS "tripStatus", trip_time AS "tripTime", reason_stop AS "reasonStop", lat, lng, weight_to_disburse AS "weightToDisburse", current_weight AS "currentWeight", b_volt AS "bVolt", b_curr AS "bCurr", b_soc AS "bSoc", feeder_status AS "feederStatus", e_test_state AS "etestState", e_cur AS "eCur", p_cur AS "pCur", t_cnt AS "tCnt", c_cnt AS "cCnt", faults AS "faults", current_post AS "currentPost", desired_sog AS "desiredSog", cog, sog, stuck_cnt AS "stuckCnt", is_reverse AS "isReverse", distance_step AS "distanceStep", distance_between_posts AS "distanceBetweenPosts", distance_frm_post AS "distanceFrmPost", drive_decision AS "driveDecision", bearing_btn_stations AS "bearingBtnStations", drive_motor_speed AS "driveMotorSpeed", drive_motor_direction AS "driveMotorDirection", travelled_distance AS "travelledDistance", distance_to_travel AS "distanceToTravel"
        FROM iot.aqua_bot_lr;
        `;

        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getAllAquaBotPondsInFarmFromDB = async (farmId) => {
    const session = driver.session();
    try {

        const query = `

        MATCH(f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond) where f.id = "${farmId}" return {pondId:p.id,pondName:p.name}
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getTripDetailsByDateFromDB = async (tz = "", pondIds, date) => {
    try {

        let sql = `
        SET time zone '${tz}';
        
        select  
        pond_id                           AS "pondId",
        aqua_bot_location_id              AS "aquaBotLocationId",
        count(distinct trip_id)::numeric           AS "numberOfTrips",
        sum(current_weight)::numeric               AS "feedDispensed",
        sum(weight_to_disburse)::numeric           as "totalFeed",
        sum(travelled_distance)::numeric           AS "travelledDistance",
        sum(distance_to_travel)::numeric           AS "totalDistance"
        from iot.aqua_bot
        where epoch_date >= '${date}'::date
        and epoch_date <= '${date}'::date + interval '1 day'
        and pond_id in (${pondIds.map(x => `'${x}'`).join(",")})
        and frame_type = 'D'
        group by pond_id, epoch_date::date, aqua_bot_location_id;


        with last_trip AS
                (select max(trip_id) AS trip_id
                from iot.aqua_bot
                where epoch_date >= '${date}'::date
                    and epoch_date <= '${date}'::date + interval '1 day'
                    and pond_id in (${pondIds.map(x => `'${x}'`).join(",")})
                    and frame_type = 'D'
                group by pond_id, epoch_date::date, aqua_bot_location_id)
        select ab.pond_id              AS "pondId",
            ab.aqua_bot_location_id AS "aquaBotLocationId",
            sum(current_weight)::numeric     AS "feedDispensed",
            sum(weight_to_disburse)::numeric as "totalFeed",
            sum(travelled_distance)::numeric AS "travelledDistance",
            sum(distance_to_travel)::numeric AS "totalDistance"
        from iot.aqua_bot ab
                INNER JOIN last_trip lt on lt.trip_id = ab.trip_id
        where epoch_date >= '${date}'::date
        and epoch_date <= '${date}'::date + interval '1 day'
        and frame_type = 'D'
        group by ab.pond_id, ab.epoch_date::date, ab.aqua_bot_location_id;
        
        `;
        const reslut = await pool.query(sql, []);
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

