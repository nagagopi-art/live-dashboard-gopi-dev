import { GRADE_ORDER } from './pp-report-data.js';

const fmtInt = (v) => {
    const n = Math.round(Number(v) || 0);
    return n.toLocaleString('en-IN');
};

const fmtOne = (v) => (Number(v) || 0).toFixed(1);

export const formatBiomassT = (tonnes) => (Number(tonnes) || 0).toFixed(2) + ' T';

const BAR_COLORS = {
    '10/20':   '#c4b5fd',
    '20/30':   '#67e8f9',
    '30/40':   '#38bdf8',
    '40/50':   '#2dd4bf',
    '50/60':   '#3ecf8e',
    '60/70':   '#a3c93a',
    '70/80':   '#dd9f43',
    '80/100':  '#d67834',
    '100/140': '#e85c4a',
    '100/200': '#f472b6',
};

const FALLBACK_PALETTE = ['#3ecf8e', '#38bdf8', '#a78bfa', '#f97316', '#e85c4a', '#f472b6', '#a3c93a', '#67e8f9'];

// Quality bars: fixed display order and colors (shades reused from the grade palette).
//   A  → green   (#3ecf8e)
//   SF → yellow  (#dd9f43)
//   B  → red     (#e85c4a)
const QUALITY_ORDER = ['A', 'SF', 'B'];
const QUALITY_COLORS = {
    A:  '#3ecf8e',
    SF: '#dd9f43',
    B:  '#e85c4a',
};

