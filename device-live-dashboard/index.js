
import 'dotenv/config';

import schedule from 'node-schedule';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { instrument } from '@socket.io/admin-ui';

import { starterApiRouter } from './api/starter-sensor.js';
import { starterV2ApiRouter } from './api/starter-sensorV2.js';
import { starterV2ReportsRouter } from './api/starter-v2-reports.js';
import { doApiRouter } from './api/do-sensor.js';
import { boApiRouter } from './api/bo.js';
import { hydrophoneApiRouter } from './api/hydrophone-sensor.js';
import { getDateInTimeZone, getTimezoneOffset, range } from './utils.js';
import { logger } from './interfaces/logger.js';
import cors from 'cors';
import { feederApiRouter, feederSensorApiRouter } from './api/feeder-sensor.js';
import { feederCompareRouter } from './api/feeder-sensor-compare.js';
import { deviceApiRouter } from './api/device.js';
import { aquaBotApiRouter } from './api/aqua_bot.js';
import { historicApiRouter } from './api/historic.js';
import { shrimpCounter } from './api/shrimp-counter.js';
import { processingPlantApiRouter } from './api/processing-plant/index.js';
import { waterPumpingApiRouter } from './api/water_pump_sensor.js';
import { amsApiRouter } from './api/ams.js';
import { waterLevelMonApiRouter } from './api/water_level_mon_sensor.js';
import { waterLevelSensorApiRouter } from './api/water_level_sensor.js';
import { waterFlowApiRouter } from './api/water_flow_sensor.js';
import { waterParametersApiRouter } from './api/water_parameters.js';
import feedSchedulerApiRouter from './api/feeder-scheduler-mode.js';
import feedChecktrayApiRouter from './api/feeder-checktray-mode.js';
import { rpcApiRouter } from './api/rpc.js';
import { appApiRouter } from './api/app.js';
import { reportsApiRouter } from './api/reports.js';
import hydrophoneFeederApiRouter from './api/feeder-hydrophone-mode.js';
import { alertsApiRouter } from './api/alerts.js';
import { truckApiRouter } from './api/truck-feed.js';
import { powerMonApiRouter } from './api/power-mon.js';
import { apfcApiRouter } from './api/apfc.js';
import { pumpmonEApiRouter } from './api/pumpmon-e.js';
import { pumpmonDApiRouter } from './api/pumpmon-d.js';
import { carrierApiRouter, carrierFeederApiRouter } from './api/carrier/index.js';
import { dasApiRouter } from './api/das.js';
import { pondBotApiRouter } from './api/pond_bot.js';
import { shrimpRouter } from './api/shrimp.js';
import { hatcheryRouter } from './api/hatchery/hatchery_routes.js';
import { pondPreparationApiRouter } from './api/pond_preparation.js';
import { waterCultureApiRouter } from './api/water_culture.js';
import { transportAcclimatizationApiRouter } from './api/transport_acclimitization.js';
import { summaryApiRouter } from './api/summary.js';
import { cropApiRouter } from './api/crop.js';
import { authPlatformApiRouter } from './api/auth-platform.js';
import { farmPondsApiRouter } from './api/farm-ponds.js';
import { userAuthApiRouter } from './api/user-auth.js';
import { liveFeedApiRouter } from './api/live_feed/index.js';
import { pondMediaApiRouter } from './api/pond-media.js';
import { throwsApiRouter } from './api/throws.js';
import { gatesApiRouter } from './api/gates.js';
import { userFarmsApiRouter } from './api/user-farms.js';
import { supportWebSocket } from './utils/support-websocket.js';
import { supportApiRouter } from './api/support/support_routes.js';
import { farmWiseStatsRouter } from './api/farm-wise-stats.js';
import { cronSourceRouter } from './api/cron-source.js';
import { cronSourceWeeklyRouter } from './api/cron-source-weekly.js';
import { feederIssuesSourceRouter } from './api/feeder-issues-source.js';
import { feederIssuesDailyRouter } from './api/feeder-issues-daily.js';
import { hydrophoneCoverageSourceRouter } from './api/hydrophone-coverage-source.js';
import { activeFarmsRouter } from './api/active-farms.js';
import { deviceStatusRouter } from './api/device-status.js';
import { pondFeedModeDailyRouter } from './api/pond-feed-mode-daily.js';
import { pondPerformanceRouter } from './api/pond-performance.js';
import { slotDispensedVsSFrameRouter } from './api/slot-dispensed-vs-sframe.js';
import { hourlyDispensedVsHFrameRouter } from './api/hourly-dispensed-vs-hframe.js';
import { feederDeviceTimelineRouter } from './api/feeder-device-timeline.js';
import { scheduleTemplateUsageRouter } from './api/schedule-template-usage.js';
import { alarmHeatmapRouter } from './api/alarm-heatmap.js';
import devicesApiRouter from './api/devices.js';
import waterPumpsApiRouter from './api/water-pumps.js';
import { SOCKET_CHANNELS } from './utils/socket-constants.js';
import mealSlotsApiRouter from './api/meal-slots-config.js';
import { statsApiRouter } from './api/stats.js';
import firmwareVersionApiRouter from './api/firmware-version.js';
import aquaBotProposalsApiRouter from './api/aquabot-proposals.js';
import periskopeChatsApiRouter from './api/periskope-chats.js';
import { neo4jSyncApiRouter } from './api/neo4j-sync.js';
import { inactiveDeviceWebhookRouter } from './api/inactive-device-webhook.js';
import { deviceProvisioningApiRouter } from './api/device-provisioning.js';
import { liveAerationApiRouter } from './api/live_aeration/index.js';
import { pondDailyFeedApiRouter } from './api/pond-daily-feed.js';
import { feederHourlyDispensedFeedApiRouter } from './api/feeder-hourly-dispensed-feed.js';
import { deviceReconnectionApiRouter } from './api/device-reconnection.js';
import { alarmsApiRouter } from './api/alarms/alarm_routes.js';
import { fileDownloadApiRouter } from './api/file-download.js';
import { feederMetricsApiRouter } from './api/feeder-metrics.js';
import { feederStatsApiRouter } from './api/feeder-stats.js';
import { benchApiRouter } from './api/bench.js';
import { feedmonManagerApiRouter } from './api/feedmonManager.js';
import { organizationsApiRouter } from './api/organizations.js';
import { pondsApiRouter } from './api/ponds.js';
import { farmTreeReportApiRouter } from './api/farm-tree-report.js';
import { userAnalyticsApiRouter } from './api/user-analytics.js';

