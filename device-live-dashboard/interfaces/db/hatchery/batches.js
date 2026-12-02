import { pool } from '../db_context.js';
import { nanoid } from 'nanoid';
import { calculateCurrentStage } from '../../../utils/stageUtils.js';

export async function createHatcheryBatchInDB(name, quantity, epoch, genetics, epochDate, cycleId, cycleName) {
    try {
        const id = nanoid();

        if (cycleId && !cycleName) {
            const cycleResult = await pool.query(
                'SELECT name FROM hatchery.cycles WHERE id = $1', [cycleId]
            );
            cycleName = cycleResult.rows[0]?.name ?? null;
        } else if (cycleName && !cycleId) {
            const cycleResult = await pool.query(
                'SELECT id FROM hatchery.cycles WHERE name = $1', [cycleName]
            );
            cycleId = cycleResult.rows[0]?.id ?? null;
        }

        const query = `
            INSERT INTO hatchery.batches (
                id, name, quantity, epoch, genetics, epoch_date, available_quantity, harvested_quantity, is_active,
                cycle_id, cycle_name
            ) VALUES ($1, $2, $3, $4, $5, $6, $3, 0, true, $7, $8)
            RETURNING id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
                      available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity",
                      is_active AS "isActive", cycle_id AS "cycleId", cycle_name AS "cycleName",
                      created_at AS "createdAt", updated_at AS "updatedAt";
        `;
        const values = [id, name, quantity, epoch, genetics, epochDate, cycleId ?? null, cycleName];
        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        console.error('Error creating hatchery batch:', error);
        throw error;
    }
}
export async function createHatcheryBatchV2InDB(data) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const id = nanoid();

        let {
            name, quantity, epoch, epochDate, genetics, cycleId, cycleName,
            naquaBatchName, totalNaupliiBags, naupliiBagTemp, naupliiSalinity, naquaCount,
            naquaReceivingDate, driverName, vehicleNo, naquaReceivingTime, naquaRemarks,
            jazadcoDate, jazadcoCount, stockingTankNo, lrtTemp,
            naupliiBuckets, totalCount, averageCount,
            physicalObservation, microscopicObservation,
            signoffRemarks, preparedBy, approvedBy
        } = data;

        if (cycleId && !cycleName) {
            const cycleResult = await client.query(
                'SELECT name FROM hatchery.cycles WHERE id = $1', [cycleId]
            );
            cycleName = cycleResult.rows[0]?.name ?? null;
        } else if (cycleName && !cycleId) {
            const cycleResult = await client.query(
                'SELECT id FROM hatchery.cycles WHERE name = $1', [cycleName]
            );
            cycleId = cycleResult.rows[0]?.id ?? null;
        }

        const batchQuery = `
            INSERT INTO hatchery.batches (
                id, name, quantity, epoch, epoch_date, genetics,
                available_quantity, harvested_quantity, is_active,
                cycle_id, cycle_name,
                naqua_batch_name, total_nauplii_bags, nauplii_bag_temp, nauplii_salinity, naqua_count,
                naqua_receiving_date, driver_name, vehicle_no, naqua_receiving_time, naqua_remarks,
                jazadco_date, jazadco_count, stocking_tank_no, lrt_temp,
                total_count, average_count,
                physical_observation, microscopic_observation,
                signoff_remarks, prepared_by, approved_by
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $3, 0, true,
                $7, $8,
                $9, $10, $11, $12, $13,
                $14, $15, $16, $17, $18,
                $19, $20, $21, $22,
                $23, $24,
                $25, $26,
                $27, $28, $29
            )
            RETURNING id, name, quantity, epoch, epoch_date AS "epochDate", genetics,
                      available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity",
                      is_active AS "isActive", cycle_id AS "cycleId", cycle_name AS "cycleName",
                      naqua_batch_name AS "naquaBatchName", total_nauplii_bags AS "totalNaupliiBags",
                      nauplii_bag_temp AS "naupliiBagTemp", nauplii_salinity AS "naupliiSalinity",
                      naqua_count AS "naquaCount", naqua_receiving_date AS "naquaReceivingDate",
                      driver_name AS "driverName", vehicle_no AS "vehicleNo",
                      naqua_receiving_time AS "naquaReceivingTime", naqua_remarks AS "naquaRemarks",
                      jazadco_date AS "jazadcoDate",
                      jazadco_count AS "jazadcoCount", stocking_tank_no AS "stockingTankNo",
                      lrt_temp AS "lrtTemp",
                      total_count AS "totalCount", average_count AS "averageCount",
                      physical_observation AS "physicalObservation",
                      microscopic_observation AS "microscopicObservation",
                      signoff_remarks AS "signoffRemarks", prepared_by AS "preparedBy",
                      approved_by AS "approvedBy",
                      created_at AS "createdAt", updated_at AS "updatedAt";
        `;

        const batchValues = [
            id, name ?? null, quantity ?? null, epoch ?? null, epochDate ?? null, genetics ?? null,
            cycleId ?? null, cycleName ?? null,
            naquaBatchName ?? null, totalNaupliiBags ?? null, naupliiBagTemp ?? null,
            naupliiSalinity ?? null, naquaCount ?? null,
            naquaReceivingDate ?? null, driverName ?? null, vehicleNo ?? null,
            naquaReceivingTime ?? null, naquaRemarks ?? null,
            jazadcoDate ?? null, jazadcoCount ?? null,
            stockingTankNo ?? null, lrtTemp ?? null,
            totalCount ?? null, averageCount ?? null,
            physicalObservation ?? null, microscopicObservation ?? null,
            signoffRemarks ?? null, preparedBy ?? null, approvedBy ?? null
        ];

        const batchResult = await client.query(batchQuery, batchValues);
        const batch = batchResult.rows[0];
        const buckets = Array.isArray(naupliiBuckets) ? naupliiBuckets : [];
        for (let b = 0; b < buckets.length; b++) {
            const bucket = buckets[b] || {};
            const bucketCount = bucket.bucketCount ?? null;
            const persons = Array.isArray(bucket.persons) ? bucket.persons : [];
            for (let c = 0; c < persons.length; c++) {
                const samples = persons[c]?.samples ?? null;
                const sampleAvg = persons[c]?.sampleAvg ?? null;
                await client.query(`
                    INSERT INTO hatchery.batch_nauplii_buckets (
                        batch_id, bucket_index, counter_index, samples, sample_avg, bucket_count
                    ) VALUES ($1, $2, $3, $4, $5, $6)
                `, [
                    id,
                    b + 1,
                    c + 1,
                    samples != null ? JSON.stringify(samples) : null,
                    sampleAvg,
                    bucketCount,
                ]);
            }
        }

        await client.query('COMMIT');

        batch.naupliiBuckets = await getBatchNaupliiBucketsFromDB(id, client);
        return batch;
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error creating hatchery batch (v2):', error);
        throw error;
    } finally {
        client.release();
    }
}

