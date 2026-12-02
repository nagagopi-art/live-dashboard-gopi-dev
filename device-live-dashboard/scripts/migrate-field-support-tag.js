import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';
import { logTicketTimeline } from '../interfaces/db/support/ticket-timeline.js';
import { SUPPORT_TICKET_ACTION_TYPE } from '../enum.js';

// One-off: move field support off the 'FIELD SUPPORT' tag and onto the
// support_tickets.field_support column.
//
// Field support used to be represented by a tag in support_tickets.tags, which
// conflated it with ordinary user tags. It is now its own state, so the tickets
// carrying that tag have to be carried across or their SLA hold silently ends.
//
//   not closed  -> field_support = true, field_support_at = the ORIGINAL hold
//                  start recovered from support_change_history (not now), so
//                  the SLA pause keeps its real start date; tag removed
//   closed      -> tag removed only. A closed ticket holding an open field
//                  support request is contradictory, and would otherwise report
//                  SLA HELD forever.
//
// Usage:
//   node scripts/migrate-field-support-tag.js            # dry run
//   node scripts/migrate-field-support-tag.js --commit

const TAG = 'FIELD SUPPORT';
const CHANGED_BY = 'System';
const SOURCE = 'Migration';
const COMMIT = process.argv.includes('--commit');

const main = async () => {
    const client = await pool.connect();
    try {
        const { rows } = await client.query(`
            SELECT
                t.id,
                t.status,
                t.tags,
                t.field_support,
                (
                    SELECT MAX(ch.changed_at)
                    FROM support.support_change_history ch
                    WHERE ch.ticket_id = t.id
                      AND ch.field_name = 'tags'
                      AND ch.new_value ILIKE '%' || $1 || '%'
                      AND (ch.old_value IS NULL OR ch.old_value NOT ILIKE '%' || $1 || '%')
                ) AS held_since
            FROM support.support_tickets t
            WHERE $1 = ANY(t.tags)
            ORDER BY t.id
        `, [TAG]);

        if (rows.length === 0) {
            console.log('No tickets carry the', TAG, 'tag — nothing to migrate.');
            return;
        }

        const closed = rows.filter(r => String(r.status).toLowerCase() === 'closed');
        const active = rows.filter(r => String(r.status).toLowerCase() !== 'closed');
        const noTimestamp = active.filter(r => !r.held_since);

        console.log('');
        console.log('=== SCOPE ===');
        console.log('tickets with the tag :', rows.length);
        console.log('  active -> migrate  :', active.length);
        console.log('  closed -> tag only :', closed.length);
        if (noTimestamp.length) {
            console.log('  WARNING: no recoverable hold start for:', noTimestamp.map(r => r.id).join(', '));
            console.log('           these fall back to now(), restarting their SLA pause.');
        }
        console.log('');
        for (const r of rows) {
            const action = String(r.status).toLowerCase() === 'closed' ? 'tag only' : 'migrate ';
            console.log(`  #${String(r.id).padEnd(6)} ${String(r.status).padEnd(14)} ${action}  held_since=${r.held_since ? r.held_since.toISOString() : 'UNKNOWN'}`);
        }

        if (!COMMIT) {
            console.log('');
            console.log('--- DRY RUN, nothing written. Re-run with --commit to apply. ---');
            return;
        }

        console.log('');
        console.log('=== APPLYING ===');
        await client.query('BEGIN');

        for (const r of active) {
            await client.query(`
                UPDATE support.support_tickets
                SET field_support = TRUE,
                    field_support_at = $2,
                    tags = NULLIF(ARRAY(
                        SELECT tag FROM UNNEST(COALESCE(tags, '{}')) AS tag
                        WHERE LOWER(TRIM(tag)) <> LOWER($3)
                    ), '{}'),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
            `, [r.id, r.held_since || new Date(), TAG]);

            await logTicketTimeline({
                ticketIds: r.id,
                action: SUPPORT_TICKET_ACTION_TYPE.FIELD_SUPPORT_REQUESTED,
                changedFrom: null,
                changedTo: 'Migrated from the FIELD SUPPORT tag',
                changedBy: CHANGED_BY,
                source: SOURCE,
            }, client);
        }

        for (const r of closed) {
            await client.query(`
                UPDATE support.support_tickets
                SET tags = NULLIF(ARRAY(
                        SELECT tag FROM UNNEST(COALESCE(tags, '{}')) AS tag
                        WHERE LOWER(TRIM(tag)) <> LOWER($2)
                    ), '{}'),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
            `, [r.id, TAG]);
        }

        await client.query('COMMIT');
        console.log('migrated to field_support :', active.length);
        console.log('tag stripped from closed  :', closed.length);
        console.log('COMMITTED');
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* not in a transaction */ }
        console.error('FAILED (rolled back):', error.message);
        process.exitCode = 1;
    } finally {
        client.release();
    }
};

await main();
process.exit(process.exitCode || 0);
