const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js'), 'utf8');

function fixture() {
  const dom = new JSDOM('<!doctype html><div id="sidebar" class="sidebar"><div id="canvasDirectoryTree" class="canvas-directory-tree"></div></div><div id="canvasContent"><section id="permanentSection" class="permanent-bookmark-section"></section><section id="temp1" class="temp-canvas-node"></section></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const root = window.document.getElementById('canvasDirectoryTree');
  Object.defineProperty(root, 'offsetWidth', { value: 200 });
  const opened = [];
  const materialized = [];
  window.escapeHtml = value => String(value);
  window.CanvasModule = {
    CanvasState: {
      tempSections: [{ id: 'temp1', title: 'Temporary', items: [], x: 0, y: 0, width: 200, height: 160 }],
      mdNodes: [
        { id: 'blank1', text: 'Blank note', x: 400, y: 0, width: 200, height: 160 },
        { id: 'group1', subtype: 'card-group', label: 'Group', x: 900, y: 0, width: 200, height: 160 },
      ],
      edges: [{ id: 'edge1', label: 'Connection', fromNode: 'temp1', toNode: 'blank1' }],
      permanentLayout: {},
    },
    openInfoOverview: element => opened.push(element),
    materializeMaximizedNodeFromDescriptor: descriptor => {
      materialized.push(descriptor);
      const element = window.document.createElement('section');
      element.id = descriptor.id;
      window.document.getElementById('canvasContent').appendChild(element);
      return element;
    },
  };
  window.localStorage.setItem('bcs:sidebar:directory_pinned_keys', JSON.stringify(['temp-split-other-temp1', 'permanent-main']));
  window.eval(source);
  window.CanvasSidebarDirectory.init();
  return { window, root, opened, materialized, close: () => dom.window.close() };
}

const frame = () => new Promise(resolve => setTimeout(resolve, 80));

test('folder summaries keep interactive controls outside the summary element', async () => {
  const f = fixture();
  try {
    await frame();
    const offenders = [];
    f.root.querySelectorAll('summary').forEach(summary => {
      summary.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [tabindex]').forEach(control => {
        offenders.push(`${summary.closest('.canvas-dir-folder')?.dataset.nodeKey || summary.className}: ${control.tagName}.${control.className}`);
      });
    });
    assert.deepEqual(offenders, []);

    const folder = f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"]');
    assert.ok(folder);
    assert.equal(folder.firstElementChild.tagName, 'SUMMARY');
    assert.equal(folder.querySelector(':scope > summary button'), null);
    assert.ok(folder.querySelector(':scope > .canvas-dir-folder-delete-wrap button'));

    const pinnedFolder = f.root.querySelector('.canvas-dir-pinned-folder');
    assert.ok(pinnedFolder);
    assert.equal(pinnedFolder.firstElementChild.tagName, 'SUMMARY');
    assert.equal(pinnedFolder.querySelector(':scope > summary button'), null);
    assert.ok(pinnedFolder.querySelector(':scope > .canvas-dir-folder-delete-wrap .canvas-dir-pinned-copy-btn'));
  } finally { f.close(); }
});

test('mini folder popovers read actions moved outside the summary', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await frame();
    const summary = f.root.querySelector('.canvas-dir-pinned-summary');
    assert.ok(summary);
    summary.dispatchEvent(new f.window.FocusEvent('focusin', { bubbles: true }));
    const popover = f.window.document.querySelector('.sidebar-mini-actions-popover');
    assert.ok(popover);
    assert.ok(popover.querySelector('.canvas-dir-area-search-btn'));
    assert.ok(popover.querySelector('.canvas-dir-pinned-copy-btn'));
  } finally { f.close(); }
});

test('directory opens the selected permanent or temporary card, materializing a missing shell', async () => {
  const f = fixture();
  try {
    await frame();
    const main = f.root.querySelector('.canvas-dir-info-overview-btn[data-node-overview-key="permanent-main"]');
    const temp = f.root.querySelector('.canvas-dir-info-overview-btn[data-node-overview-key="temp-split-other-temp1"]');
    assert.ok(main && temp);
    main.click();
    temp.click();
    assert.deepEqual(f.opened.map(el => el.id), ['permanentSection', 'temp1']);
    f.window.document.getElementById('temp1').remove();
    temp.click();
    assert.equal(f.materialized.at(-1).type, 'temp-node');
    assert.equal(f.materialized.at(-1).id, 'temp1');
    assert.equal(f.opened.at(-1).id, 'temp1');
  } finally { f.close(); }
});

