const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');

function setup(t) {
  const { window } = new JSDOM('<body><div id="canvasWorkspace"></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => window.close());
  window.eval(source + `
    // Exercise the actual split and color logic without rendering trees or persisting bookmark data.
    const noop = () => {};
    renderTempNode = applyTempSectionAutoSizeIfNeeded = scheduleDormancyUpdate = noop;
    saveCanvasSectionDelta = saveCanvasNodeUiState = requestSidebarMenuColorSyncRefresh = noop;
    shouldAutoLinkTempSplit = () => false;
    resolveBookmarkNode = async () => ({ id: 'test', title: 'Book', url: 'https://example.test/' });
    convertBookmarkNodeToTempItem = node => node;
    allocateTempSectionId = () => 'child';
    getGridSnappedCanvasPosition = (x, y) => ({ x, y });
    window.api = {
      state: CanvasState, settings: getCanvasOtherSettings(), appearance: getCanvasAppearanceSettings(),
      split: createTempNode, propagate: propagateTempSectionColor, sync: syncTempSectionColorFromParent,
      open: openCanvasAppearanceSettingsModal, close: closeCanvasAppearanceSettingsModal
    };
  `);
  const api = window.api;
  Object.assign(api.appearance.colors, { temp: '#2456aa', specialTemp: '#ff9010' });
  return { api, document: window.document };
}

test('split colors respect follow and auto-lock without losing numbering or import scope', async t => {
  const { api } = setup(t);
  for (const follow of [false, true]) {
    for (const lock of [false, true]) {
      Object.assign(api.settings, { tempColorFollow: follow, tempColorAutoLockAfterSplit: lock });
      for (const tempKind of ['regular', 'special']) {
        const parent = { id: 'parent', label: 'A', tempKind, lineageScope: 'one', color: '#c53641', colorLocked: true };
        const other = { id: 'other', label: 'A-1', lineageScope: 'two', color: '#abcdef' };
        api.state.tempSections = [parent, other];
        await api.split({ source: 'temporary', sectionId: parent.id }, 0, 0);
        const child = api.state.tempSections[2];
        assert.equal(child.label, 'A-1');
        assert.equal(child.lineageScope, 'one');
        assert.equal(child.tempKind, tempKind);
        const initial = follow ? parent.color : tempKind === 'special' ? '#ff9010' : '#2456aa';
        assert.equal(child.color, initial);
        assert.equal(child.colorLocked, !follow || lock);
        parent.color = '#8052d4';
        api.propagate(parent, parent.color);
        assert.equal(child.color, follow && !lock ? parent.color : initial);
        assert.equal(other.color, '#abcdef');
        // Imported or restored cards can still carry an unlocked flag while the global switch is off.
        parent.colorLocked = child.colorLocked = false;
        parent.color = '#33cc44';
        api.propagate(parent, parent.color);
        assert.equal(api.sync(child), follow);
        assert.equal(child.color, follow ? parent.color : initial);
      }
      api.state.tempSections = [];
      await api.split({ source: 'permanent', label: 'A' }, 0, 0);
      assert.equal(api.state.tempSections[0].color, '#2456aa');
    }
  }
});

test('turning off follow disables dependent controls and preserves existing colors', t => {
  const { api, document } = setup(t);
  const parent = { id: 'parent', label: 'A', color: '#c53641' };
  api.state.tempSections = [parent];
  document.body.insertAdjacentHTML('beforeend', '<div class="temp-canvas-node" data-section-id="parent"><button class="temp-color-lock-btn"></button></div>');
  api.open();
  const follow = document.querySelector('#otherTempColorFollow');
  const controls = ['#otherTempColorUnlockSync', '#otherTempColorAutoLockAfterSplit', '.temp-color-lock-btn'];
  for (const enabled of [false, true, false]) {
    follow.click();
    assert.equal(api.settings.tempColorFollow, enabled);
    for (const selector of controls) assert.equal(document.querySelector(selector).disabled, !enabled);
    assert.equal(parent.color, '#c53641');
  }
  api.close();
  api.open();
  assert.equal(document.querySelector('#otherTempColorFollow').checked, false);
  for (const selector of controls) assert.equal(document.querySelector(selector).disabled, true);
});
