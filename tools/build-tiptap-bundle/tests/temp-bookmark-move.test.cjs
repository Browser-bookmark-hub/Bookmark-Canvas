const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = name => fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main', name + '.js'), 'utf8');
const canvas = read('history_html/bookmark_canvas_module');
const item = (id, children) => ({
  id, sectionId: 'A', title: id, type: children ? 'folder' : 'bookmark',
  url: children ? '' : 'https://example.test/same', children: children || [],
  note: 'note-' + id, noteColor: 'orange', extra: { color: 'teal' }
});

function setup(t) {
  const { window: w } = new JSDOM('<div id="canvasWorkspace"></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => w.close());
  const saves = [], alerts = [];
  w.__canvasTempStateRealtimeSyncApplying = false;
  w.alert = msg => alerts.push(msg);
  w.eval(canvas + `
    renderTempNode = applyTempSectionAutoSizeIfNeeded = scheduleDormancyUpdate = refreshTempSectionTreeInPlace = () => {};
    shouldAutoLinkTempSplit = () => false;
    allocateTempSectionId = () => 'C';
    getGridSnappedCanvasPosition = (x, y) => ({ x, y });
    window.state = CanvasState;
  `);
  let counter = 0;
  w.CanvasProtocolBridge = {
    generateTempId: () => 'fresh-' + ++counter,
    async checkTransferSources(sections, afterCheck) { return afterCheck?.(); },
    async saveTempSectionsToBcsStorage(sections, options) {
      saves.push({ sections: structuredClone(sections), options });
      return { sectionIds: sections.map(s => s.id) };
    },
    async saveCanvasSectionDeltaToBcsStorage(delta, options) {
      saves.push({ sections: structuredClone(delta.upsertSections), options, manifest: delta.state.sections });
      return { upsertSectionIds: delta.upsertSections.map(s => s.id) };
    }
  };
  const f = item('F', [item('G', [item('tempId_20260102_hash_abc1234')])]);
  const a = { id: 'A', label: 'A', items: [f, item('Y'), item('Z')] };
  const b = { id: 'B', items: [{ ...item('D', []), sectionId: 'B' }] };
  w.state.tempSections = [a, b];
  return { w, a, b, f, saves, alerts, manager: w.CanvasModule.temp };
}

test('invalid destination, cycle, missing source or duplicate ID leaves the complete batch intact', async t => {
  const { a, b, manager, saves } = setup(t);
  for (const [dest, ids, parent] of [['B', ['F'], 'missing'], ['A', ['F'], 'F'], ['A', ['F'], 'G'],
    ['A', ['F'], 'Y'], ['B', ['F', 'gone'], null], ['B', ['F'], null]]) {
    if (!parent && ids.length === 1) b.items.push({ ...item('G'), sectionId: 'B' });
    const before = JSON.stringify([a, b]);
    await assert.rejects(async () => manager.moveAcross('A', dest, ids, parent));
    assert.equal(JSON.stringify([a, b]), before);
  }
  assert.equal(saves.length, 0);
});

test('moves actual subtrees once, preserves metadata, adjusts sibling offsets and waits for both sections', async t => {
  const { a, b, f, manager, saves } = setup(t);
  await manager.moveWithin('A', ['Y', 'F', 'Y', 'G'], null, 3);
  assert.equal(a.items.map(n => n.id).join(), 'Z,F,Y');
  await manager.moveAcross('A', 'B', ['F', 'Y'], 'D');
  const roots = b.items[0].children;
  assert.equal(roots[0], f);
  assert.equal(f.parentId, 'D');
  const leaf = f.children[0].children[0];
  assert.equal(leaf.id, 'tempId_20260102_hash_abc1234');
  assert.equal(leaf.parentId, 'G');
  assert.equal(leaf.sectionId, 'B');
  assert.equal(leaf.extra.color, 'teal');
  assert.notEqual(roots[1].note, leaf.note);
  assert.equal(saves.length, 2);
  assert.equal(saves[1].options.immediate, true);
  assert.equal(saves[1].sections.map(s => s.id).sort().join(), 'A,B');
});

test('rejected, absent and incomplete writes never publish a move or use a full-save fallback', async t => {
  const { w, a, b, manager } = setup(t);
  const before = JSON.stringify([a, b]);
  for (const result of [null, false, {}, { sectionIds: ['B'] }, Error('denied')]) {
    w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => {
      if (result instanceof Error) throw result;
      return result;
    };
    await assert.rejects(async () => manager.moveAcross('A', 'B', ['F'], 'D'));
    assert.equal(JSON.stringify([a, b]), before);
  }
});

const vm = require('node:vm');
const functions = (file, names) => {
  const source = read('history_html/' + file);
  return names.split(/\s+/).filter(Boolean).map(name => {
    const start = source.search(new RegExp('^(?:async )?function ' + name + '\\(', 'm'));
    assert.notEqual(start, -1, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
  }).join('\n');
};
const menu = functions('bookmark_tree_context_menu', `
  setBookmarkClipboardState hasClipboard getLatestBookmarkClipboardForPaste finalizeBookmarkClipboardPaste
  restoreBookmarkClipboardCutClaim getTempManager ensureTempManager getTempPasteTarget normalizePastePlacement
  cutTempNodes pasteIntoTemp pasteBookmark pasteClipboardAtKeyboardCanvasPointer countPayloadNodes
  isBatchMergeDisabled batchMergeFolder batchToTempSection serializeBookmarkNode __ctxNormalizeNote __ctxNormalizeNoteColor
  cutPermanentRoots readPermanentTransferRoots moveTempToPermanent commitTempToPermanent movePermanentToTemp permanentTransferUrl verifyPermanentTransfer duplicateNode
`);
const drag = functions('bookmark_tree_drag_drop', 'computeTempInsertion moveBookmark');
const key = 'bcs:clipboard-history';
const noop = () => {};
function worker(disk = {}) {
  const source = read('background');
  const part = (a, b) => source.slice(source.indexOf(a), source.indexOf(b));
  const state = vm.createContext({
    disk,
    storageLocalGet: async () => structuredClone(disk),
    storageLocalSet: async data => {
      if (state.deny) return false;
      Object.assign(disk, structuredClone(data));
      return true;
    },
    browserAPI: { runtime: { onConnect: { addListener: handler => state.connect = handler } } },
    setTimeout(fn, delay) { state.reset = fn; state.delay = delay; return 1; },
    clearTimeout() { state.reset = null; }
  });
  vm.runInContext(
    part('const CANVAS_FOREGROUND_ACTIVE_PORT =', 'function cleanupLegacyStorageKeys') +
    part('function cloneCanvasClipboardValue', 'function hasRunnableCanvasForegroundPort') +
    part('function registerCanvasForegroundActivePortListener', 'function registerCanvasPermanentBookmarkDirtyListener') +
    'registerCanvasForegroundActivePortListener();', state);
  state.port = () => {
    let close;
    state.connect({ name: 'bookmark-canvas-foreground-active', onMessage: { addListener: noop, removeListener: noop },
      onDisconnect: { addListener: fn => close = fn, removeListener: noop } });
    return close;
  };
  state.send = (operation, data) => state.handleCanvasClipboardMutation({ operation, ...data });
  return state;
}

async function page(t, bg = worker()) {
  const env = setup(t);
  const { w } = env;
  w.chrome = {
    runtime: { sendMessage: (message, cb) => { bg.handleCanvasClipboardMutation(message).then(cb); } },
    storage: { local: {
      get(keys, cb) {
        const data = structuredClone(bg.disk);
        if (cb) cb(data);
        else return Promise.resolve(data);
      },
      async set(update) { Object.assign(bg.disk, structuredClone(update)); },
      async remove(keys) { for (const key of [keys].flat()) delete bg.disk[key]; }
    } },
    bookmarks: {}
  };
  Object.assign(w, {
    __getLang: () => ({ isEn: false }), currentLang: 'zh_CN', bookmarkClipboardActiveTtlMs: 900000, bookmarkClipboard: null, clipboardOperation: null,
    markCutNode: noop, unmarkCutNode: noop, showPasteButton: noop, hidePasteButton: noop,
    exitSelectMode: noop, deselectAll: noop, formatTimestampForTitle: () => 'Title', prompt: () => 'Merged',
    isBookmarkTreeBatchDragSelection: () => false, __ctxFlushPermanentMetadataUpdates: noop
  });
  w.console.error = noop;
  w.CanvasProtocolBridge.readPermanentMainContentFromBcs = async options => {
    assert.equal(options.requireStoredIdentityMap, true);
    return { identityMap: [{ id: '7', syncId: 'sync-7' }] };
  };
  w.eval(menu + '\n' + drag);
  w.addEventListener('canvas-clipboard-changed', e => { w.bookmarkClipboard = e.detail.activePayload; });
  w.eval(read('history_html/canvas_clipboard'));
  const cb = w.CanvasClipboard;
  await cb.init();
  return { ...env, cb, bg, first: () => bg.disk[key].entries[0] };
}

test('cut reads live content, history copies the earlier snapshot twice with independent IDs', async t => {
  const { w, a, b, f, first, cb } = await page(t);
  await w.cutTempNodes('A', ['F', 'G']);
  const history = first().data;
  assert.equal(history.nodeIds.join(), 'F');
  assert.equal(history.payload[0].children[0].id, undefined);
  f.title = 'Edited';
  f.children[0].note = 'Changed';
  f.children.push(item('new'));
  let release;
  const started = new Promise(resolve => {
    w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = () => new Promise(done => {
      resolve();
      release = () => done({ sectionIds: ['A', 'B'] });
    });
  });
  const paste = w.pasteIntoTemp({ sectionId: 'B' });
  await started;
  assert.equal(first().cutState, 'claimed');
  assert.equal(a.items[0], f);
  assert.equal(b.items.length, 1);
  release();
  await paste;
  assert.equal(first().cutState, 'consumed');
  assert.equal(b.items[1], f);
  assert.equal(f.children[0].note, 'Changed');
  assert.equal(f.children[1].sectionId, 'B');
  w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => ({ sectionIds: ['B'] });
  await cb.addStructured({ action: 'copy', source: 'temporary', payload: history.payload });
  for (let i = 0; i < 2; i++) await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(b.items.map(n => n.title).join(), 'D,Edited,F,F');
  assert.equal(new Set(b.items.slice(1).map(n => n.children[0].children[0].id)).size, 3);
});

test('claim is exclusive, failure can retry, a late callback never clears a replacement', async t => {
  const { w, bg, first, cb } = await page(t);
  await w.cutTempNodes('A', ['F']);
  const second = await page(t, bg);
  const claims = await Promise.all([cb.claimActiveStructuredForPaste(), second.cb.claimActiveStructuredForPaste()]);
  assert.equal(claims.filter(Boolean).length, 1);
  const id = first().id;
  await cb.finishClaimedCut(id, false);
  assert.equal(first().cutState, 'pending');
  await cb.claimActiveStructuredForPaste();
  await second.cb.addText('replacement');
  assert.equal(await cb.finishClaimedCut(id, false), false);
  assert.equal(cb.getActivePayload().text, 'replacement');
  assert.equal(bg.disk[key].entries[1].cutState, 'superseded');
});

test('failed history write or failed claim cannot become a local cut', async t => {
  const { w, bg, cb, alerts, a, first } = await page(t);
  bg.deny = true;
  assert.equal(await w.cutTempNodes('A', ['F']), false);
  assert.equal(cb.getActivePayload(), null);
  bg.deny = false;
  await w.cutTempNodes('A', ['F']);
  bg.deny = true;
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'pending');
  assert.equal(a.items.length, 3);
  assert.equal(alerts.length, 2);
});

test('ports, timeout, restart, cancellation and interrupted claim retain only the intended activity', async t => {
  const { w, bg, first, cb } = await page(t);
  const close = bg.port(), sidebar = bg.port();
  await w.cutTempNodes('A', ['Y']);
  const active = async () => (await bg.send('get-state')).activePayload;
  assert.equal(bg.disk[key].limit, 7);
  assert.equal(bg.disk[key].ttl, 15);
  assert.equal(bg.disk[key].activeEntryId, null);
  close();
  assert.equal(bg.reset, undefined);
  sidebar();
  assert.equal(bg.delay, 2500);
  const reload = bg.port();
  assert.equal(bg.reset, null);
  assert.equal((await active()).action, 'cut');
  reload();
  bg.reset();
  assert.equal(await active(), null);
  await w.cutTempNodes('A', ['Y']);
  assert.equal(await cb.cancelActiveCut(first().id), true);
  assert.equal(first().cutState, 'cancelled');
  await w.cutTempNodes('A', ['Y']);
  first().updatedAt -= 16 * 60000;
  assert.equal(await active(), null);
  await w.cutTempNodes('A', ['Y']);
  assert.equal((await worker(bg.disk).send('get-state')).activePayload, null);
  await cb.claimActiveStructuredForPaste();
  assert.equal((await worker(bg.disk).send('get-state')).activePayload, null);
  assert.equal(first().cutState, 'claimed');
  assert.equal((await bg.send('activate-entry', { entryId: first().id })).activePayload.action, 'copy');
});

test('missing batch member, stale target and failed blank paste retain sources and create no card', async t => {
  const { w, a, b, f, first, alerts } = await page(t);
  await w.cutTempNodes('A', ['F', 'Z']);
  a.items.pop();
  await w.pasteIntoTemp({ sectionId: 'B' });
  await w.pasteIntoTemp({ sectionId: 'B', nodeId: 'missing' }, 'after');
  await w.cutTempNodes('A', ['F']);
  w.CanvasProtocolBridge.saveCanvasSectionDeltaToBcsStorage = async () => null;
  await w.pasteClipboardAtKeyboardCanvasPointer({ kind: 'blank', pointer: {}, workspaceRect: {} });
  assert.equal(first().cutState, 'pending');
  assert.equal(w.state.tempSections.length, 2);
  assert.equal(a.items[0], f);
  assert.equal(b.items.length, 1);
  assert.equal(alerts.length, 3);
});

test('multi-source drag, merge, split and batch-to-card preserve the original roots', async t => {
  const { w, a, b, f, saves } = await page(t);
  const nodes = [{ sectionId: 'A', id: 'F' }, { sectionId: 'B', id: 'D' }];
  w.isBookmarkTreeBatchDragSelection = () => true;
  w.selectedNodeMeta = new Map(nodes.map(n => [n.id, { ...n, treeType: 'temporary' }]));
  w.getEffectiveBookmarkDragSelectionIds = () => ['F', 'D'];
  await w.moveBookmark('F', 'Y', false, { sourceTreeType: 'temporary', sourceSectionId: 'A',
    targetTreeType: 'temporary', targetSectionId: 'A', position: 'after' });
  assert.equal(a.items.map(n => n.id).join(), 'Y,F,D,Z');
  assert.equal(b.items.length, 0);
  nodes[1].sectionId = 'A';
  w.getBatchSelectionCapabilities = () => ({ hasTemp: true, tempAllSameSection: true, tempNodes: nodes });
  await w.batchMergeFolder();
  const folder = a.items.at(-1);
  assert.equal(folder.title, 'Merged');
  assert.equal(folder.children[0], f);
  assert.equal(f.parentId, folder.id);
  await w.CanvasModule.createTempNode({ source: 'temporary', sectionId: 'A', id: folder.id }, 0, 0);
  assert.equal(w.state.tempSections[2].items[0], folder);
  assert.equal(f.sectionId, 'C');
  assert.equal(saves.at(-1).manifest.length, 3);
  const fresh = await page(t);
  fresh.w.getSelectedTempNodes = () => [{ sectionId: 'A', id: 'F' }];
  fresh.w.getSelectedPermanentNodeIds = () => [];
  await fresh.w.batchToTempSection({ clientX: 0, clientY: 0 });
  assert.equal(fresh.w.state.tempSections[2].items[0], fresh.f);
});

const permanent = { id: '7', parentId: '1', title: 'Updated', url: 'https://example.test/' };
const cutPermanent = cb => cb.addStructured({ source: 'permanent', action: 'cut', nodeIds: ['7'],
  payload: [{ ...permanent, title: 'Snapshot' }] });

test('permanent native move failure never duplicates the snapshot', async t => {
  const { w, cb, first, alerts } = await page(t);
  w.chrome.bookmarks.get = async () => [permanent];
  w.isPermanentDescendantOf = async () => false;
  w.movePermanentBookmarkNode = async () => { throw Error('denied'); };
  let creates = 0;
  w.duplicateNode = () => { creates++; };
  await cutPermanent(cb);
  await w.pasteBookmark('8', true, 'inside');
  assert.match(alerts[0], /denied/);
  assert.equal(first().cutState, 'pending');
  assert.equal(creates, 0);
});

test('permanent to temp waits for the destination and never replays partial deletion', async t => {
  const { w, cb, b, first, alerts } = await page(t);
  let removes = 0;
  w.chrome.bookmarks.getSubTree = async () => [permanent];
  w.removePermanentBookmarkNode = async () => { removes++; throw Error('denied'); };
  await cutPermanent(cb);
  const bridge = w.CanvasProtocolBridge;
  const save = bridge.saveTempSectionsToBcsStorage;
  bridge.saveTempSectionsToBcsStorage = async () => null;
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(removes, 0);
  assert.equal(first().cutState, 'pending');
  bridge.saveTempSectionsToBcsStorage = save;
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'claimed');
  assert.match(alerts.at(-1), /0\/1/);
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(removes, 1);
  assert.equal(b.items.length, 2);
  assert.equal(b.items[1].title, 'Updated');
  assert.notEqual(b.items[1].id, '7');
});