export async function getBatchNaupliiBucketsFromDB(batchId, executor = pool) {
    const { rows } = await executor.query(`
        SELECT id, bucket_index AS "bucketIndex", counter_index AS "counterIndex",
               samples, sample_avg AS "sampleAvg", bucket_count AS "bucketCount"
        FROM hatchery.batch_nauplii_buckets
        WHERE batch_id = $1
        ORDER BY bucket_index, counter_index
    `, [batchId]);

    const byBucket = new Map();
    for (const r of rows) {
        if (!byBucket.has(r.bucketIndex)) {
            byBucket.set(r.bucketIndex, {
                bucketIndex: r.bucketIndex,
                bucketCount: r.bucketCount,
                persons: [],
            });
        }
        byBucket.get(r.bucketIndex).persons.push({
            counterIndex: r.counterIndex,
            samples: r.samples,
            sampleAvg: r.sampleAvg,
        });
    }
    return Array.from(byBucket.values());
}
export async function getBatchBucketSummariesFromDB(batchId, executor = pool) {
    // isBucketUsed is true when a tank transfer for this batch has consumed that
    // bucket_index (recorded on hatchery.tank_transfers.bucket_index). When used,
    // tankId/tankName come from that transfer (latest one, if several); otherwise null.
    const { rows } = await executor.query(`
        SELECT
            b.bucket_index AS "bucketIndex",
            MAX(b.bucket_count) AS "bucketCount",
            (tt.tank_id IS NOT NULL) AS "isBucketUsed",
            tt.tank_id   AS "tankId",
            tt.tank_name AS "tankName"
        FROM hatchery.batch_nauplii_buckets b
        LEFT JOIN LATERAL (
            SELECT tank_id, tank_name
            FROM hatchery.tank_transfers t
            WHERE t.batch_id = b.batch_id
              AND t.bucket_index = b.bucket_index
            ORDER BY t.created_at DESC
            LIMIT 1
        ) tt ON TRUE
        WHERE b.batch_id = $1
        GROUP BY b.batch_id, b.bucket_index, tt.tank_id, tt.tank_name
        ORDER BY b.bucket_index
    `, [batchId]);
    return rows;
}

