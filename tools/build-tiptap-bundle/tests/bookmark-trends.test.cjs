const { test } = require('node:test');
const assert = require('node:assert/strict');
const chartData = import('../../../Bookmark-Canvas-main/history_html/charts/bookmark_days.js');
const trendView = import('../../../Bookmark-Canvas-main/history_html/charts/bookmark_trends.js');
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

test('trend range presets and custom dates select the same local-day rows', async () => {
    const { selectTrendRows } = await trendView;
    const snapshot = Array.from({ length: 90 }, (_, index) => ({
        date: new Date(Date.UTC(2026, 0, index + 1)), visits: index, wakes: 0, time: 0
    }));
    assert.equal(selectTrendRows(snapshot, { preset: 'all' }).length, 90);
    assert.equal(selectTrendRows(snapshot, { preset: '7' }).length, 7);
    assert.equal(selectTrendRows(snapshot, { preset: '30' }).length, 30);
    const custom = selectTrendRows(snapshot, { preset: 'custom', start: '2026-01-10', end: '2026-01-12' });
    assert.deepEqual(custom.map(row => row.date.toISOString().slice(0, 10)), ['2026-01-10', '2026-01-11', '2026-01-12']);
});

test('trend filenames use the selected calendar days across years and keep the date suffix for long titles', async () => {
    const { trendExportName } = await trendView;
    const rows = ['2025-12-31', '2026-01-01'].map(day => ({ date: new Date(day + 'T00:00Z') }));
    assert.equal(trendExportName(rows, '学习/资料', 'folder', true), '书签画布-文件夹-学习_资料-20251231-20260101');
    assert.equal(trendExportName(rows, 'Web Docs', 'bookmark', false), 'Bookmark-Canvas-Bookmark-Web-Docs-20251231-20260101');
    assert.equal(trendExportName(rows, 'example.com', 'domain', true), '书签画布-域名-example.com-20251231-20260101');
    const name = trendExportName(rows, '📚'.repeat(100), 'bookmark', true);
    assert.ok(Buffer.byteLength(name + '.png') < 255);
    assert.ok(name.endsWith('-20251231-20260101'));
});

test('trend CSV headers localize metric column names and period labels in Chinese and English', async () => {
    const { trendCsvHeaders } = await trendView;
    assert.deepEqual(
        trendCsvHeaders('近7天', true),
        ['日期', '访问次数（近7天）', '唤醒次数（近7天）', '综合毫秒（近7天）']
    );
    assert.deepEqual(
        trendCsvHeaders('Last 7 days', false),
        ['date', 'visits (Last 7 days)', 'wakes (Last 7 days)', 'activeTimeMs (Last 7 days)']
    );
});

test('read-only trend uses local labels, available zeros and unavailable nulls without opening the chart', async () => {
    const { readTrendProtocol } = await trendView;
    const { localDay, DAY_MS } = await accounting;
    const day = localDay(Date.now());
    const today = new Date(day * DAY_MS).toISOString().slice(0, 10);
    const options = { start: today, end: today, node: { url: 'https://a.test', title: 'A' }, identity: { id: 'id-a' } };
    const prior = global.window;
    try {
        global.window = {
            CanvasExportInfo: { addToProtocol: (protocol, meta) => ({ ...protocol, sectionMeta: meta }) },
            HistoryStatsService: { normalizeHistoryUrl: u => u, getSingleUrlVisitDays: async () => new Map() },
            TimeTrackingClient: { readDays: async () => { throw Error('unavailable'); } }
        };
        const result = await readTrendProtocol(options);
        assert.equal(result.items[0].id, 'id-a');
        assert.deepEqual(result.items[0].searchMeta.daily, [{ date: today, visits: 0, wakes: null, activeTimeMs: null }]);
        assert.equal(result.sectionMeta.scope.availability.tracking, 'unavailable');
        assert.match(result.sectionMeta.guide, /UTC midnight/);
        const start = new Date((day - 6) * DAY_MS).toISOString().slice(0, 10);
        const week = await readTrendProtocol({ ...options, start, zh: true });
        assert.match(week.sectionMeta.guide, /UTC 零点/);
        const daily = week.items[0].searchMeta.daily;
        assert.equal(daily.length, 7);
        assert.equal(daily[0].date, start);
        assert.equal(daily.at(-1).date, today);
        for (const field of ['visitCountRange', 'wakeCountRange', 'activeTimeRange']) {
            assert.deepEqual(week.sectionMeta.ranges[field], {
                start: Date.parse(start + 'T00:00:00Z'),
                end: Date.parse(today + 'T00:00:00Z') + DAY_MS
            });
        }
        await assert.rejects(readTrendProtocol({ ...options, start: '2026-02-30' }), /dates/);
        await assert.rejects(readTrendProtocol({ ...options, start: '2000-01-01' }), /90/);
    } finally { global.window = prior; }
});
