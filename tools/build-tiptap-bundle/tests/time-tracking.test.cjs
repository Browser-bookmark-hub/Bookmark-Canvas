const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const moduleAt = name => import(pathToFileURL(path.join(root, 'history_html/tracking', name)));
const now = +new Date(2026, 11, 8, 12);

test('same URL uses highest weight; first activation is not a wake; flash segments are rejected', async () => {
  const c = await moduleAt('time_tracking_core.js');
  const r = c.createRuntime(now);
  r.focus = 1;
  r.tabs = { 1: { canonicalUrl: 'a', windowId: 1, active: true }, 2: { canonicalUrl: 'a', windowId: 1, active: false } };
  c.transition(r, c.desiredStates(r, new Set(['a'])), now);
  c.settle(r, now + 2000);
  assert.deepEqual(r.pending, {});
  c.transition(r, new Map([['a', 'BACKGROUND']]), now + 5000);
  c.transition(r, new Map([['a', 'ACTIVE']]), now + 15000);
  c.settle(r, now + 20000);
  const total = c.summarize(c.mergeRecord(null, 'a', r.pending.a, now), null, now);
  assert.equal(total.pureActiveMs, 10000);
  assert.equal(total.compositeMs, 11000);
  assert.equal(total.wakeCount, 1);
  assert.deepEqual(r.sessions.a.totals, [11000, 10000, 1, now + 20000]);
  c.transition(r, new Map(), now + 20000);
  c.transition(r, new Map([['a', 'ACTIVE']]), now + 21000);
  c.transition(r, new Map(), now + 22000);
  assert.equal(c.summarize(c.mergeRecord(null, 'a', r.pending.a, now), null, now).wakeCount, 1);
});

test('local midnight splits; rollup preserves totals; recent cleanup preserves archive; old detail is unavailable', async () => {
  const c = await moduleAt('time_tracking_core.js');
  const start = +new Date(2026, 11, 7, 23, 59, 55), days = {};
  c.splitInterval(days, start, start + 10000, 'ACTIVE');
  assert.deepEqual(Object.values(days).map(x => x[0]), [5000, 5000]);
  const record = c.mergeRecord(null, 'a', days, now);
  const before = c.summarize(record, null, now);
  c.rollup(record, now + 96 * c.DAY_MS);
  assert.deepEqual(c.summarize(record, null, now + 96 * c.DAY_MS), before);
  assert.equal(Object.keys(record.recentDays).length, 0);
  c.clearRecord(record, { startDayNum: c.localDay(now), endDayNum: c.localDay(now) + 1 });
  assert.equal(record.archive[0], 10000);
  assert.throws(() => c.summarize(record, { start: (c.localDay(now) - 100) * c.DAY_MS, end: c.localDay(now) * c.DAY_MS }, now), /out-of-range/);
  assert.equal(c.clearRecord(record, { clearAll: true }), null);
});

test('background segment is capped at 30 minutes and locked periods add nothing', async () => {
  const c = await moduleAt('time_tracking_core.js'), r = c.createRuntime(now);
  c.transition(r, new Map([['a', 'ACTIVE']]), now);
  c.transition(r, new Map([['a', 'BACKGROUND']]), now + 5000);
  c.transition(r, new Map([['a', 'FROZEN']]), now + 8 * 3600000);
  c.settle(r, now + 12 * 3600000);
  const total = c.summarize(c.mergeRecord(null, 'a', r.pending.a, now), null, now);
  assert.equal(total.compositeMs, 5000 + 180000);
});

