import { upsertAppVersionToDB, getAppVersionFromDB } from "../../interfaces/db/processing-plant/app-version.js";
import { logger } from "../../interfaces/logger.js";


export const upsertAppVersion = async (request, response) => {
    try {
        const { platform, version } = request.body;

        if (!platform || !version) {
            return response.status(400).send({
                error: 'Missing required fields: platform and version'
            });
        }

        if (!['android', 'ios','web'].includes(platform.toLowerCase())) {
            return response.status(400).send({
                error: 'Platform must be either "android", "ios", or "web"'
            });
        }

        const result = await upsertAppVersionToDB(
            platform.toLowerCase(), 
            version 
        );
        
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

export const getAppVersion = async (request, response) => {
    try {
        const { platform } = request.query;
        
        if (platform && !['android', 'ios', 'web'].includes(platform.toLowerCase())) {
            return response.status(400).send({
                error: 'Platform must be either "android", "ios", or "web"'
            });
        }

        const result = await getAppVersionFromDB(platform?.toLowerCase());
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};
