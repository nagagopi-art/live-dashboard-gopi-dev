import { createClient } from 'redis';
import { logger } from './logger.js';

const ENABLE_REDIS = process.env.ENABLE_REDIS !== 'false';

const PERISKOPE_URL = 'https://api.periskope.app/v1/message/send';
const AQUAEXCHANGE_URL = 'http://app.aquaexchange.com/api/general/send_whatsapp_msgs_to_nextvue_users/';
const AQUAEXCHANGE_TOKEN = 'e50f000f342fe8453e714454abac13be07f18ac3';

// WhatsApp blocks per sending number, so each one gets its own queue and its own
// clock. A single shared queue would make one tenant's traffic slow another's.
const QUEUE_PREFIX = 'whatsapp:queue';
// Set of throttle keys that currently have a queue, so the consumer can find them
// without SCANning the keyspace.
export const WHATSAPP_KEYS_SET = `${QUEUE_PREFIX}:keys`;
export const WHATSAPP_DLQ_KEY = `${QUEUE_PREFIX}:dead`;
const WHATSAPP_LOCK_KEY = `${QUEUE_PREFIX}:lock`;

export const queueKeyFor = (throttleKey) => `${QUEUE_PREFIX}:${throttleKey}`;

// Gap between two sends on the same throttle key. 10s is the top of the agreed
// 2-10s band, so a burst of N messages to one number takes roughly N x 10s.
const MIN_INTERVAL_MS = 10000;
// Total tries per message, not extra retries: 3 = one send plus two retries.
const MAX_ATTEMPTS = 3;
// How long the consumer waits when every queue is empty.
const IDLE_POLL_MS = 2000;
// Lock expiry. Long enough to survive a brief Redis hiccup, short enough that a
// crashed consumer frees the lock within a minute.
const LOCK_TTL_SECONDS = 60;
// How often a starting consumer retries when another instance holds the lock.
const LOCK_RETRY_MS = 30000;

let queueClient = null;

/**
 * Lazily create a dedicated Redis connection for the queue.
 *
 * Kept separate from interfaces/kv.js so queue traffic cannot stall unrelated
 * sensor KV reads and writes.
 */
const getQueueClient = async () => {
    if (!ENABLE_REDIS) return null;
    if (queueClient?.isReady) return queueClient;

    if (!queueClient) {
        queueClient = createClient({
            url: process.env.REDIS_URL || 'redis://localhost:6379'
        });
        queueClient.on('error', (err) => logger.error(`WhatsApp queue Redis error: ${err.message}`));
    }
    if (!queueClient.isOpen) {
        await queueClient.connect();
    }
    return queueClient;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ###################################### Periskope ######################################

/**
 * Validate and normalise a Periskope job.
 * Returns { job } or { reason } if the payload cannot be sent.
 */
const buildPeriskopeJob = (msg) => {
    const { chatId, phone, apiKey } = msg;

    if (!chatId) return { reason: 'missing chat id' };
    if (!phone) return { reason: 'missing sender phone' };
    if (!apiKey) return { reason: 'missing api key' };
    if (!msg.message && !msg.media) return { reason: 'no message or media' };

    return {
        job: {
            provider: 'periskope',
            // One queue per sending WhatsApp number.
            throttleKey: String(phone).trim(),
            chatId: String(chatId).trim(),
            message: msg.message || '',
            media: msg.media || null,
            replyTo: msg.replyTo || null,
            phone: String(phone).trim(),
            apiKey
        }
    };
};

const deliverToPeriskope = async (job) => {
    const body = { chat_id: job.chatId };
    if (job.message) body.message = job.message;
    if (job.media) body.media = job.media;
    if (job.replyTo) body.reply_to = job.replyTo;

    const res = await fetch(PERISKOPE_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${job.apiKey}`,
            'x-phone': job.phone
        },
        body: JSON.stringify(body)
    });

    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        return {
            ok: false,
            retryable: res.status >= 500 || res.status === 429,
            detail: `HTTP ${res.status} ${detail}`.trim()
        };
    }
    return { ok: true, detail: `HTTP ${res.status}` };
};

const describePeriskope = (job) => `${job.chatId} via ${job.phone}`;

// ###################################### AquaExchange ######################################

const buildAquaExchangeJob = (msg) => {
    const { phoneNumber, templateName } = msg;

    if (!phoneNumber) return { reason: 'invalid phone number' };
    if (!templateName) return { reason: 'missing template name' };

    return {
        job: {
            provider: 'aquaexchange',
            // A single shared credential, so one global queue for this provider.
            throttleKey: 'aquaexchange',
            phoneNumber: String(phoneNumber).trim(),
            templateName,
            message: msg.message || '',
            url: msg.url || '',
            bodyValues: msg.bodyValues || []
        }
    };
};

const deliverToAquaExchange = async (job) => {
    // This API wants country code and national number split apart.
    const digits = String(job.phoneNumber).replace(/[^\d]/g, '');
    if (digits.length < 10) {
        return { ok: false, retryable: false, detail: `unparseable phone number ${job.phoneNumber}` };
    }
    const nationalNumber = digits.slice(-10);
    const countryCode = digits.length > 10 ? digits.slice(0, digits.length - 10) : '91';

    const res = await fetch(AQUAEXCHANGE_URL, {
        method: 'post',
        headers: {
            'Authorization': `Token ${AQUAEXCHANGE_TOKEN}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            countrycode: `+${countryCode}`,
            template_name: job.templateName,
            mobile_no: nationalNumber,
            message: job.message,
            image_url: job.url,
            body_values: job.bodyValues
        })
    });

    if (!res.ok) {
        return {
            ok: false,
            retryable: res.status >= 500 || res.status === 429,
            detail: `HTTP ${res.status}`
        };
    }
    return { ok: true, detail: `HTTP ${res.status}` };
};

