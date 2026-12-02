-- ============================================================
--  APFC: add the fields present in the device packet but missing
--  from iot.apfc / iot.apfc_lr.
--  Safe to re-run.
-- ============================================================

-- device_type arrives as a string ("N_APFC"), not an integer.
-- Align with the newer tables (iot.pumpmon_d) which use varchar.
--
-- The old worker read `deviceType` while the device sends `DeviceType`, so the
-- value was always undefined and the old insert's `?? 0` fallback wrote a
-- literal 0 on every row. Those zeros are placeholder, not data.
--
-- When the column holds nothing but 0/NULL there is nothing to preserve, so we
-- DROP + ADD, which is metadata-only and avoids rewriting every chunk of the
-- hypertable. If any genuine value is present we fall back to ALTER TYPE, which
-- rewrites the table but keeps the data (integer -> varchar is lossless).
--
-- Both branches are skipped once the column is already varchar, so the
-- migration stays re-runnable.
DO $$
DECLARE
    t         text;
    real_vals bigint;
BEGIN
    FOREACH t IN ARRAY ARRAY['iot.apfc', 'iot.apfc_lr']
    LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = split_part(t, '.', 1)
              AND table_name   = split_part(t, '.', 2)
              AND column_name  = 'device_type'
              AND data_type   <> 'character varying'
        ) THEN
            EXECUTE format(
                'SELECT count(*) FROM %s WHERE device_type IS NOT NULL AND device_type <> 0', t)
                INTO real_vals;

            IF real_vals = 0 THEN
                RAISE NOTICE '%: device_type holds only placeholder 0/NULL, recreating as varchar (metadata-only)', t;
                EXECUTE format('ALTER TABLE %s DROP COLUMN device_type', t);
                EXECUTE format('ALTER TABLE %s ADD COLUMN device_type varchar', t);
            ELSE
                RAISE NOTICE '%: device_type holds % real values, converting in place (table rewrite)', t, real_vals;
                EXECUTE format(
                    'ALTER TABLE %s ALTER COLUMN device_type TYPE varchar USING device_type::varchar', t);
            END IF;
        END IF;
    END LOOP;
