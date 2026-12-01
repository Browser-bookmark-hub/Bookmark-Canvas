const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
const extract = (name) => {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  if (start < 0 || end < 0) throw new Error(`Missing function: ${name}`);
  return source.slice(start, end + 2);
};
const constLine = (name) => {
  const m = source.match(new RegExp(`^const ${name} = .*;$`, 'm'));
  if (!m) throw new Error(`Missing const: ${name}`);
  return m[0];
};

function load({ windowsLike = false, physicalCtrl = false, rate = 1 } = {}) {
  const context = vm.createContext({ Math, Number });
  vm.runInContext([
    `const CANVAS_RUNTIME_WINDOWS_LIKE = ${windowsLike};`,
    `const CanvasState = { physicalModifiers: { Control: ${physicalCtrl} }, isCtrlPressed: false };`,
    `function getCanvasTrackpadZoomRate() { return ${rate}; }`,
    constLine('DISCRETE_WHEEL_EVENT_DELTA_MIN'),
    constLine('TRACKPAD_ZOOM_BASE_SENSITIVITY'),
    constLine('TRACKPAD_ZOOM_MAX_LOG_STEP'),
    extract('__isLikelyCanvasDiscreteWheelEvent'),
    extract('__isCanvasTouchpadPinch'),
    extract('getCanvasTrackpadZoomFactor'),
    'this.api = { __isCanvasTouchpadPinch, getCanvasTrackpadZoomFactor };',
  ].join('\n'), context);
  return context.api;
}

test('synthesized trackpad pinch (fractional ctrl+wheel) is treated as pinch', () => {
  const api = load();
  assert.equal(api.__isCanvasTouchpadPinch({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: -3.25 }), true);
});

test('mechanical ctrl+wheel notch is not treated as pinch even if the physical Ctrl key was missed', () => {
  const api = load();
  assert.equal(api.__isCanvasTouchpadPinch({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: 100 }), false);
  assert.equal(api.__isCanvasTouchpadPinch({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: -120 }), false);
  assert.equal(load({ windowsLike: true }).__isCanvasTouchpadPinch({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: 10 }), false);
  assert.equal(load({ physicalCtrl: true }).__isCanvasTouchpadPinch({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: -3.25 }), false);
});

test('trackpad zoom factor is linear in log space with a per-event safety cap', () => {
  const api = load();
  assert.ok(Math.abs(api.getCanvasTrackpadZoomFactor(5) - Math.exp(0.06)) < 1e-12);
  assert.ok(Math.abs(api.getCanvasTrackpadZoomFactor(-5) - Math.exp(-0.06)) < 1e-12);
  assert.ok(Math.abs(api.getCanvasTrackpadZoomFactor(1000) - 1.35) < 1e-12, 'Abnormal deltas must be capped');
  assert.ok(Math.abs(api.getCanvasTrackpadZoomFactor(-1000) - 1 / 1.35) < 1e-12);
  assert.ok(Math.abs(load({ rate: 3 }).getCanvasTrackpadZoomFactor(100) - 1.35) < 1e-12);
});

