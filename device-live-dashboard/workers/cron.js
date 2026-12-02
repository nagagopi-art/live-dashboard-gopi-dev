import 'dotenv/config';
import schedule from "node-schedule";
import { syncStarterLookupData, aerationUptimeCalculations, aggregateFeederReadingsJob, aggregateWaterpumpReadingsJob, alertFeedNotSendingDataJob, dailyfeedJob, aggregateFeederReadingsModeWiseJob, aggregateWaterpumpReadingsJobInLitres, aggregateWaterpumpAmpSessionsJob, broadcastRecentHydrophoneDevicesJob, aggregateFeederHourlyModeFeedJob } from './cron/sensor.js';
import { processHydrophoneAlerts, processHydrophoneOfflinesAlerts } from './cron/monitoring_alerts/hydrophone.js';
import { processFeederAlerts } from './cron/monitoring_alerts/feeder.js';
import { processWaterFlowMonAlerts } from './cron/monitoring_alerts/water-flow-mon.js';
import { processDOAlerts } from './cron/monitoring_alerts/do.js';
import { processAerationUpTimeForTimezone } from './cron/aeration-uptime.js';
import { doWhatsAppAlert, checkAndRetryDoWhatsAppAlert } from './cron/do-whats-app-alert.js';
import { processHydrophoneReadingsGap } from './cron/hydrophone-readings-gap.js';
import { monitoringAlertsWhatsApp } from './cron/monitoring-alerts-whatsapp.js';
import { syncPonds, syncDeviceHierarchy } from '../interfaces/db/ai-data.js';
import { syncFeederReadings } from './cron/feeder-timewise-agg-sync.js';
import { computeFeederSessionsJob, processFeederOfflineAlarmsJob } from './cron/feeder-offline-sessions.js';
import { computeAeratorSessionsJob } from './cron/aerator-offline-sessions.js';
import { computeHydrophoneSessionsJob, processHydrophoneIntakeAlarmsJob, processHydrophoneResponseReadingsAlertsJob } from './cron/hydrophone-offline-sessions.js';
import { computeAeratorSessionsBucketJob } from './cron/aerator-sessions-bucket.js';
import { syncWeeklyTcf } from './cron/weekly-tcf-sync.js';
import { pondWaterExchange3DayReport } from './cron/pond-water-exchange-multiday-report.js'
import { generateZoneGraphsForTimezone } from './cron/zone-graphs-comprehensive.js'
import { checkTrayObservationsWhatsAppAlert } from './cron/check-tray-observations-whatsapp-alert.js'
import { checkTrayObservationSummaryWhatsApp } from './cron/checktray-observation-summary-whatsapp.js'
import { dailyAlertSummaryWhatsApp } from './cron/daily-alert-summary.js'
import { processDailyFeederRoutine } from './cron/process_dialy_routine_templates.js'
import { processDailyFeederRoutineV2 } from './cron/process_dialy_routine_templates_v2.js'
import { processDailyAerationRoutine } from './cron/process_daily_aeration_routine_templates.js'
import { generateSupportTicketDailyReport } from './cron/support-ticket-daily-report.js';
import { generateSupportTicketDailyReportV2 } from './cron/support-ticket-daily-report-v2.js';
import { generateFarmWiseImage } from './cron/farm-wise-daily-summary.js';
import { generateFarmWiseWeeklyImage } from './cron/farm-wise-weekly-summary.js';
import { generateFeederIssuesSummaryImage } from './cron/feeder-issues-summary-whatsapp.js';
import { runFeederHopperStatusDailyJob } from './cron/feeder-hopper-status-daily.js';
import { generateHydrophoneCoverageImage } from './cron/hydrophone-coverage-whatsapp.js';
import { HOST_NAME, FARM_TIMEZONES } from '../utils.js';
import { processDailySummaryReports } from './cron/summary-report.js'
import { checkOfflineDevicesForInactive } from './cron/check-inactive-devices.js'
import { checkRuijieAPStatus } from './cron/ruijie-ap-status.js'
import { syncFarmsAcrossServers } from './cron/sync-farms-all-servers.js'
// import { cropSummaryWhatsAppReport } from './cron/crop-summary-whatsapp-report.js'
import { processAeratorCompletedHourAggregation } from './cron/aerator-aggregations.js'
import { ppDayShiftReportCron, ppNightShiftReportCron, ppCombinedReportCron } from './cron/pp-report-cron.js'
import { productionReportCron } from './cron/production-report-cron.js'
import { aeratorFaultModuleReport } from './cron/aerator-fault-report.js'
// dailyfeed
schedule.scheduleJob('30 0 * * *', dailyfeedJob);

