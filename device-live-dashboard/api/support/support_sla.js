import { logger } from '../../interfaces/logger.js';
import {
    getAckSlaByAssignee,
    getEstimationByAssignee,
} from '../../interfaces/db/support/support_sla.js';

const compliancePct = (withinSla, total) =>
    total > 0 ? Math.round((withinSla / total) * 1000) / 10 : 0;

const bucket = (total, withinSla, breached) => ({
    total,
    withinSla,
    breached,
    compliancePct: compliancePct(withinSla, total),
});

const addBuckets = (a, b) => bucket(
    a.total    + b.total,
    a.withinSla + b.withinSla,
    a.breached + b.breached,
);

// GET /api/support/getAckSlaReport
// Returns per-assignee SLA compliance for all currently-open tickets
// (status != CLOSED). "critical" bucket in the response now represents
// SUPER CRITICAL tickets (15-min ack SLA); the "normal" bucket covers
// everything else, including the now-demoted CRITICAL priority.
export const getAckSlaReport = async (req, res) => {
    try {
        const rows = await getAckSlaByAssignee();

        const assignees = rows.map(r => {
            const critical = bucket(
                Number(r.criticalTotal    || 0),
                Number(r.criticalAckInSla || 0),
                Number(r.criticalBreached || 0),
            );
            const normal = bucket(
                Number(r.normalTotal    || 0),
                Number(r.normalAckInSla || 0),
                Number(r.normalBreached || 0),
            );
            return {
                assigneeId:   r.assigneeId || null,
                assigneeName: r.assigneeName || 'Unknown',
                critical,
                normal,
                overall: addBuckets(critical, normal),
            };
        }).sort((a, b) => b.overall.total - a.overall.total
                       || a.assigneeName.localeCompare(b.assigneeName));

        const sumBucket = (key) => assignees.reduce(
            (acc, a) => addBuckets(acc, a[key]),
            bucket(0, 0, 0),
        );
        const criticalTotals = sumBucket('critical');
        const normalTotals   = sumBucket('normal');

        return res.status(200).json({
            status: 'success',
            summary: {
                critical: criticalTotals,
                normal:   normalTotals,
                overall:  addBuckets(criticalTotals, normalTotals),
            },
            assignees,
        });
    } catch (err) {
        logger.error(`getAckSlaReport failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// GET /api/support/getEstimationReport
// Per-assignee estimation-date tracking for currently-open tickets
// (status != CLOSED) that have a non-null estimation_date.
export const getEstimationReport = async (req, res) => {
    try {
        const rows = await getEstimationByAssignee();

        const assignees = rows.map(r => ({
            assigneeId:        r.assigneeId || null,
            assigneeName:      r.assigneeName || 'Unknown',
            totalWithEstimate: Number(r.totalWithEstimate || 0),
            openOverdue:       Number(r.openOverdue       || 0),
            openOnTrack:       Number(r.openOnTrack       || 0),
        })).sort((a, b) => b.totalWithEstimate - a.totalWithEstimate
                        || a.assigneeName.localeCompare(b.assigneeName));

        const sumKey = (k) => assignees.reduce((s, a) => s + a[k], 0);
        const summary = {
            totalWithEstimate: sumKey('totalWithEstimate'),
            openOverdue:       sumKey('openOverdue'),
            openOnTrack:       sumKey('openOnTrack'),
        };

        return res.status(200).json({
            status: 'success',
            summary,
            assignees,
        });
    } catch (err) {
        logger.error(`getEstimationReport failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};
