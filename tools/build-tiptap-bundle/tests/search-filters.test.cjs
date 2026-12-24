const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const source = fs.readFileSync(path.join(root, 'search/search.js'), 'utf8');
const filters = fs.readFileSync(path.join(root, 'search/search_filters.js'), 'utf8');
function extract(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}
function harness() {
  const dom = new JSDOM('<!doctype html><input id="searchInput"><div id="panel" class="visible"></div>', { url: 'https://canvas.test/' });
  const { window } = dom;
  const pins = { permanentMain: false, permanentCopies: new Set(['copy']), tempSections: new Set(['pinned']), directPins: new Set(['temp-section:pinned', 'card-group:group']) };
  const ui = { activeMode: 'bookmark', query: '', areaSearchScope: null, results: [], resultAll: [], resultSource: [], viewMode: 'grid' };
  const stats = new Map();
  const context = vm.createContext({
    window, document: window.document, console, Set, Map, Date, URL, localStorage: window.localStorage,
    currentLang: 'zh_CN', searchUiState: ui, calls: [],
    refreshCanvasSearchPinnedSnapshot: () => pins,
    getActiveFullscreenSearchScopeForFiltering: () => null,
    getPermanentCopyShellsForSearch: () => [{ copyId: 'copy', displayIndex: 2 }],
    getPermanentCopySearchDisplayIndex: copy => copy.displayIndex,
    getCurrentLangSafe: () => 'zh_CN',
    getCanvasSearchPinTarget: item => item.type === 'anchor' ? null : ({ kind: item.type === 'group' ? 'card-group' : item.type, id: item.id }),
    isCanvasSearchTargetPinned: (kind, id) => pins.directPins.has(`${kind}:${id}`),
    getCanvasBookmarkVisitStats: item => stats.get(item.url || item.id) || { visitCount: 0, lastVisitTime: 0 },
    getSearchResultsPanel: () => window.document.getElementById('panel'),
    searchCanvasAndRender: (query, options) => context.calls.push({ query, options }),
    escapeHtml: value => String(value),
    isCanvasClickSearchQuery: query => /^@热度/.test(query),
    isCanvasTimeSearchQuery: query => /^@最近/.test(query),
    isCanvasHistorySearchQuery: query => /^@创建/.test(query),
    formatCanvasTrackingTime: () => '—',
  });
  vm.runInContext(['hasCanvasSearchTrackingData', 'formatCanvasSearchTrackingMetric'].map(extract).join('\n'), context);
  vm.runInContext(filters, context);
  const api = window.CanvasSearchFilters;
  return { window, context, ui, stats, pins, api, close: () => window.close(), load: names => vm.runInContext(names.map(extract).join('\n'), context) };
}
const item = (id, dateAdded, extra = {}) => ({ id, dateAdded, source: 'temporary', sectionId: 'pinned', type: 'bookmark-item', nodeType: 'bookmark', title: id, url: `https://${id}.example/`, ...extra });
const ids = items => Array.from(items, x => x.id);

test('title sort controls share table sorting and clear only the title sort', () => {
  const h = harness();
  try {
    h.api.setTitleSort('asc');
    assert.deepEqual(JSON.parse(JSON.stringify(h.api.tableSort())), [{ column: 'title', dir: 'asc' }]);
    h.api.setTitleSort('desc');
    assert.deepEqual(JSON.parse(JSON.stringify(h.api.tableSort())), [{ column: 'title', dir: 'desc' }]);
    h.api.setTitleSort('clear');
    assert.deepEqual(JSON.parse(JSON.stringify(h.api.tableSort())), []);
    assert.equal(h.api.state().sort, 'default');
  } finally { h.close(); }
});

test('domain matching uses the same AND semantics for tag, note and ordinary tokens as bookmark search', () => {
  const h = harness();
  try {
    Object.assign(h.context, {
      isCanvasTimeSearchQuery: () => false, isCanvasClickSearchQuery: () => false,
      isCanvasHistorySearchQuery: () => false,
      isCanvasNoteSearchQuery: q => q.startsWith('*'),
      doesCanvasBookmarkItemTagsMatchQuery: (entry, q) => (entry.tags || []).includes(q.slice(1)),
      doesCanvasBookmarkItemNoteMatchQuery: (entry, q) => (entry.note || '').includes(q.slice(1)),
      getCanvasBookmarkNoteSearchState: entry => ({ note: entry.note || '', lower: entry.note || '' }),
      getCanvasBookmarkTagSearchState: entry => ({ tags: entry.tags || [] }),
    });
    h.load(['createCanvasSearchQueryContext', 'getCanvasSearchQueryContext', 'scoreCanvasSearchItem', 'isDomainSearchItemMatched']);
    const both = item('both', 0, { title: 'plain', __title: 'plain', tags: ['work'], note: 'meeting' });
    const titleOnly = item('title', 0, { title: '#work', __title: '#work', tags: [], note: '' });
    assert.equal(h.context.isDomainSearchItemMatched('example.com', both, '#work *meeting'), true);
    assert.equal(h.context.isDomainSearchItemMatched('example.com', both, '#work *missing'), false);
    assert.equal(h.context.isDomainSearchItemMatched('example.com', titleOnly, '#work'), false);
    assert.equal(h.context.isDomainSearchItemMatched('example.com', both, 'both #work'), true);
  } finally { h.close(); }
});

test('empty selected card and description categories stay selected instead of showing other types', () => {
  const start = source.indexOf('    if (isStructureMode) {\n        const cardCount = sourceResults.filter');
  const end = source.indexOf('\n    const renderQuery = String(options.query', start);
  assert.ok(start >= 0 && end > start);
  const selection = source.slice(start, end);
  for (const mode of ['structure', 'description']) {
    for (const view of ['grid', 'table']) {
      const ctx = vm.createContext({
        isStructureMode: mode === 'structure', isDescriptionMode: mode === 'description',
        structureModeCounts: null, descriptionModeCounts: null,
        sourceResults: [{ type: 'temp-section', id: 'card' }], displayResults: [],
        searchUiState: { viewMode: view, structureTypeFilter: 'group', descriptionTypeFilter: 'edge' },
      });
      vm.runInContext(selection, ctx);
      assert.equal(ctx.displayResults.length, 0, `${mode} ${view}`);
      assert.equal(mode === 'structure' ? ctx.searchUiState.structureTypeFilter : ctx.searchUiState.descriptionTypeFilter,
        mode === 'structure' ? 'group' : 'edge');
    }
  }
});

test('card content dates aggregate nested indexed bookmarks and folders independently for each owner', () => {
  const h = harness();
  try {
    h.context.getBookmarkItemCreationTime = row => ({ timestamp: Number(row.dateAdded) || (row.id === 'tempId_20261201_hash_abcde' ? +new Date(2026, 11, 1) : 0) });
    h.load(['buildCanvasCardContentDates', 'applyCanvasCardContentDates']);
    const older = +new Date(2025, 0, 1), newer = +new Date(2026, 11, 5);
    const db = {
      bookmarkIndex: [
        item('a', older, { sectionId: 'first' }),
        item('folder', newer, { sectionId: 'first', nodeType: 'folder', url: '' }),
        item('tempId_20261201_hash_abcde', 0, { sectionId: 'second' }),
        item('missing', 0, { sectionId: 'second' }),
        item('permanent', older, { source: 'permanent' }),
      ],
      structureIndex: [{ id: 'first', type: 'temp-section' }, { id: 'second', type: 'temp-section' },
        { id: 'empty', type: 'temp-section' }, { id: 'main', type: 'permanent-section' },
        { id: 'copy', type: 'permanent-section' }, { id: 'group', type: 'group' }]
    };
    h.context.applyCanvasCardContentDates(db);
    assert.equal(db.structureIndex[0].contentOldestCreated, older);
    assert.equal(db.structureIndex[0].contentNewestCreated, newer);
    assert.equal(db.structureIndex[1].contentOldestCreated, +new Date(2026, 11, 1));
    assert.equal(db.structureIndex[2].contentOldestCreated, 0);
    assert.equal(db.structureIndex[3].contentNewestCreated, older);
    assert.equal(db.structureIndex[4].contentNewestCreated, older);
    assert.equal(db.structureIndex[5].contentOldestCreated, 0);
    db.bookmarkIndex.splice(1, 1);
    h.context.applyCanvasCardContentDates(db);
    assert.equal(db.structureIndex[0].contentNewestCreated, older, 'deleting the newest item recomputes the maximum');
  } finally { h.close(); }
});

test('card content date filters combine and exclude unknowns without affecting description mode', () => {
  const h = harness();
  try {
    h.ui.activeMode = 'structure';
    const d = day => +new Date(2026, 11, day, 12);
    const cards = [
      { id: 'match', type: 'temp-section', contentOldestCreated: d(1), contentNewestCreated: d(5) },
      { id: 'old', type: 'temp-section', contentOldestCreated: d(1), contentNewestCreated: d(2) },
      { id: 'empty', type: 'temp-section', contentOldestCreated: 0, contentNewestCreated: 0 },
      { id: 'group', type: 'group' },
    ];
    const s = h.api.state();
    s.contentOldest = { preset: 'custom', start: '2026-12-01', end: '2026-12-01' };
    s.contentNewest = { preset: 'custom', start: '2026-12-04', end: '2026-12-05' };
    h.api.begin('', 'filter');
    assert.equal(h.api.active(), true);
    assert.deepEqual(ids(h.api.filterIndex(cards)), ['match']);
    assert.match(h.api.chipsHtml(), /最早内容/);
    h.ui.activeMode = 'description';
    h.api.begin('', 'filter');
    assert.equal(h.api.active(), false);
    assert.deepEqual(ids(h.api.filterIndex(cards)), ids(cards));
    h.ui.activeMode = 'structure';
    assert.equal(h.api.state().contentNewest.preset, 'custom');
  } finally { h.close(); }
});

test('card mode loads its bookmark shard before calculating content dates', async () => {
  const h = harness();
  try {
    const card = { id: 'first', type: 'temp-section' };
    const bookmark = item('entry', 1234, { sectionId: 'first' });
    const loaded = new Set(['structure']);
    const db = { signature: 'current', structureIndex: [card], bookmarkIndex: [], descriptionIndex: [] };
    const requested = [];
    Object.assign(h.context, {
      canvasSearchDb: db, canvasSearchLoadedModes: loaded,
      SearchIndexManager: { isDirty: false, refreshDirtyStateFromStorage: async () => {} },
      isCanvasSearchStateReady: () => true,
      getCanvasSearchSignature: () => 'current',
      getBookmarkItemCreationTime: row => ({ timestamp: Number(row.dateAdded) || 0 }),
      ensurePermanentBookmarkDateCacheLoaded: async () => {},
      loadIndexForMode: async mode => { requested.push(mode); db.bookmarkIndex = [bookmark]; loaded.add('bookmark'); return db; },
    });
    vm.runInContext(`let ensureIndexPromiseChain = Promise.resolve();\n${['buildCanvasCardContentDates', 'applyCanvasCardContentDates', 'ensureIndexForModeLoaded'].map(extract).join('\n')}`, h.context);
    await h.context.ensureIndexForModeLoaded('structure');
    assert.deepEqual(requested, ['bookmark']);
    assert.equal(card.contentOldestCreated, 1234);
    db.bookmarkIndex.push(item('new', 5678, { sectionId: 'first' }));
    await h.context.ensureIndexForModeLoaded('structure');
    assert.equal(card.contentNewestCreated, 5678);
    assert.deepEqual(requested, ['bookmark']);
  } finally { h.close(); }
});

test('card information displays content dates and leaves unsupported card types alone', () => {
  const h = harness();
  try {
    h.context.getBookmarkItemCreationTime = row => ({ dateOnly: `date-${row.dateAdded}` });
    h.load(['renderCanvasCardContentDatesHtml']);
    const html = h.context.renderCanvasCardContentDatesHtml({ type: 'temp-section', contentOldestCreated: 10, contentNewestCreated: 20 }, true);
    assert.match(html, /最早内容创建: date-10/);
    assert.match(html, /最新内容创建: date-20/);
    assert.match(h.context.renderCanvasCardContentDatesHtml({ type: 'permanent-section' }, true), /暂无数据/);
    assert.equal(h.context.renderCanvasCardContentDatesHtml({ type: 'group' }, true), '');
  } finally { h.close(); }
});

test('card filter UI applies, clears and resets each content date condition', () => {
  const h = harness();
  try {
    h.ui.activeMode = 'structure';
    const doc = h.window.document;
    doc.getElementById('panel').innerHTML = h.api.buttonHtml();
    doc.querySelector('.canvas-search-filter-btn').click();
    doc.querySelector('[data-time-key="contentOldest"][data-preset="7"]').click();
    doc.querySelector('[data-time-key="contentNewest"][data-preset="30"]').click();
    assert.equal(h.api.state().contentOldest.preset, '7');
    assert.equal(h.api.state().contentNewest.preset, '30');
    assert.match(h.api.chipsHtml(), /最早内容/);
    assert.match(h.api.chipsHtml(), /最新内容/);
    doc.querySelector('[data-filter-action="reset"]').click();
    assert.equal(h.api.active(), false);
    assert.equal(h.api.state().contentOldest.preset, 'all');
    assert.equal(h.api.state().contentNewest.preset, 'all');
  } finally { h.close(); }
});

