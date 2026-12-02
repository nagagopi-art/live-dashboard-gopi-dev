import { pool } from '../../db_context.js';
import { logger } from '../../../logger.js';

export const getNettingByCropIdFromDB = async (cropId) => {
    try {
        const query = `
            SELECT
                id,
                crop_id AS "cropId",
                date,
                abw,
                sample_weight AS "sampleWeight",
                count,
                doc,
                awg,
                biomass,
                survival_rate AS "survivalRate",
                survival_number AS "survivalNumber",
                tcf,
                fcr,
                weekly_biomass AS "weeklyBiomass",
                weekly_tcf AS "weeklyTcf",
                weekly_awg AS "weeklyAwg",
                weekly_fcr AS "weeklyFcr",
                netting_img_url AS "nettingImgUrl",
                img_urls AS "imgUrls",
                gps_location AS "gpsLocation",
                created_from AS "createdFrom",
                created_date_time AS "createdDateTime",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM crop.netting
            WHERE crop_id = $1
            ORDER BY created_date_time DESC NULLS LAST, created_at DESC NULLS LAST;
        `;

        const result = await pool.query(query, [cropId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createNettingInDB = async (data) => {
    try {
        const {
            id,
            cropId,
            date,
            abw,
            sampleWeight,
            count,
            doc,
            awg,
            biomass,
            survivalRate,
            survivalNumber,
            tcf,
            fcr,
            weeklyBiomass,
            weeklyTcf,
            weeklyAwg,
            weeklyFcr,
            nettingImgUrl,
            imgUrls,
            gpsLocation,
            createdFrom,
            createdDateTime
        } = data;

        const query = `
            INSERT INTO crop.netting (
                id,
                crop_id,
                date,
                abw,
                sample_weight,
                count,
                doc,
                awg,
                biomass,
                survival_rate,
                survival_number,
                tcf,
                fcr,
                weekly_biomass,
                weekly_tcf,
                weekly_awg,
                weekly_fcr,
                netting_img_url,
                img_urls,
                gps_location,
                created_from,
                created_date_time,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, NOW(), NOW()
            )
            RETURNING *;
        `;

        const values = [
            id,
            cropId,
            date,
            abw,
            sampleWeight,
            count,
            doc,
            awg,
            biomass,
            survivalRate,
            survivalNumber,
            tcf,
            fcr,
            weeklyBiomass,
            weeklyTcf,
            weeklyAwg,
            weeklyFcr,
            nettingImgUrl,
            imgUrls ? JSON.stringify(Array.isArray(imgUrls) ? imgUrls : [imgUrls]) : null,
            gpsLocation,
            createdFrom,
            createdDateTime
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateNettingInDB = async (id, updateFields) => {
    try {
        const fieldMapping = {
            date: 'date',
            abw: 'abw',
            sampleWeight: 'sample_weight',
            count: 'count',
            doc: 'doc',
            awg: 'awg',
            biomass: 'biomass',
            survivalRate: 'survival_rate',
            survivalNumber: 'survival_number',
            tcf: 'tcf',
            fcr: 'fcr',
            weeklyBiomass: 'weekly_biomass',
            weeklyTcf: 'weekly_tcf',
            weeklyAwg: 'weekly_awg',
            weeklyFcr: 'weekly_fcr',
            nettingImgUrl: 'netting_img_url',
            imgUrls: 'img_urls',
            gpsLocation: 'gps_location',
            createdFrom: 'created_from',
            createdDateTime: 'created_date_time'
        };

        const setClauses = [];
        const values = [id]; // $1 is always the ID
        let paramCount = 2;

        for (const [frontendField, dbField] of Object.entries(fieldMapping)) {
            if (updateFields.hasOwnProperty(frontendField)) {
                setClauses.push(`${dbField} = $${paramCount}`);
                const val = frontendField === 'imgUrls' && updateFields[frontendField] != null
                    ? JSON.stringify(Array.isArray(updateFields[frontendField]) ? updateFields[frontendField] : [updateFields[frontendField]])
                    : updateFields[frontendField];
                values.push(val);
                paramCount++;
            }
        }

        setClauses.push('updated_at = NOW()');

        if (setClauses.length === 1) {
            throw new Error('No valid fields provided for update');
        }

        const query = `
            UPDATE crop.netting
            SET ${setClauses.join(', ')}
            WHERE id = $1
            RETURNING *;
        `;

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteNettingFromDB = async (id) => {
    try {
        const query = `
            DELETE FROM crop.netting
            WHERE id = $1
            RETURNING *;
        `;

        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
