import { getTruckConfigurationFromDB, getAllTubs, getPondsBoundariesFromDB , gettruckconfigfromdb, getTruckPlanConfigFromDB, getPlantConfigFromDB } from "../../interfaces/db/processing-plant/truck-configuration.js";

export const getTruckConfiguration = async (request, response) => {
    try {
        const { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send({ error: "Missing required query param deviceId" });
        }

        const [truckData, tubsData] = await Promise.all([getTruckConfigurationFromDB(deviceId), getAllTubs()]);

        let config = {};

        if (truckData.length > 0) {
            const truck = truckData[0];
            config.truckId = truck.id;
            config.truckNumber = truck.truck_number;


            let tubConfigurations = {};
            for (const tub of tubsData) {
                tubConfigurations[tub.epc] = tub.tubNumber;
            }

            config.tubConfigurations = tubConfigurations;
        }

        let version =  JSON.stringify({ config}).hashCode();

        return response.status(200).send({ version, config });

    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};




export const gettruckconfig = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }
        let responses = await gettruckconfigfromdb(deviceId);
        let configs = [];
        for (const item of responses) {
            let { posts = "", pondName = "", pondId = "" } = item.get(0);
            configs.push(`${posts.hashCode()}|${pondName}|${pondId}`);
        }
        let version = JSON.stringify(configs || {}).hashCode();
        return response.status(200).send({ version, config: configs });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});



export const getTruckPlanConfig = async (request, response) => {
    try {
        const { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send({ error: "Missing required query param deviceId" });
        }

        const [rows, plantRows] = await Promise.all([
            getTruckPlanConfigFromDB(deviceId),
            getPlantConfigFromDB()
        ]);

        let config = {};
        if(rows.length > 0) {
            config = rows[0] || {};

            const plantConfig = plantRows[0]?.get("plantConfig") || {};

            let plantLocation = plantConfig.plantLocation;
            if (typeof plantLocation === "string") {
                try {
                    plantLocation = JSON.parse(plantLocation);
                } catch (e) {
                    plantLocation = null;
                }
            }

            config.pondDistance = plantConfig.pondDistance ?? 20;
            config.periodicInterval = plantConfig.periodicInterval ?? 60;
            config.plantDistance = plantConfig.plantDistance ?? 100;
            config.plantLocation = plantLocation ?? {
                lat: "16.618684",
                lng: "80.929958"
            };
        }
        
        const version = JSON.stringify(config).hashCode();

        return response.status(200).send({ version, config });
    } catch (error) {
        return response.status(400).send({ error: error.message || error });
    }
};

export const getPondsBoundaries = (async (request, response) => {
    try {
        let { pondId = '' } = request.query;
        if (!pondId) {
            return response.status(400).send('missing required pondId')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let results = await getPondsBoundariesFromDB(pondId);
        const { posts = '[]' } = results[0]?.get(0) || {};
        let config = {
            posts: JSON.parse(posts)
        }
        const locationVersion = posts.hashCode();
        const version = JSON.stringify(config).hashCode()
        return response.status(200).send({ version, locationVersion, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});