export async function getHatcheryBatchV2ByIdFromDB(id) {
    try {
        const query = `SELECT
            id, name, quantity, epoch, epoch_date AS "epochDate", genetics,
            available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity",
            is_active AS "isActive", survived_quantity AS "survivedQuantity",
            cycle_id AS "cycleId", cycle_name AS "cycleName",
            naqua_batch_name AS "naquaBatchName", total_nauplii_bags AS "totalNaupliiBags",
            nauplii_bag_temp AS "naupliiBagTemp", nauplii_salinity AS "naupliiSalinity",
            naqua_count AS "naquaCount", naqua_receiving_date AS "naquaReceivingDate",
            driver_name AS "driverName", vehicle_no AS "vehicleNo",
            naqua_receiving_time AS "naquaReceivingTime", naqua_remarks AS "naquaRemarks",
            jazadco_date AS "jazadcoDate", jazadco_count AS "jazadcoCount",
            stocking_tank_no AS "stockingTankNo", lrt_temp AS "lrtTemp",
            total_count AS "totalCount", average_count AS "averageCount",
            physical_observation AS "physicalObservation",
            microscopic_observation AS "microscopicObservation",
            signoff_remarks AS "signoffRemarks", prepared_by AS "preparedBy",
            approved_by AS "approvedBy",
            created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.batches WHERE id = $1`;
        const result = await pool.query(query, [id]);
        const batch = result.rows[0];
        if (!batch) return null;

        batch.naupliiBuckets = await getBatchNaupliiBucketsFromDB(id);
        return batch;
    } catch (error) {
        console.error('Error fetching hatchery batch (v2) by ID:', error);
        throw error;
    }
}