test('all search modes expose spatial scope before pinned and preserve other filters', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    const manual = [{ name: '<Work>', x: 1 }];
    const temp = [{ name: 'Recent', x: 2 }];
    const applied = [];
    h.window.CanvasSidebarDirectory = {
      getManualAnchorSlots: () => manual, getTempAnchorSlots: () => temp,
      buildCurrentViewportSearchScope: () => ({ kind: 'anchor-viewport', id: 'current-viewport', label: '当前视野', memberIds: [] }),
      buildAnchorViewportSearchScope: (slot, index, isTemp) => ({ kind: 'anchor-viewport', id: `${isTemp ? 'temp' : 'manual'}:${index}`, label: slot.name, memberIds: [] }),
      activateViewportSearchScope: scope => { applied.push(scope); h.ui.areaSearchScope = scope; },
    };
    h.window.exitAreaSearch = () => { h.ui.areaSearchScope = null; };
    for (const mode of ['bookmark', 'structure', 'description']) {
      h.ui.activeMode = mode;
      h.ui.areaSearchScope = null;
      h.api.state().onlyPinned = true;
      const panel = doc.getElementById('panel');
      panel.innerHTML = h.api.buttonHtml();
      panel.querySelector('button').click();
      const pop = doc.getElementById('canvasSearchFilterPopover');
      assert.match(pop.textContent, /空间/);
      const viewportButton = pop.querySelector('[data-space-preset="viewport"]');
      const pinInput = pop.querySelector('[name="onlyPinned"]');
      assert.ok(viewportButton.compareDocumentPosition(pinInput) & h.window.Node.DOCUMENT_POSITION_FOLLOWING);
      assert.equal(pop.querySelector('[data-space-preset="all"]').getAttribute('aria-checked'), 'true');
      assert.equal(pop.querySelector('[name="anchorScope"]'), null);
      pop.querySelector('[data-space-preset="viewport"]').click();
      assert.equal(h.ui.areaSearchScope.id, 'current-viewport');
      assert.equal(pop.querySelector('[data-space-preset="viewport"]').getAttribute('aria-checked'), 'true');
      assert.equal(h.api.state().onlyPinned, true);
      pop.querySelector('[data-space-preset="custom"]').click();
      assert.equal(pop.querySelector('[name="anchorScope"] option[value="manual:0"]').textContent, '<Work>');
      assert.equal(pop.querySelector('[name="anchorScope"] option img'), null);
      assert.equal(pop.querySelector('.canvas-search-filter-scope-editor button'), null);
      const select = pop.querySelector('[name="anchorScope"]');
      select.value = 'temp:0';
      select.dispatchEvent(new h.window.Event('change', { bubbles: true }));
      assert.equal(h.ui.areaSearchScope.id, 'temp:0');
      assert.match(pop.querySelector('[role="status"]').textContent, /Recent/);
      assert.equal(doc.activeElement, pop.querySelector('[data-space-preset="custom"]'));
      pop.querySelector('[data-space-preset="all"]').click();
      assert.equal(h.ui.areaSearchScope, null);
      assert.equal(h.api.state().onlyPinned, true);
      assert.equal(pop.querySelector('[data-space-preset="all"]').getAttribute('aria-checked'), 'true');
      assert.equal(doc.activeElement, pop.querySelector('[data-space-preset="all"]'));
      h.api.close();
    }
    assert.equal(applied.length, 6);
  } finally { h.close(); }
});

test('unavailable current viewport leaves the prior scope and conditions intact', () => {
  const h = harness();
  try {
    h.window.CanvasSidebarDirectory = { buildCurrentViewportSearchScope: () => null };
    h.ui.areaSearchScope = { id: 'previous', label: 'Existing' };
    h.api.state().onlyPinned = true;
    const panel = h.window.document.getElementById('panel');
    panel.innerHTML = h.api.buttonHtml();
    panel.querySelector('button').click();
    h.window.document.querySelector('[data-space-preset="viewport"]').click();
    assert.equal(h.ui.areaSearchScope.id, 'previous');
    assert.equal(h.api.state().onlyPinned, true);
    assert.match(h.window.document.querySelector('[data-scope-error]').textContent, /不可用/);
  } finally { h.close(); }
});

test('custom space validates changed anchors and lets the user choose again', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    const slots = [{ name: 'Original', x: 1 }];
    h.window.CanvasSidebarDirectory = {
      getManualAnchorSlots: () => slots,
      buildAnchorViewportSearchScope: slot => ({ id: slot.name, label: slot.name }),
      activateViewportSearchScope: scope => { h.ui.areaSearchScope = scope; },
    };
    h.ui.areaSearchScope = { id: 'previous', label: 'Previous' };
    const panel = doc.getElementById('panel');
    panel.innerHTML = h.api.buttonHtml();
    panel.querySelector('button').click();
    const pop = doc.getElementById('canvasSearchFilterPopover');
    pop.querySelector('[data-space-preset="custom"]').click();
    assert.equal(doc.activeElement, pop.querySelector('[name="anchorScope"]'));
    const select = pop.querySelector('[name="anchorScope"]');
    select.value = 'manual:0';
    slots[0] = { name: 'Changed', x: 2 };
    select.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    assert.match(pop.querySelector('[data-scope-error]').textContent, /变化/);
    assert.equal(h.ui.areaSearchScope.id, 'previous');
    const updated = pop.querySelector('[name="anchorScope"]');
    assert.equal(doc.activeElement, updated);
    updated.value = 'manual:0';
    updated.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    assert.equal(h.ui.areaSearchScope.id, 'Changed');
    assert.equal(pop.querySelector('[data-space-preset="custom"]').getAttribute('aria-checked'), 'true');
    assert.equal(pop.querySelector('[name="anchorScope"]'), null);
  } finally { h.close(); }
});

test('space presets support arrow keys and show an empty anchor state', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    const panel = doc.getElementById('panel');
    panel.innerHTML = h.api.buttonHtml();
    panel.querySelector('button').click();
    const pop = doc.getElementById('canvasSearchFilterPopover');
    const all = pop.querySelector('[data-space-preset="all"]');
    all.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    assert.equal(pop.querySelector('[data-space-preset="custom"]').getAttribute('aria-checked'), 'true');
    assert.equal(doc.activeElement, pop.querySelector('[data-space-preset="custom"]'));
    assert.equal(pop.querySelector('[name="anchorScope"]').disabled, true);
    assert.match(pop.querySelector('[name="anchorScope"]').textContent, /暂无锚点/);
    pop.querySelector('[data-space-preset="all"]').click();
    assert.equal(pop.querySelector('[data-space-preset="all"]').getAttribute('aria-checked'), 'true');
  } finally { h.close(); }
});

function sortingHarness() {
  const h = harness();
  Object.assign(h.context, {
    getSavedTabulatorColumnWidths: () => ({}),
    applyTabulatorColumnOrder: columns => columns,
    formatCanvasTabulatorRowIndexCell: () => '',
    getBookmarkItemCreationTime: () => ({ timestamp: 1, text: '', dateOnly: '' }),
    formatCanvasLastVisitTime: () => '',
    getCanvasBookmarkNoteMetaForSearchCached: row => typeof row.note === 'object' ? row.note : { note: row.note || '' },
  });
  h.load(['extractNaturalSortKey', 'compareCanvasSearchNaturalText', 'compareCanvasSearchNaturalPath',
    'compareCanvasSearchFieldValues', 'isCanvasCardGroupSearchResult', 'buildCanvasTabulatorData', 'formatCanvasSearchVisitCount', 'getCanvasTabulatorColumns']);
  const columns = h.context.getCanvasTabulatorColumns(true, 'bookmark');
  h.sort = (rows, sorters) => {
    Object.assign(h.api.state(), { sort: 'table', manualSort: true, tableField: sorters[0].column, tableSorters: sorters });
    h.api.begin('', 'filter');
    const tableRows = Array.from(h.context.buildCanvasTabulatorData(rows, '', { isZh: true }));
    tableRows.sort((a, b) => {
      for (const { column: field, dir } of sorters) {
        const column = columns.find(c => c.field === field);
        assert.ok(column && column.headerSort, field);
        const delta = column.sorter === 'number' ? a[field] - b[field]
          : column.sorter(a[field], b[field], { getData: () => a }, { getData: () => b }, column, dir);
        if (delta) return dir === 'asc' ? delta : -delta;
      }
      return 0;
    });
    return { grid: ids(h.api.sortResults(rows)), table: ids(tableRows) };
  };
  return h;
}

test('calendar ranges include the complete end date and reject invalid/missing/reversed dates', () => {
  const h = harness();
  try {
    const r = h.api.range({ preset: 'custom', start: '2026-12-05', end: '2026-12-05' });
    assert.equal(r.start, +new Date(2026, 11, 5));
    assert.equal(r.end, +new Date(2026, 11, 6));
    assert.equal(h.api.inRange(r.end - 1, r), true);
    assert.equal(h.api.inRange(r.end, r), false);
    assert.equal(h.api.inRange(null, r), false);
    for (const [start, end] of [['2026-02-30', '2026-03-01'], ['2026-12-06', '2026-12-05'], ['', '2026-12-05']]) {
      assert.throws(() => h.api.range({ preset: 'custom', start, end }));
    }
    const week = h.api.range({ preset: '7' }, new Date(2026, 0, 3, 16));
    assert.equal(week.start, +new Date(2025, 11, 28));
    assert.equal(week.end, +new Date(2026, 0, 4));
  } finally { h.close(); }
});

