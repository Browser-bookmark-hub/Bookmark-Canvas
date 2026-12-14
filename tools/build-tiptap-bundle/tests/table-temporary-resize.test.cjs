const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const moduleSource = fs.readFileSync(
  path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'),
  'utf8'
);

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, `Missing function ${name}`);
  return source.slice(start, end + 2);
}

function createHarness() {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://canvas.test',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;

  let nowMs = 1000;
  let rafSeq = 0;
  const rafQueue = new Map();
  win.performance.now = () => nowMs;
  win.requestAnimationFrame = (cb) => {
    rafSeq += 1;
    rafQueue.set(rafSeq, cb);
    return rafSeq;
  };
  win.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  const startIdx = moduleSource.indexOf('const CANVAS_TABLE_RESIZE_MIN_COL_WIDTH =');
  const endIdx = moduleSource.indexOf('\nlet activeSelectedDiagram = null;', startIdx);
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Missing table resize block');
  const resizeBlock = moduleSource.slice(startIdx, endIdx);

  const context = dom.getInternalVMContext();
  vm.runInContext(
    [
      'var currentLang = "zh_CN";',
      extractFunction(moduleSource, '__looksLikeHtmlTagContent'),
      extractFunction(moduleSource, '__sanitizeCanvasRichTextHtml'),
      extractFunction(moduleSource, '__cleanCanvasLiveDecorationsInDom'),
      resizeBlock,
    ].join('\n'),
    context
  );

  function flushRaf(stepMs = 16) {
    nowMs += stepMs;
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    entries.forEach(([, cb]) => cb(nowMs));
  }

  function advanceMs(ms) {
    nowMs += ms;
  }

  function mockRect(el, rect) {
    el.getBoundingClientRect = () => ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    });
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.offsetWidth ?? rect.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.offsetHeight ?? rect.height });
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => rect.clientWidth ?? rect.width });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => rect.clientHeight ?? rect.height });
    Object.defineProperty(el, 'offsetLeft', { configurable: true, get: () => rect.offsetLeft ?? 0 });
    Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => rect.offsetTop ?? 0 });
    Object.defineProperty(el, 'clientLeft', { configurable: true, get: () => rect.clientLeft ?? 0 });
    Object.defineProperty(el, 'clientTop', { configurable: true, get: () => rect.clientTop ?? 0 });
  }

  function buildTable({ colWidths = [150, 150], rowHeights = [30, 30], left = 0, top = 0, scale = 1, scrollBox = true } = {}) {
    const host = doc.createElement('div');
    if (scrollBox) host.className = 'canvas-md-table-scroll';
    const table = doc.createElement('table');
    const tbody = doc.createElement('tbody');
    const totalW = colWidths.reduce((a, b) => a + b, 0);
    const totalH = rowHeights.reduce((a, b) => a + b, 0);

    let y = 0;
    rowHeights.forEach((rh) => {
      const tr = doc.createElement('tr');
      let x = 0;
      colWidths.forEach((cw) => {
        const td = doc.createElement('td');
        td.textContent = 'cell';
        mockRect(td, {
          left: left + x * scale,
          top: top + y * scale,
          width: cw * scale,
          height: rh * scale,
          offsetWidth: cw,
          offsetHeight: rh,
        });
        tr.appendChild(td);
        x += cw;
      });
      mockRect(tr, {
        left,
        top: top + y * scale,
        width: totalW * scale,
        height: rh * scale,
        offsetWidth: totalW,
        offsetHeight: rh,
      });
      tbody.appendChild(tr);
      y += rh;
    });

    table.appendChild(tbody);
    host.appendChild(table);
    doc.body.appendChild(host);

    mockRect(table, {
      left,
      top,
      width: totalW * scale,
      height: totalH * scale,
      offsetWidth: totalW,
      offsetHeight: totalH,
    });
    mockRect(host, {
      left,
      top,
      width: totalW * scale,
      height: totalH * scale,
      offsetWidth: totalW,
      offsetHeight: totalH,
    });

    return { host, table, mockRect };
  }

  return {
    dom,
    win,
    doc,
    context,
    flushRaf,
    advanceMs,
    buildTable,
    close: () => dom.window.close(),
  };
}

