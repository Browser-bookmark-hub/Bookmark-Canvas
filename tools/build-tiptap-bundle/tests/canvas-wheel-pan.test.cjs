const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'),
  'utf8',
);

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

function createPanHarness({
  isMac = true,
  isWindows = false,
  isLinux = false,
  wheelVerticalPanRate = 1.0,
  wheelHorizontalPanRate = 1.0,
  trackpadPanRate = 1.0,
} = {}) {
  let nowMs = 10000;
  let rafId = 0;
  const rafQueue = new Map();
  let saveCalls = 0;
  let onScrollStopCalls = 0;

  const wsClassSet = new Set();
  const wsEl = {
    classList: {
      add: (c) => wsClassSet.add(c),
      remove: (c) => wsClassSet.delete(c),
      contains: (c) => wsClassSet.has(c),
    },
  };

  const ctx = vm.createContext({
    Math,
    Number,
    Date: { now: () => nowMs },
    performance: { now: () => nowMs },
    window: { innerHeight: 900 },
    document: {
      getElementById: (id) => (id === 'canvasWorkspace' ? wsEl : null),
    },
    requestAnimationFrame: (cb) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    setTimeout: (cb) => {
      void cb;
      return 1;
    },
    clearTimeout: () => {},
    __clampNumber: (value, min, max, fallback) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return fallback;
      if (typeof min === 'number' && n < min) return min;
      if (typeof max === 'number' && n > max) return max;
      return n;
    },
    CANVAS_RUNTIME_PLATFORM: { isMac, isWindows, isLinux },
    CANVAS_RUNTIME_WINDOWS_LIKE: !!(isWindows || isLinux),
    PAN_INERTIA_INPUT_NONE: 'none',
    PAN_INERTIA_INPUT_WHEEL: 'wheel',
    CanvasState: {
      zoom: 0.6,
      baseZoom: 0.6,
      panOffsetX: 0,
      panOffsetY: 0,
      isPanning: false,
      isCtrlPressed: false,
      physicalModifiers: { Control: false, Alt: false, Shift: false, Meta: false },
      dragState: { wheelScrollEnabled: false, isDragging: false },
      scrollState: { vertical: {}, horizontal: {} },
      scrollAnimation: { frameId: null, targetX: 0, targetY: 0, source: null },
      touchpadState: {
        isScrolling: false,
        lastScrollTime: 0,
        lastSignatureTime: 0,
        scrollTimeout: null,
        horizontalScrollLocked: false,
      },
      inertiaState: {
        isActive: false,
        inputType: 'none',
        lastDeltaX: 0,
        lastDeltaY: 0,
        lastTime: 0,
      },
      otherSettings: {
        wheelVerticalPanRate,
        wheelHorizontalPanRate,
        trackpadPanRate,
      },
    },
    getCanvasOtherSettings: () => ctx.CanvasState.otherSettings,
    getCanvasZoomForScrollFactor: () => 0.6,
    __getCanvasTrackpadZoomPerfNow: () => nowMs,
    __isCanvasWinInputDebugEnabled: () => false,
    __logCanvasWinInput: () => {},
    __resolveCanvasPanInertiaInputType: () => 'none',
    __resetCanvasPanInertiaSample: () => {},
    __updateCanvasPanInertiaSample: () => {},
    cancelInertiaScroll: () => {},
    markScrolling: () => { ctx.isScrolling = true; wsClassSet.add('is-scrolling'); },
    applyPanOffsetFast: () => {},
    __scheduleLightweightScrollbarUpdate: () => {},
    updateScrollbarThumbsLightweight: () => {},
    scheduleScrollUpdate: () => {},
    savePanOffsetThrottled: () => { saveCalls += 1; },
    onScrollStop: () => { onScrollStopCalls += 1; },
    runScrollAnimation: () => {},
    adjustDragReferenceForPan: () => {},
  });

  vm.runInContext([
    'let isScrolling = false;',
    'let scrollStopTimer = null;',
    'let scrollUpdateFrame = null;',
    'let pendingScrollRequest = null;',
    'let lightweightScrollbarFrame = null;',
    'let winWheelPanAccumX = 0;',
    'let winWheelPanAccumY = 0;',
    'let winWheelPanPumpFrame = null;',
    'let winWheelPanPumpLastAt = 0;',
    constLine('CANVAS_PAN_RATE_MIN'),
    constLine('CANVAS_PAN_RATE_MAX'),
    constLine('CANVAS_PAN_RATE_DEFAULT'),
    constLine('DISCRETE_WHEEL_EVENT_DELTA_MIN'),
    constLine('CANVAS_WHEEL_LINE_PIXEL'),
    constLine('WINDOWS_LINUX_WHEEL_PAN_SPEED_FACTOR'),
    constLine('MAC_WHEEL_PAN_SPEED_FACTOR'),
    constLine('WINDOWS_LINUX_WHEEL_PAN_PUMP_MIN_RESIDUAL'),
    constLine('WINDOWS_LINUX_WHEEL_PAN_EXPONENTIAL_DRAIN'),
    constLine('WHEEL_PAN_PUMP_DECAY_TAU_MS'),
    constLine('WHEEL_PAN_PUMP_MAX_DT_MS'),
    constLine('WINDOWS_LINUX_WHEEL_PAN_MICRO_SMOOTH_ENABLED'),
    extract('getCanvasWheelVerticalPanRate'),
    extract('getCanvasWheelHorizontalPanRate'),
    extract('getCanvasTrackpadPanRate'),
    extract('__getCanvasPanTailCompensation'),
    extract('__getCanvasWheelPanTailCompensation'),
    extract('__getCanvasWheelDeltaModeScale'),
    extract('__normalizeCanvasWheelEventDeltas'),
    extract('__filterCanvasTouchpadPan'),
    extract('__getCanvasTrackpadPanFactor'),
    extract('__createCanvasTrackpadPanTail'),
    extract('__isLikelyCanvasDiscreteWheelEvent'),
    extract('__isCanvasDiscreteWheelEvent'),
    extract('__isMacDiscretePanWheelEvent'),
    extract('__isCanvasDiscretePanWheelEvent'),
    extract('__hasCanvasTouchpadPanSignature'),
    extract('__shouldTreatMacWheelAsTouchpad'),
    extract('__isCanvasPanTouchpadInput'),
    extract('__shouldPreferSnappyCanvasPan'),
    extract('__isCanvasTouchpadLikeScrollInput'),
    extract('__shouldSmoothCanvasWheelPan'),
    extract('__isCanvasTouchpadPinch'),
    extract('__syncCanvasPanVisualImmediate'),
    extract('__cancelCanvasWheelPanMotion'),
    extract('__startWinWheelPanPump'),
    extract('handleCanvasCustomScroll'),
    'this.api = {',
    '  CANVAS_PAN_RATE_MIN,',
    '  CANVAS_PAN_RATE_MAX,',
    '  CANVAS_PAN_RATE_DEFAULT,',
    '  __isCanvasPanTouchpadInput,',
    '  __isCanvasDiscretePanWheelEvent,',
    '  handleCanvasCustomScroll,',
    '  getState: () => CanvasState,',
    '  getAccum: () => ({ x: winWheelPanAccumX, y: winWheelPanAccumY, pumpFrame: winWheelPanPumpFrame }),',
    '  setRates: (rates) => Object.assign(CanvasState.otherSettings, rates),',
    '};',
  ].join('\n'), ctx);

  const flushPump = (stepMs = 16.67, maxFrames = 60) => {
    let frames = 0;
    while (rafQueue.size > 0 && frames < maxFrames) {
      nowMs += stepMs;
      const callbacks = Array.from(rafQueue.values());
      rafQueue.clear();
      callbacks.forEach((cb) => cb(nowMs));
      frames++;
    }
    return frames;
  };

  const makeWheel = (overrides = {}) => ({
    deltaMode: 0,
    deltaX: 0,
    deltaY: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault: () => {},
    ...overrides,
  });

  return {
    api: ctx.api,
    flushPump,
    makeWheel,
    advanceMs: (ms) => { nowMs += ms; },
    getCounts: () => ({ saveCalls, onScrollStopCalls }),
  };
}