// V2: partial update. Only the fields present in `data` are updated (dynamic SET).
// If `naupliiBuckets` is present, the batch's bucket rows are fully replaced with
// the sent set. Runs in a transaction. Stores values as-is (no calculation).
export async function updateHatcheryBatchV2InDB(id, data) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // camelCase (body) -> snake_case (column) for the updatable scalar fields.
        const fieldMap = {
            name: 'name',
            quantity: 'quantity',
            epoch: 'epoch',
            epochDate: 'epoch_date',
            genetics: 'genetics',
            availableQuantity: 'available_quantity',
            harvestedQuantity: 'harvested_quantity',
            isActive: 'is_active',
            cycleId: 'cycle_id',
            cycleName: 'cycle_name',
            naquaBatchName: 'naqua_batch_name',
            totalNaupliiBags: 'total_nauplii_bags',
            naupliiBagTemp: 'nauplii_bag_temp',
            naupliiSalinity: 'nauplii_salinity',
            naquaCount: 'naqua_count',
            naquaReceivingDate: 'naqua_receiving_date',
            driverName: 'driver_name',
            vehicleNo: 'vehicle_no',
            naquaReceivingTime: 'naqua_receiving_time',
            naquaRemarks: 'naqua_remarks',
            jazadcoDate: 'jazadco_date',
            jazadcoCount: 'jazadco_count',
            stockingTankNo: 'stocking_tank_no',
            lrtTemp: 'lrt_temp',
            totalCount: 'total_count',
            averageCount: 'average_count',
            physicalObservation: 'physical_observation',
            microscopicObservation: 'microscopic_observation',
            signoffRemarks: 'signoff_remarks',
            preparedBy: 'prepared_by',
            approvedBy: 'approved_by',
        };

        // If cycleId is being updated without cycleName, resolve it (same as V1).
        if (data.cycleId !== undefined && data.cycleName === undefined) {
            const cycleResult = await client.query(
                'SELECT name FROM hatchery.cycles WHERE id = $1', [data.cycleId]
            );
            data.cycleName = cycleResult.rows[0]?.name ?? null;
        }

        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }

        // Confirm the batch exists (and update scalars if any were provided).
        let batch;
        if (setClauses.length > 0) {
            values.push(id);
            const result = await client.query(`
                UPDATE hatchery.batches
                SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
                WHERE id = $${idx}
                RETURNING id
            `, values);
            batch = result.rows[0];
        } else {
            const result = await client.query(
                'SELECT id FROM hatchery.batches WHERE id = $1', [id]
            );
            batch = result.rows[0];
        }

        if (!batch) {
            await client.query('ROLLBACK');
            return null;
        }

        // Replace the bucket set only when naupliiBuckets is sent.
        if (data.naupliiBuckets !== undefined) {
            await client.query(
                'DELETE FROM hatchery.batch_nauplii_buckets WHERE batch_id = $1', [id]
            );
            const buckets = Array.isArray(data.naupliiBuckets) ? data.naupliiBuckets : [];
            for (let b = 0; b < buckets.length; b++) {
                const bucket = buckets[b] || {};
                const bucketCount = bucket.bucketCount ?? null;
                const persons = Array.isArray(bucket.persons) ? bucket.persons : [];
                for (let c = 0; c < persons.length; c++) {
                    const samples = persons[c]?.samples ?? null;
                    const sampleAvg = persons[c]?.sampleAvg ?? null;
                    await client.query(`
                        INSERT INTO hatchery.batch_nauplii_buckets (
                            batch_id, bucket_index, counter_index, samples, sample_avg, bucket_count
                        ) VALUES ($1, $2, $3, $4, $5, $6)
                    `, [
                        id,
                        b + 1,
                        c + 1,
                        samples != null ? JSON.stringify(samples) : null,
                        sampleAvg,
                        bucketCount,
                    ]);
                }
            }
        }

        await client.query('COMMIT');

        // Return the full, updated batch with nested buckets.
        return await getHatcheryBatchV2ByIdFromDB(id);
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error updating hatchery batch (v2):', error);
        throw error;
    } finally {
        client.release();
    }
}

export async function getAllHatcheryBatchesFromDB(isActive) {
    try {
        let query = `SELECT
            id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
            available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity", is_active AS "isActive",
            survived_quantity AS "survivedQuantity",
            cycle_id AS "cycleId", cycle_name AS "cycleName",
            created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.batches`;
        const queryParams = [];

        if (isActive !== undefined) {
            const isActiveBoolean = isActive === 'true' || isActive === true;
            query += ' WHERE is_active = $1';
            queryParams.push(isActiveBoolean);
        }

        query += ' ORDER BY created_at DESC';

        const result = await pool.query(query, queryParams);
        return result.rows;
    } catch (error) {
        console.error('Error fetching hatchery batches:', error);
        throw error;
    }
}

export async function getHatcheryBatchByIdFromDB(id) {
    try {
        const query = `SELECT
            id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
            available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity", is_active AS "isActive",
            survived_quantity AS "survivedQuantity",
            cycle_id AS "cycleId", cycle_name AS "cycleName",
            created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.batches WHERE id = $1`;
        const result = await pool.query(query, [id]);

        return result.rows[0];
    } catch (error) {
        console.error('Error fetching hatchery batch by ID:', error);
        throw error;
    }
}

