const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const base = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const source = fs.readFileSync(path.join(base, 'bookmark_canvas_module.js'), 'utf8');
const start = source.indexOf('function showCanvasToast(');
const end = source.indexOf('\n}', start) + 2;
const toastSource = source.slice(start, end);

test('multiline import errors remain readable until dismissed and return keyboard focus', () => {
  const dom = new JSDOM('<button id="trigger">Import</button>', { runScripts: 'outside-only' });
  try {
    const c = dom.getInternalVMContext();
    c.currentLang = 'zh_CN';
    const tasks = [];
    c.setTimeout = (fn, delay) => { tasks.push({ fn, delay }); return tasks.length; };
    c.clearTimeout = () => {};
    vm.runInContext(toastSource, c);
    const trigger = c.document.getElementById('trigger');
    trigger.focus();
    const message = 'bad.json: invalid JSON\n<img src=x>: missing file';
    c.showCanvasToast(message, { type: 'warning', duration: 0, dismissible: true });
    const toast = c.document.querySelector('.canvas-toast');
    const detail = toast.querySelector('.toast-message');
    assert.equal(detail.textContent, message);
    assert.equal(detail.tabIndex, 0);
    assert.equal(toast.querySelector('img'), null);
    assert.equal(c.document.activeElement, trigger);
    assert.equal(tasks.length, 0);
    const close = toast.querySelector('.toast-close');
    assert.equal(close.getAttribute('aria-label'), '关闭通知');
    close.focus();
    close.click();
    assert.equal(toast._toastState.isClosing, true);
    assert.equal(c.document.activeElement, trigger);
  } finally { dom.window.close(); }
});