test('CANVAS_PAN_RATE_MIN allows fine adjustment down to 10%', () => {
  const { api } = createPanHarness();
  assert.equal(api.CANVAS_PAN_RATE_MIN, 0.1);
  assert.equal(api.CANVAS_PAN_RATE_MAX, 3.0);
  assert.equal(api.CANVAS_PAN_RATE_DEFAULT, 1.0);
});

test('trackpad easing starts immediately, rounds a turn and settles at the exact input distance', () => {
  for (const hz of [60, 120, 144]) {
    const { api, makeWheel, advanceMs, flushPump } = createPanHarness({ trackpadPanRate: 1.2 });
    const pan = (deltaX, deltaY) => api.handleCanvasCustomScroll(makeWheel({ deltaX, deltaY }));
    const state = api.getState();
    pan(10.5, 0);
    assert.equal(state.panOffsetX, -12.6);
    advanceMs(8);
    pan(10.5, 0);
    assert.ok(state.panOffsetX < -18.9 && state.panOffsetX > -25.2);
    const x = state.panOffsetX;
    flushPump(1000 / hz, 1);
    assert.ok(state.panOffsetX < x && state.panOffsetX > -25.2);
    pan(0, 12.5);
    const turnX = state.panOffsetX, turnY = state.panOffsetY;
    assert.ok(turnY < 0 && turnY > -15);
    flushPump(1000 / hz, 1);
    assert.ok(state.panOffsetX < turnX && state.panOffsetY < turnY);
    assert.ok(flushPump(1000 / hz) <= Math.ceil(hz * 0.11));
    assert.ok(Math.abs(state.panOffsetX + 25.2) < 1e-8);
    assert.ok(Math.abs(state.panOffsetY + 15) < 1e-8);
    assert.equal(flushPump(), 0);
  }
});

