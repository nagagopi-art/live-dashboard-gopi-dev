// Support dashboard metrics — pure JS, no DOM, no DB access.
// Takes raw tickets (output of getSupportTickets()) and returns the report
// shape used by both:
//   - workers/cron/support-ticket-daily-report-v2.js (image render)
//   - api/support/support_dashboard.js (JSON endpoint)
//
// Keep this file's output stable: changes here ripple to both renders.

export const NAME_MAP = {
    'raja reddy ax': 'Raja', 'raja': 'Raja',
    'arun sir ax': 'Arun', 'arun': 'Arun',
    'sridhar': 'Sridhar',
    'satyasri': 'Satya Sri', 'satya sri': 'Satya Sri',
};

export const canon = (n) => {
    if (!n) return null;
    const k = (n || '').trim().toLowerCase();
    if (NAME_MAP[k]) return NAME_MAP[k];
    // Fallback: title-case so case + whitespace variants collapse to a single bucket.
    // Without this, 'pavani' and 'Pavani ' showed as two separate users in the SLA panel.
    return k.split(/\s+/).filter(Boolean)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
};

// NOTE: getSupportTickets() prettifies the raw 'developer_closed' DB status to the
// display string 'Assignee Closed' before it reaches here, so we match that value.
export const sk = (s) => s === 'open' ? 'o' : s === 'acknowledged' ? 'a' : s === 'inprogress' ? 'p' : s === 'Assignee Closed' ? 'd' : 'c';
export const ACTIVE = new Set(['open', 'acknowledged', 'inprogress', 'Assignee Closed']);
export const istShift = (ms) => ms + (5 * 60 + 30) * 60 * 1000;
export const istDateKey = (t) => {
    const d = new Date(istShift(new Date(t).getTime()));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

// ─── Per-ticket rules ───────────────────────────────────────────────────────
// Shared by computeDashboard (counts) and support-dashboard-drilldown.js (the
// tickets behind a tile), so a tile and its click-through can never disagree.

// Days since raised_at.
export const ageDays = (t, now) => (now - new Date(t.raised_at).getTime()) / 86400000;

// Aging-cohort bucket of an active ticket.
export const cohortKeyOf = (t, now) => {
    const d = ageDays(t, now);
    return d < 1 ? '0-1 day' : d < 3 ? '1-3 days' : d < 7 ? '3-7 days' : '> 7 days';
};

// Product type as the panels show it.
export const productOf = (t) => {
    const pt = (t.device_type || 'Unspecified').trim();
    return pt === 'FeederSW, FeederHW' ? 'FeederSW+HW' : pt;
};

// Unique canon-normalised assignee names; [] when the ticket has none.
export const assigneesOf = (t) => {
    const devs = new Set();
    for (const a of (t.assignees || [])) {
        const dev = canon(a?.user_name);
        if (dev) devs.add(dev);
    }
    return [...devs];
};

// Farm name as the Farms panel shows it.
export const farmOf = (t) => {
    let farm = t.farm || t.farm_name || t.customer || t.customer_name ||
               t.account || t.account_name || t.client || t.client_name ||
               t.site || t.site_name || t.organization || t.org_name || t.tenant || null;
    if (!farm && t.user)     farm = t.user.farm || t.user.organization || t.user.account_name || null;
    if (!farm && t.reporter) farm = (typeof t.reporter === 'string') ? t.reporter : (t.reporter.farm || t.reporter.organization || t.reporter.user_name);
    if (!farm) farm = 'Unspecified';
    return String(farm).trim();
};

// Heatmap cell of a ticket: IST day key + 4-hour block index (0-5).
export const heatSlotOf = (t) => {
    const d = new Date(istShift(new Date(t.raised_at).getTime()));
    const day = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    return { day, block: Math.floor(d.getUTCHours() / 4) };
};

// estDateKey: pg-node parses DATE columns at LOCAL-server midnight, so a naive
// getUTC* shifts the calendar date when server TZ != UTC. Format via Intl in IST
// so the result is the actual estimation date regardless of server TZ.
const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
});
const formatIstDate = (d) => {
    const parts = IST_DATE_FMT.formatToParts(d);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
};
export const estDateKey = (val) => {
    if (!val) return null;
    if (typeof val === 'string' && !val.includes('T')) return val.slice(0, 10);
    return formatIstDate(new Date(val));
};

// CRITICAL Estimation-vs-Actual deadline:
//   • Tickets raised in the weekend window (Fri ≥ 10:30 IST → Sun 23:59 IST)
//     get a fixed deadline of next Monday 20:00 IST (end of office hours).
//   • Everything else uses the legacy rule: raised_at + 24h, push +24h if
//     that deadline lands on a Sunday IST.
// Returns an absolute UTC timestamp for direct comparison against closed_at.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
export const criticalEstDeadlineMs = (raisedMs) => {
    const istMs = istShift(raisedMs);
    const d = new Date(istMs);
    const dow = d.getUTCDay();
    const minOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
    const inWeekendWindow =
        (dow === 5 && minOfDay >= 10 * 60 + 30) || // Fri ≥ 10:30 IST
        (dow === 6) ||                              // all of Sat
        (dow === 0);                                // all of Sun
    if (inWeekendWindow) {
        const daysToMon = dow === 5 ? 3 : dow === 6 ? 2 : 1;
        // Mon 20:00 IST expressed as "pretend UTC" then converted to true UTC.
        const monIstAsPretendUtc = Date.UTC(
            d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysToMon, 20, 0, 0
        );
        return monIstAsPretendUtc - IST_OFFSET_MS;
    }
    let deadline = raisedMs + 24 * 3600 * 1000;
    if (new Date(istShift(deadline)).getUTCDay() === 0) deadline += 24 * 3600 * 1000;
    return deadline;
};

// Acknowledgement deadline, as a duration from raised_at (ms). Rules are
// documented at the Acknowledgement SLA section in computeDashboard.
export const ackDeadlineMs = (t) => {
    const raisedMs = new Date(t.raised_at).getTime();
    const istMs = istShift(raisedMs);
    const istD = new Date(istMs);
    const minOfDay = istD.getUTCHours() * 60 + istD.getUTCMinutes();
    if (t.priority === 'SUPER CRITICAL') return 15 * 60 * 1000;

    const dow = istD.getUTCDay(); // 0=Sun, 1=Mon, …, 6=Sat
    const y = istD.getUTCFullYear(), m = istD.getUTCMonth(), d = istD.getUTCDate();

    // Sunday → next Monday 10:30 IST.
    if (dow === 0) {
        return Date.UTC(y, m, d + 1, 10, 30, 0) - istMs;
    }
    // Working-day office hours → 30 min.
    if (minOfDay >= 10 * 60 && minOfDay < 20 * 60) return 30 * 60 * 1000;
    // Working-day before 10:00 → same-day 10:30 IST.
    if (minOfDay < 10 * 60) {
        return Date.UTC(y, m, d, 10, 30, 0) - istMs;
    }
    // Working-day at/after 20:00 → next working-day 10:30 (Sat → Mon, else next day).
    const daysToNext = dow === 6 ? 2 : 1;
    return Date.UTC(y, m, d + daysToNext, 10, 30, 0) - istMs;
};

