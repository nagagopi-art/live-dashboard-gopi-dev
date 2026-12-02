import {
    createShawarmaIssueVoucherToDB,
    createShawarmaIssueVoucherItemsToDB,
    getShawarmaIssueVouchersFromDB,
    getShawarmaIssueVoucherHistoryFromDB,
    getShawarmaIssueVoucherByNumberFromDB
} from '../../interfaces/db/processing-plant/shawarma-cold-store.js';
import { transferInventoryBoxesByHarvestPlan, transferInventoryBoxesByInventoryItemId } from '../../interfaces/db/processing-plant/inventory.js';
import { generateShawarmaVoucherPDF, generateShawarmaVoucherHTML } from '../../utils/shawarma-pdf.js';

const ALLOWED_PACKING_TYPES = ['frozen', 'chilled'];

export const listShawarmaIssueVouchers = async (req, res) => {
    try {
        const { package_type, from_store_id, to_store_id, id } = req.query;
        const data = await getShawarmaIssueVouchersFromDB({
            package_type,
            from_store_id,
            to_store_id,
            id
        });
        return res.status(200).json(data);
    } catch (error) {
        return res.status(400).json({ error: error.message || error });
    }
};

export const getShawarmaIssueVoucherHistory = async (_req, res) => {
    try {
        const {packing_type} = _req.query
        const data = await getShawarmaIssueVoucherHistoryFromDB(packing_type);
        return res.status(200).json(data);
    } catch (error) {
        return res.status(500).json({ error: error.message || 'Internal Server Error' });
    }
};

export const getShawarmaIssueVoucherByVoucherNo = async (req, res) => {
    const { voucher_no, format } = req.query;
    const start = Date.now();

    if (!voucher_no) {
        return res.status(400).json({ error: 'voucher_no is required' });
    }

    try {
        const voucher = await getShawarmaIssueVoucherByNumberFromDB(voucher_no);
        if (!voucher) {
            return res.status(404).json({ error: 'Voucher not found' });
        }

        const items = Array.isArray(voucher.items) ? voucher.items : [];

        const normalizedFormat = typeof format === 'string'
            ? format.toLowerCase().split('|').map(f => f.trim()).filter(Boolean)
            : [];
        const requestedFormat =
            normalizedFormat.find(f => f === 'pdf' || f === 'html') ||
            normalizedFormat[0] ||
            'pdf';

        const displayVoucher = {
            ...voucher,
            from_store_name: voucher.from_store_name || voucher.from_store_id,
            to_store_name: voucher.to_store_name || voucher.to_store_id
        };

        const htmlContent = generateShawarmaVoucherHTML(displayVoucher, items);

        if (requestedFormat === 'html') {
            res.setHeader('Content-Type', 'text/html');
            return res.status(201).send(htmlContent);
        }

        if (requestedFormat === 'pdf') {
            const { data, isPdf } = await generateShawarmaVoucherPDF(displayVoucher, items);
            if (!isPdf) {
                throw new Error('Failed to generate PDF (not a PDF header). Check Puppeteer setup.');
            }
            return res.status(201).json({
                message: 'Voucher PDF generated',
                pdfData: {
                    filename: `shawarma-issue-${voucher.voucher_no}.pdf`,
                    contentType: 'application/pdf',
                    data,
                    encoding: 'base64',
                    size: Buffer.byteLength(data, 'base64'),
                    isPdf
                },
                processingTimeMs: Date.now() - start
            });
        }

        return res.status(400).json({ error: 'Unsupported format. Use pdf or html.' });
    } catch (error) {
        return res.status(500).json({ error: error.message || 'Internal Server Error' });
    }
};

