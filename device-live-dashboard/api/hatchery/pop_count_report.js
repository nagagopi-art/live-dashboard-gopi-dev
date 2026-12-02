import { getPopCountReportFromDB } from '../../interfaces/db/hatchery/pop_count_report.js';
import { calculateCurrentStage, STAGE_TO_DOC } from '../../utils/stageUtils.js';
import { generatePopCountReport } from '../../excel-templates.js';
import { logger } from '../../interfaces/logger.js';

export const getLatestPopCountReport = async (request, response) => {
    try {
        const { date, timezone = 'Asia/Riyadh', format } = request.query;

        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return response.status(400).json({ success: false, error: 'date query param is required in YYYY-MM-DD format' });
        }

        const rows = await getPopCountReportFromDB(date, timezone);

        const M = 1_000_000;
        const toM = val => val != null ? Number(val) / M : null;

        // Enrich each row with computed fields
        const enriched = rows.map(row => {
            const stockingStage = row.nrtStockingStage || row.lrtStockingStage || 'N3';
            const daysElapsed   = row.daysElapsed ?? 0;
            const currentStage  = calculateCurrentStage(stockingStage, daysElapsed);

            // Estimated PL14 date (use UTC arithmetic to avoid timezone shift)
            const currentDOC  = STAGE_TO_DOC[currentStage] ?? 0;
            const daysToGo    = Math.max(0, 22 - currentDOC); // PL14 = DOC 22
            const [y, mo, d]  = date.split('-').map(Number);
            const estPL14     = new Date(Date.UTC(y, mo - 1, d + daysToGo))
                                    .toISOString().slice(0, 10);

            // Convert raw quantities to millions
            const batchQuantityM   = toM(row.batchQuantity);
            const lrtQuantityM     = toM(row.lrtQuantity);
            const nrtQuantityM     = toM(row.nrtQuantity);
            const lrtPopCountM     = toM(row.lrtLatestPopCount);
            const nrtPopCountM     = toM(row.nrtLatestPopCount);
            const totalHarvestedM  = toM(row.totalHarvested);

            // Effective pop count: prefer NRT, fall back to LRT
            const effectivePopCountM    = nrtPopCountM ?? lrtPopCountM;
            const effectivePopCountDate = row.nrtLatestPopCountDate ?? row.lrtLatestPopCountDate ?? null;

            // Survival % from original naupli stocked in LRT
            const surPct = lrtQuantityM > 0 && effectivePopCountM != null
                ? Math.round((effectivePopCountM / lrtQuantityM) * 100)
                : null;

            return {
                ...row,
                batchQuantity:   batchQuantityM,
                lrtQuantity:     lrtQuantityM,
                lrtPopCount:     lrtPopCountM != null && lrtPopCountM > 0 ? lrtPopCountM : null,
                lrtPopCountDate: row.lrtLatestPopCountDate ?? null,
                nrtQuantity:     nrtQuantityM,
                nrtPopCount:     nrtPopCountM != null && nrtPopCountM > 0 ? nrtPopCountM : null,
                nrtPopCountDate: row.nrtLatestPopCountDate ?? null,
                currentStage,
                estPL14,
                surPct,
                popCount:        effectivePopCountM != null && effectivePopCountM > 0 ? effectivePopCountM : null,
                popCountDate:    effectivePopCountDate,
                totalHarvested:  totalHarvestedM != null && totalHarvestedM > 0 ? totalHarvestedM : null,
            };
        });

        const reportData = { date, rows: enriched };

        if (format === 'excel') {
            return await generatePopCountReport(response, reportData);
        }

        response.status(200).json({ message: 'success', data: reportData });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: 'Internal server error' });
    }
};
