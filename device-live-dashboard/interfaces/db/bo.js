import { StringifyNeo4jJson, generateNeo4jProps, getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { driver, createTracedSession } from './neo4j_context.js';
import { pool } from './db_context.js'
import { createDatabaseSpan, endSpan } from '../apm.js';

export const createNodeWithRelationInDB = async (parentnodetype, parentnodeId, nodeType, nodeid, nodeRelation, properties) => {
    const session = driver.session()
    try {
        let setProps = generateNeo4jProps(properties);
        let query = `
                MATCH(p:${parentnodetype}{id:"${parentnodeId}"}) 
                MERGE(c:${nodeType}{id:"${nodeid}"})
                ON CREATE SET ${setProps},c.createdAt=datetime()
                MERGE (p)-[rel:${nodeRelation}]->(c)
                RETURN c
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records.length > 0 ? reslut.records[0].get(0) : [];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const checkDeviceIdExists = async (deviceId, nodeType) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (n:${nodeType} { deviceId: $deviceId })
            RETURN n LIMIT 1
        `;

        const result = await session.run(query, { deviceId });
        return result.records.length > 0;

    } catch (err) {
        logger.error(err);
        throw err;
    } finally {
        await session.close();
    }
};


export const createNodeInDB = async (nodeId, nodeType, properties) => {
    const session = driver.session()
    try {
        let setProps = generateNeo4jProps(properties);
        let query = `
                MERGE(c:${nodeType}{id:"${nodeId}"})
                ON CREATE SET ${setProps},c.createdAt=datetime()
                RETURN c
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records.length > 0 ? reslut.records[0].get(0) : [];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const updateNodeToDB = async (childnodetype, childnodeid, properties) => {
    const session = driver.session()
    try {
        let setProps = generateNeo4jProps(properties);
        let query = `
                MATCH(c:${childnodetype}{id:"${childnodeid}"})
                SET ${setProps},c.updatedAt=datetime()
                RETURN c
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records.length > 0 ? reslut.records[0].get(0) : [];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

async function streamLargeResultSet(query) {
    return new Promise(async (resolve, reject) => {
        const session = driver.session();
        try {
            const result = session.run(query);
            let reponse = [];
            result.subscribe({
                onNext: record => {
                    // Handle each record as it arrives from Neo4j
                    reponse.push(record);
                    // Here you can stream it to your API response or process it immediately
                },
                onCompleted: async () => {
                    await session.close();
                    resolve(reponse);
                },
                onError: async (error) => {
                    console.error('Error streaming records:', error);
                    await session.close();
                    reject(error);
                }
            });
        } catch (error) {
            console.error('Unexpected error:', error);
            await session.close();
            reject(error);
        }
    }
    )
}



export const getNodeHierarchyFromDB = async (nodetype, nodeid, hierarchyDepth, include = []) => {
    const span = createDatabaseSpan('createNodeWithRelationInDB', 'neo4j');
    const session = createTracedSession();
    // const session = driver.session()

    try {
        let query = ''
        if (include.length > 0) {
            query = `
            MATCH path=(p:${nodetype}{${nodeid ? "id:" + "\"" + nodeid + "\"" : ""}})-[*0..${hierarchyDepth}]->(n:$any([${include.map(x => `'${x}'`).join(",")}])) 
            return  n,relationships(path) AS rel
        `;
        }
        else {
            query = `
            MATCH path=(p:${nodetype}{${nodeid ? "id:" + "\"" + nodeid + "\"" : ""}})-[*0..${hierarchyDepth}]->(n) 
            return  n,relationships(path) AS rel
        `;
        }
        // console.log(query);
        let startTime = Date.now();
        // let reslut = await session.run(query, {}).records;
        let reslut = await streamLargeResultSet(query);

        let endTime = Date.now();
        if (span) {
            span.setLabel('db_hierarchyDepth', hierarchyDepth);
            span.setLabel('db_records', reslut.length);
            span.setLabel('db_time', endTime - startTime);
        }
        return reslut;
        // return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        // await session.close();
        endSpan(span);
    }
}

// Flat hierarchy under a farm: each node once (with the ids of every relationship on any path
// from the farm to it) plus the de-duplicated relationship list, instead of one record per path.
export const getFarmFlatHierarchyFromDB = async (farmId, hierarchyDepth = 10) => {
    const span = createDatabaseSpan('getFarmFlatHierarchyFromDB', 'neo4j');
    const session = createTracedSession();
    try {
        const query = `
            MATCH path=(f:Farm {id: $farmId})-[*0..${parseInt(hierarchyDepth) || 10}]->(n)
            WITH n, relationships(path) AS rs
            UNWIND (CASE WHEN size(rs) = 0 THEN [null] ELSE rs END) AS r
            WITH n, collect(DISTINCT r) AS rels
            RETURN n, rels
        `;
        const result = await session.run(query, { farmId });

        const nodes = [];
        const relMap = new Map();
        let dbId = null;
        for (const record of result.records) {
            const n = record.get('n');
            const rels = record.get('rels');
            if (n.properties.id === farmId && n.labels.includes('Farm')) {
                // elementId is "<version>:<databaseId>:<identity>"
                dbId = (n.elementId || '').split(':')[1] || null;
            }
            nodes.push({ id: n.identity, labels: n.labels, props: n.properties, rels: rels.map(r => r.identity) });
            for (const r of rels) {
                if (relMap.has(r.identity)) continue;
                const rel = { id: r.identity, start: r.start, end: r.end, type: r.type };
                if (Object.keys(r.properties).length > 0) rel.props = r.properties;
                relMap.set(r.identity, rel);
            }
        }
        if (span) span.setLabel('db_records', nodes.length);
        return { dbId, nodes, rels: [...relMap.values()] };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
        endSpan(span);
    }
}

export const addRelationBetweenNodesToDB = async (fromNodeType, fromNodeId, toNodeType, toNodeId, relation) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(p:${fromNodeType}{id:"${fromNodeId}"})
            MATCH(c:${toNodeType}{id:"${toNodeId}"})
            MERGE (p)-[:${relation}]->(c)
            RETURN p,c
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const deleteRelationBetweenNodesToDB = async (fromNodeType, fromNodeId, toNodeType, toNodeId, relation) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(p:${fromNodeType}{id:"${fromNodeId}"})-[rel:${relation}]-(c:${toNodeType}{id:"${toNodeId}"})
            DELETE rel
            RETURN 1
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const deleteNodeAndHasChildrenFromDB = async (nodeType, nodeId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH (n:${nodeType} {id:"${nodeId}"})
            OPTIONAL MATCH path = (n)-[*1..]->(descendant)
            WHERE ALL(
                r IN relationships(path)
                WHERE type(r) = 'HAS'
                   OR type(r) ENDS WITH '_CONTAINS'
            )
            WITH n, collect(DISTINCT descendant) AS descendants, n.id AS deletedId
            FOREACH (d IN descendants | DETACH DELETE d)
            DETACH DELETE n
            RETURN deletedId, size(descendants) AS deletedChildrenCount
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getPondsUnderFarmDB = async (farmId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(f:Farm{id:"${farmId}"})-[*]->(p:Pond) return distinct {id:p.id}
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const upsertRoutineToDB = async (id, name, category, aeration, feeder) => {
    try {
        let sql = '';
        if (!id) {
            //Create new record
            sql = `
                insert into bo.routine(name, category, aeration, feeder, is_active)
                values('${name}','${category}','${JSON.stringify(aeration)}','${JSON.stringify(feeder)}',true)
                RETURNING id;
                `;
        }
        else {
            //update new record
            sql = `
                update bo.routine set name='${name}',category='${category}',aeration='${JSON.stringify(aeration)}',feeder='${JSON.stringify(feeder)}',updated_at=current_timestamp
                where id=${id};     
                `;
        }
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }

}

export const getRoutinesFromDB = async () => {
    try {
        let sql = '';

        //update new record
        sql = `
        select id,name,category,aeration,feeder,is_active as "isActive",created_at as "createdAt",updated_at as "updatedAt" from bo.routine where is_active=true;
                `;

        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }

}

export const upsertScheduleRoutineToDB = async (id, routineId, name, category, startDate, endDate) => {
    try {
        let sql = '';
        if (!id) {
            //Create new record
            sql = `
                insert into bo.schedule_routine(routine_id,name, category, start_date, end_data ,is_active)
                values(${routineId},'${name}','${category}','${startDate}','${endDate}',true)
                RETURNING id;
                `;
        }
        else {
            //update new record
            sql = `
                update bo.schedule_routine set routine_id=${routineId},name='${name}',category='${category}',start_date='${startDate}',end_data='${endDate}',updated_at=current_timestamp
                where id=${id}
                `;
        }
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const upsertScheduleRoutinePondToDB = async (scheduleRoutineId, pondId, name) => {
    try {
        let sql = `
                insert into bo.schedule_routine_pond(schedule_routine_id,pond_id,name)
                values(${scheduleRoutineId},'${pondId}','${name}')
                ON CONFLICT on constraint  schedule_routine_pond_schedule_routine_id_pond_id
                DO nothing  RETURNING id;
                `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const deletePondsFromScheduleRoutinePond = async (scheduleRoutineId, pondId) => {
    try {

        let sql = `
            DELETE from bo.schedule_routine_pond where  schedule_routine_id=${scheduleRoutineId} and pond_id='${pondId}';
                `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const getScheduleRoutinesFromDB = async () => {
    try {
        let sql = `
                select id,name,category,routine_id AS "routineId",start_date as "startDate",end_data as "endData",is_active as "isActive",created_at as "createdAt",updated_at as "updatedAt"  from bo.schedule_routine;
                `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getScheduleRoutinePondFromDB = async (scheduleRoutineId) => {
    try {
        let sql = `
        select id,schedule_routine_id as "scheduleRoutineId",pond_id as "pondId",name,created_at AS "createdAt" FROM bo.schedule_routine_pond where schedule_routine_id=${scheduleRoutineId};
                `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const deleteRoutineFromDB = async (routineId) => {
    try {
        let sql = `
        UPDATE bo.routine set is_active=false where id=${routineId}
                `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const upsertPondDailyConfigToDB = async (id, pondId, date, dayFeedWeight, eachSpinFeed, feedType, deviation) => {
    try {
        let sql = ''
        if (!id) {
            sql = `
                insert into bo.pond_daily_config(pond_id, date, day_feed_weight, each_spin_feed, feed_type,deviation)
                values('${pondId}','${date}',${dayFeedWeight},${eachSpinFeed},'${feedType}','${JSON.stringify(deviation)}')
                ON CONFLICT on constraint  pond_daily_config_pond_id_date
                DO update set day_feed_weight = EXCLUDED.day_feed_weight, each_spin_feed=EXCLUDED.each_spin_feed,feed_type=EXCLUDED.feed_type
                RETURNING id;
        `;
        }
        else {
            sql = `
            UPDATE bo.pond_daily_config set pond_id='${pondId}',date='${date}',day_feed_weight=${dayFeedWeight},each_spin_feed=${eachSpinFeed},feed_type='${feedType}',deviation='${JSON.stringify(deviation)}',updated_at=current_timestamp;
            `
        }
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getDeviceIdUnderNodeHierarchyFromDB = async (nodeType, nodeIds) => {
    const session = driver.session()
    try {
        let query = '';
        if (nodeType === 'AeratorLocation') {
            query = `
                    MATCH (al:AeratorLocation)<-[:OPERATES]-(s:StarterLocation)-[rel:HAS]->(str:Starter)
                    where al.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
                    WITH distinct str.deviceId as deviceId, COLLECT(al.port) as port
                    RETURN  deviceId  AS deviceId
                    `;
        }
        else if (nodeType === 'Feeder') {
            query = `
            MATCH (f:Feeder)
            where f.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
            RETURN f.deviceId AS deviceId
                    `;
        }
        else {
            query = `
            MATCH(p:${nodeType})-[*]->(:AeratorLocation)<-[:OPERATES]-(:StarterLocation)-[:HAS]->(s:Starter)
            where p.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
            RETURN distinct  s.deviceId as deviceId
            UNION ALL
            MATCH (p:${nodeType})-[*]->(f:Feeder)
            where p.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
            RETURN distinct f.deviceId AS deviceId
            UNION ALL
            MATCH (p:${nodeType})-[*]->(ab:AquaBot)
            where p.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
            RETURN distinct ab.deviceId AS deviceId
            UNION ALL
            MATCH (p:${nodeType})-[*]->(do:DO)
            where p.id in [${nodeIds.map(x => `\"${x}\"`).join(',')}]
            RETURN distinct do.deviceId AS deviceId
                    `;
        }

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

export const getPondsRoutinesAndConfig = async (pondIds, startDate, endDate) => {
    try {
        let poindStr = pondIds.map(x => `'${x}'`).join(',');

        let sql = `
            ------------------routines query -----------------------------------------------
            with filtered_routines as (
                select id,name,category,routine_id,start_date,end_data from bo.schedule_routine where (start_date <= '${endDate}' or end_data<='${endDate}') and end_data>'${startDate}'
                ),
                     filterd_data as (
                                  select r.id as "routineId", r.name as "routineName",r.category as "routineCategory",
                    fr.id as "scheduleRoutineId",fr.name as "scheduleRoutineName",fr.category as "scheduleRoutineCategory",fr.start_date AS "scheduleRoutineStartDate",fr.end_data as "scheduleRoutineEndDate",
                    srp.id as "scheduleRoutineId",srp.pond_id AS "pondId"
                    from filtered_routines fr
                    INNER JOIN bo.routine r on fr.routine_id=r.id
                    INNER JOIN bo.schedule_routine_pond srp on fr.id=srp.schedule_routine_id
                ) select *from filterd_data where "pondId" in (${poindStr});
            ------------------Daily config query -----------------------------------------------
            select pond_id as "pondId",date,day_feed_weight as "dayFeedWeight",each_spin_feed as "eachSpinFeed",coalesce(aeration_percentage,0) as "aerationPercentage",coalesce(feed_dispensed,0) as "feedDispensed",coalesce(min_do,0) as minDo,created_at as "createdAt",deviation  
            from bo.pond_daily_config where date>='${startDate}' and date<='${endDate}' and pond_id in (${poindStr})

        `;
        let reslut = await pool.query(sql, [])
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateDeviationInPondDailyConfigToDB = async (pondId, date, deviation) => {
    try {
        let sql = `
        update bo.pond_daily_config set deviation='${JSON.stringify(deviation)}' where pond_id='${pondId}' and date='${date}'
        RETURNING id;
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const updateEachSpinFeedInPondDailyConfigToDB = async (pondId, date, eachSpinFeed) => {
    try {
        let sql = `
        update bo.pond_daily_config set each_spin_feed=${eachSpinFeed} where pond_id='${pondId}' and date='${date}'
        RETURNING id;
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const updateDayFeedWeightInPondDailyConfigToDB = async (pondId, date, dayFeedWeight) => {
    try {
        let sql = `
        update bo.pond_daily_config set day_feed_weight=${dayFeedWeight} where pond_id='${pondId}' and date='${date}'
        RETURNING id;
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const deletePondDailyConfigToDB = async (id) => {
    try {
        let sql = `
        delete from bo.pond_daily_config where id=${id}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const logUserActivityToDB = async (userId, screenId, type, screenIdType) => {
    try {
        let sql = `
        insert into bo.user_activity(user_id, screen_id, type,screen_id_type) values('${userId}', '${screenId}', '${type}','${screenIdType}')
        RETURNING id;
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getUserActivityFromDB = async (userId, startDate, endDate) => {
    try {
        let sql = `
        select id,user_id AS "userId",screen_id AS "screenId",screen_id_type AS "screenIdType",type, create_at AS "createAt" from bo.user_activity where user_id='${userId}' and create_at>='${startDate}' and create_at<='${endDate}'
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const insertFaultsToDB = async (faults) => {
    try {
        let sql = `
        insert into bo.alarm(device_type,device_id,location_id, pond_id, type, epoch, epoch_date)
        VALUES`+ faults.map(x => {
            return `('${x.deviceType || ''}','${x.deviceId || ''}','${x.locationId || ''}','${x.pondId || ''}','${x.type}',${x.epoch},'${x.epochDate}')`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
    }
}

export const getAlarmsFromDB = async (deviceType, isOpen, startDate, endDate) => {
    try {
        const deviceFilter = deviceType ? `device_type='${deviceType}' and ` : ""
        let sql = `
        select id,device_type AS "deviceType", device_id AS "deviceId", location_id AS "locationId", pond_id AS "pondId", type, epoch, epoch_date AS "epochDate",category,remarks,sub_category AS "subCategory",acknowledge_by AS "acknowledgeBy",priority,created_at AS "createdAt", updated_at AS "updatedAt",is_open AS "isOpen" from bo.alarm
         where ${deviceFilter} is_open=${isOpen} and created_at::date>='${startDate}'::date and created_at::date<='${endDate}'::date
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateAlarmStatusToDB = async (id, isOpen, category, remarks, subCategory, acknowledgeBy, priority) => {
    try {
        let sql = `
        update bo.alarm set category='${category}',remarks='${remarks}',is_open=${isOpen},updated_at=current_timestamp,sub_category='${subCategory}',acknowledge_by='${acknowledgeBy}',priority='${priority}' where id=${id}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// let query = `
//             MATCH path=(p:${nodetype}{${nodeid ? "id:" + "\"" + nodeid + "\"" : ""}})-[*0..${hierarchyDepth}]->(n) 
//             return  n,relationships(path) AS rel
//         `;
export const getLeafNodesFromDB = async (parentNodeType, parentNodeFilters, childNodeType, childNodeFilters) => {
    const session = driver.session()
    try {
        let pnodeFilter = StringifyNeo4jJson(parentNodeFilters);
        let childNodeFilter = StringifyNeo4jJson(childNodeFilters);

        let query = `
        MATCH path=(p:${parentNodeType}${pnodeFilter})-[*]->(c:${childNodeType}${childNodeFilter})  return c
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const createChecktryImageToDB = async (pondId, feederId, checkTryId, checkTryName, imageUrl, farmId, sectorId, feedRate, epochDate, epoch) => {
    try {
        let sql = `
        insert into bo.check_try_images(pond_id,feeder_id,check_try_id,check_try_name,image_url,farm_id,sector_id,feed_rate,epoch_date,epoch)
        values('${pondId}', '${feederId}','${checkTryId}','${checkTryName}','${imageUrl}','${farmId}','${sectorId}',${feedRate},'${epochDate}',${epoch})
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const getChecktryImagesFomDB = async (tz, startDate, endDate, pondId, feederId, farmId, sectorId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let predicate = ` date(created_at ${tz})>='${startDate}' and  date(created_at ${tz})<='${endDate}'`;
        if (pondId) {
            predicate += ` and pond_id='${pondId}' `
        }
        if (feederId) {
            predicate += ` and feeder_id='${feederId}' `
        }
        if (farmId) {
            predicate += ` and farm_id='${farmId}' `
        }
        if (sectorId) {
            predicate += ` and sector_id='${sectorId}' `
        }
        let sql = `
        select id,pond_id AS "pondId",feeder_id AS "feederId",check_try_id AS "checkTryId",check_try_name AS "checkTryName",image_url AS "imageUrl",farm_id AS "farmId",sector_id AS "sectorId",feed_rate AS "feedRate",created_at AS "createdAt",epoch_date AS "epochDate",epoch,feed_detected AS "feedDetected" 
        from bo.check_try_images where ${predicate}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

/**
 * Like getChecktryImagesFomDB but every filter accepts a list, so a report can
 * cover several ponds/sectors/feeders at once. Each filter is optional; pass an
 * empty array (or nothing) to leave it unfiltered.
 */
export const getChecktryImagesForFiltersFromDB = async (tz, startDate, endDate, { pondIds = [], feederIds = [], farmIds = [], sectorIds = [] } = {}) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);

        const inClause = (column, values) => {
            const list = [...new Set((values || []).map(v => String(v).trim()).filter(Boolean))];
            if (list.length === 0) return '';
            const quoted = list.map(v => `'${v.replace(/'/g, "''")}'`).join(',');
            return ` and ${column} in (${quoted}) `;
        };

        let predicate = ` date(created_at ${tz})>='${startDate}' and  date(created_at ${tz})<='${endDate}'`;
        predicate += inClause('pond_id', pondIds);
        predicate += inClause('feeder_id', feederIds);
        predicate += inClause('farm_id', farmIds);
        predicate += inClause('sector_id', sectorIds);

        let sql = `
        select id,pond_id AS "pondId",feeder_id AS "feederId",check_try_id AS "checkTryId",check_try_name AS "checkTryName",image_url AS "imageUrl",farm_id AS "farmId",sector_id AS "sectorId",feed_rate AS "feedRate",created_at AS "createdAt",epoch_date AS "epochDate",epoch,feed_detected AS "feedDetected"
        from bo.check_try_images where ${predicate}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

/**
 * Pond/sector names for a set of pond ids, from the `pond` table (synced from
 * Neo4j by syncPonds()). Unlike the Neo4j active-crop lookup this needs no farm
 * or timezone scope and includes harvested ponds, so it resolves names for any
 * filter combination.
 */
export const getPondNamesByIdsFromDB = async (pondIds) => {
    try {
        const ids = [...new Set((pondIds || []).filter(Boolean).map(String))];
        if (ids.length === 0) return [];
        const inList = ids.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
        const sql = `
        select pond_id AS "pondId", pond_name AS "pondName", sector_id AS "sectorId",
               sector_name AS "sectorName", farm_id AS "farmId", farm_name AS "farmName"
        from pond where pond_id in (${inList})
        `;
        const reslut = await pool.query(sql, []);
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getChecktryImagesCountFromDB = async (tz, startDate, endDate, farmId) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let predicate = ` date(created_at ${tz})>='${startDate}' and  date(created_at ${tz})<='${endDate}' AND farm_id='${farmId}'`;

        let sql = `
        select count(*) as count 
        from bo.check_try_images where ${predicate}
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getLatestChecktryImagesFomDB = async (farmId) => {
    try {
        const sql = `
            with check_tray_latest_ranka as (select id,check_try_id,
                                        check_try_name,
                                        feeder_id,
                                        image_url,
                                        pond_id,
                                        epoch,
                                        epoch_date,
                                        feed_detected,
                                        rank() OVER (PARTITION BY check_try_id ORDER BY epoch_date DESC) rnk
                                 from bo.check_try_images
                                 where farm_id='${farmId}' AND epoch_date > now() - interval '1 day')
            select id,check_try_id AS "checkTryId", pond_id as "pondId",check_try_name AS "checkTryName", feeder_id AS "feederId", image_url AS "imageUrl", epoch, epoch_date AS "epochDate",feed_detected AS "feedDetected"
            from check_tray_latest_ranka
            where rnk = 1;
        `;
        const { rows } = await pool.query(sql, []);
        return rows
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateChecktrayImageFeedDetectionToDB = async (id, feedDetection) => {
    try {
        const sql = `
            update bo.check_try_images set feed_detected='${JSON.stringify(feedDetection)}' where id=${id}
        `;
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const getChecktryImageByIdFomDB = async (id) => {
    try {
        const sql = `
            select * from bo.check_try_images where id=${id}
        `;
        const { rows } = await pool.query(sql, []);
        return rows
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getChecktryImageForAIProcessFomDB = async () => {
    try {
        const sql = `
            select id,image_url,check_try_name from bo.check_try_images where epoch_date > now() - interval '1 day' and feed_detected is null and image_url != ''
        `;
        const { rows } = await pool.query(sql, []);
        return rows
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateChecktryImageAIPredictionResultToDB = async (id, result) => {
    try {
        const sql = `
            update bo.check_try_images set feed_detected='${JSON.stringify(result)}' where id=${id}
        `;
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

 const normalizeSupportTicketInfoList = (info) => {
     if (info === null || typeof info === 'undefined') return [];
     if (Array.isArray(info)) return info;
     return [info];
 };

 export const createSupportTicketToDB = async ({
     userid,
     farm_id,
     farm_name,
     group_name,
     message,
     raised_on,
     raised_by,
     assigned_to,
     assignee,
     status,
     resolved_by,
     resolved_on,
     remarks,
     info,
     pond_id,
     pond_name,
     device_id,
     device_name,
     devicetype,
     chat_id,
     message_id,
     parent_message_id,
     category
 }) => {
     const infoList = normalizeSupportTicketInfoList(info);
     
     // If assignee is not provided but assigned_to is an array with items, take the first one
     let assigneeValue = assignee;
     if (!assigneeValue && assigned_to && Array.isArray(assigned_to) && assigned_to.length > 0) {
         assigneeValue = assigned_to[0];
     }
     
     try {
         const sql = `
            INSERT INTO bo.supporttickets (
                userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                chat_id, message_id, parent_message_id, category
            ) VALUES (
                $1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, $9::jsonb, $10,
                $11, $12, $13, $14::jsonb, $15, $16, $17, $18, $19,
                $20, $21, $22, $23
            )
            RETURNING id, userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                      resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                      chat_id, message_id, parent_message_id, category, created_at, updated_at;
        `;
         const params = [
            userid ?? null,
            farm_id ?? null,
            farm_name ?? null,
            group_name ?? null,
            message ? JSON.stringify(message) : null,
            raised_on ?? null,
            raised_by ?? null,
            assigned_to ? JSON.stringify(assigned_to) : null,
            assigneeValue ? JSON.stringify(assigneeValue) : null,
            status ?? null,
            resolved_by ?? null,
            resolved_on ?? null,
            remarks ?? null,
            JSON.stringify(infoList),
            pond_id ?? null,
            pond_name ?? null,
            device_id ?? null,
            device_name ?? null,
            devicetype ?? null,
            chat_id ?? null,
            message_id ?? null,
            parent_message_id ?? null,
            category ?? null
        ];
         const result = await pool.query(sql, params);
         return result.rows[0];
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

 export const getSupportTicketsFromDB = async (userid = null) => {
     try {
         let sql = `
             SELECT id, userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                    resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                    chat_id, message_id, parent_message_id, category, created_at, updated_at
             FROM bo.supporttickets
         `;
         const params = [];
         if (userid) {
             sql += ` WHERE userid = $1`;
             params.push(userid);
         }
         sql += ` ORDER BY created_at ASC;`;
         const result = await pool.query(sql, params);
         
         // Build threaded structure
         const allTickets = result.rows;
         const ticketMap = new Map();
         const parentTickets = [];
         
         // First pass: create map of all tickets by message_id
         allTickets.forEach(ticket => {
             if (ticket.message_id) {
                 ticketMap.set(ticket.message_id, { ticket, replies: [] });
             }
         });
         
         // Second pass: build hierarchy (avoid circular references)
         allTickets.forEach(ticket => {
             // Skip if parent_message_id equals own message_id (self-reference)
             if (ticket.parent_message_id && ticket.parent_message_id === ticket.message_id) {
                 return;
             }
             
             if (ticket.parent_message_id && ticketMap.has(ticket.parent_message_id)) {
                 // This is a child - add to parent's replies
                 const parentEntry = ticketMap.get(ticket.parent_message_id);
                 if (ticket.message_id && ticketMap.has(ticket.message_id)) {
                     // Child has its own message_id, it might have replies too
                     const childEntry = ticketMap.get(ticket.message_id);
                     parentEntry.replies.push(childEntry);
                 } else {
                     // Child doesn't have message_id or not in map
                     parentEntry.replies.push({ ticket, replies: [] });
                 }
             } else if (!ticket.parent_message_id) {
                 // This is a root parent (no parent_message_id)
                 if (ticket.message_id && ticketMap.has(ticket.message_id)) {
                     parentTickets.push(ticketMap.get(ticket.message_id));
                 } else {
                     parentTickets.push({ ticket, replies: [] });
                 }
             }
         });
         
         // Recursive function to format replies with cycle detection
         const formatReplies = (entries, visited = new Set()) => {
             return entries.map(entry => {
                 // Prevent circular references
                 if (visited.has(entry.ticket.message_id)) {
                     return {
                         ...entry.ticket,
                         replies: []
                     };
                 }
                 
                 const newVisited = new Set(visited);
                 if (entry.ticket.message_id) {
                     newVisited.add(entry.ticket.message_id);
                 }
                 
                 return {
                     ...entry.ticket,
                     replies: formatReplies(entry.replies, newVisited)
                 };
             });
         };
         
         // Format parent tickets with full data and formatted replies
         const formattedParents = parentTickets.map(entry => ({
             ...entry.ticket,
             replies: formatReplies(entry.replies, new Set([entry.ticket.message_id]))
         }));
         
         // Sort parent tickets by created_at DESC
         formattedParents.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
         
         return formattedParents;
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

 export const getSupportTicketByIdFromDB = async (id) => {
     try {
         const sql = `
             SELECT id, userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                    resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                    chat_id, message_id, parent_message_id, category, created_at, updated_at
             FROM bo.supporttickets
             WHERE id = $1;
         `;
         const result = await pool.query(sql, [id]);
         return result.rows[0] ?? null;
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

 export const updateSupportTicketToDB = async (id, updates = {}) => {
     try {
         const setClauses = [];
         const params = [id];
         let idx = 2;

         const add = (col, val) => {
             setClauses.push(`${col} = $${idx}`);
             params.push(val);
             idx += 1;
         };

         if ('userid' in updates && updates.userid !== undefined) add('userid', updates.userid);
         if ('farm_id' in updates && updates.farm_id !== undefined) add('farm_id', updates.farm_id);
         if ('farm_name' in updates && updates.farm_name !== undefined) add('farm_name', updates.farm_name);
         if ('group_name' in updates && updates.group_name !== undefined) add('group_name', updates.group_name);
         if ('message' in updates && updates.message !== undefined) {
            setClauses.push(`message = $${idx}::jsonb`);
            params.push(JSON.stringify(updates.message));
            idx += 1;
        }
         if ('raised_on' in updates && updates.raised_on !== undefined) add('raised_on', updates.raised_on);
         if ('raised_by' in updates && updates.raised_by !== undefined) add('raised_by', updates.raised_by);
         if ('assigned_to' in updates && updates.assigned_to !== undefined) {
            setClauses.push(`assigned_to = $${idx}::jsonb`);
            params.push(JSON.stringify(updates.assigned_to));
            idx += 1;
        }
         if ('assignee' in updates && updates.assignee !== undefined) {
            setClauses.push(`assignee = $${idx}::jsonb`);
            params.push(JSON.stringify(updates.assignee));
            idx += 1;
        }
         if ('status' in updates && updates.status !== undefined) add('status', updates.status);
         if ('resolved_by' in updates && updates.resolved_by !== undefined) add('resolved_by', updates.resolved_by);
         if ('resolved_on' in updates && updates.resolved_on !== undefined) add('resolved_on', updates.resolved_on);
         if ('remarks' in updates && updates.remarks !== undefined) add('remarks', updates.remarks);
         if ('pond_id' in updates && updates.pond_id !== undefined) add('pond_id', updates.pond_id);
         if ('pond_name' in updates && updates.pond_name !== undefined) add('pond_name', updates.pond_name);
         if ('device_id' in updates && updates.device_id !== undefined) add('device_id', updates.device_id);
         if ('device_name' in updates && updates.device_name !== undefined) add('device_name', updates.device_name);
         if ('devicetype' in updates && updates.devicetype !== undefined) add('devicetype', updates.devicetype);
         if ('chat_id' in updates && updates.chat_id !== undefined) add('chat_id', updates.chat_id);
         if ('message_id' in updates && updates.message_id !== undefined) add('message_id', updates.message_id);
         if ('parent_message_id' in updates && updates.parent_message_id !== undefined) add('parent_message_id', updates.parent_message_id);
         if ('category' in updates && updates.category !== undefined) add('category', updates.category);

         if ('info' in updates && updates.info !== undefined) {
             const infoList = normalizeSupportTicketInfoList(updates.info);
             setClauses.push(`info = COALESCE(info, '[]'::jsonb) || $${idx}::jsonb`);
             params.push(JSON.stringify(infoList));
             idx += 1;
         }

         if (setClauses.length === 0) {
             return await getSupportTicketByIdFromDB(id);
         }

         const sql = `
             UPDATE bo.supporttickets
             SET ${setClauses.join(', ')}, updated_at = now()
             WHERE id = $1
             RETURNING id, userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                       resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                       chat_id, message_id, parent_message_id, category, created_at, updated_at;
         `;
         const result = await pool.query(sql, params);
         return result.rows[0] ?? null;
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

 export const deleteSupportTicketFromDB = async (id) => {
     try {
         const sql = `
            DELETE FROM bo.supporttickets
            WHERE id = $1
            RETURNING id, userid, farm_id, farm_name, group_name, message, raised_on, raised_by, assigned_to, assignee, status,
                      resolved_by, resolved_on, remarks, info, pond_id, pond_name, device_id, device_name, devicetype,
                      chat_id, message_id, parent_message_id, category, created_at, updated_at;
        `;
         const result = await pool.query(sql, [id]);
         return result.rows[0] ?? null;
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

 export const updateSupportTicketStatusByParentMessageIdToDB = async (parentMessageId, status) => {
     try {
         const sql = `
             UPDATE bo.supporttickets
             SET status = $1, updated_at = now()
             WHERE message_id = $2 AND parent_message_id IS NULL
             RETURNING *;
         `;
         const result = await pool.query(sql, [status, parentMessageId]);
         return result.rows[0] ?? null;
     } catch (error) {
         logger.error(error.message);
         throw error;
     }
 };

export const updateChecktryFeedDetectionToChecktrayObservationToDB = async (imageUrl, name, feedDetection, shrimpCount = null) => {
    try {

        let sql = '';
        let observationId;
        let ct1Observation, ct2Observation;
        sql = `
        select id, ai_observation from bo.checktray_observation where (ct1_url=$1 OR ct2_url=$1) and created_at > current_date - interval '1 day' order by created_at desc limit 1;
        `;
        let result = await pool.query(sql, [imageUrl]);
        if (result.rows.length > 0) {
            observationId = result.rows[0].id;
            [ct1Observation = ' ', ct2Observation = ' '] = result.rows[0].ai_observation.split(',');
            if (ct1Observation === '') ct1Observation = ' ';
            if (ct2Observation === '') ct2Observation = ' ';
        }
        const count = Number.isFinite(Number(shrimpCount)) && shrimpCount !== null ? Number(shrimpCount) : null;
        if (name === 'CT1') {
            sql = `
            update bo.checktray_observation
            set ai_observation= $1 || ',' || $2,
                ct1_shrimp_count = coalesce($4, ct1_shrimp_count)
            where id = $3;
        `;
            await pool.query(sql, [feedDetection, ct2Observation, observationId, count]);
        }
        else if (name === 'CT2') {
            sql = `
            update bo.checktray_observation
            set ai_observation= $1 || ',' || $2,
                ct2_shrimp_count = coalesce($4, ct2_shrimp_count)
            where id = $3;
        `;
            await pool.query(sql, [ct1Observation, feedDetection, observationId, count]);
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteChecktryImageByIdToDB = async (id) => {
    try {
        const sql = `
            delete from bo.check_try_images where id=${id}
        `;
        const { rows } = await pool.query(sql, []);
        return rows
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getNodeLabelFromDB = async (id) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (n {id: $id})
            RETURN labels(n) AS labels
        `;

        const result = await session.run(query, { id });
        if (result.records.length === 0) {
            return null; // Node not found
        }

        const labels = result.records[0].get("labels");
        return labels[0]; // Return the first label (assuming a single label per node)
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const createAndLinkNodeFromDB = async (existingNodeId, label, properties, relationshipType) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (existingNode {id: $existingNodeId})
            CREATE (newNode:${label} $properties)
            CREATE (existingNode)-[:${relationshipType}]->(newNode)
            RETURN newNode, existingNode
        `;

        const result = await session.run(query, {
            existingNodeId,
            properties
        });

        return result.records.map(record => ({
            existingNode: record.get('existingNode'),
            newNode: record.get('newNode')
        }));
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getDisplayDeviceInfoFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (d:DisplayDevice {deviceId: $deviceId})
            <-[:USER_HAS]-(u:User)
            <-[:ASSIGNED_TO]-(r)
            OPTIONAL MATCH (r)-[:ACCESS_TO]->(f:Farm)
            WITH d, u, r, collect({farmId: f.id, name: f.name}) AS farms
            RETURN {
              displayDeviceId: d.deviceId,
              deviceType: d.deviceType,
              deviceId: d.deviceId,
              role: r.name,
              user: properties(u),
              farms: farms
            } as result;
        `;

        const result = await session.run(query, { deviceId });
        return result.records.length > 0 ? result.records[0].get('result') : null;
    } catch (error) {
        logger.error('Error getting display device info:', error.message);
        throw error;
    } finally {
        await session.close();
    }
};




export const getRolesWithUsersFromDB = async () => {
    const session = driver.session();
    try {
        const query = `
            MATCH (r)-[:ASSIGNED_TO]->(u:User)
            WHERE r:Director OR r:GeneralManager OR r:Manager OR r:AssitentManager OR r:Supervisor OR r:Operator OR r:Tester
            OPTIONAL MATCH (r)-[:ACCESS_TO]->(f:Farm)
            WITH r, u, collect(DISTINCT {farmId: f.id, farmName: f.name}) AS farms
            WITH labels(r)[0] AS roleType, r.name AS roleName, r.id AS roleId, 
                 collect({
                     userId: u.id,
                     userName: u.name,
                     email: u.email,
                     phone: u.phone,
                     farms: farms
                 }) AS users
            RETURN {
                roleType: roleType,
                roleName: roleName,
                roleId: roleId,
                users: users
            } AS role
            ORDER BY roleType
        `;

        const result = await session.run(query, {});
        return result.records.map(record => record.get('role'));
    } catch (error) {
        logger.error('Error getting roles with users:', error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getUserDetailsByDeviceId = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (d:DisplayDevice {deviceId: $deviceId})
            <-[:USER_HAS]-(u:User)
            <-[:ASSIGNED_TO]-(r)
            RETURN {
                displayDeviceId: d.deviceId,
                deviceType: d.deviceType,
                role: r.name,
                userId: u.id,
                userName: u.name
            } as result 
        `;
        const result = await session.run(query, { deviceId });
        if (result.records.length === 0) {
            return null;
        }
        return result.records[0].get('result');
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const createUserActivityLogToDB = async (displayDeviceId, deviceType, role, userId, userName, appVersion, endPoint, logType, logData, feature, farmId) => {
    try {
        const query = `
            INSERT INTO bo.user_log_activity 
            (display_device_id, device_type, role, user_id, user_name, app_version, end_point, log_type, log_data, feature, farm_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING *
        `;
        const values = [displayDeviceId, deviceType, role, userId, userName, appVersion, endPoint, logType, logData, feature, farmId];
        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating user activity log:', error.message);
        throw error;
    }
};

export const getUserActivityLogsFromDB = async (tz, startDate, endDate, userId, endPoint, feature, farmId) => {
    try {
        tz = tz || "Asia/Kolkata";
        const sqlTz = getSqlTimeZoneFromTimezone(tz);
        let predicates = [];
        let params = [];
        let paramIndex = 1;

        if (startDate) {
            predicates.push(`created_at >= $${paramIndex}::timestamp ${sqlTz}`);
            params.push(startDate);
            paramIndex++;
        }
        if (endDate) {
            // Set endDate to end of day (23:59:59.999) to include the entire day
            // Append time directly to avoid timezone conversion issues
            const endOfDayString = `${endDate}T23:59:59.999Z`;
            predicates.push(`created_at <= $${paramIndex}::timestamp ${sqlTz}`);
            params.push(endOfDayString);
            paramIndex++;
        }
        if (userId) {
            predicates.push(`user_id = $${paramIndex}`);
            params.push(userId);
            paramIndex++;
        }
        if (endPoint) {
            predicates.push(`end_point = $${paramIndex}`);
            params.push(endPoint);
            paramIndex++;
        }
        if (feature) {
            predicates.push(`feature = $${paramIndex}`);
            params.push(feature);
            paramIndex++;
        }
        if (farmId) {
            predicates.push(`farm_id = $${paramIndex}`);
            params.push(farmId);
            paramIndex++;
        }

        const whereClause = predicates.length > 0 ? `WHERE ${predicates.join(' AND ')}` : '';

        const dataQuery = `
            SELECT 
                id,
                display_device_id AS "displayDeviceId",
                device_type AS "deviceType",
                role,
                user_id AS "userId",
                user_name AS "userName",
                app_version AS "appVersion",
                end_point AS "endPoint",
                log_type AS "logType",
                log_data AS "logData",
                feature,
                farm_id AS "farmId",
                created_at AS "createdAt"
            FROM bo.user_log_activity
            ${whereClause}
            ORDER BY created_at DESC
        `;

        const dataResult = await pool.query(dataQuery, params);
        return dataResult.rows;
    } catch (error) {
        logger.error('Error getting user activity logs:', error.message);
        throw error;
    }
};



export const createSupportMessageInfoToDB = async ({ parent_message_id, message_id, chat_id, phone_number }) => {
    try {
        const sql = `
            INSERT INTO bo.support_message_info (parent_message_id, message_id, chat_id, phone_number)
            VALUES ($1, $2, $3, $4)
            RETURNING id, parent_message_id, message_id, chat_id, phone_number, created_at;
        `;
        const params = [parent_message_id, message_id, chat_id, phone_number];
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getSupportMessageInfoByMessageIdFromDB = async (message_id) => {
    try {
        const sql = `
            SELECT id, parent_message_id, message_id, chat_id, phone_number, created_at
            FROM bo.support_message_info
            WHERE message_id = $1;
        `;
        const result = await pool.query(sql, [message_id]);
        return result.rows[0] ?? null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const saveSupportTicketInfoToDB = async ({ message_id, parent_message_id, receiver_chat_id, parent_chat_id, reply_sent }) => {
    try {
        const sql = `
            INSERT INTO bo.supportticket_relations (
                message_id, 
                parent_message_id, 
                receiver_chat_id, 
                parent_chat_id, 
                reply_sent
            ) VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (message_id) 
            DO UPDATE SET 
                parent_message_id = EXCLUDED.parent_message_id,
                receiver_chat_id = EXCLUDED.receiver_chat_id,
                parent_chat_id = EXCLUDED.parent_chat_id,
                reply_sent = EXCLUDED.reply_sent
            RETURNING *;
        `;
        const values = [
            message_id,
            parent_message_id || null,
            receiver_chat_id || null,
            parent_chat_id || null,
            reply_sent || false
        ];

        const result = await pool.query(sql, values);
        return result.rows[0];
    } catch (error) {
        logger.error('Error saving support ticket info: ' + error.message);
        throw error;
    }
};

export const getSupportTicketInfoByMessageIdFromDB = async (message_id) => {
    try {
        const sql = `
            SELECT 
                message_id,
                parent_message_id,
                receiver_chat_id,
                parent_chat_id,
                reply_sent
            FROM bo.supportticket_relations
            WHERE message_id = $1;
        `;
        const result = await pool.query(sql, [message_id]);
        return result.rows[0] ?? null;
    } catch (error) {
        logger.error('Error getting support ticket info: ' + error.message);
        throw error;
    }
};



export const deleteUserAndDisplayDevicesFromDB = async (userId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (u:User {id: $userId})
            OPTIONAL MATCH (u)-[:USER_HAS]->(d:DisplayDevice)
            DETACH DELETE d
            WITH u
            DETACH DELETE u
            RETURN count(u) AS deletedUsers
        `;
        const result = await session.run(query, { userId });
        return result.records.length > 0 ? result.records[0].get('deletedUsers').toNumber() : 0;
    } catch (error) {
        logger.error('Error deleting user and display devices:', error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getTruckFeedReportDataFromDB = async (farmId, date) => {
   const session = driver.session();
    try {
        const query = `
        WITH $sectorIds AS sectorIds
        MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
        WHERE f.id = "${farmId}"
          AND (size(sectorIds) = 0 OR s.id IN sectorIds)
        WITH s, p
        ORDER BY s.name
        WITH s, collect([p.id, p.name]) AS sortedPondPairs
        WITH {sectorId: s.id, name: s.name, ponds: apoc.map.fromPairs(sortedPondPairs)} AS sectorMap
        WITH collect(sectorMap) AS sectorList
        WITH apoc.coll.sortMaps(sectorList, 'name') AS sortedSectors
        RETURN apoc.map.fromPairs(
          [pair IN sortedSectors | [pair.sectorId, {name: pair.name, ponds: pair.ponds}]]
        ) AS sectors;
        `;
        let reslut = await session.run(query, { sectorIds });
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}
