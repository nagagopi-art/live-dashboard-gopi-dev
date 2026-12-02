import express from 'express';
import {
    addHatcherySessionReadingFromDB,
    getHatcherySessionReadingsFromDB,
    getHatcherySessionReadingByIdFromDB,
    updateHatcherySessionReadingFromDB,
    getHatcherySessionReadingsByTankIdFromDB
} from '../../interfaces/db/hatchery/hatchery_session_readings.js';

import {
    checkHatcheryTankExists,
    createHatcheryTank,
    getHatcherySessionByIdFromDB,
    updateHatcheryTankQuantityFromReadings,
    updateHatcheryTankSurvivalQuantity
} from '../../interfaces/db/hatchery/hatchery_sessions.js';
import { logger } from '../../interfaces/logger.js';

export const createHatcherySessionReading = async (req, res) => {
    try {
        // Log the incoming payload
        console.log('📝 Creating hatchery session reading with payload:', JSON.stringify(req.body, null, 2));
        logger.info('Creating hatchery session reading', { 
            sessionId: req.body.sessionId,
            tankId: req.body.tankId,
            tankName: req.body.tankName,
            quantity: req.body.quantity
        });

        const requiredFields = [
            'tankTransferId',
            'sessionId',
            'tankId',
            'tankName',
            'perSpoonCount',
            'noOfSpoons',
            'serialNumber',
            'quantity'
        ];

        const missingFields = requiredFields.filter(field => !(field in req.body));

        if (missingFields.length > 0) {
            console.log('❌ Missing required fields:', missingFields);
            logger.error('Missing required fields for hatchery session reading', { missingFields });
            return res.status(400).json({
                error: 'Missing required fields',
                missingFields
            });
        }

        // Validate that the session exists
        console.log('🔍 Validating session existence for sessionId:', req.body.sessionId);
        const session = await getHatcherySessionByIdFromDB(req.body.sessionId);
        if (!session) {
            console.log('❌ Session not found for sessionId:', req.body.sessionId);
            logger.error('Invalid session_id: Session does not exist', { sessionId: req.body.sessionId });
            return res.status(400).json({
                error: 'Invalid session_id: Session does not exist'
            });
        }
        console.log('✅ Session validated successfully:', session.id);

        console.log('💾 Adding hatchery session reading to database...');
        const reading = await addHatcherySessionReadingFromDB({
            tankTransferId: req.body.tankTransferId,
            sessionId: req.body.sessionId,
            tankId: req.body.tankId,
            tankName: req.body.tankName,
            perSpoonCount: parseFloat(req.body.perSpoonCount),
            imgUrl: req.body.imgUrl,
            imgUrl1: req.body.imgUrl1,
            imgUrl2: req.body.imgUrl2,
            imgUrl3: req.body.imgUrl3,
            jsonUrl: req.body.jsonUrl,
            jsonUrl1: req.body.jsonUrl1,
            jsonUrl2: req.body.jsonUrl2,
            jsonUrl3: req.body.jsonUrl3,
            selectedImages: req.body.selectedImages,
            noOfSpoons: parseInt(req.body.noOfSpoons, 10),
            serialNumber: parseInt(req.body.serialNumber, 10),
            quantity: parseFloat(req.body.quantity),
            tripId: req.body.tripId
        });
        console.log('✅ Hatchery session reading created successfully:', reading.id);
        logger.info('Hatchery session reading created successfully', { 
            readingId: reading.id,
            sessionId: req.body.sessionId,
            tankId: req.body.tankId 
        });

        // check hatchery_session_tanks that contains tankId, if not create and else update quantity from readings
        console.log('🏭 Checking if tank exists for tankId:', req.body.tankId);
        const tankExists = await checkHatcheryTankExists(req.body.sessionId, req.body.tankId);
        if (!tankExists) {
            console.log('🆕 Creating new tank:', req.body.tankId);
            // For new tanks, create with a current reading quantity, then update from all readings
            await createHatcheryTank(req.body.tankId, req.body.tankName, req.body.sessionId, 0);
            logger.info('Created new hatchery tank', { 
                tankId: req.body.tankId, 
                tankName: req.body.tankName, 
                sessionId: req.body.sessionId 
            });
        } else {
            console.log('✅ Tank exists:', req.body.tankId);
        }
        
        // Always update the tank quantity to sum of all readings for this tank
        console.log('🔄 Updating tank quantity from readings...');
        await updateHatcheryTankQuantityFromReadings(req.body.tankId, req.body.sessionId);
        console.log('✅ Tank quantity updated successfully');

        // update survival_quantity in batch (non-blocking - log error but don't fail the request)
        try {
            console.log('📊 Updating batch survival quantity for tankTransferId:', req.body.tankTransferId);
            await updateHatcheryTankSurvivalQuantity(req.body.tankTransferId, parseFloat(req.body.quantity));
            console.log('✅ Batch survival quantity updated successfully');
        } catch (batchError) {
            console.log('⚠️ Failed to update batch survival quantity:', batchError.message);
            logger.warn(`Failed to update batch survival quantity for tankTransferId ${req.body.tankTransferId}: ${batchError.message}`);
        }

        console.log('🎉 Hatchery session reading creation completed successfully');
        res.status(201).json(reading);
    } catch (error) {
        logger.error('Error adding hatchery session reading:', error);
        res.status(400).json({ error: error.message });
    }
};

