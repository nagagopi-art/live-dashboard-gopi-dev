function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatDateTime(iso, timezone) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: timezone });
}

function formatDuration(seconds) {
    if (seconds == null) return '';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h === 0) return `${m}m`;
    return `${h}h ${m}m`;
}

// Flattens the sector/pond/feeder tree into one row per feeder device, the shape the client-side script consumes.
function buildFeederRows(data) {
    const rows = [];
    for (const sector of data.sectors) {
        for (const pond of sector.ponds) {
            for (const feeder of pond.feeders) {
                const offlineSessions = feeder.offlineSessions.map(s => ({
                    wentOfflineAt: s.wentOfflineAt,
                    cameOnlineAt: s.cameOnlineAt,
                    durationSeconds: s.durationSeconds,
                }));
                const totalOfflineSeconds = offlineSessions.reduce((sum, s) => sum + s.durationSeconds, 0);
                rows.push({
                    sectorId: sector.sectorId,
                    sectorName: sector.sectorName,
                    pondId: pond.pondId,
                    pondName: pond.pondName,
                    feederLocationId: feeder.feederLocationId,
                    feederLocationName: feeder.feederLocationName,
                    deviceId: feeder.deviceId,
                    offlineSessions,
                    offlineEventCount: offlineSessions.length,
                    totalOfflineSeconds,
                    deviceReboots: feeder.deviceReboots.map(r => r.occurredAt),
                    controllerReboots: feeder.controllerReboots.map(r => r.occurredAt),
                    socketDisconnects: feeder.socketDisconnects.map(r => r.occurredAt),
                });
            }
        }
    }
    return rows;
}

