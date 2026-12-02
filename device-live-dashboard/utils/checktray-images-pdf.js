/**
 * Checktray images PDF report
 *
 * Renders every checktray photo uploaded in a date range as a grid of cards,
 * grouped by module (sector). Each card carries the image plus a caption box
 * with checktray name, pond name and the upload date/time.
 *
 * Pond/sector names live in Neo4j while the images live in Postgres, so the
 * caller fetches both and this module joins them by pondId — the same join
 * workers/cron/checktray-observation-summary-whatsapp.js does.
 */
import { formatInTimeZone } from 'date-fns-tz';

// Thumbnail width requested from the /img/resize proxy. Cards render at ~150px
// wide, so 300px keeps them crisp at print DPI without bloating the PDF.
const THUMB_WIDTH = 300;
const THUMB_QUALITY = 70;

// Originals are ~1MB each, so a few hundred of them must not be fetched all at
// once (nor serially). Tuned for throughput without exhausting sockets.
const FETCH_CONCURRENCY = 12;
const FETCH_TIMEOUT_MS = 20000;

// 1x1 transparent gif — stands in for an image that could not be fetched, so a
// failed thumbnail leaves an empty card instead of a broken-image icon.
const BLANK_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const naturalSort = (a, b) =>
    String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });

// Module = sector name, falling back to the pond name's leading letters
// (pond "H8" -> module "H"). Mirrors moduleKeyFor() in the whatsapp summary cron.
const moduleKeyFor = (sectorName, pondName) => {
    if (sectorName && String(sectorName).trim() !== '') return String(sectorName).trim();
    const m = String(pondName || '').trim().match(/^[A-Za-z]+/);
    return m ? m[0] : String(pondName || '').trim();
};

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Route an image through the resize proxy so the PDF pulls thumbnails instead
 * of full-resolution originals. Falls back to the raw URL when no proxy is
 * configured. Only http(s) URLs are proxied.
 */
const thumbUrl = (imageUrl, resizeBase) => {
    const raw = String(imageUrl || '');
    if (!raw) return '';
    if (!resizeBase) return raw;
    if (!/^https?:\/\//i.test(raw)) return raw;
    return `${resizeBase}?image=${encodeURIComponent(raw)}&width=${THUMB_WIDTH}&format=jpeg&quality=${THUMB_QUALITY}`;
};

/**
 * Fetch every image once, downscale it to thumbnail size and return a
 * pondId+url -> data URI map.
 *
 * Inlining is what makes this report practical: the originals are ~1MB each, so
 * a 250-image report would otherwise pull ~250MB into the renderer and depend on
 * the /img/resize proxy being up. Downscaling here keeps the PDF a few MB and
 * makes the render independent of that service.
 *
 * Failures are non-fatal — a missing image becomes a blank card.
 */
export const inlineThumbnails = async (images) => {
    const [{ default: fetch }, { default: sharp }] = await Promise.all([
        import('node-fetch'),
        import('sharp'),
    ]);

    const urls = [...new Set((images || []).map(i => i.imageUrl).filter(Boolean))];
    const byUrl = new Map();
    let failed = 0;

    const fetchOne = async (url) => {
        try {
            if (/^data:/i.test(url)) { byUrl.set(url, url); return; }

            const res = await fetch(url, { timeout: FETCH_TIMEOUT_MS });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);

            const input = Buffer.from(await res.arrayBuffer());
            const out = await sharp(input)
                .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
                .jpeg({ quality: THUMB_QUALITY })
                .toBuffer();

            byUrl.set(url, `data:image/jpeg;base64,${out.toString('base64')}`);
        } catch (error) {
            failed += 1;
            byUrl.set(url, BLANK_PIXEL);
        }
    };

    // Fixed-size worker pool over the URL list.
    const queue = [...urls];
    await Promise.all(
        Array.from({ length: Math.min(FETCH_CONCURRENCY, queue.length) }, async () => {
            while (queue.length) {
                const next = queue.shift();
                if (next) await fetchOne(next);
            }
        })
    );

    return { byUrl, failed, total: urls.length };
};

/**
 * Timestamp for a row. epoch is seconds since the epoch; epochDate/createdAt
 * are timestamps. Prefer epoch since that is the actual capture time.
 */
const rowDate = (row) => {
    if (row.epoch !== null && row.epoch !== undefined && row.epoch !== '') {
        const n = Number(row.epoch);
        if (Number.isFinite(n) && n > 0) return new Date(n * 1000);
    }
    const fallback = row.epochDate || row.createdAt;
    if (!fallback) return null;
    const d = new Date(fallback);
    return Number.isNaN(d.getTime()) ? null : d;
};

