const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { beforeEach, afterEach, test } = require('node:test');
const { JSDOM } = require('jsdom');
const loadCanvasRuntime = require('./helpers/load-canvas-runtime.cjs');

let runtime;
let engine;
let instances;

beforeEach(() => {
  runtime = loadCanvasRuntime();
  if (!runtime.window.Range.prototype.getClientRects) {
    runtime.window.Range.prototype.getClientRects = () => [];
    runtime.window.Range.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
  }
  engine = runtime.window.CanvasTiptapEngine;
  instances = [];
});

afterEach(() => {
  instances.forEach((instance) => instance.destroy());
  runtime.close();
});

function createEditor(source, editable = true) {
  const container = runtime.window.document.createElement('div');
  runtime.window.document.body.append(container);
  const instance = engine.create(container, { initialMarkdown: source, editable });
  instances.push(instance);
  return instance;
}

function dispatchMouse(el, type, extra = {}) {
  const evt = new runtime.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...extra,
  });
  el.dispatchEvent(evt);
  return evt;
}

function dispatchCopyEvent(targetEl, runtimeWin) {
  const store = {};
  const evt = new runtimeWin.Event('copy', { bubbles: true, cancelable: true });
  evt.clipboardData = {
    setData(type, value) {
      store[type] = String(value);
    },
    getData(type) {
      return store[type] || '';
    },
  };
  targetEl.dispatchEvent(evt);
  return { evt, store };
}

function installClipboardStub(runtimeWin) {
  const calls = { text: [], rich: [] };
  const clipboard = {
    writeText: async (text) => {
      calls.text.push(String(text));
    },
    write: async (items) => {
      calls.rich.push(items);
    },
  };
  Object.defineProperty(runtimeWin.navigator, 'clipboard', {
    configurable: true,
    value: clipboard,
  });
  return calls;
}

function dispatchCopyKeydown(targetEl, runtimeWin, extra = {}) {
  const evt = new runtimeWin.KeyboardEvent('keydown', {
    key: 'c',
    code: 'KeyC',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  targetEl.dispatchEvent(evt);
  return evt;
}

function readBlobText(blob, runtimeWin) {
  return new Promise((resolve, reject) => {
    const reader = new runtimeWin.FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
    reader.readAsText(blob);
  });
}

function extractTopLevelBlock(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`Missing signature: ${signature}`);
  const end = source.indexOf('\n}\n', start);
  if (end < 0) {
    const eofEnd = source.lastIndexOf('\n}');
    if (eofEnd >= start) return source.slice(start, eofEnd + 2);
    throw new Error(`Missing closing brace for: ${signature}`);
  }
  return source.slice(start, end + 2);
}



test('observation table: click-select, second-click or dblclick enters exact target cell in Tiptap', () => {
  const md = '| Name | Role |\n| --- | --- |\n| Alice | Admin |\n| Bob | User |';
  const { element } = runtime.window.createBlankFixture(md);
  const editorEl = element.querySelector('.md-canvas-editor');
  const firstPreviewTable = editorEl.querySelector('.canvas-md-table-container');
  assert.ok(firstPreviewTable, 'Expected enhanced observation table container');

  const bobCell = firstPreviewTable.querySelectorAll('tr')[2].children[0];
  assert.equal(bobCell.textContent.trim(), 'Bob');

  // First click selects observation table
  dispatchMouse(bobCell, 'click');
  assert.ok(firstPreviewTable.classList.contains('pele-selected'));
  assert.equal(element.classList.contains('editing'), false);

  // Second click enters edit mode and focuses Bob cell
  dispatchMouse(bobCell, 'click');
  assert.equal(element.classList.contains('editing'), true);
  assert.ok(editorEl.__tiptapInstance, 'Expected mounted Tiptap instance');
  const sel = editorEl.__tiptapInstance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'canvasMarkdownTable');
  // 光标应落在 Bob 所在源码行范围内（行定位）
  const srcText = sel.$from.parent.textContent;
  const bobLineStart = srcText.indexOf('| Bob');
  assert.ok(bobLineStart >= 0);
  const bobLineEnd = srcText.indexOf('\n', bobLineStart);
  assert.ok(sel.$from.parentOffset >= bobLineStart && sel.$from.parentOffset <= (bobLineEnd < 0 ? srcText.length : bobLineEnd),
    `cursor offset ${sel.$from.parentOffset} should be within Bob line [${bobLineStart}, ${bobLineEnd}]`);
  if (typeof element.__exitEditMode === 'function') element.__exitEditMode();
});