test('temp to permanent verifies current content and protects against concurrent edits or partial creation', async t => {
  for (const fault of ['partial', 'concurrent', 'mismatch', 'save', 'none']) {
    const { w, a, first, alerts } = await page(t);
    await w.cutTempNodes('A', ['Y', 'Z']);
    a.items[1].title = 'Current';
    const created = new Map();
    w.createPermanentBookmarkNode = async (node, options) => {
      if (fault === 'partial' && created.size) throw Error('partial');
      const id = String(100 + created.size);
      options.createdEvents.push({ id });
      created.set(id, { ...node, id });
      return { ...node, id };
    };
    w.CanvasProtocolBridge.readPermanentNodeNoteMeta = async id => ({ note: id === '100' ? 'note-Y' : 'note-Z', noteColor: 'orange' });
    w.chrome.bookmarks.getSubTree = async id => {
      if (fault === 'concurrent') a.items[1].note = 'newer';
      if (fault === 'mismatch') return [];
      return [created.get(id)];
    };
    if (fault === 'save') w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => null;
    await w.pasteBookmark('1', true, 'inside');
    assert.equal(created.get('100').title, 'Current');
    assert.equal(a.items.length, fault === 'none' ? 1 : 3, fault + alerts);
    assert.equal(first().cutState, fault === 'none' ? 'consumed' : 'claimed', fault + alerts);
    await w.pasteBookmark('1', true, 'inside');
    assert.equal(created.size, fault === 'partial' ? 1 : 2);
  }
});

