import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import {
    createDoRuleToDB,
    getDoRulesFromDB,
    getDoRuleByIdFromDB,
    updateDoRuleToDB,
    deleteDoRuleFromDB,
} from '../../interfaces/db/live_aeration/do-rules.js';

export const doRulesApiRouter = Router();

const VALID_CONDITIONS = ['less_than', 'less_than_equal', 'greater_than', 'greater_than_equal', 'between'];

const isValidSequence = (sequence) =>
    Array.isArray(sequence) && sequence.every(item => Number.isInteger(item));

const validateDoRuleBody = (body) => {
    const { farmId, name, condition, value, minValue, maxValue } = body;
    if (!farmId || !name || !condition) return 'Missing required fields: farmId, name, condition';
    if (!VALID_CONDITIONS.includes(condition)) {
        return `condition must be one of: ${VALID_CONDITIONS.join(', ')}`;
    }
    if (condition === 'between') {
        if (minValue == null || maxValue == null) return 'minValue and maxValue are required for between condition';
        if (value != null) return 'value must not be provided for between condition';
    } else {
        if (value == null) return 'value is required for non-between conditions';
        if (minValue != null || maxValue != null) return 'minValue and maxValue must not be provided for non-between conditions';
    }
    return null;
};

const getDoRules = async (req, res) => {
    try {
        const { farmId } = req.query;
        const result = await getDoRulesFromDB(farmId || null);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getDoRule = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getDoRuleByIdFromDB(id);
        if (!result) return res.status(404).json({ error: 'DO rule not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const createDoRule = async (req, res) => {
    try {
        const { farmId, name, condition, value = null, minValue = null, maxValue = null, sequence = [] } = req.body;
        const validationError = validateDoRuleBody(req.body);
        if (validationError) return res.status(400).json({ error: validationError });
        if (!isValidSequence(sequence)) {
            return res.status(400).json({ error: 'sequence must be an array of integers' });
        }
        const result = await createDoRuleToDB({ farmId, name, condition, value, minValue, maxValue, sequence });
        res.status(201).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const updateDoRule = async (req, res) => {
    try {
        const { id } = req.params;
        const { farmId, name, condition, value = null, minValue = null, maxValue = null, sequence = [] } = req.body;
        const validationError = validateDoRuleBody(req.body);
        if (validationError) return res.status(400).json({ error: validationError });
        if (!isValidSequence(sequence)) {
            return res.status(400).json({ error: 'sequence must be an array of integers' });
        }
        const result = await updateDoRuleToDB(id, { farmId, name, condition, value, minValue, maxValue, sequence });
        if (!result) return res.status(404).json({ error: 'DO rule not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const deleteDoRule = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteDoRuleFromDB(id);
        if (!result) return res.status(404).json({ error: 'DO rule not found' });
        res.status(200).json({ message: 'DO rule deleted', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

doRulesApiRouter.get('/', getDoRules);
doRulesApiRouter.get('/:id', getDoRule);
doRulesApiRouter.post('/', authenticateUser, logUserActivity, createDoRule);
doRulesApiRouter.put('/:id', authenticateUser, logUserActivity, updateDoRule);
doRulesApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteDoRule);
