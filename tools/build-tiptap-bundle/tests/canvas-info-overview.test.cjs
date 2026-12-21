const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const loadCanvasRuntime = require('./helpers/load-canvas-runtime.cjs');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
const menuSource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js'), 'utf8');
const historySource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/history.js'), 'utf8');
const pointerSource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/pointer_drag.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, `Missing ${name}`);
  return source.slice(start, end + 2);
}

function fixture() {
  const runtime = loadCanvasRuntime();
  runtime.run(`
    let canvasInfoOverviewState = null;
    function __wakeCanvasNodeFromLazyState(element) { element.classList.remove('low-detail-active'); }
    function restoreCanvasNodeLayout(element) { element.classList.remove('canvas-node-maximized'); }
    function __markCanvasSectionScrollPerfActive() {}
    function __shouldPreferSectionBodyWheel() { return true; }
    ${extract('__finishPermanentSectionTreeLoad')}
    ${extract('__bindCanvasSectionScrollPerformance')}
    ${extract('__clearCanvasInfoOverview')}
    ${extract('__finishCanvasInteractionBeforeInfoOverview')}
    ${extract('getResizeHandleStyle')}
    ${extract('__attachCanvasInfoResize')}
    ${extract('__handlePermanentSectionControlsClick')}
    ${extract('openCanvasInfoOverview')}
  `);
  const { document } = runtime.window;
  const parent = document.createElement('div');
  parent.id = 'canvasContent';
  parent.innerHTML = '<section id="one" class="temp-canvas-node"><div class="temp-node-body"><button class="tree">Folder</button></div></section><section id="two" class="md-canvas-node"></section>';
  document.body.appendChild(parent);
  runtime.run('__bindCanvasSectionScrollPerformance(document.querySelector(".temp-node-body"))');
  return { ...runtime, document, parent };
}

test('information view uses the Mermaid microcanvas and restores the original interactive card', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    const next = card.nextElementSibling;
    const button = card.querySelector('button');
    let clicks = 0;
    button.addEventListener('click', () => { clicks += 1; });
    assert.equal(r.run('openCanvasInfoOverview(document.getElementById("one"))'), true);
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    assert.ok(overlay && overlay.querySelector('.canvas-mermaid-lightbox-viewport'));
    assert.equal(overlay.querySelector('.canvas-info-lightbox-card'), card);
    button.click();
    assert.equal(clicks, 1);
    const before = overlay.__getScale();
    overlay.__zoomAtPoint(100, 100, 1.25);
    assert.ok(overlay.__getScale() > before);
    const position = overlay.__getTranslate();
    card.querySelector('.temp-node-body').dispatchEvent(new r.window.WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
    assert.notEqual(overlay.__getTranslate().y, position.y);
    const startDrag = overlay.__getTranslate();
    overlay.querySelector('.canvas-info-lightbox-sheet').dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 125, clientY: 115, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 125, clientY: 115, bubbles: true, cancelable: true }));
    assert.notEqual(overlay.__getTranslate().x, startDrag.x);
    overlay.__closeLightbox();
    assert.equal(card.parentElement, r.parent);
    assert.equal(card.nextElementSibling, next);
    assert.ok(!card.classList.contains('canvas-info-lightbox-card'));
  } finally { r.close(); }
});

test('Escape in JSON export help stays available to the dialog and leaves the overview open', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const help = r.document.createElement('dialog');
    help.className = 'canvas-export-help-dialog';
    help.open = true;
    const close = help.appendChild(r.document.createElement('button'));
    r.document.body.appendChild(help);
    const escape = new r.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    close.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, false);
    assert.ok(r.document.querySelector('.canvas-info-lightbox-overlay.active'));
  } finally { r.close(); }
});

test('right-click resizes temporary, blank and copied cards only in the current overview', () => {
  const r = fixture();
  try {
    const { window, document } = r;
    const copy = document.createElement('section');
    copy.id = 'copy';
    copy.className = 'permanent-bookmark-section permanent-section-copy';
    r.parent.appendChild(copy);
    window.canvasShortcuts.ctrlKey = 'Shift';
    const mouse = (el, type, init = {}) => el.dispatchEvent(new window.MouseEvent(type, {
      bubbles: true, cancelable: true, button: 2, ...init
    }));
    for (const id of ['one', 'two', 'copy']) {
      const card = document.getElementById(id);
      card.style.cssText = 'width: 400px; height: 300px';
      assert.ok(r.run(`openCanvasInfoOverview(document.getElementById('${id}'))`));
      const overlay = document.querySelector('.canvas-info-lightbox-overlay.active');
      const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
      const width = sheet.style.width;
      overlay.__zoomAtPoint(100, 100, 1.5);
      const start = () => {
        mouse(card, 'pointerdown', { shiftKey: true });
        assert.equal(mouse(card, 'contextmenu'), false);
        mouse(window, 'pointerup');
        mouse(window, 'pointermove', { clientX: 100, clientY: 50 });
        assert.equal(parseFloat(sheet.style.width), Math.round(880 + 100 / overlay.__getScale()));
        assert.ok(sheet.classList.contains('canvas-info-height-resized'));
      };
      start();
      window.dispatchEvent(new window.Event('blur'));
      assert.equal(sheet.style.width, width);
      assert.equal(sheet.style.getPropertyValue('--canvas-info-height'), '');
      assert.ok(!sheet.classList.contains('canvas-info-height-resized'));
      start();
      mouse(overlay, 'pointerdown');
      assert.equal(mouse(overlay, 'contextmenu'), false);
      assert.equal(mouse(card, 'contextmenu'), true, 'ordinary menu is available again');
      overlay.__closeLightbox();
      assert.equal(card.parentElement, r.parent);
      assert.deepEqual([card.style.width, card.style.height], ['400px', '300px']);
    }
  } finally { r.close(); }
});

