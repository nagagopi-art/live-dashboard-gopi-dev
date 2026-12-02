import { pool } from '../db_context.js';
import { logger } from '../../logger.js';
import fs from 'fs';
import path from 'path';
import { logTicketTimeline } from './ticket-timeline.js';
import { resolveMasterEntry } from './root_causes.js';
import { SUPPORT_TICKET_ACTION_TYPE, SLA_HOLD_TAG } from '../../../enum.js';

export const resolveSupportIdentifiers = async (farmId, raisedBy) => {
    const client = await pool.connect();
    try {
        let groupResult = { chat_id: null, group_name: null };
        let userResult = { user_name: raisedBy };

        // 1. Resolve Group Chat ID from Farm
        if (farmId) {
            const gQuery = `SELECT group_chat_id, group_name FROM support.groups WHERE farm_id = $1 LIMIT 1`;
            const gRes = await client.query(gQuery, [farmId]);
            if (gRes.rows.length > 0) {
                groupResult = {
                    chat_id: gRes.rows[0].group_chat_id,
                    group_name: gRes.rows[0].group_name
                };
            }
        }

        // 2. Resolve User Name from raised_by (mobile, nextvue_id, or chat_id)
        if (raisedBy) {
            const uQuery = `SELECT user_name FROM support.users WHERE mobile_number = $1 OR user_nextvue_id = $1 OR chat_id = $1 LIMIT 1`;
            const uRes = await client.query(uQuery, [raisedBy]);
            if (uRes.rows.length > 0) {
                userResult.user_name = uRes.rows[0].user_name;
            }
        }

        return {
            groupChatId: groupResult.chat_id,
            groupName: groupResult.group_name,
            userName: userResult.user_name
        };
    } finally {
        client.release();
    }
};

