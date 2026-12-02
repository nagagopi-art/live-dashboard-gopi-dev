import {
    getPackingInventoryByLotFromDB,
    getInventoryFinishedProductVouchersFromDB,
    getInventoryFinishedProductVoucherHistoryFromDB,
    getInventoryFinishedProductVoucherByNumberFromDB,
    createInventoryFinishedProductVoucherToDB,
    createInventoryFinishedProductVoucherItemsToDB,
    transferInventoryBoxesByHarvestPlan
} from "../../interfaces/db/processing-plant/inventory.js";
import { generateVoucherHTML, generateVoucherPDF } from "../../utils/pdf-generator.js";
import { getShawarmaIssueVoucherItemsJoined } from "../../interfaces/db/processing-plant/shawarma-cold-store.js";

const ALLOWED_PACKING_TYPES = ["frozen", "chilled"];

export const getShawarmaVoucherItems = async (req, res) => {
    try {
        const { to_store_id, harvest_planning_id, count_per_kg } = req.query;
        if (!to_store_id) {
            return res.status(400).json({ error: "to_store_id is required" });
        }

        const rows = await getShawarmaIssueVoucherItemsJoined({
            to_store_id,
            harvest_planning_id,
            count_per_kg
        });

        return res.status(200).json(rows);
    } catch (error) {
        console.error("[API] getShawarmaVoucherItems error:", error);
        return res.status(500).json({ error: error.message || "Internal Server Error" });
    }
};

export const transferInventoryBoxes = async (req, res) => {
    try {
        // Support two shapes:
        // 1) [{ harvest_planning_id, packing_type, count_per_keg?, quality?, transfer_boxes }, ...]
        // 2) { packing_type, count_per_keg?, quality?, items: [{ harvest_planning_id, transfer_boxes, quality? }, ...] }
        const isArrayBody = Array.isArray(req.body);
        const rootPackingType = !isArrayBody ? req.body?.packing_type : undefined;
        const rootCountPerKeg = !isArrayBody ? req.body?.count_per_keg : undefined;
        const rootQuality = !isArrayBody ? req.body?.quality : undefined;
        const payloads = isArrayBody
            ? req.body
            : Array.isArray(req.body?.items)
                ? req.body.items.map(item => ({
                    ...item,
                    packing_type: item.packing_type ?? rootPackingType,
                    count_per_keg: item.count_per_keg ?? rootCountPerKeg,
                    quality: item.quality ?? rootQuality
                }))
                : [req.body];

        if (!payloads || payloads.length === 0) {
            return res.status(400).json({ error: "Request body must be an array or include an 'items' array" });
        }

        const results = [];
        let totalUpdated = 0;

        for (const entry of payloads) {
            const { harvest_planning_id, packing_type, count_per_keg, transfer_boxes, quality } = entry || {};

            if (!harvest_planning_id) {
                return res.status(400).json({ error: "harvest_planning_id is required for each item" });
            }
            if (!packing_type || !ALLOWED_PACKING_TYPES.includes(packing_type)) {
                return res.status(400).json({ error: `packing_type is required and must be one of ${ALLOWED_PACKING_TYPES.join(", ")}` });
            }
            if (transfer_boxes === undefined || transfer_boxes === null || Number(transfer_boxes) <= 0) {
                return res.status(400).json({ error: "transfer_boxes must be a positive number" });
            }

            const countPerKg = count_per_keg ?? null;
            const updated = await transferInventoryBoxesByHarvestPlan(
                harvest_planning_id,
                packing_type,
                countPerKg,
                Number(transfer_boxes),
                quality ?? null
            );

            totalUpdated += updated.length;
            results.push({
                harvest_planning_id,
                packing_type,
                count_per_keg: countPerKg,
                quality: quality ?? null,
                transfer_boxes: Number(transfer_boxes),
                updatedCount: updated.length,
                items: updated
            });
        }

        return res.status(200).json({
            message: "Inventory boxes transferred",
            totalUpdated,
            results
        });
    } catch (error) {
        console.error("[API] transferInventoryBoxes error:", error);
        return res.status(500).json({ error: error.message || "Internal Server Error" });
    }
};

