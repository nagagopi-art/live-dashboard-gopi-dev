/**
 * FeedMon decision monitor.
 *
 * Triggered after every device-side decision push (setFeederConfigToZoneV2),
 * this module replays the algorithm in feeding_controller.py against
 * server-side audio readings, runs sanity/bounds checks, and indexes one
 * document per decision into Elasticsearch (`monitor-logs`).
 *
 * Design notes:
 *  - Per-zone rolling state is kept in-memory. On process restart, the window
 *    rebuilds itself from the next few decisions — bootstrapping is not strict
 *    because the device is the source of truth.
 *  - Metadata (deviceId, feedingConfigV2) is cached per zone for 5 minutes to
 *    avoid hammering Neo4j on every cycle.
 *  - All work is fire-and-forget from the API handler (setImmediate); failures
 *    here must never affect the device's ack path.
 */

import { logger } from './logger.js';
import { indexBulkDataToELK, getDataFromELK } from './elk.js';
import { getHydrophoneLocationDetailsWithFeedingConfig } from './db/live_feed/hydrophone-location.js';

const MONITOR_INDEX = 'monitor-logs';
// The device pushes a complete per-cycle state snapshot here (intake, slope,
// constraint_status, decisionTaken, episode info, the active config it used).
// We treat this as ground truth for validating each setFeederConfigToZonev2
// call.
const DEVICE_EVENT_INDEX = 'iot-hydrophone-to-feeder-updates';
// Default fallback if we have no fi yet. The actual lookback per call is
// `max(DEVICE_EVENT_LOOKBACK_MIN, decision.fi * DEVICE_EVENT_LOOKBACK_FI_MULT)`
// so a device with fi=600 gets a 1200s window; with fi=240 gets 480s.
const DEVICE_EVENT_LOOKBACK_MIN = 300;
const DEVICE_EVENT_LOOKBACK_FI_MULT = 2;
const DEVICE_EVENT_LOOKBACK_HARD_CAP = 3600; // never look back more than 1 hour
const META_TTL_MS = 5 * 60 * 1000;
const FEED_RATE_TOLERANCE_KGPH = 1.0;
const ESF_TOLERANCE_GRAMS = 25;   // half a rotation
const FI_TOLERANCE_SECONDS = 5;
const PHASE_SPIN_TOLERANCE_SECONDS = 0.6;
const PHASE_INTERVAL_TOLERANCE_SECONDS = 5;
const CYCLE_GAP_TOLERANCE_RATIO = 0.25; // ±25% of the expected interval
const GRAMS_PER_SECOND_OF_SPIN = 50;

// zoneId -> { intakes: number[], lastDecision: {...}, lastTimestamp, sameDecisionCount, meta, metaExpiresAt }
const stateByZone = new Map();

// The server-side `hydrophoneFeedingConfigV2` uses camelCase at the top level
// (episodeDuration, callingSpinDuration, …) but the FeedMon Python code
// converts to snake_case internally. We normalize to snake_case here so the
// rest of this module can speak one dialect.
const normalizeConfig = (raw) => {
    if (!raw || typeof raw !== 'object') return {};
    const pick = (...names) => {
        for (const n of names) if (raw[n] != null) return raw[n];
        return undefined;
    };
    return {
        episode_duration:                  pick('episode_duration', 'episodeDuration'),
        break_duration:                    pick('break_duration', 'breakDuration'),
        calling_spin_duration:             pick('calling_spin_duration', 'callingSpinDuration'),
        calling_interval:                  pick('calling_interval', 'callingInterval'),
        calling_threshold:                 pick('calling_threshold', 'callingThreshold'),
        initial_cycle_spin_duration:       pick('initial_cycle_spin_duration', 'initialCycleSpinDuration'),
        initial_cycle_interval_duration:   pick('initial_cycle_interval_duration', 'initialCycleIntervalDuration'),
        cycle_threshold:                   pick('cycle_threshold', 'cycleThreshold'),
        feed_trend_decision_cycles:        pick('feed_trend_decision_cycles', 'feedTrendDecisionCycles', 'trendDecisionCycles'),
        tau_threshold:                     pick('tau_threshold', 'tauThreshold'),
        consecutive_medium_intake_cycles:  pick('consecutive_medium_intake_cycles', 'consecutiveMediumIntakeCycles'),
        // controlAlgorithm itself uses snake_case for its inner keys both on
        // the server and in the Python config — pass through unchanged.
        controlAlgorithm:                  pick('controlAlgorithm', 'control_algorithm'),
    };
};

const SEVERITY_RANK = { ok: 0, warn: 1, fail: 2 };
const worstSeverity = (a, b) => (SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b);

// Checks whose `fail` severity is downgraded to `warn` for the first
// `feed_trend_decision_cycles` cycles after the server config changed for a
// zone — during that window the device may still be running the previous
// config (FeedingController members are set in __init__ and don't auto-reload).
const CONFIG_GRACE_DOWNGRADABLE_CHECKS = new Set([
    'spin_bounds',
    'interval_bounds',
    'feed_rate_bounds',
    'phase_calling_settings',
    'phase_cycle_initial_settings',
    'decision_replay',
    'decision_consistency',
    'constraint_status_match',
    'status_mapping',
    'feed_rate_formula',
]);

// Fast non-cryptographic hash for config drift detection (FNV-1a 32-bit).
const hashString = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16);
};

const linregressSlope = (ys) => {
    const n = ys.length;
    if (n < 2) return 0;
    let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
    for (let i = 0; i < n; i++) {
        sumX += i;
        sumY += ys[i];
        sumXY += i * ys[i];
        sumXX += i * i;
    }
    const denom = n * sumXX - sumX * sumX;
    if (denom === 0) return 0;
    return (n * sumXY - sumX * sumY) / denom;
};

const slopeToDegrees = (rawSlope) => Math.atan(rawSlope) * (180 / Math.PI);

const classifySlope = (slopeDeg, thresholds) => {
    if (!thresholds) return null;
    if (slopeDeg > thresholds.high_positive) return 'high_positive';
    if (slopeDeg > thresholds.medium_positive) return 'medium_positive';
    if (slopeDeg > -1 * thresholds.flat) return 'flat';
    if (slopeDeg > thresholds.medium_negative) return 'medium_negative';
    if (slopeDeg >= thresholds.high_negative) return 'high_negative';
    return 'out_of_band';
};

const adjustmentForCategory = (category, adjustments) => {
    if (!adjustments || !category) return { spin: 0, interval: 0 };
    const key = `${category}_slope`;
    const a = adjustments[key];
    if (!a) return { spin: 0, interval: 0 };
    return {
        spin: a.spin_time_adjustment ?? 0,
        interval: a.interval_adjustment ?? 0,
    };
};