test('atomic commit position, cleanup retries, restart and search rebuild preserve independent ledgers', async () => {
  require('fake-indexeddb/auto');
  const c = await moduleAt('time_tracking_core.js'), store = await moduleAt('time_tracking_store.js');
  const { openSearchDb } = await import(pathToFileURL(path.join(root, 'history_html/search/open_search_db.js')));
  const db = await openSearchDb();
  await db.put('meta', { keep: true }, 'bookmark_visit_analytics');
  const r = c.createRuntime(now);
  c.transition(r, new Map([['a', 'ACTIVE'], ['b', 'ACTIVE']]), now);
  c.settle(r, now + 10000); r.seq++;
  const committed = await store.commitRuntime(r, now + 10000);
  await store.commitRuntime(r, now + 11000); // crash after DB commit, before session reset
  assert.equal(c.summarize((await store.readRecords(['a']))[0], null, now).pureActiveMs, 10000);
  assert.deepEqual(committed.runtime.sessions.a.totals, [10000, 10000, 0, now + 10000]);
  const resumed = structuredClone(committed.runtime);
  c.settle(resumed, now + 20000); resumed.seq++;
  const cleared = await store.commitRuntime(resumed, now + 20000, { id: 'clear-1', startDayNum: c.localDay(now), endDayNum: c.localDay(now) + 1 });
  assert.equal((await store.readRecords()).length, 0);
  await store.commitRuntime(resumed, now + 21000, { id: 'clear-1', clearAll: true });
  const next = structuredClone(cleared.runtime);
  c.settle(next, now + 25000); next.seq++;
  await store.commitRuntime(next, now + 25000);
  assert.equal(c.summarize((await store.readRecords(['a']))[0], null, now).pureActiveMs, 5000);
  next.seq++;
  await store.commitRuntime({ ...next, pending: {} }, now + 25000, { id: 'missing', unbookmarked: true, bookmarks: new Set(['a']) });
  assert.deepEqual((await store.readRecords()).map(r => r.canonicalUrl), ['a']);
  assert.deepEqual(await db.get('meta', 'bookmark_visit_analytics'), { keep: true });
  await db.clear('records'); await db.clear('shards');
  assert.equal((await store.readRecords()).length, 1);
  const beforeRollback = await store.readRecords();
  const failed = structuredClone((await store.readState()).runtime); failed.seq++;
  await assert.rejects(store.commitRuntime(failed, now + 30000, { id: 'changed-during-delete', unbookmarked: true, bookmarks: new Set(), validateReferences: () => false }));
  assert.deepEqual(await store.readRecords(), beforeRollback, 'failed cleanup rolls all record deletions back');
  assert.equal((await store.readState()).receipts['changed-during-delete'], undefined);
  let receiptState = await store.readState();
  for (let i = 0; i < 80; i++) {
    const runtime = structuredClone(receiptState.runtime); runtime.seq++;
    receiptState = await store.commitRuntime(runtime, now + 30000 + i, { id: `bounded-${i}`, unbookmarked: true, bookmarks: new Set(['a']) });
  }
  assert.equal(Object.keys(receiptState.receipts).length, store.RECEIPT_LIMIT);
  assert.equal(receiptState.receipts['bounded-0'], undefined);
  const retry = structuredClone(receiptState.runtime); retry.seq++;
  await store.commitRuntime(retry, now + 40000, { id: 'bounded-79', clearAll: true });
  assert.equal((await store.readRecords()).length, 1, 'retained receipts still suppress repeated cleanup');
  db.close();
});


test('settling unchanged or frozen sessions creates no empty write deltas', async () => {
  const c = await moduleAt('time_tracking_core.js'), runtime = c.createRuntime(now);
  c.transition(runtime, new Map([['a', 'ACTIVE']]), now);
  c.settle(runtime, now + 5000);
  runtime.pending = {};
  c.settle(runtime, now + 5000);
  assert.deepEqual(runtime.pending, {});
  c.transition(runtime, new Map([['a', 'FROZEN']]), now + 5000);
  c.settle(runtime, now + 300000);
  assert.deepEqual(runtime.pending, {});
});

