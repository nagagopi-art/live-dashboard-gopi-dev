import 'dotenv/config';
import { bulkInsertAerationUpTimeToDB, getAerationUpByPondFromDB } from '../interfaces/db/starter.js';

const processAerationUpTimeOneTimeJob = async () => {
    try {
    const deviceIds = ["bEBCbSeVfV-O49bMkvZEr", "bljZj3-PCw_YC2ijfeUvU", "XDFbFb8bJyvTmr2FqWgeg", "yOioAMdSTfpoI2FLDf-2Z", "6KsDi3qDnBDocjazwAFMl", "kdA4GsrLmI0rEIkaMls_9", "J_yIsl5VPZ3gKoGQr3LJC", "aDzc_EvG5hjJdpQ_zsZOW"]
    const timezone = "Asia/Riyadh"
    let startDate = new Date('2025-07-15T00:00:00.000Z');
    let endDate = new Date('2025-07-25T00:00:00.000Z');

    while (startDate < endDate) {
        let date = startDate.toISOString().split('T')[0];
        
        let startDateTime = `${date}T00:00:00.000Z`;
        let endDateTime = `${date}T23:59:59.999Z`;
        for (let deviceId of deviceIds) {
            // console.log(`Processing for ${date} and device ${deviceId}`);
            const resutls = await getAerationUpByPondFromDB(timezone, startDateTime, endDateTime, [deviceId]);
            let aerationupForEachpond = [];
            for (const item of resutls[1].rows) {
                let aerationUpPercentage = Math.round((((item.aerationSeconds || 0) / ((parseInt(item.noOfAerators) || 0) * (60 * 60))) * 100) || 0);
                aerationUpPercentage = aerationUpPercentage > 100 ? 100 : aerationUpPercentage;
                aerationupForEachpond.push({ aerationUpPercentage,pondId:item.pondId,hr:item.hr,date:item.date,noOfAerators:item.noOfAerators,pondName:item.pondName,aerationSeconds:item.aerationSeconds,kvah:item.kvah,voltage:item.voltage,current:item.current,noOfAeratorsOn:item.noOfAeratorsOn,aerators:item.aerators });
            }

            if (aerationupForEachpond.length > 0) {
                await bulkInsertAerationUpTimeToDB(aerationupForEachpond);
            }
        }
        startDate.setDate(startDate.getDate() + 1);
    }
    } catch (error) {
        console.log(error);
    }
}


processAerationUpTimeOneTimeJob()