test('rapid small trackpad steps keep moving between inputs and settle without losing fractions', () => {
  for (const hz of [60, 120, 144]) {
    for (const amount of [0.125, 0.5, 1, 2]) {
      const { api, makeWheel, flushPump } = createPanHarness({ wheelVerticalPanRate: 0.1 });
      const distance = () => -api.getState().panOffsetY;
      for (let n = 1; n <= 8; n++) {
        const before = distance();
        api.handleCanvasCustomScroll(makeWheel({ deltaY: amount, wheelDeltaY: -3 * amount }));
        assert.ok(distance() > before && distance() < n * amount);
        assert.equal(api.getState().touchpadState.isScrolling, true);
        for (let frame = 0; frame < 3; frame++) {
          const previous = distance();
          flushPump(1000 / hz, 1);
          assert.ok(distance() > previous && distance() < n * amount);
        }
      }
      flushPump(1000 / hz);
      assert.ok(Math.abs(distance() - 8 * amount) < 1e-8);
      assert.equal(flushPump(), 0);
    }
  }
});

test('ambiguous small Mac steps ease only after repetition, never on wheel notches', () => {
  for (const wheelDeltaX of [0, 120]) {
    const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
    const pan = () => api.handleCanvasCustomScroll(makeWheel({ deltaX: 1, wheelDeltaX }));
    pan();
    assert.equal(flushPump(), 0);
    advanceMs(120);
    pan();
    assert.equal(flushPump(), 0);
    advanceMs(24);
    pan();
    assert.equal(flushPump() > 0, !wheelDeltaX);
  }
});

test('a reversal cancels pending travel on that axis and cannot bounce back', () => {
  const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
  const state = api.getState();
  const pan = deltaX => api.handleCanvasCustomScroll(makeWheel({ deltaX }));
  pan(9.5);
  advanceMs(8);
  pan(9.5);
  const before = state.panOffsetX;
  advanceMs(8);
  pan(-5.5);
  assert.ok(state.panOffsetX > before);
  for (let i = 0; i < 16; i++) {
    const previous = state.panOffsetX;
    flushPump(8, 1);
    assert.ok(state.panOffsetX >= previous && state.panOffsetX <= -13.5 + 1e-8);
  }
  assert.ok(Math.abs(state.panOffsetX + 13.5) < 1e-8);
});

test('opposing input equal to or smaller than the pending tail always moves on the first event', () => {
  for (const key of ['X', 'Y']) {
    for (const reversal of [0.5, 3.5, 4]) {
      const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
      const pan = delta => api.handleCanvasCustomScroll(makeWheel({ ['delta' + key]: delta }));
      const position = () => api.getState()['panOffset' + key];
      pan(10.5);
      advanceMs(8);
      pan(10); // 3.5 pixels remain in the old direction
      const before = position();
      advanceMs(8);
      pan(-reversal);
      assert.ok(position() - before >= reversal * 0.3 - 1e-8);
      const first = position();
      flushPump(8, 1);
      assert.ok(position() > first, 'the next frame continues in the new direction');
      flushPump();
      assert.ok(position() > first && position() <= before + reversal);
    }
  }
});

test('reversing just one axis does not interrupt the other axis during a diagonal pan', () => {
  const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
  const pan = (deltaX, deltaY) => api.handleCanvasCustomScroll(makeWheel({ deltaX, deltaY }));
  pan(10, 10);
  advanceMs(8);
  pan(10, 10);
  const state = api.getState();
  for (const dx of [-3.5, 3, -2, 1]) {
    advanceMs(8);
    const { panOffsetX, panOffsetY } = state;
    pan(dx, 10);
    assert.ok((state.panOffsetX - panOffsetX) * dx < 0);
    assert.ok(state.panOffsetY < panOffsetY);
  }
  flushPump();
  assert.ok(Math.abs(state.panOffsetY + 60) < 1e-8);
});

test('fast trackpad swipes travel less at the same angle across event rates and user speeds', () => {
  for (const interval of [8, 16]) {
    for (const trackpadPanRate of [0.5, 1, 1.5]) {
      const { api, makeWheel, advanceMs, flushPump } = createPanHarness({ trackpadPanRate });
      const pan = (deltaX, deltaY) => api.handleCanvasCustomScroll(makeWheel({ deltaX, deltaY }));
      pan(0.6, -0.8);
      // 160 ms at 5 px/ms. The first 2 px/ms pass through and the other 3 retain 70%.
      for (let t = 0; t < 160; t += interval) {
        advanceMs(interval);
        pan(3 * interval, -4 * interval);
      }
      flushPump();
      const travel = (1 + 160 * 4.1) * trackpadPanRate;
      const state = api.getState();
      assert.ok(Math.abs(state.panOffsetX + 0.6 * travel) < 1e-8);
      assert.ok(Math.abs(state.panOffsetY - 0.8 * travel) < 1e-8);
    }
  }
});