test('pinned and regular directory actions locate and fit, including the mini popover', async () => {
  const f = fixture();
  try {
    await frame();
    const calls = [];
    f.window.CanvasModule.locateSection = (id, zoom) => calls.push([id, zoom]);
    for (let depth = 0; depth < 4; depth++) {
      f.root.querySelectorAll('.canvas-dir-folder:not([open])').forEach(folder => {
        folder.open = true;
        folder.dispatchEvent(new f.window.Event('toggle'));
      });
      await frame();
    }
    const categoryButtons = f.root.querySelectorAll('.canvas-dir-folder-locate[data-node-locate-key]');
    for (const button of categoryButtons) {
      assert.ok(!button.dataset.nodeLocateKey.startsWith('folder-'), button.dataset.nodeLocateKey);
    }
    const pinned = f.root.querySelector('.canvas-dir-pinned-item[data-pinned-key="temp-split-other-temp1"]');
    const regular = Array.from(f.root.querySelectorAll('.canvas-dir-folder-locate[data-node-locate-key="temp-split-other-temp1"]'))
      .find(button => !button.closest('.canvas-dir-pinned-item'));
    assert.ok(pinned && regular);
    for (const button of [pinned.querySelector('.canvas-dir-folder-locate'), regular]) {
      assert.equal(button.getAttribute('aria-label'), '定位并放大');
      button.click();
    }
    f.window.document.getElementById('sidebar').classList.add('mini');
    pinned.querySelector('.canvas-dir-item-btn').dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const mini = f.window.document.querySelector('.sidebar-mini-actions-popover .canvas-dir-folder-locate');
    assert.ok(mini);
    assert.equal(mini.getAttribute('aria-label'), '定位并放大');
    mini.click();
    assert.deepEqual(calls, [['temp1', 'fit'], ['temp1', 'fit'], ['temp1', 'fit']]);
    await Promise.resolve();
  } finally { f.close(); }
});

test('wide directory actions show their own tooltip and dismiss it on Escape', async () => {
  const f = fixture();
  try {
    await frame();
    for (let depth = 0; depth < 4; depth++) {
      f.root.querySelectorAll('.canvas-dir-folder:not([open])').forEach(folder => {
        folder.open = true;
        folder.dispatchEvent(new f.window.Event('toggle'));
      });
      await frame();
    }
    const selectors = [
      '.canvas-dir-pin-btn', '.canvas-dir-unpin-btn', '.canvas-dir-folder-locate',
      '.canvas-dir-area-search-btn', '.canvas-dir-info-overview-btn', '.canvas-dir-folder-delete',
      '.canvas-dir-pinned-copy-btn'
    ];
    for (const selector of selectors) {
      const button = f.root.querySelector(selector);
      assert.ok(button, selector);
      assert.equal(button.tagName, 'BUTTON', selector);
      button.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      const tip = f.window.document.querySelector('.canvas-dir-action-tooltip');
      assert.ok(tip, selector);
      assert.equal(tip.getAttribute('role'), 'tooltip');
      assert.equal(tip.textContent, button.getAttribute('aria-label'), selector);
      assert.equal(button.getAttribute('title'), '');
      f.window.document.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip'), null);
    }
    const hoverTarget = f.root.querySelector('.canvas-dir-info-overview-btn');
    const originalTitle = hoverTarget.title;
    hoverTarget.dispatchEvent(new f.window.MouseEvent('pointerover', { bubbles: true }));
    const hoverTip = f.window.document.querySelector('.canvas-dir-action-tooltip');
    hoverTarget.dispatchEvent(new f.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: hoverTip }));
    hoverTip.dispatchEvent(new f.window.Event('pointerenter'));
    await new Promise(resolve => setTimeout(resolve, 330));
    assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip'), hoverTip);
    hoverTip.dispatchEvent(new f.window.Event('pointerleave'));
    await new Promise(resolve => setTimeout(resolve, 330));
    assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip'), null);
    assert.equal(hoverTarget.title, originalTitle);
    const locate = f.root.querySelector('.canvas-dir-folder-locate');
    locate.focus();
    assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip').textContent, '定位并放大');
    f.root.querySelector('.canvas-dir-folder-delete').click();
    await frame();
    const confirmation = f.root.querySelector('.canvas-dir-folder-delete-confirm, .canvas-dir-folder-delete-current');
    assert.ok(confirmation);
    for (const button of confirmation.parentElement.querySelectorAll('button')) {
      button.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip').textContent, button.getAttribute('aria-label'));
      f.window.document.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    f.window.CanvasSidebarDirectory.refresh({ force: true });
    await frame();
    assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip'), null);
    f.window.document.getElementById('sidebar').classList.add('mini');
    const pinned = f.root.querySelector('.canvas-dir-pinned-item .canvas-dir-folder-locate');
    pinned.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.equal(f.window.document.querySelector('.canvas-dir-action-tooltip'), null);
    await Promise.resolve();
  } finally { f.close(); }
});

