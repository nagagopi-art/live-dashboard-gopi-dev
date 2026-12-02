import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

// Insert manual DO entries from a minimal payload: [{ pondId, do, temp, epoch }].
// epoch is Unix seconds; epoch_date and create_at are both derived from it.
export const createManualDoEntriesInDB = async (rows) => {
    if (!rows || !rows.length) return 0;
    const placeholders = [];
    const values = [];
    rows.forEach((r, i) => {
        const off = i * 4;
        const epochDate = new Date(Number(r.epoch) * 1000).toISOString();
        placeholders.push(
            `($${off + 1}, $${off + 2}::timestamptz, ${Number(r.epoch)}, $${off + 2}::timestamptz, $${off + 3}, $${off + 4}, 'M')`
        );
        values.push(r.pondId, epochDate, Number(r.do), Number(r.temp || 0));
    });
    const sql = `
        INSERT INTO iot."do"
            (pond_id, epoch_date, epoch, create_at, "do", temp, reason_for_packet)
        VALUES ${placeholders.join(',')}
    `;
    const res = await pool.query(sql, values);
    return res.rowCount;
};

// Batch insert for the manual-entry endpoint. Differs from bulkInsertDoReadingsToDB
// in that the caller pins epoch_date AND create_at to the same moment (rather
// than letting create_at default to NOW()). Used when uploading historical
// sheet readings where the wall-clock moment of measurement is the relevant
// timestamp, not the server time the row was inserted.
export const bulkInsertManualDoReadingsToDB = async (rows) => {
    if (!rows || !rows.length) return 0;
    const placeholders = [];
    const values = [];
    rows.forEach((r, i) => {
        const off = i * 8;
        placeholders.push(
            `($${off + 1}, $${off + 2}, $${off + 3}::timestamptz, $${off + 4}, $${off + 5}, $${off + 6}, ${Number(r.epoch)}, $${off + 3}::timestamptz, $${off + 7}, $${off + 8})`
        );
        values.push(
            r.pondId,
            r.name || '',
            r.epochDate,
            Number(r.do),
            Number(r.temp || 0),
            Number(r.saturationPCT || 0),
            r.deviceId || '',
            r.reasonForPacket || 'M',
        );
    });
    const sql = `
        INSERT INTO iot.do
            (pond_id, name, epoch_date, "do", temp, saturation_pct, epoch, create_at, device_id, reason_for_packet)
        VALUES ${placeholders.join(',')}
    `;
    const res = await pool.query(sql, values);
    return res.rowCount;
};

// Resolve pond UUIDs by Pond.name from the local Neo4j. Returns a map
// { [name]: pondId } for names that exist.
export const resolvePondIdsByNamesFromNeo4j = async (names) => {
    const map = {};
    if (!names || !names.length) return map;
    const session = driver.session();
    try {
        const r = await session.run(
            `MATCH (p:Pond) WHERE p.name IN $names RETURN p.id AS id, p.name AS name`,
            { names },
        );
        for (const rec of r.records) map[rec.get('name')] = rec.get('id');
    } catch (err) {
        logger.error(`resolvePondIdsByNamesFromNeo4j: ${err.message}`);
    } finally {
        await session.close();
    }
    return map;
};