// schedule.scheduleJob('40 * * * *', syncFeederReadings);

schedule.scheduleJob('10 0 * * *', aerationUptimeCalculations);

schedule.scheduleJob('15 * * * *', syncStarterLookupData);

schedule.scheduleJob('0 * * * *', aggregateWaterpumpReadingsJob);

schedule.scheduleJob('0 * * * *', aggregateWaterpumpReadingsJobInLitres);

schedule.scheduleJob('0 * * * *', aggregateWaterpumpAmpSessionsJob);

// schedule.scheduleJob('*/10 * * * *', aggregateFeederReadingsJob);  //This is feeding V1 aggregation

schedule.scheduleJob('30 * * * *', aggregateFeederReadingsModeWiseJob); //This is feeding V2 aggregation

schedule.scheduleJob('*/15 * * * *', alertFeedNotSendingDataJob);

schedule.scheduleJob('*/5 * * * *', broadcastRecentHydrophoneDevicesJob);

schedule.scheduleJob('*/15 * * * *', processHydrophoneOfflinesAlerts);

schedule.scheduleJob('*/15 * * * *', processFeederAlerts);

schedule.scheduleJob('*/15 * * * *', processHydrophoneAlerts);

schedule.scheduleJob('*/15 * * * *', processWaterFlowMonAlerts);

schedule.scheduleJob('*/15 * * * *', processDOAlerts);

schedule.scheduleJob('*/15 * * * *', async () => {
    // Chained (not two separate schedules) so alarms are always derived from sessions
    // freshly recomputed in the same tick, rather than racing against them.
    await computeFeederSessionsJob();
    await processFeederOfflineAlarmsJob();
});

// Hydrophone offline sessions -> INTAKE_CONTROLLER alarms. Needs both
// migrations/create_hydrophone_feeder_updates_table.sql and
// aggregations/hydrophone-offline-sessions-view.sql on the server, or it errors.
// Chained for the same reason as the feeder block above.
schedule.scheduleJob('*/15 * * * *', async () => {
    await computeHydrophoneSessionsJob();
    await processHydrophoneIntakeAlarmsJob();
});

// WhatsApp alert for hydrophones with no iot.hydrophone_response_readings for 15+ min.
schedule.scheduleJob('*/15 * * * *', processHydrophoneResponseReadingsAlertsJob);

schedule.scheduleJob('0 * * * *', processHydrophoneReadingsGap);

schedule.scheduleJob('0 0 * * *', syncPonds);

schedule.scheduleJob('*/15 * * * *', monitoringAlertsWhatsApp);

schedule.scheduleJob('0 1 * * *', syncDeviceHierarchy);

// Feeder Hopper Status -- every active feeder on THIS server, for yesterday.
// Ungated (unlike generateFeederIssuesSummaryImage below, which fans in every
// REMOTE_STATS_SERVERS peer for one combined report and so only runs on a
// single SERVER_NAME): this job only touches this server's own local
// Postgres/Neo4j and writes this server's own iot.feeder_hopper_status_daily,
// so every server runs its own copy, at this same cron time.
schedule.scheduleJob({ hour: 21, minute: 0, tz: 'Asia/Kolkata' }, async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateString = yesterday.toISOString().split('T')[0];
    await runFeederHopperStatusDailyJob(dateString);
});

