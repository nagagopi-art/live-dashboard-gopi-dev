import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
export const getSessionsFromDB = async (toId,committed) => {
    try {
        let sql = '';
        sql = `
             select id, crop_id as "cropId",from_id AS "fromId",from_name AS "fromName",to_id AS "toId", to_name AS "toName",target_count AS "targetCount", type, committed_at AS "committedAt", genetic_code AS geneticCode,batch_number AS "batchNumber",genetic_name AS "geneticName",laboratory,crop_name AS cropName,average_abw AS "averageAbw",total_transferred_count  AS "totalTransferredCount",total_transferred_weight AS "totalTransferredWeight",sampling_scale_deviceId AS "samplingScaleDeviceId",biomass_scale_deviceId AS "biomassScaleDeviceId",updated_at AS "updatedAt",created_at AS "createdAt",units from iot.shrimp_count_session where to_id='${toId}' and is_committed=${committed} and is_active=true
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const createSessionToDB = async (tenantId, cropId,fromId, fromName, toId, toName, type, targetCount, cropName, geneticCode, batchNumber, geneticName, laboratory, samplingScaleDeviceId, biomassScaleDeviceId) => {
    try {
        let sql = '';
        sql = `
        insert into iot.shrimp_count_session(tenant_id,crop_id,from_id,from_name,to_id, to_name, type, target_count,crop_name,genetic_code,batch_number,genetic_name,laboratory,sampling_scale_deviceId,biomass_scale_deviceId,created_at) 
        values('${tenantId}','${cropId}','${fromId}','${fromName}','${toId}','${toName}','${type}',${targetCount},'${cropName}','${geneticCode}','${batchNumber}','${geneticName}','${laboratory}','${samplingScaleDeviceId}','${biomassScaleDeviceId}',current_timestamp)
        RETURNING id;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateSessionToDB = async (id, fromId, fromName, targetCount) => {
    try {
        let sql = '';
        sql = `
        UPDATE iot.shrimp_count_session SET from_id='${fromId}',from_name='${fromName}',target_count=${targetCount}
        where id=${id};
       `;
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const commitSessionToDB = async (id, averageAbw, totalTransferredCount, totalTransferredWeight,units) => {
    try {
        let sql = '';
        sql = `
        update iot.shrimp_count_session set average_abw=${averageAbw},total_transferred_count=${totalTransferredCount},total_transferred_weight=${totalTransferredWeight},is_committed=true,committed_at=current_timestamp,units='${units}', updated_at=current_timestamp where id=${id};
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getSessionReadingsFromDB = async (sessionId) => {
    try {
        let sql = '';
        sql = `
        select id ,shrimp_count_session_id AS "shrimpCountSessionId",from_id AS "fromId",from_name AS "fromName",biomass_scale AS "biomassScale",sample_scale AS "sampleScale",pl_count AS "plCount",abw AS "abw",abw_ml_url AS "abwMlUrl",created_at AS "createdAt",sequence_number AS "sequenceNumber",units from iot.shrimp_count_session_readings where shrimp_count_session_id=${sessionId}
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const createSessionReadingsTODB = async (sessionId, sequenceNumber, fromId, fromName, biomassScale,units) => {
    try {
        let sql = '';
        sql = `insert into iot.shrimp_count_session_readings(shrimp_count_session_id,sequence_number,from_id, from_name, biomass_scale,units)
            values(${sessionId},${sequenceNumber},'${fromId}','${fromName}',${biomassScale},'${units}')
            RETURNING id;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateSampleScaleToSessionReadingsTODB = async (sessionId, sampleScale) => {
    try {
        let sql = '';
        sql = `
        UPDATE iot.shrimp_count_session_readings set sample_scale=${sampleScale} where id = (
            select max(id) from iot.shrimp_count_session_readings where shrimp_count_session_id = ${sessionId}
        )
        RETURNING id;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getSessionReadingsByReadingIdFromDB = async (id) => {
    try {
        let sql = '';
        sql = `
        select id ,shrimp_count_session_id AS "shrimpCountSessionId",from_id AS "fromId",from_name AS "fromName",biomass_scale AS "biomassScale",sample_scale AS "sampleScale",abw AS "abw",abw_ml_url AS "abwMlUrl",sequence_number AS "sequenceNumber",units,created_at AS "createdAt" from iot.shrimp_count_session_readings where id=${id}
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateShrimpCountToDB = async (id, abw, abwMlURL, abwMlJson, plCount,sampleScale) => {
    try {
        let sql = '';
        sql = `
        UPDATE iot.shrimp_count_session_readings set abw=${abw},abw_ml_url='${abwMlURL}',abw_ml_json='${JSON.stringify(abwMlJson)}',pl_count=${plCount},sample_scale=${sampleScale} where id=${id}
        RETURNING id;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateBulkReadings = async (readings) => {
    try {
        let sql =
            readings.map(x => {
                return `update iot.shrimp_count_session_readings set abw=${x.abw || 0},pl_count=${x.plCount} where id=${x.id}`;
            }).join(';');
        await pool.query(sql, [])
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const linkSessionToDeviceToDB = async (deviceId, sessionId) => {
    const session = driver.session()
    try {
        let query = `
                MATCH (n:WeighingScale{deviceId:"${deviceId}"})
                SET n.sessionId=${sessionId}
                RETURN n;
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

export const getShrimpCounterSequenceNoFromDB = async (sessionId) => {
    try {
        let sql = '';
        sql = `
        select scs.from_name AS "fromName",scs.from_id AS "fromId", coalesce(max(scsr.sequence_number),0) as "seqNo",scs.to_id AS "toId",scs.to_name AS "toName"
        from iot.shrimp_count_session scs LEFT JOIN iot.shrimp_count_session_readings scsr ON scs.id =scsr.shrimp_count_session_id where scs.id=${sessionId}
        group by  scs.from_name,scs.from_id,scs.to_id,scs.to_name;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getShrimpCounterConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(ws:WeighingScale{deviceId:"${deviceId}"})
        return  {sessionId:coalesce(ws.sessionId,"")}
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

export const createCropToDB = async (isPreviousCrop,tenantId, cropId,toId, cropName, geneticCode, batchNumber, geneticName, laboratory) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(t:Tenant{id:'${tenantId}'})-[:TENANT_CONTAINS]->(cps:Crops) 
        MATCH(p:Pond{id:"${toId}"})
        MERGE(cps)-[:CROPS_CONTAINS]->(c:Crop{id:"${cropId}"})-[:HAS]->(p)
         SET c.name="${cropName}",c.geneticCode="${geneticCode}",c.batchNumber="${batchNumber}",c.geneticName="${geneticName}",c.laboratory="${laboratory}",c.status="ACTIVE",c.createdAt=datetime()  return cps
        `;
        
        if(isPreviousCrop){
            query = `
            MATCH(t:Tenant{id:'${tenantId}'})-[:TENANT_CONTAINS]->(cps:Crops) 
            MATCH(p:Pond{id:"${toId}"})
            MERGE(cps)-[:CROPS_CONTAINS]->(c:Crop{id:"${cropId}"})-[:HAS]->(p)
             SET c.name="${cropName}",c.geneticCode="${geneticCode}",c.batchNumber="${batchNumber}",c.geneticName="${geneticName}",c.laboratory="${laboratory}",c.previousCropStatus="ACTIVE",c.status="HARVESTED",c.createdAt=datetime()  return cps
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

export const getTotalCropsForCurrentYearFromDB = async (tenantId, toId) => {
    const session = driver.session()
    try {
        const d = new Date();
        const year = d.getFullYear();
        let query = `
            MATCH(p:Pond{id:"${toId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(cps:Crops)<-[:TENANT_CONTAINS]-(t:Tenant{id:'${tenantId}'})
            WHERE c.createdAt.year=${year}
            RETURN count(c) as totalCrops
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getActiveCropForPond = async (pondId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
            WHERE c.status="ACTIVE"
            RETURN c
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}
 