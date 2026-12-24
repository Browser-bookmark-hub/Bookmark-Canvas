const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const historyRoot = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const searchSource = fs.readFileSync(path.join(historyRoot, 'search/search.js'), 'utf8');
const directorySource = fs.readFileSync(path.join(historyRoot, 'canvas_sidebar_directory.js'), 'utf8');
const storageSource = fs.readFileSync(path.join(historyRoot, 'storageBCS/storageBCS_core.js'), 'utf8');
const canvasSource = fs.readFileSync(path.join(historyRoot, 'bookmark_canvas_module.js'), 'utf8');
const pinKey = 'bcs:sidebar:directory_pinned_keys';

function extract(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}

function createHarness() {
  const dom = new JSDOM('<!doctype html>', { url: 'https://canvas.test/' });
  const { window } = dom;
  const state = { tempSections: [], mdNodes: [], edges: [], permanentLayout: {} };
  window.CanvasModule = { CanvasState: state };
  const context = vm.createContext({
    window, document: window.document, localStorage: window.localStorage,
    console, structuredClone, Set, Map, URL,
    currentLang: 'zh_CN', CanvasState: state, NOTE_COLOR_DEFAULT: 'yellow',
    searchUiState: { activeMode: 'bookmark', query: '示例', areaSearchScope: null },
    copies: [], excluded: new Set(), jsonFields: new Set(['locations']), jsonMode: 'rich',
    getPermanentCopyShellsForSearch: () => context.copies,
    getPermanentCopySearchDisplayIndex: (copy, index) => copy.displayIndex || index + 2,
    getActiveFullscreenSearchScopeForFiltering: () => null,
    getSearchExportTableExcludedColsSet: () => context.excluded,
    getSearchExportMdHtmlColorEnabled: () => false,
    getSearchExportGridMdFieldsSet: () => new Set(['locations']),
    getSearchExportJsonMode: () => context.jsonMode,
    getSearchExportJsonFieldsSet: () => context.jsonFields,
    extractSearchItemTagsSummary: () => '', extractSearchItemNotesSummary: () => '',
    formatSearchItemMarkdownTitleWithNoteColor: (entry, title) => title,
    formatCanvasTrackingTime: () => '—',
    buildSearchBookmarkPayload: item => ({ title: item.title, url: item.url, type: 'bookmark' }),
    TEMP_SECTION_BUILD_YIELD_EVERY: 50, yieldToMainThread: async () => {},
    isCanvasSearchSelectionModeActive: () => false,
    hideSearchExportConfigPopover: () => {}, hideTempSectionBubble: () => {},
    hideSearchResultsPanel: () => {}, showCanvasToastSafe: () => {},
    getCanvasViewportCenterForTemp: () => ({ x: 0, y: 0 }),
    locateNewlyCreatedMdNode: async () => {},
  });
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'canvas_export_info.js'), 'utf8'), context);
  vm.runInContext(directorySource, context);
  const names = [
    'formatPermanentCopyAlphaLabel', 'formatSearchLocationText',
    'getSearchExportSnapshot', 'getSearchExportScopeLabel',
    'getCanvasBookmarkBrowseScopeForFiltering',
    'extractSearchItemLocationDetails', 'extractSearchItemLocationsSummary',
    'extractSearchItemPathSummary', 'hasCanvasSearchTrackingData', 'formatCanvasSearchTrackingMetric', 'extractSearchItemMetadataSnapshot',
    'getActiveTableExportDataColumns', 'formatCanvasSearchVisitCount', 'formatTableRowCellPlainText',
    'formatTableRowCellCsvText', 'escapeMarkdownTableCellText',
    'escapeMarkdownLinkTitleText', 'escapeCsvCellText', 'buildSearchMarkdownHeaderLines', 'buildSearchMarkdownGuideLines',
    'isSearchResultFolderCandidate', 'buildSearchTableMarkdown', 'buildSearchTableCsv',
    'buildSearchGridMarkdownList', 'attachSearchMetaToJsonPayloadItem',
    'getSearchSelectionRowId', '__hashSearchSelectionKeys', 'buildSearchViewScopeFromContext',
    'buildSearchExportFilters', 'buildSearchExportJsonProtocol', 'verifySearchStatistics', 'readCanvasSearchProtocol', 'handleSearchExportAction',
  ];
  vm.runInContext(`let isSearchExportActionInProgress = false;\n${names.map(name => extract(searchSource, name)).join('\n')}`, context);
  context.canvasSearchTabulatorInstance = {
    getColumns: () => ['title', 'locations'].map(field => ({
      getField: () => field, getDefinition: () => ({ title: field === 'title' ? '标题' : '位置' }),
    })),
  };
  state.tempSections.push(
    { id: 'first', title: '栏目一', label: '1', x: 0, y: 0, width: 100, height: 100, items: [] },
    { id: 'second', title: '栏目二', label: '2', x: 200, y: 0, width: 100, height: 100, items: [] }
  );
  const row = {
    id: 'bookmark', type: 'bookmark-item', title: '示例书签', url: 'https://example.com',
    locations: [
      { source: 'temporary', sectionId: 'first', label: '1', title: '栏目一' },
      { source: 'temporary', sectionId: 'second', label: '2', title: '栏目二' },
    ],
  };
  return {
    context, state, row, window,
    pin: keys => window.localStorage.setItem(pinKey, JSON.stringify(keys)),
    close: () => window.close(),
    protocolContext: (entry = row) => ({
      isZh: true, query: '示例', title: '搜索结果', tempItems: [entry],
      visualRows: [entry], metaSourceMap: new WeakMap(),
    }),
  };
}