// Multiple timezones for aeration uptime processing
const timezones = FARM_TIMEZONES;

timezones.forEach(timezone => {
    schedule.scheduleJob({ minute: 0, hour: Array.from(Array(23).keys()), tz: timezone }, async () => {
        await processAerationUpTimeForTimezone(timezone);
    });

    schedule.scheduleJob({ hour: [1], minute: 15, tz: timezone }, async () => {
        await generateZoneGraphsForTimezone({ timezone: timezone });
    });



    schedule.scheduleJob({ hour: [0], minute: 15, tz: timezone }, async () => {
        await dailyAlertSummaryWhatsApp({ timezone: timezone });
    });

    // schedule.scheduleJob({ hour: 23, minute: 50, tz: timezone }, async () => {
    //     await processDailyFeederRoutine(timezone);
    // });

    schedule.scheduleJob({ hour: 23, minute: 50, tz: timezone }, async () => {
        await processDailyFeederRoutineV2(timezone);
    });

    schedule.scheduleJob({ hour: 11, minute: 45, tz: timezone }, async () => {
        await processDailyAerationRoutine(timezone);
    });

    // schedule.scheduleJob({ hour: 0, minute: 5, tz: timezone }, async () => {
    //     await processDailySummaryReports({ timezone: timezone });
    // });

    // Aerator hourly aggregation - runs every hour, computes the just-completed hour
    schedule.scheduleJob({ minute: 5, tz: timezone }, async () => {
        await processAeratorCompletedHourAggregation(timezone);
    });

    // iot.feeder_hourly_mode_feed (total_esf) -- see aggregations/feeder-hourly-dispensed-feed-view.sql
    // schedule.scheduleJob({ minute: 0, tz: timezone }, async () => {
    //     await aggregateFeederHourlyModeFeedJob(timezone);
    // });
});


if (process.env.SERVER_NAME === HOST_NAME.NEXTVUE) {
    const timezone = 'Asia/Kolkata';

    // Check offline devices for inactive approval - runs daily at 9 AM IST for all active farms
    schedule.scheduleJob({ hour: 11, minute: 30, tz: timezone }, async () => {
        await checkOfflineDevicesForInactive();
    });

    // schedule.scheduleJob({ hour: 10, minute: 47, tz: timezone }, async () => {
    //     await generateSupportTicketDailyReport({ timezone: timezone });
    // });

    // Support Ticket Dashboard v2 — Chart.js dashboard rendered to PNG + Periskope send.
    schedule.scheduleJob({ hour: 10, minute: 47, tz: timezone }, async () => {
        await generateSupportTicketDailyReportV2();
    });

    // schedule.scheduleJob({ hour: 10, minute: 45, tz: timezone }, async () => {
    //     const yesterday = new Date();
    //     yesterday.setDate(yesterday.getDate() - 1);
    //     const dateString = yesterday.toISOString().split('T')[0];
    //     await generateFarmWiseImage(dateString);
    // });

    // Weekly farm-wise summary — runs every Monday at 10:50 IST (covers the trailing 7 days)
    // schedule.scheduleJob({ dayOfWeek: 1, hour: 10, minute: 50, tz: timezone }, async () => {
    //     const yesterday = new Date();
    //     yesterday.setDate(yesterday.getDate() - 1);
    //     const dateString = yesterday.toISOString().split('T')[0];
    //     await generateFarmWiseWeeklyImage(dateString);
    // });

    // Feeder Issues Summary — single-date table (AFC/Spinner/Auger/FDC breakdown), all active farms, all servers.
    schedule.scheduleJob({ hour: 21, minute: 0, tz: timezone }, async () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const dateString = yesterday.toISOString().split('T')[0];
        await generateFeederIssuesSummaryImage(dateString);
    });

    // Hydrophone Coverage by Pond — single-date, all active farms, all servers.
    // Every active pond (DOC > 15) split by ABW 6 g, flagging ABW >= 6 g ponds
    // not feeding in hydrophone mode. Left disabled until the recipient group
    // (HYDROPHONE_COVERAGE_GROUP_PHONE_NUMBERS) is confirmed.
    schedule.scheduleJob({ hour: 17, minute: 0, tz: timezone }, async () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const dateString = yesterday.toISOString().split('T')[0];
        await generateHydrophoneCoverageImage(dateString);
    });

    // Aerator ON sessions per local day (iot.aerator_sessions_bucket) -- feeds the
    // day-sheet timeline. Every 15 min so today's ongoing sessions stay current;
    // the job also recomputes yesterday to absorb late-arriving packets.
    // NEXTVUE-only for the same reason as the offline job below: the table is not
    // deployed elsewhere yet (aggregations/aerator-sessions-bucket-view.sql).
    schedule.scheduleJob('*/15 * * * *', async () => {
        await computeAeratorSessionsBucketJob({ daysBack: 1 });
    });

    // Aerator offline sessions -- feeds the aeration dashboard's "offline starters"
    // count. NEXTVUE-only for now: the aggregate + iot.aerator_sessions objects
    // (aggregations/aerator-offline-sessions-view.sql) are not deployed on the
    // other servers yet, and the job errors without them. Move it back up to the
    // shared */15 block once every server has run that file.
    schedule.scheduleJob('*/15 * * * *', computeAeratorSessionsJob);

    // Whatsapp alert for Ruijie Access Points status...
    schedule.scheduleJob('*/15 * * * *', checkRuijieAPStatus);

    // Cross-server farms sync — see workers/cron/sync-farms-all-servers.js.
    schedule.scheduleJob({ hour: 2, minute: 0, tz: timezone }, async () => {
        await syncFarmsAcrossServers();
    });
}