test('BCS confirms by readback even after lost acknowledgment, rejects stale or mixed versions', async () => {
  const source = functions('storageBCS/storageBCS_core', `
    __commitBcsBookmarkTransfer __buildBcsStableJsonValue __bcsStorageSet __writeBcsLocal __writeBcsPayload
    __flushBcsBeforeTransfer __rememberBcsSectionTree __bcsTreeVersion
  `);
  const beforeSections = [{ id: 'A', items: ['Y'] }, { id: 'B', items: [] }];
  const updates = { A: { id: 'A', items: [] }, B: { id: 'B', items: ['Y'] } };
  for (const mode of ['ok', 'lost', 'partial', 'reject', 'stale', 'absent']) {
    const disk = { A: beforeSections[0], B: beforeSections[1], canvas: { nodes: [{ id: 'A' }, { id: 'B' }] } };
    disk.B = { ...disk.B, title: 'External rename' };
    if (mode === 'stale') disk.A = { id: 'A', items: ['changed'] };
    let calls = 0;
    const storage = {
      get: noop,
      set(data, done) {
        calls++;
        if (mode === 'partial') disk.B = data.B;
        else if (mode !== 'reject') Object.assign(disk, structuredClone(data));
        done();
      }
    };
    const env = vm.createContext({
      BCS_CANVAS_KEY: 'canvas', __readBcsCanvasPayload: value => value,
      __bcsPatchVersions: new WeakMap(), __bcsTreeVersions: new WeakMap(),
      __getCanvasStorageLocalArea: () => mode === 'absent' ? null : storage,
      __getCanvasRuntimeApiForPermanentStorage: () => ({ lastError: mode !== 'ok' }),
      __isBcsWriteSuspendedByCanvasLifecycle: () => false,
      __bcsStorageGet: async () => structuredClone(disk),
      __buildBcsSectionKey: id => id, __buildBcsSectionPayloadFromSection: s => s,
      __canvasTempStateBcsWriteTimer: null, __canvasTempStateBcsWritePending: null, __canvasTempStateBcsWriteWaiters: []
    });
    vm.runInContext(source, env);
    const write = env.__commitBcsBookmarkTransfer(structuredClone(updates), ['A', 'B'], { beforeSections, isCurrent: () => true });
    if (mode === 'partial') await assert.rejects(write, error => error.transferUncertain === true);
    else if (mode === 'stale') await assert.rejects(write, /变化/);
    else assert.equal(await write, mode === 'ok' || mode === 'lost');
    assert.equal(calls, ['absent', 'stale'].includes(mode) ? 0 : 1);
    assert.equal(disk.B.title, 'External rename');
  }
});