test('overview scrollbars pan the viewport independently, follow zoom, and clean up on reopen', () => {
  const r = fixture();
  try {
    const { window, document } = r;
    const open = () => r.run('openCanvasInfoOverview(document.getElementById("one"))');
    open();
    const overlay = document.querySelector('.canvas-info-lightbox-overlay.active');
    const viewport = overlay.querySelector('.canvas-mermaid-lightbox-viewport');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    const body = sheet.querySelector('.temp-node-body');
    const bars = () => viewport.querySelectorAll('.canvas-lightbox-scrollbar');
    assert.equal(bars().length, 2);
    const x = viewport.querySelector('.horizontal .scrollbar-track');
    const y = viewport.querySelector('.vertical .scrollbar-track');
    const thumb = x.firstElementChild;
    Object.defineProperties(viewport, { clientWidth: { value: 1000 }, clientHeight: { value: 800 } });
    Object.defineProperties(sheet, { offsetWidth: { value: 840 }, offsetHeight: { value: 1600 } });
    Object.defineProperty(x, 'clientWidth', { value: 500 });
    Object.defineProperty(y, 'clientHeight', { value: 600 });
    window.dispatchEvent(new window.Event('resize'));
    overlay.__setInfoTranslate((viewport.clientWidth - sheet.offsetWidth * overlay.__getScale()) / 2, 24);
    assert.equal(x.getAttribute('aria-controls'), sheet.id);
    assert.equal(y.getAttribute('aria-orientation'), 'vertical');
    assert.equal(x.getAttribute('aria-valuenow'), '50');
    const initial = overlay.__getTranslate();
    const pointer = (target, type, clientX, clientY = 0) => {
      target.dispatchEvent(new window.MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true }));
    };
    pointer(thumb, 'pointerdown', 250);
    pointer(window, 'pointermove', 252, 20);
    assert.deepEqual(overlay.__getTranslate(), initial);
    pointer(window, 'pointermove', 300);
    assert.equal(thumb.classList.contains('dragging'), true);
    pointer(window, 'pointerup', 300);
    const dragged = overlay.__getTranslate();
    assert.ok(dragged.x < initial.x);
    assert.equal(dragged.y, initial.y);
    assert.ok(Number(x.getAttribute('aria-valuenow')) > 50);
    pointer(y, 'pointerdown', 0, 598);
    assert.equal(y.getAttribute('aria-valuenow'), '100');
    assert.equal(overlay.__getTranslate().x, dragged.x);
    assert.ok(overlay.__getTranslate().y < initial.y);
    y.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    assert.equal(y.getAttribute('aria-valuenow'), '0');
    const originalSize = parseFloat(thumb.style.width);
    overlay.__zoomAtPoint(500, 400, 1.5);
    assert.ok(parseFloat(thumb.style.width) < originalSize);
    const before = thumb.style.transform;
    viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaX: 40, bubbles: true, cancelable: true }));
    assert.notEqual(thumb.style.transform, before);
    assert.equal(body.scrollLeft, 0);
    assert.equal(body.scrollTop, 0);
    const toggle = viewport.querySelector('.horizontal .scroll-hide');
    toggle.click();
    assert.equal(x.hidden, true);
    assert.equal(y.hidden, false);
    pointer(y.firstElementChild, 'pointerdown', 0, 40);
    overlay.__closeLightbox();
    assert.equal(bars().length, 0);
    open();
    assert.equal(bars().length, 2);
    assert.equal(viewport.querySelector('.horizontal .scrollbar-track').hidden, false);
    assert.equal(viewport.querySelector('.vertical .scrollbar-track').hidden, false);
    const reopened = overlay.__getTranslate();
    pointer(window, 'pointermove', 0, 140);
    assert.deepEqual(overlay.__getTranslate(), reopened);
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('bookmarks stop dragging inside the overview and cannot leave a floating label after close', () => {
  const r = fixture();
  try {
    r.run(pointerSource);
    const card = r.document.getElementById('one');
    const body = card.querySelector('.temp-node-body');
    body.innerHTML = '<div class="bookmark-tree"><div class="tree-item" data-node-id="book" data-node-title="A bookmark" data-node-type="bookmark">Bookmark</div></div>';
    const tree = body.querySelector('.bookmark-tree'), item = tree.querySelector('.tree-item');
    r.document.elementFromPoint = () => item;
    r.window.attachPointerDragEvents(tree);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    r.window.getOverlayContainer = () => overlay;
    const pointer = (target, type, x, id = 1) => {
      const event = new r.window.MouseEvent(type, { button: 0, clientX: x, clientY: 30, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'pointerId', { value: id });
      target.dispatchEvent(event);
    };
    pointer(item, 'pointerdown', 10);
    pointer(item, 'pointermove', 40);
    assert.equal(r.window.pointerDragState.isDragging, true);
    assert.ok(overlay.querySelector('.pointer-drag-overlay'), 'drag label belongs to the information view');
    pointer(item, 'pointerup', 40, 2);
    assert.equal(r.window.pointerDragState.isDragging, true, 'another pointer cannot finish the drag');
    pointer(item, 'pointerup', 40);
    assert.equal(r.window.pointerDragState.isDragging, false, 'pointer release reaches the drag handler despite overlay event isolation');
    assert.equal(r.document.querySelector('.pointer-drag-overlay'), null);

    pointer(item, 'pointerdown', 10);
    pointer(item, 'pointermove', 40);
    assert.ok(overlay.querySelector('.pointer-drag-overlay'));
    overlay.__closeLightbox();
    assert.equal(r.window.pointerDragState.draggedElement, null);
    assert.equal(r.document.querySelector('.pointer-drag-overlay'), null, 'closing cancels rather than moving the drag label to the canvas');
    pointer(item, 'pointermove', 80);
    assert.equal(r.document.querySelector('.pointer-drag-overlay'), null);
    pointer(item, 'pointerdown', 10);
    pointer(item, 'pointermove', 40);
    assert.ok(r.document.querySelector('.pointer-drag-overlay'));
    r.window.dispatchEvent(new r.window.Event('blur'));
    assert.equal(r.window.pointerDragState.draggedElement, null, 'leaving the window cancels the drag');
    assert.equal(r.document.querySelector('.pointer-drag-overlay'), null);
  } finally { r.close(); }
});

test('fullscreen from information view restores each card before maximizing it', () => {
  const r = fixture();
  try {
    r.run(`
      let fullscreenParent = null;
      function maximizeCanvasNode(el) { fullscreenParent = el.parentElement; el.classList.add('canvas-node-maximized'); }
      ${extract('toggleElementFullscreen')}
    `);
    for (const [id, className] of [['one', 'temp-canvas-node'], ['two', 'md-canvas-node'], ['perm', 'permanent-bookmark-section'], ['copy', 'permanent-bookmark-section permanent-section-copy']]) {
      let card = r.document.getElementById(id);
      if (!card) {
        card = r.document.createElement('section');
        card.id = id;
        card.className = className;
        r.parent.appendChild(card);
      }
      const button = r.document.createElement('button');
      button.className = 'canvas-node-fullscreen-btn';
      button.addEventListener('click', () => r.window.toggleElementFullscreen(card));
      card.appendChild(button);
      r.run(`openCanvasInfoOverview(document.getElementById('${id}'))`);
      button.click();
      assert.equal(card.parentElement, r.parent, id);
      assert.equal(r.run('fullscreenParent'), r.parent, id);
      assert.ok(card.classList.contains('canvas-node-maximized'), id);
      assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null, id);
      card.classList.remove('canvas-node-maximized');
    }
  } finally { r.close(); }
});

test('locating a card in information view restores canvas geometry first', () => {
  const r = fixture();
  try {
    const workspace = r.document.createElement('div');
    workspace.id = 'canvasWorkspace';
    r.document.body.appendChild(workspace);
    r.run(`
      let trackpadZoomInertiaFrame = 0, locateParent = null;
      CanvasState.zoom = 1;
      function __resolveCanvasLocateZoom() { locateParent = document.querySelector('.canvas-info-lightbox-card')?.parentElement || null; return 1; }
      function updateCanvasScrollBounds() {}
      function savePanOffsetThrottled() {}
      function __schedulePostLocateViewportRefresh() {}
      function __updateLastAutoRecordAnchor() {}
      ${extract('locateToElement')}
      ${extract('locateAndZoomToMdNode')}
    `);
    for (const [id, action] of [['one', 'locateToElement'], ['two', 'locateAndZoomToMdNode']]) {
      const card = r.document.getElementById(id);
      r.run(`openCanvasInfoOverview(document.getElementById('${id}'))`);
      r.run(action === 'locateToElement' ? `locateToElement(document.getElementById('${id}'))` : `locateAndZoomToMdNode('${id}')`);
      assert.equal(card.parentElement, r.parent, id);
      assert.equal(r.run('locateParent'), null, id);
      assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null, id);
    }
  } finally { r.close(); }
});

