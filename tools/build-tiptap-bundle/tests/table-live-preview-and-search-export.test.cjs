const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { beforeEach, afterEach, test } = require('node:test');
const { JSDOM } = require('jsdom');
const { TextSelection } = require('@tiptap/pm/state');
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

function mockFirstRowCellWidths(tableEl, widths) {
  const row = tableEl.querySelectorAll('tr')[0];
  const cells = Array.from(row ? row.children : []);
  widths.forEach((width, index) => {
    if (!cells[index]) return;
    Object.defineProperty(cells[index], 'offsetWidth', {
      configurable: true,
      value: width,
    });
  });
}

async function flushResponsiveTableSizing() {
  await new Promise(resolve => runtime.window.setTimeout(resolve, 40));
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
    'resolveSearchExportMdColorStyle',
    'getSearchExportTableScopeKey',
    'getSearchExportTableExcludedColsSet',
    'saveSearchExportTableExcludedColsSet',
    'escapeCsvCellText',
    'extractSearchItemTagsSummary',
    'extractSearchItemNotesSummary',
    'extractSearchItemNoteColorsSummary',
    'formatTableRowCellPlainText',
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

test('search-generated blank card toolbar copy button copies native Markdown table source', async () => {
  const generated = '## Search Results\n\n| Title | URL |\n| --- | --- |\n| Example | https://example.com |';
  const { element } = runtime.window.createBlankFixture(generated);
  const calls = installClipboardStub(runtime.window);
  const copyBtn = element.querySelector('[data-action="md-copy-content"]');
  assert.ok(copyBtn, 'Expected copy-content toolbar button');

  dispatchMouse(copyBtn, 'click');
  await Promise.resolve();
  assert.equal(calls.text.length, 1);
  assert.equal(calls.text[0].trim(), generated);
});
