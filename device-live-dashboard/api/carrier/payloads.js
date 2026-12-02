import express from 'express';
const { Router } = express;
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { getCarrierPayloadsFromDB, upsertCarrierPayloadsToDB } from '../../interfaces/db/carrier/payloads.js';
export const carrierPayloadsApiRouter = Router();

// Full data for every payload (e.g. Feeder) operated by a CarrierLocation --
// unlike /getconfiguration's payloads array, which is trimmed to
// {locationId, type, enabled, priority}. Keyed by the CarrierLocation's own
// id (same locationId used by /getLatestReading, /getCarrierTrips, etc.).
const getCarrierPayloads = async (request, response) => {
    try {
        const { locationId = '' } = request.query;
        if (!locationId) {
            return response.status(400).send('locationId is required');
        }

        const responses = await getCarrierPayloadsFromDB(locationId);
        const payloads = responses.length > 0 ? (responses[0].get(0) || []) : [];
        return response.status(200).send(payloads);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

// Upserts the payload list for a CarrierLocation (locationId in the URL
// params). Request body is an array of payload objects. A payload that
// already carries an `id` (i.e. one the caller already fetched from
// /getCarrierPayloads) is left untouched. Every id-less payload requires at
// least { type, priority, enabled }, with extra type-specific fields (e.g.
// the Feeder payload's gramsPerRotation) accepted as-is -- it's matched by
// `type` against whatever the CarrierLocation already operates (a
// CarrierLocation operates at most one Payload per type): a matching type
// gets updated in place, anything else becomes a brand-new Payload node.
// See upsertCarrierPayloadsToDB. Responds with a success message plus the
// CarrierLocation's full payload list freshly re-fetched (same shape as
// GET /getCarrierPayloads), rather than the raw per-item upsert results.
const upsertCarrierPayloads = async (request, response) => {
    try {
        const { locationId } = request.params;
        const payloads = request.body;
        if (!locationId) {
            return response.status(400).send('locationId is required');
        }
        if (!Array.isArray(payloads) || payloads.length === 0) {
            return response.status(400).send('Request body must be a non-empty array of payload objects');
        }
        const invalid = payloads.find(p => !p || typeof p !== 'object' ||
            (!p.id && (!p.type || p.priority === undefined || p.enabled === undefined)));
        if (invalid) {
            return response.status(400).send('Each new (id-less) payload requires type, priority and enabled');
        }

        await upsertCarrierPayloadsToDB(locationId, payloads);

        const responses = await getCarrierPayloadsFromDB(locationId);
        const updatedPayloads = responses.length > 0 ? (responses[0].get(0) || []) : [];
        return response.status(200).send({ message: 'Payloads updated successfully', payloads: updatedPayloads });
    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

carrierPayloadsApiRouter.get('/getCarrierPayloads', getCarrierPayloads);
carrierPayloadsApiRouter.put('/upsertCarrierPayloads/:locationId', authenticateUser, logUserActivity, upsertCarrierPayloads);
