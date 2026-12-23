const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_info_metrics.js'), 'utf8');
const storageSource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js'), 'utf8');
const canvasSource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');

function extract(source, name) {
  const start = source.search(new RegExp(`function ${name}\\(`));
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}

function installProtocolBridge(f) {
  const context = f.dom.getInternalVMContext();
  const sourcesStart = canvasSource.indexOf('const SPECIAL_TEMP_SOURCE_SET =');
  vm.runInContext([
    canvasSource.slice(sourcesStart, canvasSource.indexOf('\n', sourcesStart)),
    extract(canvasSource, '__cloneCanvasProtocolJson'),
    extract(canvasSource, '__normalizePositiveInt'),
    storageSource
  ].join('\n'), context);
}

function fixture() {
  const dom = new JSDOM('<!doctype html><div class="temp-canvas-node canvas-info-lightbox-card" data-section-id="s"><div class="bookmark-tree"><div class="tree-node"><div class="tree-item" data-node-id="folder" data-node-type="folder">Folder</div><div class="tree-children expanded"><div class="tree-node"><div class="tree-item" data-node-id="one" data-node-type="bookmark" data-node-url="https://one.example/">One</div></div></div></div></div></div>', { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
  window.HTMLDialogElement.prototype.close ||= function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
  const folder = { id: 'folder', type: 'folder', dateAdded: 1735689600000, children: [{ id: 'one', type: 'bookmark', url: 'https://one.example/', dateAdded: 1735776000000 }] };
  let resolveStats;
  let ready = false;
  const urlMap = new window.Map();
  const requested = [];
  window.HistoryStatsService = {
    isCacheReady: () => ready,
    ensureMetrics: () => new Promise(resolve => { resolveStats = () => { ready = true; resolve({ urlMap }); }; }),
    getBookmarkStatsFromIndex: (node, index) => {
      requested.push({ node, index });
      return { visitCount: node.id === 'folder' ? 9 : 4, lastVisitTime: 1735862400000 };
    }
  };
  window.getTempSection = () => ({ items: [folder] });
  window.getBookmarkItemCreationTime = ({ rawItem }) => {
    const value = rawItem.dateAdded;
    return { timestamp: value || 0, dateOnly: value ? new Date(value).toISOString().slice(0, 10) : '', text: value ? new Date(value).toISOString() : '' };
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_export_info.js'), 'utf8'), dom.getInternalVMContext());
  vm.runInContext(source, dom.getInternalVMContext());
  return { dom, window, card: window.document.querySelector('.temp-canvas-node'), folder, requested, resolve: () => resolveStats(), urlMap };
}

const waitFrame = () => new Promise(resolve => setTimeout(resolve, 60));

test('information controls open exclusively within each overview', async () => {
  const f = fixture();
  const secondCard = f.card.cloneNode(true);
  f.card.after(secondCard);
  const cleanupFirst = f.window.CanvasInfoMetrics.attach(f.card);
  const cleanupSecond = f.window.CanvasInfoMetrics.attach(secondCard);
  try {
    const selectors = ['.canvas-info-settings', '.canvas-info-fields', '.canvas-info-export'];
    const controls = selectors.map(selector => f.card.querySelector(selector));
    const other = secondCard.querySelector('.canvas-info-settings');
    const click = control => control.querySelector('summary').click();
    click(other);
    for (const index of [0, 1, 2, 0, 2, 1]) {
      click(controls[index]);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(controls.map(control => control.open), controls.map((_, i) => i === index));
      assert.equal(other.open, true, 'another overview has its own control group');
    }
    click(controls[1]);
    assert.equal(controls[1].open, false, 'clicking the open control closes it');
  } finally {
    cleanupFirst();
    cleanupSecond();
    f.window.close();
  }
});

test('information exports include collapsed descendants, hierarchy and statistic snapshots', async () => {
  const f = fixture();
  try {
    f.window.structuredClone = value => JSON.parse(JSON.stringify(value));
    f.folder.searchMeta = { ranges: { old: true }, capturedAt: 'old', visitCountRange: { start: 1, end: 2 } };
    f.folder.note = 'Original note';
    f.folder.noteColor = 'red';
    f.folder.children[0].note = 'Previously orange';
    f.folder.children[0].noteColor = 'orange';
    f.folder.children.push({ id: 'empty', type: 'folder', title: 'Empty', children: [] });
    const original = {
      id: 's', label: 'A-1', title: 'Research', tempKind: 'special', source: 'search-result',
      descriptionMd: 'Original\ndescription', lineageScope: 'current', items: [f.folder],
      sectionMeta: { capturedAt: 'old', scope: { kind: 'rect' }, lineageScope: 'old' }
    };
    for (const item of [f.folder, ...f.folder.children]) item.sectionId = original.id;
    f.window.getTempSection = () => original;
    const overlay = f.window.document.createElement('div');
    overlay.className = 'canvas-info-lightbox-overlay';
    overlay.innerHTML = '<div class="canvas-mermaid-lightbox-header"><button data-action="help"></button><button data-action="zoom-in"></button><button class="btn-close"></button></div>';
    f.card.parentElement.appendChild(overlay);
    overlay.appendChild(f.card);
    const downloads = [];
    f.window.downloadSearchExportTextFile = async (content, name) => { downloads.push({ content, name }); return true; };
    installProtocolBridge(f);
    const plain = f.window.CanvasProtocolBridge.buildTempSectionJsonProtocol(original);
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    assert.deepEqual([...overlay.querySelector('.canvas-mermaid-lightbox-header').children].map(el => el.dataset.action || 'close'), ['help', 'zoom-in', 'close']);
    const exportControl = f.card.querySelector('.canvas-info-export');
    const help = exportControl.querySelector('.canvas-info-export-help');
    assert.equal(help.getAttribute('aria-haspopup'), 'dialog');
    assert.ok(help.querySelector('.fa-question-circle'));
    assert.equal(f.card.querySelector('.canvas-info-fields').nextElementSibling, exportControl);
    assert.equal(exportControl.querySelector('summary').textContent, '导出');
    f.resolve();
    await waitFrame();
    exportControl.querySelector('summary').click();
    assert.equal(exportControl.open, true);
    help.click();
    const helpDialog = f.window.document.querySelector('.canvas-export-help-dialog');
    assert.equal(helpDialog.open, true, 'import explanation opens without starting an export');
    assert.equal(helpDialog.querySelector('h1').textContent, 'JSON 导出说明');
    assert.deepEqual([...helpDialog.querySelectorAll('dt')].map(el => el.textContent), ['访问次数', '唤醒次数', '综合时长']);
    assert.deepEqual([...helpDialog.querySelectorAll('dd')].map(el => el.textContent), Array(3).fill('近30天'));
    assert.match(helpDialog.textContent, /书签 ID/);
    assert.match(helpDialog.textContent, /导入时不会保留/);
    helpDialog.querySelector('.info-manage-close-btn').click();
    assert.equal(f.window.document.querySelector('.canvas-export-help-dialog'), null);
    assert.throws(() => f.window.CanvasInfoMetrics.readOverview('temp-section', 'other'), /Open/);
    const viaResearch = await f.window.CanvasInfoMetrics.readOverview('temp-section', 's');
    assert.equal(downloads.length, 0);
    exportControl.querySelectorAll('.canvas-info-export-btn')[0].click();
    await waitFrame();
    assert.equal(exportControl.open, false);
    exportControl.querySelector('summary').click();
    exportControl.querySelectorAll('.canvas-info-export-btn')[1].click();
    await waitFrame();
    const json = JSON.parse(downloads[0].content);
    assert.deepEqual(JSON.parse(JSON.stringify(viaResearch)), json);
    assert.equal(json.sectionType, 'temporary');
    for (const key of ['id', 'label', 'title', 'tempKind', 'source', 'lineageScope']) {
      assert.equal(json[key], original[key], key);
      assert.equal(json[key], plain[key], key);
    }
    assert.deepEqual(json.sectionMeta.scope, original.sectionMeta.scope);
    assert.ok(Object.keys(json).indexOf('sectionMeta') < Object.keys(json).indexOf('items'), 'sectionMeta precedes items in temp info JSON');
    assert.notEqual(json.sectionMeta.capturedAt, 'old');
    assert.equal(original.sectionMeta.capturedAt, 'old');
    assert.deepEqual([json.items[0], ...json.items[0].children].map(item => [item.id, item.sectionId]),
      [['folder', 's'], ['one', 's'], ['empty', 's']]);
    assert.equal(json.items[0].children.length, 2);
    assert.equal(json.items[0].note, 'Original note');
    assert.equal(json.items[0].noteColor, 'red');
    assert.equal(json.items[0].children[0].noteColor, 'orange');
    assert.equal(json.items[0].children[1].noteColor, undefined);
    assert.equal(f.folder.children[0].noteColor, 'orange');
    assert.equal(json.descriptionMd, 'Original\ndescription');
    assert.equal(typeof json.sectionMeta.exportInfo, 'string');
    assert.doesNotMatch(json.sectionMeta.exportInfo, /[\r\n]/);
    assert.ok(json.sectionMeta.capturedAt);
    for (const line of f.window.CanvasExportInfo.metricGuide(true, new Set(['visitCount', 'wakeCount', 'activeTime']))) assert.ok(json.sectionMeta.exportInfo.includes(line));
    assert.deepEqual(f.folder.searchMeta.ranges, { old: true });
    assert.match(json.sectionMeta.exportInfo, /来源：Bookmark Canvas/);
    assert.match(json.sectionMeta.exportInfo, /首次活跃不算唤醒/);
    assert.match(json.sectionMeta.exportInfo, /并非纯阅读时长/);
    const visits = json.sectionMeta.ranges.visitCountRange;
    assert.equal(visits.end - visits.start, 30 * 86400000);
    assert.deepEqual(json.sectionMeta.ranges, { visitCountRange: visits, wakeCountRange: visits, activeTimeRange: visits });
    for (const item of [json.items[0], ...json.items[0].children]) {
      for (const key of ['ranges', 'capturedAt', 'visitCountRange', 'wakeCountRange', 'activeTimeRange']) assert.equal(item.searchMeta[key], undefined);
    }
    assert.equal(json.items[0].searchMeta.visitCount, 9);
    assert.equal(json.items[0].searchMeta.activeTimeMs, undefined);
    assert.equal(json.items[0].searchMeta.wakeCount, undefined);
    assert.equal(json.items[0].children[0].searchMeta.visitCount, 4);
    assert.match(downloads[1].content, /^"1","1","bookmark"/m);
    assert.match(downloads[1].content, /^"2","1","folder","Empty"/m);
    assert.match(downloads[1].content, /访问次数（近30天）/);
    assert.doesNotMatch(downloads[1].content, /阅读说明|来源：Bookmark Canvas/);
    const csvLines = downloads[1].content.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(csvLines[0], /^"同级顺序","层级"/);
    assert.doesNotMatch(csvLines[0], /节点ID|父节点ID/);
    assert.match(csvLines[0], /"导出时间","原始ID"$/);
    assert.match(csvLines[1], /"folder"$/);
    assert.match(csvLines[2], /"one"$/);
    assert.doesNotMatch(csvLines[0], /统计时间范围/);
    const columnCounts = csvLines.map(line => (line.match(/"(?:[^"]|"")*"(?:,|$)/g) || []).length);
    assert.ok(columnCounts.every(count => count === 15));
    cleanup();
    assert.equal(overlay.querySelectorAll('.canvas-info-export-btn').length, 0);
  } finally { f.dom.window.close(); }
});

test('permanent-copy information export reads its complete protocol and description', async () => {
  const f = fixture();
  try {
    f.card.classList.remove('temp-canvas-node');
    f.card.classList.add('permanent-bookmark-section');
    f.card.dataset.permanentSectionCopyId = 'copy-1';
    const overlay = f.window.document.createElement('div');
    overlay.className = 'canvas-info-lightbox-overlay';
    overlay.innerHTML = '<div class="canvas-mermaid-lightbox-header"><button class="btn-close"></button></div>';
    f.card.parentElement.appendChild(overlay);
    overlay.appendChild(f.card);
    installProtocolBridge(f);
    let readOptions = null;
    f.window.CanvasProtocolBridge.readPermanentMainContentFromBcs = async options => {
      readOptions = options;
      return { identityMap: [
        { id: 'folder', syncId: 'sync-folder' }, { id: 'one', syncId: 'sync-bookmark' }
      ] };
    };
    f.window.getCachedCurrentTreeIndex = () => new Map([['folder', f.folder], ['one', f.folder.children[0]]]);
    let target;
    const downloads = [];
    f.window.__buildPermanentObjectJsonPayload = async value => {
      target = value;
      return { sectionType: 'permanent', descriptionMd: 'Copy description', tree: { id: 'sync-root', children: [
        { id: 'sync-folder', title: 'Folder', dateAdded: 1735689600000, children: [
          { id: 'sync-bookmark', title: 'One', url: 'https://one.example/', dateAdded: 1735776000000 }
        ] }
      ] } };
    };
    f.window.downloadSearchExportTextFile = async (content, name) => { downloads.push({ content, name }); return true; };
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    f.resolve();
    await waitFrame();
    f.card.querySelector('.canvas-info-export summary').click();
    f.card.querySelector('.canvas-info-export button').click();
    await waitFrame();
    f.card.querySelector('.canvas-info-export summary').click();
    f.card.querySelectorAll('.canvas-info-export-btn')[1].click();
    await waitFrame();
    const exported = JSON.parse(downloads[0].content);
    assert.equal(readOptions?.skipIdentityMapHeal, true, 'permanent info export reads BCS strictly read-only');
    assert.ok(Object.keys(exported).indexOf('sectionMeta') < Object.keys(exported).indexOf('items'), 'sectionMeta precedes items in permanent info JSON');
    assert.equal(target.type, 'permanent-copy');
    assert.equal(target.copyId, 'copy-1');
    assert.match(exported.descriptionMd, /Copy description/);
    assert.match(exported.sectionMeta.exportInfo, /来源：Bookmark Canvas/);
    assert.equal(exported.items[0].children[0].url, 'https://one.example/');
    assert.equal(exported.items[0].searchMeta.visitCount, 9, 'sync ID resolves to the live folder before reading statistics');
    assert.equal(exported.items[0].dateAdded, 1735689600000);
    assert.equal(exported.items[0].children[0].dateAdded, 1735776000000);
    assert.equal(exported.items[0].searchMeta.dateAdded, '2025-01-01T00:00:00.000Z');
    assert.equal(exported.items[0].children[0].searchMeta.dateAdded, '2025-01-02T00:00:00.000Z');
    assert.match(downloads[1].content, /2025-01-01T00:00:00\.000Z/);
    assert.match(downloads[1].content, /2025-01-02T00:00:00\.000Z/);
    cleanup();
  } finally { f.dom.window.close(); }
});

test('five metric columns show creation, loading, and visit data for bookmarks and complete folders', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const headers = [...f.card.querySelectorAll('.canvas-info-metrics-header .canvas-info-metrics-columns > span')].map(el => el.firstChild.textContent);
    assert.deepEqual(headers, ['创建时间', '最近访问', '访问次数', '唤醒次数', '综合时长', '书签树']);
    const row = f.card.querySelector('[data-node-id="one"]');
    assert.equal(row.querySelectorAll('.canvas-info-trend[aria-haspopup="dialog"]').length, 1);
    assert.equal(f.card.querySelector('[data-node-id="folder"] .canvas-info-trend').title, '使用趋势');
    assert.equal(row.querySelector('.canvas-info-trend').title, '使用趋势');
    assert.equal(row.querySelector('.canvas-info-metric-created .canvas-info-metric-value').textContent, '2025-01-02');
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '…');
    f.resolve();
    await waitFrame();
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '4');
    assert.equal(row.querySelector('.canvas-info-metric-visits').tagName, 'SPAN');
    const folder = f.card.querySelector('[data-node-id="folder"] .canvas-info-metric-visits');
    assert.equal(folder.querySelector('.canvas-info-metric-value').textContent, '9');
    assert.match(folder.title, /文件夹内书签/);
    assert.match(folder.querySelector('.canvas-info-metric-label').textContent, /文件夹内书签/);
    let folderClicks = 0;
    folder.closest('.tree-item').addEventListener('click', () => { folderClicks++; });
    folder.click();
    assert.equal(folderClicks, 0);
    assert.ok(f.requested.some(entry => entry.node === f.folder && entry.index.urlMap === f.urlMap));
    cleanup();
    assert.equal(f.card.querySelector('.canvas-info-metrics'), null);
    assert.equal(f.card.querySelector('.canvas-info-metrics-header'), null);
  } finally { f.dom.window.close(); }
});