export async function updateHatcheryBatchInDB(id, updateFields) {
    try {
        const fieldMapping = {
            'name': 'name',
            'quantity': 'quantity',
            'epoch': 'epoch',
            'genetics': 'genetics',
            'epochDate': 'epoch_date',
            'availableQuantity': 'available_quantity',
            'harvestedQuantity': 'harvested_quantity',
            'isActive': 'is_active',
            'cycleId': 'cycle_id',
            'cycleName': 'cycle_name',
        };

        const allowedFields = Object.keys(fieldMapping);
        const setClauses = [];
        const values = [];
        let idx = 1;

        // If cycleId is being updated, resolve cycleName automatically
        if (updateFields.cycleId !== undefined && updateFields.cycleName === undefined) {
            const cycleResult = await pool.query(
                'SELECT name FROM hatchery.cycles WHERE id = $1', [updateFields.cycleId]
            );
            updateFields.cycleName = cycleResult.rows[0]?.name ?? null;
        }

        for (const key of Object.keys(updateFields)) {
            if (allowedFields.includes(key)) {
                const dbColumnName = fieldMapping[key];
                setClauses.push(`${dbColumnName} = $${idx}`);
                values.push(updateFields[key]);
                idx++;
            }
        }

        if (setClauses.length === 0) return null;

        values.push(id);
        const query = `
            UPDATE hatchery.batches SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${idx}
            RETURNING id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
            available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity", is_active AS "isActive",
            cycle_id AS "cycleId", cycle_name AS "cycleName",
            created_at AS "createdAt", updated_at AS "updatedAt";
        `;
        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        console.log('Error updating hatchery batch:', error);
        throw error;
    }
}

export async function getAllHatcheryBatchesWithTanksFromDB(isActive) {
    try {
        // 1. Fetch batches
        let batchQuery = `SELECT
            id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
            available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity", is_active AS "isActive",
            survived_quantity AS "survivedQuantity",
            cycle_id AS "cycleId", cycle_name AS "cycleName",
            created_at AS "createdAt", updated_at AS "updatedAt"
        FROM hatchery.batches`;
        const batchParams = [];

        if (isActive !== undefined) {
            const isActiveBoolean = isActive === 'true' || isActive === true;
            batchQuery += ' WHERE is_active = $1';
            batchParams.push(isActiveBoolean);
        }
        batchQuery += ' ORDER BY created_at DESC';

        const batchResult = await pool.query(batchQuery, batchParams);
        const batches = batchResult.rows;

        if (batches.length === 0) return [];

        const batchIds = batches.map(b => b.id);

        // 2. Fetch all LRT tank transfers for these batches
        const lrtQuery = `
            SELECT
                tt.id, tt.tank_id, tt.tank_type, tt.tank_name,
                tt.batch_id, tt.batch_name, tt.cycle_id, tt.cycle_name,
                tt.quantity, tt.available_quantity,
                tt.stocking_pl_age,
                TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS stocking_date,
                tt.survival_rate, tt.stocking_stage, tt.is_active,
                tt.created_at, tt.updated_at
            FROM hatchery.tank_transfers tt
            WHERE tt.tank_type = 'LRT' AND tt.batch_id = ANY($1)
            ORDER BY tt.created_at DESC
        `;
        const lrtResult = await pool.query(lrtQuery, [batchIds]);
        const lrtRows = lrtResult.rows;

        const lrtIds = lrtRows.map(r => r.id);

        // 3. Fetch all NRT tank transfers sourced from these LRTs
        let nrtRows = [];
        if (lrtIds.length > 0) {
            const nrtQuery = `
                SELECT
                    tt.id, tt.tank_id, tt.tank_type, tt.tank_name,
                    tt.batch_id, tt.batch_name, tt.cycle_id, tt.cycle_name,
                    tt.quantity, tt.available_quantity,
                    tt.stocking_pl_age,
                    TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS stocking_date,
                    tt.survival_rate, tt.stocking_stage, tt.is_active,
                    tt.created_at, tt.updated_at,
                    tts.source_transfer_id, tts.quantity AS source_quantity
                FROM hatchery.tank_transfer_sources tts
                JOIN hatchery.tank_transfers tt ON tt.id = tts.tank_transfer_id
                WHERE tt.tank_type = 'NRT' AND tts.source_transfer_id = ANY($1)
                ORDER BY tt.created_at DESC
            `;
            const nrtResult = await pool.query(nrtQuery, [lrtIds]);
            nrtRows = nrtResult.rows;
        }

        // 4. Fetch pond transfers for all NRT tanks
        const nrtIds = nrtRows.map(r => r.id);
        let pondsByNrt = {};
        if (nrtIds.length > 0) {
            const pondQuery = `
                SELECT
                    ptt.id,
                    ptt.source_transfer_id      AS "nrtTransferId",
                    ptt.source_tank_id          AS "pondId",
                    ptt.quantity,
                    pt.id                       AS "pondTransferId",
                    pt.pond_name                AS "pondName",
                    TO_CHAR(pt.transfer_date, 'YYYY-MM-DD') AS "transferDate"
                FROM hatchery.pond_transfer_tanks ptt
                JOIN hatchery.pond_transfers pt ON pt.id = ptt.pond_transfer_id
                WHERE ptt.source_transfer_id = ANY($1)
                ORDER BY pt.transfer_date, pt.pond_name
            `;
            const pondResult = await pool.query(pondQuery, [nrtIds]);
            for (const row of pondResult.rows) {
                if (!pondsByNrt[row.nrtTransferId]) pondsByNrt[row.nrtTransferId] = [];
                pondsByNrt[row.nrtTransferId].push({
                    id:             row.id,
                    pondTransferId: row.pondTransferId,
                    pondId:         row.pondId,
                    pondName:       row.pondName,
                    quantity:       parseFloat(row.quantity),
                    transferDate:   row.transferDate,
                });
            }
        }

        // 5. Build NRT map keyed by source LRT transfer id, attach pond children
        const nrtByLrt = {};
        for (const nrt of nrtRows) {
            const lrtId = nrt.source_transfer_id;
            if (!nrtByLrt[lrtId]) nrtByLrt[lrtId] = [];
            const formatted = formatTankTransfer(nrt);
            formatted.ponds = pondsByNrt[nrt.id] || [];
            nrtByLrt[lrtId].push(formatted);
        }

        // 6. Build LRT map keyed by batch id, attach NRT children
        const lrtByBatch = {};
        for (const lrt of lrtRows) {
            if (!lrtByBatch[lrt.batch_id]) lrtByBatch[lrt.batch_id] = [];
            const formatted = formatTankTransfer(lrt);
            formatted.nrtTanks = nrtByLrt[lrt.id] || [];
            lrtByBatch[lrt.batch_id].push(formatted);
        }

        // 7. A batch can be edited only while none of its buckets has been used by a
        // tank transfer. Collect the batchIds that already have >= 1 used bucket.
        const usedRes = await pool.query(
            `SELECT DISTINCT batch_id
             FROM hatchery.tank_transfers
             WHERE bucket_index IS NOT NULL AND batch_id = ANY($1)`,
            [batchIds]
        );
        const batchesWithUsedBucket = new Set(usedRes.rows.map(r => r.batch_id));

        // 8. Attach LRT children + the canEditBatch flag to each batch.
        return batches.map(batch => ({
            ...batch,
            canEditBatch: !batchesWithUsedBucket.has(batch.id),
            lrtTanks: lrtByBatch[batch.id] || []
        }));
    } catch (error) {
        console.error('Error fetching hatchery batches with tanks:', error);
        throw error;
    }
}

