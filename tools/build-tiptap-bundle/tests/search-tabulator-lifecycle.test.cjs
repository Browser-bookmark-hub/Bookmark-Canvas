const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/vendor/tabulator.min.js'), 'utf8');

function setup(t) {
  const errors = [];
  const warnings = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  virtualConsole.on('warn', message => warnings.push(message));
  const { window } = new JSDOM('<div id="table"></div>', {
    runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole
  });
  t.after(() => window.close());
  // Tabulator's virtual renderer requires a visible, non-zero layout.
  for (const prop of ['clientWidth', 'offsetWidth', 'clientHeight', 'offsetHeight']) {
    Object.defineProperty(window.HTMLElement.prototype, prop, { get: () => prop.endsWith('Width') ? 500 : 38 });
  }
  window.eval(source);
  const host = window.document.getElementById('table');
  const clicks = [];
  const built = [];
  function create(name, data = [{ id: 1, name }]) {
    const table = new window.Tabulator(host, {
      data, height: 250, rowHeight: 38, autoResize: false,
      columns: [{ field: 'name', title: 'Name', cellClick: () => clicks.push(name) }]
    });
    table.on('tableBuilt', () => built.push(name));
    return table;
  }
  return { create, host, errors, warnings, clicks, built };
}

test('table candidates follow the keyboard and pointer without retaining a default first row', async t => {
  const { create, host, errors } = setup(t);
  const table = create('results', [{ id: 71, name: 'A' }, { id: 28, name: 'B' }, { id: 45, name: 'C' }]);
  await new Promise(resolve => table.on('tableBuilt', resolve));
  const panel = host.parentElement;
  panel.className = 'search-results-panel visible view-table';
  panel.dataset.panelType = 'results';
  host.classList.add('canvas-search-tabulator');
  const window = host.ownerDocument.defaultView;
  const activated = [];
  Object.assign(window, {
    searchUiState: { selectedIndex: 0, viewMode: 'table' }, canvasSearchTabulatorInstance: table,
    getSearchResultsPanel: () => panel, getCurrentViewSafe: () => 'canvas',
    activateSearchResult: index => activated.push(index), lastSearchResultKeyboardNavTs: 0
  });
  const search = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js'), 'utf8');
  const names = ['isSearchPanelTableView', 'isCanvasSearchTabulatorReady', 'updateSearchResultSelection',
    'syncSearchTableCandidate', 'clearSearchTableCandidateOnPointer', 'getSearchCandidateIndex', 'handleSearchKeydown'];
  window.eval(names.map(name => {
    const start = search.indexOf(`function ${name}(`);
    assert.ok(start >= 0, name);
    return search.slice(start, search.indexOf('\n}', start) + 2);
  }).join('\n'));
  panel.addEventListener('mousemove', window.clearSearchTableCandidateOnPointer);
  const key = key => window.handleSearchKeydown(new window.KeyboardEvent('keydown', { key }));
  table.selectRow(71);
  window.syncSearchTableCandidate(0);
  assert.equal(table.getSelectedRows().length, 0);
  key('Enter');
  assert.deepEqual(activated, []);
  key('ArrowDown');
  assert.equal(table.getSelectedRows()[0].getIndex(), 71);

  const second = table.getRow(28).getElement();
  second.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
  assert.equal(window.getSearchCandidateIndex(panel), 0, 'scroll-induced mouseover leaves keyboard selection intact');
  second.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(table.getSelectedRows().length, 0);
  key('Enter');
  key('ArrowDown');
  key('Enter');
  assert.deepEqual(activated, [1, 2]);
  assert.deepEqual(errors, []);
  table.destroy();
});

test('rapid search table replacement leaves only the current table listening for clicks', { timeout: 3000 }, async t => {
  const { create, host, errors, warnings, clicks, built } = setup(t);
  const old = create('old');
  old.destroy();
  const current = create('current');
  await new Promise(resolve => current.on('tableBuilt', resolve));
  host.querySelector('.tabulator-cell').click();
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.deepEqual(built, ['current']);
  assert.deepEqual(clicks, ['current']);
  assert.equal(old.initialized, false);
  current.destroy();
});

test('a stale cell reports a lookup warning without throwing or dispatching a wrong click', { timeout: 3000 }, async t => {
  const { create, host, errors, warnings, clicks } = setup(t);
  const table = create('current');
  await new Promise(resolve => table.on('tableBuilt', resolve));
  const row = host.querySelector('.tabulator-row');
  const stale = row.cloneNode(true);
  row.after(stale);
  stale.querySelector('.tabulator-cell').click();
  stale.remove();
  row.querySelector('.tabulator-cell').click();
  assert.deepEqual(errors, []);
  assert.ok(warnings.some(message => message.includes('Event Target Lookup Error')));
  assert.deepEqual(clicks, ['current']);
  table.destroy();
});

test('table destroyed while loading cannot announce readiness after its replacement', { timeout: 3000 }, async t => {
  const { create, errors, built } = setup(t);
  const old = create('old');
  let finishLoad;
  const started = new Promise(resolve => {
    old._loadInitialData = () => new Promise(finish => {
      finishLoad = finish;
      resolve();
    });
  });
  await started;
  old.destroy();
  const current = create('current');
  await new Promise(resolve => current.on('tableBuilt', resolve));
  finishLoad();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, []);
  assert.deepEqual(built, ['current']);
  current.destroy();
});
