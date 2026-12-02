import ExcelHelper from "./excel.js";
import { getDateString, alphanumericSort } from './utils.js';

export async function generateDOExcelReport(res, finalResults, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('DO Morning Evening Report');

    const pondIdsWithData = [...new Set(finalResults.map(x => x.pondId))].sort();
    const dates = [...new Set(finalResults.map(x => getDateString(x.date)))].sort().reverse();

    // Group ponds by sectionId based on the new pondsMap structure
    const pondsBySection = {};
    const pondNameMap = {};

    // Process the new pondsMap structure
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        const sectionId = sectorId;
        if (!pondsBySection[sectionId]) pondsBySection[sectionId] = [];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
                if (pondIdsWithData.includes(pondId)) pondsBySection[sectionId].push(pondId);
            }
        }
    }
    // If there are ponds with data that weren't found in the pondsMap, add them to 'unknown' section
    const mappedPondIds = Object.keys(pondNameMap);
    const unmappedPonds = pondIdsWithData.filter(id => !mappedPondIds.includes(id));
    if (unmappedPonds.length > 0) {
        if (!pondsBySection['unknown']) pondsBySection['unknown'] = [];
        pondsBySection['unknown'].push(...unmappedPonds);
    }

    // Create data table
    const table = {};
    for (const row of finalResults) {
        const date = getDateString(row.date);
        if (!table[date]) table[date] = {};
        if (!table[date][row.pondId]) table[date][row.pondId] = {};
        if (row.hasOwnProperty('doAM') || row.hasOwnProperty('doPM')) {
            if (!table[date][row.pondId]['AM']) table[date][row.pondId]['AM'] = {};
            if (!table[date][row.pondId]['PM']) table[date][row.pondId]['PM'] = {};
            if (row.doAM !== undefined) {
                table[date][row.pondId]['AM'].do = row.doAM;
                table[date][row.pondId]['AM'].temp = row.tempAM;
                table[date][row.pondId]['AM'].transparency = row.transparencyAm;
                table[date][row.pondId]['AM'].ph = row.phAm;
            }
            if (row.doPM !== undefined) {
                table[date][row.pondId]['PM'].do = row.doPM;
                table[date][row.pondId]['PM'].temp = row.tempPM;
                table[date][row.pondId]['PM'].transparency = row.transparencyPm;
                table[date][row.pondId]['PM'].ph = row.phPm;
            }
            table[date][row.pondId]['waterExchange'] = row.waterExchange;
            table[date][row.pondId]['aerationHp'] = row.aerationHp;
            table[date][row.pondId]['salinity'] = row.salinity;
        } else {
            table[date][row.pondId][row.meridiem] = row;
        }
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    let currentRow = 1;
    const sectionIds = Object.keys(pondsBySection).sort((a, b) => {
        const nameA = pondsMap[a]?.name || a;
        const nameB = pondsMap[b]?.name || b;
        return alphanumericSort(nameA, nameB);
    });
    for (let s = 0; s < sectionIds.length; s++) {
        const sectionId = sectionIds[s];
        let sectionPonds = pondsBySection[sectionId];
        if (!sectionPonds || sectionPonds.length === 0) continue;
        // Sort pond ids by pond name ascending
        sectionPonds = sectionPonds.slice().sort((a, b) => {
            const nameA = pondNameMap[a] || '';
            const nameB = pondNameMap[b] || '';
            return alphanumericSort(nameA, nameB);
        });
        const sectionName = pondsMap[sectionId]?.name || sectionId;
        const sectionHeaderRow = [sectionName, '', '', '', '', '', '', '', '', '', '', ''];
        const headerRow = ['Date', 'Pond Name', 'DO AM', 'DO PM', 'Temp AM', 'Temp PM', 'Trans AM', 'Trans PM', 'pH AM', 'pH PM', 'Salinity', 'Water Exchange', 'Aeration'];
        const rows = [];
        for (const date of dates) {
            for (let p = 0; p < sectionPonds.length; p++) {
                const pondId = sectionPonds[p];
                const am = table[date]?.[pondId]?.AM;
                const pm = table[date]?.[pondId]?.PM;
                // DO values: set to 'ERR' if exponential string
                let doAM = am ? am.do : '';
                let doPM = pm ? pm.do : '';
                if (typeof doAM === 'string' && /e[+-]?\d+/i.test(doAM)) {
                    doAM = 'ERR';
                } else if (typeof doAM === 'number' || (typeof doAM === 'string' && doAM !== '' && doAM !== undefined && doAM !== null)) {
                    doAM = Number(doAM) > 0 ? fmt(doAM) : 'ERR';
                }
                if (typeof doPM === 'string' && /e[+-]?\d+/i.test(doPM)) {
                    doPM = 'ERR';
                } else if (typeof doPM === 'number' || (typeof doPM === 'string' && doPM !== '' && doPM !== undefined && doPM !== null)) {
                    doPM = Number(doPM) > 0 ? fmt(doPM) : 'ERR';
                }
                const row = [
                    date,
                    pondNameMap[pondId] || pondId,
                    doAM,
                    doPM,
                    am ? fmt(am.temp) : '',
                    pm ? fmt(pm.temp) : '',
                    am ? fmt(am.transparency) : '',
                    pm ? fmt(pm.transparency) : '',
                    am ? fmt(am.ph) : '',
                    pm ? fmt(pm.ph) : '',
                    table[date]?.[pondId]?.salinity !== undefined ? fmt(table[date][pondId].salinity) : '',
                    table[date]?.[pondId]?.waterExchange !== undefined ? fmt(table[date][pondId].waterExchange) : '',
                    table[date]?.[pondId]?.aerationHp !== undefined ? fmt(table[date][pondId].aerationHp) : ''
                ];
                rows.push(row);
            }
        }
        // Add headers and rows to Excel for this section
        excel.addRows([sectionHeaderRow, headerRow, ...rows]);
        const totalCols = 13;
        // Merge cells for section header
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });
        // Set header styles
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(currentRow + 1, col, { subHeader: true });
        }
        // Set row heights
        excel.setRowHeight(currentRow, 32);
        excel.setRowHeight(currentRow + 1, 32);
        // Set data row styles
        for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
            const excelRowNum = currentRow + 2 + rowIdx;
            excel.setRowHeight(excelRowNum, 32);
            const isEvenRow = rowIdx % 2 === 0;
            for (let col = 1; col <= totalCols; col++) {
                excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
                // DO columns are at index 3 (DO AM) and 4 (DO PM)
                const isDOCol = (col === 3 || col === 4);
                if (isDOCol) {
                    let cellValue = rows[rowIdx][col - 1];
                    // Always fill red if value is 'ERR'
                    if (cellValue === 'ERR') {
                        excel.setCellStyle(excelRowNum, col, {
                            style: {
                                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } },
                                font: { color: { argb: 'FFFFFFFF' } },
                            }
                        });
                        continue;
                    }
                    // Check for exponential notation (should not occur now, but for safety)
                    if (typeof cellValue === 'number') cellValue = cellValue.toString();
                    if (typeof cellValue === 'string' && /e[+-]?\d+/i.test(cellValue)) {
                        excel.setCellStyle(excelRowNum, col, {
                            style: {
                                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } },
                                font: { color: { argb: 'FFFFFFFF' } },
                            }
                        });
                        if (rows[rowIdx][col - 1] !== 'ERR') rows[rowIdx][col - 1] = 'ERR';
                        continue;
                    }
                    if (cellValue !== '' && cellValue !== 'ERR') {
                        let doVal = Number(cellValue);
                        if (!isNaN(doVal)) {
                            if (doVal < 3 || doVal > 15) {
                                excel.setCellStyle(excelRowNum, col, {
                                    style: {
                                        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } },
                                        font: { color: { argb: 'FFFFFFFF' } },
                                    }
                                });
                                continue;
                            }
                            if (doVal >= 3 && doVal < 4) {
                                excel.setCellStyle(excelRowNum, col, {
                                    style: {
                                        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF9900' } },
                                        font: { color: { argb: 'FF222222' } },
                                    }
                                });
                                continue;
                            }
                        }
                    }
                }
            }
        }
        // Add 2 empty rows between sections (not after last section)
        if (s < sectionIds.length - 1) {
            excel.addRows([[''], ['']]);
            currentRow += 2;
        }
        currentRow += rows.length + 2;
    }
    await excel.sendFileToUser(res, "DO-report.xlsx");
}

export async function generateWaterParameterExcelReport(res, waterParameters, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('Water Parameters Report');

    const pondIdsWithData = [...new Set(waterParameters.map(x => x.pondId))].sort();

    // Group ponds by sectionId based on the pondsMap structure
    const pondsBySection = {};
    const pondNameMap = {};

    // Process the pondsMap structure
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        const sectionId = sectorId;
        if (!pondsBySection[sectionId]) pondsBySection[sectionId] = [];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
                if (pondIdsWithData.includes(pondId)) pondsBySection[sectionId].push(pondId);
            }
        }
    }

    // If there are ponds with data that weren't found in the pondsMap, add them to 'unknown' section
    const mappedPondIds = Object.keys(pondNameMap);
    const unmappedPonds = pondIdsWithData.filter(id => !mappedPondIds.includes(id));
    if (unmappedPonds.length > 0) {
        if (!pondsBySection['unknown']) pondsBySection['unknown'] = [];
        pondsBySection['unknown'].push(...unmappedPonds);
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    let currentRow = 1;
    const sectionIds = Object.keys(pondsBySection).sort((a, b) => {
        const nameA = pondsMap[a]?.name || a;
        const nameB = pondsMap[b]?.name || b;
        return alphanumericSort(nameA, nameB);
    });

    for (let s = 0; s < sectionIds.length; s++) {
        const sectionId = sectionIds[s];
        let sectionPonds = pondsBySection[sectionId];
        if (!sectionPonds || sectionPonds.length === 0) continue;

        // Sort pond ids by pond name ascending
        sectionPonds = sectionPonds.slice().sort((a, b) => {
            const nameA = pondNameMap[a] || '';
            const nameB = pondNameMap[b] || '';
            return alphanumericSort(nameA, nameB);
        });

        const sectionName = pondsMap[sectionId]?.name || sectionId;

        // Create section header
        const sectionHeaderRow = [sectionName, '', '', '', '', '', '', '', '', '', '', ''];

        // Create fixed header row (only once per section)
        const headerRow = ['Pond Name', 'DOC', 'DO AM', 'DO PM', 'Temperature AM', 'Temperature PM', 'Salinity', 'pH AM', 'pH PM', 'Trans AM', 'Trans PM', 'Water Exchange'];

        // Create data rows - one row per pond
        const dataRows = [];
        for (const pondId of sectionPonds) {
            const waterParam = waterParameters.find(x => x.pondId === pondId) || {};
            const pondName = pondNameMap[pondId] || pondId;

            dataRows.push([
                pondName,
                waterParam.doc || '',
                fmt(waterParam.doAM) || '',
                fmt(waterParam.doPM) || '',
                fmt(waterParam.tempAM) || '',
                fmt(waterParam.tempPM) || '',
                fmt(waterParam.salinity) || '',
                fmt(waterParam.phAm) || '',
                fmt(waterParam.phPm) || '',
                fmt(waterParam.transparencyAm) || '',
                fmt(waterParam.transparencyPm) || '',
                fmt(waterParam.waterExchange) || ''
            ]);
        }

        // Add rows to Excel
        excel.addRows([sectionHeaderRow, headerRow, ...dataRows]);

        const totalCols = 12;

        // Merge cells for section header (spans all 12 columns)
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });

        // Set header row styles
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(currentRow + 1, col, { subHeader: true });
        }

        // Set data row styles
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            const excelRowNum = currentRow + 2 + rowIdx;
            const isEvenRow = rowIdx % 2 === 0;
            for (let col = 1; col <= totalCols; col++) {
                excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
            }
        }

        // Set row heights
        excel.setRowHeight(currentRow, 32);
        excel.setRowHeight(currentRow + 1, 32);
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            excel.setRowHeight(currentRow + 2 + rowIdx, 32);
        }

        // Add spacing between sections (not after last section)
        if (s < sectionIds.length - 1) {
            excel.addRows([[''], ['']]);
            currentRow += 2;
        }
        currentRow += 2 + dataRows.length;
    }

    await excel.sendFileToUser(res, "Water-Parameters-Report.xlsx");
}

