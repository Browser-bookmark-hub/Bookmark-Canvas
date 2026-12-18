const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const script = file => fs.readFileSync(path.join(root, file), 'utf8');

function pointer(window, target, type, id = 1) {
  const event = new window.MouseEvent(type, { bubbles: true, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: id });
  target.dispatchEvent(event);
}

function backdropClick(window, overlay) {
  pointer(window, overlay, 'pointerdown');
  pointer(window, overlay, 'pointerup');
  overlay.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));
}

function fixture() {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  dom.window.eval(script('canvas_backdrop_dismiss.js'));
  return dom;
}

test('backdrop closes only when the same pointer presses and releases outside', () => {
  const dom = fixture();
  try {
    const { window } = dom;
    const overlay = window.document.createElement('div');
    const content = window.document.createElement('div');
    overlay.append(content);
    window.document.body.append(overlay);
    let closes = 0;
    window.bindCanvasBackdropDismiss(overlay, () => closes++);
    pointer(window, content, 'pointerdown');
    pointer(window, overlay, 'pointerup');
    overlay.click();
    pointer(window, overlay, 'pointerdown');
    pointer(window, content, 'pointerup');
    content.click();
    pointer(window, overlay, 'pointerdown', 1);
    pointer(window, overlay, 'pointerup', 2);
    overlay.click();
    pointer(window, overlay, 'pointerdown');
    pointer(window, overlay, 'pointercancel');
    overlay.click();
    assert.equal(closes, 0);
    backdropClick(window, overlay);
    assert.equal(closes, 1);
  } finally { dom.window.close(); }
});

test('GitHub config saves pending edits on backdrop dismiss and cancels a pending push or pull', async () => {
  const dom = fixture();
  try {
    const { window } = dom;
    window.eval(script('transfer_AI_sync/github-package-transfer.js'));
    const opened = window.BookmarkCanvasGithubTransfer.showConfigDialog({ requireRepo: true });
    await new Promise(resolve => setTimeout(resolve, 10));
    const overlay = window.document.getElementById('githubTransferConfigDialog');
    assert.ok(overlay);
    const owner = overlay.querySelector('#githubConfigOwner');
    owner.value = 'example-owner';
    owner.dispatchEvent(new window.Event('input', { bubbles: true }));
    backdropClick(window, overlay);
    assert.equal(await opened, null, 'dismissal cancels the operation that requested config');
    assert.equal(JSON.parse(window.localStorage.getItem('githubRepoOwner')), 'example-owner');
    assert.equal(window.document.getElementById('githubTransferConfigDialog'), null);
  } finally { dom.window.close(); }
});

test('backup backdrop closes and settles the existing dialog promise', async () => {
  const dom = fixture();
  try {
    const { window } = dom;
    window.CanvasProtocolBridge = { readBackupSlot: async () => null };
    window.getOverlayContainer = () => window.document.body;
    window.__readAutoBackupSettings = async () => ({ enabled: true, intervalDays: 7 });
    window.__normalizeAutoBackupIntervalDays = value => value || 7;
    const source = script('transfer_AI_sync/import-export-transfer-ui-support.js');
    const start = source.indexOf('async function showBackupDialog()');
    const end = source.indexOf('// ---- toolbar-import-export-bindings', start);
    window.eval(source.slice(start, end));
    const opened = window.showBackupDialog();
    await new Promise(resolve => setTimeout(resolve, 10));
    const overlay = window.document.getElementById('canvasBackupDialog');
    assert.ok(overlay);
    backdropClick(window, overlay);
    await opened;
    assert.equal(window.document.getElementById('canvasBackupDialog'), null);
  } finally { dom.window.close(); }
});

test('dialog fallback checks both pointer positions against the card bounds', () => {
  const dom = fixture();
  try {
    const { window } = dom;
    const dialog = window.document.createElement('dialog');
    dialog.getBoundingClientRect = () => ({ left: 10, top: 10, right: 100, bottom: 100 });
    let closes = 0;
    window.bindCanvasBackdropDismiss(dialog, () => closes++);
    function gesture(start, end) {
      for (const [type, x] of [['pointerdown', start], ['pointerup', end], ['click', end]]) {
        const event = new window.MouseEvent(type, { button: 0, clientX: x, clientY: 20 });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        dialog.dispatchEvent(event);
      }
    }
    gesture(11, 11);
    gesture(11, 1);
    gesture(1, 11);
    assert.equal(closes, 0);
    gesture(1, 1);
    assert.equal(closes, 1);
  } finally { dom.window.close(); }
});
