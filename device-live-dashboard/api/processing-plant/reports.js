import ExcelHelper from "../../excel.js";
import { logger } from "../../interfaces/logger.js";
import { getHarvestQualitySummaryWithSamplesV3fromDB } from "../../interfaces/db/processing-plant/harvest-quality.js";
import * as ReportDB from "../../interfaces/db/processing-plant/reports.js";

const ALLOWED_REPORT_TYPES = ["trips", "inward_qc", "chilled_packing", "frozen_packing", "chilled_quality_check", "frozen_quality_check"];


/**
 * Main API endpoint for generating Excel reports
 */
export const generateReport = async (request, response) => {
    try {
        const { harvest_plan_id, reportType, packing_type } = request.query;

        // Validate required parameters
        if (!harvest_plan_id) {
            return response.status(400).send({
                error: "Missing required query parameter: harvest_plan_id"
            });
        }

        if (!reportType) {
            return response.status(400).send({
                error: "Missing required query parameter: reportType"
            });
        }

        // Validate report type
        if (!ALLOWED_REPORT_TYPES.includes(reportType)) {
            return response.status(400).send({
                error: `Invalid reportType. Allowed values: ${ALLOWED_REPORT_TYPES.join(", ")}`
            });
        }

        // Validate packing_type for quality check reports
        if ((reportType === 'chilled_quality_check' || reportType === 'frozen_quality_check') && !packing_type) {
            return response.status(400).send({
                error: "Missing required query parameter: packing_type for quality check reports"
            });
        }

        if (packing_type && !['chilled', 'frozen'].includes(packing_type)) {
            return response.status(400).send({
                error: "Invalid packing_type. Allowed values: chilled, frozen"
            });
        }

        // Get harvest planning details
        const harvestDetails = await ReportDB.getHarvestPlanningDetails(harvest_plan_id);
        if (!harvestDetails) {
            return response.status(404).send({
                error: "Harvest planning not found"
            });
        }

        // Generate report based on type
        let excelHelper;
        let filename;

        switch (reportType) {
            case "trips":
                excelHelper = await generateTripsReport(harvest_plan_id, harvestDetails);
                filename = `Trips_Report_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
            
            case "inward_qc":
                excelHelper = await generateInwardQC2Report(harvest_plan_id, harvestDetails);
                filename = `Inward_QC_Report_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
            
            case "chilled_packing":
                excelHelper = await generatePackingReport(harvest_plan_id, harvestDetails, "chilled");
                filename = `Chilled_Packing_Report_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
            
            case "frozen_packing":
                excelHelper = await generatePackingReport(harvest_plan_id, harvestDetails, "frozen");
                filename = `Frozen_Packing_Report_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
            
            case "chilled_quality_check":
                excelHelper = await generateQualityCheckReport(harvest_plan_id, harvestDetails, "chilled");
                filename = `Chilled_Quality_Checks_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
            
            case "frozen_quality_check":
                excelHelper = await generateQualityCheckReport(harvest_plan_id, harvestDetails, "frozen");
                filename = `Frozen_Quality_Checks_${harvestDetails.lot_id}_${Date.now()}.xlsx`;
                break;
        }

        // Send file to user
        await excelHelper.sendFileToUser(response, filename);

    } catch (error) {
        logger.error("Error generating report:", error);
        return response.status(500).send({
            error: error.message || "Failed to generate report"
        });
    }
};



/**
 * Generate Trips Report
 */
async function generateTripsReport(harvest_plan_id, harvestDetails) {
    const excel = new ExcelHelper();
    const sheet = excel.createSheet("Trips Report");

    // Get detailed trips data with tub information
    const tripData = await ReportDB.getTripsData(harvest_plan_id);

    // Function to extract time for a specific status
    function getTimeForStatus(tracking, status) {
        if (!tracking) return 'Nil';
        const entries = Array.isArray(tracking) ? tracking : [];
        const entry = entries.find(e => e.status === status);
        return entry ? new Date(entry.time).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : 'Nil';
    }

    // Add headers
    const headers = [
        { header: 'Trip #', key: 'trip_number', width: 10 },
        { header: 'Truck Number', key: 'truck_number', width: 15 },
        { header: 'Start', key: 'start', width: 25 },
        { header: 'At Farm', key: 'at_farm', width: 25 },
        { header: 'Returning', key: 'returning', width: 25 },
        { header: 'Completed', key: 'completed', width: 25 },
        { header: 'No of Shrimps Taken', key: 'no_of_shrimps_taken', width: 20 },
        { header: 'No of Soft Pieces', key: 'no_of_soft_pieces', width: 18 },
        { header: 'Soft Pieces %', key: 'soft_pieces_percentage', width: 15 },
        { header: 'Remarks', key: 'remarks', width: 30 },
        { header: 'Additional Remarks', key: 'additionalremarks', width: 25 },
        { header: 'Water Level', key: 'waterlevel', width: 15 }
    ];

    excel.addHeaders(headers);

    // Add title info at the top
    sheet.insertRow(1, {
        trip_number: `Lot ID: ${harvestDetails.lot_id}`,
    });
    sheet.insertRow(2, {
        trip_number: `Pond: ${harvestDetails.pond_name}`,
    });
    sheet.insertRow(3, {
        trip_number: `Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}`,
    });
    sheet.insertRow(4, {}); // Empty row

    // Style title rows
    for (let i = 1; i <= 3; i++) {
        const row = sheet.getRow(i);
        row.font = { bold: true, size: 12 };
        sheet.mergeCells(`A${i}:L${i}`);
    }
    
    // Apply blue header style (after inserting title rows, header is now at row 5)
    const headerRow = sheet.getRow(5);
    headerRow.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
    headerRow.height = 30;
    headerRow.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } }
        };
    });

    // Add data rows
    tripData.forEach(data => {
        const row = sheet.addRow({
            trip_number: data.trip_number,
            truck_number: data.truck_number || 'Nil',
            start: getTimeForStatus(data.trip_tracking, 'started'),
            at_farm: getTimeForStatus(data.trip_tracking, 'atfarm'),
            returning: getTimeForStatus(data.trip_tracking, 'returning'),
            completed: getTimeForStatus(data.trip_tracking, 'completed'),
            no_of_shrimps_taken: data.no_of_shrimps_taken ? data.no_of_shrimps_taken : 'Nil',
            no_of_soft_pieces: data.no_of_soft_pieces ? data.no_of_soft_pieces : 'Nil',
            soft_pieces_percentage: data.soft_pieces_percentage !== null ? parseFloat(data.soft_pieces_percentage).toFixed(2) : 'Nil',
            remarks: Array.isArray(data.remarks) ? data.remarks.join(', ') : (data.remarks || 'Nil'),
            additionalremarks: data.additionalremarks || 'Nil',
            waterlevel: data.waterlevel !== null && data.waterlevel !== undefined ? data.waterlevel : 'Nil'
        });
        
        // Style data rows
        row.alignment = { vertical: 'middle', horizontal: 'center' };
        row.eachCell({ includeEmpty: true }, (cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
            };
        });
    });

    return excel;
}

/**
 * Generate Inward QC2 Report (Merged with temperature data)
 */
async function generateInwardQC2Report(harvest_plan_id, harvestDetails) {
    const excel = new ExcelHelper();
    const sheet = excel.createSheet("Inward QC Report");

    // Get merged QC data (temperature + quality data)
    const qcData = await ReportDB.getMergedInwardQCData(harvest_plan_id);

    // Add title info at the top
    sheet.getRow(1).values = [`Lot ID: ${harvestDetails.lot_id}`];
    sheet.getRow(2).values = [`Pond: ${harvestDetails.pond_name}`];
    sheet.getRow(3).values = [`Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}`];
    sheet.getRow(4).values = ['']; // Empty row
    
    // Style title rows
    for (let i = 1; i <= 3; i++) {
        const row = sheet.getRow(i);
        row.font = { bold: true, size: 12 };
        sheet.mergeCells(`A${i}:U${i}`);
    }

    // Create structured headers (row 5 and 6)
    const headerRow1 = sheet.getRow(5);
    const headerRow2 = sheet.getRow(6);
    
    // Set header values based on screenshot
    headerRow1.values = ['S.NO', 'POND ID', 'Truck No', 'TUB NO', 'Arrival time', 'TIME (am/pm)', 'Weight Analysed (kg)', 'water/ice/slurry Temp(°c)', 'shrimp core Temp(°c) (T,M,B AVG)', 'Count', '', 'Foreign matter', 'Major colour', 'Defects ( % )', '', '', '', '', '', '', ''];
    headerRow2.values = ['', '', '', '', '', '', '', '', '', 'Total', 'Per (Kg)', '', '', 'Soft shell', 'Semi Soft', 'Red head', 'Head Droop', 'Necrosis', 'Broken shrimp', 'Yellow gill', 'Black gill'];
    
    // Merge cells for grouped headers
    sheet.mergeCells('A5:A6'); // S.NO
    sheet.mergeCells('B5:B6'); // POND ID
    sheet.mergeCells('C5:C6'); // Truck No
    sheet.mergeCells('D5:D6'); // TUB NO
    sheet.mergeCells('E5:E6'); // Arrival time
    sheet.mergeCells('F5:F6'); // TIME
    sheet.mergeCells('G5:G6'); // Weight Analysed
    sheet.mergeCells('H5:H6'); // water/ice/slurry Temp
    sheet.mergeCells('I5:I6'); // shrimp core Temp
    sheet.mergeCells('J5:K5'); // Count
    sheet.mergeCells('L5:L6'); // Foreign matter
    sheet.mergeCells('M5:M6'); // Major colour
    sheet.mergeCells('N5:U5'); // Defects (%)
    
    // Style header rows with lighter blue
    [headerRow1, headerRow2].forEach(row => {
        row.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
        row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
        row.height = 30;
        row.eachCell({ includeEmpty: true }, (cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: 'FF000000' } },
                left: { style: 'thin', color: { argb: 'FF000000' } },
                bottom: { style: 'thin', color: { argb: 'FF000000' } },
                right: { style: 'thin', color: { argb: 'FF000000' } }
            };
        });
    });
    
    // Set column widths
    sheet.getColumn(1).width = 8;  // S.NO
    sheet.getColumn(2).width = 10; // POND ID
    sheet.getColumn(3).width = 12; // Truck No
    sheet.getColumn(4).width = 10; // TUB NO
    sheet.getColumn(5).width = 12; // Arrival time
    sheet.getColumn(6).width = 12; // TIME
    sheet.getColumn(7).width = 15; // Weight Analysed
    sheet.getColumn(8).width = 18; // water/ice/slurry Temp
    sheet.getColumn(9).width = 20; // shrimp core Temp
    sheet.getColumn(10).width = 10; // Count Total
    sheet.getColumn(11).width = 12; // Count Per Kg
    sheet.getColumn(12).width = 15; // Foreign matter
    sheet.getColumn(13).width = 12; // Major colour
    sheet.getColumn(14).width = 12; // Soft shell
    sheet.getColumn(15).width = 12; // Semi Soft
    sheet.getColumn(16).width = 12; // Red head
    sheet.getColumn(17).width = 12; // Head Droop
    sheet.getColumn(18).width = 12; // Necrosis
    sheet.getColumn(19).width = 15; // Broken shrimp
    sheet.getColumn(20).width = 12; // Yellow gill
    sheet.getColumn(21).width = 12; // Black gill
    
    // Add data rows starting from row 7
    qcData.forEach((data, index) => {
        const row = sheet.addRow([
            data.sno || index + 1,
            harvestDetails.pond_name || 'N/A',
            data.truck_number || 'N/A',
            data.tub_number || 'N/A',
            data.trip_end_time || 'N/A',
            data.time || 'N/A',
            data.weight_analysed ? parseFloat(data.weight_analysed).toFixed(2) : 'N/A',
            data.water_ice_slurry_temp ? parseFloat(data.water_ice_slurry_temp).toFixed(1) : 'N/A',
            data.avg_shrimp_core_temp ? parseFloat(data.avg_shrimp_core_temp).toFixed(1) : 'N/A',
            data.count_per_2kg || 'N/A', // Total count
            data.count_per_2kg ? (data.count_per_2kg / 2) : 'N/A', // Per kg count
            data.foreign_matter || 'Nil',
            data.major_colour || 'Nil',
            data.soft_shell || 'Nil',
            data.semi_soft || 'Nil',
            data.red_head || 'Nil',
            data.head_droop_less || 'Nil',
            data.necro_sis || 'Nil',
            data.broken_shrimp || 'Nil',
            data.yellow_gill || 'Nil',
            data.black_gill ?? 'Nil'
        ]);
        
        // Style data rows
        row.alignment = { vertical: 'middle', horizontal: 'center' };
        
        row.eachCell({ includeEmpty: true }, (cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
            };
        });
    });
    
    // Add Checked By row at the bottom
    const checkedByRowNum = sheet.rowCount + 2;
    sheet.addRow([]);
    const checkedByRow = sheet.addRow(['Checked By: ___________________________']);
    sheet.mergeCells(`A${checkedByRowNum}:U${checkedByRowNum}`);
    checkedByRow.font = { bold: true, size: 11 };
    checkedByRow.alignment = { vertical: 'middle', horizontal: 'left' };

    return excel;
}

/**
 * Generate Packing Report (Chilled or Frozen)
 */
async function generatePackingReport(harvest_plan_id, harvestDetails, packingType) {
    const excel = new ExcelHelper();
    const sheet = excel.createSheet(`${packingType.charAt(0).toUpperCase() + packingType.slice(1)} Packing Report`);

    // Get packing data
    const packingData = await ReportDB.getPackingData(harvest_plan_id, packingType);

    // Add headers
    const headers = [
        { header: 'Session ID', key: 'session_id', width: 12 },
        { header: 'Packing Type', key: 'packing_type', width: 15 },
        { header: 'Pack Size', key: 'kgs', width: 12 },
        { header: 'Grade', key: 'grade', width: 12 },
        { header: 'Quality', key: 'quality', width: 12 },
        { header: 'Packing Area', key: 'packing_area', width: 20 },
        { header: 'Status', key: 'status', width: 15 },
        { header: 'Total Boxes', key: 'total_boxes', width: 15 },
        { header: 'Total Weight (g)', key: 'total_weight', width: 18 },
        { header: 'Avg Weight (g)', key: 'avg_weight', width: 18 },
        { header: 'Session Start', key: 'session_start', width: 25 },
        { header: 'Last Reading', key: 'last_reading', width: 25 }
    ];
    
    excel.addHeaders(headers);

    // Add title info at the top
    sheet.insertRow(1, {
        session_id: `Lot ID: ${harvestDetails.lot_id}`,
    });
    sheet.insertRow(2, {
        session_id: `Pond: ${harvestDetails.pond_name}`,
    });
    sheet.insertRow(3, {
        session_id: `Packing Type: ${packingType.toUpperCase()}`,
    });
    sheet.insertRow(4, {}); // Empty row

    // Style title rows
    for (let i = 1; i <= 3; i++) {
        const row = sheet.getRow(i);
        row.font = { bold: true, size: 12 };
        sheet.mergeCells(`A${i}:L${i}`);
    }
    
    // Apply blue header style (after inserting title rows, header is now at row 5)
    const headerRow = sheet.getRow(5);
    headerRow.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
    headerRow.height = 30;
    headerRow.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } }
        };
    });

    // Add data rows
    packingData.forEach(data => {
        const row = sheet.addRow({
            session_id: data.session_id,
            packing_type: data.packing_type,
            kgs: data.kgs || 'Nil',
            grade: data.grade || 'Nil',
            quality: data.quality || 'Nil',
            packing_area: data.packing_area || 'Nil',
            status: data.status,
            total_boxes: data.total_boxes ? data.total_boxes : 'Nil',
            total_weight: parseFloat(data.total_weight) ? parseFloat(data.total_weight).toFixed(2) : 'Nil',
            avg_weight: parseFloat(data.avg_weight) ? parseFloat(data.avg_weight).toFixed(2) : 'Nil',
            session_start: data.session_start ? new Date(data.session_start).toLocaleString() : 'Nil',
            last_reading: data.last_reading ? new Date(data.last_reading).toLocaleString() : 'Nil'
        });
        
        // Style data rows
        row.alignment = { vertical: 'middle', horizontal: 'center' };
        row.eachCell({ includeEmpty: true }, (cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
            };
        });
    });

    // Add summary section
    const totalBoxes = packingData.reduce((sum, d) => sum + parseInt(d.total_boxes), 0);
    const totalWeight = packingData.reduce((sum, d) => sum + parseFloat(d.total_weight), 0);

    const summaryStartRow = sheet.rowCount + 2;
    sheet.addRow({});
    sheet.addRow({
        session_id: 'SUMMARY',
        total_boxes: totalBoxes ? totalBoxes : 'Nil',
        total_weight: totalWeight ? totalWeight.toFixed(2) : 'Nil'
    });

    // Style summary row
    const summaryRow = sheet.getRow(summaryStartRow + 1);
    summaryRow.font = { bold: true, size: 11 };
    summaryRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9EAF7' }
    };

    return excel;
}

/**
 * Generate Quality Check Report (Chilled or Frozen)
 */
async function generateQualityCheckReport(harvest_plan_id, harvestDetails, packingType) {
    const excel = new ExcelHelper();
    
    // Define report types and their display names based on packing type
    const reportTypeMap = {
        chilled: {
            'postgrade_qc': 'Postgrade QC'
        },
        frozen: {
            'infeed_qc': 'On-line QC',
            'finished_product_qc': 'Finished Product QC',
            'freezing_loss_qc': 'Freezing losses QC'
        }
    };
    
    const reportTypes = Object.keys(reportTypeMap[packingType]);
    
    // Process each report type
    for (const reportType of reportTypes) {
        const sheetName = reportTypeMap[packingType][reportType];
        
        // Get data for this report type
        const data = await getHarvestQualitySummaryWithSamplesV3fromDB(reportType, packingType);
        
        // Find the specific harvest plan
        const harvestData = data.find(item => item.harvest_planning_id === parseInt(harvest_plan_id));
        
        if (!harvestData || !harvestData.samples || harvestData.samples.length === 0) {
            // Create empty sheet with message if no data
            const sheet = excel.createSheet(sheetName);
            const headers = [{ header: 'Message', key: 'message', width: 50 }];
            excel.addHeaders(headers);
            excel.addRows([{ message: 'No quality check data available for this report type' }]);
            continue;
        }
        
        const samples = harvestData.samples;
        
        // Special handling for chilled postgrade_qc with structured headers
        if (packingType === 'chilled' && reportType === 'postgrade_qc') {
            const sheet = excel.createSheet(sheetName);
            
            // Add title info at the top
            sheet.getRow(1).values = [`Lot ID: ${harvestDetails.lot_id}`];
            sheet.getRow(2).values = [`Pond: ${harvestDetails.pond_name}`];
            sheet.getRow(3).values = [`Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}`];
            sheet.getRow(4).values = ['']; // Empty row
            
            // Style title rows
            for (let i = 1; i <= 3; i++) {
                const row = sheet.getRow(i);
                row.font = { bold: true, size: 12 };
                sheet.mergeCells(`A${i}:U${i}`);
            }
            
            // Create structured headers (row 5 and 6)
            const headerRow1 = sheet.getRow(5);
            const headerRow2 = sheet.getRow(6);
            
            // Set header values (Foreign matters moved to separate column after Colour %)
            headerRow1.values = ['S NO', 'TIME', 'POND ID', 'Grade', 'Weight Analysed (KG)', 'Count/(KG)', 'No of peices', 'Uniformity', '', '', 'Colour %', 'Foreign matters', 'Defects (%) (Number of shrimps with defects/number of shrimps per sample)', '', '', '', '', '', '', '', ''];
            headerRow2.values = ['', '', '', '', '', '', '', 'Large', 'Small', 'Ratio', 'Normal Green/white', '', 'Molts', 'Soft shell', 'Semi Soft', 'Red Head', 'Head Drop', 'Broken Membrane', 'Broken/Heads', 'Necrosis', 'Yellow Gill', 'Brown Gill' ,'Damage shell'];
            
            // Merge cells for grouped headers
            sheet.mergeCells('A5:A6'); // S NO
            sheet.mergeCells('B5:B6'); // TIME
            sheet.mergeCells('C5:C6'); // POND ID
            sheet.mergeCells('D5:D6'); // Grade
            sheet.mergeCells('E5:E6'); // Weight Analysed
            sheet.mergeCells('F5:F6'); // Count/KG
            sheet.mergeCells('G5:G6'); // No of pieces
            sheet.mergeCells('H5:J5'); // Uniformity
            sheet.mergeCells('K5:K6'); // Colour % (only Normal Green/white)
            sheet.mergeCells('L5:L6'); // Foreign matters
            sheet.mergeCells('M5:U5'); // Defects (%)
            
            // Style header rows with lighter blue
            [headerRow1, headerRow2].forEach(row => {
                row.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
                row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
                row.height = 30;
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FF000000' } },
                        left: { style: 'thin', color: { argb: 'FF000000' } },
                        bottom: { style: 'thin', color: { argb: 'FF000000' } },
                        right: { style: 'thin', color: { argb: 'FF000000' } }
                    };
                });
            });
            
            // Set column widths
            sheet.getColumn(1).width = 8;  // S NO
            sheet.getColumn(2).width = 12; // TIME
            sheet.getColumn(3).width = 10; // POND ID
            sheet.getColumn(4).width = 10; // Grade
            sheet.getColumn(5).width = 15; // Weight Analysed
            sheet.getColumn(6).width = 12; // Count/KG
            sheet.getColumn(7).width = 12; // No of pieces
            sheet.getColumn(8).width = 10; // Large
            sheet.getColumn(9).width = 10; // Small
            sheet.getColumn(10).width = 10; // Ratio
            sheet.getColumn(11).width = 18; // Normal Green/white
            sheet.getColumn(12).width = 15; // Foreign matters
            sheet.getColumn(13).width = 10; // Molts
            sheet.getColumn(14).width = 12; // Soft shell
            sheet.getColumn(15).width = 12; // Semi Soft
            sheet.getColumn(16).width = 12; // Red Head
            sheet.getColumn(17).width = 12; // Head Drop
            sheet.getColumn(18).width = 15; // Broken Membrane
            sheet.getColumn(19).width = 15; // Broken/Heads
            sheet.getColumn(20).width = 12; // Necrosis
            sheet.getColumn(21).width = 12; // Yellow Gill
            sheet.getColumn(22).width = 12; // Brown Gill
            sheet.getColumn(23).width = 15; // Damage shell
            
            // Add data rows starting from row 7
            samples.forEach((sample, index) => {
                const row = sheet.addRow([
                    index + 1, // S NO
                    sample.time || 'Nil', // TIME
                    harvestDetails.pond_name || 'Nil', // POND ID
                    sample.grade || 'Nil', // Grade
                    sample.weight_analysed_kg ? parseFloat(sample.weight_analysed_kg).toFixed(3) : 'Nil', // Weight Analysed
                    sample.count_per_kg || 'Nil', // Count/KG
                    sample.no_of_pieces || 'Nil', // No of pieces
                    sample.large || 'Nil', // Large
                    sample.small || 'Nil', // Small
                    sample.ratio ? parseFloat(sample.ratio).toFixed(2) : 'Nil', // Ratio
                    sample.normal_colour || 'Nil', // Normal Green/white
                    sample.foreign_matter || 'Nil', // Foreign matters
                    sample.molts || 'Nil', // Molts
                    sample.soft_shell || 'Nil', // Soft shell
                    sample.semi_soft || 'Nil', // Semi Soft
                    sample.red_head || 'Nil', // Red Head
                    sample.head_drop || 'Nil', // Head Drop
                    sample.broken_membrane || 'Nil', // Broken Membrane
                    sample.broken_heads || 'Nil', // Broken/Heads
                    sample.necrosis || 'Nil', // Necrosis
                    sample.yellow_gill || 'Nil', // Yellow Gill
                    sample.black_gill || 'Nil', // Brown Gill
                    sample.damage_shell || 'Nil' // Damage shell
                ]);
                
                // Style data rows
                row.alignment = { vertical: 'middle', horizontal: 'center' };
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
                    };
                });
            });
            
            // Add Checked By row at the bottom
            const checkedByRowNum = sheet.rowCount + 2;
            sheet.addRow([]);
            const checkedByRow = sheet.addRow(['Checked By: ___________________________']);
            sheet.mergeCells(`A${checkedByRowNum}:U${checkedByRowNum}`);
            checkedByRow.font = { bold: true, size: 11 };
            checkedByRow.alignment = { vertical: 'middle', horizontal: 'left' };
            
            continue;
        }
        
        // Special handling for frozen infeed_qc (Online QC) with structured headers
        if (packingType === 'frozen' && reportType === 'infeed_qc') {
            const sheet = excel.createSheet(sheetName);
            
            // Add title info at the top
            sheet.getRow(1).values = [`Lot ID: ${harvestDetails.lot_id}`];
            sheet.getRow(2).values = [`Pond: ${harvestDetails.pond_name}`];
            sheet.getRow(3).values = [`Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}`];
            sheet.getRow(4).values = ['']; // Empty row
            
            // Style title rows
            for (let i = 1; i <= 3; i++) {
                const row = sheet.getRow(i);
                row.font = { bold: true, size: 12 };
                sheet.mergeCells(`A${i}:W${i}`);
            }
            
            // Create structured headers (row 5 and 6)
            const headerRow1 = sheet.getRow(5);
            const headerRow2 = sheet.getRow(6);
            
            // Set header values based on screenshot
            headerRow1.values = ['TIME', 'POND ID', 'Grade', 'Quality', 'Weight Analysed (kg)', 'Count/KG', 'No of pieces', 'Uniformity', '', '', 'Colour', 'Material Temp.', 'Foreign matter', 'Defects (%) (Number of shrimps with defects/number of shrimps per sample)', '', '', '', '', '', 'By weight (wt. defect shrimps/weight sample)', '', '', ''];
            headerRow2.values = ['', '', '', '', '', '', '', 'Large', 'Small', 'Ratio', 'A1/A2/A1/A1MIX', '', '', 'Molts', 'Soft shell', 'Semi-soft', 'RED Head', 'Head Droop', 'Necrosis', 'Broken shrimp', 'Black gill', 'Yellow gill', 'Damage shell'];
            
            // Merge cells for grouped headers
            sheet.mergeCells('A5:A6'); // TIME
            sheet.mergeCells('B5:B6'); // POND ID
            sheet.mergeCells('C5:C6'); // Grade
            sheet.mergeCells('D5:D6'); // Quality
            sheet.mergeCells('E5:E6'); // Weight Analysed
            sheet.mergeCells('F5:F6'); // Count/KG
            sheet.mergeCells('G5:G6'); // No of pieces
            sheet.mergeCells('H5:J5'); // Uniformity
            sheet.mergeCells('K5:K6'); // Colour
            sheet.mergeCells('L5:L6'); // Material Temp
            sheet.mergeCells('M5:M6'); // Foreign matter
            sheet.mergeCells('N5:S5'); // Defects (%) - 6 columns
            sheet.mergeCells('T5:W5'); // By weight - 4 columns (Broken shrimp, Black gill, Yellow gill, Damage shell)
            
            // Style header rows with lighter blue (no yellow highlighting)
            [headerRow1, headerRow2].forEach(row => {
                row.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
                row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
                row.height = 30;
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FF000000' } },
                        left: { style: 'thin', color: { argb: 'FF000000' } },
                        bottom: { style: 'thin', color: { argb: 'FF000000' } },
                        right: { style: 'thin', color: { argb: 'FF000000' } }
                    };
                });
            });
            
            // Set column widths
            sheet.getColumn(1).width = 12;  // TIME
            sheet.getColumn(2).width = 10;  // POND ID
            sheet.getColumn(3).width = 10;  // Grade
            sheet.getColumn(4).width = 12;  // Quality
            sheet.getColumn(5).width = 15;  // Weight Analysed
            sheet.getColumn(6).width = 12;  // Count/KG
            sheet.getColumn(7).width = 12;  // No of pieces
            sheet.getColumn(8).width = 10;  // Large
            sheet.getColumn(9).width = 10;  // Small
            sheet.getColumn(10).width = 10; // Ratio
            sheet.getColumn(11).width = 15; // Colour
            sheet.getColumn(12).width = 12; // Material Temp
            sheet.getColumn(13).width = 18; // Foreign matter
            sheet.getColumn(14).width = 10; // Molts
            sheet.getColumn(15).width = 12; // Soft shell
            sheet.getColumn(16).width = 12; // Semi-soft
            sheet.getColumn(17).width = 12; // RED Head
            sheet.getColumn(18).width = 12; // Head Droop
            sheet.getColumn(19).width = 12; // Necrosis
            sheet.getColumn(20).width = 15; // Broken shrimp (By weight)
            sheet.getColumn(21).width = 12; // Black gill (By weight)
            sheet.getColumn(22).width = 12; // Yellow gill (By weight)
            sheet.getColumn(23).width = 12; // Damage shell (By weight)
            
            // Add data rows starting from row 7
            samples.forEach((sample, index) => {
                const row = sheet.addRow([
                    sample.time || 'Nil',
                    harvestDetails.pond_name || 'Nil',
                    sample.grade || 'Nil',
                    sample.quality || 'A',
                    sample.weight_analysed_kg ? parseFloat(sample.weight_analysed_kg).toFixed(3) : 'Nil',
                    sample.count_per_kg || 'Nil',
                    sample.no_of_pieces || 'Nil',
                    sample.large || 'Nil',
                    sample.small || 'Nil',
                    sample.ratio ? parseFloat(sample.ratio).toFixed(2) : 'Nil',
                    sample.colour ?? sample.major_colour ?? sample.normal_colour ?? 'Nil',
                    sample.material_temp || 'Nil',
                    sample.foreign_matter || 'Nil',
                    sample.molts || 'Nil',
                    sample.soft_shell || 'Nil',
                    sample.semi_soft || 'Nil',
                    sample.red_head || 'Nil',
                    sample.head_drop || 'Nil',
                    sample.necrosis || 'Nil',
                    sample.broken_heads || 'Nil',
                    sample.black_gill ?? 'Nil',
                    sample.yellow_gill || 'Nil',
                    sample.damage_shell || 'Nil'
                ]);
                
                // Style data rows
                row.alignment = { vertical: 'middle', horizontal: 'center' };
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
                    };
                });
            });
            
            // Add Checked By row at the bottom
            const checkedByRowNum = sheet.rowCount + 2;
            sheet.addRow([]);
            const checkedByRow = sheet.addRow(['Checked By: ___________________________']);
            sheet.mergeCells(`A${checkedByRowNum}:W${checkedByRowNum}`);
            checkedByRow.font = { bold: true, size: 11 };
            checkedByRow.alignment = { vertical: 'middle', horizontal: 'left' };
            
            continue;
        }
        
        // Special handling for frozen finished_product_qc with structured headers
        if (packingType === 'frozen' && reportType === 'finished_product_qc') {
            const sheet = excel.createSheet(sheetName);
            
            // Add title info at the top
            sheet.getRow(1).values = [`Lot ID: ${harvestDetails.lot_id}`];
            sheet.getRow(2).values = [`Pond: ${harvestDetails.pond_name}`];
            sheet.getRow(3).values = [`Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}`];
            sheet.getRow(4).values = ['']; // Empty row
            
            // Style title rows
            for (let i = 1; i <= 3; i++) {
                const row = sheet.getRow(i);
                row.font = { bold: true, size: 12 };
                sheet.mergeCells(`A${i}:Z${i}`);
            }
            
            // Create structured headers (row 5 and 6)
            const headerRow1 = sheet.getRow(5);
            const headerRow2 = sheet.getRow(6);
            
            // Set header values based on screenshot
            headerRow1.values = ['S.NO', 'Pond No', 'Grade', 'Quality', 'Frozen weight (KG)', 'De Frozen Weight', 'Product core temperature', 'Count', '', 'Uniformity', '', '', 'Colour', 'Foreign Matter (pieces/kg)', 'Defects (%) (Number of shrimps with defects/number of shrimps per kg)', '', '', '', '', '', '', '', '', '', '', ''];
            headerRow2.values = ['', '', '', '', '', '', '', 'Total', 'Per Kg', 'Big', 'Small', 'Ratio', 'A1/A2/A3/A1M', '', 'Molts', 'Soft shell', 'Semi-soft', 'Head Droop', 'Red head', 'Black gill', 'Yellow gill', 'Damage shell', 'Necrosis', 'Broken shrimp', 'Melanosis', 'Dehydration'];
            
            // Merge cells for grouped headers
            sheet.mergeCells('A5:A6'); // S.NO
            sheet.mergeCells('B5:B6'); // Pond No
            sheet.mergeCells('C5:C6'); // Grade
            sheet.mergeCells('D5:D6'); // Quality
            sheet.mergeCells('E5:E6'); // Frozen weight
            sheet.mergeCells('F5:F6'); // De Frozen Weight (single column)
            sheet.mergeCells('G5:G6'); // Product core temperature
            sheet.mergeCells('H5:I5'); // Count
            sheet.mergeCells('J5:L5'); // Uniformity
            sheet.mergeCells('M5:M6'); // Colour
            sheet.mergeCells('N5:N6'); // Foreign Matter
            sheet.mergeCells('O5:Z5'); // Defects (%) (includes MOLT)
            
            // Style header rows with lighter blue (no yellow highlighting)
            [headerRow1, headerRow2].forEach(row => {
                row.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
                row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
                row.height = 30;
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FF000000' } },
                        left: { style: 'thin', color: { argb: 'FF000000' } },
                        bottom: { style: 'thin', color: { argb: 'FF000000' } },
                        right: { style: 'thin', color: { argb: 'FF000000' } }
                    };
                });
            });
            
            // Set column widths
            sheet.getColumn(1).width = 8;   // S.NO
            sheet.getColumn(2).width = 10;  // Pond No
            sheet.getColumn(3).width = 10;  // Grade
            sheet.getColumn(4).width = 12;  // Quality
            sheet.getColumn(5).width = 15;  // Frozen weight
            sheet.getColumn(6).width = 15;  // De Frozen Weight
            sheet.getColumn(7).width = 18;  // Product core temperature
            sheet.getColumn(8).width = 10;  // Count Total
            sheet.getColumn(9).width = 10;  // Count Per Kg
            sheet.getColumn(10).width = 10; // Uniformity Big
            sheet.getColumn(11).width = 10; // Uniformity Small
            sheet.getColumn(12).width = 10; // Uniformity Ratio
            sheet.getColumn(13).width = 15; // Colour
            sheet.getColumn(14).width = 18; // Foreign Matter
            sheet.getColumn(15).width = 10; // MOLT
            sheet.getColumn(16).width = 12; // Soft shell
            sheet.getColumn(17).width = 12; // Semi-soft
            sheet.getColumn(18).width = 12; // Head Droop
            sheet.getColumn(19).width = 12; // Red head
            sheet.getColumn(20).width = 12; // Black gill
            sheet.getColumn(21).width = 12; // Yellow gill
            sheet.getColumn(22).width = 12; // Damage shell
            sheet.getColumn(23).width = 12; // Necrosis
            sheet.getColumn(24).width = 15; // Broken shrimp
            sheet.getColumn(25).width = 12; // Melanos
            sheet.getColumn(26).width = 12; // Dehydration
            
            // Add data rows starting from row 7
            samples.forEach((sample, index) => {
                const row = sheet.addRow([
                    index + 1,
                    harvestDetails.pond_name || 'Nil',
                    sample.grade || 'Nil',
                    sample.quality || 'A',
                    sample.frozen_weight_kg ? parseFloat(sample.frozen_weight_kg).toFixed(3) : 'Nil',
                    sample.de_frozen_weight_kg ? parseFloat(sample.de_frozen_weight_kg).toFixed(3) : 'Nil',
                    sample.product_core_temp || 'Nil',
                    sample.total || 'Nil',
                    sample.count_per_kg || 'Nil',
                    sample.large || 'Nil',
                    sample.small || 'Nil',
                    sample.ratio ? parseFloat(sample.ratio).toFixed(2) : 'Nil',
                    sample.colour ?? sample.major_colour ?? sample.normal_colour ?? 'Nil',
                    sample.foreign_matter || 'Nil',
                    sample.molts || 'Nil',
                    sample.soft_shell || 'Nil',
                    sample.semi_soft || 'Nil',
                    sample.head_drop || 'Nil',
                    sample.red_head || 'Nil',
                    sample.black_gill ?? 'Nil',
                    sample.yellow_gill || 'Nil',
                    sample.damage_shell || 'Nil',
                    sample.necrosis || 'Nil',
                    sample.broken_heads || 'Nil',
                    sample.melanosis || 'Nil',
                    sample.dehydration || 'Nil'
                ]);
                
                // Style data rows
                row.alignment = { vertical: 'middle', horizontal: 'center' };
                row.eachCell({ includeEmpty: true }, (cell) => {
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                        right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
                    };
                });
            });
            
            // Add Checked By row at the bottom
            const checkedByRowNum = sheet.rowCount + 2;
            sheet.addRow([]);
            const checkedByRow = sheet.addRow(['Checked By: ___________________________']);
            sheet.mergeCells(`A${checkedByRowNum}:Z${checkedByRowNum}`);
            checkedByRow.font = { bold: true, size: 11 };
            checkedByRow.alignment = { vertical: 'middle', horizontal: 'left' };
            
            continue;
        }
        
        // Default handling for other report types
        const availableColumns = {};
        const columnHeaders = {
            grade: 'Grade',
            weight_analysed_kg: 'Weight Analysed (kg)',
            count_per_kg: 'Count per kg',
            no_of_pieces: 'No of Pieces',
            large: 'Large',
            small: 'Small',
            ratio: 'Ratio',
            normal_colour: 'Normal Colour',
            abnormal_colour: 'Abnormal Colour',
            molts: 'Molts',
            soft_shell: 'Soft Shell',
            semi_soft: 'Semi Soft',
            red_head: 'Red Head',
            head_drop: 'Head Drop',
            necrosis: 'Necrosis',
            broken_membrane: 'Broken Membrane',
            broken_heads: 'Broken Heads',
            yellow_gill: 'Yellow Gill',
            damage_shell: 'Damage Shell',
            foreign_matter: 'Foreign Matter',
            frozen_weight_kg: 'Frozen Weight (kg)',
            de_frozen_weight_kg: 'De-frozen Weight (kg)',
            product_core_temp: 'Product Core Temp',
            dehydration: 'Dehydration',
            total: 'Total',
            filling_weight_kg: 'Filling Weight (kg)',
            thawed_net_wt_kg: 'Thawed Net Wt (kg)',
            remarks: 'Remarks',
            time: 'Inspection Time'  // Moved to last position
        };
        
        // Check which columns have at least one non-null value
        Object.keys(columnHeaders).forEach(key => {
            const hasValue = samples.some(sample => sample[key] !== null && sample[key] !== undefined && sample[key] !== '');
            if (hasValue) {
                availableColumns[key] = columnHeaders[key];
            }
        });
        
        // Create sheet
        const sheet = excel.createSheet(sheetName);
        
        // Add headers first (this sets up columns and adds header row)
        const headers = Object.keys(availableColumns).map(key => ({
            header: availableColumns[key],
            key: key,
            width: 15
        }));
        excel.addHeaders(headers);
        
        // Add title info at the top (insert rows to shift header down)
        const firstColKey = Object.keys(availableColumns)[0] || 'info';
        sheet.insertRow(1, { [firstColKey]: `Lot ID: ${harvestDetails.lot_id}` });
        sheet.insertRow(2, { [firstColKey]: `Pond: ${harvestDetails.pond_name}` });
        sheet.insertRow(3, { [firstColKey]: `Harvest Date: ${new Date(harvestDetails.harvest_date).toDateString()}` });
        sheet.insertRow(4, { [firstColKey]: `Report Type: ${sheetName}` });
        sheet.insertRow(5, {}); // Empty row
        
        // Apply blue header style to row 6 (after inserting title rows)
        const headerRow = sheet.getRow(6);
        headerRow.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8AB8E6' } };
        headerRow.height = 30;
        headerRow.eachCell({ includeEmpty: true }, (cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: 'FF000000' } },
                left: { style: 'thin', color: { argb: 'FF000000' } },
                bottom: { style: 'thin', color: { argb: 'FF000000' } },
                right: { style: 'thin', color: { argb: 'FF000000' } }
            };
        });
        
        // Add data rows
        samples.forEach(sample => {
            const row = {};
            Object.keys(availableColumns).forEach(key => {
                let value = sample[key];
                
                // Format specific fields
                if (key === 'time' && value) {
                    // Keep as string since already formatted as HH:MM:SS
                } else if (typeof value === 'number') {
                    value = parseFloat(value).toFixed(2);
                } else if (value === null || value === undefined || value === '') {
                    value = 'Nil';
                }
                
                row[key] = value;
            });
            
            const addedRow = sheet.addRow(row);
            
            // Style data rows
            addedRow.alignment = { vertical: 'middle', horizontal: 'center' };
            addedRow.eachCell({ includeEmpty: true }, (cell) => {
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                    left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                    bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
                    right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
                };
            });
        });
        
        // Style title rows
        for (let i = 1; i <= 4; i++) {
            const row = sheet.getRow(i);
            row.font = { bold: true, size: 12 };
        }
    }
    
    return excel;
}
