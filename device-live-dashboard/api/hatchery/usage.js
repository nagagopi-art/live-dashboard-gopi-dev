import { logger } from '../../interfaces/logger.js';
import {
    upsertFeedUsageInDB, getFeedUsageFromDB, getFeedUsageByIdFromDB, updateFeedUsageInDB, deleteFeedUsageFromDB,
    upsertChemicalUsageInDB, getChemicalUsageFromDB, getChemicalUsageByIdFromDB, updateChemicalUsageInDB, deleteChemicalUsageFromDB,
    upsertAlgaeChemicalUsageInDB, getAlgaeChemicalUsageFromDB, getAlgaeChemicalUsageByIdFromDB, updateAlgaeChemicalUsageInDB, deleteAlgaeChemicalUsageFromDB,
    upsertProbioticUsageInDB, getProbioticUsageFromDB, getProbioticUsageByIdFromDB, updateProbioticUsageInDB, deleteProbioticUsageFromDB,
} from '../../interfaces/db/hatchery/usage.js';

const parseFilters = (query) => ({
    tankId: query.tankId,
    date: query.date,
    limit: query.limit !== undefined ? parseInt(query.limit) : undefined,
    offset: query.offset !== undefined ? parseInt(query.offset) : undefined,
});

const validateUpsert = (body) => {
    const { date, tankId, tankName, itemCode, itemName, quantityUsed } = body;
    if (!date || tankId === undefined || !tankName || !itemCode || !itemName || quantityUsed === undefined) {
        return 'date, tankId, tankName, itemCode, itemName and quantityUsed are required';
    }
    if (Number(quantityUsed) <= 0) return 'quantityUsed must be greater than 0';
    return null;
};

// ─────────────────────────────────────────────
// FEED USAGE
// ─────────────────────────────────────────────

export const upsertFeedUsage = async (req, res) => {
    try {
        const err = validateUpsert(req.body);
        if (err) return res.status(400).json({ success: false, error: err });
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = req.body;
        const result = await upsertFeedUsageInDB({ date, tankId, tankName, itemCode, itemName, quantityUsed });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getFeedUsage = async (req, res) => {
    try {
        const result = await getFeedUsageFromDB(parseFilters(req.query));
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getFeedUsageById = async (req, res) => {
    try {
        const result = await getFeedUsageByIdFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Feed usage record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateFeedUsage = async (req, res) => {
    try {
        const { quantityUsed } = req.body;
        if (quantityUsed === undefined) return res.status(400).json({ success: false, error: 'quantityUsed is required' });
        if (Number(quantityUsed) <= 0) return res.status(400).json({ success: false, error: 'quantityUsed must be greater than 0' });
        const result = await updateFeedUsageInDB(req.params.id, quantityUsed);
        if (!result) return res.status(404).json({ success: false, error: 'Feed usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteFeedUsage = async (req, res) => {
    try {
        const result = await deleteFeedUsageFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Feed usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// CHEMICAL USAGE
// ─────────────────────────────────────────────

export const upsertChemicalUsage = async (req, res) => {
    try {
        const err = validateUpsert(req.body);
        if (err) return res.status(400).json({ success: false, error: err });
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = req.body;
        const result = await upsertChemicalUsageInDB({ date, tankId, tankName, itemCode, itemName, quantityUsed });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getChemicalUsage = async (req, res) => {
    try {
        const result = await getChemicalUsageFromDB(parseFilters(req.query));
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getChemicalUsageById = async (req, res) => {
    try {
        const result = await getChemicalUsageByIdFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Chemical usage record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateChemicalUsage = async (req, res) => {
    try {
        const { quantityUsed } = req.body;
        if (quantityUsed === undefined) return res.status(400).json({ success: false, error: 'quantityUsed is required' });
        if (Number(quantityUsed) <= 0) return res.status(400).json({ success: false, error: 'quantityUsed must be greater than 0' });
        const result = await updateChemicalUsageInDB(req.params.id, quantityUsed);
        if (!result) return res.status(404).json({ success: false, error: 'Chemical usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteChemicalUsage = async (req, res) => {
    try {
        const result = await deleteChemicalUsageFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Chemical usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// ALGAE CHEMICAL USAGE
// ─────────────────────────────────────────────

export const upsertAlgaeChemicalUsage = async (req, res) => {
    try {
        const err = validateUpsert(req.body);
        if (err) return res.status(400).json({ success: false, error: err });
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = req.body;
        const result = await upsertAlgaeChemicalUsageInDB({ date, tankId, tankName, itemCode, itemName, quantityUsed });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getAlgaeChemicalUsage = async (req, res) => {
    try {
        const result = await getAlgaeChemicalUsageFromDB(parseFilters(req.query));
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getAlgaeChemicalUsageById = async (req, res) => {
    try {
        const result = await getAlgaeChemicalUsageByIdFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical usage record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateAlgaeChemicalUsage = async (req, res) => {
    try {
        const { quantityUsed } = req.body;
        if (quantityUsed === undefined) return res.status(400).json({ success: false, error: 'quantityUsed is required' });
        if (Number(quantityUsed) <= 0) return res.status(400).json({ success: false, error: 'quantityUsed must be greater than 0' });
        const result = await updateAlgaeChemicalUsageInDB(req.params.id, quantityUsed);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteAlgaeChemicalUsage = async (req, res) => {
    try {
        const result = await deleteAlgaeChemicalUsageFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Algae chemical usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// ─────────────────────────────────────────────
// PROBIOTIC USAGE
// ─────────────────────────────────────────────

export const upsertProbioticUsage = async (req, res) => {
    try {
        const err = validateUpsert(req.body);
        if (err) return res.status(400).json({ success: false, error: err });
        const { date, tankId, tankName, itemCode, itemName, quantityUsed } = req.body;
        const result = await upsertProbioticUsageInDB({ date, tankId, tankName, itemCode, itemName, quantityUsed });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getProbioticUsage = async (req, res) => {
    try {
        const result = await getProbioticUsageFromDB(parseFilters(req.query));
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getProbioticUsageById = async (req, res) => {
    try {
        const result = await getProbioticUsageByIdFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotic usage record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updateProbioticUsage = async (req, res) => {
    try {
        const { quantityUsed } = req.body;
        if (quantityUsed === undefined) return res.status(400).json({ success: false, error: 'quantityUsed is required' });
        if (Number(quantityUsed) <= 0) return res.status(400).json({ success: false, error: 'quantityUsed must be greater than 0' });
        const result = await updateProbioticUsageInDB(req.params.id, quantityUsed);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotic usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deleteProbioticUsage = async (req, res) => {
    try {
        const result = await deleteProbioticUsageFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Probiotic usage record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
