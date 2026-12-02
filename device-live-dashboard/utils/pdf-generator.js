export function generateVoucherHTML(voucherData, items) {
    const { voucher } = voucherData;

    const formatDateOnly = (value) => {
        if (!value) return "";
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return value;
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    const totalQuantity = items.reduce(
        (sum, item) => sum + (item.total_net_qty || 0),
        0
    );

    const html = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>Finished Product Voucher</title>

<style>
body {
    font-family: Arial, sans-serif;
    margin: 15px;
    font-size: 12px;
    color: #000;
}

@page {
    size: A4;
    margin: 12px;
}

/* ================= JAZADCO LOGO ================= */

.jazadco-logo {
    display: flex;
    align-items: center;
    gap: 12px;
}

.jazadco-symbol-box {
    width: 46px;
    height: 46px;
    border: 4px solid #2e4fa3;
    position: relative;
}

/* ✅ CORRECT TOP-RIGHT Γ SYMBOL */
.jazadco-symbol-inner {
    position: absolute;
    width: 20px;
    height: 20px;
    border-right: 5px solid #2e4fa3;
    border-top: 5px solid #2e4fa3;
    top: 6px;
    right: 6px;
}

/* ✅ TEXT HEIGHT MATCHED TO SQUARE */
.jazadco-text-block {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 46px;
    line-height: 1;
    text-align: right;
}

.jazadco-text-block {
    width: 120px;            /* ✅ SAME fixed width for both */
    text-align: center;     /* ✅ centers both perfectly */
}

.jazadco-ar {
    font-size: 22px;
    font-weight: bold;
    color: #2e4fa3;
    margin: 0;
    padding: 0;
    line-height: 1.05;
    display: block;         /* ✅ forces full-width usage */
}

.jazadco-en {
    font-size: 14px;
    font-weight: bold;
    letter-spacing: 1px;
    margin-top: 2px;
    display: block;         /* ✅ forces same width */
}

.company-top {
    font-size: 12px;
    margin-bottom: 4px;
}

/* ================= HEADER ================= */

.header-main {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 3px solid #333;
    padding-bottom: 8px;
    margin-bottom: 18px;
}

.header-center {
    text-align: center;
    flex: 1;
}

.header-title {
    font-size: 15px;
    font-weight: bold;
}

.header-sub {
    font-size: 13px;
    margin-top: 3px;
    font-weight: bold;
}

.header-meta {
    margin-top: 6px;
    font-size: 12px;
    display: flex;
    justify-content: center;
    gap: 40px;
}

/* ================= INFO ================= */

.voucher-info {
    display: flex;
    justify-content: space-between;
    margin-bottom: 15px;
}

.info-section {
    width: 32%;
}

.info-row {
    display: flex;
    margin-bottom: 6px;
}

.info-label {
    width: 110px;
    font-weight: bold;
}

.info-value {
    flex: 1;
    border-bottom: 1px solid #999;
}

/* ================= TABLE ================= */

table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 12px;
}

th, td {
    border: 1px solid #000;
    padding: 5px;
    text-align: center;
    font-size: 11px;
}

th {
    background: #f1f1f1;
}

/* ================= TOTALS ================= */

.totals-section {
    display: flex;
    justify-content: space-between;
    margin-bottom: 12px;
}

.totals-box {
    border: 1px solid #000;
    width: 32%;
    padding: 6px;
    text-align: center;
    font-weight: bold;
}

/* ================= WORDS ================= */

.words-box {
    border: 1px solid #000;
    padding: 6px;
    margin-bottom: 12px;
}

/* ================= COMMENTS ================= */

.comment-row {
    display: flex;
    margin-bottom: 6px;
}

.comment-label {
    width: 25px;
    font-weight: bold;
}

.comment-value {
    flex: 1;
    border-bottom: 1px solid #999;
}

/* ================= SIGNATURE ================= */

.signatures {
    display: flex;
    justify-content: space-between;
    margin-top: 35px;
}

.sign-box {
    width: 30%;
    text-align: center;
}

.sign-line {
    border-bottom: 1px solid #000;
    height: 35px;
    margin-bottom: 5px;
}
</style>
</head>

<body>

<!-- ================= HEADER ================= -->
<div class="header-main">

    <div>
        <div class="company-top">Jazan Development & Investment Co.</div>

        <div class="jazadco-logo">
            <div class="jazadco-text-block">
                <div class="jazadco-ar">جازادكو</div>
                <div class="jazadco-en">JAZADCO</div>
            </div>

            <div class="jazadco-symbol-box">
                <div class="jazadco-symbol-inner"></div>
            </div>
        </div>
    </div>

    <div class="header-center">
        <div class="header-title">JAZDCO SHRIMP FARM PRODUCT AL-SAWARMAH</div>
        <div class="header-sub">FINISH PRODUCT VOUCHER</div>

        <div class="header-meta">
            <div><b>${voucher.voucher_no || '7549'}</b></div>
            <div>Production Date: ${formatDateOnly(voucher.production_date)}</div>
        </div>
    </div>

</div>

<!-- ================= INFO ================= -->
<div class="voucher-info">
    <div class="info-section">
        <div class="info-row"><div class="info-label">Package Type</div><div class="info-value">${voucher.package_type || ''}</div></div>
        <div class="info-row"><div class="info-label">From</div><div class="info-value">${voucher.from_location_name || voucher.from_location || ''}</div></div>
        <div class="info-row"><div class="info-label">Run No</div><div class="info-value">${voucher.run_no || ''}</div></div>
    </div>

    <div class="info-section">
        <div class="info-row"><div class="info-label">Production Type</div><div class="info-value">${voucher.production_type || ''}</div></div>
        <div class="info-row"><div class="info-label">To</div><div class="info-value">${voucher.to_location_name || voucher.to_location || ''}</div></div>
        <div class="info-row"><div class="info-label">Farm / Pond</div><div class="info-value">${voucher.farm_pond_no || ''}</div></div>
    </div>

    <div class="info-section">
        <div class="info-row"><div class="info-label">Lot</div><div class="info-value">${voucher.lot || ''}</div></div>
        <div class="info-row"><div class="info-label">Harvested On</div><div class="info-value">${formatDateOnly(voucher.harvested_on)}</div></div>
        <div class="info-row"><div class="info-label">D/N No</div><div class="info-value">${voucher.dn_no || ''}</div></div>
    </div>
</div>

<!-- ================= TABLE ================= -->
<table>
<thead>
<tr>
    <th>S.No</th>
    <th>Item Code</th>
    <th>Pack Type</th>
    <th>Filling Wt</th>
    <th>Count/KG</th>
    <th>Boxes</th>
    <th>Net/KG</th>
    <th>Total Net</th>
</tr>
</thead>

<tbody>
${(() => {
            const minRows = 6;

            const rows = items.map((item, i) => `
        <tr>
            <td>${i + 1}</td>
            <td>${item.item_code || ''}</td>
            <td>${item.product_pack_type || ''}</td>
            <td>${item.filling_weight_kg || ''}</td>
            <td>${item.count_per_kg || ''}${item.quality ? ` / ${item.quality}` : ''}</td>
            <td>${item.no_of_boxes || ''}</td>
            <td>${item.net_qty_per_box || ''}</td>
            <td>${item.total_net_qty || ''}</td>
        </tr>
    `).join('');

            const emptyRows =
                items.length < minRows
                    ? Array.from({ length: minRows - items.length }).map((_, i) => `
                <tr>
                    <td>${items.length + i + 1}</td>
                    <td></td><td></td><td></td><td></td><td></td><td></td><td></td>
                </tr>
            `).join('')
                    : '';

            return rows + emptyRows;
        })()}
</tbody>
</table>

<!-- ================= TOTALS ================= -->
<div class="totals-section">
    <div class="totals-box">Total KGs: ${totalQuantity}</div>
    <div class="totals-box">Gross: ${voucher.total_gross_weight || ''}</div>
    <div class="totals-box">Net: ${voucher.total_net_weight || totalQuantity}</div>
</div>

<!-- ================= WORDS ================= -->
<div class="words-box">
    Total Net Quantity in Words: ${voucher.total_quantity_in_words || ''}
</div>

<!-- ================= COMMENTS ================= -->
<div class="comment-row"><div class="comment-label">1.</div><div class="comment-value">${voucher.comment1 || ''}</div></div>
<div class="comment-row"><div class="comment-label">2.</div><div class="comment-value">${voucher.comment2 || ''}</div></div>
<div class="comment-row"><div class="comment-label">3.</div><div class="comment-value">${voucher.comment3 || ''}</div></div>

<!-- ================= SIGNATURE ================= -->
<div class="signatures">
    <div class="sign-box">
        <div class="sign-line"></div>
        Prepared By
    </div>
    <div class="sign-box">
        <div class="sign-line"></div>
        Received By
    </div>
    <div class="sign-box">
        <div class="sign-line"></div>
        Approved By
    </div>
</div>

</body>
</html>
`;

    return html;
}


export function generatePrintableVoucherHTML(voucherData, items) {
    const baseHTML = generateVoucherHTML(voucherData, items);

    // Add print functionality and instructions
    const printableHTML = baseHTML.replace(
        '</head>',
        `
        <script>
            function printVoucher() {
                window.print();
            }
        </script>
        </head>`
    ).replace(
        '<body>',
        `<body>
        <div class="no-print" style="background: #e3f2fd; padding: 15px; margin-bottom: 20px; border-radius: 4px; text-align: center;">
            <h3 style="margin: 0 0 10px 0; color: #1976d2;">Voucher Ready for Print/PDF</h3>
            <p style="margin: 0 0 15px 0;">Click the button below to print or save as PDF using your browser.</p>
            <button onclick="printVoucher()" style="background: #1976d2; color: white; border: none; padding: 10px 20px; border-radius: 4px; cursor: pointer; font-size: 14px;">
                🖨️ Print / Save as PDF
            </button>
            <p style="margin: 15px 0 0 0; font-size: 12px; color: #666;">
                <strong>Tip:</strong> In the print dialog, select "Save as PDF" as your destination.
            </p>
        </div>`
    );

    return printableHTML;
}
export async function generateVoucherPDF(voucherData, items) {
    console.log('[PDF] Starting PDF generation using browser pool...');
    const startTime = Date.now();

    let browser;
    try {
        // Import browser pool
        const browserPool = (await import('./puppeteer-pool.js')).default;

        // Generate HTML content
        const htmlContent = generateVoucherHTML(voucherData, items);

        // Acquire browser from pool (reuses existing instance)
        browser = await browserPool.acquire();
        console.log(`[PDF] Browser acquired in ${Date.now() - startTime}ms`);

        const page = await browser.newPage();

        // Set content with optimized settings
        await page.setContent(htmlContent, {
            waitUntil: 'domcontentloaded',
            timeout: 15000
        });

        // Generate PDF
        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '20px', right: '20px', bottom: '20px', left: '20px' }
        });

        // Close page (but not browser - it goes back to pool)
        await page.close();

        // Release browser back to pool
        await browserPool.release(browser);

        const totalTime = Date.now() - startTime;
        console.log(`[PDF] PDF generated successfully in ${totalTime}ms`);

        // Return base64 encoded PDF
        return Buffer.from(pdfBuffer).toString('base64');

    } catch (error) {
        console.error('[PDF] Error generating PDF with Puppeteer:', error);

        // Release browser back to pool even on error
        if (browser) {
            try {
                const browserPool = (await import('./puppeteer-pool.js')).default;
                await browserPool.release(browser);
            } catch (releaseError) {
                console.error('[PDF] Error releasing browser:', releaseError);
            }
        }

        console.log('[PDF] Falling back to printable HTML...');

        const printableHTML = generatePrintableVoucherHTML(voucherData, items);

        // Return base64 encoded HTML as fallback
        return Buffer.from(printableHTML, 'utf8').toString('base64');
    }
}


