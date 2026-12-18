const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}

const cardMenuSource = [
  'getCanvasCardMoreActionsOwner', 'getCanvasCardMoreActionsFormatPopover',
  'clearCanvasCardMoreActionsFormatFloat', 'positionCanvasCardMoreActionsMenu',
  'configureCanvasCardMoreActionsPosition', 'hideContextMenu', '__getCanvasObjectMenuLabels',
  'showCanvasCardMoreActions', 'showBookmarkTreeObjectContextMenu'
].map(extract).join('\n');

test('more actions and right click share grouped actions and keyboard operation', () => {
  const dom = new JSDOM('<!doctype html><button id="more" aria-expanded="false">More</button><div id="bookmark-context-menu"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  try {
    w.eval(`
      let currentLang = 'zh_CN';
      let contextMenu = document.getElementById('bookmark-context-menu');
      let contextSubmenu = null, tabPlacementSubmenu = null, openFocusSubmenu = null, currentContextNode = null;
      function getOverlayContainer() { return document.body; }
      function __handleBookmarkTreeObjectMenuAction(action) { window.lastAction = action; }
      ${cardMenuSource}
    `);
    const button = w.document.getElementById('more');
    const card = w.document.createElement('div');
    w.showCanvasCardMoreActions(button, { type: 'temporary', sectionId: 'a', sectionElement: card });
    const menu = w.document.getElementById('bookmark-context-menu');
    const entries = [...menu.children].map(el => el.dataset.action || '|');
    assert.deepEqual(entries.slice(0, 6), ['info-overview', 'fullscreen', 'canvas-move-cut', 'search-scope', 'locate', '|']);
    assert.ok(entries.indexOf('|') < entries.indexOf('pin'));
    assert.deepEqual(entries.slice(-2), ['|', 'delete']);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(w.document.activeElement.dataset.action, 'info-overview');
    menu.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(w.document.activeElement.dataset.action, 'fullscreen');
    menu.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(w.document.activeElement.dataset.action, 'canvas-move-cut');
    menu.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(w.document.activeElement, button);
    w.showBookmarkTreeObjectContextMenu({ clientX: 20, clientY: 20, preventDefault() {}, stopPropagation() {} }, { type: 'temporary', sectionId: 'a', sectionElement: card });
    assert.deepEqual([...menu.children].map(el => el.dataset.action || '|'), entries);
    for (const type of ['permanent', 'permanent-copy', 'md-node']) {
      w.showBookmarkTreeObjectContextMenu({ clientX: 20, clientY: 20, preventDefault() {}, stopPropagation() {} }, { type, nodeId: 'a', copyId: type === 'permanent-copy' ? 'copy' : '', sectionElement: card });
      const actions = [...menu.children].map(el => el.dataset.action || '|');
      assert.deepEqual(actions.slice(0, 6), ['info-overview', 'fullscreen', 'canvas-move-cut', 'search-scope', 'locate', '|']);
      assert.ok(actions.includes('pin'));
      assert.ok(!actions.some((action, index) => action === '|' && actions[index - 1] === '|'));
      assert.notEqual(actions.at(-1), '|');
    }
  } finally { dom.window.close(); }
});