function formatTankTransfer(row) {
    const stockingDate = new Date(row.stocking_date);
    const currentDate = new Date();
    stockingDate.setHours(0, 0, 0, 0);
    currentDate.setHours(0, 0, 0, 0);
    const daysElapsed = Math.floor((currentDate - stockingDate) / (1000 * 60 * 60 * 24));

    return {
        id: row.id,
        tankId: row.tank_id,
        tankType: row.tank_type,
        tankName: row.tank_name,
        batchId: row.batch_id,
        batchName: row.batch_name,
        cycleId: row.cycle_id,
        cycleName: row.cycle_name,
        quantity: row.quantity,
        availableQuantity: row.available_quantity,
        harvestedQuantity: row.quantity - row.available_quantity,
        stockingDate: row.stocking_date,
        survivalRate: row.survival_rate || 0,
        stockingStage: row.stocking_stage,
        plStage: calculateCurrentStage(row.stocking_stage || 'N3', daysElapsed),
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

export async function deleteHatcheryBatchFromDB(id) {
    try {
        const query = `
            DELETE FROM hatchery.batches WHERE id = $1
            RETURNING id, name, quantity, epoch, genetics, epoch_date AS "epochDate",
                      available_quantity AS "availableQuantity", harvested_quantity AS "harvestedQuantity",
                      is_active AS "isActive", cycle_id AS "cycleId", cycle_name AS "cycleName",
                      created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        console.log('Error deleting hatchery batch:', error);
        throw error;
    }
}
