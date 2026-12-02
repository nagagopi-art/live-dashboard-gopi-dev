import { logger } from '../../interfaces/logger.js';
import {
    createFeedInventoryInDB,
    getFeedInventoryFromDB,
    getFeedInventoryByIdFromDB,
    updateFeedInventoryInDB,
    deleteFeedInventoryFromDB,
    feedInventoryItemCodeExistsInDB,
    createAlgaeChemicalInventoryInDB,
    getAlgaeChemicalInventoryFromDB,
    getAlgaeChemicalInventoryByIdFromDB,
    updateAlgaeChemicalInventoryInDB,
    deleteAlgaeChemicalInventoryFromDB,
    createProbioticsInventoryInDB,
    getProbioticsInventoryFromDB,
    getProbioticsInventoryByIdFromDB,
    updateProbioticsInventoryInDB,
    deleteProbioticsInventoryFromDB,
    createChemicalsInventoryInDB,
    getChemicalsInventoryFromDB,
    getChemicalsInventoryByIdFromDB,
    updateChemicalsInventoryInDB,
    deleteChemicalsInventoryFromDB,
} from '../../interfaces/db/hatchery/inventory.js';

const parsePagination = (query) => ({
    limit: query.limit !== undefined ? parseInt(query.limit) : undefined,
    offset: query.offset !== undefined ? parseInt(query.offset) : undefined,
});

// ─────────────────────────────────────────────
// FEED INVENTORY
// ─────────────────────────────────────────────

