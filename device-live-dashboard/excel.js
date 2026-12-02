// xlsx.js
import ExcelJS from 'exceljs';

class ExcelHelper {

    constructor() {
        this.workbook = new ExcelJS.Workbook();
    }

    createSheet(sheetName) {
        this.worksheet = this.workbook.addWorksheet(sheetName);
        return this.worksheet;
    }

    addHeaders(headers) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');

        // Set up columns
        this.worksheet.columns = headers.map(header => ({
            header: header.header,
            key: header.key,
            width: header.width || 20,
        }));

        // Bold first row (header)
        const headerRow = this.worksheet.getRow(1);
        headerRow.font = { bold: true };
        headerRow.commit(); // Make sure the row is finalized

        // Freeze first row
        this.worksheet.views = [
            { state: 'frozen', ySplit: 1 }
        ];
    }

    addRows(dataArray) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');
        dataArray.forEach((data) => {
            const row = this.worksheet.addRow(data);
            // Center align all cells in the row
            row.eachCell({ includeEmpty: true }, (cell) => {
                cell.alignment = { vertical: 'middle', horizontal: 'center' };
            });
        });
        // Auto-fit column widths based on max cell length in each column
        const colCount = this.worksheet.columnCount;
        for (let i = 1; i <= colCount; i++) {
            let maxLength = 10;
            this.worksheet.eachRow((row) => {
                const cell = row.getCell(i);
                let val = cell.value;
                if (val && typeof val !== 'object') {
                    val = String(val);
                    if (val.length > maxLength) maxLength = val.length;
                }
            });
            this.worksheet.getColumn(i).width = maxLength + 2;
        }
    }

    // Merge cells
    mergeCells(rowStart, colStart, rowEnd, colEnd) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');
        const startCell = this.worksheet.getRow(rowStart).getCell(colStart)._address;
        const endCell = this.worksheet.getRow(rowEnd).getCell(colEnd)._address;
        this.worksheet.mergeCells(`${startCell}:${endCell}`);
    }

    // Set style for a specific cell (1-based row, 1-based col)
    setCellStyle(row, col, options = {}) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');
        const { even = true, style = {}, topHeader = false, subHeader = false } = options;
        const cell = this.worksheet.getRow(row).getCell(col);
        cell.font = style.font ||
            topHeader ? {
            bold: true, size: 11, color: { argb: 'FFFFFFFF' },
        } : subHeader ? {
            bold: true, size: 11, color: { argb: 'FF2F2F2F' },
        } :
            even ? {
                size: 10, color: { argb: 'FF222222' },
            } :
                {
                    size: 10, color: { argb: 'FF222222' },
                };
        cell.alignment = style.alignment || { vertical: 'middle', horizontal: 'center' };
        cell.fill = style.fill || { type: 'pattern', pattern: 'solid', fgColor: { argb: topHeader ? 'FF4F81BD' : subHeader ? 'FFD9EAF7' : even ? 'FFBDD7EE' : 'FFDDEBF7' } };
        cell.border = style.border || {
            top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
        };
        // Add more style props as needed
    }

    // Set height for a specific row (1-based row index)
    setRowHeight(row, height) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');
        this.worksheet.getRow(row).height = height;
    }

    // Function to delete a cell and shift cells below up
    deleteCell(cellAddress) {
        if (!this.worksheet) throw new Error('No worksheet found. Call createSheet() first.');

        // Parse the cell address (e.g., "G24" -> column G, row 24)
        const match = cellAddress.match(/^([A-Z]+)(\d+)$/);
        if (!match) {
            throw new Error('Invalid cell address format. Use format like "G24"');
        }

        const columnLetter = match[1];
        const startRow = parseInt(match[2]);

        // Convert column letter to column number (A=1, B=2, etc.)
        let columnNumber = 0;
        for (let i = 0; i < columnLetter.length; i++) {
            columnNumber = columnNumber * 26 + (columnLetter.charCodeAt(i) - 64);
        }

        // Find the last row with data in this column
        let lastRow = startRow;
        while (lastRow <= this.worksheet.rowCount) {
            const cell = this.worksheet.getCell(lastRow + 1, columnNumber);
            if (!cell.value && !cell.text) {
                break;
            }
            lastRow++;
        }

        // Shift cells up by moving each cell's content to the cell above
        for (let row = startRow; row < lastRow; row++) {
            const currentCell = this.worksheet.getCell(row, columnNumber);
            const nextCell = this.worksheet.getCell(row + 1, columnNumber);

            // Copy content from next cell to current cell
            currentCell.value = nextCell.value;
            // Note: formula property is read-only in ExcelJS, so we skip it
            currentCell.style = nextCell.style;
            currentCell.fill = nextCell.fill;
            currentCell.font = nextCell.font;
            currentCell.alignment = nextCell.alignment;
            currentCell.border = nextCell.border;
            currentCell.numFmt = nextCell.numFmt;
        }

        // Clear the last cell in the range
        const lastCell = this.worksheet.getCell(lastRow, columnNumber);
        lastCell.value = '';
        // Note: formula property is read-only in ExcelJS, so we skip it
        lastCell.style = {};
        lastCell.fill = {};
        lastCell.font = {};
        lastCell.alignment = {};
        lastCell.border = {};
        lastCell.numFmt = '';

        return true;
    }

    async sendFileToUser(res, filename = 'report.xlsx') {
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
        await this.workbook.xlsx.write(res);
        res.end();
    }
}

export default ExcelHelper;
