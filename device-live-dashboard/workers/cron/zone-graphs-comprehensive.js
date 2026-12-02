import { Chart, registerables } from "chart.js";
Chart.register(...registerables);
import { DateTime } from "luxon";
import { ChartJSNodeCanvas } from "chartjs-node-canvas";
import 'dotenv/config';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { getTotalFeedDispensedByModeFromDB } from '../../interfaces/db/feeder-sensor.js';
import { getMonitoringAlertsFromDB } from '../../interfaces/db/alerts.js';
import { logger } from '../../interfaces/logger.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';
import { getFarmsByTimezone } from '../../interfaces/db/device.js';
import sharp from 'sharp';


function generateRandomDarkColor() {
    const baseColors = [
        { r: 244, g: 67, b: 54 },
        { r: 33, g: 150, b: 243 },
        { r: 76, g: 175, b: 80 },
        { r: 255, g: 152, b: 0 },
        { r: 205, g: 220, b: 57 },
        { r: 233, g: 30, b: 99 },
        { r: 255, g: 235, b: 59 },
        { r: 63, g: 81, b: 181 },
        { r: 3, g: 169, b: 244 },
        { r: 139, g: 195, b: 74 },
        { r: 255, g: 193, b: 7 },
        { r: 255, g: 87, b: 34 },
        { r: 0, g: 188, b: 212 },
        { r: 103, g: 58, b: 183 }
    ];

    const baseColor = baseColors[Math.floor(Math.random() * baseColors.length)];

    const clamp = (val, min, max) => Math.min(Math.max(val, min), max);
    const red = clamp(baseColor.r + Math.floor(Math.random() * 50) - 25, 0, 255);
    const green = clamp(baseColor.g + Math.floor(Math.random() * 50) - 25, 0, 255);
    const blue = clamp(baseColor.b + Math.floor(Math.random() * 50) - 25, 0, 255);

    return `rgb(${red}, ${green}, ${blue})`;
}

function getZoneColors(count) {
    const colors = [];
    for (let i = 0; i < count; i++) {
        colors.push(generateRandomDarkColor());
    }
    return colors;
}

function getOrdinalSuffix(day) {
    if (day > 3 && day < 21) return 'th';
    switch (day % 10) {
        case 1: return 'st';
        case 2: return 'nd';
        case 3: return 'rd';
        default: return 'th';
    }
}

const RESET_HOUR = 5;
const RESET_MINUTE = 30;

// New configuration: JSON mapping of farm IDs to WhatsApp numbers
// Format: {"farmId1": ["number1@c.us", "number2@c.us"], "farmId2": ["number3@c.us"]}
let FARM_WHATSAPP_CONFIG = {};
try {
    if (process.env.ZONE_GRAPH_FARM_WHATSAPP_CONFIG) {
        FARM_WHATSAPP_CONFIG = JSON.parse(process.env.ZONE_GRAPH_FARM_WHATSAPP_CONFIG);
    }
} catch (error) {
    // Silent failure for config parse
}

const ELK_HOST = process.env.ELK_HOST;
const ELK_USER = process.env.ELK_USER;
const ELK_PASS = process.env.ELK_PASS;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(ELK_USER + ":" + ELK_PASS).toString('base64');