test('field visibility and lazy-added rows update only inside the information view', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const checkbox = f.card.querySelector('.canvas-info-fields input');
    checkbox.checked = false;
    checkbox.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    assert.ok(f.card.classList.contains('canvas-info-hide-created'));
    f.folder.children.push({ id: 'two', type: 'bookmark', url: 'https://two.example/' });
    const added = f.window.document.createElement('div');
    added.className = 'tree-node';
    added.innerHTML = '<div class="tree-item" data-node-id="two" data-node-type="bookmark" data-node-url="https://two.example/">Two</div>';
    f.card.querySelector('.tree-children').appendChild(added);
    f.resolve();
    await waitFrame();
    assert.equal(added.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '4');
    assert.equal(added.querySelectorAll('.canvas-info-trend').length, 1);
    added.querySelector('.tree-item').dataset.nodeType = 'folder';
    await waitFrame();
    assert.equal(added.querySelector('.canvas-info-trend').title, '使用趋势');
    cleanup();
    assert.ok(!f.card.classList.contains('canvas-info-hide-created'));
    assert.equal(added.querySelector('.canvas-info-metrics'), null);
  } finally { f.dom.window.close(); }
});

test('closing before asynchronous statistics finish does not decorate the restored tree', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    cleanup();
    f.resolve();
    await waitFrame();
    assert.equal(f.card.querySelector('.canvas-info-metrics'), null);
  } finally { f.dom.window.close(); }
});