test('main canvas touchpad pinch routes directly to scheduleZoomUpdate / setCanvasZoom instead of smooth chase', () => {
  const start = source.indexOf('if (isTouchpad) {', source.indexOf('function setupCanvasZoomAndPan('));
  const end = source.indexOf('} else if (__shouldSmoothCanvasWheelZoom', start);
  assert.ok(start > 0 && end > start, 'Touchpad zoom branch must exist inside setupCanvasZoomAndPan');
  const branch = source.slice(start, end);
  assert.match(branch, /__cancelCanvasSmoothWheelZoom\(\)/);
  assert.match(branch, /scheduleZoomUpdate\(/);
  assert.match(branch, /setCanvasZoom\(/);
  assert.doesNotMatch(branch, /__queueCanvasSmoothWheelZoom\(/);
});

test('updateCanvasZoomValueDisplay throttles DOM writes during active zoom and flushes immediately on end', () => {
  const extractBody = (name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    if (start < 0 || end < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, end + 2);
  };
  let textWrites = 0;
  let nowMs = 1000;
  let zooming = true;
  let textVal = '100%';
  const zoomEl = {
    isConnected: true,
    get textContent() { return textVal; },
    set textContent(v) { textVal = String(v); textWrites += 1; }
  };
  const wsEl = { classList: { contains: (cls) => cls === 'is-zooming' && zooming } };
  const ctx = vm.createContext({
    Math,
    Number,
    performance: { now: () => nowMs },
    Date: { now: () => nowMs },
    document: { getElementById: (id) => (id === 'zoomValue' ? zoomEl : (id === 'canvasWorkspace' ? wsEl : null)) },
    formatCanvasDisplayZoomPercent: (z) => `${Math.round(z * 100)}%`,
  });
  vm.runInContext([
    'let cachedZoomValueEl = null;',
    'let cachedZoomValueText = "";',
    'let lastZoomValueUpdateAt = 0;',
    extractBody('updateCanvasZoomValueDisplay'),
    'this.updateCanvasZoomValueDisplay = updateCanvasZoomValueDisplay;',
  ].join('\n'), ctx);

  ctx.updateCanvasZoomValueDisplay(1.1);
  assert.equal(textVal, '110%');
  assert.equal(textWrites, 1);

  nowMs += 10;
  ctx.updateCanvasZoomValueDisplay(1.2);
  assert.equal(textVal, '110%', 'Intermediate zoom frames inside 48ms window skip DOM text write');
  assert.equal(textWrites, 1);

  nowMs += 45;
  ctx.updateCanvasZoomValueDisplay(1.3);
  assert.equal(textVal, '130%', 'Updates once throttle window passes');
  assert.equal(textWrites, 2);

  nowMs += 5;
  zooming = false;
  ctx.updateCanvasZoomValueDisplay(1.35, { immediate: true });
  assert.equal(textVal, '135%', 'Immediate flush updates exact final percentage');
  assert.equal(textWrites, 3);
});

test('main canvas trackpad pinch inertia glides with dt-normalized decay, honors min threshold, and resets on reversal', () => {
  const extractBody = (name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    if (start < 0 || end < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, end + 2);
  };

  let nowMs = 1000;
  let rafId = 0;
  const rafQueue = new Map();
  let zooming = true;
  let cleanupCount = 0;
  let saveCalls = 0;
  let displayFlushCount = 0;
  const wsEl = {
    _zoomEndTimer: 1,
    classList: { contains: (cls) => cls === 'is-zooming' && zooming }
  };

  const ctx = vm.createContext({
    Math,
    Number,
    performance: { now: () => nowMs },
    Date: { now: () => nowMs },
    requestAnimationFrame: (cb) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    document: { getElementById: (id) => (id === 'canvasWorkspace' ? wsEl : null) },
    CanvasState: { zoom: 1.0 },
    clampCanvasZoom: (z) => Math.max(0.1, Math.min(3.0, z)),
    updateCanvasZoomValueDisplay: () => { displayFlushCount += 1; },
    saveZoomThrottled: () => { saveCalls += 1; },
    __onCanvasZoomEndCleanup: () => { zooming = false; cleanupCount += 1; },
  });

  vm.runInContext([
    constLine('TRACKPAD_ZOOM_PREDICT_DELAY_MS'),
    constLine('TRACKPAD_ZOOM_PREDICT_LEAD_MAX_MS'),
    constLine('TRACKPAD_ZOOM_PREDICT_LEAD_MAX_LOG'),
    constLine('TRACKPAD_ZOOM_PREDICT_STEP_GAIN'),
    constLine('TRACKPAD_ZOOM_INERTIA_START_DELAY_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_SAMPLE_WINDOW_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_MAX_GAP_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_MIN_SPAN_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_SINGLE_SAMPLE_SPAN_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_VELOCITY_GAIN'),
    constLine('TRACKPAD_ZOOM_INERTIA_MAX_LOG_VEL_PER_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_MIN_START_VEL_PER_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_DECAY_TAU_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_STOP_VEL_PER_MS'),
    constLine('TRACKPAD_ZOOM_INERTIA_MAX_LOG_STEP'),
    'let zoomUpdateFrame = null;',
    'let pendingZoomRequest = null;',
    'let winWheelZoomPumpFrame = null;',
    'let trackpadZoomInertiaFrame = null;',
    'let trackpadZoomInertiaVelocity = 0;',
    'let trackpadZoomInertiaLastInputTime = 0;',
    'let trackpadZoomInertiaLastStepTime = 0;',
    'let trackpadZoomInertiaSamples = [];',
    'let trackpadZoomAuthZoom = null;',
    'let trackpadZoomLastApplyTime = 0;',
    'let trackpadZoomInertiaCenterX = null;',
    'let trackpadZoomInertiaCenterY = null;',
    'let trackpadZoomInertiaOptions = null;',
    'const zoomCalls = [];',
    'function setCanvasZoom(z, cx, cy, opts) { CanvasState.zoom = z; zoomCalls.push({ z, cx, cy, opts }); }',
    extractBody('__cancelCanvasPendingZoomUpdate'),
    extractBody('__cancelCanvasTrackpadZoomInertia'),
    extractBody('__getCanvasTrackpadZoomPerfNow'),
    extractBody('__finishCanvasTrackpadZoomInertia'),
    extractBody('__runCanvasTrackpadZoomInertiaStep'),
    extractBody('__pushCanvasTrackpadZoomInertiaFromFactor'),
    'this.api = { __pushCanvasTrackpadZoomInertiaFromFactor, __cancelCanvasTrackpadZoomInertia, setAuthZoom: (z) => { trackpadZoomAuthZoom = z; }, getFrame: () => trackpadZoomInertiaFrame, zoomCalls };',
  ].join('\n'), ctx);

  const stepFrame = (dtMs) => {
    nowMs += dtMs;
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowMs);
  };

  // Brisk pinch-out sequence at 120Hz (~8.3ms)
  for (let i = 0; i < 4; i++) {
    ctx.CanvasState.zoom *= Math.exp(0.06);
    ctx.api.setAuthZoom(ctx.CanvasState.zoom);
    ctx.api.__pushCanvasTrackpadZoomInertiaFromFactor(Math.exp(0.06), 320, 240, { skipScrollbarUpdate: true });
    stepFrame(8.3);
  }
  const zoomAtLift = ctx.CanvasState.zoom;

  // Inside 10..28ms window (e.g. 16.6ms Chrome stall), 120Hz gap-bridging advances smoothly within bounded lead
  stepFrame(16.6);
  const bridgedZoom = ctx.CanvasState.zoom;
  assert.ok(bridgedZoom > zoomAtLift && bridgedZoom <= zoomAtLift * Math.exp(0.025 + 1e-9), '120Hz predictive gap-bridging fills dropped frame within bounded lead');

  // Once past 28ms, inertia glides smoothly and terminates cleanly
  wsEl._zoomEndTimer = null; // Simulate _zoomEndTimer having already elapsed while inertia is still active
  for (let i = 0; i < 40 && ctx.api.getFrame(); i++) {
    stepFrame(16.7);
  }
  assert.ok(ctx.CanvasState.zoom > bridgedZoom, 'Brisk pinch transitions smoothly into trailing inertia');
  assert.equal(ctx.api.getFrame(), null, 'Inertia settles to rest');
  assert.equal(cleanupCount, 1, 'Deferred zoom-end cleanup runs when inertia finishes after timer');
  assert.ok(displayFlushCount >= 1 && saveCalls >= 1, 'Flushes zoom display and schedules save on finish');
  assert.ok(ctx.api.zoomCalls.every(c => c.cx === 320 && c.cy === 240 && c.opts.skipSave === true));

  // Slow pinch stays below min start velocity and produces zero extra zoom calls (neither gap-bridging nor inertia)
  const countBeforeSlow = ctx.api.zoomCalls.length;
  ctx.api.setAuthZoom(ctx.CanvasState.zoom);
  ctx.api.__pushCanvasTrackpadZoomInertiaFromFactor(Math.exp(0.002), 100, 100);
  for (let i = 0; i < 6; i++) stepFrame(16.7);
  assert.equal(ctx.api.zoomCalls.length, countBeforeSlow, 'Slow deliberate pinch stops with zero drift');

  // Reversing pinch direction clears prior momentum and glides in the new direction
  ctx.CanvasState.zoom = 1.5;
  ctx.api.setAuthZoom(1.5);
  ctx.api.__pushCanvasTrackpadZoomInertiaFromFactor(Math.exp(0.1), 100, 100);
  stepFrame(8.3);
  ctx.api.setAuthZoom(1.5 * Math.exp(-0.08));
  ctx.api.__pushCanvasTrackpadZoomInertiaFromFactor(Math.exp(-0.08), 100, 100);
  const beforeReverseGlide = ctx.CanvasState.zoom;
  for (let i = 0; i < 25 && ctx.api.getFrame(); i++) stepFrame(16.7);
  assert.ok(ctx.CanvasState.zoom < beforeReverseGlide, 'Direction reversal resets old positive velocity');
});

test('shouldHandleCustomScroll takes O(1) fast-path when event target is canvasWorkspace itself', () => {
  const extractBody = (name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    if (start < 0 || end < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, end + 2);
  };
  let closestCalls = 0;
  const wsEl = {
    contains: (t) => t === wsEl,
    closest: () => { closestCalls += 1; return null; }
  };
  const ctx = vm.createContext({
    document: { getElementById: (id) => (id === 'canvasWorkspace' ? wsEl : null) },
    CanvasState: { dragState: { wheelScrollEnabled: false } }
  });
  vm.runInContext([
    extractBody('shouldHandleCustomScroll'),
    'this.shouldHandleCustomScroll = shouldHandleCustomScroll;'
  ].join('\n'), ctx);

  assert.equal(ctx.shouldHandleCustomScroll({ target: wsEl }), true);
  assert.equal(closestCalls, 0, 'Workspace direct hit skips all .closest() DOM walks');
});

test('zoom threshold/limit getters cache localStorage reads during active zoom and invalidate cleanly', () => {
  const extractBody = (name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    if (start < 0 || end < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, end + 2);
  };

  let reads = 0;
  const store = new Map([
    ['canvasZoomThresholds', JSON.stringify({ enterLowDetail: 0.55 })],
    ['canvasMinZoomLimit', '15'],
    ['canvasMaxZoomLimit', '400'],
    ['canvasSafeZoneSettings', JSON.stringify({ threshold: 0.75 })],
  ]);
  const ctx = vm.createContext({
    Math,
    Number,
    JSON,
    parseFloat,
    localStorage: {
      getItem: (k) => { reads += 1; return store.has(k) ? store.get(k) : null; },
      setItem: (k, v) => { store.set(k, String(v)); }
    }
  });
  vm.runInContext([
    'let __canvasZoomGestureCacheActive = false;',
    'const __canvasZoomConfigCache = { lowDetailThreshold: null, minZoomLimit: null, maxZoomLimit: null, safeZoneThreshold: null };',
    extractBody('saveSharedState'),
    extractBody('__invalidateCanvasZoomConfigCache'),
    extractBody('getCanvasLowDetailDisplayZoomThreshold'),
    extractBody('getCanvasMinZoomLimit'),
    extractBody('getCanvasMaxZoomLimit'),
    extractBody('getCanvasSafeZoneThreshold'),
    'this.api = { saveSharedState, __invalidateCanvasZoomConfigCache, getCanvasLowDetailDisplayZoomThreshold, getCanvasMinZoomLimit, getCanvasMaxZoomLimit, getCanvasSafeZoneThreshold, setActive: (v) => { __canvasZoomGestureCacheActive = v; } };',
  ].join('\n'), ctx);

  ctx.api.setActive(true);
  assert.equal(ctx.api.getCanvasLowDetailDisplayZoomThreshold(), 0.55);
  assert.equal(ctx.api.getCanvasMinZoomLimit(), 15);
  assert.equal(ctx.api.getCanvasMaxZoomLimit(), 400);
  assert.equal(ctx.api.getCanvasSafeZoneThreshold(), 0.75);
  assert.equal(reads, 4, 'Reads each setting once on first frame of active zoom');

  for (let i = 0; i < 10; i++) {
    ctx.api.getCanvasLowDetailDisplayZoomThreshold();
    ctx.api.getCanvasMinZoomLimit();
    ctx.api.getCanvasMaxZoomLimit();
    ctx.api.getCanvasSafeZoneThreshold();
  }
  assert.equal(reads, 4, 'Subsequent zoom frames hit memory cache with zero localStorage reads');

  ctx.api.saveSharedState('canvasMinZoomLimit', 20, { asJSON: false });
  assert.equal(ctx.api.getCanvasMinZoomLimit(), 20, 'saveSharedState invalidates cached limit immediately');
});