test('calendar arithmetic follows DST rather than fixed 24-hour intervals', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  const h = harness();
  try {
    const spring = h.api.range({ preset: 'today' }, new Date(2026, 2, 8, 12));
    const autumn = h.api.range({ preset: 'today' }, new Date(2026, 10, 1, 12));
    assert.equal(spring.end - spring.start, 23 * 3600000);
    assert.equal(autumn.end - autumn.start, 25 * 3600000);
  } finally { h.close(); if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('creation, last visit and PIN combine before grouping without mutating the index', () => {
  const h = harness();
  try {
    Object.assign(h.api.state(), { onlyPinned: true, created: { preset: 'custom', start: '2026-12-01', end: '2026-12-05' }, visited: { preset: 'custom', start: '2026-12-04', end: '2026-12-04' } });
    const data = [item('keep', +new Date(2026, 11, 2)), item('older', +new Date(2020, 0, 1)), item('unpin', +new Date(2026, 11, 2), { sectionId: 'other' }), item('newer-visit', +new Date(2026, 11, 2))];
    data.forEach(x => h.stats.set(x.url, { visitCount: 20, lastVisitTime: +new Date(2026, 11, x.id === 'newer-visit' ? 5 : 4, 18) }));
    const original = JSON.stringify(data);
    h.api.begin('', 'system');
    assert.deepEqual(ids(h.api.filterIndex(data)), ['keep']);
    assert.equal(JSON.stringify(data), original);
    assert.equal(h.api.needsStats(), true);
  } finally { h.close(); }
});

test('permanent PIN is intersected with main/copy scope and grouped locations stay filtered', () => {
  const h = harness();
  try {
    h.api.state().onlyPinned = true;
    const original = item('permanent', 10, { source: 'permanent', sectionId: null });
    h.ui.areaSearchScope = { kind: 'permanent', memberIds: ['permanentSection'], memberIdSet: new Set(['permanentSection']) };
    h.api.begin('', 'system');
    assert.equal(h.api.filterIndex([original]).length, 0);
    h.ui.areaSearchScope = { kind: 'permanent', copyId: 'copy', memberIds: ['copy', 'permanent-section-copy-copy'] };
    h.api.begin('', 'system');
    const filtered = h.api.filterIndex([original]);
    assert.equal(filtered.length, 1);
    assert.equal(h.api.locationAllowed(filtered[0], ''), false);
    assert.equal(h.api.locationAllowed(filtered[0], 'copy'), true);
    assert.equal(original._searchAllowedCopyIds, undefined);
    Object.assign(h.context, {
      getCanvasBookmarkLocationKeyForSearch: x => x.copyId || 'main',
      sortBookmarkLocationsCanonical: x => x,
      getBookmarkLocationCanonicalPriority: x => x.copyId ? 1 : 0,
    });
    h.load(['formatPermanentCopyAlphaLabel', 'buildCanvasBookmarkGroupedResultsFromModel']);
    const grouped = h.context.buildCanvasBookmarkGroupedResultsFromModel([{ id: 'group', header: { nodeType: 'bookmark' }, children: [{ item: filtered[0] }] }]);
    assert.deepEqual(Array.from(grouped[0].locations, x => x.copyId), ['copy']);
    assert.deepEqual(Array.from(h.api.domainIndex([original]), x => x.copyId), ['copy']);
    h.context.getPermanentCopyShellsForSearch = () => [{ copyId: 'copy-aa', displayIndex: 27 }];
    h.pins.permanentCopies.add('copy-aa');
    h.ui.areaSearchScope = null;
    h.api.begin('', 'system');
    const domainItem = h.api.domainIndex([original])[0];
    assert.equal(h.api.domainLocations(domainItem)[0].label, '#AA');
    const grouped27 = h.context.buildCanvasBookmarkGroupedResultsFromModel([{ id: 'group27', header: { nodeType: 'bookmark' }, children: [{ item: domainItem }] }]);
    assert.equal(grouped27[0].locations[0].label, '#AA');
  } finally { h.close(); }
});

test('card/description filters use direct pins and exclude virtual anchors', () => {
  const h = harness();
  try {
    h.ui.activeMode = 'structure'; h.api.state().onlyPinned = true;
    h.api.begin('', 'system');
    const data = Array.from({ length: 30 }, (_, n) => ({ id: n === 24 ? 'pinned' : `other-${n}`, type: 'temp-section' }));
    assert.deepEqual(ids(h.api.filterIndex(data).slice(0, 20)), ['pinned']);
    assert.equal(h.api.filterIndex([{ id: 'anchor', type: 'anchor' }]).length, 0);
    assert.equal(h.api.state('bookmark').onlyPinned, false);
    assert.equal(h.api.needsStats(), false);
  } finally { h.close(); }
});

test('time sorting keeps unknown dates last in either direction and leaves cumulative visits intact', () => {
  const h = harness();
  try {
    const data = [item('unknown', null), item('older', 10), item('newer', 20)];
    Object.assign(h.api.state(), { sort: 'dateAdded', dir: 'asc' });
    assert.deepEqual(ids(h.api.sortResults(data)), ['older', 'newer', 'unknown']);
    h.api.state().dir = 'desc';
    assert.deepEqual(ids(h.api.sortResults(data)), ['newer', 'older', 'unknown']);
    h.api.state().sort = 'visitCount';
    h.stats.set(data[1].url, { visitCount: 100, lastVisitTime: 20 });
    h.stats.set(data[2].url, { visitCount: 2, lastVisitTime: 30 });
    assert.deepEqual(ids(h.api.sortResults(data)), ['older', 'newer', 'unknown']);
  } finally { h.close(); }
});

test('grid candidate collection preserves zero instead of falling back to original/grouped data', () => {
  const h = harness();
  try {
    h.load(['isSearchResultFolderCandidate', 'isSearchResultBookmarkOrGroupEntry', 'collectScopedGridCandidatePool']);
    h.ui.resultSource = [item('excluded', 10)];
    h.ui.bookmarkGroupModel = [{ id: 'excluded' }];
    for (const category of ['bookmark', 'folder', null]) {
      h.ui.bookmarkTypeFilter = category;
      assert.equal(h.context.collectScopedGridCandidatePool().length, 0);
    }
  } finally { h.close(); }
});

test('expanded folder payloads retain only eligible descendants and structural ancestors', () => {
  const h = harness();
  try {
    h.api.state().created = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'system');
    const rootNode = { id: 'root', children: [{ id: 'old-folder', dateAdded: 1, children: [item('keep', +new Date(2026, 11, 5)), item('drop', 1)] }, item('also-drop', 2)] };
    const original = JSON.stringify(rootNode);
    const pruned = h.api.pruneTree(rootNode, { source: 'permanent' });
    assert.deepEqual(ids(pruned.children), ['old-folder']);
    assert.deepEqual(ids(pruned.children[0].children), ['keep']);
    assert.equal(JSON.stringify(rootNode), original);
    const strip = x => ({ title: x.title || x.id, url: x.url || '', children: (x.children || []).map(strip) });
    h.window.CanvasModule = { CanvasState: { tempSections: [{ id: 'pinned', items: [rootNode] }] } };
    const projected = h.api.prunePayload(strip(rootNode), { id: 'root', source: 'temporary', sectionId: 'pinned' });
    assert.equal(projected.children.length, 1);
    assert.equal(projected.children[0].children[0].title, 'keep');
    assert.equal(projected.children[0].children.length, 1);
    assert.equal(projected.id, undefined, 'payload projection does not add source IDs/fields');
  } finally { h.close(); }
});

test('date editor is a draft; invalid application keeps results and valid application uses visible labels', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    doc.getElementById('panel').innerHTML = h.api.buttonHtml();
    doc.querySelector('.canvas-search-filter-btn').click();
    doc.querySelector('[data-time-key="created"][data-preset="custom"]').click();
    const form = doc.querySelector('[data-time-form="created"]');
    assert.equal(h.api.state().created.preset, 'all');
    assert.ok(form.querySelector('label[for="filter-created-start-year"]'));
    form.elements.start.value = '2026-12-06'; form.elements.end.value = '2026-12-05';
    form.dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(h.context.calls.length, 0);
    assert.ok(form.querySelector('[aria-invalid="true"]'));
    form.elements.start.value = '2026-12-05';
    form.dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(h.api.state().created.preset, 'custom');
    assert.equal(h.context.calls.length, 1);
    assert.match(h.api.chipsHtml(), /2026-12-05/);
    doc.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(doc.getElementById('canvasSearchFilterPopover').hidden, true);
    assert.equal(doc.activeElement, doc.querySelector('.canvas-search-filter-btn'));
  } finally { h.close(); }
});

test('card/description help does not activate conditions or request statistics', () => {
  const h = harness();
  try {
    h.ui.activeMode = 'description';
    h.window.document.getElementById('panel').innerHTML = h.api.buttonHtml();
    h.window.document.querySelector('.canvas-search-filter-btn').click();
    const button = h.window.document.querySelector('[data-filter-action="help"]');
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(h.window.document.querySelector('#canvas-search-time-help').hidden, false);
    assert.equal(h.window.document.querySelector('[data-time-key]'), null);
    assert.equal(h.context.calls.length, 0);
    assert.equal(h.api.active(), false);
  } finally { h.close(); }
});

test('single view button always points to the other view', () => {
  const h = harness();
  try {
    h.load(['renderCanvasSearchToolbarActions', 'getSearchPanelViewToggleLabels', 'syncSearchPanelViewToggleButtonsState']);
    const panel = h.window.document.getElementById('panel');
    panel.innerHTML = h.context.renderCanvasSearchToolbarActions(true);
    const toggles = panel.querySelectorAll('.canvas-bookmark-view-toggle-btn');
    assert.equal(toggles.length, 1);
    const toggle = toggles[0];
    assert.equal(toggle.dataset.viewMode, 'table');
    assert.match(toggle.getAttribute('aria-label'), /表格/);
    h.context.syncSearchPanelViewToggleButtonsState(panel, 'table');
    assert.equal(toggle.dataset.viewMode, 'grid');
    assert.match(toggle.getAttribute('aria-label'), /网格/);
  } finally { h.close(); }
});

function prepareSearchPipeline(h, items) {
  const noop = () => {};
  const no = () => false;
  Object.assign(h.context, {
    activeSearchRenderDb: null, i18n: {}, navigator: { language: 'zh_CN' },
    classifyAndApplyAutoSearchModeForQuery: () => ({ isTimeSearch: false, isClickSearch: false, isHistorySearch: false }),
    buildCanvasSearchDb: () => ({ itemById: new Map(), bookmarkIndex: items, structureIndex: items, descriptionIndex: items }),
    createCanvasSearchQueryContext: () => ({}),
    renderCanvasSearchResults: (results, options) => { h.ui.resultAll = results; h.ui.renderOptions = options; },
    renderSearchResultsPanel: (results, options) => { h.ui.resultAll = results; h.ui.renderOptions = options; },
    isTagBrowseRootQuery: no, isNoteBrowseRootQuery: no, isTimeBrowseRootQuery: no,
    isCanvasTagSearchQuery: no, isCanvasNoteSearchQuery: no,
    clearCanvasSearchHighlight: noop, refreshCanvasAnchorSearchItems: noop,
    getCanvasScopePriorityForItem: () => 0,
    getPreferredSearchResultIndexByScope: () => -1,
    shouldSkipCanvasSearchCandidateForQuery: no,
    getCanvasSearchItemSortTier: () => 4,
    buildCanvasBookmarkGroupModel: pairs => pairs,
    buildCanvasBookmarkGroupedResultsFromModel: pairs => pairs.map(pair => pair.item),
    compareCanvasBookmarkScoredPairs: () => 0,
    hideSearchResultsPanel: () => { h.ui.hidden = true; },
  });
  h.load(['_searchCanvasAndRenderImpl']);
  return (query = '') => h.context._searchCanvasAndRenderImpl(query, { source: 'filter' });
}

test('real search entry filters before its 20-item limit and supports blank-query conditions', () => {
  const h = harness();
  try {
    h.ui.activeMode = 'structure';
    h.api.state().onlyPinned = true;
    const data = Array.from({ length: 30 }, (_, index) => ({ id: index === 24 ? 'pinned' : `other-${index}`, type: 'temp-section' }));
    const search = prepareSearchPipeline(h, data);
    search();
    assert.deepEqual(ids(h.ui.resultAll), ['pinned']);
    assert.equal(h.ui.hidden, undefined);
    h.api.state().onlyPinned = false;
    search();
    assert.equal(h.ui.hidden, true);
  } finally { h.close(); }
});

test('viewport-scoped card and description searches return all matching items beyond 20', () => {
  const h = harness();
  try {
    const data = Array.from({ length: 35 }, (_, index) => ({ id: `item-${index}`, title: `Item ${index}`, type: 'temp-section', __description: 'description' }));
    const search = prepareSearchPipeline(h, data);
    h.load(['isItemInAreaSearchScope']);
    const scope = { kind: 'anchor-viewport', id: 'manual:0', memberIds: data.map(x => x.id), memberIdSet: new Set(data.map(x => x.id)) };
    h.ui.areaSearchScope = scope;
    for (const mode of ['structure', 'description']) {
      h.ui.activeMode = mode;
      search();
      assert.equal(h.ui.resultAll.length, 35, mode);
      scope.memberIds = [];
      scope.memberIdSet = new Set();
      search();
      assert.equal(h.ui.resultAll.length, 0, `${mode} empty viewport`);
      scope.memberIds = data.map(x => x.id);
      scope.memberIdSet = new Set(scope.memberIds);
    }
  } finally { h.close(); }
});

test('viewport scope intersects pinned and card content time without affecting other modes', () => {
  const h = harness();
  try {
    const d = +new Date(2026, 11, 5, 12);
    const data = [
      { id: 'pinned', title: 'Pinned', type: 'temp-section', __description: 'desc', contentOldestCreated: d, contentNewestCreated: d },
      { id: 'inside', title: 'Inside', type: 'temp-section', __description: 'desc', contentOldestCreated: d, contentNewestCreated: d },
      { id: 'outside', title: 'Outside', type: 'temp-section', __description: 'desc', contentOldestCreated: d, contentNewestCreated: d },
    ];
    const search = prepareSearchPipeline(h, data);
    h.load(['isItemInAreaSearchScope']);
    h.ui.areaSearchScope = { kind: 'anchor-viewport', memberIds: ['pinned', 'inside'], memberIdSet: new Set(['pinned', 'inside']) };
    h.ui.activeMode = 'structure';
    h.api.state().onlyPinned = true;
    h.api.state().contentNewest = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    search();
    assert.deepEqual(ids(h.ui.resultAll), ['pinned']);
    h.api.state().contentNewest = { preset: 'custom', start: '2026-12-06', end: '2026-12-06' };
    search();
    assert.equal(h.ui.resultAll.length, 0);
    h.ui.activeMode = 'description';
    h.api.state().onlyPinned = true;
    search();
    assert.deepEqual(ids(h.ui.resultAll), ['pinned']);
  } finally { h.close(); }
});

test('real zero-result entry clears old candidates even when the optional no-results translation is absent', () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('old', 10)]);
    h.ui.resultAll = [item('stale', 10)];
    h.api.state().created = { preset: 'custom', start: '2099-01-01', end: '2099-01-01' };
    search();
    assert.equal(h.ui.resultAll.length, 0);
    assert.equal(h.ui.renderOptions.emptyText, '无结果');
  } finally { h.close(); }
});

test('history preparation is triggered by a blank-query filter and never renders provisional zero visits', async () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('unvisited', 10)]);
    h.ui.resultAll = [item('old-render', 10)];
    let ready = false, requests = 0, resolve;
    const pending = new Promise(done => { resolve = done; });
    h.window.HistoryStatsService = { isCacheReady: () => ready, ensureHistoryStatsIndex: () => { requests++; return pending; }, ensureVisitWindow: async () => {} };
    h.api.state().visited = { preset: '7' };
    search();
    assert.equal(requests, 1);
    assert.equal(h.ui._awaitingHistoryStatsRender, true);
    assert.equal(h.ui.resultAll.length, 0);
    assert.match(h.ui.renderOptions.emptyText, /统计/);
    ready = true; resolve();
    await pending; await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.ui._awaitingHistoryStatsRender, false);
    assert.equal(h.context.calls.at(-1).query, '');
    assert.equal(h.context.calls.at(-1).options.source, 'history-cache');
  } finally { h.close(); }
});

test('unavailable statistics produce an explicit state rather than qualifying every item as unvisited', () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('unknown', 10)]);
    h.api.state().visited = { preset: '7' };
    search();
    assert.equal(h.ui.resultAll.length, 0);
    assert.match(h.ui.renderOptions.emptyText, /统计暂不可用/);
  } finally { h.close(); }
});

