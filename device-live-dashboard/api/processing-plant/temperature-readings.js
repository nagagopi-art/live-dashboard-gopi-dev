import { getInwardTemperatureReadingsFromDB, insertInwardTemperatureReadingToDB, insertInwardManualTemperatureReadingToDB,insertInwardManualTemperatureReadingv2ToDB, getTempConfigFromDB, getTubDetailsFromTubNumber, getFixedTempConfigFromDB, getFixedTempLocationsFromDB, getInwardTemperatureReadingsByTripIdFromDB, updateInwardTemperatureReadingByTripIdToDB } from "../../interfaces/db/processing-plant/temperature-readings.js";
import { getAllTubs } from "../../interfaces/db/processing-plant/tubs.js";
import { getAreasFromDB } from "../../interfaces/db/processing-plant/areas.js";
import { insertAreaTemperatureReadingToDB, getAreaTemperatureReadingsHistoryFromDB, getLastHarvestPlanIdForSection } from "../../interfaces/db/processing-plant/area-temperature-readings.js";
import { broadcastthermosensereadings, broadcastCoreTemperatureReadingsToSocket } from "../../interfaces/socket.js";

export const getInwardTemperatureReadings = async (request, response) => {
    try {
        const { planId } = request.query;
        if (!planId) {
            return response.status(400).send({ error: "Missing required query parameter: planId" });
        }
        const rows = await getInwardTemperatureReadingsFromDB(planId);
        return response.status(200).send(rows);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createTemperatureReadings = async (request, response) => {
    try {
        const { deviceId, locationName, locationId, rfid, rfidType, rfidName, epoch, tempTop, tempMiddle, tempBottom } = request.body;
        if (rfidType == null ||deviceId == null || locationId == null || epoch == null) {
            return response.status(400).send({ error: "Missing Required Fields: deviceId, locationId, rfidType, epoch" });
        }

        let dtFromEpoc = new Date(0);
            dtFromEpoc.setSeconds(epoch);
            const epochDate = dtFromEpoc.toISOString();

        if (rfidType === 0) {
            let tubNumber = rfidName;
            const tubDetails = await getTubDetailsFromTubNumber(tubNumber);
            if (!tubDetails || !tubDetails.plan_id) {
                return response.status(400).send({ error: `Tub ${tubNumber} not linked to any lot` });
            }

            const inserted = {
                device_id: deviceId,
                location_name: locationName,
                location_id: locationId,
                lot_tub_id: tubDetails.lot_tub_id,
                plan_id: tubDetails.plan_id,
                tub_rfid: rfid,
                tub_number: tubNumber,
                epoch,
                epoch_date: epochDate,
                temp_top: tempTop,
                temp_middle: tempMiddle,
                temp_bottom: tempBottom
            };

            let result = await insertInwardTemperatureReadingToDB(inserted);
            const id = result.id;
            broadcastthermosensereadings(result);
            return response.status(200).send({ message: "success", id });
        } else if (rfidType === 1) {
            let data = rfidName.split("-");
            const harvest_plan_id = await getLastHarvestPlanIdForSection(data[0]);
            const inserted = await insertAreaTemperatureReadingToDB({
                device_id: deviceId,
                location_name: locationName,
                location_id: locationId,
                section_name: data[0],
                area_name: data[1],
                epoch,
                epoch_date: epochDate,
                temperature: tempTop,
                harvest_plan_id
            });
            broadcastCoreTemperatureReadingsToSocket(inserted);
            return response.status(200).send({ message: "success", id: inserted.id });
        } else {
            return response.status(400).send({ error: "Unsupported sectionType" });
        }
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getTempConfig = async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        const [result, tubsData, areasData] = await Promise.all([getTempConfigFromDB(deviceId.toUpperCase()), getAllTubs(), getAreasFromDB()]);

        let config = {};
        let rfIdConfig = [];
        if (result.length > 0) {
            const { locationName = "", locationId = "" } = result[0].get(0);
            config.locationName = locationName || '';
            config.locationId = locationId || '';
        }

        for (const tub of tubsData) {
            const { rfid = "", tubNumber = "" } = tub;
            rfIdConfig.push(`${rfid}|0|${tubNumber}`);
        }

        for (const area of areasData) {
            const { rfid = "", area_name = "", section_type = "" } = area;
            rfIdConfig.push(`${rfid}|1|${section_type}-${area_name}`);
        }

        let version = JSON.stringify({config, rfIdConfig}).hashCode();
        return response.status(200).send({ version, config, rfIdConfig });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getFixedTempConfig = async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        const result = await getFixedTempConfigFromDB(deviceId.toUpperCase());

        let config = {};
        if (result.length > 0) {
            const { locationName = "", locationId = "", sectionId = "", sectionType = "", tempThreshold = 0 } = result[0].get(0);
            config.locationName = locationName;
            config.locationId = locationId;
            config.sectionId = sectionId;
            config.sectionType = sectionType;
            config.tempThLimit = tempThreshold;
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getFixedTempLocations = async (request, response) => {
    try {
        const result = await getFixedTempLocationsFromDB();
        const locations = result.map(record => record.get(0));
        return response.status(200).send(locations);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const inwardManualTempReading = async (request, response) => {
    try {
        const { lotTubId, planId, tubNumber, epoch, tempTop, tempMiddle, tempBottom } = request.body;
        if ( !lotTubId || !planId || !tubNumber || !epoch) {
            return response.status(400).send({ error: "Missing required fields: lotTubId, planId, tubNumber, epoch" });
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();

        const inserted = {
            lot_tub_id: lotTubId,
            plan_id: planId,
            tub_number: tubNumber,
            epoch,
            epoch_date: epochDate,
            temp_top: tempTop,
            temp_middle: tempMiddle,
            temp_bottom: tempBottom
        };

        let result = await insertInwardManualTemperatureReadingToDB(inserted);
        const id = result.id;
        broadcastthermosensereadings(result);
        return response.status(200).send({ message: "success", id });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const inwardManualTempReadingv2 = async (request, response) => {
    try {
        const { tripId, planId, epoch, tempTop, tempMiddle, tempBottom, tempSlurry, tubNumber, deviceId, locationId, locationName } = request.body;
        if ( !tripId || !planId || !epoch) {
            return response.status(400).send({ error: "Missing required fields: tripId, planId, epoch" });
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();

        const inserted = {
            trip_id: tripId,
            plan_id: planId,
            epoch,
            epoch_date: epochDate,
            temp_top: tempTop,
            temp_middle: tempMiddle,
            temp_bottom: tempBottom,
            temp_slurry: tempSlurry,
            tub_number: tubNumber,
            device_id: deviceId,
            location_id: locationId,
            location_name: locationName
        };

        let result = await insertInwardManualTemperatureReadingv2ToDB(inserted);
        const id = result.id;
        broadcastthermosensereadings(result);
        return response.status(200).send({ message: "success", id });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getAreaTemperatureReadingsHistory = async (request, response) => {
    try {
        const { sectionName, areaName, startDate, endDate } = request.query;
        const {tz = 'Asia/Kolkata'} = request.headers;

        const filters = {};
        if (sectionName) filters.section_name = sectionName;
        if (areaName) filters.area_name = areaName;
        if (startDate) filters.start_date = startDate;
        if (endDate) filters.end_date = endDate;

        const data = await getAreaTemperatureReadingsHistoryFromDB(tz, filters);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getInwardTemperatureReadingsByTripId = async (request, response) => {
    try {
        const { planId } = request.query;
        const rows = await getInwardTemperatureReadingsByTripIdFromDB(planId);
        return response.status(200).send(rows);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const updateInwardTemperatureReadingByTripId = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ error: "Missing required URL param: id" });
        }
        const data = { ...request.body, id };
        const savedData = await updateInwardTemperatureReadingByTripIdToDB(data);
        if (!savedData) {
            return response.status(404).send({ error: "Inward temperature reading not found with the provided id" });
        }
        return response.status(200).send({ message: "inward temperature reading successfully updated", data: savedData });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};