test('selected observation table: Ctrl+C keydown writes HTML and plain text when ClipboardItem is available', async () => {
  class FakeClipboardItem {
    constructor(items) {
      this.items = items;
    }
  }
  Object.defineProperty(runtime.window, 'ClipboardItem', {
    configurable: true,
    value: FakeClipboardItem,
  });
  const calls = installClipboardStub(runtime.window);
  const { element } = runtime.window.createBlankFixture('| H1 | H2 |\n| --- | --- |\n| A1 | A2 |');
  const editorEl = element.querySelector('.md-canvas-editor');
  const wrapper = editorEl.querySelector('.canvas-md-table-container');
  assert.ok(wrapper);

  dispatchMouse(wrapper.querySelector('td'), 'click');
  assert.ok(wrapper.classList.contains('pele-selected'));
  runtime.window.getSelection().removeAllRanges();

  const evt = dispatchCopyKeydown(wrapper, runtime.window);
  assert.equal(evt.defaultPrevented, true);
  await Promise.resolve();
  assert.equal(calls.rich.length, 1);
  assert.equal(calls.text.length, 0);
  const item = calls.rich[0][0];
  assert.ok(item.items['text/html'] instanceof runtime.window.Blob);
  assert.equal(item.items['text/html'].type, 'text/html');
  assert.ok(item.items['text/plain'] instanceof runtime.window.Blob);
  assert.equal(item.items['text/plain'].type, 'text/plain');
  assert.equal(await readBlobText(item.items['text/plain'], runtime.window), '| H1 | H2 |\n| --- | --- |\n| A1 | A2 |');
});






test('whole-card copy preserves untouched embedded HTML table source instead of migrating user data', () => {
  const widthHtml = '<table><tbody><tr><th colwidth="120"><p>A</p></th><th colwidth="180"><p>B</p></th></tr><tr><td colwidth="120"><p>1</p></td><td colwidth="180"><p>2</p></td></tr></tbody></table>';
  const instance = createEditor(widthHtml, true);
  instance.container.__tiptapInstance = instance;
  instance.container.addEventListener('copy', (event) => {
    runtime.window.__handleCanvasMarkdownCopyEvent(event, instance.container);
  });

  const sel = runtime.window.getSelection();
  sel.removeAllRanges();
  sel.selectAllChildren(instance.container);
  const copy = dispatchCopyEvent(instance.container, runtime.window);
  assert.equal(copy.evt.defaultPrevented, true);
  assert.equal(copy.store['text/plain'].trim(), widthHtml);
  sel.removeAllRanges();
});


