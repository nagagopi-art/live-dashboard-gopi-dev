import ExcelHelper from "../../excel.js";
import { getDashboardLotReportFromDB } from "../../interfaces/db/processing-plant/dashboard-lot-report.js";

const toYesNo = (v) => (v ? "YES" : "NO");

const COLUMNS = [
    { key: "sNo", header: "S.NO", group: null, width: 6 },
    { key: "harvestDate", header: "Date", group: null, width: 14 },
    { key: "lot", header: "LOT", group: null, width: 12 },
    { key: "harvestPlanRaised", header: "Harvest Plan Raised", group: null, width: 18 },
    { key: "tripStatus", header: "Trip Status", group: null, width: 12 },
    { key: "qc1", header: "QC1", group: "Inward QC", width: 8 },
    { key: "qc2", header: "QC2", group: "Inward QC", width: 8 },
    { key: "postGrading", header: "Post Grading", group: "Chilled", width: 14 },
    { key: "chilledPacking", header: "Packing", group: "Chilled", width: 10 },
    { key: "onlineQc", header: "online-QC", group: "Frozen", width: 10 },
    { key: "frozenPacking", header: "Packing", group: "Frozen", width: 10 },
    { key: "finishedProductQc", header: "Finished product QC", group: "Frozen", width: 18 },
    { key: "freezingProductQc", header: "Freezing product QC", group: "Frozen", width: 18 },
    { key: "finishedProduct", header: "Finished Product", group: "Inventory", width: 18 },
    { key: "sawaramahColdStore", header: "Sawaramah cold store", group: "Inventory", width: 20 },
];

const RED_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE06666" } };
const HEADER_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFBDD7EE" } };
const GROUP_HEADER_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F81BD" } };
const THIN_BORDER = {
    top: { style: "thin", color: { argb: "FF888888" } },
    left: { style: "thin", color: { argb: "FF888888" } },
    bottom: { style: "thin", color: { argb: "FF888888" } },
    right: { style: "thin", color: { argb: "FF888888" } },
};

export const getDashboardLotReport = async (request, response) => {
    try {
        const rows = await getDashboardLotReportFromDB();

        const excel = new ExcelHelper();
        const sheet = excel.createSheet("Dashboard Lot Report");

        sheet.columns = COLUMNS.map((c) => ({ key: c.key, width: c.width }));
        const groupRow = sheet.getRow(1);
        const headerRow = sheet.getRow(2);
        let colIdx = 1;
        while (colIdx <= COLUMNS.length) {
            const col = COLUMNS[colIdx - 1];
            if (col.group) {
                let endIdx = colIdx;
                while (endIdx + 1 <= COLUMNS.length && COLUMNS[endIdx].group === col.group) {
                    endIdx++;
                }
                const startCell = groupRow.getCell(colIdx);
                startCell.value = col.group;
                if (endIdx > colIdx) {
                    sheet.mergeCells(1, colIdx, 1, endIdx);
                }
                colIdx = endIdx + 1;
            } else {
                sheet.mergeCells(1, colIdx, 2, colIdx);
                const cell = groupRow.getCell(colIdx);
                cell.value = col.header;
                colIdx++;
            }
        }
        COLUMNS.forEach((col, i) => {
            if (col.group) {
                headerRow.getCell(i + 1).value = col.header;
            }
        });

        for (let r = 1; r <= 2; r++) {
            const row = sheet.getRow(r);
            row.eachCell({ includeEmpty: true }, (cell) => {
                cell.font = { bold: true, color: { argb: r === 1 ? "FFFFFFFF" : "FF222222" }, size: 11 };
                cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
                cell.fill = r === 1 ? GROUP_HEADER_FILL : HEADER_FILL;
                cell.border = THIN_BORDER;
            });
            row.height = 22;
        }

        const dateColIdx = COLUMNS.findIndex((c) => c.key === "harvestDate") + 1;
        let groupStartRow = null;
        let groupDate = null;

        rows.forEach((r, idx) => {
            const dataRow = {
                sNo: idx + 1,
                harvestDate: r.harvest_date || "",
                lot: r.lot_id,
                harvestPlanRaised: toYesNo(r.harvest_plan_raised),
                tripStatus: toYesNo(r.trip_status),
                qc1: toYesNo(r.qc1),
                qc2: toYesNo(r.qc2),
                postGrading: toYesNo(r.post_grading),
                chilledPacking: toYesNo(r.chilled_packing),
                onlineQc: toYesNo(r.online_qc),
                frozenPacking: toYesNo(r.frozen_packing),
                finishedProductQc: toYesNo(r.finished_product_qc),
                freezingProductQc: toYesNo(r.freezing_product_qc),
                finishedProduct: toYesNo(r.finished_product),
                sawaramahColdStore: toYesNo(r.sawaramah_cold_store),
            };
            const addedRow = sheet.addRow(dataRow);
            const currentRowNum = addedRow.number;
            const currentDate = dataRow.harvestDate;

            if (groupDate === null) {
                groupDate = currentDate;
                groupStartRow = currentRowNum;
            } else if (currentDate !== groupDate) {
                if (currentRowNum - 1 > groupStartRow) {
                    sheet.mergeCells(groupStartRow, dateColIdx, currentRowNum - 1, dateColIdx);
                }
                groupDate = currentDate;
                groupStartRow = currentRowNum;
            }

            addedRow.eachCell({ includeEmpty: true }, (cell) => {
                cell.alignment = { vertical: "middle", horizontal: "center" };
                cell.border = THIN_BORDER;
                if (cell.value === "NO") {
                    cell.fill = RED_FILL;
                    cell.font = { color: { argb: "FFFFFFFF" }, bold: true };
                }
            });

            if (idx === rows.length - 1 && groupStartRow !== null && currentRowNum > groupStartRow) {
                sheet.mergeCells(groupStartRow, dateColIdx, currentRowNum, dateColIdx);
            }
        });

        const filename = `dashboard-lot-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
        await excel.sendFileToUser(response, filename);
    } catch (error) {
        return response.status(400).send({ error: error.message || String(error) });
    }
};