const applyConstraints = (spin, interval, constraints) => {
    if (!constraints) return { spin, interval };
    const minSpin = constraints.min_spin_time ?? 0;
    const maxSpin = constraints.max_spin_time ?? Infinity;
    const minInt = constraints.min_cycle_interval ?? 0;
    const maxInt = constraints.max_cycle_interval ?? Infinity;
    return {
        spin: Math.max(minSpin, Math.min(maxSpin, spin)),
        interval: Math.min(maxInt, Math.max(minInt, interval)),
    };
};

const fetchMetadata = async (zoneId) => {
    const cached = stateByZone.get(zoneId);
    const now = Date.now();
    if (cached && cached.meta && cached.metaExpiresAt > now) return cached.meta;
    try {
        const details = await getHydrophoneLocationDetailsWithFeedingConfig(zoneId);
        if (!details) return null;
        const slot = stateByZone.get(zoneId) || { trendBuffer: [], sameDecisionCount: 0 };

        // Detect server-side config changes so we can run a grace period: if
        // the config hash differs from what we last cached for this zone, the
        // device may still be running the previous version (its
        // FeedingController members are __init__-set). Mark the change time so
        // propagation-sensitive checks downgrade fail→warn for the next N
        // cycles.
        const configHash = hashString(JSON.stringify(details.feedingConfigV2 || {}));
        if (slot.configHash != null && slot.configHash !== configHash) {
            slot.configChangedAt = Date.now();
            slot.cyclesSinceConfigChange = 0;
            slot.previousConfigHash = slot.configHash;
        }
        slot.configHash = configHash;
        slot.meta = details;
        slot.metaExpiresAt = now + META_TTL_MS;
        stateByZone.set(zoneId, slot);
        return details;
    } catch (err) {
        logger.error(`feedmon-monitor: metadata fetch failed for zone ${zoneId}: ${err.message}`);
        return null;
    }
};

const buildCheck = (name, status, fields = {}) => ({ name, status, ...fields });

const checkBounds = (decision, config) => {
    const constraints = config?.controlAlgorithm?.constraints;
    const out = [];
    const spinSeconds = decision.esf > 0 ? decision.esf / GRAMS_PER_SECOND_OF_SPIN : 0;

    if (constraints) {
        const minSpin = constraints.min_spin_time;
        const maxSpin = constraints.max_spin_time;
        if (minSpin != null && maxSpin != null) {
            const ok = spinSeconds >= minSpin - 1e-6 && spinSeconds <= maxSpin + 1e-6;
            out.push(buildCheck('spin_bounds', ok ? 'ok' : 'fail', {
                expected: `spin in [${minSpin}, ${maxSpin}] s ⇒ esf in [${minSpin * 50}, ${maxSpin * 50}] g`,
                actual:   `spin=${spinSeconds.toFixed(2)} s (esf=${decision.esf})`,
                message: ok ? 'spin within configured bounds' : `spin ${spinSeconds.toFixed(2)}s outside [${minSpin}, ${maxSpin}] s`,
            }));
        }

        const minInt = constraints.min_cycle_interval;
        const maxInt = constraints.max_cycle_interval ?? null;
        if (minInt != null) {
            const ok = decision.fi >= minInt - 1e-6 && (maxInt == null || decision.fi <= maxInt + 1e-6);
            out.push(buildCheck('interval_bounds', ok ? 'ok' : 'fail', {
                expected: `fi in [${minInt}, ${maxInt ?? '∞'}] s`,
                actual:   `fi=${decision.fi} s`,
                message: ok ? 'interval within configured bounds' : `interval ${decision.fi}s outside [${minInt}, ${maxInt ?? '∞'}]`,
            }));
        }
    }
    return { spinSeconds, checks: out };
};

const checkFeedRateBounds = (decision, locationDetails) => {
    if (locationDetails?.minFeedRate == null || locationDetails?.maxFeedRate == null) return null;
    const fr = decision.fr;
    const min = locationDetails.minFeedRate;
    const max = locationDetails.maxFeedRate;
    const ok = fr >= min - FEED_RATE_TOLERANCE_KGPH && fr <= max + FEED_RATE_TOLERANCE_KGPH;
    return buildCheck('feed_rate_bounds', ok ? 'ok' : 'fail', {
        expected: `fr in [${min}, ${max}] kg/hr (location safety limits)`,
        actual:   `fr=${fr} kg/hr`,
        message: ok ? 'fr within bounds' : `fr ${fr} outside [${min}, ${max}] kg/hr`,
    });
};

// Fetch the device's most-recent per-cycle state snapshot from
// `iot-hydrophone-to-feeder-updates` for this hydrophone location. The device
// pushes one snapshot per state change (calling / cycle_end / break) carrying
// its own computed intake, slope, trend, constraint_status, decisionTaken and
// the active config — this is our ground truth for the live validator.
// Compute the lookback window for this particular decision. Scales with the
// device's `fi` so a device on 4-minute cycles isn't punished by a 2-minute
// window. Falls back to the minimum when fi is unknown.
const computeLookbackSeconds = (decisionFi) => {
    const base = (decisionFi && decisionFi > 0) ? decisionFi * DEVICE_EVENT_LOOKBACK_FI_MULT : DEVICE_EVENT_LOOKBACK_MIN;
    return Math.min(DEVICE_EVENT_LOOKBACK_HARD_CAP, Math.max(DEVICE_EVENT_LOOKBACK_MIN, base));
};

const fetchLatestDeviceEvent = async (hydrophoneLocationId, lookbackSeconds) => {
    if (!hydrophoneLocationId) return null;
    const sinceIso = new Date(Date.now() - lookbackSeconds * 1000).toISOString();
    try {
        const body = {
            size: 1,
            query: {
                bool: {
                    must: [
                        { match: { hydrophoneLocationId } },
                        { range: { '@timestamp': { gte: sinceIso } } },
                    ],
                },
            },
            sort: [{ '@timestamp': 'desc' }],
        };
        const r = await getDataFromELK(DEVICE_EVENT_INDEX, JSON.stringify(body));
        const hit = r?.hits?.hits?.[0];
        return hit?._source || null;
    } catch (err) {
        logger.warn(`feedmon-monitor: device-event lookup failed for ${hydrophoneLocationId}: ${err.message}`);
        return null;
    }
};