test('changing a source parent invalidates the cut, including across permanent views', async t => {
  const { w, a, b, first, manager } = await page(t);
  await w.cutTempNodes('A', ['Y']);
  await manager.moveWithin('A', ['Y'], 'F');
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'pending');
  assert.equal(b.items.length, 1);
  assert.equal(a.items[0].children.at(-1).id, 'Y');
  w.chrome.bookmarks.getSubTree = async () => [permanent];
  await w.cutPermanentRoots(['7']);
  w.chrome.bookmarks.getSubTree = async () => [{ ...permanent, parentId: '2' }];
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'pending');
  assert.equal(b.items.length, 1);
});

test('mixed drop copies permanent nodes, moves temporary originals and checks the whole selection first', async t => {
  const { w, b, f, a, saves } = await page(t);
  w.ensurePermanentMetadataLoadedForPayloads = noop;
  w.isBookmarkTreeBatchDragSelection = () => true;
  w.getEffectiveBookmarkDragSelectionIds = () => ['7', 'F'];
  w.selectedNodeMeta = new Map([['F', { sectionId: 'A', treeType: 'temporary' }]]);
  const drop = () => w.moveBookmark('F', 'D', false, { sourceTreeType: 'temporary', sourceSectionId: 'A',
    targetTreeType: 'temporary', targetSectionId: 'B', position: 'before' });
  w.chrome.bookmarks.getSubTree = async () => [];
  await drop();
  assert.equal(a.items[0], f);
  assert.equal(saves.length, 0);
  w.chrome.bookmarks.getSubTree = async () => [permanent];
  await drop();
  assert.equal(b.items.map(node => node.title).join(), 'Updated,F,D');
  assert.equal(b.items[1], f);
  assert.notEqual(b.items[0].id, '7');
  assert.equal(saves.length, 1);
});

test('failed drag cleanup cannot create another permanent copy on the next drop', async t => {
  const { w, a, alerts } = await page(t);
  const created = [];
  w.computePermanentInsertion = async () => ({ parentId: '1', index: null });
  w.createPermanentBookmarkNode = async (data, options) => {
    const node = { ...data, id: '10' };
    created.push(node);
    options.createdEvents.push(node);
    return node;
  };
  w.chrome.bookmarks.getSubTree = async () => created;
  w.chrome.bookmarks.getTree = async () => [{ id: '0', children: created }];
  w.CanvasProtocolBridge.readPermanentNodeNoteMeta = async () => ({ note: 'note-Y', noteColor: 'orange' });
  w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => null;
  for (let i = 0; i < 2; i++) {
    await w.moveBookmark('Y', '1', true, { sourceTreeType: 'temporary', sourceSectionId: 'A' });
  }
  assert.equal(created.length, 1);
  assert.equal(a.items[1].id, 'Y');
  assert.match(alerts.at(-1), /重复创建/);
});

test('replacement and expiry protect newer selections even from a stale page', async t => {
  const { w, bg, cb, first } = await page(t);
  await w.cutTempNodes('A', ['Y']);
  const other = await page(t, bg);
  await other.w.cutTempNodes('A', ['Z']);
  assert.equal(await cb.claimActiveStructuredForPaste(), null);
  assert.equal(first().cutState, 'pending');
  const claimed = await other.cb.claimActiveStructuredForPaste();
  first().updatedAt -= 16 * 60000;
  assert.equal(await other.cb.finishClaimedCut(claimed.entryId, false), false);
  assert.equal(other.cb.getActivePayload(), null);
});

test('a failed split leaves no empty card or edge and no partial tree', async t => {
  const { w, a, f } = setup(t);
  w.shouldAutoLinkTempSplit = () => true;
  w.CanvasProtocolBridge.saveCanvasSectionDeltaToBcsStorage = async ({ state, upsertSections }) => {
    assert.equal(state.edges.length, 1);
    assert.equal(state.edges[0].toNode, 'C');
    assert.equal(upsertSections.length, 2);
    assert.equal(w.state.edges.length, 0);
    return null;
  };
  await assert.rejects(w.CanvasModule.createTempNode({ source: 'temporary', sectionId: 'A', id: 'F' }, 10, 20), /保存/);
  assert.equal(a.items[0], f);
  assert.equal(w.state.tempSections.length, 2);
  assert.equal(w.state.edges.length, 0);
});

test('selection changes during a save never roll the other page back', async t => {
  const { w, a, b, manager } = setup(t);
  w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => {
    a.items[1].note = 'other page';
    return { sectionIds: ['A', 'B'] };
  };
  await assert.rejects(manager.moveAcross('A', 'B', ['Y'], 'D'), error => error.transferUncertain === true);
  assert.equal(a.items[1].note, 'other page');
  assert.equal(b.items[0].children.length, 0);
});


// Exercise the real BCS codec, delayed write queue and readback with a memory-only storage area.
function installBcs(env, disk = {}) {
  const { w, a, b } = env;
  w.chrome.storage.local = {
    get(keys, cb) {
      // Real storage returns only requested records. Unlisted cards must not
      // be discoverable through a manifest reload.
      const result = structuredClone(keys == null ? disk : Object.fromEntries(
        [keys].flat().filter(k => Object.hasOwn(disk, k)).map(k => [k, disk[k]])
      ));
      if (cb) cb(result);
      else return Promise.resolve(result);
    },
    set(values, cb) {
      Object.assign(disk, JSON.parse(JSON.stringify(values)));
      if (cb) cb();
      else return Promise.resolve();
    },
    async remove(keys) { for (const key of [keys].flat()) delete disk[key]; }
  };
  w.eval(read('history_html/storageBCS/storageBCS_core'));
  const bridge = w.CanvasProtocolBridge;
  disk['bcs:canvas'] ??= JSON.stringify({
    nodes: [a, b].map(s => ({ id: s.id, type: 'file', file: s.id + '.md', x: 0, y: 0, width: 200, height: 200 })),
    edges: []
  });
  for (const section of [a, b]) {
    disk['bcs:section:' + section.id] ??= bridge.buildTempSectionJsonProtocol(section);
    bridge.rememberSectionTree(section);
  }
  return disk;
}