const fmtDate = (date, tz) => {
    if (!date) return '';
    try {
        return formatInTimeZone(date, tz, 'dd-MM-yyyy');
    } catch (error) {
        return '';
    }
};

const fmtTime = (date, tz) => {
    if (!date) return '';
    try {
        return formatInTimeZone(date, tz, 'HH:mm');
    } catch (error) {
        return '';
    }
};

/**
 * Join image rows to pond/sector names and bucket them by module.
 *
 * @param {Array} pondDetails Neo4j records from getActiveCropPondDetailsFromDB
 * @param {Array} images rows from getChecktryImagesFomDB
 * @returns {{modules: Array, totalImages: number, unmappedCount: number}}
 */
export const buildImageModules = (pondDetails, images, tz) => {
    // pondId -> {pondName, sectorName, moduleName}
    const pondInfo = new Map();
    for (const rec of pondDetails || []) {
        const d = typeof rec?.get === 'function' ? rec.get(0) : rec;
        if (!d?.pondId) continue;
        pondInfo.set(d.pondId, {
            pondName: d.pondName || d.pondId,
            sectorName: d.sectorName || '',
            moduleName: moduleKeyFor(d.sectorName, d.pondName),
        });
    }

    const modules = new Map();
    let unmappedCount = 0;

    for (const row of images || []) {
        if (!row?.imageUrl) continue;

        const info = pondInfo.get(row.pondId);
        if (!info) unmappedCount += 1;

        // Ponds absent from the active-crop lookup (harvested mid-range, or a
        // different timezone) still belong in the report — group them under
        // "Unmapped" rather than dropping their photos silently.
        const pondName = info?.pondName || row.pondId || '—';
        const moduleName = info?.moduleName || 'Unmapped';

        if (!modules.has(moduleName)) {
            modules.set(moduleName, { moduleName, images: [], pondNames: new Set() });
        }
        const mod = modules.get(moduleName);
        const date = rowDate(row);

        mod.images.push({
            imageUrl: row.imageUrl,
            pondName,
            checkTrayName: row.checkTryName || row.checkTrayName || '',
            dateText: fmtDate(date, tz),
            timeText: fmtTime(date, tz),
            sortKey: date ? date.getTime() : 0,
        });
        mod.pondNames.add(pondName);
    }

    const result = [...modules.values()].map(mod => {
        // Within a module, group a pond's photos together and order them by
        // capture time so the same tray's shots read left-to-right.
        mod.images.sort((a, b) =>
            naturalSort(a.pondName, b.pondName) ||
            a.sortKey - b.sortKey ||
            naturalSort(a.checkTrayName, b.checkTrayName));
        mod.pondCount = mod.pondNames.size;
        mod.imageCount = mod.images.length;
        delete mod.pondNames;
        return mod;
    });

    // "Unmapped" always sorts last; real modules sort naturally.
    result.sort((a, b) => {
        if (a.moduleName === 'Unmapped') return 1;
        if (b.moduleName === 'Unmapped') return -1;
        return naturalSort(a.moduleName, b.moduleName);
    });

    const totalImages = result.reduce((sum, m) => sum + m.imageCount, 0);
    return { modules: result, totalImages, unmappedCount };
};

/**
 * Group by date first, then by module within each date — so a 04→06 range reads
 * as all of the 4th's modules, then all of the 5th's, then the 6th's.
 *
 * @returns {{days: Array<{dateText, sortKey, modules, imageCount, pondCount}>,
 *            totalImages: number, unmappedCount: number}}
 */
export const buildImageDays = (pondDetails, images, tz) => {
    // Bucket the raw rows by their local calendar date, then run the existing
    // module grouping over each bucket independently.
    const byDate = new Map();
    for (const row of images || []) {
        if (!row?.imageUrl) continue;
        const date = rowDate(row);
        const key = fmtDate(date, tz) || 'Unknown date';
        if (!byDate.has(key)) byDate.set(key, []);
        byDate.get(key).push(row);
    }

    let unmappedCount = 0;
    let totalImages = 0;

    const days = [...byDate.entries()].map(([dateText, rows]) => {
        const grouped = buildImageModules(pondDetails, rows, tz);
        unmappedCount += grouped.unmappedCount;
        totalImages += grouped.totalImages;

        // dd-MM-yyyy -> sortable yyyyMMdd
        const [d, m, y] = dateText.split('-');
        const sortKey = (y && m && d) ? Number(`${y}${m}${d}`) : 0;

        const pondNames = new Set();
        for (const mod of grouped.modules) {
            for (const img of mod.images) pondNames.add(img.pondName);
        }

        return {
            dateText,
            sortKey,
            modules: grouped.modules,
            imageCount: grouped.totalImages,
            pondCount: pondNames.size,
        };
    });

    // Chronological: earliest date first.
    days.sort((a, b) => a.sortKey - b.sortKey || naturalSort(a.dateText, b.dateText));

    return { days, totalImages, unmappedCount };
};