test('search export: CSV url exclusion, independent MD/CSV storage, aligned note colors, custom input guard, and domain counts', async () => {
  const searchPath = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js');
  const searchSource = fs.readFileSync(searchPath, 'utf8');

  const dom = new JSDOM('<!doctype html><body><div id="pop"></div></body>', { url: 'https://search.test', runScripts: 'outside-only' });
  const ctx = dom.getInternalVMContext();
  const run = code => new vm.Script(code).runInContext(ctx);

  const fns = [
    'getSearchExportSnapshot',
    'getSearchExportScopeLabel',
    'resolveSearchExportMdColorStyle',
    'getSearchExportTableScopeKey',
    'getSearchExportTableExcludedColsSet',
    'saveSearchExportTableExcludedColsSet',
    'escapeCsvCellText',
    'extractSearchItemTagsSummary',
    'extractSearchItemNotesSummary',
    'extractSearchItemNoteColorsSummary',
    'formatCanvasSearchVisitCount', 'formatTableRowCellPlainText',
    'formatTableRowCellCsvText',
    'buildSearchTableCsv',
    'getSearchTempBubbleScopeBadgeText',
    'collectBookmarkExportTargetContext',
    'buildSearchExportScopeTitle',
    'renderSearchExportConfigPopoverBody',
    'getOrCreateSearchExportConfigPopover',
    'syncSearchTempBubbleScopeUi',
    'getOrCreateTempSectionBubble',
    'showTempSectionBubble',
  ];

  run(`
    var currentLang = 'zh_CN';
    var NOTE_COLOR_DEFAULT = 'yellow';
    var searchUiState = {
      query: 'test',
      bookmarkTypeFilter: 'bookmark',
      domainGrouping: 'root',
      resultAll: [
        { type: 'domain-group', domain: 'example.com' },
        { type: 'bookmark-item', domainChild: true, title: 'child1' },
        { type: 'bookmark-item', domainChild: true, title: 'child2' },
        { type: 'domain-group', domain: 'foo.org' },
      ],
    };
    var toasts = [];
    var exportActionCalls = [];
    var CANVAS_SEARCH_EXPORT_TABLE_EXCLUDED_COLS_PREFIX = 'bookmark_canvas_search_table_md_excluded_';
    var CANVAS_SEARCH_EXPORT_CSV_EXCLUDED_COLS_PREFIX = 'bookmark_canvas_search_table_csv_excluded_';
    ${searchSource.slice(searchSource.indexOf('const CANVAS_SEARCH_MD_COLOR_STYLES = '), searchSource.indexOf('};', searchSource.indexOf('const CANVAS_SEARCH_MD_COLOR_STYLES = ')) + 2)};
    var CANVAS_SEARCH_JSON_EXTRA_FIELD_DEFS = [];
    var CANVAS_SEARCH_GRID_MD_FIELD_DEFS = [];
    var isCanvasSearchSelectionMode = false;
    var canvasSearchSelectedItemsMap = new Map();
    var canvasSearchExportScope = 'all';
    var canvasSearchExportCustomCount = 15;
    var currentExportConfigPopoverType = 'csv';
    var exportConfigPopoverEl = document.getElementById('pop');
    var canvasSearchTabulatorInstance = {
      getColumns() {
        return [
          { getField: () => 'title', getDefinition: () => ({ field: 'title', title: '标题' }) },
          { getField: () => 'url', getDefinition: () => ({ field: 'url', title: '网址链接' }) },
          { getField: () => 'note', getDefinition: () => ({ field: 'note', title: '备注' }) },
        ];
      },
      getData() { return []; },
    };
    function showCanvasToastSafe(msg, type) { toasts.push({ msg, type }); }
    function escapeHtml(s) { return String(s || ''); }
    function isSearchPanelTableView() { return true; }
    function isCanvasSearchTabulatorReady() { return true; }
    function isCanvasSearchSelectionModeActive() { return isCanvasSearchSelectionMode; }
    function getCanvasSearchSelectedItemsCount() { return canvasSearchSelectedItemsMap.size; }
    function getSearchExportScopeCount(k) { return k === 'custom' ? canvasSearchExportCustomCount : 15; }
    function getSearchExportMdHtmlColorEnabled() { return false; }
    function getSearchExportJsonMode() { return 'rich'; }
    function getSearchExportJsonFieldsSet() { return new Set(); }
    function getSearchExportGridMdFieldsSet() { return new Set(); }
    function normalizeNoteColorForSearch(c, def = 'yellow') { return String(c || def).toLowerCase(); }
    function getBookmarkItemNotesList(item) { return item && item.notesList ? item.notesList : []; }
    function getBookmarkItemTagsList() { return []; }
    function isCanvasSearchNoteHighlightEnabled() { return false; }
    function formatSearchItemMarkdownTitleWithNoteColor(_entry, title) { return title; }
    function escapeMarkdownLinkTitleText(s) { return String(s || ''); }
    function getActiveTableExportDataColumns() {
      return [
        { field: 'itemType', title: '类型' },
        { field: 'title', title: '标题' },
        { field: 'url', title: '网址链接' },
        { field: 'note', title: '备注' },
      ];
    }
    function collectScopedGridCandidatePool() {
      return searchUiState.resultAll.filter(r => r && !r.domainChild && r.type === 'domain-group');
    }
    function getOrderedSelectionRawEntries() {
      return Array.from(canvasSearchSelectedItemsMap.values());
    }
    function getBookmarkItemContentKey(item) { return item && (item.url || item.id); }
    function getBookmarkItemTagNoteVariantKey() { return 'v0'; }
    function unwrapSearchItemsForTempPayload(list) { return list; }
    async function buildDomainGroupFolderPayload(entry) {
      return {
        type: 'folder',
        title: entry.domain,
        children: [{ type: 'bookmark', url: 'https://' + entry.domain + '/a', title: 'Child A' }],
      };
    }
    var tempSectionBubbleEl = null;
    var currentTempSectionBtnTarget = null;
    var tempSectionHelpPopoverEl = null;
    var tempSectionBubblePinned = false;
    var lastTempBubbleHideTs = 0;
    var tempSectionBubbleTimer = null;
    var tempSectionBubbleHideTimer = null;
    var exportActionCalls = [];
    function handleSearchExportAction(action) { exportActionCalls.push(action); }
    function hideSearchExportConfigPopover() {}
    function hideTempSectionHelpPopover() {}
    function hideTempSectionBubble() {}
    function showTempSectionHelpPopover() {}
    function scheduleHideTempSectionHelpPopover() {}
    function repositionTempSectionBubble() {}
    function repositionSearchExportConfigPopover() {}
    function toggleSearchExportConfigPopover() {}
    function requestAnimationFrame(cb) { return 0; }
    function countTotalBookmarksInPayload(items) { return items.length; }
  `);

  run(fns.map(name => extractTopLevelBlock(searchSource, searchSource.includes(`async function ${name}(`) ? `async function ${name}(` : `function ${name}(`)).join('\n'));

  // 1. Independent CSV vs MD excluded columns + CSV url actually excluded
  run(`
    saveSearchExportTableExcludedColsSet(new Set(['url']), null, 'csv');
    saveSearchExportTableExcludedColsSet(new Set(['note']), null, 'md');
  `);
  const csvExcluded = JSON.parse(run(`JSON.stringify(Array.from(getSearchExportTableExcludedColsSet(null, 'csv')))`));
  const mdExcluded = JSON.parse(run(`JSON.stringify(Array.from(getSearchExportTableExcludedColsSet(null, 'md')))`));
  assert.deepEqual(csvExcluded, ['url']);
  assert.deepEqual(mdExcluded, ['note']);

  const csvOut = run(`
    buildSearchTableCsv([{
      type: 'bookmark-item',
      title: 'Site One',
      url: 'https://one.test',
      notesList: [
        { note: '第一条', color: 'red' },
        { note: '第二条', color: 'red' },
        { note: '第三条', color: 'blue' }
      ]
    }], true)
  `);
  const [header, row] = csvOut.split('\r\n');
  assert.equal(header, '类型,标题,备注,备注颜色', 'Cancelled url column must NOT be reinserted');
  assert.equal(row, '书签,Site One,第一条 ; 第二条 ; 第三条,红色 ; 红色 ; 蓝色', 'Note colors should preserve 1-to-1 order & count with notes');

  // 2. Popover renders CSV title & keeps CSV minimum-1-column toast distinct from Markdown
  run(`
    saveSearchExportTableExcludedColsSet(new Set(['title', 'url', 'note']), null, 'csv');
    currentExportConfigPopoverType = 'csv';
    exportConfigPopoverEl = null;
    const popEl = getOrCreateSearchExportConfigPopover();
    renderSearchExportConfigPopoverBody();
    toasts.length = 0;
    const onlyLeftPill = popEl.querySelector('[data-table-col="itemType"]');
    onlyLeftPill.click();
  `);
  assert.match(dom.window.document.getElementById('canvasSearchExportConfigPopover').textContent, /CSV 表格/);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(toasts.map(t => t.msg))`)), ['CSV 表格至少保留 1 列']);

  // 3. Domain badge count excludes domainChild entries
  const badgeText = run(`
    searchUiState.bookmarkTypeFilter = 'domain';
    getSearchTempBubbleScopeBadgeText(true, false);
  `);
  assert.equal(badgeText, '全部 (2)', 'Should count only top-level 2 domain-groups, not 4 items with domainChild');

  // 4. Selection dedup is order-independent (child selected BEFORE domain-group vs AFTER)
  const forwardUrls = JSON.parse(await run(`(async () => {
    isCanvasSearchSelectionMode = true;
    canvasSearchSelectedItemsMap.clear();
    canvasSearchSelectedItemsMap.set('d1', { type: 'domain-group', domain: 'example.com' });
    canvasSearchSelectedItemsMap.set('c1', { type: 'bookmark', url: 'https://example.com/a', title: 'Child A' });
    const ctx1 = await collectBookmarkExportTargetContext();
    return JSON.stringify(ctx1.tempItems.map(i => i.title));
  })()`));
  const reverseUrls = JSON.parse(await run(`(async () => {
    isCanvasSearchSelectionMode = true;
    canvasSearchSelectedItemsMap.clear();
    canvasSearchSelectedItemsMap.set('c1', { type: 'bookmark', url: 'https://example.com/a', title: 'Child A' });
    canvasSearchSelectedItemsMap.set('d1', { type: 'domain-group', domain: 'example.com' });
    const ctx2 = await collectBookmarkExportTargetContext();
    return JSON.stringify(ctx2.tempItems.map(i => i.title));
  })()`));
  assert.deepEqual(forwardUrls, ['example.com']);
  assert.deepEqual(reverseUrls, ['example.com'], 'Child before domain-group must also dedup cleanly');

  // 5. Invalid custom input directly clicking export warns and aborts without falling back to stale count
  run(`{
    isCanvasSearchSelectionMode = false;
    canvasSearchExportScope = 'custom';
    canvasSearchExportCustomCount = 15;
    toasts.length = 0;
    exportActionCalls.length = 0;
    const anchorBtn = document.createElement('button');
    document.body.appendChild(anchorBtn);
    showTempSectionBubble(anchorBtn);
    const b = document.getElementById('searchTempSectionBubble');
    b.querySelector('#canvasTempCustomInputWrap').classList.add('visible');
    b.querySelector('#canvasTempCustomInput').value = '0';
    b.querySelector('[data-export-action="export-md"]').click();
  }`);
  const toastMsgs = JSON.parse(run(`JSON.stringify(toasts.map(t => t.msg))`));
  const actionCountAfterZero = run(`exportActionCalls.length`);
  assert.deepEqual(toastMsgs, ['请输入有效的正整数']);
  assert.equal(actionCountAfterZero, 0, 'Must abort export when custom input is invalid (0)');

  run(`{
    toasts.length = 0;
    const b = document.getElementById('searchTempSectionBubble');
    b.querySelector('#canvasTempCustomInput').value = '12abc';
    b.querySelector('[data-export-action="export-md"]').click();
  }`);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(toasts.map(t => t.msg))`)), ['请输入有效的正整数']);
  assert.equal(run(`exportActionCalls.length`), 0, 'Must abort export when custom input is non-numeric (12abc)');

  dom.window.close();
});







