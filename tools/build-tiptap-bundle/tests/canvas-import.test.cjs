const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const core = fs.readFileSync(path.join(root, 'storageBCS/storageBCS_core.js'), 'utf8');
const script = fs.readFileSync(path.join(root, 'canvas_import.js'), 'utf8');
function extract(name) {
    const i = core.indexOf('function ' + name + '(');
    assert.notEqual(i, -1);
    return core.slice(i, core.indexOf('\n}', i) + 2);
}

function canvas(overrides = {}) {
    const store = new Map();
    const chromeStorage = new Map();
    const rendered = [];
    const domElements = new Map();
    const pinnedDirectoryKeys = new Set();
    const state = { tempSections: [], mdNodes: [], edges: [], zoom: 1, panOffsetX: 0, panOffsetY: 0 };
    const ws = { clientWidth: 1200, clientHeight: 800, getBoundingClientRect: () => ({ width: 1200, height: 800 }) };
    let counter = 0;
    const localStorageObj = {
        get length() { return store.size; },
        key: idx => Array.from(store.keys())[idx] ?? null,
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, val) => store.set(key, String(val)),
        removeItem: key => store.delete(key)
    };
    const context = {
        CanvasState: state, crypto: webcrypto, TextEncoder, setTimeout, clearTimeout,
        chrome: {
            runtime: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
            storage: {
                local: {
                    get(keys, cb) {
                        const out = {};
                        for (const k of Array.isArray(keys) ? keys : [keys]) {
                            if (chromeStorage.has(k)) out[k] = chromeStorage.get(k);
                        }
                        cb(out);
                    },
                    set(obj, cb) {
                        for (const [k, v] of Object.entries(obj)) chromeStorage.set(k, v);
                        cb();
                    },
                    remove(keys, cb) {
                        for (const k of Array.isArray(keys) ? keys : [keys]) chromeStorage.delete(k);
                        cb();
                    }
                }
            }
        },
        __canvasResearchReady: true,
        __canvasTempStateBcsLoadInProgress: false,
        __canvasTempStateRealtimeSyncApplying: false,
        __canvasTempStateRealtimeSyncPending: null,
        __canvasTempStateLastSavedTimestamp: 0,
        __canvasTempStateLastAppliedTimestamp: 0,
        BCS_SIGNAL_KEY: 'bcs:signal',
        __getCanvasViewPartitionKey: () => 'page',
        __isCanvasNodeMaximizedActive: () => false,
        location: { protocol: 'chrome-extension:', pathname: '/history_html/history.html' },
        document: {
            getElementById: id => id === 'canvasWorkspace' ? ws : (domElements.get(id) || null)
        },
        localStorage: localStorageObj,
        navigator: { locks: { request: (name, fn) => fn() } },
        addEventListener() {},
        CanvasSidebarDirectory: {
            refresh() {},
            getManualAnchorSlots: () => [],
            getTempAnchorSlots: () => [],
            getPinnedEntitySnapshot: () => ({
                permanentMain: false, permanentCopies: new Set(),
                tempSections: new Set(), mdNodes: new Set(), cardGroups: new Set()
            }),
            pinEntityExact(kind, id) {
                const key = `exact-${kind}-${id}`;
                pinnedDirectoryKeys.add(key);
                return { ok: true, key, pinned: true };
            },
            isEntityPinned: () => false,
            toggleEntityPin: () => false
        },
        createMdNode(x, y, text, options) {
            assert.equal(options.prepareOnly, true);
            return { id: 'node-' + ++counter, width: 200, height: 100, x, y, text };
        },
        getGridSnappedCanvasPosition: (x, y) => ({ x, y }),
        renderMdNode(node) { rendered.push(node.id); domElements.set(node.id, { id: node.id }); },
        renderTempNode(sec) { rendered.push(sec.id); domElements.set(sec.id, { id: sec.id }); },
        scheduleEdgesRender() {}, scheduleBoundsUpdate() {},
        locateCanvasImportResult: () => true,
        saveCanvasManifestOnly: async () => true,
        __getLang: () => ({ isEn: true }),
        ...overrides
    };
    context.top = context.window = context;
    vm.runInNewContext(extract('calculateUnifiedCanvasImportPlacement') + '\nasync ' +
        extract('__persistCanvasImport') + '\n' + script, context);
    const query = context.BookmarkCanvasImport.query;
    const send = (placement = {}, more = {}) => query({ op: 'apply', requestId: 'demo',
        payload: { type: 'text', name: 'sample.md', text: 'sample' }, placement, ...more });
    return { send, state, store, chromeStorage, rendered, domElements, pinnedDirectoryKeys, query, context };
}