for (const state of ['IDLE_FOCUS', 'VISIBLE']) test(`${state} caps an 8-hour absence, including repeated reads and recovery`, async () => {
  const c = await moduleAt('time_tracking_core.js'), r = c.createRuntime(now);
  c.transition(r, new Map([['a', 'ACTIVE']]), now);
  c.transition(r, new Map([['a', state]]), now + 5000);
  c.settle(r, now + 20 * 60000 + 5000);
  const recovered = structuredClone(r);
  c.settle(recovered, now + 8 * 3600000);
  c.transition(recovered, new Map([['a', 'ACTIVE']]), now + 8 * 3600000);
  c.settle(recovered, now + 8 * 3600000 + 5000);
  const total = c.summarize(c.mergeRecord(null, 'a', recovered.pending.a, now), null, now);
  assert.equal(total.compositeMs, 10000 + c.PASSIVE_LIMIT * c.WEIGHTS[state]);
  assert.equal(total.pureActiveMs, 10000);
  assert.equal(total.wakeCount, 1);
});
test('idle freezes unfocused visible tabs even when another window remains active', async () => {
  const c = await moduleAt('time_tracking_core.js'), r = c.createRuntime(now);
  r.focus = 1; r.idle = 'idle';
  r.tabs = { 1: { canonicalUrl: 'a', windowId: 2, active: true }, 2: { canonicalUrl: 'b', windowId: 1, active: true } };
  const states = c.desiredStates(r, new Set(['a', 'b']));
  assert.equal(states.get('a'), 'FROZEN');assert.equal(states.get('b'), 'IDLE_FOCUS');
});


test('session totals survive admission, pending flushes, midnight and reads, and reset on reopening', async () => {
  const c = await moduleAt('time_tracking_core.js');
  const start = +new Date(2026, 11, 7, 23, 59, 55);
  const runtime = c.createRuntime(start);
  c.transition(runtime, new Map([['a', 'ACTIVE']]), start);
  c.settle(runtime, start + 2000);
  assert.deepEqual(runtime.pending, {});
  assert.deepEqual(runtime.sessions.a.totals, [2000, 2000, 0, start + 2000]);
  c.settle(runtime, start + 10000);
  assert.equal(Object.keys(runtime.pending.a).length, 2);
  assert.deepEqual(runtime.sessions.a.provisional, {});
  assert.deepEqual(runtime.sessions.a.totals, [10000, 10000, 0, start + 10000]);
  runtime.pending = {};
  c.transition(runtime, new Map([['a', 'BACKGROUND']]), start + 10000);
  c.transition(runtime, new Map([['a', 'ACTIVE']]), start + 20000);
  const projected = structuredClone(runtime);
  c.settle(projected, start + 25000);
  c.settle(projected, start + 25000);
  assert.deepEqual(projected.sessions.a.totals, [16000, 15000, 1, start + 25000]);
  assert.deepEqual(runtime.sessions.a.totals, [11000, 10000, 1, start + 20000]);
  c.transition(runtime, new Map(), start + 25000);
  c.transition(runtime, new Map([['a', 'ACTIVE']]), start + 30000);
  assert.deepEqual(runtime.sessions.a.totals, [0, 0, 0, 0]);
  c.settle(runtime, start + 32000);
  assert.deepEqual(runtime.sessions.a.totals, [2000, 2000, 0, start + 32000]);
});

test('old journals migrate only recoverable session data without borrowing historical pending totals', async () => {
  const c = await moduleAt('time_tracking_core.js');
  const runtime = c.createRuntime(now);
  const day = c.localDay(now);
  runtime.sessions.a = { state: 'ACTIVE', stateSince: now - 10000, startedAt: now - 10000,
    anchor: now, admitted: true, everActive: true, provisional: {} };
  runtime.sessions.b = { state: 'ACTIVE', stateSince: now - 2000, startedAt: now - 2000,
    anchor: now, admitted: false, everActive: true, provisional: { [day]: [2000, 2000, 0, now] } };
  runtime.pending.a = { [day]: [100000, 100000, 5, now] };
  c.settle(runtime, now + 1000);
  assert.deepEqual(runtime.sessions.a.totals, [1000, 1000, 0, now + 1000]);
  assert.equal(runtime.sessions.a.totalsStartedAt, now);
  assert.deepEqual(runtime.sessions.b.totals, [3000, 3000, 0, now + 1000]);
  assert.equal(runtime.sessions.b.totalsStartedAt, now - 2000);
  c.settle(runtime, now + 2000);
  assert.equal(runtime.sessions.b.totals[0], 4000);
  assert.equal(runtime.pending.a[day][0], 102000);
});