test('the floating toolbar stays fixed while the information view pans', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const toolbar = overlay.querySelector('.canvas-mermaid-lightbox-header');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    assert.ok(toolbar.querySelector('.btn-close'));
    const beforeX = toolbar.style.left, beforeY = toolbar.style.top;
    sheet.dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 150, clientY: 150, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 150, clientY: 150, bubbles: true }));
    assert.equal(toolbar.style.left, beforeX);
    assert.equal(toolbar.style.top, beforeY);
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('information view does not add its own motion during a trackpad input gap', async () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    await new Promise(resolve => r.window.requestAnimationFrame(resolve));
    const wheel = (deltaX, deltaY) => sheet.dispatchEvent(new r.window.WheelEvent('wheel', {
      deltaX, deltaY, bubbles: true, cancelable: true
    }));
    const before = overlay.__getTranslate();
    wheel(8.5, 4.5);
    const after = overlay.__getTranslate();
    assert.equal(after.x, before.x - 8.5);
    assert.equal(after.y, before.y - 4.5);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(overlay.__getTranslate(), after);
    wheel(-6.5, -3.5);
    assert.equal(overlay.__getTranslate().x, after.x + 6.5);
    assert.equal(overlay.__getTranslate().y, after.y + 3.5);
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('information view updates its inherited scale only when zoom changes', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    const setProperty = sheet.style.setProperty.bind(sheet.style);
    let scaleWrites = 0;
    sheet.style.setProperty = (name, value, priority) => {
      if (name === '--canvas-info-view-scale') scaleWrites += 1;
      return setProperty(name, value, priority);
    };
    sheet.dispatchEvent(new r.window.WheelEvent('wheel', { deltaX: 8.5, deltaY: 4.5, bubbles: true, cancelable: true }));
    assert.equal(scaleWrites, 0, 'panning should not invalidate a scale value inherited by the card');
    overlay.__zoomAtPoint(100, 100, 1.25);
    assert.equal(scaleWrites, 1, 'zoom must still update the scale-dependent controls');
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('card content hands off vertical scrolling at the edge but keeps horizontal scrolling inside', () => {
  for (const [cardClass, bodyClass, state] of [
    ['temp-canvas-node', 'temp-node-body', ''],
    ['permanent-bookmark-section', 'permanent-section-body', ''],
    ['permanent-bookmark-section permanent-section-copy', 'permanent-section-body', 'copy'],
    ['md-canvas-node', 'md-canvas-text', ''],
    ['md-canvas-node selected', 'md-canvas-text', 'selected'],
    ['md-canvas-node editing', 'md-canvas-editor', 'editing']
  ]) {
    const r = fixture();
    try {
      const card = r.document.getElementById('one');
      card.className = cardClass;
      card.innerHTML = `<div class="${bodyClass}" style="overflow-x:auto;overflow-y:auto"><span>Content</span></div>`;
      const body = card.querySelector(`.${bodyClass}`);
      Object.defineProperties(body, {
        clientHeight: { get: () => 100 }, scrollHeight: { get: () => 400 },
        clientWidth: { get: () => 300 }, scrollWidth: { get: () => 600 }
      });
      body.scrollTop = 100;
      r.run('openCanvasInfoOverview(document.getElementById("one"))');
      const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
      const original = overlay.__getTranslate();
      const wheel = new r.window.WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true });
      body.firstElementChild.dispatchEvent(wheel);
      assert.equal(wheel.defaultPrevented, false, `${cardClass} ${state}`);
      assert.equal(overlay.__getTranslate().y, original.y, `${cardClass} should not pan`);
      body.scrollLeft = 100;
      const horizontal = new r.window.WheelEvent('wheel', { deltaX: 30, bubbles: true, cancelable: true });
      body.firstElementChild.dispatchEvent(horizontal);
      assert.equal(horizontal.defaultPrevented, false, `${cardClass} horizontal`);
      assert.equal(overlay.__getTranslate().x, original.x, `${cardClass} should not pan horizontally`);
      const send = init => {
        const event = new r.window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
        body.firstElementChild.dispatchEvent(event);
        return event;
      };
      for (const direction of [-1, 1]) {
        body.scrollLeft = direction < 0 ? 0 : 300;
        assert.equal(send({ deltaX: direction * 12.5 }).defaultPrevented, true);
        assert.equal(send({ shiftKey: true, deltaY: direction * 40 }).defaultPrevented, true);
        assert.deepEqual(overlay.__getTranslate(), original, `${cardClass} horizontal edge`);
        assert.equal(send({ deltaX: -direction * 12.5 }).defaultPrevented, false, 'reversal scrolls the card');
      }
      body.scrollTop = 300;
      assert.equal(send({ deltaX: 15, deltaY: 25 }).defaultPrevented, true);
      assert.equal(overlay.__getTranslate().x, original.x, 'diagonal at bottom right keeps x fixed');
      assert.equal(overlay.__getTranslate().y, original.y - 25);
      body.scrollTop = 0;
      send({ deltaY: -40 });
      assert.equal(overlay.__getTranslate().y, original.y + 15);
      body.scrollLeft = 100;
      send({ deltaX: 4, deltaY: -8 });
      assert.equal(body.scrollLeft, 100, 'a vertical gesture at the top should not capture the horizontal scrollbar');
      assert.equal(overlay.__getTranslate().x, original.x);
      assert.equal(overlay.__getTranslate().y, original.y + 23);
      assert.equal(send({ deltaX: 14, deltaY: -3 }).defaultPrevented, false, 'clear horizontal input returns to the card');
      overlay.__closeLightbox();
    } finally { r.close(); }
  }
});

test('vertical-only notes still hand off at the bottom and leave horizontal panning available', () => {
  for (const [cardClass, noteClass] of [
    ['permanent-bookmark-section', 'permanent-section-tip'],
    ['temp-canvas-node', 'temp-node-description']
  ]) {
    const r = fixture();
    try {
      const card = r.document.getElementById('one');
      card.className = cardClass;
      card.innerHTML = `<div class="${noteClass}" style="overflow-x:auto;overflow-y:auto"></div>`;
      const note = card.firstElementChild;
      Object.defineProperties(note, {
        clientHeight: { value: 100 }, scrollHeight: { value: 250 },
        clientWidth: { value: 300 }, scrollWidth: { value: 300 }
      });
      r.run('openCanvasInfoOverview(document.getElementById("one"))');
      const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
      const initial = overlay.__getTranslate();
      const wheel = init => note.dispatchEvent(new r.window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
      assert.equal(wheel({ deltaY: 20 }), true);
      note.scrollTop = 150;
      wheel({ deltaY: 20 });
      assert.equal(overlay.__getTranslate().y, initial.y - 20);
      wheel({ deltaX: 12 });
      assert.equal(overlay.__getTranslate().x, initial.x - 12);
      overlay.__closeLightbox();
    } finally { r.close(); }
  }
});

test('vertical trackpad scrolling inside a resized card discards sideways jitter and preserves fractional movement', () => {
  for (const [cardClass, bodyClass] of [
    ['temp-canvas-node', 'temp-node-body'],
    ['permanent-bookmark-section', 'permanent-section-body'],
    ['md-canvas-node editing', 'md-canvas-editor']
  ]) {
    const r = fixture();
    try {
      const card = r.document.getElementById('one');
      card.className = cardClass;
      card.innerHTML = `<div class="${bodyClass}" style="overflow-x:auto;overflow-y:auto"><span>Content</span></div>`;
      const body = card.querySelector(`.${bodyClass}`);
      let top = 100;
      Object.defineProperties(body, {
        clientHeight: { get: () => 100 }, scrollHeight: { get: () => 400 },
        clientWidth: { get: () => 300 }, scrollWidth: { get: () => 600 },
        scrollTop: { get: () => top, set: value => { top = Math.round(value); } }
      });
      body.scrollLeft = 100;
      r.run('openCanvasInfoOverview(document.getElementById("one"))');
      const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
      const before = overlay.__getTranslate();
      for (let i = 0; i < 5; i++) {
        const wheel = new r.window.WheelEvent('wheel', { deltaX: 0.1, deltaY: 0.4, bubbles: true, cancelable: true });
        body.firstElementChild.dispatchEvent(wheel);
        assert.equal(wheel.defaultPrevented, true);
      }
      assert.equal(body.scrollLeft, 100, cardClass);
      assert.equal(body.scrollTop, 102, `${cardClass} fractional wheel movement accumulates`);
      assert.equal(overlay.__getTranslate().x, before.x);
      assert.equal(overlay.__getTranslate().y, before.y);
      const deliberate = new r.window.WheelEvent('wheel', { deltaX: 3.5, deltaY: 5, bubbles: true, cancelable: true });
      body.firstElementChild.dispatchEvent(deliberate);
      assert.equal(deliberate.defaultPrevented, false, `${cardClass} deliberate diagonal uses native scrolling`);
      overlay.__closeLightbox();
    } finally { r.close(); }
  }
});

test('a sustained shallow trackpad turn scrolls the information card without staying locked vertically', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.innerHTML = '<div class="temp-node-body" style="overflow-x:auto;overflow-y:auto"><span>Content</span></div>';
    const body = card.querySelector('.temp-node-body');
    Object.defineProperties(body, {
      clientHeight: { get: () => 100 }, scrollHeight: { get: () => 400 },
      clientWidth: { get: () => 300 }, scrollWidth: { get: () => 600 }
    });
    body.scrollLeft = 100;
    body.scrollTop = 100;
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const wheel = () => {
      const event = new r.window.WheelEvent('wheel', { deltaX: 1, deltaY: 4, bubbles: true, cancelable: true });
      body.firstElementChild.dispatchEvent(event);
      return event;
    };
    assert.equal(wheel().defaultPrevented, true);
    assert.equal(body.scrollLeft, 100);
    assert.equal(wheel().defaultPrevented, true, 'the accumulated horizontal movement is applied to the card');
    assert.equal(body.scrollLeft, 102);
    assert.equal(body.scrollTop, 108);
    assert.equal(wheel().defaultPrevented, false, 'continued diagonal movement returns to native scrolling');
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('pinch and configured zoom keys still zoom while the pointer is over scrollable content', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    const body = card.querySelector('.temp-node-body');
    body.style.overflowY = 'auto';
    Object.defineProperties(body, { clientHeight: { get: () => 100 }, scrollHeight: { get: () => 400 } });
    body.scrollTop = 100;
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const zoom = new r.window.WheelEvent('wheel', { deltaY: -50, ctrlKey: true, bubbles: true, cancelable: true });
    body.dispatchEvent(zoom);
    assert.equal(zoom.defaultPrevented, true);
    assert.equal(body.scrollTop, 100);
    overlay.__closeLightbox();
  } finally { r.close(); }
  const shifted = fixture();
  try {
    const card = shifted.document.getElementById('one');
    const body = card.querySelector('.temp-node-body');
    body.style.overflowY = 'auto';
    Object.defineProperties(body, { clientHeight: { get: () => 100 }, scrollHeight: { get: () => 400 } });
    body.scrollTop = 100;
    shifted.run("canvasShortcuts.ctrlKey = 'Shift'; openCanvasInfoOverview(document.getElementById('one'))");
    const overlay = shifted.document.querySelector('.canvas-info-lightbox-overlay.active');
    const zoom = new shifted.window.WheelEvent('wheel', { deltaY: -40, shiftKey: true, bubbles: true, cancelable: true });
    body.dispatchEvent(zoom);
    assert.equal(zoom.defaultPrevented, true);
    assert.equal(body.scrollTop, 100);
    overlay.__closeLightbox();
  } finally { shifted.close(); }
});

