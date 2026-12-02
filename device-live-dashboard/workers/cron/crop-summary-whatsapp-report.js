import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { driver } from '../../interfaces/db/neo4j_context.js';
import { formatInTimeZone } from 'date-fns-tz';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

/* =========================================================
   FETCH DATA
========================================================= */
const getCropSummaryByTimezone = async (timezone, farmId) => {
    const session = driver.session();

    try {
        const farmFilter = farmId ? `f.id = "${farmId}" AND ` : '';

        const query = `
        MATCH (f:Farm)-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            <-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        WHERE ${farmFilter} f.timezone = "${timezone}"

        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, sec, p, c, s, n
        ORDER BY n.createdDateTime DESC
        WITH f, sec, p, c, s, head(collect(n)) AS n

        WITH f, sec, p,
            CASE
                WHEN s.stockingDate IS NOT NULL THEN
                    duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
                ELSE null
            END AS doc,
            COALESCE(n.abw, 0) AS abw,
            COALESCE(n.biomass, 0) AS biomass,
            COALESCE(n.weeklyAwg, 0) AS awg

        RETURN {
            farmId: f.id,
            farmName: f.name,
            sectorName: sec.name,
            doc: doc,
            abw: abw,
            biomass: biomass,
            awg: awg
        } ORDER BY sec.name
        `;

        const result = await session.run(query, {});
        return result.records.map(r => r.get(0));

    } catch (error) {
        logger.error(`Error fetching crop summary: ${error.message}`);
        return [];
    } finally {
        await session.close();
    }
};

/* =========================================================
   AGGREGATE
========================================================= */
const aggregateBySector = (data) => {
    const sectorMap = {};

    data.forEach(x => {
        if (!sectorMap[x.sectorName]) {
            sectorMap[x.sectorName] = { sectorName: x.sectorName, ponds: [] };
        }
        sectorMap[x.sectorName].ponds.push(x);
    });

    return Object.values(sectorMap).map(s => {
        const ponds = s.ponds;
        const docArr = ponds.map(p => p.doc).filter(Boolean);
        const abwArr = ponds.map(p => p.abw).filter(Boolean);

        return {
            sectorName: s.sectorName,
            pondCount: ponds.length,
            minDoc: docArr.length ? Math.min(...docArr) : 0,
            maxDoc: docArr.length ? Math.max(...docArr) : 0,
            avgDoc: docArr.length ? Math.round(docArr.reduce((a, b) => a + b, 0) / docArr.length) : 0,
            minAbw: abwArr.length ? Math.min(...abwArr) : 0,
            maxAbw: abwArr.length ? Math.max(...abwArr) : 0,
            avgAbw: abwArr.length ? parseFloat((abwArr.reduce((a, b) => a + b, 0) / abwArr.length).toFixed(1)) : 0,
            totalBiomass: ponds.reduce((a, p) => a + (p.biomass || 0), 0),
            lowAwgCount: ponds.filter(p => p.awg > 0 && p.awg < 1.5).length
        };
    });
};