test('top scrollbar matches the search track and supports zoomed drag, click, wheel, and keyboard', async () => {
  for (const bodyClass of ['temp-node-body', 'permanent-section-body']) {
    const f = fixture();
    try {
      const tree = f.card.querySelector('.bookmark-tree');
      const body = f.window.document.createElement('div');
      body.className = bodyClass;
      body.style.overflowX = 'auto';
      f.card.appendChild(body);
      body.appendChild(tree);
      let contentWidth = 700;
      Object.defineProperty(body, 'clientWidth', { get: () => 300 });
      Object.defineProperty(body, 'scrollWidth', { get: () => contentWidth });
      const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
      await waitFrame();
      const bar = f.card.querySelector('.canvas-info-top-scroll');
      assert.ok(bar);
      assert.ok(bar.nextElementSibling.classList.contains('canvas-info-control-row'));
      assert.equal(bar.nextElementSibling.nextElementSibling, body);
      assert.ok(bar.nextElementSibling.querySelector('.canvas-info-settings'));
      tree.querySelector('.canvas-info-metrics-header').remove();
      tree.replaceChildren(...tree.children);
      f.resolve();
      await waitFrame();
      assert.ok(tree.querySelector('.canvas-info-metrics-header'));
      assert.equal(f.card.querySelectorAll('.canvas-info-settings').length, 1);
      assert.equal(bar.hidden, false);
      assert.equal(bar.getAttribute('role'), 'scrollbar');
      assert.equal(bar.getAttribute('aria-valuemax'), '400');
      const thumb = bar.firstElementChild;
      bar.getBoundingClientRect = () => ({ left: 100, width: 600 });
      f.window.dispatchEvent(new f.window.Event('resize'));
      await waitFrame();
      body.scrollLeft = 230;
      body.dispatchEvent(new f.window.Event('scroll'));
      assert.equal(bar.getAttribute('aria-valuenow'), '230');
      assert.match(thumb.style.transform, /translateX\(/);
      bar.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 700, bubbles: true, cancelable: true }));
      assert.equal(body.scrollLeft, 400);
      bar.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      assert.equal(body.scrollLeft, 0);
      let captures = 0;
      thumb.setPointerCapture = () => { captures++; };
      thumb.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true, cancelable: true }));
      f.window.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 102, clientY: 20, bubbles: true, cancelable: true }));
      assert.equal(captures, 0);
      assert.ok(!bar.classList.contains('is-dragging'));
      f.window.dispatchEvent(new f.window.MouseEvent('pointerup', { clientX: 102, bubbles: true }));
      assert.equal(body.scrollLeft, 0);
      thumb.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true, cancelable: true }));
      f.window.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 103, bubbles: true, cancelable: true }));
      assert.equal(captures, 1);
      assert.ok(bar.classList.contains('is-dragging'));
      f.window.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 700, bubbles: true, cancelable: true }));
      f.window.dispatchEvent(new f.window.MouseEvent('pointerup', { clientX: 700, bubbles: true }));
      assert.equal(body.scrollLeft, 400);
      const wheel = new f.window.WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true });
      bar.dispatchEvent(wheel);
      assert.equal(body.scrollLeft, 350);
      assert.ok(wheel.defaultPrevented);
      const scrollBar = init => bar.dispatchEvent(new f.window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
      const vertical = new f.window.WheelEvent('wheel', { deltaY: 50, bubbles: true });
      body.dispatchEvent(vertical);
      assert.equal(scrollBar({ deltaY: 50 }), true, 'crossing the bar during vertical scrolling does not capture the mouse wheel');
      assert.equal(body.scrollLeft, 350);
      const resumed = new f.window.WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true });
      Object.defineProperty(resumed, 'timeStamp', { value: vertical.timeStamp + 200 });
      assert.equal(bar.dispatchEvent(resumed), false, 'a new wheel gesture on the bar still scrolls the columns');
      assert.equal(body.scrollLeft, 300);
      body.scrollLeft = 350;
      f.window.__isCanvasPanTouchpadInput = () => true;
      assert.equal(scrollBar({ deltaY: 7.5 }), true);
      assert.equal(scrollBar({ deltaX: 1, deltaY: 5 }), true);
      assert.equal(body.scrollLeft, 350);
      assert.equal(scrollBar({ deltaX: 10, deltaY: 2 }), false);
      assert.equal(body.scrollLeft, 360);
      assert.equal(scrollBar({ shiftKey: true, deltaY: -10 }), false);
      assert.equal(body.scrollLeft, 350);
      const zoom = new f.window.WheelEvent('wheel', { deltaY: -50, ctrlKey: true, bubbles: true, cancelable: true });
      bar.dispatchEvent(zoom);
      assert.equal(zoom.defaultPrevented, false);
      contentWidth = 300;
      f.window.dispatchEvent(new f.window.Event('resize'));
      await waitFrame();
      assert.equal(bar.hidden, true);
      cleanup();
      assert.equal(f.card.querySelector('.canvas-info-top-scroll'), null);
      assert.ok(!body.classList.contains('canvas-info-top-scroll-host'));
    } finally { f.dom.window.close(); }
  }
});

