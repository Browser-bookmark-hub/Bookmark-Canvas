const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
require('fake-indexeddb/auto');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const savedUrl = 'https://linux.do/t/topic/3317939/4';
const nextUrl = 'https://linux.do/t/topic/3317939/5';
const key = 'linux.do/t/topic/3317939/4';
const title = '完整的主题标题';
const event = () => ({ handlers: [], addListener(fn) { this.handlers.push(fn); } });

test('worker waterfall matching preserves sessions, URL priority, restart and title invalidation', async t => {
    let clock = Date.UTC(2026, 11, 11, 12);
    const originalNow = Date.now;
    Date.now = () => clock;
    t.after(() => { Date.now = originalNow; });
    global.BroadcastChannel = class { postMessage() {} };
    let tree = [{ id: '0', children: [{ id: '1', url: savedUrl, title }] }];
    const tabs = new Map([[1, { id: 1, windowId: 1, active: true, url: nextUrl, title: '' }]]);
    const local = {}, session = {}, alarms = new Map();
    let treeReads = 0, sessionWrites = 0;
    const area = values => ({
        async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in values).map(key => [key, structuredClone(values[key])])); },
        async set(entries) { if (values === session) sessionWrites++; Object.assign(values, structuredClone(entries)); },
        async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; }
    });
    const api = {
        runtime: { id: 'test', onMessage: event(), onStartup: event(), onInstalled: event() },
        storage: { local: area(local), session: area(session), onChanged: event() },
        bookmarks: { async getTree() { treeReads++; return structuredClone(tree); } },
        tabs: {
            async query() { return [...tabs.values()].map(tab => ({ ...tab })); },
            async get(id) { return { ...tabs.get(id) }; },
            onCreated: event(), onUpdated: event(), onActivated: event(), onRemoved: event(), onDetached: event(), onAttached: event()
        },
        windows: { async getLastFocused() { return { id: 1, focused: true }; }, onFocusChanged: event(), onRemoved: event() },
        idle: { async queryState() { return 'active'; }, setDetectionInterval() {}, onStateChanged: event() },
        alarms: {
            async get(name) { return alarms.get(name); },
            async create(name, value) { alarms.set(name, value); },
            async clear(name) { alarms.delete(name); },
            onAlarm: event()
        }
    };
    for (const name of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']) api.bookmarks[name] = event();
    global.chrome = api;
    const message = command => new Promise((resolve, reject) => {
        api.runtime.onMessage.handlers[0]({ action: 'bcs-time-tracking', command }, { id: 'test' }, result =>
            result.success ? resolve(result) : reject(new Error(result.error)));
    });
    const emit = async (source, ...args) => {
        for (const handler of source.handlers) await handler(...args);
        return message('read');
    };
    const load = () => import(pathToFileURL(path.join(root, 'time_tracker_bg.js')).href + `?title-test=${Math.random()}`);
    const update = async (url, pageTitle, changes = { url, title: pageTitle }) => {
        tabs.set(1, { id: 1, windowId: 1, active: true, url, title: pageTitle });
        await emit(api.tabs.onUpdated, 1, changes, tabs.get(1));
    };
    await load();
    assert.equal((await message('overview')).activeSessions.length, 0);
    await update(nextUrl, title, { title });
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key, 'late title starts fallback attribution');
    clock += 5000;
    await update('https://linux.do/t/topic/3317939/6', title);
    clock += 5000;
    await emit(api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
    let row = (await message('read')).records.find(row => row.canonicalUrl === key);
    let tuple = Object.values(row.recentDays)[0];
    assert.equal(tuple[1], 10000);
    assert.equal(tuple[2], 0, 'scrolling between posts keeps one session without artificial wakes');
    const reads = treeReads;
    for (let i = 0; i < 50; i++) await update(`https://linux.do/t/topic/3317939/${i + 7}`, title);
    assert.equal(treeReads, reads, 'page changes query the cached index');

    for (const group of [api.runtime, api.storage, api.bookmarks, api.tabs, api.windows, api.idle, api.alarms]) {
        for (const value of Object.values(group)) if (value?.handlers) value.handlers = [];
    }
    await load();
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key);
    assert.equal(treeReads, reads, 'worker restart restores persisted title references');
    const { openSearchDb } = await import(pathToFileURL(path.join(root, 'history_html/search/open_search_db.js')).href);
    const db = await openSearchDb();
    const legacy = await db.get('meta', 'time_tracking_ref_cache');
    legacy.cacheVersion = 1;
    delete legacy.permanentTitles;
    delete legacy.sectionTitles;
    await db.put('meta', legacy, 'time_tracking_ref_cache');
    for (const group of [api.runtime, api.storage, api.bookmarks, api.tabs, api.windows, api.idle, api.alarms]) {
        for (const value of Object.values(group)) if (value?.handlers) value.handlers = [];
    }
    await load();
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key);
    assert.equal(treeReads, reads + 1, 'old reference caches rebuild once to include titles');
    assert.deepEqual((await message('read')).records.find(row => row.canonicalUrl === key).recentDays, row.recentDays);
    await update(tabs.get(1).url, 'Different title', { title: 'Different title' });
    assert.equal((await message('overview')).activeSessions.length, 0, 'title-attributed sessions revalidate title changes');
    await update('https://other.test/post', title);
    assert.equal((await message('overview')).activeSessions.length, 0, 'fallback stays within the host');

    await update(savedUrl, 'An unrelated title');
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key, 'URL wins despite a different title');
    const writes = sessionWrites;
    await update(savedUrl, title, { title });
    assert.equal(sessionWrites, writes, 'title updates on exact URL matches skip accounting writes');

    local['bcs:canvas'] = { nodes: [{ id: 'copy', type: 'file', file: '临时栏目/copy.json' }] };
    local['bcs:section:copy'] = { items: [{ type: 'bookmark', url: savedUrl, title }] };
    await emit(api.storage.onChanged, { 'bcs:canvas': { newValue: local['bcs:canvas'] }, 'bcs:section:copy': { newValue: local['bcs:section:copy'] } }, 'local');
    await update(nextUrl, title);
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key, 'copies of the same URL are one candidate');
    local['bcs:section:copy'] = { items: [{ type: 'bookmark', url: nextUrl, title }] };
    await emit(api.storage.onChanged, { 'bcs:section:copy': { newValue: local['bcs:section:copy'] } }, 'local');
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, 'linux.do/t/topic/3317939/5', 'a new exact reference takes priority');
    clock += 16000;
    await update('https://linux.do/t/topic/3317939/6', title);
    assert.equal((await message('overview')).activeSessions.length, 0, 'different URL candidates across cards remain ambiguous');

    local['bcs:section:copy'] = { items: [] };
    await emit(api.storage.onChanged, { 'bcs:section:copy': { newValue: local['bcs:section:copy'] } }, 'local');
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key);
    tree = [{ id: '0', children: [{ id: '1', url: savedUrl, title: 'Renamed bookmark' }] }];
    await emit(api.bookmarks.onChanged, '1', { title: 'Renamed bookmark' });
    await emit(api.alarms.onAlarm, { name: 'bcs-time-tracking-rebuild' });
    assert.equal((await message('overview')).activeSessions.length, 0, 'bookmark renaming refreshes fallback references');
    await update(savedUrl, title);
    assert.equal((await message('overview')).activeSessions[0].canonicalUrl, key);
});
