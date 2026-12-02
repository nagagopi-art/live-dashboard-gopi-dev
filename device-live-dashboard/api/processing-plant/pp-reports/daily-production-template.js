const MONTHS_LONG = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const fmtKg = (v, { blankIfZero = false } = {}) => {
    const n = Number(v) || 0;
    if (n === 0 && blankIfZero) return '';
    return Math.round(n).toLocaleString('en-IN');
};

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const escMultiline = (s) => esc(s).replace(/\r?\n/g, '<br>');

export const monthTitle = (month) => {
    const [y, m] = month.split('-');
    return `${MONTHS_LONG[Number(m) - 1]} ${y}`;
};
// generatedAtLabel is accepted but no longer rendered - the header block was
// removed. Kept in the signature so callers do not need changing.
export const buildDailyProductionHtml = ({ data }) => {
    const rows = data.rows || [];
    const mt = data.monthTotal;
    const sc = data.shiftConfig;

    const bodyRows = rows.map((r) => {
        const classes = [];
        const isZeroDay = r.total.grossTotal === 0;
        if (isZeroDay) classes.push('zero-row');
        if (r.aggregated === false) classes.push('missing-row');

        const flag = r.aggregated === false
            ? '<span class="flag flag-missing" title="not yet aggregated">no data</span>'
            : '';

        const cfg = r.shiftWindows || { day: sc.day, night: sc.night };

        return `
        <tr class="${classes.join(' ')}">
            <td class="c">${r.sNo}</td>
            <td class="cfg">
              <span class="cfg-d">${esc(cfg.day.start)}&ndash;${esc(cfg.day.end)}</span><br>
              <span class="cfg-n">${esc(cfg.night.start)}&ndash;${esc(cfg.night.end)}</span>
            </td>
            <td class="d">${esc(r.dateLabel)}</td>
            <td class="n">${fmtKg(r.day.fresh, { blankIfZero: true })}</td>
            <td class="n">${fmtKg(r.day.frozen, { blankIfZero: true })}</td>
            <td class="n b">${fmtKg(r.day.total, { blankIfZero: !isZeroDay })}</td>
            <td class="n">${fmtKg(r.night.fresh, { blankIfZero: true })}</td>
            <td class="n">${fmtKg(r.night.frozen, { blankIfZero: true })}</td>
            <td class="n b">${fmtKg(r.night.total, { blankIfZero: !isZeroDay })}</td>
            <td class="n">${fmtKg(r.total.fresh, { blankIfZero: !isZeroDay })}</td>
            <td class="n">${fmtKg(r.total.frozen, { blankIfZero: !isZeroDay })}</td>
            <td class="n gross">${fmtKg(r.total.grossTotal)}</td>
            <td class="rm">${escMultiline(r.remark)}${flag}</td>
        </tr>`;
    }).join('');


    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  @page { size: A4 landscape; margin: 10mm; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
    color: #12232e; background: #fff; margin: 0; font-size: 9.5px;
  }
  .head { margin-bottom: 6px; }
  h1 { font-size: 15px; margin: 0; letter-spacing: .2px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #9fb3c2; padding: 3px 4px; vertical-align: middle; }
  thead th {
    background: #00b0f0; color: #fff; font-weight: 700; text-align: center;
    font-size: 9px; line-height: 1.25;
  }
  thead tr.grp th { background: #0098d1; }
  tbody td { background: #fff; }
  tbody tr:nth-child(even) td { background: #f6f9fb; }
  td.c { text-align: center; width: 26px; }
  td.d { text-align: center; width: 56px; white-space: nowrap; }
  td.tm { text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; color: #4a6572; font-size: 9px; }
  /* Configured windows: the day line sits above the night line, dimmer than the
     tonnages so it reads as reference rather than data. */
  td.cfg { text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 8px; line-height: 1.45; }
  td.cfg .cfg-d { color: #2c6b8f; }
  td.cfg .cfg-n { color: #7a5a2f; }
  td.n { text-align: right; font-variant-numeric: tabular-nums; }
  td.b { font-weight: 600; }
  td.gross { font-weight: 700; background: #e9f2d9 !important; }
  td.rm { font-size: 8.5px; line-height: 1.3; color: #24404f; }
  tr.zero-row td { background: #eef3e4 !important; }
  tr.zero-row td.gross { background: #dfe9cc !important; }
  tr.missing-row td.d { color: #b06000; }
  .flag { display: inline-block; margin-left: 4px; padding: 0 3px; border-radius: 2px; font-size: 7.5px; font-weight: 700; }
  .flag-missing { background: #ffe0cc; color: #a34500; }
  /* Totals row - !important beats the tbody zebra striping. */
  tr.total-row td {
    background: #d7e9f7 !important; font-weight: 700; border-top: 2px solid #4a7a9b;
    text-align: right; font-variant-numeric: tabular-nums;
  }
  tr.total-row td.lbl { text-align: center; }
  tr.total-row td.gross { background: #cfe0b4 !important; }

  /* Print behaviour: repeat the header on each page, never split a row across
     pages, and keep the totals row attached to the rows above it. */
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  tr.total-row { page-break-before: avoid; break-before: avoid; }
</style>
</head>
<body>
  <div class="head">
    <h1>Monthly Production Report &mdash; ${esc(monthTitle(data.month))}</h1>
  </div>

  <table>
    <colgroup>
      <col style="width:26px"><col style="width:62px"><col style="width:56px">
      <col span="3"><col span="3"><col span="3">
      <col style="width:210px">
    </colgroup>
    <thead>
      <tr class="grp">
        <th rowspan="2">S.no</th>
        <th rowspan="2">Shift<br>Timings</th>
        <th rowspan="2">Date</th>
        <th colspan="3">Day Shift Quantity</th>
        <th colspan="3">Night Shift Quantity</th>
        <th colspan="3">Total Qty &mdash; Day &amp; Night</th>
        <th rowspan="2">Remarks</th>
      </tr>
      <tr>
        <th>Fresh<br>( kg )</th><th>Frozen<br>( kg )</th><th>TOTAL<br>( kg )</th>
        <th>Fresh<br>( kg )</th><th>Frozen<br>( kg )</th><th>TOTAL<br>( kg )</th>
        <th>Fresh<br>( kg )</th><th>Frozen<br>( kg )</th><th>GROSS<br>TOTAL ( kg )</th>
      </tr>
    </thead>
    <tbody>
      ${bodyRows || '<tr><td colspan="13" style="text-align:center;padding:14px">No data for this month</td></tr>'}
      <!-- The total lives in tbody, not tfoot: browsers repeat tfoot on every
           printed page, which would show a full-month total part-way through. -->
      <tr class="total-row">
        <td class="lbl" colspan="3">MONTH TOTAL</td>
        <td>${fmtKg(mt.day.fresh)}</td>
        <td>${fmtKg(mt.day.frozen)}</td>
        <td>${fmtKg(mt.day.total)}</td>
        <td>${fmtKg(mt.night.fresh)}</td>
        <td>${fmtKg(mt.night.frozen)}</td>
        <td>${fmtKg(mt.night.total)}</td>
        <td>${fmtKg(mt.total.fresh)}</td>
        <td>${fmtKg(mt.total.frozen)}</td>
        <td class="gross">${fmtKg(mt.total.grossTotal)}</td>
        <td></td>
      </tr>
    </tbody>
  </table>

</body>
</html>`;
};

export const renderHtmlToPdfBase64 = async (html) => {
    let browser;
    let browserPool;
    try {
        browserPool = (await import('../../../utils/puppeteer-pool.js')).default;
        browser = await browserPool.acquire();
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });
        const buffer = await page.pdf({
            format: 'A4',
            landscape: true,
            printBackground: true,
            margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' },
        });
        await page.close();
        await browserPool.release(browser);
        return Buffer.from(buffer).toString('base64');
    } catch (error) {
        if (browser && browserPool) {
            try { await browserPool.release(browser); } catch { /* ignore */ }
        }
        throw error;
    }
};
