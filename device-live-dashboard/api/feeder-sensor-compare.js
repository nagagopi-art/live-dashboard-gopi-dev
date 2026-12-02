import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getFeederConfigFromDB, getFeederConfigByLocationIdFromDB, getFeederModeFromDB } from '../interfaces/db/feeder-sensor.js';
import { getHydrophoneSchedulesForDayAndFeederFromDB } from '../interfaces/db/feeder-hydrophone-mode.js';
import { getChecktraySchedulesForDayAndFeederFromDB } from '../interfaces/db/feeder-checktray-mode.js';
import { getSchedulesForDayAndFeederFromDB } from '../interfaces/db/feeder-scheduler-mode.js';
import { getDaysSinceEpoch } from '../utils.js';
import { getDeviceConfigViaRPC, getDeviceRoutineViaRPC } from '../interfaces/rpc.js';
import { format } from "date-fns";
import { convertTZ } from '../utils.js';

const { Router } = express;
export const feederCompareRouter = Router();

// Helper function to calculate timezone offset in hours and minutes
const getTimezoneOffset = (timezone) => {
    if (!timezone) {
        return { tzHour: 5, tzMin: 30 };
    }
    
    try {
        // Create a date formatter for the target timezone
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZoneName: 'shortOffset'
        });
        
        // Format current time and extract offset
        const parts = formatter.formatToParts(new Date());
        
        // Find the timezone offset part (e.g., "GMT-5" or "GMT+5:30")
        const offsetPart = parts.find(p => p.type === 'timeZoneName');
        
        if (offsetPart && offsetPart.value) {
            // Parse offset like "GMT-5" or "GMT+5:30"
            const match = offsetPart.value.match(/GMT([+-])(\d+)(?::(\d+))?/);
            if (match) {
                const sign = match[1] === '+' ? 1 : -1;
                const hours = parseInt(match[2], 10);
                const minutes = match[3] ? parseInt(match[3], 10) : 0;
                
                return {
                    tzHour: sign * hours,
                    tzMin: minutes
                };
            }
        }
        
        // Fallback: calculate manually if timeZoneName parsing fails
        const now = new Date();
        const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
        const tzDate = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
        const offsetMinutes = Math.round((tzDate - utcDate) / 60000);
        
        return {
            tzHour: Math.floor(offsetMinutes / 60),
            tzMin: Math.abs(offsetMinutes % 60)
        };
    } catch (error) {
        console.error('[ERROR] Failed to calculate timezone offset:', error);
        return { tzHour: 5, tzMin: 30 };
    }
};

// Helper function to find differences between two objects
function findDifferences(obj1, obj2, path = '') {
    const differences = [];
    
    // Get all unique keys from both objects
    const allKeys = new Set([...Object.keys(obj1 || {}), ...Object.keys(obj2 || {})]);
    
    for (const key of allKeys) {
        const currentPath = path ? `${path}.${key}` : key;
        const val1 = obj1?.[key];
        const val2 = obj2?.[key];
        
        // Skip version fields as we compare them separately
        if (key === 'version') continue;
        
        // If both are objects (and not null/array), recurse
        if (val1 && val2 && typeof val1 === 'object' && typeof val2 === 'object' && !Array.isArray(val1) && !Array.isArray(val2)) {
            differences.push(...findDifferences(val1, val2, currentPath));
        } else if (JSON.stringify(val1) !== JSON.stringify(val2)) {
            differences.push({
                field: currentPath,
                serverValue: val1,
                deviceValue: val2
            });
        }
    }
    
    return differences;
}

