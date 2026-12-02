import { getAlgaeChemicalNamesFromDB, addAlgaeChemicalName, updateAlgaeChemicalNameInDB } from '../../interfaces/db/hatchery/algae_chemicals.js';
import { logger } from '../../interfaces/logger.js';

export const getAlgaeChemicalNames = async (request, response) => {
    try {
        const brandIdFilter = request.query.brandId ?? request.query.brand_id;
        const brandId = brandIdFilter ? Number(brandIdFilter) : null;

        if (brandIdFilter && (!Number.isInteger(brandId) || brandId <= 0)) {
            return response.status(400).json({
                success: false,
                error: 'brandId filter must be a positive integer'
            });
        }

        const data = await getAlgaeChemicalNamesFromDB(brandId);
        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: 'Internal server error'
        });
    }
};

export const updateAlgaeChemicalName = async (request, response) => {
    try {
        const id = Number(request.params.id);
        const { name, uomId, brandId } = request.body;

        if (!Number.isInteger(id) || id <= 0) {
            return response.status(400).json({
                success: false,
                error: 'Valid id is required'
            });
        }

        const updates = {};
        if (name !== undefined) {
            if (typeof name !== 'string' || !name.trim()) {
                return response.status(400).json({
                    success: false,
                    error: 'name must be a non-empty string'
                });
            }
            updates.name = name.trim();
        }
        if (uomId !== undefined) {
            const uomIdNum = Number(uomId);
            if (!Number.isInteger(uomIdNum) || uomIdNum <= 0) {
                return response.status(400).json({
                    success: false,
                    error: 'uomId must be a valid positive integer'
                });
            }
            updates.uomId = uomIdNum;
        }
        if (brandId !== undefined) {
            const brandIdNum = Number(brandId);
            if (!Number.isInteger(brandIdNum) || brandIdNum <= 0) {
                return response.status(400).json({
                    success: false,
                    error: 'brandId must be a valid positive integer'
                });
            }
            updates.brandId = brandIdNum;
        }

        if (Object.keys(updates).length === 0) {
            return response.status(400).json({
                success: false,
                error: 'At least one of name, uomId, or brandId is required'
            });
        }

        const data = await updateAlgaeChemicalNameInDB(id, updates);
        if (!data) {
            return response.status(404).json({
                success: false,
                error: 'Algae chemical not found'
            });
        }

        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        logger.error(error.message);
        if (error.code === '23505') {
            return response.status(409).json({
                success: false,
                error: 'Algae chemical name already exists'
            });
        }
        return response.status(500).json({
            success: false,
            error: 'Internal server error'
        });
    }
};

export const createAlgaeChemicalName = async (request, response) => {
    try {
        const name = (request.body.name ?? request.body.algaeChemicalName)?.trim();
        const uomId = Number(request.body.uomId ?? request.body.uom_id);
        const rawBrandId = request.body.brandId ?? request.body.brand_id;
        const brandId = (rawBrandId === undefined || rawBrandId === null || rawBrandId === '')
            ? null
            : Number(rawBrandId);

        const errors = [];
        if (!name) errors.push('name is required');
        if (!Number.isInteger(uomId) || uomId <= 0) errors.push('uomId is required');
        if (brandId !== null && (!Number.isInteger(brandId) || brandId <= 0)) errors.push('brandId must be a valid positive integer');

        if (errors.length) {
            return response.status(400).json({
                success: false,
                error: errors.join(', ')
            });
        }

        const data = await addAlgaeChemicalName({ brandId, name, uomId });

        return response.status(201).json({
            success: true,
            data
        });
    } catch (error) {
        if (error.statusCode) {
            return response.status(error.statusCode).json({
                success: false,
                error: error.message
            });
        }
        logger.error(error.message);
        if (error.code === '23505') {
            return response.status(409).json({
                success: false,
                error: 'Algae chemical name already exists'
            });
        }
        return response.status(500).json({
            success: false,
            error: 'Internal server error'
        });
    }
};