/* =========================================================
   HTML TEMPLATE
========================================================= */
const prepareMessage = (sectors) => {
    const getAwgBg = (count) => {
        if (count === 0) return '#22c55e';
        return '#f59e0b';
    };

    const sectorColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#ec4899', '#06b6d4', '#f97316', '#60a5fa', '#34d399'];

    const sectorCell = (s) => {
        const biomassStr = s.totalBiomass >= 1000
            ? (s.totalBiomass / 1000).toFixed(2) + ' T'
            : s.totalBiomass.toFixed(0) + ' kg';

        const abwStr = s.minAbw === 0 && s.maxAbw === 0 ? '0g' : `${s.minAbw}-${s.maxAbw}g`;
        const awgBg = getAwgBg(s.lowAwgCount);

        return `
        <table class="sector-strip">
            <tr>
                <td class="sector-name">${s.sectorName}</td>
                <td class="cell small pond-col">${s.pondCount} P</td>
                <td class="cell small yellow">${s.maxDoc} D</td>
                <td class="cell medium abw-col">${abwStr}</td>
                <td class="cell medium biomass-col">${biomassStr}</td>
                <td class="awg" style="background:${awgBg}">
                    ${s.lowAwgCount} P
                </td>
            </tr>
        </table>`;
    };

    const rows = [];
    for (let i = 0; i < sectors.length; i += 2) {
        const left = sectorCell(sectors[i]);
        const right = i + 1 < sectors.length
            ? sectorCell(sectors[i + 1])
            : '<div style="height:80px;"></div>';

        rows.push(`
        <tr>
            <td class="col">${left}</td>
            <td class="col">${right}</td>
        </tr>`);
    }

    // --- Axis helper ---
    const getAxisTicks = (maxVal, tickCount = 5) => {
        if (maxVal <= 0) return [0, 1];
        const paddedMax = maxVal * 1.2;
        const rawStep = paddedMax / tickCount;
        const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
        const niceSteps = [1, 2, 5, 10];
        const step = niceSteps.find(s => s * magnitude >= rawStep) * magnitude;
        const niceMax = Math.ceil(paddedMax / step) * step;
        const ticks = [];
        for (let v = 0; v <= niceMax; v += step) ticks.push(v);
        return ticks;
    };

    const ROW_H = 80;
    const Y_LABEL_W = 55;

    // Sectors on Y, values on X — "range zone + glowing beam" design
    const spotlightChart = (title, getMin, getMax, getAvg, color, unit) => {
        const allMax = Math.max(...sectors.map(s => getMax(s)), 1);
        const ticks = getAxisTicks(allMax);
        const axisMax = ticks[ticks.length - 1];
        const plotH = sectors.length * ROW_H;

        const gridLines = ticks.map(t => {
            const l = (t / axisMax) * 100;
            return `<div style="position:absolute;left:${l}%;top:0;bottom:0;border-left:1px solid #1a2540;z-index:0;"></div>`;
        }).join('');

        const xTickLabels = ticks.map(t => {
            const l = (t / axisMax) * 100;
            return `<div style="position:absolute;left:${l}%;transform:translateX(-50%);font-size:13px;color:#475569;">${unit ? t + unit : t}</div>`;
        }).join('');

        const yLabels = sectors.map((s, i) => {
            const top = ((i + 0.5) / sectors.length) * 100;
            return `<div style="position:absolute;top:${top}%;right:6px;transform:translateY(-50%);font-size:16px;color:#94a3b8;font-weight:700;">${s.sectorName}</div>`;
        }).join('');

        const rows = sectors.map((s, i) => {
            const minVal = getMin(s);
            const maxVal = getMax(s);
            const avgVal = getAvg(s);
            const top = ((i + 0.5) / sectors.length) * 100;

            if (minVal === 0 && maxVal === 0)
                return `<div style="position:absolute;top:${top}%;left:4%;transform:translateY(-50%);font-size:13px;color:#334155;">—</div>`;

            const minL = (minVal / axisMax) * 100;
            const maxL = (maxVal / axisMax) * 100;
            const avgL = (avgVal / axisMax) * 100;
            const zoneW = maxL - minL;

            return `
                <div style="position:absolute;top:${top}%;left:0;right:0;transform:translateY(-50%);">
                    <!-- range zone: bordered rect from min to max -->
                    <div style="position:absolute;left:${minL}%;width:${zoneW}%;height:30px;background:${color}15;border:1.5px solid ${color}50;border-radius:6px;top:50%;transform:translateY(-50%);"></div>
                    <!-- glowing avg beam -->
                    <div style="position:absolute;left:${avgL}%;top:calc(50% - 24px);width:4px;height:48px;background:${color};transform:translateX(-50%);border-radius:3px;box-shadow:0 0 10px ${color},0 0 24px ${color}88;z-index:3;"></div>
                    <!-- floating avg label tag above beam -->
                    <div style="position:absolute;left:${avgL}%;bottom:calc(50% + 26px);transform:translateX(-50%);background:${color};color:#000;font-size:12px;font-weight:900;padding:3px 9px;border-radius:20px;white-space:nowrap;z-index:4;letter-spacing:0.02em;">⌀ ${unit ? avgVal + unit : avgVal}</div>
                    <!-- min label below zone -->
                    <div style="position:absolute;left:${minL}%;top:calc(50% + 19px);transform:translateX(-50%);font-size:11px;color:#475569;font-weight:600;white-space:nowrap;">${unit ? minVal + unit : minVal}</div>
                    <!-- max label below zone -->
                    <div style="position:absolute;left:${maxL}%;top:calc(50% + 19px);transform:translateX(-50%);font-size:11px;color:#64748b;font-weight:600;white-space:nowrap;">${unit ? maxVal + unit : maxVal}</div>
                </div>`;
        }).join('');

        return `
            <div class="chart-card">
                <div class="chart-title">${title}</div>
                <div style="display:flex;margin:20px 20px 40px 10px;">
                    <div style="position:relative;width:${Y_LABEL_W}px;height:${plotH}px;flex-shrink:0;">${yLabels}</div>
                    <div style="flex:1;position:relative;height:${plotH}px;border-left:2px solid #334155;border-bottom:2px solid #334155;overflow:visible;">
                        ${gridLines}
                        ${rows}
                        <div style="position:absolute;left:0;right:0;bottom:-28px;">${xTickLabels}</div>
                    </div>
                </div>
            </div>`;
    };

    const abwChart = () => spotlightChart('Average Body Weight (g)', s => s.minAbw, s => s.maxAbw, s => s.avgAbw, '#a855f7', 'g');
    const docChart = () => spotlightChart('Days of Culture', s => s.minDoc, s => s.maxDoc, s => s.avgDoc, '#fbbf24', '');

    return `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
* {
    box-sizing:border-box;
    margin:0;
    padding:0;
}

body {
    width:1920px;
    background:#08152f;
    font-family:Arial,sans-serif;
    color:white;
    overflow:hidden;
}

.wrapper {
    width:1820px;
    margin:0 auto;
    padding:40px 30px;
}

h1 {
    font-size:38px;
    margin-bottom:10px;
}

.sub {
    color:#94a3b8;
    font-size:22px;
    margin-bottom:35px;
}

.main {
    width:100%;
    border-collapse:separate;
    border-spacing:20px 20px;
    table-layout:fixed;
}

.col {
    width:50%;
    vertical-align:top;
}

.sector-strip {
    width:100%;
    table-layout:fixed;
    border-collapse:collapse;
}

.sector-strip td {
    height:75px;
    font-size:28px;
    font-weight:700;
    text-align:center;
}

.sector-name {
    width:90px;
    background:#334155;
    border-radius:10px 0 0 10px;
}

.cell {
    background:#1e293b;
}

.small {
    width:110px;
}

.medium {
    width:150px;
}

.yellow {
    color:#fbbf24;
}

.pond-col {
    border-top:4px solid #3b82f6;
}

.abw-col {
    border-top:4px solid #a855f7;
}

.biomass-col {
    border-top:4px solid #22d3ee;
}

.awg {
    width:110px;
    border-radius:0 10px 10px 0;
}

.legend {
    display:flex;
    gap:35px;
    margin-bottom:30px;
    font-size:22px;
    color:#94a3b8;
}

.legend-item {
    display:flex;
    align-items:center;
    gap:8px;
}

.legend-dot {
    width:16px;
    height:16px;
    border-radius:50%;
    display:inline-block;
}

.charts-grid {
    display:grid;
    grid-template-columns:1fr 1fr;
    gap:25px;
    margin-top:40px;
}

.chart-card {
    background:#0f1d35;
    border:1px solid #1e293b;
    border-radius:14px;
    padding:25px;
}

.chart-title {
    font-size:26px;
    font-weight:700;
    margin-bottom:5px;
}

.sector-legend {
    display:flex;
    flex-wrap:wrap;
    gap:10px 25px;
    margin-top:30px;
    margin-bottom:10px;
    font-size:20px;
    color:#94a3b8;
}
</style>
</head>
<body>

<div class="wrapper">
    <h1>Netting Summary</h1>
    <p class="sub">All metrics by sector at a glance</p>

    <div class="legend">
        <div class="legend-item"><span class="legend-dot" style="background:#3b82f6"></span> Ponds</div>
        <div class="legend-item"><span class="legend-dot" style="background:#a855f7"></span> ABW</div>
        <div class="legend-item"><span class="legend-dot" style="background:#22d3ee"></span> Biomass</div>
        <div class="legend-item"><span class="legend-dot" style="background:#fbbf24"></span> DOC</div>
        <div class="legend-item"><span class="legend-dot" style="background:#f59e0b"></span> AWG &lt; 1.5g</div>
    </div>

    <table class="main">
        ${rows.join('')}
    </table>

    <div class="charts-grid">
        ${abwChart()}
        ${docChart()}
    </div>
</div>

</body>
</html>`;
};