test('live viewport avoids permanent content, stale preview cannot append, replay creates one card', async () => {
    const { send, state, store } = canvas();
    const p = { current: true, keepView: true };
    const { data } = await send(p, { op: 'preview' });
    assert.ok(data.bounds.x >= 624);
    assert.equal(store.size, 0);
    state.panOffsetX = -800;
    assert.match((await send(p, { previewToken: data.previewToken })).error, /Stale/);
    assert.equal(state.mdNodes.length, 0);
    const saved = (await send(p)).data;
    assert.equal(saved.state, 'saved');
    assert.equal(saved.steps.anchor, undefined);
    assert.equal(saved.steps.temporaryPin, undefined);
    assert.equal((await send(p)).data.primary.id, saved.primary.id);
    assert.equal(state.mdNodes.length, 1);
    assert.match((await send({ x: 900, y: 800 })).error, /already used/);
});

test('hard boundaries allow only group ancestors, preserve siblings, reject missing or changed targets', async () => {
    const { send, state } = canvas();
    const group = { id: 'g', subtype: 'card-group', x: 1000, y: 10, width: 600, height: 600 };
    state.mdNodes.push(group, { ...group, id: 'parent', width: 800, height: 800 });
    const p = { inside: 'g' };
    const { data } = await send(p, { op: 'preview' });
    assert.ok(data.bounds.x > group.x && data.bounds.x + data.bounds.w < group.x + group.width);
    state.mdNodes.push({ ...group, id: 'sibling' });
    assert.match((await send(p)).error, /No verified/);
    state.mdNodes.shift();
    assert.match((await send(p)).error, /unavailable/);
    assert.match((await send({ atAnchor: 'manual:1' })).error, /unavailable/);
    const exactFail = await send({ x: 0, y: 0 });
    assert.match(exactFail.error, /occupied/);
    assert.equal(exactFail.details.reason, 'occupied');
    assert.ok(exactFail.details.suggestion && Number.isFinite(exactFail.details.suggestion.x));
});

test('world-space placement decouples from zoom, ignores group outer rim edges, and tolerates camera pan after preview', async () => {
    const { send, state } = canvas();
    const group = { id: 'g300', subtype: 'card-group', x: 1000, y: 100, width: 300, height: 200 };
    const ext = { id: 'ext', x: 1500, y: 150, width: 200, height: 100 };
    state.mdNodes.push(group, ext);
    state.edges.push({ id: 'e-out', fromNode: 'g300', fromSide: 'right', toNode: 'ext', toSide: 'left' });

    // Low zoom must not inflate world padding and block fitting 200x100 inside 300x200.
    state.zoom = 0.2;
    const preview = await send({ inside: 'g300' }, { op: 'preview' });
    assert.equal(preview.error, undefined);
    assert.equal(preview.data.state, 'preview');
    assert.ok(preview.data.bounds.x >= group.x + 24 && preview.data.bounds.x + preview.data.bounds.w <= group.x + group.width - 24);

    // Panning camera by 1px must not invalidate world-space preview token.
    state.panOffsetX = -1;
    const applied = await send({ inside: 'g300' }, { previewToken: preview.data.previewToken });
    assert.equal(applied.error, undefined);
    assert.equal(applied.data.state, 'saved');

    // Near placement on right side starts at exact worldPad (24px) rather than 36px, and expands if immediate strip is blocked.
    const near1 = await send({ near: 'ext', side: 'right' }, { op: 'preview', requestId: 'near1' });
    assert.equal(near1.data.bounds.x, ext.x + ext.width + 24);
    state.mdNodes.push({ id: 'blocker', x: ext.x + ext.width + 24, y: ext.y, width: 200, height: 100 });
    const near2 = await send({ near: 'ext', side: 'right' }, { op: 'preview', requestId: 'near2' });
    assert.equal(near2.error, undefined);
    assert.ok(near2.data.bounds.x >= ext.x + ext.width + 24);
});

