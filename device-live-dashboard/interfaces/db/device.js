import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
import neo4j from 'neo4j-driver';
import { nanoid } from 'nanoid';
export const createNetworkLogToDB = async (epoch, deviceId, serverIp, rssi, resetReason, epochDate, serverPort, routerMac, localIp, reasonForLog, ssid) => {
    try {
        let sql = `
        insert into iot.network_log(device_id, server_ip, epoch, rssi, reset_reason, epoch_date,server_port,router_mac,local_ip,reason_forlog,ssid)
        values('${deviceId}','${serverIp}',${epoch},${rssi},'${resetReason}','${epochDate}',${serverPort},'${routerMac}','${localIp}',${reasonForLog},'${ssid}');
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getLatestNetworlogsFromDB = async (deviceId, startDate, endDate) => {
    try {
        let sql = `
        select device_id AS "deviceId",server_ip as "serverIp",epoch,rssi,reset_reason  "resetReason",epoch_date as "epochDate",server_port AS "serverPort",router_mac AS "routerMac",local_ip AS "localIp",reason_forlog AS "reasonForLog",ssid from iot.network_log where device_id='${deviceId}' and epoch_date>='${startDate}' and epoch_date<'${endDate}' order by epoch_date desc;
        `;
        return await pool.query(sql, [])
    } catch (error) {
        throw error;
    }
    finally {
    }
}

// Socket status row the IoT server (port 5000) keeps for a device on this server (deviceid is the PK)
export const getDeviceConnectionStatusFromDB = async (deviceId) => {
    try {
        let sql = `
        select deviceid AS "deviceId", isonline AS "isOnline", connectedat AS "connectedAt", disconnectedat AS "disconnectedAt"
        from dc.devicestatus where deviceid = $1;
        `;
        let result = await pool.query(sql, [deviceId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// Every device in dc.devicestatus with its mapped hierarchy (one row per map row; a device may have none)
export const getDeviceStatusWithHierarchyFromDB = async () => {
    try {
        let sql = `
        SELECT
            d.deviceid       AS "deviceId",
            d.type           AS "deviceType",
            d.fwversion      AS "fwVersion",
            d.isonline       AS "online",
            d.connectedat    AS "connectedAt",
            d.disconnectedat AS "disconnectedAt",
            h.farm_id, h.farm_name,
            h.sector_id, h.sector_name,
            h.pond_id, h.pond_name,
            h.zone_id, h.zone_name,
            h.location_id, h.location_name
        FROM dc.devicestatus d
        LEFT JOIN dc.device_hierarchy_map h ON h.device_id = d.deviceid;
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// fdc_fw_version / motor_type off each feeder's last packet within the trailing window
export const getFeederLatestReadingsFromDB = async (days = 3) => {
    try {
        let sql = `
        SELECT DISTINCT ON (device_id)
            device_id      AS "deviceId",
            fdc_fw_version AS "fdcFwVersion",
            motor_type     AS "motorType",
            epoch_date     AS "lastPacketAt"
        FROM iot.feeder_readings
        WHERE epoch_date >= NOW() - make_interval(days => $1::int)
        ORDER BY device_id, epoch_date DESC;
        `;
        let result = await pool.query(sql, [days]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// Duplicate check + replace in one query for any device type: the device under (<X>Location {id})-[:HAS]-> is only
// updated when no node (any label) already has deviceId.
// existing = nodes holding deviceId (case-insensitive) with their location/pond/farm (null when the node isn't under one);
// replaced = devices updated (empty if duplicate or no device)
export const replaceDeviceIdByLocationIdToDB = async (locationId, deviceId) => {
    const session = driver.session()
    try {
        let query = `
        OPTIONAL MATCH (d) WHERE toUpper(d.deviceId) = toUpper($deviceId)
        OPTIONAL MATCH (dLoc)-[:HAS]->(d) WHERE any(l IN labels(dLoc) WHERE l ENDS WITH 'Location')
        OPTIONAL MATCH (p:Pond)-[pr*1..2]->(dLoc) WHERE all(r IN pr WHERE type(r) ENDS WITH '_CONTAINS')
        OPTIONAL MATCH (frm:Farm)-[fr*1..5]->(d) WHERE all(r IN fr WHERE type(r) ENDS WITH '_CONTAINS' OR type(r) = 'HAS')
        WITH d, head(collect(dLoc)) AS dLoc, head(collect(p)) AS p, head(collect(frm)) AS frm
        WITH collect(CASE WHEN d IS NULL THEN null ELSE d {.id, .name, labels: labels(d),
            locationId: dLoc.id, locationName: dLoc.name, pondId: p.id, pondName: p.name, farmId: frm.id, farmName: frm.name} END) AS existing
        OPTIONAL MATCH (loc {id: $locationId})-[:HAS]->(dev)
        WHERE any(l IN labels(loc) WHERE l ENDS WITH 'Location')
        WITH existing, loc, dev, dev.deviceId AS oldDeviceId
        FOREACH (_ IN CASE WHEN size(existing) = 0 AND dev IS NOT NULL THEN [1] ELSE [] END | SET dev.deviceId = $deviceId)
        RETURN existing, dev.id AS id, dev.name AS name, labels(dev)[0] AS deviceType, labels(loc)[0] AS locationType, oldDeviceId
        `;
        let result = await session.run(query, { locationId, deviceId });
        const existing = result.records[0]?.get('existing') || [];
        const replaced = existing.length > 0 ? [] : result.records
            .filter(r => r.get('id') !== null)
            .map(r => ({ id: r.get('id'), name: r.get('name'), deviceType: r.get('deviceType'), locationType: r.get('locationType'), oldDeviceId: r.get('oldDeviceId'), deviceId }));
        return { existing, replaced };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const insertBulkMonitoringAlertsToDB = async (data, insertAsResolved = false) => {
    try {
        let sql;
        if (insertAsResolved) {
            sql = `
            insert into bo.monitoring_alerts(device_id, sensor_type, sensor_location_id, sensor_location, farm_id, farm_name, pond_id, pond_name, fault_group, fault_cause, fault_occurred_at, category, sub_category, fault_value, is_resolved, fault_resolved_at, resolved_by)
            VALUES`+ data.map(x => {
                return `('${x.deviceId}','${x.sensorType}','${x.sensorLocationId}','${x.sensorLocationName}','${x.farmId}','${x.farmName}','${x.pondId}','${x.pondName}','${x.faultGroup}','${x.faultCause}','${x.faultOccurredAt}','${x.category}','${x.subCategory}', '${x.faultValue}', true, '${x.faultOccurredAt}', 'Automatic')`;
            }).join(',');
        } else {
            sql = `
            insert into bo.monitoring_alerts(device_id, sensor_type, sensor_location_id, sensor_location, farm_id, farm_name, pond_id, pond_name, fault_group, fault_cause, fault_occurred_at, category, sub_category, fault_value)
            VALUES`+ data.map(x => {
                return `('${x.deviceId}','${x.sensorType}','${x.sensorLocationId}','${x.sensorLocationName}','${x.farmId}','${x.farmName}','${x.pondId}','${x.pondName}','${x.faultGroup}','${x.faultCause}','${x.faultOccurredAt}','${x.category}','${x.subCategory}', '${x.faultValue}')`;
            }).join(',');
        }
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
    }
}

export const resolveBulkMonitoringAlertsToDB = async (data) => {
    try {
        let sql = ''
        for(const item of data) {
            sql += `
                update bo.monitoring_alerts set is_resolved=true,fault_resolved_at=current_timestamp,resolved_by='Automatic' where is_resolved=false and sensor_location_id='${item.sensorLocationId}' and category='${item.category}' and sub_category='${item.subCategory}';
            `;
        }
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
    }
}

export const getHydrophoneDetailsByDeviceIdsFromDB = async (deviceIds) => {
    const session = driver.session()
    try {
        let query = `
             MATCH(hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm) 
            where hp.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]      
            return {deviceId:hp.deviceId,hpl:hpl.id,hplName:hpl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name}
              `;

        let result = await session.run(query, {});
        return result.records.map(record => {
            const { hpl, hplName, pondId, pondName, farmId, farmName, deviceId } = record.get(0);
            return {
                hpl,
                hplName,
                pondId,
                pondName,
                farmId,
                farmName,
                deviceId
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getFeederDetailsByDeviceIdsFromDB = async (deviceIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where f.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]      
            return {deviceId:f.deviceId,locationId:fl.id,locationName:fl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name} 
            UNION ALL
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where f.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]      
            return {deviceId:f.deviceId,locationId:fl.id,locationName:fl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name} 
             `;

        let result = await session.run(query, {});
        return result.records.map(record => {
            const { locationId, locationName, pondId, pondName, farmId, farmName, deviceId } = record.get(0);
            return {
                locationId,
                locationName,
                pondId,
                pondName,
                farmId,
                farmName,
                deviceId
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getFeederDetailsByLocationsIdsFromDB = async (locationIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where fl.id in [${locationIds.map(x => `\"${x}\"`).join(',')}] AND (fl.status IS NULL OR fl.status <> 'Inactive')
            return {locationId:fl.id,locationName:fl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name,timezone:coalesce(frm.timezone,'UTC'),deviceId:f.deviceId}
            UNION ALL
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where fl.id in [${locationIds.map(x => `\"${x}\"`).join(',')}] AND (fl.status IS NULL OR fl.status <> 'Inactive')
            return {locationId:fl.id,locationName:fl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name,timezone:coalesce(frm.timezone,'UTC'),deviceId:f.deviceId}
             `;

        let result = await session.run(query, {});
        return result.records.map(record => {
            const { locationId, locationName, pondId, pondName, farmId, farmName, timezone, deviceId } = record.get(0);
            return {
                locationId,
                locationName,
                pondId,
                pondName,
                farmId,
                farmName,
                timezone,
                deviceId,
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const markFeederLocationsActiveByPondIdFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl1:FeederLocation)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl2:FeederLocation)
            WITH collect(fl1) + collect(fl2) AS locations
            UNWIND locations AS fl
            WITH fl WHERE fl IS NOT NULL AND fl.status = 'Inactive'
            REMOVE fl.status
            SET fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { pondId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markFeederLocationsInactiveByPondIdFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl1:FeederLocation)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl2:FeederLocation)
            WITH collect(fl1) + collect(fl2) AS locations
            UNWIND locations AS fl
            WITH fl WHERE fl IS NOT NULL
            SET fl.status = 'Inactive', fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { pondId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markFeederLocationsActiveByZoneIdFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(fl:FeederLocation)
            WHERE fl.status = 'Inactive'
            REMOVE fl.status
            SET fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markFeederLocationsInactiveByZoneIdFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(fl:FeederLocation)
            SET fl.status = 'Inactive', fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationsActiveByPondIdFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(hpl1:HydrophoneLocation)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(hpl2:HydrophoneLocation)
            WITH collect(hpl1) + collect(hpl2) AS locations
            UNWIND locations AS hpl
            WITH hpl WHERE hpl IS NOT NULL AND hpl.status = 'Inactive'
            REMOVE hpl.status
            SET hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { pondId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationsInactiveByPondIdFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id: $pondId})
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(hpl1:HydrophoneLocation)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(hpl2:HydrophoneLocation)
            WITH collect(hpl1) + collect(hpl2) AS locations
            UNWIND locations AS hpl
            WITH hpl WHERE hpl IS NOT NULL
            SET hpl.status = 'Inactive', hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { pondId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationsActiveByZoneIdFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            WHERE hpl.status = 'Inactive'
            REMOVE hpl.status
            SET hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationsInactiveByZoneIdFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            SET hpl.status = 'Inactive', hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { zoneId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

// Returns feeder device + farm scheduling context for the given feeder location ids,
// regardless of the location's active/inactive status (used right after a status flip
// to decide whether a routine-config push is needed).
export const getFeederRoutineConfigTargetsByLocationIdsFromDB = async (locationIds) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)
            WHERE fl.id IN $locationIds
            MATCH (fl)<-[:FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS|ZONE_CONTAINS*1..6]-(frm:Farm)
            RETURN fl.id AS locationId, f.deviceId AS deviceId,
                   coalesce(frm.timezone, 'UTC') AS timezone,
                   coalesce(frm.resetTime, 0) AS resetTime
        `;
        const result = await session.run(query, { locationIds });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            deviceId: record.get('deviceId'),
            timezone: record.get('timezone'),
            resetTime: record.get('resetTime') || 0,
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markFeederLocationActiveByLocationIdFromDB = async (locationId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (fl:FeederLocation {id: $locationId})
            WHERE fl.status = 'Inactive'
            REMOVE fl.status
            SET fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { locationId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markFeederLocationInactiveByLocationIdFromDB = async (locationId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (fl:FeederLocation {id: $locationId})
            SET fl.status = 'Inactive', fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { locationId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationActiveByLocationIdFromDB = async (locationId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (hpl:HydrophoneLocation {id: $locationId})
            WHERE hpl.status = 'Inactive'
            REMOVE hpl.status
            SET hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { locationId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const markHydrophoneLocationInactiveByLocationIdFromDB = async (locationId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (hpl:HydrophoneLocation {id: $locationId})
            SET hpl.status = 'Inactive', hpl.updatedAt = datetime()
            RETURN hpl.id AS locationId, hpl.name AS locationName
        `;
        const result = await session.run(query, { locationId });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getDoDetailsByDeviceIdsFromDB = async (deviceIds) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(d:DO)<-[:COMMONDEVICES_CONTAINS]-(:CommonDevices)<-[:SECTOR_CONTAINS]-(:Sector)<-[:SECTOR_CONTAINS]->(p:Pond)
            MATCH (Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where d.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]      
            return {deviceId:d.deviceId,locationId:"commonDevice",pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name} 
            UNION ALL
            MATCH (d:DO)<-[:HAS]-(dl:DoLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where d.deviceId in [${deviceIds.map(x => `\"${x}\"`).join(',')}]      
            return {deviceId:d.deviceId,locationId:dl.id,locationName:dl.name,pondId:p.id,pondName:p.name,farmId:frm.id,farmName:frm.name} 
          
             `;

        let result = await session.run(query, {});
        return result.records.map(record => {
            const { locationId, locationName, pondId, pondName, farmId, farmName, deviceId } = record.get(0);
            return {
                locationId,
                locationName,
                pondId,
                pondName,
                farmId,
                farmName,
                deviceId
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getCronJobLastRun = async (job) => {
    try {
        let sql = `
        select last_run_at from bo.cron_job_last_run where name='${job}' limit 1;
        `;
        const result = await pool.query(sql, []);
        if (result.rows.length > 0) {
            return result.rows[0]["last_run_at"];
        }
        let date = new Date();
        date.setMinutes(date.getMinutes() - 15);
        return date.toISOString();
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const updateCronJobLastRun = async (job, lastRunAt) => {
    try {
        let sql = `
        update bo.cron_job_last_run set last_run_at='${lastRunAt}' where name='${job}';
        `;
        await pool.query(sql, []);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const bulkInsertFaultsToDB = async (data) => {
    try {
        let sql = `
        insert into bo.sensor_faults(sensor_type,device_id,location_id,fault_code,fault_state,epoch,epoch_date,is_reboot,fdc_fault)
        VALUES` + data.map(x => {
            return `('${x.sensorType}','${x.deviceId}','${x.locationId}','${x.faultCode}','${x.faultState}','${x.epoch}','${x.epochDate}','${x.isReboot}','${x.fdcFault}')`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getFarmsByTimezone = async (timezone) => {
    const session = driver.session();
    try {
        let result = await session.run(`
            MATCH (f:Farm)
            WHERE f.timezone = $timezone
            RETURN f.id as farmId, f.name as farmName, f.timezone as timezone
        `, { timezone });

        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
            timezone: r.get('timezone') || timezone
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getPondsInTimeZoneFromDB = async (timezone) => {
    const session = driver.session()
    try {
        let query = `
                MATCH(f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                where f.timezone="${timezone}"	 
                RETURN {pondId:p.id,pondName:p.name,farmId:p.farm_id,farmName:p.farm_name,sectorId:p.sector_id,sectorName:p.sector_name}
        `;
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

export const getDevicesByFarmIdFromDB = async (farmId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where frm.id = "${farmId}"
            return f.deviceId as deviceId, p.name as pondName, "Feeder" as deviceType, p.id as pondId
            UNION ALL
            MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where frm.id = "${farmId}"
            return f.deviceId as deviceId, p.name as pondName, "Feeder" as deviceType, p.id as pondId
            UNION ALL
            MATCH(h:Hydrophone)<-[:HAS]-(hl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            where frm.id = "${farmId}"
            return h.deviceId as deviceId, p.name as pondName, "Feedmon" as deviceType, p.id as pondId
        `;

        let result = await session.run(query, {});
        return result.records.map(record => ({
            deviceId: record.get('deviceId'),
            pondName: record.get('pondName'),
            deviceType: record.get('deviceType'),
            pondId: record.get('pondId'),
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}
const removeNullFields = (value) => {
    if (Array.isArray(value)) {
        return value
            .filter(item => item !== null && item !== undefined)
            .map(removeNullFields);
    }

    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([, item]) => item !== null && item !== undefined)
                .map(([key, item]) => [key, removeNullFields(item)])
        );
    }

    return value;
};

const parseJsonArray = (value) => {
    if (Array.isArray(value)) {
        return value;
    }

    if (typeof value !== 'string' || !value.trim()) {
        return [];
    }

    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        logger.error(`Failed to parse access JSON: ${error.message}`);
        return [];
    }
};

const uniqueAccessItems = (items, idKey, nameKey) => {
    const seen = new Set();

    return items.filter(item => {
        if (!item) return false;
        const key = item[idKey] || item[nameKey] || JSON.stringify(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const normalizeNeo4jValue = (value) => {
    if (neo4j.isInt(value)) {
        return value.toNumber();
    }

    if (Array.isArray(value)) {
        return value.map(normalizeNeo4jValue);
    }

    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, normalizeNeo4jValue(item)])
        );
    }

    return value;
};

const getTimezoneOffsetMinutes = (timezone) => {
    if (!timezone) return null;

    try {
        const now = new Date();
        const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
        const timezoneDate = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
        return Math.round((timezoneDate - utcDate) / 60000);
    } catch (error) {
        logger.error(`Error calculating timezone offset for ${timezone}: ${error.message}`);
        return null;
    }
};

const createDisplayDeviceInBackground = async (displayDeviceId) => {
    const session = driver.session();

    try {
        const createTime = Math.floor(Date.now() / 1000);
        const deviceId = String(displayDeviceId);

        await session.run(`
            MATCH (dds:DisplayDevices)
            MERGE (d:DisplayDevice {deviceId: $deviceId})
            ON CREATE SET
                d.id = $id,
                d.deviceType = $deviceType,
                d.createTime = $createTime,
                d.createdAt = datetime()
            MERGE (dds)-[:DISPLAY_DEVICES_CONTAINS]->(d)
            RETURN d
        `, {
            id: nanoid(),
            deviceId,
            deviceType: 'Web',
            createTime
        });
    } catch (error) {
        logger.error(error.message);
    } finally {
        await session.close();
    }
};

export const getDisplayDeviceProfileFromDBController = async (request, response) => {
    const session = driver.session();
    const pgClient = await pool.connect();

    try {
        const { displayDeviceId } = request.params;

        if (!displayDeviceId) {
            return response.status(400).send({
                error: 'Display device id is required'
            });
        }

        let query = `
            MATCH (cl:Client)-[:HAS_USER]->(u:User)-[:USER_HAS]->(d:DisplayDevice {deviceId: $displayDeviceId})
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(clientFarm:Farm)
            WITH cl, u, d, collect(clientFarm.id) AS clientFarmIds
            OPTIONAL MATCH (u)-[access:ACCESS_TO]->(f:Farm)
            WHERE f IS NULL OR f.id IN clientFarmIds
            OPTIONAL MATCH (role)-[:ASSIGNED_TO]->(u)
            WITH
                cl, d, u,
                collect(DISTINCT f) AS farmNodes,
                collect(DISTINCT role) AS roleNodes,
                collect(DISTINCT {
                    farmId: f.id,
                    pondAccess: access.pondAccess,
                    sectorAccess: access.sectorAccess
                }) AS farmAccessNodes

            RETURN {
                client: { id: cl.id, name: cl.name },
                farms: [farm IN farmNodes WHERE farm IS NOT NULL | {
                    id: farm.id,
                    name: farm.name,
                    farmtimeZoneOffset: farm.farmtimeZoneOffset,
                    timezone: farm.timezone
                }],
                roles: [role IN roleNodes WHERE role IS NOT NULL | {
                    id: role.id,
                    name: role.name,
                    email: role.email,
                    type: labels(role)[0]
                }],
                user: properties(u),
                deviceAccess: coalesce(u.deviceAccess, []),
                farmAccess: [farmAccess IN farmAccessNodes WHERE farmAccess.farmId IS NOT NULL | farmAccess],
                displayDevice: {
                    id: d.id,
                    deviceId: d.deviceId,
                    serialNumber: d.serialNumber,
                    model: d.model,
                    appVersion: d.appVersion
                }
            } AS profile
        `;

        let result = await session.run(query, { displayDeviceId });

        if (!result.records.length) {
            createDisplayDeviceInBackground(displayDeviceId);

            return response.status(404).send({
                message: `Device with id ${displayDeviceId} not found`
            });
        }

        const profiles = result.records.map(record => removeNullFields(record.get('profile')));
        const uniqueById = (items) => {
            const seen = new Set();
            return items.filter(item => {
                if (!item?.id || seen.has(item.id)) return false;
                seen.add(item.id);
                return true;
            });
        };

        const users = uniqueById(profiles.map(profile => profile.user));
        const roles = uniqueById(profiles.flatMap(profile => profile.roles || []));
        const deviceAccess = [...new Set(profiles.flatMap(profile => profile.deviceAccess || []))];
        const pondAccess = uniqueAccessItems(
            profiles.flatMap(profile => profile.farmAccess || []).flatMap(access => parseJsonArray(access.pondAccess)),
            'pondId',
            'pondName'
        );
        const sectorAccess = uniqueAccessItems(
            profiles.flatMap(profile => profile.farmAccess || []).flatMap(access => parseJsonArray(access.sectorAccess)),
            'sectorId',
            'sectorName'
        );
        const roleIds = roles.map(role => role.id).filter(Boolean);
        const roleActionMap = {};

        if (roleIds.length > 0) {
            const actionQuery = `
                SELECT DISTINCT
                    ram.role_id,
                    sa.action_code
                FROM bo.role_action_mappings ram
                JOIN bo.screen_actions sa ON ram.action_id = sa.id
                WHERE ram.role_id = ANY($1)
                AND ram.is_allowed = true
                ORDER BY ram.role_id, sa.action_code
            `;

            const actionResult = await pgClient.query(actionQuery, [roleIds]);

            actionResult.rows.forEach(row => {
                if (!roleActionMap[row.role_id]) {
                    roleActionMap[row.role_id] = [];
                }
                if (row.action_code) {
                    roleActionMap[row.role_id].push(row.action_code);
                }
            });
        }

        const rolesWithActions = roles.map(role => ({
            ...role,
            actionCodes: roleActionMap[role.id] || []
        }));

        // Group farms by client
        const clientFarmMap = {};
        profiles.forEach(profile => {
            const client = profile.client;
            if (!client || !client.id) return;

            if (!clientFarmMap[client.id]) {
                clientFarmMap[client.id] = {
                    id: client.id,
                    name: client.name,
                    farms: []
                };
            }

            if (profile.farms && Array.isArray(profile.farms)) {
                profile.farms.forEach(farm => {
                    if (farm && farm.id && !clientFarmMap[client.id].farms.find(f => f.id === farm.id)) {
                        const timezone = farm.timezone || '';
                        const storedOffset = normalizeNeo4jValue(farm.farmtimeZoneOffset);
                        clientFarmMap[client.id].farms.push({
                            ...farm,
                            timezone,
                            farmtimeZoneOffset: storedOffset ?? getTimezoneOffsetMinutes(timezone)
                        });
                    }
                });
            }
        });

        const clients = Object.values(clientFarmMap);

        return response.status(200).send(removeNullFields({
            clients,
            displayDevice: profiles[0].displayDevice,
            deviceAccess,
            pondAccess,
            roles: rolesWithActions,
            sectorAccess,
            users
        }));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({
            error: 'Internal server error'
        });
    } finally {
        await session.close();
        pgClient.release();
    }
};

export const getDisplayDeviceProfilesByClientIdFromDBController = async (request, response) => {
    const session = driver.session();
    const pgClient = await pool.connect();

    try {
        const { clientId } = request.params;
        const clientIds = clientId.split(',').map(s => s.trim()).filter(Boolean);

        // Step 1: Get distinct user IDs across all clients
        let userIdsQuery = `
            UNWIND $clientIds AS cid
            MATCH (cl:Client {id: cid})-[:HAS_USER]->(u:User)
            WITH DISTINCT u
            ORDER BY u.name
            RETURN collect(u.id) AS userIds
        `;

        let userIdsResult = await session.run(userIdsQuery, {
            clientIds
        });

        const userIds = userIdsResult.records[0]?.get('userIds') || [];

        if (userIds.length === 0) {
            return response.status(200).send([]);
        }

        // Step 2: Get distinct user details, merging farms/roles/devices across clients
        let query = `
            UNWIND $clientIds AS cid
            MATCH (cl:Client {id: cid})-[:HAS_USER]->(u:User)
            WHERE u.id IN $userIds
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(cf:Farm)
            WITH cl, u, collect(cf.id) AS clientFarmIds
            OPTIONAL MATCH (u)-[access:ACCESS_TO]->(f:Farm)
            WHERE size(clientFarmIds) = 0 OR f.id IN clientFarmIds
            OPTIONAL MATCH (u)-[:USER_HAS]->(d:DisplayDevice)
            OPTIONAL MATCH (role)-[:ASSIGNED_TO]->(u)
            WITH cl, u,
                collect(DISTINCT f) AS farmNodes,
                collect(DISTINCT role) AS roleNodes,
                collect(DISTINCT d) AS displayDeviceNodes,
                collect(DISTINCT {
                    farmId: f.id,
                    pondAccess: access.pondAccess,
                    sectorAccess: access.sectorAccess
                }) AS farmAccessNodes
            RETURN {
                user: properties(u),
                client: { id: cl.id, name: cl.name },
                farms: [farm IN farmNodes WHERE farm IS NOT NULL | { id: farm.id, name: farm.name }],
                deviceAccess: coalesce(u.deviceAccess, []),
                farmAccess: [farmAccess IN farmAccessNodes WHERE farmAccess.farmId IS NOT NULL | farmAccess],
                roles: [role IN roleNodes WHERE role IS NOT NULL | { id: role.id, name: role.name }],
                displayDevices: [d IN displayDeviceNodes WHERE d IS NOT NULL | { id: d.id, deviceId: d.deviceId, name: d.name }]
            } AS userDetail
            ORDER BY userDetail.user.name
        `;

        let result = await session.run(query, { clientIds, userIds });

        const userDetails = result.records.map(r => r.get('userDetail'));

        // Group by user and structure clients with nested farms
        const userMap = {};
        const allRoleIds = new Set();

        userDetails.forEach(detail => {
            const userId = detail.user?.id;
            if (!userId) return;

            if (!userMap[userId]) {
                userMap[userId] = {
                    user: detail.user,
                    clients: {},
                    roles: [],
                    displayDevices: [],
                    deviceAccess: [],
                    pondAccess: [],
                    sectorAccess: []
                };
            }

            if (detail.deviceAccess && Array.isArray(detail.deviceAccess)) {
                detail.deviceAccess.forEach(deviceName => {
                    if (deviceName && !userMap[userId].deviceAccess.includes(deviceName)) {
                        userMap[userId].deviceAccess.push(deviceName);
                    }
                });
            }

            if (detail.farmAccess && Array.isArray(detail.farmAccess)) {
                detail.farmAccess.forEach(access => {
                    userMap[userId].pondAccess.push(...parseJsonArray(access.pondAccess));
                    userMap[userId].sectorAccess.push(...parseJsonArray(access.sectorAccess));
                });
            }

            const client = detail.client;
            if (client && client.id) {
                if (!userMap[userId].clients[client.id]) {
                    userMap[userId].clients[client.id] = {
                        id: client.id,
                        name: client.name,
                        farms: []
                    };
                }

                if (detail.farms && Array.isArray(detail.farms)) {
                    detail.farms.forEach(farm => {
                        if (farm && farm.id && !userMap[userId].clients[client.id].farms.find(f => f.id === farm.id)) {
                            userMap[userId].clients[client.id].farms.push(farm);
                        }
                    });
                }
            }

            if (detail.roles && Array.isArray(detail.roles)) {
                detail.roles.forEach(role => {
                    if (role && role.id && !userMap[userId].roles.find(r => r.id === role.id)) {
                        userMap[userId].roles.push(role);
                        allRoleIds.add(role.id);
                    }
                });
            }

            if (detail.displayDevices && Array.isArray(detail.displayDevices)) {
                detail.displayDevices.forEach(device => {
                    if (device && device.id && !userMap[userId].displayDevices.find(d => d.id === device.id)) {
                        userMap[userId].displayDevices.push(device);
                    }
                });
            }
        });

        // Step 3: Fetch action codes for all role IDs from PostgreSQL
        let roleActionMap = {};
        if (allRoleIds.size > 0) {
            const actionQuery = `
                SELECT DISTINCT
                    ram.role_id,
                    sa.action_code,
                    s.screen_name
                FROM bo.role_action_mappings ram
                JOIN bo.screen_actions sa ON ram.action_id = sa.id
                JOIN bo.screens s ON sa.screen_id = s.id
                WHERE ram.role_id = ANY($1) AND ram.is_allowed = true
                ORDER BY ram.role_id, sa.action_code
            `;

            const actionResult = await pgClient.query(actionQuery, [Array.from(allRoleIds)]);
            
            actionResult.rows.forEach(row => {
                if (!roleActionMap[row.role_id]) {
                    roleActionMap[row.role_id] = [];
                }
                if (row.action_code) {
                    roleActionMap[row.role_id].push(row.action_code);
                }
            });
        }

        const users = Object.values(userMap).map(userData => {
            // Add action codes to each role
            const rolesWithActions = userData.roles.map(role => ({
                ...role,
                actionCodes: roleActionMap[role.id] || []
            }));

            return {
                user: userData.user,
                clients: Object.values(userData.clients),
                deviceAccess: userData.deviceAccess,
                pondAccess: uniqueAccessItems(userData.pondAccess, 'pondId', 'pondName'),
                roles: rolesWithActions,
                sectorAccess: uniqueAccessItems(userData.sectorAccess, 'sectorId', 'sectorName'),
                displayDevices: userData.displayDevices
            };
        });

        return response.status(200).send(removeNullFields(users));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({
            error: 'Internal server error'
        });
    } finally {
        await session.close();
        pgClient.release();
    }
};

export const getFarmNodesByUserIdController = async (request, response) => {
    const session = driver.session();

    try {
        const { userId } = request.params;

        if (!userId) {
            return response.status(400).send({ error: 'userId required' });
        }

        const query = `
            MATCH (u:User {id: $userId})
            MATCH (u)-[:ACCESS_TO]->(farm:Farm)
            WITH DISTINCT farm
            RETURN {
                farmId: farm.id,
                farmName: farm.name,
                farmtimeZoneOffset: coalesce(
                    farm.farmtimeZoneOffset,
                    farm.timeZoneOffset,
                    farm.timezoneOffset,
                    farm.timezone_offset,
                    farm.timezoneoffset
                ),
                timezone: farm.timezone
            } AS farm
            ORDER BY toLower(farm.farmName)
        `;

        const result = await session.run(query, { userId });

        const farms = result.records.map(record => {
            const farm = record.get('farm');
            const timezone = farm.timezone || '';
            const storedOffset = normalizeNeo4jValue(farm.farmtimeZoneOffset);

            return {
                farmId: farm.farmId || '',
                farmName: farm.farmName || '',
                farmtimeZoneOffset: storedOffset ?? getTimezoneOffsetMinutes(timezone),
                timezone
            };
        });

        return response.status(200).send({
            message: 'success',
            count: farms.length,
            data: farms
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const getFarmCropsByFarmIdController = async (request, response) => {
    const session = driver.session();

    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).send({ error: 'farmId required' });
        }

        const query = `
            MATCH (f:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(s:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)<-[:HAS]-(c:Crop)
            RETURN {
                farmId: f.id,
                farmName: f.name,
                sectorId: s.id,
                sectorName: s.name,
                pondId: p.id,
                pondName: p.name,
                crop: properties(c)
            } AS cropDetail
            ORDER BY toLower(p.name), toLower(coalesce(c.name, c.id, ''))
        `;

        const result = await session.run(query, { farmId });
        const cropDetails = result.records.map(record => normalizeNeo4jValue(record.get('cropDetail')));

        return response.status(200).send({
            message: 'success',
            count: cropDetails.length,
            data: cropDetails
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const getRolesByClientIdFromDBController = async (request, response) => {
    const session = driver.session();
    const pgClient = await pool.connect();

    try {
        const { clientId } = request.params;
        const clientIds = clientId.split(',').map(s => s.trim()).filter(Boolean);

        let query = `
            UNWIND $clientIds AS cid
            MATCH (cl:Client {id: cid})
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(cf:Farm)
            WITH cl, collect(cf.id) AS clientFarmIds
            MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(role)
            OPTIONAL MATCH (role)-[:ASSIGNED_TO]->(u:User)-[:ACCESS_TO]->(f:Farm)
            WHERE size(clientFarmIds) = 0 OR f.id IN clientFarmIds
            WITH cl, role, collect(DISTINCT f) AS farmNodes
            RETURN cl.id AS clientId, {
                id: role.id,
                name: role.name,
                labels: labels(role),
                farmCount: size(farmNodes),
                farms: [farm IN farmNodes | { id: farm.id, name: farm.name }]
            } AS role
            ORDER BY clientId, toLower(role.name)
        `;

        let result = await session.run(query, { clientIds });

        const grouped = {};
        const roleIds = new Set();

        result.records.forEach(r => {
            const cid = r.get('clientId');
            if (!grouped[cid]) grouped[cid] = [];
            const role = r.get('role');
            grouped[cid].push(role);
            if (role?.id) {
                roleIds.add(role.id);
            }
        });

        const roleScreenAccessMap = {};
        if (roleIds.size > 0) {
            const screenAccessQuery = `
                SELECT DISTINCT
                    ram.role_id,
                    sa.action_code
                FROM bo.role_action_mappings ram
                JOIN bo.screen_actions sa ON ram.action_id = sa.id
                WHERE ram.role_id = ANY($1)
                AND ram.is_allowed = true
                ORDER BY ram.role_id, sa.action_code
            `;

            const screenAccessResult = await pgClient.query(screenAccessQuery, [Array.from(roleIds)]);

            screenAccessResult.rows.forEach(row => {
                if (!roleScreenAccessMap[row.role_id]) {
                    roleScreenAccessMap[row.role_id] = [];
                }
                if (row.action_code) {
                    roleScreenAccessMap[row.role_id].push(row.action_code);
                }
            });
        }

        const output = clientIds.map(cid => ({
            clientId: cid,
            roles: removeNullFields((grouped[cid] || []).map(role => ({
                ...role,
                screenAccess: roleScreenAccessMap[role.id] || []
            })))
        }));

        return response.status(200).send(output);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({
            error: 'Internal server error'
        });
    } finally {
        await session.close();
    }
};

export const attachClientToUserController = async (request, response) => {
    const session = driver.session();

    try {
        const { clientId, userId } = request.body;

        if (!clientId || !userId) {
            return response.status(400).send({ error: 'clientId, userId required' });
        }

        const query = `
            MATCH (cl:Client {id: $clientId})
            MATCH (u:User {id: $userId})
            MERGE (cl)-[:HAS_USER]->(u)
            WITH cl, u
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(f:Farm)
            WITH cl, u, collect(DISTINCT f) AS farms
            FOREACH (farm IN farms | MERGE (u)-[:ACCESS_TO]->(farm))
            WITH cl, u
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(r)
            WITH cl, u, collect(DISTINCT r) AS roles
            FOREACH (role IN roles | MERGE (role)-[:ASSIGNED_TO]->(u))
            WITH cl, u
            OPTIONAL MATCH (cl)-[:HAS_USER]->(:User)-[:USER_HAS]->(d:DisplayDevice)
            WITH cl, u, collect(DISTINCT d) AS devices
            FOREACH (dev IN devices | MERGE (u)-[:USER_HAS]->(dev))
            RETURN {
                client: { id: cl.id, name: cl.name },
                user: { id: u.id, name: u.name }
            } AS result
        `;

        const result = await session.run(query, { clientId, userId });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Client or User not found' });
        }

        return response.status(200).send(result.records[0].get('result'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignDisplayDeviceToUserController = async (request, response) => {
    const session = driver.session();

    try {
        const { userId, deviceId } = request.body;

        if (!userId || !deviceId) {
            return response.status(400).send({ error: 'userId, deviceId required' });
        }

        const query = `
            MATCH (u:User {id: $userId})
            MATCH (d:DisplayDevice {deviceId: $deviceId})
            OPTIONAL MATCH (:User)-[old:USER_HAS]->(d)
            DELETE old
            MERGE (u)-[:USER_HAS]->(d)
            RETURN {
                user: { id: u.id, name: u.name },
                device: { id: d.id, deviceId: d.deviceId }
            } AS result
        `;

        const result = await session.run(query, { userId, deviceId });

        if (!result.records.length) {
            return response.status(404).send({ error: 'User or DisplayDevice not found' });
        }

        return response.status(200).send(result.records[0].get('result'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignDeviceAccessToUserController = async (request, response) => {
    const session = driver.session();

    try {
        const { userId, devices, deviceNames } = request.body;
        const deviceAccessInput = Array.isArray(devices) ? devices : deviceNames;

        if (!userId || !Array.isArray(deviceAccessInput) || deviceAccessInput.length === 0) {
            return response.status(400).send({ error: 'userId and devices array required' });
        }

        const deviceAccess = deviceAccessInput
            .filter(device => {
                if (typeof device === 'string') return device.trim();
                return device?.deviceName || device?.name || device?.deviceId;
            })
            .map(device => {
                if (typeof device === 'string') {
                    return device.trim();
                }

                return String(device.deviceName || device.name || device.deviceId);
            });

        if (deviceAccess.length === 0) {
            return response.status(400).send({ error: 'devices must contain valid strings or objects' });
        }

        const query = `
            MATCH (u:User {id: $userId})
            SET u.deviceAccess = $deviceAccess,
                u.updatedAt = datetime()
            RETURN {
                userId: u.id,
                userName: u.name,
                deviceAccess: $deviceAccess
            } AS result
        `;

        const result = await session.run(query, {
            userId,
            deviceAccess
        });

        if (!result.records.length) {
            return response.status(404).send({ error: 'User not found' });
        }

        return response.status(200).send(result.records[0].get('result'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
        pgClient.release();
    }
};

export const getFarmsByDisplayDeviceIdFromDBController = async (request, response) => {
    const session = driver.session();

    try {
        const { displayDeviceId } = request.params;

        if (!displayDeviceId) {
            return response.status(400).send({ error: 'displayDeviceId required' });
        }

        const query = `
            MATCH (cl:Client)-[:HAS_USER]->(u:User)-[:USER_HAS]->(d:DisplayDevice {deviceId: $displayDeviceId})
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(clientFarm:Farm)
            WITH d, u, collect(DISTINCT clientFarm.id) AS clientFarmIds
            OPTIONAL MATCH (u)-[:ACCESS_TO]->(f:Farm)
            WHERE f IS NULL OR f.id IN clientFarmIds
            WITH d, collect(DISTINCT f) AS farmNodes
            RETURN {
                displayDeviceId: d.deviceId,
                farms: [farm IN farmNodes WHERE farm IS NOT NULL | { id: farm.id, name: farm.name }]
            } AS result
        `;

        const result = await session.run(query, { displayDeviceId });

        if (!result.records.length) {
            return response.status(404).send({ error: 'DisplayDevice not found' });
        }

        return response.status(200).send(removeNullFields(result.records[0].get('result')));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignFarmsToUserController = async (request, response) => {
    const session = driver.session();

    try {
        const { farmIds, userId, clientId } = request.body;

        if (!Array.isArray(farmIds) || !userId || !clientId) {
            return response.status(400).send({ error: 'farmIds (array), userId, clientId required' });
        }

        const query = `
            MATCH (cl:Client {id: $clientId})-[:HAS_USER]->(u:User {id: $userId})
            WITH cl, u
            UNWIND $farmIds AS fid
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(f:Farm {id: fid})
            WITH cl, u,
                 collect(CASE WHEN f IS NOT NULL THEN f.id END) AS validIds,
                 collect(CASE WHEN f IS NOT NULL THEN { id: f.id, name: f.name } END) AS validFarms
            OPTIONAL MATCH (u)-[r:ACCESS_TO]->(oldFarm:Farm)<-[:FARMS_CONTAINS]-(:Farms)<-[:CLIENT_CONTAINS]-(cl)
            WHERE NOT oldFarm.id IN validIds
            DELETE r
            WITH cl, u, validIds, validFarms
            UNWIND validIds AS vid
            MATCH (cl)-[:CLIENT_CONTAINS]->(:Farms)-[:FARMS_CONTAINS]->(f:Farm {id: vid})
            MERGE (u)-[:ACCESS_TO]->(f)
            WITH u, validFarms
            RETURN u.id AS userId, u.name AS userName,
                   [f IN validFarms WHERE f IS NOT NULL] AS assignedFarms
        `;

        const result = await session.run(query, { clientId, userId, farmIds });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Client or User not found' });
        }

        const rec = result.records[0];
        return response.status(200).send({
            user: { id: rec.get('userId'), name: rec.get('userName') },
            assignedFarms: rec.get('assignedFarms')
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignPondsToUserFarmController = async (request, response) => {
    const session = driver.session();

    try {
        const { userId, farmId, ponds } = request.body;

        if (!userId || !farmId || !Array.isArray(ponds) || ponds.length === 0) {
            return response.status(400).send({ error: 'userId, farmId, and ponds array required' });
        }

        const validPonds = ponds
            .filter(pond => pond?.pondId && pond?.pondName)
            .map(pond => ({
                pondId: String(pond.pondId),
                pondName: String(pond.pondName)
            }));

        if (validPonds.length === 0) {
            return response.status(400).send({ error: 'Each pond must have pondId and pondName' });
        }

        const findPondsQuery = `
            UNWIND $ponds AS pondInput
            OPTIONAL MATCH (farm:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(pond:Pond {id: pondInput.pondId})
            WITH pondInput, farm, pond
            ORDER BY pondInput.pondName
            RETURN
                collect(CASE WHEN pond IS NULL THEN pondInput END) AS invalidPonds,
                collect(CASE WHEN pond IS NOT NULL THEN {
                    farmId: farm.id,
                    farmName: farm.name,
                    pondId: pond.id,
                    pondName: coalesce(pondInput.pondName, pond.name)
                } END) AS matchedPonds
        `;

        const findResult = await session.run(findPondsQuery, { farmId, ponds: validPonds });

        const record = findResult.records[0];
        const invalidPonds = removeNullFields(record.get('invalidPonds') || []);
        const matchedPonds = removeNullFields(record.get('matchedPonds') || []);

        if (matchedPonds.length === 0) {
            return response.status(404).send({
                error: 'No ponds found for the supplied pondIds',
                invalidPonds
            });
        }

        const assignment = {
            farmId,
            farmName: matchedPonds[0].farmName,
            ponds: matchedPonds.map(pond => ({
                pondId: pond.pondId,
                pondName: pond.pondName
            }))
        };

        const assignQuery = `
            MATCH (u:User {id: $userId})-[access:ACCESS_TO]->(farm:Farm {id: $farmId})
            SET access.pondAccess = $pondAccessJson,
                access.updatedAt = datetime()
            RETURN {
                userId: u.id,
                userName: u.name,
                farmId: farm.id,
                farmName: farm.name,
                ponds: $ponds
            } AS assignment
        `;

        const assignResult = await session.run(assignQuery, {
            userId,
            farmId,
            ponds: assignment.ponds,
            pondAccessJson: JSON.stringify(assignment.ponds)
        });

        if (!assignResult.records.length) {
            return response.status(404).send({ error: 'User farm relationship not found' });
        }

        const assignedFarms = assignResult.records.map(row => row.get('assignment'));

        return response.status(200).send({
            message: 'Ponds assigned to user farm relationships successfully',
            userId,
            farmId,
            assignedFarms,
            invalidPonds
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignSectorsToUserFarmController = async (request, response) => {
    const session = driver.session();

    try {
        const { userId, farmId, sectors } = request.body;

        if (!userId || !farmId || !Array.isArray(sectors) || sectors.length === 0) {
            return response.status(400).send({ error: 'userId, farmId, and sectors array required' });
        }

        const validSectors = sectors
            .filter(sector => sector?.sectorId && sector?.sectorName)
            .map(sector => ({
                sectorId: String(sector.sectorId),
                sectorName: String(sector.sectorName)
            }));

        if (validSectors.length === 0) {
            return response.status(400).send({ error: 'Each sector must have sectorId and sectorName' });
        }

        const findSectorsQuery = `
            UNWIND $sectors AS sectorInput
            OPTIONAL MATCH (farm:Farm {id: $farmId})-[:FARM_CONTAINS]->(sector:Sector {id: sectorInput.sectorId})
            WITH sectorInput, farm, sector
            ORDER BY sectorInput.sectorName
            RETURN
                collect(CASE WHEN sector IS NULL THEN sectorInput END) AS invalidSectors,
                collect(CASE WHEN sector IS NOT NULL THEN {
                    farmId: farm.id,
                    farmName: farm.name,
                    sectorId: sector.id,
                    sectorName: coalesce(sectorInput.sectorName, sector.name)
                } END) AS matchedSectors
        `;

        const findResult = await session.run(findSectorsQuery, { farmId, sectors: validSectors });

        const record = findResult.records[0];
        const invalidSectors = removeNullFields(record.get('invalidSectors') || []);
        const matchedSectors = removeNullFields(record.get('matchedSectors') || []);

        if (matchedSectors.length === 0) {
            return response.status(404).send({
                error: 'No sectors found for the supplied sectorIds',
                invalidSectors
            });
        }

        const assignment = {
            farmId,
            farmName: matchedSectors[0].farmName,
            sectors: matchedSectors.map(sector => ({
                sectorId: sector.sectorId,
                sectorName: sector.sectorName
            }))
        };

        const assignQuery = `
            MATCH (u:User {id: $userId})-[access:ACCESS_TO]->(farm:Farm {id: $farmId})
            SET access.sectorAccess = $sectorAccessJson,
                access.updatedAt = datetime()
            RETURN {
                userId: u.id,
                userName: u.name,
                farmId: farm.id,
                farmName: farm.name,
                sectors: $sectors
            } AS assignment
        `;

        const assignResult = await session.run(assignQuery, {
            userId,
            farmId,
            sectors: assignment.sectors,
            sectorAccessJson: JSON.stringify(assignment.sectors)
        });

        if (!assignResult.records.length) {
            return response.status(404).send({ error: 'User farm relationship not found' });
        }

        const assignedFarms = assignResult.records.map(row => row.get('assignment'));

        return response.status(200).send({
            message: 'Sectors assigned to user farm relationships successfully',
            userId,
            farmId,
            assignedFarms,
            invalidSectors
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const createRoleController = async (request, response) => {
    const session = driver.session();

    try {
        const { name, clientId, nodeType } = request.body;

        if (!name || !clientId || !nodeType) {
            return response.status(400).send({ error: 'name, clientId, nodeType required' });
        }

        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(nodeType)) {
            return response.status(400).send({ error: 'invalid nodeType' });
        }

        const query = `
            MATCH (cl:Client {id: $clientId})-[:CLIENT_CONTAINS]->(rs:Roles)
            CREATE (t:Role:\`${nodeType}\` {
                id: $id,
                name: $name,
                createdAt: datetime()
            })
            CREATE (rs)-[:ROLES_CONTAINS]->(t)
            RETURN {
                id: t.id,
                name: t.name,
                labels: labels(t),
                createdAt: t.createdAt
            } AS role
        `;

        const result = await session.run(query, {
            clientId,
            id: nanoid(),
            name
        });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Client not found' });
        }

        return response.status(201).send(result.records[0].get('role'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const deleteRoleController = async (request, response) => {
    const session = driver.session();

    try {
        const { roleId, clientId } = request.params;

        if (!roleId || !clientId) {
            return response.status(400).send({ error: 'roleId, clientId required' });
        }

        const query = `
            MATCH (cl:Client {id: $clientId})-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(t:Tester {id: $roleId})
            WITH t, t.id AS deletedId, t.name AS deletedName
            DETACH DELETE t
            RETURN deletedId, deletedName
        `;

        const result = await session.run(query, { clientId, roleId });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Role not found under this client' });
        }

        return response.status(200).send({
            deleted: true,
            id: result.records[0].get('deletedId'),
            name: result.records[0].get('deletedName')
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const updateRoleNameController = async (request, response) => {
    const session = driver.session();

    try {
        const { roleId } = request.params;
        const { name } = request.body;

        if (!roleId) {
            return response.status(400).send({ error: 'roleId required' });
        }

        if (!name || typeof name !== 'string' || !name.trim()) {
            return response.status(400).send({ error: 'name (non-empty string) required' });
        }

        const query = `
            MATCH (t:Role {id: $roleId})
            SET t.name = $name, t.updatedAt = datetime()
            RETURN t.id AS id, t.name AS name, labels(t) AS labels, t.updatedAt AS updatedAt
        `;

        const result = await session.run(query, { roleId, name: name.trim() });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Role not found' });
        }

        const rec = result.records[0];
        return response.status(200).send({
            id: rec.get('id'),
            name: rec.get('name'),
            labels: rec.get('labels'),
            updatedAt: rec.get('updatedAt')
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const assignUserToRoleController = async (request, response) => {
    const session = driver.session();

    try {
        const { roleIds, userId, clientId } = request.body;

        if (!Array.isArray(roleIds) || roleIds.length === 0 || !userId || !clientId) {
            return response.status(400).send({ error: 'roleIds (array), userId, clientId required' });
        }

        const query = `
            MATCH (cl:Client {id: $clientId})-[:HAS_USER]->(u:User {id: $userId})
            WITH cl, u
            UNWIND $roleIds AS rid
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(t {id: rid})
            WITH cl, u,
                 collect(CASE WHEN t IS NOT NULL THEN t.id END) AS validIds,
                 collect(CASE WHEN t IS NOT NULL THEN { id: t.id, name: t.name } END) AS validRoles,
                 collect(CASE WHEN t IS NULL THEN rid END) AS missing
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(oldRole)-[r:ASSIGNED_TO]->(u)
            WHERE NOT oldRole.id IN validIds
            DELETE r
            WITH cl, u, validIds, validRoles, missing
            UNWIND validIds AS vid
            MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->(t {id: vid})
            MERGE (t)-[:ASSIGNED_TO]->(u)
            WITH u, validRoles, missing
            RETURN u.id AS userId, u.name AS userName,
                   [r IN validRoles WHERE r IS NOT NULL] AS assignedRoles,
                   [m IN missing WHERE m IS NOT NULL] AS missingRoleIds
        `;

        const result = await session.run(query, { clientId, roleIds, userId });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Client or User not found' });
        }

        const rec = result.records[0];
        return response.status(200).send({
            user: { id: rec.get('userId'), name: rec.get('userName') },
            assignedRoles: rec.get('assignedRoles')
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const createUserWithRelationsController = async (request, response) => {
    const session = driver.session();

    try {
        const { userName, employeeId, clientIds, farmIds, roleIds } = request.body;

        if (!userName || !employeeId) {
            return response.status(400).send({ error: 'userName, employeeId required' });
        }

        if (!Array.isArray(clientIds) || clientIds.length === 0) {
            return response.status(400).send({ error: 'clientIds (array) required' });
        }

        const userId = nanoid();
        const parsedEmployeeId = typeof employeeId === 'string' ? employeeId : String(employeeId);

        const query = `
            CREATE (u:User {
                id: $userId,
                name: $userName,
                employeeId: $employeeId,
                createdAt: datetime()
            })
            WITH u
            UNWIND $clientIds AS cid
            MATCH (cl:Client {id: cid})
            MERGE (cl)-[:HAS_USER]->(u)
            WITH u
            UNWIND $farmIds AS fid
            MATCH (f:Farm {id: fid})
            MERGE (u)-[:ACCESS_TO]->(f)
            WITH u
            UNWIND $roleIds AS rid
            MATCH (r) WHERE r.id = rid
            MERGE (r)-[:ASSIGNED_TO]->(u)
            RETURN {
                user: { id: u.id, name: u.name, employeeId: u.employeeId },
                clientIds: $clientIds,
                farmIds: $farmIds,
                roleIds: $roleIds
            } AS result
        `;

        const result = await session.run(query, {
            userId,
            userName,
            employeeId: parsedEmployeeId,
            clientIds,
            farmIds: farmIds || [],
            roleIds: roleIds || []
        });

        if (!result.records.length) {
            return response.status(404).send({ error: 'Failed to create user or connect to nodes' });
        }

        return response.status(201).send(result.records[0].get('result'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const updateUserRelationsController = async (request, response) => {
    const session = driver.session();

    try {
        const { userID, clientIds, farmIds, roleIds, emp_name, emp_Id } = request.body;

        if (!userID) {
            return response.status(400).send({ error: 'userID required' });
        }

        if (!clientIds && !farmIds && !roleIds && !emp_name && !emp_Id) {
            return response.status(400).send({ error: 'At least one of clientIds, farmIds, roleIds, emp_name, or emp_Id required' });
        }

        // Check if user exists
        const checkQuery = `MATCH (u:User {id: $userId}) RETURN u`;
        const checkResult = await session.run(checkQuery, { userId: userID });
        const userExists = checkResult.records.length > 0;

        let queryParts = [];
        let params = { userId: userID };

        if (clientIds !== undefined) {
            if (!Array.isArray(clientIds)) {
                return response.status(400).send({ error: 'clientIds must be an array' });
            }
            queryParts.push(`
                UNWIND $clientIds AS cid
                MATCH (cl:Client {id: cid})
                MERGE (cl)-[:HAS_USER]->(u)
            `);
            params.clientIds = clientIds;
        }

        if (farmIds !== undefined) {
            if (!Array.isArray(farmIds)) {
                return response.status(400).send({ error: 'farmIds must be an array' });
            }
            queryParts.push(`
                UNWIND $farmIds AS fid
                MATCH (f:Farm {id: fid})
                MERGE (u)-[:ACCESS_TO]->(f)
            `);
            params.farmIds = farmIds;
        }

        if (roleIds !== undefined) {
            if (!Array.isArray(roleIds)) {
                return response.status(400).send({ error: 'roleIds must be an array' });
            }
            queryParts.push(`
                UNWIND $roleIds AS rid
                MATCH (r) WHERE r.id = rid
                MERGE (r)-[:ASSIGNED_TO]->(u)
            `);
            params.roleIds = roleIds;
        }

        const query = `
            MERGE (u:User {id: $userId})
            ON CREATE SET u.createdAt = datetime()
            WITH u
            ${queryParts.join(' WITH u ')}
            RETURN {
                userID: u.id${clientIds !== undefined ? ', clientIds: $clientIds' : ''}${farmIds !== undefined ? ', farmIds: $farmIds' : ''}${roleIds !== undefined ? ', roleIds: $roleIds' : ''}
            } AS result
        `;

        const result = await session.run(query, params);

        if (!result.records.length) {
            return response.status(404).send({ error: 'Failed to process user' });
        }

        return response.status(200).send(result.records[0].get('result'));
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const createScreensController = async (request, response) => {
    const client = await pool.connect();

    try {
        const screens = request.body;

        if (!Array.isArray(screens) || screens.length === 0) {
            return response.status(400).send({ error: 'screens array is required' });
        }

        const results = [];
        
        for (const screen of screens) {
            const { screenName, sequence } = screen;
            
            if (!screenName || sequence === undefined) {
                results.push({ 
                    screenName, 
                    error: 'screenName and sequence are required' 
                });
                continue;
            }

            // Generate screen code from screen name (e.g., SplashScreen -> splash_screen)
            const screenCode = screenName
                .replace(/([A-Z])/g, '_$1')
                .toLowerCase()
                .replace(/^_/, '');

            let screenResult;
            
            try {
                // Generate unique screen ID using nanoid
                const screenId = nanoid();
                
                // Create or update screen
                const screenQuery = `
                    INSERT INTO bo.screens (id, screen_name, screen_code, sequence, created_at, updated_at)
                    VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    ON CONFLICT (screen_name) 
                    DO UPDATE SET 
                        screen_code = EXCLUDED.screen_code,
                        sequence = EXCLUDED.sequence,
                        updated_at = CURRENT_TIMESTAMP
                    RETURNING id, screen_name, screen_code, sequence
                `;

                screenResult = await client.query(screenQuery, [
                    screenId,
                    screenName,
                    screenCode,
                    sequence
                ]);

                // Create default actions as separate rows so each action code has its own action_id.
                const screenCodeFormatted = screenCode.replace(/_/g, ' ').toUpperCase();
                const actionCodes = [`${screenCodeFormatted} CONTROL`, `${screenCodeFormatted} VIEW`];
                const actionResults = [];

                try {
                    const existingActionsResult = await client.query(`
                        SELECT id
                        FROM bo.screen_actions
                        WHERE screen_id = $1
                    `, [screenId]);

                    const existingActionIds = existingActionsResult.rows.map(action => action.id);

                    if (existingActionIds.length > 0) {
                        await client.query(`
                            DELETE FROM bo.role_action_mappings
                            WHERE action_id = ANY($1)
                        `, [existingActionIds]);

                        await client.query(`
                            DELETE FROM bo.screen_actions
                            WHERE id = ANY($1)
                        `, [existingActionIds]);
                    }

                    for (const actionCode of actionCodes) {
                        const actionQuery = `
                            INSERT INTO bo.screen_actions (id, screen_id, action_code, created_at, updated_at)
                            VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            RETURNING id, action_code
                        `;

                        const actionResult = await client.query(actionQuery, [nanoid(), screenId, actionCode]);
                        actionResults.push(actionResult.rows[0]);
                    }
                } catch (error) {
                    logger.error(`Failed to create actions for screen ${screenName}: ${error.message}`);
                }

                results.push({
                    id: screenResult.rows[0].id,
                    screenName: screenResult.rows[0].screen_name,
                    screenCode: screenResult.rows[0].screen_code,
                    sequence: screenResult.rows[0].sequence,
                    actions: actionResults.map(action => ({
                        id: action.id,
                        actionCode: action.action_code
                    }))
                });

            } catch (error) {
                // If screen creation fails, try to get existing record
                const getScreenQuery = `SELECT id, screen_name, screen_code, sequence FROM bo.screens WHERE screen_name = $1`;
                const existingResult = await client.query(getScreenQuery, [screenName]);
                if (existingResult.rows.length > 0) {
                    screenResult = existingResult;
                    
                    // Get existing actions for this screen
                    const getActionsQuery = `SELECT id, action_code FROM bo.screen_actions WHERE screen_id = $1`;
                    const actionsResult = await client.query(getActionsQuery, [screenResult.rows[0].id]);
                    
                    results.push({
                        id: screenResult.rows[0].id,
                        screenName: screenResult.rows[0].screen_name,
                        screenCode: screenResult.rows[0].screen_code,
                        sequence: screenResult.rows[0].sequence,
                        actionCodes: actionsResult.rows.map(action => action.action_code)
                    });
                } else {
                    results.push({ 
                        screenName, 
                        error: 'Failed to create screen' 
                    });
                }
            }
        }

        return response.status(201).send({
            message: 'Screens processed successfully',
            results
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        client.release();
    }
};

export const updateScreenByIdController = async (request, response) => {
    const client = await pool.connect();
    
    try {
        const { id, screenName, sequence } = request.body;
        
        if (!id) {
            return response.status(400).send({ error: 'Screen ID is required' });
        }
        
        if (!screenName && sequence === undefined) {
            return response.status(400).send({ error: 'At least one of screenName or sequence is required' });
        }
        
        // Build dynamic update query based on provided fields
        let updateFields = [];
        let queryParams = [];
        let paramIndex = 1;
        let screenCode = null;
        if (screenName) {
            // Generate screen code from screen name (e.g., SplashScreen -> splash_screen)
            screenCode = screenName
                .replace(/([A-Z])/g, '_$1')
                .toLowerCase()
                .replace(/^_/, '');
            
            updateFields.push(`screen_name = $${paramIndex}`);
            queryParams.push(screenName);
            paramIndex++;
            
            updateFields.push(`screen_code = $${paramIndex}`);
            queryParams.push(screenCode);
            paramIndex++;
        }
        
        if (sequence !== undefined) {
            updateFields.push(`sequence = $${paramIndex}`);
            queryParams.push(sequence);
            paramIndex++;
        }
        
        // Add updated_at timestamp and ID
        updateFields.push(`updated_at = CURRENT_TIMESTAMP`);
        queryParams.push(id);
        
        // Update the screen by ID
        const updateQuery = `
            UPDATE bo.screens 
            SET ${updateFields.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING id, screen_name, screen_code, sequence
        `;
        
        const result = await client.query(updateQuery, queryParams);
        
        if (result.rows.length === 0) {
            return response.status(404).send({ error: 'Screen not found' });
        }
        
        // If screenName was updated, also update the action codes in screen_actions table
        if (screenName && screenCode) {
            const screenCodeFormatted = screenCode.replace(/_/g, ' ').toUpperCase();
            const newActionCodes = [`${screenCodeFormatted} CONTROL`, `${screenCodeFormatted} VIEW`];
            
            // Get existing actions for this screen
            const existingActionsResult = await client.query(`
                SELECT id, action_code 
                FROM bo.screen_actions 
                WHERE screen_id = $1
                ORDER BY id
            `, [id]);
            
            if (existingActionsResult.rows.length > 0) {
                // Update existing action codes
                for (let i = 0; i < existingActionsResult.rows.length && i < newActionCodes.length; i++) {
                    await client.query(`
                        UPDATE bo.screen_actions 
                        SET action_code = $1, updated_at = CURRENT_TIMESTAMP
                        WHERE id = $2
                    `, [newActionCodes[i], existingActionsResult.rows[i].id]);
                }
            }
        }
        
        return response.status(200).send({
            message: 'Screen updated successfully',
            screen: result.rows[0]
        });
        
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        client.release();
    }
};

export const deleteScreenByIdController = async (request, response) => {
    const client = await pool.connect();
    
    try {
        const { id } = request.params;
        
        if (!id) {
            return response.status(400).send({ error: 'Screen ID is required' });
        }
        
        // Start transaction
        await client.query('BEGIN');
        
        try {
            // First, get action IDs to delete from role_action_mappings
            const actionsResult = await client.query(`
                SELECT id 
                FROM bo.screen_actions 
                WHERE screen_id = $1
            `, [id]);
            
            const actionIds = actionsResult.rows.map(action => action.id);
            
            // Delete from role_action_mappings first (due to foreign key constraint)
            if (actionIds.length > 0) {
                await client.query(`
                    DELETE FROM bo.role_action_mappings
                    WHERE action_id = ANY($1)
                `, [actionIds]);
            }
            
            // Delete from screen_actions
            await client.query(`
                DELETE FROM bo.screen_actions
                WHERE screen_id = $1
            `, [id]);
            
            // Delete from screens
            const deleteResult = await client.query(`
                DELETE FROM bo.screens
                WHERE id = $1
                RETURNING id, screen_name, screen_code, sequence
            `, [id]);
            
            // Commit transaction
            await client.query('COMMIT');
            
            if (deleteResult.rows.length === 0) {
                return response.status(404).send({ error: 'Screen not found' });
            }
            
            return response.status(200).send({
                message: 'Screen deleted successfully',
                screen: deleteResult.rows[0]
            });
            
        } catch (error) {
            // Rollback transaction on error
            await client.query('ROLLBACK');
            throw error;
        }
        
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        client.release();
    }
};

export const getScreensController = async (request, response) => {
    const client = await pool.connect();

    try {
        const query = `
            SELECT 
                s.id,
                s.screen_name,
                s.screen_code,
                s.sequence,
                s.created_at,
                s.updated_at,
                COALESCE(array_agg(DISTINCT sa.action_code) FILTER (WHERE sa.action_code IS NOT NULL), ARRAY[]::TEXT[]) as action_codes
            FROM bo.screens s
            LEFT JOIN bo.screen_actions sa ON s.id = sa.screen_id
            GROUP BY s.id, s.screen_name, s.screen_code, s.sequence, s.created_at, s.updated_at
            ORDER BY s.sequence, s.screen_name
        `;

        const result = await client.query(query);

        const screens = result.rows.map(row => ({
            id: row.id,
            screenName: row.screen_name,
            screenCode: row.screen_code,
            sequence: row.sequence,
            actionCodes: row.action_codes || [],
            createdAt: row.created_at,
            updatedAt: row.updated_at
        }));

        return response.status(200).send({
            count: screens.length,
            screens
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        client.release();
    }
};

export const assignActionsToRoleController = async (request, response) => {
    const client = await pool.connect();

    try {
        const { roleId, actionCodes } = request.body;

        if (!roleId) {
            return response.status(400).send({ error: 'roleId is required' });
        }

        if (!Array.isArray(actionCodes) || actionCodes.length === 0) {
            return response.status(400).send({ error: 'actionCodes array is required' });
        }

        const resolvedActions = [];
        const results = [];
        const seenActionIds = new Set();
        
        for (const actionCode of actionCodes) {
            if (!actionCode || typeof actionCode !== 'string') {
                results.push({ 
                    actionCode, 
                    error: 'Valid actionCode is required' 
                });
                continue;
            }

            try {
                // First find the screen_action record containing this action code.
                // Normalize separators so "SCREEN TEST", "SCREENTEST", and "SCREEN_TEST" match.
                const findActionQuery = `
                    SELECT
                        sa.id,
                        sa.action_code,
                        sa.screen_id,
                        sa.action_code AS matched_action_code
                    FROM bo.screen_actions sa
                    WHERE sa.action_code = $1
                    OR LOWER(sa.action_code) = LOWER($1)
                    OR regexp_replace(LOWER(sa.action_code), '[^a-z0-9]', '', 'g') =
                       regexp_replace(LOWER($1), '[^a-z0-9]', '', 'g')
                    ORDER BY sa.id
                    LIMIT 1
                `;

                const actionResult = await client.query(findActionQuery, [actionCode]);
                
                if (actionResult.rows.length === 0) {
                    results.push({ 
                        actionCode, 
                        error: 'Action code does not exist' 
                    });
                    continue;
                }

                const screenAction = actionResult.rows[0];
                const actionId = screenAction.id;
                const actionCodeToStore = screenAction.matched_action_code || actionCode;

                if (seenActionIds.has(actionId)) {
                    results.push({
                        actionCode: actionCode,
                        actionId: actionId,
                        matchedActionCode: actionCodeToStore,
                        status: 'duplicate_in_payload',
                        message: 'Duplicate action skipped from payload'
                    });
                    continue;
                }

                seenActionIds.add(actionId);
                resolvedActions.push({
                    actionId,
                    actionCode: actionCodeToStore,
                    requestedActionCode: actionCode
                });
            } catch (error) {
                logger.error(`Failed to assign action ${actionCode} to role ${roleId}: ${error.message}`);
                results.push({ 
                    actionCode, 
                    error: 'Failed to assign action' 
                });
            }
        }

        let replacedCount = 0;

        if (resolvedActions.length > 0) {
            try {
                await client.query('BEGIN');

                const deleteResult = await client.query(`
                    DELETE FROM bo.role_action_mappings
                    WHERE role_id = $1
                    RETURNING id
                `, [roleId]);

                replacedCount = deleteResult.rowCount;

                const insertQuery = `
                    INSERT INTO bo.role_action_mappings (role_id, action_id, is_allowed, created_at, updated_at)
                    VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    RETURNING id, role_id, action_id, is_allowed
                `;

                for (const action of resolvedActions) {
                    const result = await client.query(insertQuery, [roleId, action.actionId, true]);

                    results.push({
                        id: result.rows[0].id,
                        roleId: result.rows[0].role_id,
                        actionId: result.rows[0].action_id,
                        actionCode: action.actionCode,
                        requestedActionCode: action.requestedActionCode,
                        status: 'created',
                        isAllowed: result.rows[0].is_allowed
                    });
                }

                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK');
                logger.error(`Failed to replace actions for role ${roleId}: ${error.message}`);
                throw error;
            }
        }

        const createdCount = results.filter(r => r.status === 'created').length;
        const errorCount = results.filter(r => r.error).length;
        const duplicateInPayloadCount = results.filter(r => r.status === 'duplicate_in_payload').length;

        return response.status(201).send({
            roleId,
            totalProcessed: actionCodes.length,
            replacedCount,
            createdCount,
            duplicateInPayloadCount,
            errorCount,
            results
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        client.release();
    }
};

export const deleteUserByIdController = async (request, response) => {
    const session = driver.session();

    try {
        const { id, clientId } = request.params;

        if (!id || !clientId) {
            return response.status(400).send({ error: 'User ID and Client ID are required' });
        }

        const checkQuery = `
            MATCH (cl:Client {id: $clientId})-[hu:HAS_USER]->(u:User {id: $id})
            RETURN u, cl
        `;

        const checkResult = await session.run(checkQuery, { id, clientId });

        if (checkResult.records.length === 0) {
            return response.status(404).send({ error: 'User not found under the given client' });
        }

        const deleteQuery = `
            MATCH (cl:Client {id: $clientId})-[hu:HAS_USER]->(u:User {id: $id})
            WITH cl, u, hu
            OPTIONAL MATCH (u)-[access:ACCESS_TO]->(:Farm)<-[:FARMS_CONTAINS]-(:Farms)<-[:CLIENT_CONTAINS]-(cl)
            OPTIONAL MATCH (cl)-[:CLIENT_CONTAINS]->(:Roles)-[:ROLES_CONTAINS]->()-[roleRel:ASSIGNED_TO]->(u)
            DELETE hu, access, roleRel
            RETURN u.id AS detachedUserId, u.name AS detachedUserName
        `;

        const result = await session.run(deleteQuery, { id, clientId });

        if (result.records.length === 0) {
            return response.status(404).send({ error: 'User not found under the given client' });
        }

        const detachedUser = result.records[0].toObject();

        return response.status(200).send({
            message: 'User relationships for the specified client detached successfully',
            user: {
                id: detachedUser.detachedUserId,
                name: detachedUser.detachedUserName
            },
            clientId
        });

    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    } finally {
        await session.close();
    }
};

export const getFarmTimezonesByIdsFromDB = async (farmIds) => {
    const ids = [...new Set((farmIds || []).filter(Boolean))];
    if (ids.length === 0) return new Map();
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm) WHERE f.id IN $ids
            RETURN f.id AS farmId, coalesce(f.timezone, 'UTC') AS timezone
        `, { ids });
        return new Map(result.records.map(r => [r.get('farmId'), r.get('timezone')]));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};