test('settings keep native scroll and pointer gestures at both limits without panning the overview', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    const panel = r.document.createElement('div');
    panel.className = 'canvas-info-settings-panel';
    panel.style.overflowY = 'auto';
    panel.innerHTML = '<span>Settings</span>';
    card.appendChild(panel);
    Object.defineProperties(panel, { clientHeight: { value: 100 }, scrollHeight: { value: 300 } });
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const viewport = overlay.querySelector('.canvas-mermaid-lightbox-viewport');
    const original = overlay.__getTranslate();
    for (const [top, deltaY] of [[0, -40], [100, 20], [200, 40]]) {
      panel.scrollTop = top;
      const wheel = new r.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, deltaX: 2 });
      panel.firstElementChild.dispatchEvent(wheel);
      assert.equal(wheel.defaultPrevented, false);
      assert.deepEqual(overlay.__getTranslate(), original);
    }
    viewport.classList.add('space-pressed');
    const down = new r.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    panel.dispatchEvent(down);
    assert.equal(down.defaultPrevented, false);
    assert.equal(viewport.classList.contains('is-panning'), false);
    viewport.classList.remove('space-pressed');
    viewport.dispatchEvent(new r.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 }));
    assert.equal(overlay.__getTranslate().y, original.y - 40);
    overlay.__closeLightbox();
  } finally { r.close(); }
});

test('scrollbar navigation keys reach the focused control inside the lightbox', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    const bar = r.document.createElement('div');
    bar.className = 'canvas-info-top-scroll';
    bar.tabIndex = 0;
    card.appendChild(bar);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const seen = [];
    bar.addEventListener('keydown', event => seen.push(event.key));
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']) {
      bar.dispatchEvent(new r.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    assert.deepEqual(seen, ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
    r.document.querySelector('.canvas-info-lightbox-overlay.active').__closeLightbox();
  } finally { r.close(); }
});

test('entering information view finishes an existing canvas gesture and clears its modifier state', () => {
  const r = fixture();
  try {
    const workspace = r.document.createElement('div');
    workspace.id = 'canvasWorkspace';
    workspace.className = 'space-pressed ctrl-pressed panning';
    r.document.body.append(workspace);
    r.run(`let finished = 0, stops = 0;
      CanvasState.dragState = { isDragging: true, draggedElement: document.getElementById('one'), dragSource: 'temp-node', wheelScrollEnabled: true };
      CanvasState.isPanning = true;
      CanvasState.isCtrlPressed = true;
      CanvasState.isSpacePressed = true;
      function finalizeTempNodeDrag() { finished++; }
      function stopEdgeAutoScroll() {}
      function onScrollStop() { stops++; }
      function savePanOffsetThrottled() {}
      function setSectionCtrlModeActive() {}`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    assert.equal(r.run('finished'), 1);
    assert.equal(r.run('CanvasState.dragState.isDragging'), false);
    assert.equal(r.run('CanvasState.dragState.draggedElement'), null);
    assert.equal(r.run('CanvasState.isPanning || CanvasState.isCtrlPressed || CanvasState.isSpacePressed'), false);
    assert.equal(workspace.className, '');
    r.run('__clearCanvasInfoOverview()');
    assert.equal(r.run('CanvasState.dragState.isDragging'), false);
  } finally { r.close(); }
});

test('temporary card header and canvas Ctrl drag and resize never start from an information view', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.innerHTML = '<div class="temp-node-header">Title</div>';
    const section = { id: 'one', x: 20, y: 30 };
    r.window.testSection = section;
    r.run(`CanvasState.dragState = { isDragging: false };
      CanvasState.sectionCtrlMode = { active: false, resize: { active: false } };
      function __captureCardGroupOwnerIdsForDrag() {}
      ${extract('makeNodeDraggable')}
      ${extract('startSectionDrag')}
      ${extract('startSectionResize')}
      makeNodeDraggable(document.getElementById('one'), testSection);`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    for (const options of [{ button: 0 }, { button: 0, ctrlKey: true }, { button: 2, ctrlKey: true }, { button: 0, altKey: true }]) {
      card.querySelector('.temp-node-header').dispatchEvent(new r.window.MouseEvent('mousedown', { ...options, bubbles: true, cancelable: true }));
      assert.equal(r.run('CanvasState.dragState.isDragging'), false);
      assert.equal(r.run('CanvasState.sectionCtrlMode.resize.active'), false);
    }
    assert.equal(r.run('startSectionDrag(document.getElementById("one"), { button: 0 }, { requireCtrl: false })'), false);
    assert.equal(r.run('startSectionResize(document.getElementById("one"), { button: 2, ctrlKey: true })'), false);
    r.run('__clearCanvasInfoOverview()');
    card.querySelector('.temp-node-header').dispatchEvent(new r.window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    assert.equal(r.run('CanvasState.dragState.isDragging'), true, 'ordinary canvas drag still works after closing');
  } finally { r.close(); }
});

test('closing the information view releases a sheet pointer capture even before mouseup', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay');
    const viewport = overlay.querySelector('.canvas-mermaid-lightbox-viewport');
    let captured = null;
    viewport.setPointerCapture = id => { captured = id; };
    viewport.hasPointerCapture = id => captured === id;
    viewport.releasePointerCapture = id => { if (captured === id) captured = null; };
    const down = new r.window.MouseEvent('pointerdown', { button: 2, bubbles: true, cancelable: true });
    Object.defineProperty(down, 'pointerId', { value: 42 });
    overlay.querySelector('.canvas-info-lightbox-sheet').dispatchEvent(down);
    assert.equal(captured, 42);
    overlay.__closeLightbox();
    assert.equal(captured, null);
  } finally { r.close(); }
});