async function getPondsWithZoneFeeders(farmId) {
    const session = driver.session();
    try {

        // First check if the Farm node exists at all
        const farmCheck = await session.run(`
            MATCH (f:Farm {id: $farmId})
            RETURN f.id as farmId, f.name as farmName
        `, { farmId });

        if (farmCheck.records.length > 0) {
            // Farm found
        }

        // Check what relationships the farm has
        const relationshipsCheck = await session.run(`
            MATCH (f:Farm {id: $farmId})-[r]->()
            RETURN type(r) as relType, count(*) as count
        `, { farmId });

        relationshipsCheck.records.forEach(r => {
            // Check relationships
        });

        // Check if ponds are connected directly or through any path
        const alternativePondsCheck = await session.run(`
            MATCH (f:Farm {id: $farmId})-[*1..3]->(p:Pond)
            RETURN count(DISTINCT p) as pondCount, 
                   collect(DISTINCT labels(p)) as pondLabels
        `, { farmId });


        // First, let's check if we can find ponds at all
        const pondsCheck = await session.run(`
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            RETURN count(p) as pondCount
        `, { farmId });


        // Check ponds with zones
        const zonesCheck = await session.run(`
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            RETURN count(DISTINCT p) as pondsWithZones, count(z) as totalZones
        `, { farmId });


        const result = await session.run(`
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(cs:Crops)
            WHERE c.status = 'ACTIVE'
            OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
            OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
            WITH p, c, s, n ORDER BY n.createdDateTime DESC
            WITH p, c, s, head(collect(n)) as latestNetting
            MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(feeder:FeederLocation)
            WITH p, c, s, latestNetting, z, collect(DISTINCT feeder.id) as feederIds
            WITH p, c, s, latestNetting, collect({
                zoneId: z.id,
                zoneName: z.name,
                feederIds: feederIds
            }) as zones
            WITH p, c, s, latestNetting, zones,
                 reduce(allFeeders = [], zone IN zones |
                    allFeeders + [f IN zone.feederIds WHERE f IS NOT NULL | {
                        feederId: f,
                        zoneId: zone.zoneId,
                        zoneName: zone.zoneName
                    }]
                 ) as feeders
            RETURN p.id as pondId,
                   p.name as pondName,
                   feeders,
                   size(feeders) as feederCount,
                   CASE
                       WHEN s.stockingDate IS NOT NULL THEN
                           duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
                       ELSE latestNetting.doc
                   END AS doc,
                   coalesce(latestNetting.abw, s.averageAbw) AS abw
            ORDER BY p.name
        `, { farmId });



        result.records.forEach((r, idx) => {
            // Process ponds
        });

        // Filter ponds with feeders
        const pondsWithFeeders = result.records
            .filter(r => r.get('feederCount') > 0)
            .map(r => ({
                pondId: r.get('pondId'),
                pondName: r.get('pondName'),
                feeders: r.get('feeders'),
                doc: r.get('doc') != null ? (typeof r.get('doc') === 'object' && r.get('doc').low !== undefined ? r.get('doc').low : Number(r.get('doc'))) : null,
                abw: r.get('abw') != null ? Number(r.get('abw')) : null
            }));



        return pondsWithFeeders;
    } finally {
        await session.close();
    }
}

async function fetchFeederDataFromELK(feederLocationIds, startDate, endDate) {
    const body = {
        size: 0,
        query: {
            bool: {
                must: [
                    { terms: { feederLocationId: feederLocationIds } },
                    { range: { "@timestamp": { gte: startDate, lte: endDate } } }
                ]
            }
        },
        aggs: {
            feeders: {
                terms: { field: "feederLocationId", size: 10000 },
                aggs: {
                    time_buckets: {
                        date_histogram: {
                            field: "@timestamp",
                            fixed_interval: "15m"
                        },
                        aggs: {
                            max_dispensed: { max: { field: "todayDispensedFeed" } },
                            sum_spin_feed: { sum: { field: "dispensedSpinFeed" } },
                            last_dispensed: {
                                top_hits: {
                                    sort: [{ epoch: { order: "desc" } }],
                                    size: 1,
                                    _source: ["todayDispensedFeed", "dispensedSpinFeed", "epoch"]
                                }
                            }
                        }
                    }
                }
            }
        }
    };

    const res = await fetch(`${ELK_HOST}/iot-feeder/_search`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": ELK_BASIC_AUTH
        },
        body: JSON.stringify(body)
    });

    const result = await res.json();
    return result.aggregations || {};
}

