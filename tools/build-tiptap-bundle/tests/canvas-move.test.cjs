const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_move.js'), 'utf8');
function setup() {
    const dom = new JSDOM('<div id="canvasWorkspace"><div id="canvasContent"><div id="group" class="card-group-canvas-node"></div><div id="child" class="temp-canvas-node"></div><div id="permanentSection" class="permanent-bookmark-section" style="left:20px;top:30px"></div></div></div><textarea></textarea>', { url: 'https://example.com', runScripts: 'outside-only' });
    const w = dom.window;
    const state = { mdNodes: [{ id: 'group', subtype: 'card-group', x: 0, y: 0 }], tempSections: [{ id: 'child', x: 10, y: 10 }] };
    w.CanvasModule = { CanvasState: state };
    w.getGridSnappedCanvasPosition = (x, y) => ({ x, y });
    w.__BCSCardGroup = { collectCardGroupChildElementsRecursive: () => [
        { data: state.tempSections[0], element: w.document.getElementById('child'), startX: 10, startY: 10, type: 'temp-section' },
        { data: { id: 'permanent-section' }, element: w.document.getElementById('permanentSection'), startX: 20, startY: 30, type: 'permanent-section' }
    ], updateHierarchy() {} };
    w.savePermanentSectionPosition = () => { w.permanentSaved = (w.permanentSaved || 0) + 1; };
    w.saveCanvasManifestOnly = async () => { w.saved = (w.saved || 0) + 1; };
    w.__resolveCanvasContextMenuPositionFromEvent = e => ({ left: e.clientX, top: e.clientY });
    w.eval(source);
    return { w, state };
}

test('pending group survives reload and moves members only once after confirmation', async () => {
    const { w, state } = setup();
    assert.equal(w.CanvasMove.prepare({ type: 'md-node', nodeId: 'group' }), true);
    assert.equal(state.mdNodes[0].x, 0);
    const saved = w.localStorage.getItem('bcs:canvas-pending-move:v1');
    w.eval(source);
    assert.equal(w.CanvasMove.pending().id, 'group');
    assert.equal(await w.CanvasMove.commit(100, 200), true);
    assert.deepEqual([state.mdNodes[0].x, state.mdNodes[0].y, state.tempSections[0].x, state.tempSections[0].y], [100, 200, 110, 210]);
    assert.equal(w.document.getElementById('permanentSection').style.left, '120px');
    assert.equal(w.permanentSaved, 1);
    assert.equal(w.CanvasMove.pending(), null);
    assert.equal(await w.CanvasMove.commit(300, 400), false);
    assert.ok(saved);
    w.close();
});

test('cancel and missing or locked source leave original objects untouched', async () => {
    const { w, state } = setup();
    w.CanvasMove.prepare({ type: 'temporary', sectionId: 'child' });
    state.tempSections[0].locked = true;
    assert.equal(await w.CanvasMove.commit(100, 200), false);
    assert.equal(state.tempSections[0].x, 10);
    assert.ok(w.CanvasMove.pending());
    w.CanvasMove.cancel();
    assert.equal(w.CanvasMove.pending(), null);
    assert.equal(w.CanvasMove.prepare({ type: 'temporary', sectionId: 'missing' }), false);
    w.close();
});

test('shortcuts ignore text editing and use pointer coordinates over empty canvas', async () => {
    const { w, state } = setup();
    const child = w.document.getElementById('child');
    child.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    const editor = w.document.querySelector('textarea');
    editor.focus();
    editor.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: 'X', code: 'KeyX', altKey: true, shiftKey: true }));
    assert.equal(w.CanvasMove.pending(), null);
    editor.blur();
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: 'X', code: 'KeyX', altKey: true, shiftKey: true }));
    assert.equal(w.CanvasMove.pending().id, 'child');
    w.document.getElementById('canvasContent').dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: 60 }));
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: 'V', code: 'KeyV', altKey: true, shiftKey: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual([state.tempSections[0].x, state.tempSections[0].y], [50, 60]);
    w.close();
});