test('search-generated blank card copy-source remains native Markdown table source', () => {
  const menuPath = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js');
  const menuSource = fs.readFileSync(menuPath, 'utf8');
  const buildSourceText = extractTopLevelBlock(menuSource, 'function __buildMdNodeSourceText(');
  runtime.run(`var currentLang = 'zh_CN';\n${buildSourceText}`);

  const generated = '## Search Results\n\n| Title | URL |\n| --- | --- |\n| Example | https://example.com |';
  const copied = runtime.run(`__buildMdNodeSourceText({ nodeData: { id: 'md-node-test', text: ${JSON.stringify(generated)}, markdownSource: ${JSON.stringify(generated)} } })`);
  assert.equal(copied.trim(), generated);
});

test('search-generated blank card more-actions copy preserves live Markdown content', async () => {
  const generated = '## Search Results\n\n| Title | URL |\n| --- | --- |\n| Example | https://example.com |';
  const { element } = runtime.window.createBlankFixture(generated);
  const calls = installClipboardStub(runtime.window);
  assert.equal(element.querySelector('[data-action="md-copy-content"]'), null);
  assert.equal(element.querySelector('[data-action="md-focus"]'), null);
  const more = element.querySelector('[data-action="md-more-actions"]');
  let target;
  runtime.window.showCanvasCardMoreActions = (_button, value) => { target = value; };
  const menuSource = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js'), 'utf8');
  runtime.run(extractTopLevelBlock(menuSource, 'function __handleBookmarkTreeObjectMenuAction('));
  runtime.window.CanvasModule = {};
  dispatchMouse(more, 'click');
  assert.equal(target.sectionElement, element);
  runtime.window.__handleBookmarkTreeObjectMenuAction('copy-content', target);
  await Promise.resolve();
  assert.equal(calls.text.length, 1);
  assert.equal(calls.text[0].trim(), generated);
  const editor = element.querySelector('.md-canvas-text');
  dispatchMouse(editor, 'dblclick');
  assert.ok(editor.__tiptapInstance);
  editor.__tiptapInstance.setMarkdown('Unsaved changes', false);
  runtime.window.__handleBookmarkTreeObjectMenuAction('copy-content', target);
  await Promise.resolve();
  assert.match(calls.text.at(-1), /Unsaved changes/);
});

