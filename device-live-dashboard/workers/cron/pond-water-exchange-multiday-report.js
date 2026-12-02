import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { getActiveCropPondDetailsFromDB, get3DayWaterLevelDropPivotFromDB, get3DayWaterExchangeFromDB } from "../../interfaces/db/do.js";
import { formatInTimeZone } from 'date-fns-tz';
import { subDays } from 'date-fns';
import { SENSOR_TYPE } from '../../enum.js';
import { createWhatsAppAlertToDB } from '../../interfaces/db/alerts.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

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

const prepareMessage = (observations, headers) => {
    observations.sort((a, b) => {
        const nameA = a.pondName || '';
        const nameB = b.pondName || '';
        return nameA.localeCompare(nameB, 'en', { numeric: true });
    });

    const observationsChunk = splitIntoThree(observations);

    return `<!DOCTYPE html>
    <html lang="en" data-bs-theme="dark">
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1.0">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW+ALEwIH" crossorigin="anonymous">
    <style>
    .table-danger {
        background-color: #cc0000 !important; 
    }
    td {
        font-size: 10px; /* Smaller font to fit 3 cols */
        padding: 4px !important;
    }
    </style>
    <body class="class=\"bg-dark \"">
    <div class="class=\"table-responsive overflow-auto\"">
    <table>
    <tr>
    ${observationsChunk.map(chunk =>
        `<td>
        <table class="table table-dark table-sm table-bordered w-auto">
        <thead>
            <tr>
                <th>Pond</th>
                <th>${headers[0]}</th>
                <th>${headers[1]}</th>
                <th>${headers[2]}</th>
            </tr>
        </thead>
        <tbody class="text-center">
            ${chunk.map(obs => {
            const hasDayData = (we, inlet) => (we != null && we !== '-') || inlet;
            const hasData = hasDayData(obs.todayWE, obs.todayInlet) ||
                hasDayData(obs.prevWE, obs.prevInlet) ||
                hasDayData(obs.prevPrevWE, obs.prevPrevInlet);

            // Helper to get class - red only if no data in ALL 3 days
            const getClass = (we, inlet) => {
                if (!hasData) return 'table-danger'; // Red BG for all if no data at all in 3 days
                if (hasDayData(we, inlet)) return 'text-success'; // Green text if data exists
                return 'text-secondary'; // Grey text if this specific day is missing
            };

            const getVal = (we, inlet) => {
                if (we != null && we !== '-') return we;
                if (inlet) return '&#10003;'; // tick mark for inlet-only
                return '-';
            };

            return `<tr>
                    <td>${obs.pondName}</td>
                    <td class="fw-bold ${getClass(obs.prevPrevWE, obs.prevPrevInlet)}">${getVal(obs.prevPrevWE, obs.prevPrevInlet)}</td>
                    <td class="fw-bold ${getClass(obs.prevWE, obs.prevInlet)}">${getVal(obs.prevWE, obs.prevInlet)}</td>
                    <td class="fw-bold ${getClass(obs.todayWE, obs.todayInlet)}">${getVal(obs.todayWE, obs.todayInlet)}</td>
                </tr>`
        }).join('')}
            ${chunk.length < observationsChunk[0].length ?
            [...Array(observationsChunk[0].length - chunk.length).keys()]
                .map(() => `<tr><td colspan="4">&nbsp;</td></tr>`).join('')
            : ''
        }
        </tbody>
        </table>
        </td>`
    ).join('')}
    </tr>
    </table>
    </div>
    </body>
    </html>`;
};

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

