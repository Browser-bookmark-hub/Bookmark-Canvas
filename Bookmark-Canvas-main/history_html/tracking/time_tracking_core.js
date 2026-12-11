// No browser APIs: deterministic accounting, shared by the worker and tests.
export const DAY_MS = 86400000;
export const RETAIN_DAYS = 95;
export const WEIGHTS = { ACTIVE: 1, IDLE_FOCUS: .8, VISIBLE: .5, BACKGROUND: .1, FROZEN: 0 };
export const BACKGROUND_LIMIT = 30 * 60000;
export const PASSIVE_LIMIT = 30 * 60000;
const STATE_LIMITS = { BACKGROUND: BACKGROUND_LIMIT, IDLE_FOCUS: PASSIVE_LIMIT, VISIBLE: PASSIVE_LIMIT };
export const localDay = time => {
    const d = new Date(time);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
};
export const emptyTuple = () => [0, 0, 0, 0];
export function addTuple(to, from) {
    for (let i = 0; i < 3; i++) to[i] += Number(from[i]) || 0;
    to[3] = Math.max(to[3], from[3] || 0);
    return to;
}
export function mergeDays(to, from) {
    for (const [day, tuple] of Object.entries(from)) addTuple(to[day] ||= emptyTuple(), tuple);
}
export function splitInterval(days, start, end, state, totals = null) {
    if (!WEIGHTS[state]) return;
    while (start < end) {
        const d = new Date(start);
        const midnight = +new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        const stop = Math.min(end, midnight);
        const ms = stop - start;
        const tuple = [ms * WEIGHTS[state], state === 'ACTIVE' ? ms : 0, 0, state === 'ACTIVE' ? stop : 0];
        addTuple(days[localDay(start)] ||= emptyTuple(), tuple);
        if (totals) addTuple(totals, tuple);
        start = stop;
    }
}
export function rollup(record, now) {
    const cutoff = localDay(now) - RETAIN_DAYS + 1;
    for (const day of Object.keys(record.recentDays)) {
        if (+day < cutoff) { addTuple(record.archive, record.recentDays[day]); delete record.recentDays[day]; }
    }
    return record;
}
export function mergeRecord(record, url, days, now) {
    record ||= { canonicalUrl: url, archive: emptyTuple(), recentDays: {} };
    mergeDays(record.recentDays, days);
    record.updatedAt = now;
    return rollup(record, now);
}
export function summarize(record, bounds, now = Date.now()) {
    if (bounds && (!Number.isFinite(bounds.start) || !Number.isFinite(bounds.end) || bounds.start >= bounds.end || bounds.start % DAY_MS || bounds.end % DAY_MS)) throw new Error('invalid-time-window');
    if (bounds && bounds.start / DAY_MS < localDay(now) - RETAIN_DAYS + 1) {
        const error = new Error('time-window-out-of-range');
        error.details = { ...bounds, earliest: (localDay(now) - RETAIN_DAYS + 1) * DAY_MS };
        throw error;
    }
    const total = bounds ? emptyTuple() : [...(record?.archive || emptyTuple())];
    for (const [day, tuple] of Object.entries(record?.recentDays || {})) {
        if (!bounds || (+day >= bounds.start / DAY_MS && +day < bounds.end / DAY_MS)) addTuple(total, tuple);
    }
    return { compositeMs: total[0], pureActiveMs: total[1], wakeCount: total[2], lastActiveTime: total[3] };
}
export function clearRecord(record, range) {
    if (range.clearAll) return null;
    for (const day of Object.keys(record.recentDays)) {
        if (+day >= range.startDayNum && +day < range.endDayNum) delete record.recentDays[day];
    }
    return record.archive.some(Boolean) || Object.keys(record.recentDays).length ? record : null;
}
export function createRuntime(now) {
    return { epoch: `${now}-${Math.random()}`, seq: 0, sessions: {}, pending: {}, tabs: {}, focus: -1, idle: 'active' };
}
// Settle each URL once, regardless of how many duplicate tabs exist.
export function settle(runtime, now) {
    for (const [url, session] of Object.entries(runtime.sessions)) {
        // Older journals retain provisional segments, but cannot reconstruct
        // already committed session time from the shared lifetime ledger.
        if (!session.totals) {
            session.totals = Object.values(session.provisional).reduce(addTuple, emptyTuple());
            session.totalsStartedAt = session.admitted ? session.anchor : session.startedAt;
        }
        const limit = STATE_LIMITS[session.state];
        const end = limit ? Math.min(now, session.stateSince + limit) : now;
        splitInterval(session.provisional, session.anchor, end, session.state, session.totals);
        session.anchor = Math.max(session.anchor, now);
        if (!session.admitted) {
            const active = Object.values(session.provisional).reduce((sum, tuple) => sum + tuple[1], 0);
            session.admitted = active >= 3000;
        }
        if (session.admitted && Object.keys(session.provisional).length) {
            runtime.startedAt ||= session.startedAt || session.anchor;
            mergeDays(runtime.pending[url] ||= {}, session.provisional);
            session.provisional = {};
        }
    }
}
export function transition(runtime, desired, now) {
    settle(runtime, now);
    for (const url of Object.keys(runtime.sessions)) if (!desired.has(url)) delete runtime.sessions[url];
    for (const [url, state] of desired) {
        let session = runtime.sessions[url];
        if (!session) {
            session = runtime.sessions[url] = { state, stateSince: now, anchor: now, startedAt: now, admitted: false, everActive: state === 'ACTIVE', provisional: {}, totals: emptyTuple() };
        } else if (session.state !== state) {
            if (state === 'ACTIVE') {
                if (session.everActive) {
                    const wake = [0, 0, 1, now];
                    addTuple(session.provisional[localDay(now)] ||= emptyTuple(), wake);
                    addTuple(session.totals, wake);
                }
                session.everActive = true;
            }
            session.state = state;
            session.stateSince = now;
        }
    }
    settle(runtime, now);
}
export function desiredStates(runtime, allowed) {
    const desired = new Map();
    for (const tab of Object.values(runtime.tabs)) {
        if (!tab.canonicalUrl || !allowed.has(tab.canonicalUrl)) continue;
        const state = runtime.idle === 'locked' ? 'FROZEN'
            : tab.active ? (tab.windowId === runtime.focus ? (runtime.idle === 'active' ? 'ACTIVE' : 'IDLE_FOCUS') : (runtime.idle === 'active' ? 'VISIBLE' : 'FROZEN'))
                : runtime.idle === 'active' ? 'BACKGROUND' : 'FROZEN';
        if (!desired.has(tab.canonicalUrl) || WEIGHTS[state] > WEIGHTS[desired.get(tab.canonicalUrl)]) desired.set(tab.canonicalUrl, state);
    }
    return desired;
}
