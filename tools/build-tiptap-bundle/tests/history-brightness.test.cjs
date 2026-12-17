const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const dir = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
const source = read('history.js');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}

function setup(t, saved = {}, beforeInit) {
  const { window } = new JSDOM(read('history.html'), { url: 'https://canvas.test/', runScripts: 'outside-only' });
  t.after(() => window.close());
  const { document, localStorage } = window;
  beforeInit?.(window);
  for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  const media = new window.EventTarget();
  media.matches = false;
  window.matchMedia = () => media;
  window.eval(read('history_theme_bootstrap.js'));
  const runtime = [
    '__saveLocalStorageRaw', '__removeLocalStorageKey', 'normalizeThemeMode', 'readThemePreference', 'resolveThemeMode',
    'getThemeModeLabel', 'syncPageBrightnessOverlay', 'applyPageBrightness', 'setupPageBrightness', 'updateThemeControls',
    'applyResolvedTheme', 'setThemePreference', 'bindSystemThemeListener', 'collapseCanvasViewSyncPanel',
    'setupSidePanelSettingsMenu'
  ].map(extract).join('\n');
  window.eval(`
    const THEME_MODES = { LIGHT: 'light', DARK: 'dark', SYSTEM: 'system' };
    let currentLang = 'zh_CN', currentView = 'canvas', themeSystemMediaQuery = null;
    let currentTheme = 'dark', currentThemePreference = readThemePreference() || 'dark';
    function syncResolvedThemeToStorage() {}
    ${runtime}
    setupPageBrightness();
    setupSidePanelSettingsMenu();
    bindSystemThemeListener();
    applyResolvedTheme(currentThemePreference);
  `);
  const get = id => document.getElementById(id);
  get('settingsToggle').click();
  get('settingsThemeToggle').click();
  return {
    window, document, localStorage, media, get,
    select: mode => get('settingsThemePanel').querySelector(`[data-theme-mode="${mode}"]`).click(),
    slider: get('pageBrightness'), overlay: get('pageBrightnessOverlay')
  };
}

test('one brightness overlay stays above dialogs, popovers and fullscreen until set to 100%', async t => {
  // JSDOM has no native top layer. Model its insertion order and non-bubbling events.
  const layers = new Set();
  const { window, document, overlay, slider } = setup(t, {}, win => {
    const proto = win.HTMLElement.prototype;
    const matches = proto.matches;
    proto.matches = function (selector) {
      if (selector === ':popover-open') return layers.has(this);
      if (selector === 'dialog:modal') return this.localName === 'dialog' && layers.has(this);
      return matches.call(this, selector);
    };
    proto.showPopover = function () {
      this.dispatchEvent(Object.assign(new win.Event('beforetoggle'), { newState: 'open' }));
      layers.add(this);
    };
    proto.hidePopover = function () { layers.delete(this); };
  });
  assert.equal(overlay.popover, 'manual');
  assert.deepEqual([...layers], [overlay]);
  const dialog = document.createElement('dialog');
  document.body.append(dialog);
  layers.add(dialog);
  dialog.open = true;
  await Promise.resolve();
  assert.deepEqual([...layers], [dialog, overlay]);

  const help = document.createElement('div');
  help.setAttribute('popover', 'auto');
  dialog.append(help);
  help.showPopover();
  await Promise.resolve();
  assert.deepEqual([...layers], [dialog, help, overlay]);
  assert.equal(overlay.style.opacity, '0.05');
  slider.value = '100';
  slider.dispatchEvent(new window.Event('input'));
  assert.deepEqual([...layers], [dialog, help]);
  slider.value = '50';
  slider.dispatchEvent(new window.Event('input'));
  assert.equal(overlay.style.opacity, '0.5');
  assert.deepEqual([...layers], [dialog, help, overlay]);
  layers.add(document.documentElement);
  document.dispatchEvent(new window.Event('fullscreenchange'));
  assert.equal([...layers].at(-1), overlay);
});

test('brightness previews without writing, persists per mode and resets only the active mode', t => {
  const { window, localStorage, media, get, select, slider, overlay } = setup(t);
  for (const [mode, percent] of [['light', 92], ['dark', 81], ['system', 75]]) {
    select(mode);
    assert.equal(get('settingsThemePanel').hidden, false);
    assert.equal(slider.value, '95');
    slider.value = String(percent);
    slider.dispatchEvent(new window.Event('input'));
    assert.equal(slider.getAttribute('aria-valuetext'), percent + '%');
    assert.equal(get('pageBrightnessValue').value, percent + '%');
    assert.equal(Number(overlay.style.opacity), (100 - percent) / 100);
    assert.equal(localStorage.getItem('pageBrightness.' + mode), null);
    slider.dispatchEvent(new window.Event('change'));
    assert.equal(localStorage.getItem('pageBrightness.' + mode), String(percent));
  }
  media.matches = true;
  media.dispatchEvent(new window.Event('change'));
  assert.equal(window.document.documentElement.dataset.theme, 'dark');
  assert.equal(slider.value, '75');
  get('pageBrightnessReset').click();
  assert.equal(overlay.style.opacity, '0.05');
  select('light');
  assert.equal(slider.value, '92');
  select('dark');
  assert.equal(slider.value, '81');
  select('system');
  assert.equal(slider.value, '95');
});

test('startup, other windows and invalid stored brightness agree on the applied value', t => {
  const { window, document, localStorage, slider, overlay, select } = setup(t, {
    themePreference: 'light', 'pageBrightness.light': '88', 'pageBrightness.dark': '0'
  });
  assert.equal(document.documentElement.style.getPropertyValue('--initial-page-dimming'), '0.12');
  assert.equal(overlay.style.opacity, '0.12');
  localStorage.setItem('pageBrightness.light', '70');
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'pageBrightness.light' }));
  assert.equal(slider.value, '70');
  assert.equal(overlay.style.opacity, '0.3');
  select('dark');
  assert.equal(slider.value, '95');
  assert.equal(overlay.style.opacity, '0.05');
});

test('all theme modes default to 95% without overwriting an explicit 100% choice', t => {
  const { document, select, get, slider, localStorage, overlay } = setup(t, { 'pageBrightness.light': '100' });
  assert.equal(document.documentElement.style.getPropertyValue('--initial-page-dimming'), '0.05');
  assert.equal(slider.value, '95');
  select('light');
  assert.equal(slider.value, '100');
  assert.equal(overlay.style.opacity, '0');
  assert.match(get('pageBrightnessReset').title, /95%/);
  get('pageBrightnessReset').click();
  assert.equal(slider.value, '95');
  assert.equal(overlay.style.opacity, '0.05');
  assert.equal(localStorage.getItem('pageBrightness.light'), null);
  select('system');
  assert.equal(slider.value, '95');
  assert.match(get('pageBrightnessReset').title, /95%/);
});
