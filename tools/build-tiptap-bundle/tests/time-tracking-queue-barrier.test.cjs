const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
require('fake-indexeddb/auto');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
let clock = +new Date(2026, 11, 8, 12);
const realNow = Date.now;
const event = () => ({ handlers: [], addListener(fn) { this.handlers.push(fn); } });

function fixture(count) {
    const local = {}, session = {}, alarms = new Map();
    const tabs = new Map([[1, { id: 1, windowId: 1, active: true, url: 'https://unbookmarked.test/' }]]);
    let tree = [{ id: '0', children: [{ id: '1', title: 'Folder', children: Array.from({ length: count }, (_, i) => ({ id: String(i + 10), title: `Bookmark ${i}`, url: `https://bookmarks.test/${i}` })) }] }];
    const area = values => ({
        async get(keys) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) if (key in values) out[key] = structuredClone(values[key]);
            return out;
        },
        async set(entries) { Object.assign(values, structuredClone(entries)); },
        async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; }
    });
    const api = {
        runtime: { contexts: [{ documentId: 'page-a' }], async getContexts() { return api.runtime.contexts; }, id: 'test', onMessage: event(), onStartup: event(), onInstalled: event() },
        storage: { local: area(local), session: area(session), onChanged: event() },
        bookmarks: { async getTree() { return structuredClone(tree); } },
        tabs: { async query() { return [...tabs.values()].map(x => ({ ...x })); }, async get(id) { return { ...tabs.get(id) }; }, onCreated: event(), onUpdated: event(), onActivated: event(), onRemoved: event(), onDetached: event(), onAttached: event() },
        windows: { async getLastFocused() { return { id: 1, focused: true }; }, onFocusChanged: event(), onRemoved: event() },
        idle: { async queryState() { return api.idle.state; }, state: 'active', setDetectionInterval() {}, onStateChanged: event() },
        alarms: { async get(name) { return alarms.get(name); }, async create(name, value) { alarms.set(name, value); }, async clear(name) { alarms.delete(name); }, onAlarm: event() }
    };
    for (const name of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']) api.bookmarks[name] = event();
    const message = (command, rest = {}) => new Promise((resolve, reject) => {
        const fn = api.runtime.onMessage.handlers[0];
        fn({ action: 'bcs-time-tracking', command, ...rest }, { id: 'test', documentId: 'page-a' },
            result => result.success ? resolve(result) : reject(new Error(result.error)));
    });
    const emit = async (emitter, ...args) => {
        for (const fn of emitter.handlers) await fn(...args);
        return message('read');
    };
    return { api, local, session, alarms, tabs, message, emit, setTree: value => { tree = value; } };
}

test('an overview read queued behind a clear waits for the write and returns cleared state', async t => {
    Date.now = () => clock;
    global.BroadcastChannel = class { postMessage() {} addEventListener() {} };
    const f = fixture(1);
    global.chrome = f.api;
    try {
        await import(pathToFileURL(path.join(root, 'time_tracker_bg.js')).href + `?barrier=${Math.random()}`);
        await f.message('read');
        f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://bookmarks.test/0' });
        await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://bookmarks.test/0' }, f.tabs.get(1));
        clock += 5000;
        await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
        const before = await f.message('overview');
        assert.equal(before.records.length, 1);
        assert.ok(before.activeSessions.length > 0);

        const p1 = f.message('read');
        const p2 = f.message('read');
        const p3 = f.message('read');
        const clear = f.message('clear', { operationId: 'barrier-clear', range: { clearAll: true } });
        const overview = f.message('overview');
        const [, , , , after] = await Promise.all([p1, p2, p3, clear, overview]);

        assert.equal(after.records.length, 0, 'overview sees the post-clear ledger');
        assert.equal(after.pending && Object.keys(after.pending).length, 0);
        for (const session of after.activeSessions || []) {
            assert.deepEqual(session.totals, [0, 0, 0, 0], 'live session totals are reset with the cleared ledger');
        }
        clock += 2000;
        const continued = await f.message('overview');
        const active = (continued.activeSessions || []).find(session => session.canonicalUrl === 'bookmarks.test/0');
        assert.ok(active, 'the active tab remains tracked after cleanup');
        assert.deepEqual(active.totals, [2000, 2000, 0, clock],
            'new active time starts again from zero after cleanup');
    } finally {
        Date.now = realNow;
    }
});
