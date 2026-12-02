import { getProductionReportFromDB } from '../../interfaces/db/hatchery/production_report.js';
import { calculateCurrentStage } from '../../utils/stageUtils.js';
import { generateProductionDataReport } from '../../excel-templates.js';
import { logger } from '../../interfaces/logger.js';

const M = 1_000_000;
const toM = val => val != null ? Number(val) / M : null;

function fmtDate(dateStr) {
    if (!dateStr) return '';
    const [y, mo, d] = dateStr.split('-').map(Number);
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${String(d).padStart(2,'0')}.${months[mo - 1]}.${String(y).slice(2)}`;
}

export const getProductionDataReport = async (request, response) => {
    try {
        const { cycleId, format } = request.query;

        if (!cycleId) {
            return response.status(400).json({ success: false, error: 'cycleId query param is required' });
        }

        const rows = await getProductionReportFromDB(cycleId);

        if (rows.length === 0) {
            return response.status(404).json({ success: false, error: 'No data found for this cycle' });
        }

        // Group: batchId → lrtTransferId → nrtTransferId → ponds
        const batchMap = new Map();

        for (const row of rows) {
            if (!batchMap.has(row.batchId)) {
                batchMap.set(row.batchId, {
                    batchId:        row.batchId,
                    batchName:      row.batchName,
                    cycleName:      row.cycleName,
                    lrtStockingDate: row.lrtStockingDate, // first LRT's date as batch date
                    lrts: new Map(),
                });
            }
            const batch = batchMap.get(row.batchId);

            if (!batch.lrts.has(row.lrtTransferId)) {
                batch.lrts.set(row.lrtTransferId, {
                    lrtTransferId: row.lrtTransferId,
                    lrtTankName:   row.lrtTankName,
                    lrtQuantityM:  toM(row.lrtQuantity),
                    nrts: new Map(),
                });
            }
            const lrt = batch.lrts.get(row.lrtTransferId);

            if (!row.nrtTransferId) continue;

            if (!lrt.nrts.has(row.nrtTransferId)) {
                lrt.nrts.set(row.nrtTransferId, {
                    nrtTransferId: row.nrtTransferId,
                    nrtTankName:   row.nrtTankName,
                    nrtStockingStage: row.nrtStockingStage,
                    ponds: [],
                });
            }
            const nrt = lrt.nrts.get(row.nrtTransferId);

            if (!row.pondName) continue;

            const stage = row.daysAtTransfer != null
                ? calculateCurrentStage(row.nrtStockingStage || 'N3', row.daysAtTransfer)
                : null;

            nrt.ponds.push({
                pondName:     row.pondName,
                packingDate:  row.pondTransferDate,
                stage,
                pondQuantityM: toM(row.pondQuantity),
            });
        }

        // Convert Maps → arrays, compute derived totals
        const batches = [];
        for (const batch of batchMap.values()) {
            let batchTotalM = 0;
            const lrts = [];

            for (const lrt of batch.lrts.values()) {
                let lrtTotalM = 0;
                const nrts = [];

                for (const nrt of lrt.nrts.values()) {
                    const nrtTotalM = nrt.ponds.reduce((s, p) => s + (p.pondQuantityM || 0), 0);
                    lrtTotalM += nrtTotalM;

                    const uniqueDates  = [...new Set(nrt.ponds.map(p => p.packingDate).filter(Boolean))];
                    const uniqueStages = [...new Set(nrt.ponds.map(p => p.stage).filter(Boolean))];

                    nrts.push({
                        ...nrt,
                        nrtTotalM:    parseFloat(nrtTotalM.toFixed(6)),
                        packingDates: uniqueDates.map(fmtDate).join(','),
                        stages:       uniqueStages.join(','),
                    });
                }

                batchTotalM += lrtTotalM;
                const survivalPct = lrt.lrtQuantityM > 0
                    ? Math.round((lrtTotalM / lrt.lrtQuantityM) * 100)
                    : null;

                lrts.push({
                    ...lrt,
                    nrts,
                    lrtTotalM:   parseFloat(lrtTotalM.toFixed(6)),
                    survivalPct,
                });
            }

            batches.push({
                ...batch,
                lrts,
                batchTotalM: parseFloat(batchTotalM.toFixed(6)),
            });
        }

        const cycleName = rows[0]?.cycleName || '';
        const reportData = { cycleName, batches };

        if (format === 'excel') {
            return await generateProductionDataReport(response, reportData);
        }

        response.status(200).json({ message: 'success', data: reportData });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: 'Internal server error' });
    }
};
