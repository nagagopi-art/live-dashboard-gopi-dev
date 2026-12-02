import { pool } from './db_context.js';

export const getStores = async (is_store, is_processing_plant) => {
    let sql = `SELECT id, store_name, created_date, modified_date, is_store, is_processing_plant FROM processing_plant.store WHERE 1=1`;
    const params = [];

    if (typeof is_store !== 'undefined') {
        sql += ' AND is_store = $' + (params.length + 1);
        params.push(is_store);
    }

    if (typeof is_processing_plant !== 'undefined') {
        sql += ' AND is_processing_plant = $' + (params.length + 1);
        params.push(is_processing_plant);
    }

    const result = await pool.query(sql, params);
    return result.rows;
};