test('save failure rolls back only this batch and runs no navigation or pin steps', async () => {
    const { send, state, context } = canvas();
    context.saveCanvasManifestOnly = async () => false;
    const old = { id: 'old', x: 5000, y: 0, width: 200, height: 100 };
    state.mdNodes.push(old);
    const { data } = await send({ near: 'old', side: 'right' }, { pin: 'both' });
    assert.equal(data.state, 'save-failed');
    assert.equal(Object.keys(data.steps).length, 0);
    assert.deepEqual(state.mdNodes, [old]);
});

test('receipt degradation after persist still renders, separates idMap, and pending with present object recovers cleanly', async () => {
    const { send, state, store, chromeStorage, rendered, query, context, pinnedDirectoryKeys } = canvas();
    let failWrites = false;
    const origSetItem = context.localStorage.setItem;
    context.localStorage.setItem = (k, v) => {
        if (failWrites) throw new Error('QuotaExceededError');
        return origSetItem(k, v);
    };
    const origStorageSet = context.chrome.storage.local.set;
    context.chrome.storage.local.set = (obj, cb) => {
        if (failWrites) {
            context.chrome.runtime.lastError = { message: 'storage full' };
            cb();
            delete context.chrome.runtime.lastError;
            return;
        }
        origStorageSet(obj, cb);
    };
    context.saveCanvasManifestOnly = async () => {
        // Persist succeeds, then storage fills up before receipt update.
        failWrites = true;
        return true;
    };
    const res = await send({ current: true, keepView: true }, { pin: 'directory', requestId: 'degraded1' });
    assert.equal(res.error, undefined);
    assert.equal(res.data.state, 'saved');
    assert.ok(res.data.warnings.some(w => /Save receipt/.test(w)));
    assert.equal(state.mdNodes.length, 1);
    assert.equal(rendered.length, 1);
    assert.equal(res.data.steps.directoryPin.done, true);
    assert.ok(pinnedDirectoryKeys.has('exact-md-node-' + res.data.primary.id));

    // Compact receipt stored in localStorage must not embed idMap.
    failWrites = false;
    context.saveCanvasManifestOnly = async () => true;
    const saved = await send({ x: 900, y: 100 }, { requestId: 'compact1' });
    const rawCompact = JSON.parse(store.get('canvas-import:v1:compact1'));
    assert.equal('idMap' in rawCompact, false);

    // Simulate a crash leaving a pending receipt whose object actually exists in CanvasState.
    const orphanNode = { id: 'node-recovered', width: 200, height: 100, x: 1400, y: 100, text: 'sample' };
    state.mdNodes.push(orphanNode);
    const fp = rawCompact.fingerprint;
    // Reuse same parameters as compact1 under a new requestId in pending state.
    store.set('canvas-import:v1:crash1', JSON.stringify({
        ...rawCompact, requestId: 'crash1', state: 'pending', steps: {}, primary: { id: orphanNode.id, kind: 'md-node' },
        fingerprint: fp
    }));
    const st = await query({ op: 'status', requestId: 'crash1' });
    assert.equal(st.data.state, 'pending');
    assert.equal(st.data.present, true);
    assert.equal(st.data.recoverable, true);
    const recovered = await send({ x: 900, y: 100 }, { requestId: 'crash1' });
    assert.equal(recovered.data.state, 'saved');
    assert.equal(recovered.data.primary.id, orphanNode.id);
    assert.ok(rendered.includes(orphanNode.id));
    assert.ok(chromeStorage.has('canvas-import:v1:crash1'));

    // If localStorage stays on stale pending (rev 1) while chrome.storage.local holds saved (rev 2),
    // status must pick the newer chrome.storage.local copy rather than masking it with stale localStorage.
    store.set('canvas-import:v1:split1', JSON.stringify({
        ...rawCompact, requestId: 'split1', state: 'pending', rev: 1, steps: {}, primary: { id: orphanNode.id, kind: 'md-node' }
    }));
    chromeStorage.set('canvas-import:v1:split1', {
        ...rawCompact, requestId: 'split1', state: 'saved', rev: 2, steps: { anchor: { done: true, id: 'split1' } },
        primary: { id: orphanNode.id, kind: 'md-node' }
    });
    const splitStatus = await query({ op: 'status', requestId: 'split1' });
    assert.equal(splitStatus.data.state, 'saved');
    assert.equal(splitStatus.data.steps.anchor.done, true);

    // Page-lifetime temporary pin with anchor='none' must not pollute persisted navKey.
    await send({ x: 900, y: 300 }, { requestId: 'temponly1', anchor: 'none', pin: 'temporary' });
    const navEntries = JSON.parse(store.get('canvas-import:nav:v1') || '[]');
    assert.equal(navEntries.some(e => e.requestId === 'temponly1'), false);
});