test('canvas modifier mode cannot activate while information view is open and works again after close', () => {
  const r = fixture();
  try {
    r.run(`CanvasState.sectionCtrlMode = { active: false, resize: { active: false } };
      function __isCanvasNodeMaximizedActive() { return false; }
      function refreshSectionCtrlOverlays() {}
      function endCtrlResize() {}
      ${extract('setSectionCtrlModeActive')}`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('setSectionCtrlModeActive(true)');
    assert.equal(r.run('CanvasState.sectionCtrlMode.active'), false);
    r.run('__clearCanvasInfoOverview()');
    r.run('setSectionCtrlModeActive(true)');
    assert.equal(r.run('CanvasState.sectionCtrlMode.active'), true);
  } finally { r.close(); }
});

test('blank card can edit inside information view without starting canvas selection or drag', () => {
  const r = fixture();
  try {
    r.run(`function isSectionCtrlModeEvent(e) { return !!(e && (e.ctrlKey || e.altKey || e.metaKey)); }`);
    const { element: card, node } = r.window.createBlankFixture();
    const editor = card.querySelector('.md-canvas-editor');
    r.run(`CanvasState.dragState = { isDragging: false };`);
    r.window.testBlank = card;
    r.run('openCanvasInfoOverview(testBlank)');
    editor.dispatchEvent(new r.window.MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(!!node.isEditing, false);
    assert.equal(r.run('CanvasState.dragState.isDragging'), false);
    editor.dispatchEvent(new r.window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    assert.equal(node.isEditing, true);
    assert.equal(r.run('CanvasState.dragState.isDragging'), false);
    r.window.__cleanupCanvasNodeTiptapInstances(card);
    r.run('__clearCanvasInfoOverview()');
  } finally { r.close(); }
});

test('low-detail and unloaded temporary cards wake before the information view is mounted', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.classList.add('low-detail-active', 'temp-tree-unloaded');
    r.run(`
      CanvasState.lowDetailActive = true;
      CanvasState.tempSections = [{ id: 'one', items: [{ id: 'bookmark' }], dormant: true }];
      function getTempSection(id) { return CanvasState.tempSections.find(s => s.id === id); }
      function cancelDormancyTimer() {}
      function __setCanvasViewportLazyShellClass() {}
      function __ensureTempSectionTreeLoadedInPlace() { return false; }
      function renderTempNode(section, options) {
        const el = document.getElementById(section.id);
        if (!el.classList.contains('canvas-info-lightbox-card')) el.classList.add('low-detail-active');
        el.innerHTML = '<div class="temp-bookmark-tree"><div class="tree-item" data-node-id="bookmark">Loaded</div></div>';
      }
      ${extract('__wakeCanvasNodeFromLazyState')}
    `);
    assert.equal(r.run('openCanvasInfoOverview(document.getElementById("one"))'), true);
    assert.ok(card.querySelector('[data-node-id="bookmark"]'));
    assert.equal(card.classList.contains('low-detail-active'), false);
    assert.ok(card.closest('.canvas-info-lightbox-overlay.active'));
  } finally { r.close(); }
});

test('unloaded permanent trees are restored when opened from a low-detail card', () => {
  const r = fixture();
  try {
    const card = r.document.createElement('section');
    card.id = 'permanentSection';
    card.className = 'permanent-bookmark-section low-detail-active';
    card.innerHTML = '<div class="permanent-section-body"><div class="bookmark-tree" data-content-unloaded="false"></div></div>';
    r.parent.appendChild(card);
    r.run(`CanvasState.lowDetailActive = true;
      CanvasState.unloadedPermanentSectionTrees = new Set(['permanent-section']);
      function __setCanvasViewportLazyShellClass() {}
      function __getPermanentSectionTreeUnloadKey() { return 'permanent-section'; }
      ${extract('__ensurePermanentSectionTreeLoadedInPlace')}
      ${extract('__wakeCanvasNodeFromLazyState')}`);
    r.window.__renderPermanentTreeIntoTree = tree => {
      tree.innerHTML = '<div class="tree-item" data-node-id="bookmark">Loaded</div>';
      return true;
    };
    assert.equal(r.run('openCanvasInfoOverview(document.getElementById("permanentSection"))'), true);
    assert.ok(card.querySelector('[data-node-id="bookmark"]'));
    assert.equal(card.classList.contains('low-detail-active'), false);
    assert.equal(card.classList.contains('permanent-tree-unloaded'), false);
    assert.equal(card.querySelector('.bookmark-tree').style.display, '');
  } finally { r.close(); }
});

test('a delayed permanent tree remains pending and finishes when the shared render arrives', () => {
  const r = fixture();
  try {
    const card = r.document.createElement('section');
    card.id = 'permanentSection';
    card.className = 'permanent-bookmark-section permanent-tree-unloaded low-detail-active';
    card.innerHTML = '<div class="permanent-section-body"><div class="bookmark-tree" data-content-unloaded="true" style="display:none"></div></div>';
    r.parent.appendChild(card);
    r.run(`CanvasState.lowDetailActive = true;
      CanvasState.unloadedPermanentSectionTrees = new Set(['permanent-section']);
      function __setCanvasViewportLazyShellClass() {}
      function __getPermanentSectionTreeUnloadKey() { return 'permanent-section'; }
      ${extract('__ensurePermanentSectionTreeLoadedInPlace')}
      ${extract('__wakeCanvasNodeFromLazyState')}`);
    let requested = 0;
    r.window.__renderPermanentTreeIntoTree = () => false;
    r.window.renderTreeView = () => { requested++; };
    assert.equal(r.run('openCanvasInfoOverview(document.getElementById("permanentSection"))'), true);
    const tree = card.querySelector('.bookmark-tree');
    assert.equal(tree.dataset.contentUnloaded, 'true');
    assert.equal(requested, 1);
    tree.innerHTML = '<div class="tree-item" data-node-id="bookmark">Loaded</div>';
    tree.dispatchEvent(new r.window.CustomEvent('canvas-permanent-tree-rendered', { bubbles: true }));
    assert.equal(tree.dataset.contentUnloaded, 'false');
    assert.equal(card.classList.contains('permanent-tree-unloaded'), false);
    assert.equal(r.run('CanvasState.unloadedPermanentSectionTrees.size'), 0);
    assert.ok(tree.querySelector('[data-node-id="bookmark"]'));
  } finally { r.close(); }
});

test('low-detail shell synchronization skips the open card but updates other cards', () => {
  const r = fixture();
  try {
    const workspace = r.document.createElement('div');
    workspace.id = 'canvasWorkspace';
    r.document.body.appendChild(workspace);
    const other = r.document.createElement('section');
    other.id = 'other';
    other.className = 'temp-canvas-node';
    r.parent.appendChild(other);
    r.run(`CanvasState.lowDetailActive = true;
      CanvasState.tempSections = [{ id: 'one', x: 0, y: 0 }, { id: 'other', x: 0, y: 0 }];
      function getTempSectionBaseSize() { return { width: 100, height: 100 }; }
      function __getCanvasViewportBounds() { return {}; }
      function __isCanvasRectOutsideBounds() { return false; }
      function __updateNodeOffScreenState() {}
      function __shouldKeepLazyCardDomLoaded() { return true; }
      function __setCanvasViewportLazyShellClass() {}
      function __ensureTempSectionLowDetailOverlay() {}
      function __updateNonTempNodesViewportVisibility() {}
      ${extract('__syncCanvasLowDetailVisibleShells')}`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('__syncCanvasLowDetailVisibleShells()');
    assert.equal(r.document.getElementById('one').classList.contains('low-detail-active'), false);
    assert.equal(other.classList.contains('low-detail-active'), true);
  } finally { r.close(); }
});

test('a lazy-load job queued before opening cannot rebuild the card in the information view', () => {
  const r = fixture();
  try {
    r.run(`let __canvasLazyLoadQueue = { generation: 0, frameId: null, queue: [] };
      let __canvasLazyLastStepTs = 0, __canvasFrameIntervalFloor = 0, __canvasLazyThroughputScale = 1;
      let __canvasCardCostEwmaMs = 0;
      let rebuilds = 0;
      function __getCanvasViewportBounds() { return {}; }
      function __canvasFrameBudgetBegin() { return 100; }
      function __canvasDynamicCardCap() { return 4; }
      function __isCanvasRectOutsideBounds() { return false; }
      function __canvasNoteCardCost() {}
      function __canvasFrameBudgetExceeded() { return false; }
      function renderTempNode() { rebuilds++; }
      let queuedFrame;
      requestAnimationFrame = fn => { queuedFrame = fn; return 1; };
      ${extract('__startCanvasLazyLoadProcessing')}`);
    r.run(`__canvasLazyLoadQueue.queue.push({ type: 'temp', id: 'one', x: 0, y: 0, w: 100, h: 100, data: {} });
      __startCanvasLazyLoadProcessing(document.body, {}, '', false, 0, 0);
      let lazyFrame = queuedFrame;`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('lazyFrame(0)');
    assert.equal(r.run('rebuilds'), 0);
    assert.ok(r.document.querySelector('.canvas-info-lightbox-card button'));
  } finally { r.close(); }
});

test('viewport synchronization leaves open permanent, copy and blank cards visible', () => {
  const r = fixture();
  try {
    const workspace = r.document.createElement('div');
    workspace.id = 'canvasWorkspace';
    r.document.body.appendChild(workspace);
    const permanent = r.document.createElement('section');
    permanent.id = 'permanentSection';
    permanent.className = 'permanent-bookmark-section';
    r.parent.appendChild(permanent);
    const copy = r.document.createElement('section');
    copy.id = 'permanent-section-copy-1';
    copy.className = 'permanent-bookmark-section permanent-section-copy';
    r.parent.appendChild(copy);
    r.run(`const CANVAS_LOW_DETAIL_RIPPLE_CLASS = 'ripple';
      CanvasState.lowDetailActive = true;
      CanvasState.mdNodes = [{ id: 'two', x: 0, y: 0 }];
      CanvasState.permanentLayout = { copiesById: { '1': { left: 0, top: 0, width: 100, height: 100 } } };
      function __getCanvasViewportBounds() { return {}; }
      function __getCanvasViewportLazyMarginPx() { return 0; }
      function __isViewportLowDetailEffective() { return false; }
      function __isMdNodeInViewportBounds() { return true; }
      function __isCanvasRectOutsideBounds() { return false; }
      function __isCardOutsideViewportBounds() { return false; }
      function __updateNodeOffScreenState() {}
      function __shouldKeepLazyCardDomLoaded() { return true; }
      function __setCanvasViewportLazyShellClass() {}
      function __ensurePermanentSectionLowDetailOverlay() {}
      function __ensureMdNodeLowDetailOverlay() {}
      function __readPermanentSectionCopies() { return [{ id: '1' }]; }
      ${extract('__updateNonTempNodesViewportVisibility')}`);
    r.run('openCanvasInfoOverview(document.getElementById("permanentSection"))');
    r.run('__updateNonTempNodesViewportVisibility()');
    assert.equal(permanent.classList.contains('low-detail-active'), false);
    assert.equal(r.document.getElementById('two').classList.contains('low-detail-active'), true);
    r.run('__clearCanvasInfoOverview()');
    r.run('openCanvasInfoOverview(document.getElementById("two"))');
    r.run('__updateNonTempNodesViewportVisibility()');
    assert.equal(r.document.getElementById('two').classList.contains('low-detail-active'), false);
    assert.equal(permanent.classList.contains('low-detail-active'), true);
    r.run('__clearCanvasInfoOverview()');
    r.run('openCanvasInfoOverview(document.getElementById("permanent-section-copy-1"))');
    r.run('__updateNonTempNodesViewportVisibility()');
    assert.equal(copy.classList.contains('low-detail-active'), false);
    assert.equal(permanent.classList.contains('low-detail-active'), true);
  } finally { r.close(); }
});

test('remote temporary-tree updates remain visible in the information view during low detail', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.innerHTML = '<div class="temp-bookmark-tree bookmark-tree"><div class="tree-item" data-node-id="old"></div></div>';
    r.run(`CanvasState.lowDetailActive = true;
      CanvasState.unloadedTempSectionTrees = new Set();
      function scanExpandedFolderCounts() { return {}; }
      function __buildTempSectionTreeFragment() {
        const fragment = document.createDocumentFragment();
        const row = document.createElement('div');
        row.className = 'tree-item';
        row.dataset.nodeId = 'updated';
        fragment.append(row);
        return fragment;
      }
      function setupTempSectionTreeInteractions() {}
      ${extract('refreshTempSectionTreeInPlace')}`);
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('refreshTempSectionTreeInPlace({ id: "one", dormant: true }, { forceBuildTree: false })');
    const tree = card.querySelector('.temp-bookmark-tree');
    assert.ok(tree.querySelector('[data-node-id="updated"]'));
    assert.notEqual(tree.style.display, 'none');
    assert.equal(card.classList.contains('temp-tree-unloaded'), false);
  } finally { r.close(); }
});

test('low-detail canvas event routing leaves the information view alone', () => {
  const r = fixture();
  try {
    r.run(`const CANVAS_LOW_DETAIL_SURFACE_SELECTOR = '.permanent-bookmark-section, .temp-canvas-node';
      function __forceOffCanvasZoomPerformanceForPointer() {}
      function __isCanvasLowDetailModeActive() { return true; }
      ${extract('__getEventTargetElement')}
      ${extract('__isLowDetailSurfaceActive')}
      ${extract('__resolveLowDetailSurfaceHostFromEvent')}`);
    const outside = r.document.getElementById('two');
    r.document.elementsFromPoint = () => [outside];
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const button = r.document.querySelector('#one button');
    r.window.testInfoTarget = button;
    assert.equal(r.run('__resolveLowDetailSurfaceHostFromEvent({ target: testInfoTarget, clientX: 20, clientY: 20 })'), null);
  } finally { r.close(); }
});

test('permanent copy receives incremental bookmark updates while in the information view', () => {
  const r = fixture();
  try {
    const get = name => {
      const start = historySource.indexOf(`function ${name}(`);
      const end = historySource.indexOf('\n}', start);
      assert.ok(start >= 0 && end >= 0);
      return historySource.slice(start, end + 2);
    };
    r.run(`let currentView = 'canvas';
      function escapePermanentDomPatchId(id) { return String(id); }
      function refreshPermanentLoadMoreState() {}
      ${['collectPermanentTreeDomPatchTargets', 'findPermanentTreeItemByChromeId', 'findPermanentTreeNodeByChromeId', 'applyPermanentRemoveDomPatch'].map(get).join('\n')}`);
    const main = r.document.createElement('section');
    main.className = 'permanent-bookmark-section';
    main.innerHTML = '<div id="bookmarkTree" class="bookmark-tree"><div class="tree-node"><div class="tree-item" data-node-id="bookmark"></div></div></div>';
    const copy = r.document.createElement('section');
    copy.id = 'copy';
    copy.className = 'permanent-bookmark-section permanent-section-copy';
    copy.dataset.permanentSectionCopyId = 'copy';
    copy.innerHTML = '<div class="bookmark-tree"><div class="tree-node"><div class="tree-item" data-node-id="bookmark"></div></div></div>';
    r.parent.append(main, copy);
    r.run('openCanvasInfoOverview(document.getElementById("copy"))');
    assert.equal(r.run('collectPermanentTreeDomPatchTargets().length'), 2);
    r.run('applyPermanentRemoveDomPatch("bookmark", {})');
    assert.equal(main.querySelector('[data-node-id="bookmark"]'), null);
    assert.equal(copy.querySelector('[data-node-id="bookmark"]'), null);
  } finally { r.close(); }
});

test('layout synchronization reuses the displayed permanent copy and closes it when removed', () => {
  const r = fixture();
  try {
    r.run(`
      let recreatedCopies = 0;
      function __extractPermanentLayoutFromCanvasNodes(nodes) { return { main: null, copiesById: nodes }; }
      function __readPermanentSectionCopies() { return []; }
      function __writePermanentSectionCopies() {}
      function __normalizePositiveInt(n) { return n || 0; }
      function __normalizePermanentViewShellProtocol(value) { return value; }
      function __collectPermanentViewDescriptionMarkdown() { return ''; }
      function __collectPermanentViewScrollState() { return {}; }
      function __collectPermanentViewFoldState() { return {}; }
      function __getPermanentSectionCopyId(el) { return el.dataset.permanentSectionCopyId; }
      function __applyPermanentViewShellToSectionElement(el, shell) { el.dataset.synced = shell.copyId; }
      function __createPermanentSectionCopyFromStorage() { recreatedCopies++; }
      ${extract('__getCanvasPermanentCopyElements')}
      ${extract('__applyPermanentLayoutFromCanvasNodes')}
    `);
    const copy = r.document.createElement('section');
    copy.id = 'copy';
    copy.className = 'permanent-bookmark-section permanent-section-copy';
    copy.dataset.permanentSectionCopyId = 'copy';
    r.parent.append(copy);
    r.run('openCanvasInfoOverview(document.getElementById("copy"))');
    r.run('__applyPermanentLayoutFromCanvasNodes({ copy: {} }, { removeMissingCopies: true })');
    assert.equal(r.run('recreatedCopies'), 0);
    assert.equal(copy.dataset.synced, 'copy');
    assert.ok(copy.closest('.canvas-info-lightbox-overlay.active'));
    r.run('__applyPermanentLayoutFromCanvasNodes({}, { removeMissingCopies: true })');
    assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
    assert.equal(r.document.getElementById('copy'), null);
  } finally { r.close(); }
});

test('information view resize changes only the sheet, respects zoom, and resets when reopened', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.style.width = '350px';
    card.style.height = '250px';
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    const widthHandle = sheet.querySelector('.canvas-info-resize-e');
    const corner = sheet.querySelector('.canvas-info-resize-se');
    Object.defineProperty(card, 'offsetWidth', { get: () => parseFloat(sheet.style.width) || 880 });
    Object.defineProperty(card, 'offsetHeight', { get: () => parseFloat(sheet.style.getPropertyValue('--canvas-info-height')) || 200 });
    overlay.__getScale = () => 2;
    widthHandle.dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 300, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 300, bubbles: true }));
    assert.equal(sheet.style.width, '980px');
    corner.dispatchEvent(new r.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    assert.equal(sheet.style.getPropertyValue('--canvas-info-height'), '220px');
    corner.click();
    assert.equal(sheet.style.width, '1080px');
    assert.equal(sheet.style.getPropertyValue('--canvas-info-height'), '320px');
    overlay.__closeLightbox();
    assert.equal(card.style.width, '350px');
    assert.equal(card.style.height, '250px');
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const newSheet = r.document.querySelector('.canvas-info-lightbox-sheet');
    assert.notEqual(newSheet.style.width, '1080px');
    assert.equal(newSheet.style.getPropertyValue('--canvas-info-height'), '');
  } finally { r.close(); }
});