test('domain aggregation consumes the filtered bookmark index and invalidates its condition signature', () => {
  const h = harness();
  try {
    const data = [item('keep', +new Date(2026, 11, 5)), item('drop', 1)];
    h.stats.set(data[0].url, { visitCount: 12, lastVisitTime: 100 });
    h.stats.set(data[1].url, { visitCount: 100, lastVisitTime: 1000 });
    Object.assign(h.context, {
      activeSearchRenderDb: null, buildCanvasSearchDb: () => ({ bookmarkIndex: data }),
      getDomainCacheKey: () => 'tree', getDomainGroupKey: () => 'example.com',
      extractBookmarkHost: () => 'example.com', resolveDomainSearchScope: () => null,
      getActiveTagBrowseDetailForQuery: () => null, getActiveNoteBrowseDetailForQuery: () => null,
      isDomainSearchItemMatched: () => true,
      getCanvasBookmarkTagsForSearchCached: () => [], getCanvasBookmarkNoteForSearchCached: () => '',
      getCanvasBookmarkNoteMetaForSearchCached: () => ({}), sortBookmarkLocationsCanonical: x => x,
    });
    h.load(['ensureDomainCacheForQuery']);
    h.api.state().created = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'system');
    const filtered = h.context.ensureDomainCacheForQuery('');
    assert.equal(filtered.results.length, 1);
    assert.equal(filtered.results[0].count, 1);
    assert.equal(filtered.results[0].visitCount, 12);
    assert.deepEqual(ids(filtered.results[0].targetItems), ['keep']);
    h.api.state().created = { preset: 'all' };
    h.api.begin('', 'system');
    assert.equal(h.context.ensureDomainCacheForQuery('').results[0].count, 2);
  } finally { h.close(); }
});

test('table refresh preserves sort and header gestures synchronize compound sorts', async () => {
  const h = harness();
  try {
    const container = h.window.document.getElementById('panel');
    container.innerHTML = '<div class="tabulator-col tabulator-sortable"><span>Title</span></div>';
    let sorters = [];
    const table = { getSorters: () => sorters, setSort: values => { sorters = values.map(x => ({ field: x.column, dir: x.dir })); }, clearSort: () => { sorters = []; } };
    h.context.canvasSearchTabulatorInstance = table;
    h.api.bindTable(table, container);
    h.api.state().sort = 'dateAdded'; h.api.syncTable(table);
    assert.equal(sorters[0].field, 'dateAdded');
    assert.equal(h.context.calls.length, 0);
    container.querySelector('span').addEventListener('click', () => { sorters = [{ field: 'title', dir: 'asc' }, { field: 'visitCount', dir: 'desc' }]; });
    container.querySelector('span').click();
    await new Promise(resolve => h.window.setTimeout(resolve, 5));
    assert.equal(h.api.state().sort, 'table');
    assert.equal(h.api.tableSort().length, 2);
    assert.equal(h.context.calls.length, 1);
    assert.deepEqual(ids(h.api.sortResults([item('b', 1, { title: 'same', visitCount: 1 }), item('a', 1, { title: 'same', visitCount: 9 })])), ['a', 'b']);
  } finally { h.close(); }
});

test('clearing text retains blank-query filter results', () => {
  const h = harness();
  try {
    h.api.state().onlyPinned = true;
    Object.assign(h.context, { performSearch: () => { h.ui.resultAll = [item('kept', 1)]; }, shouldShowEmptyQuerySuggestions: () => false, hideSearchResultsPanel: () => { h.ui.hidden = true; } });
    h.load(['clearMainSearchInput']); h.context.clearMainSearchInput();
    assert.equal(h.ui.hidden, undefined);
    assert.deepEqual(ids(h.ui.resultAll), ['kept']);
  } finally { h.close(); }
});

test('dismissal cancels pending history rendering and resets loading', async () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('unknown', 10)]);
    let resolve;
    const pending = new Promise(done => { resolve = done; });
    h.window.HistoryStatsService = { isCacheReady: () => false, ensureHistoryStatsIndex: () => pending };
    h.api.state().visited = { preset: '7' }; search();
    Object.assign(h.context, { searchPanelShowFrame: null, syncSearchPanelHandlesLayout: () => {} });
    h.load(['hideSearchResultsPanel']); h.context.hideSearchResultsPanel();
    assert.equal(h.ui._awaitingHistoryStatsRender, false);
    resolve(); await pending; await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.context.calls.length, 0);
    assert.equal(h.window.document.getElementById('panel').classList.contains('visible'), false);
  } finally { h.close(); }
});

test('older history completion cannot replace newer conditions', async () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('kept', 10)]);
    let resolve;
    const pending = new Promise(done => { resolve = done; });
    h.window.HistoryStatsService = { isCacheReady: () => false, ensureHistoryStatsIndex: () => pending };
    h.api.state().visited = { preset: '7' }; search();
    h.api.state().visited = { preset: 'all' }; h.api.state().onlyPinned = true; search();
    assert.deepEqual(ids(h.ui.resultAll), ['kept']);
    resolve(); await pending; await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.context.calls.length, 0);
    assert.equal(h.ui._awaitingHistoryStatsRender, false);
  } finally { h.close(); }
});

test('export folder expansion keeps captured conditions after live filters change', () => {
  const h = harness();
  try {
    h.api.state().created = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'system'); const snapshot = h.api.snapshot();
    h.api.state().created = { preset: 'all' }; h.api.begin('', 'system');
    const tree = { id: 'root', children: [item('kept', +new Date(2026, 11, 5)), item('excluded', 1)] };
    assert.deepEqual(ids(h.api.pruneTree(tree, { source: 'permanent' }, null, snapshot).children), ['kept']);
    assert.equal(h.api.pruneTree(tree, { source: 'permanent' }).children.length, 2);
  } finally { h.close(); }
});

test('domain zero candidates and unavailable statistics cannot refill the export pool', () => {
  const h = harness();
  try {
    h.load(['collectScopedGridCandidatePool']); h.ui.bookmarkTypeFilter = 'domain';
    h.context.ensureDomainCacheForQuery = () => { throw new Error('must consume displayed candidates'); };
    assert.equal(h.context.collectScopedGridCandidatePool().length, 0);
    h.api.begin('', 'system'); h.ui._historyStatsUnavailable = true;
    assert.equal(h.api.domainIndex([item('unknown', 1)]).length, 0);
  } finally { h.close(); }
});

test('creation sorting follows displayed group dates while filtering requires real indexed dates', () => {
  const h = harness();
  try {
    h.context.getBookmarkItemCreationTime = entry => ({ timestamp: entry.targetItems?.[0]?.dateAdded || entry.dateAdded || 0 });
    h.api.state().sort = 'dateAdded';
    const grouped = item('grouped', null, { targetItems: [item('child', 100)] });
    assert.deepEqual(ids(h.api.sortResults([item('old', 10), grouped])), ['grouped', 'old']);
    h.api.state().created = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'system');
    assert.equal(h.api.filterIndex([item('20261205-inferred', null)]).length, 0);
  } finally { h.close(); }
});

test('an explicit empty generation list cannot fall back to current search items', async () => {
  const h = harness();
  try {
    let creates = 0;
    h.window.CanvasModule = { createEmptyTempSection: () => { creates++; }, temp: {} };
    Object.assign(h.context, { getCurrentViewSafe: () => 'canvas', isTempSectionCreationInProgress: false, showCanvasToastSafe: () => {}, collectBookmarkItemsForTempSection: () => { throw new Error('empty means empty'); } });
    h.load(['createTempSectionFromSearchResults']);
    await h.context.createTempSectionFromSearchResults([]);
    assert.equal(creates, 0);
    assert.equal(h.context.isTempSectionCreationInProgress, false);
  } finally { h.close(); }
});

test('manual mode switching keeps bookmark commands as literal text through index preparation and refresh', async () => {
  const h = harness();
  try {
    Object.assign(h.context, {
      SEARCH_MODES: ['bookmark', 'structure', 'description'].map(key => ({ key })),
      getCanvasFullscreenSearchScope: () => null,
      getSavedSearchPanelViewMode: () => 'grid',
      getSearchResultsPanel: () => null,
      renderSearchModeUI: () => {}, cancelCanvasSearchIdleWarmup: () => {}, warmupBookmarkHistoryStatsIfNeeded: () => {},
      getCurrentViewSafe: () => 'canvas', isCanvasFullscreenActive: () => false,
      ensureIndexForModeLoaded: async () => {},
    });
    h.load(['setSearchMode', 'classifyAndApplyAutoSearchModeForQuery', 'parsePermanentSectionQuery', 'isGroupSearchQuery', 'createCanvasSearchQueryContext', 'getCanvasSearchQueryContext', 'scoreCanvasSearchItem']);
    h.context.searchCanvasAndRender = query => h.context.classifyAndApplyAutoSearchModeForQuery(query);
    for (const query of ['#标签', '#AI', '*笔记', '{#}', '{*}', '@最近', '@热度', '@创建']) {
      for (const mode of ['structure', 'description']) {
        h.ui.activeMode = 'bookmark';
        h.ui.tagBrowseDetail = { active: true }; h.ui.noteBrowseDetail = { active: true };
        h.window.document.getElementById('searchInput').value = query;
        await h.context.setSearchMode(mode, { source: 'user' });
        assert.equal(h.ui.activeMode, mode);
        assert.equal(h.ui.tagBrowseDetail, null);
        assert.equal(h.ui.noteBrowseDetail, null);
        const flags = h.context.classifyAndApplyAutoSearchModeForQuery(query);
        assert.equal(flags.isTimeSearch || flags.isClickSearch || flags.isHistorySearch, false);
        assert.equal(h.ui.activeMode, mode);
        const ctx = h.context.createCanvasSearchQueryContext(query, mode);
        assert.equal(ctx.isPermanentQuery, false, 'a carried #AI tag must not become a permanent-column shortcut');
        assert.ok(Number.isFinite(h.context.scoreCanvasSearchItem({ type: 'temp-section', title: `literal ${query}` }, query, { mode, queryContext: ctx })));
        assert.equal(h.context.scoreCanvasSearchItem({ type: 'temp-section', title: 'unrelated' }, query, { mode, queryContext: ctx }), -Infinity);
      }
    }
    h.window.document.getElementById('searchInput').value = '@最近';
    await h.context.setSearchMode('bookmark', { source: 'user' });
    assert.equal(h.context.classifyAndApplyAutoSearchModeForQuery('@最近').isTimeSearch, true);
    assert.equal(h.ui.literalModeQuery, null);
  } finally { h.close(); }
});

test('tag and note root browsers omit result filters and dismiss an open filter popover', () => {
  const h = harness();
  try {
    Object.assign(h.context, { showSearchResultsPanel: () => {}, normalizeTagBrowseRootQuery: x => x, normalizeNoteBrowseRootQuery: x => x, getTagBrowseSortCollator: () => null, TAG_BROWSER_ALPHA_KEYS: [] });
    h.load(['renderCanvasTagBrowseRootPanel', 'renderCanvasNoteBrowseRootPanel']);
    for (const [query, render] of [['#', 'renderCanvasTagBrowseRootPanel'], ['*', 'renderCanvasNoteBrowseRootPanel']]) {
      const panel = h.window.document.getElementById('panel');
      panel.innerHTML = h.api.buttonHtml(); panel.querySelector('button').click();
      h.window.document.getElementById('searchInput').value = query;
      h.context[render]({}, { query });
      assert.equal(panel.querySelector('.canvas-search-filter-btn'), null);
      assert.equal(panel.querySelector('.canvas-search-filter-chips'), null);
      assert.equal(h.window.document.getElementById('canvasSearchFilterPopover').hidden, true);
    }
  } finally { h.close(); }
});

test('visit count period excludes zero rows independently of last-visited filtering', async () => {
  const h = harness();
  try {
    const sourceItems = [item('a', 1), item('zero', 2)];
    const lifetime = new Map(sourceItems.map(x => [x.url, { visitCount: 100, lastVisitTime: +new Date(2026, 11, 5) }]));
    const windowed = { urlMap: new Map([[sourceItems[0].url, { visitCount: 2, lastVisitTime: +new Date(2026, 11, 5) }], [sourceItems[1].url, { visitCount: 0, lastVisitTime: +new Date(2026, 11, 5) }]]) };
    let prepared = false;
    h.window.HistoryStatsService = {
      isCacheReady: () => true, ensureHistoryStatsIndex: async () => {},
      ensureVisitWindow: async () => { prepared = true; }, getCachedVisitWindow: () => prepared ? windowed : null,
      getBookmarkStatsFromIndex: (entry, index) => (index?.urlMap || lifetime).get(entry.url),
    };
    h.context.canvasBookmarkVisitStatsCache = new WeakMap();
    h.context.canvasBookmarkActiveTimestampCache = new WeakMap();
    h.load(['invalidateCanvasBookmarkVisitStatsCache', 'getCanvasBookmarkVisitStats']);
    assert.equal(h.context.getCanvasBookmarkVisitStats(sourceItems[0]).visitCount, 0, 'never use lifetime while daily counts are loading');
    h.api.state().counted = { preset: 'custom', start: '2026-12-01', end: '2026-12-03' };
    h.api.state().visited = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'system');
    assert.equal(h.api.statsReady(), false);
    await h.api.prepareStats();
    assert.equal(h.api.statsReady(), true);
    assert.equal(h.context.getCanvasBookmarkVisitStats(sourceItems[0]).visitCount, 2);
    assert.equal(h.context.getCanvasBookmarkVisitStats(sourceItems[1]).visitCount, 0);
    assert.deepEqual(ids(h.api.filterIndex(sourceItems)), ['a']);
    h.api.state().sort = 'visitCount';
    assert.deepEqual(ids(h.api.sortResults(sourceItems.slice().reverse())), ['a', 'zero']);
    h.api.state().counted = { preset: 'all' }; h.api.begin('', 'system');
    assert.equal(h.context.getCanvasBookmarkVisitStats(sourceItems[0]).visitCount, 100);
  } finally { h.close(); }
});