export async function generateAeratorRunningStatusExcelReport(res, aeratorStatusData, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('Aerator Running Status Report');

    const pondIdsWithData = [...new Set(aeratorStatusData.map(x => x.pondId))].sort();

    // Group ponds by sectionId based on the pondsMap structure
    const pondsBySection = {};
    const pondNameMap = {};

    // Process the pondsMap structure
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        const sectionId = sectorId;
        if (!pondsBySection[sectionId]) pondsBySection[sectionId] = [];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
                if (pondIdsWithData.includes(pondId)) pondsBySection[sectionId].push(pondId);
            }
        }
    }

    // If there are ponds with data that weren't found in the pondsMap, add them to 'unknown' section
    const mappedPondIds = Object.keys(pondNameMap);
    const unmappedPonds = pondIdsWithData.filter(id => !mappedPondIds.includes(id));
    if (unmappedPonds.length > 0) {
        if (!pondsBySection['unknown']) pondsBySection['unknown'] = [];
        pondsBySection['unknown'].push(...unmappedPonds);
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    let currentRow = 1;
    const sectionIds = Object.keys(pondsBySection).sort((a, b) => {
        const nameA = pondsMap[a]?.name || a;
        const nameB = pondsMap[b]?.name || b;
        return alphanumericSort(nameA, nameB);
    });

    for (let s = 0; s < sectionIds.length; s++) {
        const sectionId = sectionIds[s];
        let sectionPonds = pondsBySection[sectionId];
        if (!sectionPonds || sectionPonds.length === 0) continue;

        // Sort pond ids by pond name ascending
        sectionPonds = sectionPonds.slice().sort((a, b) => {
            const nameA = pondNameMap[a] || '';
            const nameB = pondNameMap[b] || '';
            return alphanumericSort(nameA, nameB);
        });

        const sectionName = pondsMap[sectionId]?.name || sectionId;

        // Create section header
        const sectionHeaderRow = [sectionName, '', '', '', '', '', '', '', '', '', '', '', '', ''];

        // Create fixed header row (only once per section)
        const headerRow = [
            'Pond Name', 'DOC', 'Stocking Density', 'Dissolved Oxygen (AM) PPM', 'Biomass (kg)',
            'Number Of Aerators Working', 'Number Of Aerators Not Working', 'Leaves Not Working In The Running  Aerators', 'Total HP Running In The Pond',
            'Requested (HP)', 'Current Biomass Carrying Capacity (KG)', 'Required Biomass Carrying Capacity (KG)',
            'Water Exchange', 'Flow Through'
        ];

        // Create data rows - one row per pond
        const dataRows = [];
        for (const pondId of sectionPonds) {
            const aeratorData = aeratorStatusData.find(x => x.pondId === pondId) || {};
            const pondName = pondNameMap[pondId] || pondId;

            dataRows.push([
                pondName,
                aeratorData.doc || '',
                fmt(aeratorData.stockingDensity) || '',
                fmt(aeratorData.doAM) || '',
                fmt(aeratorData.biomass) || '',
                aeratorData.aeratorsWorking || '',
                aeratorData.aeratorsNotWorking || '',
                aeratorData.leavesNotWorking || '',
                fmt(aeratorData.totalHpRunning) || '',
                fmt(aeratorData.requestedHp) || '',
                fmt(aeratorData.currentCarryingCapacity) || '',
                fmt(aeratorData.requiredCarryingCapacity) || '',
                aeratorData.waterExchange !== undefined ? (aeratorData.waterExchange ? 'Yes' : 'No') : '',
                aeratorData.flowThrough !== undefined ? (aeratorData.flowThrough ? 'Yes' : 'No') : ''
            ]);
        }

        // Add rows to Excel
        excel.addRows([sectionHeaderRow, headerRow, ...dataRows]);

        const totalCols = 14;

        // Merge cells for section header (spans all 14 columns)
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });

        // Set header row styles
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(currentRow + 1, col, { subHeader: true });
        }

        // Set data row styles
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            const excelRowNum = currentRow + 2 + rowIdx;
            const isEvenRow = rowIdx % 2 === 0;
            for (let col = 1; col <= totalCols; col++) {
                excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
            }
        }

        // Set row heights
        excel.setRowHeight(currentRow, 32);
        excel.setRowHeight(currentRow + 1, 32);
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            excel.setRowHeight(currentRow + 2 + rowIdx, 32);
        }

        // Add spacing between sections (not after last section)
        if (s < sectionIds.length - 1) {
            excel.addRows([[''], ['']]);
            currentRow += 2;
        }
        currentRow += 2 + dataRows.length;
    }

    await excel.sendFileToUser(res, "Aerator-Running-Status-Report.xlsx");
}

export async function generateWaterCultureExcelReport(res, waterCultures, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('Water Culture Report');

    const pondIdsWithData = [...new Set(waterCultures.map(x => x.pondId))].sort();

    // Group ponds by sectionId based on the pondsMap structure
    const pondsBySection = {};
    const pondNameMap = {};

    // Process the pondsMap structure
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        const sectionId = sectorId;
        if (!pondsBySection[sectionId]) pondsBySection[sectionId] = [];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
                if (pondIdsWithData.includes(pondId)) pondsBySection[sectionId].push(pondId);
            }
        }
    }

    // If there are ponds with data that weren't found in the pondsMap, add them to 'unknown' section
    const mappedPondIds = Object.keys(pondNameMap);
    const unmappedPonds = pondIdsWithData.filter(id => !mappedPondIds.includes(id));
    if (unmappedPonds.length > 0) {
        if (!pondsBySection['unknown']) pondsBySection['unknown'] = [];
        pondsBySection['unknown'].push(...unmappedPonds);
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    let currentRow = 1;
    const sectionIds = Object.keys(pondsBySection).sort((a, b) => {
        const nameA = pondsMap[a]?.name || a;
        const nameB = pondsMap[b]?.name || b;
        return alphanumericSort(nameA, nameB);
    });

    for (let s = 0; s < sectionIds.length; s++) {
        const sectionId = sectionIds[s];
        let sectionPonds = pondsBySection[sectionId];
        if (!sectionPonds || sectionPonds.length === 0) continue;

        // Sort pond ids by pond name ascending
        sectionPonds = sectionPonds.slice().sort((a, b) => {
            const nameA = pondNameMap[a] || '';
            const nameB = pondNameMap[b] || '';
            return alphanumericSort(nameA, nameB);
        });

        const sectionName = pondsMap[sectionId]?.name || sectionId;

        // Create section header
        const sectionHeaderRow = [sectionName, '', '', '', '', '', '', '', '', '', '', '', '', '', ''];

        // Create header row for water culture fields
        const headerRow = [
            'Pond Name', 'Water Fill Date', 'Water End Date', 'CuSO4 Date', 'CuSO4 Qty', 'Tricholorofon Date', 'Tricholorofon Qty',
            'Baccosafe Date', 'Baccosafe Qty', 'EM Date', 'EM Qty', 'Molasses Date', 'Molasses Qty', 'Urea 1st Date', 'Urea 1st Qty',
            'DAP 1st Date', 'DAP 1st Qty', 'Urea 2nd Date', 'Urea 2nd Qty', 'DAP 2nd Date', 'DAP 2nd Qty'
        ];

        // Create data rows - one row per pond
        const dataRows = [];
        for (const pondId of sectionPonds) {
            const waterCulture = waterCultures.find(x => x.pondId === pondId) || {};
            const pondName = pondNameMap[pondId] || pondId;

            dataRows.push([
                pondName,
                waterCulture.waterFillDate || '',
                waterCulture.waterEndDate || '',
                waterCulture.cuSo4Date || '',
                fmt(waterCulture.cuSo4Quantity) || '',
                waterCulture.tricholorofonDate || '',
                fmt(waterCulture.tricholorofonQuantity) || '',
                waterCulture.baccosafeDate || '',
                fmt(waterCulture.baccosafeQuantity) || '',
                waterCulture.emDate || '',
                fmt(waterCulture.emQuantity) || '',
                waterCulture.molassesDate || '',
                fmt(waterCulture.molassesQuantity) || '',
                waterCulture.ureaFirstDoseDate || '',
                fmt(waterCulture.ureaFirstDoseQuantity) || '',
                waterCulture.dapFirstDoseDate || '',
                fmt(waterCulture.dapFirstDoseQuantity) || '',
                waterCulture.ureaSecondDoseDate || '',
                fmt(waterCulture.ureaSecondDoseQuantity) || '',
                waterCulture.dapSecondDoseDate || '',
                fmt(waterCulture.dapSecondDoseQuantity) || ''
            ]);
        }

        // Add rows to Excel
        excel.addRows([sectionHeaderRow, headerRow, ...dataRows]);

        const totalCols = 21;

        // Merge cells for section header (spans all columns)
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });

        // Set header row styles
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(currentRow + 1, col, { subHeader: true });
        }

        // Set data row styles
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            const excelRowNum = currentRow + 2 + rowIdx;
            const isEvenRow = rowIdx % 2 === 0;
            for (let col = 1; col <= totalCols; col++) {
                excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
            }
        }

        // Set row heights
        excel.setRowHeight(currentRow, 32);
        excel.setRowHeight(currentRow + 1, 32);
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            excel.setRowHeight(currentRow + 2 + rowIdx, 32);
        }

        // Add spacing between sections (not after last section)
        if (s < sectionIds.length - 1) {
            excel.addRows([[''], ['']]);
            currentRow += 2;
        }
        currentRow += 2 + dataRows.length;
    }

    await excel.sendFileToUser(res, "Water-Culture-Report.xlsx");
}

export async function generatePondPreparationExcelReport(res, pondPreparations, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('Pond Preparation Report');

    const pondIdsWithData = [...new Set(pondPreparations.map(x => x.pondId))].sort();

    // Group ponds by sectionId based on the pondsMap structure
    const pondsBySection = {};
    const pondNameMap = {};

    // Process the pondsMap structure
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        const sectionId = sectorId;
        if (!pondsBySection[sectionId]) pondsBySection[sectionId] = [];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
                if (pondIdsWithData.includes(pondId)) pondsBySection[sectionId].push(pondId);
            }
        }
    }

    // If there are ponds with data that weren't found in the pondsMap, add them to 'unknown' section
    const mappedPondIds = Object.keys(pondNameMap);
    const unmappedPonds = pondIdsWithData.filter(id => !mappedPondIds.includes(id));
    if (unmappedPonds.length > 0) {
        if (!pondsBySection['unknown']) pondsBySection['unknown'] = [];
        pondsBySection['unknown'].push(...unmappedPonds);
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    let currentRow = 1;
    const sectionIds = Object.keys(pondsBySection).sort((a, b) => {
        const nameA = pondsMap[a]?.name || a;
        const nameB = pondsMap[b]?.name || b;
        return alphanumericSort(nameA, nameB);
    });

    for (let s = 0; s < sectionIds.length; s++) {
        const sectionId = sectionIds[s];
        let sectionPonds = pondsBySection[sectionId];
        if (!sectionPonds || sectionPonds.length === 0) continue;

        // Sort pond ids by pond name ascending
        sectionPonds = sectionPonds.slice().sort((a, b) => {
            const nameA = pondNameMap[a] || '';
            const nameB = pondNameMap[b] || '';
            return alphanumericSort(nameA, nameB);
        });

        const sectionName = pondsMap[sectionId]?.name || sectionId;

        // Create section header
        const sectionHeaderRow = [sectionName, '', '', '', '', '', '', '', ''];

        // Create header row for pond preparation fields
        const headerRow = [
            'Pond Name', 'Agri Lime Date', 'Agri Lime Qty', 'Hydrate Lime Date', 'Hydrate Lime Qty',
            'Ghee Dalda Date', 'Ghee Dalda Qty', 'Ammonium Date', 'Ammonium Qty'
        ];

        // Create data rows - one row per pond
        const dataRows = [];
        for (const pondId of sectionPonds) {
            const pondPrep = pondPreparations.find(x => x.pondId === pondId) || {};
            const pondName = pondNameMap[pondId] || pondId;

            dataRows.push([
                pondName,
                pondPrep.agriLimeDate || '',
                fmt(pondPrep.agriLimeQuantity) || '',
                pondPrep.hydrateLimeDate || '',
                fmt(pondPrep.hydrateLimeQuantity) || '',
                pondPrep.gheeDaldaDate || '',
                fmt(pondPrep.gheeDaldaQuantity) || '',
                pondPrep.ammoniumDate || '',
                fmt(pondPrep.ammoniumQuantity) || ''
            ]);
        }

        // Add rows to Excel
        excel.addRows([sectionHeaderRow, headerRow, ...dataRows]);

        const totalCols = 9;

        // Merge cells for section header (spans all columns)
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });

        // Set header row styles
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(currentRow + 1, col, { subHeader: true });
        }

        // Set data row styles
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            const excelRowNum = currentRow + 2 + rowIdx;
            const isEvenRow = rowIdx % 2 === 0;
            for (let col = 1; col <= totalCols; col++) {
                excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
            }
        }

        // Set row heights
        excel.setRowHeight(currentRow, 32);
        excel.setRowHeight(currentRow + 1, 32);
        for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
            excel.setRowHeight(currentRow + 2 + rowIdx, 32);
        }

        // Add spacing between sections (not after last section)
        if (s < sectionIds.length - 1) {
            excel.addRows([[''], ['']]);
            currentRow += 2;
        }
        currentRow += 2 + dataRows.length;
    }

    await excel.sendFileToUser(res, "Pond-Preparation-Report.xlsx");
}

