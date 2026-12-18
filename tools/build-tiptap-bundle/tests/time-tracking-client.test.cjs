const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('client reuses unchanged projections, refreshes pending time, and retries reads invalidated by cleanup', async () => {
  const now = +new Date(2026, 11, 8, 12), day = Date.UTC(2026, 11, 8) / 86400000;
  let revision = 1, rows = [{ canonicalUrl: 'test.example', archive: [0, 0, 0, 0], recentDays: { [day]: [6000, 4000, 2, now] } }], pending = {}, calls = 0, blocked;
  global.chrome = { runtime: { async sendMessage(message) {
    calls++;
    const result = { success: true, revision, records: message.revision === revision && !message.urls ? null : structuredClone(rows), pending: structuredClone(pending), settings: { metricMode: 'active' }, now };
    if (blocked) { const wait = blocked; blocked = null; await wait; }
    return result;
  } } };
  await import(pathToFileURL(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/tracking/time_tracking_client.js')).href);
  const client = global.TimeTrackingClient;
  const initial = await client.ensure();
  assert.equal(initial.get('test.example').activeTimeMs, 6000);
  assert.equal(await client.ensure(), initial, 'unchanged snapshot reuses the projection');
  pending = { 'test.example': { [day]: [2000, 2000, 1, now] } };
  const active = await client.ensure();
  assert.equal(active.get('test.example').activeTimeMs, 8000);
  assert.equal(active.get('test.example').wakeCount, 3);
  assert.equal(initial.get('test.example').activeTimeMs, 6000, 'exported old map remains immutable');
  let resume;
  blocked = new Promise(resolve => { resume = resolve; });
  const before = calls, inFlight = client.ensure();
  await Promise.resolve();
  revision++; rows = []; pending = {}; client.release(); resume();
  assert.equal((await inFlight).size, 0, 'stale response cannot refill the cache after cleanup');
  assert.equal(calls, before + 2, 'invalidated read is fetched again');
});

test('full duration follows the current language, with a fallback for older browsers', async () => {
  await import(pathToFileURL(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/tracking/time_tracking_client.js')).href);
  const client=global.TimeTrackingClient, native=Intl.DurationFormat;
  try {
    global.currentLang='zh_CN';
    assert.match(client.format(3723000),/1.*小时.*2.*分.*3.*秒/);
    Intl.DurationFormat=undefined;
    assert.equal(client.format(3723000),'1小时 2分钟 3秒');
    assert.equal(client.format(0),'—');
    assert.equal(client.format(3723000,true),'1.0h');
    global.currentLang='en';assert.equal(client.format(3723000),'1h 2m 3s');
  } finally {Intl.DurationFormat=native;delete global.currentLang;}
});

test('daily reads reuse committed rows with fresh pending time and retry after release', async () => {
  let hold, release, last;
  const saved = { canonicalUrl: 'one.test', recentDays: { 1: [10, 0, 1, 0] } };
  global.chrome = { runtime: { async sendMessage(message) {
    last = message;
    if (hold) { const wait = hold; hold = null; await wait; }
    const hit = message.ifRevision === 3 && message.ifGeneration === 2;
    return { success: true, mode: hit ? 'unchanged' : 'full', generation: 2, revision: 3,
      records: hit ? null : message.urls ? [] : [saved], now: 86400000,
      settings: { metricMode: 'composite' }, pending: { 'one.test': { 1: [hit ? 7 : 2, 0, 0, 0] } } };
  } } };
  await import(pathToFileURL(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/tracking/time_tracking_client.js')).href + '?days');
  const client = global.TimeTrackingClient;
  await client.ensure();
  const result = await client.readDays(['one.test']);
  assert.equal(result.mode, 'unchanged');
  assert.equal(result.records[0].recentDays[1][0], 10);
  assert.equal(result.pending['one.test'][1][0], 7);
  hold = new Promise(resolve => { release = resolve; });
  const loading = client.readDays(['one.test']);
  client.release();
  release();
  assert.deepEqual((await loading).records, []);
  assert.equal(last.ifRevision, undefined);
});
