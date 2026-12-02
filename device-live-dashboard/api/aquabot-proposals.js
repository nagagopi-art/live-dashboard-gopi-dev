import express from 'express';
const { Router } = express;
import FormData from 'form-data';
import fetch from 'node-fetch';
import { logger } from '../interfaces/logger.js';
import {
    createAquaBotProposal as createAquaBotProposalFromDB,
    getAquaBotProposals as getAquaBotProposalsFromDB,
    updateAquaBotProposalWhatsAppStatus as updateAquaBotProposalWhatsAppStatusFromDB,
    updateAquaBotProposalRemarks as updateAquaBotProposalRemarksFromDB
} from '../interfaces/db/aquabot_proposals.js';

const router = Router();

const FILEUPLOAD_URL = process.env.FILEUPLOAD_URL || 'http://localhost:9090';

const PERISKOPE_URL = 'https://api.periskope.app/v1/message/send';

const INTERAKT_API_URL = 'https://api.interakt.ai/v1/public/message/';
const INTERAKT_API_KEY = process.env.INTERAKT_API_KEY;

const PROPOSAL_CALLBACK_NUMBER = '+593 98 654 2307';

// Which WhatsApp provider ('interakt' or 'periskope') and which Interakt
// template name to use for a given lead language, overridable per language
// via AQUABOT_PROPOSAL_PROVIDER_<LANG> / AQUABOT_PROPOSAL_INTERAKT_TEMPLATE_<LANG>.
const DEFAULT_PROPOSAL_PROVIDER_BY_LANGUAGE = { es: 'interakt', en: 'periskope' };

const getProposalProvider = (language) => {
    const envValue = process.env[`AQUABOT_PROPOSAL_PROVIDER_${(language || '').toUpperCase()}`];
    return (envValue || DEFAULT_PROPOSAL_PROVIDER_BY_LANGUAGE[language] || 'periskope').toLowerCase();
};

const getInteraktTemplateName = (language) =>
    process.env[`AQUABOT_PROPOSAL_INTERAKT_TEMPLATE_${(language || '').toUpperCase()}`] || `aquabot_route_proposal_${language}`;

const PROPOSAL_MESSAGE_BY_LANGUAGE = {
    es: ({ name, farmName, areaHa, tripLengthKm }) =>
        `Hola ${name}, gracias por usar el planificador de rutas AquaBot.\n\nLe enviamos la propuesta para *${farmName}*: área de la piscina ${areaHa} ha, recorrido de alimentación ${tripLengthKm}.\n\nAbra el PDF para ver el mapa de la ruta, las zonas de alimentación y los resultados de la simulación. Si desea una demostración en su piscina, escríbanos o llámenos por WhatsApp al ${PROPOSAL_CALLBACK_NUMBER}.`,
    en: ({ name, farmName, areaHa, tripLengthKm }) =>
        `Hi ${name}, thanks for using the AquaBot planner.\n\nHere is the proposal for *${farmName}*: pond area ${areaHa} ha, feeding trip ${tripLengthKm}.\n\nOpen the PDF to see the route map, the feed zones and the simulation results. If you'd like a demo on your pond, message or call us on WhatsApp at ${PROPOSAL_CALLBACK_NUMBER}.`
};

const uploadJsonToStorage = async (data, filename) => {
    const form = new FormData();
    const buffer = Buffer.from(JSON.stringify(data, null, 2));
    form.append('file', buffer, { filename, contentType: 'application/json' });
    form.append('path', 'aquabot-proposals');

    const response = await fetch(`${FILEUPLOAD_URL}/upload`, {
        method: 'POST',
        body: form,
        headers: form.getHeaders()
    });

    const result = await response.json();
    if (!result.filename) {
        throw new Error('File upload failed');
    }
    return result.filename.replace('https://', 'http://');
};