// Generate Transport & Acclimatization Excel Report
export async function generateTransportAcclimatizationExcelReport(res, transportData) {
    const excel = new ExcelHelper();
    excel.createSheet('Transport & Acclimatization');

    if (!transportData || !transportData.transport) {
        throw new Error('Invalid transport data provided');
    }

    const { transport, seedShipments = [], acclimatizations = [] } = transportData;

    // Helper function to format date
    function formatDate(dateStr) {
        if (!dateStr) return '';
        try {
            return new Date(dateStr).toLocaleDateString('en-GB');
        } catch {
            return dateStr;
        }
    }

    // Helper function to format time from minutes to HH:MM format
    function formatTime(timeValue) {
        if (!timeValue && timeValue !== 0) return '';
        if (typeof timeValue === 'string' && timeValue.includes(':')) return timeValue;

        // Convert minutes to HH:MM format
        const totalMinutes = parseInt(timeValue);
        if (isNaN(totalMinutes)) return timeValue;

        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
    }

    // Helper function to handle null/undefined values
    function safeValue(value) {
        return (value !== null && value !== undefined) ? value : '';
    }

    let currentRow = 3; // Start from row 3 to leave 2 empty rows at top

    // Header Section - POND (H1) - spans columns B to C
    excel.worksheet.mergeCells(`B${currentRow}:C${currentRow}`);
    const headerCell = excel.worksheet.getCell(`B${currentRow}`);
    headerCell.value = `POND (${transportData.pondName || 'H1'})`;
    headerCell.alignment = { horizontal: 'center', vertical: 'middle' };
    headerCell.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    headerCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    headerCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };
    excel.setRowHeight(currentRow, 25);
    currentRow++;

    // Main Title - spans columns B to C
    excel.worksheet.mergeCells(`B${currentRow}:C${currentRow}`);
    const titleCell = excel.worksheet.getCell(`B${currentRow}`);
    titleCell.value = 'Transport & Acclimatization';
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    titleCell.font = { bold: true, size: 12, color: { argb: 'FF000000' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F3FF' } };
    titleCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };
    excel.setRowHeight(currentRow, 30);
    currentRow++;

    // Transport Details Table
    const transportDetails = [
        ['Farm', transport.farmCode || '2'],
        ['Serial No', transport.serialNo || '1'],
        ['Date of shipment', formatDate(transport.shipmentDate)],
        ['Vehicle Number', transport.vehicleNumber || ''],
        ['Driver ID', transport.driverId || ''],
        ['Departure time from Hatchery', formatTime(transport.departureTime)],
        ['Estimated Arrival at pond', formatTime(transport.estimatedArrival)]
    ];

    // Add tank origin/age rows - always add 4 rows as shown in the image
    for (let i = 1; i <= 4; i++) {
        const tankAge = transport[`tankOriginAge${i}`];
        transportDetails.push([`Tank PL Origin / Age`, tankAge || '']);
    }

    // Create transport details section (starting from column B)
    for (const [label, value] of transportDetails) {
        excel.worksheet.getCell(`B${currentRow}`).value = label;
        excel.worksheet.getCell(`C${currentRow}`).value = value;

        // Style label cell
        const labelCell = excel.worksheet.getCell(`B${currentRow}`);
        labelCell.alignment = { horizontal: 'left', vertical: 'middle' };
        labelCell.font = { size: 10 };
        labelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } };
        labelCell.border = {
            top: { style: 'thin' }, bottom: { style: 'thin' },
            left: { style: 'thin' }, right: { style: 'thin' }
        };

        // Style value cell
        const valueCell = excel.worksheet.getCell(`C${currentRow}`);
        valueCell.alignment = { horizontal: 'center', vertical: 'middle' };
        valueCell.font = { size: 10 };
        valueCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
        valueCell.border = {
            top: { style: 'thin' }, bottom: { style: 'thin' },
            left: { style: 'thin' }, right: { style: 'thin' }
        };

        currentRow++;
    }

    currentRow++; // Add spacing

    // Store the row where sections begin
    const sectionsStartRow = currentRow;

    // SEED SHIPMENT header (columns B to E)
    excel.worksheet.mergeCells(`B${currentRow}:E${currentRow}`);
    const seedHeaderCell = excel.worksheet.getCell(`B${currentRow}`);
    seedHeaderCell.value = 'SEED SHIPMENT';
    seedHeaderCell.alignment = { horizontal: 'center', vertical: 'middle' };
    seedHeaderCell.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    seedHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    seedHeaderCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };
    excel.setRowHeight(currentRow, 25);

    // ACCLIMATIZATION header (columns G to J)
    excel.worksheet.mergeCells(`G${currentRow}:J${currentRow}`);
    const acclimationHeaderCell = excel.worksheet.getCell(`G${currentRow}`);
    acclimationHeaderCell.value = 'ACCLIMATIZATION';
    acclimationHeaderCell.alignment = { horizontal: 'center', vertical: 'middle' };
    acclimationHeaderCell.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    acclimationHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    acclimationHeaderCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };

    currentRow++;

    // SEED SHIPMENT table headers (columns B, C, D)
    excel.worksheet.mergeCells(`B${currentRow}:C${currentRow}`);
    const seedTubCell = excel.worksheet.getCell(`B${currentRow}`);
    seedTubCell.value = 'Tub';
    seedTubCell.alignment = { horizontal: 'center', vertical: 'middle' };
    seedTubCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    seedTubCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    seedTubCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };
    const seedHeaders = ['1', '2'];
    for (let i = 0; i < seedHeaders.length; i++) {
        const seedCell = excel.worksheet.getCell(`${String.fromCharCode(68 + i)}${currentRow}`); // B, C, D
        seedCell.value = seedHeaders[i];
        seedCell.alignment = { horizontal: 'center', vertical: 'middle' };
        seedCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
        seedCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
        seedCell.border = {
            top: { style: 'thin' }, bottom: { style: 'thin' },
            left: { style: 'thin' }, right: { style: 'thin' }
        };
    }

    // ACCLIMATIZATION table headers (columns G, H, I, J)
    const acclimatizationHeaders = ['', 'Tub', '1', '2'];
    for (let i = 0; i < acclimatizationHeaders.length; i++) {
        const acclCell = excel.worksheet.getCell(`${String.fromCharCode(71 + i)}${currentRow}`); // H, I, J
        acclCell.value = acclimatizationHeaders[i];
        acclCell.alignment = { horizontal: 'center', vertical: 'middle' };
        acclCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
        acclCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
        acclCell.border = {
            top: { style: 'thin' }, bottom: { style: 'thin' },
            left: { style: 'thin' }, right: { style: 'thin' }
        };
    }
    currentRow++;

    // Add START section for ACCLIMATIZATION (column G as vertical label)
    excel.worksheet.mergeCells(`G${currentRow}:G${currentRow + 4}`);
    const startCell = excel.worksheet.getCell(`G${currentRow}`);
    startCell.value = 'START';
    startCell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90 };
    startCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    startCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    startCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };

    // SEED SHIPMENT and ACCLIMATIZATION data rows (parallel)
    const seedRowLabels = ['PL (M) Loaded', 'PL ABW (mg)', 'PL Density ( g/L)', 'Salinity ( ppt )', 'pH'];
    const acclParams = ['Time', 'Temperature ( C )', 'DO', 'pH', 'Salinity'];

    // Get seed shipment data
    const tub1SeedData = seedShipments.find(s => s.tubNumber === 1 || s.tubNumber === '1') || {};
    const tub2SeedData = seedShipments.find(s => s.tubNumber === 2 || s.tubNumber === '2') || {};

    // Get acclimatization data
    const tub1AcclData = acclimatizations.find(a => a.tubNumber === 1 || a.tubNumber === '1') || {};
    const tub2AcclData = acclimatizations.find(a => a.tubNumber === 2 || a.tubNumber === '2') || {};

    // Combine all rows: 5 SEED SHIPMENT rows + 4 Water Temperature/DO rows = 9 total rows
    const allRowLabels = [
        'PL (M) Loaded', 'PL ABW (mg)', 'PL Density ( g/L)', 'Salinity ( ppt )', 'pH',
        'Water Temperature Start', 'Water Temperature End', 'DO Start', 'DO End'
    ];

    for (let i = 0; i < allRowLabels.length; i++) {
        const rowLabel = allRowLabels[i];

        if (i < 5) {
            // SEED SHIPMENT rows (first 5 rows)
            excel.worksheet.mergeCells(`B${currentRow}:C${currentRow}`);
            excel.worksheet.getCell(`B${currentRow}`).value = seedRowLabels[i];

            let seedValue1 = '', seedValue2 = '';
            switch (seedRowLabels[i]) {
                case 'PL (M) Loaded':
                    seedValue1 = safeValue(tub1SeedData.plLoaded);
                    seedValue2 = safeValue(tub2SeedData.plLoaded);
                    break;
                case 'PL ABW (mg)':
                    seedValue1 = safeValue(tub1SeedData.abw);
                    seedValue2 = safeValue(tub2SeedData.abw);
                    break;
                case 'PL Density ( g/L)':
                    seedValue1 = safeValue(tub1SeedData.density);
                    seedValue2 = safeValue(tub2SeedData.density);
                    break;
                case 'Salinity ( ppt )':
                    seedValue1 = safeValue(tub1SeedData.salinity);
                    seedValue2 = safeValue(tub2SeedData.salinity);
                    break;
                case 'pH':
                    seedValue1 = safeValue(tub1SeedData.ph);
                    seedValue2 = safeValue(tub2SeedData.ph);
                    break;
            }

            excel.worksheet.getCell(`D${currentRow}`).value = seedValue1;
            excel.worksheet.getCell(`E${currentRow}`).value = seedValue2;

            // ACCLIMATIZATION row (columns H, I, J) - for first 5 rows only
            excel.worksheet.getCell(`H${currentRow}`).value = acclParams[i];

            let acclValue1 = '', acclValue2 = '';
            switch (acclParams[i]) {
                case 'Time':
                    acclValue1 = formatTime(tub1AcclData.startTime);
                    acclValue2 = formatTime(tub2AcclData.startTime);
                    break;
                case 'Temperature ( C )':
                    acclValue1 = safeValue(tub1AcclData.startTemperature);
                    acclValue2 = safeValue(tub2AcclData.startTemperature);
                    break;
                case 'DO':
                    acclValue1 = safeValue(tub1AcclData.startDo);
                    acclValue2 = safeValue(tub2AcclData.startDo);
                    break;
                case 'pH':
                    acclValue1 = safeValue(tub1AcclData.startPh);
                    acclValue2 = safeValue(tub2AcclData.startPh);
                    break;
                case 'Salinity':
                    acclValue1 = safeValue(tub1AcclData.startSalinity);
                    acclValue2 = safeValue(tub2AcclData.startSalinity);
                    break;
            }

            excel.worksheet.getCell(`I${currentRow}`).value = acclValue1;
            excel.worksheet.getCell(`J${currentRow}`).value = acclValue2;
        } else {
            // Water Temperature and DO rows (last 4 rows)
            if (i === 5 || i === 6) {
                // Water Temperature rows
                if (i === 5) {
                    excel.worksheet.mergeCells(`B${currentRow}:B${currentRow + 1}`);
                    const waterTempCell = excel.worksheet.getCell(`B${currentRow}`);
                    waterTempCell.value = 'Water Temperature ( C)';
                    waterTempCell.alignment = { horizontal: 'center', vertical: 'middle' };
                    waterTempCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
                    waterTempCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
                    waterTempCell.border = {
                        top: { style: 'thin' }, bottom: { style: 'thin' },
                        left: { style: 'thin' }, right: { style: 'thin' }
                    };
                }

                excel.worksheet.getCell(`C${currentRow}`).value = i === 5 ? 'Start' : 'End';
                excel.worksheet.getCell(`D${currentRow}`).value = i === 5 ?
                    safeValue(tub1SeedData.waterTempStart) : safeValue(tub1SeedData.waterTempEnd);
                excel.worksheet.getCell(`E${currentRow}`).value = i === 5 ?
                    safeValue(tub2SeedData.waterTempStart) : safeValue(tub2SeedData.waterTempEnd);
            } else {
                // DO rows
                if (i === 7) {
                    excel.worksheet.mergeCells(`B${currentRow}:B${currentRow + 1}`);
                    const doCell = excel.worksheet.getCell(`B${currentRow}`);
                    doCell.value = 'DO';
                    doCell.alignment = { horizontal: 'center', vertical: 'middle' };
                    doCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
                    doCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
                    doCell.border = {
                        top: { style: 'thin' }, bottom: { style: 'thin' },
                        left: { style: 'thin' }, right: { style: 'thin' }
                    };
                }

                excel.worksheet.getCell(`C${currentRow}`).value = i === 7 ? 'Start' : 'End';
                excel.worksheet.getCell(`D${currentRow}`).value = i === 7 ?
                    safeValue(tub1SeedData.doStart) : safeValue(tub1SeedData.doEnd);
                excel.worksheet.getCell(`E${currentRow}`).value = i === 7 ?
                    safeValue(tub2SeedData.doStart) : safeValue(tub2SeedData.doEnd);
            }
        }

        // Style cells for all rows
        if (i < 5) {
            // Style SEED SHIPMENT cells (B, C, D, E)
            for (let col = 0; col < 4; col++) {
                const cell = excel.worksheet.getCell(`${String.fromCharCode(66 + col)}${currentRow}`);
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.font = { size: 10 };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col <= 1 ? 'FFD9EAF7' : 'FFFFFFFF' } };
                cell.border = {
                    top: { style: 'thin' }, bottom: { style: 'thin' },
                    left: { style: 'thin' }, right: { style: 'thin' }
                };
            }

            // Style ACCLIMATIZATION cells (H, I, J)
            for (let col = 0; col < 3; col++) {
                const cell = excel.worksheet.getCell(`${String.fromCharCode(72 + col)}${currentRow}`);
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.font = { size: 10 };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col === 0 ? 'FFD9EAF7' : 'FFFFFFFF' } };
                cell.border = {
                    top: { style: 'thin' }, bottom: { style: 'thin' },
                    left: { style: 'thin' }, right: { style: 'thin' }
                };
            }
        } else {
            // Style Water Temperature and DO cells (C, D, E for data rows)
            for (let col = 2; col <= 4; col++) {
                const cell = excel.worksheet.getCell(`${String.fromCharCode(65 + col)}${currentRow}`);
                if (col === 2) {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
                } else {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    cell.font = { size: 10 };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
                }
                cell.border = {
                    top: { style: 'thin' }, bottom: { style: 'thin' },
                    left: { style: 'thin' }, right: { style: 'thin' }
                };
            }
        }

        currentRow++;
    }

    let endStartRow = 24;

    // Add END section for ACCLIMATIZATION (column G as vertical label)
    excel.worksheet.mergeCells(`G${endStartRow}:G${endStartRow + 4}`);
    const endCell = excel.worksheet.getCell(`G${endStartRow}`);
    endCell.value = 'END';
    endCell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90 };
    endCell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    endCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
    endCell.border = {
        top: { style: 'thin' }, bottom: { style: 'thin' },
        left: { style: 'thin' }, right: { style: 'thin' }
    };

    // Create END section rows for ACCLIMATIZATION
    for (let i = 0; i < 5; i++) {
        excel.worksheet.getCell(`H${endStartRow}`).value = acclParams[i];

        let endValue1 = '', endValue2 = '';
        switch (acclParams[i]) {
            case 'Time':
                endValue1 = formatTime(tub1AcclData.endTime);
                endValue2 = formatTime(tub2AcclData.endTime);
                break;
            case 'Temperature ( C )':
                endValue1 = safeValue(tub1AcclData.endTemperature);
                endValue2 = safeValue(tub2AcclData.endTemperature);
                break;
            case 'DO':
                endValue1 = safeValue(tub1AcclData.endDo);
                endValue2 = safeValue(tub2AcclData.endDo);
                break;
            case 'pH':
                endValue1 = safeValue(tub1AcclData.endPh);
                endValue2 = safeValue(tub2AcclData.endPh);
                break;
            case 'Salinity':
                endValue1 = safeValue(tub1AcclData.endSalinity);
                endValue2 = safeValue(tub2AcclData.endSalinity);
                break;
        }

        excel.worksheet.getCell(`I${endStartRow}`).value = endValue1;
        excel.worksheet.getCell(`J${endStartRow}`).value = endValue2;

        // Style ACCLIMATIZATION END cells (H, I, J)
        for (let col = 0; col < 3; col++) {
            const cell = excel.worksheet.getCell(`${String.fromCharCode(72 + col)}${endStartRow}`);
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            cell.font = { size: 10 };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col === 0 ? 'FFD9EAF7' : 'FFFFFFFF' } };
            cell.border = {
                top: { style: 'thin' }, bottom: { style: 'thin' },
                left: { style: 'thin' }, right: { style: 'thin' }
            };
        }

        endStartRow++;
    }


    // Set column widths
    excel.worksheet.getColumn('A').width = 5;  // Left margin column
    excel.worksheet.getColumn('B').width = 25; // Transport labels
    excel.worksheet.getColumn('C').width = 15; // Transport values
    excel.worksheet.getColumn('D').width = 15; // Seed shipment data
    excel.worksheet.getColumn('E').width = 15;
    excel.worksheet.getColumn('F').width = 15;
    excel.worksheet.getColumn('G').width = 8;
    excel.worksheet.getColumn('H').width = 20;  // START/END labels
    excel.worksheet.getColumn('I').width = 20; // Acclimatization labels
    excel.worksheet.getColumn('J').width = 15; // Tub 1 data
    excel.worksheet.getColumn('K').width = 15; // Tub 2 data
    excel.worksheet.getColumn('L').width = 15;
    excel.worksheet.getColumn('M').width = 15;

    await excel.sendFileToUser(res, `Transport-Acclimatization-Report-${transportData.pondName || 'Report'}.xlsx`);
}

