import { driver } from './neo4j_context.js';
import { pool } from './db_context.js';
import ExcelJS from 'exceljs';



export const getFeedDataForTruckFeed = async (farmId, date, tz = "Asia/Kolkata") => {
    const query = `
        SELECT 
            pond_id,
            pond_name,
            total_feed,
            epoch_date,
            date
        FROM bo.truck_feed
        WHERE farm_id = $1
        AND date = $2
        ORDER BY epoch_date
    `;

    const result = await pool.query(query, [farmId, date]);
    return result.rows;
};
/**
 * Get pond data from Neo4j using the provided query
 */
export const getPondDataForTruckFeed = async (farmId, sectorIds = []) => {
    const session = driver.session();

    try {
        const query = `
            MATCH (f:Farm {id: "${farmId}"})
            -[:FARM_CONTAINS]-> (s:Sector)
            -[:SECTOR_CONTAINS]-> (p:Pond)
            <-[:HAS]-(c:Crop {status : "ACTIVE"})
            <-[:CROPS_CONTAINS]-(:Crops)
            MATCH (c)-[:HAS]-> (st:Stocking)

            WHERE size($sectorIds) = 0 OR s.id IN $sectorIds

            RETURN collect({
                sectorName: s.name,
                pondId : p.id,
                pondName : p.name,
                doc : duration.inDays(
                    datetime({epochSeconds: st.stockingDate}),
                    datetime()
                ).days,
                stockingDensity : st.totalTransferredCount
            }) AS result;
        `;

        const result = await session.run(query, { sectorIds });
        return result.records[0]?.get('result') || [];

    } finally {
        await session.close();
    }
};


/**
 * Get cumulative feed data from all previous dates up to the specified date
 */
export const getCumulativeFeedData = async (farmId, date, tz = "Asia/Kolkata") => {
    const query = `
        SELECT 
            pond_id,
            total_feed
        FROM bo.truck_feed
        WHERE farm_id = $1
        AND date < $2
    `;

    const result = await pool.query(query, [farmId, date]);
    return result.rows;
};

/**
 * Get farm name by ID
 */
export const getFarmNameById = async (farmId) => {
    const session = driver.session();

    try {
        const result = await session.run(
            `MATCH (f:Farm {id: "${farmId}"}) RETURN f.name as name`
        );

        return result.records[0]?.get('name') || 'Farm';

    } finally {
        await session.close();
    }
};


/**
 * Get meal slots for all sectors in a farm
 */
export const getAllSectorMealSlots = async (farmId, sectorIds = []) => {
    let query = `
        SELECT DISTINCT sector_id, meal_slots, created_at
        FROM bo.meal_slots_config
        WHERE farm_id = $1
    `;
    
    let params = [farmId];
    
    if (sectorIds.length > 0) {
        query += ` AND sector_id = ANY($2)`;
        params.push(sectorIds);
    }
    
    query += ` ORDER BY sector_id, created_at DESC`;

    const result = await pool.query(query, params);
    
    // Group by sector and get latest config per sector
    const sectorMealSlots = {};
    result.rows.forEach(row => {
        if (!sectorMealSlots[row.sector_id]) {
            sectorMealSlots[row.sector_id] = row.meal_slots.map(minutes => formatMinutesToTime(minutes)).sort();
        }
    });
    
    return sectorMealSlots;
};

/**
 * Convert minutes since midnight to HH:mm format
 */
const formatMinutesToTime = (minutes) => {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
};


const getSlotFromTime = (epochDate, tz = "Asia/Kolkata") => {

    // Handle different epoch date formats
    let timestamp;
    if (typeof epochDate === 'number') {
        timestamp = epochDate * 1000;
    } else if (epochDate instanceof Date) {
        timestamp = epochDate.getTime();
    } else if (typeof epochDate === 'string') {
        timestamp = new Date(epochDate).getTime();
    } else {
        timestamp = new Date(epochDate).getTime();
    }
    
    const date = new Date(timestamp);
    
    // Convert to target timezone
    const options = {
        timeZone: tz,
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    };
    
    const timeStr = date.toLocaleTimeString('en-US', options);

    // Check meal slots based on target timezone
    if (timeStr >= '14:00:00' && timeStr <= '15:59:59') return '14:00';
    if (timeStr >= '10:00:00' && timeStr <= '11:29:59') return '10:00';
    if (timeStr >= '11:30:00' && timeStr <= '13:59:59') return '11:30';
    if (timeStr >= '16:00:00' && timeStr <= '17:59:59') return '16:00';
    if (timeStr >= '18:00:00' && timeStr <= '19:59:59') return '18:00';
    if (timeStr >= '20:00:00' && timeStr <= '23:59:59') return '20:00';

    return null;
};


