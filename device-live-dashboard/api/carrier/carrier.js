import express from 'express';
import { DateTime } from 'luxon';
const { Router } = express;
import { pushCarrierReadingsToNATS } from '../../interfaces/nats/publisher.js'
import { broadcastCarrierReadingsToSocket } from '../../interfaces/socket.js'
import { getAllReadingsFromKV, getCarrierReadingFromKV, saveCarrierReadingToKV } from '../../interfaces/kv.js';
import { getCarrierConfigFromDB, getCarrierTripsFromDB, getCarrierTripReadingsFromDB } from '../../interfaces/db/carrier/carrier.js';
import { getCarrierRouteVersionsFromDB } from '../../interfaces/db/carrier/routes.js';
export const carrierReadingsApiRouter = Router();

// dockingPoint/payloads are stored as JSON strings on the CarrierLocation Neo4j
// node -- expand them back into real objects/arrays here.
const parseJsonProp = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch (error) {
        return fallback;
    }
};

const createCarrierReadings = async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        const { deviceId, locationId, epoch } = reqData;
        if (!deviceId || !locationId || !epoch) {
            return response.status(400).send('Missing required fields, deviceId, locationId, epoch');
        }

        const serverEpoch = Math.round(new Date().getTime() / 1000);

        const responseObject = {
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch: serverEpoch
        };

        // Ignore future packets
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from carrier : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        response.status(200).send(responseObject);

        setImmediate(async () => {
            try {
                await Promise.all([
                    pushCarrierReadingsToNATS(reqData),
                    saveCarrierReadingToKV(reqData),
                    broadcastCarrierReadingsToSocket(reqData)
                ]);
            } catch (err) {
                console.log(`[createCarrierReadings] Error processing reading for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

const getconfiguration = async (request, response) => {
    try {
        const { deviceId = '' } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId is required');
        }

        const responses = await getCarrierConfigFromDB(deviceId);
        let config = { deviceId, locationName: '', farmId: '', locationId: '', pondId: '', tz: '', updateIntervalMs: 1000, payloads: [], routes: [] };
        if (responses.length > 0) {
            const { payloads = [], ...rest } = responses[0].get(0);
            config = {
                ...config,
                ...rest,
                // portConfig is a JSON string on the Payload node
                payloads: payloads.map(p => ({
                    locationId: p.locationId, type: p.type, enabled: p.enabled, priority: p.priority,
                    portConfig: parseJsonProp(p.portConfig, {})
                })),
            };
        }

        // Every route saved for the pond (any payload type) as {id, version};
        // versions are content hashes, so editing a route changes this config's version too.
        if (config.farmId && config.pondId) {
            const routes = await getCarrierRouteVersionsFromDB(config.farmId, config.pondId);
            config.routes = routes.map(r => ({ id: r.id, version: r.version }));
        }

        const version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, ...config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

const getLatestReading = async (request, response) => {
    try {
        const { locationId } = request.query;
        if (!locationId) {
            return response.status(400).send('locationId is required');
        }

        const reading = await getCarrierReadingFromKV(locationId);
        return response.status(200).send(reading || {});
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

const getLatestReadings = async (request, response) => {
    try {
        const result = await getAllReadingsFromKV('carrier:*:data');
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

// A location's trip summary rows from carrier.trips, within [startDate, endDate]
// (by trip start_date). startDate/endDate are yyyy-MM-dd in the caller's tz header.
// Uses idx_carrier_trips_location_start.
const getCarrierTrips = async (request, response) => {
    try {
        const { locationId, startDate, endDate } = request.query;
        const { tz = 'Asia/Kolkata' } = request.headers;
        if (!locationId || !startDate || !endDate) {
            return response.status(400).send('locationId, startDate and endDate are required');
        }

        const startDt = DateTime.fromFormat(startDate, 'yyyy-MM-dd', { zone: tz }).startOf('day');
        const endDt = DateTime.fromFormat(endDate, 'yyyy-MM-dd', { zone: tz }).startOf('day').plus({ days: 1 });
        if (!startDt.isValid || !endDt.isValid) {
            return response.status(400).send('Invalid startDate/endDate, expected yyyy-MM-dd');
        }

        const trips = await getCarrierTripsFromDB(locationId, startDt.toUTC().toJSDate(), endDt.toUTC().toJSDate());
        return response.status(200).send(trips || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

// Every periodic reading (frameType 'V') plus the closing 'D' frame for one
// trip, in order. Scoped by trip_id + location_id -- trip_id alone is only
// unique per location.
const getCarrierTripReadings = async (request, response) => {
    try {
        const { tripId, locationId } = request.query;
        if (!tripId || !locationId) {
            return response.status(400).send('tripId and locationId are required');
        }

        const readings = await getCarrierTripReadingsFromDB(tripId, locationId);
        return response.status(200).send(readings || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

carrierReadingsApiRouter.post('/createCarrierReadings', createCarrierReadings);
carrierReadingsApiRouter.get('/getconfiguration', getconfiguration);
carrierReadingsApiRouter.get('/getLatestReading', getLatestReading);
carrierReadingsApiRouter.get('/getLatestReadings', getLatestReadings);
carrierReadingsApiRouter.get('/getCarrierTrips', getCarrierTrips);
carrierReadingsApiRouter.get('/getCarrierTripReadings', getCarrierTripReadings);
