const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');

function fixture(t, { realTree = false } = {}) {
  const { window: w } = new JSDOM('<div id="canvasWorkspace"><div id="canvasContent"></div></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => w.close());
  let now = 0;
  w.performance.now = () => now;
  const nodes = [0, 400, 800, 2000].map((x, i) => ({
    id: 'temp-section-A-' + (i + 1), type: 'file', x, y: 0, width: 200, height: 260, color: '#337733'
  }));
  const frames = new Map();
  let frameId = 0;
  const built = [];
  Object.assign(w, {
    __getLang: () => ({ isEn: true }),
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    matchMedia: () => ({ matches: false })
  });
  w.eval(source + `
    __getCanvasViewportBounds = () => ({ left: 0, right: 1000, top: 0, bottom: 300 });
    __willCanvasEnterLowDetailOnLoad = () => false;
    scheduleCanvasVirtualizationUpdate = () => { window.scheduled = true; };
    window.state = CanvasState;
  `);
  if (!realTree) w.__ensureTempSectionTreeLoadedInPlace = s => built.push(s.id);
  const content = w.document.getElementById('canvasContent');
  function restore(startup) {
    w.state.tempSections = nodes.map((n, i) => ({ ...n, label: 'A-' + (i + 1), title: 'Title ' + i, items: [{ url: 'https://secret.test' }] }));
    for (const n of nodes) {
      const card = startup?.takeShell(n.id) || w.document.createElement('div');
      card.id = n.id;
      card.className = 'temp-canvas-node';
      card.innerHTML = '<div class="bookmark-tree temp-bookmark-tree"><a>Bookmark</a></div>';
      content.appendChild(card);
    }
  }
  function tick(ms = 16) {
    now += ms;
    const batch = [...frames.values()];
    frames.clear();
    batch.forEach(fn => fn());
  }
  return { w, content, built, nodes, start: w.__beginCanvasStartup, restore, tick };
}

test('visible frames precede tools and are reused when the trees arrive', t => {
  const { w, content, nodes, built, start, restore, tick } = fixture(t);
  w.document.documentElement.classList.add('canvas-awaiting-cards');
  const startup = start();
  startup.onLayout([...nodes, nodes[0], { ...nodes[0], id: 'permanent-section' }]);
  assert.equal(content.children.length, 3);
  assert.equal(content.querySelectorAll('.canvas-startup-shell > .temp-node-body:empty').length, 3);
  assert.equal(content.querySelectorAll('[id], .temp-node-low-detail-overlay, .temp-canvas-node').length, 0);
  assert.equal(w.state.tempSections.length, 0);
  const frames = Array.from(content.children);
  assert.ok(frames.every(card => card.inert));
  tick();
  assert.ok(w.document.documentElement.classList.contains('canvas-awaiting-cards'));
  tick();
  assert.ok(!w.document.documentElement.classList.contains('canvas-awaiting-cards'));
  restore(startup);
  startup.finish();
  assert.equal(content.children.length, 4);
  assert.ok(frames.every((card, i) => card === content.children[i] && !card.inert));
  assert.equal(content.querySelectorAll('.canvas-startup-shell,.temp-node-low-detail-overlay,.temp-node-enter').length, 0);
  // Cheap visible trees finish in the same frame, still center first.
  assert.equal(content.querySelectorAll('.startup-pending').length, 0);
  assert.deepEqual(built, ['temp-section-A-2', 'temp-section-A-1', 'temp-section-A-3']);
  assert.equal(content.querySelectorAll('.animate-fade-in').length, 3);
  assert.ok(!built.includes('temp-section-A-4'));
  assert.equal(w.state.tempSections.length, 4);
  startup.cancel();
  assert.equal(content.querySelectorAll('.startup-pending,.animate-fade-in').length, 0);
});

test('interrupted data reads release the toolbar and discard all unbound frames', t => {
  const { w, content, start, nodes, tick } = fixture(t);
  w.document.documentElement.classList.add('canvas-awaiting-cards');
  const startup = start();
  startup.onLayout(nodes);
  w.dispatchEvent(new w.WheelEvent('wheel'));
  startup.onLayout(nodes);
  tick();
  assert.equal(content.children.length, 0);
  assert.equal(w.document.documentElement.classList.contains('canvas-awaiting-cards'), false);
});

test('pending permanent layout shows only visible anonymous frames and removes them on finish or cancellation', t => {
  for (const cancel of [false, true]) {
    const { content, nodes, start } = fixture(t);
    content.innerHTML = '<div id="permanentSection" data-permanent-layout-pending="true"></div>';
    const startup = start();
    const primary = { ...nodes[0], id: 'permanent-section' };
    const copy = { ...nodes[1], id: 'permanent-section-copy-a', height: 600 };
    startup.onLayout([primary, copy, copy, { ...nodes[3], id: 'permanent-section-copy-b' }]);
    const frames = [...content.querySelectorAll('.canvas-startup-permanent')];
    assert.equal(frames.length, 2);
    assert.ok(frames.every(el => el.inert && !el.id && el.querySelector('.temp-node-body:empty')));
    assert.equal(frames[1].style.left, '400px');
    assert.equal(frames[1].style.height, '600px');
    if (cancel) startup.cancel();
    else startup.finish();
    assert.equal(content.children.length, 1);
    assert.equal(content.firstElementChild.id, 'permanentSection');
  }
});

test('unloaded cards still participate in the transition into low detail', t => {
  const { w, content } = fixture(t);
  for (const classes of ['temp-canvas-node temp-tree-unloaded', 'permanent-bookmark-section permanent-tree-unloaded',
    'permanent-bookmark-section permanent-section-copy permanent-tree-unloaded']) {
    const card = w.document.createElement('div');
    content.appendChild(card);
    card.className = classes;
    assert.equal(w.__isCardAlreadyLowDetailIntrinsic(card), false);
    card.classList.add('low-detail-active');
    assert.equal(w.__isCardAlreadyLowDetailIntrinsic(card), true);
  }
});

test('existing low-detail and dormant cards keep their presentation', t => {
  const { content, built, start, restore } = fixture(t);
  const startup = start();
  restore();
  content.children[0].classList.add('low-detail-active');
  content.children[1].classList.add('dormant-content');
  startup.finish();
  assert.equal(built.length, 1);
  assert.equal(built[0], 'temp-section-A-3');
  assert.equal(content.querySelectorAll('.startup-pending').length, 0);
  assert.equal(content.querySelectorAll('.low-detail-active,.dormant-content').length, 2);
  startup.cancel();
});

test('an expensive center tree yields and input cancels the remaining work', t => {
  const { w, content, built, start, restore, tick } = fixture(t);
  w.__ensureTempSectionTreeLoadedInPlace = section => {
    built.push(section.id);
    w.performance.now = () => 9;
  };
  const startup = start();
  restore();
  startup.finish();
  assert.equal(content.querySelectorAll('.startup-pending').length, 2);
  assert.equal(built.length, 1);
  assert.equal(built[0], 'temp-section-A-2');
  w.dispatchEvent(new w.WheelEvent('wheel'));
  tick();
  assert.equal(built.length, 1);
  assert.equal(content.querySelectorAll('.canvas-startup-shell,.startup-pending,.animate-fade-in').length, 0);
  assert.equal(w.scheduled, true);
});

test('fullscreen, low detail and reduced motion skip the startup ripple', t => {
  const { w, content, built, start, restore } = fixture(t);
  w.state.pendingMaximizedDescriptor = { type: 'temp-node' };
  assert.equal(w.__beginCanvasStartup(), null);
  w.state.pendingMaximizedDescriptor = null;
  w.__willCanvasEnterLowDetailOnLoad = () => true;
  assert.equal(w.__beginCanvasStartup(), null);
  w.__willCanvasEnterLowDetailOnLoad = () => false;
  w.matchMedia = () => ({ matches: true });
  const startup = start();
  restore();
  startup.finish();
  assert.equal(built.length, 3);
  assert.equal(content.querySelectorAll('.animate-fade-in,.startup-pending').length, 0);
});

function openPagedCard(t, { height, total, huge = false, saved = 0 }) {
  const { w, content, start, restore } = fixture(t, { realTree: true });
  const startup = start();
  restore();
  const section = w.state.tempSections[1];
  section.height = height;
  section.items = Array.from({ length: total }, (_, i) => ({ title: String(i) }));
  const card = w.document.getElementById(section.id);
  content.replaceChildren(card);
  card.innerHTML = '<div class="temp-node-body"><div class="temp-bookmark-tree" data-content-unloaded="true"></div></div>';
  w.isCanvasHugeData = () => huge;
  const key = w.__getTempRootVisibleStorageKey(section.id);
  w.__readPartitionedViewJSON = k => k === key ? saved : null;
  const persisted = [];
  w.persistTempSectionRootVisibleCount = (_, count) => persisted.push(count);
  w.buildTempTreeNode = () => w.document.createElement('span');
  w.IntersectionObserver = class { observe() {} };
  startup.finish();
  startup.cancel();
  return {
    count: () => card.querySelectorAll('.temp-bookmark-tree > span').length,
    button: () => card.querySelector('.tree-load-more-root'),
    persisted
  };
}

test('startup loads the normal root page regardless of height, including short lists', t => {
  for (const height of [200, 600]) {
    const card = openPagedCard(t, { height, total: 80 });
    assert.equal(card.count(), 80);
    assert.equal(card.button(), null);
  }
  const card = openPagedCard(t, { height: 265, total: 110 });
  assert.equal(card.count(), 100);
  assert.equal(card.button().dataset.startIndex, '100');
  assert.deepEqual(card.persisted, []);
  card.button().click();
  assert.equal(card.count(), 110);
  assert.equal(card.button(), null);
  assert.deepEqual(card.persisted, [110]);
});

test('startup respects the large-data page size and previously loaded pages', t => {
  const card = openPagedCard(t, { height: 265, total: 200, huge: true });
  assert.equal(card.count(), 50);
  card.button().click();
  assert.equal(card.count(), 100);
  assert.deepEqual(card.persisted, [100]);
  const restored = openPagedCard(t, { height: 265, total: 200, huge: true, saved: 150 });
  assert.equal(restored.count(), 150);
  assert.equal(restored.button().dataset.startIndex, '150');
});

test('a normal restore stays isolated while a private startup bundle can transfer its sections', t => {
  const { w } = fixture(t);
  const state = { sections: [{ id: 'a', items: [{ title: 'Initial' }] }] };
  const copy = w.__normalizeCanvasTempStateForRuntime(state, { preserveRaw: true });
  copy.sections[0].items[0].title = 'Edited';
  assert.equal(state.sections[0].items[0].title, 'Initial');
  const startup = w.__normalizeCanvasTempStateForRuntime(state, { preserveRaw: true, takeOwnership: true });
  assert.equal(startup.sections, state.sections);
});

test('reduced motion still yields between expensive card trees', t => {
  const { w, content, built, start, restore, tick } = fixture(t);
  w.matchMedia = () => ({ matches: true });
  w.__ensureTempSectionTreeLoadedInPlace = section => {
    built.push(section.id);
    const before = w.performance.now();
    w.performance.now = () => before + 9;
  };
  const startup = start();
  restore();
  startup.finish();
  assert.equal(built.length, 1);
  tick();
  assert.equal(built.length, 2);
  tick();
  assert.equal(built.length, 3);
  assert.equal(content.querySelectorAll('.animate-fade-in,.startup-pending').length, 0);
  startup.cancel();
});

test('after slow storage reads, ready trees also render immediately in center-first order', t => {
  const { content, nodes, built, start, restore, tick } = fixture(t);
  const startup = start();
  startup.onLayout(nodes);
  tick();
  tick(220);
  restore(startup);
  startup.finish();
  assert.deepEqual(built, ['temp-section-A-2', 'temp-section-A-1', 'temp-section-A-3']);
  assert.equal(content.querySelectorAll('.startup-pending').length, 0);
  startup.cancel();
});

test('visible trees precede viewport prefetch and interruption releases it once', t => {
  for (const interrupt of [true, false]) {
    const { w, nodes, built, start, restore, tick } = fixture(t);
    // Five cheap cards cross the four-card frame budget.
    nodes.push({ ...nodes[0], id: 'temp-section-A-5' }, { ...nodes[2], id: 'temp-section-A-6' });
    const startup = start();
    restore(startup);
    const calls = [];
    startup.afterReveal(delay => calls.push(delay));
    startup.finish();
    assert.equal(built.length, 4);
    assert.deepEqual(calls, []);
    if (interrupt) w.dispatchEvent(new w.WheelEvent('wheel'));
    tick();
    assert.equal(built.length, interrupt ? 4 : 5);
    startup.cancel();
    assert.deepEqual(calls, [interrupt ? 0 : 60]);
  }
});