test('clicking another directory action dismisses delete confirmation without swallowing the action', async () => {
  const f = fixture();
  try {
    await frame();
    for (let depth = 0; depth < 4; depth++) {
      f.root.querySelectorAll('.canvas-dir-folder:not([open])').forEach(folder => {
        folder.open = true;
        folder.dispatchEvent(new f.window.Event('toggle'));
      });
      await frame();
    }
    const tempDelete = f.root.querySelector('.canvas-dir-folder-delete[data-node-delete-key="temp-split-other-temp1"]');
    assert.ok(tempDelete);
    tempDelete.click();
    await frame();
    assert.ok(f.root.querySelector('.canvas-dir-folder-delete-wrap.is-open'));
    let located = 0;
    f.window.CanvasModule.locatePermanent = () => { located++; };
    const otherLocate = [...f.root.querySelectorAll('.canvas-dir-folder-locate[data-node-locate-key="permanent-main"]')]
      .find(button => !button.closest('.canvas-dir-pinned-item'));
    assert.ok(otherLocate);
    otherLocate.click();
    assert.equal(located, 1);
    await frame();
    assert.equal(f.root.querySelector('.canvas-dir-folder-delete-wrap.is-open'), null);
    const newDelete = f.root.querySelector('.canvas-dir-folder-delete[data-node-delete-key="temp-split-other-temp1"]');
    newDelete.click();
    await frame();
    const cancel = f.root.querySelector('.canvas-dir-folder-delete-cancel[data-node-delete-key="temp-split-other-temp1"]');
    assert.ok(cancel);
    cancel.click();
    await frame();
    assert.equal(f.root.querySelector('.canvas-dir-folder-delete-wrap.is-open'), null);
    await Promise.resolve();
  } finally { f.close(); }
});

test('stale pinned target cannot leave the click highlight active', async () => {
  const f = fixture();
  try {
    await frame();
    const button = f.root.querySelector('.canvas-dir-pinned-item-btn');
    assert.ok(button);
    button.dataset.nodeKey = 'missing-target';
    button.click();
    assert.ok(button.classList.contains('active'));
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(button.classList.contains('active'), false);
  } finally { f.close(); }
});

test('mini sidebar exposes the information view in a pinned card action popover', async () => {
  const f = fixture();
  try {
    await frame();
    const sidebar = f.window.document.getElementById('sidebar');
    sidebar.classList.add('mini');
    await Promise.resolve();
    const row = f.root.querySelector('.canvas-dir-pinned-item[data-pinned-key="temp-split-other-temp1"]');
    assert.ok(row);
    row.querySelector('.canvas-dir-item-btn').dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const button = f.window.document.querySelector('.sidebar-mini-actions-popover .canvas-dir-info-overview-btn');
    assert.ok(button);
    button.click();
    assert.equal(f.opened.at(-1).id, 'temp1');
  } finally { f.close(); }
});

test('the pinned-section hover label identifies the pinned area in the mini sidebar', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const summary = f.root.querySelector('.canvas-dir-pinned-summary');
    assert.ok(summary);
    assert.equal(summary.dataset.miniTooltipTitle, '置顶区域');
    assert.match(summary.title, /^置顶 \(/);
    summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-title').textContent, '置顶区域');
  } finally { f.close(); }
});

test('mini sidebar exposes unpinned permanent and temporary cards from their categories', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.localStorage.setItem('bcs:sidebar:directory_pinned_keys', '[]');
    f.window.CanvasSidebarDirectory.refresh({ force: true });
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    for (const [key, expected] of [['folder-permanent', 'permanentSection'], ['folder-temporary', 'temp1']]) {
      const folder = f.root.querySelector(`.canvas-dir-folder[data-node-key="${key}"] > summary`);
      assert.ok(folder);
      folder.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      const entry = f.window.document.querySelector('.sidebar-mini-overview-entry .sidebar-mini-entry-overview');
      assert.ok(entry);
      entry.click();
      assert.equal(f.opened.at(-1).id, expected);
    }
  } finally { f.close(); }
});