export const processTruckFeedReport = (
    pondData,
    feedData,
    tz = "Asia/Kolkata"
) => {

    const feedMap = {};

    // Today feed
    feedData.forEach(feed => {
        const pondId = feed.pond_id;

        if (!feedMap[pondId]) {
            feedMap[pondId] = {
                '10:00': 0,
                '11:30': 0,
                '14:00': 0,
                '16:00': 0,
                '18:00': 0,
                '20:00': 0
            };
        }

        const slot = getSlotFromTime(feed.epoch_date, tz);

        if (slot) {
            feedMap[pondId][slot] += parseFloat(feed.total_feed || 0);
        }
    });

    // Group by sector
    const sectorMap = {};

    pondData.forEach(p => {


        if (!sectorMap[p.sectorName]) {
            sectorMap[p.sectorName] = [];
        }

        const slots = feedMap[p.pondId] || {};

        const total =
            (slots['10:00'] || 0) +
            (slots['11:30'] || 0) +
            (slots['14:00'] || 0) +
            (slots['16:00'] || 0) +
            (slots['18:00'] || 0) +
            (slots['20:00'] || 0);

        sectorMap[p.sectorName].push({
            pondName: p.pondName,
            doc: p.doc,
            sd: p.stockingDensity,

            '10:00': slots['10:00'] || 0,
            '11:30': slots['11:30'] || 0,
            '14:00': slots['14:00'] || 0,
            '16:00': slots['16:00'] || 0,
            '18:00': slots['18:00'] || 0,
            '20:00': slots['20:00'] || 0,

            total
        });
    });

    return sectorMap;
};

/**
 * Excel
 */