test('editing an item during transfer readback saves the edit against the published tree', async t => {
  for (const [section, id] of [['B', 'D'], ['A', 'Y']]) {
    const env = await page(t);
    const { w, manager, b } = env;
    const disk = installBcs(env);
    const area = w.chrome.storage.local;
    const write = area.set;
    let edited;
    area.set = (changes, cb) => {
      area.set = write;
      write(changes, () => {
        w.renameTempItem(section, id, 'new name', { skipSave: true });
        edited = w.saveTempSectionsPatch(manager.getSection(section), { immediate: true });
        cb();
      });
    };
    await manager.moveAcross('A', 'B', ['Y'], null);
    assert.ok(await edited);
    assert.equal(disk['bcs:section:A'].items.some(n => n.id === 'Y'), false);
    assert.equal(disk['bcs:section:B'].items.filter(n => n.id === 'Y').length, 1);
    assert.equal(disk['bcs:section:B'].items.find(n => n.id === id).title, 'new name');
    assert.equal(b.items.find(n => n.id === id).title, 'new name');
  }
});

test('a pending rename cannot mask a remote insertion or fall back to a full save', async t => {
  const env = await page(t);
  const { w, manager, a } = env;
  const disk = installBcs(env);
  let fallbacks = 0;
  w.saveTempNodes = () => { fallbacks++; };
  w.renameTempItem('A', 'Z', 'new name', { skipSave: true });
  const edit = w.saveTempSectionsPatch(a);
  disk['bcs:section:A'].items.push(item('REMOTE'));
  await assert.rejects(manager.moveAcross('A', 'B', ['Y'], null), /冲突/);
  assert.equal(await edit, null);
  assert.equal(fallbacks, 0);
  assert.equal(disk['bcs:section:A'].items.map(n => n.id).join(), 'F,Y,Z,REMOTE');
  assert.equal(disk['bcs:section:B'].items.length, 1);
});

test('a valid pending rename is flushed before moving and stale pages cannot undo a move', async t => {
  const env = await page(t);
  const stale = await page(t);
  const disk = installBcs(env);
  installBcs(stale, disk);
  env.w.renameTempItem('A', 'Y', 'first edit');
  await env.manager.moveAcross('A', 'B', ['Y'], null);
  assert.equal(disk['bcs:section:B'].items.at(-1).title, 'first edit');
  stale.w.renameTempItem('B', 'D', 'stale edit', { skipSave: true });
  assert.equal(await stale.w.saveTempSectionsPatch(stale.b, { immediate: true }), null);
  assert.equal(disk['bcs:section:B'].items.at(-1).id, 'Y');
  await assert.rejects(stale.w.CanvasProtocolBridge.checkTransferSources([stale.a]), /变化/);
});

test('a split persists both trees and its edge with the real BCS codec', async t => {
  const env = await page(t);
  const { w } = env;
  const disk = installBcs(env);
  w.shouldAutoLinkTempSplit = () => true;
  await w.saveCanvasSectionDelta({ upsertSections: w.state.tempSections }, { immediate: true });
  const id = await w.CanvasModule.createTempNode({ source: 'temporary', sectionId: 'A', id: 'F' }, 10, 20);
  assert.equal(disk['bcs:section:' + id].items[0].id, 'F');
  assert.ok(!disk['bcs:section:A'].items.some(n => n.id === 'F'));
  assert.equal(JSON.parse(disk['bcs:canvas']).edges[0].toNode, id);
});

test('unreadable or incomplete metadata never authorizes source deletion, including the final check', async t => {
  for (const fault of ['throw', 'absent', 'missing-child', 'final']) {
    const { w, b, first } = await page(t);
    let removes = 0;
    w.chrome.bookmarks.getSubTree = async () => [{ ...permanent, url: '', children: [{ ...permanent, id: '8' }] }];
    w.removePermanentBookmarkNode = async () => { removes++; };
    const content = { identityMap: [{ id: '7' }, { id: '8', note: 'important', noteColor: 'blue', tags: [{ color: 'red', text: 'tag' }] }] };
    let calls = 0;
    w.CanvasProtocolBridge.readPermanentMainContentFromBcs = async options => {
      assert.equal(options.requireStoredIdentityMap, true);
      calls++;
      if (calls === 1 || (calls === 2 && fault === 'final')) return content;
      if (fault === 'missing-child') return { identityMap: [{ id: '7' }] };
      if (fault === 'absent') return null;
      throw Error('read failed');
    };
    await w.cutPermanentRoots(['7']);
    assert.equal(first().data.payload[0].children[0].note, 'important');
    await w.pasteIntoTemp({ sectionId: 'B' });
    assert.equal(removes, 0);
    assert.equal(first().cutState, fault === 'final' ? 'claimed' : 'pending');
    if (fault === 'final') {
      assert.equal(b.items.at(-1).children[0].noteColor, 'blue');
      assert.equal(b.items.at(-1).children[0].tags[0].text, 'tag');
    } else assert.equal(b.items.length, 1);
  }
});

test('HTTP URL normalization accepts the root slash but still rejects different resources and opaque URLs', async t => {
  const { w } = await page(t);
  const verify = (url, original) => w.verifyPermanentTransfer({ parentId: '1', title: 'Y', url }, { title: 'Y', url: original }, '1');
  await verify('https://example.test/', 'https://example.test');
  await assert.rejects(verify('https://example.test/x', 'https://example.test/y'), /不一致/);
  await assert.rejects(verify('custom:foo/', 'custom:foo'), /不一致/);
});

