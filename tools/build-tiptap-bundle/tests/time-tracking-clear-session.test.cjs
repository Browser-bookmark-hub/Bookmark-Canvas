const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
require('fake-indexeddb/auto');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const moduleAt = name => import(pathToFileURL(path.join(root, 'history_html/tracking', name)));
const now = +new Date(2026, 11, 8, 12);

function session(overrides) {
    return {
        state: 'ACTIVE',
        stateSince: now - 100000,
        anchor: now,
        startedAt: now - 100000,
        admitted: true,
        everActive: true,
        provisional: {},
        totals: [120000, 100000, 2, now],
        ...overrides
    };
}

test('range cleanup resets live sessions without restarting capped background limits', async () => {
    const c = await moduleAt('time_tracking_core.js');
    const store = await moduleAt('time_tracking_store.js');
    const runtime = c.createRuntime(now);
    runtime.seq = 1;
    runtime.sessions.a = session({});
    const backgroundSince = now - 3600000;
    runtime.sessions.b = session({
        state: 'BACKGROUND',
        stateSince: backgroundSince,
        totals: [1800000, 0, 1, now]
    });
    runtime.sessions.orphan = session({});

    const cleared = await store.commitRuntime(runtime, now, {
        id: 'clear-all-session', clearAll: true, bookmarks: new Set(['a', 'b'])
    });
    for (const url of ['a', 'b']) {
        assert.deepEqual(cleared.runtime.sessions[url].totals, [0, 0, 0, 0]);
        assert.equal(cleared.runtime.sessions[url].startedAt, now);
        assert.equal(cleared.runtime.sessions[url].totalsStartedAt, now);
        assert.equal(cleared.runtime.sessions[url].anchor, now);
    }
    assert.equal(cleared.runtime.sessions.a.everActive, true);
    assert.equal(cleared.runtime.sessions.b.everActive, false);
    assert.equal(cleared.runtime.sessions.b.stateSince, backgroundSince,
        'capped background sessions keep their original state start');
    const persisted = await store.readState();
    assert.deepEqual(persisted.runtime.sessions.a.totals, [0, 0, 0, 0],
        'reset session totals are persisted in meta');
    assert.deepEqual(persisted.runtime.sessions.b.totals, [0, 0, 0, 0]);

    const continued = structuredClone(cleared.runtime);
    continued.seq++;
    c.settle(continued, now + 10000);
    assert.deepEqual(continued.sessions.a.totals, [10000, 10000, 0, now + 10000],
        'active time starts again from zero after cleanup');
    assert.deepEqual(continued.sessions.b.totals, [0, 0, 0, 0],
        'an already capped background session does not accrue another passive window');

    const today = c.localDay(now + 20000);
    const ranged = structuredClone(cleared.runtime);
    ranged.sessions.a.totals = [5000, 5000, 1, now + 5000];
    ranged.seq++;
    const afterRange = await store.commitRuntime(ranged, now + 20000, {
        id: 'clear-today-session', startDayNum: today, endDayNum: today + 1
    });
    assert.deepEqual(afterRange.runtime.sessions.a.totals, [0, 0, 0, 0]);
    assert.equal(afterRange.runtime.sessions.a.startedAt, now + 20000);
    assert.equal(afterRange.runtime.sessions.a.totalsStartedAt, now + 20000);
    assert.deepEqual(afterRange.runtime.sessions.b.totals, [0, 0, 0, 0]);

    let latestRuntime = afterRange.runtime;
    for (const days of [7, 30]) {
        const rangedAgain = structuredClone(latestRuntime);
        rangedAgain.sessions.a.totals = [6000, 6000, 1, now + 6000];
        rangedAgain.sessions.a.totalsStartedAt = now;
        rangedAgain.seq++;
        const result = await store.commitRuntime(rangedAgain, now + 25000, {
            id: `clear-last-${days}`, startDayNum: today - days + 1, endDayNum: today + 1
        });
        latestRuntime = result.runtime;
        assert.deepEqual(result.runtime.sessions.a.totals, [0, 0, 0, 0],
            `last-${days}-days cleanup resets the live session`);
    }

    const oldStart = now - 3 * c.DAY_MS;
    const throughStart = structuredClone(latestRuntime);
    throughStart.sessions.a.totals = [7000, 7000, 1, now + 7000];
    throughStart.sessions.a.totalsStartedAt = oldStart;
    throughStart.seq++;
    const afterStartRange = await store.commitRuntime(throughStart, now + 30000, {
        id: 'clear-session-start', startDayNum: c.localDay(oldStart), endDayNum: c.localDay(oldStart) + 1
    });
    assert.deepEqual(afterStartRange.runtime.sessions.a.totals, [0, 0, 0, 0],
        'a range covering only the session start day still resets its live total');

    const unbookmarked = structuredClone(afterStartRange.runtime);
    unbookmarked.sessions.a.totals = [3000, 3000, 0, now + 33000];
    unbookmarked.seq++;
    const afterUnbookmark = await store.commitRuntime(unbookmarked, now + 40000, {
        id: 'clear-unbookmarked-sessions', unbookmarked: true, bookmarks: new Set(['a'])
    });
    assert.deepEqual(Object.keys(afterUnbookmark.runtime.sessions), ['a'],
        'sessions for removed bookmarks are dropped with their ledger');
    assert.deepEqual(afterUnbookmark.runtime.sessions.a.totals, [3000, 3000, 0, now + 33000],
        'cleanup for a removed bookmark only keeps the retained whitelist session totals');
});