test('count window custom dates apply independently and removed visit status cannot be selected', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    doc.getElementById('panel').innerHTML = h.api.buttonHtml(); doc.querySelector('button').click();
    assert.equal(doc.querySelector('[name="visits"]'), null);
    doc.querySelector('[data-time-key="counted"][data-preset="custom"]').click();
    const form = doc.querySelector('[data-time-form="counted"]');
    form.elements.start.value = '2026-12-01'; form.elements.end.value = '2026-12-02';
    form.dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(h.api.state().counted.preset, 'custom');
    assert.equal(h.api.state().visited.preset, 'all');
    assert.match(h.api.countLabel(), /2026-12-01/);
    assert.equal(doc.querySelectorAll('.canvas-search-filter-time .canvas-search-filter-presets').length, 5);
  } finally { h.close(); }
});

test('JSON item metadata keeps zero interval counts from the captured snapshot', () => {
  const h = harness();
  try {
    h.load(['extractSearchItemMetadataSnapshot', 'attachSearchMetaToJsonPayloadItem']);
    Object.assign(h.context, {
      extractSearchItemLocationsSummary: () => [], extractSearchItemPathSummary: () => '',
      getBookmarkItemCreationTime: () => ({ timestamp: 0, text: '' }),
      formatCanvasLastVisitTime: () => 'latest',
    });
    const entry = item('zero', 0);
    h.stats.set(entry.url, { visitCount: 999, lastVisitTime: 100 });
    const frozenIndex = { urlMap: new Map([[entry.url, { visitCount: 0, lastVisitTime: 100 }]]) };
    h.window.HistoryStatsService = { getBookmarkStatsFromIndex: (entry, index) => index.urlMap.get(entry.url) };
    const snapshot = { visitIndex: frozenIndex, visitCountRange: { start: 10, end: 20 } };
    const payload = {};
    h.context.attachSearchMetaToJsonPayloadItem(payload, entry, true, new Set(['visitCount']), snapshot);
    assert.equal(payload.searchMeta.visitCount, 0);
    assert.equal(payload.searchMeta.visitCountRange, undefined, 'shared periods are not duplicated on each item');
  } finally { h.close(); }
});

test('warm lifetime stats still wait for the count projection before rendering', async () => {
  const h = harness();
  try {
    const search = prepareSearchPipeline(h, [item('a', 10)]);
    let resolve, ready = false;
    const pending = new Promise(done => { resolve = done; });
    h.window.HistoryStatsService = {
      isCacheReady: () => true, ensureHistoryStatsIndex: async () => {},
      getCachedVisitWindow: () => ready ? { urlMap: new Map() } : null,
      ensureVisitWindow: () => pending,
    };
    h.api.state().counted = { preset: '7' };
    search();
    assert.equal(h.ui._awaitingHistoryStatsRender, true);
    ready = true; resolve(); await pending; await new Promise(done => setImmediate(done));
    assert.equal(h.ui._awaitingHistoryStatsRender, false);
    assert.equal(h.context.calls.at(-1).options.source, 'history-cache');
  } finally { h.close(); }
});

test('all custom date editors default to this year and today, with Chinese and English segment order', () => {
  const h = harness();
  try {
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const doc = h.window.document;
    doc.getElementById('panel').innerHTML = h.api.buttonHtml();
    for (const lang of ['zh_CN', 'en']) {
      h.context.getCurrentLangSafe = () => lang;
      for (const key of ['created', 'visited', 'counted']) {
        doc.querySelector('.canvas-search-filter-btn').click();
        const anyTime = lang === 'en' ? 'Any' : '不限';
        const lifetime = lang === 'en' ? 'Lifetime' : '累计';
        assert.equal(doc.querySelector(`[data-time-key="${key}"][data-preset="all"]`).textContent, key === 'counted' ? lifetime : anyTime);
        if (key !== 'counted') assert.ok(h.api.dateLabel(key, key).includes(anyTime));
        assert.equal(doc.querySelector('[data-space-preset="all"]').textContent, lang === 'en' ? 'All' : '全部');
        doc.querySelector(`[data-time-key="${key}"][data-preset="custom"]`).click();
        const form = doc.querySelector(`[data-time-form="${key}"]`);
        assert.equal(form.elements.end.value, iso);
        assert.equal(form.elements.start.value, '');
        assert.equal(form.elements['start-year'].value, String(today.getFullYear()));
        assert.equal(form.elements['start-month'].value, '');
        assert.deepEqual(Array.from(form.querySelectorAll('[data-date-name="start"] [data-date-part]'), x => x.dataset.datePart), lang === 'zh_CN' ? ['year', 'month', 'day'] : ['month', 'day', 'year']);
        form.elements['start-month'].value = '1'; form.elements['start-day'].value = '2';
        form.elements['start-day'].dispatchEvent(new h.window.Event('input', { bubbles: true }));
        assert.equal(form.elements.start.value, `${today.getFullYear()}-01-02`);
        doc.querySelector('[data-filter-action="cancel"]').click();
        assert.equal(h.api.state()[key].preset, key === 'counted' ? '30' : 'all');
        h.api.close();
      }
    }
  } finally { h.close(); }
});

test('an open filter stays aligned to the replacement toolbar anchor after a status render', () => {
  const h = harness();
  try {
    let pending;
    h.window.requestAnimationFrame = callback => { pending = callback; return 1; };
    h.window.cancelAnimationFrame = () => {};
    const panel = h.window.document.getElementById('panel');
    panel.innerHTML = h.api.buttonHtml();
    panel.querySelector('button').getBoundingClientRect = () => ({ right: 800, top: 40, bottom: 68 });
    panel.querySelector('button').click();
    const popover = h.window.document.getElementById('canvasSearchFilterPopover');
    const before = popover.style.left;
    panel.innerHTML = h.api.buttonHtml() + '<div class="search-result-empty">Long statistics explanation</div>';
    panel.querySelector('button').getBoundingClientRect = () => ({ right: 800, top: 40, bottom: 68 });
    h.api.reposition(); pending();
    assert.equal(popover.style.left, before);
    assert.equal(popover.hidden, false);
  } finally { h.close(); }
});


