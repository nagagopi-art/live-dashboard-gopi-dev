import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { logger } from "../../interfaces/logger.js";
import { getActiveCropPondDetailsFromDB } from "../../interfaces/db/do.js";
import { getCheckTrayFeedObservationsFromDB } from "../../interfaces/db/feeder-checktray-mode.js";
import { formatInTimeZone } from 'date-fns-tz';
import { SENSOR_TYPE } from '../../enum.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';
import { createWhatsAppAlertToDB } from '../../interfaces/db/alerts.js';

const getBase64Image = (filename) => {
    try {
        const filePath = path.join(process.cwd(), 'static', 'images', filename);
        if (fs.existsSync(filePath)) {
            const fileBuffer = fs.readFileSync(filePath);
            const ext = path.extname(filename).toLowerCase();
            const mimeType = ext === '.svg' ? 'image/svg+xml' : 'image/png';
            return `data:${mimeType};base64,${fileBuffer.toString('base64')}`;
        }
        return null;
    } catch (e) {
        return null;
    }
};

const lowFeedImg = getBase64Image('Low Feed.png');
const mediumFeedImg = getBase64Image('Medium Feed.png');
const highFeedImg = getBase64Image('High Feed.png');
const emptyFeedImg = getBase64Image('Empty Feed.svg');

// Base64 SVGs for robust rendering
const TICK_ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMTk4NzU0IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBvbHlsaW5lIHBvaW50cz0iMjAgNiA5IDE3IDQgMTIiPjwvcG9seWxpbmU+PC9zdmc+';
const UP_ARROW_ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMTk4NzU0IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGxpbmUgeDE9IjEyIiB5MT0iMTkiIHgyPSIxMiIgeTI9IjUiPjwvbGluZT48cG9seWxpbmUgcG9pbnRzPSI1IDEyIDEyIDUgMTkgMTIiPjwvcG9seWxpbmU+PC9zdmc+';
const DOWN_ARROW_ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZGMzNTQ1IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGxpbmUgeDE9IjEyIiB5MT0iNSIgeDI9IjEyIiB5Mj0iMTkiPjwvbGluZT48cG9seWxpbmUgcG9pbnRzPSIxOSAxMiAxMiAxOSA1IDEyIj48L3BvbHlsaW5lPjwvc3ZnPg==';

function splitIntoThree(arr) {
    if (arr.length <= 15) {
        return [arr];
    }

    let chunkSize = 3;
    if (arr.length <= 30) {
        chunkSize = 2;
    }

    const totalLength = arr.length;
    const baseSize = Math.floor(totalLength / chunkSize);
    const remainder = totalLength % chunkSize;

    const result = [];
    let startIndex = 0;

    // Distribute remainder evenly: first 'remainder' chunks get +1 item
    for (let i = 0; i < chunkSize; i++) {
        const currentChunkSize = baseSize + (i < remainder ? 1 : 0);
        result.push(arr.slice(startIndex, startIndex + currentChunkSize));
        startIndex += currentChunkSize;
    }

    return result;
}

