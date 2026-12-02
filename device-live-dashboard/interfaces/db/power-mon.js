import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

export const getPowerMonConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(pm:Powermon{deviceId:"${deviceId}"})<-[:HAS]-(pml:PowermonLocation)<-[:FARM_CONTAINS]-(frm:Farm)
          return {
            tz:coalesce(frm.timezone,""),farmId:frm.id,farmName:frm.name,clampType:pml.clampType,locationId:pml.id,underVoltage:pml.underVoltage,overVoltage:pml.overVoltage,L1Name:pml.L1Name,L2Name:pml.L2Name,L3Name:pml.L3Name,L1Ref:pml.L1Ref,L2Ref:pml.L2Ref,L3Ref:pml.L3Ref,ampDropVal:pml.ampDropVal
          }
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



export const insertBulkPowerMonReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into iot.power_mon(tenant_id,device_id, rssi, fw_version, epoch, epoch_date, frame_type, is_reboot, clamp_type, under_voltage, over_voltage, location_id, farm_id, l1_name, l2_name, l3_name, l1_ref, l2_ref, l3_ref, amp_drop_val, l1_amp, l2_amp, l3_amp, volt, rn_volt, yn_volt, bn_volt, n_fault, voltage_fault, l1_fault, l2_fault, l3_fault, is_history)
      VALUES`+ data.map(x => {
          return `('${x.tenantId}','${x.deviceId??''}',${x.rssi ?? 0},${x.fwVersion ?? 0},${x.epoch ?? 0},'${x.epochDate}', '${x.frameType ?? ''}',${x.isReboot ?? false},'${x.clampType ?? ''}',${x.underVoltage ?? 0},${x.overVoltage ?? 0},'${x.locationId ?? ''}','${x.farmId ?? ''}','${x.L1Name ?? ''}','${x.L2Name ?? ''}','${x.L3Name ?? ''}',${x.L1Ref ?? 0},${x.L2Ref ?? 0},${x.L3Ref ?? 0},${x.ampDropVal ?? 0},${x.L1Amp ?? 0},${x.L2Amp ?? 0},${x.L3Amp ?? 0},${x.volt ?? 0},${x.RNvolt ?? 0},${x.YNvolt ?? 0},${x.BNvolt ?? 0},${x.Nfault ?? 0},${x.voltageFault ?? 0},${x.L1Fault ?? 0},${x.L2Fault ?? 0},${x.L3Fault ?? 0},${x.isHistory ?? false})`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}

export const getLatestPowerMonReadingsFromDB = async () => {
  try {
      let sql = `
          SELECT 
             device_id AS "deviceId",
             rssi AS "rssi",
             fw_version AS "fwVersion",
             epoch AS "epoch",
             epoch_date AS "epochDate",
             frame_type AS "frameType",
             is_reboot AS "isReboot",
             clamp_type AS "clampType",
             under_voltage AS "underVoltage",
             over_voltage AS "overVoltage",
             location_id AS "locationId",
             farm_id AS "farmId",
             l1_name AS "L1Name",
             l2_name AS "L2Name",
             l3_name AS "L3Name",
             l1_ref AS "L1Ref",
             l2_ref AS "L2Ref",
             l3_ref AS "L3Ref",
             amp_drop_val AS "ampDropVal",
             l1_amp AS "L1Amp",
             l2_amp AS "L2Amp",
             l3_amp AS "L3Amp",
             volt AS "volt",
             rn_volt AS "RNvolt",
             yn_volt AS "YNvolt",
             bn_volt AS "BNvolt",
             n_fault AS "Nfault",
             voltage_fault AS "voltageFault",
             l1_fault AS "L1Fault",
             l2_fault AS "L2Fault",
             l3_fault AS "L3Fault",
             is_history AS "isHistory"
          FROM iot.power_mon_lr
          ORDER BY created_at DESC`;
      let result = await pool.query(sql, []);
      return result.rows;
  } catch (error) {
      throw error;
  }
}