test('an unfinished permanent target survives a new page and clears after a verified retry', async t => {
  const bg = worker();
  const created = [];
  let count = 0;
  for (const phase of ['fail', 'reload', 'retry']) {
    const { a, w, alerts } = await page(t, bg);
    if (phase === 'retry') created.length = 0; // user removed the duplicate
    w.computePermanentInsertion = async () => ({ parentId: '1', index: null });
    w.createPermanentBookmarkNode = async (data, options) => {
      const node = { ...data, id: String(++count) };
      created.push(node);
      options.createdEvents.push(node);
      return node;
    };
    w.chrome.bookmarks.getSubTree = async id => [created.find(c => c.id === id)];
    w.chrome.bookmarks.getTree = async () => [{ id: '0', children: [{ id: 'different-parent', children: created }] }];
    w.CanvasProtocolBridge.readPermanentNodeNoteMeta = async () => ({ note: 'note-Y', noteColor: 'orange' });
    if (phase === 'fail') w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => null;
    await w.moveBookmark('Y', '1', true, { sourceTreeType: 'temporary', sourceSectionId: 'A' });
    assert.equal(created.length, 1);
    assert.equal(count, phase === 'retry' ? 2 : 1);
    if (phase === 'reload') assert.match(alerts.at(-1), /重复创建/);
    assert.equal(a.items.some(n => n.id === 'Y'), phase !== 'retry');
    assert.equal(Object.keys(bg.disk).some(key => key.startsWith('canvas:pending-permanent:')), phase !== 'retry');
  }
});

test('conflicts skip only stale patches when another column shares the write batch', async t => {
  const env = await page(t);
  const { w, a, b } = env;
  const disk = installBcs(env);
  w.renameTempItem('A', 'Z', 'stale', { skipSave: true });
  const first = w.saveTempSectionsPatch(a);
  disk['bcs:section:A'].items.push(item('REMOTE'));
  w.renameTempItem('B', 'D', 'unrelated', { skipSave: true });
  const second = w.saveTempSectionsPatch(b, { immediate: true });
  assert.equal(await first, null);
  assert.ok(await second);
  assert.equal(disk['bcs:section:A'].items.at(-1).id, 'REMOTE');
  assert.equal(disk['bcs:section:B'].items[0].title, 'unrelated');
});

test('an interruption before recording the permanent ID requires explicit reconciliation', async t => {
  const bg = worker();
  const { w, manager } = await page(t, bg);
  const snapshot = manager.snapshotTransfer([{ sectionId: 'A', id: 'Y' }]);
  const key = 'canvas:pending-permanent:' + JSON.stringify(['A', 'Y']);
  bg.disk[key] = { parentId: '1', id: null };
  let confirmations = 0, creates = 0;
  w.confirm = () => { confirmations++; return false; };
  w.createPermanentBookmarkNode = async () => { creates++; };
  await assert.rejects(w.moveTempToPermanent(snapshot, '1'), /取消/);
  assert.equal(confirmations, 1);
  assert.equal(creates, 0);
  assert.equal(bg.disk[key].id, null);
});

test('failed intent storage prevents permanent creation and does not consume the cut', async t => {
  const { w, first } = await page(t);
  await w.cutTempNodes('A', ['Y']);
  let creates = 0;
  w.createPermanentBookmarkNode = async () => { creates++; };
  w.chrome.storage.local.set = async () => { throw Error('quota'); };
  await w.pasteBookmark('1', true, 'inside');
  assert.equal(creates, 0);
  assert.equal(first().cutState, 'pending');
});

async function reload(w) {
  return (await w.__loadCanvasTempStateBundleFromBcs()).state.sections;
}

async function locations(w, id) {
  return Array.from(await reload(w)).filter(s => s.items.some(x => x.id === id)).map(s => s.id);
}

test('a queued layout save from a second page must preserve a new split card on reload', async t => {
  const live = await page(t), stale = await page(t);
  const disk = installBcs(live);
  installBcs(stale, disk);
  await live.w.saveCanvasSectionDelta({ upsertSections: live.w.state.tempSections }, { immediate: true });
  live.w.shouldAutoLinkTempSplit = () => true;
  stale.a.x = 123;
  const timeout = stale.w.setTimeout.bind(stale.w);
  const ready = new Promise(resolve => {
    stale.w.setTimeout = (fn, delay, ...args) => {
      if (delay !== 320) return timeout(fn, delay, ...args);
      resolve(fn);
      return 1;
    };
  });
  const queued = stale.w.saveCanvasManifestOnly({ debounce: false });
  const flush = await ready;
  const id = await live.w.CanvasModule.createTempNode({ source: 'temporary', sectionId: 'A', id: 'Y' }, 10, 20);
  assert.deepEqual(await locations(live.w, 'Y'), [id]);
  flush();
  assert.ok(await queued);
  const canvas = JSON.parse(disk['bcs:canvas']);
  assert.equal(canvas.nodes.find(node => node.id === 'A').x, 123);
  assert.ok(canvas.edges.some(edge => edge.fromNode === 'A' && edge.toNode === id));
  assert.deepEqual(await locations(live.w, 'Y'), [id]);
});

test('the first edit of a new section cannot resurrect a node another page moved out', async t => {
  const first = await page(t), second = await page(t);
  const disk = installBcs(first);
  const section = { id: 'C', label: 'C', title: 'new', items: [{ ...item('Q'), sectionId: 'C' }] };
  first.w.state.tempSections.push(section);
  await first.w.saveCanvasSectionDelta({ upsertSections: [section] }, { immediate: true });
  installBcs(second, disk);
  second.w.state.tempSections = await reload(second.w);
  await second.manager.moveAcross('C', 'B', ['Q'], null);
  assert.deepEqual(await locations(first.w, 'Q'), ['B']);
  first.w.renameTempItem('C', 'Q', 'stale edit', { skipSave: true });
  assert.equal(await first.w.saveTempSectionsPatch(section, { immediate: true }), null);
  assert.deepEqual(await locations(first.w, 'Q'), ['B']);
});

test('a permanent cut must not delete its source if the saved destination disappeared during recheck', async t => {
  const env = await page(t), other = await page(t);
  const { w, cb, first } = env;
  const disk = installBcs(env);
  let reads = 0, removed = false;
  w.CanvasProtocolBridge.readPermanentMainContentFromBcs = async () => ({ identityMap: [{ id: '7', syncId: 'sync-7' }] });
  w.chrome.bookmarks.getSubTree = async () => {
    if (++reads === 2) {
      installBcs(other, disk);
      other.w.state.tempSections = await reload(other.w);
      const b = other.manager.getSection('B');
      other.w.CanvasProtocolBridge.rememberSectionTree(b);
      assert.equal(b.items.pop().title, permanent.title);
      assert.ok(await other.w.saveTempSectionsPatch(b, { immediate: true }));
    }
    return [permanent];
  };
  w.removePermanentBookmarkNode = async () => { removed = true; };
  await cutPermanent(cb);
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(reads, 2);
  assert.equal(disk['bcs:section:B'].items.length, 1);
  assert.equal(first().cutState, 'claimed');
  assert.equal(removed, false, 'source removed, clipboard state = ' + first().cutState);
});

