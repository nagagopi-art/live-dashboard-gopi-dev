// Build HTML for Shawarma cold store issue voucher (chilled/frozen)
export function generateShawarmaVoucherHTML(voucher, items = []) {
    const totalBoxes = items.reduce((s, x) => s + Number(x.no_of_boxes || 0), 0);
    const totalNet = items.reduce((s, x) => s + Number(x.total_net_qty || 0), 0);

    const formatDateOnly = (value) => {
        if (!value) return "";
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return value;
        // Use local date components to avoid timezone conversion
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    const isChilled = String(voucher.package_type || '').toLowerCase() === 'chilled';

    if (isChilled) {
        const th = (text) => `<th style="border:1px solid #0f2e78;padding:6px;font-size:11px;background:#e8eefc;color:#0f2e78;text-align:center;">${text}</th>`;
        const td = (text) => `<td style="border:1px solid #0f2e78;padding:6px;font-size:11px;text-align:center;">${text ?? ""}</td>`;
        const rowMarkup = items.map((item, i) => `
            <tr>
                ${td(item.s_no || i + 1)}
                ${td(item.item_code)}
                ${td("")}
                ${td(item.product_name)}
                ${td(item.filling_weight)}
                ${td(item.no_of_boxes)}
                ${td(item.total_net_qty)}
                ${td(item.remarks || "")}
            </tr>
        `).join("");
        const emptyCount = Math.max(0, 6 - items.length);
        const emptyRows = Array.from({ length: emptyCount }).map(() => `
            <tr>
                ${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}
            </tr>
        `).join("");
        const rows = `${rowMarkup}${emptyRows}`;

        return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
    body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 12px; margin: 14px; color: #0b1f4f; }
    @page { size: A4; margin: 12px; }
    h1 { margin: 0; font-size: 16px; letter-spacing: 0.3px; }
    .muted { color: #13316a; font-weight: 600; }
    .header { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #0f2e78; padding-bottom:6px; margin-bottom:8px; }
    .header .block { font-size: 11px; line-height:1.5; }
    .title-wrap { text-align:center; margin-bottom:6px; }
    .title-wrap .sub { font-size:13px; font-weight:600; letter-spacing:0.4px; }
    .meta { display:flex; justify-content:space-between; gap:10px; margin-bottom:6px; font-size:11px; }
    .meta .cell { flex:1; border:1px solid #0f2e78; padding:6px; }
    .label { font-weight:700; }
    table { width:100%; border-collapse:collapse; margin-top:4px; }
    .row-line { border-bottom:1px solid #0f2e78; padding:4px 0; }
    .footer { margin-top:12px; font-size:11px; }
    .footer .line { display:flex; gap:10px; margin-bottom:6px; }
    .footer .line div { flex:1; border-bottom:1px solid #0f2e78; padding:4px 2px; }
</style>
</head>
<body>
    <div class="header">
        <div class="block">
            <div style="font-weight:700;">JAZAN DEVELOPMENT & INVESTMENT CO.</div>
            <div>Shrimp Farm Al-Sawarmah</div>
            <div>Tel: 0173299510 (Extn. 4201 & 4203)</div>
        </div>
        <div class="block" style="text-align:right;">
            <div style="font-weight:700;">شركة جازان للتنمية والاستثمار</div>
            <div>مشروع استزراع الروبيان بالسوايرمة</div>
            <div style="font-size:10px;">(4203 & 4201) تحويلة 0173299510</div>
        </div>
    </div>

    <div class="title-wrap">
        <h1>Finished Goods Store Issue Voucher</h1>
        <div class="sub">${(voucher.customer_name || '').toUpperCase()}</div>
    </div>

    <div class="meta">
        <div class="cell"><span class="label">Date:</span> ${formatDateOnly(voucher.issue_date)}</div>
        <div class="cell"><span class="label">Sl. No.:</span> ${voucher.voucher_no || ''}</div>
    </div>

    <div class="row-line"><span class="label">Following Products Issued To:</span> ${voucher.customer_name || ''}</div>
    <div class="row-line"><span class="label">Desnt. & Mobile No.:</span> ${voucher.destination || ''} ${voucher.mobile_no ? ` / ${voucher.mobile_no}` : ''}</div>

    <table>
        <thead>
            <tr>
                ${th("SN")}
                ${th("Item Code")}
                ${th("Batch No.")}
                ${th("Product Name")}
                ${th("Packing Wt.")}
                ${th("Cartons / Boxes")}
                ${th("KGs")}
                ${th("Remarks")}
            </tr>
        </thead>
        <tbody>
            ${rows || `<tr>${Array.from({length:8}).map(()=>'<td style="border:1px solid #0f2e78;padding:10px;height:18px;"></td>').join('')}</tr>`}
            <tr>
                <td colspan="5" style="border:1px solid #0f2e78;padding:6px;font-weight:700;text-align:right;">Total</td>
                <td style="border:1px solid #0f2e78;padding:6px;font-weight:700;text-align:center;">${totalBoxes}</td>
                <td style="border:1px solid #0f2e78;padding:6px;font-weight:700;text-align:center;">${totalNet}</td>
                <td style="border:1px solid #0f2e78;"></td>
            </tr>
        </tbody>
    </table>

    <div class="footer">
        <div class="line">
            <div><span class="label">Name of Driver:</span> ${voucher.driver_name || ''}</div>
            <div><span class="label">Vehicle No.:</span> ${voucher.plate_no || ''}</div>
        </div>
        <div class="line">
            <div><span class="label">Mobile No.:</span> ${voucher.driver_mobile || ''}</div>
            <div><span class="label">Signature:</span> ${voucher.driver_signature || ''}</div>
        </div>
        <div class="line" style="justify-content:space-between;">
            <div style="border:none;text-align:left;">Store Supervisor</div>
            <div style="border:none;text-align:right;">المستلم</div>
        </div>
    </div>
</body>
</html>`;
    }

    // Default layout (frozen/other)
    const infoRow = (label, value) => `
        <div style="display:flex;gap:6px;margin-bottom:6px;">
            <div style="width:150px;font-weight:600;">${label}</div>
            <div style="flex:1;border-bottom:1px solid #999;">${value ?? "-"}</div>
        </div>`;

    const th = (text) => `<th style="border:1px solid #000;padding:6px;font-size:11px;background:#f4f4f4;">${text}</th>`;
    const td = (text) => `<td style="border:1px solid #000;padding:5px;font-size:11px;text-align:center;">${text ?? ""}</td>`;

    const rowMarkup = items.map((item, i) => `
        <tr>
            ${td(item.s_no || i + 1)}
            ${td(item.item_code)}
            ${td(item.lot_no)}
            ${td(item.fpv_no)}
            ${td(item.product_name)}
            ${td(item.filling_weight)}
            ${td(item.count_per_kg)}
            ${td(item.no_of_boxes)}
            ${td(item.net_qty_per_box)}
            ${td(item.total_net_qty)}
        </tr>
    `).join("");
    const emptyCountDefault = Math.max(0, 6 - items.length);
    const emptyRowsDefault = Array.from({ length: emptyCountDefault }).map(() => `
        <tr>
            ${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}${td("")}
        </tr>
    `).join("");
    const rows = `${rowMarkup}${emptyRowsDefault}`;

    const html = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
body { font-family: Arial, sans-serif; font-size: 12px; margin: 12px; color: #000; }
@page { size: A4; margin: 12px; }
.section { margin-bottom: 12px; }
table { width: 100%; border-collapse: collapse; }

/* JAZADCO logo styles (reused from pdf-generator) */
.jazadco-header { display:flex; align-items:center; gap:14px; margin-bottom:10px; }
.jazadco-logo { display:flex; align-items:center; gap:12px; flex:0; }
.jazadco-symbol-box { width:46px; height:46px; border:4px solid #2e4fa3; position:relative; }
.jazadco-symbol-inner { position:absolute; width:20px; height:20px; border-right:5px solid #2e4fa3; border-top:5px solid #2e4fa3; top:6px; right:6px; }
.jazadco-text-block { display:flex; flex-direction:column; justify-content:center; height:46px; line-height:1; text-align:center; width:120px; }
.jazadco-ar { font-size:22px; font-weight:bold; color:#2e4fa3; margin:0; padding:0; line-height:1.05; display:block; }
.jazadco-en { font-size:14px; font-weight:bold; letter-spacing:1px; margin-top:2px; display:block; }
.jazadco-header-text { display:flex; flex-direction:column; gap:2px; flex:1; text-align:center; }
.jazadco-header-text .main { font-size:13px; font-weight:700; letter-spacing:0.5px; }
.jazadco-header-text .sub { font-size:11px; font-weight:700; padding-top:2px; }
.header-box { border:2px solid #2e4fa3; padding:10px; margin-bottom:12px; }
.header-meta { display:flex; justify-content:space-between; margin-top:6px; font-size:11px; font-weight:600; }
.header-meta .right { text-align:right; }
</style>
</head>
<body>

<div class="header-box">
    <div class="jazadco-header">
        <div class="jazadco-logo">
            <div class="jazadco-text-block">
                <div class="jazadco-ar">جازادكو</div>
                <div class="jazadco-en">JAZADCO</div>
            </div>
            <div class="jazadco-symbol-box">
                <div class="jazadco-symbol-inner"></div>
            </div>
        </div>
        <div class="jazadco-header-text">
            <div class="main">JAZADCO SHRIMP FARM PROJECT AL-SAWARMAH</div>
            <div class="sub">TRANSFER VOUCHER</div>
        </div>
    </div>
    <div class="header-meta">
        <div>Date: ${formatDateOnly(voucher.issue_date)}</div>
    </div>
</div>

<div class="section" style="display:flex; gap:16px;">
    <div style="flex:1;">
        ${infoRow("Voucher No", voucher.voucher_no)}
        ${infoRow("Issue Date", formatDateOnly(voucher.issue_date))}
        ${infoRow("From Store", voucher.from_store_name || voucher.from_store_id)}
    </div>
    <div style="flex:1;">
        ${infoRow("To Store", voucher.to_store_name || voucher.to_store_id)}
        ${infoRow("Run No", voucher.run_no)}
    </div>
</div>

<div class="section">
    <table>
        <thead>
            <tr>
                ${th("S. No.")}
                ${th("Item Code")}
                ${th("LOT")}
                ${th("F.P.V. No.")}
                ${th("Product Name")}
                ${th("Filling Wt. (Kg)")}
                ${th("Count per Kg")}
                ${th("No of Boxes / Slabs")}
                ${th("Net Qty (kg) per Box")}
                ${th("Total Net Qty (kg)")}
            </tr>
        </thead>
        <tbody>
            ${rows}
        </tbody>
    </table>
</div>

<div class="section" style="display:flex;gap:12px;">
    <div style="flex:1;border:1px solid #000;padding:6px;font-weight:600;">Total Boxes / Slabs: ${totalBoxes}</div>
    <div style="flex:1;border:1px solid #000;padding:6px;font-weight:600;">Gross Wt: ${voucher.gross_weight ?? ""}</div>
    <div style="flex:1;border:1px solid #000;padding:6px;font-weight:600;">Net Wt: ${voucher.net_weight ?? totalNet}</div>
</div>

<div class="section" style="border:1px solid #000;padding:8px;">
    <div style="font-weight:600;margin-bottom:6px;">Total Net Quantities (Kgs) In Words</div>
    <div>${voucher.total_qty_in_words || ""}</div>
</div>

<div class="section">
    <table style="margin-bottom:0;">
        <thead>
            <tr>
                <th colspan="5" style="border:1px solid #000;padding:6px;font-weight:700;text-align:center;background:#f5f5f5;">PARTICULARS OF THE TRUCK</th>
            </tr>
        </thead>
        <tbody>
            <tr>
                <td style="border:1px solid #000;padding:6px;font-weight:600;width:12%;">Plate No.</td>
                <td style="border:1px solid #000;padding:6px;font-weight:600;width:12%;">Dep. Time</td>
                <td colspan="3" style="border:1px solid #000;padding:6px;font-weight:600;text-align:center;">Details of the Driver</td>
            </tr>
            <tr>
                <td style="border:1px solid #000;padding:6px;height:40px;" rowspan="2">${voucher.plate_no || ""}</td>
                <td style="border:1px solid #000;padding:6px;" rowspan="2">${voucher.departure_time || ""}</td>
                <td style="border:1px solid #000;padding:6px;font-weight:600;width:25%;">Name</td>
                <td style="border:1px solid #000;padding:6px;font-weight:600;width:25%;">Emp. / ID No</td>
                <td style="border:1px solid #000;padding:6px;font-weight:600;width:26%;">Signature</td>
            </tr>
            <tr>
                <td style="border:1px solid #000;padding:6px;height:40px;">${voucher.driver_name || ""}</td>
                <td style="border:1px solid #000;padding:6px;">${voucher.driver_emp_id || ""}</td>
                <td style="border:1px solid #000;padding:6px;">${voucher.driver_signature || ""}</td>
            </tr>
        </tbody>
    </table>
</div>

<div class="section" style="display:flex;gap:12px;margin-top:20px;">
    <div style="flex:1;text-align:center;">
        <div style="font-weight:600;margin-bottom:40px;">Prepared By</div>
        <div style="border-top:1px solid #000;padding-top:6px;">${voucher.prepared_by || ""}</div>
    </div>
    <div style="flex:1;text-align:center;">
        <div style="font-weight:600;margin-bottom:40px;">Received By</div>
        <div style="border-top:1px solid #000;padding-top:6px;">${voucher.receiver_name || ""}</div>
    </div>
    <div style="flex:1;text-align:center;">
        <div style="font-weight:600;margin-bottom:40px;">Approved By</div>
        <div style="border-top:1px solid #000;padding-top:6px;">${voucher.approved_by || ""}</div>
    </div>
</div>

</body>
</html>
`;

    return html;
}

// Generate PDF (base64) using puppeteer pool, with HTML fallback
export async function generateShawarmaVoucherPDF(voucher, items = []) {
    const htmlContent = generateShawarmaVoucherHTML(voucher, items);
    const t0 = Date.now();
    let browser;
    try {
        const browserPool = (await import('./puppeteer-pool.js')).default;
        browser = await browserPool.acquire();
        const tAcquire = Date.now();

        const page = await browser.newPage();
        const tPage = Date.now();
        await page.setContent(htmlContent, {
            waitUntil: 'domcontentloaded',
            timeout: 15000
        });
        const tContent = Date.now();

        const pdfBuffer = Buffer.from(await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '20px', right: '20px', bottom: '20px', left: '20px' }
        }));
        const tPdf = Date.now();

        await page.close();
        await browserPool.release(browser);
        const tClose = Date.now();

        const base64 = Buffer.from(pdfBuffer).toString('base64');
        const isPdf = pdfBuffer.slice(0, 4).toString('ascii') === '%PDF';
        if (!isPdf) {
            const headerPreview = pdfBuffer.slice(0, 80).toString('ascii');
            console.error('[PDF] Invalid PDF header preview:', headerPreview);
            throw new Error('Generated content is not PDF (missing %PDF header)');
        }

        console.log('[PDF][shawarma] timings ms', {
            total: tClose - t0,
            acquire: tAcquire - t0,
            newPage: tPage - tAcquire,
            setContent: tContent - tPage,
            pdf: tPdf - tContent,
            cleanup: tClose - tPdf
        });
        return { data: base64, isPdf: true };
    } catch (error) {
        console.error('[PDF] Error generating Shawarma voucher PDF:', error);
        if (browser) {
            try {
                const browserPool = (await import('./puppeteer-pool.js')).default;
                await browserPool.release(browser);
            } catch (releaseError) {
                console.error('[PDF] Error releasing browser:', releaseError);
            }
        }

        // Propagate error to caller; they can decide fallback or error response
        throw error;
    }
}