test('time settings highlight dates without filtering the tree and use windowed counts', async () => {
  const f = fixture();
  try {
    const now = Date.now();
    f.folder.children[0].dateAdded = now;
    f.folder.searchMeta = { wakeCountRange: { start: 1, end: 2 } };
    f.window.structuredClone = value => JSON.parse(JSON.stringify(value));
    let exported;
    f.window.downloadSearchExportTextFile = async content => { exported = JSON.parse(content); return true; };
    let windowBounds;
    const periodIndex = { urlMap: new f.window.Map() };
    f.window.HistoryStatsService.ensureMetrics = async options => { windowBounds = options.counted; return periodIndex; };
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = (node, index) => ({ visitCount: index === periodIndex ? 7 : 30, lastVisitTime: now });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    await waitFrame();
    const range = key => f.card.querySelector(`[data-range-control="${key}"]`);
    const unified = f.card.querySelector('[data-range-control="unified"]');
    const badges = () => [...f.card.querySelectorAll('.canvas-info-range')].map(el => el.textContent);
    assert.deepEqual(badges(), Array(5).fill('（近30天）'));
    assert.equal(windowBounds.end - windowBounds.start, 30 * 86400000);
    assert.equal(unified.querySelector('[aria-pressed="true"]').dataset.preset, '30');
    unified.querySelector('[data-preset="90"]').click();
    assert.deepEqual(badges(), Array(5).fill('（近90天）'));
    range('visited').querySelector('[data-preset="7"]').click();
    assert.match(unified.querySelector('legend').textContent, /各列不同/);
    assert.equal(unified.querySelector('[aria-pressed="true"]'), null);
    assert.deepEqual(badges(), ['（近90天）', '（近7天）', '（近90天）', '（近90天）', '（近90天）']);
    assert.equal(range('visited').querySelector('[data-preset="all"]').getAttribute('aria-pressed'), 'false');
    assert.ok(f.card.querySelector('[data-node-id="one"] .canvas-info-metric-visited').classList.contains('is-match'));
    assert.equal(range('created').querySelector('[data-preset="90"]').getAttribute('aria-pressed'), 'true');
    range('created').querySelector('[data-preset="7"]').click();
    range('counted').querySelector('[data-preset="7"]').click();
    await waitFrame();
    f.card.querySelector('.canvas-info-export-help').click();
    const dialog = f.window.document.querySelector('.canvas-export-help-dialog');
    assert.deepEqual([...dialog.querySelectorAll('dd')].map(el => el.textContent), ['近7天', '近90天', '近90天']);
    dialog.close();
    const row = f.card.querySelector('[data-node-id="one"]');
    assert.ok(row.querySelector('.canvas-info-metric-created').classList.contains('is-match'));
    assert.ok(row.querySelector('.canvas-info-metric-visited').classList.contains('is-match'));
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '7');
    const visits = row.querySelector('.canvas-info-metric-visits');
    assert.ok(!visits.classList.contains('is-count-match'));
    const threshold = f.card.querySelector('.canvas-info-visit-tier input[type="number"]');
    threshold.value = '7';
    threshold.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    const enabled = f.card.querySelector('.canvas-info-visit-threshold input[type="checkbox"]');
    enabled.checked = true;
    enabled.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    await waitFrame();
    assert.ok(visits.classList.contains('is-count-match'));
    assert.equal(windowBounds.end - windowBounds.start, 7 * 86400000);
    f.card.querySelector('.canvas-info-export summary').click();
    f.card.querySelector('.canvas-info-export-btn').click();
    await waitFrame();
    assert.equal(exported.sectionMeta.ranges.visitCountRange.start, windowBounds.start);
    assert.equal(exported.sectionMeta.ranges.visitCountRange.end, windowBounds.end);
    const wakes = exported.sectionMeta.ranges.wakeCountRange;
    assert.equal(wakes.end - wakes.start, 90 * 86400000);
    assert.deepEqual(exported.sectionMeta.ranges.activeTimeRange, wakes);
    assert.ok(f.card.querySelector('[data-node-id="folder"]'));
    f.window.HistoryStatsService.ensureMetrics = async () => { throw new Error('visit-window-out-of-range'); };
    range('counted').querySelector('[data-preset="90"]').click();
    await waitFrame();
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '—');
    assert.match(f.card.querySelector('.canvas-info-settings-status').textContent, /不可用/);
    cleanup();
  } finally { f.dom.window.close(); }
});