export const createFeedInventory = async (req, res) => {
    try {
        const { itemCode, date, feedTypeId, uomId, quantity, consumedQuantity, status } = req.body;
        if (!itemCode || !date || !feedTypeId || !uomId || quantity === undefined) {
            return res.status(400).json({ success: false, error: 'itemCode, date, feedTypeId, uomId and quantity are required' });
        }
        const exists = await feedInventoryItemCodeExistsInDB(itemCode);
        if (exists) {
            return res.status(409).json({ success: false, error: `Item code '${itemCode}' already exists` });
        }
        const result = await createFeedInventoryInDB({ itemCode, date, feedTypeId, uomId, quantity, consumedQuantity, status });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getFeedInventory = async (req, res) => {
    try {
        const { limit, offset } = parsePagination(req.query);
        const result = await getFeedInventoryFromDB({ limit, offset });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getFeedInventoryByStatus = async (req, res) => {
    try {
        const { status } = req.params;
        const { limit, offset } = parsePagination(req.query);
        const result = await getFeedInventoryFromDB({ limit, offset, status });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getFeedInventoryById = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getFeedInventoryByIdFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Feed inventory record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateFeedInventory = async (req, res) => {
    try {
        const { id } = req.params;
        if (!Object.keys(req.body).length) {
            return res.status(400).json({ success: false, error: 'At least one field is required' });
        }
        const result = await updateFeedInventoryInDB(id, req.body);
        if (!result) return res.status(404).json({ success: false, error: 'Feed inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteFeedInventory = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteFeedInventoryFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Feed inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// ALGAE CHEMICAL INVENTORY
// ─────────────────────────────────────────────

export const createAlgaeChemicalInventory = async (req, res) => {
    try {
        const { itemCode, date, chemicalId, uomId, grade, quantity, consumedQuantity, status } = req.body;
        if (!itemCode || !date || !chemicalId || !uomId || quantity === undefined) {
            return res.status(400).json({ success: false, error: 'itemCode, date, chemicalId, uomId and quantity are required' });
        }
        const result = await createAlgaeChemicalInventoryInDB({ itemCode, date, chemicalId, uomId, grade, quantity, consumedQuantity, status });
        if (result.conflict) {
            return res.status(409).json({ success: false, error: `Item code '${itemCode}' already exists in inventory` });
        }
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getAlgaeChemicalInventory = async (req, res) => {
    try {
        const { limit, offset } = parsePagination(req.query);
        const result = await getAlgaeChemicalInventoryFromDB({ limit, offset });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getAlgaeChemicalInventoryByStatus = async (req, res) => {
    try {
        const { status } = req.params;
        const { limit, offset } = parsePagination(req.query);
        const result = await getAlgaeChemicalInventoryFromDB({ limit, offset, status });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getAlgaeChemicalInventoryById = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getAlgaeChemicalInventoryByIdFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical inventory record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateAlgaeChemicalInventory = async (req, res) => {
    try {
        const { id } = req.params;
        if (!Object.keys(req.body).length) {
            return res.status(400).json({ success: false, error: 'At least one field is required' });
        }
        const result = await updateAlgaeChemicalInventoryInDB(id, req.body);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteAlgaeChemicalInventory = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteAlgaeChemicalInventoryFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// PROBIOTICS INVENTORY
// ─────────────────────────────────────────────

export const createProbioticsInventory = async (req, res) => {
    try {
        const { itemCode, date, probioticId, uomId, quantity, consumedQuantity, status } = req.body;
        if (!itemCode || !date || !probioticId || !uomId || quantity === undefined) {
            return res.status(400).json({ success: false, error: 'itemCode, date, probioticId, uomId and quantity are required' });
        }
        const result = await createProbioticsInventoryInDB({ itemCode, date, probioticId, uomId, quantity, consumedQuantity, status });
        if (result.conflict) {
            return res.status(409).json({ success: false, error: `Item code '${itemCode}' already exists in inventory` });
        }
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getProbioticsInventory = async (req, res) => {
    try {
        const { limit, offset } = parsePagination(req.query);
        const result = await getProbioticsInventoryFromDB({ limit, offset });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getProbioticsInventoryByStatus = async (req, res) => {
    try {
        const { status } = req.params;
        const { limit, offset } = parsePagination(req.query);
        const result = await getProbioticsInventoryFromDB({ limit, offset, status });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getProbioticsInventoryById = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getProbioticsInventoryByIdFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotics inventory record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateProbioticsInventory = async (req, res) => {
    try {
        const { id } = req.params;
        if (!Object.keys(req.body).length) {
            return res.status(400).json({ success: false, error: 'At least one field is required' });
        }
        const result = await updateProbioticsInventoryInDB(id, req.body);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotics inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteProbioticsInventory = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteProbioticsInventoryFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotics inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// CHEMICALS INVENTORY
// ─────────────────────────────────────────────

export const createChemicalsInventory = async (req, res) => {
    try {
        const { itemCode, date, chemicalId, uomId, quantity, consumedQuantity, status } = req.body;
        if (!itemCode || !date || !chemicalId || !uomId || quantity === undefined) {
            return res.status(400).json({ success: false, error: 'itemCode, date, chemicalId, uomId and quantity are required' });
        }
        const result = await createChemicalsInventoryInDB({ itemCode, date, chemicalId, uomId, quantity, consumedQuantity, status });
        if (result.conflict) {
            return res.status(409).json({ success: false, error: `Item code '${itemCode}' already exists in inventory` });
        }
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getChemicalsInventory = async (req, res) => {
    try {
        const { limit, offset } = parsePagination(req.query);
        const result = await getChemicalsInventoryFromDB({ limit, offset });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getChemicalsInventoryByStatus = async (req, res) => {
    try {
        const { status } = req.params;
        const { limit, offset } = parsePagination(req.query);
        const result = await getChemicalsInventoryFromDB({ limit, offset, status });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getChemicalsInventoryById = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getChemicalsInventoryByIdFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Chemicals inventory record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateChemicalsInventory = async (req, res) => {
    try {
        const { id } = req.params;
        if (!Object.keys(req.body).length) {
            return res.status(400).json({ success: false, error: 'At least one field is required' });
        }
        const result = await updateChemicalsInventoryInDB(id, req.body);
        if (!result) return res.status(404).json({ success: false, error: 'Chemicals inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteChemicalsInventory = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteChemicalsInventoryFromDB(id);
        if (!result) return res.status(404).json({ success: false, error: 'Chemicals inventory record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