test('cross-tab BCS persistence version conflict blocks stale-tab import', async () => {
    const { send, store, context } = canvas();
    context.__canvasTempStateLastAppliedTimestamp = 1000;
    store.set('bcs:signal', JSON.stringify({ __storage: 'bcs', timestamp: 2000 }));
    const blocked = await send({ x: 900, y: 100 }, { requestId: 'conflict1' });
    assert.match(blocked.error, /another tab/i);
});

test('async race during pending receipt write aborts without overlapping nodes or stale pending', async () => {
    const { send, state, store, chromeStorage, query, context } = canvas();
    const origSet = context.chrome.storage.local.set;
    let injected = false;
    context.chrome.storage.local.set = (obj, cb) => {
        if (!injected && obj['canvas-import:v1:race1']?.state === 'pending') {
            injected = true;
            // Simulate another update occupying the exact target coordinate during async writeReceipt.
            state.mdNodes.push({ id: 'occupied', x: 900, y: 50, width: 200, height: 100 });
            store.set('bcs:signal', JSON.stringify({ __storage: 'bcs', timestamp: 5000 }));
        }
        origSet(obj, cb);
    };
    const res = await send({ x: 900, y: 50 }, { requestId: 'race1' });
    assert.ok(res.error);
    assert.deepEqual(state.mdNodes.map(n => n.id), ['occupied']);
    // Uncommitted pending receipt must be cleaned up instead of stranding retries.
    const st = await query({ op: 'status', requestId: 'race1' });
    assert.equal(st.data.state, 'unknown');
    assert.equal(chromeStorage.has('canvas-import:v1:race1'), false);
});

