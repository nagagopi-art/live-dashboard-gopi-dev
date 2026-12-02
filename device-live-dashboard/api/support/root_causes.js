import express from 'express';
const { Router } = express;
export const rootCauseMastersApiRouter = Router();

import { logger } from '../../interfaces/logger.js';
import {
    getRootCausesAndResolutionsFromDB,
    upsertRootCausesAndResolutionsInDB
} from '../../interfaces/db/support/root_causes.js';

// Management screen for one product type's root cause / resolution catalogs.
//
// Both lists are handled as a whole, not entry by entry: the screen shows the
// two columns, the user adds/renames/removes rows, and Save posts back what the
// lists should now contain. That is why there is one upsert here instead of
// separate create/update/delete endpoints.

// GET /api/support/masters/root-causes-resolutions?product_type=NextVue
export const getRootCausesAndResolutions = async (request, response) => {
    try {
        const { product_type, product_type_id } = request.query;

        if (!product_type && !product_type_id) {
            return response.status(400).send({
                error: 'Either product_type or product_type_id is required'
            });
        }

        const result = await getRootCausesAndResolutionsFromDB({
            productType: product_type,
            productTypeId: product_type_id
        });
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        if (/not found/i.test(error.message)) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({
            error: 'Internal server error while fetching root causes and resolutions'
        });
    }
};

// PUT /api/support/masters/root-causes-resolutions
//
// Body: { product_type, root_causes: [...], resolutions: [...] }
//
// Each list is the COMPLETE desired state. An entry carrying an id is kept
// (renamed if the name differs); an entry without an id is created; an existing
// id that is absent from the list is deleted. Sending a list back unchanged is
// a no-op, so both columns can be saved together even when only one changed.
export const upsertRootCausesAndResolutions = async (request, response) => {
    try {
        const { product_type, product_type_id, root_causes, resolutions } = request.body;

        if (!product_type && !product_type_id) {
            return response.status(400).send({
                error: 'Either product_type or product_type_id is required'
            });
        }

        // Both arrays are required rather than optional: an omitted list would
        // otherwise be indistinguishable from "the user cleared this column",
        // and would silently delete every entry in it.
        if (!Array.isArray(root_causes) || !Array.isArray(resolutions)) {
            return response.status(400).send({
                error: 'root_causes and resolutions must both be arrays (send the full list, not a delta)'
            });
        }

        const result = await upsertRootCausesAndResolutionsInDB(
            { productType: product_type, productTypeId: product_type_id },
            { rootCauses: root_causes, resolutions }
        );
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        if (/product type .* not found/i.test(error.message)) {
            return response.status(404).send({ error: error.message });
        }
        if (/requires a name/i.test(error.message)) {
            return response.status(400).send({ error: error.message });
        }
        // Unique violation on (product_type_id, name).
        if (error.code === '23505') {
            return response.status(400).send({
                error: 'Duplicate name — each root cause and resolution must be unique within a product type'
            });
        }
        response.status(500).send({
            error: 'Internal server error while saving root causes and resolutions'
        });
    }
};

rootCauseMastersApiRouter.get('/root-causes-resolutions', getRootCausesAndResolutions);
rootCauseMastersApiRouter.put('/root-causes-resolutions', upsertRootCausesAndResolutions);