export async function generateSeedQualityCheckExcelReport(res, seedQualityChecks, farmName = '') {
    const excel = new ExcelHelper();
    excel.createSheet('Seed Quality Check Report');

    // Helper function to format values
    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    // Helper function to format date
    function formatDate(dateStr) {
        if (!dateStr) return '';
        try {
            return new Date(dateStr).toLocaleDateString('en-GB');
        } catch {
            return dateStr;
        }
    }

    // Create header row
    const headerRow = [
        'Date',
        'Tank Name',
        'Batch Name',
        'PL Stage',
        'Total PL Count',
        'Avg Body Length (mm)',
        'Avg Body Weight (mg)',
        'Standard Deviation',
        'Coefficient Variation (%)',
        'Cold Challenge',
        'PCR',
        'Salinity Stress',
        'Salinity Stress %',
        'Remarks',
        'Verified By'
    ];

    // Create data rows
    const dataRows = [];
    for (const check of seedQualityChecks) {
        dataRows.push([
            formatDate(check.date),
            check.tankName || '',
            check.batchName || '',
            check.plStage || '',
            check.totalPlCount || '',
            fmt(check.avgBodyLength),
            fmt(check.avgBodyWeight),
            fmt(check.standardDeviation),
            fmt(check.coefficientVariation),
            check.coldChallenge || '',
            check.pcr || '',
            check.salinityStress || '',
            fmt(check.salinityStressPercentage),
            check.remarks || '',
            check.verifiedBy || ''
        ]);
    }

    // Add rows to Excel
    excel.addRows([headerRow, ...dataRows]);

    const totalCols = 15;

    // Set header row styles
    for (let col = 1; col <= totalCols; col++) {
        excel.setCellStyle(1, col, { topHeader: true });
    }

    // Set data row styles
    for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
        const excelRowNum = 2 + rowIdx;
        const isEvenRow = rowIdx % 2 === 0;
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
        }
        excel.setRowHeight(excelRowNum, 32);
    }

    // Set header row height
    excel.setRowHeight(1, 32);

    const fileName = farmName
        ? `Seed-Quality-Check-Report-${farmName}.xlsx`
        : 'Seed-Quality-Check-Report.xlsx';

    await excel.sendFileToUser(res, fileName);
}

export async function generateFeedDispenseExcelReport(res, feedDispenseData, pondsMap) {
    const excel = new ExcelHelper();
    excel.createSheet('Feed Dispense Report');

    const pondIdsWithData = [...new Set(feedDispenseData.map(x => x.pondId))].sort();
    const dates = [...new Set(feedDispenseData.map(x => getDateString(x.date)))].sort();

    // Build pond name map from all sectors
    const pondNameMap = {};
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
            }
        }
    }

    // Sort all ponds by name
    const allPonds = pondIdsWithData.slice().sort((a, b) => {
        const nameA = pondNameMap[a] || a;
        const nameB = pondNameMap[b] || b;
        return alphanumericSort(nameA, nameB);
    });

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        const fixed = num.toFixed(2);
        return fixed.endsWith('.00') ? num.toFixed(0) : fixed;
    }

    // Create header row: Pond Name, Date1, Date2, ..., Total Feed
    const headerRow = ['Pond Name', ...dates, 'Total Feed'];

    // Create data rows - one row per pond with cumulative total
    const dataRows = [];
    const dateTotals = new Array(dates.length).fill(0); // Track totals for each date column
    
    for (const pondId of allPonds) {
        const pondName = pondNameMap[pondId] || pondId;
        const row = [pondName];
        let rowTotal = 0;
        
        for (let i = 0; i < dates.length; i++) {
            const date = dates[i];
            const dataPoint = feedDispenseData.find(d => d.pondId === pondId && getDateString(d.date) === date);
            const numValue = dataPoint ? Number(dataPoint.totalFeedDispensed) : 0;
            const value = dataPoint ? fmt(dataPoint.totalFeedDispensed) : '';
            row.push(value);
            
            // Add to row total and date total
            if (!isNaN(numValue) && numValue > 0) {
                rowTotal += numValue;
                dateTotals[i] += numValue;
            }
        }
        
        // Add cumulative total for this row
        row.push(fmt(rowTotal));
        dataRows.push(row);
    }

    // Create total row
    const totalRow = ['Total'];
    for (let i = 0; i < dates.length; i++) {
        totalRow.push(fmt(dateTotals[i]));
    }
    // Add grand total (sum of all date totals)
    const grandTotal = dateTotals.reduce((sum, val) => sum + val, 0);
    totalRow.push(fmt(grandTotal));

    // Add rows to Excel
    excel.addRows([headerRow, ...dataRows, totalRow]);

    const totalCols = 1 + dates.length + 1; // +1 for Total Feed column

    // Set header row styles
    for (let col = 1; col <= totalCols; col++) {
        excel.setCellStyle(1, col, { subHeader: true });
    }

    // Set data row styles
    for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
        const excelRowNum = 2 + rowIdx;
        const isEvenRow = rowIdx % 2 === 0;
        for (let col = 1; col <= totalCols; col++) {
            excel.setCellStyle(excelRowNum, col, { even: isEvenRow });
        }
    }

    // Set total row styles (bold with different background)
    const totalRowNum = 2 + dataRows.length;
    const isTotalRowEven = totalRowNum % 2 === 0;
    for (let col = 1; col <= totalCols; col++) {
        excel.setCellStyle(totalRowNum, col, { even: isTotalRowEven });
    }

    // Set row heights
    excel.setRowHeight(1, 32);
    
    for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
        excel.setRowHeight(2 + rowIdx, 32);
    }
    excel.setRowHeight(totalRowNum, 32);

    await excel.sendFileToUser(res, "Feed-Dispense-Report.xlsx");
}

