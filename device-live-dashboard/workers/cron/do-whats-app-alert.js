import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { getActiveCropPondDetailsFromDB, getDoWhatsAppReportDetialsFromDB } from "../../interfaces/db/do.js";
import { formatInTimeZone } from 'date-fns-tz';

import { SENSOR_TYPE } from '../../enum.js';
import { createWhatsAppAlertToDB } from '../../interfaces/db/alerts.js';
import { sendWhatsAappAlert } from '../../interfaces/sendNotification.cjs';
import { pool } from '../../interfaces/db/db_context.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

// Cache Bootstrap CSS once to avoid repeated network fetches
let bootstrapCssPromise = null;
const getBootstrapCss = async () => {
    if (!bootstrapCssPromise) {
        bootstrapCssPromise = (async () => {
            try {
                const res = await fetch('https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css', { timeout: 2000 });
                if (!res.ok) throw new Error(`css status ${res.status}`);
                return await res.text();
            } catch (e) {
                // skip
                return "";
            }
        })();
    }
    return bootstrapCssPromise;
};

function splitIntoThree(arr) {
    if (arr.length <= 15) {
        return [arr];
    }
    let chunkSize = 3;
    if (arr.length <= 30) {
        chunkSize = 2;
    }
    const totalLength = arr.length;
    const firstChunkSize = Math.floor(totalLength / chunkSize) + 1;
    const secondChunkSize = firstChunkSize;

    const result = [];
    let startIndex = 0;

    result.push(arr.slice(startIndex, startIndex + firstChunkSize));
    startIndex += firstChunkSize;
    result.push(arr.slice(startIndex, startIndex + secondChunkSize));
    startIndex += secondChunkSize;
    if (arr.slice(startIndex).length > 0) {
        result.push(arr.slice(startIndex));
    }

    return result;
}

const prepareMessage = (doReportObject) => {
    doReportObject.sort((a, b) =>
        a.pondName.localeCompare(b.pondName, 'en', { numeric: true })
    );
    let doReportObjectChunk = splitIntoThree(doReportObject)
    return ` <!DOCTYPE html>
    <html lang="en" data-bs-theme="dark">
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1.0">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW+ALEwIH" crossorigin="anonymous">
    <style>
    .table-danger {
        background-color: #cc0000 !important;
        color: #ffffff !important; /* white text for low DO */
    }
    .table-warning {
        background-color:  #FFA500 !important;
    }
    .table-temp-alert {
        background-color: #e93f35 !important; /* light red for temperature */
        color: #000000 !important; /* black text */
    }
  </style>
    <body class="class="bg-dark ">
    <div class="class="table-responsive overflow-auto">
    <table>
    <tr>
    ${doReportObjectChunk.map(x =>
        `<td>
        <table class="table table-dark table-sm table-bordered  w-auto">
        <thead>
        <tr>
            <th>Pond</th>
            <th>DO AM</th>
            <th>DO PM</th>
            <th>Temp AM</th>
            <th>Temp PM</th>
        </tr>
    </thead>
    <tbody class="text-center">
        ${x.map(x =>
            `<tr>
                <td>${x.pondName}</td>
                <td class="fw-bold ${x.doValueAM > 4 && x.doValueAM < 15 ? 'text-success' : x.doValueAM >= 3 && x.doValueAM <= 4 ? 'table-warning' : x.doValueAM > 0 && x.doValueAM < 3 ? 'table-danger' : ''}">${(x.doValueAM >= 15 || x.doValueAM <= 0) ? 'ERR' : x.doValueAM}</td>
                <td class="fw-bold ${x.doValuePM > 4 && x.doValuePM < 15 ? 'text-success' : x.doValuePM >= 3 && x.doValuePM <= 4 ? 'table-warning' : x.doValuePM > 0 && x.doValuePM < 3 ? 'table-danger' : ''}">${(x.doValuePM >= 15 || x.doValuePM <= 0) ? 'ERR' : x.doValuePM}</td>
                <td class="fw-bold ${x.tempValueAM >= 28 && x.tempValueAM <= 32 ? 'text-success' : x.tempValueAM < 28 || x.tempValueAM > 32 ? 'table-temp-alert' : ''}">${x.tempValueAM}</td>
                <td class="fw-bold ${x.tempValuePM >= 28 && x.tempValuePM <= 32 ? 'text-success' : x.tempValuePM < 28 || x.tempValuePM > 32 ? 'table-temp-alert' : ''}">${x.tempValuePM}</td>
            </tr>`
        ).join('')}
            ${x.length < doReportObjectChunk[0].length ? [...Array(doReportObjectChunk[0].length - x.length).keys()].map(x => `<tr><td colspan="3">&nbsp;</td></tr>`).join('') : ''}
    </tbody>
    </table>
    </td>`
    ).join('')}
    </tr>
    </table>

    </div>
    </body>
    </html>   
 `
}

