import express from 'express';
import { DateTime } from 'luxon';
const { Router } = express;
import { pushCarrierFeederReadingsToNATS } from '../../interfaces/nats/publisher.js'
import { broadcastCarrierFeederReadingsToSocket } from '../../interfaces/socket.js'
import { getAllReadingsFromKV, getCarrierFeederReadingFromKV, saveCarrierFeederReadingToKV } from '../../interfaces/kv.js';
import { getCarrierFeederConfigFromDB, getCarrierFeederTripsFromDB, getCarrierFeederTripReadingsFromDB } from '../../interfaces/db/carrier/feeder.js';
import { getLatestCarrierRouteFromDB } from '../../interfaces/db/carrier/routes.js';
export const carrierFeederApiRouter = Router();

// The FDC sends lat/lng as strings and KV keeps the packet as-is -- convert
// them to numbers so these match /getCarrierFeederTripReadings.
const toNumberOrNull = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const withNumericLatLng = (reading) => reading && ({ ...reading, lat: toNumberOrNull(reading.lat), lng: toNumberOrNull(reading.lng) });

const createCarrierFeederReadings = async (request, response) => {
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
            console.log(`Future Packet received from carrier feeder : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        response.status(200).send(responseObject);

        setImmediate(async () => {
            try {
                await Promise.all([
                    pushCarrierFeederReadingsToNATS(reqData),
                    saveCarrierFeederReadingToKV(reqData),
                    broadcastCarrierFeederReadingsToSocket(reqData)
                ]);
            } catch (err) {
                console.log(`[createCarrierFeederReadings] Error processing reading for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

// deviceId here is the carrying Carrier boat's own deviceId -- the Carrier
// Feeder (FDC) has no device node of its own in Neo4j, it is the "Feeder"
// payload operated by that Carrier's CarrierLocation. locationId/pondId/
// farmId in the response identify the Feeder payload's own location, not
// the Carrier boat's.
const getconfiguration = async (request, response) => {
    try {
        const { deviceId = '' } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId is required');
        }

        const responses = await getCarrierFeederConfigFromDB(deviceId);
        let config = { locationName: '', farmId: '', locationId: '', pondId: '', gramsPerRotation: 25, augerMotorRpm: 120, spinnerMotorRpm: 3600, ampsLimit: null, routeId: null, route: [] };
        if (responses.length > 0) {
            const { ...rest } = responses[0].get(0);
            config = {
                ...config,
                ...rest,
            };
        }

        // The pond's most recently saved Feeder route
        if (config.farmId && config.pondId) {
            const latestRoute = await getLatestCarrierRouteFromDB(config.farmId, config.pondId, 'Feeder');
            config.routeId = latestRoute?.id ?? null;
            config.route = latestRoute?.route ?? [];
        }

        const version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, ...config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

// A location's trip summary rows from carrier.feeder_trips, within
// [startDate, endDate] (by trip start_date or end_date). startDate/endDate are
// yyyy-MM-dd in the caller's tz header.
const getCarrierFeederTrips = async (request, response) => {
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

        const trips = await getCarrierFeederTripsFromDB(locationId, startDt.toUTC().toJSDate(), endDt.toUTC().toJSDate());
        return response.status(200).send(trips || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

// Every periodic reading plus any closing frame for one trip, in order.
// Scoped by tripId + locationId -- tripId alone is only unique per location.
const getCarrierFeederTripReadings = async (request, response) => {
    try {
        const { tripId, locationId } = request.query;
        if (!tripId || !locationId) {
            return response.status(400).send('tripId and locationId are required');
        }

        const readings = await getCarrierFeederTripReadingsFromDB(tripId, locationId);
        return response.status(200).send(readings || []);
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

        const reading = await getCarrierFeederReadingFromKV(locationId);
        return response.status(200).send(withNumericLatLng(reading) || {});
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

const getLatestReadings = async (request, response) => {
    try {
        const result = await getAllReadingsFromKV('carrierFeeder:*:data');
        response.status(200).send(result.map(withNumericLatLng));
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

carrierFeederApiRouter.post('/createCarrierFeederReadings', createCarrierFeederReadings);
carrierFeederApiRouter.get('/getconfiguration', getconfiguration);
carrierFeederApiRouter.get('/getLatestReading', getLatestReading);
carrierFeederApiRouter.get('/getLatestReadings', getLatestReadings);
carrierFeederApiRouter.get('/getCarrierFeederTrips', getCarrierFeederTrips);
carrierFeederApiRouter.get('/getCarrierFeederTripReadings', getCarrierFeederTripReadings);
