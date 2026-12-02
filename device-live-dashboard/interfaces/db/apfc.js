import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

const str = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const jsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);

// powerSense arrives as the string "true"/"false" from the device.
const bool = (v) => {
    if (v === null || v === undefined || v === '') return 'NULL';
    if (typeof v === 'string') return /^(true|1|yes)$/i.test(v) ? 'true' : 'false';
    return v ? 'true' : 'false';
}

const toPgIntArray = (arr) => {
    if (!Array.isArray(arr)) return 'NULL';
    return `'{${arr.map(v => Number(v) || 0).join(',')}}'`;
}

const APFC_COLUMNS = [
    'tenant_id', 'device_id', 'name', 'device_type', 'site_id', 'fw_version', 'epoch', 'epoch_date',
    'reason_for_packet', 'volt', 'pf', 'lead', 'pf_amp', 'kvar', 'kva', 'is_apfc', 'target_pf',
    'apfc_sel_kvar', 'apfc_decision', 'relay_status', 'location_id', 'is_history',
    'ssid', 'rssi', 'router_mac', 'ap_switch_rsn', 'default_bssid', 'pref_scan_st', 'pref_sw_st',
    'prev_ap_switch_rsn', 'prev_ap_bssid',
    'mwh', 'mvah', 'mvarh', 'kw',
    'l1_amp', 'l2_amp', 'volt_r', 'phase_loss', 'total_load',
    'enable_apfc', 'apfc_on_kvar', 'method', 'req_kvar_lookup', 'req_kvar_formula', 'req_kvar_used',
    'total_kvar', 'decision_msg', 'selected_ctrl', 'selected_kvar', 'force_lead', 'apfc_block', 'cap_status',
    'diag_done_today', 'diag_status', 'fault', 'fault_codes', 'power_sense', 'power_status', 'meter_status',
    'nvs_save_count', 'bak_queued'
];

const toApfcRow = (x) => [
    str(x.tenantId ?? 'ax'), str(x.deviceId ?? ''), str(x.name ?? ''), str(x.deviceType),
    str(x.siteId ?? ''), str(x.fwVer ?? ''), num(x.epoch) === 'NULL' ? 0 : num(x.epoch), `'${x.epochDate}'`,
    str(x.reasonForPacket ?? ''), num(x.volt), num(x.PF), num(x.lead), num(x.PFamp), num(x.KVAr), num(x.KVA),
    num(x.isAPFC), num(x.targetPF), num(x.apfcSelKVAR), num(x.apfcDecision), toPgIntArray(x.relayStatus),
    str(x.locationId ?? ''), num(x.isHistory) === 'NULL' ? 0 : num(x.isHistory),

    str(x.ssid), num(x.rssi), str(x.routerMac), num(x.apSwitchRsn), str(x.defaultBSSID),
    num(x.prefScanSt), num(x.prefSwSt), num(x.prevApSwitchRsn), str(x.prevApBssid),

    num(x.MWh), num(x.MVAh), num(x.MVArh), num(x.kW),

    num(x.L1amp), num(x.L2amp), num(x.VoltR), jsonb(x.phase_loss), num(x.totalLoad),

    num(x.enableApfc), num(x.apfcOnKVAR), str(x.method), num(x.reqKvarLookup), num(x.reqKvarFormula),
    num(x.reqKvarUsed), num(x.totalKVAr), str(x.decisionMsg), num(x.selectedCtrl), num(x.selectedKVAr),
    num(x.forceLead), str(x.apfcBlock), toPgIntArray(x.capStatus),

    num(x.diagDoneToday), str(x.diagStatus), num(x.fault), jsonb(x.faultCodes), bool(x.powerSense),
    num(x.powerStatus), num(x.meterStatus), num(x.nvsSaveCount), num(x.bakQueued)
];

export const insertBulkApfcReadingsToDB = async (data) => {
    try {
        let sql = `
        insert into iot.apfc(${APFC_COLUMNS.join(', ')})
        VALUES`+ data.map(x => `(${toApfcRow(x).join(',')})`).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getApfcConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(apfc:APFC{deviceId:"${deviceId}"})<-[:HAS]-(apfcl:APFCLocation)<-[:POWERSTATION_CONTAINS]-(ps:PowerStation)<-[:FARM_CONTAINS]-(frm:Farm)
          return {
            tz:coalesce(frm.timezone,""),farmId:frm.id,maxVoltage:apfcl.maxVoltage,minVoltage:apfcl.minVoltage,totalStages:apfcl.totalStages,farmName:frm.name,powerStationId:ps.id,locationId:apfcl.id,locationName:apfcl.name,siteId:apfcl.siteId,enableApfc:apfcl.enableApfc,targetPF:apfcl.targetPF,stepsAvailable:apfcl.stepsAvailable,dwellTime:apfcl.dwellTime,C1:apfcl.C1,C2:apfcl.C2,C3:apfcl.C3,C4:apfcl.C4,C5:apfcl.C5,C6:apfcl.C6,totalKVAr:coalesce(apfcl.C1,0)+coalesce(apfcl.C2,0)+coalesce(apfcl.C3,0)+coalesce(apfcl.C4,0)+coalesce(apfcl.C5,0)+coalesce(apfcl.C6,0)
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
