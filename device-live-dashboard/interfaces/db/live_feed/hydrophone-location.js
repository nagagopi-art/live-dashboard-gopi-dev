import { logger } from '../../logger.js';
import { driver } from '../neo4j_context.js';
import { sendDeviceLogByLocation } from '../../device-log-consumer.js';
import { HYDROPHONE_LOG_ACTION_TYPE } from '../../../enum.js'

/**
 * Compares old and new JSON objects and returns detailed change information
 * @param {object} oldData - The old data object
 * @param {object} newData - The new data object
 * @returns {object} - Object containing changed fields, old values, and new values
 */
export const trackFeedingConfigChanges = (oldData, newData) => {
    const changes = {
        updatedFields: [],
        oldValues: {},
        newValues: {},
        hasChanges: false
    };

    const oldDataParsed = oldData || {};
    const newDataParsed = newData || {};

    // Get all unique keys from both objects
    const allKeys = new Set([...Object.keys(oldDataParsed), ...Object.keys(newDataParsed)]);

    allKeys.forEach(key => {
        const oldValue = oldDataParsed[key];
        const newValue = newDataParsed[key];

        // Deep comparison for objects and arrays
        const oldValueStr = JSON.stringify(oldValue);
        const newValueStr = JSON.stringify(newValue);

        if (oldValueStr !== newValueStr) {
            changes.updatedFields.push(key);
            changes.oldValues[key] = oldValue;
            changes.newValues[key] = newValue;
            changes.hasChanges = true;
        }
    });

    return changes;
};

/**
 * Gets current feedingconfigV2 data for multiple HydrophoneLocation IDs
 * @param {string[]} hydrophoneLocationIds - Array of HydrophoneLocation IDs
 * @returns {Promise<object>} - Map of hydrophoneLocationId to current feedingconfigV2 data
 */
export const getCurrentFeedingConfigV2 = async (hydrophoneLocationIds) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (hpl:HydrophoneLocation)
            WHERE hpl.id IN $hydrophoneLocationIds
            RETURN hpl.id as id, hpl.feedingconfigV2 as feedingconfigV2
        `;

        const result = await session.run(query, { hydrophoneLocationIds });

        const configMap = {};
        result.records.forEach(record => {
            const id = record.get('id');
            const feedingConfigV2 = record.get('feedingconfigV2');

            // Parse JSON string if it exists
            if (feedingConfigV2) {
                try {
                    configMap[id] = JSON.parse(feedingConfigV2);
                } catch (parseError) {
                    logger.error(`Error parsing feedingconfigV2 for ${id}: ${parseError.message}`);
                    configMap[id] = null;
                }
            } else {
                configMap[id] = null;
            }
        });

        return configMap;
    } catch (error) {
        logger.error(`Error getting current feedingconfigV2: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

/**
 * Updates the feedingconfigV2 field in HydrophoneLocation nodes in Neo4j
 * Fetches current data first and tracks changes
 * @param {string[]} hydrophoneLocationIds - Array of HydrophoneLocation IDs
 * @param {object} controls - The controls object to store in feedingconfigV2
 * @param {boolean} trackChanges - Whether to track and return changes (default: true)
 * @returns {Promise<object>} - Object containing updated nodes and change tracking info
 */