test('more actions hides available card toolbar actions while right click stays complete', () => {
  const dom = new JSDOM('<!doctype html><button id="trigger">More</button><div id="bookmark-context-menu"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  try {
    w.eval(`
      let currentLang = 'zh_CN';
      let contextMenu = document.getElementById('bookmark-context-menu');
      let contextSubmenu = null, tabPlacementSubmenu = null, openFocusSubmenu = null, currentContextNode = null;
      function getOverlayContainer() { return document.body; }
      function __handleBookmarkTreeObjectMenuAction() {}
      ${cardMenuSource}
    `);
    const trigger = w.document.getElementById('trigger');
    const menu = w.document.getElementById('bookmark-context-menu');
    const cases = [
      ['permanent', '<button class="canvas-node-fullscreen-btn"></button><button class="permanent-section-pin-btn"></button><button class="permanent-section-copy-btn"></button>', ['info-overview', 'canvas-move-cut', 'search-scope', 'locate', 'export-json', 'export-html'], ['fullscreen', 'pin', 'duplicate']],
      ['permanent-copy', '<button class="canvas-node-fullscreen-btn"></button><button class="permanent-section-pin-btn"></button><button class="permanent-section-copy-btn" style="display:none"></button><button class="permanent-section-remove-btn"></button>', ['info-overview', 'canvas-move-cut', 'search-scope', 'locate', 'duplicate', 'export-json', 'export-html'], ['fullscreen', 'pin', 'delete']],
      ['temporary', '<button class="canvas-node-fullscreen-btn"></button><button class="temp-node-pin-btn"></button><button class="temp-node-rename-btn"></button><button class="temp-node-color-btn"></button><button class="temp-node-delete-btn"></button>', ['info-overview', 'canvas-move-cut', 'search-scope', 'locate', 'export-json', 'export-html'], ['fullscreen', 'pin', 'rename', 'color', 'delete']],
      ['md-node', '<button class="canvas-node-fullscreen-btn"></button><button data-action="md-pin"></button><button data-action="md-color-toggle"></button><button data-action="md-delete"></button>', ['info-overview', 'canvas-move-cut', 'search-scope', 'locate-zoom', 'copy-content'], ['fullscreen', 'pin', 'color', 'locate', 'copy-source', 'delete']],
    ];
    for (const [type, html, expected, removed] of cases) {
      const card = w.document.createElement('section');
      card.innerHTML = html;
      w.document.body.appendChild(card);
      const target = { type, sectionId: 'a', nodeId: 'a', copyId: type === 'permanent-copy' ? 'copy' : '', sectionElement: card };
      w.showCanvasCardMoreActions(trigger, target);
      const children = [...menu.children];
      assert.deepEqual(children.filter(el => el.dataset.action).map(el => el.dataset.action), expected, type);
      assert.notEqual(children.at(-1).getAttribute('role'), 'separator');
      assert.ok(!children.some((el, i) => el.getAttribute('role') === 'separator' && children[i - 1]?.getAttribute('role') === 'separator'));
      w.showBookmarkTreeObjectContextMenu({ clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }, target);
      for (const action of removed) assert.ok(menu.querySelector(`[data-action="${action}"]`), `${type}: ${action}`);
      card.remove();
    }
    w.CanvasModule = { temp: { getSection: () => ({ tempKind: 'special' }) } };
    const special = w.document.createElement('section');
    special.innerHTML = '<span class="temp-node-sequence-badge is-special-temp-badge"></span>';
    w.document.body.appendChild(special);
    const specialTarget = { type: 'temporary', sectionId: 'special', sectionElement: special };
    w.showCanvasCardMoreActions(trigger, specialTarget);
    assert.equal(menu.querySelector('[data-action="edit-special-label"]'), null);
    w.showBookmarkTreeObjectContextMenu({ clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }, specialTarget);
    assert.ok(menu.querySelector('[data-action="edit-special-label"]'));
  } finally { dom.window.close(); }
});