// Did we find a device event close to this decision? If not, the device-side
// pipeline (Elastic ingestion) is lagging or the device isn't emitting cycle
// snapshots. The freshness threshold scales with the decision's `fi` so a
// device on 4-minute cycles isn't flagged for being more than 2 minutes old.
const checkDeviceEventFreshness = (event, lookbackSeconds) => {
    if (!event || !event['@timestamp']) {
        return buildCheck('device_event_freshness', 'fail', {
            expected: `device cycle event in '${DEVICE_EVENT_INDEX}' within last ${lookbackSeconds}s`,
            actual:   'no event found',
            message: `no event in '${DEVICE_EVENT_INDEX}' within last ${lookbackSeconds}s — device may be silent or ingestion lagging`,
        });
    }
    const lagSeconds = Math.max(0, Math.floor((Date.now() - new Date(event['@timestamp']).getTime()) / 1000));
    const status = lagSeconds > lookbackSeconds ? 'warn' : 'ok';
    return buildCheck('device_event_freshness', status, {
        expected: `event lag ≤ ${lookbackSeconds}s (scales with fi×${DEVICE_EVENT_LOOKBACK_FI_MULT})`,
        actual:   `event lag = ${lagSeconds}s`,
        message: `latest device cycle event was ${lagSeconds}s ago`,
    });
};

// In a healthy episode the device legitimately keeps the same esf/fi for up to
// `feed_trend_decision_cycles` cycles (between two slope adjustments), or even
// for two such windows when both adjustments land at a constraint boundary.
// We grade against that baseline rather than a fixed 4/6.
const checkStuckDecision = (state, windowSize) => {
    const count = state?.sameDecisionCount ?? 0;
    const exp = `decision should change every ${windowSize} cycles (slope window)`;
    if (count <= windowSize) {
        return buildCheck('stuck_decision', 'ok', {
            expected: exp,
            actual:   `unchanged for ${count} cycles`,
        });
    }
    if (count <= 2 * windowSize) {
        return buildCheck('stuck_decision', 'warn', {
            expected: exp,
            actual:   `unchanged for ${count} cycles`,
            message: `decision unchanged for ${count} cycles (one slope adjustment apparently missed; expected change every ${windowSize} cycles)`,
        });
    }
    return buildCheck('stuck_decision', 'fail', {
        expected: exp,
        actual:   `unchanged for ${count} cycles`,
        message: `decision unchanged for ${count} cycles — slope adjuster appears bypassed (expected change every ${windowSize} cycles)`,
    });
};

// Replay receives the buffer that just filled to `windowSize`, mirroring the
// state of FeedTrendCalculator.trend_data at the moment the device fired
// _adjust_cycle_parameters_by_slope.
const replayDecision = (buffer, config, prevDecision) => {
    if (!prevDecision || !buffer || buffer.length === 0) return null;
    const rawSlope = linregressSlope(buffer);
    const slopeDeg = slopeToDegrees(rawSlope);
    const thresholds = config?.controlAlgorithm?.slope_thresholds;
    const adjustments = config?.controlAlgorithm?.adjustments;
    const constraints = config?.controlAlgorithm?.constraints;
    const category = classifySlope(slopeDeg, thresholds);
    const adj = adjustmentForCategory(category, adjustments);

    const prevSpin = prevDecision.esf / GRAMS_PER_SECOND_OF_SPIN;
    const prevInt = prevDecision.fi;
    const projectedSpin = prevSpin + prevSpin * adj.spin;
    const projectedInt = prevInt + prevInt * adj.interval;
    const constrained = applyConstraints(projectedSpin, projectedInt, constraints);
    const expectedEsf = parseFloat((constrained.spin * GRAMS_PER_SECOND_OF_SPIN).toFixed(2));
    // Python's _setFeedControls does `self.fi = int(fi)` which truncates.
    // Match that exactly so a 1-second rounding never flags a healthy device.
    const expectedFi = Math.trunc(constrained.interval);
    const expectedFr = expectedFi > 0
        ? parseFloat(((3600 / expectedFi) * (expectedEsf / 1000)).toFixed(2))
        : 0;

    return {
        windowUsed: buffer.slice(),
        rawSlope,
        slopeDeg,
        category,
        adjustment: adj,
        expected: {
            spinSeconds: parseFloat(constrained.spin.toFixed(2)),
            esf: expectedEsf,
            fi: expectedFi,
            fr: expectedFr,
        },
    };
};

const checkDecisionReplay = (replay, decision, ctx) => {
    if (!ctx.adjustmentExpected) {
        return buildCheck('decision_replay', 'ok', {
            expected: 'no slope adjustment due this cycle (waiting for window to fill)',
            actual:   `trend buffer at ${ctx.bufferLen}/${ctx.windowSize} samples`,
            reason: ctx.reason || 'no_adjustment_expected_this_cycle',
        });
    }
    if (!replay) {
        return buildCheck('decision_replay', 'ok', {
            expected: 'slope adjustment due — need previous decision to compute baseline',
            actual:   'no previous decision available (first cycle after restart)',
            reason: 'no_previous_decision_to_replay_from',
        });
    }
    const esfDelta = Math.abs(decision.esf - replay.expected.esf);
    const fiDelta = Math.abs(decision.fi - replay.expected.fi);
    const frDelta = Math.abs(decision.fr - replay.expected.fr);
    const esfMismatch = esfDelta > ESF_TOLERANCE_GRAMS;
    const fiMismatch = fiDelta > FI_TOLERANCE_SECONDS;
    const frMismatch = frDelta > FEED_RATE_TOLERANCE_KGPH;
    const status = (esfMismatch || fiMismatch) ? 'warn' : 'ok';
    return buildCheck('decision_replay', status, {
        expected: `slope ${replay.slopeDeg.toFixed(2)}° → category ${replay.category} → esf=${replay.expected.esf}g, fi=${replay.expected.fi}s, fr=${replay.expected.fr}kg/hr`,
        actual:   `esf=${decision.esf}g, fi=${decision.fi}s, fr=${decision.fr}kg/hr`,
        slope: replay.slopeDeg,
        category: replay.category,
        adjustment: replay.adjustment,
        expectedValues: replay.expected,
        actualValues: { esf: decision.esf, fi: decision.fi, fr: decision.fr },
        deltas: { esf: esfDelta, fi: fiDelta, fr: frDelta },
        message: status === 'ok'
            ? 'decision aligns with replay'
            : `decision deviates from slope replay (esfΔ=${esfDelta}g, fiΔ=${fiDelta}s, frΔ=${frDelta.toFixed(2)})`,
        details: { esfMismatch, fiMismatch, frMismatch },
    });
};