test('the overview exit button restores the card and removes the edge and corner controls', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const sheet = r.document.querySelector('.canvas-info-lightbox-sheet');
    assert.equal(sheet.querySelectorAll('.canvas-info-resize-handle').length, 8);
    const close = r.document.querySelector('.canvas-info-lightbox-overlay [data-action="close"]');
    assert.equal(close.getAttribute('aria-label'), '退出大图');
    assert.equal(close.textContent.trim(), '');
    assert.ok(close.closest('.canvas-mermaid-lightbox-header'));
    assert.equal(close.querySelector('svg').getAttribute('aria-hidden'), 'true');
    close.click();
    assert.equal(card.parentElement, r.parent);
    assert.equal(card.querySelectorAll('.canvas-info-resize-handle').length, 0);
    assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
  } finally { r.close(); }
});

test('all eight directions resize the overview at its zoom while keeping the opposite edge fixed', () => {
  for (const cardClass of ['temp-canvas-node', 'permanent-bookmark-section', 'md-canvas-node']) {
    const r = fixture();
    try {
      const card = r.document.getElementById('one');
      card.className = cardClass;
      card.style.cssText = 'width:350px;height:250px;left:80px;top:90px';
      r.run('openCanvasInfoOverview(document.getElementById("one"))');
      const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
      const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
      Object.defineProperty(card, 'offsetWidth', { get: () => parseFloat(sheet.style.width) || 880 });
      Object.defineProperty(card, 'offsetHeight', { get: () => parseFloat(sheet.style.getPropertyValue('--canvas-info-height')) || 200 });
      overlay.__getScale = () => 2;
      for (const direction of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        sheet.style.width = '880px';
        sheet.style.setProperty('--canvas-info-height', '200px');
        overlay.__setInfoTranslate(50, 70);
        const handle = card.querySelector(`.canvas-info-resize-${direction}`);
        assert.ok(handle, `${cardClass} ${direction}`);
        handle.dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
        const start = overlay.__getTranslate();
        r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 140, clientY: 130, bubbles: true, cancelable: true }));
        r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 140, clientY: 130, bubbles: true }));
        const width = direction.includes('w') ? 860 : direction.includes('e') ? 900 : 880;
        const height = direction.includes('n') ? 185 : direction.includes('s') ? 215 : 200;
        assert.equal(sheet.style.width, `${width}px`, `${cardClass} ${direction} width`);
        assert.equal(sheet.style.getPropertyValue('--canvas-info-height'), `${height}px`, `${cardClass} ${direction} height`);
        assert.equal(overlay.__getTranslate().x, start.x + (direction.includes('w') ? 40 : 0), `${direction} anchor x`);
        assert.equal(overlay.__getTranslate().y, start.y + (direction.includes('n') ? 30 : 0), `${direction} anchor y`);
      }
      overlay.__closeLightbox();
      assert.equal(card.style.width, '350px');
      assert.equal(card.style.height, '250px');
      assert.equal(card.style.left, '80px');
      assert.equal(card.style.top, '90px');
      assert.equal(card.querySelector('.canvas-info-resize-handle'), null);
    } finally { r.close(); }
  }
});