const prepareMessage = (observations) => {
    observations.sort((a, b) => {
        // Handle pond observations which might be missing pondName
        const nameA = a.pondName || '';
        const nameB = b.pondName || '';
        return nameA.localeCompare(nameB, 'en', { numeric: true });
    });

    const observationsChunk = splitIntoThree(observations);

    // Circle builders
    const buildEmptyCircle = () => `<div class="c-e"></div>`; // Empty white circle
    const buildHalfCircle = () => `<div class="c-h"></div>`; // Half-filled circle
    const buildFullCircle = () => `<div class="c-f"></div>`; // Full brown circle

    // Function to build feedback circles based on leftover feed value
    const buildFeedbackCircles = (leftOverFeed, isAI = false) => {
        if (!leftOverFeed) return `<div class="flex-c">-</div>`;

        const value = String(leftOverFeed).toLowerCase().trim();

        // For AI observations with comma-separated values - combine full patterns
        if (isAI && value.includes(',')) {
            const parts = value.split(',').map(p => p.trim());
            let allIcons = [];

            parts.forEach(part => {
                const v = part.toLowerCase();
                let icon = '';

                // Empty = show empty feed icon
                if (v.includes('empty') || v === '0' || v === 'none') {
                    if (emptyFeedImg) icon = `<div class="icon-feed-empty"></div>`;
                    else icon = `<div class="c-e"></div>`; // Fallback to white circle
                }
                // Low
                else if (v.includes('low') || v.includes('little') || v.includes('verylittle')) {
                    if (lowFeedImg) icon = `<div class="icon-feed-low"></div>`;
                    else icon = `<div class="c-ai c-ai-l">!</div>`; // Fallback
                }
                // Medium
                else if (v.includes('medium') || v.includes('moderate') || v.includes('half')) {
                    if (mediumFeedImg) icon = `<div class="icon-feed-medium"></div>`;
                    else icon = `<div class="c-ai c-ai-m">!!</div>`; // Fallback
                }
                // High
                else if (v.includes('high') || v.includes('lot') || v.includes('much') ||
                    v.includes('full') || v.includes('complete') || v.includes('excess')) {
                    if (highFeedImg) icon = `<div class="icon-feed-high"></div>`;
                    else icon = `<div class="c-ai c-ai-h">!!!</div>`; // Fallback
                }

                if (icon) {
                    allIcons.push(icon);
                }
            });

            // Join with separator
            const separator = '<span style="margin: 0 2px; color: #666;">|</span>';
            return `<div class="flex-c">${allIcons.join(separator)}</div>`;
        }

        // For AI observations with single values
        if (isAI && !value.includes(',')) {
            // For AI observations, "empty" shows empty feed icon
            if (value.includes('empty') || value === '0' || value === 'none') {
                const content = emptyFeedImg
                    ? `<div class="icon-feed-empty"></div>`
                    : `<div class="c-e"></div>`; // Fallback to white circle
                return `<div class="flex-c">${content}</div>`;
            }

            // Low
            if (value.includes('low') || value.includes('little') || value.includes('verylittle')) {
                const content = lowFeedImg
                    ? `<div class="icon-feed-low"></div>`
                    : `<div class="c-ai c-ai-l">!</div>`;
                return `<div class="flex-c">${content}</div>`;
            }

            // Medium
            if (value.includes('medium') || value.includes('moderate') || value.includes('half')) {
                const content = mediumFeedImg
                    ? `<div class="icon-feed-medium"></div>`
                    : `<div class="c-ai c-ai-m">!!</div>`;
                return `<div class="flex-c">${content}</div>`;
            }

            // High
            if (value.includes('high') || value.includes('lot') || value.includes('much') ||
                value.includes('full') || value.includes('complete') || value.includes('excess')) {
                const content = highFeedImg
                    ? `<div class="icon-feed-high"></div>`
                    : `<div class="c-ai c-ai-h">!!!</div>`;
                return `<div class="flex-c">${content}</div>`;
            }

            // Default to medium if unknown
            const content = mediumFeedImg
                ? `<div class="icon-feed-medium"></div>`
                : `<div class="c-ai c-ai-m">!!</div>`;
            return `<div class="flex-c">${content}</div>`;
        }

        // For comma-separated values (normal feedback, not AI)
        if (value.includes(',')) {
            const parts = value.split(',').map(p => p.trim());

            // Map each part to its circle type
            const getSingleCircle = (val) => {
                const v = val.toLowerCase();

                // Empty = white circle
                if (v.includes('empty') || v === '0' || v === 'none') {
                    return buildEmptyCircle();
                }

                // Low/Little = full brown circle (for AI compatibility)
                if (v.includes('low') || v.includes('little') || v.includes('verylittle')) {
                    return buildFullCircle();
                }

                // Half/Medium = half-filled circle
                if (v.includes('half') || v.includes('medium') || v.includes('moderate')) {
                    return buildHalfCircle();
                }

                // High/Full/Lot = full brown circle
                if (v.includes('high') || v.includes('full') || v.includes('lot') ||
                    v.includes('much') || v.includes('complete') || v.includes('excess')) {
                    return buildFullCircle();
                }

                // Default to half
                return buildHalfCircle();
            };

            const circlesHtml = parts.map(p => getSingleCircle(p)).join('');
            return `<div class="flex-c">${circlesHtml}</div>`;
        }

        // For single non-AI values (normal feedback without commas)
        // Default to 2 circles for backward compatibility
        return `<div class="flex-c">${buildFullCircle()}${buildFullCircle()}</div>`;
    };

    return `<!DOCTYPE html>
    <html lang="en" data-bs-theme="dark">
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1.0">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW+ALEwIH" crossorigin="anonymous">
    <style>
    .table-success {
        background-color: #198754 !important; 
    }
    .table-danger {
        background-color: #cc0000 !important; 
    }
    .table-warning {
        background-color: #FF8738 !important;
    }
    .table-purple {
        background-color: #D49BAE !important;
        color: #000000 !important;
    }
    .table-orange {
        background-color: #fbb021 !important;
        color: #000000 !important;
    }
    .table-blue {
        background-color: #ACDCEE !important;
        color: #000000 !important;
    }
    td { font-size: 12px; padding: 6px 4px !important; height: 36px; }
    th { font-size: 12px; padding: 6px 4px !important; }
    .c-e { width:20px;height:20px;border-radius:50%;background:#fff;display:inline-block;margin:0 2px; }
    .c-h { width:20px;height:20px;border-radius:50%;display:inline-block;margin:0 2px;background:linear-gradient(90deg,#CD853F 50%,#fff 50%); }
    .c-f { width:20px;height:20px;border-radius:50%;background:#CD853F;display:inline-block;margin:0 2px; }
    .c-hollow { width:20px;height:20px;border-radius:50%;border:2px solid #CD853F;background:transparent;display:inline-block;margin:0 2px; }
    .s-hollow { width:20px;height:20px;border:2px solid #fff;background:transparent;display:inline-block;margin:0 2px; }
    .flex-c { display:flex;justify-content:center;align-items:center; }

    /* Icon Classes - centralized to save payload size */
    .icon-tick {
        width: 26px; height: 26px;
        background-image: url('${TICK_ICON}');
        background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    .icon-up {
        width: 18px; height: 18px;
        background-image: url('${UP_ARROW_ICON}');
        background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    .icon-down {
        width: 18px; height: 18px;
        background-image: url('${DOWN_ARROW_ICON}');
        background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    /* Feed Icons */
    .icon-feed-low {
         width: 30px; height: 30px; margin: 0 2px;
         background-image: url('${lowFeedImg || ""}');
         background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    .icon-feed-medium {
         width: 30px; height: 30px; margin: 0 2px;
         background-image: url('${mediumFeedImg || ""}');
         background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    .icon-feed-high {
         width: 30px; height: 30px; margin: 0 2px;
         background-image: url('${highFeedImg || ""}');
         background-repeat: no-repeat; background-position: center; background-size: contain;
    }
    .icon-feed-empty {
         width: 30px; height: 30px; margin: 0 2px;
         background-image: url('${emptyFeedImg || ""}');
         background-repeat: no-repeat; background-position: center; background-size: contain;
    }

    /* Fallback AI styles if images missing */
    .c-ai { width:24px;height:24px;border-radius:50%;display:inline-flex;justify-content:center;align-items:center;color:#fff;font-weight:800;font-size:14px;margin:0 2px; }
    .c-ai-l { background:#28a745; }
    .c-ai-m { background:#fd7e14; }
    .c-ai-h { background:#dc3545; }
    </style>
    <body class="bg-dark">
    <div class="table-responsive overflow-auto">
    <table>
    <tr>
    ${observationsChunk.map(chunk =>
        `<td style="vertical-align:top; padding-right: 6px;">
        <table class="table table-dark table-sm table-bordered w-auto">
        <thead>
            <tr class="text-center">
                <th style="width: 50px;">Pond</th>
                <th style="width: 60px;">Uploaded</th>
                <th style="width: 70px;">Feedback</th>
                <th style="width: 90px;">AI<br>Feedback</th>
                <th style="width: 70px;">Feed<br>Adj</th>
            </tr>
        </thead>
        <tbody class="text-center">
            ${chunk.map(obs => {
            let displayVal = 'Done';
            let statusClass = '';

            // Logic:
            // 1. Not Uploaded (Red): isChecktrayReceived is false/null OR No Record -> Red BG with "-"
            // 2. Not Done (Orange): isChecktrayReceived is True BUT isObservationDone is False -> 'Not Done' Text
            // 3. Done (Green): isChecktrayReceived is True AND isObservationDone is True -> Green Tick Icon

            if (!obs.isRecordFound || !obs.isChecktrayReceived) {
                displayVal = '-';
                statusClass = 'table-danger'; // Red background for not uploaded
            }
            else {
                // Both true - use simpler checkmark symbol
                displayVal = `<div class="flex-c"><div class="icon-tick"></div></div>`;
            }

            // Logic for Feed Adjustment column icons
            let changeVal = obs.feedratechanged ?? '-';
            let adjustmentClass = '';
            const changeLower = String(changeVal).toLowerCase();

            // Calculate percentage string
            const percentageStr = obs.feedpercentage !== null && obs.feedpercentage !== undefined
                ? `${obs.feedpercentage > 0 ? '+' : ''}${Math.round(obs.feedpercentage)}%`
                : '';

            if (changeLower.includes('increas')) {
                changeVal = `<div class="flex-c"><span class="me-1 fw-bold" style="font-size: 12px; color: #198754;">${percentageStr}</span><div class="icon-up"></div></div>`;
            } else if (changeLower.includes('decreas')) {
                changeVal = `<div class="flex-c"><span class="me-1 fw-bold" style="font-size: 12px; color: #dc3545;">${percentageStr}</span><div class="icon-down"></div></div>`;
            } else if (changeLower.includes('nochange') || changeLower.includes('no change') || !obs.feedratechanged || obs.feedratechanged.trim() === '') {
                changeVal = '-';
                if (obs.isRecordFound && obs.isChecktrayReceived) {
                    adjustmentClass = 'table-orange'; // Orange background only for uploaded ponds
                }
            }

            // Logic for Feedback (Left Over Feed) - using circles
            let leftOverVal = '';
            let feedbackClass = '';

            // Build circle indicators based on leftover feed value
            // Treat empty, null, or "noChange" as no feedback given
            const feedbackValue = (obs.leftoverfeed || '').trim().toLowerCase();
            if (!obs.leftoverfeed || feedbackValue === '' || feedbackValue === 'nochange' || feedbackValue === 'no change') {
                leftOverVal = '-';
                if (obs.isRecordFound && obs.isChecktrayReceived) {
                    feedbackClass = 'table-blue'; // Blue background only for uploaded ponds
                }
            } else {
                // Feedback given - show circle pattern
                leftOverVal = buildFeedbackCircles(obs.leftoverfeed);
            }

            // Logic for AI Observation
            let aiObservationVal = '';
            let aiObservationClass = '';
            if (!obs.aiObservation || obs.aiObservation.trim() === '') {
                // Show empty feed icon for no data
                const content = emptyFeedImg
                    ? `<div class="icon-feed-empty"></div>`
                    : `<div class="s-hollow"></div>`; // Fallback to hollow square
                aiObservationVal = `<div class="flex-c">${content}</div>`;
                // No background color for AI Feedback
            } else {
                aiObservationVal = buildFeedbackCircles(obs.aiObservation, true); // Pass true for AI observations
            }

            return `<tr>
                    <td>${obs.pondName || obs.pondId}</td>
                    <td class="${statusClass}">${displayVal}</td>
                    <td class="${feedbackClass}">${leftOverVal}</td>
                    <td class="${aiObservationClass}">${aiObservationVal}</td>
                    <td class="${adjustmentClass}">${changeVal}</td>
                </tr>`
        }).join('')}
        </tbody >
        </table >
        </td > `
    ).join('')}
    </tr>
    </table>
    </div>
    </body>
    </html>`;
};