test('grid, table Markdown and CSV preserve each location pin and refresh without rendering the panel', () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    const input = structuredClone(row);
    harness.pin(['temp-first']);
    const outputs = [context.buildSearchGridMarkdownList([row], true),
      context.buildSearchTableMarkdown([row], true), context.buildSearchTableCsv([row], true)];
    outputs.forEach(output => {
      assert.match(output, /📌 1 栏目一, 2 栏目二/);
      assert.doesNotMatch(output, /📌 2 栏目二/);
    });
    harness.pin(['temp-second']);
    assert.match(context.buildSearchTableCsv([row], true), /1 栏目一, 📌 2 栏目二/);
    assert.deepEqual(row, input);
    assert.deepEqual(JSON.parse(harness.window.localStorage.getItem(pinKey)), ['temp-second']);
    context.excluded.add('locations');
    assert.doesNotMatch(context.buildSearchTableMarkdown([row], true), /📌|栏目一/);
    assert.doesNotMatch(context.buildSearchTableCsv([row], true), /📌|栏目一/);
    assert.doesNotMatch(context.buildSearchGridMarkdownList([row], true, { fieldsSet: new Set() }), /📌|栏目一/);
  } finally { harness.close(); }
});

test('permanent main and copies keep independent pin states and grid/table share their locations', () => {
  const harness = createHarness();
  try {
    const { context } = harness;
    context.copies = [{ copyId: 'copy-with-hyphens', displayIndex: 2 }];
    harness.window.localStorage.setItem('bcs:perm:copies', JSON.stringify([{ id: 'copy-with-hyphens', displayIndex: 2 }]));
    harness.pin(['permanent-copy-copy-with-hyphens']);
    const entry = { id: 'permanent-bookmark', source: 'permanent', title: '永久书签', url: 'https://example.com' };
    const snapshot = context.getSearchExportSnapshot();
    const details = Array.from(context.extractSearchItemLocationDetails(entry, snapshot), location => ({ ...location }));
    assert.deepEqual(details.map(location => [location.copyId, location.directoryPinned]), [[null, false], ['copy-with-hyphens', true]]);
    assert.match(context.buildSearchGridMarkdownList([entry], true), /#A 永久栏目, 📌 #B 永久栏目/);
    const tableRow = { ...entry, rawItem: entry, locations: details.map(location => ({
      source: location.source, copyId: location.copyId,
      label: location.copyId ? '#B' : '#A', title: '永久栏目',
    })) };
    assert.deepEqual(Array.from(context.extractSearchItemLocationsSummary(tableRow, { includePin: true, exportSnapshot: snapshot })),
      Array.from(context.extractSearchItemLocationsSummary(entry, { includePin: true, exportSnapshot: snapshot })));
    assert.equal(context.extractSearchItemLocationDetails(tableRow, snapshot).length, 2);
    harness.pin(['permanent-main']);
    assert.match(context.buildSearchTableCsv([tableRow], true), /📌 #A 永久栏目, #B 永久栏目/);
  } finally { harness.close(); }
});

test('one export reads pin state once for many rows and uses a detached scope snapshot', () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    harness.pin(['temp-first']);
    const directory = harness.window.CanvasSidebarDirectory;
    const original = directory.getPinnedEntitySnapshot;
    let reads = 0;
    directory.getPinnedEntitySnapshot = () => { reads += 1; return original(); };
    context.searchUiState.areaSearchScope = {
      kind: 'rect', id: 'anchor-1', source: 'anchor', label: '研究区域',
      memberIds: ['first'], rectSnapshot: { x: 0, y: 0, width: 300, height: 200 },
    };
    const snapshot = context.getSearchExportSnapshot();
    context.searchUiState.areaSearchScope.memberIds.push('second');
    context.searchUiState.areaSearchScope.rectSnapshot.x = 500;
    harness.pin(['temp-second']);
    const markdown = context.buildSearchTableMarkdown(Array(100).fill(row), true, { exportSnapshot: snapshot });
    assert.equal(reads, 1);
    assert.match(markdown, /搜索范围: 研究区域/);
    assert.match(markdown, /📌 1 栏目一, 2 栏目二/);
    assert.deepEqual(Array.from(snapshot.scope.memberIds), ['first']);
    assert.equal(snapshot.scope.rectSnapshot.x, 0);
    context.buildSearchTableCsv(Array(100).fill(row), true);
    assert.equal(reads, 2);
  } finally { harness.close(); }
});

test('nested directory pins and pinned buckets mark hosts, while pinning a card group does not mark its children', () => {
  const harness = createHarness();
  try {
    const { context, row, state } = harness;
    state.mdNodes.push({ id: 'outer-group', subtype: 'card-group', label: 'Group', x: -10, y: -10, width: 150, height: 150 });
    const target = harness.window.CanvasSidebarDirectory.findDirectoryNodeByTarget('temp-section', 'first');
    assert.match(target.key, /group-/);
    harness.pin([target.key]);
    assert.match(context.buildSearchGridMarkdownList([row], true), /📌 1 栏目一, 2 栏目二/);
    harness.pin(['card-group-item-outer-group']);
    assert.doesNotMatch(context.buildSearchTableCsv([row], true), /📌/);
    state.tempSections.forEach(section => { section.label = 'A-1'; section.tempKind = 'regular'; });
    harness.pin(['temp-split-bucket-A']);
    const details = context.extractSearchItemLocationDetails(row);
    assert.equal(details[0].directoryPinned, true);
    assert.equal(details[1].directoryPinned, true);
  } finally { harness.close(); }
});