test('real .md-canvas-node edit mode: dblclick & scroll wrapper on table preview, sanitization, and single markdown extraction', () => {
  const tableMd = '| 名称 | 链接 |\n| --- | --- |\n| Demo | https://example.com/path |';
  const mdSource = `前文段落\n\n${tableMd}\n\n后文段落`;
  const { element } = runtime.window.createBlankFixture(mdSource);
  assert.ok(element, 'Expected .md-canvas-node element');

  // 触发真实双击进入编辑态
  const textEl = element.querySelector('.md-canvas-text');
  dispatchMouse(textEl, 'dblclick');
  const inst = textEl.__tiptapInstance;
  assert.ok(inst, 'Expected Tiptap instance after entering edit mode');

  // 光标移出表格（段落末尾）以显示 Live Preview
  inst.focus(1);
  const preview = textEl.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview, 'Expected .canvas-md-table-live-preview inside real .md-canvas-node');
  assert.ok(preview.classList.contains('pele-diagram-container'), 'Expected .pele-diagram-container for hover/capture alignment');
  assert.ok(preview.querySelector(':scope > .canvas-md-table-scroll > table'), 'Expected inner .canvas-md-table-scroll wrapping table');

  // 验证编辑态单击选中弹出工具栏，且 capture dblclick 不被 .md-canvas-node 吞掉而能进入表格源码
  const bodyCell = preview.querySelector('tbody td');
  dispatchMouse(bodyCell, 'click');
  assert.equal(preview.classList.contains('pele-selected'), true);
  assert.ok(preview.querySelector('.pele-diagram-toolbar'), 'Floating toolbar should attach directly on outer preview outside .canvas-md-table-scroll');
  dispatchMouse(bodyCell, 'dblclick');
  assert.equal(inst.editor.state.selection.$from.parent.type.name, 'canvasMarkdownTable', 'dblclick on table preview inside .md-canvas-node must enter source');

  // 光标切回段落使预览再次出现，检验清理函数与 Markdown 抽取不会产生重复代码块表格
  inst.focus(1);
  const extracted = runtime.run(`__extractCanvasNativeMarkdownFromEditor(document.getElementById('${element.id}').querySelector('.tiptap.ProseMirror'))`);
  const fenceMatches = (extracted.match(/```/g) || []).length;
  assert.equal(fenceMatches, 0, `Table should NOT be wrapped in code fences: ${extracted}`);
  assert.equal((extracted.match(/\| 名称 \| 链接 \|/g) || []).length, 1, `Table should appear exactly once: ${extracted}`);

  const cleanHtml = runtime.run(`__getCleanHtmlForStorage(document.getElementById('${element.id}').querySelector('.tiptap.ProseMirror'))`);
  assert.equal(cleanHtml.includes('canvas-md-table-live-preview'), false, 'Clean storage HTML must strip .canvas-md-table-live-preview');
  assert.equal(cleanHtml.includes('canvas-md-table-source-hidden'), false, 'Clean storage HTML must un-hide source pre');
  assert.equal(cleanHtml.includes('data-canvas-md-table'), true, 'pre[data-canvas-md-table] attribute should survive sanitization');
});

test('search.js fixes: theme color cache, domainChild select-all filter, URL destination escaping, and copy-url double-click safety', async () => {
  const searchPath = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js');
  const searchSource = fs.readFileSync(searchPath, 'utf8');
  const dom = new JSDOM('<!doctype html><html data-theme="dark"><body><button type="button" class="canvas-table-copy-url-btn" data-url="https://example.com/copy"><span>复制网址</span></button></body></html>', {
    url: 'https://canvas-extension.test/history.html',
    runScripts: 'outside-only',
  });
  let computedStyleCalls = 0;
  dom.window.getComputedStyle = () => {
    computedStyleCalls += 1;
    return {
      getPropertyValue(prop) {
        return prop === '--search-note-text-red' ? '#ef4444' : '';
      },
    };
  };
  let copiedText = '';
  const timers = [];
  const nextTimerIds = new Map();
  let nextTid = 1;
  dom.window.setTimeout = (fn, _ms) => {
    const id = nextTid++;
    nextTimerIds.set(id, fn);
    timers.push(id);
    return id;
  };
  dom.window.clearTimeout = (id) => {
    nextTimerIds.delete(id);
  };
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => { copiedText = String(text); },
    },
  });

  const ctx = dom.getInternalVMContext();
  const run = code => new vm.Script(code).runInContext(ctx);
  run(`
    var currentLang = 'zh_CN';
    var canvasSearchSelectedItemsMap = new Map();
    var isCanvasSearchSelectionMode = true;
    var canvasSearchTabulatorInstance = null;
    var searchUiState = {
      bookmarkTypeFilter: 'domain',
      resultAll: [
        { id: 'd1', type: 'domain-group', domain: 'a.test' },
        { id: 'c1', type: 'bookmark', domainChild: true, url: 'https://a.test/1' },
        { id: 'c2', type: 'bookmark', isChild: true, url: 'https://a.test/2' },
        { id: 'd2', type: 'domain-group', domain: 'b.test' },
      ],
    };
    ${searchSource.slice(searchSource.indexOf('const CANVAS_SEARCH_MD_COLOR_STYLES = '), searchSource.indexOf('};', searchSource.indexOf('const CANVAS_SEARCH_MD_COLOR_STYLES = ')) + 2)};
    function normalizeNoteColorForSearch(c, def = 'yellow') { return String(c || def).toLowerCase(); }
    function escapeHtml(s) { return String(s || ''); }
    function isSearchPanelTableView() { return false; }
    function isCanvasSearchTabulatorReady() { return false; }
    function syncCanvasSearchItemSelectionVisuals() {}
    function updateCanvasSearchTempButtonState() {}
    function syncCanvasSearchSelectionBar() {}
    function getSearchResultsPanel() { return null; }
    function showCanvasToastSafe() {}
    function getCanvasSearchNoteHighlightInfo() { return null; }
    async function copySearchExportText(text) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    ${extractTopLevelBlock(searchSource, 'function resolveSearchExportMdColorStyle(')}
    ${extractTopLevelBlock(searchSource, 'function getSearchSelectionRowId(')}
    ${extractTopLevelBlock(searchSource, 'function selectAllCanvasSearchResults(')}
    ${extractTopLevelBlock(searchSource, 'function formatSearchItemMarkdownTitleWithNoteColor(')}
  `);

  // 1. resolveSearchExportMdColorStyle skips getComputedStyle when resolveCssColor=false & caches per theme
  run(`resolveSearchExportMdColorStyle('red', { resolveCssColor: false });`);
  assert.equal(computedStyleCalls, 0);
  run(`
    for (let i = 0; i < 50; i++) resolveSearchExportMdColorStyle('red');
  `);
  assert.equal(computedStyleCalls, 1, 'Repeated calls for same theme & color should hit cache');
  run(`document.documentElement.setAttribute('data-theme', 'light'); resolveSearchExportMdColorStyle('red');`);
  assert.equal(computedStyleCalls, 2, 'Theme switch should invalidate cache cleanly');

  // 2. selectAllCanvasSearchResults excludes domainChild & isChild
  const selectedIds = JSON.parse(run(`selectAllCanvasSearchResults(); JSON.stringify(Array.from(canvasSearchSelectedItemsMap.keys()));`));
  assert.deepEqual(selectedIds, ['d1', 'd2']);

  // 3. formatSearchItemMarkdownTitleWithNoteColor wraps spaces / unbalanced parens safely
  const linkWithSpace = run(`formatSearchItemMarkdownTitleWithNoteColor({}, 'My Title', 'https://example.com/a b(c', false, false, false)`);
  assert.equal(linkWithSpace, '[My Title](<https://example.com/a%20b(c>)');
  const linkBalanced = run(`formatSearchItemMarkdownTitleWithNoteColor({}, 'Wiki', 'https://en.wikipedia.org/wiki/Foo_(bar)', false, false, false)`);
  assert.equal(linkBalanced, '[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))');

  // 4. Double-clicking copy-url preserves dataset.origLabel even if clicked again before 1500ms timeout expires
  assert.ok(searchSource.includes('copyBtn.dataset.origLabel'), 'search.js should persist origLabel on copyBtn.dataset');
  assert.ok(searchSource.includes('copyBtn.__copyToastTimer'), 'search.js should clear previous copy timer on rapid repeat clicks');
  dom.window.document.body.addEventListener('click', (e) => {
    run(`((e) => {
      const copyBtn = e.target.closest('.canvas-table-copy-url-btn');
      if (copyBtn) {
        const urlToCopy = copyBtn.getAttribute('data-url') || '';
        if (urlToCopy) {
          const origTextEl = copyBtn.querySelector('span');
          if (origTextEl && !copyBtn.dataset.origLabel) copyBtn.dataset.origLabel = origTextEl.textContent || '';
          if (copyBtn.__copyToastTimer) { clearTimeout(copyBtn.__copyToastTimer); copyBtn.__copyToastTimer = null; }
          Promise.resolve(copySearchExportText(urlToCopy)).then((ok) => {
            if (origTextEl) {
              origTextEl.textContent = ok ? '已复制！' : '复制失败';
              copyBtn.__copyToastTimer = setTimeout(() => { origTextEl.textContent = copyBtn.dataset.origLabel || ''; }, 1500);
            }
          });
        }
      }
    })(globalThis.__lastClickEvent)`);
  });
  const btn = dom.window.document.querySelector('.canvas-table-copy-url-btn');
  for (let i = 0; i < 2; i++) {
    const evt = new dom.window.MouseEvent('click', { bubbles: true });
    ctx.__lastClickEvent = evt;
    btn.dispatchEvent(evt);
    await Promise.resolve();
    await Promise.resolve();
  }
  assert.equal(copiedText, 'https://example.com/copy');
  assert.equal(btn.dataset.origLabel, '复制网址');
  // Fire remaining active timer
  for (const fn of Array.from(nextTimerIds.values())) fn();
  assert.equal(btn.querySelector('span').textContent, '复制网址', 'Original label must be restored after rapid double-click');

  dom.window.close();
});

test('downloadSearchExportTextFile handles early onChanged completion race without blocking 30s & create-blank-card skips tempItems', async () => {
  const searchPath = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js');
  const searchSource = fs.readFileSync(searchPath, 'utf8');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://canvas-extension.test/history.html',
    runScripts: 'outside-only',
  });
  const revokedUrls = [];
  const listeners = new Set();
  const timers = [];
  dom.window.URL.createObjectURL = () => 'blob:mock-1';
  dom.window.URL.revokeObjectURL = (u) => { revokedUrls.push(u); };
  dom.window.setTimeout = (fn, ms) => {
    const entry = { fn, ms, cleared: false };
    timers.push(entry);
    return entry;
  };
  dom.window.clearTimeout = (t) => { if (t) t.cleared = true; };

  const ctx = dom.getInternalVMContext();
  const run = code => new vm.Script(code).runInContext(ctx);
  run(`
    var chrome = {
      runtime: {},
      downloads: {
        onChanged: {
          addListener(fn) { __listeners.add(fn); },
          removeListener(fn) { __listeners.delete(fn); },
        },
        download(_opts, cb) {
          // Simulate fast download completing BEFORE download callback runs with downloadId=42
          for (const fn of __listeners) {
            fn({ id: 42, state: { current: 'complete' } });
          }
          cb(42);
        },
        search(_q, cb) { cb([]); },
      },
    };
    function getCanvasExportDownloadFolder() { return ''; }
    ${extractTopLevelBlock(searchSource, 'function downloadCanvasExportBlob(')}
    ${extractTopLevelBlock(searchSource, 'function downloadSearchExportTextFile(')}
  `);
  ctx.__listeners = listeners;

  const ok = await run(`downloadSearchExportTextFile('a,b', 'test.csv', 'text/csv')`);
  assert.equal(ok, true, 'Early onChanged complete before callback should resolve immediately as true');
  assert.equal(listeners.size, 0, 'onChanged listener should be removed once early state resolved');
  const revokeTimer = timers.find(t => t.ms === 500 && !t.cleared);
  assert.ok(revokeTimer, 'Expected fast 500ms revoke timer after early completion');
  revokeTimer.fn();
  assert.deepEqual(revokedUrls, ['blob:mock-1']);

  // Also verify create-blank-card no longer enables needTempItems in handleSearchExportAction
  const needTempSlice = searchSource.slice(
    searchSource.indexOf('const needTempItems = actionType'),
    searchSource.indexOf('const context = await collectBookmarkExportTargetContext', searchSource.indexOf('const needTempItems = actionType'))
  );
  assert.equal(needTempSlice.includes('create-blank-card'), false, 'create-blank-card should pass needTempItems: false');
  dom.window.close();
});

test('collectBookmarkExportTargetContext(needTempItems=false) dedups selected parent domain-group + domainChild & selectAll reuses candidate pool', async () => {
  const searchPath = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js');
  const searchSource = fs.readFileSync(searchPath, 'utf8');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://canvas-extension.test/history.html',
    runScripts: 'outside-only',
  });
  const ctx = dom.getInternalVMContext();
  const run = code => new vm.Script(code).runInContext(ctx);
  run(`
    var currentLang = 'zh_CN';
    var isCanvasSearchSelectionMode = true;
    var canvasSearchExportScope = 'all';
    var canvasSearchExportCustomCount = 15;
    var canvasSearchTabulatorInstance = null;
    var buildPayloadCallCount = 0;
    var searchUiState = {
      query: '',
      bookmarkTypeFilter: 'domain',
      domainGrouping: 'root',
      resultAll: [
        { id: 'd1', type: 'domain-group', domain: 'example.com', count: 2 },
        { id: 'c1', type: 'bookmark-item', domainChild: true, domain: 'example.com', url: 'https://sub.example.com/a', title: 'Sub A' },
        { id: 'd2', type: 'domain-group', domain: 'other.org', count: 1 },
      ],
    };
    var canvasSearchSelectedItemsMap = new Map([
      ['c1', searchUiState.resultAll[1]],
      ['d1', searchUiState.resultAll[0]],
    ]);
    function isSearchPanelTableView() { return false; }
    function isCanvasSearchTabulatorReady() { return false; }
    function isCanvasSearchSelectionModeActive() { return isCanvasSearchSelectionMode; }
    function getSearchExportSnapshot() { return { pinned: null, permanentCopies: [], scope: null }; }
    function getSearchExportScopeCount() { return null; }
    function getCanvasSearchSelectedItemsCount() { return canvasSearchSelectedItemsMap.size; }
    function syncCanvasSearchItemSelectionVisuals() {}
    function updateCanvasSearchTempButtonState() {}
    function syncCanvasSearchSelectionBar() {}
    function getSearchResultsPanel() { return null; }
    function showCanvasToastSafe() {}
    function isSearchResultFolderCandidate() { return false; }
    function isSearchResultBookmarkOrGroupEntry(r) { return !!(r && !r.domainChild && !r.isChild); }
    async function buildDomainGroupFolderPayload() { buildPayloadCallCount++; return null; }
    ${extractTopLevelBlock(searchSource, 'function getSearchSelectionRowId(')}
    ${extractTopLevelBlock(searchSource, 'function getOrderedSelectionRawEntries(')}
    ${extractTopLevelBlock(searchSource, 'function buildSearchExportScopeTitle(')}
    ${extractTopLevelBlock(searchSource, 'function collectScopedGridCandidatePool(')}
    ${extractTopLevelBlock(searchSource, 'async function collectBookmarkExportTargetContext(')}
    ${extractTopLevelBlock(searchSource, 'function selectAllCanvasSearchResults(')}
  `);

  const visualTitles = JSON.parse(await run(`(async () => {
    const ctxOut = await collectBookmarkExportTargetContext(null, { needTempItems: false });
    return JSON.stringify({ titles: ctxOut.visualRows.map(r => r.domain || r.title), buildCalls: buildPayloadCallCount });
  })()`));
  assert.deepEqual(visualTitles.titles, ['example.com']);
  assert.equal(visualTitles.buildCalls, 0, 'needTempItems: false must NOT invoke buildDomainGroupFolderPayload');

  // Verify selectAllCanvasSearchResults picks up scoped candidate pool items ('d1', 'd2') even in domain mode
  const allSelectedIds = JSON.parse(run(`canvasSearchSelectedItemsMap.clear(); selectAllCanvasSearchResults(); JSON.stringify(Array.from(canvasSearchSelectedItemsMap.keys()));`));
  assert.deepEqual(allSelectedIds, ['d1', 'd2']);
  dom.window.close();
});

test('__handleCanvasEditModeLinkClick normalizes www href cleanly and ignores prose links / non-collapsed selection; __focusTiptapTableNode handles mixed HTML+MD tables', () => {
  const openedUrls = [];
  runtime.window.openHyperlinkWithDefaultMode = (url) => { openedUrls.push(String(url)); };
  const clickFn = runtime.window.__handleCanvasEditModeLinkClick;
  assert.equal(typeof clickFn, 'function');

  const doc = runtime.window.document;
  const host = doc.createElement('div');
  host.innerHTML = `
    <p><a id="prose-link" href="https://prose.example">Prose</a></p>
    <div class="canvas-md-table-live-preview">
      <table><tbody><tr><td><a id="tbl-www" href="www.example.com/path">Www</a></td></tr></tbody></table>
    </div>
  `;
  doc.body.appendChild(host);

  // 1. Regular prose link in editable container is NOT hijacked (allows placing caret & editing text)
  const proseEvt = new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(proseEvt, 'target', { value: doc.getElementById('prose-link') });
  assert.equal(clickFn(proseEvt, { type: 'temp' }), false);
  assert.equal(openedUrls.length, 0);

  // 2. Modifier click inside preview table is ignored
  const modEvt = new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  Object.defineProperty(modEvt, 'target', { value: doc.getElementById('tbl-www') });
  assert.equal(clickFn(modEvt, { type: 'temp' }), false);

  // 3. Normal collapsed click on www.example.com resolves to http://www.example.com/path (NOT chrome-extension://...)
  const wwwEvt = new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(wwwEvt, 'target', { value: doc.getElementById('tbl-www') });
  assert.equal(clickFn(wwwEvt, { type: 'temp' }), true);
  assert.deepEqual(openedUrls, ['http://www.example.com/path']);
  assert.equal(wwwEvt.defaultPrevented, true);

  // 4. Non-collapsed text selection ignores click
  runtime.window.getSelection = () => ({ isCollapsed: false });
  const dragEvt = new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(dragEvt, 'target', { value: doc.getElementById('tbl-www') });
  assert.equal(clickFn(dragEvt, { type: 'temp' }), false);

  // 5. Mixed legacy HTML <table> + canvasMarkdownTable focus target indexing
  const mixedContainer = doc.createElement('div');
  doc.body.appendChild(mixedContainer);
  const mixedInst = engine.create(mixedContainer, {
    initialMarkdown: '<table><tbody><tr><th colspan="2"><p>OldHeader</p></th></tr><tr><td><p>A</p></td><td><p>B</p></td></tr></tbody></table>\n\n| M1 | M2 |\n| --- | --- |\n| x | y |',
  });
  instances.push(mixedInst);
  assert.equal(runtime.window.__focusTiptapTableNode(mixedInst, { tableIndex: 0, tableRowIndex: 1, tableColIndex: 1 }), true);
  assert.equal(mixedInst.rawEditor.state.selection.$from.node(1).type.name, 'table', 'tableIndex 0 should focus legacy HTML table, not skip to canvasMarkdownTable');

  assert.equal(runtime.window.__focusTiptapTableNode(mixedInst, { tableIndex: 1, tableRowIndex: 1, tableColIndex: 1 }), true);
  assert.equal(mixedInst.rawEditor.state.selection.$from.parent.type.name, 'canvasMarkdownTable', 'tableIndex 1 should focus second table (canvasMarkdownTable)');
});