test('only fast samples are reduced and an immediate fine reversal stays responsive', () => {
  const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
  const state = api.getState();
  const pan = deltaY => api.handleCanvasCustomScroll(makeWheel({ deltaY }));
  pan(24.5);
  advanceMs(16);
  pan(24.5);
  flushPump();
  assert.ok(Math.abs(state.panOffsetY + 49) < 1e-8);
  pan(24.5);
  advanceMs(8);
  pan(24.5);
  const before = state.panOffsetY;
  assert.ok(Math.abs(before + 49 + 24.5 + (16 + 8.5 * 0.7) * 0.65) < 1e-8);
  advanceMs(8);
  pan(-0.5);
  assert.ok(state.panOffsetY >= before + 0.15 - 1e-8);
  flushPump();
  const reversed = state.panOffsetY;
  pan(-0.5);
  flushPump();
  assert.ok(Math.abs(state.panOffsetY - reversed - 0.5) < 1e-8);
});

test('easing is bounded for batched events and interrupted by a mouse wheel or card drag', () => {
  for (const drag of [false, true]) {
    const { api, makeWheel, flushPump } = createPanHarness();
    const state = api.getState();
    api.handleCanvasCustomScroll(makeWheel({ deltaY: 2.5 }));
    api.handleCanvasCustomScroll(makeWheel({ deltaY: 300.5 }));
    // Same-tick delivery uses the 7 ms minimum interval. At most 48 px stay queued.
    const adjusted = 2.5 + 14 + (300.5 - 14) * 0.7;
    assert.ok(Math.abs(state.panOffsetY + adjusted - 48) < 1e-8);
    state.dragState.wheelScrollEnabled = drag;
    const before = state.panOffsetY;
    api.handleCanvasCustomScroll(makeWheel(drag ? { deltaY: 5.5 } : { deltaY: 120, wheelDeltaY: 120 }));
    assert.equal(state.panOffsetY, before - (drag ? 5.5 : 48));
    assert.equal(flushPump(), 0);
  }
});

test('macOS mouse wheel notches apply directly like Shift+Wheel without delayed pump stutter and obey wheelVerticalPanRate', () => {
  const { api, makeWheel } = createPanHarness({
    isMac: true,
    wheelVerticalPanRate: 0.2,
    wheelHorizontalPanRate: 1.0,
    trackpadPanRate: 2.5,
  });

  // Slow single notch (e.g. deltaY = 12) without wheelDelta
  const slowNotch = makeWheel({ deltaY: 12 });
  assert.equal(api.__isCanvasPanTouchpadInput(slowNotch), false);
  assert.equal(api.__isCanvasDiscretePanWheelEvent(slowNotch), true);

  api.handleCanvasCustomScroll(slowNotch);
  assert.equal(api.getAccum().pumpFrame, null, 'macOS mouse wheel applies immediately without pump lag');

  // Expected exact pan: -12 * 0.8 * 0.5 (MAC_WHEEL_PAN_SPEED_FACTOR) * 0.2 = -0.96
  assert.ok(
    Math.abs(api.getState().panOffsetY - (-0.96)) < 1e-9,
    `Expected panOffsetY -0.96, got ${api.getState().panOffsetY}`,
  );

  // Gentle 2px integer notch without wheelDelta also stays mouse wheel and does not poison subsequent ticks
  api.getState().panOffsetY = 0;
  api.setRates({ wheelVerticalPanRate: 0.1 });
  const tinyIntNotch = makeWheel({ deltaY: 2 });
  assert.equal(api.__isCanvasPanTouchpadInput(tinyIntNotch), false);
  api.handleCanvasCustomScroll(tinyIntNotch);
  assert.equal(api.getState().touchpadState.lastSignatureTime, 0);
  // -2 * 0.8 * 0.5 * 0.1 = -0.08
  assert.ok(Math.abs(api.getState().panOffsetY - (-0.08)) < 1e-9);

  // Subsequent 8px notch still stays mouse wheel (no flip-flop to trackpad 2.5x)
  api.handleCanvasCustomScroll(makeWheel({ deltaY: 8 }));
  assert.ok(Math.abs(api.getState().panOffsetY - (-0.08 - 8 * 0.8 * 0.5 * 0.1)) < 1e-9);
});

test('Shift + Wheel always obeys wheelHorizontalPanRate on macOS and Windows regardless of delta size or fractional smoothing', () => {
  for (const platform of [{ isMac: true }, { isWindows: true }]) {
    const { api, flushPump, makeWheel } = createPanHarness({
      ...platform,
      wheelVerticalPanRate: 2.0,
      wheelHorizontalPanRate: 0.25,
      trackpadPanRate: 2.5,
    });

    // Small single-axis Shift+Wheel (browsers often swap vertical wheel into deltaX on Shift)
    const shiftWheel = makeWheel({ deltaX: 16, deltaY: 0, shiftKey: true });
    assert.equal(api.__isCanvasPanTouchpadInput(shiftWheel), false);
    api.handleCanvasCustomScroll(shiftWheel);
    flushPump(16.67);

    const expectedFactor = platform.isWindows ? 0.45 : 0.5;
    const expectedX = -16 * 0.8 * expectedFactor * 0.25;
    assert.ok(
      Math.abs(api.getState().panOffsetX - expectedX) < 1e-9,
      `Expected panOffsetX ${expectedX}, got ${api.getState().panOffsetX}`,
    );

    // Fractional smoothed Shift+Wheel still uses wheelHorizontalPanRate (not trackpadPanRate)
    api.getState().panOffsetX = 0;
    const smoothShiftWheel = makeWheel({ deltaX: 0, deltaY: 10.5, shiftKey: true });
    assert.equal(api.__isCanvasPanTouchpadInput(smoothShiftWheel), false);
    api.handleCanvasCustomScroll(smoothShiftWheel);
    const expectedSmoothX = -10.5 * 0.8 * expectedFactor * 0.25;
    assert.ok(Math.abs(api.getState().panOffsetX - expectedSmoothX) < 1e-9);
  }
});