if (process.env.SERVER_NAME === HOST_NAME.JAZADCO) {
    const timezone = 'Asia/Riyadh';

    // Consolidated aeration fault report (every 30 min, currently-active faults only).
    // schedule.scheduleJob('*/30 * * * *', async () => { await aeratorFaultModuleReport({ timezone: timezone }); });

    // schedule.scheduleJob({ hour: 1, minute: 0, tz: timezone }, syncWeeklyTcf);

    //  Checktray Observation Report
    schedule.scheduleJob({ hour: [20], minute: 0, tz: timezone }, async () => {
        await checkTrayObservationsWhatsAppAlert({ timezone: timezone });
    });

    //  Checktray Observation Summary (module-wise)
    //  TEMP: firing at 21:00 IST (9 PM India) for testing — change back to 21:00 Riyadh later.
    schedule.scheduleJob({ hour: [21], minute: 0, tz: 'Asia/Kolkata' }, async () => {
        await checkTrayObservationSummaryWhatsApp({ timezone: timezone });
    });

    schedule.scheduleJob({ hour: [5, 17], minute: 0, tz: timezone }, async () => {
        await doWhatsAppAlert({ timezone: timezone });
    });

    schedule.scheduleJob({ hour: [7], minute: 0, tz: timezone }, async () => {
        await pondWaterExchange3DayReport({ timezone: timezone });
    });
    // schedule.scheduleJob({ hour: 9, minute: 0, tz: timezone }, async () => {
    //     await productionReportCron({ timezone });
    // });

    // PP Reports — data window: Day 05:00–17:00, Night 17:00–05:00 (Riyadh). Crons fire later.
    const ppTz = 'Asia/Riyadh';
    // schedule.scheduleJob({ hour: 18, minute: 0, tz: ppTz }, async () => {
    //     await ppDayShiftReportCron();
    // });
    // schedule.scheduleJob({ hour: 6, minute: 0, tz: ppTz }, async () => {
    //     await ppNightShiftReportCron();
    // });
    // schedule.scheduleJob({ hour: 18, minute: 30, tz: ppTz }, async () => {
    //     await ppCombinedReportCron();
    // });
}