test('first activation frame applies initial delta immediately without ramping from zero and idle rAF frames preserve velocity', () => {
  const h = createHarness();
  try {
    const { host, table } = h.buildTable({ colWidths: [200, 200], rowHeights: [32, 32] });
    const session = h.context.__enableCanvasTableTemporaryResize(table, { host });
    const handle = session.handleElements.find((e) => e.kind === 'col' && e.index === 0).element;

    const downEvent = new h.win.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 16 });
    downEvent.pointerId = 1;
    h.context.__startCanvasTableResizeDrag(session, handle, 'col', 0, downEvent, { kind: 'col', index: 0, ambiguous: false });

    // 首次跨过 3px 激活阈值（4px）：第一帧就应立刻生效，不应被归零吞掉
    const move1 = new h.win.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 204, clientY: 16 });
    move1.pointerId = 1;
    h.doc.dispatchEvent(move1);
    h.flushRaf(8);

    assert.equal(session.hasCustomWidths, true);
    assert.equal(Math.round(session.widths[0]), 204);

    // 连续快速拖动（60Hz 输入在 120Hz rAF 中间会有空转帧），确保不会退化卡滞
    const move2 = new h.win.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 264, clientY: 16 });
    move2.pointerId = 1;
    h.doc.dispatchEvent(move2);
    h.flushRaf(8); // 有新采样
    const afterSample = session.widths[0];
    h.flushRaf(8); // 空转帧（无新 pointermove）
    const afterIdleRaf = session.widths[0];
    assert.ok(afterIdleRaf > afterSample, `idle catch-up rAF should advance smoothly (${afterSample} -> ${afterIdleRaf})`);

    // 微小回退（<= 1.5px）应被反向迟滞抑制，不抖动
    const peak = session.widths[0];
    const jitter = new h.win.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 263, clientY: 16 });
    jitter.pointerId = 1;
    h.doc.dispatchEvent(jitter);
    h.flushRaf(8);
    assert.ok(session.widths[0] >= peak - 1, '1px micro-jitter reversal should be damped by hysteresis');

    const upEvent = new h.win.MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 264, clientY: 16 });
    upEvent.pointerId = 1;
    h.doc.dispatchEvent(upEvent);
  } finally {
    h.close();
  }
});

test('hit-testing ignores native scrollbar gutter and marks end-edge handles', () => {
  const h = createHarness();
  try {
    const { host, table, mockRect } = h.buildTable({ colWidths: [150, 150], rowHeights: [30, 30] });
    // 模拟 host 底部存在 15px 原生横向滚动条（offsetHeight = 75, clientHeight = 60）
    mockRect(host, {
      left: 0,
      top: 0,
      width: 300,
      height: 75,
      offsetWidth: 300,
      offsetHeight: 75,
      clientWidth: 300,
      clientHeight: 60,
    });
    const session = h.context.__enableCanvasTableTemporaryResize(table, { host });

    // 末列、末行手柄应带 .is-end-edge，防止向右/下突出 7px 撑出滚动条
    const lastColHandle = session.handleElements.find((e) => e.kind === 'col' && e.index === 1).element;
    const lastRowHandle = session.handleElements.find((e) => e.kind === 'row' && e.index === 1).element;
    assert.ok(lastColHandle.classList.contains('is-end-edge'));
    assert.ok(lastRowHandle.classList.contains('is-end-edge'));

    // 点击落在表格最后一行底边（y=59，仍在 clientHeight=60 内）应正常命中行边界
    const insideHit = h.context.__getCanvasTableResizeBoundaryCandidates(session, { clientX: 80, clientY: 59 });
    assert.ok(insideHit && insideHit.row && insideHit.row.index === 1);

    // 点击落在底部滚动条轨道内（y=64，距底边仅 4px 但 > clientHeight=60）必须返回 null，不劫持滚动条
    const scrollbarHit = h.context.__getCanvasTableResizeBoundaryCandidates(session, { clientX: 80, clientY: 64 });
    assert.equal(scrollbarHit, null);
  } finally {
    h.close();
  }
});