export async function generateAeratorAggregationsExcelReport(res, data, pondsMap, summaryRows = [], groupBySector = false, pondDayRows = []) {
    const excel = new ExcelHelper();
    excel.createSheet('Aerator Aggregations Report');

    // Build pondName lookup from pondsMap: { sectorId: { name, ponds: { pondId: pondName } } }
    const pondNameMap = {};
    for (const sectorId in pondsMap) {
        const sector = pondsMap[sectorId];
        if (sector.ponds) {
            for (const pondId in sector.ponds) {
                pondNameMap[pondId] = sector.ponds[pondId];
            }
        }
    }

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    const totalCols = 8;
    let currentRow = 1;

    // === Summary section ===
    if (summaryRows.length > 0) {
        const summaryTitle = groupBySector ? 'Sector-wise Summary' : 'Farm Summary';
        excel.addRows([[summaryTitle]]);
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 12, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });
        excel.setRowHeight(currentRow, 30);
        currentRow++;

        const summaryHeader = [groupBySector ? 'Sector' : 'Scope', 'Total Uptime (hrs)', 'Total HP Value (HP x hrs)', '', '', '', '', ''];
        excel.addRows([summaryHeader]);
        for (let col = 1; col <= 3; col++) {
            excel.setCellStyle(currentRow, col, { subHeader: true });
        }
        excel.setRowHeight(currentRow, 28);
        currentRow++;

        for (const s of summaryRows) {
            excel.addRows([[s.label, fmt(s.uptimeHours), fmt(s.hp), '', '', '', '', '']]);
            for (let col = 1; col <= 3; col++) {
                excel.setCellStyle(currentRow, col, { even: true });
            }
            excel.setRowHeight(currentRow, 28);
            currentRow++;
        }

        // Spacer row
        excel.addRows([['']]);
        currentRow++;
    }

    // === Pond + Day-wise aeration section ===
    if (pondDayRows.length > 0) {
        excel.addRows([['Pond & Day-wise Aeration']]);
        excel.mergeCells(currentRow, 1, currentRow, totalCols);
        excel.setCellStyle(currentRow, 1, {
            style: {
                fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF366092' } },
                font: { bold: true, size: 12, color: { argb: 'FFFFFFFF' } },
                alignment: { vertical: 'middle', horizontal: 'left', indent: 1 }
            }
        });
        excel.setRowHeight(currentRow, 30);
        currentRow++;

        const pondDayHeader = ['Date', 'Pond Name', '# Aerators', 'Total Uptime (hrs)', 'Total HP Value (HP x hrs)', '', '', ''];
        excel.addRows([pondDayHeader]);
        for (let col = 1; col <= 5; col++) {
            excel.setCellStyle(currentRow, col, { subHeader: true });
        }
        excel.setRowHeight(currentRow, 30);
        currentRow++;

        for (let i = 0; i < pondDayRows.length; i++) {
            const r = pondDayRows[i];
            excel.addRows([[
                r.date,
                pondNameMap[r.pondId] || r.pondId,
                r.aeratorCount,
                fmt(r.uptimeHours),
                fmt(r.hp),
                '',
                '',
                ''
            ]]);
            const isEven = i % 2 === 0;
            for (let col = 1; col <= 5; col++) {
                excel.setCellStyle(currentRow, col, { even: isEven });
            }
            excel.setRowHeight(currentRow, 28);
            currentRow++;
        }

        // Spacer row
        excel.addRows([['']]);
        currentRow++;
    }

    await excel.sendFileToUser(res, "Aerator-Aggregations-Report.xlsx");
}

// ─── Hatchery Daily Consumption Report ───────────────────────────────────────

function applyRangeStyle(ws, row, colStart, colEnd, { bgColor, fontColor = 'FF000000', bold = false, size = 10, halign = 'center', valign = 'middle', wrapText = false } = {}) {
    for (let c = colStart; c <= colEnd; c++) {
        const cell = ws.getRow(row).getCell(c);
        cell.font = { bold, size, color: { argb: fontColor } };
        cell.alignment = { horizontal: halign, vertical: valign, wrapText };
        if (bgColor) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
        cell.border = {
            top:    { style: 'thin', color: { argb: 'FFBFBFBF' } },
            left:   { style: 'thin', color: { argb: 'FFBFBFBF' } },
            bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            right:  { style: 'thin', color: { argb: 'FFBFBFBF' } }
        };
    }
}

function applyDataStyle(ws, row, colStart, colEnd, isEven) {
    applyRangeStyle(ws, row, colStart, colEnd, {
        bgColor: isEven ? 'FFBDD7EE' : 'FFDDEBF7',
        fontColor: 'FF222222',
        halign: 'center',
        valign: 'middle'
    });
}

function groupByKey(arr, keyFn) {
    const map = new Map();
    for (const item of arr) {
        const key = keyFn(item);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(item);
    }
    return map;
}

export async function generateHatcheryDailyConsumptionReport(res, reportData) {
    const { date, sectionData, feedMasterList, algaeChemMasterList, chemMasterList, probioticMasterList } = reportData;
    const excel = new ExcelHelper();

    if (sectionData.length === 0) {
        excel.createSheet('No Data');
        excel.worksheet.addRow(['No active tanks found for the given date']);
        return await excel.sendFileToUser(res, `Hatchery-Daily-Consumption-${date}.xlsx`);
    }

    for (const section of sectionData) {
        const { sectionName, tanks, feedUsage, algaeChemUsage, chemUsage, probioticUsage } = section;

        excel.createSheet(sectionName.substring(0, 31));
        const ws = excel.worksheet;

        // Sort tanks: by batchName then tankName
        const sortedTanks = [...tanks].sort((a, b) => {
            const bc = (a.batchName || '').localeCompare(b.batchName || '');
            return bc !== 0 ? bc : alphanumericSort(a.tankName || '', b.tankName || '');
        });

        const numTanks = sortedTanks.length;
        const totalCols = 2 + numTanks + 1; // Brand/Group | Desc | ...tanks... | Total

        // Build batch groups for row 4 merge spans
        const batchGroups = [];
        for (const tank of sortedTanks) {
            const last = batchGroups[batchGroups.length - 1];
            if (last && last.name === (tank.batchName || '')) {
                last.count++;
            } else {
                batchGroups.push({ name: tank.batchName || '', count: 1 });
            }
        }

        let r = 1;
        const blank = () => Array(totalCols).fill('');

        // ROW 1 – main title
        ws.addRow(['Hatchery Daily Feed Consumption', ...blank().slice(1)]);
        applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FF1F4E79', fontColor: 'FFFFFFFF', bold: true, size: 14, halign: 'center' });
        excel.mergeCells(r, 1, r, totalCols);
        ws.getRow(r).height = 36;
        r++;

        // ROW 2 – date
        ws.addRow([`Date: ${date}`, ...blank().slice(1)]);
        applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FF2E75B6', fontColor: 'FFFFFFFF', bold: true, size: 11, halign: 'center' });
        excel.mergeCells(r, 1, r, totalCols);
        ws.getRow(r).height = 26;
        r++;

        // ROW 3 – section name
        ws.addRow([sectionName, ...blank().slice(1)]);
        applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FF2E75B6', fontColor: 'FFFFFFFF', bold: true, size: 11, halign: 'center' });
        excel.mergeCells(r, 1, r, totalCols);
        ws.getRow(r).height = 26;
        r++;

        // ROW 4 – batch header (merged per batch group)
        ws.addRow(blank());
        applyRangeStyle(ws, r, 1, 2, { bgColor: 'FF4472C4', fontColor: 'FFFFFFFF', bold: true, size: 10 });
        applyRangeStyle(ws, r, totalCols, totalCols, { bgColor: 'FF4472C4', fontColor: 'FFFFFFFF', bold: true, size: 10 });
        let batchColStart = 3;
        for (const bg of batchGroups) {
            ws.getRow(r).getCell(batchColStart).value = bg.name;
            applyRangeStyle(ws, r, batchColStart, batchColStart + bg.count - 1, { bgColor: 'FF4472C4', fontColor: 'FFFFFFFF', bold: true, size: 10, halign: 'center' });
            if (bg.count > 1) excel.mergeCells(r, batchColStart, r, batchColStart + bg.count - 1);
            batchColStart += bg.count;
        }
        ws.getRow(r).height = 24;
        r++;

        // ROW 5 – column headers
        ws.addRow(['Brand / Group', 'Description', ...sortedTanks.map(t => t.tankName), 'Total Qty (gm)']);
        applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FFD6E4F0', fontColor: 'FF1F4E79', bold: true, size: 10, halign: 'center', wrapText: true });
        ws.getRow(r).height = 30;
        r++;

        // ROW 6 – PL stage row
        ws.addRow(['Stage', '', ...sortedTanks.map(t => t.plStage || ''), '']);
        applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FFD6E4F0', fontColor: 'FF1F4E79', bold: true, size: 10, halign: 'center' });
        ws.getRow(r).height = 24;
        r++;

        // Helper: section title bar
        function writeSectionTitle(title) {
            ws.addRow([title, ...blank().slice(1)]);
            applyRangeStyle(ws, r, 1, totalCols, { bgColor: 'FF366092', fontColor: 'FFFFFFFF', bold: true, size: 11, halign: 'left' });
            excel.mergeCells(r, 1, r, totalCols);
            ws.getRow(r).height = 24;
            r++;
        }

        // Helper: quantity lookup
        function qty(usageArr, tankId, matchFn) {
            const found = usageArr.find(u => u.tankId === tankId && matchFn(u));
            return found ? Number(found.totalQuantity) : 0;
        }

        // ── FEED ──
        writeSectionTitle('Feed Consumption');
        const feedByBrand = groupByKey(feedMasterList, item => item.brandName);
        for (const [brandName, feedTypes] of feedByBrand) {
            const groupStart = r;
            for (const { feedTypeName } of feedTypes) {
                const row = [brandName, feedTypeName];
                let total = 0;
                for (const tank of sortedTanks) {
                    const q = qty(feedUsage, tank.tankId, u => u.feedTypeName === feedTypeName && (u.brandName || '') === brandName);
                    row.push(q || '');
                    total += q;
                }
                row.push(total || '');
                ws.addRow(row);
                applyDataStyle(ws, r, 1, totalCols, r % 2 === 0);
                ws.getRow(r).height = 22;
                r++;
            }
            if (feedTypes.length > 1) {
                excel.mergeCells(groupStart, 1, r - 1, 1);
            }
            // Re-apply brand cell alignment after potential merge
            const brandCell = ws.getRow(groupStart).getCell(1);
            brandCell.alignment = { horizontal: 'center', vertical: 'middle' };
        }

        // ── ALGAE CHEMICALS ──
        writeSectionTitle('Algae Chemicals Consumption');
        const algaeByGrade = groupByKey(algaeChemMasterList, item => item.grade || '');
        for (const [grade, chems] of algaeByGrade) {
            const groupStart = r;
            for (const { chemicalName } of chems) {
                const row = [grade || '-', chemicalName];
                let total = 0;
                for (const tank of sortedTanks) {
                    const q = qty(algaeChemUsage, tank.tankId, u => u.chemicalName === chemicalName && (u.grade || '') === grade);
                    row.push(q || '');
                    total += q;
                }
                row.push(total || '');
                ws.addRow(row);
                applyDataStyle(ws, r, 1, totalCols, r % 2 === 0);
                ws.getRow(r).height = 22;
                r++;
            }
            if (chems.length > 1) {
                excel.mergeCells(groupStart, 1, r - 1, 1);
            }
            ws.getRow(groupStart).getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
        }

        // ── CHEMICALS ──
        writeSectionTitle('Chemicals Consumption');
        for (const { chemicalName } of chemMasterList) {
            const row = ['', chemicalName];
            let total = 0;
            for (const tank of sortedTanks) {
                const q = qty(chemUsage, tank.tankId, u => u.chemicalName === chemicalName);
                row.push(q || '');
                total += q;
            }
            row.push(total || '');
            ws.addRow(row);
            applyDataStyle(ws, r, 1, totalCols, r % 2 === 0);
            ws.getRow(r).height = 22;
            r++;
        }

        // ── PROBIOTICS ──
        writeSectionTitle('Probiotics Consumption');
        for (const { probioticName } of probioticMasterList) {
            const row = ['', probioticName];
            let total = 0;
            for (const tank of sortedTanks) {
                const q = qty(probioticUsage, tank.tankId, u => u.probioticName === probioticName);
                row.push(q || '');
                total += q;
            }
            row.push(total || '');
            ws.addRow(row);
            applyDataStyle(ws, r, 1, totalCols, r % 2 === 0);
            ws.getRow(r).height = 22;
            r++;
        }

        // Column widths
        ws.getColumn(1).width = 22;
        ws.getColumn(2).width = 28;
        for (let i = 3; i <= numTanks + 2; i++) ws.getColumn(i).width = 12;
        ws.getColumn(totalCols).width = 15;
    }

    await excel.sendFileToUser(res, `Hatchery-Daily-Consumption-${date}.xlsx`);
}