test('all five mini categories expose their candidates and supported actions', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const categories = [
      ['folder-permanent', true], ['folder-temporary', true], ['folder-blank', true],
      ['folder-other', false], ['folder-card-groups', false],
    ];
    for (const [key, hasOverview] of categories) {
      const summary = f.root.querySelector(`.canvas-dir-folder[data-node-key="${key}"] > summary`);
      assert.ok(summary, key);
      summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      const popover = f.window.document.querySelector('.sidebar-mini-actions-popover');
      const heading = popover.querySelector('.sidebar-mini-actions-title-row');
      assert.ok(heading && heading.querySelector('.sidebar-mini-actions-title'), key);
      assert.ok(heading.querySelector('.canvas-dir-area-search-btn'), `category search must be next to ${key}`);
      const row = f.window.document.querySelector('.sidebar-mini-overview-entry');
      assert.ok(row, `candidate missing for ${key}`);
      assert.ok(row.querySelector('.sidebar-mini-entry-locate'), key);
      assert.ok(row.querySelector('.sidebar-mini-entry-search'), key);
      assert.ok(row.querySelector('.sidebar-mini-entry-pin'), key);
      assert.ok(row.querySelector('.sidebar-mini-entry-locate i.fa-search-plus'), key);
      assert.ok(row.querySelector('.sidebar-mini-entry-pin.canvas-dir-pin-btn'), key);
      assert.equal(!!row.querySelector('.sidebar-mini-entry-overview'), hasOverview, key);
    }
  } finally { f.close(); }
});

test('mini category popovers fit beside either sidebar in a narrow viewport', async () => {
  const f = fixture();
  try {
    await frame();
    Object.defineProperty(f.window, 'innerWidth', { value: 300, configurable: true });
    const sidebar = f.window.document.getElementById('sidebar');
    sidebar.classList.add('mini');
    const folder = f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"]');
    const summary = folder.querySelector(':scope > summary');
    const originalRect = f.window.HTMLElement.prototype.getBoundingClientRect;
    let right = false;
    folder.getBoundingClientRect = () => ({ left: right ? 252 : 0, right: right ? 300 : 48, top: 100, height: 32 });
    f.window.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('sidebar-mini-actions-popover')) {
        const width = Math.min(300, parseFloat(this.style.maxWidth) || 300);
        return { width, height: 150 };
      }
      return originalRect.call(this);
    };
    for (right of [false, true]) {
      sidebar.classList.toggle('position-right', right);
      summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      f.window.dispatchEvent(new f.window.Event('resize'));
      const popover = f.window.document.querySelector('.sidebar-mini-actions-popover');
      assert.equal(popover.style.maxWidth, '236px');
      assert.equal(popover.style.left, right ? '8px' : '56px');
    }
    await Promise.resolve();
  } finally { f.close(); }
});

test('clicking a mini directory item or anchor closes its hover popover after navigation', async () => {
  const f = fixture();
  try {
    await frame();
    const sidebar = f.window.document.getElementById('sidebar');
    sidebar.classList.add('mini');
    const calls = [];
    f.window.CanvasModule.locateSection = id => calls.push(id);
    const item = f.root.querySelector('.canvas-dir-pinned-item[data-pinned-key="temp-split-other-temp1"] .canvas-dir-item-btn');
    item.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.ok(f.window.document.querySelector('.sidebar-mini-actions-popover'));
    item.click();
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null);
    assert.deepEqual(calls, ['temp1']);
    await new Promise(resolve => setTimeout(resolve, 750));
    item.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null, 'remaining over the clicked item must not reopen the popover');
    item.dispatchEvent(new f.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: sidebar }));
    item.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.ok(f.window.document.querySelector('.sidebar-mini-actions-popover'), 'leaving and returning reopens the popover');
    item.click();

    const panel = f.window.document.createElement('div');
    panel.id = 'canvasHistoryPanel';
    sidebar.appendChild(panel);
    f.window.localStorage.setItem('canvasManualAnchorSlots', JSON.stringify([{ name: 'Saved', x: 0, y: 0, zoom: 1 }]));
    f.window.CanvasModule.navigateToViewport = anchor => { calls.push(anchor.name); return true; };
    f.window.CanvasSidebarDirectory.renderHistoryPanel();
    await frame();
    const row = panel.querySelector('.anchor-slot-row');
    assert.ok(row);
    row.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null, 'a new target waits for the navigation delay');
    await new Promise(resolve => setTimeout(resolve, 750));
    assert.ok(f.window.document.querySelector('.sidebar-mini-actions-popover'));
    row.click();
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null);
    assert.deepEqual(calls, ['temp1', 'temp1', 'Saved']);
    await frame();
    const updatedRow = panel.querySelector('.anchor-slot-row');
    updatedRow.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null, 'a refreshed anchor row stays dismissed');
    updatedRow.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.ok(f.window.document.querySelector('.sidebar-mini-actions-popover'), 'keyboard actions can open immediately');
  } finally { f.close(); }
});

