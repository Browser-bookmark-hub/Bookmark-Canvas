const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const source = fs.readFileSync(path.join(root, 'history_html/canvas_clipboard.js'), 'utf8');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');

function setup(t, response) {
  const { window: w } = new JSDOM('', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  t.after(() => w.close());
  const reads = [], requests = [];
  let broadcast;
  w.chrome = {
    storage: { local: { get(keys, cb) {
      reads.push(...keys);
      cb({ 'bcs:clipboard-limit': 11, 'bcs:clipboard-ttl': 9,
        'bcs:clipboard-history': { activeEntryId: 'old', entries: [{ id: 'old' }] } });
    } } },
    runtime: {
      sendMessage(message, cb) { requests.push(message.operation); response(cb); },
      onMessage: { addListener(fn) { broadcast = fn; } }
    }
  };
  w.eval(source);
  return { api: w.CanvasClipboard, requests, reads, broadcast };
}

test('one worker snapshot serves concurrent clipboard startup calls without extra page reads', async t => {
  let reply;
  const { api, requests, reads } = setup(t, cb => { reply = cb; });
  const first = api.init(), second = api.init();
  reply({ success: true, state: { limit: 10, ttl: 8, activeEntryId: 'a', entries: [{ id: 'a' }] } });
  await Promise.all([first, second]);
  assert.deepEqual(requests, ['get-state']);
  assert.deepEqual(reads, []);
  assert.equal(api.getState().activeEntryId, 'a');
  assert.equal(api.getState().ttl, 8);
});

test('a late startup reply cannot undo an incoming clipboard broadcast', async t => {
  let reply;
  const { api, broadcast } = setup(t, cb => { reply = cb; });
  const ready = api.init();
  broadcast({ action: 'canvasClipboardStateBroadcast', state: { entries: [{ id: 'new' }] } });
  reply({ success: true, state: { entries: [] } });
  await ready;
  assert.equal(api.getState().entries[0].id, 'new');
});

test('an unavailable worker falls back to saved entries without reactivating a cut', async t => {
  const { api } = setup(t, cb => cb(null));
  const state = await api.init();
  assert.equal(state.limit, 11);
  assert.equal(state.ttl, 9);
  assert.equal(state.entries[0].id, 'old');
  assert.equal(state.activeEntryId, null);
});

test('the worker reads clipboard entries and preferences atomically with no startup write', async () => {
  const reads = [];
  const ctx = vm.createContext({
    async storageLocalGet(keys, strict) {
      reads.push([Array.from(keys), strict]);
      return { 'bcs:clipboard-history': { limit: 6, entries: [{ id: 'a' }] },
        'bcs:clipboard-limit': 12, 'bcs:clipboard-ttl': 30 };
    }
  });
  vm.runInContext(background.slice(background.indexOf('const CANVAS_CLIPBOARD_STORAGE_KEY'),
    background.indexOf('function hasRunnableCanvasForegroundPort')), ctx);
  const result = await ctx.handleCanvasClipboardMutation({ operation: 'get-state' });
  assert.deepEqual(reads, [[['bcs:clipboard-history', 'bcs:clipboard-limit', 'bcs:clipboard-ttl'], true]]);
  assert.equal(result.state.limit, 6);
  assert.equal(result.state.ttl, 30);
  assert.equal(result.state.entries[0].id, 'a');
});