test('domain exports retain independently pinned locations alongside their aggregate counts', () => {
  const harness = createHarness();
  try {
    harness.pin(['temp-second']);
    const domain = { ...harness.row, type: 'domain-group', domain: 'example.com', count: 4, groupLevel: 'root' };
    const markdown = harness.context.buildSearchGridMarkdownList([domain], true);
    assert.match(markdown, /书签数: 4 个/);
    assert.match(markdown, /位置: 1 栏目一, 📌 2 栏目二/);
  } finally { harness.close(); }
});

test('scoped Markdown and CSV include scope while global output keeps its existing shape', () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    context.searchUiState.areaSearchScope = { kind: 'folder-cluster', id: 'folder-pinned', source: 'directory' };
    assert.match(context.buildSearchGridMarkdownList([row], true), /搜索范围: 置顶/);
    assert.match(context.buildSearchTableCsv([row], false), /Search Scope,Original ID\r\n.*Pinned,$/);
    context.searchUiState.areaSearchScope.label = '范围,"甲"\n乙';
    const csv = context.buildSearchTableCsv([row], true);
    assert.match(csv, /搜索范围,原始ID\r\n/);
    assert.match(csv, /"范围,""甲"" 乙",$/);
    assert.equal(csv.split('\r\n').length, 2);
    context.searchUiState.areaSearchScope = null;
    context.getActiveFullscreenSearchScopeForFiltering = () => ({ kind: 'temp', id: 'first', label: '栏目一' });
    assert.match(context.buildSearchTableMarkdown([row], false), /Search Scope: 栏目一/);
    context.getActiveFullscreenSearchScopeForFiltering = () => null;
    assert.doesNotMatch(context.buildSearchTableCsv([row], true), /搜索范围/);
    assert.doesNotMatch(context.buildSearchGridMarkdownList([row], true), /搜索范围/);
  } finally { harness.close(); }
});

test('Markdown guides and CSV headings follow the fields selected for each view', () => {
  const h = createHarness();
  try {
    const { context, row } = h;
    const snapshot = { ...context.getSearchExportSnapshot(), wakeCountRange: { start: 1, end: 2 }, wakeCountLabel: '唤醒次数 · 近7天', activeTimeRange: { start: 3, end: 4 }, activeTimeLabel: '综合时长 · 近30天' };
    context.formatCanvasTrackingTime = value => `${value}ms`;
    context.canvasSearchTabulatorInstance.getColumns = () => ['title', 'wakeCount', 'activeTime'].map(field => ({ getField: () => field, getDefinition: () => ({ title: field }) }));
    const mdExcluded = new Set(['activeTime']);
    const csvExcluded = new Set(['activeTime']);
    context.getSearchExportTableExcludedColsSet = (_scope, format) => format === 'csv' ? csvExcluded : mdExcluded;
    const folder = { type: 'folder', title: 'Folder', children: [] };
    const grid = context.buildSearchGridMarkdownList([folder], true, { fieldsSet: new Set(['wakeCount']), exportSnapshot: snapshot });
    assert.match(grid, /来源：Bookmark Canvas/);
    assert.match(grid, /唤醒次数：首次活跃/);
    assert.doesNotMatch(grid, /综合时长：加权估算/);
    assert.match(grid, /文件夹和域名只包含当前结果项/);
    const noStats = context.buildSearchGridMarkdownList([row], true, { fieldsSet: new Set(), exportSnapshot: snapshot });
    assert.doesNotMatch(noStats, /唤醒次数：首次活跃|综合时长：加权估算|统计为本地快照/);
    const table = context.buildSearchTableMarkdown([row], true, { exportSnapshot: snapshot });
    assert.match(table, /唤醒次数：首次活跃/);
    assert.doesNotMatch(table, /综合时长：加权估算/);
    assert.doesNotMatch(table, /文件夹和域名只包含当前结果项/);
    const csv = context.buildSearchTableCsv([row], true, { exportSnapshot: snapshot });
    assert.match(csv.split('\r\n')[0], /唤醒次数 · 近7天/);
    assert.doesNotMatch(csv, /综合时长 · 近30天/);
    assert.doesNotMatch(csv, /来源：Bookmark Canvas/);
  } finally { h.close(); }
});