test('deleting the displayed temp or blank card closes the view without affecting other deletions', () => {
  for (const kind of ['temp', 'blank']) {
    const r = fixture();
    try {
      r.run(`
        CanvasState.tempSections = [{ id: 'one' }];
        CanvasState.mdNodes = [{ id: 'two' }];
        function removeEdgesForNode() {}
        function scheduleBoundsUpdate() {}
        function scheduleScrollbarUpdate() {}
        function scheduleDormancyUpdate() {}
        ${extract('removeTempNode')}
        ${extract('removeMdNode')}
      `);
      const shown = kind === 'temp' ? 'one' : 'two';
      const other = kind === 'temp' ? 'two' : 'one';
      r.run(`openCanvasInfoOverview(document.getElementById('${shown}'))`);
      r.run(kind === 'temp' ? `removeMdNode('${other}', false, { skipSave: true })` : `removeTempNode('${other}', { skipSave: true })`);
      assert.ok(r.document.querySelector('.canvas-info-lightbox-overlay.active'));
      r.run(kind === 'temp' ? `removeTempNode('${shown}', { skipSave: true })` : `removeMdNode('${shown}', false, { skipSave: true })`);
      assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
      assert.equal(r.document.getElementById(shown), null);
    } finally { r.close(); }
  }
});