test('__cleanCanvasLiveDecorationsInDom and __sanitizeCanvasRichTextHtml strip resize artifacts and runtime colgroup', () => {
  const h = createHarness();
  try {
    const { host, table } = h.buildTable({ colWidths: [120, 180], rowHeights: [30, 30] });
    const session = h.context.__enableCanvasTableTemporaryResize(table, { host });
    h.context.__ensureCanvasTableResizeCustomLayout(session);
    h.context.__applyCanvasTableDimensionStep(session, 'col', 0, session.widths.slice(), session.heights.slice(), 20);
    h.context.__applyCanvasTableDimensionStep(session, 'row', 0, session.widths.slice(), session.heights.slice(), 10);

    assert.ok(table.hasAttribute('data-canvas-table-resize-id'));
    assert.ok(table.querySelector('colgroup[data-canvas-table-resize-colgroup]'));
    assert.ok(table.querySelector('[data-canvas-table-resize-row]'));
    assert.ok(host.querySelector('.canvas-table-resize-overlay'));

    const cloneForDomClean = host.cloneNode(true);
    h.context.__cleanCanvasLiveDecorationsInDom(cloneForDomClean);
    assert.equal(cloneForDomClean.querySelector('.canvas-table-resize-overlay'), null);
    assert.equal(cloneForDomClean.querySelector('colgroup[data-canvas-table-resize-colgroup]'), null);
    assert.equal(cloneForDomClean.querySelector('[data-canvas-table-resize-row]'), null);
    assert.equal(cloneForDomClean.querySelector('table').hasAttribute('data-canvas-table-resize-id'), false);

    const sanitized = h.context.__sanitizeCanvasRichTextHtml(host.innerHTML);
    assert.ok(!sanitized.includes('data-canvas-table-resize-id'), sanitized);
    assert.ok(!sanitized.includes('data-canvas-table-resize-row'), sanitized);
    assert.ok(!sanitized.includes('data-canvas-table-resize-colgroup'), sanitized);
  } finally {
    h.close();
  }
});

test('lightbox column resize mirrors proportionally to narrower card table', () => {
  const h = createHarness();
  try {
    const card = h.buildTable({ colWidths: [150, 150], rowHeights: [30, 30] }); // 300px wide
    const lightbox = h.buildTable({ colWidths: [450, 450], rowHeights: [36, 36] }); // 900px wide (3x)
    const lbSession = h.context.__enableCanvasTableTemporaryResize(lightbox.table, {
      host: lightbox.host,
      mirrorTable: card.table,
      inlineTableWidth: true,
    });
    h.context.__ensureCanvasTableResizeCustomLayout(lbSession);
    h.context.__applyCanvasTableDimensionStep(lbSession, 'col', 0, lbSession.widths.slice(), lbSession.heights.slice(), 90);
    h.context.__commitCanvasTableResizeLayout(lbSession, {
      kind: 'col',
      index: 0,
      delta: 90,
      sourceTableWidth: 900,
    });

    const cardLayout = h.context.__exportCanvasTableTemporaryLayout(card.table);
    assert.ok(cardLayout);
    // 90 / 900 = +10%，镜像到 300px 的卡片表应为 +30px -> [180, 120]
    assert.equal(Math.round(cardLayout.widths[0]), 180);
    assert.equal(Math.round(cardLayout.widths[1]), 120);
  } finally {
    h.close();
  }
});