function groupDataByZone(elkData, feederZoneMap) {
    const feeders = elkData.feeders?.buckets || [];
    const zoneDataMap = {};
    const zoneSpinFeedMap = {};

    feeders.forEach(feeder => {
        const feederId = feeder.key;
        const zoneId = feederZoneMap[feederId];

        if (!zoneId) return;

        if (!zoneDataMap[zoneId]) {
            zoneDataMap[zoneId] = {};
            zoneSpinFeedMap[zoneId] = {};
        }

        feeder.time_buckets.buckets.forEach(bucket => {
            const epoch = Math.floor(bucket.key / 1000);
            const hit = bucket.last_dispensed?.hits?.hits?.[0]?._source;
            let value = 0;
            let spinFeed = 0;

            if (hit) {
                value = Number(hit.todayDispensedFeed || 0);
                if (value === 0) value = Number(bucket.max_dispensed?.value || 0);
                spinFeed = Number(hit.dispensedSpinFeed || 0);
            } else {
                value = Number(bucket.max_dispensed?.value || 0);
            }

            if (!zoneSpinFeedMap[zoneId][epoch]) {
                zoneSpinFeedMap[zoneId][epoch] = 0;
            }
            zoneSpinFeedMap[zoneId][epoch] += spinFeed;

            zoneDataMap[zoneId][epoch] = (zoneDataMap[zoneId][epoch] || 0) + value;
        });
    });

    const result = {};
    Object.keys(zoneDataMap).forEach(zoneId => {
        result[zoneId] = Object.entries(zoneDataMap[zoneId])
            .map(([epoch, feed]) => ({
                epoch: Number(epoch),
                feed,
                spinFeed: zoneSpinFeedMap[zoneId][epoch] || 0
            }))
            .sort((a, b) => a.epoch - b.epoch);
    });

    return result;
}

function applyReset(points, timezone) {
    let baseline = null;
    let currentDay = null;

    return points.map(p => {
        const d = DateTime.fromMillis(p.epoch * 1000, { zone: timezone });
        const dayKey = d.toFormat('yyyy-MM-dd');

        if (currentDay !== dayKey) {
            currentDay = dayKey;
            baseline = 0;
        }

        if (baseline === null) baseline = 0;

        return {
            x: new Date(p.epoch * 1000),
            y: Math.max(p.feed - baseline, 0),
            spinFeed: p.spinFeed || 0
        };
    });
}