export const pondWaterExchange3DayReport = async ({
    timezone = process.env.TZ || "Asia/Kolkata",
    date = subDays(new Date(), 1),
    farmId,
    isCron = true
} = {}) => {
    try {
        const formattedDate = formatInTimeZone(date, timezone, "yyyy-MM-dd");

        // Prepare headers dates
        const dateObj = new Date(date); // Ensure date object
        const d1 = subDays(dateObj, 1);
        const d2 = subDays(dateObj, 2);

        const h1 = formatInTimeZone(d2, timezone, "dd-MM");
        const h2 = formatInTimeZone(d1, timezone, "dd-MM");
        const h3 = formatInTimeZone(dateObj, timezone, "dd-MM");
        const headers = [h1, h2, h3];

        // Get active ponds
        const pondDetails = await getActiveCropPondDetailsFromDB(timezone, farmId);

        if (pondDetails.length === 0) {
            logger.info('No active ponds found');
            return { success: false, message: 'No active ponds found' };
        }

        const filteredPondDetails = pondDetails.filter(p => {
            const doc = p.get(0).doc;
            return doc === null || doc === undefined || doc >= 30;
        });

        if (filteredPondDetails.length === 0) {
            logger.info('No ponds with DOC >= 30 found');
            return { success: false, message: 'No ponds with DOC >= 30 found' };
        }

        const farmIdsToProcess = farmId
            ? [farmId]
            : [...new Set(filteredPondDetails.map(p => p.get(0).farmId))];

        const results = [];

        for (const currentFarmId of farmIdsToProcess) {
            const currentFarmPondDetails = filteredPondDetails.filter(p => p.get(0).farmId === currentFarmId);
            const currentFarmName = currentFarmPondDetails[0]?.get(0).farmName || 'Unknown Farm';

            logger.info(`Processing 3-day WE report for farm: ${currentFarmName}`);

            // Fetch data: Outlet/Inlet from waterexchange_sessions, fallback from pond_observations
            const dbData = await get3DayWaterLevelDropPivotFromDB(currentFarmId, formattedDate);
            const fallbackData = await get3DayWaterExchangeFromDB(timezone, currentFarmId, formattedDate);

            // Merge with active ponds to ensure all are listed
            const normalizeWE = (val) => (val === 0 ? '-' : val);
            const farmObservations = currentFarmPondDetails.map(p => {
                const pondId = p.get(0).pondId;
                const pondName = p.get(0).pondName;
                const obs = dbData.find(d => d.pondId === pondId);
                const fallback = fallbackData.find(d => d.pondId === pondId);

                // For each day: use outlet value > inlet tick > pond_observations fallback
                const resolveDay = (outletVal, inletFlag, fallbackVal) => {
                    if (outletVal != null && outletVal !== 0) return { we: outletVal, inlet: false };
                    if (inletFlag) return { we: null, inlet: true };
                    if (fallbackVal != null && fallbackVal !== 0) return { we: fallbackVal, inlet: false };
                    return { we: null, inlet: false };
                };

                const today = resolveDay(obs?.todayWE, obs?.todayInlet, fallback?.todayWE);
                const prev = resolveDay(obs?.prevWE, obs?.prevInlet, fallback?.prevWE);
                const prevPrev = resolveDay(obs?.prevPrevWE, obs?.prevPrevInlet, fallback?.prevPrevWE);

                return {
                    pondId,
                    pondName,
                    todayWE: normalizeWE(today.we),
                    prevWE: normalizeWE(prev.we),
                    prevPrevWE: normalizeWE(prevPrev.we),
                    todayInlet: today.inlet,
                    prevInlet: prev.inlet,
                    prevPrevInlet: prevPrev.inlet
                };
            });

            // Count logic
            // waterFlowAllDays: Has data on ALL 3 days (consistent water flow)
            // completedPonds: Has at least one entry in the 3 days (done in last 3 days)
            // Not Updated: No entries in the 3 days

            const totalPonds = farmObservations.length;
            const hasDayData = (we, inlet) => (we != null && we !== '-') || inlet;
            const waterFlowAllDays = farmObservations.filter(o =>
                hasDayData(o.todayWE, o.todayInlet) &&
                hasDayData(o.prevWE, o.prevInlet) &&
                hasDayData(o.prevPrevWE, o.prevPrevInlet)
            ).length;
            const completedPonds = farmObservations.filter(o =>
                hasDayData(o.todayWE, o.todayInlet) ||
                hasDayData(o.prevWE, o.prevInlet) ||
                hasDayData(o.prevPrevWE, o.prevPrevInlet)
            ).length;
            const notUpdatedPonds = totalPonds - completedPonds;

            // Generate HTML
            const html = prepareMessage(farmObservations, headers);
            const todaysDateStr = formatInTimeZone(date, timezone, "dd-MM-yyyy");
            const imageUrl = await generateImage(html, `pond-we-3day/${currentFarmId}-${todaysDateStr}`);

            // Message
            const message = `
🌊 *3-Day Water Exchange Report - ${todaysDateStr}*
(Cols: ${headers[0]} | ${headers[1]} | ${headers[2]})

📊 *Summary*
🔵 Total Ponds: ${totalPonds}
💧 Water flow through last 1 day: ${waterFlowAllDays}
🟢 Water exchange completed in last 3 days: ${completedPonds}
`;
// 🔴 Water Exchange Data Not Updated: ${notUpdatedPonds}
 
// *Legend:*
// 🔢 Data captured from Outlet
// ✅ Data captured from Inlet

            // Send Alert
            // Using same phone number env var as standard report for now, unless specified
            const whatsappAlertPhoneNumber = process.env.POND_OBSERVATIONS_ALERT_PHONE_NUMBER || process.env.DO_ALERT_PHONE_NUMBER;

            if (whatsappAlertPhoneNumber && imageUrl) {
                await createWhatsAppAlertToDB(
                    currentFarmId,
                    'PondWE3Day', // New type
                    'DAILY',
                    imageUrl,
                    message,
                    whatsappAlertPhoneNumber
                );

                // Periskope
                if (process.env.POND_OBSERVATIONS_ALERT_PHONE_NUMBER) {
                    try {
                        // Short summary for API
                        const apiMessage = `Total Ponds: ${totalPonds}\n💧 Water flow through last 1 day: ${waterFlowAllDays}\n🟢 WaterExchange in last 3 days: ${completedPonds}\n`.trim(); //🔴 WaterExchange not done in last 3 days: ${notUpdatedPonds}\n🔢 Data captured from Outlet\n✅ Data captured from Inlet

                        const chatIds = process.env.POND_OBSERVATIONS_ALERT_PHONE_NUMBER
                            .split(',')
                            .map(x => x.trim())
                            .filter(Boolean);

                        // Queued rather than sent here: the consumer spaces sends
                        // out per WhatsApp number instead of firing all chats at
                        // once. One enqueue per chat for the farm-name footer.
                        for (const chatId of chatIds) {
                            const finalMessage = chatId === '120363425736786351@g.us'
                                ? `${apiMessage}\n───────────\n${currentFarmName}`
                                : apiMessage;

                            const { queued, reason } = await enqueueWhatsAppMessage({
                                provider: 'periskope',
                                chatId,
                                message: finalMessage,
                                media: { type: "image", url: "", filedata: imageUrl || "" },
                                phone: process.env.PERISKCOPE_NUMBER,
                                apiKey: process.env.PERISKCOPE_API_KEY,
                                source: 'pond-water-exchange'
                            });
                            if (!queued) {
                                logger.error(`Periskope pond-water-exchange not queued for ${chatId}: ${reason}`);
                            }
                        }
                    } catch (e) {
                        // Silent
                    }
                }

                results.push({ success: true, farmId: currentFarmId, message: 'Sent 3-day report' });
            } else {
                results.push({ success: false, farmId: currentFarmId, message: 'Config missing' });
            }
        }
        return results.length === 1 ? results[0] : results;

    } catch (error) {
        logger.error(error.message);
        return { success: false, message: error.message };
    }
};

// Test
// pondWaterExchange3DayReport({ timezone: 'Asia/Riyadh' });