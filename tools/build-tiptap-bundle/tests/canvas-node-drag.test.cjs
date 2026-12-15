const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const historyDir = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const source = fs.readFileSync(path.join(historyDir, 'bookmark_canvas_module.js'), 'utf8');

function setup(t) {
  const { window } = new JSDOM(`
    <div id="canvasWorkspace" class="canvas-workspace"><div id="canvasContent" class="canvas-content">
      <div id="permanentSection" class="permanent-bookmark-section"></div>
      <div id="temp" class="temp-canvas-node"></div>
    </div></div>`, { url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  const { document } = window;
  const workspace = document.getElementById('canvasWorkspace');
  workspace.getBoundingClientRect = () => new window.DOMRect(0, 0, 900, 600);
  window.eval(source + `
    window.clearByClickOtherBtn = null;
    savePermanentSectionPosition = saveCanvasManifestOnly = savePanOffsetThrottled = () => {};
    // Exercise the path used by a busy, zoomed-out canvas.
    shouldUseCanvasZoomPerformanceMode = () => true;
    CanvasState.tempSections.push({ id: 'temp', x: 0, y: 0, items: [] });
    setupCanvasEventListeners();
    window.api = {
      startSectionDrag, markScrolling, updateCanvasZoomPerformanceMode,
      delay: SCROLL_STOP_DELAY, restoreDelay: CANVAS_ZOOM_PERFORMANCE_MODE_RESTORE_MS,
      scrolling: () => isScrolling, timer: () => scrollStopTimer
    };
  `);
  const event = (type, x) => new window.MouseEvent(type, { clientX: x, clientY: 250, bubbles: true });
  return {
    ...window.api,
    document,
    classes: workspace.classList,
    start: id => window.api.startSectionDrag(document.getElementById(id), event('mousedown', 250), { requireCtrl: false }),
    move: x => document.dispatchEvent(event('mousemove', x)),
    release: () => document.dispatchEvent(event('mouseup', 330))
  };
}

test('moving a card leaves other shadows intact even when the performance mode is rechecked', t => {
  const canvas = setup(t);
  for (const id of ['permanentSection', 'temp']) {
    assert.ok(canvas.start(id));
    canvas.move(251);
    assert.ok(!canvas.classes.contains('is-node-dragging'));
    canvas.move(300);
    canvas.move(330);
    canvas.updateCanvasZoomPerformanceMode();
    assert.ok(canvas.classes.contains('is-node-dragging'));
    assert.ok(!canvas.classes.contains('canvas-zoom-performance'));
    assert.ok(!canvas.classes.contains('is-scrolling'));
    assert.equal(canvas.timer(), null);
    canvas.release();
    assert.ok(!canvas.classes.contains('is-node-dragging'));
    assert.equal(canvas.scrolling(), false);
  }
});

test('a scroll timeout during a held drag cannot leave the canvas unresponsive on release', async t => {
  const canvas = setup(t);
  assert.ok(canvas.start('permanentSection'));
  canvas.move(330);
  canvas.markScrolling();
  assert.ok(canvas.classes.contains('is-scrolling'));
  assert.ok(!canvas.classes.contains('canvas-zoom-performance'));
  await new Promise(resolve => setTimeout(resolve, canvas.delay + 20));
  assert.equal(canvas.timer(), null);
  assert.ok(canvas.classes.contains('is-node-dragging'));
  canvas.release();
  assert.equal(canvas.scrolling(), false);
  assert.ok(!canvas.classes.contains('is-scrolling'));
  assert.ok(!canvas.classes.contains('is-node-dragging'));
  assert.ok(!canvas.classes.contains('canvas-zoom-performance'));
});

test('viewport motion keeps loaded card shadows stable while performance mode is active and after it ends', async t => {
  const canvas = setup(t);
  const { document } = canvas;
  for (const file of ['bookmark_canvas.css', 'canvas_obsidian_style.css']) {
    const style = document.createElement('style');
    style.textContent = fs.readFileSync(path.join(historyDir, file), 'utf8');
    document.head.appendChild(style);
  }
  const cards = [...document.querySelectorAll('.canvas-content > *')];
  const shadows = () => cards.map(card => document.defaultView.getComputedStyle(card).boxShadow);
  const idle = shadows();
  assert.ok(idle.length === 2 && idle.every(value => value && value !== 'none'));
  canvas.markScrolling();
  assert.ok(canvas.classes.contains('canvas-zoom-performance'));
  assert.deepEqual(shadows(), idle);
  await new Promise(resolve => setTimeout(resolve, canvas.delay + canvas.restoreDelay + 50));
  assert.equal(canvas.scrolling(), false);
  assert.ok(!canvas.classes.contains('canvas-zoom-performance'));
  assert.deepEqual(shadows(), idle);
});
