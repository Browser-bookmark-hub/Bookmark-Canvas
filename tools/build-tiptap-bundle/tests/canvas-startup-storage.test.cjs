const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const scripts = ['storageBCS/storageBCS_core.js', 'bookmark_canvas_module.js'].map(filename =>
  new vm.Script(fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html', filename), 'utf8'), { filename })
);
const id = 'temp-section-A-1';
const key = 'bcs:section:' + id;
const plain = obj => JSON.parse(JSON.stringify(obj));

function setup(t) {
  const dom = new JSDOM('<div id="canvasWorkspace"></div>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  const ctx = dom.getInternalVMContext();
  for (const script of scripts) script.runInContext(ctx);
  const raw = {
    id, title: 'Card', label: 'A-1', tempKind: 'regular', sectionMeta: { custom: { value: 4 } },
    items: [{ id: 'folder', title: 'Folder', type: 'folder', children: [
      { id: 'leaf', title: 'One', url: 'https://one.test/', tags: [{ text: 'test', color: 'red' }],
        note: 'Note', noteColor: 'orange', extra: { list: [1] } }
    ] }]
  };
  const data = { [key]: raw, 'bcs:canvas': JSON.stringify({ nodes: [
    { id, type: 'file', x: 10, y: 10, width: 320, height: 260 }
  ], edges: [] }) };
  const restore = startupRestore => w.__buildCanvasTempStateFromBcsStorage(data, { timestamp: 100 }, { startupRestore });
  const apply = state => w.__applyCanvasTempStateObject(state, { preserveRaw: true, takeOwnership: true });
  return { w, raw, restore, apply, evaluate: code => vm.runInContext(code, ctx) };
}

test('startup builds independent nodes without cloning folders or the complete tree', t => {
  const { w, raw, restore, apply, evaluate } = setup(t);
  const normal = restore(false);
  const signature = w.__buildCanvasTempStateSignature(w.__normalizeCanvasTempStateForRuntime(normal, { preserveRaw: true }));
  const clone = w.__cloneCanvasProtocolJson;
  const copiedTrees = [];
  w.__cloneCanvasProtocolJson = value => {
    if (value?.items || value?.children?.length) copiedTrees.push(value.id);
    return clone(value);
  };
  const state = restore(true);
  assert.deepEqual(plain(state), plain(normal));
  apply(state);
  assert.deepEqual(copiedTrees, []);
  assert.equal(evaluate('__canvasTempStateLastPersistedSignature'), signature);
  const snapshot = w.__buildPersistedCanvasState(state);
  const section = state.sections[0];
  const leaf = section.items[0].children[0];
  leaf.tags[0].text = 'other';
  leaf.extra.list.push(2);
  section.sectionMeta.custom.value = 9;
  section.items[0].children.push({ id: 'added' });
  assert.deepEqual(plain(snapshot), plain(normal));
  assert.equal(raw.items[0].children.length, 1);
  assert.equal(raw.items[0].children[0].tags[0].text, 'test');
  assert.deepEqual(raw.items[0].children[0].extra.list, [1]);
  assert.equal(raw.sectionMeta.custom.value, 4);
});

test('startup tracks versions from repaired runtime IDs including nested children', t => {
  const { w, raw, restore, apply } = setup(t);
  delete raw.items[0].id;
  delete raw.items[0].children[0].id;
  raw.items.push({ id: 'other', sectionId: 'old', url: 'https://example.test' });
  const normal = restore(false);
  const state = restore(true);
  assert.deepEqual(plain(state), plain(normal));
  apply(state);
  const section = state.sections[0];
  assert.equal(section.items[1].sectionId, id);
  assert.ok(section.items[0].children[0].id);
  const expected = w.__buildTempSectionProtocolItems(normal.sections[0].items, id);
  assert.equal(w.__getBcsSectionPatch(section, false).base.version, w.__bcsTreeVersion(expected));
});

test('startup baseline rejects a stale edit and accepts a matching one', async t => {
  const { w, restore, apply } = setup(t);
  const state = restore(true);
  apply(state);
  const section = state.sections[0];
  const original = w.__buildTempSectionJsonProtocol(section);
  const disk = plain(original);
  const writes = [];
  const storage = { set(obj, callback) { writes.push(plain(obj)); callback(); } };
  w.__bcsStorageGet = async () => ({ [key]: disk });
  section.items[0].children[0].title = 'local';
  const save = () => {
    const patch = w.__buildTempSectionJsonProtocol(section);
    w.__trackBcsSectionPatch(section, patch, false);
    return w.__writeBcsPayload(storage, { [key]: patch });
  };
  disk.items[0].children[0].title = 'remote';
  assert.equal(await save(), false);
  assert.equal(writes.length, 0);
  disk.items = original.items;
  assert.equal(await save(), true);
  assert.equal(writes[0][key].items[0].children[0].title, 'local');
});

test('startup converts legacy trees once and preserves repaired IDs, notes and extension data', t => {
  const { w, raw, restore } = setup(t);
  raw.bookmarkTree = raw.items[0];
  delete raw.items;
  Object.assign(raw.bookmarkTree.children[0], {
    id: '', sectionId: 'old', parentId: 'folder', dateAdded: '2020-01-01T00:00:00Z',
    index: 1.7, syncing: false, tags: [{ color: 'red', text: ' tag ' }, { color: 'red', text: 'tag' }]
  });
  raw.bookmarkTree.children.push(null, { kind: 'folder', name: 'Old', children: [{ url: ' https://two.test ' }] });
  const expected = restore(false);
  w.__buildTempSectionProtocolItems = () => assert.fail('unexpected intermediate tree');
  const actual = restore(true);
  assert.deepEqual(plain(actual), plain(expected));
  actual.sections[0].items[0].children[0].extra.list.push(10);
  assert.deepEqual(raw.bookmarkTree.children[0].extra.list, [1]);
});

test('permanent snapshots are independent and restore legacy root metadata only if present', async t => {
  const { w } = setup(t);
  const raw = { version: 'a', tree: { id: '0', children: [{ id: '1', title: 'Bar', children: [] }] } };
  w.__bcsStorageGet = async () => ({ 'bcs:perm:main': raw });
  const saved = [];
  w.__persistPermanentRootMetaStorageValue = value => saved.push(value);
  const first = await w.__readPermanentTreeSnapshotRecordFromBcs();
  assert.equal(first.version, 'a');
  first.tree[0].children[0].title = 'edited';
  assert.equal(raw.tree.children[0].title, 'Bar');
  assert.deepEqual(saved, []);
  raw.rootMeta = { standardRoots: { bookmark_bar: { present: true } } };
  assert.equal((await w.__readPermanentTreeSnapshotFromBcs())[0].children[0].title, 'Bar');
  assert.deepEqual(saved, [raw.rootMeta]);
});

function startupFixture(t) {
  const { w, raw, evaluate } = setup(t);
  const reads = [], writes = [], warnings = [], positions = [];
  const disk = {
    'bcs:meta': { schemaVersion: 5, timestamp: 40 },
    'bcs:canvas': w.__formatObsidianCanvasJson({ nodes: [
      { id: 'permanent-section', type: 'file' }, { id: 'other', type: 'group' },
      { id: 'text', type: 'text', text: 'test' }, { id, type: 'file' }
    ], edges: [] }),
    [key]: raw
  };
  w.localStorage.setItem('bcs_legacy_temp_migration_done', 'true');
  let onChange;
  w.chrome = { storage: { onChanged: { addListener(fn) { onChange = fn; } }, local: {
    get(keys, cb) {
      reads.push(Array.from(keys));
      cb(Object.fromEntries(keys.filter(k => k in disk).map(k => [k, disk[k]])));
    },
    set(data, cb) { writes.push(data); cb?.(); }
  } } };
  w.__bindCanvasTempStateRealtimeSync();
  w.console.warn = (...args) => warnings.push(args);
  w.suspendCanvasLifecycleBcsWrites = () => { w.__canvasLifecycleBcsWriteSuspended = true; };
  w.__saveCanvasTempStateToBcsStorage = async state => writes.push(state);
  w.__finalizeTempNodesLoad = opts => positions.push(opts);
  return { w, disk, reads, writes, warnings, positions, evaluate,
    change: () => onChange({ 'bcs:canvas': { newValue: 'updated' } }, 'local') };
}

test('a startup reads layout once and requests only temporary payloads', async t => {
  const { w, disk, reads, positions, writes } = startupFixture(t);
  await w.__restoreTempNodesFromBcs();
  assert.deepEqual(reads, [['bcs:meta', 'bcs:canvas'], [key]]);
  assert.equal(positions[0].bcsStorage['bcs:canvas'], disk['bcs:canvas']);
  assert.deepEqual(writes, []);
});

test('a concurrent layout change forces a fresh permanent position read', async t => {
  const { w, positions, change } = startupFixture(t);
  const get = w.chrome.storage.local.get;
  w.chrome.storage.local.get = (keys, cb) => {
    if (keys.includes(key)) change();
    get(keys, cb);
  };
  await w.__restoreTempNodesFromBcs();
  assert.equal(positions[0].bcsStorage, null);
});

for (const failure of ['layout read', 'section read', 'bad metadata', 'bad layout', 'missing nodes', 'render']) {
  test('no demo writes after a failed startup: ' + failure, async t => {
    const { w, disk, writes, warnings, evaluate } = startupFixture(t);
    const get = w.chrome.storage.local.get;
    w.chrome.storage.local.get = (keys, cb) => {
      if (failure === 'layout read' && keys.includes('bcs:canvas')) throw Error('unavailable');
      if (failure === 'section read' && keys.includes(key)) return cb(undefined);
      get(keys, cb);
    };
    if (failure === 'bad metadata') delete disk['bcs:meta'];
    if (failure === 'bad layout') disk['bcs:canvas'] = '{';
    if (failure === 'missing nodes') disk['bcs:canvas'] = '{"nodes":null}';
    if (failure === 'render') w.__finalizeTempNodesLoad = () => { throw Error('render'); };
    await w.__restoreTempNodesFromBcs();
    assert.equal(w.__canvasLifecycleBcsWriteSuspended, true);
    assert.equal(evaluate('__canvasTempStateBcsLoadInProgress'), false);
    assert.ok(warnings.length);
    assert.deepEqual(writes, []);
  });
}

test('an empty store still receives its first-run template', async t => {
  const { w, disk, writes, positions } = startupFixture(t);
  for (const k of Object.keys(disk)) delete disk[k];
  await w.__restoreTempNodesFromBcs();
  assert.equal(writes.length, 1);
  assert.ok(writes[0].mdNodes.length > 0);
  assert.equal(positions[0].loadedFromStorage, false);
});

test('failed permanent snapshot reads do not migrate or overwrite metadata', async t => {
  const { w } = setup(t);
  let migrations = 0;
  w.__migratePermanentMainContentFromChromeTree = async () => { migrations++; };
  w.chrome = { runtime: { lastError: { message: 'storage offline' } },
    storage: { local: { get(keys, callback) { callback({}); } } } };
  await assert.rejects(w.__readPermanentTreeSnapshotFromBcs(), /storage offline/);
  assert.equal(migrations, 0);
});

for (const phase of ['layout', 'sections', 'hidden']) {
  test('startup during ' + phase + ' handles page exit separately from tab switching', async t => {
    const { w, reads, positions, writes, warnings, evaluate } = startupFixture(t);
    const get = w.chrome.storage.local.get;
    w.chrome.storage.local.get = (keys, cb) => {
      if (phase === 'hidden') w.document.dispatchEvent(new w.Event('visibilitychange'));
      else if (keys.includes(phase === 'layout' ? 'bcs:canvas' : key)) w.dispatchEvent(new w.Event('pagehide'));
      get(keys, cb);
    };
    await w.__restoreTempNodesFromBcs();
    assert.equal(reads.length, phase === 'layout' ? 1 : 2);
    assert.equal(positions.length, phase === 'hidden' ? 1 : 0);
    assert.equal(evaluate('__canvasTempStateBcsLoadInProgress'), false);
    assert.deepEqual(writes, []);
    assert.deepEqual(warnings, []);
  });
}