test('candidate buttons use a floating tooltip outside the scroll container and clean it up', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"] > summary')
      .dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const pin = f.window.document.querySelector('.sidebar-mini-entry-pin');
    pin.dispatchEvent(new f.window.Event('pointerenter'));
    const tooltip = f.window.document.querySelector('.sidebar-mini-floating-action-tooltip');
    assert.ok(tooltip);
    assert.equal(tooltip.textContent, '取消置顶');
    assert.equal(tooltip.parentElement, f.window.document.body);
    assert.equal(pin.getAttribute('aria-describedby'), tooltip.id);
    assert.ok(pin.classList.contains('is-pinned'));
    f.window.document.querySelector('.sidebar-mini-overview-entries').dispatchEvent(new f.window.Event('scroll'));
    assert.equal(tooltip.isConnected, false);
    assert.equal(pin.hasAttribute('aria-describedby'), false);
  } finally { f.close(); }
});

test('mini blank candidate opens a lazy card and pinned blank exposes the same information button', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    const summary = f.root.querySelector('.canvas-dir-folder[data-node-key="folder-blank"] > summary');
    summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    f.window.document.querySelector('.sidebar-mini-entry-overview').click();
    assert.equal(f.materialized.at(-1).type, 'md-node');
    assert.equal(f.materialized.at(-1).id, 'blank1');
    assert.equal(f.opened.at(-1).id, 'blank1');
    summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    f.window.document.querySelector('.sidebar-mini-entry-pin').click();
    await frame();
    const pinned = f.root.querySelector('.canvas-dir-pinned-item[data-pinned-key="blank-blank1"] .canvas-dir-item-btn');
    assert.ok(pinned);
    pinned.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const overview = f.window.document.querySelector('.sidebar-mini-actions-popover .canvas-dir-info-overview-btn');
    assert.ok(overview);
    overview.click();
    assert.equal(f.opened.at(-1).id, 'blank1');
  } finally { f.close(); }
});

test('scrolling the candidate list keeps its mini popover open', async () => {
  const f = fixture();
  try {
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"] > summary')
      .dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const list = f.window.document.querySelector('.sidebar-mini-overview-entries');
    assert.ok(list);
    list.dispatchEvent(new f.window.Event('scroll'));
    assert.ok(list.isConnected);
    f.window.dispatchEvent(new f.window.Event('scroll'));
    assert.equal(list.isConnected, false);
  } finally { f.close(); }
});

test('mini candidate search and locate use the selected connection target', async () => {
  const f = fixture();
  try {
    await frame();
    const located = [];
    const searched = [];
    f.window.CanvasModule.locateEdge = id => located.push(id);
    f.window.triggerAreaSearch = scope => searched.push(scope);
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const summary = f.root.querySelector('.canvas-dir-folder[data-node-key="folder-other"] > summary');
    summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    f.window.document.querySelector('.sidebar-mini-entry-search').click();
    assert.equal(searched[0].kind, 'edge');
    assert.equal(searched[0].id, 'edge1');
    assert.ok(searched[0].memberIds.includes('temp1'));
    summary.dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    f.window.document.querySelector('.sidebar-mini-entry-locate').click();
    assert.deepEqual(located, ['edge1']);
  } finally { f.close(); }
});

