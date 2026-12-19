const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.resolve(__dirname,
  '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
const historySource = fs.readFileSync(path.resolve(__dirname,
  '../../../Bookmark-Canvas-main/history_html/history.js'), 'utf8');

function fixture(t) {
  const { window } = new JSDOM(`
    <div class="temp-canvas-node" id="card" data-section-id="card">
      <div class="temp-node-body"><div class="temp-bookmark-tree"><span>old</span></div></div>
    </div>`, { runScripts: 'outside-only' });
  t.after(() => window.close());
  const extract = name => {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
  };
  const timers = new Map();
  let next = 0;
  const writes = [];
  const state = { lowDetailActive: false, unloadedTempSectionTrees: new Set() };
  Object.assign(window, {
    CanvasState: state,
    setTimeout(fn) { timers.set(++next, fn); return next; },
    clearTimeout(id) { timers.delete(id); },
    __getCanvasViewPartitionKey: () => 'page',
    __buildCanvasPartitionedViewStateKey: (_, key) => key,
    __readPartitionedViewJSON: () => ({ top: 1300, left: 0 }),
    saveViewState: (_, key, value) => writes.push([key, value.top]),
    __scheduleCanvasBodyScrollRestore: (body, value) => { body.scrollTop = value.top; },
    scanExpandedFolderCounts: () => ({}),
    __buildTempSectionTreeFragment: () => window.document.createElement('span'),
    __scheduleDeferredLodContentUnload: () => {},
    __cancelDeferredLodContentUnload: () => {},
    __ensureTempTreeSkeleton: () => {},
    __shouldKeepLazyCardDomLoaded: () => false,
    __cleanupMdNodeElementLifecycle: () => {},
    __ensureMdNodeLowDetailOverlay: () => {},
    __setCanvasViewportLazyShellClass: () => {},
    isCustomCtrlKeyPressed: () => false,
    __shouldPreferSectionBodyWheel: () => false,
  });
  window.eval([
    source.slice(source.indexOf('const CANVAS_SECTION_SCROLL_SAVE_DEBOUNCE_MS'),
      source.indexOf('function __canCanvasSectionBodyConsumeScroll(')),
    ...['__bindCanvasSectionScrollPerformance', '__getTempSectionScrollBaseKey',
      '__getTempSectionScrollKey', '__getCanvasSectionScrollBaseKeyFromBody',
      '__flushCanvasSectionScrollStates', '__unloadTempSectionTreeInPlace',
      '__unloadMdNodeContentInPlace', '__restoreTempSectionScrollAfterLoad',
      'refreshTempSectionTreeInPlace'].map(extract),
  ].join('\n'));
  const body = window.document.querySelector('.temp-node-body');
  const scroll = top => {
    body.scrollTop = top;
    window.__scheduleCanvasSectionScrollPersistence(body, 'temp-section-scroll:card');
  };
  const tick = () => {
    for (const [id, fn] of timers) {
      timers.delete(id);
      fn();
    }
  };
  return { window, body, scroll, state, writes, tick };
}

test('low-detail patch cannot broadcast a clamped zero, even on page hide', t => {
  const { window, body, scroll, state, writes, tick } = fixture(t);
  body.scrollTop = 1300;
  state.lowDetailActive = true;
  window.refreshTempSectionTreeInPlace({ id: 'card' });
  assert.equal(body.firstElementChild.dataset.contentUnloaded, 'true');
  scroll(0); // Browser clamps the offset when the tree loses its rows.
  tick();
  window.__flushCanvasSectionScrollStates();
  assert.deepEqual(writes, []);
  state.lowDetailActive = false;
  window.refreshTempSectionTreeInPlace({ id: 'card' }, { forceBuildTree: true });
  assert.equal(body.scrollTop, 1300);
  scroll(0); // User returned to the top after the tree was restored.
  tick();
  assert.deepEqual(writes, [['temp-section-scroll:card', 0]]);
});

test('a pending scroll is saved before a low-detail patch clears the tree', t => {
  const { window, scroll, state, writes, tick } = fixture(t);
  scroll(940);
  state.lowDetailActive = true;
  window.refreshTempSectionTreeInPlace({ id: 'card' });
  scroll(0);
  tick();
  assert.deepEqual(writes, [['temp-section-scroll:card', 940]]);
});

test('a delayed save rechecks whether the original body is hidden or detached', t => {
  const { body, scroll, writes, tick } = fixture(t);
  scroll(950);
  body.firstElementChild.dataset.contentHidden = 'true';
  body.scrollTop = 0;
  tick();
  body.firstElementChild.dataset.contentHidden = 'false';
  scroll(970);
  body.remove();
  tick();
  assert.deepEqual(writes, []);
});

test('shared scroll persistence skips unloaded permanent trees and Markdown editors', t => {
  const { window, writes, tick } = fixture(t);
  const { document } = window;
  document.body.innerHTML = `
    <div class="permanent-section-body" data-content-unloaded="true"></div>
    <div class="md-canvas-node" data-md-content-unloaded="true">
      <div class="md-canvas-editor"></div>
    </div>`;
  const permanent = document.querySelector('.permanent-section-body');
  const editor = document.querySelector('.md-canvas-editor');
  const save = () => {
    window.__scheduleCanvasSectionScrollPersistence(permanent, 'permanent');
    window.__scheduleCanvasSectionScrollPersistence(editor, 'markdown');
    tick();
  };
  save();
  assert.deepEqual(writes, []);
  permanent.dataset.contentUnloaded = 'false';
  editor.parentElement.dataset.mdContentUnloaded = 'false';
  save();
  assert.deepEqual(writes, [['permanent', 0], ['markdown', 0]]);
});

test('untouched loaded cards do not overwrite shared scroll on hide or low-detail unload', t => {
  const { window, body, scroll, writes } = fixture(t);
  body.scrollTop = 491; // Clamped/older position in this view; no local scroll happened.
  window.__flushCanvasSectionScrollStates();
  window.__unloadTempSectionTreeInPlace('card', { immediate: true });
  assert.deepEqual(writes, []);

  // Re-mark loaded and verify a genuine pending scroll IS flushed on hide/unload.
  body.firstElementChild.dataset.contentUnloaded = 'false';
  body.firstElementChild.dataset.contentHidden = 'false';
  window.document.getElementById('card').classList.remove('temp-tree-unloaded');
  window.CanvasState.unloadedTempSectionTrees.delete('card');
  scroll(820);
  window.__flushCanvasSectionScrollStates();
  assert.deepEqual(writes, [['temp-section-scroll:card', 820]]);
});

test('dormant-content class blocks clamped zero before deferred unload completes', t => {
  const { window, body, scroll, writes, tick } = fixture(t);
  const card = window.document.getElementById('card');
  body.scrollTop = 491;
  card.classList.add('dormant-content');
  assert.equal(window.__isCanvasSectionScrollPersistenceBlocked(body), true);
  scroll(0);
  tick();
  window.__unloadTempSectionTreeInPlace('card', { immediate: true });
  assert.deepEqual(writes, []);
});

test('permanent inner tree unloaded flag blocks persistence and MD unload flushes pending scroll', t => {
  const { window, writes, tick } = fixture(t);
  const { document } = window;
  document.body.innerHTML = `
    <div class="permanent-bookmark-section">
      <div class="permanent-section-body"><div class="bookmark-tree" data-content-unloaded="true"></div></div>
    </div>
    <div class="md-canvas-node" id="md-1">
      <div class="md-canvas-editor"></div>
    </div>`;
  const permBody = document.querySelector('.permanent-section-body');
  const mdEditor = document.querySelector('.md-canvas-editor');
  window.__scheduleCanvasSectionScrollPersistence(permBody, 'permanent');
  tick();
  assert.deepEqual(writes, []);

  mdEditor.scrollTop = 245;
  window.__scheduleCanvasSectionScrollPersistence(mdEditor, 'md-node-scroll:md-1');
  window.__unloadMdNodeContentInPlace({ id: 'md-1' });
  tick();
  assert.deepEqual(writes, [['md-node-scroll:md-1', 245]]);
});

test('real user wheel input releases post-restore scroll persist block', t => {
  const { window, body, scroll, writes, tick } = fixture(t);
  window.__bindCanvasSectionScrollPerformance(body);
  body.dataset.scrollPersistBlockUntil = String(Date.now() + 5000);
  scroll(300);
  tick();
  assert.deepEqual(writes, []);

  body.dispatchEvent(new window.Event('wheel'));
  assert.equal('scrollPersistBlockUntil' in body.dataset, false);
  scroll(320);
  tick();
  assert.deepEqual(writes, [['temp-section-scroll:card', 320]]);
});

test('forceBuildTree remote patch keeps dormant-content and per-card low-detail shells unloaded', t => {
  const { window, state } = fixture(t);
  const card = window.document.getElementById('card');
  const tree = card.querySelector('.temp-bookmark-tree');

  for (const hiddenClass of ['dormant-content', 'low-detail-active']) {
    card.classList.add(hiddenClass);
    window.__unloadTempSectionTreeInPlace('card', { immediate: true });
    assert.equal(state.unloadedTempSectionTrees.has('card'), true);

    window.refreshTempSectionTreeInPlace({ id: 'card', dormant: false }, { forceBuildTree: true });
    assert.equal(tree.dataset.contentUnloaded, 'true');
    assert.equal(state.unloadedTempSectionTrees.has('card'), true);
    assert.equal(tree.children.length, 0);

    card.classList.remove(hiddenClass);
    tree.dataset.contentUnloaded = 'false';
    tree.dataset.contentHidden = 'false';
    card.classList.remove('temp-tree-unloaded');
    state.unloadedTempSectionTrees.delete('card');
  }

  // Visible unloaded rebuild cancels deferred LOD unload and clears skeleton.
  let cancelledId = null;
  window.__cancelDeferredLodContentUnload = id => { cancelledId = id; };
  const sk = window.document.createElement('div');
  sk.className = 'temp-tree-skeleton';
  card.querySelector('.temp-node-body').appendChild(sk);
  window.__unloadTempSectionTreeInPlace('card', { immediate: true });
  window.refreshTempSectionTreeInPlace({ id: 'card', dormant: false }, { forceBuildTree: true });
  assert.equal(cancelledId, 'card');
  assert.equal(card.querySelector('.temp-tree-skeleton'), null);
  assert.equal(card.querySelector('.temp-node-body').scrollTop, 1300);
});

test('permanent tree rerender preserves scroll after recent wheel, blocks clamp writes, and flushes pending debounce', t => {
  const { window, writes, tick } = fixture(t);
  const { document } = window;
  document.body.innerHTML = `
    <div class="permanent-bookmark-section permanent-section-copy" data-permanent-section-copy-id="c1">
      <div class="permanent-section-body">
        <div class="bookmark-tree"><span>old</span></div>
      </div>
    </div>`;
  const permBody = document.querySelector('.permanent-section-body');
  const permTree = document.querySelector('.bookmark-tree');

  const stored = { top: 220, left: 0 };
  const origSave = window.saveViewState;
  window.saveViewState = (kind, key, value) => {
    stored.top = value.top;
    stored.left = value.left;
    return origSave(kind, key, value);
  };
  window.__readPartitionedViewJSON = () => ({ ...stored });

  const extractHistory = name => {
    const start = historySource.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    return historySource.slice(start, historySource.indexOf('\n}', start) + 2);
  };

  let lastRestoreOpts = null;
  Object.assign(window, {
    __getPermanentTreeSharedSourceFingerprint: () => 'fp-2',
    scanPermanentExpandedFolderCounts: () => ({}),
    loadPermanentLoadedCounts: () => ({}),
    __buildPermanentTreeSourceFragment: () => {
      const frag = document.createDocumentFragment();
      frag.appendChild(document.createElement('div'));
      return frag;
    },
    __captureTreeExpandedNodeIds: () => new Set(),
    __readTreeExpandStateFromStorage: () => null,
    __readPermanentSectionScrollStateFromTree: () => ({ ...stored }),
    __beginPermanentTreeRenderVisualLock: () => () => {},
    ensureCanvasLazyLegend: () => {},
    __resetTreeExpandedState: () => {},
    __ensureTreeRootExpanded: () => {},
    __applyTreeExpandedNodeIds: () => {},
    __lazyLoadExpandedFolders: () => {},
    __shouldSuppressCanvasBootstrapRestoreInHistory: () => false,
    __scheduleCanvasBodyScrollRestoreInHistory: (body, payload, opts) => {
      lastRestoreOpts = opts;
      if (opts && typeof opts.isBlocked === 'function' && opts.isBlocked()) return false;
      body.scrollTop = payload.top;
      return true;
    },
  });
  window.eval(extractHistory('__renderPermanentTreeIntoTree'));

  // 1) Pre-render wheel sets scrollRestoreBlockUntil; rerender must STILL restore 220 and block clamped-0 writes.
  permBody.scrollTop = 220;
  permBody.dataset.scrollRestoreBlockUntil = String(Date.now() + 1000);
  const origReplace = permTree.replaceChildren.bind(permTree);
  permTree.replaceChildren = (...args) => {
    origReplace(...args);
    // Simulate browser clamping scrollTop to 0 and firing scroll event during collapsed fragment swap.
    permBody.scrollTop = 0;
    window.__scheduleCanvasSectionScrollPersistence(permBody, 'permanent-section-scroll:c1');
  };
  window.__renderPermanentTreeIntoTree(permTree, { force: true, reason: 'onCreated' });
  tick();
  assert.equal(permBody.scrollTop, 220);
  assert.deepEqual(writes, []);

  // A new wheel AFTER rerender starts must block delayed follow-up restores.
  const prevUntil = parseInt(permBody.dataset.scrollRestoreBlockUntil, 10);
  permBody.dataset.scrollRestoreBlockUntil = String(Math.max(Date.now() + 1000, prevUntil + 1));
  assert.equal(lastRestoreOpts.isBlocked(), true);

  // 2) Pending <160ms debounced scroll is flushed before reading persisted state, so rerender keeps 120.
  delete permBody.dataset.scrollPersistBlockUntil;
  permBody.scrollTop = 120;
  window.__scheduleCanvasSectionScrollPersistence(permBody, 'permanent-section-scroll:c1');
  assert.equal(stored.top, 220); // Not flushed yet.
  window.__renderPermanentTreeIntoTree(permTree, { force: true, reason: 'onCreated' });
  tick();
  assert.equal(permBody.scrollTop, 120);
  assert.equal(stored.top, 120);
  assert.deepEqual(writes, [['permanent-section-scroll:c1', 120]]);
});