export const createShawarmaIssueVoucher = async (req, res) => {
    const start = Date.now();
    try {
        const { voucher, items = [] } = req.body;
        const { format } = req.query; // 'pdf' | 'html' optional

        if (!voucher) {
            return res.status(400).json({ error: 'Missing required field: voucher' });
        }

        const required = ['voucher_no', 'package_type', 'production_type'];
        for (const field of required) {
            if (!voucher[field]) {
                return res.status(400).json({ error: `Missing required voucher field: ${field}` });
            }
        }

        if (!ALLOWED_PACKING_TYPES.includes(String(voucher.package_type).toLowerCase())) {
            return res.status(400).json({
                error: `Invalid package_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(', ')}`
            });
        }

        // Normalize store ids if caller sent numeric ids in name fields
        const normalizedVoucher = { ...voucher };
        const asNumberOrNull = (v) => {
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
        };
        if (!normalizedVoucher.from_store_id && normalizedVoucher.from_store_name) {
            const id = asNumberOrNull(normalizedVoucher.from_store_name);
            if (id !== null) normalizedVoucher.from_store_id = id;
        }
        if (!normalizedVoucher.to_store_id && normalizedVoucher.to_store_name) {
            const id = asNumberOrNull(normalizedVoucher.to_store_name);
            if (id !== null) normalizedVoucher.to_store_id = id;
        }

        const createdVoucher = await createShawarmaIssueVoucherToDB(normalizedVoucher);
        let createdItems = [];
        if (items.length) {
            createdItems = await createShawarmaIssueVoucherItemsToDB(createdVoucher.id, items);
        }

        // Mirror inventory transfer behavior using inserted items
        const packingType = String(normalizedVoucher.package_type).toLowerCase();
        const transferResults = [];
        let totalUpdated = 0;

        for (let i = 0; i < createdItems.length; i++) {
            const item = createdItems[i];
            const originalItem = items[i];
            const inventoryItemId = originalItem?.id ?? null;
            const harvestPlanningId = item.harvest_planning_id || item.harvest_planning_id === 0 ? item.harvest_planning_id : null;
            const transferBoxes = item.no_of_boxes;
            const countPerKg = item.count_per_kg ?? null;
            const quality = item.quality ?? null;

            if (transferBoxes === undefined || transferBoxes === null || Number(transferBoxes) <= 0) {
                return res.status(400).json({ error: 'no_of_boxes must be a positive number for each item' });
            }

            let updated = [];

            // If inventory item ID is provided, use direct deduction
            if (inventoryItemId) {
                updated = await transferInventoryBoxesByInventoryItemId(
                    inventoryItemId,
                    Number(transferBoxes)
                );
            } else {
                // Otherwise, use the old matching logic
                if (!harvestPlanningId) {
                    return res.status(400).json({ error: 'harvest_planning_id is required when inventory item id is not provided' });
                }

                updated = await transferInventoryBoxesByHarvestPlan(
                    harvestPlanningId,
                    packingType,
                    countPerKg,
                    Number(transferBoxes),
                    quality
                );

                // Fallback: if nothing matched with quality filter, retry without quality to avoid silent no-op
                if (updated.length === 0 && quality !== null && quality !== undefined && quality !== '') {
                    updated = await transferInventoryBoxesByHarvestPlan(
                        harvestPlanningId,
                        packingType,
                        countPerKg,
                        Number(transferBoxes),
                        null
                    );
                }
            }

            totalUpdated += updated.length;
            transferResults.push({
                harvest_planning_id: harvestPlanningId,
                packing_type: packingType,
                count_per_keg: countPerKg,
                quality,
                transfer_boxes: Number(transferBoxes),
                updatedCount: updated.length,
                items: updated
            });
        }

        // Reload voucher with store names resolved from DB joins (ensures names instead of numeric ids)
        let voucherWithNames = createdVoucher;
        try {
            const fetched = await getShawarmaIssueVouchersFromDB({ id: createdVoucher.id });
            if (Array.isArray(fetched) && fetched.length > 0) {
                voucherWithNames = fetched[0];
            }
        } catch (err) {
            // fallback silently; logging optional
        }

        if (!format) {
            return res.status(201).json({
                message: 'Shawarma cold store issue voucher created',
                voucherId: createdVoucher.id,
                processingTimeMs: Date.now() - start,
                inventoryTransfer: {
                    message: 'Inventory boxes transferred',
                    totalUpdated,
                    results: transferResults
                }
            });
        }

        // Ensure display has store names/ids even if only provided in request (not resolved from DB)
        const displayVoucher = {
            ...voucherWithNames,
            // Prefer DB-resolved store names; fall back to request values only if DB is empty
            from_store_name: voucherWithNames.from_store_name || voucher.from_store_name || voucherWithNames.from_store_id,
            to_store_name: voucherWithNames.to_store_name || voucher.to_store_name || voucherWithNames.to_store_id,
            from_store_id: voucherWithNames.from_store_id || voucher.from_store_id,
            to_store_id: voucherWithNames.to_store_id || voucher.to_store_id
        };

        const htmlContent = generateShawarmaVoucherHTML(displayVoucher, createdItems);

        if (format === 'html') {
            res.setHeader('Content-Type', 'text/html');
            return res.status(201).send(htmlContent);
        }

        if (format === 'pdf') {
            const { data, isPdf } = await generateShawarmaVoucherPDF(displayVoucher, createdItems);
            if (!isPdf) {
                throw new Error('Failed to generate PDF (not a PDF header). Check Puppeteer setup.');
            }
            return res.status(201).json({
                message: 'Voucher PDF generated',
                pdfData: {
                    filename: `shawarma-issue-${createdVoucher.voucher_no}.pdf`,
                    contentType: 'application/pdf',
                    data,
                    encoding: 'base64',
                    size: Buffer.byteLength(data, 'base64'),
                    isPdf
                },
                processingTimeMs: Date.now() - start
            });
        }

        return res.status(400).json({ error: 'Unsupported format. Use pdf or html.' });
    } catch (error) {
        return res.status(500).json({
            error: error.message || 'Internal Server Error',
            processingTimeMs: Date.now() - start
        });
    }
};