const describeAquaExchange = (job) => `${job.phoneNumber} [${job.templateName}]`;

// ###################################### Providers ######################################

const PROVIDERS = {
    periskope: { build: buildPeriskopeJob, deliver: deliverToPeriskope, describe: describePeriskope },
    aquaexchange: { build: buildAquaExchangeJob, deliver: deliverToAquaExchange, describe: describeAquaExchange }
};

// ###################################### Producer ######################################

/**
 * Enqueue one WhatsApp message.
 *
 * Returns { queued: true } once the payload is persisted - it does NOT mean the
 * message has been delivered. Delivery happens later, in the consumer.
 *
 * Credentials travel with the job because the consumer runs in a different
 * process and cannot see the caller's per-tenant apiKey/phone.
 *
 * @param {object} msg
 * @param {string} [msg.provider='periskope']  'periskope' or 'aquaexchange'.
 * @param {string} [msg.source]               Caller tag, for tracing in logs.
 *
 * Periskope fields:    chatId, message, media, replyTo, phone, apiKey
 * AquaExchange fields: phoneNumber, templateName, message, url, bodyValues
 */
export const enqueueWhatsAppMessage = async (msg) => {
    try {
        const { provider = 'periskope', source = 'unknown' } = msg || {};
        const handler = PROVIDERS[provider];
        if (!handler) {
            logger.warn(`WhatsApp enqueue skipped: unknown provider "${provider}"`);
            return { queued: false, reason: `unknown provider ${provider}` };
        }

        const { job, reason } = handler.build(msg || {});
        if (reason) {
            logger.warn(`WhatsApp enqueue skipped (${provider}): ${reason}`);
            return { queued: false, reason };
        }

        const client = await getQueueClient();
        if (!client) {
            logger.warn('WhatsApp enqueue skipped: Redis disabled');
            return { queued: false, reason: 'redis disabled' };
        }

        job.source = source;
        job.attempts = 0;
        job.enqueuedAt = new Date().toISOString();

        // Register the throttle key before pushing, so the consumer can never see
        // a queue it does not know to drain.
        await client.sAdd(WHATSAPP_KEYS_SET, job.throttleKey);
        // LPUSH + RPOP at the far end = FIFO.
        await client.lPush(queueKeyFor(job.throttleKey), JSON.stringify(job));
        return { queued: true };
    } catch (error) {
        logger.error(`WhatsApp enqueue failed: ${error.message}`);
        return { queued: false, reason: error.message };
    }
};