const buildCard = (img, resizeBase, inlined) => {
    // Caption line 1 is "<checktray> · <pond>" (or just the pond when the tray
    // name is missing); line 2 is the upload date and time.
    const title = img.checkTrayName
        ? `${esc(img.checkTrayName)} <span class="sep">·</span> ${esc(img.pondName)}`
        : esc(img.pondName);
    // Date and time on every card. The day header repeats the date, but each
    // card stays self-contained so a photo read on its own is unambiguous.
    const stamp = [img.dateText, img.timeText].filter(Boolean).join(' • ');

    // Prefer the pre-fetched data URI; fall back to the resize proxy (or the
    // raw URL) when thumbnails were not inlined.
    const src = inlined?.get(img.imageUrl) || thumbUrl(img.imageUrl, resizeBase);

    return `
        <figure class="card">
            <div class="thumb">
                <img src="${esc(src)}" loading="eager" />
            </div>
            <figcaption class="meta">
                <div class="meta-title">${title}</div>
                <div class="meta-stamp">${esc(stamp)}</div>
            </figcaption>
        </figure>`;
};

const buildModuleBlock = (mod, resizeBase, inlined) => `
    <section class="module">
        <aside class="module-label">
            <div class="module-name">${esc(mod.moduleName)}</div>
            <div class="module-stat">${mod.imageCount} image${mod.imageCount === 1 ? '' : 's'}</div>
            <div class="module-stat">${mod.pondCount} pond${mod.pondCount === 1 ? '' : 's'}</div>
        </aside>
        <div class="grid">
            ${mod.images.map(img => buildCard(img, resizeBase, inlined)).join('')}
        </div>
    </section>`;

// One calendar date: a full-width header, then that date's module blocks.
const buildDayBlock = (day, resizeBase, inlined) => `
    <section class="day">
        <div class="day-head">
            <span class="day-date">${esc(day.dateText)}</span>
            <span class="day-stat">${day.imageCount} image${day.imageCount === 1 ? '' : 's'} · ${day.pondCount} pond${day.pondCount === 1 ? '' : 's'} · ${day.modules.length} module${day.modules.length === 1 ? '' : 's'}</span>
        </div>
        ${day.modules.map(mod => buildModuleBlock(mod, resizeBase, inlined)).join('')}
    </section>`;

/**
 * Build the full report HTML.
 *
 * @param {Object} params
 * @param {Array}  params.modules output of buildImageModules().modules
 * @param {string} params.farmName
 * @param {string} params.startDate  YYYY-MM-DD
 * @param {string} params.endDate    YYYY-MM-DD
 * @param {number} params.totalImages
 * @param {string} params.resizeBase base URL of the /img/resize proxy
 * @param {Map}    params.inlined    url -> data URI map from inlineThumbnails()
 */
