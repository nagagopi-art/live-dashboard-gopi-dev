import 'dotenv/config';
import { startWhatsAppConsumer } from '../interfaces/whatsapp-queue.js';
import { logger } from '../interfaces/logger.js';

/**
 * The only process that sends queued WhatsApp messages, for every provider.
 *
 * Registered as a single-instance pm2 app so all fire-and-forget WhatsApp traffic
 * funnels through one serial drain per sending number. Everything else only
 * enqueues.
 */

// The winston logger only attaches a Console transport outside production, so
// under pm2 (NODE_ENV=production) its output goes to logs/ and never reaches
// `pm2 logs`. Mirror the few lifecycle messages to stdout so the process is
// diagnosable from pm2 itself.
const say = (msg) => {
    console.log(`[whatsapp-sender] ${msg}`);
    logger.info(msg);
};

const controller = new AbortController();
let shuttingDown = false;

const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    say(`received ${sig}, finishing current message then exiting`);
    controller.abort();
    // Give the in-flight send and the lock release a moment to finish.
    setTimeout(() => process.exit(0), 15000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startWhatsAppConsumer({ signal: controller.signal })
    .then(() => {
        // The consumer returns early when Redis is disabled or another instance
        // holds the lock. Exiting here would make pm2 treat a deliberate no-op as
        // a crash and restart forever, so stay alive and idle instead - unless we
        // were actually asked to stop.
        if (shuttingDown) {
            say('stopped');
            process.exit(0);
        }
        // Only reachable when Redis is disabled - a held lock is now retried
        // inside the consumer rather than returning. Stay alive so pm2 does not
        // treat a deliberate no-op as a crash and restart forever.
        say('consumer not running (Redis disabled); idling');
        setInterval(() => {}, 1 << 30);
    })
    .catch((error) => {
        console.error(`[whatsapp-sender] crashed: ${error.message}`);
        logger.error(`WhatsApp sender crashed: ${error.message}`);
        process.exit(1);
    });
