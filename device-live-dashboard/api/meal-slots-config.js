import express from 'express';
import {
    createMealSlotsConfigInDB,
    getMealSlotsConfigFromDB,
    getMealSlotsConfigByIdFromDB,
    updateMealSlotsConfigInDB,
    deleteMealSlotsConfigFromDB
} from '../interfaces/db/meal-slots-config.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
const mealSlotsRouter = Router();

// POST - Create meal slots configuration
export const createMealSlotsConfig = async (req, res) => {
    try {
        console.log('📝 Creating meal slots configuration with payload:', JSON.stringify(req.body, null, 2));
        logger.info('Creating meal slots configuration', { 
            farmName: req.body.farmName,
            farmId: req.body.farmId,
            sectorName: req.body.sectorName,
            sectorId: req.body.sectorId,
            mealSlots: req.body.mealSlots
        });

        const requiredFields = ['farmName', 'farmId', 'mealSlots'];
        const missingFields = requiredFields.filter(field => !(field in req.body));

        if (missingFields.length > 0) {
            console.log('❌ Missing required fields:', missingFields);
            logger.error('Missing required fields for meal slots config', { missingFields });
            return res.status(400).json({
                error: 'Missing required fields',
                missingFields
            });
        }

        // Validate meal_slots is an array of integers
        if (!Array.isArray(req.body.mealSlots) || 
            !req.body.mealSlots.every(slot => Number.isInteger(slot))) {
            console.log('❌ Invalid meal_slots format:', req.body.mealSlots);
            logger.error('Invalid meal_slots format', { mealSlots: req.body.mealSlots });
            return res.status(400).json({
                error: 'mealSlots must be an array of integers (e.g., [720, 850, 1020])'
            });
        }

        const config = await createMealSlotsConfigInDB({
            farmName: req.body.farmName,
            farmId: req.body.farmId,
            sectorName: req.body.sectorName || null,
            sectorId: req.body.sectorId || null,
            mealSlots: req.body.mealSlots
        });

        console.log('✅ Meal slots configuration created successfully:', config.id);
        logger.info('Meal slots configuration created successfully', { 
            configId: config.id,
            farmName: config.farm_name,
            farmId: config.farm_id 
        });

        res.status(201).json(config);
    } catch (error) {
        console.log('❌ Error creating meal slots configuration:', error.message);
        logger.error('Error creating meal slots configuration:', error);
        res.status(400).json({ error: error.message });
    }
};

// GET - Get all meal slots configurations (with optional filters)
export const getMealSlotsConfig = async (req, res) => {
    try {
        console.log('🔍 Getting meal slots configurations with filters:', req.query);
        
        const filters = {
            farmId: req.query.farmId,
            sectorId: req.query.sectorId,
            farmName: req.query.farmName,
            sectorName: req.query.sectorName
        };

        // Remove undefined filters
        Object.keys(filters).forEach(key => {
            if (filters[key] === undefined || filters[key] === '') {
                delete filters[key];
            }
        });

        const configs = await getMealSlotsConfigFromDB(filters);
        console.log(`✅ Found ${configs.length} meal slots configurations`);
        
        res.json(configs);
    } catch (error) {
        console.log('❌ Error getting meal slots configurations:', error.message);
        logger.error('Error getting meal slots configurations:', error);
        res.status(500).json({ error: 'Failed to retrieve meal slots configurations' });
    }
};

// GET - Get meal slots configuration by ID, farmId, or sectorId
export const getMealSlotsConfigById = async (req, res) => {
    try {
        const { farmId, sectorId } = req.query;
        
        console.log('🔍 Getting meal slots configuration with params:', { farmId, sectorId });
        
        let config;
        
        // If farmId or sectorId is provided, use filters
        if (farmId || sectorId) {
            const filters = {};
            if (farmId) filters.farmId = farmId;
            if (sectorId) filters.sectorId = sectorId;
            
            const configs = await getMealSlotsConfigFromDB(filters);
            
            if (configs.length === 0) {
                console.log('❌ No meal slots configurations found with filters:', filters);
                return res.status(404).json({ error: 'Meal slots configuration not found' });
            }
            
            // Return the first match (or all if multiple)
            config = configs.length === 1 ? configs[0] : configs;
            console.log(`✅ Found ${configs.length} meal slots configurations with filters`);
        } else {
            // Get by ID
            config = await getMealSlotsConfigByIdFromDB(parseInt(id, 10));
            
            if (!config) {
                console.log('❌ Meal slots configuration not found:', id);
                return res.status(404).json({ error: 'Meal slots configuration not found' });
            }
            
            console.log('✅ Meal slots configuration found:', config.id);
        }
        
        res.json(config);
    } catch (error) {
        console.log('❌ Error getting meal slots configuration:', error.message);
        logger.error('Error getting meal slots configuration:', error);
        res.status(500).json({ error: 'Failed to retrieve meal slots configuration' });
    }
};

// PUT - Update meal slots configuration
export const updateMealSlotsConfig = async (req, res) => {
    try {
        const { id } = req.params;
        console.log('🔄 Updating meal slots configuration:', id);
        console.log('📝 Update payload:', JSON.stringify(req.body, null, 2));
        
        // Validate meal_slots if provided
        if (req.body.mealSlots !== undefined) {
            if (!Array.isArray(req.body.mealSlots) || 
                !req.body.mealSlots.every(slot => Number.isInteger(slot))) {
                console.log('❌ Invalid meal_slots format:', req.body.mealSlots);
                logger.error('Invalid meal_slots format', { mealSlots: req.body.mealSlots });
                return res.status(400).json({
                    error: 'mealSlots must be an array of integers (e.g., [720, 850, 1020])'
                });
            }
        }

        const config = await updateMealSlotsConfigInDB(parseInt(id, 10), req.body);
        
        if (!config) {
            console.log('❌ Meal slots configuration not found for update:', id);
            return res.status(404).json({ error: 'Meal slots configuration not found' });
        }
        
        console.log('✅ Meal slots configuration updated successfully:', config.id);
        logger.info('Meal slots configuration updated successfully', { 
            configId: config.id,
            farmName: config.farm_name 
        });
        
        res.json(config);
    } catch (error) {
        console.log('❌ Error updating meal slots configuration:', error.message);
        logger.error('Error updating meal slots configuration:', error);
        res.status(400).json({ error: error.message });
    }
};

// DELETE - Delete meal slots configuration
export const deleteMealSlotsConfig = async (req, res) => {
    try {
        const { id } = req.params;
        console.log('🗑️ Deleting meal slots configuration:', id);
        
        const deleted = await deleteMealSlotsConfigFromDB(parseInt(id, 10));
        
        if (!deleted) {
            console.log('❌ Meal slots configuration not found for deletion:', id);
            return res.status(404).json({ error: 'Meal slots configuration not found' });
        }
        
        console.log('✅ Meal slots configuration deleted successfully:', id);
        logger.info('Meal slots configuration deleted successfully', { configId: id });
        
        res.status(204).send();
    } catch (error) {
        console.log('❌ Error deleting meal slots configuration:', error.message);
        logger.error('Error deleting meal slots configuration:', error);
        res.status(500).json({ error: 'Failed to delete meal slots configuration' });
    }
};

// Register routes
mealSlotsRouter.post('/create', createMealSlotsConfig);
mealSlotsRouter.get('/list', getMealSlotsConfig);
mealSlotsRouter.put('/update/:id', updateMealSlotsConfig);
mealSlotsRouter.delete('/delete/:id', deleteMealSlotsConfig);

export default mealSlotsRouter;