test('legacy v1 JSON.stringify receipt retries cleanly and migrates fingerprint + idMap', async () => {
    const { send, state, store, chromeStorage, query } = canvas();
    const payload = { type: 'text', name: 'sample.md', text: 'sample' };
    const placement = { x: 900, y: 100 };
    // Build a v1 receipt whose fingerprint uses legacy insertion-order JSON.stringify and embeds idMap.
    const legacyFp = createHash('sha256')
        .update(JSON.stringify([payload, placement, 'none', 'none']), 'utf8')
        .digest('hex');
    const existing = { id: 'node-legacy-1', x: 900, y: 100, width: 200, height: 100, text: 'sample' };
    state.mdNodes.push(existing);
    store.set('canvas-import:v1:legacy1', JSON.stringify({
        requestId: 'legacy1', name: 'sample.md', anchor: 'none', pin: 'none', keepView: false,
        kind: 'md-node', bounds: { x: 900, y: 100, w: 200, h: 100 }, inView: true,
        counts: { sections: 0, nodes: 1, edges: 0, permanentSnapshots: 0 },
        fingerprint: legacyFp, state: 'saved', created: Date.now() - 1000, steps: {},
        primary: { id: existing.id, kind: 'md-node' }, idMap: { oldA: 'node-legacy-1' }, warnings: []
    }));
    const retried = await send(placement, { requestId: 'legacy1' });
    assert.equal(retried.error, undefined);
    assert.equal(retried.data.state, 'saved');
    assert.equal(retried.data.primary.id, existing.id);
    assert.equal(retried.data.steps.locate.done, true);
    assert.equal(state.mdNodes.length, 1);
    const migrated = JSON.parse(store.get('canvas-import:v1:legacy1'));
    assert.equal(migrated.fingerprintVersion, 2);
    assert.equal('idMap' in migrated, false);
    assert.deepEqual(JSON.parse(JSON.stringify(chromeStorage.get('canvas-import-map:v1:legacy1'))), { oldA: 'node-legacy-1' });
    assert.deepEqual(JSON.parse(JSON.stringify((await query({ op: 'status', requestId: 'legacy1' })).data.idMap)), { oldA: 'node-legacy-1' });
});

test('both storage layers failing on initial pending write leaves no phantom in-memory pending receipt', async () => {
    const { send, state, query, context } = canvas();
    let failAll = true;
    const origLocalSet = context.localStorage.setItem;
    const origChromeSet = context.chrome.storage.local.set;
    context.localStorage.setItem = (k, v) => {
        if (failAll) throw new Error('QuotaExceededError');
        return origLocalSet(k, v);
    };
    context.chrome.storage.local.set = (obj, cb) => {
        if (failAll) {
            context.chrome.runtime.lastError = { message: 'storage full' };
            cb();
            delete context.chrome.runtime.lastError;
            return;
        }
        origChromeSet(obj, cb);
    };
    const first = await send({ x: 900, y: 100 }, { requestId: 'both-fail-1' });
    assert.match(first.error, /pending receipt/i);
    assert.equal(state.mdNodes.length, 0);
    assert.equal((await query({ op: 'status', requestId: 'both-fail-1' })).data.state, 'unknown');

    // Once storage recovers, retrying the same requestId must succeed cleanly.
    failAll = false;
    const second = await send({ x: 900, y: 100 }, { requestId: 'both-fail-1' });
    assert.equal(second.error, undefined);
    assert.equal(second.data.state, 'saved');
    assert.equal(state.mdNodes.length, 1);
});

