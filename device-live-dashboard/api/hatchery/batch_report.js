import { getBatchInventoryReportFromDB } from '../../interfaces/db/hatchery/batch_report.js';
import { generateBatchInventoryExcelReport } from '../../excel-templates.js';
import { logger } from '../../interfaces/logger.js';

export const getBatchInventoryReport = async (request, response) => {
    try {
        const { batchId } = request.params;
        const { timezone = 'Asia/Riyadh', format } = request.query;

        const reportData = await getBatchInventoryReportFromDB(batchId, timezone);

        if (!reportData) {
            return response.status(404).json({ success: false, error: 'Batch not found' });
        }

        if (format === 'excel') {
            return await generateBatchInventoryExcelReport(response, reportData);
        }

        response.status(200).json({ message: 'success', data: reportData });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: 'Internal server error' });
    }
};
