import { logger } from '../logger.js';
import { pool } from './db_context.js'

export const insertBulkPumpmonEReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into iot.pumpmon_e(tenant_id, device_id, frame_type, epoch, epoch_date, fw_version, location_id, location_name, farm_id, pumping_station_id, wifi_ssid, rssi, amps, ll_voltage, backup_seq_count, remaining_to_cloud, is_history)
      VALUES`+ data.map(x => {
          return `('${x.tenantId}','${x.deviceId ?? ''}','${x.frameType ?? ''}',${x.epoch ?? 0},'${x.epochDate}',${x.fwVersion ?? 0},'${x.locationId ?? ''}','${x.locationName ?? ''}','${x.farmId ?? ''}','${x.pumpingStationId ?? ''}','${x.wifiSsid ?? ''}',${x.rssi ?? 0},${x.amps ?? 0},${x.LLVoltage ?? 0},${x.BackupSeqCount ?? 0},${x.remainingtocloud ?? 0},${x.isHistory ?? 0})`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}