test('macOS trackpad swipes retain vertical 1:1 speed while removing slight horizontal drift', () => {
  const { api, makeWheel, advanceMs, flushPump } = createPanHarness({
    isMac: true,
    wheelVerticalPanRate: 0.1,
    wheelHorizontalPanRate: 0.1,
    trackpadPanRate: 1.5,
  });

  const swipe1 = makeWheel({ deltaX: 1.25, deltaY: 6.5 });
  assert.equal(api.__isCanvasPanTouchpadInput(swipe1), true);
  api.handleCanvasCustomScroll(swipe1);
  assert.equal(api.getAccum().pumpFrame, null, 'Trackpad bypasses discrete wheel pump');
  assert.equal(api.getState().panOffsetX, 0);
  assert.ok(Math.abs(api.getState().panOffsetY - (-6.5 * 1.5)) < 1e-9);

  // Momentum tail frame landing on integer single-axis within 350ms stays on trackpad
  advanceMs(50);
  const momentumTail = makeWheel({ deltaX: 0, deltaY: 8 });
  assert.equal(api.__isCanvasPanTouchpadInput(momentumTail), true);
  api.handleCanvasCustomScroll(momentumTail);
  flushPump();
  assert.ok(Math.abs(api.getState().panOffsetY - ((-6.5 - 8) * 1.5)) < 1e-9);

  // Switching to a mouse wheel after 400ms returns cleanly to mouse wheel rate
  advanceMs(400);
  const laterMouseNotch = makeWheel({ deltaX: 0, deltaY: 12 });
  assert.equal(api.__isCanvasPanTouchpadInput(laterMouseNotch), false);
});

test('nearly vertical trackpad streams suppress sideways jitter and tiny momentum tails across platforms', () => {
  for (const platform of [{ isMac: true }, { isMac: false, isWindows: true }, { isMac: false, isLinux: true }]) {
    const { api, makeWheel, advanceMs, flushPump } = createPanHarness(platform);
    for (const [dx, dy] of [[0.6, 8.5], [-1.2, 7.5], [0.8, 5.5], [-0.4, 2.0], [0.3, 0]]) {
      api.handleCanvasCustomScroll(makeWheel({ deltaX: dx, deltaY: dy }));
      advanceMs(16);
    }
    flushPump();
    assert.equal(api.getState().panOffsetX, 0, JSON.stringify(platform));
    assert.ok(Math.abs(api.getState().panOffsetY + 23.5) < 1e-9, JSON.stringify(platform));
  }
});

test('intentional diagonal movement, horizontal turns, and a new gesture are not locked out', () => {
  const first = createPanHarness();
  first.api.handleCanvasCustomScroll(first.makeWheel({ deltaX: 0.5, deltaY: 6.5 }));
  first.advanceMs(16);
  first.api.handleCanvasCustomScroll(first.makeWheel({ deltaX: 4.5, deltaY: 7.0 }));
  assert.ok(first.api.getState().panOffsetX < 0, 'clear diagonal responds immediately');
  first.flushPump();
  assert.ok(Math.abs(first.api.getState().panOffsetX + 4.5) < 1e-8);

  const turning = createPanHarness();
  turning.api.handleCanvasCustomScroll(turning.makeWheel({ deltaX: 0.4, deltaY: 6.0 }));
  for (let i = 0; i < 5; i++) {
    turning.advanceMs(16);
    turning.api.handleCanvasCustomScroll(turning.makeWheel({ deltaX: 0.8, deltaY: 0 }));
  }
  turning.flushPump();
  assert.ok(Math.abs(turning.api.getState().panOffsetX + 4) < 1e-9, 'slow horizontal turn recovers accumulated movement');

  const next = createPanHarness();
  next.api.handleCanvasCustomScroll(next.makeWheel({ deltaX: 0.4, deltaY: 6.0 }));
  next.advanceMs(200);
  next.api.handleCanvasCustomScroll(next.makeWheel({ deltaX: 0.5, deltaY: 0 }));
  assert.ok(next.api.getState().panOffsetX < 0, 'a later horizontal gesture starts immediately');
  next.flushPump();
  assert.ok(Math.abs(next.api.getState().panOffsetX + 0.5) < 1e-9);
});