export const getHatcherySessionReadings = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const readings = await getHatcherySessionReadingsFromDB(parseInt(sessionId, 10));
        res.json(readings);
    } catch (error) {
        logger.error('Error getting hatchery session readings:', error);
        res.status(500).json({ error: 'Failed to retrieve readings' });
    }
};

export const getHatcherySessionReaadingById = async (req, res) => {
    try {
        const reading = await getHatcherySessionReadingByIdFromDB(parseInt(req.params.id, 10));
        if (!reading) {
            return res.status(404).json({ error: 'Reading not found' });
        }
        res.json(reading);
    } catch (error) {
        logger.error('Error getting hatchery session reading:', error);
        res.status(500).json({ error: 'Failed to retrieve reading' });
    }
};

export const updateHatcherySessionReadingById = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id)) {
            return res.status(400).json({ error: 'Invalid ID format' });
        }

        // Get the current reading to check for quantity changes
        const currentReading = await getHatcherySessionReadingByIdFromDB(id);
        if (!currentReading) {
            return res.status(404).json({ error: 'Reading not found' });
        }

        // Update the reading
        const reading = await updateHatcherySessionReadingFromDB(id, req.body);

        // Handle tank quantity updates if noOfSpoons changed
        const oldQuantity = currentReading.quantity || 0;
        const newQuantity = req.body.quantity || 0;

        if (oldQuantity !== newQuantity) {
            const tankExists = await checkHatcheryTankExists(reading.sessionId, req.body.tankId);

            if (!tankExists) {
                const readings = await getHatcherySessionReadingsByTankIdFromDB(reading.sessionId, req.body.tankId);
                const totalQuantity = readings.reduce((sum, r) => {
                    if (r.id === id) {
                        return sum;
                    }
                    return sum + (r.quantity || 0);
                }, 0) + newQuantity;

                // If tank doesn't exist, create it with the new quantity
                await createHatcheryTank(
                    req.body.tankId,
                    req.body.tankName || currentReading.tankName,
                    reading.sessionId || currentReading.sessionId,
                    totalQuantity
                );
            } else {
                // Update the tank quantity with the difference
                await updateHatcheryTankQuantityFromReadings(req.body.tankId, reading.sessionId || currentReading.sessionId);
            }
        }

        // Update batch survival quantity (same as in create function)
        try {
            console.log('📊 Updating batch survival quantity for tankTransferId:', currentReading.tankTransferId);
            await updateHatcheryTankSurvivalQuantity(currentReading.tankTransferId, parseFloat(newQuantity));
            console.log('✅ Batch survival quantity updated successfully');
        } catch (batchError) {
            console.log('⚠️ Failed to update batch survival quantity:', batchError.message);
            logger.warn(`Failed to update batch survival quantity for tankTransferId ${currentReading.tankTransferId}: ${batchError.message}`);
        }

        console.log('🎉 Hatchery session reading update completed successfully');
        res.json(reading);
    } catch (error) {
        logger.error('Error updating hatchery session reading:', error);
        if (error.message === 'Reading not found') {
            return res.status(404).json({ error: error.message });
        }
        res.status(400).json({ error: error.message });
    }
};


