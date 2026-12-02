import { logger } from '../../interfaces/logger.js';
import {
    createPopCountInDB,
    getPopCountFromDB,
    getPopCountByIdFromDB,
    updatePopCountInDB,
    deletePopCountFromDB,
} from '../../interfaces/db/hatchery/pop_count.js';

export const createPopCount = async (req, res) => {
    try {
        const { date, tankId, tankName, quantity } = req.body;
        if (!date || tankId === undefined || !tankName || quantity === undefined) {
            return res.status(400).json({ success: false, error: 'date, tankId, tankName and quantity are required' });
        }
        const result = await createPopCountInDB(req.body);
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getPopCount = async (req, res) => {
    try {
        const { tankId, date, limit, offset } = req.query;
        const result = await getPopCountFromDB({
            tankId: tankId,
            date,
            limit: limit !== undefined ? parseInt(limit) : undefined,
            offset: offset !== undefined ? parseInt(offset) : undefined,
        });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const getPopCountById = async (req, res) => {
    try {
        const result = await getPopCountByIdFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Pop count record not found' });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const updatePopCount = async (req, res) => {
    try {
        if (!Object.keys(req.body).length) {
            return res.status(400).json({ success: false, error: 'At least one field is required' });
        }
        const result = await updatePopCountInDB(req.params.id, req.body);
        if (!result) return res.status(404).json({ success: false, error: 'Pop count record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

export const deletePopCount = async (req, res) => {
    try {
        const result = await deletePopCountFromDB(req.params.id);
        if (!result) return res.status(404).json({ success: false, error: 'Pop count record not found' });
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