test('rich JSON adds structured locations and local scope, native JSON and field exclusions remain compatible', async () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    harness.pin(['temp-first']);
    context.searchUiState.areaSearchScope = { kind: 'folder-cluster', id: 'folder-pinned', source: 'directory', label: '置顶' };
    const rich = await context.buildSearchExportJsonProtocol(harness.protocolContext());
    assert.equal(rich.descriptionMd, '');
    assert.ok(Object.keys(rich).indexOf('sectionMeta') < Object.keys(rich).indexOf('items'), 'sectionMeta precedes items in rich search JSON');
    assert.ok(Object.keys(rich).indexOf('searchMeta') < Object.keys(rich).indexOf('items'), 'searchMeta precedes items in rich search JSON');
    assert.ok(rich.sectionMeta.capturedAt);
    assert.equal(typeof rich.sectionMeta.exportInfo, 'string');
    assert.doesNotMatch(rich.sectionMeta.exportInfo, /[\r\n]/);
    assert.equal(rich.sectionMeta.ranges, undefined);
    assert.match(rich.sectionMeta.exportInfo, /来源：Bookmark Canvas（书签画布） · https:\/\/github\.com\/Browser-bookmark-hub\/Bookmark-Canvas/);
    assert.match(rich.sectionMeta.exportInfo, /items 是导出的书签树/);
    assert.match(rich.sectionMeta.exportInfo, /searchMeta.*包含所选搜索详情/);
    assert.match(rich.sectionMeta.exportInfo, /locationDetails/);
    assert.doesNotMatch(rich.sectionMeta.exportInfo, /wakeCount|visitCount|activeTimeMs|dateAdded|path/);
    context.jsonFields = new Set(['locations', 'path', 'dateAdded', 'lastVisitTime', 'visitCount', 'wakeCount', 'activeTime']);
    const a = { ...row, id: 'tempId_A' }, b = { ...row, id: 'tempId_B' };
    const singleMapped = await context.buildSearchExportJsonProtocol({ ...harness.protocolContext(),
      tempItems: [a], metaSourceMap: new WeakMap([[a, row]]) });
    assert.equal(singleMapped.items[0].searchMeta.metricRecordIndex, undefined);
    assert.doesNotMatch(singleMapped.sectionMeta.exportInfo, /metricRecordIndex/);
    const expanded = await context.buildSearchExportJsonProtocol({ ...harness.protocolContext(),
      tempItems: [a, b], metaSourceMap: new WeakMap([[a, row], [b, row]]) });
    assert.deepEqual(Array.from(expanded.items, item => item.searchMeta.metricRecordIndex), [0, 0]);
    assert.match(expanded.sectionMeta.exportInfo, /metricRecordIndex/);
    const allFields = await context.buildSearchExportJsonProtocol(harness.protocolContext());
    assert.ok(allFields.sectionMeta);
    for (const field of ['locationDetails', 'directoryPinned', 'path', 'dateAdded', 'lastVisitTime', 'visitCount', 'wakeCount', 'activeTimeMs', 'visitCountRange', 'wakeCountRange', 'activeTimeRange']) {
      assert.ok(allFields.sectionMeta.exportInfo.includes(field), `Chinese guide explains ${field}`);
    }
    assert.match(allFields.sectionMeta.exportInfo, /start 包含、end 不包含/);
    assert.deepEqual(Object.keys(allFields.sectionMeta.ranges).sort(), ['activeTimeRange', 'visitCountRange', 'wakeCountRange']);
    assert.ok(Object.values(allFields.sectionMeta.ranges).every(value => value === null));
    for (const line of harness.window.CanvasExportInfo.metricGuide(true, new Set(['visitCount', 'wakeCount', 'activeTime']))) assert.ok(allFields.sectionMeta.exportInfo.includes(line));
    assert.match(allFields.sectionMeta.exportInfo, /缺省不代表数值为零/);
    assert.match(allFields.sectionMeta.exportInfo, /导入不会恢复原统计账本/);
    const richEnglish = await context.buildSearchExportJsonProtocol({ ...harness.protocolContext(), isZh: false });
    assert.doesNotMatch(richEnglish.sectionMeta.exportInfo, /[\r\n]/);
    assert.match(richEnglish.sectionMeta.exportInfo, /Source: Bookmark Canvas · https:\/\/github\.com\/Browser-bookmark-hub\/Bookmark-Canvas/);
    assert.match(richEnglish.sectionMeta.exportInfo, /items is the exported bookmark tree/);
    assert.match(richEnglish.sectionMeta.exportInfo, /start is inclusive and end is exclusive/);
    assert.match(richEnglish.sectionMeta.exportInfo, /locationDetails/);
    assert.deepEqual(Array.from(rich.items[0].searchMeta.locations), ['1 栏目一', '2 栏目二']);
    assert.deepEqual(Array.from(rich.items[0].searchMeta.locationDetails, location => location.directoryPinned), [true, false]);
    assert.equal(rich.items[0].searchMeta.locationDetails[0].sectionId, 'first');
    assert.equal(rich.searchMeta.scope.source, 'directory');
    assert.equal(rich.searchMeta.query, '示例');
    assert.equal(rich.items[0].pinned, undefined);
    context.jsonFields.clear();
    const child = { title: 'Child', type: 'bookmark', url: 'https://child.example', searchMeta: { wakeCount: 7, ranges: { old: true } }, note: 'personal' };
    const folder = { type: 'folder', title: 'Folder', children: [child] };
    const excluded = await context.buildSearchExportJsonProtocol(harness.protocolContext(folder));
    assert.equal(excluded.items[0].children[0].searchMeta, undefined);
    assert.equal(excluded.items[0].children[0].note, 'personal');
    assert.equal(child.searchMeta.wakeCount, 7, 'export does not modify source metadata');
    assert.match(excluded.sectionMeta.exportInfo, /未选择附带的搜索详情字段/);
    assert.doesNotMatch(excluded.sectionMeta.exportInfo, /locationDetails|wakeCount|visitCount|activeTimeMs|dateAdded/);
    assert.equal(excluded.items[0].searchMeta, undefined);
    assert.equal(excluded.searchMeta.scope.id, 'folder-pinned');
    context.jsonMode = 'native';
    const native = await context.buildSearchExportJsonProtocol(harness.protocolContext());
    assert.equal(native.descriptionMd, '');
    assert.equal(native.sectionMeta, undefined);
    assert.equal(native.searchMeta, undefined);
    assert.equal(native.items[0].searchMeta, undefined);
    assert.deepEqual(JSON.parse(harness.window.localStorage.getItem(pinKey)), ['temp-first']);
    assert.equal(row.pinned, undefined);
  } finally { harness.close(); }
});