async function generatePondGraph(pondId, pondName, zoneData, zoneNameMap, timezone, startDate, endDate, outputPath, doc, abw) {
    const zoneIds = Object.keys(zoneData).sort((a, b) => {
        const nameA = zoneNameMap[a] || a;
        const nameB = zoneNameMap[b] || b;
        return nameA.localeCompare(nameB);
    });


    if (zoneIds.length === 0) {
        return null;
    }

    let chartJSNodeCanvas = null;
    try {
        chartJSNodeCanvas = new ChartJSNodeCanvas({
            width: 960,
            height: 540,
            backgroundColour: "#000000"
        });

    const zoneColors = getZoneColors(zoneIds.length);

    const datasets = zoneIds.map((zoneId, i) => {
        const color = zoneColors[i];

        const rgbMatch = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
        let r, g, b;

        if (rgbMatch) {
            r = parseInt(rgbMatch[1]);
            g = parseInt(rgbMatch[2]);
            b = parseInt(rgbMatch[3]);
        } else {
            r = g = b = 255;
        }

        return {
            label: zoneNameMap[zoneId] || `Zone ${zoneId}`,
            data: applyReset(zoneData[zoneId], timezone).map(p => ({
                x: p.x.getTime(),
                y: p.y
            })),
            borderColor: color,
            backgroundColor: `rgba(${r}, ${g}, ${b}, 0.15)`,
            fill: true,
            borderWidth: 2,
            tension: 0.8,
            pointRadius: 0
        };
    });


    const startDateStr = DateTime.fromISO(startDate, { zone: timezone }).toFormat('yyyy-MM-dd');
    const endDateStr = DateTime.fromISO(endDate, { zone: timezone }).toFormat('yyyy-MM-dd');

    const pondFeedData = await getTotalFeedDispensedByModeFromDB('', pondId, startDateStr, endDateStr);

    let dailyActiveFeederCounts = {};
    try {

        const activeCountQuery = `
            WITH date_series AS (
                SELECT generate_series(
                    DATE($1)::timestamp,
                    DATE($2)::timestamp,
                    '1 day'::interval
                )::date AS day
            )
            SELECT 
                ds.day,
                COUNT(DISTINCT dul.device_id) as active_count
            FROM date_series ds
            LEFT JOIN dc.device_uptime_log dul ON (
                dul.pond_id = $3
                AND (
                    (DATE(dul.online_from AT TIME ZONE $4) <= ds.day AND (dul.online_to IS NULL OR DATE(dul.online_to AT TIME ZONE $4) >= ds.day))
                    OR (DATE(dul.online_from AT TIME ZONE $4) = ds.day)
                    OR (DATE(dul.online_to AT TIME ZONE $4) = ds.day)
                )
            )
            GROUP BY ds.day
            ORDER BY ds.day;
        `;

        const result = await pool.query(activeCountQuery, [startDateStr, endDateStr, pondId, timezone]);

        result.rows.forEach(row => {
            // row.day is already a date, format it directly without timezone conversion
            const date = new Date(row.day);
            const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            dailyActiveFeederCounts[dateStr] = parseInt(row.active_count) || 0;
        });

    } catch (error) {
    }

    // Fetch monitoring alerts for the pond (last day only)
    let alertCount = 0;
    try {
        const lastDayStart = DateTime.fromISO(endDate, { zone: timezone }).startOf('day').toISO();
        const lastDayEnd = DateTime.fromISO(endDate, { zone: timezone }).endOf('day').toISO();

        const alerts = await getMonitoringAlertsFromDB(lastDayStart, lastDayEnd, []);

        // Filter alerts for this specific pond and count unresolved ones
        const pondAlerts = alerts.filter(alert =>
            alert.pondId === pondId && !alert.isResolved
        );
        alertCount = pondAlerts.length;
    } catch (error) {
        // Silent error handling - alerts will just not display if fetch fails
    }


    const dailyPondFeed = {};
    pondFeedData.forEach(row => {
        const date = row.date;
        if (!dailyPondFeed[date]) {
            dailyPondFeed[date] = 0;
        }
        dailyPondFeed[date] += parseFloat(row.totalDispensedFeed || 0);
    });

    const barData = Object.entries(dailyPondFeed).map(([date, total]) => ({
        x: DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).endOf('day').toMillis(),
        y: total
    }));

    const config = {
        type: "line",
        data: { datasets: [...datasets] },
        plugins: [{
            id: 'dayStrips',
            beforeDatasetsDraw: (chart) => {
                const { ctx, chartArea, scales } = chart;
                if (!chartArea || !scales.x || !scales.y1) return;

                ctx.save();

                Object.entries(dailyPondFeed).forEach(([date, totalFeed]) => {
                    const dayStart = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).startOf('day').toMillis();
                    const dayEnd = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).endOf('day').toMillis();

                    const xStart = scales.x.getPixelForValue(dayStart);
                    const xEnd = scales.x.getPixelForValue(dayEnd);

                    const yTop = scales.y1.getPixelForValue(totalFeed);
                    const yBottom = scales.y1.getPixelForValue(0);

                    ctx.fillStyle = 'rgba(128, 128, 128, 0.25)';
                    ctx.fillRect(
                        xStart,
                        yTop,
                        xEnd - xStart,
                        yBottom - yTop
                    );
                });

                ctx.restore();
            }
        }, {
            id: 'stripLabels',
            afterDatasetsDraw: (chart) => {
                const { ctx, scales, chartArea } = chart;
                if (!scales.y1 || !chartArea) return;

                ctx.save();

                ctx.fillStyle = "#ffffff";
                ctx.font = "bold 12px Arial";
                ctx.textAlign = "center";

                Object.entries(dailyPondFeed).forEach(([date, totalFeed]) => {
                    if (totalFeed > 0) {
                        const dayStart = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).startOf('day').toMillis();
                        const dayEnd = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).endOf('day').toMillis();

                        const xStart = scales.x.getPixelForValue(dayStart);
                        const xEnd = scales.x.getPixelForValue(dayEnd);
                        const xCenter = (xStart + xEnd) / 2;

                        const yTop = scales.y1.getPixelForValue(totalFeed);

                        ctx.fillText(Math.round(totalFeed).toString(), xCenter, yTop - 10);
                    }
                });

                Object.entries(dailyActiveFeederCounts).forEach(([date, activeCount]) => {
                    if (activeCount === 0) return;

                    const dayStart = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).startOf('day').toMillis();
                    const dayEnd = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: timezone }).endOf('day').toMillis();

                    const xStart = scales.x.getPixelForValue(dayStart);
                    const xEnd = scales.x.getPixelForValue(dayEnd);
                    const xCenter = (xStart + xEnd) / 2;

                    const yBottom = chartArea.bottom - 20;
                    const circleRadius = 12;

                    ctx.beginPath();
                    ctx.arc(xCenter, yBottom, circleRadius, 0, 2 * Math.PI);
                    ctx.strokeStyle = "#00ff00";
                    ctx.lineWidth = 2;
                    ctx.stroke();

                    ctx.fillStyle = "#ffffff";
                    ctx.font = "bold 12px Arial";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(activeCount.toString(), xCenter, yBottom);
                });

                ctx.restore();
            }
        }, {
            id: 'alertBadge',
            afterDatasetsDraw: (chart) => {
                const { ctx, chartArea } = chart;
                if (!chartArea || alertCount === 0) return;

                ctx.save();

                // Position in top right corner
                const x = chartArea.right - 10;
                const y = chartArea.top + 15;

                // Draw alert text (no background, no circle)
                ctx.fillStyle = "#ff0000";  // Red text
                ctx.font = "bold 14px Arial";
                ctx.textAlign = "right";
                ctx.textBaseline = "top";
                ctx.fillText(`Alerts: ${alertCount}`, x, y);

                ctx.restore();
            }
        }],
        options: {
            responsive: false,
            scales: {
                x: {
                    type: "linear",
                    min: DateTime.fromISO(startDate).toMillis(),
                    max: DateTime.fromISO(endDate).toMillis(),
                    ticks: {
                        color: "#ffffff",
                        callback: function (value) {
                            try {
                                const tz = timezone || 'UTC';
                                const dt = DateTime.fromMillis(value, { zone: tz });

                                if (!dt.isValid) {
                                    const dtUTC = DateTime.fromMillis(value, { zone: 'UTC' });
                                    if (dtUTC.isValid) {
                                        return dtUTC.toFormat('MMM dd, HH:mm');
                                    }
                                    return '';
                                }

                                return dt.toFormat('MMM dd, HH:mm');
                            } catch (e) {
                                return '';
                            }
                        },
                        maxTicksLimit: 8
                    },
                    grid: { display: false }
                },
                y: {
                    beginAtZero: true,
                    stacked: false,
                    ticks: { color: "#ffffff" },
                    grid: { display: false },
                    title: {
                        display: true,
                        text: "Cumulative Feed (kg)",
                        color: "#ffffff"
                    },
                    position: 'left'
                },
                y1: {
                    beginAtZero: true,
                    stacked: false,
                    suggestedMax: Math.max(...Object.values(dailyPondFeed)) * 1.2,
                    ticks: { color: "#ffffff" },
                    grid: { display: false },
                    title: {
                        display: true,
                        text: "Total Dispensed Feed (kg)",
                        color: "#ffffff"
                    },
                    position: 'right'
                }
            },
            plugins: {
                title: {
                    display: true,
                    text: `Pond: ${pondName}${doc != null || abw != null ? '  |  ' + (doc != null ? `DOC: ${doc}` : '') + (doc != null && abw != null ? '  |  ' : '') + (abw != null ? `ABW: ${abw}g` : '') : ''}`,
                    color: "#ffffff",
                    font: { size: 20, weight: "bold" },
                    padding: 20
                },
                legend: {
                    position: "bottom",
                    labels: {
                        color: "#ffffff",
                        font: { size: 12 },
                        usePointStyle: false,
                        boxWidth: 0,
                        boxHeight: 0,
                        generateLabels: function (chart) {
                            const datasets = chart.data.datasets;
                            return datasets
                                .filter(ds => ds.type !== 'bar')
                                .map((dataset) => {
                                    const index = chart.data.datasets.indexOf(dataset);
                                    return {
                                        text: dataset.label,
                                        fillStyle: 'transparent',
                                        strokeStyle: 'transparent',
                                        lineWidth: 0,
                                        hidden: !chart.isDatasetVisible(index),
                                        index: index,
                                        fontColor: dataset.borderColor || dataset.backgroundColor
                                    };
                                });
                        }
                    }
                }
            }
        }
    };

        const buffer = await chartJSNodeCanvas.renderToBuffer(config);
        return buffer;
    } catch (error) {
        console.error('Error generating pond graph:', error);
        return null;
    } finally {
        if (chartJSNodeCanvas) {
            chartJSNodeCanvas = null;
        }
    }
}

