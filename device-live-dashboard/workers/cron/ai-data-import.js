import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { syncCropNetting, syncPondCrops, syncPonds } from '../../interfaces/db/ai-data.js';

const processAiDataImportJob = async () => {
    try {
        await syncPonds();
        await syncPondCrops();
        await syncCropNetting();
        console.log("Ai Data Import Job Completed");
    } catch (error) {
        logger.error(error.message);
    }
}

processAiDataImportJob();