// New API endpoint to get config from Neo4j only
feederCompareRouter.get('/getConfigFromNeo4j', async (request, response) => {
    try {
        let { deviceId, locationId } = request.query;
        
        if (!deviceId && !locationId) {
            return response.status(400).send({ error: 'Either deviceId or locationId is required' });
        }

        // Fetch config from Neo4j based on provided parameter
        let configResponses;
        if (deviceId) {
            configResponses = await getFeederConfigFromDB(deviceId);
        } else {
            configResponses = await getFeederConfigByLocationIdFromDB(locationId);
        }

        if (configResponses.length === 0) {
            return response.status(404).send({ 
                error: 'Config not found', 
                message: `No configuration found for ${deviceId ? 'deviceId: ' + deviceId : 'locationId: ' + locationId}` 
            });
        }

        let tz = configResponses[0].get(0).tz || "";
        const date = tz ? convertTZ(new Date(), tz) : new Date();
        let dateStr = format(date, "yyyy-MM-dd");

        let config = {};
        config.operationMode = '';
        config.zoneId = "";
        
        config = { ...config, ...configResponses[0].get(0) };
        
        // Get operation mode from database
        let modeResponse = await getFeederModeFromDB(config.feederLocationId, dateStr);
        if (modeResponse.length > 0) {
            config.operationMode = modeResponse[0]?.mode;
        }

        // Add timezone offset (same as getconfiguration API)
        const { tzHour, tzMin } = getTimezoneOffset(tz);
        config.tzHour = tzHour;
        config.tzMin = tzMin;

        // Remove deviceId if queried by locationId (to match deviceId query behavior)
        if (locationId && config.deviceId !== undefined) {
            delete config.deviceId;
        }

        // Calculate version from config WITHOUT routine first
        let version = JSON.stringify(config || {}).hashCode();

        // Fetch routine based on operation mode
        if (config.operationMode === 'hydrophone' && config.zoneId) {
            const daysSince = getDaysSinceEpoch(tz);
            const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromDB(dateStr, config.zoneId);
            const schedules = schedulesAndSlots[0].rows;
            const slots = schedulesAndSlots[1].rows;
            
            if (schedules.length > 0) {
                const schedule = schedules[0];
                const routineData = {
                    feedType: schedule.feedType,
                    scheduleId: schedule.scheduleId,
                    psid: schedule.psid,
                    fsid: schedule.fsid,
                    st: schedule.st,
                    et: schedule.et,
                    maxDayFeed: schedule.tf,
                    esf: schedule.esf,
                    fi: schedule.fi,
                    fr: schedule.fr,
                    feedStartTime: schedule.feedStartTime,
                    feedStopTime: schedule.feedStopTime,
                    zoneId: schedule.zoneId,
                    isSchAct: schedule.isActive,
                    daysSince,
                    slots: slots
                };
                routineData.version = JSON.stringify(routineData || {}).hashCode();
                config.routine = routineData;
            }
        } else if (config.operationMode === 'checktray' && config.feederLocationId) {
            const daysSince = getDaysSinceEpoch(tz);
            const schedulesAndSlots = await getChecktraySchedulesForDayAndFeederFromDB(dateStr, config.feederLocationId);
            const schedules = schedulesAndSlots[0].rows;
            const slots = schedulesAndSlots[1].rows;
            
            if (schedules.length > 0) {
                const schedule = schedules[0];
                const routineData = {
                    feedType: schedule.feedType || "",
                    scheduleId: schedule.scheduleId,
                    maxDayFeed: schedule.tf,
                    esf: schedule.esf,
                    fi: schedule.fi,
                    fr: schedule.fr,
                    isSchAct: schedule.isActive,
                    daysSince,
                    slots: slots
                };
                routineData.version = JSON.stringify(routineData || {}).hashCode();
                config.routine = routineData;
            }
        } else if (config.operationMode === 'schedule' && config.feederLocationId) {
            const daysSince = getDaysSinceEpoch(tz);
            const schedules = await getSchedulesForDayAndFeederFromDB(dateStr, config.feederLocationId);
            
            if (schedules.length > 0) {
                const routineData = {
                    feedType: schedules[0].feedType,
                    scheduleId: schedules[0].scheduleId,
                    isSchAct: schedules.filter(x => x.isSchAct).length > 0,
                    daysSince,
                    routine: schedules.map(schedule => ({
                        psid: schedule.psid,
                        fsid: schedule.fsid,
                        st: schedule.st,
                        et: schedule.et,
                        tf: schedule.tf,
                        esf: schedule.esf,
                        fi: schedule.fi,
                        isSlotAct: schedule.isSlotAct
                    }))
                };
                routineData.version = JSON.stringify(routineData || {}).hashCode();
                config.routine = routineData;
            }
        }

        // Separate routine from config
        const routine = config.routine;
        delete config.routine;

        // Build response object
        const responseData = {
            getconfig: {
                version,
                config
            },
            getRoutine: routine ? [routine] : [],
            date: dateStr
        };

        return response.status(200).send(responseData);

    } catch (error) {
        logger.error('Error in getConfigFromNeo4j:', error);
        response.status(500).send({ error: "Internal server error", details: error.message });
    }
});