test('clicking a candidate row or its title uses the same locate and zoom action as its button', async () => {
  const f = fixture();
  try {
    await frame();
    const calls = [];
    f.window.CanvasModule.locatePermanent = zoom => calls.push(['permanent', zoom]);
    f.window.CanvasModule.locateSection = (id, zoom) => calls.push(['section', id, zoom]);
    f.window.CanvasModule.locateElement = (element, zoom) => calls.push(['element', element.id, zoom]);
    f.window.CanvasModule.locateEdge = (id, zoom) => calls.push(['edge', id, zoom]);
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const keys = ['folder-permanent', 'folder-temporary', 'folder-blank', 'folder-other', 'folder-card-groups'];
    for (const [index, key] of keys.entries()) {
      const open = () => f.root.querySelector(`.canvas-dir-folder[data-node-key="${key}"] > summary`)
        .dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      open();
      const row = f.window.document.querySelector('.sidebar-mini-overview-entry');
      const title = row.querySelector('.sidebar-mini-overview-entry-title');
      assert.equal(title.tagName, 'BUTTON', 'candidate title remains keyboard accessible');
      calls.length = 0;
      (index % 2 ? title : row).click();
      const fromRow = calls.map(call => [...call]);
      assert.ok(fromRow.length, key);
      assert.equal(f.window.document.querySelector('.sidebar-mini-actions-popover'), null);
      open();
      calls.length = 0;
      f.window.document.querySelector('.sidebar-mini-entry-locate').click();
      assert.deepEqual(calls, fromRow, key);
    }
  } finally { f.close(); }
});

test('candidate action buttons do not trigger the row locate action', async () => {
  const f = fixture();
  try {
    await frame();
    const calls = [];
    const searches = [];
    f.window.CanvasModule.locateSection = (...args) => calls.push(args);
    f.window.triggerAreaSearch = scope => searches.push(scope);
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const open = () => f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"] > summary')
      .dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    open();
    f.window.document.querySelector('.sidebar-mini-entry-search').click();
    assert.equal(searches.length, 1);
    assert.equal(calls.length, 0);
    open();
    f.window.document.querySelector('.sidebar-mini-entry-overview').click();
    assert.equal(f.opened.at(-1).id, 'temp1');
    assert.equal(calls.length, 0);
    open();
    f.window.document.querySelector('.sidebar-mini-entry-pin').click();
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(f.window.localStorage.getItem('bcs:sidebar:directory_pinned_keys')).includes('temp-split-other-temp1'), false);
  } finally { f.close(); }
});

test('mini category and candidate colors follow their independent appearance settings and refresh live', async () => {
  const f = fixture();
  try {
    const settings = { menuDefaultColorSync: true, menuLocatableColorSync: true };
    f.window.CanvasModule.getCanvasOtherSettings = () => settings;
    f.window.CanvasModule.CanvasState.tempSections[0].color = '#d93025';
    await frame();
    f.window.CanvasSidebarDirectory.refresh({ force: true });
    await frame();
    f.window.document.getElementById('sidebar').classList.add('mini');
    await Promise.resolve();
    const summary = () => f.root.querySelector('.canvas-dir-folder[data-node-key="folder-temporary"] > summary');
    summary().dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
    const ensurePopover = () => {
      if (!f.window.document.querySelector('.sidebar-mini-actions-popover')) {
        summary().dispatchEvent(new f.window.Event('pointerover', { bubbles: true }));
      }
    };
    const categoryColor = () => { ensurePopover(); return f.window.document.querySelector('.sidebar-mini-actions-title').style.color; };
    const candidateColor = () => { ensurePopover(); return f.window.document.querySelector('.sidebar-mini-overview-entry-title').style.color; };
    const initialCategoryColor = categoryColor();
    assert.ok(initialCategoryColor && initialCategoryColor !== 'rgb(136, 136, 136)');
    assert.equal(candidateColor(), 'rgb(217, 48, 37)');

    settings.menuLocatableColorSync = false;
    f.window.dispatchEvent(new f.window.CustomEvent('canvas-other-settings-updated'));
    await frame();
    assert.equal(categoryColor(), initialCategoryColor);
    assert.equal(candidateColor(), 'rgb(136, 136, 136)');

    settings.menuDefaultColorSync = false;
    settings.menuLocatableColorSync = true;
    f.window.dispatchEvent(new f.window.CustomEvent('canvas-other-settings-updated'));
    await frame();
    assert.equal(categoryColor(), 'rgb(136, 136, 136)');
    assert.equal(candidateColor(), 'rgb(217, 48, 37)');

    settings.menuLocatableColorSync = false;
    f.window.dispatchEvent(new f.window.CustomEvent('canvas-other-settings-updated'));
    await frame();
    assert.equal(categoryColor(), 'rgb(136, 136, 136)');
    assert.equal(candidateColor(), 'rgb(136, 136, 136)');
  } finally { f.close(); }
});
