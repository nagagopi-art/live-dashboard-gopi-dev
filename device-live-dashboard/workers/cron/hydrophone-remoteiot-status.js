import 'dotenv/config';
import https from 'https';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { recordReconnectionEventToDB, upsertHydrophoneOnlineStatus, insertHydrophoneStatusSnapshots } from '../../interfaces/db/device-reconnection.js';

const REMOTEIOT_TOKEN = process.env.REMOTEIOT_TOKEN;
const POLL_INTERVAL_MS = 5 * 60 * 1000;

const lastDeviceStatus = {};
const disconnectedAt = {};

function remoteIotRequest(path, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const options = {
      hostname: 'remoteiot.com',
      port: 443,
      path: `/portal/api/${path}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${REMOTEIOT_TOKEN}`,
        'Content-Length': Buffer.byteLength(payload),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve(data); }
      });
    });

    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getLocalDate(timezone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  } catch {
    return new Date().toISOString().split('T')[0];
  }
}

const getAllHydrophonesFromNeo4j = async () => {
  const session = driver.session();
  try {
    const result = await session.run(`
      MATCH (hp:Hydrophone)
      WHERE hp.deviceId IS NOT NULL
      OPTIONAL MATCH (hp)<-[:HAS]-(loc:HydrophoneLocation)
                        <-[:ZONE_CONTAINS]-(zone:Zone)
                        <-[:POND_CONTAINS]-(pond:Pond)
                        <-[:SECTOR_CONTAINS]-(:Sector)
                        <-[:FARM_CONTAINS]-(frm:Farm)
      WITH hp.deviceId AS deviceId,
           collect(frm.timezone)[0]  AS timezone,
           collect(loc.id)[0]        AS hydrophoneLocationId,
           collect(loc.name)[0]      AS locationName,
           collect(zone.id)[0]       AS zoneId,
           collect(zone.name)[0]     AS zoneName,
           collect(pond.id)[0]       AS pondId,
           collect(pond.name)[0]     AS pondName,
           collect(frm.id)[0]        AS farmId,
           collect(frm.name)[0]      AS farmName
      RETURN deviceId, timezone, hydrophoneLocationId, locationName,
             zoneId, zoneName, pondId, pondName, farmId, farmName
    `);

    return result.records
      .map((r) => ({
        deviceId:             r.get('deviceId'),
        timezone:             r.get('timezone') || null,
        hydrophoneLocationId: r.get('hydrophoneLocationId') || null,
        locationName:         r.get('locationName') || null,
        zoneId:               r.get('zoneId') || null,
        zoneName:             r.get('zoneName') || null,
        pondId:               r.get('pondId') || null,
        pondName:             r.get('pondName') || null,
        farmId:               r.get('farmId') || null,
        farmName:             r.get('farmName') || null,
      }))
      .filter((r) => r.deviceId);
  } finally {
    await session.close();
  }
};

const resolveUnitIds = async (hydrophones) => {
  const allDevices = await remoteIotRequest('device', { Group: '' });

  if (!Array.isArray(allDevices)) {
    throw new Error('RemoteIoT /device did not return an array');
  }

  const remoteMap = new Map();
  for (const d of allDevices) {
    if (d.Mac) remoteMap.set(d.Mac.toLowerCase(), d);
  }

  return hydrophones
    .map((hp) => {
      const remote = remoteMap.get(hp.deviceId.toLowerCase());
      if (!remote) return null;
      return { ...hp, unitId: remote.UnitId, deviceName: remote.Name };
    })
    .filter(Boolean);
};

const fetchStatuses = async (hydrophones) => {
  const statuses = await remoteIotRequest('status', hydrophones.map((hp) => ({ UnitId: hp.unitId })));

  if (!Array.isArray(statuses)) {
    throw new Error('RemoteIoT /status did not return an array');
  }

  const statusMap = new Map(statuses.map((s) => [s.UnitId, s]));

  return hydrophones.map((hp) => {
    const s = statusMap.get(hp.unitId) || {};
    return { ...hp, status: s.Status || 'Unknown', lastOnlineTime: s.LastOnlineTime || null };
  });
};

