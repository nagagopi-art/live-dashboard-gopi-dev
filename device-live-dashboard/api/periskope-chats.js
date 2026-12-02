import express from 'express';
const { Router } = express;
import fetch from 'node-fetch';
import { logger } from '../interfaces/logger.js';

const router = Router();

const PERISKOPE_CHATS_URL = 'https://api.periskope.app/v1/chats?offset=0&limit=1000&chat_type=group';
// const PERISKOPE_SEND_URL = 'https://api.periskope.app/v1/message/send';


const fetchChats = async () => {
    const response = await fetch(PERISKOPE_CHATS_URL, {
        method: 'GET',
        headers: {
            'Authorization': `Bearer ${process.env.PERISKCOPE_API_KEY}`,
            'x-phone': process.env.PERISKCOPE_NUMBER
        }
    });

    if (!response.ok) {
        throw new Error(`Periskope API error: ${response.status} ${response.statusText}`);
    }

    return await response.json();
};

// const sendSingleMessage = async (chatId, message) => {
//     const response = await fetch(PERISKOPE_SEND_URL, {
//         method: 'POST',
//         headers: {
//             'Content-Type': 'application/json',
//             'Authorization': `Bearer ${process.env.PERISKCOPE_API_KEY}`,
//             'x-phone': process.env.PERISKCOPE_NUMBER
//         },
//         body: JSON.stringify({ chat_id: chatId, message })
//     });

//     if (!response.ok) {
//         const errText = await response.text();
//         throw new Error(`${response.status} ${response.statusText}: ${errText}`);
//     }

//     return await response.json();
// };

// POST /api/periskope/send
// Body: { chatIds: string[], message: string }
// router.post('/send', async (req, res) => {
//     const { chatIds, message } = req.body;

//     if (!Array.isArray(chatIds) || chatIds.length === 0) {
//         return res.status(400).send({ error: 'chatIds must be a non-empty array' });
//     }
//     if (!message || typeof message !== 'string' || !message.trim()) {
//         return res.status(400).send({ error: 'message is required and must be a non-empty string' });
//     }

//     const settled = await Promise.allSettled(
//         chatIds.map(chatId =>
//             sendSingleMessage(chatId, message.trim())
//                 .then(data => ({ chat_id: chatId, success: true, data }))
//         )
//     );

//     const results = settled.map((result, i) => {
//         if (result.status === 'fulfilled') return result.value;
//         logger.error(`Periskope send failed for ${chatIds[i]}: ${result.reason.message}`);
//         return { chat_id: chatIds[i], success: false, error: result.reason.message };
//     });

//     const successCount = results.filter(r => r.success).length;

//     res.status(200).send({
//         total: results.length,
//         success: successCount,
//         failed: results.length - successCount,
//         results
//     });
// });

// GET - Fetch chats and return unique groups
router.get('/merge', async (_req, res) => {
    try {
        const result = await fetchChats();
        const chats = Array.isArray(result) ? result : (result.data || result.chats || []);

        // Deduplicate by chat_id
        const uniqueMap = new Map();
        for (const chat of chats) {
            const key = chat.chat_id || chat.id;
            if (!uniqueMap.has(key)) {
                uniqueMap.set(key, chat);
            }
        }

        const uniqueGroups = Array.from(uniqueMap.values()).map(chat => ({
            chat_id: chat.chat_id,
            chat_name: chat.chat_name,
            org_phone: chat.org_phone
        }));

        res.status(200).send({
            total: uniqueGroups.length,
            data: uniqueGroups
        });
    } catch (error) {
        logger.error('Error fetching Periskope chats: ' + error.message);
        res.status(500).send({ error: 'Internal server error while fetching chats' });
    }
});

export default router;