// Sends the proposal via Periskope: plain text (localized by language) + PDF document.
const sendViaPeriskope = async ({ countryCode, nationalNumber, language, name, farmName, areaHa, tripLengthKm, pdfUrl }) => {
    if (!process.env.PERISKCOPE_API_KEY || !process.env.PERISKCOPE_NUMBER) {
        logger.warn('PERISKCOPE_API_KEY/PERISKCOPE_NUMBER not set; skipping aquabot proposal WhatsApp message');
        return { sent: false, messageId: null };
    }

    const buildMessage = PROPOSAL_MESSAGE_BY_LANGUAGE[language] || PROPOSAL_MESSAGE_BY_LANGUAGE.en;
    const message = buildMessage({ name, farmName, areaHa, tripLengthKm });

    const digits = `${countryCode}${nationalNumber}`.replace(/[^\d]/g, '');
    const chatId = `${digits}@c.us`;

    const response = await fetch(PERISKOPE_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${process.env.PERISKCOPE_API_KEY}`,
            'x-phone': process.env.PERISKCOPE_NUMBER
        },
        body: JSON.stringify({
            chat_id: chatId,
            message,
            media: { type: 'document', url: pdfUrl, filedata: '', filename: 'Aquabot_Route_Proposal.pdf' }
        })
    });

    const result = await response.json().catch(() => ({}));
    const messageId = result?.id || result?.message_id || result?.unique_id
        || result?.data?.id || result?.data?.message_id || result?.data?.unique_id || null;
    const sent = response.ok;
    if (!sent) {
        logger.error(`Periskope WhatsApp send failed (${response.status}): ${JSON.stringify(result)}`);
    }
    return { sent, messageId };
};

// Sends the proposal via an Interakt approved WhatsApp template for the given
// language (PDF header, name/farm/area/route-length body, static call button).
const sendViaInterakt = async ({ countryCode, nationalNumber, language, name, farmName, areaHa, tripLengthKm, pdfUrl }) => {
    if (!INTERAKT_API_KEY) {
        logger.warn('INTERAKT_API_KEY not set; skipping aquabot proposal WhatsApp message');
        return { sent: false, messageId: null };
    }

    const payload = {
        countryCode: countryCode.startsWith('+') ? countryCode : `+${countryCode}`,
        phoneNumber: nationalNumber,
        callbackData: 'aquabot_route_proposal',
        type: 'Template',
        template: {
            name: getInteraktTemplateName(language),
            languageCode: language,
            headerValues: [pdfUrl],
            fileName: 'Aquabot_Route_Proposal.pdf',
            bodyValues: [name, farmName, areaHa, tripLengthKm]
        }
    };

    const response = await fetch(INTERAKT_API_URL, {
        method: 'POST',
        headers: {
            'Authorization': `Basic ${INTERAKT_API_KEY}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => ({}));
    const sent = response.ok && result.result === true;
    if (!sent) {
        logger.error(`Interakt WhatsApp send failed (${response.status}): ${JSON.stringify(result)}`);
    }
    return { sent, messageId: result.id || null };
};

// Routes the proposal WhatsApp message to the provider configured for the
// lead's language (see getProposalProvider) - Interakt template or Periskope
// plain message.
const sendProposalWhatsAppMessage = async ({ countryCode, nationalNumber, language, name, farmName, areaHa, totalTripM, pdfUrl }) => {
    if (!countryCode || !nationalNumber) {
        logger.warn('Aquabot proposal WhatsApp message skipped: missing phone number');
        return { sent: false, messageId: null };
    }

    const tripLengthKm = `${(Number(totalTripM) / 1000).toFixed(1)} km`;
    const args = { countryCode, nationalNumber, language, name, farmName, areaHa: Number(areaHa).toFixed(1), tripLengthKm, pdfUrl };

    return getProposalProvider(language) === 'interakt' ? sendViaInterakt(args) : sendViaPeriskope(args);
};

// POST - Create aquabot proposal from a proposal payload
router.post('/', async (req, res) => {
    try {
        const payload = req.body;
        const { lead, pond, route, proposal_pdf_url } = payload || {};

        if (!lead || !pond || !route) {
            return res.status(400).send({ error: 'Missing required fields: lead, pond, route' });
        }

        const extracted = {
            name: lead.name,
            farm_name: lead.farm_name,
            country_code: lead.phone?.country_code,
            national_number: lead.phone?.national_number,
            language: lead.language,
            area_ha: pond.area_ha,
            total_trip_m: route.total_trip_m,
            proposal_pdf_url
        };

        const safeFarmName = (lead.farm_name || 'unknown-farm').trim().replace(/[^a-zA-Z0-9_-]+/g, '-');
        const filename = `proposal-${safeFarmName}.json`;
        const file_url = await uploadJsonToStorage(payload, filename);

        let result = await createAquaBotProposalFromDB({ ...extracted, file_url });

        try {
            const { sent, messageId } = await sendProposalWhatsAppMessage({
                countryCode: extracted.country_code,
                nationalNumber: extracted.national_number,
                language: extracted.language,
                name: extracted.name,
                farmName: extracted.farm_name,
                areaHa: extracted.area_ha,
                totalTripM: extracted.total_trip_m,
                pdfUrl: extracted.proposal_pdf_url
            });
            result = await updateAquaBotProposalWhatsAppStatusFromDB(result.id, { whatsapp_message_id: messageId, whatsapp_sent: sent });
        } catch (whatsappError) {
            logger.error(`Aquabot proposal WhatsApp send failed: ${whatsappError.message}`);
        }

        res.status(200).send({ message: 'Aquabot proposal saved successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error while saving aquabot proposal' });
    }
});

// GET - List aquabot proposals (filters: id, farm_name, language, whatsapp_sent, limit, offset)
router.get('/', async (req, res) => {
    try {
        const { id, farm_name, language, whatsapp_sent, limit, offset } = req.query;

        const result = await getAquaBotProposalsFromDB({
            id,
            farm_name,
            language,
            whatsapp_sent: whatsapp_sent !== undefined ? whatsapp_sent === 'true' : undefined,
            limit: limit ? Number(limit) : undefined,
            offset: offset ? Number(offset) : undefined
        });

        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error while fetching aquabot proposals' });
    }
});

// PUT - Update remarks on an aquabot proposal
router.put('/:id/remarks', async (req, res) => {
    try {
        const { id } = req.params;
        const { remarks } = req.body;

        if (remarks === undefined) {
            return res.status(400).send({ error: 'Missing required field: remarks' });
        }

        const result = await updateAquaBotProposalRemarksFromDB(id, remarks);
        if (!result) {
            return res.status(404).send({ error: 'Aquabot proposal not found' });
        }

        res.status(200).send({ message: 'Remarks updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error while updating remarks' });
    }
});

export default router;