// Between two slope adjustments (cycles 2-4 after an adjustment, etc.) the
// device is supposed to keep esf/fi exactly equal to the previous decision.
// If we see an unexpected change here, the device is either running a
// different algorithm version or being driven by an out-of-band command.
const checkDecisionConsistency = (decision, prevDecision, phase, adjustmentExpected) => {
    if (adjustmentExpected) return null; // covered by decision_replay
    if (!prevDecision) return null;
    if (phase === 'calling' || phase === 'calling_expected') return null;
    if (phase === 'cycle_initial' || phase === 'cycle_initial_expected') return null;
    const esfDelta = Math.abs(decision.esf - prevDecision.esf);
    const fiDelta = Math.abs(decision.fi - prevDecision.fi);
    if (esfDelta < 1e-6 && fiDelta < 1e-6) {
        return buildCheck('decision_consistency', 'ok', {
            expected: `esf=${prevDecision.esf}g, fi=${prevDecision.fi}s (unchanged between slope adjustments)`,
            actual:   `esf=${decision.esf}g, fi=${decision.fi}s`,
            message: 'decision unchanged between slope adjustments — as expected',
        });
    }
    return buildCheck('decision_consistency', 'warn', {
        expected: `esf=${prevDecision.esf}g, fi=${prevDecision.fi}s (unchanged — slope adjustment not due yet)`,
        actual:   `esf=${decision.esf}g, fi=${decision.fi}s`,
        deltas: { esf: esfDelta, fi: fiDelta },
        message: `decision changed off-cycle — esf ${prevDecision.esf}→${decision.esf}, fi ${prevDecision.fi}→${decision.fi} (slope adjustment not due yet)`,
    });
};

// User rule 1: within an episode, `cyclesForTrend` should monotonically
// increase 0→1→2→3→4 across consecutive cycle_end events, resetting on
// calling/break. Repeats or skips imply the device's trend counter is
// broken.
const checkTrendProgression = (state, deviceEvent, phase) => {
    if (!deviceEvent || typeof deviceEvent.cyclesForTrend !== 'number') return null;
    const current = deviceEvent.cyclesForTrend;

    // Reset on calling/break — that's expected; the next cycle_end starts
    // fresh.
    if (phase === 'calling' || phase === 'cycle_initial' || phase === 'break') {
        return buildCheck('trend_progression', 'ok', {
            expected: 'reset on calling/calling_end/break',
            actual:   `cyclesForTrend=${current}`,
        });
    }
    if (phase !== 'cycle') return null;

    const last = state.lastCyclesForTrend;
    if (last == null) {
        // First cycle we've seen — nothing to compare to.
        return buildCheck('trend_progression', 'ok', {
            expected: 'monotonic 0→1→2→3→4 within episode',
            actual:   `cyclesForTrend=${current} (first observed)`,
        });
    }
    // Expected: current = last + 1, or reset to 0 after the window closes.
    const expected = last + 1;
    const wrapped = (current === 0); // window just rolled over
    if (current === expected || wrapped) {
        return buildCheck('trend_progression', 'ok', {
            expected: `cyclesForTrend = ${expected}` + (wrapped ? ' or 0 (post-decision reset)' : ''),
            actual:   `cyclesForTrend=${current}`,
        });
    }
    return buildCheck('trend_progression', 'fail', {
        expected: `cyclesForTrend = ${expected} (monotonic from previous ${last})`,
        actual:   `cyclesForTrend=${current} (previous was ${last})`,
        message:  `trend counter jumped from ${last} to ${current} — device's trend window is corrupted`,
    });
};

// User rule 4: `esf`/`fi` should NOT change unless the cycleType is calling
// or this is a decision cycle. A decision cycle is identified by the device's
// `cyclesForTrend` resetting (because the device clears trend_data after each
// slope adjustment) or by cyclesForTrend reaching the last index of the
// configured window.
const checkValueStability = (state, deviceEvent, phase, decision, prevDecision, windowSize) => {
    if (!prevDecision) return null;
    if (phase === 'calling' || phase === 'cycle_initial' || phase === 'break') return null;

    const cft = deviceEvent?.cyclesForTrend;
    // Decision cycle = cyclesForTrend just reset (0 or 1) AFTER a non-zero
    // value last time, OR the prior count was the last index of the window.
    const lastCft = state.lastCyclesForTrend;
    const isDecisionCycle = (lastCft != null && (lastCft >= windowSize - 1 || lastCft >= 4)) // 5th cycle was just emitted
                          || (cft === 0 && (lastCft || 0) > 0);
    if (isDecisionCycle) {
        return buildCheck('value_stability', 'ok', {
            expected: 'decision cycle — esf/fi may change',
            actual:   `esf=${decision.esf}, fi=${decision.fi} (was esf=${prevDecision.esf}, fi=${prevDecision.fi})`,
            isDecisionCycle: true,
        });
    }

    const esfChanged = decision.esf !== prevDecision.esf;
    const fiChanged = decision.fi !== prevDecision.fi;
    if (!esfChanged && !fiChanged) {
        return buildCheck('value_stability', 'ok', {
            expected: `esf=${prevDecision.esf}, fi=${prevDecision.fi} (unchanged outside decision cycle)`,
            actual:   `esf=${decision.esf}, fi=${decision.fi}`,
        });
    }
    return buildCheck('value_stability', 'fail', {
        expected: `esf=${prevDecision.esf}, fi=${prevDecision.fi} (no change — this is not a decision cycle, cyclesForTrend=${cft})`,
        actual:   `esf=${decision.esf}, fi=${decision.fi}`,
        deltas:   { esf: decision.esf - prevDecision.esf, fi: decision.fi - prevDecision.fi },
        message:  `esf/fi changed off-cycle: ${prevDecision.esf}/${prevDecision.fi} → ${decision.esf}/${decision.fi} (cyclesForTrend=${cft}, prev=${lastCft})`,
    });
};

// User rule 3: `decisionTaken=true` should only be set on the 5th cycle (or
// the calling-end transition / break). Spurious decisions outside that
// cadence indicate the device's algorithm is firing adjustments at the wrong
// time.
const checkDecisionCadence = (deviceEvent, phase, windowSize) => {
    if (!deviceEvent || typeof deviceEvent.decisionTaken !== 'boolean') return null;
    if (phase === 'calling' || phase === 'cycle_initial' || phase === 'break') return null;
    if (phase !== 'cycle') return null;

    const cft = deviceEvent.cyclesForTrend;
    const isExpectedDecision = cft === 0 || cft >= windowSize - 1;
    if (deviceEvent.decisionTaken === true && !isExpectedDecision) {
        return buildCheck('decision_cadence', 'warn', {
            expected: `decisionTaken=true only when cyclesForTrend is 0 (just reset) or ≥${windowSize - 1} (last in window)`,
            actual:   `decisionTaken=true with cyclesForTrend=${cft}`,
            message:  `decision fired mid-cycle (cyclesForTrend=${cft}) — expected only on cycle ${windowSize} of the window`,
        });
    }
    return buildCheck('decision_cadence', 'ok', {
        expected: `decisionTaken set in correct cadence (cyclesForTrend cycling 0–${windowSize - 1})`,
        actual:   `decisionTaken=${deviceEvent.decisionTaken}, cyclesForTrend=${cft}`,
    });
};