feederCompareRouter.get('/compareConfig', async (request, response) => {
    try {
        let { deviceId } = request.query;
        const user = request.user || request.body?.user || 'server';
        
        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        // Fetch server config and device config in parallel
        const [serverConfigResult, deviceConfigResult] = await Promise.allSettled([
            // Server config fetch
            (async () => {
                let configResponses = await getFeederConfigFromDB(deviceId);
                let tz = "";
                if (configResponses.length > 0) {
                    tz = configResponses[0].get(0).tz;
                }
                const date = tz ? convertTZ(new Date(), tz) : new Date();
                let dateStr = format(date, "yyyy-MM-dd");

                let config = {};
                config.operationMode = '';
                config.zoneId = "";
                
                if (configResponses.length > 0) {
                    config = { ...config, ...configResponses[0].get(0) };
                    let modeReponse = await getFeederModeFromDB(config.feederLocationId, dateStr);
                    if (modeReponse.length > 0) {
                        config.operationMode = modeReponse[0]?.mode;
                    }
                }

                // Calculate version from config WITHOUT routine first
                let version = JSON.stringify(config || {}).hashCode();

                // Fetch routine based on operation mode
                if (config.operationMode === 'hydrophone' && config.zoneId) {
                    const daysSince = getDaysSinceEpoch(tz);
                    const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromDB(dateStr, config.zoneId);
                    const schedules = schedulesAndSlots[0].rows;
                    const slots = schedulesAndSlots[1].rows;
                    
                    if (schedules.length > 0) {
                        const schedule = schedules[0];
                        const routineData = {
                            feedType: schedule.feedType,
                            scheduleId: schedule.scheduleId,
                            psid: schedule.psid,
                            fsid: schedule.fsid,
                            st: schedule.st,
                            et: schedule.et,
                            maxDayFeed: schedule.tf,
                            esf: schedule.esf,
                            fi: schedule.fi,
                            fr: schedule.fr,
                            feedStartTime: schedule.feedStartTime,
                            feedStopTime: schedule.feedStopTime,
                            zoneId: schedule.zoneId,
                            isSchAct: schedule.isActive,
                            daysSince,
                            slots: slots
                        };
                        routineData.version = JSON.stringify(routineData || {}).hashCode();
                        config.routine = routineData;
                    }
                } else if (config.operationMode === 'checktray' && config.feederLocationId) {
                    const daysSince = getDaysSinceEpoch(tz);
                    const schedulesAndSlots = await getChecktraySchedulesForDayAndFeederFromDB(dateStr, config.feederLocationId);
                    const schedules = schedulesAndSlots[0].rows;
                    const slots = schedulesAndSlots[1].rows;
                    
                    if (schedules.length > 0) {
                        const schedule = schedules[0];
                        const routineData = {
                            feedType: schedule.feedType || "",
                            scheduleId: schedule.scheduleId,
                            maxDayFeed: schedule.tf,
                            esf: schedule.esf,
                            fi: schedule.fi,
                            fr: schedule.fr,
                            isSchAct: schedule.isActive,
                            daysSince,
                            slots: slots
                        };
                        routineData.version = JSON.stringify(routineData || {}).hashCode();
                        config.routine = routineData;
                    }
                } else if (config.operationMode === 'schedule' && config.feederLocationId) {
                    const daysSince = getDaysSinceEpoch(tz);
                    const schedules = await getSchedulesForDayAndFeederFromDB(dateStr, config.feederLocationId);
                    
                    if (schedules.length > 0) {
                        const routineData = {
                            feedType: schedules[0].feedType,
                            scheduleId: schedules[0].scheduleId,
                            isSchAct: schedules.filter(x => x.isSchAct).length > 0,
                            daysSince,
                            routine: schedules.map(schedule => ({
                                psid: schedule.psid,
                                fsid: schedule.fsid,
                                st: schedule.st,
                                et: schedule.et,
                                tf: schedule.tf,
                                esf: schedule.esf,
                                fi: schedule.fi,
                                isSlotAct: schedule.isSlotAct
                            }))
                        };
                        routineData.version = JSON.stringify(routineData || {}).hashCode();
                        config.routine = routineData;
                    }
                }

                return { version, config };
            })(),
            // Device config fetch via RPC
            getDeviceConfigViaRPC(deviceId, user)
        ]);

        // Process results
        const serverConfig = serverConfigResult.status === 'fulfilled' ? serverConfigResult.value : null;
        const deviceConfig = deviceConfigResult.status === 'fulfilled' ? deviceConfigResult.value : null;

        if (!serverConfig) {
            return response.status(500).send({ error: 'Failed to fetch server config', serverError: serverConfigResult.reason });
        }

        if (!deviceConfig) {
            return response.status(200).send({
                status: 'device_unreachable',
                message: 'Could not fetch config from device',
                serverConfig: serverConfig,
                deviceError: deviceConfigResult.reason?.message
            });
        }

        // Compare versions
        const serverVersion = serverConfig.version;
        const deviceVersion = deviceConfig.version;

        if (serverVersion !== deviceVersion) {
            const differences = findDifferences(serverConfig.config, deviceConfig.config);
            return response.status(200).send({
                status: 'config_mismatch',
                message: 'Server and device configs do not match',
                serverVersion,
                deviceVersion,
                differences: differences,
                differenceCount: differences.length
            });
        }

        // Configs match, now check routines if they exist
        if (serverConfig.config.routine || deviceConfig.config?.routine) {
            // Fetch device routine via RPC
            try {
                const deviceRoutine = await getDeviceRoutineViaRPC(deviceId, user);
                
                const serverRoutineVersion = serverConfig.config.routine?.version;
                const deviceRoutineVersion = deviceRoutine?.version;

                if (serverRoutineVersion !== deviceRoutineVersion) {
                    const routineDifferences = findDifferences(serverConfig.config.routine, deviceRoutine);
                    return response.status(200).send({
                        status: 'routine_mismatch',
                        message: 'Server and device routines do not match',
                        configStatus: 'matched',
                        serverRoutineVersion,
                        deviceRoutineVersion,
                        differences: routineDifferences,
                        differenceCount: routineDifferences.length
                    });
                }

                return response.status(200).send({
                    status: 'matched',
                    message: 'Server and device configs and routines match',
                    version: serverVersion,
                    routineVersion: serverRoutineVersion
                });
            } catch (routineError) {
                return response.status(200).send({
                    status: 'routine_fetch_failed',
                    message: 'Config matched but could not fetch device routine',
                    configStatus: 'matched',
                    version: serverVersion,
                    routineError: routineError.message
                });
            }
        }

        // No routines to compare, configs match
        return response.status(200).send({
            status: 'matched',
            message: 'Server and device configs match (no routines)',
            version: serverVersion
        });

    } catch (error) {
        console.log(error)
        response.status(500).send({ error: "Internal server error", details: error.message });
    }
});