test('continuous trackpad turns respond promptly while vertical jitter stays filtered', () => {
  for (const platform of [{ isMac: true }, { isMac: false, isWindows: true }, { isMac: false, isLinux: true }]) {
    const { api, makeWheel, advanceMs } = createPanHarness(platform);
    const pan = (dx, dy) => {
      advanceMs(8);
      api.handleCanvasCustomScroll(makeWheel({ deltaX: dx, deltaY: dy }));
    };

    pan(0.4, 6);
    pan(1.0, 4);
    assert.equal(api.getState().panOffsetX, 0, 'one shallow diagonal sample remains protected against jitter');
    pan(1.0, 4);
    assert.equal(api.getState().panOffsetX, -2, 'a sustained shallow diagonal is released after two samples');
    pan(1.0, 4);
    assert.equal(api.getState().panOffsetX, -3, 'the rest of the diagonal follows immediately');
    pan(-1.0, 4);
    assert.equal(api.getState().panOffsetX, -2, 'a reversal during the same diagonal responds immediately');

    pan(0.3, 6);
    pan(-0.5, 6);
    assert.equal(api.getState().panOffsetX, -2, 'returning to vertical restores sideways jitter filtering');
  }
});

test('two consistent subpixel steps start a slow turn and a reversal takes effect immediately', () => {
  for (const dx of [0.15, 0.8]) {
    const { api, makeWheel, advanceMs, flushPump } = createPanHarness();
    api.handleCanvasCustomScroll(makeWheel({ deltaX: 0.3, deltaY: 6 }));
    advanceMs(8);
    api.handleCanvasCustomScroll(makeWheel({ deltaX: dx }));
    assert.equal(api.getState().panOffsetX, 0, 'an isolated tiny tail is still filtered');
    advanceMs(8);
    api.handleCanvasCustomScroll(makeWheel({ deltaX: dx }));
    const partial = api.getState().panOffsetX;
    assert.ok(partial < 0 && partial > -2 * dx);
    flushPump(8, 1);
    const before = api.getState().panOffsetX;
    assert.ok(before < partial);
    api.handleCanvasCustomScroll(makeWheel({ deltaX: -dx }));
    assert.ok(api.getState().panOffsetX > before);
  }
});

test('a gesture that starts diagonally keeps following as it turns towards vertical', () => {
  const { api, makeWheel, advanceMs } = createPanHarness();
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 3, deltaY: 4 }));
  advanceMs(8);
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 1, deltaY: 4 }));
  assert.equal(api.getState().panOffsetX, -4, 'a shallow turn continues without a new detection delay');
  advanceMs(8);
  api.handleCanvasCustomScroll(makeWheel({ deltaX: -1, deltaY: 4 }));
  assert.equal(api.getState().panOffsetX, -3, 'direction reversals remain responsive');
  advanceMs(8);
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 0.3, deltaY: 6 }));
  assert.equal(api.getState().panOffsetX, -3, 'a clearly vertical stroke restores drift filtering');
});

test('Shift+wheel and a discrete mouse wheel retain their established horizontal behavior', () => {
  const { api, makeWheel, advanceMs } = createPanHarness({ isMac: true, wheelHorizontalPanRate: 1 });
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 0.4, deltaY: 6.0 }));
  advanceMs(16);
  api.handleCanvasCustomScroll(makeWheel({ deltaY: 10, shiftKey: true }));
  assert.equal(api.getState().panOffsetX, -4);
  advanceMs(16);
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 12, wheelDelta: 120, wheelDeltaX: 120 }));
  assert.ok(Math.abs(api.getState().panOffsetX + 8.8) < 1e-9);
});

test('Windows discrete wheel scales proportionally with wheelVerticalPanRate and settles identically across 60Hz and 120Hz', () => {
  const runAtHz = (stepMs, rate) => {
    const { api, flushPump, makeWheel } = createPanHarness({
      isMac: false,
      isWindows: true,
      wheelVerticalPanRate: rate,
    });
    api.handleCanvasCustomScroll(makeWheel({ deltaY: 120 }));
    const frames = flushPump(stepMs);
    return { offset: api.getState().panOffsetY, frames };
  };

  const res100_60hz = runAtHz(16.67, 1.0);
  const res100_120hz = runAtHz(8.33, 1.0);
  const res25_60hz = runAtHz(16.67, 0.25);

  const expected100 = -120 * 0.8 * 0.45 * 1.0; // -43.2px
  const expected25 = -120 * 0.8 * 0.45 * 0.25; // -10.8px
  assert.ok(Math.abs(res100_60hz.offset - expected100) < 1e-9);
  assert.ok(Math.abs(res100_120hz.offset - expected100) < 1e-9);
  assert.ok(Math.abs(res25_60hz.offset - expected25) < 1e-9);
});