test('permanent copy controls open more actions and delete in the information view', () => {
  const r = fixture();
  try {
    r.run(`
      function __isPermanentSectionCopy(el) { return el.classList.contains('permanent-section-copy'); }
      function __getPermanentSectionCopyId(el) { return el.dataset.permanentSectionCopyId; }
      function __getPermanentSectionCanvasNodeId(el) { return el.id; }
      function __readPermanentSectionCopies() { return []; }
      function __writePermanentSectionCopies() {}
      function removeEdgesForNode() {}
      const PERMANENT_SECTION_SCROLL_KEY = 'scroll';
      const PERMANENT_SECTION_EXPANDED_KEY = 'expand';
      ${extract('removePermanentSectionCopy')}
    `);
    const card = r.document.createElement('section');
    card.id = 'copy';
    card.className = 'permanent-bookmark-section permanent-section-copy';
    card.dataset.permanentSectionCopyId = 'copy-id';
    card.innerHTML = '<button class="permanent-section-more-btn">More</button><button class="permanent-section-remove-btn">Delete</button>';
    r.parent.appendChild(card);
    let menuCalls = 0;
    r.window.showCanvasCardMoreActions = (button, target) => {
      menuCalls++;
      assert.equal(button.className, 'permanent-section-more-btn');
      assert.equal(target.type, 'permanent-copy');
      assert.equal(target.copyId, 'copy-id');
      assert.equal(target.sectionElement, card);
    };
    r.run('openCanvasInfoOverview(document.getElementById("copy"))');
    card.querySelector('.permanent-section-more-btn').click();
    assert.equal(menuCalls, 1);
    card.querySelector('.permanent-section-remove-btn').click();
    assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
    assert.equal(r.document.getElementById('copy'), null);
  } finally { r.close(); }
});

test('context-menu scope search closes the information view before opening the same scope', () => {
  for (const [type, id, kind] of [['temporary', 'one', 'temp'], ['md-node', 'two', 'blank'], ['permanent', 'one', 'permanent']]) {
    const r = fixture();
    try {
      const start = menuSource.indexOf('function __handleBookmarkTreeObjectMenuAction(');
      const end = menuSource.indexOf('\n}', start);
      r.run(menuSource.slice(start, end + 2));
      r.run('window.CanvasModule = { closeInfoOverview: __clearCanvasInfoOverview, clearMdSelection() {} }');
      const card = r.document.getElementById(id);
      let calls = 0;
      r.window.triggerAreaSearch = scope => {
        calls++;
        assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
        assert.equal(card.parentElement, r.parent);
        assert.equal(scope.kind, kind);
        assert.equal(scope.id, kind === 'permanent' ? 'permanentSection' : id);
      };
      r.run(`openCanvasInfoOverview(document.getElementById('${id}'))`);
      r.run(`__handleBookmarkTreeObjectMenuAction('search-scope', { type: '${type}', sectionElement: document.getElementById('${id}'), sectionId: '${id}', nodeId: '${id}' })`);
      assert.equal(calls, 1);
    } finally { r.close(); }
  }
});

test('nested Mermaid preview closes without closing the information view', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const info = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const wrapper = r.document.createElement('div');
    wrapper.innerHTML = '<svg viewBox="0 0 100 100"></svg>';
    r.document.getElementById('one').appendChild(wrapper);
    r.window.__openCanvasMermaidLightbox(wrapper);
    const diagram = r.document.querySelector('.canvas-mermaid-lightbox-overlay.active:not(.canvas-info-lightbox-overlay)');
    assert.ok(diagram);
    diagram.querySelector('[data-action="close"]').click();
    assert.ok(!diagram.classList.contains('active'));
    assert.ok(info.classList.contains('active'));
    assert.ok(info.contains(r.document.getElementById('one')));
    info.__closeLightbox();
    assert.equal(r.document.getElementById('one').parentElement, r.parent);
  } finally { r.close(); }
});

test('diagram and table views reopen with both scrollbars visible and an icon-only close button', () => {
  const r = fixture();
  try {
    for (const type of ['diagram', 'table']) {
      const wrapper = r.document.createElement('div');
      if (type === 'table') {
        wrapper.setAttribute('data-canvas-md-table', '');
        wrapper.innerHTML = '<table><tbody><tr><td>Test</td></tr></tbody></table>';
      } else wrapper.innerHTML = '<svg viewBox="0 0 100 100"></svg>';
      r.document.body.appendChild(wrapper);
      for (let i = 0; i < 2; i++) {
        r.window.__openCanvasMermaidLightbox(wrapper);
        const overlay = r.document.querySelector('.canvas-mermaid-lightbox-overlay.active:not(.canvas-info-lightbox-overlay)');
        const bars = overlay.querySelectorAll('.canvas-lightbox-scrollbar');
        assert.equal(bars.length, 2);
        for (const bar of bars) {
          const track = bar.querySelector('.scrollbar-track');
          assert.equal(track.hidden, false);
          assert.equal(r.document.getElementById(track.getAttribute('aria-controls')), overlay.querySelector('.pele-lightbox-sheet'));
          assert.ok(!bar.classList.contains('show-controls'));
          track.dispatchEvent(new r.window.MouseEvent('mouseenter'));
          assert.ok(bar.classList.contains('show-controls'));
          bar.querySelector('.scroll-hide').click();
          assert.equal(track.hidden, true);
        }
        const close = overlay.querySelector('[data-action="close"]');
        assert.ok(close.classList.contains('btn-close'));
        assert.equal(close.textContent.trim(), '');
        assert.equal(close.getAttribute('aria-label'), '关闭');
        assert.ok(close.closest('.canvas-mermaid-lightbox-header'));
        close.click();
        assert.equal(overlay.querySelectorAll('.canvas-lightbox-scrollbar').length, 0);
        assert.ok(!overlay.classList.contains('active'));
      }
    }
  } finally { r.close(); }
});

test('switching objects restores the first card and closing does not resurrect a deleted card', () => {
  const r = fixture();
  try {
    const one = r.document.getElementById('one');
    const two = r.document.getElementById('two');
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('openCanvasInfoOverview(document.getElementById("two"))');
    assert.equal(one.parentElement, r.parent);
    assert.ok(r.document.querySelector('.canvas-info-lightbox-overlay.active').contains(two));
    two.remove();
    r.document.querySelector('.canvas-info-lightbox-overlay.active').__closeLightbox();
    assert.equal(r.document.getElementById('two'), null);
  } finally { r.close(); }
});

test('information metrics attach to the live card and clean up before the card returns', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    let cleaned = false;
    r.window.CanvasInfoMetrics = { attach(element) {
      assert.equal(element, card);
      return () => {
        assert.ok(element.closest('.canvas-info-lightbox-overlay'));
        cleaned = true;
      };
    } };
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.document.querySelector('.canvas-info-lightbox-overlay.active').__closeLightbox();
    assert.equal(cleaned, true);
    assert.equal(card.parentElement, r.parent);
  } finally { r.close(); }
});