/* =========================================================
   IMAGE GENERATION
========================================================= */
const generateImage = async (html, sectorCount = 6) => {
    try {
        const rows = Math.ceil(sectorCount / 2);
        const chartH = sectorCount * 80 + 320;
        const height = 320 + rows * 140 + chartH;

        const response = await fetch(
            'https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    html,
                    width: 1920,
                    height,
                    deviceScaleFactor: 3
                })
            }
        );

        const data = await response.json();
        return data.dataUrl?.split(',')[1] || "";
    } catch (e) {
        logger.error(e.message);
        return "";
    }
};
/* =========================================================
   MAIN FUNCTION
========================================================= */
export const cropSummaryWhatsAppReport = async ({
    timezone = "Asia/Kolkata",
    date = new Date(),
    farmId
}) => {
    try {
        const cropData = await getCropSummaryByTimezone(timezone, farmId);
        if (!cropData.length) return;

        const farmMap = {};
        cropData.forEach(x => {
            if (!farmMap[x.farmId]) farmMap[x.farmId] = [];
            farmMap[x.farmId].push(x);
        });

        const todaysDate = formatInTimeZone(date, timezone, "dd-MM-yyyy");

        for (const fId of Object.keys(farmMap)) {
            const farmData = farmMap[fId];
            const farmName = farmData[0].farmName;

            const sectors = aggregateBySector(farmData);
            const html = prepareMessage(sectors);
            const image = await generateImage(html, sectors.length);

            const totalPonds = farmData.length;

            const abwArr = farmData.filter(x => x.abw > 0);
            const minAbw = abwArr.length ? Math.min(...abwArr.map(x => x.abw)).toFixed(1) : '-';
            const maxAbw = abwArr.length ? Math.max(...abwArr.map(x => x.abw)).toFixed(1) : '-';

            const totalBiomass = farmData.reduce((a, b) => a + (b.biomass || 0), 0);
            const biomassStr = totalBiomass >= 1000
                ? (totalBiomass / 1000).toFixed(2) + 'T'
                : totalBiomass.toFixed(2) + 'kg';

            const lowAwgCount = farmData.filter(x => x.awg > 0 && x.awg < 1.5).length;

            const message = `📋 *Netting Summary Report* - ${todaysDate}

🔵 *Total Ponds:* ${totalPonds} (DOC >30)
🟣 *ABW:* ${minAbw} - ${maxAbw}g
🔷 *Total Biomass:* ${biomassStr}
🟠 *AWG < 1.5g:* ${lowAwgCount}

───────────
🏢 *${farmName}*`;

            // Queued rather than sent here: the consumer spaces sends out per
            // WhatsApp number instead of firing every farm's report at once.
            const { queued, reason } = await enqueueWhatsAppMessage({
                provider: 'periskope',
                chatId: process.env.CHAT_ID,
                message,
                media: {
                    type: "image",
                    filedata: image,
                    filename: `crop_${todaysDate}.png`
                },
                phone: process.env.PERISKCOPE_NUMBER,
                apiKey: process.env.PERISKCOPE_API_KEY,
                source: 'crop-summary'
            });

            if (queued) {
                logger.info(`Queued report for ${farmName}`);
            } else {
                logger.error(`Periskope crop-summary not queued for ${farmName}: ${reason}`);
            }
        }

    } catch (error) {
        logger.error(error.message);
    }
};

/* =========================================================
   RUN
========================================================= */
cropSummaryWhatsAppReport({ timezone: "Asia/Riyadh" });