test('a failed permanent move remains protected when the temporary source changes section', async t => {
  const { w, manager } = await page(t);
  const created = [];
  w.createPermanentBookmarkNode = async (data, options) => {
    const node = { ...data, id: String(100 + created.length) };
    created.push(node);
    options.createdEvents.push(node);
    return node;
  };
  w.chrome.bookmarks.getSubTree = async id => [created.find(n => n.id === id)];
  w.chrome.bookmarks.getTree = async () => [{ id: '0', children: created }];
  w.CanvasProtocolBridge.readPermanentNodeNoteMeta = async () => ({ note: 'note-Y', noteColor: 'orange' });
  const save = w.CanvasProtocolBridge.saveTempSectionsToBcsStorage;
  w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = async () => null;
  const move = sectionId => w.moveTempToPermanent(manager.snapshotTransfer([{ id: 'Y', sectionId }]), '1');
  await assert.rejects(move('A'));
  assert.equal(created.length, 1);
  w.CanvasProtocolBridge.saveTempSectionsToBcsStorage = save;
  await manager.moveAcross('A', 'B', ['Y'], null);
  await assert.rejects(move('B'), /重复创建/);
  assert.equal(created.length, 1);
});

test('a subsequent item edit must preserve a different page’s section title', async t => {
  const env = await page(t);
  const disk = installBcs(env);
  disk['bcs:section:B'].title = 'REMOTE';
  await env.manager.moveAcross('A', 'B', ['Y'], null);
  assert.equal(disk['bcs:section:B'].title, 'REMOTE');
  env.w.renameTempItem('B', 'Y', 'local edit', { skipSave: true });
  await env.w.saveTempSectionsPatch(env.b, { immediate: true });
  assert.equal(disk['bcs:section:B'].title, 'REMOTE');
  assert.equal(disk['bcs:section:B'].items.at(-1).title, 'local edit');
  env.b.title = 'local rename';
  await env.w.saveTempSectionsPatch(env.b, { immediate: true });
  assert.equal(disk['bcs:section:B'].title, 'local rename');
});

test('pasting while a local cut awaits its acknowledgment should complete after that acknowledgment', async t => {
  const { w, b, first } = await page(t);
  const send = w.chrome.runtime.sendMessage;
  let release;
  const pause = new Promise(resolve => { release = resolve; });
  const seen = new Promise(resolve => {
    w.chrome.runtime.sendMessage = (message, cb) => {
      if (message.operation === 'add-entry') {
        resolve();
        send(message, async res => { await pause; cb(res); });
      } else send(message, cb);
    };
  });
  const cut = w.cutTempNodes('A', ['Y']);
  await seen;
  const paste = w.pasteIntoTemp({ sectionId: 'B' });
  await Promise.resolve();
  release();
  await Promise.all([cut, paste]);
  assert.equal(b.items.at(-1).id, 'Y', 'clipboard state = ' + first().cutState);
});

test('native cut of 31 bookmarks completes with the progress toast enabled', async t => {
  const { w, cb, alerts } = await page(t);
  const ids = Array.from({ length: 31 }, (_, i) => String(i + 10));
  w.chrome.bookmarks.get = async () => ids.map(id => ({ ...permanent, id }));
  w.isPermanentDescendantOf = async () => false;
  w.showLoadingToast = () => ({ update: noop, close: noop });
  let moved = 0;
  w.movePermanentBookmarkNode = async () => { moved++; };
  await cb.addStructured({ action: 'cut', source: 'permanent', nodeIds: ids, payload: ids.map(id => ({ ...permanent, id })) });
  await w.pasteBookmark('2', true, 'inside');
  assert.equal(moved, ids.length, alerts.join());
});

test('explicit section deletion is respected by both the delta and subsequent stale layout writes', async t => {
  const live = await page(t), stale = await page(t);
  const disk = installBcs(live);
  installBcs(stale, disk);
  live.w.state.tempSections = [live.a];
  assert.ok(await live.w.saveCanvasSectionDelta({ deleteSectionIds: ['B'] }, { immediate: true }));
  assert.equal(JSON.parse(disk['bcs:canvas']).nodes.some(n => n.id === 'B'), false);
  assert.ok(await stale.w.saveCanvasManifestOnly({ immediate: true }));
  assert.equal(JSON.parse(disk['bcs:canvas']).nodes.some(n => n.id === 'B'), false);
});

test('a failed manifest read cannot fall back to overwriting the canvas', async t => {
  const env = await page(t);
  const disk = installBcs(env);
  const before = disk['bcs:canvas'];
  let fallbacks = 0;
  env.w.saveTempNodes = () => { fallbacks++; };
  env.w.chrome.storage.local.get = () => Promise.reject(Error('read failed'));
  assert.equal(await env.w.saveCanvasManifestOnly({ immediate: true }), null);
  assert.equal(fallbacks, 0);
  assert.equal(disk['bcs:canvas'], before);
});

test('a verified permanent cut into a temporary section can still remove the source', async t => {
  const env = await page(t);
  const disk = installBcs(env);
  const { w, cb, first } = env;
  w.CanvasProtocolBridge.readPermanentMainContentFromBcs = async () => ({ identityMap: [{ id: '7', syncId: 'sync-7' }] });
  w.chrome.bookmarks.getSubTree = async () => [permanent];
  let removed;
  w.removePermanentBookmarkNode = async id => { removed = id; };
  await cutPermanent(cb);
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(removed, '7');
  assert.equal(first().cutState, 'consumed');
  assert.equal(disk['bcs:section:B'].items.at(-1).title, permanent.title);
});

test('deleting a whole section waits for the verified transfer to leave the write lock', async t => {
  const env = await page(t);
  const disk = installBcs(env);
  const { w, b } = env;
  let deletion;
  await w.CanvasProtocolBridge.checkTransferSources([b], async () => {
    deletion = w.__bcsStorageRemove(['bcs:section:B']);
    await Promise.resolve();
    assert.ok(disk['bcs:section:B']);
  });
  assert.ok(await deletion);
  assert.equal(disk['bcs:section:B'], undefined);
});

test('a creation and its first edit can be flushed together and edited again', async t => {
  const env = await page(t);
  const disk = installBcs(env);
  const { w } = env;
  const c = { id: 'C', title: 'new', items: [{ ...item('Q'), sectionId: 'C' }] };
  w.state.tempSections.push(c);
  const create = w.saveCanvasSectionDelta({ upsertSections: [c] });
  await new Promise(resolve => setImmediate(resolve));
  c.items[0].title = 'first';
  assert.ok(await w.saveTempSectionsPatch(c, { immediate: true }));
  assert.ok(await create);
  assert.equal(disk['bcs:section:C'].items[0].title, 'first');
  c.items[0].title = 'second';
  assert.ok(await w.saveTempSectionsPatch(c, { immediate: true }));
  assert.equal(disk['bcs:section:C'].items[0].title, 'second');
});

async function fullSavePages(t) {
  const live = await page(t), stale = await page(t);
  const disk = installBcs(live);
  installBcs(stale, disk);
  // The two scripts run in separate eval scopes in JSDOM. In Chrome these
  // timestamps are shared top-level bindings in the same extension document.
  for (const { w } of [live, stale]) {
    w.__canvasTempStateLastSavedTimestamp = w.__canvasTempStateLastAppliedTimestamp = 0;
  }
  assert.equal(await live.w.saveTempNodes({ immediate: true }), true);
  return { live, stale, disk };
}

