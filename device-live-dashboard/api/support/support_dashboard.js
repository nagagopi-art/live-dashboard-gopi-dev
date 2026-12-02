import { logger } from '../../interfaces/logger.js';
import { getSupportTickets as getSupportTicketsFromDB } from '../../interfaces/db/support/support_tickets.js';
import { computeDashboard } from '../../utils/support-dashboard-metrics.js';
import { getSlaTagsByTicketId } from '../../interfaces/db/support/sla_tags.js';
import {
    readDashboardFilters,
    applyDashboardFilters,
    needsSlaTags,
    selectTileTickets,
    DrilldownError,
} from '../../utils/support-dashboard-drilldown.js';
import { enrichSupportTickets } from './support_tickets.js';

// Every ticket the dashboard can see, narrowed by the global filter. The
// sla_tags lookup is a second query, so it only runs when the SLA filter is on.
//   userId   restricts to the user's tickets, as getSupportTickets does on Jazadco
export const loadFilteredTickets = async (filters, { userId } = {}) => {
    let tickets = await getSupportTicketsFromDB({ user_nextvue_id: userId });
    if (needsSlaTags(filters)) {
        const tags = await getSlaTagsByTicketId();
        tickets = tickets.map(t => ({ ...t, sla_tags: tags[t.id] || [] }));
    }
    return applyDashboardFilters(tickets, filters);
};

// GET /api/support/getDashboardReport
// Returns the v2 support dashboard payload — the same JSON the daily PNG cron
// (workers/cron/support-ticket-daily-report-v2.js) feeds into the HTML template.
// Covers KPIs, trend, backlog delta, aging cohort, product types,
// category × assignee matrix, treemap, farms, the 14-day × 6-block heatmap,
// and the snapshot summary used by the WhatsApp text.
//
// Takes the global filter (see readDashboardFilters): range | startDate +
// endDate, status, priority, sla, farmId / farm, pondId, productType, category,
// assignee, raisedBy. Filters narrow the tickets before anything is computed,
// so every panel reflects them. No filters = the original unfiltered report.
//
// Estimation and Acknowledgement SLA panels are intentionally OMITTED — those
// have their own dedicated endpoints:
//   • /api/support/getEstimationReport
//   • /api/support/getAckSlaReport
export const getDashboardReport = async (req, res) => {
    try {
        const filters = readDashboardFilters(req.query);
        const report = computeDashboard(await loadFilteredTickets(filters));
        const { estimation, estG, sla, slaG, ...payload } = report;
        return res.status(200).json({ status: 'success', appliedFilters: filters, ...payload });
    } catch (err) {
        if (err instanceof DrilldownError) return res.status(400).json({ status: 'error', message: err.message });
        logger.error(`getDashboardReport failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// GET /api/support/getDashboardTickets?tile=<tile>&<tile params>&<filters>
// The tickets behind one dashboard tile / chart cell — what a click opens.
// Same global filter as getDashboardReport, so with the same query the list
// length equals the clicked number. Rows have the getSupportTickets shape (sla_tags,
// RCA options), newest first.
//
// Tiles, by dashboard section (names follow the report payload keys):
//   Summary                     total | closed | active (+ priority / status
//                               for CRITICAL, NORMAL and the OPEN / ACK /
//                               IN-PROG boxes) | aged&days=1|7|14
//   Daily Trend                 trend&date=&series=created|closed|backlog
//   Ticket Aging Cohort         cohort&bucket=0-1 day|1-3 days|3-7 days|> 7 days
//                               (+ status for a bar segment)
//   Category × Assignee (All)   matrix
//   Category × Assignee · Critical / · Super Critical
//                               matrixCritical | matrixSuperCritical
//   By Product Type             pts
//   Active Tickets · Category × Assignee   treemap
//   Active tickets · by Farm    farms
//     ↑ these take the clicked cell / bar / segment / total as filters
//       (category, assignee, productType, farm, status)
//   Acknowledgement SLA / Estimation vs Actual / Super Critical · Resolution /
//   Critical · Resolution (last 2 weeks)
//                               ackByWeek | estByWeek | closeSlaSuperByWeek |
//                               closeSlaCritByWeek, optional week=<Monday
//                               YYYY-MM-DD> and result=within|breach|pending
//   Root Cause & Resolution     closedBugs | rootCause&rootCause= |
//                               resolution&resolution=, optional product_type
//                               (raw device_type, as the panel sends it)
//
// A ticket with several assignees counts once per assignee in the matrix /
// weekly panels but appears once here; filter by assignee to match one row.
//
// On Jazadco the list honours the same per-user visibility as getSupportTickets.
export const getDashboardTickets = async (req, res) => {
    try {
        const { tile = '' } = req.query;
        if (!tile) return res.status(400).json({ status: 'error', message: 'tile is required' });
        const filters = readDashboardFilters(req.query);

        const isJazadco = process.env.SERVER_NAME === 'jazadco';
        const filtered = await loadFilteredTickets(filters, { userId: isJazadco ? req.user?.userId : undefined });
        const tickets = selectTileTickets(filtered, tile, req.query);

        return res.status(200).json({
            status: 'success',
            tile,
            appliedFilters: filters,
            count: tickets.length,
            tickets: await enrichSupportTickets(tickets),
        });
    } catch (err) {
        if (err instanceof DrilldownError) return res.status(400).json({ status: 'error', message: err.message });
        logger.error(`getDashboardTickets failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};