test('protocol bridge preserves rich item metadata and scope survives the bridge normalization', async () => {
  const harness = createHarness();
  try {
    const { context } = harness;
    const sourcesStart = canvasSource.indexOf('const SPECIAL_TEMP_SOURCE_SET =');
    vm.runInContext([
      canvasSource.slice(sourcesStart, canvasSource.indexOf('\n', sourcesStart)),
      extract(canvasSource, '__cloneCanvasProtocolJson'),
      extract(canvasSource, '__normalizePositiveInt'),
    ].join('\n'), context);
    vm.runInContext(storageSource, context);
    assert.equal(typeof harness.window.CanvasProtocolBridge.buildTempSectionJsonProtocol, 'function');
    harness.pin(['temp-second']);
    context.searchUiState.areaSearchScope = { kind: 'temp', id: 'second', source: 'directory', label: '栏目二' };
    const result = await context.buildSearchExportJsonProtocol(harness.protocolContext());
    assert.equal(result.descriptionMd, '');
    assert.match(result.sectionMeta.exportInfo, /来源：Bookmark Canvas（书签画布）/);
    assert.equal(result.format, 'bookmark-canvas-section');
    assert.equal(result.items[0].searchMeta.locationDetails[1].directoryPinned, true);
    assert.equal(result.searchMeta.scope.id, 'second');
    assert.equal(result.sectionMeta.scope.id, 'second');
    context.__normalizeCanvasRichHtml = value => value;
    context.__coerceDescriptionSourceToHtml = value => value;
    const restored = context.__buildRuntimeTempSectionFromProtocol(result, {
      sectionId: 'imported', color: '#123456', colorLocked: true,
    });
    assert.match(restored.sectionMeta.exportInfo, /来源：Bookmark Canvas（书签画布）/);
    assert.equal(restored.items[0].searchMeta.locationDetails[1].directoryPinned, true);
    assert.equal(restored.pinned, false);
    Object.assign(restored.sectionMeta, { isSnapshot: true, lineageScope: 'cleared', descFontSize: 26 });
    const cleaned = harness.window.CanvasProtocolBridge.buildTempSectionJsonProtocol(restored);
    for (const name of ['isSnapshot', 'lineageScope', 'descFontSize']) {
      assert.equal(cleaned[name], undefined);
      assert.equal(cleaned.sectionMeta[name], undefined);
    }
    assert.deepEqual(JSON.parse(harness.window.localStorage.getItem(pinKey)), ['temp-second']);

    const infoSnapshot = harness.window.CanvasProtocolBridge.buildTempSectionJsonProtocol({
      title: 'Information snapshot', tempKind: 'regular', source: 'information-overview',
      descriptionMd: '统计快照与阅读说明',
      items: [{ type: 'folder', title: 'Folder', note: 'Existing note\n统计快照', children: [
        { type: 'bookmark', title: 'One', url: 'https://one.example/', searchMeta: { visitCount: 4, activeTimeMs: 1200 }, note: '统计快照' },
        { type: 'folder', title: 'Empty', children: [] }
      ] }]
    });
    const importedInfo = context.__buildRuntimeTempSectionFromProtocol(infoSnapshot, { sectionId: 'info-imported', color: '#123456', colorLocked: true });
    assert.equal(importedInfo.items[0].children.length, 2);
    assert.equal(importedInfo.items[0].children[1].title, 'Empty');
    assert.equal(importedInfo.items[0].children[0].searchMeta.activeTimeMs, 1200);
    assert.match(importedInfo.items[0].note, /Existing note/);
    assert.match(importedInfo.descriptionMd, /阅读说明/);
  } finally { harness.close(); }
});

test('creating special sections passes bookmark content without inheriting directory pins', async () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    harness.pin(['temp-first']);
    const tempItems = [{ title: row.title, url: row.url }];
    context.collectBookmarkExportTargetContext = async () => ({ visualRows: [row], tempItems, title: '搜索结果' });
    let createdItems;
    context.createTempSectionFromSearchResults = async items => { createdItems = items; };
    await context.handleSearchExportAction('create-special');
    assert.equal(createdItems, tempItems);
    assert.deepEqual(createdItems, [{ title: row.title, url: row.url }]);
    assert.deepEqual(JSON.parse(harness.window.localStorage.getItem(pinKey)), ['temp-first']);
  } finally { harness.close(); }
});

test('creating blank cards uses the same pin and scope output in both views without pinning new entities', async () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    harness.pin(['temp-first']);
    context.searchUiState.areaSearchScope = { kind: 'temp', id: 'first', source: 'directory', label: '栏目一' };
    const captured = [];
    harness.window.CanvasModule.createMdNode = async (positionX, positionY, markdown, options) => {
      captured.push({ markdown, options });
      return 'created';
    };
    for (const isTableView of [false, true]) {
      context.collectBookmarkExportTargetContext = async () => ({
        visualRows: [row], tempItems: [], isTableView, query: '示例', title: '搜索结果', totalMatchedCount: 1,
      });
      await context.handleSearchExportAction('create-blank-card');
    }
    assert.equal(captured.length, 2);
    captured.forEach(({ markdown, options }) => {
      assert.match(markdown, /搜索范围: 栏目一/);
      assert.match(markdown, /📌 1 栏目一, 2 栏目二/);
      assert.equal(options && options.pinned, undefined);
    });
    assert.deepEqual(JSON.parse(harness.window.localStorage.getItem(pinKey)), ['temp-first']);
  } finally { harness.close(); }
});

test('copy and download actions preserve pin details and scope across both views and all formats', async () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    harness.pin(['temp-second']);
    context.searchUiState.areaSearchScope = { kind: 'rect', id: 'anchor', label: '研究范围', source: 'anchor' };
    const outputs = [];
    context.copySearchExportText = async text => { outputs.push(text); return true; };
    context.downloadSearchExportTextFile = async text => { outputs.push(text); return true; };
    context.formatSearchExportTimestampForFilename = () => 'test';
    for (const isTableView of [false, true]) {
      context.collectBookmarkExportTargetContext = async () => ({
        ...harness.protocolContext(), isTableView, totalMatchedCount: 1,
      });
      for (const action of ['copy-md', 'export-md', 'copy-json', 'export-json', ...(isTableView ? ['copy-csv', 'export-csv'] : [])]) {
        await context.handleSearchExportAction(action);
        const output = outputs.at(-1);
        if (action.endsWith('json')) {
          const payload = JSON.parse(output);
          assert.equal(payload.items[0].searchMeta.locationDetails[1].directoryPinned, true);
          assert.equal(payload.searchMeta.scope.source, 'anchor');
        } else {
          assert.match(output, /1 栏目一, 📌 2 栏目二/);
          assert.match(output, /研究范围/);
        }
      }
    }
    assert.equal(outputs.length, 10);
  } finally { harness.close(); }
});