const generateImage = async (html, destinationPath) => {
    try {
        const response = await fetch('https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png', {
            method: 'POST',
            body: JSON.stringify({ html: html }),
            headers: { 'Content-Type': 'application/json' }
        });
        console.log("generateImage response:", response);
        console.log("generateImage html:", html);
        const data = await response.json();
        // Return only the base64 part
        return data.dataUrl ? data.dataUrl.split(',')[1] : "";
    } catch (error) {
        console.log("generateImage error:", error.message);
        return "";
    }
}

// Generate image locally via Puppeteer and return data URL (base64 PNG)
const generateImage1 = async (html) => {
    let browser;
    try {
        const browserPool = (await import('../../utils/puppeteer-pool.js')).default;
        browser = await browserPool.acquire();
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setViewport({ width: 800, height: 480 });
        await page.setCacheEnabled(true);

        const bootstrapCss = await getBootstrapCss();
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const url = req.url();
            if (req.resourceType() === 'font' || req.resourceType() === 'image') {
                req.abort();
            } else if (bootstrapCss && url.includes('bootstrap@5.3.3/dist/css/bootstrap.min.css')) {
                req.respond({
                    status: 200,
                    contentType: 'text/css',
                    body: bootstrapCss,
                });
            } else {
                req.continue();
            }
        });

        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 1000 });
        if (bootstrapCss) {
            try {
                await page.addStyleTag({ content: bootstrapCss });
            } catch { /* ignore style injection errors */ }
        }
        // Ensure dark theme colors apply even if Bootstrap fails
        await page.addStyleTag({
            content: `
                body { background:#0d1117 !important; color:#e6edf3 !important; }
                table, th, td { color:#e6edf3 !important; background-color:#0d1117 !important; }
                .table-dark { background-color:#0d1117 !important; }
                .table-bordered > :not(caption) > * > * { border-color: #30363d !important; }
            `
        });

        const table = await page.$('table');
        const buffer = table
            ? await table.screenshot({ type: 'png' })
            : await page.screenshot({ type: 'png' });

        await page.close();
        await browserPool.release(browser);
        return `${buffer.toString('base64')}`;
    } catch (error) {
        console.log("generateImage error:", error.message);
        if (browser) {
            try {
                const browserPool = (await import('../../utils/puppeteer-pool.js')).default;
                await browserPool.release(browser);
            } catch { /* ignore */ }
        }
        return "";
    }
}

// Warm the browser pool once at module load to reduce first-request latency
(async () => {
    try {
        const browserPool = (await import('../../utils/puppeteer-pool.js')).default;
        const warmBrowser = await browserPool.acquire();
        const warmPage = await warmBrowser.newPage();
        await warmPage.setCacheEnabled(true);
        try {
            await warmPage.goto('https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css', { waitUntil: 'domcontentloaded', timeout: 2000 });
        } catch { /* ignore warmup failures */ }
        await warmPage.close();
        await browserPool.release(warmBrowser);

    } catch (err) {
        console.log("Puppeteer warmup skipped:", err.message);
    }
})();