/**
 * Enqueue the same payload to several recipients - the drop-in replacement for
 * the `Promise.all(recipients.map(...))` fan-outs that cause simultaneous sends.
 *
 * Accepts an array or a comma-separated string, since callers read recipients
 * straight out of env vars. `recipientField` names the per-recipient key:
 * 'chatId' for Periskope, 'phoneNumber' for AquaExchange.
 */
export const enqueueWhatsAppMessages = async (recipients, payload, recipientField = 'chatId') => {
    const list = (Array.isArray(recipients) ? recipients : String(recipients || '').split(','))
        .map((r) => String(r).trim())
        .filter(Boolean);

    const results = [];
    for (const recipient of list) {
        results.push(await enqueueWhatsAppMessage({ ...payload, [recipientField]: recipient }));
    }
    return results;
};

/** Per-key queue depths plus the dead-letter count. For health checks. */
export const getWhatsAppQueueStats = async () => {
    try {
        const client = await getQueueClient();
        if (!client) return { enabled: false, pending: 0, dead: 0, byKey: {} };

        const keys = await client.sMembers(WHATSAPP_KEYS_SET);
        const byKey = {};
        let pending = 0;
        for (const k of keys) {
            const n = await client.lLen(queueKeyFor(k));
            byKey[k] = n;
            pending += n;
        }
        const dead = await client.lLen(WHATSAPP_DLQ_KEY);
        return { enabled: true, pending, dead, byKey };
    } catch (error) {
        logger.error(`WhatsApp queue stats failed: ${error.message}`);
        return { enabled: true, pending: 0, dead: 0, byKey: {}, error: error.message };
    }
};

// ###################################### Consumer ######################################

/**
 * Handle one message for one throttle key, applying the retry/DLQ rules.
 * Returns true if a message was processed, false if that queue was empty.
 */
const drainOneForKey = async (client, throttleKey) => {
    const key = queueKeyFor(throttleKey);
    const raw = await client.rPop(key);
    if (!raw) return false;

    let job;
    try {
        job = JSON.parse(raw);
    } catch (error) {
        logger.error(`WhatsApp consumer dropping unparseable job: ${error.message}`);
        return true;
    }

    const handler = PROVIDERS[job.provider];
    if (!handler) {
        logger.error(`WhatsApp consumer dropping job with unknown provider "${job.provider}"`);
        return true;
    }

    let outcome;
    try {
        outcome = await handler.deliver(job);
    } catch (error) {
        // Network/DNS/timeout - worth another attempt.
        outcome = { ok: false, retryable: true, detail: error.message };
    }
    job.attempts = (job.attempts || 0) + 1;
    const who = handler.describe(job);

    if (outcome.ok) {
        logger.info(`WhatsApp sent (${job.provider}) to ${who} from ${job.source} (${outcome.detail})`);
    } else if (outcome.retryable && job.attempts < MAX_ATTEMPTS) {
        logger.warn(`WhatsApp send (${job.provider}) to ${who} failed (${outcome.detail}); retry ${job.attempts}/${MAX_ATTEMPTS}`);
        // Back onto the tail, so one bad recipient cannot block everyone behind it.
        await client.lPush(key, JSON.stringify(job));
    } else {
        logger.error(`WhatsApp send (${job.provider}) to ${who} gave up after ${job.attempts} attempt(s): ${outcome.detail}`);
        // Drop the api key before parking: dead entries are kept for inspection
        // and there is no reason to leave a credential sitting in Redis.
        const { apiKey, ...safeJob } = job;
        await client.lPush(WHATSAPP_DLQ_KEY, JSON.stringify({ ...safeJob, failedAt: new Date().toISOString(), detail: outcome.detail }));
    }
    return true;
};