export const getPrimaryOwnersByCategory = async (category) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT u.user_nextvue_id as user_id, u.user_name, u.role as department, u.chat_id, u.mobile_number
            FROM support.users u
            JOIN support.product_owners po ON u.id = po.user_id
            JOIN support.product_types pt ON po.product_type_id = pt.id
            WHERE pt.product_type ILIKE $1 AND po.is_primary = TRUE;
        `;
        const result = await client.query(query, [category]);
        return result.rows;
    } finally {
        client.release();
    }
};

// Look up a user by chat_id, returning their owner status (primary or non-primary)
// for the supplied product_type/category. Returns null when the chat_id isn't an
// owner of that category. Used by the chat-driven reassignment flow so we can
// reject reassignment requests from non-owners.
export const getOwnerByChatIdAndCategory = async (chatId, category) => {
    if (!chatId || !category) return null;
    const client = await pool.connect();
    try {
        const query = `
            SELECT
                u.user_nextvue_id   AS user_id,
                u.user_name,
                u.role              AS department,
                u.chat_id,
                u.mobile_number,
                po.is_primary
            FROM support.users u
            JOIN support.product_owners po ON u.id = po.user_id
            JOIN support.product_types pt ON po.product_type_id = pt.id
            WHERE u.chat_id = $1
              AND pt.product_type ILIKE $2
            ORDER BY po.is_primary DESC
            LIMIT 1;
        `;
        const result = await client.query(query, [chatId, category]);
        return result.rows[0] || null;
    } finally {
        client.release();
    }
};

// Owner lookup for the dashboard, which identifies a user by user_nextvue_id
// (from the displaydeviceid header via authenticateUser) rather than by chat_id
// the way the Periskope flows do. Same rule otherwise: returns the row when the
// user owns that product type, null when they do not.
export const getOwnerByUserIdAndCategory = async (userNextvueId, category) => {
    if (!userNextvueId || !category) return null;
    const client = await pool.connect();
    try {
        const result = await client.query(`
            SELECT
                u.user_nextvue_id   AS user_id,
                u.user_name,
                u.role              AS department,
                po.is_primary
            FROM support.users u
            JOIN support.product_owners po ON u.id = po.user_id
            JOIN support.product_types pt ON po.product_type_id = pt.id
            WHERE u.user_nextvue_id = $1
              AND pt.product_type ILIKE $2
            ORDER BY po.is_primary DESC
            LIMIT 1;
        `, [userNextvueId, category]);
        return result.rows[0] || null;
    } finally {
        client.release();
    }
};

// Helper to check if a message exists as a ticket's message_id
const getTicketIdByMessageId = async (messageId) => {
    const info = await resolveTicketParentInfo(messageId);
    return info ? info.id : null;
};

// Helper: get all sibling tickets sharing the same message_id as the given ticketId
const getSiblingTickets = async (ticketId) => {
    const res = await pool.query(
        `SELECT t.id, t.message_id, t.chat_id, t.chat_name
         FROM support.support_tickets t
         WHERE t.message_id = (SELECT message_id FROM support.support_tickets WHERE id = $1)`,
        [ticketId]
    );
    return res.rows;
};

export const resolveTicketParentInfo = async (parentId) => {
    const client = await pool.connect();
    try {
        let parentInfo = null;

        // Try finding in support_tickets first
        let ticketQuery = `
            SELECT id, message_id, chat_id, chat_name, farm_id, device_type, status, jira_issue_key, estimation_date, raised_by, tags, field_support, 'TICKET' as type
            FROM support.support_tickets
            WHERE message_id = $1
               OR (CASE WHEN $1 ~ '^\\d+$' THEN id = $1::integer ELSE false END)
        `;
        let ticketResult = await client.query(ticketQuery, [String(parentId)]);

        if (ticketResult.rows.length > 0) {
            parentInfo = ticketResult.rows[0];
        } else {
            // Try finding in support_ticket_messages
            let messageQuery = `
                SELECT m.ticket_id as id, m.message_id, m.chat_id, m.chat_name, m.id as internal_msg_id, 'MESSAGE' as type,
                       t.message_id as root_ticket_message_id, t.chat_id as root_ticket_chat_id,
                       t.farm_id, t.device_type, t.status, t.estimation_date, t.raised_by, t.tags, t.field_support
                FROM support.support_ticket_messages m
                JOIN support.support_tickets t ON m.ticket_id = t.id
                WHERE m.message_id = $1
            `;
            let messageResult = await client.query(messageQuery, [String(parentId)]);
            if (messageResult.rows.length > 0) {
                parentInfo = messageResult.rows[0];
            }
        }

        if (!parentInfo) return null;

        // Determine the root values for Periskope (WhatsApp)
        // If we found a ticket directly, the root values ARE the ticket values.
        // If we found a message, the root values are joined from the ticket table.
        const rootTicketMessageId = parentInfo.root_ticket_message_id || parentInfo.message_id;
        const rootTicketChatId = parentInfo.root_ticket_chat_id || parentInfo.chat_id;

        return {
            ...parentInfo,
            rootTicketMessageId,
            rootTicketChatId
        };
    } finally {
        client.release();
    }
};

export const createSupportTicket = async (ticketData) => {
    const {
        message_id, farm_id, farm_name, pond_id, pond_name,
        chat_id, chat_name, device_id, device_name, message,
        status, priority, device_type, raised_by, sender_name, category,
        attachments, parent_id, assignees, tags
    } = ticketData;

    // Check if this is a reply to an existing ticket (via parent_id)
    if (parent_id) {
        const parentMessageInfo = await resolveTicketParentInfo(parent_id);

        if (parentMessageInfo.id) {
            // It's a reply to an existing ticket -> Create a message instead
            
            // Resolve sender information from raised_by (chat_id)
            let sender_name = raised_by;
            let sender_number = raised_by;
            
            if (raised_by && raised_by.includes('@')) {
                try {
                    const userQuery = `
                        SELECT user_name, mobile_number 
                        FROM support.users 
                        WHERE chat_id = $1
                    `;
                    const userResult = await pool.query(userQuery, [raised_by]);
                    
                    if (userResult.rows.length > 0) {
                        const user = userResult.rows[0];
                        sender_name = user.user_name || raised_by;
                        sender_number = user.mobile_number || raised_by;
                    }
                } catch (error) {
                    logger.error('Error resolving user from chat_id:', error);
                    // Fall back to using raised_by for both fields
                }
            }
            
            // Find all sibling tickets sharing the same parent message_id
            const siblings = await getSiblingTickets(parentMessageInfo.id);
            let lastSaved = null;
            for (const sibling of siblings) {
                lastSaved = await createSupportTicketMessage({
                    ticket_id: sibling.id,
                    sender_number: sender_number,
                    sender_name: sender_name,
                    message_id: message_id,
                    parent_message_id: sibling.message_id,
                    parent_ticket_message_id: sibling.id === parentMessageInfo.id ? (parentMessageInfo.internal_msg_id || null) : null,
                    chat_id: sibling.chat_id || chat_id,
                    chat_name: sibling.chat_name || chat_name,
                    attachments,
                    message: message
                });
            }
            return lastSaved || { newTicket: false };
        }
        return {newTicket: false};
    }

    // Resolve sender_name from users table using raised_by (same logic as reply)
    let resolvedSenderName = sender_name || raised_by;
    
    if (!sender_name && raised_by && raised_by.includes('@')) {
        try {
            const userQuery = `
                SELECT user_name 
                FROM support.users 
                WHERE chat_id = $1
            `;
            const userResult = await pool.query(userQuery, [raised_by]);
            
            if (userResult.rows.length > 0) {
                resolvedSenderName = userResult.rows[0].user_name || raised_by;
            }
        } catch (error) {
            logger.error('Error resolving sender_name from users table:', error);
            // Fall back to using raised_by
        }
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const ticketQuery = `
            INSERT INTO support.support_tickets (
                message_id, farm_id, farm_name, pond_id, pond_name,
                chat_id, chat_name, device_id, device_name, message,
                status, priority, device_type, raised_by, category, tags
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *;
        `;

        // Default category is server-specific: jazadco defaults new tickets to
        // 'Support Ticket'; nextvue (and any other server) keeps the existing 'Bug'.
        const defaultCategory = process.env.SERVER_NAME === 'jazadco' ? 'Support Ticket' : 'Bug';

        const ticketValues = [
            message_id, farm_id, farm_name, pond_id, pond_name,
            chat_id, chat_name, device_id, device_name, message,
            status || 'open', priority || 'NORMAL', device_type, resolvedSenderName, defaultCategory, tags || null
        ];

        const ticketResult = await client.query(ticketQuery, ticketValues);
        const newTicket = ticketResult.rows[0];

        // Handle attachments (already processed at API level)
        if (attachments && Array.isArray(attachments) && attachments.length > 0) {
            const attachmentQuery = `
                INSERT INTO support.support_ticket_attachments (
                    ticket_id, file_url, file_type, uploaded_by
                ) VALUES ($1, $2, $3, $4);
            `;
            for (const att of attachments) {
                const url = typeof att === 'string' ? att : att.url;
                const type = (typeof att === 'object' && att.type) ? att.type : 'image';
                if (url) {
                    await client.query(attachmentQuery, [newTicket.id, url, type, raised_by]);
                }
            }
        }

        if (assignees && Array.isArray(assignees) && assignees.length > 0) {
            const assigneeQuery = `
                INSERT INTO support.support_ticket_assignees (
                    ticket_id, user_id, user_name, department
                ) VALUES ($1, $2, $3, $4);
            `;

            for (const assignee of assignees) {
                // Ensure required assignee fields are present
                if (assignee.user_id && assignee.user_name) {
                    await client.query(assigneeQuery, [
                        newTicket.id,
                        assignee.user_id,
                        assignee.user_name,
                        assignee.department || null
                    ]);
                }
            }
        }

        // Opening row of the ticket's timeline, inside the transaction so a
        // ticket never commits without its first event.
        await logTicketTimeline({
            ticketIds: newTicket.id,
            action: SUPPORT_TICKET_ACTION_TYPE.RAISED_BY,
            changedFrom: null,
            changedTo: newTicket.status,
            changedBy: resolvedSenderName,
            // `source` is not destructured above — read it off ticketData so an
            // API-created ticket is not mislabelled as arriving from Whatsapp.
            source: ticketData.source || 'Whatsapp',
        }, client);

        await client.query('COMMIT');
        logger.info(`Support ticket created successfully with ID: ${newTicket.id}`);
        return {newTicket: true, ...newTicket};

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error creating support ticket:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getJiraKeysByTicketIds = async (ticketIds) => {
    const result = await pool.query(
        `SELECT jira_issue_key FROM support.support_tickets WHERE id = ANY($1) AND jira_issue_key IS NOT NULL`,
        [ticketIds]
    );
    return result.rows.map(r => r.jira_issue_key);
};

export const updateJiraIssueKey = async (ticketId, jiraIssueKey) => {
    await pool.query(
        `UPDATE support.support_tickets SET jira_issue_key = $1 WHERE id = $2`,
        [jiraIssueKey, ticketId]
    );
};

// Parses date / timestamp strings exactly as Postgres compares them against
// raised_at (::timestamptz in the session time zone), for endpoints that still
// take raw date params. null in → null out; an unparseable value rejects.
export const parseTimestampsInDB = async (...values) => {
    if (!values.some(Boolean)) return values.map(() => null);
    const res = await pool.query(
        `SELECT ${values.map((_, i) => `$${i + 1}::timestamptz AS v${i}`).join(', ')}`,
        values.map(v => v || null)
    );
    return values.map((_, i) => res.rows[0][`v${i}`]);
};

export const getSupportTickets = async (filters = {}) => {
    const { farm_id, chat_id, status, ticket_id, start_date, end_date, user_nextvue_id } = filters;
    let query = `
        SELECT
            t.id, t.message_id, t.farm_id, t.farm_name, t.pond_id, t.pond_name,
            t.chat_id, t.chat_name, t.device_id, t.device_name, t.message,
            t.priority, t.device_type, t.raised_by, t.raised_at, t.updated_at,
            t.resolved_by, t.resolved_at, t.comments, t.category, t.jira_issue_key,
            t.tags, t.estimation_date,
            -- Latest RCA selection. The *_id columns point at the per-product-type
            -- masters; the text columns are the snapshot taken when it was chosen,
            -- so a renamed master entry never rewrites what a past ticket says.
            t.root_cause_id, t.root_cause,
            t.resolution_id, t.resolution_applied, t.rca_comment,
            t.field_support, t.field_support_at,
            -- Prettified status returned directly under the status key so the
            -- frontend shows it as-is. The DB column stays the raw machine key.
            CASE t.status
                WHEN 'developer_closed' THEN 'Assignee Closed'
                ELSE t.status
            END AS status,
            ROUND(MIN(CASE
                WHEN ssh.new_status = 'acknowledged' THEN EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))
                WHEN ssh.old_status = 'open' AND ssh.new_status = 'inprogress' THEN EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))
                WHEN ssh.new_status IN ('closed', 'developer_closed') AND ssh.old_status != 'resolved' THEN EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))
            END)) AS "acknowledgedTime",
            MIN(CASE
                WHEN ssh.new_status = 'acknowledged' THEN ssh.changed_by
                WHEN ssh.old_status = 'open' AND ssh.new_status = 'inprogress' THEN ssh.changed_by
                WHEN ssh.new_status IN ('closed', 'developer_closed') AND ssh.old_status != 'resolved' THEN ssh.changed_by
            END) AS "acknowledgedBy",
            ROUND(MIN(CASE WHEN ssh.new_status IN ('closed', 'developer_closed') THEN EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) END)) AS "resolvedTime",
            MIN(CASE WHEN ssh.new_status IN ('closed', 'developer_closed') THEN ssh.changed_by END) AS "resolvedBy",
            MIN(CASE WHEN ssh.new_status IN ('closed', 'developer_closed') THEN ssh.changed_at END) AS "closed_date",
           
            (ARRAY_AGG(ssh.changed_by ORDER BY ssh.changed_at DESC)
                FILTER (WHERE ssh.new_status = 'developer_closed'))[1] AS "devClosedBy",
            (ARRAY_AGG(ssh.changed_at ORDER BY ssh.changed_at DESC)
                FILTER (WHERE ssh.new_status = 'developer_closed'))[1] AS "dev_closed_date",
           
            MIN(CASE WHEN ssh.new_status = 'acknowledged' THEN ssh.changed_at END) AS "acknowledged_date",
            json_agg(DISTINCT ta.*) FILTER (WHERE ta.id IS NOT NULL) as assignees,
            json_agg(DISTINCT att.*) FILTER (WHERE att.id IS NOT NULL) as attachments
        FROM support.support_tickets t
        LEFT JOIN support.support_ticket_assignees ta ON t.id = ta.ticket_id AND ta.releaved_at IS NULL
        LEFT JOIN support.support_ticket_attachments att ON t.id = att.ticket_id
        LEFT JOIN support.support_status_history ssh ON t.id = ssh.ticket_id
    `;

    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (farm_id) {
        whereClauses.push(`t.farm_id = ANY(string_to_array($${paramIndex++}, ','))`);
        values.push(farm_id);
    }
    if (chat_id) {
        whereClauses.push(`t.chat_id = ANY(string_to_array($${paramIndex++}, ','))`);
        values.push(chat_id);
    }
    if (status) {
        if (status.toLowerCase() === 'open') {
            whereClauses.push(`t.status IN ('open', 'reopen', 'acknowledged', 'inprogress')`);
        } else {
            whereClauses.push(`t.status = $${paramIndex++}`);
            values.push(status);
        }
    }
    if (ticket_id) {
        whereClauses.push(`t.id = $${paramIndex++}`);
        values.push(ticket_id);
    }
    if (start_date) {
        whereClauses.push(`t.raised_at::date >= $${paramIndex++}`);
        values.push(start_date);
    }
    if (end_date) {
        whereClauses.push(`t.raised_at::date <= $${paramIndex++}`);
        values.push(end_date);
    }
    if (user_nextvue_id) {
        // Show tickets where:
        //  (a) the ticket's device_type matches a product_type the user owns (primary or non-primary), OR
        //  (b) the user raised the ticket themselves — match raised_by against their user_name / chat_id / mobile / nextvue_id.
        //      raised_by stores the user_name by convention; the others are kept as fallbacks for tickets created by upstream flows.
        // user_nextvue_id is the Neo4j User.id, which corresponds to support.users.user_nextvue_id.
        whereClauses.push(`(
            t.device_type IN (
                SELECT pt.product_type
                FROM support.product_owners po
                JOIN support.product_types pt ON pt.id = po.product_type_id
                JOIN support.users u ON u.id = po.user_id
                WHERE u.user_nextvue_id = $${paramIndex}
            )
            OR t.raised_by IN (
                SELECT u.user_name FROM support.users u WHERE u.user_nextvue_id = $${paramIndex} AND u.user_name IS NOT NULL
                UNION
                SELECT u.chat_id FROM support.users u WHERE u.user_nextvue_id = $${paramIndex} AND u.chat_id IS NOT NULL
                UNION
                SELECT u.mobile_number FROM support.users u WHERE u.user_nextvue_id = $${paramIndex} AND u.mobile_number IS NOT NULL
                UNION
                SELECT u.user_nextvue_id FROM support.users u WHERE u.user_nextvue_id = $${paramIndex} AND u.user_nextvue_id IS NOT NULL
            )
        )`);
        values.push(user_nextvue_id);
        paramIndex++;
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` GROUP BY t.id, t.message_id, t.farm_id, t.farm_name, t.pond_id, t.pond_name, t.chat_id, t.chat_name, t.device_id, t.device_name, t.message, t.status, t.priority, t.device_type, t.raised_by, t.raised_at, t.updated_at, t.resolved_by, t.resolved_at, t.comments, t.estimation_date ORDER BY t.raised_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows.map(row => ({
            ...row,
            farm_name: (!row.farm_name || row.farm_name.toLowerCase().includes('unknown')) ? 'General' : row.farm_name
        }));
    } catch (error) {
        logger.error('Error fetching support tickets:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const createSupportTicketMessage = async (messageData) => {
    const {
        ticket_id, sender_number, sender_name, message_id,
        parent_message_id, parent_ticket_message_id, is_personal,
        chat_id, chat_name, attachments, message
    } = messageData;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const messageQuery = `
            INSERT INTO support.support_ticket_messages (
                ticket_id, sender_number, sender_name, message_id,
                parent_message_id, parent_ticket_message_id, is_personal,
                chat_id, chat_name, message
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            RETURNING *;
        `;

        const messageValues = [
            ticket_id, sender_number, sender_name, message_id,
            parent_message_id || null, parent_ticket_message_id || null, is_personal || false,
            chat_id || null, chat_name || null, message
        ];

        const messageResult = await client.query(messageQuery, messageValues);
        const newMessage = messageResult.rows[0];

        // Handle attachments (already processed at API level)
        if (attachments && Array.isArray(attachments) && attachments.length > 0) {
            const attachmentQuery = `
                INSERT INTO support.support_ticket_attachments (
                    message_id, file_url, file_type, uploaded_by
                ) VALUES ($1, $2, $3, $4);
            `;
            for (const att of attachments) {
                const url = typeof att === 'string' ? att : att.url;
                const type = (typeof att === 'object' && att.type) ? att.type : 'image';
                if (url) {
                    await client.query(attachmentQuery, [newMessage.id, url, type, sender_number]);
                }
            }
        }

        await client.query('COMMIT');
        logger.info(`Support ticket message created successfully with ID: ${newMessage.id}`);
        return newMessage;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error creating support ticket message:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateSupportTicketStatus = async (statusData) => {
    const { ticket_id, parent_message_id, status, source, changed_by, comments, estimation_date } = statusData;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        let targetTicketId = ticket_id;

        // Resolve ticket_id from parent_message_id if ticket_id is missing
        if (!targetTicketId && parent_message_id) {
            targetTicketId = await getTicketIdByMessageId(parent_message_id);
            if (!targetTicketId) {
                throw new Error(`Ticket with message_id ${parent_message_id} not found`);
            }
        }

        if (!targetTicketId) {
            throw new Error("Either ticket_id or parent_message_id must be provided");
        }

        // 1. Get current status to check if it's actually changing
        const currentTicketQuery = `SELECT status, chat_id, message_id, jira_issue_key, estimation_date FROM support.support_tickets WHERE id = $1 FOR UPDATE`;
        const currentTicketResult = await client.query(currentTicketQuery, [targetTicketId]);

        if (currentTicketResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${targetTicketId} not found`);
        }

        const oldStatus = currentTicketResult.rows[0].status;
        const chat_id = currentTicketResult.rows[0].chat_id;
        const message_id = currentTicketResult.rows[0].message_id;
        const jira_issue_key = currentTicketResult.rows[0].jira_issue_key;
        const currentEstimationDate = currentTicketResult.rows[0].estimation_date;

        let updatedTicket = currentTicketResult.rows[0];
        let statusChanged = false;
        let statusChangedAt = null;
        let estimationDateApplied = false;

        if (oldStatus?.toLowerCase() !== status) {
            statusChanged = true;

            // Apply status update to all sibling tickets
            const siblings = await getSiblingTickets(targetTicketId);
            const siblingIds = siblings.map(s => s.id);

            // 2. Update the ticket status
            // If status is resolved, set resolved_at and resolved_by
            let updateQuery = "";
            let updateValues = [];

            if (status === 'resolved') {
                updateQuery = `
                    UPDATE support.support_tickets
                    SET status = $1,
                        updated_at = CURRENT_TIMESTAMP,
                        resolved_at = CURRENT_TIMESTAMP,
                        resolved_by = $3,
                        comments = $4
                    WHERE id = ANY($2::int[])
                    RETURNING *;
                `;
                updateValues = [status, siblingIds, changed_by, comments || null];
            } else if (status === 'acknowledged' && estimation_date) {
                updateQuery = `
                    UPDATE support.support_tickets
                    SET status = $1,
                        updated_at = CURRENT_TIMESTAMP,
                        resolved_at = NULL,
                        resolved_by = NULL,
                        comments = $3,
                        estimation_date = $4
                    WHERE id = ANY($2::int[])
                    RETURNING *;
                `;
                updateValues = [status, siblingIds, comments || null, estimation_date];
            } else {
                updateQuery = `
                    UPDATE support.support_tickets
                    SET status = $1,
                        updated_at = CURRENT_TIMESTAMP,
                        resolved_at = NULL,
                        resolved_by = NULL,
                        comments = $3
                    WHERE id = ANY($2::int[])
                    RETURNING *;
                `;
                updateValues = [status, siblingIds, comments || null];
            }

            const updateResult = await client.query(updateQuery, updateValues);
            updatedTicket = updateResult.rows.find(r => r.id === targetTicketId) || updateResult.rows[0];

            // 3. Insert into history for all siblings
            const historyQuery = `
                INSERT INTO support.support_status_history (
                    ticket_id, old_status, new_status, source, changed_by
                ) VALUES ($1, $2, $3, $4, $5)
                RETURNING changed_at;
            `;
            for (const sid of siblingIds) {
                const histRes = await client.query(historyQuery, [sid, oldStatus, status, source || 'Whatsapp', changed_by]);
                if (sid === targetTicketId) {
                    statusChangedAt = histRes.rows[0]?.changed_at || null;
                }
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.STATUS_CHANGED,
                changedFrom: oldStatus,
                changedTo: status,
                changedBy: changed_by,
                source: source || 'Whatsapp',
            }, client);

            // Track that estimation_date was applied as part of the status change
            if (status === 'acknowledged' && estimation_date && !currentEstimationDate) {
                estimationDateApplied = true;
            }
        } else if (
            status === 'acknowledged'
            && estimation_date
            && !currentEstimationDate
        ) {
            // No status change, but the ticket is already 'acknowledged' and
            // has no estimation_date yet. Fill it in.
            const siblings = await getSiblingTickets(targetTicketId);
            const siblingIds = siblings.map(s => s.id);

            const estUpdate = await client.query(`
                UPDATE support.support_tickets
                SET estimation_date = $1, updated_at = CURRENT_TIMESTAMP
                WHERE id = ANY($2::int[])
                RETURNING *;
            `, [estimation_date, siblingIds]);
            updatedTicket = estUpdate.rows.find(r => r.id === targetTicketId) || estUpdate.rows[0];

            for (const sid of siblingIds) {
                await client.query(`
                    INSERT INTO support.support_change_history
                        (ticket_id, field_name, old_value, new_value, source, changed_by)
                    VALUES ($1, 'estimation_date', $2, $3, $4, $5)
                `, [sid, null, estimation_date, source || 'API', changed_by]);
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.ESTIMATION_DATE_CHANGED,
                changedFrom: null,
                changedTo: estimation_date,
                changedBy: changed_by,
                source: source || 'API',
            }, client);

            estimationDateApplied = true;
        }

        await client.query('COMMIT');

        return {
            ...updatedTicket,
            statusChanged,
            statusChangedAt,
            oldStatus,
            chat_id,
            message_id,
            jira_issue_key,
            estimationDateApplied,
        };

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating support ticket status:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getSupportTicketMessages = async (filters = {}) => {
    const { parent_ticket_message_id, ticket_id } = filters;

    // Validate inputs
    if (!parent_ticket_message_id && !ticket_id) {
        return [];
    }

    let query = `
        SELECT 
            m.*,
            json_agg(DISTINCT att.*) FILTER (WHERE att.id IS NOT NULL) as attachments
        FROM support.support_ticket_messages m
        LEFT JOIN support.support_ticket_attachments att ON m.id = att.message_id
    `;

    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (ticket_id) {
        whereClauses.push(`m.ticket_id = $${paramIndex++}`);
        values.push(ticket_id);
    }

    if (parent_ticket_message_id) {
        whereClauses.push(`m.parent_ticket_message_id = $${paramIndex++}`);
        values.push(parent_ticket_message_id);
    }

    // Requirement update: Exclude messages where is_personal is true
    whereClauses.push(`m.is_personal = false`);

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` GROUP BY m.id ORDER BY m.created_at ASC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        const messages = result.rows;

        // Normalize attachments
        messages.forEach(msg => {
            // Fix json_agg returning [null] or handle empty attachments
            if (msg.attachments && msg.attachments.length === 1 && msg.attachments[0] === null) {
                msg.attachments = [];
            } else if (!msg.attachments) {
                msg.attachments = [];
            }
        });

        return messages;

    } catch (error) {
        logger.error('Error fetching support ticket messages:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const sendSupportTicketReply = async (replyData) => {
    const { ticket_id, message, attachments, sender_number, sender_name, message_id } = replyData;

    try {
        const parentInfo = await resolveTicketParentInfo(ticket_id);

        if (!parentInfo) {
            throw new Error(`Ticket or Message with ID/MessageID ${ticket_id} not found`);
        }

        // 2. Prepare message data using parent info
        const messageData = {
            ticket_id: parentInfo.id,
            sender_number: sender_number,
            sender_name: sender_name,
            message_id: message_id,
            parent_message_id: parentInfo.message_id,
            parent_ticket_message_id: parentInfo.type === 'MESSAGE' ? parentInfo.internal_msg_id : null,
            is_personal: false,
            chat_id: parentInfo.chat_id,
            chat_name: parentInfo.chat_name,
            attachments: attachments,
            message: message
        };

        // 3. Save reply to all sibling tickets sharing the same message_id
        const siblings = await getSiblingTickets(parentInfo.id);
        let newMessage = null;
        for (const sibling of siblings) {
            const saved = await createSupportTicketMessage({
                ...messageData,
                ticket_id: sibling.id,
                parent_message_id: sibling.message_id,
                parent_ticket_message_id: sibling.id === parentInfo.id ? messageData.parent_ticket_message_id : null,
                chat_id: sibling.chat_id,
                chat_name: sibling.chat_name
            });
            if (sibling.id === parentInfo.id) newMessage = saved;
        }

        return {
            ...newMessage,
            chat_id: parentInfo.rootTicketChatId,
            parent_message_id: parentInfo.rootTicketMessageId
        };
    } catch (error) {
        logger.error('Error in sendSupportTicketReplyFromDB:', error);
        throw error;
    }
};

export const updateSupportTicketAssignees = async (ticketId, newAssignees, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        // Get current assignees before relieving
        const currentAssignees = await client.query(
            `SELECT user_name FROM support.support_ticket_assignees WHERE ticket_id = $1 AND releaved_at IS NULL ORDER BY user_name`,
            [ticketId]
        );
        const oldAssigneeNames = currentAssignees.rows.map(r => r.user_name).join(', ') || null;
        const newAssigneeNames = (newAssignees || []).map(a => a.user_name).join(', ') || null;

        // 1. Relieve current active assignees for all siblings
        await client.query(
            `UPDATE support.support_ticket_assignees SET releaved_at = CURRENT_TIMESTAMP WHERE ticket_id = ANY($1::int[]) AND releaved_at IS NULL`,
            [siblingIds]
        );

        // 2. Add new assignees to all siblings
        if (newAssignees && newAssignees.length > 0) {
            const insertQuery = `
                INSERT INTO support.support_ticket_assignees (
                    ticket_id, user_id, user_name, department
                ) VALUES ($1, $2, $3, $4)
            `;
            for (const sid of siblingIds) {
                for (const assignee of newAssignees) {
                    await client.query(insertQuery, [sid, assignee.user_id, assignee.user_name, assignee.department]);
                }
            }
        }

        // 3. Log assignee change
        if (oldAssigneeNames !== newAssigneeNames) {
            for (const sid of siblingIds) {
                await client.query(`
                    INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                    VALUES ($1, 'assignees', $2, $3, 'API', $4)
                `, [sid, oldAssigneeNames, newAssigneeNames, changedBy]);
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.ASSIGNEE_CHANGED,
                changedFrom: oldAssigneeNames,
                changedTo: newAssigneeNames,
                changedBy,
            }, client);
        }

        await client.query('COMMIT');

        // Return updated list for the primary ticket
        const getQuery = `
            SELECT * FROM support.support_ticket_assignees
            WHERE ticket_id = $1 AND releaved_at IS NULL
        `;
        const result = await client.query(getQuery, [ticketId]);
        return result.rows;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating support ticket assignees:', error);
        throw error;
    } finally {
        client.release();
    }
};

// Update a ticket's priority. Applies to all sibling tickets sharing the same
// message_id (mirrors device_type / assignee updates) and logs the change to
// support_change_history. Returns the updated root ticket plus old/new priority.
export const updateTicketPriority = async (ticketId, priority, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 0. Capture the current priority and the fields the API needs for Periskope.
        const currentResult = await client.query(
            `SELECT priority, chat_id, message_id, chat_name, jira_issue_key
             FROM support.support_tickets WHERE id = $1`,
            [ticketId]
        );
        if (currentResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }
        const oldPriority = currentResult.rows[0].priority;

        // 1. Update priority for all siblings.
        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        await client.query(
            `UPDATE support.support_tickets
             SET priority = $1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ANY($2::int[])`,
            [priority, siblingIds]
        );

        // 2. Log the change for each sibling (only when it actually changed).
        if (oldPriority !== priority) {
            for (const sid of siblingIds) {
                await client.query(
                    `INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                     VALUES ($1, 'priority', $2, $3, 'API', $4)`,
                    [sid, oldPriority, priority, changedBy]
                );
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.PRIORITY_CHANGED,
                changedFrom: oldPriority,
                changedTo: priority,
                changedBy,
            }, client);
        }

        await client.query('COMMIT');

        const root = currentResult.rows[0];
        return {
            id: ticketId,
            oldPriority,
            newPriority: priority,
            priorityChanged: oldPriority !== priority,
            chat_id: root.chat_id,
            message_id: root.message_id,
            chat_name: root.chat_name,
            jira_issue_key: root.jira_issue_key
        };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating support ticket priority:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getProductOwnersByProductTypeId = async (productTypeId) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT u.user_nextvue_id as user_id, u.user_name, u.role as department, u.chat_id
            FROM support.users u
            JOIN support.product_owners po ON u.id = po.user_id
            WHERE po.product_type_id = $1 AND po.is_primary = true;
        `;
        const result = await client.query(query, [productTypeId]);
        return result.rows;
    } finally {
        client.release();
    }
};

export const updateTicketDeviceType = async (ticketId, deviceTypeId, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 0. Get current ticket to capture old device type and status
        const getCurrentTicketQuery = `
            SELECT device_type, status FROM support.support_tickets WHERE id = $1
        `;
        const currentTicketResult = await client.query(getCurrentTicketQuery, [ticketId]);
        if (currentTicketResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }
        const oldDeviceType = currentTicketResult.rows[0].device_type;
        const oldStatus = currentTicketResult.rows[0].status;

        // 1. Get the device type name from product_types table
        const deviceTypeQuery = `
            SELECT product_type FROM support.product_types WHERE id = $1
        `;
        const deviceTypeResult = await client.query(deviceTypeQuery, [deviceTypeId]);
        
        if (deviceTypeResult.rows.length === 0) {
            throw new Error(`Device type with ID ${deviceTypeId} not found`);
        }
        
        const deviceTypeName = deviceTypeResult.rows[0].product_type;

        // 2. Update device_type for all siblings
        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        // Root causes and resolutions are scoped per product type, so a selection
        // made under the old one is not valid under the new one — clear it rather
        // than leave a stale entry that resolveMasterEntry would now reject.
        // Only when the product type actually changes; re-saving the same one
        // must not wipe a valid selection.
        const productTypeChanged = oldDeviceType !== deviceTypeName;

        const updateQuery = `
            UPDATE support.support_tickets
            SET device_type = $1, status = 'open', updated_at = CURRENT_TIMESTAMP
                ${productTypeChanged
                    ? `, root_cause_id = NULL, root_cause = NULL,
                         resolution_id = NULL, resolution_applied = NULL`
                    : ''}
            WHERE id = ANY($2::int[])
            RETURNING *;
        `;
        const updateResult = await client.query(updateQuery, [deviceTypeName, siblingIds]);

        if (updateResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        // 2.5. Insert status change into history for all siblings if status actually changed
        if (oldStatus !== 'open') {
            const historyQuery = `
                INSERT INTO support.support_status_history (
                    ticket_id, old_status, new_status, source, changed_by
                ) VALUES ($1, $2, $3, $4, $5);
            `;
            for (const sid of siblingIds) {
                await client.query(historyQuery, [sid, oldStatus, 'open', 'DeviceTypeUpdate', 'System']);
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.STATUS_CHANGED,
                changedFrom: oldStatus,
                changedTo: 'open',
                changedBy: 'System',
                source: 'DeviceTypeUpdate',
            }, client);
        }

        // 2.6. Log device_type change
        if (oldDeviceType !== deviceTypeName) {
            for (const sid of siblingIds) {
                await client.query(`
                    INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                    VALUES ($1, 'device_type', $2, $3, 'API', $4)
                `, [sid, oldDeviceType, deviceTypeName, changedBy]);
            }

            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.PRODUCT_TYPE_CHANGED,
                changedFrom: oldDeviceType,
                changedTo: deviceTypeName,
                changedBy,
            }, client);
        }

        // 3. Get current active assignees
        const currentAssigneesQuery = `
            SELECT user_id, user_name, department
            FROM support.support_ticket_assignees
            WHERE ticket_id = $1 AND releaved_at IS NULL
        `;
        const currentAssigneesResult = await client.query(currentAssigneesQuery, [ticketId]);
        const currentAssignees = currentAssigneesResult.rows;

        // 4. Get product owners for the new device type
        const productOwners = await getProductOwnersByProductTypeId(deviceTypeId);
        const newOwnerUserIds = productOwners.map(owner => owner.user_id);

        // 5. Identify assignees to keep (those who are also product owners of new device type)
        const assigneesToKeep = currentAssignees.filter(assignee => 
            newOwnerUserIds.includes(assignee.user_id)
        );
        const assigneesToKeepUserIds = assigneesToKeep.map(a => a.user_id);

        // 6. Relieve only assignees who are NOT product owners of the new device type (all siblings)
        if (currentAssignees.length > 0 && assigneesToKeepUserIds.length < currentAssignees.length) {
            const relieveQuery = `
                UPDATE support.support_ticket_assignees
                SET releaved_at = CURRENT_TIMESTAMP
                WHERE ticket_id = ANY($1::int[]) AND releaved_at IS NULL AND user_id != ALL($2::text[])
            `;
            await client.query(relieveQuery, [siblingIds, assigneesToKeepUserIds]);
        }

        // 7. Insert only new product owners (those not already assigned) for all siblings
        const ownersToAdd = productOwners.filter(owner =>
            !assigneesToKeepUserIds.includes(owner.user_id)
        );

        if (ownersToAdd.length > 0) {
            const insertQuery = `
                INSERT INTO support.support_ticket_assignees (
                    ticket_id, user_id, user_name, department
                ) VALUES ($1, $2, $3, $4)
            `;
            for (const sid of siblingIds) {
                for (const owner of ownersToAdd) {
                    await client.query(insertQuery, [sid, owner.user_id, owner.user_name, owner.department]);
                }
            }
        }

        await client.query('COMMIT');

        // Return updated ticket with new assignees
        const getQuery = `
            SELECT * FROM support.support_ticket_assignees
            WHERE ticket_id = $1 AND releaved_at IS NULL
        `;
        const assigneesResult = await client.query(getQuery, [ticketId]);

        return {
            ticket: updateResult.rows[0],
            assignees: assigneesResult.rows,
            oldDeviceType: oldDeviceType,
            newDeviceType: deviceTypeName
        };

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket device type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateSupportTicket = async (ticketId, updates, changedBy = 'System') => {
    const { pond_id, pond_name, device_id, device_name, tags } = updates;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Get current ticket for change logging
        const currentResult = await client.query(`SELECT tags FROM support.support_tickets WHERE id = $1`, [ticketId]);
        const currentTicket = currentResult.rows[0];
        if (!currentTicket) throw new Error(`Ticket with ID ${ticketId} not found`);

        // Build the update query dynamically based on provided fields
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (pond_id !== undefined) {
            setClauses.push(`pond_id = $${paramIndex++}`);
            values.push(pond_id);
        }
        if (pond_name !== undefined) {
            setClauses.push(`pond_name = $${paramIndex++}`);
            values.push(pond_name);
        }
        if (device_id !== undefined) {
            setClauses.push(`device_id = $${paramIndex++}`);
            values.push(device_id);
        }
        if (device_name !== undefined) {
            setClauses.push(`device_name = $${paramIndex++}`);
            values.push(device_name);
        }
        if (tags !== undefined) {
            setClauses.push(`tags = $${paramIndex++}`);
            values.push(tags);
        }

        if (setClauses.length === 0) {
            throw new Error('No valid fields provided for update');
        }

        setClauses.push(`updated_at = CURRENT_TIMESTAMP`);

        const updateQuery = `
            UPDATE support.support_tickets
            SET ${setClauses.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING *
        `;
        values.push(ticketId);

        const result = await client.query(updateQuery, values);

        if (result.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        // Log tags change
        if (tags !== undefined) {
            const oldTags = (currentTicket.tags || []).join(', ') || null;
            const newTags = (tags || []).join(', ') || null;
            if (oldTags !== newTags) {
                await client.query(`
                    INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                    VALUES ($1, 'tags', $2, $3, 'API', $4)
                `, [ticketId, oldTags, newTags, changedBy]);

                await logTicketTimeline({
                    ticketIds: ticketId,
                    action: SUPPORT_TICKET_ACTION_TYPE.TAGS_CHANGED,
                    changedFrom: oldTags,
                    changedTo: newTags,
                    changedBy,
                }, client);
            }
        }

        await client.query('COMMIT');
        logger.info(`Support ticket ${ticketId} updated successfully with fields: ${setClauses.join(', ')}`);
        return result.rows[0];

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating support ticket:', error);
        throw error;
    } finally {
        client.release();
    }
};




export const updateTicketCategory = async (ticketId, categoryName, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Get current category
        const currentResult = await client.query(`SELECT category FROM support.support_tickets WHERE id = $1`, [ticketId]);
        const oldCategory = currentResult.rows[0]?.category || null;

        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        const query = `
            UPDATE support.support_tickets
            SET category = $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = ANY($2::int[])
            RETURNING *;
        `;
        const result = await client.query(query, [categoryName, siblingIds]);
        if (result.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        // Log category change
        for (const sid of siblingIds) {
            await client.query(`
                INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                VALUES ($1, 'category', $2, $3, 'API', $4)
            `, [sid, oldCategory, categoryName, changedBy]);
        }

        if (oldCategory !== categoryName) {
            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.CATEGORY_CHANGED,
                changedFrom: oldCategory,
                changedTo: categoryName,
                changedBy,
            }, client);
        }

        await client.query('COMMIT');
        return result.rows.find(r => r.id === ticketId) || result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket category:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateTicketTags = async (ticketId, tagNames, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const currentResult = await client.query(`SELECT tags FROM support.support_tickets WHERE id = $1`, [ticketId]);
        const oldTags = currentResult.rows[0]?.tags || null;

        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        const query = `
            UPDATE support.support_tickets
            SET tags = $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = ANY($2::int[])
            RETURNING *;
        `;
        const result = await client.query(query, [tagNames, siblingIds]);
        if (result.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        const oldValue = oldTags ? oldTags.join(', ') : null;
        const newValue = tagNames ? tagNames.join(', ') : null;
        for (const sid of siblingIds) {
            await client.query(`
                INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                VALUES ($1, 'tags', $2, $3, 'API', $4)
            `, [sid, oldValue, newValue, changedBy]);
        }

        if (oldValue !== newValue) {
            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.TAGS_CHANGED,
                changedFrom: oldValue,
                changedTo: newValue,
                changedBy,
            }, client);
        }

        await client.query('COMMIT');
        return result.rows.find(r => r.id === ticketId) || result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket tags:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateTicketEstimationDate = async (ticketId, estimationDate, changedBy = 'System') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const currentResult = await client.query(`SELECT estimation_date FROM support.support_tickets WHERE id = $1`, [ticketId]);
        const oldEstimationDate = currentResult.rows[0]?.estimation_date || null;

        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        const query = `
            UPDATE support.support_tickets
            SET estimation_date = $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = ANY($2::int[])
            RETURNING *;
        `;
        const result = await client.query(query, [estimationDate, siblingIds]);
        if (result.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        for (const sid of siblingIds) {
            await client.query(`
                INSERT INTO support.support_change_history (ticket_id, field_name, old_value, new_value, source, changed_by)
                VALUES ($1, 'estimation_date', $2, $3, 'API', $4)
            `, [sid, oldEstimationDate, estimationDate, changedBy]);
        }

        await logTicketTimeline({
            ticketIds: siblingIds,
            action: SUPPORT_TICKET_ACTION_TYPE.ESTIMATION_DATE_CHANGED,
            changedFrom: oldEstimationDate,
            changedTo: estimationDate,
            changedBy,
        }, client);

        await client.query('COMMIT');
        return result.rows.find(r => r.id === ticketId) || result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket estimation date:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const createEstimationRequest = async (ticketId, messageId, chatId) => {
    const result = await pool.query(
        `INSERT INTO support.estimation_requests (ticket_id, message_id, chat_id)
         VALUES ($1, $2, $3) RETURNING *`,
        [ticketId, messageId, chatId]
    );
    return result.rows[0];
};

export const findPendingEstimationRequest = async (messageId) => {
    const result = await pool.query(
        `SELECT * FROM support.estimation_requests WHERE message_id = $1 AND status = 'pending'`,
        [messageId]
    );
    return result.rows[0] || null;
};

export const markEstimationRequestResponded = async (requestId) => {
    await pool.query(
        `UPDATE support.estimation_requests SET status = 'responded', responded_at = NOW() WHERE id = $1`,
        [requestId]
    );
};

export const expirePendingEstimationRequests = async (ticketId) => {
    await pool.query(
        `UPDATE support.estimation_requests SET status = 'expired' WHERE ticket_id = $1 AND status = 'pending'`,
        [ticketId]
    );
};

export const    deleteSupportTicketsFromDB = async (ticketIds) => {
    const client = await pool.connect();
    try {
        // Ensure ticketIds is an array
        const ids = Array.isArray(ticketIds) ? ticketIds : [ticketIds];
        
        if (ids.length === 0) {
            throw new Error('No ticket IDs provided for deletion');
        }

        // Start transaction
        await client.query('BEGIN');

        try {

            const result = await client.query(
                `DELETE FROM support.support_tickets WHERE id = ANY($1) RETURNING id`,
                [ids]
            );

            await client.query('COMMIT');

            logger.info(`Deleted ${result.rowCount} support tickets: ${ids.join(', ')}`);
            return result.rows;
        } catch (error) {
            // Rollback on error
            await client.query('ROLLBACK');
            throw error;
        }
    } catch (error) {
        logger.error('Error deleting support tickets:', error);
        throw error;
    } finally {
        client.release();
    }
};

// Resolve the possible chat_ids of the person who RAISED the ticket, used to
// authorize who may accept/reject a developer-closed ticket. `raisedBy` may be
// stored as a chat_id (e.g. 918...@c.us) or a plain name. We return:
//   - raisedBy itself (covers the chat_id case), plus
//   - any support.users.chat_id whose chat_id / user_name / mobile matches it
//     (covers the name case, resolving name -> chat_id).
export const getRaiserChatIds = async (raisedBy) => {
    if (!raisedBy) return [];
    const chatIds = [];
    if (String(raisedBy).includes('@')) chatIds.push(raisedBy);

    const result = await pool.query(
        `SELECT chat_id
         FROM support.users
         WHERE chat_id IS NOT NULL
           AND (
                chat_id = $1
             OR LOWER(TRIM(user_name)) = LOWER(TRIM($1))
             OR mobile_number = $1
           )`,
        [raisedBy]
    );
    for (const row of result.rows) {
        if (row.chat_id) chatIds.push(row.chat_id);
    }
    return chatIds;
};
// Read the current root cause / applied resolution for a ticket, along with the
// product type that scopes which master entries are selectable for it.
export const getTicketRootCause = async (ticketId) => {
    const result = await pool.query(
        `SELECT id, category, status, device_type,
                root_cause_id, root_cause,
                resolution_id, resolution_applied,
                updated_at
         FROM support.support_tickets
         WHERE id = $1`,
        [ticketId]
    );
    if (result.rows.length === 0) {
        throw new Error(`Ticket with ID ${ticketId} not found`);
    }
    return result.rows[0];
};

// Create or update the root cause / applied resolution.
//
// Only the latest values are stored on the ticket; each revision is written to
// the timeline as ROOT_CAUSE_RESOLUTION_UPDATED, so a ticket that is
// developer-closed, rejected back to 'reopen' and closed again keeps both
// attempts in its history.
//
// Fields are updated independently: passing only rootCause leaves the existing
// resolution untouched, so the dashboard can save one field at a time.
export const upsertTicketRootCause = async (
    ticketId,
    { rootCauseId, resolutionId, comment },
    changedBy = 'System',
    changedById = null,
    source = 'API'
) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const currentResult = await client.query(
            `SELECT device_type, root_cause_id, root_cause, resolution_id,
                    resolution_applied, rca_comment
             FROM support.support_tickets
             WHERE id = $1 FOR UPDATE`,
            [ticketId]
        );
        if (currentResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }
        const current = currentResult.rows[0];
        const oldRootCause = current.root_cause;
        const oldResolution = current.resolution_applied;
        const oldComment = current.rca_comment;

        // Selection is list-only, and scoped to the ticket's own product type —
        // resolveMasterEntry rejects an unknown id, an inactive entry, or one
        // belonging to a different product type. The name it returns is stored
        // alongside the id as a snapshot, so renaming or deactivating a master
        // entry later never rewrites what this ticket says happened.
        //
        // undefined means "leave alone"; an explicit null clears the field.
        let nextRootCauseId = current.root_cause_id;
        let nextRootCause = oldRootCause;
        if (rootCauseId !== undefined) {
            if (rootCauseId === null) {
                nextRootCauseId = null;
                nextRootCause = null;
            } else {
                const entry = await resolveMasterEntry(client, 'root_cause', rootCauseId, current.device_type);
                nextRootCauseId = entry.id;
                nextRootCause = entry.name;
            }
        }

        let nextResolutionId = current.resolution_id;
        let nextResolution = oldResolution;
        if (resolutionId !== undefined) {
            if (resolutionId === null) {
                nextResolutionId = null;
                nextResolution = null;
            } else {
                const entry = await resolveMasterEntry(client, 'resolution', resolutionId, current.device_type);
                nextResolutionId = entry.id;
                nextResolution = entry.name;
            }
        }

        // Optional free-text note. Same undefined/null contract as the ids, and
        // stored in rca_comment rather than the existing `comments` column so an
        // RCA save cannot overwrite a status-change comment.
        let nextComment = oldComment;
        if (comment !== undefined) {
            const trimmed = typeof comment === 'string' ? comment.trim() : comment;
            nextComment = (trimmed === null || trimmed === '') ? null : trimmed;
        }

        // Applied to every sibling, matching how status and the other tracked
        // fields fan out across a thread.
        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        const updateResult = await client.query(
            `UPDATE support.support_tickets
             SET root_cause_id = $1, root_cause = $2,
                 resolution_id = $3, resolution_applied = $4,
                 rca_comment = $5,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ANY($6::int[])
             RETURNING *`,
            [nextRootCauseId, nextRootCause, nextResolutionId, nextResolution,
             nextComment, siblingIds]
        );

        // Root cause, resolution and the note are one editorial act, so they get
        // ONE timeline row rather than three — saving all three at once used to
        // produce three consecutive entries saying the same thing. Each side is
        // summarised into a single line so changed_from -> changed_to still
        // reads as a before/after.
        const summarise = (rootCause, resolution, note) => {
            const parts = [];
            if (rootCause) parts.push(`Root Cause: ${rootCause}`);
            if (resolution) parts.push(`Resolution: ${resolution}`);
            if (note) parts.push(`Note: ${note}`);
            return parts.length ? parts.join(' | ') : null;
        };

        const changed = oldRootCause !== nextRootCause
            || oldResolution !== nextResolution
            || oldComment !== nextComment;

        if (changed) {
            await logTicketTimeline({
                ticketIds: siblingIds,
                action: SUPPORT_TICKET_ACTION_TYPE.ROOT_CAUSE_RESOLUTION_UPDATED,
                changedFrom: summarise(oldRootCause, oldResolution, oldComment),
                changedTo: summarise(nextRootCause, nextResolution, nextComment),
                changedBy,
                changedById,
                source,
            }, client);
        }

        await client.query('COMMIT');
        return updateResult.rows.find(r => r.id === ticketId) || updateResult.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket root cause:', error);
        throw error;
    } finally {
        client.release();
    }
};

// Request or revoke field support on a ticket.
//
// Field support is its own state on the ticket — support_tickets.field_support
// with field_support_at holding when the request began. It is NOT a tag: the
// tags array is for ordinary user-managed tags, and the two are handled
// independently. The flag locks the ticket's status and pauses SLA accrual
// (see getSlaTagsByTicketId, which reads field_support_at directly).
//
// `enable` true adds the tag, false removes it. The optional `comment` is what
// the field team needs to do (on request) or why the request is being closed
// (on revoke); it is recorded on the timeline, not on the ticket, since it
// describes the event rather than the ticket's current state.
export const setTicketFieldSupport = async (
    ticketId,
    { enable, comment },
    changedBy = 'System',
    changedById = null,
    source = 'API'
) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const currentResult = await client.query(
            `SELECT field_support, field_support_at, status
             FROM support.support_tickets WHERE id = $1 FOR UPDATE`,
            [ticketId]
        );
        if (currentResult.rows.length === 0) {
            throw new Error(`Ticket with ID ${ticketId} not found`);
        }

        const alreadyHeld = currentResult.rows[0].field_support === true;

        // Re-requesting an active hold would move field_support_at forward,
        // silently extending the SLA pause. Reject instead.
        if (enable && alreadyHeld) {
            throw new Error(`Field support is already requested on ticket ${ticketId}`);
        }
        if (!enable && !alreadyHeld) {
            throw new Error(`Field support is not currently requested on ticket ${ticketId}`);
        }

        const siblings = await getSiblingTickets(ticketId);
        const siblingIds = siblings.map(s => s.id);

        // field_support_at is the instant the hold began — getSlaTagsByTicketId
        // measures deadlines against it, so it is load-bearing for the SLA pause
        // rather than decoration. Cleared on revoke so the clock resumes.
        const updateResult = await client.query(
            `UPDATE support.support_tickets
             SET field_support = $1,
                 field_support_at = CASE WHEN $1 THEN CURRENT_TIMESTAMP ELSE NULL END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ANY($2::int[])
             RETURNING *`,
            [enable, siblingIds]
        );

        await logTicketTimeline({
            ticketIds: siblingIds,
            action: enable
                ? SUPPORT_TICKET_ACTION_TYPE.FIELD_SUPPORT_REQUESTED
                : SUPPORT_TICKET_ACTION_TYPE.FIELD_SUPPORT_CLOSED,
            // The note is the substance of the event; changed_to carries it so
            // the timeline reads as "requested: <what the field team must do>".
            changedFrom: null,
            changedTo: comment ? String(comment).trim() : null,
            changedBy,
            changedById,
            source,
        }, client);

        await client.query('COMMIT');

        const updated = updateResult.rows.find(r => r.id === ticketId) || updateResult.rows[0];
        return { ...updated, field_support: enable, comment: comment || null };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating ticket field support:', error);
        throw error;
    } finally {
        client.release();
    }
};