// Sludge Check-Tray API
import { sludgeChecktrayRouter } from './api/sludge-checktray.js';

// Pond Water Color API
import { pondWaterColorRouter } from './api/pond-water-color.js';

const __dirname = path.resolve();

const app = express();

app.use(cors());

const server = createServer(app);

const io = new Server(server, {
    cors: {
        origin: ['https://admin.socket.io'],
        credentials: true
    }
});

global.io = io;

instrument(io, {
    auth: false
});

// Parse JSON request bodies with malformed JSON logging.
app.use((req, res, next) => {
    express.text({ type: 'application/json', limit: '5mb' })(req, res, () => {
        if (typeof req.body === 'string') {
            const raw = req.body;

            try {
                req.body = JSON.parse(raw);
            } catch (e) {
                const snippet = raw.slice(0, 200);

                logger.error(
                    `[malformed-json] endpoint=${req.method} ${req.originalUrl} ip=${req.ip} error="${e.message}" snippet="${snippet}" fullbody=${raw}`
                );

                req.body = {};
            }
        }

        next();
    });
});

app.get('/ping', (request, response) => {
    const { tz = 'Asia/Kolkata' } = request.headers;

    let offSet;

    try {
        offSet = Math.ceil(getTimezoneOffset(tz));
    } catch {
        return response.status(400).json({ error: 'Invalid timezone' });
    }

    response.send({
        serverEpoch: Date.now(),
        offset: offSet
    });
});

app.get('/debug/schedules', (_, res) => {
    const jobs = Object.entries(schedule.scheduledJobs).map(([name, job]) => ({
        name,
        nextRun: job.nextInvocation()?.toString() || null
    }));

    res.json({
        total: jobs.length,
        jobs
    });
});

// ============================================
// API ROUTES
// ============================================

app.use('/api/shrimp', shrimpRouter);
app.use('/api/starter', starterApiRouter);
app.use('/api/starter/v2/reports', starterV2ReportsRouter);
app.use('/api/starter/v2', starterV2ApiRouter);
app.use('/api/hydrophone', hydrophoneApiRouter);
app.use('/api/bo', boApiRouter);
app.use('/api/hatchery', hatcheryRouter);

app.use('/api/feeder/stats', feederStatsApiRouter);
app.use('/api/feeder', feederApiRouter);
app.use('/api/feeder-sensor', feederSensorApiRouter);
app.use('/api/feeder', feederCompareRouter);

app.use('/api/feedScheduler', feedSchedulerApiRouter);
app.use('/api/feedChecktray', feedChecktrayApiRouter);
app.use('/api/feedHydrophone', hydrophoneFeederApiRouter);

app.use('/api/do', doApiRouter);
app.use('/api/device', deviceApiRouter);
app.use('/api/aquabot', aquaBotApiRouter);
app.use('/api/historic', historicApiRouter);
app.use('/api/shrimpCounter', shrimpCounter);
app.use('/api/processingplant', processingPlantApiRouter);
app.use('/api/waterpumping', waterPumpingApiRouter);
app.use('/api/waterLevelMon', waterLevelMonApiRouter);
app.use('/api/waterLevelSensor', waterLevelSensorApiRouter);
app.use('/api/waterFlowMon', waterFlowApiRouter);
app.use('/api/ams', amsApiRouter);
app.use('/api/waterParameters', waterParametersApiRouter);

