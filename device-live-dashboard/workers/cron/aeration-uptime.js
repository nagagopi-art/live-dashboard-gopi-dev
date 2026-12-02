import 'dotenv/config';
import { bulkInsertAerationUpTimeToDB, getAerationUpByPondFromDB } from '../../interfaces/db/starter.js';
import { getPondsInTimeZoneFromDB } from '../../interfaces/db/device.js';
import moment from 'moment-timezone';

const processAerationUpTimeJob = async (timezone, date) => {
    try {
        const ponds = await getPondsInTimeZoneFromDB(timezone);
        const deviceIds = ponds.map((pond) => pond.get(0).pondId);
        let startDateTime = `${date}T00:00:00.000Z`;
        let endDateTime = `${date}T23:59:59.999Z`;
        for (let deviceId of deviceIds) {
            // console.log(`Processing for ${date} and device ${deviceId} in ${timezone} timezone`);
            const resutls = await getAerationUpByPondFromDB(timezone, startDateTime, endDateTime, [deviceId]);
            let aerationupForEachpond = [];
            for (const item of resutls[1].rows) {
                let aerationUpPercentage = Math.round((((item.aerationSeconds || 0) / ((parseInt(item.noOfAerators) || 0) * (60 * 60))) * 100) || 0);
                aerationUpPercentage = aerationUpPercentage > 100 ? 100 : aerationUpPercentage;
                aerationupForEachpond.push({ aerationUpPercentage, pondId: item.pondId, hr: item.hr, date: item.date, noOfAerators: item.noOfAerators, pondName: item.pondName, aerationSeconds: item.aerationSeconds, kvah: item.kvah, voltage: item.voltage, current: item.current, noOfAeratorsOn: item.noOfAeratorsOn, aerators: item.aerators });
            }

            if (aerationupForEachpond.length > 0) {
                await bulkInsertAerationUpTimeToDB(aerationupForEachpond);
            }
        }

    } catch (error) {
        console.log(`Error processing aeration uptime job for ${date} in ${timezone} timezone`, error);
    }
}


export const processAerationUpTimeForTimezone = async (timezone) => {
    console.log(`Running aeration uptime job in ${timezone} timezone`);
    const hour = moment().tz(timezone).hour();
    if (hour === 0) {
        const date = moment().tz(timezone).subtract(1, 'days').format('YYYY-MM-DD');
        await processAerationUpTimeJob(timezone, date);
    }
    const date = moment().tz(timezone).format('YYYY-MM-DD');
    await processAerationUpTimeJob(timezone, date);
}


// processAerationUpTimeJob('Asia/Riyadh', '2025-07-13')