export const getInventoryFinishedProductVouchers = async (request, response) => {
    try {
        const { store, packing_type, harvest_planning_id } = request.query;

        const filters = {};
        if (store) filters.store = store;
        if (packing_type) filters.packing_type = packing_type;
        if (harvest_planning_id) filters.harvest_planning_id = harvest_planning_id;

        const data = await getInventoryFinishedProductVouchersFromDB(filters);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const getInventoryFinishedProductVoucherHistory = async (_req, res) => {
    try {
        const data = await getInventoryFinishedProductVoucherHistoryFromDB();
        return res.status(200).json(data);
    } catch (error) {
        console.error("[API] getInventoryFinishedProductVoucherHistory error:", error);
        return res.status(500).json({ error: error.message || "Internal Server Error" });
    }
};

export const getInventoryFinishedProductVoucherByVoucherNo = async (req, res) => {
    const { voucher_no, harvestPlanningId, format, packing_type } = req.query;
    const start = Date.now();

    if (!voucher_no && !harvestPlanningId) {
        return res.status(400).json({ error: "Either voucher_no or harvestPlanningId is required" });
    }

    try {
        const voucher = await getInventoryFinishedProductVoucherByNumberFromDB(voucher_no, harvestPlanningId, packing_type);
        if (!voucher) {
            return res.status(404).json({ error: "Voucher not found" });
        }


        const items = Array.isArray(voucher.items) ? voucher.items : [];

        const normalizedFormats = Array.isArray(format)
            ? format.map(f => String(f || "").toLowerCase().trim()).filter(Boolean)
            : typeof format === "string"
                ? format.toLowerCase().split(/[^a-z]+/).map(f => f.trim()).filter(Boolean)
                : [];
        const requestedFormat =
            normalizedFormats.find(f => f === "pdf" || f === "html") ||
            (typeof format === "string" && format.toLowerCase().includes("pdf") ? "pdf"
                : typeof format === "string" && format.toLowerCase().includes("html") ? "html"
                : normalizedFormats[0] || "pdf");

        const htmlContent = generateVoucherHTML({ voucher }, items);

        if (requestedFormat === "html") {
            res.setHeader("Content-Type", "text/html");
            return res.status(201).send(htmlContent);
        }

        if (requestedFormat === "pdf") {
            const base64Data = await generateVoucherPDF({ voucher }, items);
            return res.status(201).json({
                message: "Voucher PDF generated successfully",
                pdfData: {
                    filename: `voucher-${voucher.voucher_no}.pdf`,
                    contentType: "application/pdf",
                    data: base64Data,
                    encoding: "base64",
                    size: Buffer.byteLength(base64Data, "base64")
                },
                processingTimeMs: Date.now() - start
            });
        }

        return res.status(400).json({ error: "Unsupported format. Use pdf or html." });
    } catch (error) {
        console.error("[API] getInventoryFinishedProductVoucherByVoucherNo error:", error);
        return res.status(500).json({ error: error.message || "Internal Server Error" });
    }
};

export const getPackingInventoryByLot = async (request, response) => {
    try {
        const { harvest_planning_id, packing_type } = request.query;

        // Validate required parameters
        if (!harvest_planning_id) {
            return response.status(400).send({
                error: "Missing required voucher field: harvest_planning_id"
            });
        }

        if (!packing_type) {
            return response.status(400).send({
                error: "Missing required query parameter: packing_type"
            });
        }

        // Validate packing_type
        if (!ALLOWED_PACKING_TYPES.includes(packing_type)) {
            return response.status(400).send({
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}`
            });
        }

        const data = await getPackingInventoryByLotFromDB(harvest_planning_id, packing_type);

        return response.status(200).send(data);
    } catch (error) {
        return response.status(400).send({
            error: error.message || error
        });
    }
};

export const createInventoryFinishedProductVoucher = async (req, res) => {
    const startTime = Date.now();

    try {
        const { voucher, items = [] } = req.body;
        const { format } = req.query;

        /* ---------------- VALIDATION (FAST FAIL) ---------------- */

        if (!voucher) {
            return res.status(400).json({ error: "Missing required field: voucher" });
        }

        const requiredFields = ['harvest_planning_id', 'voucher_no', 'packing_type'];
        for (let i = 0; i < requiredFields.length; i++) {
            if (!voucher[requiredFields[i]]) {
                return res.status(400).json({
                    error: `Missing required voucher field: ${requiredFields[i]}`
                });
            }
        }

        if (!ALLOWED_PACKING_TYPES.includes(voucher.packing_type)) {
            return res.status(400).json({
                error: `Invalid packing_type. Allowed values: ${ALLOWED_PACKING_TYPES.join(", ")}`
            });
        }

        /* ---------------- DATABASE OPERATIONS ---------------- */

        const createdVoucher = await createInventoryFinishedProductVoucherToDB(voucher);

        let createdItems = [];
        if (items.length) {
            createdItems =
                await createInventoryFinishedProductVoucherItemsToDB(createdVoucher.id, items);
        }

        // Sync packing_sessions packing_type for this harvest plan
        try {
            const { updatePackingSessionTypeByHarvestPlan } = await import("../../interfaces/db/processing-plant/packing.js");
            await updatePackingSessionTypeByHarvestPlan(voucher.harvest_planning_id, voucher.packing_type);
        } catch (syncErr) {
            console.error("[API] Failed to sync packing_sessions packing_type:", syncErr);
        }

        const dbTime = Date.now() - startTime;
        console.log(`[API] Database operations completed in ${dbTime}ms`);

        /* ---------------- EXIT EARLY IF NO PDF/HTML REQUIRED ---------------- */

        if (!format) {
            return res.status(201).json({
                message: "Inventory finished product voucher created successfully",
                voucherId: createdVoucher.id,
                processingTime: `${Date.now() - startTime}ms`
            });
        }

        /* ---------------- HTML GENERATION ---------------- */

        const htmlContent = generateVoucherHTML({ voucher: createdVoucher }, createdItems);

        if (format === 'html') {
            res.setHeader('Content-Type', 'text/html');
            return res.status(201).send(htmlContent);
        }

        /* ---------------- PDF GENERATION (OPTIMIZED WITH BROWSER POOL) ---------------- */

        if (format === 'pdf') {
            try {
                const base64Data = await generateVoucherPDF({ voucher: createdVoucher }, createdItems);

                const totalTime = Date.now() - startTime;
                console.log(`[API] Total request time: ${totalTime}ms`);

                return res.status(201).json({
                    message: "Voucher PDF generated successfully",
                    pdfData: {
                        filename: `voucher-${createdVoucher.voucher_no}.pdf`,
                        contentType: 'application/pdf',
                        data: base64Data,
                        encoding: 'base64',
                        size: Buffer.byteLength(base64Data, 'base64')
                    },
                    processingTime: `${totalTime}ms`
                });

            } catch (pdfError) {
                console.error('[API] PDF generation failed:', pdfError);

                // Fast HTML fallback
                const fallbackHTML = `
                    <div style="background:#ffeb3b;padding:10px;margin-bottom:15px;">
                        <strong>Note:</strong> Use browser Print → Save as PDF.
                    </div>
                    ${htmlContent}
                `;

                const fallbackBuffer = Buffer.from(fallbackHTML, 'utf8');

                return res.status(201).json({
                    message: "Voucher generated in fallback mode",
                    pdfData: {
                        filename: `voucher-${createdVoucher.voucher_no}.html`,
                        contentType: 'text/html',
                        data: fallbackBuffer.toString('base64'),
                        encoding: 'base64',
                        size: fallbackBuffer.length
                    },
                    processingTime: `${Date.now() - startTime}ms`
                });
            }
        }

    } catch (error) {
        console.error("[API] Voucher API Error:", error);
        return res.status(500).json({
            error: error.message || "Internal Server Error",
            processingTime: `${Date.now() - startTime}ms`
        });
    }
};