test('multi-letter permanent copies, pinned table cells, and on-demand rich JSON fields behave consistently', () => {
  const harness = createHarness();
  try {
    const { context, row } = harness;
    context.copies = [{ copyId: 'copy-26', displayIndex: 27 }];
    harness.pin(['permanent-main', 'temp-first']);
    const snapshot = context.getSearchExportSnapshot();
    assert.equal(snapshot.permanentCopies[0].label, '#AA');
    const permEntry = { id: 'perm-bm', source: 'permanent', title: 'Perm', url: 'https://example.com' };
    assert.deepEqual(
      Array.from(context.extractSearchItemLocationDetails(permEntry, snapshot), d => d.text),
      ['#A 永久栏目', '#AA 永久栏目']
    );
    assert.equal(context.formatTableRowCellPlainText({ id: 'first', type: 'temp-section' }, 'pinned', true, { exportSnapshot: snapshot }), '📌');
    assert.equal(context.formatTableRowCellPlainText({ id: 'second', type: 'temp-section' }, 'pinned', true, { exportSnapshot: snapshot }), '-');
    assert.equal(context.formatTableRowCellCsvText({ id: 'first', type: 'temp-section' }, 'pinned', true, { exportSnapshot: snapshot }), '📌');
    assert.equal(context.formatTableRowCellCsvText({ id: 'second', type: 'temp-section' }, 'pinned', true, { exportSnapshot: snapshot }), '');
    assert.equal(context.formatTableRowCellPlainText({ id: 'main', type: 'permanent-section' }, 'pinned', true, { exportSnapshot: snapshot }), '📌');

    let pathCalls = 0;
    context.getBookmarkItemPathsList = () => { pathCalls += 1; return [{ path: '/folder' }]; };
    const payload = {};
    context.attachSearchMetaToJsonPayloadItem(payload, row, true, new Set(['locations']), snapshot);
    assert.equal(pathCalls, 0);
    assert.deepEqual(Array.from(payload.searchMeta.locations), ['1 栏目一', '2 栏目二']);
  } finally { harness.close(); }
});

test('tracking fields share values across table MD/CSV, grid MD and rich JSON; native JSON stays clean', async () => {
  const h=createHarness();
  try {
    vm.runInContext(fs.readFileSync(path.join(historyRoot,'tracking/time_tracking_client.js'),'utf8'),h.context);
    h.window.TimeTrackingClient=h.context.TimeTrackingClient;
    const begin=searchSource.indexOf('function formatCanvasTrackingTime('),end=searchSource.indexOf('\n\n',begin);
    vm.runInContext(searchSource.slice(begin,end),h.context);
    const fields=new Set(['wakeCount','activeTime']);
    h.context.getSearchExportGridMdFieldsSet=()=>fields;
    const row={...h.row,wakeCount:7,activeTimeMs:7200000,activeTime:7200000};
    h.context.canvasSearchTabulatorInstance.getColumns=()=>['title','wakeCount','activeTime'].map(field=>({getField:()=>field,getDefinition:()=>({title:field})}));
    const snapshot={...h.context.getSearchExportSnapshot(),wakeCountRange:{start:1,end:2},activeTimeRange:{start:3,end:4},wakeCountLabel:'唤醒次数 · 近7天',activeTimeLabel:'活跃时长 · 近30天'};
    const md=h.context.buildSearchTableMarkdown([row],true,{exportSnapshot:snapshot});
    const csv=h.context.buildSearchTableCsv([row],true,{exportSnapshot:snapshot});
    const grid=h.context.buildSearchGridMarkdownList([row],true,{exportSnapshot:snapshot});
    assert.match(md,/7/);assert.match(md,/2小时\s*0秒/);assert.match(csv,/7,2小时\s*0秒/);
    assert.match(grid,/唤醒次数 · 近7天: 7/);assert.match(grid,/活跃时长 · 近30天: 2小时\s*0秒/);
    const rich={title:row.title,url:row.url};h.context.attachSearchMetaToJsonPayloadItem(rich,row,true,fields,snapshot);
    assert.equal(rich.searchMeta.wakeCount,7);assert.equal(rich.searchMeta.activeTimeMs,7200000);
    assert.equal(rich.searchMeta.wakeCountRange, undefined); assert.equal(rich.searchMeta.activeTimeRange, undefined);
    h.context.jsonFields = fields;
    const output = await h.context.buildSearchExportJsonProtocol({ ...h.protocolContext(row), exportSnapshot: snapshot });
    assert.deepEqual(JSON.parse(JSON.stringify(output.sectionMeta.ranges)), { wakeCountRange: {start:1,end:2}, activeTimeRange: {start:3,end:4} });
    assert.equal(output.items[0].searchMeta.wakeCountRange, undefined);
    const native={title:row.title,url:row.url};h.context.attachSearchMetaToJsonPayloadItem(native,row,false,fields,snapshot);
    assert.equal(native.searchMeta,undefined);
  } finally { h.close(); }
});

