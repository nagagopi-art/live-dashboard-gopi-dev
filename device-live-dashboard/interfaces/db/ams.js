import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

export const upsertMotorTaskToDB = async (id, tenantId, name) => {
    try {
        let sql = ''
        if (id) {
            sql = `
            update bo.ams_motor_task set name='${name}',updated_at=current_timestamp where id=${id} and tenant_id='${tenantId}'
            RETURNING id;
            `;
        }
        else {
            sql = `
        insert into bo.ams_motor_task(tenant_id, name, created_at)
        VALUES('${tenantId}','${name}',current_timestamp)
        RETURNING id;
        `;
        }
        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getMotorTasksFromDB = async (tenantId) => {
    try {
        let sql = `
          select id,tenant_id AS "tenantId",name,created_at AS "createdAt",updated_at AS "updatedAt"  from bo.ams_motor_task where tenant_id='${tenantId}';
        `
        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}


export const upsertMotorHoursPlanToDB = async (id, tenantId, name, sequence, hours) => {
    try {
        let sql = ''
        if (id) {
            sql = `
            update bo.ams_motor_hours_plan set name='${name}',sequence=${sequence},hours=${hours},updated_at=current_timestamp where id=${id} and tenant_id='${tenantId}'
            RETURNING id;
            `;
        }
        else {
            sql = `
        insert into bo.ams_motor_hours_plan(tenant_id, name,sequence,hours, created_at)
        VALUES('${tenantId}','${name}',${sequence},${hours},current_timestamp)
        RETURNING id;
        `;
        }
        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}



export const getmotorHoursPlansFromDB = async (tenantId) => {
    try {
        let sql = `
          select id,tenant_id AS "tenantId",name,sequence,hours,created_at AS "createdAt",updated_at AS "updatedAt"  from bo.ams_motor_hours_plan where tenant_id='${tenantId}';
        `
        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}