async function combineImagesVertically(imageBuffers, farmName, dateRange) {
    if (imageBuffers.length === 0) {
        return null;
    }

    try {
        const titleHeight = 120;
        const imageWidth = 960;

        const titleSvg = `
            <svg width="${imageWidth}" height="${titleHeight}">
                <rect width="${imageWidth}" height="${titleHeight}" fill="#000000"/>
                <text x="${imageWidth / 2}" y="40" font-family="Arial" font-size="32" font-weight="bold" fill="#ffffff" text-anchor="middle">
                    Zone graphs (${dateRange})
                </text>
                <text x="${imageWidth / 2}" y="80" font-family="Arial" font-size="20" fill="#cccccc" text-anchor="middle">
                    Farm: ${farmName}
                </text>
            </svg>
        `;

        const titleBuffer = Buffer.from(titleSvg);
        const titleImage = await sharp(titleBuffer).png().toBuffer();

        const images = [];
        for (const imgBuffer of imageBuffers) {
            const metadata = await sharp(imgBuffer).metadata();
            images.push({ buffer: imgBuffer, height: metadata.height, width: metadata.width });
        }

        const totalHeight = titleHeight + images.reduce((sum, img) => sum + img.height, 0);

        const compositeArray = [
            { input: titleImage, top: 0, left: 0 }
        ];

        let currentY = titleHeight;
        for (const img of images) {
            compositeArray.push({
                input: img.buffer,
                top: currentY,
                left: 0
            });
            currentY += img.height;
        }

        const combinedBuffer = await sharp({
            create: {
                width: imageWidth,
                height: totalHeight,
                channels: 4,
                background: { r: 0, g: 0, b: 0, alpha: 1 }
            }
        })
            .composite(compositeArray)
            .png()
            .toBuffer();

        return combinedBuffer;
    } catch (error) {
        return null;
    }
}