export const buildChecktrayImagesHTML = ({
    days, modules, farmName, startDate, endDate, totalImages, resizeBase, inlined,
}) => {
    const range = startDate === endDate ? startDate : `${startDate} to ${endDate}`;

    // Prefer date-grouped rendering; fall back to a flat module list.
    const empty = '<p class="empty">No checktray images were uploaded in this period.</p>';
    let body;
    if (Array.isArray(days)) {
        body = days.length ? days.map(day => buildDayBlock(day, resizeBase, inlined)).join('') : empty;
    } else {
        const mods = modules || [];
        body = mods.length ? mods.map(mod => buildModuleBlock(mod, resizeBase, inlined)).join('') : empty;
    }

    const dayCount = Array.isArray(days) ? days.length : 0;
    const moduleCount = Array.isArray(days)
        ? new Set(days.flatMap(d => d.modules.map(m => m.moduleName))).size
        : (modules || []).length;

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
    * { box-sizing: border-box; }
    body {
        font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
        margin: 0; padding: 0; color: #1a2129; background: #fff;
        -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    .head {
        display: flex; justify-content: space-between; align-items: flex-end;
        border-bottom: 2px solid #1f6f43; padding-bottom: 8px; margin-bottom: 14px;
    }
    .head h1 { font-size: 16px; margin: 0 0 2px; }
    .head .sub { font-size: 10px; color: #5a6672; }
    .head .count { font-size: 10px; color: #5a6672; text-align: right; }

    /* One date = a full-width header bar followed by that date's modules.
       Start each date on a fresh page so days never visually run together. */
    .day { margin-bottom: 14px; }
    .day + .day { page-break-before: always; break-before: page; }
    .day-head {
        display: flex; justify-content: space-between; align-items: baseline;
        background: #1f6f43; color: #fff; border-radius: 3px;
        padding: 5px 9px; margin-bottom: 9px;
    }
    .day-date { font-size: 12px; font-weight: 700; letter-spacing: 0.02em; }
    .day-stat { font-size: 8px; opacity: 0.85; }

    /* One module = a sticky left label column + its image grid. */
    .module {
        display: flex; gap: 10px; align-items: stretch;
        margin-bottom: 12px; page-break-inside: auto;
    }
    .module-label {
        flex: 0 0 76px; background: #eef5f0; border-left: 3px solid #1f6f43;
        border-radius: 3px; padding: 8px 6px; text-align: center;
    }
    .module-name { font-size: 15px; font-weight: 700; color: #1f6f43; line-height: 1.1; }
    .module-stat { font-size: 8px; color: #5a6672; margin-top: 3px; }

    .grid {
        flex: 1 1 auto; display: grid;
        grid-template-columns: repeat(5, 1fr); gap: 7px;
    }

    /* Each photo lives in its own bordered card with the caption attached. */
    .card {
        margin: 0; border: 1px solid #ccd5dd; border-radius: 4px;
        overflow: hidden; background: #fff; page-break-inside: avoid;
        break-inside: avoid;
    }
    /* Fixed aspect ratio + object-fit:cover keeps every thumbnail the same
       size and fully visible instead of being clipped to a strip. */
    .thumb { width: 100%; aspect-ratio: 4 / 3; background: #eceff1; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }

    .meta { padding: 3px 4px; border-top: 1px solid #ccd5dd; background: #f7f9fa; }
    .meta-title {
        font-size: 8px; font-weight: 700; color: #1a2129; line-height: 1.25;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .meta-title .sep { color: #9aa7b1; font-weight: 400; }
    .meta-stamp { font-size: 7px; color: #5a6672; margin-top: 1px; }

    .empty { font-size: 11px; color: #5a6672; padding: 20px 0; text-align: center; }
</style>
</head>
<body>
    <div class="head">
        <div>
            <h1>Checktray Images${farmName ? ` — ${esc(farmName)}` : ''}</h1>
            <div class="sub">${esc(range)}</div>
        </div>
        <div class="count">
            ${totalImages} image${totalImages === 1 ? '' : 's'}<br />
            ${dayCount ? `${dayCount} day${dayCount === 1 ? '' : 's'} · ` : ''}${moduleCount} module${moduleCount === 1 ? '' : 's'}
        </div>
    </div>
    ${body}
</body>
</html>`;
};

/**
 * Render the report HTML to a PDF buffer using the shared puppeteer pool.
 * Waits for network idle so every thumbnail is decoded before printing —
 * without this the PDF comes out with blank image boxes.
 */
export const renderChecktrayImagesPDF = async (html) => {
    const browserPool = (await import('./puppeteer-pool.js')).default;

    let browser;
    let page;
    try {
        browser = await browserPool.acquire();
        page = await browser.newPage();

        // Thumbnails are inlined as data URIs, so there is no network to wait on.
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 120000 });

        // Belt-and-braces: networkidle0 can resolve while a decode is still in
        // flight for large batches.
        await page.evaluate(async () => {
            await Promise.all(
                Array.from(document.images)
                    .filter(img => !img.complete)
                    .map(img => new Promise(resolve => {
                        img.addEventListener('load', resolve, { once: true });
                        img.addEventListener('error', resolve, { once: true });
                    }))
            );
        });

        return Buffer.from(await page.pdf({
            format: 'A4',
            landscape: true,
            printBackground: true,
            margin: { top: '14px', right: '14px', bottom: '14px', left: '14px' },
        }));
    } finally {
        if (page) {
            try { await page.close(); } catch (error) { /* page already gone */ }
        }
        if (browser) {
            try { await browserPool.release(browser); } catch (error) { /* pool shutting down */ }
        }
    }
};
