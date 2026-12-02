import { logger } from '../../interfaces/logger.js';
import { readDashboardFilters, buildRootCauseReport, DrilldownError } from '../../utils/support-dashboard-drilldown.js';
import { parseTimestampsInDB } from '../../interfaces/db/support/support_tickets.js';
import { loadFilteredTickets } from './support_dashboard.js';

// GET /api/support/getRootCauseResolutionReport
//
// Feeds the dashboard's "Root Cause & Resolution" panel: two independent bar
// lists — how often each root cause was recorded, and how often each
// resolution was applied — over closed Bug tickets.
//
// Built from the same filtered ticket list as getDashboardReport, so it takes
// the dashboard's global filter (range | startDate + endDate, status,
// priority, sla, farmId / farm, pondId, productType, category, assignee,
// raisedBy) and its bars always match the rootCause / resolution drill-downs
// of getDashboardTickets. A status / category filter narrows the closed-Bug
// scope further (e.g. status=open leaves nothing).
//
// Query, besides the global filter:
//   product_type   the product type picked in the panel (raw device_type;
//                  omit for all types combined)
//   with_product_types=true  also return the product-type list with its counts
//
// Older params, still honoured as before for clients built against them:
//   farm_id                 same as farmId
//   start_date, end_date    any date / timestamp Postgres accepts, read in the
//                           DB session time zone; raised_at >= start_date and
//                           <= end_date. They narrow the bars only, not the
//                           product-type list.
// The response keeps its original `filters` object; the global filter it
// applied is echoed as `appliedFilters`, as on the other dashboard endpoints.
export const getRootCauseResolutionReport = async (request, response) => {
    try {
        const q = request.query;
        const filters = readDashboardFilters({ ...q, farmId: q.farmId || q.farm_id });

        let from, to;
        try {
            [from, to] = await parseTimestampsInDB(q.start_date, q.end_date);
        } catch {
            return response.status(400).send({ status: 'error', message: 'start_date / end_date must be valid dates' });
        }

        const tickets = await loadFilteredTickets(filters);
        const inLegacyRange = tickets.filter(t => {
            const raised = new Date(t.raised_at);
            return (!from || raised >= from) && (!to || raised <= to);
        });
        const report = buildRootCauseReport(inLegacyRange, q, {
            withProductTypes: q.with_product_types === 'true',
            productTypeTickets: tickets,
        });
        const { product_type, ...lists } = report;

        response.status(200).send({
            status: 'success',
            filters: {
                product_type,
                status: q.status || 'closed',
                category: q.category || 'Bug',
                farm_id: q.farm_id || null,
                start_date: q.start_date || null,
                end_date: q.end_date || null,
            },
            appliedFilters: filters,
            ...lists,
        });
    } catch (error) {
        if (error instanceof DrilldownError) return response.status(400).send({ status: 'error', message: error.message });
        logger.error(error.message);
        response.status(500).send({
            status: 'error',
            message: 'Internal server error while fetching the root cause and resolution report',
        });
    }
};