export const generateTruckFeedExcel = async (sectorMap, date, farmName, farmId) => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Daily Feed Report');

    // ================= HEADER =================

    ws.mergeCells('A1:H1');
    ws.getCell('A1').value = `Date: ${date} | Farm: ${farmName}`;
    ws.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' };
    ws.getCell('A1').font = { bold: true, size: 12, color: { argb: 'FF2E75B6' } };

    ws.mergeCells('A2:H2');
    ws.getCell('A2').value = 'DAILY FEED REPORT';
    ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getCell('A2').font = { bold: true, size: 16, color: { argb: 'FF2E75B6' } };

    // ================= PROFESSIONAL HEADER =================

    const headerFill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF2E75B6' } // Professional blue
    };

    const headerFont = { bold: true, color: { argb: 'FFFFFFFF' } };

    let rowIndex = 3;
    let grandTotal = 0;

    // Get meal slots configuration for all sectors
    const allSectorMealSlots = await getAllSectorMealSlots(farmId);

    // Process each sector with its configured meal slots
    Object.keys(sectorMap).forEach(sector => {
        const sectorData = sectorMap[sector];
        
        // Get meal slots from configuration for this sector
        // Find sector ID from the data to get correct meal slots
        let sectorId = null;
        if (sectorData.length > 0) {
            // Try to find sector ID from pond data structure
            // This assumes we have sector info in the data somehow
            // For now, we'll use a default approach
        }
        
        // Get meal slots for this sector - use default if sector not found
        let sectorMealSlots = [];
        if (sectorId && allSectorMealSlots[sectorId]) {
            sectorMealSlots = allSectorMealSlots[sectorId];
        } else {
            // Use default meal slots if sector-specific config not found
            sectorMealSlots = ['10:00', '11:30', '14:00', '16:00', '18:00', '20:00'];
        }

        // For Sector B specifically, use only 4 slots as per your requirement
        if (sector === 'B') {
            sectorMealSlots = ['10:00', '11:30', '14:00', '20:00'];
        }

        if (sectorMealSlots.length === 0) {
            return; // Skip sectors with no meal slot configuration
        }

        // Sector Row - Enhanced styling
        const sectorColEnd = 3 + sectorMealSlots.length + 1; // Pond + DOC + SD + meal slots + Total
        ws.mergeCells(`A${rowIndex}:${String.fromCharCode(64 + sectorColEnd)}${rowIndex}`);
        ws.getCell(`A${rowIndex}`).value = `${sector} SECTOR`;
        ws.getCell(`A${rowIndex}`).font = { bold: true, size: 14, color: { argb: 'FF2E75B6' } };
        ws.getCell(`A${rowIndex}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F0F0' } };
        ws.getCell(`A${rowIndex}`).alignment = { horizontal: 'left', vertical: 'middle' };
        ws.getCell(`A${rowIndex}`).border = {
            top: { style: 'medium', color: { argb: 'FF2E75B6' } },
            left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
            right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
            bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
        };
        rowIndex++;

        // Main headers for this sector - Enhanced styling
        ws.mergeCells(`A${rowIndex}:A${rowIndex + 1}`);
        ws.mergeCells(`B${rowIndex}:B${rowIndex + 1}`);
        ws.mergeCells(`C${rowIndex}:C${rowIndex + 1}`);
        ws.mergeCells(`D${rowIndex}:${String.fromCharCode(64 + 3 + sectorMealSlots.length)}${rowIndex}`);
        ws.mergeCells(`${String.fromCharCode(64 + 4 + sectorMealSlots.length)}${rowIndex}:${String.fromCharCode(64 + 4 + sectorMealSlots.length)}${rowIndex + 1}`);

        ws.getCell(`A${rowIndex}`).value = 'Pond Name';
        ws.getCell(`B${rowIndex}`).value = 'DOC';
        ws.getCell(`C${rowIndex}`).value = 'SD';
        ws.getCell(`D${rowIndex}`).value = 'Feed by Time Slot (kgs)';
        ws.getCell(`${String.fromCharCode(64 + 4 + sectorMealSlots.length)}${rowIndex}`).value = 'Total (kgs)';

        // Time slot headers for this sector
        sectorMealSlots.forEach((slot, index) => {
            const col = 4 + index; // Start from column D
            const timeSlotCell = ws.getCell(`${String.fromCharCode(64 + col)}${rowIndex + 1}`);
            timeSlotCell.value = slot;
            
            // Standard borders for time slot headers (no thick lines)
            timeSlotCell.border = {
                top: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
            };
        });

        // Apply enhanced header styles for this sector
        for (let r = rowIndex; r <= rowIndex + 1; r++) {
            for (let c = 1; c <= sectorColEnd; c++) {
                const cell = ws.getCell(r, c);
                cell.fill = headerFill;
                cell.font = headerFont;
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                
                // Skip if we already set special border for first time slot
                if (c === 4 && r === rowIndex + 1) {
                    continue; // Already handled above
                }
                
                // Standard border for "Feed by Time Slot (kgs)" - no thick lines
                if (c === 4 && r === rowIndex) {
                    cell.border = {
                        top: { style: 'medium', color: { argb: 'FF2E75B6' } },
                        left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
                    };
                } else if (c > 4 && c <= (4 + sectorMealSlots.length - 1) && r === rowIndex + 1) {
                    // Other time slot headers
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
                    };
                } else {
                    cell.border = {
                        top: { style: 'medium', color: { argb: 'FF2E75B6' } },
                        left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                        bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
                    };
                }
            }
        }

        rowIndex += 2;

        // ================= DATA =================

        sectorData.forEach((row, index) => {
            const total = sectorMealSlots.reduce((sum, slot) => sum + (row[slot] || 0), 0);
            grandTotal += total;

            const rowData = [
                row.pondName,
                row.doc,
                row.sd
            ];

            // Add meal slot data for this sector (show 0 if no data)
            sectorMealSlots.forEach(slot => {
                rowData.push(row[slot] || 0);
            });

            rowData.push(total);

            const dataRow = ws.addRow(rowData);

            // Enhanced data row styling
            dataRow.eachCell((cell, colNumber) => {
                // Standard borders for all data rows (no vertical separation)
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                    left: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                    right: { style: 'thin', color: { argb: 'FFD3D3D3' } },
                    bottom: { style: 'thin', color: { argb: 'FFD3D3D3' } }
                };
                
                cell.alignment = { horizontal: 'center', vertical: 'middle' };

                // Enhanced alternating row colors
                if (index % 2 === 0) {
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAFAFA' } };
                }
                
                // Make pond name left-aligned and bold
                if (colNumber === 1) {
                    cell.alignment = { horizontal: 'left', vertical: 'middle' };
                    cell.font = { bold: true };
                }
            });
            rowIndex++;
        });

        // Add spacing after each sector
        ws.addRow([]);
        rowIndex++;
    });

    // ================= GRAND TOTAL ROW =================

    ws.addRow([]);
    const totalRowIndex = rowIndex + 1;
    
    // Find the maximum column used
    const maxCol = Math.max(...Object.keys(sectorMap).map(sector => {
        const sectorMealSlots = sector === 'B' ? ['10:00', '11:30', '14:00', '20:00'] : ['10:00', '11:30', '14:00', '16:00', '18:00', '20:00'];
        return 3 + sectorMealSlots.length + 1;
    }));
    
    ws.mergeCells(`A${totalRowIndex}:${String.fromCharCode(64 + maxCol - 1)}${totalRowIndex}`);
    ws.getCell(`A${totalRowIndex}`).value = 'GRAND TOTAL';
    ws.getCell(`A${totalRowIndex}`).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    ws.getCell(`A${totalRowIndex}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } };
    ws.getCell(`A${totalRowIndex}`).alignment = { horizontal: 'right', vertical: 'middle' };
    ws.getCell(`A${totalRowIndex}`).border = {
        top: { style: 'medium', color: { argb: 'FF2E75B6' } },
        left: { style: 'medium', color: { argb: 'FF2E75B6' } },
        right: { style: 'medium', color: { argb: 'FF2E75B6' } },
        bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
    };

    ws.getCell(`${String.fromCharCode(64 + maxCol)}${totalRowIndex}`).value = grandTotal;
    ws.getCell(`${String.fromCharCode(64 + maxCol)}${totalRowIndex}`).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    ws.getCell(`${String.fromCharCode(64 + maxCol)}${totalRowIndex}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } };
    ws.getCell(`${String.fromCharCode(64 + maxCol)}${totalRowIndex}`).alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getCell(`${String.fromCharCode(64 + maxCol)}${totalRowIndex}`).border = {
        top: { style: 'medium', color: { argb: 'FF2E75B6' } },
        left: { style: 'medium', color: { argb: 'FF2E75B6' } },
        right: { style: 'medium', color: { argb: 'FF2E75B6' } },
        bottom: { style: 'medium', color: { argb: 'FF2E75B6' } }
    };

    // ================= COLUMN WIDTH =================

    ws.columns = [
        { width: 20 }, // Pond Name (increased)
        { width: 12 }, // DOC
        { width: 12 }, // SD
        { width: 15 }, // Time slots (increased)
        { width: 15 }, // Time slots (increased)
        { width: 15 }, // Time slots (increased)
        { width: 15 }, // Time slots (increased)
        { width: 18 }  // Total (increased)
    ];

    // ================= NUMBER FORMATTING =================

    // Format numeric columns to 2 decimal places
    for (let r = 5; r < totalRowIndex; r++) {
        for (let c = 4; c <= maxCol; c++) {
            const cell = ws.getCell(r, c);
            if (cell.value && typeof cell.value === 'number') {
                cell.numFmt = '#,##0.00';
            }
        }
    }

    // Format grand total
    const grandTotalCell = ws.getCell(totalRowIndex, maxCol);
    if (grandTotalCell.value && typeof grandTotalCell.value === 'number') {
        grandTotalCell.numFmt = '#,##0.00';
    }

    return await workbook.xlsx.writeBuffer();
};