test('temporary anchors open the native green panel on creation and reuse without changing the saved tab', async t => {
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM(`
        <div id="canvasWorkspace"></div>
        <div class="nav-tabs">
            <button id="sidebarTabDirectory" class="active"></button>
            <button id="sidebarTabAnchor"></button>
            <div id="canvasHistoryPanel" style="display:none"></div>
            <div id="canvasDirectoryTree"></div>
        </div>`, { url: 'https://example.test', runScripts: 'outside-only', pretendToBeVisual: true });
    t.after(() => window.close());
    const { context, send, store, chromeStorage, state } = canvas();
    Object.assign(window, { CanvasState: state, innerWidth: 1200, innerHeight: 800, escapeHtml: String });
    window.localStorage.setItem('canvasSidebarActiveTab', 'directory');
    window.eval(fs.readFileSync(path.join(root, 'canvas_sidebar_directory.js'), 'utf8'));
    const sidebar = window.CanvasSidebarDirectory;
    context.CanvasSidebarDirectory = { ...sidebar, refresh() {} };
    // Background tabs may suspend animation frames until the user returns.
    window.requestAnimationFrame = () => 1;
    const checkPanel = () => {
        const doc = window.document;
        assert.ok(doc.querySelector('#sidebarTabAnchor.active'));
        assert.equal(doc.querySelector('#canvasHistoryPanel').style.display, '');
        assert.equal(doc.querySelector('.sidebar-anchor-container.in-temp-mode .anchor-slot-row.active-slot')?.dataset.index, '0');
        assert.equal(sidebar.getTempAnchorSlots().filter(Boolean).length, 1);
        assert.equal(sidebar.getManualAnchorSlots().filter(Boolean).length, 0);
        assert.equal(window.localStorage.getItem('canvasSidebarActiveTab'), 'directory');
    };
    const pos = { current: true, keepView: true };
    const args = { anchor: 'temporary' };
    const preview = await send(pos, { ...args, op: 'preview' });
    assert.equal(preview.data.state, 'preview');
    assert.equal(sidebar.getTempAnchorSlots().filter(Boolean).length, 0);
    assert.equal(sidebar.isTempWorkspaceMode(), false);
    const result = (await send(pos, { ...args, previewToken: preview.data.previewToken })).data;
    assert.deepEqual({ ...result.steps.anchor }, { done: true, id: 'temporary:1', lifetime: 'page', reused: false });
    assert.equal(result.steps.temporaryPin, undefined);
    checkPanel();
    sidebar.toggleTempWorkspaceMode();
    await send(pos, args);
    assert.equal(sidebar.isTempWorkspaceMode(), false);
    const second = await send(pos, { ...args, requestId: 'second' });
    assert.equal(second.data.steps.anchor.reused, true);
    checkPanel();
    for (const storage of [store, chromeStorage]) assert.equal(storage.has('canvas-import:nav:v1'), false);
});

test('temporary anchor failure is reported separately and never falls back to the directory', async () => {
    const { context, send, state } = canvas();
    Object.assign(context.CanvasSidebarDirectory, {
        findExistingAnchorInSlots: () => null,
        addTempAnchorFromCurrentViewport: () => false
    });
    const pos = { current: true, keepView: true };
    const saved = (await send(pos, { anchor: 'temporary' })).data;
    assert.equal(saved.state, 'saved');
    assert.equal(saved.steps.anchor.done, false);
    assert.match(saved.steps.anchor.error, /slots full/);
    assert.equal(saved.steps.temporaryPin, undefined);
    assert.match((await send(pos, { anchor: 'import', requestId: 'removed' })).error, /Unsupported anchor/);
    assert.equal(state.mdNodes.length, 1);
});

test('package round-trip accepts single shared root folder and UTF-8 chunked uploads handle CJK/emoji', async () => {
    const calls = [];
    const { query, send } = canvas({
        async parseCanvasPackageForTransfer(input) {
            calls.push(Array.from(input.folderFiles.keys()).sort());
            const canvasJson = JSON.parse(new TextDecoder().decode(input.folderFiles.get('Bookmark Canvas.canvas')));
            assert.equal(canvasJson.nodes[0].file, 'Temporary/a.json');
            return { ok: true, canvasJson };
        },
        async importParsedCanvasPackageForTransfer() {
            const primary = { id: 'card-group-1', subtype: 'card-group', x: 0, y: 0, width: 300, height: 200 };
            const sec = { id: 'temp-1', x: 20, y: 20, width: 200, height: 100 };
            return { primary, sections: [sec], nodes: [primary], edges: [], idMap: { 'a': 'temp-1' } };
        }
    });
    const pkgPayload = {
        type: 'package',
        name: 'roundtrip.zip',
        files: [
            { name: 'Bookmark Canvas/Bookmark Canvas.canvas', text: JSON.stringify({
                packageScope: 'subset',
                nodes: [{ id: 'a', type: 'file', file: 'Bookmark Canvas/Temporary/a.json', x: 0, y: 0, width: 200, height: 100 }],
                edges: []
            }) },
            { name: 'Bookmark Canvas/Temporary/a.json', text: JSON.stringify({ format: 'bookmark-canvas-section', items: [] }) }
        ]
    };
    const preview = await send({ x: 1000, y: 100 }, { op: 'preview', requestId: 'rt1', payload: pkgPayload });
    assert.equal(preview.error, undefined);
    assert.deepEqual(calls[0], ['Bookmark Canvas.canvas', 'Temporary/a.json']);

    // UTF-8 chunk upload with Chinese & Emoji measured in UTF-8 bytes.
    const req = { op: 'preview', requestId: 'utf8chunk', payload: { type: 'text', name: '中文.md', text: '测试🚀中文内容' }, placement: { x: 1000, y: 100 } };
    const raw = JSON.stringify(req);
    const totalBytes = Buffer.byteLength(raw, 'utf8');
    const sha256 = createHash('sha256').update(raw, 'utf8').digest('hex');
    const { data: { uploadId } } = await query({ op: 'begin', size: totalBytes, sha256 });
    const mid = Math.floor(raw.length / 2);
    const part1 = raw.slice(0, mid);
    const part2 = raw.slice(mid);
    const b1 = Buffer.byteLength(part1, 'utf8');
    assert.equal((await query({ op: 'chunk', uploadId, offset: 0, text: part1 })).data.offset, b1);
    assert.equal((await query({ op: 'chunk', uploadId, offset: b1, text: part2 })).data.offset, totalBytes);
    const completed = await query({ op: 'complete', uploadId });
    assert.equal(completed.error, undefined);
    assert.equal(completed.data.state, 'preview');
});