export const bulkInsertDoReadingsToDB = async (dataToInsert) => {
    try {
        let sql = `
        insert into iot.do(pond_id, epoch, epoch_date, name, device_id, fw_Ver, is_reboot, rssi, wifi_ssid, reason_for_packet, is_rtc_synced, is_history,  lat, long, "do", saturation_pct, temp,user_name,local_ip,rf_id,router_mac_id,location_id,tenant_id)
        values` + dataToInsert.map(x => {
            return `('${x.pondId || ''}',${x.epoch || 0},'${x.epochDate}','${x.name}','${x.deviceId}',${x.fwVer},${x.isReboot},${x.rssi},'${x.wifiSSId}','${x.reasonForPacket}',${x.isRtcSynced},${x.isHistory},${x.lat},${x.long},${x.do},${x.saturationPCT},${x.temp},'${x.userName}','${x.localIp}','${x.rfId}','${x.routerMacId}','${x.locationId}','${x.tenantId}')`;
        }).join(',');
        let reslut = await pool.query(sql)
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const bulkInsertHatcheryDoReadingsToDB = async (dataToInsert) => {
    if (!dataToInsert || !dataToInsert.length) return 0;
    try {
        const cols = 27;
        const placeholders = [];
        const values = [];
        dataToInsert.forEach((x, i) => {
            const off = i * cols;
            placeholders.push(`(${Array.from({ length: cols }, (_, k) => `$${off + k + 1}`).join(',')})`);
            values.push(
                x.tankId || '', x.tankName || '', x.hatcheryId || '',
                x.epoch || 0, x.epochDate, x.name || '', x.deviceId || '',
                x.fwVer || 0, x.isReboot || 0, x.rssi || 0, x.wifiSSId || '',
                x.reasonForPacket || '', x.isRtcSynced || 0, x.isHistory || 0,
                x.lat || 0, x.long || 0, x.do, x.saturationPCT || 0, x.temp || 0,
                x.salinity || 0, x.operationMode || 2, x.localIp || '',
                x.routerMacId || '', x.rfId || '', x.locationId || '',
                x.userName || '', x.tenantId || ''
            );
        });
        const sql = `
        insert into iot.hatchery_do(tank_id, tank_name, hatchery_id, epoch, epoch_date, name, device_id, fw_ver, is_reboot, rssi, wifi_ssid, reason_for_packet, is_rtc_synced, is_history, lat, long, "do", saturation_pct, temp, salinity, operation_mode, local_ip, router_mac_id, rf_id, location_id, user_name, tenant_id)
        values ${placeholders.join(',')}`;
        const reslut = await pool.query(sql, values);
        return reslut.rowCount;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getDoReadingsFromDB = async () => {
    try {
        let sql = '';
        //update new record
        sql = `
        select pond_id AS "pondId",
            epoch,
            epoch_date AS "epochDate",
            name,
            device_id AS "deviceId",
            fw_Ver AS "fwVer",
            is_reboot AS "isReboot",
            rssi,
            wifi_ssid AS "wifiSSId",
            reason_for_packet AS "reasonForPacket",
            is_rtc_synced AS "isRtcSynced",
            is_history AS "isHistory",
            local_ip AS "localIp",
            router_mac_id AS "routerMacId",
            rf_id AS "rfId",
            location_id AS locationId,
            user_name AS "userName",
            lat,
            long,
            "do",
            saturation_pct AS "saturationPCT",
            temp,
            create_at AS "createAt"
        from iot.do_lr dolr;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getLatestDoForPondFromDB = async (pondId) => {
    try {
        const sql = `
        SELECT
            pond_id AS "pondId",
            "do",
            epoch,
            epoch_date AS "epochDate"
        FROM iot."do"
        WHERE pond_id = $1
          AND epoch_date >= NOW() - INTERVAL '1 day'
        ORDER BY epoch_date DESC
        LIMIT 1
       `;
        const result = await pool.query(sql, [pondId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const checkIsCommonDevice = async (deviceId) => {
    const session = driver.session();
    try {
        let query = `
        MATCH (d:DO{deviceId:"${deviceId}"})<-[:COMMONDEVICES_CONTAINS]-(:CommonDevices)
        RETURN 1
        `;
        let reslut = await session.run(query, {});
        return reslut.records.length > 0;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const checkIsHatcheryDevice = async (deviceId) => {
    const session = driver.session();
    try {
        let query = `
        MATCH (d:DO{deviceId:"${deviceId}"})<-[:COMMONDEVICES_CONTAINS]-(:CommonDevices)<-[:HATCHERYUNIT_CONTAINS]-(:HatcheryUnit)
        RETURN 1
        `;
        let reslut = await session.run(query, {});
        return reslut.records.length > 0;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getDoConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = '';
        const isHatcheryDevice = await checkIsHatcheryDevice(deviceId);
        const isCommonDevice = isHatcheryDevice ? false : await checkIsCommonDevice(deviceId);
        if (deviceId && isHatcheryDevice) {
            query = `
                MATCH (h:Hatchery)-[:HATCHERY_CONTAINS]->(hu:HatcheryUnit)-[:HATCHERYUNIT_CONTAINS]->(:CommonDevices)-[:COMMONDEVICES_CONTAINS]->(d:DO {deviceId:"${deviceId}"})
                MATCH (hu)-[:HATCHERYUNIT_CONTAINS]->(:HatcherySection)-[:HATCHERYSECTION_CONTAINS]->(t:HatcheryTank)
                RETURN {
                    hatcheryId: h.id,
                    tankId: t.id,
                    tankName: t.name,
                    salinity: COALESCE(t.salinity, 0),
                    locationId: "commonDevice",
                    isActive: CASE WHEN t.status = "ACTIVE" THEN 1 ELSE 0 END,
                    operationMode: 2,
                    rfId: t.rfId
                }
                LIMIT 40
            `;
        }
        else if (deviceId && isCommonDevice) {
            // query = `
            // MATCH (d:DO{deviceId:"${deviceId}"})
            //     <-[:COMMONDEVICES_CONTAINS]-(:CommonDevices)
            //     <-[:SECTOR_CONTAINS]-(:Sector)
            //     <-[:SECTOR_CONTAINS]->(p:Pond)
            // OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)
            // WITH d, p, collect(c.status) AS cropStatuses
            // WHERE (
            //     // If device is one of the restricted ones, only allow PS01..PS26
            //     (d.deviceId IN ["90:15:06:E4:3C:C0"]
            //     AND p.name STARTS WITH "PS"
            //     AND toInteger(substring(p.name, 2)) >= 1
            //     AND toInteger(substring(p.name, 2)) <= 26)
            // ) 
            // OR (
            //     // Otherwise allow all ponds
            //     NOT d.deviceId IN ["90:15:06:E4:3C:C0"]
            // )
            // RETURN {
            //     pondId: p.id,
            //     pondName: p.name,
            //     posts: COALESCE(p.posts, "[]"),
            //     salinity: COALESCE(p.salinity, 0),
            //     locationId: "commonDevice",
            //     operationMode: 1,
            //     isActive: CASE 
            //         WHEN any(status IN cropStatuses WHERE status = "ACTIVE") 
            //         THEN 1 
            //         ELSE 0 
            //     END
            // }
            // ORDER BY 
            // CASE 
            //     WHEN d.deviceId IN ["90:15:06:E4:3C:C0"] 
            //     THEN toInteger(substring(p.name, 2)) 
            //     ELSE p.name 
            // END
            // LIMIT 40;
            // `;
            query = `
                MATCH (d:DO {deviceId:"${deviceId}"})
                    <-[:COMMONDEVICES_CONTAINS]-(:CommonDevices)
                    <-[:SECTOR_CONTAINS]-(s:Sector)
                    <-[:FARM_CONTAINS]-(f:Farm)
                MATCH (s)<-[:SECTOR_CONTAINS]->(p:Pond)    
                OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
                WITH d, p, collect(c.status) AS cropStatuses, f 

                WHERE (
                    // If the device is the restricted one
                    (d.deviceId = "00:4B:12:B1:AA:74" AND 
                    toInteger(substring(p.name, 2)) IN 
                        [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,71,72,73])
                )
                OR
                    // For all other devices, allow all ponds
                    d.deviceId <> "00:4B:12:B1:AA:74"

                RETURN {
                    farmId: f.id,
                    pondId: p.id,
                    pondName: p.name,
                    posts: COALESCE(p.posts, "[]"),
                    salinity: COALESCE(p.salinity, 0),
                    locationId: "commonDevice",
                    operationMode: 1,
                    isActive: CASE 
                        WHEN any(status IN cropStatuses WHERE status = "ACTIVE") 
                        THEN 1 ELSE 0 
                    END
                }
                ORDER BY toInteger(substring(p.name, 2))
                LIMIT 40;
            `;
        }
        else if (deviceId) {
            query = `
        MATCH (d:DO{deviceId:"${deviceId}"})<-[:HAS]-(n:DoLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        WITH p, n, collect(c.status) AS cropStatuses, f 
        RETURN {pondId:p.id,pondName:p.name,posts:COALESCE(p.posts,"[]"),salinity:coalesce(p.salinity,0),locationId:n.id,operationMode:0, farmId: f.id,
            isActive: CASE 
                 WHEN any(status IN cropStatuses WHERE status = "ACTIVE") 
                 THEN 1 
                 ELSE 0 
              END
            }
            LIMIT 40
        `;
        }

        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getAllDoStatusFromDB = async (tenantId) => {
    try {
        let sql = `
        select   pond_id AS "pondId", epoch, epoch_date AS "epochDate", name, device_id AS "deviceId", fw_ver AS "fwVer", is_reboot AS "isReboot", rssi, wifi_ssid AS "wifiSSId", reason_for_packet AS "reasonForPacket", is_rtc_synced AS "isRtcSynced", is_history AS "isHistory", lat, long, "do", saturation_pct AS "saturationPCT", temp, create_at AS "createAt", local_ip AS "localIp", router_mac_id AS "routerMacId", rf_id AS "rfId", user_name AS "userName" from iot.do_lr where epoch_date > current_timestamp - interval '8 hour' ;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const getPondsBoundariesFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH(p:Pond) where p.id = "${pondId}" return {posts:COALESCE(p.posts,"[]")}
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


export const getDoWhatsAppReportDetialsFromDB = async (tz, date, pondIds) => {
    try {
        let sql = `
        SET time zone '${tz}';
        WITH readings AS (
    SELECT
        pond_id AS "pondId",
        epoch_date::date AS date,
        to_char(epoch_date, 'AM') AS meridiem,
        FIRST_VALUE("do"."do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS first_do_value,
        LAST_VALUE("do"."do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_do_value,
        FIRST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS first_temp_value,
        LAST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_temp_value
    FROM iot."do"
    WHERE epoch_date >= '${date}'::date and epoch_date < '${date}'::date + interval '1 day'
    AND pond_id in (${pondIds.map(x => `'${x}'`).join(',')})
    )
    SELECT DISTINCT ON ("pondId", date, meridiem)
        "pondId", date, meridiem,
        first_do_value, last_do_value,
        first_temp_value, last_temp_value
    FROM readings
    ORDER BY "pondId", date, meridiem;
       `;
        let reslut = await pool.query(sql, [])
        return reslut[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPondDetailsFromDB = async (pondIds) => {
    const session = driver.session();
    try {

        const query = `
        MATCH(p:Pond) where p.id in [${pondIds.map(x => `\"${x}\"`).join(',')}] return {pondId:p.id,pondName:p.name}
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

export const getActiveCropPondDetailsFromDB = async (timezone, farmId) => {
    const session = driver.session();
    try {
        const farmFilter = farmId
            ? `f.id = "${farmId}" AND `
            : '';
        const query = `
        MATCH(f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(cs:Crops)
        where ${farmFilter} c.status='ACTIVE' AND f.timezone = "${timezone}"
        OPTIONAL MATCH (c)-[:HAS]->(stocking:Stocking)
        WITH f, s, p, c,
             CASE
               WHEN stocking.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: stocking.stockingDate}), datetime()).days
               ELSE null
             END AS doc
        return {farmId:f.id,farmName:f.name,sectorId:s.id,sectorName:s.name,pondId:p.id,pondName:p.name,doc:doc} order by p.name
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

export const getAllPondsInFarmFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `

        MATCH(f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond) where f.id = "${farmId}" RETURN apoc.map.fromPairs(collect([p.id, p.name])) AS ponds;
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

export const getSectorsInFarmFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH(f:Farm {id: "${farmId}"})-[:FARM_CONTAINS]->(s:Sector)
        RETURN s.id AS sectorId, s.name AS sectorName;
        `;
        let result = await session.run(query, {});
        return result.records.map(record => ({
            sectorId: record.get('sectorId'),
            sectorName: record.get('sectorName')
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getPondsInSectorFromDB = async (sectorId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH(s:Sector {id: "${sectorId}"})-[:SECTOR_CONTAINS]->(p:Pond)
        RETURN apoc.map.fromPairs(collect([p.id, p.name])) AS ponds;
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// pondId -> pondName for an explicit list of ponds, in the same {id: name} shape as
// getAllPondsInFarmFromDB / getPondsInSectorFromDB. Lets an endpoint accept pondId
// on its own, without needing a farmId or sectorId to scope the lookup.
export const getPondNamesByIdsFromDB = async (pondIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (p:Pond) WHERE p.id IN $pondIds
        RETURN apoc.map.fromPairs(collect([p.id, p.name])) AS ponds;
        `;
        let result = await session.run(query, { pondIds });
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getSectorPondMapFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm {id: "${farmId}"})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
        ORDER BY s.name
        WITH s, collect([p.id, p.name]) AS pondPairs
        WITH {sectorId: s.id, name: s.name, ponds: apoc.map.fromPairs(pondPairs)} AS sectorMap
        WITH collect(sectorMap) AS sectorList
        WITH apoc.coll.sortMaps(sectorList, 'name') AS sortedSectors
        RETURN apoc.map.fromPairs(
          [pair IN sortedSectors | [pair.sectorId, {name: pair.name, ponds: pair.ponds}]]
        ) AS sectors;
        `;
        const result = await session.run(query, {});
        return result.records[0]?.get('sectors') || {};
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getMorningEveningDOFromDB = async (tz, farmId, pondIds, startDate, endDate) => {
    try {
        let sql = `
        SET time zone '${tz}';
        WITH do_values as(    
        select distinct ON(pond_id,epoch_date::date,to_char(epoch_date, 'AM')) pond_id ,cast(epoch_date::date as varchar) as date,
            to_char(epoch_date, 'AM') as meridiem,
            FIRST_VALUE("do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_value,
        FIRST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_temp,
        FIRST_VALUE(epoch) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_epoch,
        LAST_VALUE("do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_value,
        LAST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_temp,
        LAST_VALUE(epoch) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_epoch   
        from iot."do"
        where
        pond_id in (${pondIds.map(x => `'${x}'`).join(',')})
        and epoch_date >= '${startDate}'::date
        and epoch_date < '${endDate}'::date + interval '1 day'
        )
            select pond_id AS "pondId",
                date,
                ARRAY_AGG(DISTINCT jsonb_build_object(
                        'meridiem',meridiem,
                        'firstValue', first_value,
                        'firstEpoch', first_epoch,
                        'firstTemp', first_temp,
                        'lastValue', last_value,
                        'lastEpoch', last_epoch,
                        'lastTemp', last_temp
                                    )) AS "dos"

            from do_values
            group by pond_id, date
            ;

        select cast(date as varchar) as "date",pond_id AS "pondId",
        ph_am AS "phAm",
        ph_pm AS "phPm",
        transparency_am AS "transparencyAm",
        transparency_pm AS "transparencyPm",
        salinity AS "salinity",
        water_Exchange AS "waterExchange",
        epoch AS "epoch"
        from bo.pond_observations where farm_id = '${farmId}' and date >= '${startDate}' and date < '${endDate}'::date + interval '1 day';

       select  
       cast(epoch_date::date as varchar) as "date",
       pond_id AS "pondId",
       total_hp_running AS "aerationhp",
       epoch AS "epoch"
       from bo.aerator_running_status where pond_id in (${pondIds.map(x => `'${x}'`).join(',')}) and epoch_date >= '${startDate}'::date- interval '60 days'  and epoch_date < '${endDate}'::date + interval '1 day'
       order by epoch_date desc
       ;

       `;
        let reslut = await pool.query(sql, [])
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const createWaterExchangeReadingsToDB = async (pondId, farmId, pondName, waterexchange, epoch, epochDate) => {
    try {
        let sql = `
        insert into bo.water_exchange(pond_id, epoch, epoch_date, pond_Name, farm_Id, water_exchange)
        values('${pondId}',${epoch},'${epochDate}','${pondName}','${farmId}',${waterexchange})
        `;
        let reslut = await pool.query(sql)
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getWaterExchangeReadingsFromDB = async (tz, farmId, startDate, endDate) => {
    try {
        let sql = `
        SET time zone '${tz}';
        select pond_id as "pondId", epoch, epoch_date as "epochDate", pond_Name as "pondName", farm_Id as "farmId", water_exchange as "waterExchange" from bo.water_exchange
        where farm_Id = '${farmId}'
        and epoch_date >= '${startDate}'::date
        and epoch_date < '${endDate}'::date + interval '1 day'
        order by epoch_date asc;
       `;
        let reslut = await pool.query(sql, [])
        return reslut[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPondObservationsFromDB = async (tz, farmId, date) => {
    try {
        let sql = `
        SET time zone '${tz}';
        select id, pond_id as "pondId", epoch, epoch_date as "epochDate", pond_Name as "pondName", farm_Id as "farmId", water_exchange as "waterExchange",ph_am as "phAm",ph_pm as "phPm",transparency_am as "transparencyAm",transparency_pm as "transparencyPm",salinity as "salinity", doc, crop_id as "cropId", do_am as "doAM", do_pm as "doPM", temp_am as "tempAM", temp_pm as "tempPM" from bo.pond_observations
        where farm_Id = '${farmId}'
        and date >= '${date}'::date
        and date < '${date}'::date + interval '1 day'
        order by date asc;
       `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const upsertPondObservationsToDB = async (observations) => {
    try {
        if (!observations || observations.length === 0) return [];

        // Build parameterized multi-row insert
        const values = [];
        const placeholders = [];

        observations.forEach((ob, i) => {
            const {
                pondId,
                farmId,
                pondName,
                phAm,
                phPm,
                transparencyAm,
                transparencyPm,
                salinity,
                waterExchange,
                epoch,
                epochDate,
                date,
                cropId,
                doc,
                doAm,
                doPm,
                tempAm,
                tempPm
            } = ob;

            const baseIndex = i * 18; // 18 columns
            placeholders.push(
                `($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, $${baseIndex + 5}, $${baseIndex + 6}, $${baseIndex + 7}, $${baseIndex + 8}, $${baseIndex + 9}, $${baseIndex + 10}, $${baseIndex + 11}, $${baseIndex + 12}, $${baseIndex + 13}, $${baseIndex + 14}, $${baseIndex + 15}, $${baseIndex + 16}, $${baseIndex + 17}, $${baseIndex + 18})`
            );

            values.push(
                pondId,
                farmId,
                pondName,
                date,
                cropId,
                doc,
                epoch,
                epochDate,
                phAm,
                phPm,
                transparencyAm,
                transparencyPm,
                salinity,
                waterExchange,
                doAm,
                doPm,
                tempAm,
                tempPm
            );
        });

        const query = `
            INSERT INTO bo.pond_observations (
                pond_id, farm_id, pond_name, date, crop_id, doc, epoch, epoch_date,
                ph_am, ph_pm, transparency_am, transparency_pm, salinity, water_exchange,
                do_am, do_pm, temp_am, temp_pm
            )
            VALUES ${placeholders.join(',')}
            ON CONFLICT (pond_id, date)
            DO UPDATE SET
                epoch = EXCLUDED.epoch,
                epoch_date = EXCLUDED.epoch_date,
                ph_am = COALESCE(EXCLUDED.ph_am, pond_observations.ph_am),
                ph_pm = COALESCE(EXCLUDED.ph_pm, pond_observations.ph_pm),
                transparency_am = COALESCE(EXCLUDED.transparency_am, pond_observations.transparency_am),
                transparency_pm = COALESCE(EXCLUDED.transparency_pm, pond_observations.transparency_pm),
                salinity = EXCLUDED.salinity,
                water_exchange = EXCLUDED.water_exchange,
                do_am = COALESCE(EXCLUDED.do_am, pond_observations.do_am),
                do_pm = COALESCE(EXCLUDED.do_pm, pond_observations.do_pm),
                temp_am = COALESCE(EXCLUDED.temp_am, pond_observations.temp_am),
                temp_pm = COALESCE(EXCLUDED.temp_pm, pond_observations.temp_pm),
                crop_id = EXCLUDED.crop_id,
                doc = EXCLUDED.doc
            RETURNING *;
        `;
        const result = await pool.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error(`Error in upsertPondObservationsToDB: ${error.message}`);
        throw error;
    }
};


// get last readings of pond observations based on pondId
export const getLastPondObservationsFromDB = async (pondIds) => {
    try {
        let sql = `
        SELECT DISTINCT ON (pond_id)
            id,
            pond_id AS "pondId",
            epoch,
            salinity
        FROM bo.pond_observations
        WHERE pond_id = ANY($1)
        ORDER BY pond_id, date DESC;
       `;
        let reslut = await pool.query(sql, [pondIds])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// update salinity of pond nodes based on pondId in neo4j
export const getPondCropDetailsByFarmId = async (farmId, pondId) => {
    const session = driver.session();
    try {

        const pondFilter = pondId ? `AND p.id = "${pondId}"` : "";
        let query = `
        MATCH (f:Farm {id: "${farmId}"})
            -[:FARM_CONTAINS]-> (s:Sector)
            -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        WHERE 1=1 ${pondFilter}
        OPTIONAL MATCH (c)-[:HAS]->(stocking:Stocking)
        WITH p, c, s, stocking,
             coalesce(c.id, null) AS originalCropId,
             CASE 
               WHEN stocking.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: stocking.stockingDate}), datetime()).days
               ELSE null
             END AS doc
        WITH p, s,
             CASE 
               WHEN doc IS NOT NULL AND doc < 0 THEN null 
               ELSE originalCropId 
             END AS cropId,
             CASE 
               WHEN doc IS NOT NULL AND doc < 0 THEN null 
               ELSE doc 
             END AS adjustedDoc
        WITH collect([p.id, {pondName: p.name, cropId: cropId, doc: adjustedDoc, sectorId: s.id, sectorName: s.name}]) AS pairs
        RETURN apoc.map.fromPairs(pairs) AS result
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}


export const getPondCropDetailsByFarmAndSectorId = async (farmId, sectorId) => {
    const session = driver.session();
    try {
        let query = `
        MATCH (f:Farm {id: "${farmId}"})
            -[:FARM_CONTAINS]-> (s:Sector {id: "${sectorId}"})
            -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        OPTIONAL MATCH (c)-[:HAS]->(stocking:Stocking)
        WITH p, c, s, stocking,
             coalesce(c.id, null) AS originalCropId,
             CASE 
               WHEN stocking.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: stocking.stockingDate}), datetime()).days
               ELSE null
             END AS doc
        WITH p, s,
             CASE 
               WHEN doc IS NOT NULL AND doc < 0 THEN null 
               ELSE originalCropId 
             END AS cropId,
             CASE 
               WHEN doc IS NOT NULL AND doc < 0 THEN null 
               ELSE doc 
             END AS adjustedDoc
        WITH collect([p.id, {pondName: p.name, cropId: cropId, doc: adjustedDoc, sectorId: s.id, sectorName: s.name}]) AS pairs
        RETURN apoc.map.fromPairs(pairs) AS result
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}


// update salinity of pond nodes based on pondId in neo4j
export const updatePondSalinity = async (updates) => {
    const session = driver.session();
    try {
        let query = `
        UNWIND $updates AS updateData
        MATCH (p:Pond {id: updateData.pondId})
        SET p.salinity = updateData.salinity;
        `;
        let reslut = await session.run(query, { updates });
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getPondDOAMByFarmId = async (tz, date, pondIds) => {
    try {
        let sql = `
        SET time zone '${tz}';
        WITH do_values AS (
            SELECT DISTINCT ON (pond_id, epoch_date::date, to_char(epoch_date, 'AM')) 
            pond_id,
            to_char(epoch_date, 'AM') AS meridiem,
            FIRST_VALUE("do") OVER (
                PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                ORDER BY epoch_date ASC
            ) AS first_value,
            FIRST_VALUE(temp) OVER (
                PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                ORDER BY epoch_date ASC
            ) AS first_temp,
            LAST_VALUE("do") OVER (
                PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                ORDER BY epoch_date ASC
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
            ) AS last_value,
            LAST_VALUE(temp) OVER (
                PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                ORDER BY epoch_date ASC
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
            ) AS last_temp 
            FROM iot."do"
            WHERE
            pond_id IN (${pondIds.map(x => `'${x}'`).join(',')})
            AND epoch_date >= '${date}'::date
            AND epoch_date < '${date}'::date + interval '1 day'
        )
        SELECT 
            pond_id AS "pondId",
            ARRAY_AGG(DISTINCT jsonb_build_object(
            'meridiem', meridiem,
            'firstValue', first_value,
            'lastValue', last_value,
            'firstTemp', first_temp,
            'lastTemp', last_temp
        )) AS "dos"
        FROM do_values
        GROUP BY pond_id;
       `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateWaterParametersFromDB = async (observation) => {
    try {
        const {
            pondId,
            farmId,
            pondName,
            date,
            cropId,
            doc,
            epoch,
            epochDate,
            phAM,
            phPM,
            transparencyAM,
            transparencyPM,
            salinity,
            waterExchange,
            doAM,
            doPM,
            tempAM,
            tempPM
        } = observation;
        const query = `
            INSERT INTO bo.pond_observations (
                pond_id, farm_id, pond_name, date, crop_id, doc, epoch, epoch_date,
                ph_am, ph_pm, transparency_am, transparency_pm, salinity, water_exchange,
                do_am, do_pm, temp_am, temp_pm
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
            )
            ON CONFLICT (pond_id, date)
            DO UPDATE SET
                ph_am = COALESCE(EXCLUDED.ph_am, pond_observations.ph_am),
                ph_pm = COALESCE(EXCLUDED.ph_pm, pond_observations.ph_pm),
                transparency_am = COALESCE(EXCLUDED.transparency_am, pond_observations.transparency_am),
                transparency_pm = COALESCE(EXCLUDED.transparency_pm, pond_observations.transparency_pm),
                water_exchange = COALESCE(EXCLUDED.water_exchange, pond_observations.water_exchange),
                salinity = COALESCE(EXCLUDED.salinity, pond_observations.salinity),
                do_am = COALESCE(EXCLUDED.do_am, pond_observations.do_am),
                do_pm = COALESCE(EXCLUDED.do_pm, pond_observations.do_pm),
                temp_am = COALESCE(EXCLUDED.temp_am, pond_observations.temp_am),
                temp_pm = COALESCE(EXCLUDED.temp_pm, pond_observations.temp_pm),
                crop_id = EXCLUDED.crop_id,
                doc = EXCLUDED.doc,
                epoch = EXCLUDED.epoch,
                epoch_date = EXCLUDED.epoch_date
            RETURNING *;
        `;
        const values = [
            pondId, farmId, pondName, date, cropId, doc, epoch, epochDate,
            phAM, phPM, transparencyAM, transparencyPM, salinity, waterExchange,
            doAM, doPM, tempAM, tempPM
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const updateWaterExchangeFromDB = async (pondId,
    farmId,
    pondName,
    cropId,
    doc,
    date,
    epoch,
    epochDate,
    waterExchange,
    doAM,
    doPM,
    tempAM,
    tempPM) => {
    try {
        const query = `
            INSERT INTO bo.pond_observations (
                pond_id, farm_id, pond_name, date, crop_id, doc, epoch, epoch_date,
                water_exchange, do_am, do_pm, temp_am, temp_pm
            )
            VALUES (
                '${pondId}', '${farmId}', '${pondName}', '${date}', '${cropId}', ${doc}, ${epoch}, '${epochDate}',
                ${waterExchange}, ${doAM}, ${doPM}, ${tempAM}, ${tempPM}
            )
            ON CONFLICT (pond_id, date)
            DO UPDATE SET
                water_exchange = EXCLUDED.water_exchange,
                do_am = COALESCE(EXCLUDED.do_am, pond_observations.do_am),
                do_pm = COALESCE(EXCLUDED.do_pm, pond_observations.do_pm),
                temp_am = COALESCE(EXCLUDED.temp_am, pond_observations.temp_am),
                temp_pm = COALESCE(EXCLUDED.temp_pm, pond_observations.temp_pm),
                crop_id = EXCLUDED.crop_id,
                doc = EXCLUDED.doc,
                epoch = EXCLUDED.epoch,
                epoch_date = EXCLUDED.epoch_date
            RETURNING *;
        `;

        console.log(query);

        const result = await pool.query(query, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}



export const getPondDOMetricsBySectorFromDB = async (farmId, sectorId, tz) => {
    try {
        // Get active ponds with sector info
        const pondCropDetails = await getPondCropDetailsByFarmAndSectorId(farmId, sectorId);
        const ponds = pondCropDetails[0]?.get('result') || {};
        const pondIds = Object.keys(ponds);

        if (pondIds.length === 0) {
            return [];
        }

        // Get current date in user's timezone (default to Asia/Kolkata)
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz || "Asia/Kolkata" });

        // Get DO data for current date
        const doResults = await getPondDOAMByFarmId(tz || "Asia/Kolkata", currentDate, pondIds);

        // Build lookup map with pond data
        const doLookupMap = {};
        doResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                doAM: amDo ? amDo.lastValue : '-',
                doPM: pmDo ? pmDo.lastValue : '-',
                tempAM: amDo ? amDo.lastTemp : '-',
                tempPM: pmDo ? pmDo.lastTemp : '-'
            };
        });

        // Build the list of ponds
        const result = pondIds.map(pondId => {
            const pondInfo = ponds[pondId];
            const doData = doLookupMap[pondId] || { doAM: '-', doPM: '-', tempAM: '-', tempPM: '-' };

            // Prefer PM if available, else AM
            const dissolvedOxygen = doData.doPM !== '-' ? doData.doPM : doData.doAM;
            const temp = doData.tempPM !== '-' ? doData.tempPM : doData.tempAM;

            return {
                pondId: pondId,
                pondName: pondInfo.pondName,
                doc: pondInfo.doc || 0,
                do: dissolvedOxygen,
                temp: temp
            };
        });

        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getDOMetricsFromDB = async (tz, farmId) => {
    try {
        // Get active ponds with sector info
        const pondCropDetails = await getPondCropDetailsByFarmId(farmId);
        const ponds = pondCropDetails[0]?.get('result') || {};
        const pondIds = Object.keys(ponds);

        if (pondIds.length === 0) {
            return {
                farmLevel: { AM: {}, PM: {} },
                sectorLevel: {}
            };
        }

        // Get current date in user's timezone
        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz });

        // Get DO data for current date
        const doResults = await getPondDOAMByFarmId(tz, currentDate, pondIds);

        // Build lookup map with pond data
        const doLookupMap = {};
        doResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                do: pmDo ? pmDo.lastValue : amDo ? amDo.lastValue : '-',
                temp: pmDo ? pmDo.lastTemp : amDo ? amDo.lastTemp : '-'
            };
        });

        // Helper function to classify DO and Temp values
        const classifyMetrics = (doValue, tempValue) => {
            return {
                doNormal: doValue >= 4 && doValue < 15,
                doModerate: doValue >= 1.9 && doValue < 4,
                doLow: doValue > 0 && doValue < 1.9,
                noDo: doValue === '-',
                doErr: doValue >= 15 || doValue <= 0,
                tempNormal: tempValue >= 28 && tempValue <= 32,
                tempLow: tempValue < 28 || tempValue > 32,
                noTemp: tempValue === '-'
            };
        };

        // Initialize counters
        const farmLevel = {
            doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
            noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
            tempLowPonds: 0, noTempPonds: 0, totalPonds: 0
        };
        const sectorMetrics = {};

        // Single pass through all ponds
        pondIds.forEach(pondId => {
            const pondInfo = ponds[pondId];
            const doData = doLookupMap[pondId] || { do: '-', temp: '-' };

            // Initialize sector if not exists
            if (!sectorMetrics[pondInfo.sectorId]) {
                sectorMetrics[pondInfo.sectorId] = {
                    sectorName: pondInfo.sectorName,
                    maxDoc: pondInfo.doc || 0,
                    doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
                    noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
                    tempLowPonds: 0, noTempPonds: 0, totalPonds: 0,
                    minDo: null, maxDo: null
                };
            }

            // Update max DOC for sector
            if (pondInfo.doc && pondInfo.doc > sectorMetrics[pondInfo.sectorId].maxDoc) {
                sectorMetrics[pondInfo.sectorId].maxDoc = pondInfo.doc;
            }

            function fmt(val) {
                if (val === '' || val === undefined || val === null) return '';
                const num = Number(val);
                if (isNaN(num)) return val;
                return Math.round(num * 100) / 100;
            }


            // Update min and max DO values for sector
            const doValue = doData.do;
            if (doValue !== '-' && doValue !== null && doValue !== undefined) {
                const targetSector = sectorMetrics[pondInfo.sectorId];
                if (targetSector.minDo === null || doValue < targetSector.minDo) {
                    targetSector.minDo = fmt(doValue);
                }
                if (targetSector.maxDo === null || doValue > targetSector.maxDo) {
                    targetSector.maxDo = fmt(doValue);
                }
            }

            // Classify metrics using the preferred period's data
            const metrics = classifyMetrics(doData.do, doData.temp);

            // Increment counters for the chosen period
            const targetSector = sectorMetrics[pondInfo.sectorId];

            if (metrics.doNormal) { farmLevel.doNormalPonds++; targetSector.doNormalPonds++; }
            if (metrics.doModerate) { farmLevel.doModeratePonds++; targetSector.doModeratePonds++; }
            if (metrics.doLow) { farmLevel.doLowPonds++; targetSector.doLowPonds++; }
            if (metrics.noDo) { farmLevel.noDoPonds++; targetSector.noDoPonds++; }
            if (metrics.doErr) { farmLevel.doErr++; targetSector.doErr++; }
            if (metrics.tempNormal) { farmLevel.tempNormalPonds++; targetSector.tempNormalPonds++; }
            if (metrics.tempLow) { farmLevel.tempLowPonds++; targetSector.tempLowPonds++; }
            if (metrics.noTemp) { farmLevel.noTempPonds++; targetSector.noTempPonds++; }

            // Increment totals for the chosen period
            farmLevel.totalPonds++;
            targetSector.totalPonds++;
        });

        // Format sector level output with combined AM and PM
        const sectorLevel = {};
        Object.keys(sectorMetrics).forEach(sectorId => {
            const sector = sectorMetrics[sectorId];
            sectorLevel[sectorId] = sector;
        });

        return {
            farmLevel: farmLevel,
            sectorLevel: sectorLevel
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPondCropDetailsByFarmIds = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (s:Sector)
            -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        OPTIONAL MATCH (c)-[:HAS]->(stocking:Stocking)
        WITH f, p, c, s, stocking,
             coalesce(c.id, null) AS originalCropId,
             CASE
               WHEN stocking.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: stocking.stockingDate}), datetime()).days
               ELSE null
             END AS doc
        WITH f, p, s,
             CASE
               WHEN doc IS NOT NULL AND doc < 0 THEN null
               ELSE originalCropId
             END AS cropId,
             CASE
               WHEN doc IS NOT NULL AND doc < 0 THEN null
               ELSE doc
             END AS adjustedDoc
        RETURN f.id AS farmId, f.name AS farmName, p.id AS pondId, p.name AS pondName,
               cropId AS cropId, adjustedDoc AS doc, s.id AS sectorId, s.name AS sectorName
        `;
        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

// Same per-farm aggregation as getDOMetricsFromDB, but a single Neo4j call
// (grouped by farmId) and a single Postgres call (all farms' pondIds combined)
// cover every requested farm instead of one round trip per farm.
export const getDOMetricsForFarmsFromDB = async (tz, farmIds) => {
    try {
        const pondRecords = await getPondCropDetailsByFarmIds(farmIds);

        const farmNameById = new Map();
        const pondsByFarm = new Map(farmIds.map(farmId => [farmId, {}]));

        pondRecords.forEach(record => {
            const farmId = record.get('farmId');
            if (!farmNameById.has(farmId)) farmNameById.set(farmId, record.get('farmName'));
            if (!pondsByFarm.has(farmId)) pondsByFarm.set(farmId, {});
            pondsByFarm.get(farmId)[record.get('pondId')] = {
                pondName: record.get('pondName'),
                cropId: record.get('cropId'),
                doc: record.get('doc'),
                sectorId: record.get('sectorId'),
                sectorName: record.get('sectorName')
            };
        });

        const allPondIds = pondRecords.map(r => r.get('pondId'));

        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz });
        const doResults = allPondIds.length > 0 ? await getPondDOAMByFarmId(tz, currentDate, allPondIds) : [];

        const doLookupMap = {};
        doResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                do: pmDo ? pmDo.lastValue : amDo ? amDo.lastValue : '-',
                temp: pmDo ? pmDo.lastTemp : amDo ? amDo.lastTemp : '-'
            };
        });

        const classifyMetrics = (doValue, tempValue) => ({
            doNormal: doValue >= 4 && doValue < 15,
            doModerate: doValue >= 1.9 && doValue < 4,
            doLow: doValue > 0 && doValue < 1.9,
            noDo: doValue === '-',
            doErr: doValue >= 15 || doValue <= 0,
            tempNormal: tempValue >= 28 && tempValue <= 32,
            tempLow: tempValue < 28 || tempValue > 32,
            noTemp: tempValue === '-'
        });

        const fmt = (val) => {
            if (val === '' || val === undefined || val === null) return '';
            const num = Number(val);
            if (isNaN(num)) return val;
            return Math.round(num * 100) / 100;
        };

        const results = {};

        farmIds.forEach(farmId => {
            const ponds = pondsByFarm.get(farmId) || {};
            const pondIds = Object.keys(ponds);

            if (pondIds.length === 0) {
                results[farmId] = {
                    farmName: farmNameById.get(farmId) || null,
                    farmLevel: { AM: {}, PM: {} },
                    sectorLevel: {}
                };
                return;
            }

            const farmLevel = {
                doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
                noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
                tempLowPonds: 0, noTempPonds: 0, totalPonds: 0
            };
            const sectorMetrics = {};

            pondIds.forEach(pondId => {
                const pondInfo = ponds[pondId];
                const doData = doLookupMap[pondId] || { do: '-', temp: '-' };

                if (!sectorMetrics[pondInfo.sectorId]) {
                    sectorMetrics[pondInfo.sectorId] = {
                        sectorName: pondInfo.sectorName,
                        maxDoc: pondInfo.doc || 0,
                        doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
                        noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
                        tempLowPonds: 0, noTempPonds: 0, totalPonds: 0,
                        minDo: null, maxDo: null
                    };
                }

                const targetSector = sectorMetrics[pondInfo.sectorId];

                if (pondInfo.doc && pondInfo.doc > targetSector.maxDoc) {
                    targetSector.maxDoc = pondInfo.doc;
                }

                const doValue = doData.do;
                if (doValue !== '-' && doValue !== null && doValue !== undefined) {
                    if (targetSector.minDo === null || doValue < targetSector.minDo) {
                        targetSector.minDo = fmt(doValue);
                    }
                    if (targetSector.maxDo === null || doValue > targetSector.maxDo) {
                        targetSector.maxDo = fmt(doValue);
                    }
                }

                const metrics = classifyMetrics(doData.do, doData.temp);

                if (metrics.doNormal) { farmLevel.doNormalPonds++; targetSector.doNormalPonds++; }
                if (metrics.doModerate) { farmLevel.doModeratePonds++; targetSector.doModeratePonds++; }
                if (metrics.doLow) { farmLevel.doLowPonds++; targetSector.doLowPonds++; }
                if (metrics.noDo) { farmLevel.noDoPonds++; targetSector.noDoPonds++; }
                if (metrics.doErr) { farmLevel.doErr++; targetSector.doErr++; }
                if (metrics.tempNormal) { farmLevel.tempNormalPonds++; targetSector.tempNormalPonds++; }
                if (metrics.tempLow) { farmLevel.tempLowPonds++; targetSector.tempLowPonds++; }
                if (metrics.noTemp) { farmLevel.noTempPonds++; targetSector.noTempPonds++; }

                farmLevel.totalPonds++;
                targetSector.totalPonds++;
            });

            results[farmId] = {
                farmName: farmNameById.get(farmId) || null,
                farmLevel,
                sectorLevel: sectorMetrics
            };
        });

        return results;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


// Same per-farm/per-pond aggregation as getDOMetricsForFarmsFromDB, but each
// sector also retains its own ponds list (pondId, pondName, doc, do, temp).
export const getDOMetricsForFarmsWithPondsFromDB = async (tz, farmIds) => {
    try {
        const pondRecords = await getPondCropDetailsByFarmIds(farmIds);

        const farmNameById = new Map();
        const pondsByFarm = new Map(farmIds.map(farmId => [farmId, {}]));

        pondRecords.forEach(record => {
            const farmId = record.get('farmId');
            if (!farmNameById.has(farmId)) farmNameById.set(farmId, record.get('farmName'));
            if (!pondsByFarm.has(farmId)) pondsByFarm.set(farmId, {});
            pondsByFarm.get(farmId)[record.get('pondId')] = {
                pondName: record.get('pondName'),
                cropId: record.get('cropId'),
                doc: record.get('doc'),
                sectorId: record.get('sectorId'),
                sectorName: record.get('sectorName')
            };
        });

        const allPondIds = pondRecords.map(r => r.get('pondId'));

        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz });
        const doResults = allPondIds.length > 0 ? await getPondDOAMByFarmId(tz, currentDate, allPondIds) : [];

        const doLookupMap = {};
        doResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                do: pmDo ? pmDo.lastValue : amDo ? amDo.lastValue : '-',
                temp: pmDo ? pmDo.lastTemp : amDo ? amDo.lastTemp : '-'
            };
        });

        const classifyMetrics = (doValue, tempValue) => ({
            doNormal: doValue >= 4 && doValue < 15,
            doModerate: doValue >= 1.9 && doValue < 4,
            doLow: doValue > 0 && doValue < 1.9,
            noDo: doValue === '-',
            doErr: doValue >= 15 || doValue <= 0,
            tempNormal: tempValue >= 28 && tempValue <= 32,
            tempLow: tempValue < 28 || tempValue > 32,
            noTemp: tempValue === '-'
        });

        const fmt = (val) => {
            if (val === '' || val === undefined || val === null) return '';
            const num = Number(val);
            if (isNaN(num)) return val;
            return Math.round(num * 100) / 100;
        };

        const results = {};

        farmIds.forEach(farmId => {
            const ponds = pondsByFarm.get(farmId) || {};
            const pondIds = Object.keys(ponds);

            if (pondIds.length === 0) {
                results[farmId] = {
                    farmName: farmNameById.get(farmId) || null,
                    farmLevel: { AM: {}, PM: {} },
                    sectors: []
                };
                return;
            }

            const farmLevel = {
                doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
                noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
                tempLowPonds: 0, noTempPonds: 0, totalPonds: 0
            };
            const sectorMetrics = {};

            pondIds.forEach(pondId => {
                const pondInfo = ponds[pondId];
                const doData = doLookupMap[pondId] || { do: '-', temp: '-' };
                const sectorId = pondInfo.sectorId;

                if (!sectorMetrics[sectorId]) {
                    sectorMetrics[sectorId] = {
                        sectorId,
                        sectorName: pondInfo.sectorName,
                        maxDoc: pondInfo.doc || 0,
                        doNormalPonds: 0, doModeratePonds: 0, doLowPonds: 0,
                        noDoPonds: 0, doErr: 0, tempNormalPonds: 0,
                        tempLowPonds: 0, noTempPonds: 0, totalPonds: 0,
                        minDo: null, maxDo: null,
                        ponds: []
                    };
                }

                const targetSector = sectorMetrics[sectorId];

                if (pondInfo.doc && pondInfo.doc > targetSector.maxDoc) {
                    targetSector.maxDoc = pondInfo.doc;
                }

                const doValue = doData.do;
                if (doValue !== '-' && doValue !== null && doValue !== undefined) {
                    if (targetSector.minDo === null || doValue < targetSector.minDo) {
                        targetSector.minDo = fmt(doValue);
                    }
                    if (targetSector.maxDo === null || doValue > targetSector.maxDo) {
                        targetSector.maxDo = fmt(doValue);
                    }
                }

                const metrics = classifyMetrics(doData.do, doData.temp);

                if (metrics.doNormal) { farmLevel.doNormalPonds++; targetSector.doNormalPonds++; }
                if (metrics.doModerate) { farmLevel.doModeratePonds++; targetSector.doModeratePonds++; }
                if (metrics.doLow) { farmLevel.doLowPonds++; targetSector.doLowPonds++; }
                if (metrics.noDo) { farmLevel.noDoPonds++; targetSector.noDoPonds++; }
                if (metrics.doErr) { farmLevel.doErr++; targetSector.doErr++; }
                if (metrics.tempNormal) { farmLevel.tempNormalPonds++; targetSector.tempNormalPonds++; }
                if (metrics.tempLow) { farmLevel.tempLowPonds++; targetSector.tempLowPonds++; }
                if (metrics.noTemp) { farmLevel.noTempPonds++; targetSector.noTempPonds++; }

                farmLevel.totalPonds++;
                targetSector.totalPonds++;

                targetSector.ponds.push({
                    pondId,
                    pondName: pondInfo.pondName,
                    doc: pondInfo.doc || 0,
                    do: fmt(doData.do),
                    temp: fmt(doData.temp)
                });
            });

            results[farmId] = {
                farmName: farmNameById.get(farmId) || null,
                farmLevel,
                sectors: Object.values(sectorMetrics)
            };
        });

        return results;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// Multi-farm version of getPondDOMetricsBySectorFromDB: ponds are grouped
// under each of the farm's sectors instead of requiring a single sectorId.
export const getPondDOMetricsBySectorForFarmsFromDB = async (farmIds, tz) => {
    try {
        const pondRecords = await getPondCropDetailsByFarmIds(farmIds);

        const farmNameById = new Map();
        const pondsByFarm = new Map(farmIds.map(farmId => [farmId, {}]));

        pondRecords.forEach(record => {
            const farmId = record.get('farmId');
            if (!farmNameById.has(farmId)) farmNameById.set(farmId, record.get('farmName'));
            if (!pondsByFarm.has(farmId)) pondsByFarm.set(farmId, {});
            pondsByFarm.get(farmId)[record.get('pondId')] = {
                pondName: record.get('pondName'),
                doc: record.get('doc'),
                sectorId: record.get('sectorId'),
                sectorName: record.get('sectorName')
            };
        });

        const allPondIds = pondRecords.map(r => r.get('pondId'));

        const currentDate = new Date().toLocaleDateString('en-CA', { timeZone: tz || "Asia/Kolkata" });
        const doResults = allPondIds.length > 0 ? await getPondDOAMByFarmId(tz || "Asia/Kolkata", currentDate, allPondIds) : [];

        const doLookupMap = {};
        doResults.forEach(pondDo => {
            const amDo = pondDo.dos.find(d => d.meridiem === 'AM');
            const pmDo = pondDo.dos.find(d => d.meridiem === 'PM');
            doLookupMap[pondDo.pondId] = {
                do: pmDo ? pmDo.lastValue : amDo ? amDo.lastValue : '-',
                temp: pmDo ? pmDo.lastTemp : amDo ? amDo.lastTemp : '-'
            };
        });

        const results = {};

        farmIds.forEach(farmId => {
            const ponds = pondsByFarm.get(farmId) || {};
            const pondIds = Object.keys(ponds);

            const sectorMap = {};
            pondIds.forEach(pondId => {
                const pondInfo = ponds[pondId];
                const doData = doLookupMap[pondId] || { do: '-', temp: '-' };
                const sectorId = pondInfo.sectorId;

                if (!sectorMap[sectorId]) {
                    sectorMap[sectorId] = {
                        sectorId,
                        sectorName: pondInfo.sectorName,
                        ponds: []
                    };
                }

                sectorMap[sectorId].ponds.push({
                    pondId,
                    pondName: pondInfo.pondName,
                    doc: pondInfo.doc || 0,
                    do: doData.do,
                    temp: doData.temp
                });
            });

            results[farmId] = {
                farmName: farmNameById.get(farmId) || null,
                sectors: Object.values(sectorMap)
            };
        });

        return results;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const get3DayWaterExchangeFromDB = async (tz, farmId, date) => {
    try {
        let sql = `
        SELECT
            pond_id as "pondId",
            pond_name as "pondName",
            MAX(CASE WHEN date = $2::date THEN water_exchange END) as "todayWE",
            MAX(CASE WHEN date = $2::date - interval '1 day' THEN water_exchange END) as "prevWE",
            MAX(CASE WHEN date = $2::date - interval '2 days' THEN water_exchange END) as "prevPrevWE"
        FROM bo.pond_observations
        WHERE farm_id = $1
          AND date >= $2::date - interval '2 days'
          AND date <= $2::date
        GROUP BY pond_id, pond_name
        ORDER BY pond_name;
        `;
        let result = await pool.query(sql, [farmId, date])
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const get3DayWaterLevelDropFromDB = async (farmId, date) => {
    try {
        const sql = `
        SELECT
            area_id AS "pondId",
            area_name AS "pondName",
            CAST(to_timestamp(open_epoch)::date AS varchar) AS "sessionDate",
            SUM(ABS(open_water_level - closed_water_level)) AS "waterLevelDrop"
        FROM iot.waterexchange_sessions
        WHERE gate_type = 'Outlet'
          AND area_type = 'Pond'
          AND farm_id = $1
          AND to_timestamp(open_epoch) >= ($2::date - interval '2 days')::timestamp
          AND to_timestamp(open_epoch) < ($2::date + interval '1 day')::timestamp
        GROUP BY area_id, area_name, to_timestamp(open_epoch)::date
        ORDER BY area_name;
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const get3DayWaterLevelDropPivotFromDB = async (farmId, date) => {
    try {
        const sql = `
        WITH outlet_data AS (
            SELECT
                area_id,
                area_name,
                to_timestamp(open_epoch)::date as session_date,
                SUM(ABS(open_water_level - closed_water_level)) AS water_level_drop
            FROM iot.waterexchange_sessions
            WHERE gate_type = 'Outlet'
              AND area_type = 'Pond'
              AND farm_id = $1
              AND to_timestamp(open_epoch) >= ($2::date - interval '2 days')::timestamp
              AND to_timestamp(open_epoch) < ($2::date + interval '1 day')::timestamp
            GROUP BY area_id, area_name, to_timestamp(open_epoch)::date
        ),
        inlet_data AS (
            SELECT DISTINCT
                area_id,
                area_name,
                to_timestamp(open_epoch)::date as session_date
            FROM iot.waterexchange_sessions
            WHERE gate_type = 'Inlet'
              AND area_type = 'Pond'
              AND farm_id = $1
              AND to_timestamp(open_epoch) >= ($2::date - interval '2 days')::timestamp
              AND to_timestamp(open_epoch) < ($2::date + interval '1 day')::timestamp
        ),
        combined AS (
            SELECT area_id, area_name, session_date FROM outlet_data
            UNION
            SELECT area_id, area_name, session_date FROM inlet_data
        )
        SELECT
            c.area_id as "pondId",
            c.area_name as "pondName",
            MAX(CASE WHEN c.session_date = $2::date THEN o.water_level_drop END) as "todayWE",
            MAX(CASE WHEN c.session_date = $2::date - interval '1 day' THEN o.water_level_drop END) as "prevWE",
            MAX(CASE WHEN c.session_date = $2::date - interval '2 days' THEN o.water_level_drop END) as "prevPrevWE",
            BOOL_OR(CASE WHEN c.session_date = $2::date AND i.area_id IS NOT NULL AND o.area_id IS NULL THEN true ELSE false END) as "todayInlet",
            BOOL_OR(CASE WHEN c.session_date = $2::date - interval '1 day' AND i.area_id IS NOT NULL AND o.area_id IS NULL THEN true ELSE false END) as "prevInlet",
            BOOL_OR(CASE WHEN c.session_date = $2::date - interval '2 days' AND i.area_id IS NOT NULL AND o.area_id IS NULL THEN true ELSE false END) as "prevPrevInlet"
        FROM combined c
        LEFT JOIN outlet_data o ON c.area_id = o.area_id AND c.session_date = o.session_date
        LEFT JOIN inlet_data i ON c.area_id = i.area_id AND c.session_date = i.session_date
        GROUP BY c.area_id, c.area_name
        ORDER BY c.area_name;
        `;
        let result = await pool.query(sql, [farmId, date])
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}