import { insertFixedTemperatureReadingToDB, getFixedTemperatureReadingsFromDB, getFixedTemperatureReadingsHistoryFromDB, getLatestFixedTemperatureReadingsByLocationFromDB } from "../../interfaces/db/processing-plant/fixed-temperature-readings.js";
import { broadcastFixedThermosenseReadingsToSocket } from "../../interfaces/socket.js";
import { createTracedSession } from "../../interfaces/db/neo4j_context.js";

export const getFixedTemperatureReadings = async (request, response) => {
    try {
        const { sectionId } = request.query;
        if (!sectionId) {
            return response.status(400).send({ error: "Missing required query parameter: sectionId" });
        }
        const row = await getFixedTemperatureReadingsFromDB(sectionId);
        return response.status(200).send(row);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const createFixedTemperatureReading = async (request, response) => {
    try {
        const {
            deviceId, locationName, locationId, sectionId, sectionType, epoch, tempTank, tempAmbiance, tempThLimit
        } = request.body;
        if (
            deviceId == null || locationId == null || sectionId == null || epoch == null
        ) {
            return response.status(400).send({ error: "Missing required fields" });
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();

        const inserted = await insertFixedTemperatureReadingToDB({
            device_id: deviceId,
            location_name: locationName,
            location_id: locationId,
            section_id: sectionId,
            section_type: sectionType,
            epoch,
            epoch_date: epochDate,
            temp_tank: tempTank,
            temp_ambiance: tempAmbiance,
            temp_th_limit: tempThLimit
        });
        broadcastFixedThermosenseReadingsToSocket(inserted);
        return response.status(200).send({ message: "success", id: inserted.id });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getFixedTemperatureReadingsHistory = async (request, response) => {
    try {
        const { sectionType, startDate, endDate } = request.query;
        const {tz = 'Asia/Kolkata'} = request.headers;

        const filters = {};
        if (sectionType) filters.section_type = sectionType;
        if (startDate) filters.start_date = startDate;
        if (endDate) filters.end_date = endDate;

        const data = await getFixedTemperatureReadingsHistoryFromDB(tz, filters);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getLatestFixedTemperatureReadingsByLocation = async (request, response) => {
    const session = createTracedSession();
    try {
        // Get fixed temperature locations from Neo4j
        const neo4jResult = await session.run(`
            MATCH (c:Client)
                -[:CLIENT_CONTAINS]->
                (:ProcessingPlant)
                -[:PROCESSINGPLANT_CONTAINS]->
                (cd:CommonDevices)
                -[]->
                (fl:FixedTemperatureLocation)
                -[:HAS]->
                (fs:FixedTemperatureDevice)
            RETURN {
                locationId: fl.id,
                locationName: fl.name,
                sectionType: fs.area,
                tempThreshold: fs.tempThreshold,
                showWaterTemp: fs.showWaterTemp
            } as location
        `);

        const locations = neo4jResult.records.map(record => record.get('location'));

        // Get latest readings from PostgreSQL
        const readings = await getLatestFixedTemperatureReadingsByLocationFromDB();

        // Create a map of readings by location_id for quick lookup
        const readingsMap = {};
        readings.forEach(reading => {
            readingsMap[reading.location_id] = reading;
        });

        // Combine Neo4j location data with PostgreSQL readings
        const result = locations.map(location => {
            const reading = readingsMap[location.locationId] || null;
            return {
                locationId: location.locationId,
                locationName: location.locationName,
                sectionType: location.sectionType,
                tempThreshold: location.tempThreshold,
                showWaterTemp: location.showWaterTemp,
                latestReading: reading ? {
                    id: reading.id,
                    deviceId: reading.device_id,
                    epoch: reading.epoch,
                    epochDate: reading.epoch_date,
                    tempTank: reading.temp_tank,
                    tempAmbiance: reading.temp_ambiance,
                    tempThLimit: reading.temp_th_limit,
                    createdAt: reading.created_at
                } : null
            };
        });

        return response.status(200).send(result);
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    } finally {
        await session.close();
    }
};