test('Settings modal pan rate UI applies on input, clamps to 10%..300%, and flushes pending save on close', () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div class="canvas-main-container"></div></body></html>', {
    url: 'https://example.test/',
  });
  const { window } = dom;
  const { document } = window;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_backdrop_dismiss.js'), 'utf8'), { window });
  const storage = new Map();
  let savedPayloads = [];

  const ctx = vm.createContext({
    window,
    document,
    Math,
    Number,
    JSON,
    parseFloat,
    parseInt,
    String,
    Array,
    Object,
    CustomEvent: window.CustomEvent,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
    },
    currentLang: 'zh_CN',
    CANVAS_RUNTIME_PLATFORM: { isMac: true, isWindows: false, isLinux: false },
    CanvasState: {
      otherSettings: null,
      appearanceSettings: { fullScreenZoom: { section: 70, mdNode: 70 } },
    },
    getOverlayContainer: () => document.body,
    __clampNumber: (value, min, max, fallback) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return fallback;
      if (typeof min === 'number' && n < min) return min;
      if (typeof max === 'number' && n > max) return max;
      return n;
    },
    __cloneDefaultOtherSettings: () => ({
      autoLinkSplit: false,
      gridSnapEnabled: true,
      gridSnapContinuous: false,
      gridPointSpacing: 20,
      menuDefaultColorSync: true,
      menuLocatableColorSync: true,
      directoryCollapseMode: 'auto',
      directoryAutoCollapseWidth: 600,
      sidepanelDirectoryCollapseMode: 'auto',
      sidepanelDirectoryAutoCollapseWidth: 600,
      tempColorFollow: true,
      tempColorUnlockSync: false,
      tempColorAutoLockAfterSplit: true,
      defaultEdgeDirection: 'forward',
      bookmarkTreeTagPosition: 'auto',
      bookmarkTreeTagPositionThreshold: 420,
      bookmarkTreeNotePosition: 'auto',
      bookmarkTreeNotePositionThreshold: 420,
      bookmarkTreeNoteHighlightEnabled: true,
      globalLinearSmooth: false,
      useDefaultZoomCurve: true,
      zoomCurve: { p0: { x: 0, y: 1 }, p1: { x: 0.25, y: 1 }, p2: { x: 0.67, y: 1 }, p3: { x: 1, y: 1 } },
      trackpadZoomRate: 1,
      wheelVerticalPanRate: 1,
      wheelHorizontalPanRate: 1,
      trackpadPanRate: 1,
      magnetPoints: { m1: { x: 0.67, y: 0.1 }, m2: { x: 0.44, y: 1 } },
    }),
    __getDefaultMagnetPointsFromPerf: () => ({ m1: { x: 0.67, y: 0.1 }, m2: { x: 0.44, y: 1 } }),
    __syncMagnetPointPositionsFromPerf: (m) => m || { m1: { x: 0.67, y: 0.1 }, m2: { x: 0.44, y: 1 } },
    __normalizeZoomCurve: (c) => c,
    __normalizeMagnetPoints: (m) => m,
    __getOtherCurveZoomAxis: () => ({ minPercent: 10, maxPercent: 300, range: 290 }),
    __percentFromNormX: () => 70,
    __deriveCanvasLowDetailPrewarmThreshold: () => 0.65,
    __writePerfManualBaseline: () => {},
    __formatPercentInputValue: (v) => String(v),
    __applyPerfDefaultBaselineToPerf: () => {},
    __applyPerfLinkedStyles: () => {},
    __readPerfLinkedFromOther: () => false,
    __ensureCurvePointsOnUnifiedAxis: () => {},
    __renderOtherZoomMagnetCurve: () => {},
    __bindOtherCurveInteractions: () => {},
    __updateOtherCurveXAxisTicks: () => {},
    __updateOtherTempColorFollowLock: () => {},
    __applyGlobalTempColorFollowSetting: () => {},
    __getAppearanceRadioValue: (_m, _n, fallback) => fallback,
    __getDefaultAppearanceFullscreenZoomSettings: () => ({ section: 70, mdNode: 70 }),
    __normalizeAppearanceFullscreenZoom: (v) => v || { section: 70, mdNode: 70 },
    __isCanvasInSidePanelMode: () => false,
    getCanvasAppearanceSettings: () => ({ fullScreenZoom: { section: 70, mdNode: 70 } }),
    getCanvasDirectoryCollapsePrefs: () => ({ mode: 'auto', width: 600 }),
    isTempColorFollowEnabled: () => true,
    isSidebarMenuDefaultColorSyncEnabled: () => true,
    isSidebarMenuLocatableColorSyncEnabled: () => true,
    getCanvasZoomCurveSettings: () => ({ p0: { x: 0, y: 1 }, p1: { x: 0.25, y: 1 }, p2: { x: 0.67, y: 1 }, p3: { x: 1, y: 1 } }),
    getCanvasZoomMagnetPoints: () => ({ m1: { x: 0.67, y: 0.1 }, m2: { x: 0.44, y: 1 } }),
    getCanvasZoomMagnetSettings: () => ({ enabled: true, enableSafeZone: true, enableLowDetailMid: false }),
    getCanvasMinZoomLimit: () => 10,
    getCanvasMaxZoomLimit: () => 300,
    getCanvasGridPointSpacing: () => 20,
    applyCanvasGridPointSpacing: () => {},
    saveSharedState: (k, v) => {
      storage.set(k, JSON.stringify(v));
      if (k === 'canvas-other-settings-v1') savedPayloads.push(v);
      return true;
    },
    ResizeObserver: undefined,
  });

  vm.runInContext([
    constLine('CANVAS_OTHER_SETTINGS_KEY'),
    constLine('TRACKPAD_ZOOM_RATE_MIN'),
    constLine('TRACKPAD_ZOOM_RATE_MAX'),
    constLine('TRACKPAD_ZOOM_RATE_DEFAULT'),
    constLine('CANVAS_PAN_RATE_MIN'),
    constLine('CANVAS_PAN_RATE_MAX'),
    constLine('CANVAS_PAN_RATE_DEFAULT'),
    constLine('CANVAS_GRID_POINT_SPACING_MIN'),
    constLine('CANVAS_GRID_POINT_SPACING_MAX'),
    constLine('DEFAULT_ZOOM_MAGNET_POINT_1_SPEED'),
    constLine('DEFAULT_ZOOM_MAGNET_POINT_2_SPEED'),
    'const DEFAULT_PERF_BASELINE = { safeZone: 70, exitLowDetail: 65, enterLowDetail: 70 };',
    constLine('NODE_LAYOUT_ZOOM_MIN'),
    constLine('NODE_LAYOUT_ZOOM_MAX'),
    extract('normalizeCanvasOtherSettings'),
    extract('loadCanvasOtherSettings'),
    extract('getCanvasOtherSettings'),
    extract('getCanvasTrackpadZoomRate'),
    extract('getCanvasWheelVerticalPanRate'),
    extract('getCanvasWheelHorizontalPanRate'),
    extract('getCanvasTrackpadPanRate'),
    extract('openCanvasOtherSettingsModal'),
    extract('closeCanvasOtherSettingsModal'),
    extract('saveCanvasOtherSettings'),
    extract('createCanvasOtherSettingsModal'),
    'this.api = { openCanvasOtherSettingsModal, closeCanvasOtherSettingsModal, getCanvasWheelVerticalPanRate, getCanvasWheelHorizontalPanRate, getCanvasOtherSettings };',
  ].join('\n'), ctx);

  ctx.api.openCanvasOtherSettingsModal();
  const modal = document.getElementById('canvasOtherSettingsModal');
  assert.equal(modal.querySelector('h3').textContent, '视野设置');
  assert.equal(modal.querySelector('.other-trackpad-pan-label > span').textContent.trim(), '触控板');
  assert.doesNotMatch(modal.querySelector('.other-trackpad-pan-label').textContent, /建议双指间隔滑动/);
  const help = modal.querySelector('#otherTrackpadPanHelpBtn');
  help.click();
  assert.equal(help.getAttribute('aria-expanded'), 'true');
  assert.equal(modal.querySelector('#otherTrackpadPanHelpPopover input'), null);
  assert.match(modal.querySelector('#otherTrackpadPanHelpPopover').textContent, /双指滑动可自由平移画布/);
  assert.match(modal.querySelector('#otherTrackpadPanHelpPopover').textContent, /Mac.*重启电脑、排查后台手势\/滚轮工具或更新浏览器/);
  help.click();
  const vertInput = modal.querySelector('#otherWheelVerticalPanRate');
  const horizInput = modal.querySelector('#otherWheelHorizontalPanRate');
  assert.equal(vertInput.getAttribute('min'), '10');
  assert.equal(horizInput.getAttribute('min'), '10');

  // Typing 25% and closing immediately flushes without waiting for the 180ms timer
  vertInput.value = '25';
  vertInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  horizInput.value = '5';
  horizInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  for (const type of ['pointerdown', 'pointerup']) {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0 });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    modal.dispatchEvent(event);
  }
  modal.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));

  assert.equal(modal.style.display, 'none', 'clicking the backdrop closes the settings');
  assert.equal(ctx.api.getCanvasWheelVerticalPanRate(), 0.25);
  assert.equal(ctx.api.getCanvasWheelHorizontalPanRate(), 0.1);
  assert.ok(savedPayloads.length >= 1);
  dom.window.close();
});