test('missing tracking data stays distinct from recorded zero across search exports', () => {
  const h = createHarness();
  try {
    const fields = new Set(['wakeCount', 'activeTime']);
    const missing = { ...h.row, wakeCount: 0, activeTimeMs: 0, hasTrackingData: false };
    const zero = { ...h.row, wakeCount: 0, activeTimeMs: 0, hasTrackingData: true };
    for (const field of fields) {
      assert.equal(h.context.formatTableRowCellPlainText(missing, field, true), '-');
      assert.equal(h.context.formatTableRowCellCsvText(missing, field, true), '');
    }
    assert.equal(h.context.formatTableRowCellPlainText(zero, 'wakeCount', true), '0');
    assert.equal(h.context.formatTableRowCellPlainText(zero, 'activeTime', true), '0秒');
    const missingJson = {}, zeroJson = {};
    const snapshot = h.context.getSearchExportSnapshot();
    h.context.attachSearchMetaToJsonPayloadItem(missingJson, missing, true, fields, snapshot);
    h.context.attachSearchMetaToJsonPayloadItem(zeroJson, zero, true, fields, snapshot);
    assert.equal(missingJson.searchMeta, undefined);
    assert.equal(zeroJson.searchMeta.wakeCount, 0);
    assert.equal(zeroJson.searchMeta.activeTimeMs, 0);
  } finally { h.close(); }
});

test('rich JSON keeps a zero visit count and its captured range in sectionMeta', async () => {
  const h = createHarness();
  try {
    h.context.jsonFields = new Set(['visitCount']);
    const frozenIndex = { urlMap: new Map([[h.row.url, { visitCount: 0, lastVisitTime: 100 }]]) };
    h.window.HistoryStatsService = { getBookmarkStatsFromIndex: (entry, index) => index.urlMap.get(entry.url) };
    const snapshot = { ...h.context.getSearchExportSnapshot(), visitIndex: frozenIndex, visitCountRange: { start: 10, end: 20 } };
    const output = await h.context.buildSearchExportJsonProtocol({ ...h.protocolContext(), exportSnapshot: snapshot });
    assert.equal(output.items[0].searchMeta.visitCount, 0);
    assert.equal(output.items[0].searchMeta.visitCountRange, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(output.sectionMeta.ranges)), { visitCountRange: { start: 10, end: 20 } });
  } finally { h.close(); }
});

test('plain and CSV visit exports preserve window zero and leave missing history empty', () => {
  const h = createHarness();
  try {
    for (const [visitCount, lastVisitTime, text] of [[0, 100, '0'], [0, 0, '-'], [3, 100, '3']]) {
      const row = { ...h.row, visitCount, lastVisitTime };
      assert.equal(h.context.formatTableRowCellPlainText(row, 'visitCount', true), text);
      assert.equal(h.context.formatTableRowCellCsvText(row, 'visitCount', true), text === '-' ? '' : text);
    }
  } finally { h.close(); }
});

test('rich and native JSON use sync IDs, preserve temporary subtrees and keep clipboard copies independent', async () => {
  const h = createHarness();
  try {
    const c = h.context;
    for (const name of ['buildPermanentNodeMap', 'buildPayloadFromPermanentNode', 'buildSearchBookmarkPayload',
      'normalizeTagsForPayload', 'normalizeNoteMetaForPayload', 'applyNoteMetaToBookmarkPayload',
      'readPermanentNodeTagsCachedForPayload', 'readPermanentNodeNoteMetaCachedForPayload']) {
      vm.runInContext(extract(searchSource, name), c);
    }
    for (const name of ['serializeTempItemForClipboard', 'extractTempItemsPayload']) {
      vm.runInContext(extract(canvasSource, name), c);
    }
    const perm = { id: '11', title: 'P', children: [{ id: '12', title: 'P1', url: 'https://p.test/' }] };
    const temp = { id: 'tempId_F', type: 'folder', title: 'T', children: [
      { id: 'tempId_B', type: 'bookmark', title: 'T1', url: 'https://t.test/' }
    ] };
    Object.assign(c, {
      normalizeNoteForSearch: () => '', normalizeNoteColorForSearch: () => 'yellow',
      __normalizeTempItemNoteInput: () => '', findTempItemEntry: () => ({ item: temp })
    });
    h.window.CanvasModule.temp = { extractPayload: c.extractTempItemsPayload };
    const ids = [perm, perm.children[0]].map(({ id }) => ({ id, syncId: 'syncId_' + id }));
    h.window.CanvasProtocolBridge = {
      readPermanentMainContentFromBcs: async options => {
        assert.equal(options.requireStoredIdentityMap, true);
        assert.equal(options.skipIdentityMapHeal, true);
        return { tree: { id: '0', children: [perm] }, identityMap: ids };
      }
    };
    const folders = [{ id: '11', source: 'permanent', nodeType: 'folder' },
      { id: temp.id, sectionId: 'first', source: 'temporary', nodeType: 'folder' }];
    const group = { type: 'folder', title: 'domain', children: [
      c.buildSearchBookmarkPayload({ ...perm.children[0], source: 'permanent' }, true),
      c.buildSearchBookmarkPayload({ ...temp.children[0], source: 'temporary' }, true)
    ] };
    const run = tempItems => c.buildSearchExportJsonProtocol({ ...h.protocolContext(), tempItems });
    for (c.jsonMode of ['rich', 'native']) {
      const result = await run(folders);
      const [p, t] = result.items;
      assert.deepEqual([p.id, p.children[0].id, t.id, t.children[0].id],
        ['syncId_11', 'syncId_12', 'tempId_F', 'tempId_B']);
      assert.doesNotMatch(JSON.stringify(result), /__canvasPayloadSource/);
      const direct = await run([{ ...perm.children[0], source: 'permanent', nodeType: 'bookmark' }]);
      assert.equal(direct.items[0].id, 'syncId_12');
      const overlap = await run([
        { ...perm.children[0], source: 'permanent', nodeType: 'bookmark' },
        ...folders,
        { ...temp.children[0], source: 'temporary', nodeType: 'bookmark', sectionId: 'first' }
      ]);
      assert.equal(overlap.items.length, 2);
      assert.deepEqual(Array.from(overlap.items, item => item.children[0].id), ['syncId_12', 'tempId_B']);
      assert.deepEqual(overlap.items[0].children[0].searchMeta, direct.items[0].searchMeta);
      const grouped = (await run([group])).items[0];
      assert.equal(grouped.id, undefined);
      assert.deepEqual(Array.from(grouped.children, node => node.id), ['syncId_12', 'tempId_B']);
    }
    assert.equal(group.children[0].id, '12');
    c.jsonMode = 'rich';
    const shared = [perm.children[0], temp.children[0]].map((item, index) => ({ ...item,
      source: index ? 'temporary' : 'permanent', nodeType: 'bookmark' }));
    const combined = await c.buildSearchExportJsonProtocol({ ...h.protocolContext(), tempItems: shared,
      metaSourceMap: new WeakMap(shared.map(item => [item, h.row])) });
    assert.deepEqual(Array.from(combined.items, item => item.searchMeta.metricRecordIndex), [0, 0]);
    const copied = c.extractTempItemsPayload('first', [temp.id])[0];
    assert.equal(copied.id, undefined);
    assert.equal(copied.children[0].id, undefined);
    ids.pop();
    await assert.rejects(run(folders), /同步 ID/);
  } finally { h.close(); }
});