app.use('/api/rpc', rpcApiRouter);
app.use('/api', rpcApiRouter);
app.use('/api/app', appApiRouter);
app.use('/api/reports', reportsApiRouter);
app.use('/api/alerts', alertsApiRouter);
app.use('/api/truckfeed', truckApiRouter);
app.use('/api/pondPreparation', pondPreparationApiRouter);
app.use('/api/waterCulture', waterCultureApiRouter);
app.use('/api/transportAcclimatization', transportAcclimatizationApiRouter);
app.use('/api/powermon', powerMonApiRouter);
app.use('/api/apfc', apfcApiRouter);

// Sludge Check-Tray endpoints
app.use('/api/bo/sludge-checktray', sludgeChecktrayRouter);
app.use('/api/bo/pond-water-color', pondWaterColorRouter);

app.use('/api/pumpmone', pumpmonEApiRouter);
app.use('/api/pumpmond', pumpmonDApiRouter);
app.use('/api/carrier', carrierApiRouter);
app.use('/api/carrier-feeder', carrierFeederApiRouter);
app.use('/api/das', dasApiRouter);
app.use('/api/aquabot2', pondBotApiRouter);
app.use('/api/summary', summaryApiRouter);
app.use('/api/crop', cropApiRouter);
app.use('/api/auth-platform', authPlatformApiRouter);
app.use('/api/auth', userAuthApiRouter);
app.use('/api/farms', farmPondsApiRouter);
app.use('/api/live_feed', liveFeedApiRouter);
app.use('/api/pondMedia', pondMediaApiRouter);
app.use('/api/throws', throwsApiRouter);
app.use('/api/gates', gatesApiRouter);
app.use('/api/userFarms', userFarmsApiRouter);
app.use('/api/support', supportApiRouter);

app.use('/api/stats', farmWiseStatsRouter);
app.use('/api/stats', cronSourceRouter);
app.use('/api/stats', cronSourceWeeklyRouter);
app.use('/api/stats', feederIssuesSourceRouter);
app.use('/api/stats', feederIssuesDailyRouter);
app.use('/api/stats', hydrophoneCoverageSourceRouter);
app.use('/api/stats', activeFarmsRouter);
app.use('/api/stats', deviceStatusRouter);
app.use('/api/stats', pondFeedModeDailyRouter);
app.use('/api/stats', pondPerformanceRouter);
app.use('/api/stats', slotDispensedVsSFrameRouter);
app.use('/api/stats', hourlyDispensedVsHFrameRouter);
app.use('/api/stats', feederDeviceTimelineRouter);
app.use('/api/stats', scheduleTemplateUsageRouter);

app.use('/api/alarm-heatmap', alarmHeatmapRouter);
app.use('/api/devices', devicesApiRouter);
app.use('/api/water-pumps', waterPumpsApiRouter);
app.use('/api/mealSlots', mealSlotsApiRouter);
app.use('/api/stats', statsApiRouter);
app.use('/api/firmware', firmwareVersionApiRouter);
app.use('/api/aquabot-proposals', aquaBotProposalsApiRouter);
app.use('/api/periskope', periskopeChatsApiRouter);
app.use('/api/neo4j-sync', neo4jSyncApiRouter);
app.use('/api/inactive-devices', inactiveDeviceWebhookRouter);
app.use('/api/provisioning', deviceProvisioningApiRouter);
app.use('/api/live-aeration', liveAerationApiRouter);
app.use('/api/pondDailyFeed', pondDailyFeedApiRouter);
app.use('/api/device-reconnection', deviceReconnectionApiRouter);
app.use('/api/alarms', alarmsApiRouter);
app.use('/api/files', fileDownloadApiRouter);
app.use('/api/feeder-metrics', feederMetricsApiRouter);
app.use('/api/feeder-hourly-dispensed-feed', feederHourlyDispensedFeedApiRouter);
app.use('/api/bench', benchApiRouter);
app.use('/api/feedmonManager', feedmonManagerApiRouter);
app.use('/api/organizations', organizationsApiRouter);
app.use('/api/ponds', pondsApiRouter);
app.use('/api/farm-tree-report', farmTreeReportApiRouter);
app.use('/api/analytics', userAnalyticsApiRouter);

// ============================================
// SOCKET.IO
// ============================================

