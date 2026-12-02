import { logger } from '../logger.js';
import { pool } from './db_context.js'



export const upsertAppVersionToDB = async (platform, version) => {
    try {
        const sql = `
            INSERT INTO bo.app_versions (
                platform, version
            ) 
            VALUES ($1, $2)
            ON CONFLICT (platform) 
            DO UPDATE SET 
                version = EXCLUDED.version,
                updated_at = CURRENT_TIMESTAMP
            RETURNING *;
        `;
        const result = await pool.query(sql, [platform, version]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAppVersionFromDB = async (platform) => {
    try {
        const sql = `
            SELECT 
                platform,
                version ,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.app_versions
            ${platform ? "WHERE platform = $1" : ""};
        `;
        const result = await pool.query(sql, platform ? [platform] : []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const createAppuploadedImagesToDB = async (pondId, farmId, imgUrl, imageSource) => {
    try {
        const sql = `
            INSERT INTO bo.app_uploaded_images (
                pond_id,
                farm_id,
                img_url,
                image_source
            ) 
            VALUES ($1, $2, $3, $4)
            RETURNING *;
        `;
        const result = await pool.query(sql, [pondId, farmId, imgUrl, imageSource]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAppuploadedImagesFromDB = async (pondId, farmId,imageSource,startDate,endDate) => {
    try {
        if (pondId) {
            const sql = `
            SELECT 
                au.pond_id as "pondId",
                p.pond_name as "pondName",
                au.farm_id as "farmId",
                p.farm_name as "farmName",
                au.img_url as "imgUrl",
                au.image_source as "imageSource",
                au.created_at AS "createdAt"
            FROM bo.app_uploaded_images as au
            INNER JOIN pond as p ON au.pond_id = p.pond_id
            WHERE au.pond_id = '${pondId}' and au.image_source = '${imageSource}' and au.created_at::date >= '${startDate}'::date and au.created_at::date <= '${endDate}'::date;
                `;
            const result = await pool.query(sql);
            return result.rows;
        }
        else if (farmId) {
            const sql = `
                    SELECT 
                        au.pond_id as "pondId",
                        p.pond_name as "pondName",
                        au.farm_id as "farmId",
                        p.farm_name as "farmName",
                        au.img_url as "imgUrl",
                        au.image_source as "imageSource",
                        au.created_at AS "createdAt"
                    FROM bo.app_uploaded_images as au
                    INNER JOIN ponds as p ON au.pond_id = p.pond_id
                    WHERE au.farm_id = '${farmId}' and au.image_source = '${imageSource}' and au.created_at::date>= '${startDate}' and au.created_at::date<= '${endDate}';
                `;
            const result = await pool.query(sql, []);
            return result.rows;
        }
        return [];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