export async function generateBatchInventoryExcelReport(res, reportData) {
    const { batch, feedUsage, algaeChemicalUsage, chemicalUsage, probioticUsage } = reportData;

    const excel = new ExcelHelper();
    excel.createSheet('Batch Inventory Report');

    const DARK_BLUE  = 'FF366092';
    const LIGHT_BLUE = 'FFD9EAF7';
    const WHITE      = 'FFFFFFFF';
    const HEADER_FONT = { bold: true, size: 10, color: { argb: WHITE } };
    const LABEL_FONT  = { bold: true, size: 10 };

    function fmt(val) {
        if (val === '' || val === undefined || val === null) return '';
        const num = Number(val);
        if (isNaN(num)) return val;
        return Math.round(num * 100) / 100;
    }

    function styleCell(ws, addr, { fill, font, border = true, alignment } = {}) {
        const cell = ws.getCell(addr);
        if (fill)  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
        if (font)  cell.font = font;
        if (alignment) cell.alignment = alignment;
        if (border) {
            cell.border = {
                top: { style: 'thin' }, bottom: { style: 'thin' },
                left: { style: 'thin' }, right: { style: 'thin' }
            };
        }
        return cell;
    }

    function writeSectionTitle(ws, row, cols, title) {
        ws.getRow(row).height = 26;
        ws.mergeCells(`${cols[0]}${row}:${cols[cols.length - 1]}${row}`);
        const c = ws.getCell(`${cols[0]}${row}`);
        c.value = title;
        c.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: DARK_BLUE } };
        c.font  = { ...HEADER_FONT, size: 11 };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
    }

    function writeColHeaders(ws, row, cols, headers) {
        ws.getRow(row).height = 30;
        cols.forEach((col, i) => {
            const cell = styleCell(ws, `${col}${row}`, {
                fill: DARK_BLUE, font: HEADER_FONT,
                alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }
            });
            cell.value = headers[i];
        });
    }

    function writeDataRows(ws, startRow, cols, rows) {
        rows.forEach((rowData, idx) => {
            const r = startRow + idx;
            ws.getRow(r).height = 20;
            const bg = idx % 2 === 0 ? LIGHT_BLUE : WHITE;
            cols.forEach((col, i) => {
                const cell = styleCell(ws, `${col}${r}`, { fill: bg, alignment: { vertical: 'middle' } });
                cell.value = rowData[i];
            });
        });
        return startRow + rows.length;
    }

    const ws = excel.worksheet;

    // ── Column widths ──────────────────────────────────────────────────
    ws.getColumn('A').width = 6;
    ws.getColumn('B').width = 16;
    ws.getColumn('C').width = 26;
    ws.getColumn('D').width = 18;
    ws.getColumn('E').width = 16;
    ws.getColumn('F').width = 3;   // gap
    ws.getColumn('G').width = 16;
    ws.getColumn('H').width = 14;
    ws.getColumn('I').width = 26;
    ws.getColumn('J').width = 20;
    ws.getColumn('K').width = 10;
    ws.getColumn('L').width = 10;

    const LEFT_COLS  = ['A', 'B', 'C', 'D', 'E'];
    const RIGHT_COLS = ['G', 'H', 'I', 'J', 'K', 'L'];

    // ── Row 1 — Batch header ───────────────────────────────────────────
    ws.getRow(1).height = 22;
    ws.mergeCells('A1:B1');
    let c = ws.getCell('A1');
    c.value = 'Batch ID';
    c.font  = LABEL_FONT;
    c.alignment = { vertical: 'middle' };

    ws.mergeCells('C1:E1');
    c = ws.getCell('C1');
    c.value = batch.name;
    c.font  = { bold: true, size: 11, color: { argb: 'FF1F4E79' } };
    c.alignment = { vertical: 'middle' };

    ws.getCell('G1').value = 'Cycle';
    ws.getCell('G1').font  = LABEL_FONT;
    ws.mergeCells('H1:L1');
    c = ws.getCell('H1');
    c.value = batch.cycleName || '';
    c.font  = { bold: true, size: 10 };

    // ── Row 2 — Feed table title + Algae Chemicals title ──────────────
    writeSectionTitle(ws, 2, LEFT_COLS,  'Batch wise Feed Consumption');
    writeSectionTitle(ws, 2, RIGHT_COLS, 'Algae Chemicals');

    // ── Row 3 — Column headers ─────────────────────────────────────────
    writeColHeaders(ws, 3, LEFT_COLS,  ['S.No', 'Item Code', 'Feed Type', 'Consumption (gm)', 'Consumption (kg)']);
    writeColHeaders(ws, 3, RIGHT_COLS, ['Item Code', 'Grade', 'Description', 'Consumption/batch (gm)', 'UNIT', 'KG/L']);

    // ── Feed data rows (left, starting row 4) ─────────────────────────
    const feedRows = feedUsage.map((item, idx) => {
        const gm = Number(item.totalQuantity);
        return [idx + 1, item.itemCode, item.feedTypeName, fmt(gm), fmt(gm / 1000)];
    });
    writeDataRows(ws, 4, LEFT_COLS, feedRows);

    // ── Algae chemical data rows (right, starting row 4) ──────────────
    const algaeRows = (algaeChemicalUsage || []).map(item => {
        const gm = Number(item.totalQuantity);
        return [item.itemCode, item.grade || '', item.chemicalName, fmt(gm), item.uomSymbol, fmt(gm / 1000)];
    });
    let rightRow = writeDataRows(ws, 4, RIGHT_COLS, algaeRows);

    // ── Chemicals section ──────────────────────────────────────────────
    rightRow++;  // gap row
    writeSectionTitle(ws, rightRow, RIGHT_COLS, 'Chemicals');
    rightRow++;
    writeColHeaders(ws, rightRow, RIGHT_COLS, ['Item Code', 'Description', 'Consumption/batch (gm)', 'UNIT', 'KG/L', '']);
    rightRow++;
    const chemRows = (chemicalUsage || []).map(item => {
        const gm = Number(item.totalQuantity);
        return [item.itemCode, item.chemicalName, fmt(gm), item.uomSymbol, fmt(gm / 1000), ''];
    });
    rightRow = writeDataRows(ws, rightRow, RIGHT_COLS, chemRows);

    // ── Probiotics section ─────────────────────────────────────────────
    rightRow++;  // gap row
    writeSectionTitle(ws, rightRow, RIGHT_COLS, 'Probiotics');
    rightRow++;
    writeColHeaders(ws, rightRow, RIGHT_COLS, ['Item Code', 'Name', 'Consumption (gm/ml)', 'Consumption', 'Unit', '']);
    rightRow++;
    const probRows = (probioticUsage || []).map(item => {
        const qty = Number(item.totalQuantity);
        return [item.itemCode, item.probioticName, item.uomSymbol, fmt(qty), item.uomSymbol, ''];
    });
    writeDataRows(ws, rightRow, RIGHT_COLS, probRows);

    const safeName = (batch.name || 'batch').replace(/[/\\?%*:|"<>]/g, '-');
    await excel.sendFileToUser(res, `Batch-Inventory-Report-${safeName}.xlsx`);
}

// ─── Hatchery Pop Count Report ────────────────────────────────────────────────

function fmtDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00');
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${String(d.getDate()).padStart(2,'0')}.${months[d.getMonth()]}.${String(d.getFullYear()).slice(2)}`;
}

function fmtNum(val, decimals = 2) {
    if (val === null || val === undefined || val === '') return '';
    const n = Number(val);
    return isNaN(n) ? '' : parseFloat(n.toFixed(decimals));
}

export async function generatePopCountReport(res, reportData) {
    const { date, rows } = reportData;
    const excel = new ExcelHelper();
    excel.createSheet('Pop Count Report');
    const ws = excel.worksheet;

    const COLS = 14; // B..O equivalent (1-indexed)
    const COL_HEADERS = [
        'Date', 'Batch ID', 'Naupli\nStocking Date', 'Naqua Received\nQty (M)',
        'Total Naupli\n(M)', 'PL2 Stocking\nDate', 'LRT Tank No', 'NRT Tank No',
        'Stage', 'Pop Count\n(M)', 'Total PL\nHarvested (M)', 'Sur (%)', 'Est PL14', 'Remarks'
    ];

    let r = 1;

    // ROW 1: title
    ws.addRow(['Hatchery Pop Count Report', ...Array(COLS - 1).fill('')]);
    applyRangeStyle(ws, r, 1, COLS, { bgColor: 'FF1F4E79', fontColor: 'FFFFFFFF', bold: true, size: 14, halign: 'center' });
    excel.mergeCells(r, 1, r, COLS);
    ws.getRow(r).height = 36;
    r++;

    // ROW 2: date
    ws.addRow([`Date: ${fmtDate(date)}`, ...Array(COLS - 1).fill('')]);
    applyRangeStyle(ws, r, 1, COLS, { bgColor: 'FF2E75B6', fontColor: 'FFFFFFFF', bold: true, size: 11, halign: 'center' });
    excel.mergeCells(r, 1, r, COLS);
    ws.getRow(r).height = 26;
    r++;

    // ROW 3: column headers
    ws.addRow(COL_HEADERS);
    applyRangeStyle(ws, r, 1, COLS, { bgColor: 'FF4472C4', fontColor: 'FFFFFFFF', bold: true, size: 10, halign: 'center', wrapText: true });
    ws.getRow(r).height = 36;
    r++;

    const dataStartRow = r;

    // Totals accumulators
    let totalBatchQty = 0, totalLrtQty = 0, totalPopCount = 0;

    // Group rows by batchId for vertical merging
    const batchGroups = new Map();
    for (const row of rows) {
        if (!batchGroups.has(row.batchId)) batchGroups.set(row.batchId, []);
        batchGroups.get(row.batchId).push(row);
    }

    for (const [, batchRows] of batchGroups) {
        const batchStartRow = r;
        const first = batchRows[0];

        for (const row of batchRows) {
            const popCount      = fmtNum(row.popCount);
            const lrtQty        = fmtNum(row.lrtQuantity);
            const totalHarvested = fmtNum(row.totalHarvested);

            ws.addRow([
                fmtDate(date),           // 1 Date
                row.batchName,           // 2 Batch ID
                fmtDate(row.naupliStockingDate), // 3 Naupli Stocking Date
                fmtNum(row.batchQuantity),       // 4 Naqua received qty
                lrtQty,                          // 5 Total Naupli (M)
                fmtDate(row.pl2StockingDate),    // 6 PL2 Stocking Date
                row.lrtTankName || '',            // 7 LRT Tank No
                row.nrtTankName || '',            // 8 NRT Tank No
                row.currentStage || '',           // 9 Stage
                popCount,                        // 10 Pop Count (M)
                totalHarvested,                  // 11 Total PL Harvested (M)
                row.surPct != null ? row.surPct : '', // 12 Sur (%)
                fmtDate(row.estPL14),            // 13 Est PL14
                '',                              // 14 Remarks
            ]);

            const isEven = (r - dataStartRow) % 2 === 0;
            applyDataStyle(ws, r, 1, COLS, isEven);
            ws.getRow(r).height = 22;

            totalLrtQty   += Number(row.lrtQuantity) || 0;
            totalPopCount += Number(row.popCount)    || 0;
            r++;
        }

        totalBatchQty += Number(first.batchQuantity) || 0;

        // Merge batch-level columns across all batch rows (cols 2–4; col 1 is merged globally below)
        if (batchRows.length > 1) {
            [2, 3, 4].forEach(c => excel.mergeCells(batchStartRow, c, r - 1, c));
        }
        // Re-center merged cells
        [2, 3, 4].forEach(c => {
            ws.getRow(batchStartRow).getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
        });
    }

    // Merge date column across all data rows
    if (r - dataStartRow > 1) {
        excel.mergeCells(dataStartRow, 1, r - 1, 1);
        ws.getRow(dataStartRow).getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    }

    // Summary row
    const overallSur = totalLrtQty > 0 ? Math.round((totalPopCount / totalLrtQty) * 100) : '';
    ws.addRow([
        'Total', '', '', fmtNum(totalBatchQty),
        fmtNum(totalLrtQty), '', '', '', '',
        fmtNum(totalPopCount), '', overallSur, '', ''
    ]);
    applyRangeStyle(ws, r, 1, COLS, { bgColor: 'FF2E75B6', fontColor: 'FFFFFFFF', bold: true, size: 10, halign: 'center' });
    excel.mergeCells(r, 1, r, 3);
    ws.getRow(r).height = 24;

    // Column widths
    const widths = [12, 24, 14, 14, 12, 14, 10, 10, 8, 12, 16, 8, 12, 14];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

    await excel.sendFileToUser(res, `Hatchery-PopCount-Report-${date}.xlsx`);
}

// ─── Hatchery Production Data Report ─────────────────────────────────────────

export async function generateProductionDataReport(res, reportData) {
    const { cycleName, batches } = reportData;
    const excel = new ExcelHelper();
    excel.createSheet('Production Data');
    const ws = excel.worksheet;

    // Determine max ponds per NRT across all data
    let maxPonds = 0;
    for (const batch of batches) {
        for (const lrt of batch.lrts) {
            for (const nrt of lrt.nrts) {
                if (nrt.ponds.length > maxPonds) maxPonds = nrt.ponds.length;
            }
        }
    }
    if (maxPonds < 1) maxPonds = 1;

    // Column indices (1-based)
    const FIXED = 8;                                   // cols 1-8 are fixed
    const COL_NRT_TOTAL  = FIXED + 2 * maxPonds + 1;  // NRT quantity sum
    const COL_SURVIVAL   = COL_NRT_TOTAL + 1;          // LRT survival %
    const COL_BATCH_QTY  = COL_SURVIVAL + 1;           // batch wise qty
    const TOTAL_COLS     = COL_BATCH_QTY;

    let r = 1;

    // ── Row 1: Title ──────────────────────────────────────────────────────────
    ws.addRow([`HATCHERY PRODUCTION DATA - ${cycleName}`, ...Array(TOTAL_COLS - 1).fill('')]);
    applyRangeStyle(ws, r, 1, TOTAL_COLS, { bgColor: 'FF1F4E79', fontColor: 'FF00B0F0', bold: true, size: 14, halign: 'center' });
    excel.mergeCells(r, 1, r, TOTAL_COLS);
    ws.getRow(r).height = 36;
    r++;

    // ── Row 2: Column headers ─────────────────────────────────────────────────
    const headers = ['Tank No', 'Stocking date', 'Batch ID', 'Quantity', 'NRT', 'Packing date', 'Stage', 'ABW(mg)'];
    for (let p = 0; p < maxPonds; p++) headers.push('Pond No', 'Qnty (M)');
    headers.push('Quantity', 'survival', 'Batch wise\nQuantity (M)');

    ws.addRow(headers);
    applyRangeStyle(ws, r, 1, FIXED, { bgColor: 'FF1F4E79', fontColor: 'FFFFFFFF', bold: true, size: 10, halign: 'center', wrapText: true });
    for (let p = 0; p < maxPonds; p++) {
        const cS = FIXED + 1 + 2 * p;
        applyRangeStyle(ws, r, cS, cS + 1, { bgColor: 'FFFFFF00', fontColor: 'FF000000', bold: true, size: 10, halign: 'center' });
    }
    applyRangeStyle(ws, r, COL_NRT_TOTAL, TOTAL_COLS, { bgColor: 'FF1F4E79', fontColor: 'FFFFFFFF', bold: true, size: 10, halign: 'center', wrapText: true });
    ws.getRow(r).height = 36;
    r++;

    const dataStartRow = r;
    let grandTotalLrtM = 0, grandTotalPondM = 0;

    for (const batch of batches) {
        const batchStartRow = r;
        grandTotalPondM += batch.batchTotalM || 0;

        for (const lrt of batch.lrts) {
            grandTotalLrtM += lrt.lrtQuantityM || 0;
            const lrtStartRow = r;
            const nrtRows = lrt.nrts.length > 0 ? lrt.nrts : [null]; // at least one row per LRT

            nrtRows.forEach((nrt, nrtIdx) => {
                const rowData = [
                    lrt.lrtTankName,                             // 1 Tank No
                    fmtDate(batch.lrtStockingDate),              // 2 Stocking date
                    batch.batchName,                             // 3 Batch ID
                    fmtNum(lrt.lrtQuantityM),                    // 4 Quantity
                    nrt ? (nrt.nrtTankName || '') : '',          // 5 NRT
                    nrt ? (nrt.packingDates || '') : '',         // 6 Packing date
                    nrt ? (nrt.stages || '') : '',               // 7 Stage
                    '',                                          // 8 ABW(mg) — empty
                ];

                // Pond columns
                for (let p = 0; p < maxPonds; p++) {
                    if (nrt && p < nrt.ponds.length) {
                        rowData.push(nrt.ponds[p].pondName || '', fmtNum(nrt.ponds[p].pondQuantityM, 6));
                    } else {
                        rowData.push('', '');
                    }
                }

                rowData.push(
                    nrt ? fmtNum(nrt.nrtTotalM, 6) : '',        // NRT total
                    nrtIdx === 0 ? (lrt.survivalPct ?? '') : '', // survival (first NRT row only; will be merged)
                    '',                                          // batch qty (set after all rows)
                );

                ws.addRow(rowData);
                const isEven = (r - dataStartRow) % 2 === 0;
                applyDataStyle(ws, r, 1, TOTAL_COLS, isEven);
                // Yellow pond columns override data style
                for (let p = 0; p < maxPonds; p++) {
                    const cS = FIXED + 1 + 2 * p;
                    applyRangeStyle(ws, r, cS, cS + 1, { bgColor: 'FFFFFF00', fontColor: 'FF000000', size: 10, halign: 'center' });
                }
                ws.getRow(r).height = 22;
                r++;
            });

            // Merge LRT-level columns across all NRT rows for this LRT
            if (r - lrtStartRow > 1) {
                [1, 4, COL_SURVIVAL].forEach(c => {
                    excel.mergeCells(lrtStartRow, c, r - 1, c);
                    ws.getRow(lrtStartRow).getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
                });
            }
        }

        // Set batch-level value and merge batch columns
        ws.getRow(batchStartRow).getCell(COL_BATCH_QTY).value = fmtNum(batch.batchTotalM, 6);
        ws.getRow(batchStartRow).getCell(COL_BATCH_QTY).alignment = { horizontal: 'center', vertical: 'middle' };
        if (r - batchStartRow > 1) {
            [2, 3, COL_BATCH_QTY].forEach(c => {
                excel.mergeCells(batchStartRow, c, r - 1, c);
                ws.getRow(batchStartRow).getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
            });
        }
    }

    // ── Grand total row ───────────────────────────────────────────────────────
    const overallSur = grandTotalLrtM > 0 ? Math.round((grandTotalPondM / grandTotalLrtM) * 100) : '';
    const totalRow = ['Total', '', '', fmtNum(grandTotalLrtM, 6), '', '', '', '', ...Array(2 * maxPonds).fill(''), fmtNum(grandTotalPondM, 6), overallSur, ''];
    ws.addRow(totalRow);
    applyRangeStyle(ws, r, 1, TOTAL_COLS, { bgColor: 'FFFFFF00', fontColor: 'FF000000', bold: true, size: 10, halign: 'center' });
    excel.mergeCells(r, 1, r, 3);
    ws.getRow(r).height = 26;

    // ── Column widths ─────────────────────────────────────────────────────────
    ws.getColumn(1).width = 10;   // Tank No
    ws.getColumn(2).width = 14;   // Stocking date
    ws.getColumn(3).width = 24;   // Batch ID
    ws.getColumn(4).width = 10;   // Quantity
    ws.getColumn(5).width = 10;   // NRT
    ws.getColumn(6).width = 20;   // Packing date
    ws.getColumn(7).width = 12;   // Stage
    ws.getColumn(8).width = 8;    // ABW(mg)
    for (let p = 0; p < maxPonds; p++) {
        ws.getColumn(FIXED + 1 + 2 * p).width = 8;   // Pond No
        ws.getColumn(FIXED + 2 + 2 * p).width = 12;  // Qnty(M)
    }
    ws.getColumn(COL_NRT_TOTAL).width = 12;   // NRT Quantity
    ws.getColumn(COL_SURVIVAL).width  = 10;   // survival
    ws.getColumn(COL_BATCH_QTY).width = 18;   // Batch wise Qty

    const safeName = (cycleName || 'cycle').replace(/[/\\?%*:|"<>]/g, '-');
    await excel.sendFileToUser(res, `Hatchery-Production-Data-${safeName}.xlsx`);
}

// ─── Hatchery Weekly Report ───────────────────────────────────────────────────

export async function generateWeeklyReport(res, reportData) {
    const { cycleName, endDate, batches } = reportData;
    const excel = new ExcelHelper();
    excel.createSheet('Weekly Report');
    const ws = excel.worksheet;

    // Fixed column layout (1-based) — ERP Batch ID removed:
    // 1:Date of Stocking  2:Nauplii Source  3:Total Qty(M)  4:Jazadco Batch ID
    // 5:Tank No  6:CI Qty(M)  7:Stage on endDate  8:Pop Est LRT(M)
    // 9:Transfer to NT#  10:Pop Est NT(M)  11:Expected PL14 date
    // 12:Packed Qty(M)  13:Packing Date  14:Stage  15:Received Ponds
    // 16:SR%
    const TOTAL_COLS       = 16;
    const COL_PACKED_START = 12;
    const COL_PACKED_END   = 15;
    const COL_SR           = 16;
    const COL_EXPECTED_PL  = 11;

    const HEADER_BG   = 'FF1F4E79';
    const HEADER_FG   = 'FFFFFFFF';
    const PACKED_BG   = 'FF2E75B6';
    const EXPECTED_BG = 'FFFFFF00';
    const EXPECTED_FG = 'FF000000';
    const TOTAL_BG    = 'FFFFFF00';

    let r = 1;

    // ── Row 1: Title ──────────────────────────────────────────────────────────
    ws.addRow([`HATCHERY WEEKLY REPORT - ${cycleName}`, ...Array(TOTAL_COLS - 1).fill('')]);
    applyRangeStyle(ws, r, 1, TOTAL_COLS, { bgColor: HEADER_BG, fontColor: 'FF00B0F0', bold: true, size: 14, halign: 'center' });
    excel.mergeCells(r, 1, r, TOTAL_COLS);
    ws.getRow(r).height = 36;
    r++;

    const headerRow1 = r;

    // ── Row 2: Primary header + "Packed PL" merged ────────────────────────────
    ws.addRow([
        'Date of\nStocking', 'Vannamei\nNauplii Source', 'Total Qty\n(Mil)',
        'Jazadco\nBatch ID',
        'Tank No', 'CI Qty\n(Mil)', `Larval/PL stage\non ${fmtDate(endDate)}`,
        'Pop. Estimate\n(Mil) LRT',
        'Transfer\nto NT #', 'POP. Estimate\n(Mil) NT',
        'Expected\ndate of PL 14',
        'Packed PL', '', '', '',   // cols 12-15 merged
        'SR%',
    ]);
    applyRangeStyle(ws, r, 1, COL_EXPECTED_PL - 1, { bgColor: HEADER_BG, fontColor: HEADER_FG, bold: true, size: 10, halign: 'center', wrapText: true });
    applyRangeStyle(ws, r, COL_EXPECTED_PL, COL_EXPECTED_PL, { bgColor: EXPECTED_BG, fontColor: EXPECTED_FG, bold: true, size: 10, halign: 'center', wrapText: true });
    applyRangeStyle(ws, r, COL_PACKED_START, COL_PACKED_END, { bgColor: PACKED_BG, fontColor: HEADER_FG, bold: true, size: 11, halign: 'center' });
    applyRangeStyle(ws, r, COL_SR, COL_SR, { bgColor: HEADER_BG, fontColor: HEADER_FG, bold: true, size: 10, halign: 'center', wrapText: true });
    excel.mergeCells(r, COL_PACKED_START, r, COL_PACKED_END);
    ws.getRow(r).height = 36;
    r++;

    // ── Row 3: Sub-headers for Packed PL ─────────────────────────────────────
    const subHeaderRow = r;
    ws.addRow([...Array(COL_EXPECTED_PL - 1).fill(''), '', 'Qty (Mil)', 'Date', 'Stage', 'Received\nPonds', '']);
    applyRangeStyle(ws, r, 1, COL_EXPECTED_PL - 1, { bgColor: HEADER_BG, fontColor: HEADER_FG, bold: true, size: 10, halign: 'center' });
    applyRangeStyle(ws, r, COL_EXPECTED_PL, COL_EXPECTED_PL, { bgColor: EXPECTED_BG, fontColor: EXPECTED_FG, bold: true, size: 10, halign: 'center' });
    applyRangeStyle(ws, r, COL_PACKED_START, COL_PACKED_END, { bgColor: PACKED_BG, fontColor: HEADER_FG, bold: true, size: 10, halign: 'center', wrapText: true });
    applyRangeStyle(ws, r, COL_SR, COL_SR, { bgColor: HEADER_BG, fontColor: HEADER_FG, bold: true, size: 10, halign: 'center' });
    ws.getRow(r).height = 30;

    // Merge non-packed columns vertically across header rows 2 and 3
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, COL_EXPECTED_PL, COL_SR].forEach(c => {
        excel.mergeCells(headerRow1, c, subHeaderRow, c);
        ws.getRow(headerRow1).getCell(c).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    r++;

    const dataStartRow = r;

    // Totals accumulators
    let grandTotalBatchQtyM = 0;
    let grandTotalLrtM      = 0;
    let grandTotalLrtPopM   = 0;
    let grandTotalNrtPopM   = 0;
    let grandTotalPackedM   = 0;

    for (const batch of batches) {
        const batchStartRow = r;
        grandTotalBatchQtyM += batch.batchQuantityM || 0;

        for (const lrt of batch.lrts) {
            grandTotalLrtM    += lrt.lrtQuantityM  || 0;
            grandTotalLrtPopM += lrt.lrtPopCountM  || 0;
            const lrtStartRow  = r;
            const nrtRows      = lrt.nrts.length > 0 ? lrt.nrts : [null];

            nrtRows.forEach((nrt) => {
                const rowData = [
                    fmtDate(batch.lrtStockingDate),              // 1
                    batch.genetics || '',                        // 2
                    fmtNum(batch.batchQuantityM),                // 3
                    batch.batchName || '',                       // 4
                    lrt.lrtTankName || '',                       // 5
                    fmtNum(lrt.lrtQuantityM),                    // 6
                    lrt.lrtStage || '',                          // 7
                    fmtNum(lrt.lrtPopCountM),                    // 8
                    nrt ? (nrt.nrtTankName || '') : '',          // 9
                    nrt ? fmtNum(nrt.nrtPopCountM) : '',         // 10
                    nrt ? (nrt.expectedPL14 ? fmtDate(nrt.expectedPL14) : '') : '', // 11
                    nrt ? fmtNum(nrt.packedQtyM, 3) : '',        // 12
                    nrt ? (nrt.packingDates || '') : '',         // 13
                    nrt ? (nrt.stages || '') : '',               // 14
                    nrt ? (nrt.receivedPonds || '') : '',        // 15
                    nrt ? (nrt.srPct ?? '') : '',                // 16
                ];

                ws.addRow(rowData);
                const isEven = (r - dataStartRow) % 2 === 0;
                applyDataStyle(ws, r, 1, TOTAL_COLS, isEven);
                // Expected PL14 column always yellow
                applyRangeStyle(ws, r, COL_EXPECTED_PL, COL_EXPECTED_PL, { bgColor: EXPECTED_BG, fontColor: EXPECTED_FG, size: 10, halign: 'center', bold: !!nrt?.expectedPL14 });
                ws.getRow(r).height = 22;

                if (nrt) {
                    grandTotalNrtPopM += Number(nrt.nrtPopCountM) || 0;
                    grandTotalPackedM += Number(nrt.packedQtyM)   || 0;
                }
                r++;
            });

            // Merge LRT-level columns across NRT rows
            if (r - lrtStartRow > 1) {
                [5, 6, 7, 8].forEach(c => {
                    excel.mergeCells(lrtStartRow, c, r - 1, c);
                    ws.getRow(lrtStartRow).getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
                });
            }
        }

        // Merge batch-level columns across all LRT rows
        if (r - batchStartRow > 1) {
            [1, 2, 3, 4].forEach(c => {
                excel.mergeCells(batchStartRow, c, r - 1, c);
                ws.getRow(batchStartRow).getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
            });
        }
    }

    // ── Total / Average row ───────────────────────────────────────────────────
    const overallSR = grandTotalLrtM > 0 ? Math.round((grandTotalPackedM / grandTotalLrtM) * 100) : '';
    ws.addRow([
        'Total / Average', '',
        fmtNum(grandTotalBatchQtyM),   // 3 Total Qty
        '',                            // 4 Batch ID
        '',                            // 5 Tank No
        fmtNum(grandTotalLrtM),        // 6 CI Qty
        '',                            // 7 Stage
        fmtNum(grandTotalLrtPopM, 3),  // 8 Pop LRT
        '',                            // 9 NRT
        fmtNum(grandTotalNrtPopM, 3),  // 10 Pop NT
        '',                            // 11 Expected PL14
        fmtNum(grandTotalPackedM, 3),  // 12 Packed Qty
        '', '', '',                    // 13-15
        overallSR,                     // 16 SR%
    ]);
    applyRangeStyle(ws, r, 1, TOTAL_COLS, { bgColor: TOTAL_BG, fontColor: EXPECTED_FG, bold: true, size: 10, halign: 'center' });
    excel.mergeCells(r, 1, r, 2);
    ws.getRow(r).height = 26;

    // ── Column widths ─────────────────────────────────────────────────────────
    const widths = [14, 18, 11, 24, 10, 10, 16, 14, 12, 14, 14, 12, 24, 14, 18, 8];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

    const safeName = (cycleName || 'cycle').replace(/[/\\?%*:|"<>]/g, '-');
    await excel.sendFileToUser(res, `Hatchery-Weekly-Report-${safeName}-${endDate}.xlsx`);
}

// ============================================================
// Hatchery Batch V2 — "Nauplii Receiving Details" worksheet report.
// Mirrors the printed JAZADCO hatchery form. Renders one bucket block per
// bucket that exists on the batch (dynamic). Values are printed as stored
// (no calculation). The doc code JSF/HAT/HMP/NRD/<yy> uses a dynamic 2-digit year.
// ============================================================
export async function generateHatcheryBatchV2ExcelReport(res, batch) {
    const excel = new ExcelHelper();
    excel.createSheet('Nauplii Receiving Details');
    const ws = excel.worksheet;

    // 8 grid columns (A..H) like the form; K holds the doc code / LRT labels.
    const NCOLS = 8;
    ws.columns = [
        { width: 22 }, { width: 16 }, { width: 20 }, { width: 16 },
        { width: 16 }, { width: 16 }, { width: 20 }, { width: 22 },
        { width: 6 }, { width: 6 }, { width: 18 },
    ];

    const THIN = { style: 'thin', color: { argb: 'FF000000' } };
    const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

    const fmtDate = (d) => {
        if (!d) return '';
        try { return new Date(d).toLocaleDateString('en-GB'); } catch { return d; }
    };
    const val = (v) => (v === null || v === undefined ? '' : v);
    const colLetter = (n) => String.fromCharCode(64 + n); // 1 -> A

    // Write a value to an A1-style cell with optional styling.
    const setCell = (addr, value, opts = {}) => {
        const c = ws.getCell(addr);
        c.value = value;
        c.alignment = opts.alignment || { vertical: 'middle', horizontal: opts.horizontal || 'left', wrapText: !!opts.wrap };
        if (opts.bold || opts.fill || opts.size) {
            c.font = { bold: !!opts.bold, size: opts.size || 11, color: { argb: opts.color || 'FF000000' } };
        }
        if (opts.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: opts.fill } };
        if (opts.border !== false) c.border = BORDER;
        return c;
    };
    const borderRange = (r1, c1, r2, c2) => {
        for (let r = r1; r <= r2; r++)
            for (let c = c1; c <= c2; c++)
                ws.getCell(`${colLetter(c)}${r}`).border = BORDER;
    };

    let row = 1;

    // ---- Title block (merged across A..H) ----
    const titles = [
        { text: 'JAZADCO SHRIMP FARMING PROJECT - AL-SAWARMAH', size: 14 },
        { text: 'SHRIMP HATCHERY', size: 12 },
        { text: 'NAUPLII RECEIVING DETAILS', size: 12 },
    ];
    for (const t of titles) {
        ws.mergeCells(`A${row}:H${row}`);
        setCell(`A${row}`, t.text, { bold: true, size: t.size, horizontal: 'center' });
        excel.setRowHeight(row, 24);
        row++;
    }
    // Document code — the trailing 2-digit year is dynamic. Prefer the batch's
    // date (so an old batch keeps its year); fall back to the current year.
    const codeYearSource = batch.naquaReceivingDate || batch.jazadcoDate || batch.epochDate;
    const yearFull = codeYearSource ? new Date(codeYearSource).getFullYear() : new Date().getFullYear();
    const yy = String(yearFull).slice(-2);
    setCell(`K${row - 1}`, `JSF/HAT/HMP/NRD/${yy}`, { bold: true, horizontal: 'center', border: false });
    row++; // spacer

    // ---- Two-column detail block ----
    const leftPairs = [
        ['Naupli Batch - NAQUA', val(batch.name)],
        ['Total Naupli Bag (Count of bags)', val(batch.totalNaupliiBags)],
        ['Nauplii Bag Temperature', val(batch.naupliiBagTemp)],
        ['Nauplii Salinity', val(batch.naupliiSalinity)],
        ['NAQUA Count(given by vendor)', val(batch.naquaCount)],
        ['Naupli Batch - JAZADCO', val(batch.naquaBatchName)],
        ['JAZADCO Count', val(batch.jazadcoCount)],
        ['Stocking Tank No.', val(batch.stockingTankNo)],
        ['LRT Temp. - all tank avg temperature, nauplie bag temp', val(batch.lrtTemp)],
    ];
    const rightPairs = [
        ['Date', fmtDate(batch.naquaReceivingDate)],
        ['Driver Name', val(batch.driverName)],
        ['Vechicle No:', val(batch.vehicleNo)],
        ['Time', val(batch.naquaReceivingTime)],
        ['Remarks', val(batch.naquaRemarks)],
    ];
    const detailStart = row;
    const detailRows = Math.max(leftPairs.length, rightPairs.length);
    for (let i = 0; i < detailRows; i++) {
        const r = detailStart + i;
        if (leftPairs[i]) {
            setCell(`A${r}`, leftPairs[i][0], { bold: true });
            ws.mergeCells(`B${r}:D${r}`);
            setCell(`B${r}`, leftPairs[i][1]);
        } else {
            ws.mergeCells(`A${r}:D${r}`);
            setCell(`A${r}`, '');
        }
        if (rightPairs[i]) {
            setCell(`E${r}`, rightPairs[i][0], { bold: true });
            ws.mergeCells(`F${r}:H${r}`);
            setCell(`F${r}`, rightPairs[i][1]);
        }
        excel.setRowHeight(r, 20);
    }
    row = detailStart + detailRows;

    // ---- Bucket blocks (one per existing bucket) ----
    const buckets = Array.isArray(batch.naupliiBuckets) ? batch.naupliiBuckets : [];
    for (let b = 0; b < buckets.length; b++) {
        const bucket = buckets[b] || {};
        const idx = bucket.bucketIndex ?? (b + 1);

        // Section title: BUCKET NO - n
        ws.mergeCells(`A${row}:H${row}`);
        setCell(`A${row}`, `BUCKET NO - ${idx}`, { bold: true, horizontal: 'center', fill: 'FFDDEBF7' });
        excel.setRowHeight(row, 20);
        row++;

        // Column header: 1..6 | Total | Average
        const headers = ['1', '2', '3', '4', '5', '6', 'Total', 'Average'];
        headers.forEach((h, c) => setCell(`${colLetter(c + 1)}${row}`, h, { bold: true, horizontal: 'center', fill: 'FFF2F2F2' }));
        excel.setRowHeight(row, 18);
        row++;

        // One row per counter: 6 samples; bucketCount printed once in Total col,
        // sampleAvg per counter in the Average col.
        const persons = Array.isArray(bucket.persons) ? bucket.persons : [];
        const dataRows = Math.max(persons.length, 2); // form shows 2 counter rows
        for (let p = 0; p < dataRows; p++) {
            const samples = Array.isArray(persons[p] && persons[p].samples) ? persons[p].samples : [];
            for (let s = 0; s < 6; s++) {
                const sv = samples[s];
                setCell(`${colLetter(s + 1)}${row}`,
                    (sv === undefined || sv === null || sv === '') ? '' : `${sv} nauplii/ 2ml`,
                    { horizontal: 'center' });
            }
            setCell(`G${row}`, p === 0 ? val(bucket.bucketCount) : '', { horizontal: 'center' });
            setCell(`H${row}`, persons[p] ? val(persons[p].sampleAvg) : '', { horizontal: 'center' });
            excel.setRowHeight(row, 18);
            row++;
        }
        row++; // spacer between buckets
    }

    // ---- Totals ----
    setCell(`E${row}`, 'Total Count', { bold: true });
    ws.mergeCells(`F${row}:H${row}`);
    setCell(`F${row}`, val(batch.totalCount));
    excel.setRowHeight(row, 20);
    row++;
    setCell(`E${row}`, 'Average', { bold: true });
    ws.mergeCells(`F${row}:H${row}`);
    setCell(`F${row}`, val(batch.averageCount));
    excel.setRowHeight(row, 20);
    row += 2;

    // ---- Observations ----
    ws.mergeCells(`A${row}:D${row}`);
    setCell(`A${row}`, 'Physical Observation', { bold: true, horizontal: 'center', fill: 'FFF2F2F2' });
    ws.mergeCells(`E${row}:H${row}`);
    setCell(`E${row}`, 'Microscopic Observation', { bold: true, horizontal: 'center', fill: 'FFF2F2F2' });
    row++;
    ws.mergeCells(`A${row}:D${row + 2}`);
    setCell(`A${row}`, val(batch.physicalObservation), { alignment: { vertical: 'top', horizontal: 'left', wrapText: true } });
    ws.mergeCells(`E${row}:H${row + 2}`);
    setCell(`E${row}`, val(batch.microscopicObservation), { alignment: { vertical: 'top', horizontal: 'left', wrapText: true } });
    borderRange(row, 1, row + 2, NCOLS);
    row += 4;

    // ---- Remarks ----
    setCell(`A${row}`, 'Remarks', { bold: true });
    row++;
    ws.mergeCells(`A${row}:H${row + 1}`);
    setCell(`A${row}`, val(batch.signoffRemarks), { alignment: { vertical: 'top', horizontal: 'left', wrapText: true } });
    borderRange(row, 1, row + 1, NCOLS);
    row += 3;

    // ---- Sign-off ----
    setCell(`A${row}`, `Prepared By: ${val(batch.preparedBy)}`, { bold: true, border: false });
    setCell(`F${row}`, `Approved By: ${val(batch.approvedBy)}`, { bold: true, border: false });

    const safeName = String(val(batch.name) || batch.id || 'batch').replace(/[/\\?%*:|"<>]/g, '-');
    await excel.sendFileToUser(res, `Nauplii-Receiving-${safeName}.xlsx`);
}

