const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
const key = 'canvas-appearance-settings-v1';

function setup(t, saved = {}) {
  const { window } = new JSDOM('<body><div id="canvasWorkspace"></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => window.close());
  window.localStorage.setItem(key, JSON.stringify(saved));
  window.eval(source + `
    window.api = {
      open: openCanvasAppearanceSettingsModal, close: closeCanvasAppearanceSettingsModal,
      sync: __applyCanvasAppearanceRealtimeSync, applyColor: applyTempSectionColor, state: CanvasState,
      quickChips: TEMP_SECTION_COLOR_CHIPS.zh
    };`);
  const { document, api } = window;
  api.open();
  const radio = (type, mode) => document.querySelector(`[name="appearance-${type}-text-mode"][value="${mode}"]`);
  function card(id, color, tempKind = 'regular') {
    const node = document.createElement('div');
    node.id = id;
    document.body.append(node);
    const section = { id, color, tempKind };
    api.state.tempSections.push(section);
    api.applyColor(section, node);
    return node.style;
  }
  return { api, document, radio, card, read: () => JSON.parse(window.localStorage.getItem(key)) };
}

function checkFixed(style, type, expected) {
  for (const variable of ['header-text-color', 'action-icon', 'action-hover-icon', 'action-muted-icon',
    'action-danger-icon', 'action-danger-hover-icon']) {
    assert.equal(style.getPropertyValue(`--${type}-${variable}`), expected, variable);
  }
}

test('old settings use automatic text, with separate help and defaults for all column types', t => {
  const { document, radio, card } = setup(t, { sectionTextModes: { temp: 'unknown' } });
  for (const type of ['permanent', 'temp', 'special-temp']) {
    assert.ok(radio(type, 'auto').checked);
    const row = document.querySelector(`[data-color-target="${type}"]`).closest('.appearance-row');
    assert.equal(row.querySelector('.appearance-row-label').textContent.trim(), type === 'special-temp' ? '特殊临时栏目颜色' : '默认颜色');
    assert.ok(row.contains(radio(type, 'auto')));
    const help = row.querySelector('.appearance-text-row .perf-help-btn');
    help.click();
    const popover = document.getElementById(help.getAttribute('aria-controls'));
    assert.ok(popover.classList.contains('show'));
    assert.match(popover.textContent, /白字用于灰色、蓝色、红色、紫色/);
    assert.match(popover.textContent, /黑字用于橙色、金色、黄色、绿色、青色/);
    assert.doesNotMatch(popover.textContent, /底色变化时字色保持不变/);
    help.click();
  }
  checkFixed(card('light', '#ffffcc'), 'temp', '#0f172a');
  checkFixed(card('dark', '#2563eb'), 'temp', '#ffffff');
});

test('column presets match the quick palette and use the same automatic title and icon colors', t => {
  const { api, document, card, read } = setup(t);
  const quick = document.createElement('div');
  quick.innerHTML = api.quickChips;
  const colors = el => Array.from(el.children, chip => chip.dataset.color);
  const whites = ['#62656a', '#2563eb', '#c53641', '#8052d4'];
  const palette = type => document.querySelector(`[data-color-target="${type}"] .appearance-color-chips`);
  const presets = colors(palette('permanent'));
  assert.deepEqual(presets.filter(hex => hex !== '#fbbc04'), colors(quick));
  assert.deepEqual(presets, colors(palette('temp')));
  assert.deepEqual(presets, colors(palette('special-temp')));
  assert.equal(presets.filter(hex => whites.includes(hex)).length, 4);
  for (const hex of presets) {
    for (const type of ['permanent', 'temp']) palette(type).querySelector(`[data-color="${hex}"]`).click();
    document.getElementById('canvasAppearanceSettingsModal')._flushAppearanceSave();
    assert.equal(read().colors.permanent, hex);
    assert.equal(read().colors.temp, hex);
    const expected = whites.includes(hex) ? '#ffffff' : '#0f172a';
    checkFixed(document.documentElement.style, 'permanent', expected);
    checkFixed(card('temp-' + hex.slice(1), hex), 'temp', expected);
  }
});

test('forced colors persist independently and update existing cards, new cards and cached colors', t => {
  const { document, api, radio, card, read } = setup(t);
  const permanent = document.documentElement.style;
  const temp = card('first', '#2563eb');
  radio('permanent', 'white').click();
  radio('temp', 'black').click();
  api.close();
  assert.deepEqual(read().sectionTextModes, { permanent: 'white', temp: 'black', specialTemp: 'auto' });
  checkFixed(permanent, 'permanent', '#ffffff');
  checkFixed(temp, 'temp', '#000000');
  checkFixed(card('second', '#2563eb'), 'temp', '#000000');
  api.open();
  assert.ok(radio('permanent', 'white').checked && radio('temp', 'black').checked);
  radio('temp', 'auto').click();
  api.close();
  checkFixed(permanent, 'permanent', '#ffffff');
  checkFixed(temp, 'temp', '#ffffff');
  assert.equal(temp.getPropertyValue('--section-color'), '#2563eb');
});

test('special columns keep the legacy text setting and then switch independently on identical backgrounds', t => {
  const { api, radio, card, read } = setup(t, { sectionTextModes: { temp: 'black' } });
  const regular = card('regular', '#2563eb');
  const special = card('special', '#2563eb', 'special');
  checkFixed(special, 'temp', '#000000');
  assert.ok(radio('special-temp', 'black').checked);
  radio('special-temp', 'white').click();
  api.close();
  assert.equal(read().sectionTextModes.specialTemp, 'white');
  checkFixed(regular, 'temp', '#000000');
  checkFixed(special, 'temp', '#ffffff');
  checkFixed(card('special-copy', '#2563eb', 'special'), 'temp', '#ffffff');
  api.open();
  assert.ok(radio('special-temp', 'white').checked);
  api.sync(JSON.stringify({ sectionTextModes: { temp: 'white', specialTemp: 'black' } }));
  checkFixed(regular, 'temp', '#ffffff');
  checkFixed(special, 'temp', '#000000');
});

test('saved and synchronized modes apply without replacing custom column backgrounds', t => {
  const { api, document, card } = setup(t, { sectionTextModes: { permanent: 'black', temp: 'white' } });
  const temp = card('custom', '#f0f0f0');
  checkFixed(temp, 'temp', '#ffffff');
  checkFixed(document.documentElement.style, 'permanent', '#000000');
  api.sync(JSON.stringify({ sectionTextModes: { permanent: 'white', temp: 'black' } }));
  checkFixed(temp, 'temp', '#000000');
  checkFixed(document.documentElement.style, 'permanent', '#ffffff');
  assert.equal(api.state.tempSections[0].color, '#f0f0f0');
});

test('matching text and background colors retain the chosen colors with a contrasting shadow and button fill', t => {
  const { api, card, document } = setup(t);
  const temp = card('dark', '#000000');
  api.sync(JSON.stringify({
    colors: { permanent: '#ffffff' },
    sectionTextModes: { permanent: 'white', temp: 'black' }
  }));
  const permanent = document.documentElement.style;
  for (const [type, style, color] of [['temp', temp, '#000000'], ['permanent', permanent, '#ffffff']]) {
    checkFixed(style, type, color);
    assert.equal(style.getPropertyValue(type === 'temp' ? '--section-color' : '--permanent-section-color'), color);
    assert.match(style.getPropertyValue(`--${type}-header-text-shadow`), /rgba/);
    assert.notEqual(style.getPropertyValue(`--${type}-action-bg`), color);
  }
});