test('visit counts select ledger date labels across timezones and DST while visit filters retain local midnight', () => {
  const h = harness(), previous = process.env.TZ;
  try {
    for (const timezone of ['Asia/Shanghai', 'America/New_York', 'UTC']) {
      process.env.TZ = timezone;
      const value = { preset: 'custom', start: '2026-03-08', end: '2026-03-08' };
      const counted = h.api.countRange(value);
      assert.equal(counted.start, Date.UTC(2026, 2, 8));
      assert.equal(counted.end, Date.UTC(2026, 2, 9));
      const week = h.api.countRange({ preset: '7' }, new Date(2026, 2, 10, 12));
      assert.equal(week.end - week.start, 7 * 86400000);
      assert.equal(week.start, Date.UTC(2026, 2, 4));
      assert.equal(h.api.range(value).start, +new Date(2026, 2, 8));
    }
    const message = h.api.statsErrorMessage('visit-window-out-of-range', { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2), earliest: Date.UTC(2026, 1, 1) });
    assert.match(message, /2026-02-01/);
    assert.match(message, /近7天、近30天或近90天/);
  } finally { h.close(); if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('Tabulator may mutate initialSort and setSort descriptors without corrupting filters or exports', () => {
  const h = harness();
  try {
    Object.assign(h.api.state(), { sort: 'table', tableField: 'title', tableSorters: [{ column: 'title', dir: 'asc' }, { column: 'visitCount', dir: 'desc' }] });
    h.api.begin('#', 'system');
    const before = h.api.signature();
    const mutate = descriptors => {
      const table = { options: { initialSort: descriptors } };
      for (const descriptor of descriptors) descriptor.column = { table, getField: () => 'title' };
    };
    mutate(h.api.tableSort());
    h.api.syncTable({ getSorters: () => [], setSort: mutate });
    assert.equal(h.api.signature(), before);
    assert.equal(h.api.snapshot().state.tableSorters[0].column, 'title');
    assert.equal(h.api.tableSort()[1].column, 'visitCount');
    assert.equal(h.api.needsStats(), true);
  } finally { h.close(); }
});

function prepareBrowsePipeline(h, data) {
  const search = prepareSearchPipeline(h, data);
  Object.assign(h.context, {
    TAG_BROWSER_ROOT_QUERIES: new Set(['#', '{#}']), NOTE_BROWSER_ROOT_QUERIES: new Set(['*', '{*}']),
    tempSectionBubbleEl: null,
    normalizeTagBrowseColor: x => x, normalizeNoteBrowseColor: x => x,
    getCanvasBookmarkTagsForSearchCached: x => x.tags || [],
    getCanvasBookmarkNoteSearchState: x => ({ note: x.note || '', color: x.noteColor }),
    buildCanvasTagBrowseRootModel: list => list, buildCanvasNoteBrowseRootModel: list => list,
    renderCanvasTagBrowseRootPanel: list => { h.ui.rootItems = list; },
    renderCanvasNoteBrowseRootPanel: list => { h.ui.rootItems = list; },
    isItemInAreaSearchScope: (entry, scope) => entry.sectionId === scope.id,
    searchCanvasAndRender: (query, options) => h.context._searchCanvasAndRenderImpl(query, options),
  });
  h.load(['normalizeTagBrowseRootQuery', 'normalizeNoteBrowseRootQuery', 'isTagBrowseRootQuery', 'isNoteBrowseRootQuery',
    'tagMatchesBrowseDetail', 'noteMatchesBrowseDetail', 'getCanvasBookmarkBrowseScopedSource',
    'getCanvasBookmarkBrowseScopeForFiltering', 'getCanvasBookmarkBrowseScopeCacheKey', 'handleSearchResultsPanelClick']);
  return search;
}

test('yellow tag and note detail intersect creation and last-visited dates; empty results can return under selection mode', () => {
  for (const query of ['#', '*']) {
    const h = harness();
    try {
      const now = Date.now(), old = now - 40 * 86400000;
      const data = [item('keep', now), item('old-created', old), item('old-visit', now), item('other-color', now), item('other-scope', now, { sectionId: 'other' })];
      for (const entry of data) {
        entry.tags = [{ color: entry.id === 'other-color' ? 'blue' : 'yellow' }];
        entry.note = 'note'; entry.noteColor = entry.tags[0].color;
        h.stats.set(entry.url, { visitCount: 1, lastVisitTime: entry.id === 'old-visit' ? old : now });
      }
      const search = prepareBrowsePipeline(h, data);
      h.window.HistoryStatsService = { isCacheReady: () => true };
      h.ui.areaSearchScope = { kind: 'temp', id: 'pinned' };
      Object.assign(h.api.state(), { created: { preset: '7' }, visited: { preset: '7' } });
      const detailKey = query === '#' ? 'tagBrowseDetail' : 'noteBrowseDetail';
      h.ui[detailKey] = { active: true, kind: 'color', color: 'yellow', showBookmarks: true };
      search(query);
      assert.deepEqual(ids(h.ui.resultAll), ['keep']);
      h.api.state().created = { preset: 'custom', start: '2099-01-01', end: '2099-01-01' };
      search(query);
      assert.equal(h.ui.resultAll.length, 0);
      assert.equal(h.ui.renderOptions.emptyText, '无结果');
      const panel = h.window.document.getElementById('panel');
      panel.classList.add('search-results-panel'); panel.dataset.panelType = 'results';
      panel.innerHTML = '<button class="canvas-tag-browse-back-btn">Back</button>';
      h.context.isCanvasSearchSelectionModeActive = () => true;
      h.context.handleSearchResultsPanelClick({ target: panel.firstChild, preventDefault() {}, stopPropagation() {} });
      assert.deepEqual(ids(h.ui.rootItems), ['keep', 'old-created', 'old-visit', 'other-color']);
      assert.equal(h.api.state().created.preset, 'custom', 'back preserves result conditions');
      assert.equal(h.api.needsStats(), false, 'root navigation does not wait for history');
      h.ui[detailKey] = { active: true, kind: 'color', color: 'yellow', showBookmarks: true };
      search(query);
      assert.equal(h.ui.resultAll.length, 0, 'reentering detail restores its conditions');
    } finally { h.close(); }
  }
});

test('tag and note root dispatch still works with an empty bookmark index and unavailable history', () => {
  for (const query of ['#', '*']) {
    const h = harness();
    try {
      const search = prepareBrowsePipeline(h, []);
      h.api.state().visited = { preset: '7' };
      h.api.state().counted = { preset: '7' };
      search(query);
      assert.equal(h.ui.rootItems.length, 0);
      assert.equal(h.ui._historyStatsUnavailable, false);
      assert.equal(h.api.countBounds(), null);
    } finally { h.close(); }
  }
});

test('hot command respects both date predicates and uses the selected daily count index', () => {
  const h = harness();
  try {
    const now = Date.now(), old = now - 40 * 86400000;
    const data = [item('hot', now), item('zero', now), item('old-created', old), item('old-visit', now)];
    const search = prepareSearchPipeline(h, data);
    const countIndex = { urlMap: new Map(data.map(entry => [entry.url, { visitCount: entry.id === 'zero' ? 0 : 3, lastVisitTime: entry.id === 'old-visit' ? old : now }])) };
    h.window.HistoryStatsService = { isCacheReady: () => true, getCachedVisitWindow: () => countIndex,
      getBookmarkStatsFromIndex: (entry, index) => { assert.equal(index, countIndex); return index.urlMap.get(entry.url); } };
    Object.assign(h.context, { canvasBookmarkVisitStatsCache: new WeakMap(), canvasBookmarkActiveTimestampCache: new WeakMap(),
      classifyAndApplyAutoSearchModeForQuery: () => ({ isClickSearch: true }), getCanvasClickSearchNeedle: () => '' });
    h.load(['invalidateCanvasBookmarkVisitStatsCache', 'getCanvasBookmarkVisitStats']);
    Object.assign(h.api.state(), { created: { preset: '7' }, visited: { preset: '7' }, counted: { preset: '7' } });
    search('@热度');
    assert.deepEqual(ids(h.ui.resultAll), ['hot']);
    assert.equal(h.api.sortResults(h.ui.resultAll)[0].id, 'hot');
  } finally { h.close(); }
});

test('folder group heat aggregates the chosen count window rather than lifetime', () => {
  const h = harness();
  try {
    const period = { urlMap: new Map() };
    h.api.state().counted = { preset: '7' };
    h.api.begin('@热度', 'input');
    h.window.HistoryStatsService = { getCachedVisitWindow: () => period, extractLeafBookmarks: entry => entry.children,
      computeFolderAggregatedStats: (leaves, index) => { assert.equal(index, period); assert.equal(leaves.length, 1); return { totalVisits: 2, lastVisitTime: 10 }; } };
    Object.assign(h.context, { getBookmarkItemParentPathForSearchScope: () => '', getCanvasBookmarkSearchOrderValue: () => 0 });
    h.load(['buildCanvasBookmarkGroupModel']);
    const folder = item('folder', 1, { nodeType: 'folder', children: [item('child', 1)] });
    const groups = h.context.buildCanvasBookmarkGroupModel([{ item: folder, s: 100 }], { isClickSearch: true });
    assert.equal(groups[0].header.visitCount, 2);
  } finally { h.close(); }
});

test('count periods reject missing, empty and zero counts before aggregation and restore candidates for Lifetime', () => {
  const h = harness();
  try {
    const data = ['missing', 'null', 'empty', 'zero', 'visited'].map(id => item(id, 1));
    h.stats.set(data[0].url, {});
    h.stats.set(data[1].url, { visitCount: null });
    h.stats.set(data[2].url, { visitCount: '' });
    h.stats.set(data[3].url, { visitCount: 0 });
    h.stats.set(data[4].url, { visitCount: 2, lastVisitTime: Date.now() });
    for (const period of [{ preset: '7' }, { preset: '30' }, { preset: '90' }, { preset: 'custom', start: '2026-12-01', end: '2026-12-05' }]) {
      h.api.state().counted = period;
      h.api.begin('#yellow', 'filter');
      assert.deepEqual(ids(h.api.filterIndex(data)), ['visited']);
      assert.deepEqual(ids(h.api.domainIndex(data)), ['visited']);
    }
    h.api.state().counted = { preset: 'all' };
    h.api.begin('', 'filter');
    assert.equal(h.api.filterIndex(data).length, 5);
  } finally { h.close(); }
});

test('folder export captures the visit period and excludes descendants with no visits after live filters change', () => {
  const h = harness();
  try {
    const data = [item('visited', 1), item('zero', 1), item('missing', 1)];
    const index = { urlMap: new Map([[data[0].url, { visitCount: 2 }], [data[1].url, { visitCount: 0 }]]) };
    h.window.HistoryStatsService = {
      getCachedVisitWindow: () => index,
      getBookmarkStatsFromIndex: (entry, captured) => { assert.equal(captured, index); return captured.urlMap.get(entry.url); },
    };
    h.api.state().counted = { preset: '7' };
    h.api.begin('', 'filter');
    const frozen = h.api.snapshot();
    h.api.state().counted = { preset: 'all' };
    h.api.begin('', 'filter');
    const tree = { id: 'root', children: [{ id: 'nested', children: data }] };
    const pruned = h.api.pruneTree(tree, { source: 'temporary', sectionId: 'pinned' }, null, frozen);
    assert.deepEqual(ids(pruned.children[0].children), ['visited']);
    assert.equal(tree.children[0].children.length, 3);
    assert.equal(h.api.pruneTree(tree, { source: 'temporary' }).children[0].children.length, 3);
  } finally { h.close(); }
});

test('clearing a command query closes empty results and restores suggestions without rendering domains', () => {
  const h = harness();
  try {
    const data = [item('bm', 10)];
    h.stats.set(data[0].url, { visitCount: 5, lastVisitTime: 20 });
    let domainCalls = 0;
    Object.assign(h.context, {
      activeSearchRenderDb: null, i18n: {}, navigator: { language: 'zh_CN' },
      classifyAndApplyAutoSearchModeForQuery: q => ({ isTimeSearch: false, isClickSearch: /^@热度/.test(q), isHistorySearch: false }),
      getCanvasClickSearchNeedle: () => '',
      buildCanvasSearchDb: () => ({ itemById: new Map([['bm', data[0]]]), bookmarkIndex: data, structureIndex: [], descriptionIndex: [] }),
      createCanvasSearchQueryContext: () => ({}),
      renderCanvasSearchResults: results => { h.ui.resultAll = results; domainCalls++; },
      renderSearchResultsPanel: results => { h.ui.resultAll = results; },
      isTagBrowseRootQuery: () => false, isNoteBrowseRootQuery: () => false, isTimeBrowseRootQuery: () => false,
      isCanvasTagSearchQuery: () => false, isCanvasNoteSearchQuery: () => false,
      clearCanvasSearchHighlight: () => {}, refreshCanvasAnchorSearchItems: () => {},
      getCanvasScopePriorityForItem: () => 0, getPreferredSearchResultIndexByScope: () => -1,
      shouldSkipCanvasSearchCandidateForQuery: () => false, getCanvasSearchItemSortTier: () => 4,
      buildCanvasBookmarkGroupModel: pairs => pairs,
      buildCanvasBookmarkGroupedResultsFromModel: pairs => pairs.map(pair => pair.item),
      compareCanvasBookmarkScoredPairs: () => 0,
      scoreCanvasSearchItem: () => -Infinity,
      hideSearchResultsPanel: () => { h.ui.hidden = true; },
      isSearchHistoryEnabled: () => true, getSearchHistoryList: () => ['@热度'],
      normalizeSearchHistoryMode: () => 'bookmark',
    });
    h.load(['_searchCanvasAndRenderImpl', 'shouldShowEmptyQuerySuggestions']);
    h.window.document.getElementById('searchInput').value = '@热度';
    h.context._searchCanvasAndRenderImpl('@热度', { source: 'input' });
    assert.equal(h.api.active(), true);
    assert.equal(domainCalls, 1);
    h.window.document.getElementById('searchInput').value = '';
    h.context._searchCanvasAndRenderImpl('', { source: 'input' });
    assert.equal(h.ui.hidden, true);
    assert.equal(h.api.active(), false);
    assert.equal(h.api.state().sort, 'default');
    assert.equal(domainCalls, 1, 'clearing @热度 must not fall through to renderCanvasSearchResults');
    assert.equal(h.context.shouldShowEmptyQuerySuggestions(), true);
  } finally { h.close(); }
});

test('command queries preserve and restore prior manual table sorting unless overridden mid-command', async () => {
  const h = harness();
  try {
    const container = h.window.document.getElementById('panel');
    container.innerHTML = '<div class="tabulator-col tabulator-sortable"><span>Title</span></div>';
    let sorters = [{ field: 'title', dir: 'asc' }, { field: 'visitCount', dir: 'desc' }];
    const table = { getSorters: () => sorters, setSort: values => { sorters = values.map(x => ({ field: x.column, dir: x.dir })); }, clearSort: () => { sorters = []; } };
    h.context.canvasSearchTabulatorInstance = table;
    h.api.bindTable(table, container);
    container.querySelector('span').click();
    await new Promise(resolve => h.window.setTimeout(resolve, 5));
    const plainSort = () => Array.from(h.api.tableSort(), x => ({ ...x }));
    assert.deepEqual(plainSort(), [{ column: 'title', dir: 'asc' }, { column: 'visitCount', dir: 'desc' }]);

    h.api.begin('@热度', 'input');
    assert.equal(h.api.state().sort, 'visitCount');
    assert.equal(h.api.state().commandSort, true);
    h.api.begin('@最近', 'input');
    assert.equal(h.api.state().sort, 'lastVisitTime');
    h.api.begin('ai', 'input');
    assert.equal(h.api.state().sort, 'table');
    assert.equal(h.api.state().manualSort, true);
    assert.deepEqual(plainSort(), [{ column: 'title', dir: 'asc' }, { column: 'visitCount', dir: 'desc' }]);

    h.api.begin('@创建', 'input');
    sorters = [{ field: 'url', dir: 'desc' }];
    container.querySelector('span').click();
    await new Promise(resolve => h.window.setTimeout(resolve, 5));
    h.api.begin('ai', 'input');
    assert.deepEqual(plainSort(), [{ column: 'url', dir: 'desc' }]);
  } finally { h.close(); }
});

test('unwrapping and exporting temporary and permanent folders prunes excluded children and keeps folder structure', async () => {
  const h = harness();
  try {
    const keptDate = +new Date(2026, 11, 5, 12);
    const droppedDate = +new Date(2026, 0, 1, 12);
    const rawTempFolder = {
      id: 'temp-folder-1', sectionId: 'pinned', title: 'Temp Folder', url: '', type: 'folder',
      children: [
        { id: 't-keep', title: 'Keep Temp', url: 'https://keep-temp.example/', type: 'bookmark', dateAdded: keptDate, children: [] },
        { id: 't-drop', title: 'Drop Temp', url: 'https://drop-temp.example/', type: 'bookmark', dateAdded: droppedDate, children: [] },
      ],
    };
    const rawPermFolder = {
      id: 'perm-folder-1', parentId: '1', index: 0, title: 'Perm Folder', dateAdded: keptDate,
      children: [
        { id: 'p-keep', parentId: 'perm-folder-1', title: 'Keep Perm', url: 'https://keep-perm.example/', dateAdded: keptDate },
        { id: 'p-drop', parentId: 'perm-folder-1', title: 'Drop Perm', url: 'https://drop-perm.example/', dateAdded: droppedDate },
      ],
    };
    const tempSearchFolder = { id: 'temp-folder-1', type: 'bookmark-item', source: 'temporary', nodeType: 'folder', sectionId: 'pinned', title: 'Temp Folder', url: '', dateAdded: keptDate, rawItem: rawTempFolder };
    const permSearchFolder = { id: 'perm-folder-1', type: 'bookmark-item', source: 'permanent', nodeType: 'folder', title: 'Perm Folder', url: '', dateAdded: keptDate, rawItem: rawPermFolder };
    const tempGroup = { id: 'FOLDER::temp folder', type: 'bookmark-group', nodeType: 'folder', title: 'Temp Folder', rawItem: rawTempFolder, targetItems: [tempSearchFolder] };
    const permGroup = { id: 'FOLDER::perm folder', type: 'bookmark-group', nodeType: 'folder', title: 'Perm Folder', rawItem: rawPermFolder, targetItems: [permSearchFolder] };
    const tempTableRow = { id: tempGroup.id, index: 0, type: 'bookmark-group', rawItem: tempGroup, targetItems: tempGroup.targetItems };
    const permTableRow = { id: permGroup.id, index: 1, type: 'bookmark-group', rawItem: permGroup, targetItems: permGroup.targetItems };

    h.window.CanvasModule = {
      CanvasState: { tempSections: [{ id: 'pinned', items: [rawTempFolder] }] },
      createEmptyTempSection: () => 'created-sec',
      temp: {
        getSection: () => ({}),
        extractPayload: (sectionId, itemIds) => itemIds.map(id => id === 'temp-folder-1' ? JSON.parse(JSON.stringify(rawTempFolder)) : null).filter(Boolean),
        insertFromPayload: (_secId, _parentId, items) => { h.insertedPayload = items; },
      },
    };
    Object.assign(h.context, {
      cachedCurrentTree: [{ id: '0', title: '', children: [rawPermFolder] }],
      TEMP_SECTION_BUILD_YIELD_EVERY: 50, yieldToMainThread: async () => {},
      NOTE_COLOR_DEFAULT: 'yellow',
      getSearchExportJsonMode: () => 'native', getSearchExportJsonFieldsSet: () => new Set(),
      getSearchExportSnapshot: () => ({ pinned: h.pins, permanentCopies: [], scope: null }),
      normalizeCanvasUrlForContentKey: u => String(u || '').toLowerCase(),
      normalizeTagsForPayload: x => Array.isArray(x) ? x : [],
      normalizeNoteMetaForPayload: (note, noteColor) => ({ note: note || '', noteColor: noteColor || 'yellow' }),
      applyNoteMetaToBookmarkPayload: () => {},
      readPermanentNodeTagsCachedForPayload: () => [],
      readPermanentNodeNoteMetaCachedForPayload: () => ({ note: '', noteColor: 'yellow' }),
      isLargeFolderPayload: () => false,
      insertPayloadWithBatches: async (_api, _secId, items) => { h.insertedPayload = items; },
      locateNewlyCreatedTempSection: async () => {},
      getActiveCanvasState: () => h.window.CanvasModule.CanvasState,
      getCurrentViewSafe: () => 'canvas', isTempSectionCreationInProgress: false,
      showCanvasToastSafe: () => {}, getCanvasViewportCenterForTemp: () => ({ x: 0, y: 0 }),
      countTotalBookmarksInPayload: list => list.length,
    });
    h.load([
      'isSearchResultFolderCandidate', 'getBookmarkItemContentKey', 'getBookmarkItemTagNoteVariantKey',
      'unwrapSearchItemsForTempPayload', 'buildPermanentNodeMap', 'buildSearchBookmarkPayload',
      'buildPayloadFromPermanentNode', 'attachSearchMetaToJsonPayloadItem',
      'buildSearchExportFilters', 'buildSearchExportJsonProtocol', 'createTempSectionFromSearchResults',
    ]);
    vm.runInContext('function buildSearchExportJsonProtocolResult(c){return buildSearchExportJsonProtocol(c);}', h.context);

    h.api.state().created = { preset: 'custom', start: '2026-12-05', end: '2026-12-05' };
    h.api.begin('', 'filter');
    const filterSnapshot = h.api.snapshot();
    const same = ['a', 'b'].map(id => ({ source: 'temporary', id, title: 'Same', url: 'https://same.test/' }));
    const merged = [{ type: 'bookmark-group', targetItems: same }];
    assert.equal(h.context.unwrapSearchItemsForTempPayload(merged).length, 1);
    const expanded = h.context.unwrapSearchItemsForTempPayload(merged, { preserveIds: true });
    assert.deepEqual(Array.from(expanded, item => item.id), ['a', 'b']);
    const unwrapped = h.context.unwrapSearchItemsForTempPayload([tempTableRow, permTableRow], { preserveExplicitSelection: true });
    assert.equal(unwrapped.length, 2);

    h.window.CanvasProtocolBridge = {
      readPermanentMainContentFromBcs: async () => ({
        tree: h.context.cachedCurrentTree[0],
        identityMap: ['perm-folder-1', 'p-keep', 'p-drop'].map(id => ({ id, syncId: 'syncId_' + id }))
      })
    };
    const exported = await h.context.buildSearchExportJsonProtocol({ isZh: true, tempItems: unwrapped, metaSourceMap: new WeakMap(), title: 'Export', filterSnapshot });
    const exportedItems = exported.items || exported.bookmarks || [];
    assert.equal(exportedItems.length, 2);
    assert.equal(exportedItems[0].type, 'folder');
    assert.deepEqual(Array.from(exportedItems[0].children, c => c.title), ['Keep Temp']);
    assert.equal(exportedItems[0].id, 'temp-folder-1');
    assert.equal(exportedItems[0].children[0].id, 't-keep');
    assert.equal(exportedItems[1].id, 'syncId_perm-folder-1');
    assert.equal(exportedItems[1].children[0].id, 'syncId_p-keep');
    assert.equal(exportedItems[1].type, 'folder');
    assert.deepEqual(Array.from(exportedItems[1].children, c => c.title), ['Keep Perm']);

    await h.context.createTempSectionFromSearchResults(unwrapped, 'Created', filterSnapshot);
    assert.equal(h.insertedPayload.length, 2);
    assert.equal(h.insertedPayload[0].type, 'folder');
    assert.deepEqual(Array.from(h.insertedPayload[0].children, c => c.title), ['Keep Temp']);
    assert.equal(h.insertedPayload[1].type, 'folder');
    assert.deepEqual(Array.from(h.insertedPayload[1].children, c => c.title), ['Keep Perm']);
  } finally { h.close(); }
});

test('custom date draft survives toggling pinned and other time presets, but clears on cancel or close', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    doc.getElementById('panel').innerHTML = h.api.buttonHtml();
    doc.querySelector('.canvas-search-filter-btn').click();
    doc.querySelector('[data-time-key="created"][data-preset="custom"]').click();
    let form = doc.querySelector('[data-time-form="created"]');
    form.elements['start-month'].value = '11';
    form.elements['start-month'].dispatchEvent(new h.window.Event('input', { bubbles: true }));
    form.elements['start-day'].value = '01';
    form.elements['start-day'].dispatchEvent(new h.window.Event('input', { bubbles: true }));

    const pinInput = doc.querySelector('[name="onlyPinned"]');
    pinInput.checked = true;
    pinInput.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    form = doc.querySelector('[data-time-form="created"]');
    assert.ok(form, 'custom date form remains open after toggling pinned');
    assert.equal(form.elements['start-month'].value, '11');
    assert.equal(form.elements['start-day'].value, '01');

    doc.querySelector('[data-time-key="visited"][data-preset="7"]').click();
    form = doc.querySelector('[data-time-form="created"]');
    assert.ok(form, 'custom date form remains open after choosing preset in another group');
    assert.equal(form.elements['start-month'].value, '11');

    form.querySelector('[data-filter-action="cancel"]').click();
    assert.equal(doc.querySelector('[data-time-form="created"]'), null);
    doc.querySelector('[data-time-key="created"][data-preset="custom"]').click();
    assert.equal(doc.querySelector('[data-time-form="created"]').elements['start-month'].value, '');
  } finally { h.close(); }
});

