import {
    createBrandInDB,
    createUomInDB,
    createFeedTypeWithUomInDB,
    getBrandsFromDB,
    getUomsFromDB,
    getFeedTypesFromDB,
    updateBrandInDB,
    updateUomInDB,
    updateFeedTypeInDB
} from '../../interfaces/db/hatchery/feeds.js';
import { logger } from '../../interfaces/logger.js';

const toPositiveInteger = (value) => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : null;
};

const handleFeedError = (error, response) => {
    if (error.statusCode) {
        return response.status(error.statusCode).json({
            success: false,
            error: error.message
        });
    }

    if (error.code === '23505') {
        return response.status(409).json({
            success: false,
            error: 'Record already exists'
        });
    }

    logger.error(error.message);
    return response.status(500).json({
        success: false,
        error: 'Internal server error'
    });
};

export const createFeedMaster = async (request, response) => {
    try {
        const brandName = (request.body.brandName ?? request.body.brand_name)?.trim();
        const brandId = toPositiveInteger(request.body.brandId ?? request.body.brand_id);
        const feedTypeName = (request.body.feedTypeName ?? request.body.feed_type_name)?.trim();
        const uomId = toPositiveInteger(request.body.uomId ?? request.body.uom_id);
        const uomSymbol = (request.body.uomSymbol ?? request.body.uom_symbol)?.trim();

        // Case 1: Brand only
        if (brandName && !feedTypeName && !uomId && !brandId && !uomSymbol) {
            const data = await createBrandInDB(brandName);
            return response.status(201).json({
                success: true,
                message: 'Brand created successfully',
                data
            });
        }

        // Case 2: UOM only
        if (uomSymbol && !brandName && !feedTypeName && !brandId && !uomId) {
            const data = await createUomInDB(uomSymbol);
            return response.status(201).json({
                success: true,
                message: 'UOM created successfully',
                data
            });
        }

        // Case 3: Feed type (requires brandId and uomId)
        if (feedTypeName || uomId || brandId) {
            const errors = [];
            if (!brandId) errors.push('brandId is required');
            if (!feedTypeName) errors.push('feedTypeName is required');
            if (!uomId) errors.push('uomId is required');

            if (errors.length) {
                return response.status(400).json({
                    success: false,
                    error: errors.join(', ')
                });
            }

            const data = await createFeedTypeWithUomInDB({ brandId, feedTypeName, uomId });
            return response.status(201).json({
                success: true,
                message: 'Feed type created successfully',
                data
            });
        }

        return response.status(400).json({
            success: false,
            error: 'Provide either brandName (for brand), uomSymbol (for UOM), or brandId + feedTypeName + uomId (for feed type)'
        });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const updateBrand = async (request, response) => {
    try {
        const id = toPositiveInteger(request.params.id);
        const brandName = request.body.brandName?.trim();

        if (!id) {
            return response.status(400).json({ success: false, error: 'Valid id is required' });
        }
        if (!brandName) {
            return response.status(400).json({ success: false, error: 'brandName is required' });
        }

        const data = await updateBrandInDB(id, brandName);
        if (!data) {
            return response.status(404).json({ success: false, error: 'Brand not found' });
        }

        return response.status(200).json({ success: true, message: 'Brand updated successfully', data });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const updateUom = async (request, response) => {
    try {
        const id = toPositiveInteger(request.params.id);
        const uomSymbol = request.body.uomSymbol?.trim();

        if (!id) {
            return response.status(400).json({ success: false, error: 'Valid id is required' });
        }
        if (!uomSymbol) {
            return response.status(400).json({ success: false, error: 'uomSymbol is required' });
        }

        const data = await updateUomInDB(id, uomSymbol);
        if (!data) {
            return response.status(404).json({ success: false, error: 'UOM not found' });
        }

        return response.status(200).json({ success: true, message: 'UOM updated successfully', data });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const updateFeedType = async (request, response) => {
    try {
        const id = toPositiveInteger(request.params.id);
        const { feedTypeName, uomId, brandId } = request.body;

        if (!id) {
            return response.status(400).json({ success: false, error: 'Valid id is required' });
        }

        const updates = {};
        if (feedTypeName !== undefined) {
            if (typeof feedTypeName !== 'string' || !feedTypeName.trim()) {
                return response.status(400).json({ success: false, error: 'feedTypeName must be a non-empty string' });
            }
            updates.feedTypeName = feedTypeName.trim();
        }
        if (uomId !== undefined) {
            const uomIdNum = toPositiveInteger(uomId);
            if (!uomIdNum) {
                return response.status(400).json({ success: false, error: 'uomId must be a valid positive integer' });
            }
            updates.uomId = uomIdNum;
        }
        if (brandId !== undefined) {
            const brandIdNum = toPositiveInteger(brandId);
            if (!brandIdNum) {
                return response.status(400).json({ success: false, error: 'brandId must be a valid positive integer' });
            }
            updates.brandId = brandIdNum;
        }

        if (Object.keys(updates).length === 0) {
            return response.status(400).json({ success: false, error: 'At least one of feedTypeName, uomId, or brandId is required' });
        }

        const data = await updateFeedTypeInDB(id, updates);
        if (!data) {
            return response.status(404).json({ success: false, error: 'Feed type not found' });
        }

        return response.status(200).json({ success: true, message: 'Feed type updated successfully', data });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const getBrands = async (_request, response) => {
    try {
        const data = await getBrandsFromDB();
        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const getUoms = async (_request, response) => {
    try {
        const data = await getUomsFromDB();
        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        return handleFeedError(error, response);
    }
};

export const getFeedTypes = async (request, response) => {
    try {
        const brandIdFilter = request.query.brandId ?? request.query.brand_id;
        const brandId = brandIdFilter ? toPositiveInteger(brandIdFilter) : null;

        if (brandIdFilter && !brandId) {
            return response.status(400).json({
                success: false,
                error: 'brandId filter must be a positive integer'
            });
        }

        const data = await getFeedTypesFromDB(brandId);
        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        return handleFeedError(error, response);
    }
};
