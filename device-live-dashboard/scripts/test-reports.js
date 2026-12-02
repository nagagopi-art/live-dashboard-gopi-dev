import fetch from 'node-fetch';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const OUTPUT_DIR = path.join(__dirname, 'test-reports-output');

// Sample test data - Update these with actual farm IDs and dates from your system
const TEST_CONFIG = {
    farmId: 'KxT8bnqBCDXK4M2clWPWk', // Replace with actual farm ID
    timezone: 'Asia/Riyadh',
    startDate: '2026-02-12',
    endDate: '2026-02-18',
    date: '2026-02-18',
    sectorIds: ['jl27Qs0LANeuAZvNleZTC'] // Empty array means all sectors
};

// Create output directory if it doesn't exist
if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

// Helper function to download file
async function downloadReport(endpoint, body, filename, headers = {}) {
    try {
        console.log(`\n📊 Testing ${filename}...`);
        console.log(`   Endpoint: POST ${endpoint}`);
        console.log(`   Request Body:`, JSON.stringify(body, null, 2));

        const response = await fetch(`${BASE_URL}${endpoint}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'tz': TEST_CONFIG.timezone,
                ...headers
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error(`   ❌ Error: ${response.status} ${response.statusText}`);
            console.error(`   Response: ${errorText}`);
            return false;
        }

        const buffer = await response.arrayBuffer();
        const filePath = path.join(OUTPUT_DIR, filename);
        fs.writeFileSync(filePath, Buffer.from(buffer));

        const fileSizeKB = (buffer.byteLength / 1024).toFixed(2);
        console.log(`   ✅ Success! Downloaded ${fileSizeKB} KB`);
        console.log(`   📁 Saved to: ${filePath}`);
        return true;
    } catch (error) {
        console.error(`   ❌ Error downloading ${filename}:`, error.message);
        return false;
    }
}

// Test functions for each report
async function testMorningEveningDOReport() {
    return await downloadReport(
        '/api/reports/getMorningEveningDOReport',
        {
            farmId: TEST_CONFIG.farmId,
            startDate: TEST_CONFIG.startDate,
            endDate: TEST_CONFIG.endDate,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'DO-Morning-Evening-Report.xlsx'
    );
}

async function testWaterParameterReport() {
    return await downloadReport(
        '/api/reports/getWaterParameterReport',
        {
            farmId: TEST_CONFIG.farmId,
            date: TEST_CONFIG.date,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'Water-Parameter-Report.xlsx'
    );
}

async function testAeratorRunningStatusReport() {
    return await downloadReport(
        '/api/reports/getAeratorRunningStatusReport',
        {
            farmId: TEST_CONFIG.farmId,
            date: TEST_CONFIG.date,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'Aerator-Running-Status-Report.xlsx'
    );
}

async function testWaterCultureReport() {
    return await downloadReport(
        '/api/reports/getWaterCultureReport',
        {
            farmId: TEST_CONFIG.farmId,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'Water-Culture-Report.xlsx'
    );
}

async function testPondPreparationReport() {
    return await downloadReport(
        '/api/reports/getPondPreparationReport',
        {
            farmId: TEST_CONFIG.farmId,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'Pond-Preparation-Report.xlsx'
    );
}

async function testFeedDispenseReport() {
    return await downloadReport(
        '/api/reports/getFeedDispenseReport',
        {
            farmId: TEST_CONFIG.farmId,
            startDate: TEST_CONFIG.startDate,
            endDate: TEST_CONFIG.endDate,
            sectorIds: TEST_CONFIG.sectorIds
        },
        'Feed-Dispense-Report.xlsx'
    );
}

// Main test runner
async function runAllTests() {
    console.log('🚀 Starting Report API Tests');
    console.log('=' .repeat(60));
    console.log(`📍 Base URL: ${BASE_URL}`);
    console.log(`🌍 Timezone: ${TEST_CONFIG.timezone}`);
    console.log(`🏢 Farm ID: ${TEST_CONFIG.farmId}`);
    console.log(`📂 Output Directory: ${OUTPUT_DIR}`);
    console.log('=' .repeat(60));

    const results = {
        passed: 0,
        failed: 0,
        total: 0
    };

    const tests = [
        // { name: 'Morning/Evening DO Report', fn: testMorningEveningDOReport },
        // { name: 'Water Parameter Report', fn: testWaterParameterReport },
        // { name: 'Aerator Running Status Report', fn: testAeratorRunningStatusReport },
        // { name: 'Water Culture Report', fn: testWaterCultureReport },
        // { name: 'Pond Preparation Report', fn: testPondPreparationReport },
        { name: 'Feed Dispense Report', fn: testFeedDispenseReport }
    ];

    for (const test of tests) {
        results.total++;
        const success = await test.fn();
        if (success) {
            results.passed++;
        } else {
            results.failed++;
        }
        // Small delay between requests
        await new Promise(resolve => setTimeout(resolve, 500));
    }

    console.log('\n' + '=' .repeat(60));
    console.log('📈 Test Summary');
    console.log('=' .repeat(60));
    console.log(`✅ Passed: ${results.passed}/${results.total}`);
    console.log(`❌ Failed: ${results.failed}/${results.total}`);
    console.log(`📁 Reports saved to: ${OUTPUT_DIR}`);
    console.log('=' .repeat(60));

    if (results.failed === 0) {
        console.log('🎉 All tests passed!');
        // Start server to serve the file
        const PORT = 8080;
        const server = http.createServer((req, res) => {
            if (req.url === '/download/Feed-Dispense-Report.xlsx') {
                const filePath = path.join(OUTPUT_DIR, 'Feed-Dispense-Report.xlsx');
                if (fs.existsSync(filePath)) {
                    res.writeHead(200, {
                        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                        'Content-Disposition': 'attachment; filename="Feed-Dispense-Report.xlsx"'
                    });
                    const stream = fs.createReadStream(filePath);
                    stream.pipe(res);
                } else {
                    res.writeHead(404);
                    res.end('File not found');
                }
            } else {
                res.writeHead(404);
                res.end('Not found');
            }
        });
        server.listen(PORT, () => {
            console.log(`\n📥 Download URL: http://localhost:${PORT}/download/Feed-Dispense-Report.xlsx`);
            console.log('Press Ctrl+C to stop the server');
        });
    } else {
        console.log('⚠️  Some tests failed. Check the logs above for details.');
    }
}

// Run tests
runAllTests().catch(error => {
    console.error('Fatal error running tests:', error);
    process.exit(1);
});
