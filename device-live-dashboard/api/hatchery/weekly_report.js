import { getWeeklyReportFromDB } from '../../interfaces/db/hatchery/weekly_report.js';
import { calculateCurrentStage, STAGE_TO_DOC } from '../../utils/stageUtils.js';
import { generateWeeklyReport } from '../../excel-templates.js';
import { logger } from '../../interfaces/logger.js';

const M = 1_000_000;
const toM = val => val != null ? Number(val) / M : null;

function fmtDate(dateStr) {
    if (!dateStr) return '';
    const [y, mo, d] = dateStr.split('-').map(Number);
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${String(d).padStart(2,'0')}.${months[mo - 1]}.${String(y).slice(2)}`;
}

export const getWeeklyReportHandler = async (request, response) => {
    try {
        const { cycleId, startDate, endDate, timezone = 'Asia/Riyadh', format } = request.query;

        if (!cycleId) {
            return response.status(400).json({ success: false, error: 'cycleId is required' });
        }
        if (!endDate || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            return response.status(400).json({ success: false, error: 'endDate is required in YYYY-MM-DD format' });
        }
        if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            return response.status(400).json({ success: false, error: 'startDate must be in YYYY-MM-DD format' });
        }

        const rows = await getWeeklyReportFromDB(cycleId, endDate);

        if (rows.length === 0) {
            return response.status(404).json({ success: false, error: 'No data found for this cycle' });
        }

        // Group: batchId → lrtTransferId → nrtTransferId → ponds
        const batchMap = new Map();

        for (const row of rows) {
            if (!batchMap.has(row.batchId)) {
                batchMap.set(row.batchId, {
                    batchId:      row.batchId,
                    batchName:    row.batchName,
                    genetics:     row.genetics || '',
                    erpBatchId:   row.erpBatchId || '',
                    batchQuantityM: toM(row.batchQuantity),
                    cycleName:    row.cycleName,
                    lrtStockingDate: row.lrtStockingDate, // first LRT's date = batch stocking date
                    lrts: new Map(),
                });
            }
            const batch = batchMap.get(row.batchId);

            if (!batch.lrts.has(row.lrtTransferId)) {
                // Determine if LRT stage should be shown on endDate:
                // show if endDate >= lrtStockingDate AND endDate <= lrtHarvestDate (or no harvest yet)
                const lrtActive = row.lrtDaysOnEndDate >= 0
                    && (!row.lrtHarvestDate || endDate <= row.lrtHarvestDate);

                const lrtStage = lrtActive
                    ? calculateCurrentStage(row.lrtStockingStage || 'N3', row.lrtDaysOnEndDate)
                    : null;

                batch.lrts.set(row.lrtTransferId, {
                    lrtTransferId:  row.lrtTransferId,
                    lrtTankName:    row.lrtTankName,
                    lrtQuantityM:   toM(row.lrtQuantity),
                    lrtStage,
                    lrtPopCountM:   toM(row.lrtPopCount),
                    nrts: new Map(),
                });
            }
            const lrt = batch.lrts.get(row.lrtTransferId);

            if (!row.nrtTransferId) continue;

            if (!lrt.nrts.has(row.nrtTransferId)) {
                // Expected PL14 date: always calculated from NRT stocking date + remaining DOC
                let expectedPL14 = null;
                if (row.nrtStockingDate && row.nrtStockingStage) {
                    const nrtDOC = STAGE_TO_DOC[row.nrtStockingStage] ?? 0;
                    const daysToGo = Math.max(0, 22 - nrtDOC);
                    const [ny, nm, nd] = row.nrtStockingDate.split('-').map(Number);
                    expectedPL14 = new Date(Date.UTC(ny, nm - 1, nd + daysToGo))
                        .toISOString().slice(0, 10);
                }

                lrt.nrts.set(row.nrtTransferId, {
                    nrtTransferId: row.nrtTransferId,
                    nrtTankName:   row.nrtTankName,
                    nrtPopCountM:  toM(row.nrtPopCount),
                    expectedPL14,
                    ponds: [],
                });
            }
            const nrt = lrt.nrts.get(row.nrtTransferId);

            if (!row.pondName) continue;

            const stageAtTransfer = row.daysAtTransfer != null
                ? calculateCurrentStage(row.nrtStockingStage || 'N3', row.daysAtTransfer)
                : null;

            nrt.ponds.push({
                pondName:     row.pondName,
                packingDate:  row.pondTransferDate,
                stage:        stageAtTransfer,
                pondQuantityM: toM(row.pondQuantity),
            });
        }

        // Flatten Maps → arrays and compute Packed PL summaries
        const batches = [];
        for (const batch of batchMap.values()) {
            const lrts = [];

            for (const lrt of batch.lrts.values()) {
                const nrts = [];

                for (const nrt of lrt.nrts.values()) {
                    const totalPackedM = nrt.ponds.reduce((s, p) => s + (p.pondQuantityM || 0), 0);

                    const uniqueDates  = [...new Set(nrt.ponds.map(p => p.packingDate).filter(Boolean))].sort();
                    const uniqueStages = [...new Set(nrt.ponds.map(p => p.stage).filter(Boolean))];
                    const uniquePonds  = [...new Set(nrt.ponds.map(p => p.pondName).filter(Boolean))];

                    const srPct = lrt.lrtQuantityM > 0
                        ? Math.round((totalPackedM / lrt.lrtQuantityM) * 100)
                        : null;

                    nrts.push({
                        ...nrt,
                        packedQtyM:    parseFloat(totalPackedM.toFixed(6)),
                        packingDates:  uniqueDates.map(fmtDate).join(', '),
                        stages:        uniqueStages.join(', '),
                        receivedPonds: uniquePonds.join(', '),
                        srPct,
                    });
                }

                lrts.push({ ...lrt, nrts });
            }

            batches.push({ ...batch, lrts });
        }

        const cycleName = rows[0]?.cycleName || '';
        const reportData = { cycleName, startDate, endDate, batches };

        if (format === 'excel') {
            return await generateWeeklyReport(response, reportData);
        }

        response.status(200).json({ message: 'success', data: reportData });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: 'Internal server error' });
    }
};