test('tree blank-area search scopes permanent main, copies, and temporary cards', async () => {
  const dom = new JSDOM('<!doctype html><div id="bookmark-context-menu"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  try {
    w.eval(`
      let currentLang = 'zh_CN';
      function getOverlayContainer() { return document.body; }
      function hasClipboard() { return false; }
      function hideContextMenu() { document.getElementById('bookmark-context-menu').style.display = 'none'; }
      function __resolvePermanentBlankAddParentIdFromEvent() { return null; }
      ${extract('__handleBookmarkTreeObjectMenuAction')}
      ${extract('showBlankAreaContextMenu')}
    `);
    const calls = [];
    const closed = [];
    w.triggerAreaSearch = scope => calls.push(scope);
    w.CanvasModule = { closeInfoOverview: card => closed.push(card) };
    for (const [type, copyId, sectionId, kind, expectedId] of [
      ['permanent', '', null, 'permanent', 'permanentSection'],
      ['permanent', 'copy-id', null, 'permanent', 'copy-id'],
      ['temporary', '', 'temp-id', 'temp', 'temp-id'],
    ]) {
      const card = w.document.createElement('section');
      card.className = type === 'permanent' ? 'permanent-bookmark-section' : 'temp-canvas-node';
      if (copyId) card.dataset.permanentSectionCopyId = copyId;
      w.document.body.appendChild(card);
      w.showBlankAreaContextMenu({ target: card, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }, sectionId, type);
      const actions = [...w.document.querySelectorAll('#bookmark-context-menu .context-menu-item')].map(item => item.dataset.action);
      assert.deepEqual(actions, ['add-entry-blank', 'info-overview-blank', 'search-scope-blank']);
      w.document.querySelector('[data-action="search-scope-blank"]').click();
      await Promise.resolve();
      const scope = calls.at(-1);
      assert.equal(scope.kind, kind);
      assert.equal(scope.id, expectedId);
      assert.equal(closed.at(-1), card);
      if (copyId) assert.deepEqual(Array.from(scope.memberIds), ['copy-id', 'permanent-section-copy-copy-id']);
      card.remove();
    }
  } finally { dom.window.close(); }
});

test('blank card more-actions dispatches locate-and-zoom and copies live content', () => {
  const dom = new JSDOM('<!doctype html>', { runScripts: 'outside-only' });
  const w = dom.window;
  try {
    w.eval(extract('__handleBookmarkTreeObjectMenuAction'));
    const events = [];
    w.CanvasModule = { locateMdNode: id => events.push(['locate', id]), clearMdSelection: () => events.push(['clear']) };
    const card = w.document.createElement('section');
    card.__copyMdNodeContent = () => events.push(['copy']);
    const target = { type: 'md-node', nodeId: 'blank', sectionElement: card };
    w.__handleBookmarkTreeObjectMenuAction('locate-zoom', target);
    w.__handleBookmarkTreeObjectMenuAction('copy-content', target);
    assert.deepEqual(events, [['locate', 'blank'], ['clear'], ['copy']]);
  } finally { dom.window.close(); }
});

test('all-actions button toggles under the real document capture handler', () => {
  const dom = new JSDOM('<!doctype html><button id="first"><i>first</i></button><button id="second">second</button><div id="outside"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  try {
    w.eval(`
      let currentLang = 'zh_CN', contextMenuHorizontal = false;
      let contextMenu, contextSubmenu, tabPlacementSubmenu, openFocusSubmenu, currentContextNode = null;
      function getOverlayContainer() { return document.body; }
      function attachHyperlinkContextMenu() {}
      function isInfoNoteTextareaExternalCloseGuardActive() { return false; }
      function hideSubmenu() {}
      function __handleBookmarkTreeObjectMenuAction() {}
      ${extract('initContextMenu')}
      ${cardMenuSource}
      initContextMenu();
    `);
    const first = w.document.getElementById('first');
    const second = w.document.getElementById('second');
    const menu = w.document.getElementById('bookmark-context-menu');
    for (const button of [first, second]) button.addEventListener('click', () => w.showCanvasCardMoreActions(button, { type: 'temporary', sectionId: button.id }));
    first.querySelector('i').click();
    assert.equal(menu.style.display, 'block');
    assert.equal(first.getAttribute('aria-expanded'), 'true');
    first.querySelector('i').click();
    assert.equal(menu.style.display, 'none');
    assert.equal(first.getAttribute('aria-expanded'), 'false');
    first.click();
    second.click();
    assert.equal(menu.style.display, 'block');
    assert.equal(first.getAttribute('aria-expanded'), 'false');
    assert.equal(second.getAttribute('aria-expanded'), 'true');
    w.document.getElementById('outside').click();
    assert.equal(menu.style.display, 'none');
    assert.equal(second.getAttribute('aria-expanded'), 'false');
  } finally { dom.window.close(); }
});
