import { pool } from './interfaces/db_context.js';

async function listProbioticTables() {
    try {
        const query = `
            SELECT table_name 
            FROM information_schema.tables 
            WHERE table_schema = 'hatchery' 
            AND table_name LIKE '%probio%';
        `;
        const res = await pool.query(query);
        console.log(res.rows);
    } catch (e) {
        console.error(e);
    } finally {
        pool.end();
    }
}

listProbioticTables();