test('failed save retains pending operation for retry', async () => {
    const { w, state } = setup();
    w.CanvasMove.prepare({ type: 'temporary', sectionId: 'child' });
    w.saveCanvasManifestOnly = () => Promise.reject(new Error('storage error'));
    w.console.error = () => {};
    assert.equal(await w.CanvasMove.commit(40, 50), false);
    assert.equal(w.CanvasMove.pending().id, 'child');
    w.saveCanvasManifestOnly = () => Promise.resolve();
    assert.equal(await w.CanvasMove.commit(40, 50), true);
    assert.deepEqual([state.tempSections[0].x, state.tempSections[0].y], [40, 50]);
    assert.equal(w.CanvasMove.pending(), null);
    w.close();
});

test('move shortcut uses physical key on Option layouts and ignores Ctrl or Command combinations', () => {
    const { w } = setup();
    w.document.getElementById('child').dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true }));
    const press = options => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options }));
    press({ key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true });
    press({ key: 'X', code: 'KeyX', metaKey: true, shiftKey: true });
    press({ key: 'X', code: 'KeyX', ctrlKey: true, altKey: true, shiftKey: true });
    assert.equal(w.CanvasMove.pending(), null);
    press({ key: '˛', code: 'KeyX', altKey: true, shiftKey: true });
    assert.equal(w.CanvasMove.pending().id, 'child');
    w.close();
});

test('Option/Alt batch shortcuts respect text editing, canvas moves and the workspace toggle', () => {
    const file = path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js');
    const content = fs.readFileSync(file, 'utf8');
    const start = content.indexOf('function initKeyboardShortcuts()');
    const end = content.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start);
    const dom = new JSDOM('<div id="canvasWorkspace"></div>', { url: 'https://example.com', runScripts: 'outside-only' });
    const w = dom.window;
    const sidebar = fs.readFileSync(path.join(path.dirname(file), 'canvas_sidebar_directory.js'), 'utf8');
    const anchorHandler = sidebar.slice(sidebar.indexOf('function handleAnchorShortcutKeydown('), sidebar.indexOf('function updateManualAnchorLimit('));
    w.eval(`let lastKeyboardCanvasPointer = null; window.selectMode = true; const selectedNodes = new Set(['bookmark']);
        let calls = [];
        const global = window;
        function getCustomAnchorShortcuts() { return { anchorTempWorkspace: 'KeyC' }; }
        function matchesAnchorLocateModifier() { return false; }
        function matchesAnchorShortcut(code, event) { return event.altKey && code === event.code; }
        function toggleTempWorkspaceMode() { calls.push('workspace'); }
        ${anchorHandler}
        window.addEventListener('keydown', handleAnchorShortcutKeydown, true);
        function selectAllInKeyboardCanvasCard() { calls.push('all'); }
        function cutSelected() { calls.push('cut'); }
        function copySelected() { calls.push('copy'); }
        function hasClipboard() { return true; }
        function getKeyboardCanvasPointerContext() { return { sectionElement: {} }; }
        function pasteClipboardAtKeyboardCanvasPointer() { calls.push('paste'); return Promise.resolve(); }
        ${content.slice(start, end + 2)}
        initKeyboardShortcuts(); window.getCalls = () => calls;`);
    const press = (key, options = {}) => w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {
        bubbles: true, key, altKey: true, ...options
    }));
    press('x', { shiftKey: true });
    press('v', { shiftKey: true });
    press('x', { ctrlKey: true });
    press('x', { altKey: false, metaKey: true });
    press('v', { altKey: false, ctrlKey: true });
    const editor = w.document.body.appendChild(w.document.createElement('textarea'));
    editor.focus();
    press('ç', { code: 'KeyC' });
    press('v');
    editor.blur();
    assert.deepEqual(Array.from(w.getCalls()), []);
    press('å', { code: 'KeyA' });
    press('ç', { code: 'KeyC' });
    press('x');
    press('√', { code: 'KeyV' });
    w.selectMode = false;
    press('ç', { code: 'KeyC' });
    press('v');
    assert.deepEqual(Array.from(w.getCalls()), ['all', 'copy', 'cut', 'paste', 'workspace', 'paste']);
    w.close();
});