const processStatusChanges = async (results) => {
  for (const hp of results) {
    const { deviceId, timezone, status, lastOnlineTime,
            hydrophoneLocationId, locationName, zoneId, zoneName,
            pondId, pondName, farmId, farmName } = hp;
    const previous = lastDeviceStatus[deviceId];
    const now      = new Date().toISOString();
    const isOnline = status === 'Online';
    let lastOfflineAt = null;

    if (previous === undefined) {
      lastDeviceStatus[deviceId] = status;
      if (!isOnline) {
        disconnectedAt[deviceId] = lastOnlineTime || now;
        lastOfflineAt = lastOnlineTime || now;
      }
    } else if (previous !== status) {
      if (previous === 'Online' && !isOnline) {
        disconnectedAt[deviceId] = now;
        lastDeviceStatus[deviceId] = status;
        lastOfflineAt = now;
      } else if (previous === 'Offline' && isOnline) {
        const discAt          = disconnectedAt[deviceId] || now;
        const durationSeconds = Math.round((new Date(now) - new Date(discAt)) / 1000);

        try {
          await recordReconnectionEventToDB({
            device_id:              deviceId,
            date:                   getLocalDate(timezone),
            reported_at:            now,
            disconnected_at:        discAt,
            connected_at:           now,
            duration_seconds:       durationSeconds,
            wait_state:             false,
            hydrophone_location_id: hydrophoneLocationId,
            location_name:          locationName,
            zone_id:                zoneId,
            zone_name:              zoneName,
            pond_id:                pondId,
            pond_name:              pondName,
            farm_id:                farmId,
            farm_name:              farmName,
          });
        } catch (err) {
          console.error(`[hydrophone-remoteiot-status] Failed to save reconnection for ${deviceId}: ${err.message}`);
        }

        lastDeviceStatus[deviceId] = status;
        delete disconnectedAt[deviceId];
      }
    }

    try {
      await upsertHydrophoneOnlineStatus({
        device_id:              deviceId,
        is_online:              isOnline,
        last_online_at:         isOnline ? now : (lastOnlineTime || null),
        last_offline_at:        lastOfflineAt,
        hydrophone_location_id: hydrophoneLocationId,
        location_name:          locationName,
        pond_id:                pondId,
        pond_name:              pondName,
        zone_id:                zoneId,
        zone_name:              zoneName,
        farm_id:                farmId,
        farm_name:              farmName,
      });
    } catch (err) {
      console.error(`[hydrophone-remoteiot-status] Failed to upsert online status for ${deviceId}: ${err.message}`);
    }
  }
};

export const pollHydrophoneRemoteIotStatus = async () => {
  try {
    const hydrophones = await getAllHydrophonesFromNeo4j();
    if (hydrophones.length === 0) {
      console.log('[hydrophone-remoteiot-status] No active hydrophones found in Neo4j');
      return;
    }

    const withUnitIds = await resolveUnitIds(hydrophones);
    if (withUnitIds.length === 0) {
      console.log('[hydrophone-remoteiot-status] No hydrophones matched in RemoteIoT — check MAC IDs');
      return;
    }

    const results = await fetchStatuses(withUnitIds);
    await processStatusChanges(results);

    try {
      await insertHydrophoneStatusSnapshots(results.map((hp) => ({
        device_id:              hp.deviceId,
        is_online:              hp.status === 'Online',
        farm_id:                hp.farmId,
        farm_name:              hp.farmName,
        pond_id:                hp.pondId,
        pond_name:              hp.pondName,
        zone_id:                hp.zoneId,
        zone_name:              hp.zoneName,
        hydrophone_location_id: hp.hydrophoneLocationId,
        location_name:          hp.locationName,
      })));
    } catch (err) {
      console.error(`[hydrophone-remoteiot-status] Failed to insert status snapshots: ${err.message}`);
    }

    console.log(`[hydrophone-remoteiot-status] Poll complete — ${results.length} hydrophone(s) checked`);
    return results;

  } catch (error) {
    console.error(`[hydrophone-remoteiot-status] Error: ${error.message}`);
  }
};

pollHydrophoneRemoteIotStatus();
setInterval(pollHydrophoneRemoteIotStatus, POLL_INTERVAL_MS);