for (const [lang, order] of [['zh_CN', ['year', 'month', 'day']], ['en', ['month', 'day', 'year']]]) {
  test(`custom dates use search defaults and localized order (${lang})`, () => {
    const f = fixture();
    try {
      f.window.currentLang = lang;
      const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
      const settings = f.card.querySelectorAll('.canvas-info-settings-panel > fieldset');
      const today = new Date();
      const anyTime = lang === 'en' ? 'Any' : '不限';
      const lifetime = lang === 'en' ? 'Lifetime' : '累计';
      const labels = [anyTime, lifetime, lifetime, lifetime, anyTime, anyTime];
      assert.deepEqual([...settings].map(field => field.querySelector('[data-preset="all"]').textContent), labels);
      settings[0].querySelector('[data-preset="all"]').click();
      assert.deepEqual([...f.card.querySelectorAll('.canvas-info-range')].map(el => el.title), [anyTime, anyTime, lifetime, lifetime, lifetime]);
      for (const field of settings) {
        settings[0].querySelector('[data-preset="30"]').click();
        field.querySelector('[data-preset="custom"]').click();
        const editors = field.querySelectorAll('.canvas-info-date-editor');
        assert.deepEqual([...editors[0].querySelectorAll('[data-date-part]')].map(input => input.dataset.datePart), order);
        const part = (editor, name) => editor.querySelector(`[data-date-part="${name}"]`);
        assert.equal(part(editors[0], 'year').value, String(today.getFullYear()));
        assert.equal(part(editors[0], 'month').value, '');
        assert.equal(part(editors[0], 'day').value, '');
        assert.equal(part(editors[1], 'year').value, String(today.getFullYear()));
        assert.equal(part(editors[1], 'month').value, String(today.getMonth() + 1).padStart(2, '0'));
        assert.equal(part(editors[1], 'day').value, String(today.getDate()).padStart(2, '0'));
        const apply = field.querySelector('.canvas-info-settings-dates > button');
        apply.click();
        assert.ok(field.querySelector('[aria-invalid="true"]'));
        assert.ok(field.querySelector('.canvas-info-settings-error').textContent);
        for (const [name, value] of Object.entries({ year: '2024', month: '2', day: '29' })) {
          const input = part(editors[0], name);
          input.value = value;
          input.dispatchEvent(new f.window.Event('input', { bubbles: true }));
        }
        for (const [name, value] of Object.entries({ year: '2024', month: '3', day: '1' })) part(editors[1], name).value = value;
        apply.click();
        assert.equal(field.querySelector('[data-preset="custom"]').getAttribute('aria-pressed'), 'true');
        assert.equal(field.querySelector('.canvas-info-settings-error').textContent, '');
        if (field === settings[0]) {
          const label = lang === 'en' ? '(02/29/2024 – 03/01/2024)' : '（2024-02-29 – 2024-03-01）';
          assert.deepEqual([...f.card.querySelectorAll('.canvas-info-range')].map(el => el.textContent), Array(5).fill(label));
        }
      }
      cleanup();
    } finally { f.dom.window.close(); }
  });
}

test('settings explain column editing and emphasize visit counts at a chosen threshold', async () => {
  const f = fixture();
  try {
    const counts = { folder: 7000, one: 10, two: 50, three: 8, four: 7, five: 6, six: 6, seven: 1, zero: 0 };
    for (const id of ['two', 'three', 'four', 'five', 'six', 'seven', 'zero']) {
      f.folder.children.push({ id, type: 'bookmark', url: `https://${id}.example/` });
      const item = f.window.document.createElement('div');
      item.className = 'tree-node';
      item.innerHTML = `<div class="tree-item" data-node-id="${id}" data-node-type="bookmark" data-node-url="https://${id}.example/">${id}</div>`;
      f.card.querySelector('.tree-children').appendChild(item);
    }
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = node => ({ visitCount: counts[node.id], lastVisitTime: 0 });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    f.resolve();
    await waitFrame();
    const help = f.card.querySelector('.canvas-info-settings-help');
    const description = f.card.querySelector('.canvas-info-settings-help-text');
    assert.ok(help.classList.contains('canvas-temp-bubble-help-btn'));
    assert.ok(help.querySelector('.fa-question-circle'));
    assert.ok(description.hidden);
    help.click();
    assert.equal(help.getAttribute('aria-expanded'), 'true');
    assert.ok(help.classList.contains('active'));
    assert.match(description.textContent, /表头.*列顺序.*列宽/);
    help.click();
    assert.equal(help.getAttribute('aria-expanded'), 'false');
    assert.ok(!help.classList.contains('active'));
    const enabled = f.card.querySelector('.canvas-info-visit-threshold input[type="checkbox"]');
    assert.equal(enabled.checked, true);
    assert.equal(f.card.querySelector('.canvas-info-settings-section-title').textContent, '时间范围');
    assert.equal(f.card.querySelector('.canvas-info-settings-status').textContent, '');
    const numbers = f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="number"]');
    assert.deepEqual([...numbers].map(input => input.value), ['10', '30', '100', '300', '600', '1200', '3000', '6000']);
    const visitCell = id => f.card.querySelector(`[data-node-id="${id}"] .canvas-info-metric-visits`);
    assert.equal(visitCell('one').style.getPropertyValue('--canvas-info-visit-color'), '#336ca8');
    assert.equal(visitCell('folder').style.getPropertyValue('--canvas-info-visit-color'), '#0328b6');
    const color = f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="color"]')[1];
    color.value = '#123456';
    color.dispatchEvent(new f.window.Event('input', { bubbles: true }));
    await waitFrame();
    assert.equal(visitCell('two').style.getPropertyValue('--canvas-info-visit-color'), '#123456');
    assert.equal(visitCell('folder').style.getPropertyValue('--canvas-info-visit-color'), '#0328b6');
    f.card.querySelector('.canvas-info-visit-add').click();
    assert.equal(f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier').length, 9);
    f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-remove')[8].click();
    assert.equal(f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier').length, 8);
    const currentThreshold = f.card.querySelector('.canvas-info-visit-tier input[type="number"]');
    currentThreshold.value = '6';
    currentThreshold.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    await waitFrame();
    const marked = id => f.card.querySelector(`[data-node-id="${id}"] .canvas-info-metric-visits`).classList.contains('is-count-match');
    for (const id of ['folder', 'one', 'two', 'three', 'four', 'five', 'six']) assert.ok(marked(id), id);
    for (const id of ['seven', 'zero']) assert.ok(!marked(id), id);
    assert.match(f.card.querySelector('[data-node-id="six"] .canvas-info-metric-visits .canvas-info-metric-label').textContent, /访问次数 ≥ 6/);
    currentThreshold.value = '0';
    currentThreshold.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    assert.equal(currentThreshold.getAttribute('aria-invalid'), 'true');
    assert.match(f.window.document.getElementById(currentThreshold.getAttribute('aria-describedby')).textContent, /整数/);
    currentThreshold.value = '10';
    currentThreshold.dispatchEvent(new f.window.Event('input', { bubbles: true }));
    currentThreshold.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    await waitFrame();
    assert.ok(marked('one'));
    assert.ok(!marked('six'));
    enabled.checked = false;
    enabled.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    await waitFrame();
    assert.ok(!marked('one'));
    cleanup();
    const restore = f.window.CanvasInfoMetrics.attach(f.card);
    assert.equal(f.card.querySelector('.canvas-info-visit-threshold input[type="checkbox"]').checked, false);
    assert.equal(f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="color"]')[1].value, '#123456');
    restore();
  } finally { f.dom.window.close(); }
});