test('directory only shows explicit temporary pins and dismissal preserves the import receipt', async () => {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html>');
    try {
        const { context, send, store, chromeStorage, state } = canvas();
        const { document } = dom.window;
        context.document.createElement = name => document.createElement(name);
        const render = () => {
            const container = document.createElement('div');
            context.BookmarkCanvasImport.renderTemporaryPins(container);
            return container;
        };
        const key = 'canvas-import:nav:v1';
        const old = [{ requestId: 'remote', primary: { id: 'other', kind: 'md-node' }, anchor: 'import' }];
        store.set(key, JSON.stringify(old));
        chromeStorage.set(key, old);
        const pos = { current: true, keepView: true };
        await send(pos);
        assert.equal(render().childElementCount, 0);
        const opts = { requestId: 'pinned', pin: 'temporary' };
        const saved = (await send(pos, opts)).data;
        assert.equal(saved.steps.temporaryPin.lifetime, 'page');
        assert.equal(saved.steps.anchor, undefined);
        const root = render();
        assert.equal(root.querySelectorAll('.canvas-import-row').length, 1);
        assert.equal(root.querySelector('details'), null);
        root.querySelector('button[aria-label="Dismiss"]').click();
        assert.equal(root.childElementCount, 0);
        assert.equal((await send(pos, opts)).data.primary.id, saved.primary.id);
        assert.equal(render().childElementCount, 0);
        assert.equal(state.mdNodes.length, 2);
        assert.equal(store.get(key), JSON.stringify(old));
        assert.equal(chromeStorage.get(key), old);
    } finally { dom.window.close(); }
});

test('reject overwrite, existing pin target, broken edges and interrupted uploads before writing', async () => {
    const { send, query, store } = canvas();
    for (const extra of [{ overwrite: true }, { id: 'old' }, { pin: 'parent' }]) assert.ok((await send({}, extra)).error);
    const payload = { type: 'package', name: 'x.zip', files: [{ name: 'x.canvas', text: JSON.stringify({
        nodes: [{ type: 'text', id: 'a', x: 0, y: 0, width: 100, height: 100 }],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'old' }]
    }) }] };
    assert.match((await send({}, { payload })).error, /endpoint/);
    const { data: { uploadId } } = await query({ op: 'begin', size: 5, sha256: 'a'.repeat(64) });
    assert.match((await query({ op: 'chunk', uploadId, offset: 2, text: 'x' })).error, /chunk/);
    assert.match((await query({ op: 'complete', uploadId })).error, /Incomplete/);
    assert.equal(store.size, 0);
});
