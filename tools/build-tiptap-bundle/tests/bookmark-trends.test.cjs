const { test } = require('node:test');
const assert = require('node:assert/strict');
const chartData = import('../../../Bookmark-Canvas-main/history_html/charts/bookmark_days.js');
const accounting = import('../../../Bookmark-Canvas-main/history_html/tracking/time_tracking_core.js');

test('bookmark trends span 90 local dates and merge only the requested URL, without archive or double counting', async () => {
    const { bookmarkDays } = await chartData;
    const { localDay } = await accounting;
    const now = +new Date(2026, 0, 2, 0, 15);
    const today = localDay(now);
    const url = 'example.org/';
    const record = { canonicalUrl: url, archive: [999, 999, 999, 0], recentDays: {
        [today - 90]: [42, 42, 42, 0], [today]: [10000, 5000, 2, 0]
    } };
    const snapshot = { now, records: [record], pending: {
        [url]: { [today]: [6000, 3000, 1, now] }, 'another.org/': { [today]: [13, 13, 13, now] }
    } };
    const visits = new Map([[today - 89, [10, 0]], [today, [4, now]]]);
    const result = bookmarkDays(today, visits, snapshot, url);
    assert.equal(result.length, 90);
    assert.equal(result[0].visits, 10);
    assert.equal(result.at(-3).date.toISOString().slice(0, 10), '2025-12-31');
    assert.deepEqual(result.at(-1), { date: new Date('2026-01-02T00:00Z'), visits: 4, time: 16000, wakes: 3 });
    assert.equal(record.recentDays[today][0], 10000);
    assert.equal(result.reduce((sum, r) => sum + r.wakes, 0), 3);
});

test('unavailable data is distinct from a day with zero activity', async () => {
    const { bookmarkDays } = await chartData;
    const noTime = bookmarkDays(20000, new Map(), undefined, 'example.org/')[0];
    assert.equal(noTime.time, null);
    assert.equal(noTime.visits, 0);
    const noVisits = bookmarkDays(20000, undefined, { records: [] }, 'example.org/')[0];
    assert.equal(noVisits.visits, null);
    assert.equal(noVisits.wakes, 0);
});

test('folder trends sum saved and pending values by local date only for distinct member URLs', async () => {
    const { bookmarkDays } = await chartData;
    const { localDay } = await accounting;
    const now = Date.now(), today = localDay(now);
    const snapshot = {
        now,
        records: [
            { canonicalUrl: 'a', recentDays: { [today - 1]: [100, 30, 1, now] } },
            { canonicalUrl: 'b', recentDays: { [today - 1]: [60, 20, 3, now] } },
            { canonicalUrl: 'outside', recentDays: { [today]: [999, 999, 999, now] } }
        ],
        pending: { c: { [today]: [50, 20, 2, now] }, outside: { [today]: [9, 9, 9, now] } }
    };
    const rows = bookmarkDays(today, new Map(), snapshot, new Set(['a', 'b', 'a', 'c']));
    assert.deepEqual(rows.at(-2), { date: rows.at(-2).date, visits: 0, time: 160, wakes: 4 });
    assert.deepEqual(rows.at(-1), { date: rows.at(-1).date, visits: 0, time: 50, wakes: 2 });
});