async function generateZoneGraphsForTimezone(options = {}) {
    const {
        timezone = "America/Guayaquil",
        startDate,
        endDate
    } = options;

    const now = DateTime.now().setZone(timezone);
    const yesterday = now.minus({ days: 1 });
    const sevenDaysAgo = yesterday.minus({ days: 6 });

    const finalStartDate = startDate || sevenDaysAgo.startOf('day').toISO();
    const finalEndDate = endDate || yesterday.endOf('day').toISO();



    const farms = await getFarmsByTimezone(timezone);

    for (const farm of farms) {

        const ponds = await getPondsWithZoneFeeders(farm.farmId);

        const imageBuffers = [];
        const pondNames = [];

        for (const pond of ponds) {

            const feederIds = pond.feeders.map(f => f.feederId);

            const feederZoneMap = {};
            const zoneNameMap = {};
            const zoneFeederCount = {};
            pond.feeders.forEach(f => {
                feederZoneMap[f.feederId] = f.zoneId;
                zoneNameMap[f.zoneId] = f.zoneName || f.zoneId;
                zoneFeederCount[f.zoneId] = (zoneFeederCount[f.zoneId] || 0) + 1;
            });

            const zoneInfoMap = {};
            Object.keys(zoneNameMap).forEach(zoneId => {
                zoneInfoMap[zoneId] = `${zoneNameMap[zoneId]} (${zoneFeederCount[zoneId]})`;
            });


            const elkData = await fetchFeederDataFromELK(feederIds, finalStartDate, finalEndDate);

            let zoneData = groupDataByZone(elkData, feederZoneMap);

            const imageBuffer = await generatePondGraph(pond.pondId, pond.pondName, zoneData, zoneInfoMap, timezone, finalStartDate, finalEndDate, null, pond.doc, pond.abw);

            if (imageBuffer) {
                imageBuffers.push(imageBuffer);
                pondNames.push(pond.pondName);
            }
            
            zoneData = null;
        }

        if (imageBuffers.length > 0) {
            const startDay = DateTime.fromISO(finalStartDate, { setZone: true }).day;
            const endDay = DateTime.fromISO(finalEndDate, { setZone: true }).day;
            const startMonth = DateTime.fromISO(finalStartDate, { setZone: true }).toFormat('MMM');
            const endMonth = DateTime.fromISO(finalEndDate, { setZone: true }).toFormat('MMM');
            const dateRangeStr = `${startDay}${getOrdinalSuffix(startDay)} ${startMonth} - ${endDay}${getOrdinalSuffix(endDay)} ${endMonth}`;
            const combinedBuffer = await combineImagesVertically(imageBuffers, farm.farmName, dateRangeStr);

            // Get farm-specific WhatsApp numbers
            const farmChatIds = FARM_WHATSAPP_CONFIG[farm.farmId] || [];

            if (combinedBuffer && farmChatIds.length > 0) {
                try {
                    const compressedBuffer = await sharp(combinedBuffer)
                        .png({ compressionLevel: 9, quality: 80 })
                        .toBuffer();
                    const base64Image = compressedBuffer.toString('base64');

                    const pondNamesStr = pondNames.join(', ');
                    const message = `Zone graphs - ${pondNamesStr} (${dateRangeStr})`;

                    // Queued rather than sent here: the consumer spaces sends out
                    // per WhatsApp number instead of firing all chats at once.
                    // One enqueue per chat because this group gets a farm-name footer.
                    for (const chatId of farmChatIds) {
                        const finalMessage = chatId === '120363425736786351@g.us'
                            ? `${message}\n───────────\n${farm.farmName}`
                            : message;

                        const { queued, reason } = await enqueueWhatsAppMessage({
                            provider: 'periskope',
                            chatId,
                            message: finalMessage,
                            media: {
                                type: "image",
                                url: "",
                                filedata: base64Image,
                                filename: `zone_report_${farm.farmId}_${DateTime.now().toFormat('dd-MM-yyyy')}.png`
                            },
                            phone: process.env.PERISKCOPE_NUMBER,
                            apiKey: process.env.PERISKCOPE_API_KEY,
                            source: 'zone-graphs'
                        });
                        if (!queued) {
                            logger.error(`Periskope zone-graphs not queued for ${chatId} (${farm.farmName}): ${reason}`);
                        }
                    }

                } catch (error) {
                    // Silent
                }
            } else {
                // Silent
            }            
            imageBuffers.length = 0;
            pondNames.length = 0;
        }
    }

}

// (async () => {
//     try {
//         await generateZoneGraphsForTimezone({
//             timezone: "Indian/Antananarivo"
//         });
//         console.log('Script execution completed successfully');
//         process.exit(0);
//     } catch (error) {
//         console.error('Script execution failed:', error);
//         process.exit(1);
//     }
// })();

export { generateZoneGraphsForTimezone };
