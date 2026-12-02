import { pool } from './db_context.js';
import { logger } from '../logger.js';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';

// Function to create a new water parameter in the database
export const createWaterParameterInDB = async (
    alkalinity, salinity, nitrate, potassium, magnesium, ammonia, calcium, sodium, hardness, _do, ph,
    farmId, pondId, pondName, imgUrls, epoch, epochDate
) => {
    try {
        const query = `
             INSERT INTO iot.water_parameters (
                alkalinity, salinity, nitrate, potassium, magnesium, ammonia, calcium, sodium, hardness, "do", ph,
                farm_id, pond_id, pond_name, img_urls, epoch, epoch_date
            ) VALUES (
                ${alkalinity}, ${salinity}, ${nitrate}, ${potassium}, ${magnesium}, ${ammonia}, ${calcium}, ${sodium}, ${hardness}, ${_do}, ${ph},
                '${farmId}', '${pondId}', '${pondName}', '${imgUrls}', ${epoch}, '${epochDate}'
            )
            RETURNING *;
        `;
        const result = await pool.query(query, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


// Function to get all water parameters from the database
export const getAllWaterParametersFromDB = async (tz,farmId,pondId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        let predicate='';
        if(farmId){
            predicate=`farm_id='${farmId}' and `
        }
        if(pondId){
            predicate=` pond_id='${pondId}' and `
        }
       
        const query = `
            SELECT 
                id, 
                alkalinity, 
                salinity, 
                nitrate, 
                potassium, 
                magnesium, 
                ammonia, 
                calcium, 
                sodium, 
                hardness, 
                "do", 
                ph, 
                farm_id AS "farmId", 
                pond_id AS "pondId", 
                pond_name AS "pondName", 
                img_urls AS "imgUrls", 
                epoch, 
                epoch_date AS "epochDate", 
                created_at AS "createdAt"
            FROM iot.water_parameters
            where ${predicate}  date(epoch_date) >=timestamptz('${startDate}' ${tz}) and date(epoch_date) <= timestamptz('${endDate}' ${tz})
        `;
        const result = await pool.query(query);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};