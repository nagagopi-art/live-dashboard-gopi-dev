import neo4j from "neo4j-driver";
import Pool from "pg-pool";
import ExcelJS from "exceljs";
import path from "path";
import 'dotenv/config';

import { logger } from '../interfaces/logger.js';

const pool = new Pool({
    host: "34.93.69.40",
    port: 4321,
    database: "postgres",
    user: "postgresql",
    password: "IVwzPA+KwTkfbO99kTkH0w==",
    ssl: false,
    connectionTimeoutMillis: 10000,
});

const RECENTLY_CONNECTED_HOURS = parseInt(process.env.RECENTLY_CONNECTED_HOURS || '144');

const driver = neo4j.driver(
    "bolt://34.14.172.240:7687",
    neo4j.auth.basic(
        process.env.NEO_HOST_USER || "neo4j",
        process.env.NEO_HOST_PASSWORD || "123123123"
    ),
    { disableLosslessIntegers: true }
);

async function fetchOmarsaFeedersConnectedToNextvue() {
    const farmId = process.env.OMARSA_FARM_ID;
    if (!farmId) {
        throw new Error("OMARSA_FARM_ID env var is not set");
    }

    const session = driver.session();

    try {
        // Step 1: fetch all Feeder deviceIds under the Omarsa farm from Neo4j
        logger.info(`Fetching feeders for Omarsa farm ${farmId} from Neo4j...`);

        const neo4jResult = await session.run(`
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)
            RETURN f.deviceId AS deviceId, fl.name AS locationName, p.id AS pondId, p.name AS pondName, f.createdAt AS createdAt
            UNION ALL
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(:Zone)<-[:POND_CONTAINS]-(p:Pond)
            RETURN f.deviceId AS deviceId, fl.name AS locationName, p.id AS pondId, p.name AS pondName, f.createdAt AS createdAt
        `);

        const feeders = neo4jResult.records.map(r => ({
            deviceId: r.get('deviceId'),
            locationName: r.get('locationName'),
            pondId: r.get('pondId'),
            pondName: r.get('pondName'),
            createdAt: r.get('createdAt'),
        }));

        logger.info(`Found ${feeders.length} feeders in Neo4j for Omarsa farm`);

        if (feeders.length === 0) {
            logger.warn("No feeders found in Neo4j — check OMARSA_FARM_ID");
            return [];
        }

        const deviceIds = feeders.map(f => f.deviceId).filter(Boolean);

        // Step 2: cross-reference dc.deviceStatus in NextVue Postgres
        // "connected recently" = currently online OR connectedAt within the last N hours
        const pgResult = await pool.query(`
            SELECT
                ds.deviceid,
                ds.connectedat,
                ds.disconnectedat,
                ds.type
            FROM dc.devicestatus ds
            WHERE ds.deviceid = ANY($1::text[])
              AND ds.connectedat >= NOW() - INTERVAL '${RECENTLY_CONNECTED_HOURS} hours'
            ORDER BY ds.connectedat DESC
        `, [deviceIds]);

        const statusByDeviceId = Object.fromEntries(
            pgResult.rows.map(row => [row.deviceid, row])
        );

        const results = feeders
            .filter(f => {
                const status = statusByDeviceId[f.deviceId];
                if (!status) return false;
                if (!f.createdAt || !status.connectedat) return false;
                return new Date(status.connectedat) > new Date(f.createdAt);
            })
            .map(f => ({
                ...f,
                connectedAt: statusByDeviceId[f.deviceId].connectedat,
                disconnectedAt: statusByDeviceId[f.deviceId].disconnectedat,
                type: statusByDeviceId[f.deviceId].type,
            }));

        logger.info(`${results.length} of ${feeders.length} Omarsa feeders connected recently to NextVue`);

        console.table(results.map(r => ({
            deviceId: r.deviceId,
            pond: r.pondName,
            location: r.locationName,
            connectedAt: r.connectedAt?.toISOString?.() ?? r.connectedAt,
        })));

        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Omarsa Feeders');

        sheet.columns = [
            { header: 'Device ID',       key: 'deviceId',    width: 20 },
            { header: 'Pond',            key: 'pondName',     width: 25 },
            { header: 'Location',        key: 'locationName', width: 25 },
            { header: 'Installed At',    key: 'createdAt',    width: 28, style: { numFmt: 'yyyy-mm-dd hh:mm:ss' } },
            { header: 'Connected At',    key: 'connectedAt',  width: 28, style: { numFmt: 'yyyy-mm-dd hh:mm:ss' } },
        ];

        sheet.getRow(1).font = { bold: true };

        for (const r of results) {
            sheet.addRow({
                deviceId:     r.deviceId,
                pondName:     r.pondName,
                locationName: r.locationName,
                createdAt:    r.createdAt ? (r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt)) : null,
                connectedAt:  r.connectedAt instanceof Date ? r.connectedAt : new Date(r.connectedAt),
            });
        }

        const outPath = path.resolve('omarsa-feeders-nextvue.xlsx');
        await workbook.xlsx.writeFile(outPath);
        logger.info(`Excel written to ${outPath}`);

        return results;

    } catch (error) {
        logger.error(`Error fetching Omarsa feeders: ${error.message}`);
        console.error(error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
        process.exit(0);
    }
}

// fetchOmarsaFeedersConnectedToNextvue();