// Phase is driven by the device's own `cycleType` from
// `iot-hydrophone-to-feeder-updates`. This is the authoritative source
// (matches FEEDSTATE_* in feeding_controller.py). We only fall back to
// gap-based inference when no device event is available.
//
//  cycleType="calling"     -> calling phase (intake measurement in progress)
//  cycleType="calling_end" -> calling phase end → first feeding cycle begins
//  cycleType="cycle_end"   -> regular feeding cycle just ended
//  cycleType="break"       -> episode ended, in break
const phaseFromCycleType = (cycleType) => {
    if (!cycleType) return null;
    if (cycleType === 'calling') return 'calling';
    if (cycleType === 'calling_end') return 'cycle_initial';
    if (cycleType === 'cycle_end') return 'cycle';
    if (cycleType === 'break') return 'break';
    return null;
};

// Fallback when the device event is unavailable. Marked `*_inferred` so
// downstream phase-specific checks know not to fully trust the label.
const inferPhaseFromGap = (state, config, gapSeconds) => {
    const callingInterval = config?.calling_interval ?? 300;
    const breakDuration = config?.break_duration ?? 600;
    const newEpisodeThreshold = Math.max(callingInterval + 30, breakDuration * 0.6);
    const isNewEpisode = !state?.lastDecision
        || (gapSeconds != null && gapSeconds >= newEpisodeThreshold);
    if (isNewEpisode) return 'unknown_new_episode';
    if (state.lastPhase === 'calling' || state.lastPhase === 'cycle_initial') return 'cycle_inferred';
    return 'cycle_inferred';
};

const checkPhaseSettings = (phase, phaseSource, config, decision) => {
    // Only run when the device's cycleType confirms the phase. Inference-only
    // labels (calling_inferred / unknown_new_episode) skip these checks so we
    // never flag a mid-cycle decision as a calling-phase mismatch.
    if (phaseSource !== 'device') return null;
    const spin = decision.esf / GRAMS_PER_SECOND_OF_SPIN;

    if (phase === 'calling') {
        const callingSpin = config?.calling_spin_duration;
        const callingInterval = config?.calling_interval;
        const spinOk = callingSpin != null && Math.abs(spin - callingSpin) < PHASE_SPIN_TOLERANCE_SECONDS;
        const intOk = callingInterval != null && Math.abs(decision.fi - callingInterval) <= PHASE_INTERVAL_TOLERANCE_SECONDS;
        const ok = spinOk && intOk;
        return buildCheck('phase_calling_settings', ok ? 'ok' : 'fail', {
            expected: `calling: spin=${callingSpin}s, interval=${callingInterval}s`,
            actual:   `spin=${spin.toFixed(2)}s, interval=${decision.fi}s`,
            expectedValues: { spin: callingSpin, interval: callingInterval },
            actualValues: { spin, interval: decision.fi },
            message: ok
                ? 'calling spin/interval match config'
                : `calling phase mismatch — expected spin=${callingSpin}, interval=${callingInterval}; got spin=${spin.toFixed(2)}, interval=${decision.fi}`,
        });
    }

    if (phase === 'cycle_initial') {
        const initSpin = config?.initial_cycle_spin_duration;
        const initInt = config?.initial_cycle_interval_duration;
        const spinOk = initSpin != null && Math.abs(spin - initSpin) < PHASE_SPIN_TOLERANCE_SECONDS;
        const intOk = initInt != null && Math.abs(decision.fi - initInt) <= PHASE_INTERVAL_TOLERANCE_SECONDS;
        const ok = spinOk && intOk;
        return buildCheck('phase_cycle_initial_settings', ok ? 'ok' : 'fail', {
            expected: `cycle_initial: spin=${initSpin}s, interval=${initInt}s`,
            actual:   `spin=${spin.toFixed(2)}s, interval=${decision.fi}s`,
            expectedValues: { spin: initSpin, interval: initInt },
            actualValues: { spin, interval: decision.fi },
            message: ok
                ? 'initial cycle spin/interval match config'
                : `initial-cycle mismatch — expected spin=${initSpin}, interval=${initInt}; got spin=${spin.toFixed(2)}, interval=${decision.fi}`,
        });
    }

    return null;
};

// The interval between consecutive cycle decisions should match the previous
// decision's `fi` (that was the sleep the device just performed). A wildly
// different gap means the device blocked, restarted, or skipped a cycle.
// User rule 2: inter-decision gap must equal previous fi seconds, EXCEPT
// when transitioning into or out of break (the break_duration sleep makes
// that gap arbitrarily long).
const checkCycleInterval = (state, phase, gapSeconds) => {
    if (!state?.lastDecision || gapSeconds == null) return null;
    if (phase === 'break' || state.lastPhase === 'break') return null;
    if (phase === 'calling' || state.lastPhase === 'calling') return null;
    const expected = state.lastDecision.fi;
    if (!expected) return null;
    const tolerance = Math.max(15, expected * CYCLE_GAP_TOLERANCE_RATIO);
    const ok = Math.abs(gapSeconds - expected) <= tolerance;
    return buildCheck('cycle_interval_match', ok ? 'ok' : 'warn', {
        expected: `gap ≈ ${expected}s (±${Math.round(tolerance)}s, from previous decision's fi)`,
        actual:   `gap = ${gapSeconds}s`,
        toleranceSeconds: tolerance,
        message: ok ? 'inter-cycle gap matches previous interval' : `gap ${gapSeconds}s deviates from expected ${expected}s`,
    });
};

// Verifies the device honoured the two threshold rules in feeding_controller.py:
//  - calling_threshold: episode must end early if calling intake < threshold.
//    On a cycle_initial decision, our reconstructed intakeEstimate IS the
//    calling intake `c` — if it's below threshold but the device kept feeding,
//    flag (downgraded to warn since reconstruction is approximate).
//  - cycle_threshold: after `consecutive_medium_intake_cycles` low intakes in
//    a row, the episode must break. The streak is maintained by the trend-
//    buffer block to avoid double-counting; we only read it here.
const checkThresholdRespect = (state, config, phase, intakeEstimate) => {
    if (intakeEstimate == null) return null;
    const callingThreshold = config?.calling_threshold;
    const cycleThreshold = config?.cycle_threshold;
    const maxLow = config?.consecutive_medium_intake_cycles ?? 2;

    if ((phase === 'cycle_initial' || phase === 'cycle_initial_expected') &&
        callingThreshold != null && intakeEstimate < callingThreshold) {
        return buildCheck('threshold_calling_respect', 'warn', {
            expected: `calling intake ≥ ${callingThreshold} (else episode should have ended)`,
            actual:   `intake = ${intakeEstimate.toFixed(2)}`,
            message: `device proceeded past calling but calling intake (${intakeEstimate.toFixed(2)}) < calling_threshold (${callingThreshold})`,
        });
    }

    const streak = state.lowIntakeStreak || 0;
    if (cycleThreshold != null && streak >= maxLow + 1) {
        return buildCheck('threshold_cycle_respect', 'fail', {
            expected: `episode should have broken after ${maxLow} consecutive low intakes (< ${cycleThreshold})`,
            actual:   `${streak} consecutive low intakes, episode still running`,
            cycleThreshold, maxLow, streak,
            message: `intake below cycle_threshold (${cycleThreshold}) for ${streak} consecutive cycles — episode should have ended after ${maxLow}`,
        });
    }

    return buildCheck('threshold_respect', 'ok', {
        expected: `intake ≥ ${cycleThreshold} (cycle threshold), and ≤ ${maxLow} consecutive lows`,
        actual:   `intake = ${intakeEstimate}, low-streak = ${streak}`,
        callingThreshold, cycleThreshold,
    });
};