// Monday key (YYYY-MM-DD) of the IST Mon–Sun week holding `ms`; Sunday rolls
// back into the just-ended Mon–Sat week.
export const istWeekMondayKey = (ms) => {
    if (!Number.isFinite(ms)) return null;
    const istMs = istShift(ms);
    const d = new Date(istMs);
    const dow = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
    const mondayOffset = dow === 0 ? 6 : (dow - 1);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - mondayOffset));
    return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
};

export const addDaysKey = (key, days) => {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

// Resolution SLA of one ticket against a priority's deadline (raised +
// slaSecs, pushed +24h when skipSunday and it lands on a Sunday IST):
//   closed → 'within' | 'breach', bucketed at the close time
//   open   → 'breach' once past the deadline, else 'pending', bucketed at raised
// null when the ticket can't be classified (bad raised_at, closed without a
// resolvedTime). atMs is the instant the weekly panels bucket on.
export const resolutionClassOf = (t, slaSecs, skipSunday, now) => {
    const raisedMs = new Date(t.raised_at).getTime();
    if (!Number.isFinite(raisedMs)) return null;
    let deadline = raisedMs + slaSecs * 1000;
    if (skipSunday && new Date(istShift(deadline)).getUTCDay() === 0) {
        deadline += 24 * 3600 * 1000;
    }
    if (t.status === 'closed') {
        const secs = Number(t.resolvedTime);
        if (!Number.isFinite(secs) || secs <= 0) return null;
        const closedMs = raisedMs + secs * 1000;
        return { cls: closedMs <= deadline ? 'within' : 'breach', atMs: closedMs };
    }
    return { cls: now > deadline ? 'breach' : 'pending', atMs: raisedMs };
};

// SLA per priority, as the Resolution SLA panels use it.
export const RESOLUTION_SLA = {
    'SUPER CRITICAL': { slaSecs: 3 * 3600, skipSunday: false },
    'CRITICAL':       { slaSecs: 24 * 3600, skipSunday: true },
};

// Ack SLA of one ticket for the weekly panel: 'within' | 'breach' | 'pending',
// bucketed at raised_at. null on a bad raised_at.
export const ackClassOf = (t, now) => {
    const raisedMs = new Date(t.raised_at).getTime();
    if (!Number.isFinite(raisedMs)) return null;
    const dl = ackDeadlineMs(t);
    const ackSecs = t.acknowledgedTime != null ? Number(t.acknowledgedTime) : null;
    const ackMs = (ackSecs != null && Number.isFinite(ackSecs)) ? ackSecs * 1000 : null;
    let cls = 'pending';
    if (ackMs != null) cls = ackMs <= dl ? 'within' : 'breach';
    else if ((now - raisedMs) > dl) cls = 'breach';
    return { cls, atMs: raisedMs };
};

// Estimation vs Actual of one CLOSED ticket for the weekly panel: 'within' |
// 'breach', bucketed at the close time. null when it has no estimation_date /
// closed_date or is not closed.
export const estClassOf = (t) => {
    if (t.status !== 'closed') return null;
    const ek = estDateKey(t.estimation_date);
    if (!ek) return null;
    if (!t.closed_date) return null;
    const raisedMs = new Date(t.raised_at).getTime();
    const closedMs = new Date(t.closed_date).getTime();
    if (!Number.isFinite(raisedMs) || !Number.isFinite(closedMs)) return null;

    let onTime;
    if (t.priority === 'SUPER CRITICAL') {
        onTime = closedMs <= raisedMs + 3 * 3600 * 1000;
    } else if (t.priority === 'CRITICAL') {
        onTime = closedMs <= criticalEstDeadlineMs(raisedMs);
    } else {
        const closedKey = istDateKey(t.closed_date);
        if (!closedKey) return null;
        onTime = closedKey <= ek;
    }
    return { cls: onTime ? 'within' : 'breach', atMs: closedMs };
};

export function computeDashboard(raw) {
    const T = raw;
    const NOW = Date.now();
    const cP = T.filter(t => t.priority === 'CRITICAL');
    const nP = T.filter(t => t.priority === 'NORMAL');

    const kpi = {
        total: T.length,
        closed: T.filter(t => t.status === 'closed').length,
        activeO: T.filter(t => t.status === 'open').length,
        activeA: T.filter(t => t.status === 'acknowledged').length,
        activeP: T.filter(t => t.status === 'inprogress').length,
        activeD: T.filter(t => t.status === 'Assignee Closed').length,
        critO: cP.filter(t => t.status === 'open').length,
        critA: cP.filter(t => t.status === 'acknowledged').length,
        critP: cP.filter(t => t.status === 'inprogress').length,
        critD: cP.filter(t => t.status === 'Assignee Closed').length,
        normO: nP.filter(t => t.status === 'open').length,
        normA: nP.filter(t => t.status === 'acknowledged').length,
        normP: nP.filter(t => t.status === 'inprogress').length,
        normD: nP.filter(t => t.status === 'Assignee Closed').length,
        agedOver1:  T.filter(t => ACTIVE.has(t.status) && (NOW - new Date(t.raised_at).getTime()) / 86400000 >= 1).length,
        agedOver7:  T.filter(t => ACTIVE.has(t.status) && (NOW - new Date(t.raised_at).getTime()) / 86400000 >= 7).length,
        agedOver14: T.filter(t => ACTIVE.has(t.status) && (NOW - new Date(t.raised_at).getTime()) / 86400000 >= 14).length,
    };
    kpi.active = kpi.activeO + kpi.activeA + kpi.activeP + kpi.activeD;
    kpi.crit   = kpi.critO + kpi.critA + kpi.critP + kpi.critD;
    kpi.norm   = kpi.normO + kpi.normA + kpi.normP + kpi.normD;

    // Daily Trend (last 30 days IST)
    const todayMs = istShift(NOW);
    const todayD  = new Date(todayMs);
    const days = [];
    for (let i = 29; i >= 0; i--) {
        const d = new Date(Date.UTC(todayD.getUTCFullYear(), todayD.getUTCMonth(), todayD.getUTCDate() - i));
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        days.push(key);
    }
    const createdByDay = {}, closedByDay = {};
    for (const t of T) {
        if (t.raised_at) { const k = istDateKey(t.raised_at); createdByDay[k] = (createdByDay[k] || 0) + 1; }
        if (t.status === 'closed' && t.updated_at) { const k = istDateKey(t.updated_at); closedByDay[k] = (closedByDay[k] || 0) + 1; }
    }
    let cumC = 0, cumX = 0;
    const firstKey = days[0];
    for (const t of T) {
        if (t.raised_at && istDateKey(t.raised_at) < firstKey) cumC++;
        if (t.status === 'closed' && t.updated_at && istDateKey(t.updated_at) < firstKey) cumX++;
    }
    const trend = days.map(k => {
        const cr = createdByDay[k] || 0;
        const cl = closedByDay[k] || 0;
        cumC += cr; cumX += cl;
        return { date: k, created: cr, closed: cl, backlog: cumC - cumX };
    });
    const backlogDelta = trend[trend.length - 1].backlog - trend[0].backlog;

    // Aging Cohort
    const COL = { green: '#22C55E', orange: '#F59E0B', red: '#EF4444' };
    const cohort = {
        '0-1 day':  { o: 0, a: 0, p: 0, d: 0, total: 0, lbl: 'Healthy',    c: COL.green  },
        '1-3 days': { o: 0, a: 0, p: 0, d: 0, total: 0, lbl: 'Watch list', c: COL.orange },
        '3-7 days': { o: 0, a: 0, p: 0, d: 0, total: 0, lbl: 'At risk',    c: '#FBBF24'  },
        '> 7 days': { o: 0, a: 0, p: 0, d: 0, total: 0, lbl: 'Breach',     c: COL.red    },
    };
    const cohortKeys = ['0-1 day', '1-3 days', '3-7 days', '> 7 days'];
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        const k = cohortKeyOf(t, NOW);
        const sf = sk(t.status);
        cohort[k][sf]++; cohort[k].total++;
    }

    // Product Type breakdown
    const ptMap = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        const pt = productOf(t);
        if (!ptMap[pt]) ptMap[pt] = { o: 0, a: 0, p: 0, d: 0, total: 0 };
        ptMap[pt][sk(t.status)]++;
        ptMap[pt].total++;
    }
    const pts = Object.entries(ptMap).map(([n, v]) => ({ name: n, ...v })).sort((a, b) => b.total - a.total);

    // Category × Assignee
    const cats = [...new Set(T.filter(t => ACTIVE.has(t.status)).map(t => t.category))];
    const catTotals = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        catTotals[t.category] = (catTotals[t.category] || 0) + 1;
    }
    cats.sort((a, b) => (catTotals[b] || 0) - (catTotals[a] || 0));

    const devCatMap = {};
    const addToDev = (dev, cat, sf) => {
        if (!devCatMap[dev]) devCatMap[dev] = { total: 0 };
        if (!devCatMap[dev][cat]) devCatMap[dev][cat] = { o: 0, a: 0, p: 0, d: 0, total: 0 };
        devCatMap[dev][cat][sf]++;
        devCatMap[dev][cat].total++;
        devCatMap[dev].total++;
    };
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        const sf = sk(t.status);
        // Resolve unique assignees on this ticket (canon-normalized).
        const devs = new Set();
        for (const a of (t.assignees || [])) {
            const dev = canon(a?.user_name);
            if (dev) devs.add(dev);
        }
        if (devs.size === 0) {
            // Tickets with no assignees were silently dropped from the matrix and treemap,
            // causing the treemap total to be less than KPI active. Bucket them under
            // "Unassigned" so the totals reconcile.
            addToDev('Unassigned', t.category, sf);
        } else {
            for (const dev of devs) addToDev(dev, t.category, sf);
        }
    }
    const matrix = {
        cats,
        devs: Object.entries(devCatMap).map(([n, v]) => ({ name: n, total: v.total, cells: v }))
                    .sort((a, b) => b.total - a.total),
    };

    // Same as `matrix` above but restricted to CRITICAL-priority active tickets.
    const critCats = [...new Set(T.filter(t => ACTIVE.has(t.status) && t.priority === 'CRITICAL').map(t => t.category))];
    const critCatTotals = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status) || t.priority !== 'CRITICAL') continue;
        critCatTotals[t.category] = (critCatTotals[t.category] || 0) + 1;
    }
    critCats.sort((a, b) => (critCatTotals[b] || 0) - (critCatTotals[a] || 0));
    const critDevCatMap = {};
    const addToCritDev = (dev, cat, sf) => {
        if (!critDevCatMap[dev]) critDevCatMap[dev] = { total: 0 };
        if (!critDevCatMap[dev][cat]) critDevCatMap[dev][cat] = { o: 0, a: 0, p: 0, d: 0, total: 0 };
        critDevCatMap[dev][cat][sf]++;
        critDevCatMap[dev][cat].total++;
        critDevCatMap[dev].total++;
    };
    for (const t of T) {
        if (!ACTIVE.has(t.status) || t.priority !== 'CRITICAL') continue;
        const sf = sk(t.status);
        const devs = new Set();
        for (const a of (t.assignees || [])) {
            const dev = canon(a?.user_name);
            if (dev) devs.add(dev);
        }
        if (devs.size === 0) {
            addToCritDev('Unassigned', t.category, sf);
        } else {
            for (const dev of devs) addToCritDev(dev, t.category, sf);
        }
    }
    const matrixCritical = {
        cats: critCats,
        devs: Object.entries(critDevCatMap).map(([n, v]) => ({ name: n, total: v.total, cells: v }))
                    .sort((a, b) => b.total - a.total),
    };

    // Same as `matrix` above but restricted to SUPER CRITICAL-priority active tickets.
    const scCats = [...new Set(T.filter(t => ACTIVE.has(t.status) && t.priority === 'SUPER CRITICAL').map(t => t.category))];
    const scCatTotals = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status) || t.priority !== 'SUPER CRITICAL') continue;
        scCatTotals[t.category] = (scCatTotals[t.category] || 0) + 1;
    }
    scCats.sort((a, b) => (scCatTotals[b] || 0) - (scCatTotals[a] || 0));
    const scDevCatMap = {};
    const addToScDev = (dev, cat, sf) => {
        if (!scDevCatMap[dev]) scDevCatMap[dev] = { total: 0 };
        if (!scDevCatMap[dev][cat]) scDevCatMap[dev][cat] = { o: 0, a: 0, p: 0, d: 0, total: 0 };
        scDevCatMap[dev][cat][sf]++;
        scDevCatMap[dev][cat].total++;
        scDevCatMap[dev].total++;
    };
    for (const t of T) {
        if (!ACTIVE.has(t.status) || t.priority !== 'SUPER CRITICAL') continue;
        const sf = sk(t.status);
        const devs = new Set();
        for (const a of (t.assignees || [])) {
            const dev = canon(a?.user_name);
            if (dev) devs.add(dev);
        }
        if (devs.size === 0) {
            addToScDev('Unassigned', t.category, sf);
        } else {
            for (const dev of devs) addToScDev(dev, t.category, sf);
        }
    }
    const matrixSuperCritical = {
        cats: scCats,
        devs: Object.entries(scDevCatMap).map(([n, v]) => ({ name: n, total: v.total, cells: v }))
                    .sort((a, b) => b.total - a.total),
    };

    // Estimation vs Actual — CLOSED tickets that had an estimation_date.
    // Classification is priority-aware (UNCHANGED from the original panel):
    //   • SUPER CRITICAL → on-time if closed within 3 hours of raised_at.
    //   • CRITICAL       → on-time if closed within 24h of raised_at; if the
    //                       deadline lands on Sunday IST, push it +24h.
    //   • Other (NORMAL) → on-time if closed IST-date <= estimation_date.
    // NOTE: the weekend carve-out in criticalEstDeadlineMs() below is used ONLY
    // by the new weekly panel (estByWeek), so this existing panel is unaffected.
    // closed_date comes from the support_tickets query (MIN changed_at where new_status='closed').
    // estDateKey / criticalEstDeadlineMs live at module scope.
    const estByDev = {};
    for (const t of T) {
        if (t.status !== 'closed') continue;
        const ek = estDateKey(t.estimation_date);
        if (!ek) continue;
        if (!t.closed_date) continue;

        const raisedMs = new Date(t.raised_at).getTime();
        const closedMs = new Date(t.closed_date).getTime();
        if (!Number.isFinite(raisedMs) || !Number.isFinite(closedMs)) continue;

        let onTime;
        if (t.priority === 'SUPER CRITICAL') {
            onTime = closedMs <= raisedMs + 3 * 3600 * 1000;
        } else if (t.priority === 'CRITICAL') {
            // Original rule (unchanged): raised_at + 24h, push +24h if it lands on Sunday IST.
            let deadline = raisedMs + 24 * 3600 * 1000;
            if (new Date(istShift(deadline)).getUTCDay() === 0) deadline += 24 * 3600 * 1000;
            onTime = closedMs <= deadline;
        } else {
            const closedKey = istDateKey(t.closed_date);
            if (!closedKey) continue;
            onTime = closedKey <= ek;
        }

        for (const a of (t.assignees || [])) {
            const dev = canon(a.user_name);
            if (!dev) continue;
            if (!estByDev[dev]) estByDev[dev] = { onTime: 0, late: 0, total: 0 };
            estByDev[dev].total++;
            if (onTime) estByDev[dev].onTime++; else estByDev[dev].late++;
        }
    }
    const estimation = Object.entries(estByDev).map(([n, v]) => ({
        name: n, ...v, rate: v.total ? +((v.onTime / v.total) * 100).toFixed(1) : 0,
    })).sort((a, b) => (b.rate - a.rate) || (b.total - a.total));
    const estG = {
        onTime: estimation.reduce((s, d) => s + d.onTime, 0),
        total:  estimation.reduce((s, d) => s + d.total, 0),
    };
    estG.late = estG.total - estG.onTime;
    estG.rate = estG.total ? +((estG.onTime / estG.total) * 100).toFixed(1) : 0;

    // Resolution SLA — per active assignee.
    //   • SUPER CRITICAL : must close within 3 hours of raised_at (flat, every day)
    //   • CRITICAL       : must close within 24 hours of raised_at, but if the
    //                       resulting deadline falls on a Sunday in IST it is
    //                       pushed forward by 24h (Sunday is non-working).
    // Closed tickets use t.resolvedTime (seconds from raised_at → first 'closed' status change).
    // Open tickets past their deadline are counted as breached (late).
    // Open tickets still within their deadline are excluded (still in-progress).
    const nowMs = Date.now();
    const closeSlaByPriority = (priorityVal, slaSecs, skipSunday = false) => {
        const byDev = {};
        for (const t of T) {
            if (t.priority !== priorityVal) continue;
            const res = resolutionClassOf(t, slaSecs, skipSunday, nowMs);
            if (!res || res.cls === 'pending') continue; // still within SLA, in-progress
            const onTime = res.cls === 'within';
            const devs = assigneesOf(t);
            if (devs.length === 0) devs.push('Unassigned');
            for (const dev of devs) {
                if (!byDev[dev]) byDev[dev] = { name: dev, onTime: 0, late: 0, total: 0 };
                byDev[dev].total++;
                if (onTime) byDev[dev].onTime++; else byDev[dev].late++;
            }
        }
        const rows = Object.values(byDev).map(d => ({
            ...d,
            rate: d.total ? +((d.onTime / d.total) * 100).toFixed(1) : 0,
        })).sort((a, b) => (b.rate - a.rate) || (b.total - a.total));
        const g = {
            onTime: rows.reduce((s, r) => s + r.onTime, 0),
            late:   rows.reduce((s, r) => s + r.late,   0),
        };
        g.total = g.onTime + g.late;
        g.rate  = g.total ? +((g.onTime / g.total) * 100).toFixed(1) : 0;
        return { rows, g };
    };
    const closeSlaSuperRes = closeSlaByPriority('SUPER CRITICAL', RESOLUTION_SLA['SUPER CRITICAL'].slaSecs, RESOLUTION_SLA['SUPER CRITICAL'].skipSunday);
    const closeSlaCritRes  = closeSlaByPriority('CRITICAL',       RESOLUTION_SLA.CRITICAL.slaSecs,         RESOLUTION_SLA.CRITICAL.skipSunday);
    const closeSlaSuper  = closeSlaSuperRes.rows;
    const closeSlaSuperOverall = closeSlaSuperRes.g;
    const closeSlaCrit   = closeSlaCritRes.rows;
    const closeSlaCritOverall  = closeSlaCritRes.g;

    // Acknowledgement SLA — v2 report variant.
    // Key rules:
    //  • Grouped by the ticket's CURRENT active assignee(s) (not by who clicked ack).
    //  • Tickets with no active assignee are excluded.
    //  • SUPER CRITICAL → 15 minutes from raised_at (every day, including Sunday).
    //  • Everything else (CRITICAL, NORMAL, …) — Saturday is a working day; ONLY Sunday is weekend:
    //      - 30 min during IST office-hours (10:00–20:00) on a working day (Mon–Sat);
    //      - before 10:00 on a working day → same-day 10:30 IST;
    //      - at/after 20:00 on Mon–Fri → next-day 10:30 IST;
    //      - at/after 20:00 on Saturday → Monday 10:30 IST (Sunday skipped);
    //      - any time on Sunday → next Monday 10:30 IST.
    //  • Breached = acked late OR not yet acked but past the deadline. Pending is excluded from totals.
    const deadlineMs = ackDeadlineMs;
    const slaByDev = {};
    for (const t of T) {
        if (t.status === 'closed') continue;
        // Current active assignees only (matches active_assignee CTE in support_sla.js).
        const activeAssignees = (t.assignees || [])
            .filter(a => a && a.user_name && !a.releaved_at)
            .map(a => canon(a.user_name))
            .filter(Boolean);
        if (activeAssignees.length === 0) continue;

        const dl = deadlineMs(t);
        const ackMs = t.acknowledgedTime != null ? Number(t.acknowledgedTime) * 1000 : null;
        let onTime = false, breached = false;
        if (ackMs != null) {
            if (ackMs <= dl) onTime = true;
            else breached = true;
        } else if ((Date.now() - new Date(t.raised_at).getTime()) > dl) {
            breached = true; // not acked yet and deadline already passed
        }
        if (!onTime && !breached) continue; // pending — exclude from totals

        const isCritical = t.priority === 'SUPER CRITICAL';
        for (const dev of new Set(activeAssignees)) {
            if (!slaByDev[dev]) {
                slaByDev[dev] = {
                    critical: { total: 0, onTime: 0, late: 0 },
                    normal:   { total: 0, onTime: 0, late: 0 },
                    _t: [],
                };
            }
            const b = isCritical ? slaByDev[dev].critical : slaByDev[dev].normal;
            b.total++;
            if (onTime) b.onTime++;
            if (breached) b.late++;
            if (ackMs != null) slaByDev[dev]._t.push(ackMs / 60000);
        }
    }
    const sla = Object.entries(slaByDev).map(([n, v]) => {
        const total = v.critical.total + v.normal.total;
        const onTime = v.critical.onTime + v.normal.onTime;
        const late = v.critical.late + v.normal.late;
        const pct = (a, b) => b ? +((a / b) * 100).toFixed(1) : 0;
        return {
            name: n,
            onTime, late, total,
            compliance: pct(onTime, total),
            avgAckHr: v._t.length ? +(v._t.reduce((s, x) => s + x, 0) / v._t.length / 60).toFixed(1) : 0,
            // Per-priority breakdown — handy for richer tooltips / future panels.
            critical: { ...v.critical, compliance: pct(v.critical.onTime, v.critical.total) },
            normal:   { ...v.normal,   compliance: pct(v.normal.onTime,   v.normal.total)   },
        };
    }).sort((a, b) => (b.compliance - a.compliance) || (b.total - a.total));
    const slaG = { onTime: sla.reduce((s, d) => s + d.onTime, 0), late: sla.reduce((s, d) => s + d.late, 0) };
    slaG.total = slaG.onTime + slaG.late;
    slaG.compliance = slaG.total ? +((slaG.onTime / slaG.total) * 100).toFixed(1) : 0;

    // ────────────────────────────────────────────────────────────────────────
    // Weekly comparison — Ack SLA & Estimation vs Actual, last 2 work-weeks.
    //
    // A "week" = Monday 00:00 IST through Sunday 23:59:59.999 IST, but
    // referred to by its Mon–Sat work-week (Sunday is the tail of the week
    // that just ended). So a Sunday-raised ticket counts towards the prior
    // Mon's bucket. The deadline / SLA rules elsewhere still treat Sunday
    // itself as non-working.
    //
    // 2 buckets shown: this week's Monday + prior Monday.
    //
    // Ack panel:
    //   • Includes CLOSED tickets too (ack timestamp comes from
    //     support_status_history via `acknowledgedTime`).
    //   • Bucketed by raised_at (the SLA is anchored on raised_at).
    //   • Same Within / Breach / Pending classification as the original panel;
    //     Pending excluded from totals.
    //
    // Est panel:
    //   • Closed tickets with both estimation_date and closed_date.
    //   • Bucketed by CLOSE week — any ticket closed in the last 2 weeks counts,
    //     regardless of when it was raised (raised wk25 + closed Jun-1 → Jun-1).
    //   • Same priority-aware on-time rule as the original panel.
    //
    // Assignee list = anyone who contributed ≥1 qualifying ticket in any of
    // the 4 buckets (for either chart respectively).
    // ────────────────────────────────────────────────────────────────────────
    // istWeekMondayKey / addDaysKey live at module scope.
    const labelForWeek = (mondayKey) => {
        const [y, m, d] = mondayKey.split('-').map(Number);
        const mon = new Date(Date.UTC(y, m - 1, d));
        const sat = new Date(Date.UTC(y, m - 1, d + 5));
        const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const monStr = `${MONTHS[mon.getUTCMonth()]} ${String(mon.getUTCDate()).padStart(2,'0')}`;
        const satStr = mon.getUTCMonth() === sat.getUTCMonth()
            ? String(sat.getUTCDate()).padStart(2, '0')
            : `${MONTHS[sat.getUTCMonth()]} ${String(sat.getUTCDate()).padStart(2,'0')}`;
        return `${monStr}–${satStr}`;
    };
    // Build the 4 week buckets (current Mon + 3 prior). Current-week Monday is
    // derived from "today IST", regardless of whether today is Mon–Sat or Sun
    // (if today is Sun, we still use this past Monday as the current bucket).
    const todayIstMs = istShift(NOW);
    const todayIstD = new Date(todayIstMs);
    const todayDow = todayIstD.getUTCDay();
    const todayMondayOffset = todayDow === 0 ? 6 : (todayDow - 1);
    const currentMonday = new Date(Date.UTC(
        todayIstD.getUTCFullYear(), todayIstD.getUTCMonth(), todayIstD.getUTCDate() - todayMondayOffset
    ));
    const currentMondayKey = `${currentMonday.getUTCFullYear()}-${String(currentMonday.getUTCMonth() + 1).padStart(2, '0')}-${String(currentMonday.getUTCDate()).padStart(2, '0')}`;
    const weekKeys = [
        addDaysKey(currentMondayKey, -7),
        currentMondayKey,
    ];
    const weeks = weekKeys.map((k, i) => ({
        key: k,
        label: labelForWeek(k),
        isCurrent: i === weekKeys.length - 1,
    }));
    const weekKeySet = new Set(weekKeys);

    // ─── Ack SLA by week ─────────────────────────────────────────────────────
    // Tickets across all statuses (open/ack/inprogress/closed). Skip tickets
    // with no assignee. Bucket by raised_at IST week.
    const ackWeekByDev = {}; // { dev: { weekKey: {within, breach} } }
    for (const t of T) {
        const ack = ackClassOf(t, NOW);
        if (!ack) continue;
        const wk = istWeekMondayKey(ack.atMs);
        if (!wk || !weekKeySet.has(wk)) continue;

        const devs = assigneesOf(t);
        if (devs.length === 0) continue;

        if (ack.cls === 'pending') continue; // pending — exclude
        const onTime = ack.cls === 'within';

        for (const dev of devs) {
            if (!ackWeekByDev[dev]) ackWeekByDev[dev] = {};
            if (!ackWeekByDev[dev][wk]) ackWeekByDev[dev][wk] = { within: 0, breach: 0 };
            if (onTime) ackWeekByDev[dev][wk].within++;
            else        ackWeekByDev[dev][wk].breach++;
        }
    }
    const ackByWeek = {
        weeks,
        assignees: Object.entries(ackWeekByDev).map(([name, byWk]) => {
            const wkData = weekKeys.map(k => ({
                week: k,
                within: byWk[k]?.within || 0,
                breach: byWk[k]?.breach || 0,
                total:  (byWk[k]?.within || 0) + (byWk[k]?.breach || 0),
            }));
            const total = wkData.reduce((s, w) => s + w.total, 0);
            const within = wkData.reduce((s, w) => s + w.within, 0);
            return {
                name,
                weeks: wkData,
                total,
                within,
                breach: total - within,
                rate: total ? +((within / total) * 100).toFixed(1) : 0,
            };
        }).sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name)),
    };
    // Per-week totals (sum across assignees).
    ackByWeek.weekTotals = weekKeys.map(k => {
        let within = 0, breach = 0;
        for (const row of ackByWeek.assignees) {
            const w = row.weeks.find(x => x.week === k);
            if (w) { within += w.within; breach += w.breach; }
        }
        const total = within + breach;
        return { week: k, within, breach, total, rate: total ? +((within / total) * 100).toFixed(1) : 0 };
    });

    // ─── Estimation vs Actual by week ───────────────────────────────────────
    // Closed tickets with estimation_date AND closed_date. Bucketed by the week
    // the ticket CLOSED — any ticket closed within the last 2 weeks qualifies,
    // regardless of when it was raised. So a ticket raised earlier (e.g. May 20)
    // but closed inside the window still counts, and a ticket raised in wk25 but
    // closed in the Jun-1 week counts towards the Jun-1 bar.
    const estWeekByDev = {};
    for (const t of T) {
        const est = estClassOf(t);
        if (!est) continue;

        // Bucket by close week — include everything closed in the last 2 weeks.
        const wk = istWeekMondayKey(est.atMs);
        if (!wk || !weekKeySet.has(wk)) continue;
        const onTime = est.cls === 'within';

        const devs = assigneesOf(t);
        if (devs.length === 0) continue;
        for (const dev of devs) {
            if (!estWeekByDev[dev]) estWeekByDev[dev] = {};
            if (!estWeekByDev[dev][wk]) estWeekByDev[dev][wk] = { within: 0, breach: 0 };
            if (onTime) estWeekByDev[dev][wk].within++;
            else        estWeekByDev[dev][wk].breach++;
        }
    }
    const estByWeek = {
        weeks,
        assignees: Object.entries(estWeekByDev).map(([name, byWk]) => {
            const wkData = weekKeys.map(k => ({
                week: k,
                within: byWk[k]?.within || 0,
                breach: byWk[k]?.breach || 0,
                total:  (byWk[k]?.within || 0) + (byWk[k]?.breach || 0),
            }));
            const total = wkData.reduce((s, w) => s + w.total, 0);
            const within = wkData.reduce((s, w) => s + w.within, 0);
            return {
                name,
                weeks: wkData,
                total,
                within,
                breach: total - within,
                rate: total ? +((within / total) * 100).toFixed(1) : 0,
            };
        }).sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name)),
    };
    estByWeek.weekTotals = weekKeys.map(k => {
        let within = 0, breach = 0;
        for (const row of estByWeek.assignees) {
            const w = row.weeks.find(x => x.week === k);
            if (w) { within += w.within; breach += w.breach; }
        }
        const total = within + breach;
        return { week: k, within, breach, total, rate: total ? +((within / total) * 100).toFixed(1) : 0 };
    });

    // ─── Resolution vs Actual by week — Critical / Super Critical ───────────
    // Same weekly vertical-bar shape as ackByWeek so it renders through
    // renderWeeklyComparison. A ticket is bucketed by the week it was actioned:
    //   • closed → the week it was CLOSED (resolution happened then); within if
    //     closed within the SLA deadline (raised + slaSecs, Sunday pushed for
    //     CRITICAL), else breach.
    //   • open   → the week it was RAISED; breach if already past deadline,
    //     otherwise pending (still within SLA — no bar, but the assignee still
    //     appears on the axis).
    // Assignee universe = everyone assigned to a critical/super-critical ticket
    // that falls in the 2-week window, INCLUDING pending — so all such
    // assignees show (with a 0 bar when they have no within/breach yet).
    const resByPriorityWeekly = (priorityVal, slaSecs, skipSunday) => {
        const byDev = {};        // dev -> { weekKey -> {within, breach} }
        const allDevs = new Set();
        for (const t of T) {
            if (t.priority !== priorityVal) continue;
            const res = resolutionClassOf(t, slaSecs, skipSunday, NOW);
            if (!res) continue;
            const { cls } = res; // 'within' | 'breach' | 'pending'
            const wk = istWeekMondayKey(res.atMs);
            if (!wk || !weekKeySet.has(wk)) continue; // outside the 2-week window

            const devs = assigneesOf(t);
            if (devs.length === 0) devs.push('Unassigned');

            for (const dev of devs) {
                allDevs.add(dev); // listed even when this ticket is pending
                if (cls === 'pending') continue;
                if (!byDev[dev]) byDev[dev] = {};
                if (!byDev[dev][wk]) byDev[dev][wk] = { within: 0, breach: 0 };
                if (cls === 'within') byDev[dev][wk].within++;
                else                  byDev[dev][wk].breach++;
            }
        }
        const panel = {
            weeks,
            assignees: [...allDevs].map(name => {
                const byWk = byDev[name] || {};
                const wkData = weekKeys.map(k => ({
                    week: k,
                    within: byWk[k]?.within || 0,
                    breach: byWk[k]?.breach || 0,
                    total:  (byWk[k]?.within || 0) + (byWk[k]?.breach || 0),
                }));
                const total = wkData.reduce((s, w) => s + w.total, 0);
                const within = wkData.reduce((s, w) => s + w.within, 0);
                return {
                    name,
                    weeks: wkData,
                    total,
                    within,
                    breach: total - within,
                    rate: total ? +((within / total) * 100).toFixed(1) : 0,
                };
            }).sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name)),
        };
        panel.weekTotals = weekKeys.map(k => {
            let within = 0, breach = 0;
            for (const row of panel.assignees) {
                const w = row.weeks.find(x => x.week === k);
                if (w) { within += w.within; breach += w.breach; }
            }
            const total = within + breach;
            return { week: k, within, breach, total, rate: total ? +((within / total) * 100).toFixed(1) : 0 };
        });
        return panel;
    };
    const closeSlaSuperByWeek = resByPriorityWeekly('SUPER CRITICAL', RESOLUTION_SLA['SUPER CRITICAL'].slaSecs, RESOLUTION_SLA['SUPER CRITICAL'].skipSunday);
    const closeSlaCritByWeek  = resByPriorityWeekly('CRITICAL',       RESOLUTION_SLA.CRITICAL.slaSecs,         RESOLUTION_SLA.CRITICAL.skipSunday);

    // Heatmap (last 14 days × 6 hour blocks, IST)
    const HOUR_BLOCKS = ['00-04', '04-08', '08-12', '12-16', '16-20', '20-24'];
    const dayKeys = [];
    const todayIst = new Date(istShift(NOW));
    for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.UTC(todayIst.getUTCFullYear(), todayIst.getUTCMonth(), todayIst.getUTCDate() - i));
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        dayKeys.push(key);
    }
    const heat = {};
    for (const k of dayKeys) heat[k] = HOUR_BLOCKS.map(() => 0);
    for (const t of T) {
        const { day: key, block } = heatSlotOf(t);
        if (!(key in heat)) continue;
        heat[key][block]++;
    }
    let heatMax = 0;
    for (const k of dayKeys) for (const v of heat[k]) if (v > heatMax) heatMax = v;

    // Treemap (Category × Assignee with product breakdown per cell).
    // Unassigned tickets fall under dev='Unassigned' so the treemap total reconciles with KPI active.
    const tmCells = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        const prod = productOf(t);
        const cat = t.category;
        const devs = assigneesOf(t);
        const targets = devs.length === 0 ? ['Unassigned'] : devs;
        for (const dev of targets) {
            const key = cat + '||' + dev;
            if (!tmCells[key]) tmCells[key] = { cat, dev, total: 0, byProduct: {} };
            tmCells[key].total++;
            tmCells[key].byProduct[prod] = (tmCells[key].byProduct[prod] || 0) + 1;
        }
    }
    const tmByCat = {};
    for (const c of cats) tmByCat[c] = [];
    for (const k in tmCells) {
        const cell = tmCells[k];
        if (!tmByCat[cell.cat]) tmByCat[cell.cat] = [];
        let domP = null, domN = -1;
        for (const p in cell.byProduct) {
            if (cell.byProduct[p] > domN) { domN = cell.byProduct[p]; domP = p; }
        }
        cell.dominant = domP;
        tmByCat[cell.cat].push(cell);
    }
    for (const c in tmByCat) tmByCat[c].sort((a, b) => b.total - a.total);
    const tmCatTotals = {};
    for (const c of cats) tmCatTotals[c] = (tmByCat[c] || []).reduce((s, x) => s + x.total, 0);
    const treemap = { cats, byCat: tmByCat, catTotals: tmCatTotals };

    // Farms
    const farmCounts = {};
    for (const t of T) {
        if (!ACTIVE.has(t.status)) continue;
        const farm = farmOf(t);
        if (!farmCounts[farm]) farmCounts[farm] = { name: farm, o: 0, a: 0, p: 0, d: 0, total: 0 };
        farmCounts[farm][sk(t.status)]++;
        farmCounts[farm].total++;
    }
    const farms = Object.values(farmCounts).sort((a, b) => b.total - a.total);

    // Snapshot — compact text summary for the daily WhatsApp message. Aggregates that
    // can be derived from KPIs are reused; "today" buckets are computed against IST.
    const todayKey = istDateKey(NOW);
    const topOf = (rows, key) => {
        const m = {};
        for (const t of rows) {
            const v = (t[key] || '').trim();
            if (!v) continue;
            m[v] = (m[v] || 0) + 1;
        }
        const top = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
        return top ? { name: top[0], count: top[1] } : null;
    };
    // "Today" / "Yesterday" use the IST CALENDAR DAY (not a rolling 24h window) so the
    // snapshot counts match a calendar-day support-tickets table. todayKey = istDateKey(NOW);
    // yesterdayKey = the IST date one day earlier. todayClosed already buckets by calendar day.
    const yesterdayKey = addDaysKey(todayKey, -1);
    const todayCreated     = T.filter(t => t.raised_at && istDateKey(t.raised_at) === todayKey);
    const yesterdayCreated = T.filter(t => t.raised_at && istDateKey(t.raised_at) === yesterdayKey);
    const todayClosed      = T.filter(t => t.status === 'closed' && t.closed_date && istDateKey(t.closed_date) === todayKey);
    const createdTodayCritical = todayCreated.filter(t => t.priority === 'CRITICAL').length;
    const openOver2Days = T.filter(t => ACTIVE.has(t.status) && (NOW - new Date(t.raised_at).getTime()) / 86400000 >= 2).length;
    // Top assignee today — flatten assignees on today-created tickets.
    const assigneeToday = {};
    for (const t of todayCreated) {
        for (const a of (t.assignees || [])) {
            const dev = canon(a?.user_name);
            if (!dev) continue;
            assigneeToday[dev] = (assigneeToday[dev] || 0) + 1;
        }
    }
    const topAssignee = Object.entries(assigneeToday).sort((a, b) => b[1] - a[1])[0];

    // Status-bucket category breakdowns used in the WhatsApp snapshot text.
    const openByCategory = {};
    const inprogressByCategory = {};
    const ackByCategory = {};
    const createdTodayByCategory = {};
    const catOf = (t) => ((t.category || 'Uncategorized').trim() || 'Uncategorized');
    for (const t of T) {
        const c = catOf(t);
        if (t.status === 'open')         openByCategory[c]       = (openByCategory[c]       || 0) + 1;
        if (t.status === 'inprogress')   inprogressByCategory[c] = (inprogressByCategory[c] || 0) + 1;
        if (t.status === 'acknowledged') ackByCategory[c]        = (ackByCategory[c]        || 0) + 1;
    }
    for (const t of todayCreated) {
        const c = catOf(t);
        createdTodayByCategory[c] = (createdTodayByCategory[c] || 0) + 1;
    }

    // Throughput — closed-counts and average resolution time, with this-7d vs prior-7d deltas.
    const MS_DAY = 86400000;
    const closedInRange = (start, end) => T.filter(t =>
        t.closed_date &&
        new Date(t.closed_date).getTime() >= start &&
        new Date(t.closed_date).getTime() <  end
    );
    const closedLast7  = closedInRange(NOW - 7 * MS_DAY,  NOW);
    const closedPrev7  = closedInRange(NOW - 14 * MS_DAY, NOW - 7 * MS_DAY);
    const avgResolutionDays = (rows) => {
        if (!rows.length) return 0;
        let sum = 0, n = 0;
        for (const t of rows) {
            const r = new Date(t.raised_at).getTime();
            const c = new Date(t.closed_date).getTime();
            if (!Number.isFinite(r) || !Number.isFinite(c) || c <= r) continue;
            sum += (c - r) / MS_DAY;
            n++;
        }
        return n ? +(sum / n).toFixed(1) : 0;
    };
    // FLOW tile — replaces the old throughput tile. Four metrics, all over a 7-day window:
    //   CLOSED · 7D       → tickets closed in last 7d, ▲/▼ vs prior 7d total
    //   OPEN → CLOSED     → ratio created_7d / closed_7d, displayed as "X.X : 1".
    //                       >1 means inflow exceeds outflow ⇒ backlog growing (red).
    //   MEDIAN FIRST ACK  → median of raised→first-ack duration for tickets raised in last 7d,
    //                       in hours; ▲/▼ vs prior 7d median (colors flip — slower = bad).
    //   OLDEST OPEN       → days since the earliest raised_at on an active (non-closed) ticket.
    const createdInRange = (start, end) => T.filter(t =>
        t.raised_at &&
        new Date(t.raised_at).getTime() >= start &&
        new Date(t.raised_at).getTime() <  end
    );
    const createdLast7 = createdInRange(NOW - 7 * MS_DAY,  NOW);
    const createdPrev7 = createdInRange(NOW - 14 * MS_DAY, NOW - 7 * MS_DAY);
    const median = (arr) => {
        if (!arr.length) return 0;
        const s = [...arr].sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    // acknowledgedTime is stored in seconds (raised_at → first ack). Skip tickets that
    // never reached the acknowledged state.
    const ackHoursFor = (rows) => rows
        .filter(t => t.acknowledgedTime != null && Number.isFinite(Number(t.acknowledgedTime)))
        .map(t => Number(t.acknowledgedTime) / 3600);
    const ratioOf = (created, closed) => closed > 0 ? +(created / closed).toFixed(1) : 0;
    const oldestOpen = T
        .filter(t => ACTIVE.has(t.status) && t.raised_at)
        .reduce((acc, t) => {
            const ms = new Date(t.raised_at).getTime();
            if (!Number.isFinite(ms)) return acc;
            if (!acc || ms < acc.ms) return { ms, id: t.id };
            return acc;
        }, null);
    const medianAckLast7 = +median(ackHoursFor(createdLast7)).toFixed(1);
    const medianAckPrev7 = +median(ackHoursFor(createdPrev7)).toFixed(1);
    const flow = {
        closed7d:             closedLast7.length,
        closed7d_prev:        closedPrev7.length,
        closed7d_delta:       closedLast7.length - closedPrev7.length,
        created7d:            createdLast7.length,
        created7d_prev:       createdPrev7.length,
        ratio:                ratioOf(createdLast7.length, closedLast7.length),
        ratio_prev:           ratioOf(createdPrev7.length, closedPrev7.length),
        medianFirstAckH:      medianAckLast7,
        medianFirstAckH_prev: medianAckPrev7,
        medianFirstAckH_delta: +(medianAckLast7 - medianAckPrev7).toFixed(1),
        oldestOpenDays:       oldestOpen ? +((NOW - oldestOpen.ms) / MS_DAY).toFixed(0) : 0,
        oldestOpenId:         oldestOpen ? oldestOpen.id : null,
    };

    const snapshot = {
        date: todayKey,
        active: kpi.active,
        open: kpi.activeO,
        ack: kpi.activeA,
        inprogress: kpi.activeP,
        closedToday: todayClosed.length,
        createdToday: todayCreated.length,
        createdTodayCritical,
        createdYesterday: yesterdayCreated.length,
        openOver2Days,
        openOver7Days: kpi.agedOver7,
        openByCategory,
        inprogressByCategory,
        ackByCategory,
        createdTodayByCategory,
        topFarm: topOf(todayCreated, 'farm_name'),
        topPond: topOf(todayCreated, 'pond_name'),
        topCategory: topOf(todayCreated, 'category'),
        topAssignee: topAssignee ? { name: topAssignee[0], count: topAssignee[1] } : null,
        flow,
    };

    return {
        kpi, trend, backlogDelta,
        cohort, cohortKeys,
        pts, matrix, matrixCritical, matrixSuperCritical, treemap, farms,
        estimation, estG,
        closeSlaSuper, closeSlaSuperOverall,
        closeSlaCrit,  closeSlaCritOverall,
        closeSlaSuperByWeek, closeSlaCritByWeek,
        sla, slaG,
        ackByWeek, estByWeek,
        heat, heatMax, dayKeys, HOUR_BLOCKS,
        snapshot,
        fetchedAt: new Date().toISOString(),
    };
}