export function renderOmarsaFeederHtml(data, timezone = 'UTC') {
    const rows = buildFeederRows(data);
    const sectorNames = [...new Set(rows.map(r => r.sectorName))].sort((a, b) => a.localeCompare(b));
    const rangeLabel = `${formatDateTime(data.range.startUtc, timezone)} &ndash; ${formatDateTime(data.range.endUtc, timezone)} (${escapeHtml(timezone)})`;
    const payload = JSON.stringify({ rows, counts: data.counts, range: data.range, farmId: data.farmId, timezone });

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Omarsa Feeder Connectivity Report</title>
<style>
:root {
  --surface-1: #fcfcfb; --surface-2: #f9f9f7; --text-primary: #0b0b0b; --text-secondary: #52514e;
  --text-muted: #898781; --gridline: #e1e0d9; --baseline: #c3c2b7; --border: rgba(11,11,11,0.10);
  --series-1: #2a78d6; --series-2: #1baf7a; --series-3: #eda100; --series-4: #008300;
  --series-5: #4a3aa7; --series-6: #e34948; --series-7: #e87ba4; --series-8: #eb6834;
  --good: #0ca30c; --critical: #d03b3b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --surface-1: #1a1a19; --surface-2: #0d0d0d; --text-primary: #ffffff; --text-secondary: #c3c2b7;
    --text-muted: #898781; --gridline: #2c2c2a; --baseline: #383835; --border: rgba(255,255,255,0.10);
    --series-1: #3987e5; --series-2: #199e70; --series-3: #c98500; --series-4: #008300;
    --series-5: #9085e9; --series-6: #e66767; --series-7: #d55181; --series-8: #d95926;
    --good: #0ca30c; --critical: #e66767;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 24px; background: var(--surface-2); color: var(--text-primary);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 14px;
}
h1 { font-size: 20px; margin: 0 0 4px; }
.subtitle { color: var(--text-secondary); margin: 0 0 20px; }
.card {
  background: var(--surface-1); border: 1px solid var(--border); border-radius: 10px;
  padding: 16px; margin-bottom: 16px;
}
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; margin-bottom: 16px; }
.tile { background: var(--surface-1); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
.tile .value { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
.tile .label { color: var(--text-secondary); font-size: 12px; margin-top: 2px; }
.section-label { font-size: 13px; font-weight: 700; margin-bottom: 12px; }
.sector-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
.sector-kpi-card { background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
.sector-kpi-card .name { font-weight: 700; font-size: 14px; }
.sector-kpi-card .meta { color: var(--text-muted); font-size: 11px; margin-top: 2px; }
.sector-kpi-card .value { font-size: 24px; font-weight: 700; margin-top: 10px; font-variant-numeric: tabular-nums; }
.sector-kpi-card .value .unit { font-size: 12px; font-weight: 600; color: var(--text-secondary); margin-left: 4px; }
.sector-kpi-track { height: 5px; border-radius: 3px; background: var(--gridline); margin-top: 8px; overflow: hidden; }
.sector-kpi-fill { height: 100%; border-radius: 3px; }
.sector-kpi-card .stats { display: flex; justify-content: space-between; margin-top: 10px; font-size: 11px; color: var(--text-secondary); }
.sector-kpi-card .stats b { color: var(--text-primary); font-variant-numeric: tabular-nums; }
.filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.filters .field { display: flex; flex-direction: column; gap: 4px; }
.filters label { font-size: 11px; color: var(--text-secondary); }
.filters input, .filters select {
  background: var(--surface-2); color: var(--text-primary); border: 1px solid var(--border);
  border-radius: 6px; padding: 6px 8px; font-size: 13px; min-width: 90px;
}
.filters input[type=number] { width: 90px; }
.filters input[type=text] { min-width: 200px; }
.view-toggle { display: flex; gap: 8px; margin-bottom: 12px; }
.view-toggle button {
  background: var(--surface-1); color: var(--text-secondary); border: 1px solid var(--border);
  border-radius: 6px; padding: 6px 14px; font-size: 13px; cursor: pointer;
}
.view-toggle button.active { color: var(--text-primary); border-color: var(--series-1); font-weight: 600; }
.chart-row { display: flex; }
.bar-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
.bar-label { width: 220px; flex: 0 0 220px; font-size: 12px; color: var(--text-secondary); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { flex: 1; position: relative; height: 16px; }
.bar-fill { position: absolute; left: 0; top: 0; height: 100%; border-radius: 4px; min-width: 2px; }
.bar-value { margin-left: 8px; font-size: 12px; color: var(--text-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.legend { display: flex; flex-wrap: wrap; gap: 10px 16px; margin-top: 10px; font-size: 12px; color: var(--text-secondary); }
.legend .swatch { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--gridline); }
th { color: var(--text-secondary); font-weight: 600; cursor: pointer; user-select: none; white-space: nowrap; }
th.sortable:hover { color: var(--text-primary); }
th .arrow { font-size: 10px; margin-left: 3px; color: var(--text-muted); }
tr.feeder-row { cursor: pointer; }
tr.feeder-row:hover { background: var(--surface-2); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.detail-row td { background: var(--surface-2); padding: 0; }
.detail-wrap { padding: 10px 10px 14px 30px; }
.detail-wrap table { font-size: 12px; }
.detail-wrap th, .detail-wrap td { padding: 4px 8px; }
.sector-section { margin-bottom: 10px; }
.sector-header {
  display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 10px 4px;
  border-bottom: 1px solid var(--gridline); font-weight: 700;
}
.sector-header .chev { transition: transform 0.15s; color: var(--text-muted); }
.sector-header.collapsed .chev { transform: rotate(-90deg); }
.pond-header { font-weight: 600; color: var(--text-secondary); padding: 8px 4px 4px 20px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.03em; }
.empty-note { color: var(--text-muted); font-style: italic; padding: 10px; }
.hidden { display: none !important; }
</style>
</head>
<body>
<h1>Omarsa Feeder Connectivity Report</h1>
<p class="subtitle">${rangeLabel}</p>

<div class="tiles" id="tiles"></div>

<div class="card">
  <div class="section-label">Sector breakdown</div>
  <div class="sector-kpis" id="sector-kpis"></div>
</div>

<div class="card">
  <div class="filters">
    <div class="field">
      <label for="f-sector">Sector</label>
      <select id="f-sector"><option value="">All sectors</option>${sectorNames.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}</select>
    </div>
    <div class="field">
      <label for="f-search">Pond / device search</label>
      <input type="text" id="f-search" placeholder="pond, location, device id&hellip;">
    </div>
    <div class="field">
      <label for="f-offline">Min offline events</label>
      <input type="number" id="f-offline" min="0" placeholder="0">
    </div>
    <div class="field">
      <label for="f-dreboot">Min device reboots</label>
      <input type="number" id="f-dreboot" min="0" placeholder="0">
    </div>
    <div class="field">
      <label for="f-creboot">Min controller reboots</label>
      <input type="number" id="f-creboot" min="0" placeholder="0">
    </div>
    <div class="field">
      <label for="f-socket">Min socket disconnects</label>
      <input type="number" id="f-socket" min="0" placeholder="0">
    </div>
  </div>
</div>

<div class="card">
  <div id="chart"></div>
  <div class="legend" id="legend"></div>
</div>

<div class="view-toggle">
  <button id="btn-grouped" class="active">Grouped by sector</button>
  <button id="btn-table">Sortable table</button>
</div>

<div class="card" id="grouped-view"></div>
<div class="card hidden" id="table-view"></div>

<script>
const DATA = ${payload};
const PALETTE = ['var(--series-1)','var(--series-2)','var(--series-3)','var(--series-4)','var(--series-5)','var(--series-6)','var(--series-7)','var(--series-8)'];
const sectorColor = (() => {
  const names = [...new Set(DATA.rows.map(r => r.sectorName))].sort((a,b)=>a.localeCompare(b));
  const map = {};
  names.forEach((n, i) => { map[n] = PALETTE[i % PALETTE.length]; });
  return map;
})();

function fmtDuration(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
  return h === 0 ? m + 'm' : h + 'h ' + m + 'm';
}
function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: DATA.timezone });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function currentFilters() {
  return {
    sector: document.getElementById('f-sector').value,
    search: document.getElementById('f-search').value.trim().toLowerCase(),
    minOffline: Number(document.getElementById('f-offline').value) || 0,
    minDReboot: Number(document.getElementById('f-dreboot').value) || 0,
    minCReboot: Number(document.getElementById('f-creboot').value) || 0,
    minSocket: Number(document.getElementById('f-socket').value) || 0,
  };
}

function filteredRows() {
  const f = currentFilters();
  return DATA.rows.filter(r => {
    if (f.sector && r.sectorName !== f.sector) return false;
    if (f.search) {
      const hay = (r.pondName + ' ' + r.feederLocationName + ' ' + r.deviceId).toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    if (r.offlineEventCount < f.minOffline) return false;
    if (r.deviceReboots.length < f.minDReboot) return false;
    if (r.controllerReboots.length < f.minCReboot) return false;
    if (r.socketDisconnects.length < f.minSocket) return false;
    return true;
  });
}

function renderTiles(rows) {
  const sectors = new Set(rows.map(r => r.sectorId));
  const ponds = new Set(rows.map(r => r.pondId));
  const offlineEvents = rows.reduce((s, r) => s + r.offlineEventCount, 0);
  const dReboots = rows.reduce((s, r) => s + r.deviceReboots.length, 0);
  const cReboots = rows.reduce((s, r) => s + r.controllerReboots.length, 0);
  const sockets = rows.reduce((s, r) => s + r.socketDisconnects.length, 0);
  const tiles = [
    ['Sectors', sectors.size], ['Ponds', ponds.size], ['Feeders', rows.length],
    ['Offline events', offlineEvents], ['Device reboots', dReboots],
    ['Controller reboots', cReboots], ['Socket disconnects', sockets],
  ];
  document.getElementById('tiles').innerHTML = tiles.map(([label, value]) =>
    \`<div class="tile"><div class="value">\${value}</div><div class="label">\${label}</div></div>\`
  ).join('');
}

function renderSectorKpis(rows) {
  const bySector = new Map();
  for (const r of rows) {
    if (!bySector.has(r.sectorId)) {
      bySector.set(r.sectorId, {
        name: r.sectorName, ponds: new Set(), feeders: 0,
        offlineEvents: 0, offlineSeconds: 0, deviceReboots: 0, controllerReboots: 0, socketDisconnects: 0,
      });
    }
    const s = bySector.get(r.sectorId);
    s.ponds.add(r.pondId);
    s.feeders += 1;
    s.offlineEvents += r.offlineEventCount;
    s.offlineSeconds += r.totalOfflineSeconds;
    s.deviceReboots += r.deviceReboots.length;
    s.controllerReboots += r.controllerReboots.length;
    s.socketDisconnects += r.socketDisconnects.length;
  }
  const sectors = [...bySector.values()].sort((a, b) => b.offlineEvents - a.offlineEvents);
  const container = document.getElementById('sector-kpis');
  if (sectors.length === 0) {
    container.innerHTML = '<div class="empty-note">No feeders match the current filters.</div>';
    return;
  }
  const maxOffline = Math.max(1, ...sectors.map(s => s.offlineEvents));
  container.innerHTML = sectors.map(s => {
    const color = sectorColor[s.name];
    const pct = Math.max(2, (s.offlineEvents / maxOffline) * 100);
    return \`<div class="sector-kpi-card">
      <div class="name">\${esc(s.name)}</div>
      <div class="meta">\${s.feeders} feeders &middot; \${s.ponds.size} ponds</div>
      <div class="value" style="color:\${color}">\${s.offlineEvents}<span class="unit">offline events</span></div>
      <div class="sector-kpi-track"><div class="sector-kpi-fill" style="width:\${pct}%;background:\${color}"></div></div>
      <div class="stats">
        <span>Offline time <b>\${fmtDuration(s.offlineSeconds)}</b></span>
        <span>Socket <b>\${s.socketDisconnects}</b></span>
        <span>Reboots <b>\${s.deviceReboots + s.controllerReboots}</b></span>
      </div>
    </div>\`;
  }).join('');
}

function renderChart(rows) {
  const top = [...rows].sort((a, b) => b.totalOfflineSeconds - a.totalOfflineSeconds).slice(0, 15);
  const max = Math.max(1, ...top.map(r => r.totalOfflineSeconds));
  const chart = document.getElementById('chart');
  if (top.length === 0) {
    chart.innerHTML = '<div class="empty-note">No feeders match the current filters.</div>';
    document.getElementById('legend').innerHTML = '';
    return;
  }
  chart.innerHTML = top.map(r => {
    const pct = Math.max(2, (r.totalOfflineSeconds / max) * 100);
    const color = sectorColor[r.sectorName];
    return \`<div class="bar-row" title="\${esc(r.pondName)} / \${esc(r.feederLocationName)} (\${esc(r.deviceId)}) &mdash; \${r.offlineEventCount} offline event(s)">
      <div class="bar-label">\${esc(r.pondName)} &middot; \${esc(r.feederLocationName)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:\${pct}%;background:\${color}"></div></div>
      <div class="bar-value">\${fmtDuration(r.totalOfflineSeconds)}</div>
    </div>\`;
  }).join('');

  const legendNames = [...new Set(top.map(r => r.sectorName))].sort((a,b)=>a.localeCompare(b));
  document.getElementById('legend').innerHTML = legendNames.map(n =>
    \`<span><span class="swatch" style="background:\${sectorColor[n]}"></span>\${esc(n)}</span>\`
  ).join('');
}

function detailTableHtml(row) {
  if (row.offlineSessions.length === 0) {
    return '<div class="empty-note">No offline sessions in range.</div>';
  }
  const body = row.offlineSessions.map(s => \`
    <tr>
      <td>\${fmtDateTime(s.wentOfflineAt)}</td>
      <td>\${fmtDateTime(s.cameOnlineAt)}</td>
      <td>\${fmtDuration(s.durationSeconds)}</td>
    </tr>\`).join('');
  return \`<table><thead><tr><th>Went offline</th><th>Came online</th><th>Duration</th></tr></thead><tbody>\${body}</tbody></table>\`;
}

function feederRowHtml(row, idPrefix, showSector) {
  const id = idPrefix + '-' + row.feederLocationId;
  const colCount = showSector ? 9 : 8;
  return \`
    <tr class="feeder-row" data-target="\${id}">
      \${showSector ? \`<td>\${esc(row.sectorName)}</td>\` : ''}
      <td>\${esc(row.pondName)}</td>
      <td>\${esc(row.feederLocationName)}</td>
      <td>\${esc(row.deviceId)}</td>
      <td class="num">\${row.offlineEventCount}</td>
      <td class="num">\${fmtDuration(row.totalOfflineSeconds)}</td>
      <td class="num">\${row.deviceReboots.length}</td>
      <td class="num">\${row.controllerReboots.length}</td>
      <td class="num">\${row.socketDisconnects.length}</td>
    </tr>
    <tr class="detail-row hidden" id="row-\${id}"><td colspan="\${colCount}"><div class="detail-wrap">\${detailTableHtml(row)}</div></td></tr>\`;
}

function attachRowToggle(container) {
  container.querySelectorAll('tr.feeder-row').forEach(tr => {
    tr.addEventListener('click', () => {
      const detail = document.getElementById('row-' + tr.dataset.target);
      if (detail) detail.classList.toggle('hidden');
    });
  });
}

function renderGrouped(rows) {
  const bySector = new Map();
  for (const r of rows) {
    if (!bySector.has(r.sectorId)) bySector.set(r.sectorId, { name: r.sectorName, ponds: new Map() });
    const sec = bySector.get(r.sectorId);
    if (!sec.ponds.has(r.pondId)) sec.ponds.set(r.pondId, { name: r.pondName, rows: [] });
    sec.ponds.get(r.pondId).rows.push(r);
  }
  const sectorEntries = [...bySector.values()].sort((a, b) => a.name.localeCompare(b.name));
  const container = document.getElementById('grouped-view');
  if (sectorEntries.length === 0) {
    container.innerHTML = '<div class="empty-note">No feeders match the current filters.</div>';
    return;
  }
  container.innerHTML = sectorEntries.map((sec, si) => {
    const ponds = [...sec.ponds.values()].sort((a, b) => a.name.localeCompare(b.name));
    const body = ponds.map(pond => \`
      <div class="pond-header">\${esc(pond.name)}</div>
      <table>
        <thead><tr><th>Pond</th><th>Feeder location</th><th>Device ID</th><th class="num">Offline events</th><th class="num">Offline duration</th><th class="num">Device reboots</th><th class="num">Controller reboots</th><th class="num">Socket disconnects</th></tr></thead>
        <tbody>\${pond.rows.map(r => feederRowHtml(r, 'g' + si)).join('')}</tbody>
      </table>\`).join('');
    return \`<div class="sector-section">
      <div class="sector-header" data-sector="\${si}"><span class="chev">&#9660;</span>\${esc(sec.name)} <span style="color:var(--text-muted);font-weight:400;font-size:12px">(\${ponds.reduce((s,p)=>s+p.rows.length,0)} feeders)</span></div>
      <div class="sector-body" id="sector-body-\${si}">\${body}</div>
    </div>\`;
  }).join('');

  container.querySelectorAll('.sector-header').forEach(h => {
    h.addEventListener('click', () => {
      h.classList.toggle('collapsed');
      document.getElementById('sector-body-' + h.dataset.sector).classList.toggle('hidden');
    });
  });
  attachRowToggle(container);
}

let sortState = { key: 'totalOfflineSeconds', dir: 'desc' };
const COLUMNS = [
  { key: 'sectorName', label: 'Sector' },
  { key: 'pondName', label: 'Pond' },
  { key: 'feederLocationName', label: 'Feeder location' },
  { key: 'deviceId', label: 'Device ID' },
  { key: 'offlineEventCount', label: 'Offline events', num: true },
  { key: 'totalOfflineSeconds', label: 'Offline duration', num: true },
  { key: 'deviceRebootCount', label: 'Device reboots', num: true },
  { key: 'controllerRebootCount', label: 'Controller reboots', num: true },
  { key: 'socketDisconnectCount', label: 'Socket disconnects', num: true },
];

function renderTable(rows) {
  const withCounts = rows.map(r => ({ ...r, deviceRebootCount: r.deviceReboots.length, controllerRebootCount: r.controllerReboots.length, socketDisconnectCount: r.socketDisconnects.length }));
  withCounts.sort((a, b) => {
    const av = a[sortState.key], bv = b[sortState.key];
    const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
    return sortState.dir === 'asc' ? cmp : -cmp;
  });
  const container = document.getElementById('table-view');
  if (withCounts.length === 0) {
    container.innerHTML = '<div class="empty-note">No feeders match the current filters.</div>';
    return;
  }
  const head = COLUMNS.map(c => {
    const arrow = sortState.key === c.key ? (sortState.dir === 'asc' ? '&#9650;' : '&#9660;') : '';
    return \`<th class="sortable\${c.num ? ' num' : ''}" data-key="\${c.key}">\${c.label}<span class="arrow">\${arrow}</span></th>\`;
  }).join('');
  const body = withCounts.map(r => feederRowHtml(r, 't', true)).join('');
  container.innerHTML = \`<table><thead><tr>\${head}</tr></thead><tbody>\${body}</tbody></table>\`;
  container.querySelectorAll('th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.key;
      if (sortState.key === key) sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
      else sortState = { key, dir: 'desc' };
      renderTable(filteredRows());
    });
  });
  attachRowToggle(container);
}

function renderAll() {
  const rows = filteredRows();
  renderTiles(rows);
  renderSectorKpis(rows);
  renderChart(rows);
  renderGrouped(rows);
  renderTable(rows);
}

['f-sector', 'f-search', 'f-offline', 'f-dreboot', 'f-creboot', 'f-socket'].forEach(id => {
  document.getElementById(id).addEventListener('input', renderAll);
});

document.getElementById('btn-grouped').addEventListener('click', () => {
  document.getElementById('btn-grouped').classList.add('active');
  document.getElementById('btn-table').classList.remove('active');
  document.getElementById('grouped-view').classList.remove('hidden');
  document.getElementById('table-view').classList.add('hidden');
});
document.getElementById('btn-table').addEventListener('click', () => {
  document.getElementById('btn-table').classList.add('active');
  document.getElementById('btn-grouped').classList.remove('active');
  document.getElementById('table-view').classList.remove('hidden');
  document.getElementById('grouped-view').classList.add('hidden');
});

renderAll();
</script>
</body>
</html>`;
}