test('visit color levels use the highest matching threshold and upgrade untouched old defaults', async () => {
  const f = fixture();
  try {
    f.window.localStorage.setItem('canvasInfoOverviewVisitColors', JSON.stringify({ enabled: false, tiers: [
      { threshold: 10, color: null, defaultKey: 'warm' },
      { threshold: 50, color: null, defaultKey: 'strong' }
    ] }));
    const counts = { folder: 6000, one: 9, a: 10, b: 29, c: 30, d: 99, e: 100, g: 299, h: 300, i: 600, j: 1200, k: 3000, l: 5999 };
    for (const id of ['a', 'b', 'c', 'd', 'e', 'g', 'h', 'i', 'j', 'k', 'l']) {
      f.folder.children.push({ id, type: 'bookmark', url: `https://${id}.example/` });
      const item = f.window.document.createElement('div');
      item.className = 'tree-node';
      item.innerHTML = `<div class="tree-item" data-node-id="${id}" data-node-type="bookmark" data-node-url="https://${id}.example/">${id}</div>`;
      f.card.querySelector('.tree-children').appendChild(item);
    }
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = node => ({ visitCount: counts[node.id], lastVisitTime: 0 });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const enabled = f.card.querySelector('.canvas-info-visit-threshold input[type="checkbox"]');
    assert.equal(enabled.checked, false);
    assert.equal(f.card.querySelectorAll('[data-highlight-metric] input:checked').length, 0);
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="number"]')].map(el => el.value), ['10', '30', '100', '300', '600', '1200', '3000', '6000']);
    enabled.checked = true;
    enabled.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    f.resolve();
    await waitFrame();
    for (const [id, threshold] of Object.entries({ one: 0, a: 10, b: 10, c: 30, d: 30, e: 100, g: 100, h: 300, i: 600, j: 1200, k: 3000, l: 3000, folder: 6000 })) {
      const cell = f.card.querySelector(`[data-node-id="${id}"] .canvas-info-metric-visits`);
      assert.equal(cell.style.getPropertyValue('--canvas-info-visit-color'), threshold ? f.card.querySelector(`[data-highlight-metric="visits"] [data-shade="${threshold}"]`).value : '', id);
    }
    cleanup();
  } finally { f.dom.window.close(); }
});

test('customized saved visit color levels remain unchanged', () => {
  const f = fixture();
  try {
    const custom = [{ threshold: 20, color: '#123456', defaultKey: 'warm' }];
    f.window.localStorage.setItem('canvasInfoOverviewVisitColors', JSON.stringify({ enabled: true, tiers: custom }));
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="number"]')].map(el => el.value), ['20', '150', '200', '300']);
    assert.equal(f.card.querySelector('.canvas-info-visit-tier input[type="color"]').value, '#123456');
    cleanup();
  } finally { f.dom.window.close(); }
});

test('older added levels gain a color scale without changing thresholds or custom colors', () => {
  const f = fixture();
  try {
    const old = [
      { threshold: 10, color: null, defaultKey: 'warm' },
      { threshold: 60, color: '#123456', defaultKey: 'strong' },
      { threshold: 110, color: null, defaultKey: 'strong' },
      { threshold: 160, color: null, defaultKey: 'strong' }
    ];
    f.window.localStorage.setItem('canvasInfoOverviewVisitColors', JSON.stringify({ enabled: true, tiers: old }));
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="number"]')].map(el => el.value), ['10', '60', '110', '150', '160', '200', '300']);
    const colors = [...f.card.querySelectorAll('[data-highlight-metric="visits"] .canvas-info-visit-tier input[type="color"]')].map(el => el.value);
    assert.equal(colors[1], '#123456');
    assertDarkerLevels(colors.filter((_, i) => i !== 1));
    cleanup();
  } finally { f.dom.window.close(); }
});

test('all six columns can be reordered and resized with a persistent shared layout', () => {
  const f = fixture();
  try {
    let cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const treeHeader = f.card.querySelector('.canvas-info-metrics-header .canvas-info-metric-tree');
    treeHeader.querySelector('.canvas-info-column-move').click();
    treeHeader.querySelector('.canvas-info-column-resize').dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-position'), '5');
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-width'), '370px');
    assert.equal(f.card.style.getPropertyValue('--canvas-info-after-width'), '84px');
    cleanup();
    cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-position'), '5');
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-width'), '370px');
    cleanup();
  } finally { f.dom.window.close(); }
});

