import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { createHydrophoneReadingsGapToDB, getHydrphoneReadingsGap, getHydrphoneReadingsGapByDateRange } from "../../interfaces/db/hydrophone.js";
import { getHydrophoneDetailsByDeviceIdsFromDB } from '../../interfaces/db/device.js';
import { format } from '../../utils.js';

export const processHydrophoneReadingsGap = async () => {
    try {
        let hydrophoneReadingsGap = await getHydrphoneReadingsGap();
        const deviceIds = hydrophoneReadingsGap.map((row) => row.deviceid);
        let recordsToInset = [];
        if (hydrophoneReadingsGap.length > 0) {
            const hydrophoneDetails = await getHydrophoneDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of hydrophoneReadingsGap) {
                const { deviceid, start, end } = row;
                const hydrophoneDetail = hydrophoneDetails.find((detail) => detail.deviceId === deviceid);
                const { hpl = "", hplName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = hydrophoneDetail || {};
                recordsToInset.push({
                    farmId,
                    farmName,
                    pondId,
                    pondName,
                    locationId: hpl,
                    locationName: hplName,
                    deviceId: deviceid,
                    gapStart: start,
                    gapEnd: end
                })
            }
        }
        if (recordsToInset.length > 0) {
            await createHydrophoneReadingsGapToDB(recordsToInset);
            console.log("Hydrophone readings gap created successfully...");
        }
    } catch (error) {
        logger.error(error);
    }
}


const fillHistoricHydrophoneReadingsGap = async () => {
    try {
        let startDate = new Date('2025-09-01');
        let endDate = new Date();
        while (startDate <= endDate) {
            let hydrophoneReadingsGap = await getHydrphoneReadingsGapByDateRange(format(startDate, "yyyy-MM-dd"));
            const deviceIds = hydrophoneReadingsGap.map((row) => row.deviceid);
            let recordsToInset = [];
            if (hydrophoneReadingsGap.length > 0) {
                const hydrophoneDetails = await getHydrophoneDetailsByDeviceIdsFromDB(deviceIds);
                for (const row of hydrophoneReadingsGap) {
                    const { deviceid, start, end } = row;
                    const hydrophoneDetail = hydrophoneDetails.find((detail) => detail.deviceId === deviceid);
                    const { hpl = "", hplName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = hydrophoneDetail || {};
                    recordsToInset.push({
                        farmId,
                        farmName,
                        pondId,
                        pondName,
                        locationId: hpl,
                        locationName: hplName,
                        deviceId: deviceid,
                        gapStart: start,
                        gapEnd: end
                    })
                }
            }
            if (recordsToInset.length > 0) {
                await createHydrophoneReadingsGapToDB(recordsToInset);
                console.log("Hydrophone readings gap created successfully...");
            }
            startDate.setDate(startDate.getDate() + 1);
            
        }
    } catch (error) {
        logger.error(error);
    }
}
