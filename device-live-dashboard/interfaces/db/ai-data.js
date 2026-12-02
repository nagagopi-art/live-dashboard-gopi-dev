import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
export const getAlertsFromDB = async (dateStr, farmId) => {
    try {
        const sql = `
             select id,tenant_id as "tenantId",pond_id AS "pondId",pond_name AS "pondName",location_id AS "locationId",location_name AS "locationName",farm_id AS "farmId",farm_name AS "farmName",type,message,obj,created_at AS "createdAt"
                from bo.alert where created_at::date='${dateStr}' and farm_id='${farmId}'
            `;

        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const syncPonds = async () => {
    const session = driver.session()
    try {
        let query = `
        MATCH(p:Pond)<-[scr:SECTOR_CONTAINS]-(s:Sector)<-[fcr:FARM_CONTAINS]-(f:Farm)
        OPTIONAL MATCH(p)<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
         return distinct {
         pondId:p.id,pondName:p.name,
         isCropActive:coalesce(c.status,'')='ACTIVE',
         sectorId:s.id,
         sectorName:s.name,
         farmId:f.id,
         farmName:f.name,
         timezone:coalesce(f.timezone,'') }
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        if(reslut.records.length > 0){
            const sql = `
                insert into pond(pond_id,pond_name,sector_id,sector_name,farm_id,farm_name,timezone,is_crop_active) 
                values${reslut.records.map(item => `('${item.get(0).pondId}','${item.get(0).pondName}','${item.get(0).sectorId}','${item.get(0).sectorName}','${item.get(0).farmId}',E'${item.get(0).farmName.replace(/'/g, "\\'")}','${item.get(0).timezone}',${item.get(0).isCropActive})`).join(',')}
                on conflict (pond_id) do update set pond_name=EXCLUDED.pond_name,sector_id=EXCLUDED.sector_id,sector_name=EXCLUDED.sector_name,farm_id=EXCLUDED.farm_id,farm_name=EXCLUDED.farm_name,timezone=EXCLUDED.timezone,is_crop_active=EXCLUDED.is_crop_active;
                `;
                await pool.query(sql, []);
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
       await session.close();
    }
}

/*
create table pond_crop(
    crop_id varchar primary key,
    crop_name varchar,
    pond_id varchar,
    genetic_code varchar,
    genetic_name varchar,
    status varchar,
    laboratory varchar,
    stocked_at timestamptz,
    stocked_hectares numeric,
    is_Direct_Stocking numeric,
    stocked_total_Transferred_Count numeric,
    stocked_total_Transferred_Weight numeric,
    stocked_unit varchar,
    created_at timestamptz
);
*/ 

export const syncPondCrops = async () => {
    const session = driver.session()
    try {
        let query = `
        MATCH(s:Stocking)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(p:Pond)
        return distinct {cropId:c.id,cropName:c.name,pondId:p.id,geneticCode:c.geneticCode,batchNumber:c.batchNumber,geneticName:c.geneticName,laboratory:c.laboratory,status:c.status,createdAt:toStringOrNull(c.createdAt),stocked_at:coalesce(toStringOrNull(s.createdAt),null),stocked_hectares:coalesce(s.hectares),isDirectStocking:coalesce(s.isDirectStocking,false),totalTransferredCount:coalesce(s.totalTransferredCount,0),totalTransferredWeight:coalesce(s.totalTransferredWeight,0),units:s.units }
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        let distinctResults= reslut.records.map(item => item.get(0));
        // distinct distinctResults based on cropId
        distinctResults = distinctResults.filter((item, index) => distinctResults.findIndex(t => t.cropId === item.cropId) === index);

        if(distinctResults.length > 0){
            const sql = `
                insert into pond_crop(crop_id,crop_name,pond_id,genetic_code,genetic_name,laboratory,status,stocked_at,stocked_hectares,is_Direct_Stocking,stocked_total_Transferred_Count,stocked_total_Transferred_Weight,stocked_unit,created_at) 
                values${distinctResults.map(item => `('${item.cropId}','${item.cropName}','${item.pondId}','${item.geneticCode}','${item.geneticName}','${item.laboratory}','${item.status}','${item.stocked_at}','${item.stocked_hectares||0}','${item.isDirectStocking||false}',${item.totalTransferredCount||0},${item.totalTransferredWeight||0},'${item.units||''}','${item.createdAt}')`).join(',')}
                on conflict (crop_id) do update set crop_name=EXCLUDED.crop_name,pond_id=EXCLUDED.pond_id,genetic_code=EXCLUDED.genetic_code,genetic_name=EXCLUDED.genetic_name,laboratory=EXCLUDED.laboratory,status=EXCLUDED.status,stocked_at=EXCLUDED.stocked_at,stocked_hectares=EXCLUDED.stocked_hectares,is_Direct_Stocking=EXCLUDED.is_Direct_Stocking,stocked_total_Transferred_Count=EXCLUDED.stocked_total_Transferred_Count,stocked_total_Transferred_Weight=EXCLUDED.stocked_total_Transferred_Weight,stocked_unit=EXCLUDED.stocked_unit,created_at=EXCLUDED.created_at;
                `;
                await pool.query(sql, []);
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const syncCropNetting = async () => {
    const session = driver.session()
    try {
        let query = `
        MATCH(n:Netting)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(p:Pond)  
        return distinct {nettingId:n.id,cropId:c.id,pondId:p.id,abw:coalesce(n.abw,0),awg:coalesce(n.awg,0),biomass:coalesce(n.biomass,0),count:coalesce(n.count,0),doc:coalesce(n.doc,0),fcr:coalesce(n.fcr,0),sample_Weight:coalesce(n.sampleWeight,0),survival_Number:coalesce(n.survivalNumber,0),survival_Rate:coalesce(n.survivalRate,0),tcf:coalesce(n.tcf,0),weekly_Awg:coalesce(n.weeklyAwg,0),weekly_Biomass:coalesce(n.weeklyBiomass,0),weekly_Fcr:coalesce(n.weeklyFcr,0),weekly_Tcf:coalesce(n.weeklyTcf,0),createdAt:n.createdAt }
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        if(reslut.records.length > 0){
            const sql = `
                insert into crop_netting(netting_id,crop_id,pond_id,abw,awg,biomass,count,doc,fcr,sample_Weight,survival_Number,survival_Rate,tcf,weekly_Awg,weekly_Biomass,weekly_Fcr,weekly_Tcf,created_at) 
                values${reslut.records.map(item => `('${item.get(0).nettingId}','${item.get(0).cropId}','${item.get(0).pondId}','${item.get(0).abw}','${item.get(0).awg}','${item.get(0).biomass}',${item.get(0).count},${item.get(0).doc},${item.get(0).fcr},${item.get(0).sample_Weight},${item.get(0).survival_Number},${item.get(0).survival_Rate},${item.get(0).tcf},${item.get(0).weekly_Awg},${item.get(0).weekly_Biomass},${item.get(0).weekly_Fcr},${item.get(0).weekly_Tcf},'${item.get(0).createdAt}')`).join(',')}
                on conflict (netting_id) do update set crop_id=EXCLUDED.crop_id,pond_id=EXCLUDED.pond_id,abw=EXCLUDED.abw,awg=EXCLUDED.awg,biomass=EXCLUDED.biomass,count=EXCLUDED.count,doc=EXCLUDED.doc,fcr=EXCLUDED.fcr,sample_Weight=EXCLUDED.sample_Weight,survival_Number=EXCLUDED.survival_Number,survival_Rate=EXCLUDED.survival_Rate,tcf=EXCLUDED.tcf,weekly_Awg=EXCLUDED.weekly_Awg,weekly_Biomass=EXCLUDED.weekly_Biomass,weekly_Fcr=EXCLUDED.weekly_Fcr,weekly_Tcf=EXCLUDED.weekly_Tcf,created_at=EXCLUDED.created_at;
                `;
                await pool.query(sql, []);
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}
export const syncDeviceHierarchy = async () => {
    const session = driver.session();
    const client = await pool.connect();

    let total = 0;
    let migrated = 0;
    let skipped = 0;

    try {
        const res = await client.query(`
            SELECT DISTINCT deviceid
            FROM dc.devicestatus
            WHERE deviceid IS NOT NULL
        `);

        const deviceIds = res.rows.map(r => r.deviceid);
        total = deviceIds.length;

        logger.info(`Devices found: ${total}`);

        const neoRes = await session.run(
            `
            UNWIND $deviceIds AS deviceId
            MATCH (d) WHERE d.deviceId = deviceId

            MATCH (d)<-[
              :HAS
              |ZONE_CONTAINS
              |FEEDERLOCATION_CONTAINS
              |OPERATES
              |POND_CONTAINS
              |SECTOR_CONTAINS
              |FARM_CONTAINS
            *1..10]-(parent)

            WITH d, collect(parent) AS parents

            RETURN {
              device_id: d.deviceId,
              device_name: d.name,

              location_id: head([x IN parents WHERE any(l IN labels(x) WHERE l CONTAINS 'Location') | x.id]),
              location_name: head([x IN parents WHERE any(l IN labels(x) WHERE l CONTAINS 'Location') | x.name]),

              zone_id: head([x IN parents WHERE 'Zone' IN labels(x) | x.id]),
              zone_name: head([x IN parents WHERE 'Zone' IN labels(x) | x.name]),

              pond_id: head([x IN parents WHERE 'Pond' IN labels(x) | x.id]),
              pond_name: head([x IN parents WHERE 'Pond' IN labels(x) | x.name]),

              sector_id: head([x IN parents WHERE 'Sector' IN labels(x) | x.id]),
              sector_name: head([x IN parents WHERE 'Sector' IN labels(x) | x.name]),

              farm_id: head([x IN parents WHERE 'Farm' IN labels(x) | x.id]),
              farm_name: head([x IN parents WHERE 'Farm' IN labels(x) | x.name])
            } AS row
            `,
            { deviceIds }
        );

        const rowsByDeviceId = new Map();
        for (const record of neoRes.records) {
            const row = record.get('row');
            if (row && row.farm_id && !rowsByDeviceId.has(row.device_id)) {
                rowsByDeviceId.set(row.device_id, row);
            }
        }
        const rows = Array.from(rowsByDeviceId.values());

        migrated = rows.length;
        skipped = total - migrated;

        logger.info(`Neo4j fetch complete | matched=${migrated}, skipped=${skipped}`);

        await client.query('BEGIN');
        await client.query('TRUNCATE TABLE dc.device_hierarchy_map');

        if (rows.length > 0) {
            const COLS_PER_ROW = 12;
            const CHUNK_SIZE = 500;

            for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
                const chunk = rows.slice(i, i + CHUNK_SIZE);
                const values = [];
                const placeholders = chunk.map((row, idx) => {
                    const base = idx * COLS_PER_ROW;
                    values.push(
                        row.device_id, row.device_name,
                        row.location_id, row.location_name,
                        row.zone_id, row.zone_name,
                        row.pond_id, row.pond_name,
                        row.sector_id, row.sector_name,
                        row.farm_id, row.farm_name
                    );
                    return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},NOW())`;
                }).join(',');

                await client.query(
                    `
                    INSERT INTO dc.device_hierarchy_map (
                        device_id, device_name,
                        location_id, location_name,
                        zone_id, zone_name,
                        pond_id, pond_name,
                        sector_id, sector_name,
                        farm_id, farm_name,
                        updated_at
                    )
                    VALUES ${placeholders}
                    `,
                    values
                );
            }
        }

        await client.query('COMMIT');

        logger.info(
            `Migration done | migrated=${migrated}, skipped=${skipped}`
        );

    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        logger.error('Device hierarchy sync failed:', err.message);
        throw err;
    } finally {
        client.release();
        await session.close();
    }
};