test('column drag and resize continue through the overview event boundary', () => {
  const f = fixture();
  try {
    const overlay = f.window.document.createElement('div');
    f.card.parentNode.insertBefore(overlay, f.card);
    overlay.appendChild(f.card);
    ['pointermove', 'pointerup'].forEach(type => overlay.addEventListener(type, event => event.stopPropagation()));
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const headers = f.card.querySelector('.canvas-info-metrics-header');
    const tree = headers.querySelector('[data-column="tree"]');
    const visited = headers.querySelector('[data-column="visited"]');
    headers.querySelectorAll('[data-column]').forEach((column, index) => {
      column.getBoundingClientRect = () => ({ left: index * 100, right: (index + 1) * 100, width: 100 });
    });
    tree.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 300, bubbles: true, cancelable: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 120, bubbles: true }));
    assert.ok(tree.classList.contains('is-dragging'));
    assert.ok(!headers.querySelector('.canvas-info-column-drop-marker').hidden);
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-position'), '6');
    visited.dispatchEvent(new f.window.MouseEvent('pointerup', { clientX: 120, bubbles: true }));
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-position'), '2');
    assert.deepEqual([...headers.querySelectorAll('[data-column]')].map(el => el.dataset.column), ['created', 'tree', 'visited', 'visits', 'wakes', 'activeTime']);
    tree.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 300, bubbles: true, cancelable: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 500, bubbles: true }));
    f.window.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointerup', { clientX: 500, bubbles: true }));
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-position'), '2');
    tree.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 300, bubbles: true, cancelable: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 500, bubbles: true }));
    assert.ok(tree.classList.contains('is-dragging'));
    f.window.dispatchEvent(new f.window.Event('blur'));
    assert.equal(tree.classList.contains('is-dragging'), false, 'window blur cancels the unfinished column drag');
    assert.equal(headers.querySelector('.canvas-info-column-drop-marker'), null);
    visited.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 600, bubbles: true }));
    assert.equal(tree.style.translate, '', 'later mouse movement cannot revive a canceled drag');
    const resize = tree.querySelector('.canvas-info-column-resize');
    resize.dispatchEvent(new f.window.MouseEvent('pointerdown', { button: 0, clientX: 300, bubbles: true, cancelable: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointermove', { clientX: 350, bubbles: true }));
    visited.dispatchEvent(new f.window.MouseEvent('pointerup', { clientX: 350, bubbles: true }));
    assert.equal(f.card.style.getPropertyValue('--canvas-info-tree-width'), '410px');
    cleanup();
  } finally { f.dom.window.close(); }
});

test('out-of-range visit window isolates visits while preserving wakes/time, target label, and stale reset refresh', async () => {
  const f = fixture();
  try {
    let resetDone = false;
    f.window.HistoryStatsService.formatActiveTime = ms => ms > 0 ? '25m' : '—';
    f.window.HistoryStatsService.ensureMetrics = async (opts = {}) => {
      if (opts.counted) throw new Error('visit-window-out-of-range');
      return { urlMap: new f.window.Map(), timeMap: new f.window.Map() };
    };
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = () => ({
      visitCount: resetDone ? 0 : 12,
      lastVisitTime: resetDone ? 0 : 1735862400000,
      wakeCount: 15,
      activeTimeMs: 1500000
    });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    await waitFrame();
    const range = key => f.card.querySelector(`[data-range-control="${key}"]`);
    assert.ok(f.card.querySelector('[data-highlight="wakes"]').checked);
    range('counted').querySelector('[data-preset="90"]').click(); // counted -> throws out-of-range
    range('wakes').querySelector('[data-preset="7"]').click();  // wakes -> valid!
    await waitFrame();
    const row = f.card.querySelector('[data-node-id="one"]');
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '—', 'out-of-range visits shows unavailable');
    assert.equal(row.querySelector('.canvas-info-metric-wakes .canvas-info-metric-value').textContent, '15', 'valid wakes window remains visible');
    assert.match(row.querySelector('.canvas-info-metric-wakes .canvas-info-metric-label').textContent, /^唤醒次数（唤醒次数 ≥ 5）：$/, 'highlight label uses selected target');

    // Simulate resetVisitStats setting isCacheReady() -> false and dispatching update event
    range('counted').querySelector('[data-preset="all"]').click();
    await waitFrame();
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '12');
    resetDone = true;
    f.window.HistoryStatsService.isCacheReady = () => false;
    f.window.dispatchEvent(new f.window.CustomEvent('canvas-history-stats-updated'));
    await waitFrame();
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '—', 'reset refreshes open overview even when isCacheReady is false');
    cleanup();
  } finally { f.dom.window.close(); }
});

test('five highlights operate independently across unified ranges, themes and reopening', async () => {
  const f = fixture();
  try {
    const now = Date.now();
    f.folder.children[0].dateAdded = now;
    f.window.HistoryStatsService.ensureMetrics = async () => ({});
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = () => ({
      lastVisitTime: now, visitCount: 12, wakeCount: 6, activeTimeMs: 60 * 60000 - 1
    });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const toggle = key => f.card.querySelector(`[data-highlight="${key}"]`);
    const level = (key, type) => f.card.querySelector(`[data-highlight-metric="${key}"] input[type="${type}"]`);
    const cell = key => f.card.querySelector(`[data-node-id="one"] .canvas-info-metric-${key}`);
    const color = key => cell(key).style.getPropertyValue('--canvas-info-visit-color');
    const metrics = ['visits', 'wakes', 'activeTime'];
    await waitFrame();
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight]:checked')].map(el => el.dataset.highlight), ['created', 'visited', ...metrics]);
    assert.ok(cell('created').classList.contains('is-match'));
    assert.ok(cell('visited').classList.contains('is-match'));
    for (const key of metrics) assert.ok(color(key));
    toggle('created').click();
    f.card.querySelector('[data-range-control="unified"] [data-preset="7"]').click();
    await waitFrame();
    assert.equal(toggle('created').checked, false);
    assert.equal(f.card.querySelector('[data-range-key="created"]').textContent, '');
    assert.ok(!cell('created').classList.contains('is-match'));
    assert.ok(cell('visited').classList.contains('is-match'));
    assert.equal(new Set(metrics.map(color)).size, 3);
    for (const key of metrics) {
      assert.ok(cell(key).classList.contains('is-count-match'));
      assert.equal(color(key), level(key, 'color').value);
    }
    assert.match(cell('activeTime').title, /30 分钟/);
    const blue = color('visits');
    const custom = level('wakes', 'color');
    custom.value = '#aa2211';
    custom.dispatchEvent(new f.window.Event('input'));
    const threshold = level('activeTime', 'number');
    threshold.value = '65';
    threshold.dispatchEvent(new f.window.Event('change'));
    f.window.document.documentElement.dataset.theme = 'dark';
    await waitFrame();
    assert.notEqual(color('visits'), blue);
    assert.equal(color('visits'), level('visits', 'color').value);
    assert.equal(color('wakes'), '#aa2211');
    assert.equal(color('activeTime'), '');
    toggle('visits').click();
    await waitFrame();
    assert.equal(color('visits'), '');
    assert.equal(color('wakes'), '#aa2211');
    cleanup();
    const restore = f.window.CanvasInfoMetrics.attach(f.card);
    await waitFrame();
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight]:checked')].map(el => el.dataset.highlight), ['visited', 'wakes', 'activeTime']);
    assert.equal(color('wakes'), '#aa2211');
    assert.deepEqual([...f.card.querySelectorAll('[data-highlight-metric="activeTime"] input[type="number"]')].map(el => el.value), ['60', '65', '120', '300', '600', '1800', '6000', '18000']);
    assert.equal(level('visits', 'number').value, '10');
    restore();
  } finally { f.dom.window.close(); }
});

