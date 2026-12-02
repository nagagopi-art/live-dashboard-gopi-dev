import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

// The per-product-type master lists of root causes and applied resolutions
// (support.root_causes / support.resolutions).
//
// Both lists are managed as a whole rather than per entry: the management screen
// shows the two columns for one product type, and Save sends back what they
// should now contain. upsertRootCausesAndResolutionsInDB reconciles that.
//
// Ticket selection is list-only — resolveMasterEntry() enforces that a chosen id
// exists and belongs to the ticket's own product type.

// support_tickets.device_type stores the product type NAME, not its id, so
// callers can address a list either way.
const resolveProductTypeId = async (client, { productTypeId, productType }) => {
    if (productTypeId) {
        const check = await client.query(
            `SELECT id FROM support.product_types WHERE id = $1`,
            [productTypeId]
        );
        if (check.rows.length === 0) {
            throw new Error(`Product type with ID ${productTypeId} not found`);
        }
        return check.rows[0].id;
    }

    const byName = await client.query(
        `SELECT id FROM support.product_types WHERE product_type = $1`,
        [productType]
    );
    if (byName.rows.length === 0) {
        throw new Error(`Product type '${productType}' not found`);
    }
    return byName.rows[0].id;
};

// Both lists for one product type — what the management screen renders.
export const getRootCausesAndResolutionsFromDB = async ({ productTypeId, productType }) => {
    const client = await pool.connect();
    try {
        const resolvedId = await resolveProductTypeId(client, { productTypeId, productType });

        const [rootCauses, resolutions] = await Promise.all([
            client.query(
                `SELECT id, name FROM support.root_causes
                 WHERE product_type_id = $1 ORDER BY id`,
                [resolvedId]
            ),
            client.query(
                `SELECT id, name FROM support.resolutions
                 WHERE product_type_id = $1 ORDER BY id`,
                [resolvedId]
            ),
        ]);

        return {
            product_type_id: resolvedId,
            root_causes: rootCauses.rows,
            resolutions: resolutions.rows,
        };
    } catch (error) {
        logger.error(`Error in getRootCausesAndResolutionsFromDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// Reconciles both catalogs for a product type against the lists the client
// sends. Each list is the complete desired state, not a delta:
//
//   entry with an id     -> UPDATE (a rename)
//   entry without an id  -> INSERT (a new row)
//   id absent from list  -> DELETE (removed in the UI)
//
// So sending all 7 back unchanged is a no-op, and sending 5 of the 7 deletes the
// other 2. The lists are independent: an untouched root_causes list leaves those
// rows alone while resolutions are reconciled, and vice versa.
//
// Deleting a row that tickets referenced does not delete those tickets, but it
// does clear the selection off them — both the *_id and the text snapshot are
// nulled, so a removed entry leaves no trace on the ticket. What the ticket used
// to say remains recoverable from its timeline
// (ROOT_CAUSE_RESOLUTION_UPDATED rows), which is append-only.
//
// One transaction, so a bad entry anywhere leaves both catalogs untouched.
export const upsertRootCausesAndResolutionsInDB = async (
    { productTypeId, productType },
    { rootCauses = [], resolutions = [] }
) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const resolvedId = await resolveProductTypeId(client, { productTypeId, productType });

        const rootCauseRows = await reconcile(client, 'support.root_causes', resolvedId, rootCauses);
        const resolutionRows = await reconcile(client, 'support.resolutions', resolvedId, resolutions);

        await client.query('COMMIT');

        return {
            product_type_id: resolvedId,
            root_causes: rootCauseRows,
            resolutions: resolutionRows,
        };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error in upsertRootCausesAndResolutionsInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// Which ticket columns each master table feeds, so a deleted entry can be
// cleared off the tickets that referenced it.
const TICKET_COLUMNS = {
    'support.root_causes': { idColumn: 'root_cause_id', textColumn: 'root_cause' },
    'support.resolutions': { idColumn: 'resolution_id', textColumn: 'resolution_applied' },
};

// Accepts either { id?, name } objects or bare strings, so a newly typed entry
// can be sent as plain text.
const reconcile = async (client, table, productTypeId, entries) => {
    const rows = [];
    const keepIds = [];

    for (const entry of entries) {
        const name = typeof entry === 'string'
            ? entry.trim()
            : String(entry?.name ?? '').trim();

        if (!name) {
            throw new Error('Every entry requires a name');
        }

        if (entry?.id) {
            // Scoped to product_type_id as well as id, so an entry belonging to
            // another product type cannot be renamed through this call.
            const { rows: updated } = await client.query(
                `UPDATE ${table} SET name = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND product_type_id = $3
                 RETURNING id, name`,
                [name, entry.id, productTypeId]
            );
            if (updated[0]) {
                rows.push(updated[0]);
                keepIds.push(updated[0].id);
            }
        } else {
            const { rows: inserted } = await client.query(
                `INSERT INTO ${table} (product_type_id, name)
                 VALUES ($1, $2)
                 RETURNING id, name`,
                [productTypeId, name]
            );
            rows.push(inserted[0]);
            keepIds.push(inserted[0].id);
        }
    }

    // Anything not sent back was removed in the UI.
    //
    // Clear it off any ticket that referenced it FIRST: the FK is ON DELETE SET
    // NULL, so deleting the master row nulls the ticket's *_id and there would
    // be nothing left to match on. Both the id and the text snapshot go, so a
    // removed entry leaves no trace on the ticket.
    const { idColumn, textColumn } = TICKET_COLUMNS[table];
    await client.query(
        `UPDATE support.support_tickets
         SET ${idColumn} = NULL, ${textColumn} = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE ${idColumn} IN (
             SELECT id FROM ${table}
             WHERE product_type_id = $1 AND NOT (id = ANY($2::int[]))
         )`,
        [productTypeId, keepIds]
    );

    await client.query(
        `DELETE FROM ${table}
         WHERE product_type_id = $1 AND NOT (id = ANY($2::int[]))`,
        [productTypeId, keepIds]
    );

    return rows;
};

// Validate a ticket's selection against the master list, on the given client so
// it runs inside the caller's transaction.
//
// Enforces the two rules that make the master worth having: the entry must
// exist, and it must belong to the ticket's own product type — a Planner root
// cause cannot be recorded on a FeedMonHW ticket.
export const resolveMasterEntry = async (client, kind, id, productTypeName) => {
    const table = kind === 'root_cause' ? 'support.root_causes' : 'support.resolutions';
    const label = kind === 'root_cause' ? 'Root cause' : 'Resolution';

    const result = await client.query(`
        SELECT m.id, m.name, pt.product_type
        FROM ${table} m
        JOIN support.product_types pt ON pt.id = m.product_type_id
        WHERE m.id = $1;
    `, [id]);

    if (result.rows.length === 0) {
        throw new Error(`${label} with ID ${id} not found in the master list`);
    }

    const entry = result.rows[0];

    if (productTypeName && entry.product_type !== productTypeName) {
        throw new Error(
            `${label} '${entry.name}' belongs to product type `
            + `'${entry.product_type}', not '${productTypeName}'`
        );
    }

    return entry;
};

// Every product type's options in one round trip, keyed by product type name.
//
// getSupportTickets returns hundreds of tickets spanning many product types;
// querying per ticket would be N+1. Both catalogs are small enough to fetch
// whole and attach in memory.
export const getAllMasterOptionsByProductType = async () => {
    const [rootCauses, resolutions] = await Promise.all([
        pool.query(
            `SELECT pt.product_type, rc.id, rc.name
             FROM support.root_causes rc
             JOIN support.product_types pt ON pt.id = rc.product_type_id
             ORDER BY rc.id`
        ),
        pool.query(
            `SELECT pt.product_type, r.id, r.name
             FROM support.resolutions r
             JOIN support.product_types pt ON pt.id = r.product_type_id
             ORDER BY r.id`
        ),
    ]);

    const byProductType = {};
    const bucket = (productType) => {
        if (!byProductType[productType]) {
            byProductType[productType] = { root_causes: [], resolutions: [] };
        }
        return byProductType[productType];
    };

    for (const row of rootCauses.rows) {
        bucket(row.product_type).root_causes.push({ id: row.id, name: row.name });
    }
    for (const row of resolutions.rows) {
        bucket(row.product_type).resolutions.push({ id: row.id, name: row.name });
    }

    return byProductType;
};