export const doWhatsAppAlert = async ({ timezone = process.env.TZ || "Asia/Kolkata", date = new Date(), AMOrPM, farmId, isCron = true }) => {
    try {
        AMOrPM = AMOrPM ? AMOrPM : date.getHours() >= 12 ? 'PM' : 'AM';
        let pondDetails = await getActiveCropPondDetailsFromDB(timezone, farmId);
        let response = {};
        if (pondDetails.length === 0) {
            return;
        }
        let doWhatsAppReportDetials = await getDoWhatsAppReportDetialsFromDB(timezone, formatInTimeZone(date, timezone, "yyyy-MM-dd"), pondDetails.map(x => x.get(0).pondId));

        let doReportKV = {}
        pondDetails.forEach(x => {
            let pondId = x.get(0).pondId;
            let pondName = x.get(0).pondName;
            let farmId = x.get(0).farmId;
            let farmName = x.get(0).farmName;

            let doValueAM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'AM')?.last_do_value?.toFixed(2) || '-';
            let doValuePM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'PM')?.last_do_value?.toFixed(2) || '-';
            let tempValueAM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'AM')?.last_temp_value?.toFixed(1) || '-';
            let tempValuePM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'PM')?.last_temp_value?.toFixed(1) || '-';

            doReportKV[farmId] = doReportKV[farmId] || [];
            doReportKV[farmId].push({ pondId, pondName, farmId, farmName, doValueAM, doValuePM, tempValueAM, tempValuePM });
        });

        if (Object.keys(doReportKV).length > 0) {
            await Promise.all(Object.keys(doReportKV).map(async farmId => {
                let doReportObjectFarm = doReportKV[farmId];
                let doNormalPonds = [], doModeratePonds = [], doLowPonds = [], noDoPonds = [], doErr = [], tempNormalPonds = [], tempLowPonds = [], noTempPonds = [];
                if (AMOrPM === 'PM') {
                    // DO
                    doNormalPonds = doReportObjectFarm.filter(x => x.doValuePM > 4 && x.doValuePM < 15).map(x => x.pondName);
                    doModeratePonds = doReportObjectFarm.filter(x => x.doValuePM >= 3 && x.doValuePM <= 4).map(x => x.pondName);
                    doLowPonds = doReportObjectFarm.filter(x => x.doValuePM > 0 && x.doValuePM < 3).map(x => x.pondName);
                    noDoPonds = doReportObjectFarm.filter(x => x.doValuePM === '-').map(x => x.pondName);
                    doErr = doReportObjectFarm.filter(x => x.doValuePM >= 15 || x.doValuePM <= 0).map(x => x.pondName);
                    // temp
                    tempNormalPonds = doReportObjectFarm.filter(x => x.tempValuePM >= 28 && x.tempValuePM <= 32).map(x => x.pondName);
                    tempLowPonds = doReportObjectFarm.filter(x => x.tempValuePM < 28 || x.tempValuePM > 32).map(x => x.pondName);
                    noTempPonds = doReportObjectFarm.filter(x => x.tempValuePM === '-').map(x => x.pondName);

                }
                else {
                    // DO
                    doNormalPonds = doReportObjectFarm.filter(x => x.doValueAM > 4 && x.doValueAM < 15).map(x => x.pondName);
                    doModeratePonds = doReportObjectFarm.filter(x => x.doValueAM >= 3 && x.doValueAM <= 4).map(x => x.pondName);
                    doLowPonds = doReportObjectFarm.filter(x => x.doValueAM > 0 && x.doValueAM < 3).map(x => x.pondName);
                    noDoPonds = doReportObjectFarm.filter(x => x.doValueAM === '-').map(x => x.pondName);
                    doErr = doReportObjectFarm.filter(x => x.doValueAM >= 15 || x.doValueAM <= 0).map(x => x.pondName);
                    // temp
                    tempNormalPonds = doReportObjectFarm.filter(x => x.tempValueAM >= 28 && x.tempValueAM <= 32).map(x => x.pondName);
                    tempLowPonds = doReportObjectFarm.filter(x => x.tempValueAM < 28 || x.tempValueAM > 32).map(x => x.pondName);
                    noTempPonds = doReportObjectFarm.filter(x => x.tempValueAM === '-').map(x => x.pondName);
                }
                const validDOValues = doReportObjectFarm
                    .map(x => AMOrPM === "PM" ? Number(x.doValuePM) : Number(x.doValueAM))
                    .filter(v => v > 0 && v < 15);

                const validTempValues = doReportObjectFarm
                    .map(x => AMOrPM === "PM" ? Number(x.tempValuePM) : Number(x.tempValueAM))
                    .filter(v => v > 0);

                const doMin = validDOValues.length ? Math.min(...validDOValues).toFixed(2) : "-";
                const doMax = validDOValues.length ? Math.max(...validDOValues).toFixed(2) : "-";
                const doAvg = validDOValues.length
                    ? (validDOValues.reduce((a, b) => a + b, 0) / validDOValues.length).toFixed(2)
                    : "-";

                const tempMin = validTempValues.length ? Math.min(...validTempValues).toFixed(1) : "-";
                const tempMax = validTempValues.length ? Math.max(...validTempValues).toFixed(1) : "-";
                const tempAvg = validTempValues.length
                    ? (validTempValues.reduce((a, b) => a + b, 0) / validTempValues.length).toFixed(1)
                    : "-";
                let todaysDate = formatInTimeZone(date, timezone, "dd-MM-yyyy");
                let bodyValues = [
                    "Team",
                    AMOrPM,
                    todaysDate,
                    ` ${pondDetails.length}`,
                    `${doLowPonds.length > 0 ? `${doLowPonds.length}` : "No"}`,
                    `${doModeratePonds.length > 0 ? ` ${doModeratePonds.length}` : "No"}`,
                    `${doNormalPonds.length > 0 ? `${doNormalPonds.length}` : "No"}`,
                    `${noDoPonds.length > 0 ? `${noDoPonds.length}` : "No"}`,
                    `${doErr.length > 0 ? `${doErr.length}` : "No"}`,

                    // DO_ALERT_PHONE_NUMBER
                    `${tempLowPonds.length > 0 ? `${tempLowPonds.length}` : "No"}`,
                    `${tempNormalPonds.length > 0 ? ` ${tempNormalPonds.length}` : "No"}`,
                    `${noTempPonds.length > 0 ? `${noTempPonds.length}` : "No"}`,
                ]
                let html = prepareMessage(doReportObjectFarm)
                //Upload html to cloud storage
                const imageUrl = await generateImage(html, todaysDate)
                // do summary report message
                const message = `
                    DO ${bodyValues[1]} Summary Report 
                    🔵 Total Ponds: ${bodyValues[3]}
                    🔴Low : ${bodyValues[4]} Ponds
                    🟠Moderate : ${bodyValues[5]} Ponds
                    🟢Normal : ${bodyValues[6]} Ponds
                    ❌No data : ${bodyValues[7]} Ponds
                    ⛔ERR: ${bodyValues[8]} Ponds
                    Temparature ${bodyValues[1]}  Summary
                    🔴 ${bodyValues[9]}(<28 or >32)
                    🟢 ${bodyValues[10]}(>=28 and <=32)
                    ❌ ${bodyValues[11]} Ponds
                    `
                const whatsappAlertPhoneNumber = process.env.CHAT_ID;
                const whatsappAlert = await createWhatsAppAlertToDB(farmId, SENSOR_TYPE.DO, AMOrPM, imageUrl, message, whatsappAlertPhoneNumber || '');
                //Send whatsapp alert (Interakt)
                // if (imageUrl && whatsappAlertPhoneNumber && isCron) {
                //     const phoneNumbers = whatsappAlertPhoneNumber.split(',');
                //     console.log(bodyValues);
                //     await Promise.all(phoneNumbers.map((phoneNumber) => {
                //         return sendWhatsAappAlert(phoneNumber, `Do Report on ${todaysDate}`, imageUrl, bodyValues, 'do_sample_temp_report');
                //     }));
                // }

                // Only send Periskope API message if imageUrl exists
                if (imageUrl && process.env.CHAT_ID && isCron) {
                    try {
                        const apiMessage = `
                        ${bodyValues[2]}:  Total Ponds: ${bodyValues[3]}\n🔴 Low DO: ${bodyValues[4]} ponds\n🟠 Moderate DO: ${bodyValues[5]} ponds\n🟢 Normal DO: ${bodyValues[6]} ponds\n❌ No Data: ${bodyValues[7]} ponds\n⛔ ERR : ${bodyValues[8]} ponds\n\n📉 Min DO: ${doMin} mg/L\n📈 Max DO: ${doMax} mg/L\n📊 Avg DO: ${doAvg} mg/L\n───────────\nTemperature Summary\n🔴 ${bodyValues[9]} ponds(<28 or >32)\n🟢 ${bodyValues[10]} ponds(>=28 and <=32)\n❌ ${bodyValues[11]} ponds\n\n🌡 Min Temp: ${tempMin} °C\n🔥 Max Temp: ${tempMax} °C\n📊 Avg Temp: ${tempAvg} °C\n\n📌 Report Period: ${bodyValues[1]}
                        `.trim();

                        // Support multiple chat IDs separated by comma
                        const chatIds = process.env.CHAT_ID.split(',').map(id => id.trim()).filter(Boolean);

                        // Queued rather than sent here: the consumer spaces sends
                        // out per WhatsApp number instead of firing all chats at
                        // once. One enqueue per chat for the farm-name footer.
                        for (const chatId of chatIds) {
                            let finalMessage = apiMessage;
                            if (chatId === '120363425736786351@g.us') {
                                const farmName = doReportObjectFarm[0]?.farmName || '';
                                finalMessage = `${apiMessage}\n───────────\n${farmName}`;
                            }

                            const { queued, reason } = await enqueueWhatsAppMessage({
                                provider: 'periskope',
                                chatId,
                                message: finalMessage,
                                media: {
                                    type: "image",
                                    url: "",
                                    filedata: imageUrl || "",
                                    filename: `do_report_${bodyValues[2]}.png`
                                },
                                phone: process.env.PERISKCOPE_NUMBER,
                                apiKey: process.env.PERISKCOPE_API_KEY,
                                source: 'do-whatsapp-alert'
                            });
                            if (!queued) {
                                console.error(`Periskope do-report not queued for ${chatId}: ${reason}`);
                            }
                        }
                    } catch (err) {
                        console.error("Error sending Periskope API message:", err);
                    }
                }
                response = whatsappAlert
                console.log("Do report generated");
                // return whatsappAlert;
            }));
        }
        return response;
    } catch (error) {
        console.log(error.message);
    }
}


