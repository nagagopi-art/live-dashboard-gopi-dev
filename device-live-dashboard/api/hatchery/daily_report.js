import { getAllHatcheriesFromDB } from '../../interfaces/db/hatchery/hatcheries.js';
import {
    getActiveTankTransfersForDate,
    getDailyFeedUsageForTanks,
    getDailyAlgaeChemUsageForTanks,
    getDailyChemUsageForTanks,
    getDailyProbioticUsageForTanks,
    getFeedMasterList,
    getAlgaeChemMasterList,
    getChemMasterList,
    getProbioticMasterList
} from '../../interfaces/db/hatchery/daily_report.js';
import { calculateCurrentStage } from '../../utils/stageUtils.js';
import { generateHatcheryDailyConsumptionReport } from '../../excel-templates.js';
import { logger } from '../../interfaces/logger.js';

export const getHatcheryDailyConsumptionReport = async (request, response) => {
    try {
        const { date, timezone = 'Asia/Riyadh', format } = request.query;

        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return response.status(400).json({ success: false, error: 'date query param is required in YYYY-MM-DD format' });
        }

        const hatcheries = await getAllHatcheriesFromDB();

        // Flatten Neo4j hierarchy into sections with their tank IDs
        const sections = [];
        for (const hatchery of hatcheries) {
            for (const unitName of Object.keys(hatchery.hatcheryUnits || {})) {
                const unit = hatchery.hatcheryUnits[unitName];
                for (const section of unit.sections || []) {
                    const tankIds = (section.hatcheryTanks || [])
                        .filter(t => t.id)
                        .map(t => t.id);
                    if (tankIds.length > 0) {
                        sections.push({ sectionName: section.name, tankIds });
                    }
                }
            }
        }

        // For each section get active tanks + usage on the date
        const sectionData = [];
        for (const section of sections) {
            const activeTanks = await getActiveTankTransfersForDate(date, timezone, section.tankIds);
            if (activeTanks.length === 0) continue;

            const tanksWithStage = activeTanks.map(t => ({
                ...t,
                plStage: calculateCurrentStage(t.stockingStage, t.daysElapsed)
            }));

            const activeTankIds = tanksWithStage.map(t => t.tankId);

            const [feedUsage, algaeChemUsage, chemUsage, probioticUsage] = await Promise.all([
                getDailyFeedUsageForTanks(date, activeTankIds),
                getDailyAlgaeChemUsageForTanks(date, activeTankIds),
                getDailyChemUsageForTanks(date, activeTankIds),
                getDailyProbioticUsageForTanks(date, activeTankIds)
            ]);

            sectionData.push({
                sectionName: section.sectionName,
                tanks: tanksWithStage,
                feedUsage,
                algaeChemUsage,
                chemUsage,
                probioticUsage
            });
        }

        const [feedMasterList, algaeChemMasterList, chemMasterList, probioticMasterList] = await Promise.all([
            getFeedMasterList(),
            getAlgaeChemMasterList(),
            getChemMasterList(),
            getProbioticMasterList()
        ]);

        const reportData = { date, sectionData, feedMasterList, algaeChemMasterList, chemMasterList, probioticMasterList };

        if (format === 'excel') {
            return await generateHatcheryDailyConsumptionReport(response, reportData);
        }

        response.status(200).json({ message: 'success', data: reportData });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: 'Internal server error' });
    }
};