/**
 * Start the consumer loop. Exactly one process should run this - see
 * workers/whatsapp-sender.js, registered as its own single-instance pm2 app.
 *
 * Each round takes at most one message per throttle key and sends those
 * concurrently, then waits MIN_INTERVAL_MS. So any single WhatsApp number is
 * strictly throttled, while separate numbers do not slow each other down.
 */
export const startWhatsAppConsumer = async ({ signal } = {}) => {
    const client = await getQueueClient();
    if (!client) {
        console.warn('[whatsapp-queue] consumer not started: Redis disabled');
        logger.warn('WhatsApp consumer not started: Redis disabled');
        return;
    }

    // Guard against a second consumer (a stray manual run, a bad pm2 scale) -
    // two drains would defeat the spacing this module exists to enforce.
    //
    // Keep retrying rather than giving up: on a pm2 restart the outgoing process
    // can still be finishing a send, so the lock is briefly held and a single
    // attempt would lose the race and leave nothing draining until the next
    // restart. Retrying means that self-heals within LOCK_RETRY_MS.
    const lockId = `${process.pid}@${new Date().toISOString()}`;
    let waitingLogged = false;
    for (;;) {
        if (signal?.aborted) return;

        const acquired = await client.set(WHATSAPP_LOCK_KEY, lockId, {
            NX: true,
            EX: LOCK_TTL_SECONDS
        });
        if (acquired) break;

        // Log once per wait, not once per attempt, so a long-running peer does
        // not flood the log.
        if (!waitingLogged) {
            console.warn(`[whatsapp-queue] another consumer holds the lock (${await client.get(WHATSAPP_LOCK_KEY)}); retrying every ${LOCK_RETRY_MS}ms`);
            logger.warn('WhatsApp consumer waiting: another instance holds the lock');
            waitingLogged = true;
        }
        await sleep(LOCK_RETRY_MS);
    }

    console.log(`[whatsapp-queue] consumer started (interval ${MIN_INTERVAL_MS}ms per number, pid ${process.pid})`);
    logger.info(`WhatsApp consumer started (interval ${MIN_INTERVAL_MS}ms per number, pid ${process.pid})`);

    // Refresh the lock well inside its TTL so it stays ours while we run, but
    // expires on its own if this process dies without releasing it.
    const heartbeat = setInterval(() => {
        client.expire(WHATSAPP_LOCK_KEY, LOCK_TTL_SECONDS)
            .catch((err) => logger.error(`WhatsApp lock refresh failed: ${err.message}`));
    }, (LOCK_TTL_SECONDS * 1000) / 3);

    try {
        while (!signal?.aborted) {
            let keys = [];
            try {
                keys = await client.sMembers(WHATSAPP_KEYS_SET);
            } catch (error) {
                logger.error(`WhatsApp consumer read failed: ${error.message}`);
                await sleep(IDLE_POLL_MS);
                continue;
            }

            if (!keys.length) {
                await sleep(IDLE_POLL_MS);
                continue;
            }

            // One message per throttle key per round, sent in parallel across
            // keys: different WhatsApp numbers are rate-limited independently.
            const results = await Promise.all(keys.map((k) =>
                drainOneForKey(client, k).catch((error) => {
                    logger.error(`WhatsApp consumer failed for ${k}: ${error.message}`);
                    return false;
                })
            ));

            if (!results.some(Boolean)) {
                // Everything empty - wait before looking again.
                await sleep(IDLE_POLL_MS);
                continue;
            }

            // The point of the whole exercise: never two sends back to back on
            // the same number. Applies after failures too, so a broken provider
            // is not hammered.
            await sleep(MIN_INTERVAL_MS);
        }
    } finally {
        clearInterval(heartbeat);
        // Only release a lock we still own, so we cannot free a successor's lock.
        if (await client.get(WHATSAPP_LOCK_KEY) === lockId) {
            await client.del(WHATSAPP_LOCK_KEY).catch(() => {});
        }
        logger.info('WhatsApp consumer stopped');
    }
};