test('a queued full export save cannot erase a verified permanent cut after source removal', async t => {
  const { live, stale, disk } = await fullSavePages(t);
  const { w, cb, first } = live;
  w.CanvasProtocolBridge.readPermanentMainContentFromBcs = async () => ({ identityMap: [{ id: '7', syncId: 'sync-7' }] });
  w.chrome.bookmarks.getSubTree = async () => [permanent];
  let removed;
  w.removePermanentBookmarkNode = async id => { removed = id; };
  await cutPermanent(cb);
  const timeout = stale.w.setTimeout.bind(stale.w);
  const ready = new Promise(resolve => {
    stale.w.setTimeout = (fn, delay, ...args) => {
      if (delay !== 320) return timeout(fn, delay, ...args);
      stale.w.setTimeout = timeout;
      resolve(fn);
      return 1;
    };
  });
  const queued = stale.w.saveTempNodes();
  const flush = await ready;
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(removed, '7');
  assert.equal(first().cutState, 'consumed');
  const moved = disk['bcs:section:B'].items.at(-1);
  assert.equal(moved.title, permanent.title);
  flush();
  assert.equal(await queued, false);
  assert.deepEqual(await locations(w, moved.id), ['B']);
});

test('an already stale export flush keeps a remote move, a split and its edge alongside local edits', async t => {
  const { live, stale, disk } = await fullSavePages(t);
  live.w.shouldAutoLinkTempSplit = () => true;
  await live.manager.moveAcross('A', 'B', ['Y'], null);
  const id = await live.w.CanvasModule.createTempNode({ source: 'temporary', sectionId: 'A', id: 'Z' }, 10, 20);
  stale.a.x = 347;
  const exported = await stale.w.CanvasProtocolBridge.buildExportSandbox({ skipBackgroundDirtySync: true });
  const owner = key => exported.tempState.sections.find(s => s.items.some(n => n.id === key))?.id;
  assert.equal(owner('Y'), 'B');
  assert.equal(owner('Z'), id);
  assert.deepEqual(await locations(live.w, 'Y'), ['B']);
  assert.deepEqual(await locations(live.w, 'Z'), [id]);
  const canvas = JSON.parse(disk['bcs:canvas']);
  assert.equal(canvas.nodes.find(n => n.id === 'A').x, 347);
  assert.ok(canvas.edges.some(edge => edge.fromNode === 'A' && edge.toNode === id));
});

test('ordinary full saves keep live edits and never recreate a remotely deleted card', async t => {
  const { live, stale, disk } = await fullSavePages(t);
  live.w.state.tempSections = [live.a];
  assert.ok(await live.w.saveCanvasSectionDelta({ deleteSectionIds: ['B'] }, { immediate: true }));
  stale.a.items[1].title = 'local edit';
  await stale.w.saveTempNodes({ immediate: true });
  assert.equal(disk['bcs:section:A'].items[1].title, 'local edit');
  assert.equal(disk['bcs:section:B'], undefined);
  assert.deepEqual(Array.from(await reload(stale.w), s => s.id), ['A']);
  stale.a.items[1].title = 'next edit';
  assert.ok(await stale.w.saveTempSectionsPatch(stale.a, { immediate: true }));
  assert.equal(disk['bcs:section:A'].items[1].title, 'next edit');
});

test('an intentional replacement can still overwrite a changed card and remove omitted cards', async t => {
  const { live, stale, disk } = await fullSavePages(t);
  await live.manager.moveAcross('A', 'B', ['Y'], null);
  assert.ok(await stale.w.CanvasProtocolBridge.saveCanvasTempStateToBcsStorage(
    { sections: [stale.a], mdNodes: [], edges: [] }, { immediate: true, replaceCanvas: true }
  ));
  assert.deepEqual(await locations(live.w, 'Y'), ['A']);
  assert.equal(disk['bcs:section:B'], undefined);
});

test('a slow full save keeps later local edits, both queued and already committed', async t => {
  for (const immediate of [false, true]) {
    const { live, disk } = await fullSavePages(t);
    const { w, a } = live;
    const area = w.chrome.storage.local;
    const get = area.get;
    let resume;
    area.get = (keys, cb) => {
      area.get = get;
      resume = () => get(keys, cb);
    };
    const slowSave = w.saveTempNodes({ immediate: true });
    a.items[1].title = 'later edit';
    const edit = w.saveTempSectionsPatch(a, { immediate });
    if (immediate) assert.ok(await edit);
    resume();
    await slowSave;
    assert.ok(await edit);
    assert.equal(disk['bcs:section:A'].items[1].title, 'later edit');
  }
});

test('a legacy ID migration retires only the old record, and only after the replacement succeeds', async t => {
  for (const fail of [false, true]) {
    const env = await page(t);
    const { a, b, w } = env;
    a.id = 'temp-section-12';
    const disk = installBcs(env);
    disk['bcs:section:other'] = { items: [item('external')] };
    const original = structuredClone(disk);
    if (fail) w.chrome.storage.local.set = () => Promise.reject(Error('quota'));
    w.__canvasTempStateLastSavedTimestamp = w.__canvasTempStateLastAppliedTimestamp = 0;
    w.__applyCanvasTempStateObject({ sections: [a, b], mdNodes: [], edges: [] }, { preserveRaw: true });
    await new Promise(resolve => setImmediate(resolve));
    if (fail) {
      assert.deepEqual(structuredClone(disk), original);
    } else {
      assert.equal(disk['bcs:section:temp-section-12'], undefined);
      assert.deepEqual(await locations(w, 'Y'), ['temp-section-A']);
      assert.deepEqual(disk['bcs:section:other'], original['bcs:section:other']);
    }
  }
});

test('a delayed permanent description edit keeps the latest bookmark tree and identity map together', async t => {
  const { stale, disk } = await fullSavePages(t);
  const { w } = stale;
  const main = 'bcs:perm:main', map = 'bcs:perm:main-identity-map';
  const record = (generation, children) => ({
    generation, descriptionMd: 'before', tree: { id: '0', title: '', children }
  });
  disk[main] = record('old', [permanent]);
  disk[map] = { generation: 'old', identityMap: [{ id: '7', syncId: 'sync-7' }] };
  w.__collectPermanentViewDescriptionMarkdown = () => 'edited';
  const save = w.saveTempNodes();
  await new Promise(resolve => setImmediate(resolve));
  disk[main] = record('latest', []);
  disk[map] = { generation: 'latest', identityMap: [] };
  assert.ok(await save);
  assert.deepEqual(disk[main], { ...record('latest', []), descriptionMd: 'edited' });
  assert.deepEqual(disk[map], { generation: 'latest', identityMap: [] });
});