export const updateHydrophoneLocationFeedingConfigV2 = async (hydrophoneLocationIds, controls, userId = null, userName = null, trackChanges = true) => {
    const session = driver.session();
    try {
        // Fetch current data first
        const currentDataMap = await getCurrentFeedingConfigV2(hydrophoneLocationIds);

        // Track changes for each location
        const changeTracking = {};
        if (trackChanges) {
            hydrophoneLocationIds.forEach(id => {
                const oldData = currentDataMap[id];
                const changes = trackFeedingConfigChanges(oldData, controls);
                changeTracking[id] = changes;
            });
        }

        // Update the data
        const query = `
            MATCH (hpl:HydrophoneLocation)
            WHERE hpl.id IN $hydrophoneLocationIds
            SET hpl.feedingconfigV2 = $controls
            RETURN hpl
        `;

        const result = await session.run(query, {
            hydrophoneLocationIds,
            controls: JSON.stringify(controls)
        });

        if (result.records.length === 0) {
            console.log(`No HydrophoneLocations found for ids ${hydrophoneLocationIds.join(', ')}`);
        }

        // Send change tracking data to device logs
        if (trackChanges) {
            for (const locationId of hydrophoneLocationIds) {
                const changes = changeTracking[locationId];
                if (changes && changes.hasChanges) {
                    await sendDeviceLogByLocation(
                        locationId,
                        'Hydrophone',
                        HYDROPHONE_LOG_ACTION_TYPE.UPDATED_FEEDING_CONTROLS,
                        {
                            updatedFields: changes.updatedFields,
                            oldValues: changes.oldValues,
                            newValues: changes.newValues
                        },
                        userId,
                        userName
                    );
                }
            }
        }

        return result.records.map(record => record.get('hpl').properties);
    } catch (error) {
        logger.error(`Error updating HydrophoneLocation feedingconfigV2: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

/**
 * Gets the HydrophoneLocation ID from a zone ID
 * @param {string} zoneId - The zone ID
 * @returns {Promise<string>} - The HydrophoneLocation ID
 */
export const getHydrophoneLocationIdByZoneId = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            RETURN hpl.id as hydrophoneLocationId
        `;

        const result = await session.run(query, { zoneId });

        if (result.records.length === 0) {
            throw new Error(`No HydrophoneLocation found for zone ${zoneId}`);
        }

        return result.records[0].get('hydrophoneLocationId');
    } catch (error) {
        logger.error(`Error getting HydrophoneLocation by zone: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

/**
 * Gets the feedingconfigV2 from HydrophoneLocation node by zoneId
 * @param {string} zoneId - The zone ID
 * @returns {Promise<object|null>} - The feedingconfigV2 object or null if not found
 */
export const getFeedingConfigV2ByZoneId = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            RETURN hpl.feedingconfigV2 as feedingconfigV2
        `;

        const result = await session.run(query, { zoneId });

        if (result.records.length === 0) {
            logger.warn(`No HydrophoneLocation found for zone ${zoneId}`);
            return null;
        }

        const feedingConfigV2 = result.records[0].get('feedingconfigV2');

        // Parse JSON string if it exists
        if (feedingConfigV2) {
            try {
                return JSON.parse(feedingConfigV2);
            } catch (parseError) {
                logger.error(`Error parsing feedingconfigV2: ${parseError.message}`);
                return null;
            }
        }

        return null;
    } catch (error) {
        logger.error(`Error getting feedingconfigV2 by zone: ${error.message}`);
        return null;
    } finally {
        await session.close();
    }
};

/**
 * Gets farm, pond, hydrophone location details and feedingConfigV2 by zone ID
 * @param {string} zoneId - The zone ID
 * @returns {Promise<object|null>} - Object containing farm, pond, location details and feedingConfigV2
 */
export const getHydrophoneLocationDetailsWithFeedingConfig = async (zoneId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (hp:Hydrophone)<-[:HAS]-(hpl:HydrophoneLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(s:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            WHERE z.id = $zoneId
            RETURN {
                farmId: frm.id,
                farmName: frm.name,
                pondId: p.id,
                pondName: p.name,
                zoneId: z.id,
                hydrophoneLocationId: hpl.id,
                hydrophoneLocationName: hpl.name,
                deviceId: hp.deviceId,
                feedingConfigV2: coalesce(hpl.feedingconfigV2, '{}')
            } as details
        `;

        const result = await session.run(query, { zoneId });

        if (result.records.length === 0) {
            logger.warn(`No details found for zone ${zoneId}`);
            return null;
        }

        const details = result.records[0].get('details');

        // Parse JSON fields
        try {
            details.feedingConfigV2 = details.feedingConfigV2 ? JSON.parse(details.feedingConfigV2) : {};
        } catch (parseError) {
            logger.error(`Error parsing JSON fields for zone ${zoneId}: ${parseError.message}`);
        }

        // Calculate min/max bounds from feedingConfigV2 constraints
        // Feed rate formula: FR (kg/hr) = (3600 / interval) × (spin_duration × 50g/s ÷ 1000)
        // ESF formula: ESF (g) = spin_time (s) × 50 (g/s)
        const config = details.feedingConfigV2;
        if (config && config.controlAlgorithm?.constraints) {
            const constraints = config.controlAlgorithm.constraints;

            const minSpinTime = constraints.min_spin_time;
            const maxSpinTime = constraints.max_spin_time;
            const minCycleInterval = constraints.min_cycle_interval;
            const maxCycleInterval = constraints.max_cycle_interval;

            // ESF bounds (grams)
            details.minEsf = parseFloat((minSpinTime * 50).toFixed(2));
            details.maxEsf = parseFloat((maxSpinTime * 50).toFixed(2));

            // Feed interval bounds (seconds)
            details.minFeedInterval = minCycleInterval;
            details.maxFeedInterval = maxCycleInterval;

            // Feed rate bounds (kg/hr): min FR = smallest spin × longest interval; max FR = largest spin × shortest interval
            details.minFeedRate = parseFloat(((3600 / maxCycleInterval) * (minSpinTime * 50 / 1000)).toFixed(2));
            details.maxFeedRate = parseFloat(((3600 / minCycleInterval) * (maxSpinTime * 50 / 1000)).toFixed(2));
        } else {
            details.minEsf = null;
            details.maxEsf = null;
            details.minFeedInterval = null;
            details.maxFeedInterval = null;
            details.minFeedRate = null;
            details.maxFeedRate = null;
        }

        return details;
    } catch (error) {
        logger.error(`Error getting hydrophone location details: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
