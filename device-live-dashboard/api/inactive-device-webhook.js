import express from 'express';
import { pool } from '../interfaces/db/db_context.js';
import { driver } from '../interfaces/db/neo4j_context.js';
import { logger } from '../interfaces/logger.js';
import fetch from 'node-fetch';
import { enqueueWhatsAppMessage } from '../interfaces/whatsapp-queue.js';

const { Router } = express;
export const inactiveDeviceWebhookRouter = Router();

// Queued rather than sent here: the consumer spaces sends out per WhatsApp
// number. Callers discard the return value, so nothing needs the response body.
const sendPeriskopeReply = async (chatId, message) => {
    const { queued, reason } = await enqueueWhatsAppMessage({
        provider: 'periskope',
        chatId,
        message,
        phone: process.env.PERISKCOPE_NUMBER,
        apiKey: process.env.PERISKCOPE_API_KEY,
        source: 'inactive-device-webhook'
    });
    if (!queued) {
        logger.error(`[inactive-webhook] Periskope reply not queued for ${chatId}: ${reason}`);
        return null;
    }
    return { queued: true };
};

const markDevicesInactiveInNeo4j = async (locationIds) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (fl:FeederLocation)
            WHERE fl.id IN $locationIds
            SET fl.status = 'Inactive', fl.updatedAt = datetime()
            RETURN fl.id AS locationId, fl.name AS locationName
        `;
        const result = await session.run(query, { locationIds });
        return result.records.map(record => ({
            locationId: record.get('locationId'),
            locationName: record.get('locationName')
        }));
    } finally {
        await session.close();
    }
};

inactiveDeviceWebhookRouter.post('/webhook', async (request, response) => {
    try {
        const { event_type, data } = request.body;

        // Only process incoming messages
        if (event_type !== 'message.created' || !data) {
            return response.status(200).send({ status: 'ignored', reason: 'Not a message event' });
        }

        const { body, chat_id, from_me, quoted_message_id } = data;

        // Ignore messages sent by us
        if (from_me) {
            return response.status(200).send({ status: 'ignored', reason: 'Own message' });
        }

        if (!body || !chat_id) {
            return response.status(200).send({ status: 'ignored', reason: 'No body or chat_id' });
        }

        // Only process replies to our approval messages
        if (!quoted_message_id) {
            return response.status(200).send({ status: 'ignored', reason: 'Not a reply to an approval message' });
        }

        // Check if this reply is to one of our approval messages
        const pendingResult = await pool.query(
            `SELECT id, message_id, location_ids, device_ids
             FROM bo.inactive_approval_requests
             WHERE message_id = $1 AND status = 'pending'`,
            [quoted_message_id]
        );

        if (pendingResult.rows.length === 0) {
            return response.status(200).send({ status: 'ignored', reason: 'Not a reply to an approval request' });
        }

        const messageText = body.trim().toUpperCase();

        // Handle REJECT
        if (messageText === 'REJECT') {
            await pool.query(
                `UPDATE bo.inactive_approval_requests
                 SET status = 'rejected', processed_at = NOW()
                 WHERE message_id = $1 AND status = 'pending'`,
                [quoted_message_id]
            );
            await sendPeriskopeReply(chat_id, `*Device Status Update*\n\nThe request has been *rejected*. No devices were marked as Inactive.`);
            return response.status(200).send({ status: 'rejected' });
        }

        if (messageText !== 'APPROVE') {
            return response.status(200).send({ status: 'ignored', reason: 'Not an approval or rejection' });
        }

        let totalUpdated = 0;
        const updatedLocations = [];

        for (const row of pendingResult.rows) {
            const locationIds = row.location_ids;

            // Mark devices as Inactive in Neo4j
            const updated = await markDevicesInactiveInNeo4j(locationIds);
            totalUpdated += updated.length;

            if (updated.length > 0) {
                updatedLocations.push(...updated);
            }

            // Update approval request status
            await pool.query(
                `UPDATE bo.inactive_approval_requests
                 SET status = 'approved', approved_at = NOW(), processed_at = NOW()
                 WHERE id = $1`,
                [row.id]
            );
        }

        // Send confirmation reply
        let replyMessage = `*Device Status Update - Completed*\n\n`;
        replyMessage += `*${totalUpdated}* feeder location(s) have been marked as *Inactive*:\n\n`;

        for (let i = 0; i < updatedLocations.length; i++) {
            const loc = updatedLocations[i];
            replyMessage += `${i + 1}. ${loc.locationName} (${loc.locationId})\n`;
        }

        replyMessage += `\nUpdated on ${new Date().toISOString().split('T')[0]}.`;

        await sendPeriskopeReply(chat_id, replyMessage);

        logger.info(`[inactive-webhook] Approved and marked ${totalUpdated} devices as Inactive`);

        response.status(200).send({
            status: 'approved',
            totalUpdated,
            locations: updatedLocations
        });

    } catch (error) {
        logger.error(`[inactive-webhook] Error: ${error.message}`);
        response.status(500).send({ error: 'Internal server error' });
    }
});