test('permanent copy filtering stays intact across fullscreen scope, domain child rows, table fallback and export details', () => {
  const h = harness();
  try {
    Object.assign(h.context, {
      getPermanentCopyShellsForSearch: () => [{ copyId: 'copy-b', displayIndex: 2 }, { copyId: 'copy-c', displayIndex: 3 }],
      isDomainGroupCollapsed: () => false,
      normalizeNoteForSearch: x => String(x || ''),
      normalizeNoteColorForSearch: x => String(x || 'yellow'),
      ensureDomainCacheForQuery: () => ({
        groupLevel: 'root',
        results: [{ id: 'domain:example.com', type: 'domain-group', domain: 'example.com', title: 'example.com', count: 1 }],
        map: new Map([['example.com', { items: [{ id: 'bm-1', title: 'Example', url: 'https://example.com/', source: 'permanent', copyId: 'copy-b', _searchAllowedCopyIds: ['copy-b'], matched: true }] }]]),
      }),
      getBookmarkItemCreationTime: () => ({ timestamp: 0, text: '', dateOnly: '' }),
      getItemOrFolderTimestamp: () => 0,
      formatCanvasLastVisitTime: () => '',
      isCanvasCardGroupSearchResult: () => false,
      isSpecialTempSectionItem: () => false,
      fullscreenScope: null,
    });
    h.load([
      'formatPermanentCopyAlphaLabel',
      'formatSearchLocationText',
      'getCanvasFullscreenAreaSearchScopeFromElement',
      'buildCanvasDomainDisplayResultsForQuery',
      'buildCanvasTabulatorData',
      'extractSearchItemLocationDetails',
      'extractSearchItemLocationsSummary',
    ]);

    const copyEl = h.window.document.createElement('div');
    copyEl.className = 'permanent-bookmark-section permanent-section-copy';
    copyEl.setAttribute('data-permanent-section-copy-id', 'copy-b');
    const copyScope = h.context.getCanvasFullscreenAreaSearchScopeFromElement(copyEl);
    assert.deepEqual(Array.from(copyScope.memberIds), ['copy-b', 'permanent-section-copy-copy-b']);
    assert.equal(copyScope.copyId, 'copy-b');

    const domainRows = h.context.buildCanvasDomainDisplayResultsForQuery('ex');
    const childRow = domainRows.find(r => r.domainChild);
    assert.deepEqual(Array.from(childRow._searchAllowedCopyIds), ['copy-b']);

    const tableRows = h.context.buildCanvasTabulatorData([childRow], 'ex', { isZh: true });
    assert.deepEqual(Array.from(tableRows[0].locations, l => l.copyId), ['copy-b']);

    const exportSnap = {
      pinned: { permanentMain: true, permanentCopies: new Set(['copy-b']), tempSections: new Set() },
      permanentCopies: [{ copyId: 'copy-b', label: '#B' }, { copyId: 'copy-c', label: '#C' }],
      scope: null,
    };
    const filteredGroup = { id: 'g1', source: 'permanent', locations: [{ source: 'permanent', copyId: null, label: '#A', title: '永久栏目 #A' }] };
    assert.deepEqual(Array.from(h.context.extractSearchItemLocationDetails(filteredGroup, exportSnap), d => d.copyId), [null]);
    assert.deepEqual(Array.from(h.context.extractSearchItemLocationDetails(childRow, exportSnap), d => d.copyId), ['copy-b']);
  } finally { h.close(); }
});

test('grid and table comparators produce identical natural title ordering', () => {
  const h = harness();
  try {
    h.load(['extractNaturalSortKey', 'compareCanvasSearchNaturalText', 'compareCanvasSearchNaturalPath', 'compareCanvasSearchFieldValues']);
    const rows = [
      item('quote', 1, { title: '"Agents Plugins" by OpenAI' }),
      item('paren', 1, { title: '(1) AI at Meta' }),
      item('bracket', 1, { title: '[Tag] Alpha' }),
      item('plain', 1, { title: 'Beta Guide' }),
    ];
    Object.assign(h.api.state(), { sort: 'table', dir: 'asc', manualSort: true, tableSorters: [{ column: 'title', dir: 'asc' }], tableField: 'title' });
    const gridAsc = ids(h.api.sortResults(rows));
    const tabAsc = rows.slice().sort((a, b) => h.context.compareCanvasSearchNaturalText(a.title, b.title, 'asc')).map(r => r.id);
    assert.deepEqual(gridAsc, tabAsc);

    Object.assign(h.api.state(), { sort: 'table', dir: 'desc', manualSort: true, tableSorters: [{ column: 'title', dir: 'desc' }], tableField: 'title' });
    const gridDesc = ids(h.api.sortResults(rows));
    const tabDesc = rows.slice().sort((a, b) => -h.context.compareCanvasSearchNaturalText(a.title, b.title, 'desc')).map(r => r.id);
    assert.deepEqual(gridDesc, tabDesc);
  } finally { h.close(); }
});

test('grid and actual table column sorters agree on paths, tags, notes and URLs in both directions', () => {
  const h = sortingHarness();
  try {
    const tag = text => ({ color: 'blue', text });
    const cases = [
      { field: 'path', values: ['Root', 'Folder 2', 'Folder 2 > Child 2', 'Folder 2 > Child 10', 'Folder 10', '★ Other'],
        asc: [0, 1, 2, 3, 4, 5], desc: [4, 3, 2, 1, 5, 0] },
      { field: 'tags', values: [[], [tag('Tag 2')], [tag('Tag 10')], [tag('★ Tag')], [tag('Alpha'), tag('Beta')]],
        asc: [0, 1, 2, 3, 4], desc: [4, 2, 1, 3, 0] },
      { field: 'note', values: ['', { note: '[Tag] Alpha', color: 'blue' }, 'Note 2', 'Note 10', '★ Note'],
        asc: [0, 2, 3, 1, 4], desc: [1, 3, 2, 4, 0] },
      { field: 'url', values: ['', 'https://www.site2.example/', 'http://site10.example/', 'https://alpha.example/'],
        asc: [3, 1, 2, 0], desc: [2, 1, 3, 0] },
    ];
    for (const { field, values, asc, desc } of cases) {
      const rows = values.map((value, index) => item(`row-${index}`, 1, { [field]: value }));
      const before = JSON.stringify(rows);
      for (const dir of ['asc', 'desc']) {
        const expected = (dir === 'asc' ? asc : desc).map(index => `row-${index}`);
        const sorted = h.sort(rows.slice().reverse(), [{ column: field, dir }]);
        assert.deepEqual(sorted.table, expected, `table ${field} ${dir}`);
        assert.deepEqual(sorted.grid, expected, `grid ${field} ${dir}`);
      }
      assert.equal(JSON.stringify(rows), before, `${field} leaves the source index untouched`);
    }
  } finally { h.close(); }
});

test('multi-column ordering includes candidates beyond the first 50 rows', () => {
  const h = sortingHarness();
  try {
    const rows = [];
    const expected = [];
    for (let folder = 1; folder <= 25; folder++) {
      rows.push(
        item(`low-${folder}`, 1, { path: `Folder ${folder}`, title: 'Entry 1', visitCount: 3 }),
        item(`two-${folder}`, 1, { path: `Folder ${folder}`, title: 'Entry 2', visitCount: 1 }),
        item(`high-${folder}`, 1, { path: `Folder ${folder}`, title: 'Entry 1', visitCount: 9 })
      );
      expected.push(`high-${folder}`, `low-${folder}`, `two-${folder}`);
    }
    rows.reverse();
    const sorted = h.sort(rows, [
      { column: 'path', dir: 'asc' },
      { column: 'title', dir: 'asc' },
      { column: 'visitCount', dir: 'desc' },
    ]);
    assert.deepEqual(sorted.table, expected);
    assert.deepEqual(sorted.grid, expected);
    assert.equal(rows.slice(0, 50).some(row => row.id === expected[0]), false);

    // Exercise the real table feed: it must receive the global ordering before
    // taking its initial 50-row page, rather than sort an already truncated page.
    const container = h.window.document.getElementById('panel');
    container.innerHTML = '<div class="tabulator-tableholder"></div>';
    const instance = { initialized: true, options: { layout: 'fitData' }, getSorters: () => h.api.tableSort().map(s => ({ field: s.column, dir: s.dir })) };
    let initialRows, remaining;
    Object.assign(h.context, {
      canvasSearchTabulatorInstance: null,
      canvasSearchTabulatorActiveMode: 'bookmark',
      canvasSearchTabulatorActiveSpecialSortMode: null,
      canvasSearchTabulatorPreSpecialSorts: null,
      isCanvasSearchTabulatorReady: () => !!h.context.canvasSearchTabulatorInstance,
      cancelCanvasSearchTabulatorLazyLoad: () => {},
      initCanvasSearchTabulator: (_container, data) => { initialRows = data; h.context.canvasSearchTabulatorInstance = instance; },
      updateCanvasTabulatorLoadMoreRow: count => { remaining = count; },
      requestAnimationFrame: () => {},
    });
    h.load(['getCanvasTabulatorActiveModeKey', 'getCanvasTabulatorLayoutMode',
      'getCanvasTabulatorPromotedField', 'getCanvasTabulatorColumnSchemaKey', 'feedCanvasSearchTabulatorData']);
    const orderedItems = h.api.sortResults(rows);
    h.context.feedCanvasSearchTabulatorData(container, orderedItems, '', true);
    assert.deepEqual(ids(initialRows), expected.slice(0, 50));
    assert.equal(remaining, 25);
  } finally { h.close(); }
});

