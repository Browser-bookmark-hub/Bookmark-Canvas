const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/history_stats_service.js'), 'utf8');
const DAY = 86400000;
const now = +new Date(2026, 11, 8, 12);

test('trend reads and the ledger group deduplicated visits at local midnight', () => {
  const { context } = setup();
  const midnight = +new Date(2026, 11, 8);
  const before = { visitId: '1', visitTime: midnight - 1, transition: 'link' };
  const after = { visitId: '2', visitTime: midnight + 1, transition: 'link' };
  const lists = [[before, after], [after]];
  const local = context.dedupeAndBucketVisits(lists, now);
  assert.deepEqual([...local.dayBuckets.values()].map(tuple => tuple[0]), [1, 1]);
  assert.deepEqual([...local.dayBuckets.keys()], [Date.UTC(2026, 11, 7) / DAY, Date.UTC(2026, 11, 8) / DAY]);
  assert.equal(context.dedupeAndBucketVisits(lists, now, midnight).totalCount, 1);
});
function setup() {
  const context = vm.createContext({ console, Map, Set, Date: class extends Date { static now() { return now; } }, Promise,
    DAY_MS: DAY, DEFAULT_HISTORY_DAYS: 90, ARCHIVE_ROLLUP_DAYS: 95, REDIRECT_DEDUP_WINDOW_MS: 500, GET_VISITS_BATCH_SIZE: 100,
    internalCache: { urlMap: new Map(), recentDayBuckets: new Map(), variantsMap: new Map(), lastPurgedAt: 0, lastSyncTime: now },
    ensureMemoryLoaded: async () => {}, yieldToMainThread: async () => {}, normalizeHistoryUrl: x => x,
    extractBookmarkRawUrl: x => x.url, extractBookmarkTitle: x => x.title,
    extractLeafBookmarks: x => x.children || [],
  });
  const visits = new Map(), requests = [];
  context.historyGetVisits = async url => { requests.push(url); return visits.get(url.replace(/^https?:\/\//, '')) || []; };
  const names = ['getDayNum', 'getArchiveCutoffDay', 'localWindowStart', 'getRebuildStartDay', 'dedupeAndBucketVisits', 'getBookmarkStatsFromIndex', 'computeFolderAggregatedStats'];
  for (const name of names) {
    const start = source.indexOf(`    function ${name}(`), end = source.indexOf('\n    }', start);
    vm.runInContext(source.slice(start, end + 6), context);
  }
  const start = source.indexOf('    let visitWindowCache'), end = source.indexOf('    const HistoryStatsService', start);
  vm.runInContext(source.slice(start, end), context);
  const add = (url, day, times, lifetime = 500, latest = now) => {
    context.internalCache.urlMap.set(url, { visitCount: lifetime, lastVisitTime: latest });
    const buckets = context.internalCache.recentDayBuckets;
    if (!buckets.has(day)) buckets.set(day, new Map());
    buckets.get(day).set(url, [times.length, Math.max(...times)]);
    visits.set(url, (visits.get(url) || []).concat(times.map((visitTime, i) => ({ visitId: `${url}-${day}-${i}`, visitTime, transition: 'link' }))));
  };
  return { context, visits, requests, add };
}

test('full local buckets sum interval counts without archive totals or history reads, preserving latest visit and zero rows', async () => {
  const h = setup(), day = Math.floor(now / DAY) - 4;
  h.add('a', day, [day * DAY + 1, day * DAY + 2]);
  h.add('a', day - 1, [(day - 1) * DAY + 1]);
  h.add('zero', day - 2, [(day - 2) * DAY + 1]);
  const bounds = { start: day * DAY, end: (day + 1) * DAY };
  const result = await h.context.ensureVisitWindow(bounds);
  assert.equal(result.urlMap.get('a').visitCount, 2);
  assert.equal(result.urlMap.get('a').lastVisitTime, now);
  assert.equal(result.urlMap.get('zero').visitCount, 0);
  assert.equal(h.requests.length, 0);
  assert.equal(h.context.internalCache.urlMap.get('a').visitCount, 500);
  assert.equal(await h.context.ensureVisitWindow(bounds), result);
  assert.equal(h.context.getCachedVisitWindow(bounds), result);
  const folder = h.context.getBookmarkStatsFromIndex({ nodeType: 'folder', children: [{ url: 'a' }, { url: 'a' }, { url: 'zero' }] }, result);
  assert.equal(folder.visitCount, 2, 'folder canonical URLs are deduplicated');
});

test('saved day totals remain usable without browser visit details', async () => {
  const h = setup(), day = Math.floor(now / DAY) - 4;
  h.add('a', day, [day * DAY + 1, day * DAY + 23 * 3600000]);
  h.add('a', day + 1, [(day + 1) * DAY + 1]);
  h.visits.clear();
  h.context.historyGetVisits = async () => { throw new Error('must not split saved days'); };
  const result = await h.context.ensureVisitWindow({ start: day * DAY, end: (day + 1) * DAY });
  assert.equal(result.urlMap.get('a').visitCount, 2);
  assert.equal(h.requests.length, 0);
});

test('archived dates still require lifetime totals; partial-day requests cannot silently drop buckets', async () => {
  const h = setup(), day = Math.floor(now / DAY);
  await assert.rejects(h.context.ensureVisitWindow({ start: (day - 100) * DAY, end: (day - 99) * DAY }), /out-of-range/);
  await assert.rejects(h.context.ensureVisitWindow({ start: day * DAY + 1, end: (day + 1) * DAY }), /invalid-visit-window/);
});

test('reconciliation invalidates a cached interval and peer changes reject stale results', async () => {
  const h = setup(), day = Math.floor(now / DAY) - 4;
  h.add('a', day, [day * DAY + 1]);
  const bounds = { start: day * DAY, end: (day + 1) * DAY };
  await h.context.ensureVisitWindow(bounds);
  h.context.internalCache.urlMap = new Map(h.context.internalCache.urlMap);
  assert.equal(h.context.getCachedVisitWindow(bounds), null);
  h.context.internalCache.staleByPeer = true;
  await assert.rejects(h.context.ensureVisitWindow(bounds), /stale/);
});

test('daily ledger counting deduplicates redirects and excludes reloads', () => {
  const h = setup(), start = now - DAY;
  const result = h.context.dedupeAndBucketVisits([[{ visitId: '1', visitTime: start - 20, transition: 'link' }, { visitId: '2', referringVisitId: '1', visitTime: start + 20, transition: 'link' }, { visitId: '3', visitTime: start + 40, transition: 'reload' }, { visitId: '4', visitTime: start + 100, transition: 'link' }]], now, start);
  assert.equal(result.totalCount, 2);
});

test('ledger, tracking and scan boundaries follow calendar days across DST and UTC offsets', async () => {
  const { localDay, splitInterval } = await import('../../../Bookmark-Canvas-main/history_html/tracking/time_tracking_core.js');
  const { context } = setup();
  const previous = process.env.TZ;
  try {
    for (const timezone of ['Asia/Shanghai', 'America/New_York', 'UTC', 'Pacific/Auckland']) {
      process.env.TZ = timezone;
      for (const [month, date, hours] of [[2, 8, 23], [10, 1, 25]]) {
        const start = +new Date(2026, month, date), end = +new Date(2026, month, date + 1);
        if (timezone === 'America/New_York') assert.equal((end - start) / 3600000, hours);
        const day = localDay(start);
        const samples = [start - 1, start, end - 1, end];
        const buckets = context.dedupeAndBucketVisits([samples.map(visitTime => ({ visitTime }))], end).dayBuckets;
        assert.deepEqual([...buckets].map(([key, tuple]) => [key, tuple[0]]), [[day - 1, 1], [day, 2], [day + 1, 1]]);
        const days = {};
        splitInterval(days, start - 1, end + 1, 'ACTIVE');
        assert.deepEqual(Object.keys(days).map(Number), [...buckets.keys()]);
        assert.equal(days[day][0], end - start);
        const anchor = +new Date(2026, month, date + 89, 23, 59);
        assert.equal(context.localWindowStart(anchor), start);
        assert.equal(context.getRebuildStartDay(anchor), day);
        assert.equal(context.getArchiveCutoffDay(anchor), day - 5);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