test('CSV retains all original IDs on a merged search row and supports hiding the column', () => {
  const h = createHarness();
  try {
    const merged = { ...h.row, targetItems: [
      { source: 'permanent', id: '22' }, { source: 'temporary', id: 'tempId_demo' }
    ] };
    const opts = { syncIds: new Map([['22', 'syncId_demo']]) };
    const csv = h.context.buildSearchTableCsv([merged], true, opts);
    assert.match(csv, /syncId_demo \| tempId_demo$/);
    let missingDomainId = false;
    const domainCsv = h.context.buildSearchTableCsv([{ ...h.row, type: 'domain-group', rawItem: { title: 'example.com' } }], true, {
      ...opts, onMissingId: () => { missingDomainId = true; }
    });
    assert.equal(missingDomainId, false);
    assert.match(domainCsv, /,$/);
    h.context.getSearchExportTableExcludedColsSet = () => new Set(['originalId']);
    assert.doesNotMatch(h.context.buildSearchTableCsv([merged], true, opts), /原始ID|syncId_demo/);
  } finally { h.close(); }
});

test('CDP search scope keeps the captured filters and sort order while the live UI changes', async () => {
  const h = createHarness();
  try {
    const c = h.context;
    c.getSearchResultsPanel = () => ({ classList: { contains: () => true }, dataset: {} });
    const captured = { state: { onlyPinned: false, tableSorters: [{ column: 'title', dir: 'asc' }] } };
    h.window.CanvasSearchFilters = {
      snapshot: () => ({ state: { onlyPinned: true, tableSorters: [{ column: 'title', dir: 'desc' }] } }),
    };
    c.collectBookmarkExportTargetContext = async () => ({
      ...h.protocolContext(), isTableView: true, filter: 'bookmark',
      exportSnapshot: { limit: 5 }, filterSnapshot: captured,
    });
    const rich = await c.readCanvasSearchProtocol({ withViewScope: true });
    assert.equal(rich.protocol.searchMeta.filters.onlyPinned, false);
    assert.deepEqual(rich.viewScope.filters, rich.protocol.searchMeta.filters);
    assert.equal(rich.viewScope.filters.tableSorters[0].dir, 'asc');
    c.jsonMode = 'native';
    const native = await c.readCanvasSearchProtocol({ withViewScope: true });
    assert.equal(native.protocol.searchMeta, undefined);
    assert.deepEqual(native.viewScope.filters, rich.viewScope.filters);
    assert.equal(native.viewScope.limit, 5);
    assert.equal(native.viewScope.objectType, 'bookmark');
  } finally { h.close(); }
});

test('CDP selection scope uses the same ID for a raw folder and its table wrapper', () => {
  const h = createHarness();
  try {
    const digest = row => h.context.buildSearchViewScopeFromContext({
      isSel: true, visualRows: [row], exportSnapshot: {},
    }).selectionDigest;
    const folder = id => ({ rawItem: { type: 'folder', id } });
    assert.notEqual(digest(folder('A')), digest(folder('B')));
    assert.equal(digest(folder(' A ')), digest({ id: 'A' }));
    assert.equal(digest({ id: 'A', rawItem: { id: 'B' } }), digest({ id: 'A' }));
  } finally { h.close(); }
});

test('read-only search requires visible results and refuses stale statistics without refreshing the UI', async () => {
  const h = createHarness();
  try {
    const c = h.context;
    c.getSearchResultsPanel = () => null;
    await assert.rejects(c.readCanvasSearchProtocol(), /Open/);
    c.getSearchResultsPanel = () => ({ classList: { contains: () => true }, dataset: {} });
    c.collectBookmarkExportTargetContext = async (_, options) => {
      assert.ok(options.readOnly && options.preserveIds);
      return { ...h.protocolContext(), exportSnapshot: { timeRevision: 3 } };
    };
    c.downloadSearchExportTextFile = () => assert.fail('unexpected download');
    const reply = await c.readCanvasSearchProtocol();
    assert.equal(reply.items[0].title, h.row.title);
    assert.equal(reply.searchMeta.query, '示例');
    h.window.TimeTrackingClient = { command: async () => ({ revision: 4 }), release: () => assert.fail('refresh') };
    await assert.rejects(c.readCanvasSearchProtocol(), /statistics changed/);
  } finally { h.close(); }
});
