
import 'dotenv/config';
import { pool } from '../../interfaces/db/db_context.js';
import { logger } from '../../interfaces/logger.js';
import { formatInTimeZone } from 'date-fns-tz';
import fetch from 'node-fetch';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

const QUICKCHART_URL = 'https://quickchart.io/chart';
const CONVERT_URL = 'https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png';

// Helper to get date series
const getDateSeries = (startDate, endDate, timezone) => {
    const dates = [];
    let currentDate = new Date(startDate);
    while (currentDate <= endDate) {
        dates.push(formatInTimeZone(currentDate, timezone, 'yyyy-MM-dd'));
        currentDate.setDate(currentDate.getDate() + 1);
    }
    return dates;
};

export const generateSupportTicketDailyReport = async ({ timezone = 'UTC', targetDate = null, forceSend = false } = {}) => {
    try {
        logger.info(`Starting Global Support Ticket Daily Report (UTC based)...`);

        // 1. Determine Date Range
        // Report for "Today" usually means data up to yesterday, or up to "Now". 
        // User said: "17feb report should be data of 16Feb".
        // So if running on 17th, we want data ending 16th.

        const now = new Date();
        let reportRunDate;
        if (targetDate) {
            reportRunDate = new Date(targetDate);
        } else {
            // If no targetDate provided, use yesterday
            reportRunDate = new Date(now);
            reportRunDate.setDate(reportRunDate.getDate() - 1);
        }

        // End date is the report run date
        const endDate = new Date(reportRunDate);

        // Start date is 6 days before Today (7 days total, including today)
        const startDate = new Date(endDate);
        startDate.setDate(startDate.getDate() - 6);

        const endDateStr = formatInTimeZone(endDate, 'UTC', 'yyyy-MM-dd');
        const startDateStr = formatInTimeZone(startDate, 'UTC', 'yyyy-MM-dd');
        const endDateDisplay = formatInTimeZone(endDate, 'UTC', 'dd-MM-yyyy');
        const startDateDisplay = formatInTimeZone(startDate, 'UTC', 'dd-MM-yyyy');
        const reportDateDisplay = formatInTimeZone(reportRunDate, 'UTC', 'dd MMM yyyy');
        const dataEndDateDisplay = formatInTimeZone(endDate, 'UTC', 'dd MMM');

        logger.info(`Report Run Date (UTC): ${reportDateDisplay}`);
        logger.info(`Data Period (UTC): ${startDateStr} to ${endDateStr}`);

        // 2. Fetch Data
        const client = await pool.connect();
        let reportData = {};
        const EXCLUDE_CATEGORIES = (alias = '') => {
            const col = alias ? `${alias}.category` : 'category';
            return `AND LOWER(COALESCE(${col}, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')`;
        };

        try {
            // A. Summary Stats (Current Snapshot as of now, or for the data period? Usually snapshot is real-time)
            // But "Created Today" in the header refers to the "Data End Date" (16th Feb).

            const summaryQuery = `
                SELECT
                    -- Total and Closed: include ALL categories
                    COUNT(*) as total_period,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'CLOSED') as count_closed,

                    -- Open/InProgress/Acknowledged: exclude unassigned + excluded categories
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'OPEN' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug') AND ta.ticket_id IS NOT NULL) as count_open,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'INPROGRESS' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug') AND ta.ticket_id IS NOT NULL) as count_inprogress,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'ACKNOWLEDGED' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug') AND ta.ticket_id IS NOT NULL) as count_acknowledged,

                    -- Critical Section
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')) as critical_total,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL' AND UPPER(t.status) != 'CLOSED' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')) as critical_open,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL' AND UPPER(t.status) = 'CLOSED' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')) as critical_closed,

                    -- Aging Metrics
                    COUNT(*) FILTER (WHERE UPPER(t.status) != 'CLOSED' AND t.raised_at < $1::date - INTERVAL '7 days' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')) as open_gt_7d,
                    COUNT(*) FILTER (WHERE UPPER(t.status) != 'CLOSED' AND t.raised_at < $1::date - INTERVAL '2 days' AND LOWER(COALESCE(t.category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')) as open_gt_2d,

                    -- Today Metrics
                    COUNT(*) FILTER (WHERE (t.raised_at AT TIME ZONE 'UTC')::date = $1::date) as today_raised,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'CLOSED' AND (t.resolved_at AT TIME ZONE 'UTC')::date = $1::date) as today_closed,
                    COUNT(*) FILTER (WHERE (t.resolved_at AT TIME ZONE 'UTC')::date = $1::date OR UPPER(t.status) != 'CLOSED') as today_total

                FROM support.support_tickets t
                LEFT JOIN (
                    SELECT DISTINCT ticket_id
                    FROM support.support_ticket_assignees
                    WHERE releaved_at IS NULL AND user_name IS NOT NULL
                ) ta ON ta.ticket_id = t.id
                WHERE (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
            `;
            const summaryRes = await client.query(summaryQuery, [endDateStr]);
            reportData.summary = summaryRes.rows[0];

            // Debug: List backlog tickets (open > 2 days)
            const backlogQuery = `
                SELECT
                    t.id,
                    t.status,
                    t.priority,
                    t.device_type,
                    t.farm_name,
                    t.pond_name,
                    t.device_name,
                    t.raised_by,
                    t.raised_at,
                    ($1::date - (t.raised_at AT TIME ZONE 'UTC')::date) as days_open
                FROM support.support_tickets t
                WHERE UPPER(t.status) != 'CLOSED'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND t.raised_at < $1::date - INTERVAL '2 days'
                    ${EXCLUDE_CATEGORIES('t')}
                ORDER BY t.raised_at ASC
            `;
            const backlogRes = await client.query(backlogQuery, [endDateStr]);
            console.log(`\n--- BACKLOG TICKETS (Open > 2 Days): ${backlogRes.rows.length} tickets ---`);
            backlogRes.rows.forEach(r => {
                const marker = r.days_open >= 7 ? '🔴 7d+' : '🟡 2d+';
                console.log(`${marker} | Ticket #${r.id} | ${r.status} | ${r.priority || '-'} | ${r.device_type || '-'} | ${r.farm_name} > ${r.pond_name} > ${r.device_name} | raised_by: ${r.raised_by} | ${r.days_open}d open`);
            });

            // WhatsApp Specific: Today's detailed metrics
            // We want Total = Closed + Open + InProgress + Acknowledged
            // Logic: Include all tickets either raised today OR resolved today.
            const todayStatsQuery = `
                WITH activity AS (
                    SELECT 
                        id, 
                        status, 
                        (raised_at AT TIME ZONE 'UTC')::date = $1::date as raised_today,
                        (resolved_at AT TIME ZONE 'UTC')::date = $1::date as resolved_today
                    FROM support.support_tickets
                    WHERE ((raised_at AT TIME ZONE 'UTC')::date = $1::date
                       OR (resolved_at AT TIME ZONE 'UTC')::date = $1::date)
                    ${EXCLUDE_CATEGORIES()}
                )
                SELECT
                    COUNT(*) as total,
                    COUNT(*) FILTER (WHERE raised_today AND UPPER(status) = 'OPEN') as open,
                    COUNT(*) FILTER (WHERE raised_today AND UPPER(status) = 'INPROGRESS') as inprogress,
                    COUNT(*) FILTER (WHERE raised_today AND UPPER(status) = 'ACKNOWLEDGED') as acknowledged,
                    -- Closed includes tickets resolved today OR tickets raised today that are now closed
                    COUNT(*) FILTER (WHERE resolved_today OR (raised_today AND UPPER(status) = 'CLOSED')) as closed
                FROM activity
            `;
            const todayStatsRes = await client.query(todayStatsQuery, [endDateStr]);
            reportData.todayStats = todayStatsRes.rows[0];

            // Today's Top items for WhatsApp
            const todayFarm = await client.query(`SELECT farm_name, COUNT(*) FROM support.support_tickets WHERE (raised_at AT TIME ZONE 'UTC')::date = $1::date ${EXCLUDE_CATEGORIES()} GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, [endDateStr]);
            const todayPond = await client.query(`SELECT pond_name, farm_name, COUNT(*) FROM support.support_tickets WHERE (raised_at AT TIME ZONE 'UTC')::date = $1::date ${EXCLUDE_CATEGORIES()} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 1`, [endDateStr]);
            const todayIssue = await client.query(`SELECT device_type, COUNT(*) FROM support.support_tickets WHERE (raised_at AT TIME ZONE 'UTC')::date = $1::date ${EXCLUDE_CATEGORIES()} GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, [endDateStr]);
            const todayAssignee = await client.query(`SELECT ta.user_name, COUNT(*) FROM support.support_tickets t JOIN support.support_ticket_assignees ta ON t.id = ta.ticket_id WHERE (t.raised_at AT TIME ZONE 'UTC')::date = $1::date AND ta.releaved_at IS NULL ${EXCLUDE_CATEGORIES('t')} GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, [endDateStr]);

            reportData.todayTops = {
                farm: todayFarm.rows[0]?.farm_name || 'N/A',
                farm_count: todayFarm.rows[0]?.count || 0,
                pond: todayPond.rows[0] ? `${todayPond.rows[0].pond_name} (${todayPond.rows[0].farm_name})` : 'N/A',
                pond_count: todayPond.rows[0]?.count || 0,
                category: todayIssue.rows[0]?.device_type || 'N/A',
                category_count: todayIssue.rows[0]?.count || 0,
                assignee: todayAssignee.rows[0]?.user_name || 'N/A',
                assignee_count: todayAssignee.rows[0]?.count || 0
            };

            // Adjust Total to match the sum of statuses if needed, or use the COUNT(*) from the OR condition
            // logic: If I filter by "Open OR Created Recently", the Total is the sum of those.
            // This seems fair for a "Weekly Snapshot".

            // B. Chart 1: Tickets Created Last 7 Days (Stacked by Current Status)
            const createdQuery = `
                SELECT
                    DATE(raised_at AT TIME ZONE 'UTC')::text as date,
                    COUNT(*) FILTER (WHERE UPPER(status) IN ('RESOLVED', 'CLOSED')) as closed,
                    COUNT(*) FILTER (WHERE UPPER(status) NOT IN ('RESOLVED', 'CLOSED') AND priority != 'CRITICAL') as still_open,
                    COUNT(*) FILTER (WHERE UPPER(status) NOT IN ('RESOLVED', 'CLOSED') AND priority = 'CRITICAL') as critical_open
                FROM support.support_tickets
                WHERE DATE(raised_at AT TIME ZONE 'UTC') BETWEEN $1::date AND $2::date
                AND LOWER(COALESCE(category, '')) NOT IN ('feature', 'enhancement', 'documentation', 'bug')
                GROUP BY 1
                ORDER BY 1
            `;
            const createdRes = await client.query(createdQuery, [startDateStr, endDateStr]);
            reportData.createdTrend = createdRes.rows;

            // Fil missing dates with 0
            const dateSeries = getDateSeries(startDate, endDate, timezone);
            const filledCreatedTrend = dateSeries.map(date => {
                const found = reportData.createdTrend.find(r => r.date === date);
                return found || { date, closed: 0, still_open: 0, critical_open: 0 };
            });
            reportData.createdTrend = filledCreatedTrend;

            // C. Filters for Backlog Breakdown
            const assigneeFilter = `
                FROM support.support_tickets t
                INNER JOIN support.support_ticket_assignees ta ON t.id = ta.ticket_id AND ta.releaved_at IS NULL AND ta.user_name IS NOT NULL
                WHERE UPPER(t.status) NOT IN ('RESOLVED', 'CLOSED') AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                ${EXCLUDE_CATEGORIES('t')}
            `;

            const generalOverallFilter = `
                FROM support.support_tickets t
                WHERE UPPER(t.status) NOT IN ('RESOLVED', 'CLOSED') AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                ${EXCLUDE_CATEGORIES('t')}
            `;

            // Chart 2: Assigned (Open - 7 Days)
            const assignedQuery = `
                SELECT
                    COALESCE(ta.user_name, 'Unassigned') as assignee,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'OPEN' AND t.priority != 'CRITICAL') as open_normal,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL') as open_critical,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'INPROGRESS') as inprogress,
                    COUNT(*) FILTER (WHERE UPPER(t.status) = 'ACKNOWLEDGED') as acknowledged,
                    COUNT(*) as total
                ${assigneeFilter}
                GROUP BY 1
                ORDER BY 5 DESC
                LIMIT 10
            `;
            const assignedRes = await client.query(assignedQuery, [endDateStr]);
            reportData.assigned = assignedRes.rows;

            // Chart 3: Farm Wise (Overall up to target date)
            const farmQuery = `
                SELECT
                    CASE
                        WHEN t.farm_name IS NULL OR TRIM(t.farm_name) = '' OR LOWER(t.farm_name) LIKE '%unknown%'
                        THEN 'General'
                        ELSE t.farm_name
                    END as farm_name,
                    COUNT(*) FILTER (WHERE t.priority != 'CRITICAL') as open_normal,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL') as open_critical,
                    COUNT(*) as total
                ${generalOverallFilter}
                GROUP BY 1
                ORDER BY 4 DESC
                LIMIT 10
            `;
            const farmRes = await client.query(farmQuery, [endDateStr]);
            reportData.farm = farmRes.rows;

            // Chart 4: Issue Type (Overall up to target date)
            const issueQuery = `
                SELECT 
                    COALESCE(t.device_type, 'General') as issue_type,
                    COUNT(*) FILTER (WHERE t.priority != 'CRITICAL') as open_normal,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL') as open_critical,
                    COUNT(*) as total
                ${generalOverallFilter}
                GROUP BY 1
                ORDER BY 4 DESC
                LIMIT 10
            `;
            const issueRes = await client.query(issueQuery, [endDateStr]);
            reportData.issue = issueRes.rows;

            // Chart 8: Category Wise (exclude only CLOSED, include RESOLVED)
            const categoryQuery = `
                SELECT
                    t.category,
                    COUNT(*) FILTER (WHERE t.priority != 'CRITICAL') as open_normal,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL') as open_critical,
                    COUNT(*) as total
                FROM support.support_tickets t
                WHERE UPPER(t.status) != 'CLOSED'
                AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                AND t.category IS NOT NULL AND t.category != ''
                GROUP BY 1
                ORDER BY 4 DESC
                LIMIT 10
            `;
            const categoryRes = await client.query(categoryQuery, [endDateStr]);
            reportData.category = categoryRes.rows;
            console.log(`[Category] ${categoryRes.rows.length} categories found:`, categoryRes.rows.map(r => `${r.category} (open: ${r.open_normal}, critical: ${r.open_critical}, total: ${r.total})`));

            // E. Pond Wise (Overall up to target date)
            const pondQuery = `
                SELECT 
                    COALESCE(t.pond_name, 'Unknown') as pond_name,
                    COALESCE(t.farm_name, 'Unknown') as farm_name,
                    COUNT(*) FILTER (WHERE t.priority != 'CRITICAL') as open_normal,
                    COUNT(*) FILTER (WHERE t.priority = 'CRITICAL') as open_critical,
                    COUNT(*) as total
                ${generalOverallFilter}
                GROUP BY 1, 2
                ORDER BY 5 DESC
                LIMIT 5
            `;
            const pondRes = await client.query(pondQuery, [endDateStr]);
            reportData.ponds = pondRes.rows;

            // Acknowledgment Time Analysis (in seconds for precision, convert to hours for display)
            const ackTimeQuery = `
                SELECT
                    ROUND(MIN(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as min_ack_seconds,
                    ROUND(MAX(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as max_ack_seconds,
                    ROUND(AVG(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as avg_ack_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE ssh.new_status = 'acknowledged'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
            `;
            const ackTimeRes = await client.query(ackTimeQuery, [endDateStr]);
            reportData.ackTime = ackTimeRes.rows[0] || { min_ack_seconds: 0, max_ack_seconds: 0, avg_ack_seconds: 0 };
            logger.info(`Ack Time Raw: min=${reportData.ackTime.min_ack_seconds}s, avg=${reportData.ackTime.avg_ack_seconds}s, max=${reportData.ackTime.max_ack_seconds}s`);

            // Close Time Analysis (time from raised_at to closed changed_at in status history)
            const closeTimeQuery = `
                SELECT
                    ROUND(MIN(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as min_close_seconds,
                    ROUND(MAX(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as max_close_seconds,
                    ROUND(AVG(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)))) as avg_close_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE LOWER(ssh.new_status) = 'closed'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
            `;
            const closeTimeRes = await client.query(closeTimeQuery, [endDateStr]);
            reportData.closeTime = closeTimeRes.rows[0] || { min_close_seconds: 0, max_close_seconds: 0, avg_close_seconds: 0 };
            logger.info(`Close Time Raw: min=${reportData.closeTime.min_close_seconds}s, avg=${reportData.closeTime.avg_close_seconds}s, max=${reportData.closeTime.max_close_seconds}s`);

            // Debug: find tickets with min and max ack time
            const ackTimeTicketsQuery = `
                (SELECT
                    t.id as ticket_id,
                    t.device_name,
                    t.farm_name,
                    t.pond_name,
                    t.raised_by,
                    t.raised_at,
                    ssh.changed_at as ack_at,
                    ssh.changed_by as ack_by,
                    ROUND(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))) as ack_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE ssh.new_status = 'acknowledged'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
                ORDER BY EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) ASC
                LIMIT 3)
                UNION ALL
                (SELECT
                    t.id as ticket_id,
                    t.device_name,
                    t.farm_name,
                    t.pond_name,
                    t.raised_by,
                    t.raised_at,
                    ssh.changed_at as ack_at,
                    ssh.changed_by as ack_by,
                    ROUND(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))) as ack_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE ssh.new_status = 'acknowledged'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
                ORDER BY EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) DESC
                LIMIT 3)
            `;
            const ackTimeTicketsRes = await client.query(ackTimeTicketsQuery, [endDateStr]);
            console.log('\n--- ACK TIME TICKETS (3 fastest + 3 slowest) ---');
            ackTimeTicketsRes.rows.forEach(r => {
                const dur = r.ack_seconds < 3600 ? `${Math.round(r.ack_seconds / 60)}m` : r.ack_seconds < 86400 ? `${Math.round(r.ack_seconds / 3600)}h` : `${Math.round(r.ack_seconds / 86400)}d`;
                console.log(`Ticket #${r.ticket_id} | ${r.farm_name} > ${r.pond_name} > ${r.device_name} | raised_by: ${r.raised_by} | raised_at: ${r.raised_at} | ack_at: ${r.ack_at} | ack_by: ${r.ack_by} | ${r.ack_seconds}s (${dur})`);
            });

            // Debug: find tickets with min and max close time
            const closeTimeTicketsQuery = `
                (SELECT
                    t.id as ticket_id,
                    t.device_name,
                    t.farm_name,
                    t.pond_name,
                    t.raised_by,
                    t.raised_at,
                    ssh.changed_at as closed_at,
                    ssh.changed_by as closed_by,
                    ROUND(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))) as close_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE LOWER(ssh.new_status) = 'closed'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
                ORDER BY EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) ASC
                LIMIT 3)
                UNION ALL
                (SELECT
                    t.id as ticket_id,
                    t.device_name,
                    t.farm_name,
                    t.pond_name,
                    t.raised_by,
                    t.raised_at,
                    ssh.changed_at as closed_at,
                    ssh.changed_by as closed_by,
                    ROUND(EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at))) as close_seconds
                FROM support.support_status_history ssh
                JOIN support.support_tickets t ON ssh.ticket_id = t.id
                WHERE LOWER(ssh.new_status) = 'closed'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    AND EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) > 0
                    ${EXCLUDE_CATEGORIES('t')}
                ORDER BY EXTRACT(EPOCH FROM (ssh.changed_at - t.raised_at)) DESC
                LIMIT 3)
            `;
            const closeTimeTicketsRes = await client.query(closeTimeTicketsQuery, [endDateStr]);
            console.log('\n--- CLOSE TIME TICKETS (3 fastest + 3 slowest) ---');
            closeTimeTicketsRes.rows.forEach(r => {
                const dur = r.close_seconds < 3600 ? `${Math.round(r.close_seconds / 60)}m` : r.close_seconds < 86400 ? `${Math.round(r.close_seconds / 3600)}h` : `${Math.round(r.close_seconds / 86400)}d`;
                console.log(`Ticket #${r.ticket_id} | ${r.farm_name} > ${r.pond_name} > ${r.device_name} | raised_by: ${r.raised_by} | raised_at: ${r.raised_at} | closed_at: ${r.closed_at} | closed_by: ${r.closed_by} | ${r.close_seconds}s (${dur})`);
            });

            // Acknowledged tickets grouped by assignee (for By Assignee chart)
            const ackByAssigneeQuery = `
                SELECT
                    ta.user_name as assignee,
                    COUNT(*) as acknowledged_count
                FROM support.support_tickets t
                INNER JOIN support.support_ticket_assignees ta ON t.id = ta.ticket_id AND ta.releaved_at IS NULL
                WHERE t.status = 'acknowledged'
                    AND (t.raised_at AT TIME ZONE 'UTC')::date <= $1::date
                    ${EXCLUDE_CATEGORIES('t')}
                GROUP BY 1
            `;
            const ackByAssigneeRes = await client.query(ackByAssigneeQuery, [endDateStr]);
            reportData.ackByAssignee = ackByAssigneeRes.rows;

        } finally {
            client.release();
        }

        // 3. Generate Charts Configuration
        // 3. Generate Charts Configuration (Chart.js v3)
        const commonOptions = {
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    align: 'end',
                    labels: { color: '#b4b7bd', font: { size: 10 }, boxWidth: 10, usePointStyle: true }
                },
                title: { display: false }
            },
            layout: {
                padding: {
                    bottom: 10,
                    right: 15
                }
            },
            scales: {
                x: {
                    stacked: true,
                    ticks: { color: '#b4b7bd', font: { size: 9 } },
                    grid: { display: false }
                },
                y: {
                    stacked: true,
                    ticks: { color: '#b4b7bd', font: { size: 9 }, beginAtZero: true, maxTicksLimit: 5, precision: 0 },
                    grid: { color: 'rgba(255, 255, 255, 0.05)', borderColor: 'rgba(255, 255, 255, 0.05)' }
                }
            }
        };

        // Chart 1: Daily Trend (Line Graph)
        // Chart 1: Daily Trend (Line Graph)
        const chart1Config = {
            type: 'line',
            data: {
                labels: reportData.createdTrend.map(d => formatDateLabel(d.date)),
                datasets: [
                    {
                        label: 'Closed',
                        data: reportData.createdTrend.map(d => d.closed),
                        borderColor: '#28c76f',
                        backgroundColor: '#28c76f',
                        fill: false,
                        tension: 0.4,
                        pointRadius: 3
                    },
                    {
                        label: 'Still Open',
                        data: reportData.createdTrend.map(d => d.still_open),
                        borderColor: '#ff9f43',
                        backgroundColor: '#ff9f43',
                        fill: false,
                        tension: 0.4,
                        pointRadius: 3
                    },
                    {
                        label: 'Critical (Open)',
                        data: reportData.createdTrend.map(d => d.critical_open),
                        borderColor: '#ea5455',
                        backgroundColor: '#ea5455',
                        fill: false,
                        tension: 0.4,
                        pointRadius: 3
                    }
                ]
            },
            options: {
                ...commonOptions,
                scales: {
                    x: {
                        ...commonOptions.scales.x,
                        stacked: false
                    },
                    y: {
                        ...commonOptions.scales.y,
                        stacked: false
                    }
                }
            }
        };

        // Chart 2: Assigned (Open) with Acknowledged
        const ackByAssigneeMap = {};
        reportData.ackByAssignee.forEach(d => { ackByAssigneeMap[d.assignee] = parseInt(d.acknowledged_count); });
        console.log('\n--- BY ASSIGNEE: ACKNOWLEDGED ---');
        console.log('Ack by assignee:', ackByAssigneeMap);
        console.log('Mapped to chart:', reportData.assigned.map(d => `${d.assignee}: Open=${d.open_normal}, Critical=${d.open_critical}, Ack=${ackByAssigneeMap[d.assignee] || 0}`));

        const chart2Config = {
            type: 'bar',
            data: {
                labels: reportData.assigned.map(d => d.assignee),
                datasets: [
                    { label: 'Open', data: reportData.assigned.map(d => d.open_normal), backgroundColor: '#7367f0', borderRadius: 4 },
                    { label: 'InProgress', data: reportData.assigned.map(d => parseInt(d.inprogress) || 0), backgroundColor: '#00cfe8', borderRadius: 4 },
                    { label: 'Acknowledged', data: reportData.assigned.map(d => parseInt(d.acknowledged) || 0), backgroundColor: '#ff9f43', borderRadius: 4 }
                ]
            },
            options: { ...commonOptions }
        };

        // Chart 3: Farm Wise (Horizontal)
        const chart3Config = {
            type: 'bar',
            data: {
                labels: reportData.farm.map(d => d.farm_name),
                datasets: [
                    { label: 'Open', data: reportData.farm.map(d => d.open_normal), backgroundColor: '#00cfe8', borderRadius: 4 },
                    { label: 'Critical', data: reportData.farm.map(d => d.open_critical), backgroundColor: '#ea5455', borderRadius: 4 }
                ]
            },
            options: {
                indexAxis: 'y',
                ...commonOptions,
                scales: {
                    x: {
                        ...commonOptions.scales.x, // In v3 horizontal (indexAxis: y), x is the value axis
                        stacked: true,
                        ticks: { color: '#b4b7bd', font: { size: 9 }, beginAtZero: true, precision: 0 },
                        grid: { color: 'rgba(255, 255, 255, 0.05)' }
                    },
                    y: {
                        ...commonOptions.scales.y, // y is the category axis
                        stacked: true,
                        ticks: { color: '#b4b7bd', font: { size: 9 } },
                        grid: { display: false }
                    }
                }
            }
        };

        // Chart 4: Issue Type
        const chart4Config = {
            type: 'bar',
            data: {
                labels: reportData.issue.map(d => d.issue_type),
                datasets: [
                    { label: 'Open', data: reportData.issue.map(d => d.open_normal), backgroundColor: '#28c76f', borderRadius: 4 },
                    { label: 'Critical', data: reportData.issue.map(d => d.open_critical), backgroundColor: '#ea5455', borderRadius: 4 }
                ]
            },
            options: { ...commonOptions }
        };

        // Chart 8: Category Wise
        const chart8Config = {
            type: 'bar',
            data: {
                labels: reportData.category.map(d => d.category),
                datasets: [
                    { label: 'Open', data: reportData.category.map(d => d.open_normal), backgroundColor: '#7367f0', borderRadius: 4, maxBarThickness: 50 },
                    { label: 'Critical', data: reportData.category.map(d => d.open_critical), backgroundColor: '#ea5455', borderRadius: 4, maxBarThickness: 50 }
                ]
            },
            options: {
                ...commonOptions,
                scales: {
                    ...commonOptions.scales,
                    x: {
                        ...commonOptions.scales.x,
                        ticks: { ...commonOptions.scales.x.ticks, maxRotation: 30, minRotation: 0 }
                    }
                }
            }
        };

        // Chart 6: Aging Overview
        const chart6Config = {
            type: 'bar',
            data: {
                labels: ['Total Open', '> 2 Days', '> 7 Days'],
                datasets: [{
                    data: [
                        parseInt(reportData.summary.total_period) - parseInt(reportData.summary.count_closed),
                        parseInt(reportData.summary.open_gt_2d),
                        parseInt(reportData.summary.open_gt_7d)
                    ],
                    backgroundColor: ['#ff9100', '#ea5455', '#444'],
                    borderRadius: 4
                }]
            },
            options: {
                ...commonOptions,
                plugins: { ...commonOptions.plugins, legend: { display: false } },
                scales: {
                    x: {
                        ...commonOptions.scales.x,
                        ticks: { color: '#b4b7bd', font: { size: 10 } },
                        grid: { display: false }
                    },
                    y: {
                        ...commonOptions.scales.y,
                        ticks: { color: '#b4b7bd', font: { size: 10 }, beginAtZero: true, precision: 0 },
                        grid: { color: 'rgba(255, 255, 255, 0.05)' }
                    }
                }
            }
        };

        // Format seconds to human readable for labels
        const formatSeconds = (totalSec) => {
            if (!totalSec || totalSec === 0) return '0s';
            const sec = parseInt(totalSec);
            if (sec < 60) return `${sec}s`;
            const mins = Math.floor(sec / 60);
            if (mins < 60) return `${mins}m`;
            const hrs = Math.floor(mins / 60);
            const remMins = mins % 60;
            if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
            const days = Math.floor(hrs / 24);
            const remHrs = hrs % 24;
            return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
        };

        const ackMinLabel = formatSeconds(parseInt(reportData.ackTime.min_ack_seconds) || 0);
        const ackAvgLabel = formatSeconds(parseInt(reportData.ackTime.avg_ack_seconds) || 0);
        const ackMaxLabel = formatSeconds(parseInt(reportData.ackTime.max_ack_seconds) || 0);

        const closeMinLabel = formatSeconds(parseInt(reportData.closeTime.min_close_seconds) || 0);
        const closeAvgLabel = formatSeconds(parseInt(reportData.closeTime.avg_close_seconds) || 0);
        const closeMaxLabel = formatSeconds(parseInt(reportData.closeTime.max_close_seconds) || 0);

        // Helper URLs
        const getChartUrl = (config) => `${QUICKCHART_URL}?c=${encodeURIComponent(JSON.stringify(config))}&bkg=transparent&w=310&h=240&v=3`;

        const chart1Url = getChartUrl(chart1Config);
        const chart2Url = getChartUrl(chart2Config);
        const chart3Url = getChartUrl(chart3Config);
        const chart4Url = getChartUrl(chart4Config);
        const chart6Url = getChartUrl(chart6Config);
        const chart8Url = getChartUrl(chart8Config);

        // 4. Generate HTML
        const html = `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <style>
                * { box-sizing: border-box; }
                body { 
                    background-color: #10111a; 
                    color: #fff; 
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; 
                    padding: 30px 30px 60px 30px; 
                    margin: 0;
                    width: 1200px; 
                }
                .header-row { margin-bottom: 24px; }
                .title { font-size: 20px; font-weight: 600; margin-bottom: 16px; color: #fff; }
                .summary-bar {
                    display: flex;
                    align-items: center;
                    background-color: #161d31;
                    padding: 12px 16px;
                    border-radius: 8px;
                    border: 1px solid #3b4253;
                    margin-bottom: 24px;
                    flex-wrap: wrap;
                    gap: 12px;
                }
                .summary-label { font-size: 14px; font-weight: 600; color: #fff; margin-right: 8px; }
                .pill {
                    display: inline-flex;
                    align-items: center;
                    padding: 4px 12px;
                    border-radius: 20px;
                    border: 1px solid #3b4253;
                    font-size: 13px;
                    color: #b4b7bd;
                    font-weight: 500;
                    margin-right: 4px;
                    background-color: #1c1e29;
                }
                .pill .val { font-weight: 700; font-size: 15px; color: #fff; margin-right: 6px; }
                .pill.blue { border-color: #00cfe8; } 
                .pill.blue .val { color: #00cfe8; }
                .pill.orange { border-color: #ff9f43; color: #ff9f43; }
                .pill.red { border-color: #ea5455; color: #ea5455; }
                .pill.purple { border-color: #7367f0; color: #7367f0; }
                .pill.red-group { border-color: #ea5455; padding: 4px 16px; display: inline-flex; align-items: center; gap: 8px; }
                .inner-pill {
                    display: inline-flex;
                    align-items: center;
                    padding: 2px 8px;
                    border: 1px solid #ea5455;
                    border-radius: 12px;
                    font-size: 11px;
                    background-color: #10111a;
                    color: #b4b7bd;
                }
                .inner-pill .val { font-size: 12px; margin-right: 4px; color: #fff; }
                .sep { width: 1px; height: 20px; background-color: #3b4253; margin: 0 4px; }
                
                .grid { 
                    display: grid; 
                    grid-template-columns: repeat(3, 1fr); 
                    gap: 16px; 
                    width: 100%;
                }
                .card { 
                    background-color: #1c1e29; 
                    padding: 16px; 
                    border-radius: 12px;
                    border: 1px solid #2d2f3b;
                    overflow: hidden;
                }
                .card-title { 
                    font-size: 13px; 
                    margin-bottom: 12px; 
                    font-weight: 600; 
                    color: #fff;
                }
                .chart-img { 
                    width: 100%; 
                    height: auto; 
                    display: block;
                }
            </style>
        </head>
        <body>
            <div class="header-row">
                <div class="title">AquaExchange – Support Highlights</div>
                <div class="summary-bar">
                    <div class="summary-label">Summary</div>
                    
                    <!-- Total -->
                    <div class="pill blue"><span class="val">${reportData.summary.total_period}</span> Total</div>
                    
                    <!-- Closed -->
                    <div class="pill"><span class="val">${reportData.summary.count_closed}</span> Closed</div>
                    
                    <div class="sep"></div>
                    
                    <!-- Open / InProgress / Acknowledged -->
                    <div class="pill"><span class="val">${reportData.summary.count_open}</span> Open</div>
                    <div class="pill"><span class="val">${reportData.summary.count_inprogress}</span> InProgress</div>
                    <div class="pill"><span class="val">${reportData.summary.count_acknowledged}</span> Acknowledged</div>

                    <div class="sep"></div>

                    <!-- Critical Section (Red Border) -->
                    <div class="pill red-group">
                        <span style="color: #ea5455; font-weight: 700; font-size: 15px;">${reportData.summary.critical_total}</span> <span style="font-size: 13px; color: #b4b7bd; font-weight: 500;">Critical</span>

                        <div class="inner-pill">
                            <span class="val">${reportData.summary.critical_open}</span> Open
                        </div>
                        <div class="inner-pill">
                            <span class="val">${reportData.summary.critical_closed}</span> Closed
                        </div>
                    </div>

                    <div class="sep"></div>

                    <!-- Acknowledgment Time -->
                    <div class="pill purple" style="gap: 8px;">
                        <span style="font-size: 13px; font-weight: 500;">Ack Time</span>
                        <span style="font-size: 11px; color: #28c76f;">Min: ${ackMinLabel}</span>
                        <span style="font-size: 11px; color: #ff9f43;">Avg: ${ackAvgLabel}</span>
                        <span style="font-size: 11px; color: #ea5455;">Max: ${ackMaxLabel}</span>
                    </div>

                    <!-- Close Time -->
                    <div class="pill orange" style="gap: 8px;">
                        <span style="font-size: 13px; font-weight: 500;">Close Time</span>
                        <span style="font-size: 11px; color: #28c76f;">Min: ${closeMinLabel}</span>
                        <span style="font-size: 11px; color: #ff9f43;">Avg: ${closeAvgLabel}</span>
                        <span style="font-size: 11px; color: #ea5455;">Max: ${closeMaxLabel}</span>
                    </div>
                </div>
            </div>

            <div class="grid">
                <div class="card">
                    <div class="card-title">Daily Trend</div>
                    <img src="${chart1Url}" class="chart-img" />
                </div>
                <div class="card">
                    <div class="card-title">By Assignee</div>
                    <img src="${chart2Url}" class="chart-img" />
                </div>
                <div class="card">
                    <div class="card-title">Aging Analysis</div>
                    <img src="${chart6Url}" class="chart-img" />
                </div>
                <div class="card">
                    <div class="card-title">By Farm</div>
                    <img src="${chart3Url}" class="chart-img" />
                </div>
                <div class="card">
                    <div class="card-title">By Category</div>
                    ${reportData.category.length > 0
                        ? `<img src="${chart8Url}" class="chart-img" />`
                        : `<div style="display:flex;align-items:center;justify-content:center;height:200px;color:#b4b7bd;font-size:13px;">No category data</div>`
                    }
                </div>
                <div class="card">
                    <div class="card-title">By Product Type</div>
                    <img src="${chart4Url}" class="chart-img" />
                </div>
            </div>
        </body>
        </html>
        `;

        // 5. Convert HTML to image using new conversion API
        const uploadRes = await fetch(CONVERT_URL, {
            method: 'POST',
            body: JSON.stringify({ html }),
            headers: { 'Content-Type': 'application/json' }
        });
        const uploadData = await uploadRes.json();

        if (!uploadData.dataUrl) {
            throw new Error('Failed to generate report image');
        }

        const imageUrl = uploadData.dataUrl.split(',')[1];
        logger.info(`Report Image generated (length: ${imageUrl.length})`);

        // 6. Send WhatsApp
        // Assuming we send to a specific group. User didn't specify group, but mentioned 
        // "I need to send report in whatsapp". 
        // I will use a placeholder or the default support chat ID if known, or send to the user's number for testing.
        // User's number from previous context: "918374686110@c.us" (Sridhar).
        // Or maybe a group ID is better.
        // I'll stick to the chat_id from previous interactions: 120363198394464522@g.us (from other files) or just log it if unsure.
        // However, user said "send report in whatsapp". I'll send to "120363385750856087@g.us" (Monitoring Alerts?) or similar.
        // Let's use the one from `farm-wise-daily-summary.js` user: "918374686110@c.us" for now as it's safe. 
        // Or "120363307527663673@g.us" (Customer Care group maybe?).
        // I'll use "918374686110@c.us" (User) and maybe a placeholder for the group.

        const topPondStr = reportData.todayTops.pond !== 'N/A' ? `${reportData.todayTops.pond} - ${reportData.todayTops.pond_count} issues` : 'N/A';
        const topFarmStr = reportData.todayTops.farm !== 'N/A' ? `${reportData.todayTops.farm} (${reportData.todayTops.farm_count})` : 'N/A';
        const topCategoryStr = reportData.todayTops.category !== 'N/A' ? `${reportData.todayTops.category} (${reportData.todayTops.category_count})` : 'N/A';
        const topAssigneeStr = reportData.todayTops.assignee !== 'N/A' ? `${reportData.todayTops.assignee} (${reportData.todayTops.assignee_count})` : 'N/A';

        const activeTotal = parseInt(reportData.summary.count_open) + parseInt(reportData.summary.count_inprogress) + parseInt(reportData.summary.count_acknowledged);

        const message = `✨ *SUPPORT SNAPSHOT*\n` +
            `----------------------------\n` +
            `* Total Active: ${activeTotal}\n` +
            `* Open: ${reportData.summary.count_open}\n` +
            `* InProgress: ${reportData.summary.count_inprogress}\n` +
            `* Acknowledged: ${reportData.summary.count_acknowledged}\n` +
            `* Closed (Today): ${reportData.summary.today_closed}\n\n` +
            `⏳ *BACKLOG AGE*\n` +
            `* Open > 2 Days: ${reportData.summary.open_gt_2d}\n` +
            `* Open > 7 Days: ${reportData.summary.open_gt_7d}\n\n` +
            `📍 *TOP (TODAY)*\n` +
            `* Farm: ${topFarmStr}\n` +
            `* Pond: ${!topPondStr || topPondStr === 'N/A' || topPondStr.includes('null') ? '--' : topPondStr}\n` +
            `* Category: ${topCategoryStr}\n` +
            `* Assignee: ${topAssigneeStr}\n\n` +
            `📊 Snapshot: ${endDateDisplay}`;


        const chatIds = process.env.SUPPORT_TICKETS_SUMMARY_PHONE_NUMBERS.split(',').map(id => id.trim());

        // Queued rather than sent here: the consumer spaces sends out per
        // WhatsApp number instead of firing every recipient at once.
        const results = await enqueueWhatsAppMessages(chatIds, {
            provider: 'periskope',
            message,
            media: {
                type: "image",
                url: "",
                filedata: imageUrl,
                filename: `support-snapshot-${endDateStr}.png`
            },
            phone: process.env.PERISKCOPE_NUMBER,
            apiKey: process.env.PERISKCOPE_API_KEY,
            source: 'support-ticket-daily-report'
        });

        const failed = results.filter(r => !r.queued);
        if (failed.length) {
            logger.error(`Periskope support-ticket-report: ${failed.length}/${results.length} not queued (${failed.map(f => f.reason).join('; ')})`);
        } else {
            logger.info(`Periskope support-ticket-report: queued ${results.length} message(s)`);
        }

    } catch (error) {
        logger.error(`Error generating support ticket report: ${error.message}`);
        console.error(error.stack || error);
    }
};

// Helper for date labels
function formatDateLabel(dateStr) {
    const d = new Date(dateStr);
    return new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(d);
}

// generateSupportTicketDailyReport({timezone: 'Asia/Kolkata', targetDate: new Date('2026-04-02')})
//     .then(() => {
//         console.log('\n🎉 Success! Support Ticket Report Generated');
//         process.exit(0);
//     })
//     .catch(err => {
//         console.error('\n💥 Error:', err.message);
//         process.exit(1);
//     });