test('popover preserves aria-expanded across toolbar rerenders, traps Tab, scopes Escape, restores chip focus and freezes now once', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    const panel = doc.getElementById('panel');
    panel.innerHTML = h.api.buttonHtml();
    panel.querySelector('.canvas-search-filter-btn').click();
    assert.equal(panel.querySelector('.canvas-search-filter-btn').getAttribute('aria-expanded'), 'true');
    assert.ok(doc.querySelector('.canvas-search-filter-presets[role="radiogroup"]'));
    assert.equal(doc.querySelector('[data-time-key="created"][data-preset="all"]').getAttribute('role'), 'radio');
    assert.equal(doc.querySelector('[data-time-key="created"][data-preset="all"]').getAttribute('aria-checked'), 'true');

    panel.innerHTML = h.api.buttonHtml();
    assert.equal(panel.querySelector('.canvas-search-filter-btn').getAttribute('aria-expanded'), 'true', 'async toolbar rebuild keeps aria-expanded true');

    const pop = doc.getElementById('canvasSearchFilterPopover');
    const focusables = Array.from(pop.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([type="hidden"])'));
    focusables.at(-1).focus();
    doc.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(doc.activeElement, focusables[0]);

    const searchInput = doc.getElementById('searchInput');
    searchInput.focus();
    doc.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(pop.hidden, false, 'Escape in searchInput does not close open filter popover');

    focusables[0].focus();
    doc.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(pop.hidden, true);

    Object.assign(h.api.state(), { onlyPinned: true, created: { preset: '7' } });
    h.context.searchCanvasAndRender = () => {
      panel.innerHTML = h.api.buttonHtml() + h.api.chipsHtml();
    };
    panel.innerHTML = h.api.buttonHtml() + h.api.chipsHtml();
    const firstChip = panel.querySelector('[data-clear-search-filter="onlyPinned"]');
    firstChip.focus();
    firstChip.click();
    assert.equal(doc.activeElement, panel.querySelector('[data-clear-search-filter="created"]'));
    doc.activeElement.click();
    assert.equal(doc.activeElement, panel.querySelector('.canvas-search-filter-btn'));

    let dateReads = 0;
    const RealDate = h.context.Date;
    const timestamps = [
      +new RealDate(2026, 11, 5, 23, 59, 59, 999),
      +new RealDate(2026, 11, 6, 0, 0, 0, 1),
      +new RealDate(2026, 11, 6, 0, 0, 0, 2),
    ];
    function MockDate(...args) {
      if (!(this instanceof MockDate)) return RealDate();
      if (args.length === 0) return new RealDate(timestamps[Math.min(dateReads++, timestamps.length - 1)]);
      return new RealDate(...args);
    }
    Object.setPrototypeOf(MockDate, RealDate);
    MockDate.prototype = RealDate.prototype;
    h.context.Date = MockDate;
    Object.assign(h.api.state(), { created: { preset: 'today' }, visited: { preset: 'today' }, counted: { preset: 'today' } });
    const ctx = h.api.begin('', 'filter');
    assert.equal(ctx.created.start, ctx.visited.start, 'created and visited share the same frozen now');
    assert.equal(dateReads, 1, 'begin() samples current Date once');
  } finally { h.close(); }
});

test('wake/duration commands preserve @time and respect English token boundaries', () => {
  const h = harness();
  try {
    const start = source.indexOf('function parseCanvasTrackingQuery('), end = source.indexOf('function isCanvasTimeSearchQuery(', start);
    vm.runInContext(source.slice(start, end), h.context);
    for (const q of ['@唤醒', '{@唤醒}', '@wake', '@wakes alpha']) assert.equal(h.context.isCanvasWakeSearchQuery(q), true);
    for (const q of ['@时长', '{@活跃}', '@active', '@duration alpha']) assert.equal(h.context.isCanvasActiveTimeSearchQuery(q), true);
    for (const q of ['@wakeup', '@activewear', '@durationExtra', '@time', '@时间']) assert.equal(h.context.parseCanvasTrackingQuery(q), null);
    h.api.syncCommand('@时长'); assert.equal(h.api.state().sort, 'activeTime');
    h.api.syncCommand('@唤醒'); assert.equal(h.api.state().sort, 'wakeCount');
    h.api.syncCommand('ordinary'); assert.equal(h.api.state().sort, 'default');
  } finally { h.close(); }
});

test('grid details show visit and tracking statistics, missing values, selected ranges, and command previews', () => {
  const h = harness();
  try {
    h.context.isCanvasTimeSearchQuery = q => q === '@最近';
    h.context.isCanvasClickSearchQuery = q => q === '@热度';
    h.context.isCanvasWakeSearchQuery = q => q === '@唤醒';
    h.context.isCanvasActiveTimeSearchQuery = q => q === '@时长';
    h.context.formatCanvasLastVisitTime = value => value ? '2026-12-01' : '';
    h.context.formatCanvasTrackingTime = value => `${value}ms`;
    h.load(['buildCanvasTrackingDetails', 'formatCanvasSearchVisitCount', 'buildCanvasSearchVisitDetails']);
    const bookmark = item('tracked', Date.now(), { visitCount: 3, lastVisitTime: 100, wakeCount: 0, activeTimeMs: 1200, hasTrackingData: true });
    h.ui.query = '@时长';
    let tracking = h.context.buildCanvasTrackingDetails(bookmark, true, true);
    assert.match(tracking.html, /唤醒次数（近30天）: 0/);
    assert.match(tracking.html, /综合时长（近30天）: 1200ms/);
    assert.equal(tracking.entries.find(entry => entry.type === 'activeTime').matched, true);
    h.ui.query = '@唤醒';
    assert.equal(h.context.buildCanvasTrackingDetails(bookmark, true).entries.find(entry => entry.type === 'wake').matched, true);
    h.ui.query = '@最近';
    let visits = h.context.buildCanvasSearchVisitDetails(bookmark, true);
    assert.match(visits.html, /最近访问: 2026-12-01/);
    assert.match(visits.html, /访问次数（近30天）: 3/);
    assert.equal(visits.entries.find(entry => entry.type === 'lastVisit').matched, true);
    h.ui.query = '@热度';
    assert.equal(h.context.buildCanvasSearchVisitDetails(bookmark, true).entries.find(entry => entry.type === 'visit').matched, true);
    h.api.state().counted = { preset: '7' };
    assert.match(h.context.buildCanvasSearchVisitDetails(bookmark, true).html, /访问次数（近7天）/);
    const missing = item('missing', Date.now(), { hasTrackingData: false });
    tracking = h.context.buildCanvasTrackingDetails(missing, true, true);
    assert.match(tracking.html, /唤醒次数（近30天）: -/);
    assert.match(tracking.html, /综合时长（近30天）: -/);
    visits = h.context.buildCanvasSearchVisitDetails(missing, true);
    assert.match(visits.html, /最近访问: -/);
    assert.match(visits.html, /访问次数（近7天）: -/);
  } finally { h.close(); }
});

test('visit/wake/duration ranges remain independent, intersect at zero, and prune folders without resurrecting leaves', async () => {
  const h = harness();
  try {
    const state = h.api.state(); state.counted={preset:'7'}; state.wakes={preset:'30'};state.activeTime={preset:'90'};
    let received;
    h.window.HistoryStatsService={ensureMetrics:async options=>{received=options;}};
    h.api.begin('query','input');await h.api.prepareStats();
    assert.equal((received.counted.end-received.counted.start)/86400000,7);
    assert.equal((received.wakes.end-received.wakes.start)/86400000,30);
    assert.equal((received.activeTime.end-received.activeTime.start)/86400000,90);
    const a=item('a',Date.now()), b=item('b',Date.now());
    h.stats.set(a.url,{visitCount:1,wakeCount:3,activeTimeMs:0});
    h.stats.set(b.url,{visitCount:1,wakeCount:0,activeTimeMs:3000});
    assert.deepEqual(ids(h.api.filterIndex([a,b])),[]);
    const pruned=h.api.pruneTree({id:'folder',children:[a,b]},a);
    assert.equal(pruned.children.length,0);
    state.counted={preset:'all'};state.wakes={preset:'all'};state.activeTime={preset:'all'};state.sort='wakeCount';state.dir='asc';
    h.api.begin('query','system');
    const missing = item('missing', Date.now());
    assert.deepEqual(ids(h.api.sortResults([missing,a,b])),['b','a','missing'],'recorded zero sorts before positive values; missing remains last');
  } finally { h.close(); }
});

test('highlightSearchKeywords strips @唤醒/@时长/@wakes/@duration/@active command tokens without false-positive marks', () => {
  const h = harness();
  try {
    h.context.escapeHtml ||= s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    vm.runInContext(extract('highlightSearchKeywords'), h.context);
    assert.equal(h.context.highlightSearchKeywords('Active duration wake guide', '@active'), 'Active duration wake guide');
    assert.equal(h.context.highlightSearchKeywords('Active duration wake guide', '{@duration}'), 'Active duration wake guide');
    assert.equal(h.context.highlightSearchKeywords('唤醒与活跃时长统计', '@时长'), '唤醒与活跃时长统计');
    assert.equal(h.context.highlightSearchKeywords('React active hooks', '@wakes react'), '<mark>React</mark> active hooks');
  } finally { h.close(); }
});

test('tracking sorts never build table rows and honor availability on group headers', () => {
  const h = harness();
  try {
    h.context.buildCanvasTabulatorData = () => { assert.fail('metric sort must not construct table rows'); };
    const rows = [item('missing', 1, { hasTrackingData: false }), item('zero', 1, { header: { hasTrackingData: true }, wakeCount: 0, activeTimeMs: 0 }), item('positive', 1, { hasTrackingData: true, wakeCount: 3, activeTimeMs: 30 })];
    for (const sort of ['wakeCount', 'activeTime']) for (const dir of ['asc', 'desc']) {
      Object.assign(h.api.state(), { sort, dir });
      assert.deepEqual(ids(h.api.sortResults(rows)), dir === 'asc' ? ['zero', 'positive', 'missing'] : ['positive', 'zero', 'missing']);
    }
  } finally { h.close(); }
});

test('a historically visited bookmark displays a zero count within the selected window', () => {
  const h = harness();
  try {
    h.context.formatCanvasLastVisitTime = () => 'earlier';
    h.load(['formatCanvasSearchVisitCount', 'buildCanvasSearchVisitDetails']);
    h.api.state().counted = { preset: '7' };
    assert.match(h.context.buildCanvasSearchVisitDetails(item('old', 1, { visitCount: 0, lastVisitTime: 1 }), true).html, /访问次数（近7天）: 0/);
  } finally { h.close(); }
});

test('usage ranges change displayed statistics independently of bookmark inclusion', () => {
  const h = harness();
  try {
    const doc = h.window.document;
    const data = [item('never', 1), item('used', 2)];
    h.stats.set(data[1].url, { visitCount: 1, wakeCount: 0, activeTimeMs: 500 });
    const results = () => { h.api.begin('title', 'filter'); return ids(h.api.filterIndex(data)); };
    const periods = () => Object.values(h.api.metricOptions()).map(value => value && (value.end - value.start) / 86400000);
    assert.deepEqual(results(), ['never', 'used']);
    assert.equal(h.api.active(), false);
    assert.deepEqual(periods(), [30, 30, 30]);
    assert.equal(h.api.pruneTree({ children: data }, data[0]).children.length, 2);
    doc.getElementById('panel').innerHTML = h.api.buttonHtml();
    doc.querySelector('.canvas-search-filter-btn').click();
    doc.querySelector('[data-time-key="counted"][data-preset="7"]').click();
    doc.querySelector('[data-time-key="wakes"][data-preset="90"]').click();
    assert.deepEqual(results(), ['never', 'used']);
    assert.deepEqual(periods(), [7, 90, 30]);
    assert.match(h.api.metricLabel('wakes'), /90/);
    doc.querySelector('[data-positive="counted"]').click();
    assert.deepEqual(results(), ['used']);
    doc.querySelector('[data-time-key="counted"][data-preset="all"]').click();
    assert.deepEqual(results(), ['never', 'used']);
    assert.deepEqual(periods(), [null, 90, 30]);
    assert.match(h.api.countLabel(), /累计/);
    doc.querySelector('[data-filter-action="reset"]').click();
    assert.deepEqual(periods(), [30, 30, 30]);
    assert.equal(h.api.active(), false);
  } finally { h.close(); }
});
