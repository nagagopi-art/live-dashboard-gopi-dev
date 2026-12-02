import { pool } from '../db_context.js';

const CYCLE_SELECT = `
    id, name, year, status,
    created_at AS "createdAt", updated_at AS "updatedAt"
`;

export async function createCycleInDB(name, year, status = 'active') {
    try {
        const query = `
            INSERT INTO hatchery.cycles (name, year, status)
            VALUES ($1, $2, $3)
            RETURNING ${CYCLE_SELECT};
        `;
        const result = await pool.query(query, [name, year, status]);
        return result.rows[0];
    } catch (error) {
        console.error('Error creating cycle:', error);
        throw error;
    }
}

export async function getAllCyclesFromDB(year, status) {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        if (year !== undefined) {
            conditions.push(`year = $${idx++}`);
            params.push(Number(year));
        }
        if (status !== undefined) {
            conditions.push(`status = $${idx++}`);
            params.push(status);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const query = `
            SELECT ${CYCLE_SELECT}
            FROM hatchery.cycles
            ${where}
            ORDER BY year DESC, name ASC;
        `;
        const result = await pool.query(query, params);
        return result.rows;
    } catch (error) {
        console.error('Error fetching cycles:', error);
        throw error;
    }
}

export async function getCycleByIdFromDB(id) {
    try {
        const query = `SELECT ${CYCLE_SELECT} FROM hatchery.cycles WHERE id = $1`;
        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        console.error('Error fetching cycle by id:', error);
        throw error;
    }
}

export async function updateCycleInDB(id, updateFields) {
    try {
        const fieldMapping = {
            name:   'name',
            year:   'year',
            status: 'status',
        };

        const setClauses = [];
        const values = [];
        let idx = 1;

        for (const key of Object.keys(updateFields)) {
            if (fieldMapping[key] !== undefined) {
                setClauses.push(`${fieldMapping[key]} = $${idx++}`);
                values.push(updateFields[key]);
            }
        }

        if (setClauses.length === 0) return null;

        values.push(id);
        const query = `
            UPDATE hatchery.cycles
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING ${CYCLE_SELECT};
        `;
        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        console.error('Error updating cycle:', error);
        throw error;
    }
}

export async function deleteCycleFromDB(id) {
    try {
        const query = `
            DELETE FROM hatchery.cycles WHERE id = $1
            RETURNING ${CYCLE_SELECT};
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        console.error('Error deleting cycle:', error);
        throw error;
    }
}