test('switching from Windows discrete wheel pump mid-glide to trackpad preserves 100% of pending delta without loss', () => {
  const { api, makeWheel } = createPanHarness({
    isMac: false,
    isWindows: true,
    wheelVerticalPanRate: 0.5,
    trackpadPanRate: 1.0,
  });

  // Trigger a discrete mouse wheel notch on Windows (starts pump: expected -120 * 0.8 * 0.45 * 0.5 = -21.6)
  api.handleCanvasCustomScroll(makeWheel({ deltaY: 120 }));
  assert.ok(api.getAccum().pumpFrame, 'Pump is queued');
  assert.ok(Math.abs(api.getAccum().y - (-21.6)) < 1e-9);

  // Before the pump drains, user touches the trackpad (fractional 2D swipe: expected -1.5, -2.5)
  api.handleCanvasCustomScroll(makeWheel({ deltaX: 1.5, deltaY: 2.5 }));
  assert.equal(api.getAccum().pumpFrame, null, 'Pending pump frame is cancelled');
  assert.equal(api.getAccum().y, 0, 'Accumulator is drained');
  assert.ok(Math.abs(api.getState().panOffsetX - (-1.5)) < 1e-9);
  assert.ok(Math.abs(api.getState().panOffsetY - (-21.6 - 2.5)) < 1e-9);
});