app.post('/api/pushToSocket', (req, res) => {
    try {
        const { event, data } = req.body;

        if (!event || typeof event !== 'string') {
            return res.status(400).json({ error: 'event is required and must be a string' });
        }

        if (!Array.isArray(data)) {
            return res.status(400).json({ error: 'data must be an array' });
        }

        for (const item of data) {
            io.emit(event, item);
        }

        return res.status(200).json({ status: 'ok' });
    } catch (error) {
        logger.error(error);
        return res.status(500).json({ error: error.message });
    }
});

app.use('/static', express.static('static'));

app.get('/', (_, res) =>
    res.sendFile('static/index.html', { root: __dirname })
);

app.get('/sim', (_, res) =>
    res.sendFile('static/simulate.html', { root: __dirname })
);

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

// ============================================
// IN-MEMORY SUBSCRIPTIONS
// ============================================

const subscriptions = {
    dashboard1: range(0, 100, 1),
    dashboard2: range(90, 200, 1)
};

const subscriptionsObj = {};

for (const key in subscriptions) {
    const items = subscriptions[key];

    for (const item of items) {
        subscriptionsObj[item] = Array.from(
            new Set([...(subscriptionsObj[item] || []), key])
        );
    }
}

// ============================================
// SOCKET CONNECTION HANDLING
// ============================================

io.on('connection', socket => {
    const queryParam = socket.handshake.query;

    const deviceId = queryParam.deviceId || '';

    if (deviceId) {
        socket.join(deviceId);
    }

    // Join farm-specific feeder rooms.
    for (const farmId of (queryParam.farmId || '')
        .split(',')
        .map(value => value.trim())) {
        if (farmId) {
            socket.join(`feeder:${farmId}`);
        }
    }

    socket.on('subscribe', dashboard => {
        if (dashboard) {
            socket.join(dashboard);
        }
    });

    socket.on('subscribeFeeder', farmIds => {
        for (const farmId of [].concat(farmIds || [])) {
            if (farmId) {
                socket.join(`feeder:${farmId}`);
            }
        }
    });

    socket.on('unsubscribeFeeder', farmIds => {
        for (const farmId of [].concat(farmIds || [])) {
            if (farmId) {
                socket.leave(`feeder:${farmId}`);
            }
        }
    });

    socket.on('disconnect', () => {
        socket.removeAllListeners();
    });

    // Support ticket channels
    socket.on('joinSupportTickets', () => {
        supportWebSocket.joinTicketsChannel(socket);
    });

    socket.on('joinSupportTicketMessages', ticketId => {
        supportWebSocket.joinTicketChannel(socket, ticketId);
    });

    // Handle support ticket message broadcasts.
    // These events use the channel helpers already defined in the project.
    socket.on('supportTicketsChannel', data => {
        const channel = SOCKET_CHANNELS.getTicketChannel();

        global.io.to(channel).emit('supportTicketsChannel', {
            ...(data || {})
        });
    });

    socket.on('supportTicketMessagesChannel', data => {
        if (!data?.ticketId) {
            return;
        }

        const channel = SOCKET_CHANNELS.getMessageChannel(data.ticketId);

        global.io.to(channel).emit(
            `supportTicketMessagesChannel:${data.ticketId}`,
            { ...data }
        );
    });

    // IoT device messages
    socket.on('iot-message', data => {
        if (!data?.deviceId || !data?.message) {
            return;
        }

        const rooms = subscriptionsObj[data.deviceId];

        if (rooms?.length) {
            io.to(rooms).emit('live', {
                deviceId: data.deviceId,
                ...data.message
            });
        }
    });

    // IoT device -> processing plant data
    socket.on('processingPlant-message', data => {
        if (!data?.deviceId || !data?.message) {
            return;
        }

        const rooms = subscriptionsObj[data.deviceId];

        if (rooms?.length) {
            io.to(rooms).emit('processingPlant', {
                deviceId: data.deviceId,
                ...data.message
            });
        }
    });
});

// ============================================
// SERVER START
// ============================================

server.keepAliveTimeout = 10000;

server.listen(
    { port: PORT, host: '0.0.0.0' },
    () => {
        logger.info(`Server is running on http://localhost:${PORT}`);
    }
);

// ============================================
// GRACEFUL SHUTDOWN
// ============================================

let isShuttingDown = false;

async function gracefulShutdown(signal) {
    if (isShuttingDown) {
        return;
    }

    isShuttingDown = true;

    logger.info(`\n${signal} received. Starting graceful shutdown...`);

    server.close(() => {
        logger.info('HTTP server closed');
    });

    try {
        const browserPool = (
            await import('./utils/puppeteer-pool.js')
        ).default;

        await browserPool.shutdown();

        logger.info('Browser pool shutdown complete');
    } catch (error) {
        logger.error('Error during browser pool shutdown:', error);
    }

    setTimeout(() => {
        logger.info('Graceful shutdown complete');
        process.exit(0);
    }, 5000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