END $$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['iot.apfc', 'iot.apfc_lr']
    LOOP
        -- connectivity / network
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS ssid                varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS rssi                integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS router_mac          varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS ap_switch_rsn       integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS default_bssid       varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS pref_scan_st        integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS pref_sw_st          integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS prev_ap_switch_rsn  integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS prev_ap_bssid       varchar', t);

        -- energy counters
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS mwh                 numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS mvah                numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS mvarh               numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS kw                  numeric', t);

        -- electrical
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS l1_amp              numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS l2_amp              numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS volt_r              numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS phase_loss          jsonb', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS total_load          numeric', t);

        -- APFC control / decision
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS enable_apfc         integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS apfc_on_kvar        numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS method              varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS req_kvar_lookup     numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS req_kvar_formula    numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS req_kvar_used       numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS total_kvar          numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS decision_msg        varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS selected_ctrl       integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS selected_kvar       numeric', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS force_lead          integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS apfc_block          varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS cap_status          integer[]', t);

        -- diagnostics / status
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS diag_done_today     integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS diag_status         varchar', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS fault               integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS fault_codes         jsonb', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS power_sense         boolean', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS power_status        integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS meter_status        integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS nvs_save_count      integer', t);
        EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS bak_queued          integer', t);
    END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_apfc_device_epoch
    ON iot.apfc (device_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_apfc_location_epoch
    ON iot.apfc (location_id, epoch_date DESC);


-- ============================================================
--  Rebuild the last-reading trigger so it carries the new columns.
-- ============================================================
CREATE OR REPLACE FUNCTION iot.apfc_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.apfc_lr(
            tenant_id, device_id, name, device_type, site_id, fw_version, epoch, epoch_date,
            reason_for_packet, volt, pf, lead, pf_amp, kvar, kva, is_apfc, target_pf,
            apfc_sel_kvar, apfc_decision, relay_status, location_id, is_history,
            ssid, rssi, router_mac, ap_switch_rsn, default_bssid, pref_scan_st, pref_sw_st,
            prev_ap_switch_rsn, prev_ap_bssid,
            mwh, mvah, mvarh, kw,
            l1_amp, l2_amp, volt_r, phase_loss, total_load,
            enable_apfc, apfc_on_kvar, method, req_kvar_lookup, req_kvar_formula, req_kvar_used,
            total_kvar, decision_msg, selected_ctrl, selected_kvar, force_lead, apfc_block, cap_status,
            diag_done_today, diag_status, fault, fault_codes, power_sense, power_status, meter_status,
            nvs_save_count, bak_queued)
        VALUES (
            NEW.tenant_id, NEW.device_id, NEW.name, NEW.device_type, NEW.site_id, NEW.fw_version, NEW.epoch, NEW.epoch_date,
            NEW.reason_for_packet, NEW.volt, NEW.pf, NEW.lead, NEW.pf_amp, NEW.kvar, NEW.kva, NEW.is_apfc, NEW.target_pf,
            NEW.apfc_sel_kvar, NEW.apfc_decision, NEW.relay_status, NEW.location_id, NEW.is_history,
            NEW.ssid, NEW.rssi, NEW.router_mac, NEW.ap_switch_rsn, NEW.default_bssid, NEW.pref_scan_st, NEW.pref_sw_st,
            NEW.prev_ap_switch_rsn, NEW.prev_ap_bssid,
            NEW.mwh, NEW.mvah, NEW.mvarh, NEW.kw,
            NEW.l1_amp, NEW.l2_amp, NEW.volt_r, NEW.phase_loss, NEW.total_load,
            NEW.enable_apfc, NEW.apfc_on_kvar, NEW.method, NEW.req_kvar_lookup, NEW.req_kvar_formula, NEW.req_kvar_used,
            NEW.total_kvar, NEW.decision_msg, NEW.selected_ctrl, NEW.selected_kvar, NEW.force_lead, NEW.apfc_block, NEW.cap_status,
            NEW.diag_done_today, NEW.diag_status, NEW.fault, NEW.fault_codes, NEW.power_sense, NEW.power_status, NEW.meter_status,
            NEW.nvs_save_count, NEW.bak_queued
        )
        ON CONFLICT (device_id)
            DO UPDATE SET
                tenant_id=NEW.tenant_id, device_id=NEW.device_id, name=NEW.name, device_type=NEW.device_type,
                site_id=NEW.site_id, fw_version=NEW.fw_version, epoch=NEW.epoch, epoch_date=NEW.epoch_date,
                reason_for_packet=NEW.reason_for_packet, volt=NEW.volt, pf=NEW.pf, lead=NEW.lead, pf_amp=NEW.pf_amp,
                kvar=NEW.kvar, kva=NEW.kva, is_apfc=NEW.is_apfc, target_pf=NEW.target_pf,
                apfc_sel_kvar=NEW.apfc_sel_kvar, apfc_decision=NEW.apfc_decision, relay_status=NEW.relay_status,
                location_id=NEW.location_id, is_history=NEW.is_history,
                ssid=NEW.ssid, rssi=NEW.rssi, router_mac=NEW.router_mac, ap_switch_rsn=NEW.ap_switch_rsn,
                default_bssid=NEW.default_bssid, pref_scan_st=NEW.pref_scan_st, pref_sw_st=NEW.pref_sw_st,
                prev_ap_switch_rsn=NEW.prev_ap_switch_rsn, prev_ap_bssid=NEW.prev_ap_bssid,
                mwh=NEW.mwh, mvah=NEW.mvah, mvarh=NEW.mvarh, kw=NEW.kw,
                l1_amp=NEW.l1_amp, l2_amp=NEW.l2_amp, volt_r=NEW.volt_r, phase_loss=NEW.phase_loss, total_load=NEW.total_load,
                enable_apfc=NEW.enable_apfc, apfc_on_kvar=NEW.apfc_on_kvar, method=NEW.method,
                req_kvar_lookup=NEW.req_kvar_lookup, req_kvar_formula=NEW.req_kvar_formula, req_kvar_used=NEW.req_kvar_used,
                total_kvar=NEW.total_kvar, decision_msg=NEW.decision_msg, selected_ctrl=NEW.selected_ctrl,
                selected_kvar=NEW.selected_kvar, force_lead=NEW.force_lead, apfc_block=NEW.apfc_block, cap_status=NEW.cap_status,
                diag_done_today=NEW.diag_done_today, diag_status=NEW.diag_status, fault=NEW.fault, fault_codes=NEW.fault_codes,
                power_sense=NEW.power_sense, power_status=NEW.power_status, meter_status=NEW.meter_status,
                nvs_save_count=NEW.nvs_save_count, bak_queued=NEW.bak_queued
        WHERE NEW.epoch > iot.apfc_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.apfc', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;