// The episode runs for at most `episode_duration` seconds before a forced
// break. If we've been seeing decisions for longer than that without a break,
// flag.
const checkEpisodeDuration = (state, config, nowEpoch) => {
    const episodeDuration = config?.episode_duration;
    if (!episodeDuration || !state?.episodeStartedAt) return null;
    const elapsed = nowEpoch - state.episodeStartedAt;
    if (elapsed > episodeDuration + 60) {
        return buildCheck('episode_duration_respect', 'fail', {
            expected: `episode elapsed ≤ ${episodeDuration + 60}s`,
            actual:   `elapsed = ${elapsed}s`,
            message: `current episode has run ${elapsed}s — exceeds episode_duration ${episodeDuration}s without a break`,
        });
    }
    return buildCheck('episode_duration_respect', 'ok', {
        expected: `episode elapsed ≤ ${episodeDuration + 60}s`,
        actual:   `elapsed = ${elapsed}s`,
    });
};

// After the algorithm enters break_phase it sleeps for break_duration seconds
// before starting a new calling phase. A break-gap shorter than ~80% of
// break_duration means the device skipped its rest.
const checkBreakDuration = (state, config, gapSeconds) => {
    const breakDuration = config?.break_duration;
    if (!breakDuration || !state?.suspectedBreak || gapSeconds == null) return null;
    const minExpected = breakDuration * 0.8;
    const ok = gapSeconds >= minExpected;
    return buildCheck('break_duration_respect', ok ? 'ok' : 'warn', {
        expected: `break gap ≥ ${Math.round(minExpected)}s (80% of break_duration=${breakDuration}s)`,
        actual:   `break gap = ${gapSeconds}s`,
        message: ok
            ? 'break gap honoured'
            : `break gap ${gapSeconds}s shorter than expected ${breakDuration}s`,
    });
};