test('version 3 enables all three highlights and keeps custom levels on the selected metric', () => {
  const f = fixture();
  try {
    f.window.localStorage.setItem('canvasInfoOverviewVisitColors', JSON.stringify({
      version: 3, target: 'activeTime', enabled: true, tiers: [{ threshold: 47, color: '#765432', defaultKey: 'warm' }]
    }));
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const section = key => f.card.querySelector(`[data-highlight-metric="${key}"]`);
    assert.equal(section('visits').querySelector('input[type="checkbox"]').checked, true);
    assert.equal(section('wakes').querySelector('input[type="checkbox"]').checked, true);
    assert.equal(section('activeTime').querySelector('input[type="checkbox"]').checked, true);
    assert.equal(section('activeTime').querySelector('input[type="number"]').value, '47');
    assert.equal(section('activeTime').querySelector('input[type="color"]').value, '#765432');
    assert.equal(section('visits').querySelector('input[type="number"]').value, '10');
    assert.equal(section('wakes').querySelector('input[type="number"]').value, '5');
    cleanup();
  } finally { f.dom.window.close(); }
});

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

function assertDarkerLevels(colors) {
  for (let i = 1; i < colors.length; i++) {
    assert.ok(luminance(colors[i]) < luminance(colors[i - 1]), `${colors[i]} should be deeper than ${colors[i - 1]}`);
  }
}

test('all automatic shades deepen with the threshold across themes, edits and added levels', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const groups = [...f.card.querySelectorAll('[data-highlight-metric]')];
    const check = () => {
      for (const group of groups) {
        const thresholds = [...group.querySelectorAll('input[type="number"]')].map(input => Number(input.value));
        const colors = [...group.querySelectorAll('input[type="color"]')];
        assert.deepEqual(colors.map(input => Number(input.dataset.shade)), thresholds.slice().sort((a, b) => a - b));
        assertDarkerLevels(colors.map(input => input.value));
        const dark = f.window.document.documentElement.dataset.theme === 'dark';
        const background = dark ? '#232426' : '#ebebeb';
        for (const input of colors) assert.ok(contrast(input.value, background) >= 4.5, input.value);
        const highest = colors.at(-1).value;
        assert.ok(contrast(colors[0].value, highest) >= (dark ? 2.6 : 1.5));
        if (!dark) {
          const [r, g, b] = highest.slice(1).match(/../g).map(part => parseInt(part, 16));
          const metric = group.dataset.highlightMetric;
          assert.ok(luminance(highest) >= 0.045, `${metric} top level should not be near black`);
          if (metric === 'visits') assert.ok(b > Math.max(r, g) + 100);
          if (metric === 'wakes') assert.ok(r > g + 80 && g > b + 30);
          if (metric === 'activeTime') assert.ok(g > b && b > r + 60);
        }
      }
    };
    check();
    for (const group of groups) {
      const enabled = group.querySelector('input[type="checkbox"]');
      if (!enabled.checked) enabled.click();
      const add = group.querySelector('.canvas-info-visit-add');
      for (let i = 0; i < 4; i++) add.click();
      assert.equal(add.disabled, true);
      add.click();
      assert.equal(group.querySelectorAll('input[type="number"]').length, 12);
      const first = group.querySelector('input[type="number"]');
      first.value = '301';
      first.dispatchEvent(new f.window.Event('change'));
    }
    check();
    f.window.document.documentElement.dataset.theme = 'dark';
    await waitFrame();
    check();
    for (const group of groups) group.querySelector('.canvas-info-visit-remove').click();
    check();
    cleanup();
  } finally { f.dom.window.close(); }
});

test('eight levels cover frequent use, upgrading only untouched settings and restoring previous levels per metric', async () => {
  const f = fixture();
  try {
    const storage = f.window.localStorage;
    const key = 'canvasInfoOverviewVisitColors';
    const oldLevels = thresholds => thresholds.map(threshold => ({ threshold, color: null, defaultKey: 'warm' }));
    const old = { visits: [10, 50, 100, 150, 200, 300], wakes: [5, 20, 50], activeTime: [10, 60, 150, 160, 200, 300] };
    const highlights = Object.fromEntries(Object.entries(old).map(([metric, levels]) => [metric, { enabled: true, tiers: oldLevels(levels) }]));
    highlights.activeTime.tiers[2].color = '#123456';
    storage.setItem(key, JSON.stringify({ version: 4, highlights }));
    const section = metric => f.card.querySelector(`[data-highlight-metric="${metric}"]`);
    const levels = metric => [...section(metric).querySelectorAll('input[type="number"]')].map(input => Number(input.value));
    const change = metric => section(metric).querySelector('.canvas-info-level-defaults').click();
    const longUse = { visits: [10, 30, 100, 300, 600, 1200, 3000, 6000], wakes: [5, 20, 50, 100, 200, 500, 2000, 8000], activeTime: [30, 60, 120, 300, 600, 1800, 6000, 18000] };
    f.window.HistoryStatsService.ensureMetrics = async () => ({});
    f.window.HistoryStatsService.getBookmarkStatsFromIndex = () => ({ visitCount: 7000, wakeCount: 8000, activeTimeMs: 300 * 3600000 });
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    assert.deepEqual(levels('activeTime'), old.activeTime);
    change('activeTime');
    await waitFrame();
    for (const [metric, thresholds] of Object.entries(longUse)) {
      assert.deepEqual(levels(metric), thresholds);
      assert.match(f.card.querySelector(`[data-node-id="one"] .canvas-info-metric-${metric}`).title, new RegExp('≥ ' + thresholds.at(-1)));
    }
    assert.match(section('activeTime').textContent, /300小时/);
    cleanup();
    const reopen = f.window.CanvasInfoMetrics.attach(f.card);
    for (const metric of Object.keys(longUse)) {
      assert.deepEqual(levels(metric), longUse[metric]);
      change(metric);
      assert.deepEqual(levels(metric), old[metric]);
    }
    assert.equal(section('activeTime').querySelectorAll('input[type="color"]')[2].value, '#123456');
    reopen();
    const restored = f.window.CanvasInfoMetrics.attach(f.card);
    for (const metric of Object.keys(old)) assert.deepEqual(levels(metric), old[metric]);
    restored();
  } finally { f.dom.window.close(); }
});