export const doWhatsAppAlertv2 = async ({ timezone = process.env.TZ || "Asia/Kolkata", date = new Date(), AMOrPM, farmId, isCron = true }) => {
    try {
        AMOrPM = AMOrPM ? AMOrPM : date.getHours() >= 12 ? 'PM' : 'AM';
        let pondDetails = await getActiveCropPondDetailsFromDB(timezone, farmId);
        let response = {};
        if (pondDetails.length === 0) {
            return;
        }
        let doWhatsAppReportDetials = await getDoWhatsAppReportDetialsFromDB(timezone, formatInTimeZone(date, timezone, "yyyy-MM-dd"), pondDetails.map(x => x.get(0).pondId));

        let doReportKV = {}
        pondDetails.forEach(x => {
            let pondId = x.get(0).pondId;
            let pondName = x.get(0).pondName;
            let farmId = x.get(0).farmId;
            let farmName = x.get(0).farmName;

            let doValueAM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'AM')?.last_do_value?.toFixed(2) || '-';
            let doValuePM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'PM')?.last_do_value?.toFixed(2) || '-';
            let tempValueAM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'AM')?.last_temp_value?.toFixed(1) || '-';
            let tempValuePM = doWhatsAppReportDetials.find(x => x.pondId === pondId && x.meridiem === 'PM')?.last_temp_value?.toFixed(1) || '-';

            doReportKV[farmId] = doReportKV[farmId] || [];
            doReportKV[farmId].push({ pondId, pondName, farmId, farmName, doValueAM, doValuePM, tempValueAM, tempValuePM });
        });

        if (Object.keys(doReportKV).length > 0) {
            await Promise.all(Object.keys(doReportKV).map(async farmId => {
                let doReportObjectFarm = doReportKV[farmId];
                let doNormalPonds = [], doModeratePonds = [], doLowPonds = [], noDoPonds = [], doErr = [], tempNormalPonds = [], tempLowPonds = [], noTempPonds = [];
                if (AMOrPM === 'PM') {
                    // DO
                    doNormalPonds = doReportObjectFarm.filter(x => x.doValuePM > 4 && x.doValuePM < 15).map(x => x.pondName);
                    doModeratePonds = doReportObjectFarm.filter(x => x.doValuePM >= 3 && x.doValuePM <= 4).map(x => x.pondName);
                    doLowPonds = doReportObjectFarm.filter(x => x.doValuePM > 0 && x.doValuePM < 3).map(x => x.pondName);
                    noDoPonds = doReportObjectFarm.filter(x => x.doValuePM === '-').map(x => x.pondName);
                    doErr = doReportObjectFarm.filter(x => x.doValuePM >= 15 || x.doValuePM <= 0).map(x => x.pondName);
                    // temp
                    tempNormalPonds = doReportObjectFarm.filter(x => x.tempValuePM >= 28 && x.tempValuePM <= 32).map(x => x.pondName);
                    tempLowPonds = doReportObjectFarm.filter(x => x.tempValuePM < 28 || x.tempValuePM > 32).map(x => x.pondName);
                    noTempPonds = doReportObjectFarm.filter(x => x.tempValuePM === '-').map(x => x.pondName);

                }
                else {
                    // DO
                    doNormalPonds = doReportObjectFarm.filter(x => x.doValueAM > 4 && x.doValueAM < 15).map(x => x.pondName);
                    doModeratePonds = doReportObjectFarm.filter(x => x.doValueAM >= 3 && x.doValueAM <= 4).map(x => x.pondName);
                    doLowPonds = doReportObjectFarm.filter(x => x.doValueAM > 0 && x.doValueAM < 3).map(x => x.pondName);
                    noDoPonds = doReportObjectFarm.filter(x => x.doValueAM === '-').map(x => x.pondName);
                    doErr = doReportObjectFarm.filter(x => x.doValueAM >= 15 || x.doValueAM <= 0).map(x => x.pondName);
                    // temp
                    tempNormalPonds = doReportObjectFarm.filter(x => x.tempValueAM >= 28 && x.tempValueAM <= 32).map(x => x.pondName);
                    tempLowPonds = doReportObjectFarm.filter(x => x.tempValueAM < 28 || x.tempValueAM > 32).map(x => x.pondName);
                    noTempPonds = doReportObjectFarm.filter(x => x.tempValueAM === '-').map(x => x.pondName);
                }
                const validDOValues = doReportObjectFarm
                    .map(x => AMOrPM === "PM" ? Number(x.doValuePM) : Number(x.doValueAM))
                    .filter(v => v > 0 && v < 15);

                const validTempValues = doReportObjectFarm
                    .map(x => AMOrPM === "PM" ? Number(x.tempValuePM) : Number(x.tempValueAM))
                    .filter(v => v > 0);

                const doMin = validDOValues.length ? Math.min(...validDOValues).toFixed(2) : "-";
                const doMax = validDOValues.length ? Math.max(...validDOValues).toFixed(2) : "-";
                const doAvg = validDOValues.length
                    ? (validDOValues.reduce((a, b) => a + b, 0) / validDOValues.length).toFixed(2)
                    : "-";

                const tempMin = validTempValues.length ? Math.min(...validTempValues).toFixed(1) : "-";
                const tempMax = validTempValues.length ? Math.max(...validTempValues).toFixed(1) : "-";
                const tempAvg = validTempValues.length
                    ? (validTempValues.reduce((a, b) => a + b, 0) / validTempValues.length).toFixed(1)
                    : "-";
                let todaysDate = formatInTimeZone(date, timezone, "dd-MM-yyyy");
                let bodyValues = [
                    "Team",
                    AMOrPM,
                    todaysDate,
                    ` ${pondDetails.length}`,
                    `${doLowPonds.length > 0 ? `${doLowPonds.length}` : "No"}`,
                    `${doModeratePonds.length > 0 ? ` ${doModeratePonds.length}` : "No"}`,
                    `${doNormalPonds.length > 0 ? `${doNormalPonds.length}` : "No"}`,
                    `${noDoPonds.length > 0 ? `${noDoPonds.length}` : "No"}`,
                    `${doErr.length > 0 ? `${doErr.length}` : "No"}`,

                    // DO_ALERT_PHONE_NUMBER
                    `${tempLowPonds.length > 0 ? `${tempLowPonds.length}` : "No"}`,
                    `${tempNormalPonds.length > 0 ? ` ${tempNormalPonds.length}` : "No"}`,
                    `${noTempPonds.length > 0 ? `${noTempPonds.length}` : "No"}`,
                ]
                let html = prepareMessage(doReportObjectFarm)
                //Upload html to cloud storage
                const imageUrl = await generateImage(html, todaysDate)
                
                // do summary report message
                const message = `
                    DO ${bodyValues[1]} Summary Report 
                    🔵 Total Ponds: ${bodyValues[3]}
                    🔴Low : ${bodyValues[4]} Ponds
                    🟠Moderate : ${bodyValues[5]} Ponds
                    🟢Normal : ${bodyValues[6]} Ponds
                    ❌No data : ${bodyValues[7]} Ponds
                    ⛔ERR: ${bodyValues[8]} Ponds
                    Temparature ${bodyValues[1]}  Summary
                    🔴 ${bodyValues[9]}(<28 or >32)
                    🟢 ${bodyValues[10]}(>=28 and <=32)
                    ❌ ${bodyValues[11]} Ponds
                    `
                const whatsappAlertPhoneNumber = process.env.DO_ALERT_PHONE_NUMBER;
                const whatsappAlert = await createWhatsAppAlertToDB(farmId, SENSOR_TYPE.DO, AMOrPM, imageUrl, message, whatsappAlertPhoneNumber || '');
                //Send whatsapp alert (Interakt)
                // if (imageUrl && whatsappAlertPhoneNumber && isCron) {
                //     const phoneNumbers = whatsappAlertPhoneNumber.split(',');
                //     console.log(bodyValues);
                //     await Promise.all(phoneNumbers.map((phoneNumber) => {
                //         return sendWhatsAappAlert(phoneNumber, `Do Report on ${todaysDate}`, imageUrl, bodyValues, 'do_sample_temp_report');
                //     }));
                // }

                // Only send Periskope API message if imageUrl exists
                if (imageUrl && process.env.CHAT_ID && isCron) {
                    try {
                        const apiMessage = `
                        Hello ${bodyValues[0]}, here is our ${bodyValues[1]} DO & Temperature Summary Report for ${bodyValues[2]}:\n\n Total Ponds: ${bodyValues[3]}\n🔴 Low DO: ${bodyValues[4]} ponds\n🟠 Moderate DO: ${bodyValues[5]} ponds\n🟢 Normal DO: ${bodyValues[6]} ponds\n❌ No Data: ${bodyValues[7]} ponds\n⛔ ERR : ${bodyValues[8]} ponds\n\n📉 Min DO: ${doMin} mg/L\n📈 Max DO: ${doMax} mg/L\n📊 Avg DO: ${doAvg} mg/L\n───────────\nTemperature ${bodyValues[1]} Summary\n🔴 ${bodyValues[9]} ponds(<28 or >32)\n🟢 ${bodyValues[10]} ponds(>=28 and <=32)\n❌ ${bodyValues[11]} ponds\n\n🌡 Min Temp: ${tempMin} °C\n🔥 Max Temp: ${tempMax} °C\n📊 Avg Temp: ${tempAvg} °C
                        `.trim();

                        // Support multiple chat IDs separated by comma
                        const chatIds = process.env.CHAT_ID.split(',').map(id => id.trim()).filter(Boolean);

                        // Queued rather than sent here: the consumer spaces sends
                        // out per WhatsApp number instead of firing all chats at
                        // once. One enqueue per chat for the farm-name footer.
                        for (const chatId of chatIds) {
                            let finalMessage = apiMessage;
                            if (chatId === '120363425736786351@g.us') {
                                const farmName = doReportObjectFarm[0]?.farmName || '';
                                finalMessage = `${apiMessage}\n───────────\n${farmName}`;
                            }

                            const { queued, reason } = await enqueueWhatsAppMessage({
                                provider: 'periskope',
                                chatId,
                                message: finalMessage,
                                media: {
                                    type: "image",
                                    url: "",
                                    filedata: imageUrl || "",
                                    filename: `do_report_${bodyValues[2]}.png`
                                },
                                phone: process.env.PERISKCOPE_NUMBER,
                                apiKey: process.env.PERISKCOPE_API_KEY,
                                source: 'do-whatsapp-alert-v2'
                            });
                            if (!queued) {
                                console.error(`Periskope do-report-v2 not queued for ${chatId}: ${reason}`);
                            }
                        }
                    } catch (err) {
                        console.error("Error sending Periskope API message:", err);
                    }
                }
                response = whatsappAlert
                console.log("Do report generated.");
                // return whatsappAlert;
            }));
        }
        return response;
    } catch (error) {
        console.log(error.message);
    }
}

export const checkAndRetryDoWhatsAppAlert = async (timezone = process.env.TZ || "Asia/Riyadh") => {
    try {
        console.log(`[${new Date().toISOString()}] checkAndRetryDoWhatsAppAlert triggered for timezone: ${timezone}`);
        const sql = `
            SELECT 
                NOT EXISTS (
                    SELECT 1
                    FROM bo.whatsapp_alerts
                    WHERE category = 'do'
                    AND sent_at >= current_timestamp - interval '2 hours'
                    AND url IS NOT NULL
                ) AS should_retry;
        `;
        const result = await pool.query(sql, []);
        console.log(`Do alert check result: ${result?.rows?.[0]?.should_retry}`);
        const shouldRetry = (result?.rows?.[0]?.should_retry === true) || (result?.rows?.[0]?.should_retry === 't');
        if (shouldRetry) {
            await doWhatsAppAlert(timezone);
        }
    } catch (error) {
        console.log(error.message);
    }
}



// doWhatsAppAlert({ timezone: "Asia/Riyadh" });
// sendWhatsAappAlert("https://storage.googleapis.com/ax-generic-docs/19-07-2025/5a8c4853-abfc-4fc8-9f7e-f6837d08ee95.png")