export const validateFeedMonDecision = async (event) => {
    const start = Date.now();
    const {
        zoneId,
        date,
        esf = 0,
        fi = 0,
        fr = 0,
        feedStartTime = 0,
        feedStopTime = 0,
        episodeTime = 0,
        breakTime = 0,
        userId = null,
    } = event || {};
    if (!zoneId) return;

    try {
        const meta = await fetchMetadata(zoneId);
        if (!meta) {
            logger.warn(`feedmon-monitor: skipped zone ${zoneId} — no metadata`);
            return;
        }

        const config = normalizeConfig(meta.feedingConfigV2 || {});
        const deviceId = meta.deviceId || null;
        const decision = { esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime };

        const state = stateByZone.get(zoneId) || {
            // Mirrors FeedTrendCalculator.trend_data: only intakes >= cycle_threshold
            // are pushed; cleared after every slope adjustment so length never
            // exceeds feed_trend_decision_cycles.
            trendBuffer: [],
            lastDecision: null,
            sameDecisionCount: 0,
            lowIntakeStreak: 0,
            lastPhase: null,
            episodeStartedAt: null,
            suspectedBreak: false,
            lastIntake: null,
            lastDecisionTs: null,
            lastCyclesForTrend: null,
        };
        const prevDecision = state.lastDecision;
        const nowEpoch = Math.floor(Date.now() / 1000);
        const gapSeconds = state.lastDecisionTs ? nowEpoch - state.lastDecisionTs : null;

        const checks = [];
        let severity = 'ok';

        const { spinSeconds, checks: boundsChecks } = checkBounds(decision, config);
        checks.push(...boundsChecks);

        const frBoundsCheck = checkFeedRateBounds(decision, meta);
        if (frBoundsCheck) checks.push(frBoundsCheck);

        // Pull the device's matching per-cycle state snapshot from the Elastic
        // `iot-hydrophone-to-feeder-updates` index. That event carries the
        // device's own cycleType / intake / slope / constraint_status — used
        // as ground truth for the algorithm-correctness checks below.
        // Lookback scales with this decision's `fi` so a 4-minute-cycle device
        // gets an 8-minute window, not a fixed 2-minute one.
        const lookbackSeconds = computeLookbackSeconds(decision.fi);
        const deviceEvent = await fetchLatestDeviceEvent(meta.hydrophoneLocationId, lookbackSeconds);
        checks.push(checkDeviceEventFreshness(deviceEvent, lookbackSeconds));

        // Phase comes from the device event's cycleType (authoritative).
        // Fall back to gap-based inference only when no event is available —
        // phase-specific checks then skip rather than fire false positives.
        const cycleType = deviceEvent?.cycleType || deviceEvent?.whatChanged || null;
        const phaseFromDevice = phaseFromCycleType(cycleType);
        const phase = phaseFromDevice || inferPhaseFromGap(state, config, gapSeconds);
        const phaseSource = phaseFromDevice ? 'device' : 'inferred';

        // Maintain per-episode tracking — must come after `phase` is computed.
        if (phase === 'calling' || phase === 'calling_expected') {
            state.episodeStartedAt = nowEpoch;
        }

        // Device-reported intake (no reconstruction). Falls back to null if
        // no event landed in time — replay/threshold checks will skip in that
        // case.
        const intakeEstimate = (typeof deviceEvent?.intake === 'number')
            ? deviceEvent.intake
            : null;

        // Cross-check 1: feed_rate formula
        if (deviceEvent?.feed_rate != null && deviceEvent.fi > 0 && deviceEvent.esf != null) {
            const expectedFr = (3600 / deviceEvent.fi) * (deviceEvent.esf / 1000);
            const ok = Math.abs(deviceEvent.feed_rate - expectedFr) <= FEED_RATE_TOLERANCE_KGPH;
            checks.push(buildCheck('feed_rate_formula', ok ? 'ok' : 'warn', {
                expected: `feed_rate = (3600/${deviceEvent.fi})·(${deviceEvent.esf}/1000) = ${expectedFr.toFixed(2)} kg/hr`,
                actual:   `device feed_rate = ${deviceEvent.feed_rate} kg/hr`,
                message: ok
                    ? 'feed_rate matches (3600/fi)·(esf/1000)'
                    : `device feed_rate=${deviceEvent.feed_rate} but formula says ${expectedFr.toFixed(2)}`,
            }));
        }

        // Cross-check 2: device's constraint_status given its slope
        if (typeof deviceEvent?.slope === 'number' && deviceEvent.constraint_status) {
            const eventThresholds = deviceEvent.controlAlgorithm?.slope_thresholds
                || config?.controlAlgorithm?.slope_thresholds;
            if (eventThresholds) {
                const expectedCat = classifySlope(deviceEvent.slope, eventThresholds);
                if (expectedCat && expectedCat !== deviceEvent.constraint_status && deviceEvent.constraint_status !== '') {
                    checks.push(buildCheck('constraint_status_match', 'fail', {
                        expected: `slope=${deviceEvent.slope.toFixed(2)}° → category '${expectedCat}' (per slope_thresholds)`,
                        actual:   `device constraint_status='${deviceEvent.constraint_status}'`,
                        slope: deviceEvent.slope,
                        message: `slope=${deviceEvent.slope.toFixed(2)}° expected category '${expectedCat}' but device says '${deviceEvent.constraint_status}'`,
                    }));
                } else {
                    checks.push(buildCheck('constraint_status_match', 'ok', {
                        expected: `slope=${deviceEvent.slope.toFixed(2)}° → '${expectedCat}'`,
                        actual:   `device constraint_status='${deviceEvent.constraint_status}'`,
                    }));
                }
            }
        }

        // Cross-check 3: device's status (increase/flat/decrease) given its constraint_status
        if (deviceEvent?.constraint_status && deviceEvent.status) {
            const cs = deviceEvent.constraint_status;
            const expectedStatus = (cs === 'high_positive' || cs === 'medium_positive') ? 'increase'
                : cs === 'flat' ? 'flat'
                : (cs === 'medium_negative' || cs === 'high_negative') ? 'decrease'
                : null;
            if (expectedStatus && expectedStatus !== deviceEvent.status && deviceEvent.status !== '') {
                checks.push(buildCheck('status_mapping', 'fail', {
                    expected: `constraint_status='${cs}' → status='${expectedStatus}'`,
                    actual:   `device status='${deviceEvent.status}'`,
                    message: `constraint_status='${cs}' implies status='${expectedStatus}' but device says '${deviceEvent.status}'`,
                }));
            } else {
                checks.push(buildCheck('status_mapping', 'ok', {
                    expected: `constraint_status='${cs}' → status='${expectedStatus || cs}'`,
                    actual:   `device status='${deviceEvent.status}'`,
                }));
            }
        }

        // Cross-check 4: device fired decisionTaken=true on low intake?
        if (deviceEvent?.decisionTaken === true && typeof deviceEvent.intake === 'number'
            && config?.cycle_threshold != null && deviceEvent.intake < config.cycle_threshold) {
            const ct = deviceEvent.cycleType || deviceEvent.whatChanged;
            if (ct !== 'calling' && ct !== 'calling_end' && ct !== 'break') {
                checks.push(buildCheck('threshold_decision', 'warn', {
                    expected: `intake ≥ ${config.cycle_threshold} (or decisionTaken should be false on this cycle)`,
                    actual:   `intake=${deviceEvent.intake}, decisionTaken=true, cycleType=${ct}`,
                    message: `device fired decisionTaken=true with intake=${deviceEvent.intake} < cycle_threshold=${config.cycle_threshold}`,
                }));
            }
        }

        // Mirror the device's trend-buffer behaviour:
        //  - Calling decision: reset buffer. The calling intake itself isn't
        //    in our window yet (this decision opens the calling phase).
        //  - cycle_initial decision: the previous interval covers the calling
        //    sleep period, where the device measured `c` (the calling intake).
        //    The Python `_calling_phase` pushes `c` to trend_data
        //    unconditionally (no cycle_threshold gate, since the calling-side
        //    threshold check has already passed). We mirror that here so our
        //    buffer matches the device's `[c]` state at the moment iter 1
        //    sends its setFeedControls.
        //  - Subsequent cycle decisions: skip if intake < cycle_threshold
        //    (mirrors `if intake < cycle_threshold: ... no trend update`);
        //    push otherwise. When the buffer reaches windowSize, the device
        //    has just fired _adjust_cycle_parameters_by_slope() — replay.
        const windowSize = config?.feed_trend_decision_cycles ?? 5;
        const cycleThreshold = config?.cycle_threshold ?? 0;
        let adjustmentExpected = false;
        let trendAction = 'no_action';

        if (phase === 'calling' || phase === 'calling_expected') {
            state.trendBuffer = [];
            state.lowIntakeStreak = 0;
            trendAction = 'reset_for_episode';
        } else if (phase === 'cycle_initial' || phase === 'cycle_initial_expected') {
            if (intakeEstimate != null) {
                state.trendBuffer.push(intakeEstimate);
                trendAction = state.trendBuffer.length >= windowSize
                    ? 'window_full_adjustment_expected'
                    : 'seeded_with_calling_intake';
                if (state.trendBuffer.length >= windowSize) adjustmentExpected = true;
            } else {
                trendAction = 'cycle_initial_no_intake_window';
            }
        } else if (intakeEstimate != null) {
            if (intakeEstimate < cycleThreshold) {
                state.lowIntakeStreak = (state.lowIntakeStreak || 0) + 1;
                trendAction = 'skipped_low_intake';
            } else {
                state.lowIntakeStreak = 0;
                state.trendBuffer.push(intakeEstimate);
                if (state.trendBuffer.length >= windowSize) {
                    adjustmentExpected = true;
                    trendAction = 'window_full_adjustment_expected';
                } else {
                    trendAction = 'window_growing';
                }
            }
        }

        const replay = adjustmentExpected
            ? replayDecision(state.trendBuffer, config, prevDecision)
            : null;
        checks.push(checkDecisionReplay(replay, decision, {
            adjustmentExpected,
            bufferLen: state.trendBuffer.length,
            windowSize,
            reason: trendAction,
        }));

        const consistencyCheck = checkDecisionConsistency(decision, prevDecision, phase, adjustmentExpected);
        if (consistencyCheck) checks.push(consistencyCheck);

        // After replay fires, the device clears trend_data. Mirror that.
        if (adjustmentExpected) state.trendBuffer = [];

        const phaseSettingsCheck = checkPhaseSettings(phase, phaseSource, config, decision);
        if (phaseSettingsCheck) checks.push(phaseSettingsCheck);

        // User rule 1 — cyclesForTrend continuity within an episode.
        const trendProgressionCheck = checkTrendProgression(state, deviceEvent, phase);
        if (trendProgressionCheck) checks.push(trendProgressionCheck);

        // User rule 4 — esf/fi must stay constant unless calling or decision cycle.
        const valueStabilityCheck = checkValueStability(state, deviceEvent, phase, decision, prevDecision, windowSize);
        if (valueStabilityCheck) checks.push(valueStabilityCheck);

        // User rule 3 — decisionTaken=true must align with the 5th-cycle cadence.
        const decisionCadenceCheck = checkDecisionCadence(deviceEvent, phase, windowSize);
        if (decisionCadenceCheck) checks.push(decisionCadenceCheck);

        const cycleIntervalCheck = checkCycleInterval(state, phase, gapSeconds);
        if (cycleIntervalCheck) checks.push(cycleIntervalCheck);

        const thresholdCheck = checkThresholdRespect(state, config, phase, intakeEstimate);
        if (thresholdCheck) checks.push(thresholdCheck);

        const episodeDurationCheck = checkEpisodeDuration(state, config, nowEpoch);
        if (episodeDurationCheck) checks.push(episodeDurationCheck);

        const breakDurationCheck = checkBreakDuration(state, config, gapSeconds);
        if (breakDurationCheck) checks.push(breakDurationCheck);

        // Track stuck-decision count
        if (prevDecision && prevDecision.esf === decision.esf && prevDecision.fi === decision.fi) {
            state.sameDecisionCount = (state.sameDecisionCount || 0) + 1;
        } else {
            state.sameDecisionCount = 0;
        }
        checks.push(checkStuckDecision(state, windowSize));

        // Config-change grace period: when the server config has just been
        // updated, the device may still be running the previous version.
        // Downgrade `fail` to `warn` on propagation-sensitive checks for the
        // next windowSize cycles after the change so we don't spam alerts
        // while the device catches up.
        state.cyclesSinceConfigChange = (state.cyclesSinceConfigChange ?? Infinity) + 1;
        const inConfigGrace = state.configChangedAt != null && state.cyclesSinceConfigChange <= windowSize;
        if (inConfigGrace) {
            for (const c of checks) {
                if (c.status === 'fail' && CONFIG_GRACE_DOWNGRADABLE_CHECKS.has(c.name)) {
                    c.status = 'warn';
                    c.gracePeriod = true;
                    c.message = `${c.message || ''} [config recently changed; grace period ${state.cyclesSinceConfigChange}/${windowSize}]`.trim();
                }
            }
        }

        for (const c of checks) severity = worstSeverity(severity, c.status);

        const failed = checks.filter(c => c.status !== 'ok');
        const summary = severity === 'ok'
            ? 'all checks passed'
            : failed.map(c => `${c.name}:${c.status}${c.message ? ` (${c.message})` : ''}`).join('; ');

        const doc = {
            '@timestamp': new Date().toISOString(),
            type: 'feedmon_decision',
            severity,
            summary,
            zoneId,
            date,
            deviceId,
            hydrophoneLocationId: meta.hydrophoneLocationId,
            hydrophoneLocationName: meta.hydrophoneLocationName,
            farmId: meta.farmId,
            farmName: meta.farmName,
            pondId: meta.pondId,
            pondName: meta.pondName,
            phase,
            decision: { ...decision, spinSeconds },
            previousDecision: prevDecision,
            sameDecisionCount: state.sameDecisionCount,
            // Device-reported intake (and the full source event for forensics).
            intake: intakeEstimate,
            deviceEvent: deviceEvent ? {
                '@timestamp': deviceEvent['@timestamp'],
                cycleType: deviceEvent.cycleType,
                whatChanged: deviceEvent.whatChanged,
                cycleInEpisode: deviceEvent.cycleInEpisode,
                cyclesForTrend: deviceEvent.cyclesForTrend,
                episodeStart: deviceEvent.episodeStart,
                feeding_mode: deviceEvent.feeding_mode,
                decisionTaken: deviceEvent.decisionTaken,
                intakeSufficient: deviceEvent.intakeSufficient,
                intake: deviceEvent.intake,
                slope: deviceEvent.slope,
                trend: deviceEvent.trend,
                status: deviceEvent.status,
                constraint_status: deviceEvent.constraint_status,
                esf: deviceEvent.esf,
                fi: deviceEvent.fi,
                feed_rate: deviceEvent.feed_rate,
            } : null,
            algorithm: {
                trendBuffer: state.trendBuffer.slice(),
                trendAction,
                adjustmentExpected,
                windowSize,
                cycleThreshold,
                replay,
            },
            constraints: config?.controlAlgorithm?.constraints || null,
            slopeThresholds: config?.controlAlgorithm?.slope_thresholds || null,
            configContext: {
                configHash: state.configHash || null,
                configChangedAt: state.configChangedAt || null,
                cyclesSinceConfigChange: state.cyclesSinceConfigChange ?? null,
                inGracePeriod: inConfigGrace,
                gracePeriodCycles: windowSize,
            },
            checks,
            evaluation: {
                durationMs: Date.now() - start,
                version: 2,
                actor: userId,
            },
        };

        // Persist last decision for next round AFTER replay used the previous one.
        state.lastDecision = { ...decision };
        state.lastTimestamp = nowEpoch;
        state.lastDecisionTs = nowEpoch;
        state.lastPhase = phase;
        state.lastIntake = intakeEstimate;
        state.lastCyclesForTrend = (typeof deviceEvent?.cyclesForTrend === 'number')
            ? deviceEvent.cyclesForTrend
            : state.lastCyclesForTrend;
        // If we just saw a calling phase, the *next* arrival is a fresh cycle.
        // If the cycle threshold streak ended an episode, we expect a break gap.
        state.suspectedBreak = (state.lowIntakeStreak >= (config?.consecutive_medium_intake_cycles ?? 2));
        stateByZone.set(zoneId, state);

        try {
            const result = await indexBulkDataToELK(MONITOR_INDEX, [
                { index: { _index: MONITOR_INDEX } },
                doc,
            ]);
            if (result?.errors) {
                logger.error(`feedmon-monitor: ELK bulk write rejected for zone ${zoneId}: ${JSON.stringify(result.items?.[0]?.index?.error || result).slice(0, 500)}`);
            } else {
                logger.info(`feedmon-monitor: indexed zone=${zoneId} device=${deviceId} severity=${severity} (${checks.length} checks)`);
            }
        } catch (err) {
            logger.error(`feedmon-monitor: ELK write failed for zone ${zoneId} (${MONITOR_INDEX}): ${err.message}`);
        }

        if (severity === 'fail') {
            logger.warn(`feedmon-monitor: zone=${zoneId} device=${deviceId} severity=fail — ${summary}`);
        }
    } catch (err) {
        logger.error(`feedmon-monitor: validation failed for zone ${zoneId}: ${err.message}\n${err.stack}`);
    }
};

// Exposed for tests / debugging.
export const _internal = { stateByZone, linregressSlope, slopeToDegrees, classifySlope, replayDecision };
