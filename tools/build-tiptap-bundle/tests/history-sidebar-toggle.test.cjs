const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/history.js'), 'utf8');
const bootstrap = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/history_theme_bootstrap.js'), 'utf8');
const dockOptions = source.slice(source.indexOf('const CANVAS_DOCK_OPTIONS ='), source.indexOf('const CANVAS_FLOATING_EDGE_MARGIN_PX'));
const start = source.indexOf('function initSidebarToggle()');
const init = source.slice(start, source.indexOf('\n}', start) + 2);

function setup(t, state) {
  const { window } = new JSDOM(`<aside id="sidebar">
    <button id="sidebarToggle"><i class="sidebar-toggle-main-icon"></i>
      <span class="pill-expand"><i></i></span><span class="pill-collapse"><i></i></span>
    </button><div id="sidebarResizeHandle"></div></aside>`, {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => window.close());
  const { document, localStorage } = window;
  const sidebar = document.getElementById('sidebar');
  const button = document.getElementById('sidebarToggle');
  sidebar.getBoundingClientRect = () => ({ top: 0, width: 240, height: 500 });
  localStorage.setItem('sidebarCollapseState', state);
  window.eval(bootstrap);
  window.eval(`
    const isSidePanelMode = false, currentLang = 'zh_CN';
    const canvasDockHandlers = new Map();
    const CANVAS_DOCK_KEYS = getCanvasDockKeys(isSidePanelMode);
    const CANVAS_DOCK_DEFAULTS = getCanvasDockDefaults(isSidePanelMode);
    ${dockOptions}
    const __saveLocalStorageRaw = (key, value) => localStorage.setItem(key, value);
    ${init}
    initSidebarToggle();
  `);
  function pointer(type, target = button, props = {}) {
    const event = new window.MouseEvent(type, {
      bubbles: true, cancelable: true, buttons: 1, clientX: 48, clientY: 300, ...props
    });
    Object.assign(event, { pointerType: 'mouse', pointerId: props.pointerId ?? 1 });
    target.dispatchEvent(event);
  }
  return { window, sidebar, button, pointer, localStorage };
}

for (const state of ['expanded', 'mini', 'compact']) {
  test(`sidebar ${state} cancels outward drag on interruption without saving or switching sides`, t => {
    const { window, sidebar, button, pointer, localStorage } = setup(t, state);
    const top = button.style.top;
    for (const interrupt of [
      () => pointer('lostpointercapture'),
      () => pointer('pointercancel', window),
      () => window.dispatchEvent(new window.Event('blur')),
      () => window.dispatchEvent(new window.Event('pagehide')),
      () => pointer('pointermove', window, { buttons: 0 }),
      () => {
        Object.defineProperty(window.document, 'hidden', { configurable: true, value: true });
        window.document.dispatchEvent(new window.Event('visibilitychange'));
      }
    ]) {
      pointer('pointerdown');
      pointer('pointermove', button, { clientX: 150, clientY: 340 });
      assert.equal(button.dataset.dragGuide, 'outward');
      assert.ok(button.classList.contains('sidebar-toggle-dragging'));
      assert.notEqual(button.style.top, top);
      pointer('pointercancel', window, { pointerId: 2 });
      assert.equal(button.dataset.dragGuide, 'outward');
      interrupt();
      assert.equal(button.dataset.dragGuide, '');
      assert.equal(button.className, '');
      assert.equal(button.style.top, top);
      pointer('pointerup', button, { clientX: 150 });
      button.dispatchEvent(new window.MouseEvent('click', { detail: 1 }));
      assert.equal(window.getSidebarState(), state);
      assert.equal(sidebar.dataset.position, 'left');
      assert.equal(localStorage.getItem('sidebarToggleTopMoved'), null);
    }
  });
}

test('sidebar cancels pending hold and accepts the next click', async t => {
  const { window, button, pointer } = setup(t, 'expanded');
  pointer('pointerdown');
  window.dispatchEvent(new window.Event('blur'));
  await new Promise(resolve => setTimeout(resolve, 310));
  assert.equal(window.getSidebarState(), 'expanded');
  assert.equal(button.className, '');
  pointer('pointerdown');
  pointer('pointerup');
  button.dispatchEvent(new window.MouseEvent('click', { detail: 1 }));
  assert.equal(window.getSidebarState(), 'mini');
});

test('sidebar finishes a drag outside the button even if pointer capture failed', t => {
  const { window, sidebar, button, pointer, localStorage } = setup(t, 'mini');
  pointer('pointerdown');
  pointer('pointermove', window, { clientX: 130, clientY: 320 });
  pointer('pointerup', window, { clientX: 130, clientY: 320 });
  pointer('lostpointercapture');
  assert.equal(button.className, '');
  assert.equal(sidebar.dataset.position, 'right');
  assert.equal(localStorage.getItem('sidebarToggleTopRatio'), '0.64');
  assert.equal(window.getSidebarState(), 'mini');
});