const buildBarsFrom = (entries, colorFor, emptyText) => {
    const nonZero = entries.filter(e => e.kg > 0);

    if (nonZero.length === 0) {
        return { barsHtml: `<div class="empty-chart">${emptyText}</div>`, total: 0, scaleMax: 0, count: 0 };
    }

    const total = nonZero.reduce((s, e) => s + e.kg, 0);
    const max = Math.max(...nonZero.map(e => e.kg));
    const scaleMax = max;
    const labels = [max, Math.round(max * 0.75), Math.round(max * 0.5), Math.round(max * 0.25), 0];

    const barsHtml = `
        <div class="chart">
            <div class="y-axis">
                ${labels.map(l => `<div class="y-label">${fmtInt(l)}</div>`).join('')}
            </div>
            <div class="bars-area">
                <div class="bars-grid">
                    ${labels.map(() => `<div class="grid-line"></div>`).join('')}
                </div>
                <div class="bars">
                    ${nonZero.map((e, i) => {
                        const rawPct = (e.kg / scaleMax) * 100;
                        const pct = Math.max(rawPct, 14);
                        const sharePct = ((e.kg / total) * 100).toFixed(1);
                        const color = colorFor(e.label, i);
                        const gradient = `linear-gradient(to bottom, ${color} 0%, ${color} 100%)`;
                        return `
                            <div class="bar-col">
                                <div class="bar-track">
                                    <div class="bar-fill" style="height:${pct}%; background:${gradient};">
                                        <div class="bar-value">
                                            <div class="bar-kg">${fmtInt(e.kg)} kg</div>
                                            <div class="bar-pct" style="color:${color}">${sharePct}%</div>
                                        </div>
                                        <div class="bar-cap" style="background: color-mix(in srgb, ${color} 40%, #fff);"></div>
                                    </div>
                                </div>
                                <div class="bar-label">${e.label}</div>
                                <div class="bar-dot" style="background:${color}"></div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </div>
        </div>
    `;
    return { barsHtml, total, scaleMax, count: nonZero.length };
};

const buildBars = (grades) => {
    const entries = GRADE_ORDER.map(g => ({ label: g, kg: Number(grades[g]) || 0 }));
    return buildBarsFrom(entries, (label) => BAR_COLORS[label] || '#22c55e', 'No grade data');
};

const buildQualityBars = (qualities) => {
    const keys = Object.keys(qualities || {});
    // Known qualities first in fixed order (A, SF, B); any others appended alphabetically.
    const known = QUALITY_ORDER.filter(q => keys.includes(q));
    const extras = keys
        .filter(q => !QUALITY_ORDER.includes(q))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    const ordered = [...known, ...extras];

    const entries = ordered.map(q => ({ label: q, kg: Number(qualities[q]) || 0 }));
    return buildBarsFrom(
        entries,
        (label, i) => QUALITY_COLORS[label] || FALLBACK_PALETTE[i % FALLBACK_PALETTE.length],
        'No quality data',
    );
};

const BADGE_LABEL = { day: 'DAY SHIFT', night: 'NIGHT SHIFT', daily: 'COMBINED' };

export const buildReportHtml = ({ shiftKey, title, dateLabel, windowLabel, data }) => {
    const { barsHtml, total, scaleMax, count: gradeCount } = buildBars(data.grades);
    const { barsHtml: qualityBarsHtml, total: qualityTotal, scaleMax: qualityScaleMax, count: qualityCount } = buildQualityBars(data.qualities);
    const badge = BADGE_LABEL[shiftKey] || 'REPORT';

    // Size the two panels by their bar counts so neither side's bars look squeezed.
    // Proportional to count, but clamped to a 45%–72% band for the grade panel so
    // a near-equal count (e.g. 4 vs 3) stays close to 50/50, while many grades vs
    // few qualities widens toward 70/30.
    const gc = Math.max(gradeCount, 1);
    const qc = Math.max(qualityCount, 1);
    const rawGradeShare = gc / (gc + qc);
    const gradeShare = Math.min(0.72, Math.max(0.45, rawGradeShare));
    const gradeFlex = Math.round(gradeShare * 100);
    const qualityFlex = 100 - gradeFlex;

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #050b1f; color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 28px; width: 1500px; }

  .deco-tl { position: fixed; top: -60px; right: -60px; width: 200px; height: 200px; border-radius: 50%; background: #f97316; opacity: 0.12; }
  .deco-bl { position: fixed; bottom: -80px; left: -80px; width: 220px; height: 220px; border-radius: 50%; background: #22c55e; opacity: 0.08; }

  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 26px; position: relative; z-index: 2; }
  .brand-row { display: flex; align-items: center; gap: 12px; }
  .brand-logo { width: 44px; height: 44px; border-radius: 10px; background: #22c55e; display: flex; align-items: center; justify-content: center; font-weight: 800; color: #fff; font-size: 16px; }
  .brand-name { font-weight: 700; font-size: 18px; color: #fff; }
  .brand-sub { color: #6b7280; font-size: 12px; margin-top: 2px; }
  .shift-pill { background: #d67834; color: #fff; font-weight: 800; font-size: 18px; letter-spacing: 1.5px; padding: 14px 36px; border-radius: 30px; box-shadow: 0 8px 24px rgba(214, 120, 52, 0.35); }

  .title { font-size: 38px; font-weight: 800; color: #fff; margin-top: 8px; margin-bottom: 12px; }
  .meta-row { display: flex; gap: 10px; margin-bottom: 22px; }
  .chip { background: #0f1a35; border-radius: 18px; padding: 9px 18px; font-size: 13px; font-weight: 600; color: #cbd5e1; }
  .chip-pond { color: #f97316; background: rgba(249, 115, 22, 0.12); }

  .stats-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 22px; }
  .stat-card { background: #0a1428; border-radius: 14px; padding: 18px 18px 18px 22px; position: relative; overflow: hidden; }
  .stat-card::before { content: ''; position: absolute; left: 0; top: 14px; bottom: 14px; width: 4px; background: #f97316; border-radius: 0 4px 4px 0; }
  .stat-label { font-size: 11px; letter-spacing: 1.5px; color: #94a3b8; font-weight: 700; margin-bottom: 10px; }
  .stat-value { font-size: 44px; font-weight: 800; color: #fff; line-height: 1; }
  .stat-unit { font-size: 14px; font-weight: 700; margin-top: 6px; }
  .stat-sub { font-size: 12px; color: #64748b; margin-top: 4px; }
  .unit-blue   { color: #38bdf8; }
  .unit-orange { color: #f97316; }
  .unit-purple { color: #a78bfa; }

  .panel { background: #0a1428; border-radius: 14px; padding: 22px 24px; margin-bottom: 18px; }
  .panel-row { display: flex; gap: 18px; margin-bottom: 18px; align-items: stretch; }
  .panel-row .panel { margin-bottom: 0; min-width: 0; }   /* flex set inline per bar counts */
  .panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  .panel-title { font-size: 13px; font-weight: 800; letter-spacing: 1.5px; color: #e6edf3; display: flex; align-items: center; gap: 10px; }
  .panel-title::before { content: ''; width: 8px; height: 8px; background: #22c55e; border-radius: 50%; display: inline-block; }
  .panel-meta { font-size: 11px; color: #64748b; letter-spacing: 0.5px; font-weight: 600; }

  /* ---- Vertical chart (size grade) ---- */
  .chart { display: flex; align-items: stretch; gap: 14px; height: 320px; padding-top: 30px; }
  .y-axis { display: flex; flex-direction: column; justify-content: space-between; width: 60px; padding-bottom: 32px; }
  .y-label { font-size: 11px; color: #64748b; text-align: right; }
  .bars-area { flex: 1; position: relative; padding-bottom: 32px; }
  .bars-grid { position: absolute; inset: 0 0 32px 0; display: flex; flex-direction: column; justify-content: space-between; pointer-events: none; }
  .grid-line { border-top: 1px dashed #1a2540; height: 0; }
  .bars { position: absolute; inset: 0 0 32px 0; display: flex; align-items: flex-end; justify-content: space-around; padding: 0 20px; }
  .bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; position: relative; max-width: 140px; }
  .bar-track {
    position: relative;
    width: 80%;
    max-width: 100px;
    height: 100%;
    display: flex;
    align-items: flex-end;
    /* dark "slot" background behind the bar */
    background: linear-gradient(to bottom, rgba(148,163,184,0.08) 0%, rgba(148,163,184,0.03) 100%);
    border-radius: 14px 14px 8px 8px;
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.04);
  }
  .bar-fill {
    width: 100%;
    border-radius: 12px 12px 8px 8px;
    transition: height 0.3s;
    position: relative;
    overflow: visible;
  }
  .bar-cap {
    position: absolute;
    top: 6px;
    left: 10px;
    right: 10px;
    height: 6px;
    border-radius: 4px;
    opacity: 0.55;
  }
  .bar-value { position: absolute; left: 0; right: 0; bottom: 100%; padding-bottom: 10px; text-align: center; }
  .bar-kg { font-size: 14px; font-weight: 700; color: #fff; white-space: nowrap; }
  .bar-pct { font-size: 12px; font-weight: 600; margin-top: 2px; }
  .bar-label { position: absolute; bottom: -28px; font-size: 13px; font-weight: 700; color: #cbd5e1; }
  .bar-dot { position: absolute; bottom: -44px; width: 6px; height: 6px; border-radius: 50%; }
  .empty-chart { display: flex; align-items: center; justify-content: center; height: 100%; color: #64748b; font-size: 14px; }

  .truck-strip { background: #0a1428; border-radius: 14px; padding: 18px 24px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between; gap: 18px; }
  .truck-strip-left  { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
  .truck-strip-title { font-size: 13px; font-weight: 800; letter-spacing: 1.5px; color: #e6edf3; display: flex; align-items: center; gap: 10px; }
  .truck-strip-title::before { content: ''; width: 8px; height: 8px; background: #38bdf8; border-radius: 50%; display: inline-block; }
  .truck-flow { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; }
  .truck-num { font-weight: 800; }
  .truck-num-sent     { color: #38bdf8; }
  .truck-num-received { color: #22c55e; }
  .truck-num-pending  { color: #94a3b8; }
  .truck-num-pending-warn { color: #f97316; }
  .truck-word { color: #94a3b8; font-weight: 600; }
  .truck-arrow { color: #475569; font-weight: 800; }
  .all-clear-pill, .pending-pill { padding: 8px 22px; border-radius: 18px; font-size: 12px; font-weight: 800; letter-spacing: 1.5px; }
  .all-clear-pill { background: rgba(34, 197, 94, 0.12); color: #22c55e; border: 1px solid rgba(34, 197, 94, 0.3); }
  .pending-pill   { background: rgba(249, 115, 22, 0.12); color: #f97316; border: 1px solid rgba(249, 115, 22, 0.4); }
</style>
</head>
<body>
  <div class="deco-tl"></div>
  <div class="deco-bl"></div>

  <div class="header">
    <div class="brand-row">
      <div class="brand-logo">JZ</div>
      <div>
        <div class="brand-name">Jazadco PP Reports</div>
      </div>
    </div>
    <div class="shift-pill">${badge}</div>
  </div>

  <div class="title">${title}</div>
  <div class="meta-row">
    <div class="chip">${dateLabel}</div>
    <div class="chip">${windowLabel}</div>
    <div class="chip chip-pond">${data.pondsHarvested} PONDS</div>
  </div>

  <div class="stats-row">
    <div class="stat-card">
      <div class="stat-label">PONDS HARVESTED</div>
      <div class="stat-value">${fmtInt(data.pondsHarvested)}</div>
      <div class="stat-unit unit-orange">ponds</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">TOTAL BIOMASS</div>
      <div class="stat-value">${(Number(data.totalBiomass) || 0).toFixed(2)}</div>
      <div class="stat-unit unit-blue">T</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">AVG ABW</div>
      <div class="stat-value">${fmtOne(data.avgAbw)}</div>
      <div class="stat-unit unit-blue">g per shrimp</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">AVG DOC</div>
      <div class="stat-value">${fmtInt(data.avgDoc)}</div>
      <div class="stat-unit unit-purple">days</div>
    </div>
  </div>

  <div class="panel-row">
    <div class="panel panel-grade" style="flex:${gradeFlex};">
      <div class="panel-head">
        <div class="panel-title">SIZE GRADE DISTRIBUTION</div>
        <div class="panel-meta">${scaleMax > 0 ? `TOTAL ${fmtInt(total)} kg` : ''}</div>
      </div>
      ${barsHtml}
    </div>

    <div class="panel panel-quality" style="flex:${qualityFlex};">
      <div class="panel-head">
        <div class="panel-title">QUALITY DISTRIBUTION</div>
        <div class="panel-meta">${qualityScaleMax > 0 ? `TOTAL ${fmtInt(qualityTotal)} kg` : ''}</div>
      </div>
      ${qualityBarsHtml}
    </div>
  </div>

  <!--
    TRUCKS strip — temporarily removed from the report.
    Data is still computed (data.trucksSent / trucksReceived / trucksPending) and
    the .truck-* CSS is retained below, so re-enabling is just un-commenting this block.
  <div class="truck-strip">
    <div class="truck-strip-left">
      <div class="truck-strip-title">TRUCKS</div>
      <div class="truck-flow">
        <span class="truck-num truck-num-sent">${fmtInt(data.trucksSent)}</span>
        <span class="truck-word">sent</span>
        <span class="truck-arrow">→</span>
        <span class="truck-num truck-num-received">${fmtInt(data.trucksReceived)}</span>
        <span class="truck-word">received</span>
        <span class="truck-arrow">→</span>
        <span class="truck-num ${(Number(data.trucksPending) || 0) === 0 ? 'truck-num-pending' : 'truck-num-pending-warn'}">${fmtInt(data.trucksPending)}</span>
        <span class="truck-word">pending</span>
      </div>
    </div>
  </div>
  -->
</body>
</html>`;
};

export const renderHtmlToPngBase64 = async (html, viewportWidth = 1500) => {
    let browser;
    let browserPool;
    try {
        browserPool = (await import('../../../utils/puppeteer-pool.js')).default;
        browser = await browserPool.acquire();
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setViewport({ width: viewportWidth, height: 1000, deviceScaleFactor: 2 });
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 8000 });

        const body = await page.$('body');
        const buffer = body
            ? await body.screenshot({ type: 'png', omitBackground: false })
            : await page.screenshot({ type: 'png', fullPage: true });

        await page.close();
        await browserPool.release(browser);
        return buffer.toString('base64');
    } catch (error) {
        if (browser && browserPool) {
            try { await browserPool.release(browser); } catch { /* ignore */ }
        }
        throw error;
    }
};