const generateImage = async (html) => {
    try {
        const response = await fetch('https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png', {
            method: 'POST',
            body: JSON.stringify({ html }),
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await response.json();
        return data.dataUrl ? data.dataUrl.split(',')[1] : "";
    } catch (error) {
        logger.error(`Error generating image: ${error.message}`);
        return "";
    }
};

export const checkTrayObservationsWhatsAppAlert = async ({
    timezone = process.env.TZ || "Asia/Kolkata",
    date = new Date(),
    farmId,
    isCron = true
} = {}) => {
    try {
        // Format date for query
        const formattedDate = formatInTimeZone(date, timezone, "yyyy-MM-dd");

        // Get active crop pond details from DB (using existing function for active ponds)
        // Note: Assuming active crop ponds are the baseline for what SHOULD have observations.
        const pondDetails = await getActiveCropPondDetailsFromDB(timezone, farmId);

        if (pondDetails.length === 0) {
            logger.info('No active ponds found');
            return {
                success: false,
                message: 'No active ponds found'
            };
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
            const currentFarmPondNames = currentFarmPondDetails.map(p => p.get(0).pondName).join(', ');
            const currentFarmName = currentFarmPondDetails[0]?.get(0).farmName || 'Unknown Farm';
            const tenantId = 'ax'; // Default tenantId as seen in interfaces/db/feeder-checktray-mode.js usage

            logger.info(`Processing farmId: ${currentFarmId} (Farm: ${currentFarmName})`);

            // Fetch check tray observations from DB
            const observations = await getCheckTrayFeedObservationsFromDB(timezone, tenantId, currentFarmId, formattedDate, formattedDate);

            // Merge active ponds with observations to find missing/not updated ones
            const farmObservations = currentFarmPondDetails.map(p => {
                const pondId = p.get(0).pondId;
                const pondName = p.get(0).pondName;

                // Find observation for this pond with priority-based selection
                // Priority: 1) feedpercentage, 2) leftoverfeed, 3) aiObservation
                const pondObservations = observations.filter(o => (o.pondid || o.pondId) === pondId);

                let obs = null;
                if (pondObservations.length > 0) {
                    // Priority 1: Find feeder with feedpercentage
                    obs = pondObservations.find(o =>
                        (o.feedpercentage || o.feedPercentage) !== null &&
                        (o.feedpercentage || o.feedPercentage) !== undefined
                    );

                    // Priority 2: If no feedpercentage, find feeder with leftoverfeed
                    if (!obs) {
                        obs = pondObservations.find(o =>
                            (o.leftoverfeed || o.leftOverFeed) &&
                            (o.leftoverfeed || o.leftOverFeed).trim() !== '' &&
                            (o.leftoverfeed || o.leftOverFeed).toLowerCase() !== 'nochange'
                        );
                    }

                    // Priority 3: If no leftoverfeed, find feeder with aiObservation
                    if (!obs) {
                        obs = pondObservations.find(o =>
                            (o.aiobservation || o.aiObservation) &&
                            (o.aiobservation || o.aiObservation).trim() !== ''
                        );
                    }

                    // Fallback: If still no match, take the first observation
                    if (!obs) {
                        obs = pondObservations[0];
                    }
                }

                if (!obs) {
                    // No observation record found
                    return {
                        pondId,
                        pondName,
                        isRecordFound: false,
                        isObservationDone: false,
                        isChecktrayReceived: false,
                        feedratechanged: '',
                        leftoverfeed: '',
                        aiObservation: '',
                        feedpercentage: null
                    };
                } else {
                    // Observation record found
                    return {
                        pondId,
                        pondName,
                        ct1Url: obs.ct1url || obs.ct1Url,
                        ct2Url: obs.ct2url || obs.ct2Url,
                        isRecordFound: true,
                        isObservationDone: obs.isobservationdone ?? obs.isObservationDone,
                        isChecktrayReceived: obs.ischecktrayreceived ?? obs.isChecktrayReceived,
                        leftoverfeed: obs.leftoverfeed || obs.leftOverFeed || '',
                        feedratechanged: obs.feedratechanged || obs.feedRateChanged || '',
                        aiObservation: obs.aiobservation || obs.aiObservation || '',
                        feedpercentage: obs.feedpercentage || obs.feedPercentage || null
                    };
                }
            });

            // Prepare data for statistics

            // Done: Received AND Observation Done
            const observationsDone = farmObservations.filter(obs => obs.isRecordFound && obs.isChecktrayReceived && obs.isObservationDone);
            const countDone = observationsDone.length;

            // Not Uploaded: Not Received OR No Record (Red in image)
            const observationsNotUploaded = farmObservations.filter(obs => !obs.isRecordFound || !obs.isChecktrayReceived);
            const countNotUploaded = observationsNotUploaded.length;

            // CT Feedback Not Given: CT uploaded but leftoverfeed is empty or nochange (Blue in image)
            const observationsNotDone = farmObservations.filter(obs => {
                if (!obs.isRecordFound || !obs.isChecktrayReceived) return false;
                const feedbackValue = (obs.leftoverfeed || '').trim().toLowerCase();
                return !feedbackValue || feedbackValue === 'nochange' || feedbackValue === 'no change';
            });
            const countNotDone = observationsNotDone.length;

            // Feed Action Not Updated: CT uploaded but feed rate not changed (Orange in image)
            const countFeedActionNotUpdated = farmObservations.filter(obs => {
                if (!obs.isRecordFound || !obs.isChecktrayReceived) return false;
                const feedAction = (obs.feedratechanged || '').trim().toLowerCase();
                return !feedAction || feedAction === 'nochange' || feedAction === 'no change';
            }).length;

            const totalPonds = farmObservations.length;


            // Generate HTML and image for the farm
            const todaysDate = formatInTimeZone(date, timezone, "dd-MM-yyyy");
            const html = prepareMessage(farmObservations);
            const imageUrl = await generateImage(html);

            // Prepare text message
            const message = `
🌊 *Check Tray Observations Report - ${todaysDate}

📊 *Summary*
Total Ponds: ${totalPonds}P
🔴 CT Not Uploaded: ${countNotUploaded}P
🔵 CT Feedback Not Given: ${countNotDone}P
🟠 Feed Action Not Updated: ${countFeedActionNotUpdated}P

*Note:* Please check the attached image for detailed pond-wise observations.${imageUrl}`;

            // Config for alerts
            // Prioritize CHECKTRAY_OBSERVATIONS_ALERT_PHONE_NUMBER if it exists, else fallbacks
            const whatsappAlertPhoneNumber = process.env.CHECKTRAY_OBSERVATIONS_ALERT_PHONE_NUMBER;

            logger.info(message);

            if (whatsappAlertPhoneNumber && imageUrl) {
                // Save alert to DB
                await createWhatsAppAlertToDB(
                    currentFarmId,
                    'CheckTrayObservation', // Using a string type or define new SENSOR_TYPE if needed
                    'DAILY',
                    imageUrl,
                    message,
                    whatsappAlertPhoneNumber
                );

                // Send via Periskope API
                if (whatsappAlertPhoneNumber) {
                    try {
                        const apiMessage = `
                        🌊 Check Tray Observations Report - ${todaysDate}\n\nTotal Ponds: ${totalPonds}P\n🔴 CT Not Uploaded: ${countNotUploaded}P\n⚪ CT Feedback Not Given: ${countNotDone}P\n🟠 Feed Action Not Updated: ${countFeedActionNotUpdated}P\n
                        `.trim();

                        const chatIds = (whatsappAlertPhoneNumber)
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
                                source: 'check-tray-observations'
                            });
                            if (!queued) {
                                logger.error(`Periskope check-tray-observations not queued for ${chatId} (${currentFarmName}): ${reason}`);
                            }
                        }
                    } catch (err) {
                        // Silent
                    }
                }

                results.push({
                    success: true,
                    farmId: currentFarmId,
                    farmName: currentFarmName,
                    message: 'Check Tray observations report generated and sent successfully'
                });

            } else {
                results.push({
                    success: false,
                    farmId: currentFarmId,
                    farmName: currentFarmName,
                    message: 'Missing configuration or image generation failed'
                });
            }
        }
        return results.length === 1 ? results[0] : results;
    } catch (error) {
        logger.error(`Error in checkTrayObservationsWhatsAppAlert: ${error.message} \nStack: ${error.stack}`);
        return { success: false, message: error.message };
    }
};


// For test
// checkTrayObservationsWhatsAppAlert({
//     timezone: 'Asia/Riyadh',
//     date: new Date('2026-03-30')
// })