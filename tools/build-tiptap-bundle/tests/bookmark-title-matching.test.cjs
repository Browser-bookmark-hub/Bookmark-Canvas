const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const canonicalSource = fs.readFileSync(path.join(root, 'tracking/canonical_url.js'), 'utf8');
const historySource = fs.readFileSync(path.join(root, 'search/history_stats_service.js'), 'utf8');
const DAY = 86400000;
const savedUrl = 'https://linux.do/t/topic/3317939/4';
const nextUrl = 'https://linux.do/t/topic/3317939/5';
const title = '论坛中的完整主题标题';
const saved = { id: '1', url: savedUrl, title };
const event = () => ({
    listeners: [],
    addListener(fn) { this.listeners.push(fn); },
    emit(...args) { for (const fn of this.listeners) fn(...args); }
});

function fixture(bookmarks = [saved], initialSnapshot = null) {
    let now = Date.UTC(2026, 11, 11, 12);
    let snapshot = initialSnapshot;
    let tree = bookmarks;
    const items = new Map();
    const storage = {};
    const queries = [];
    let treeReads = 0;
    const timers = new Map();
    const api = {
        runtime: {},
        bookmarks: {
            getTree: cb => { treeReads++; cb([{ id: '0', children: structuredClone(tree) }]); },
            onCreated: event(), onChanged: event(), onRemoved: event()
        },
        history: {
            search(query, cb) {
                queries.push(query);
                let rows = [...items].filter(([url, row]) =>
                    row.visits.some(visit => visit.visitTime >= query.startTime) &&
                    (!query.text || url.includes(query.text) || row.title.includes(query.text)))
                    .map(([url, row]) => ({ url, title: row.title }));
                if (query.maxResults > 0) rows = rows.slice(0, query.maxResults);
                cb(rows);
            },
            getVisits: ({ url }, cb) => cb(items.get(url)?.visits || [])
        },
        storage: {
            onChanged: event(),
            local: {
                get: (keys, cb) => cb(Object.fromEntries(keys.filter(key => key in storage).map(key => [key, storage[key]]))),
                set: (values, cb) => { Object.assign(storage, values); cb?.(); }
            }
        }
    };
    const context = vm.createContext({
        console, Map, Set, URL, Promise, structuredClone,
        Date: class extends Date { static now() { return now; } },
        chrome: api, __bookmarkCanvasSearchStateReady: true,
        CanvasModule: { CanvasState: { tempSections: [] } },
        setTimeout(fn, delay) {
            if (!delay) { queueMicrotask(fn); return 0; }
            const id = Symbol(); timers.set(id, { fn, delay }); return id;
        },
        clearTimeout: id => timers.delete(id),
        addEventListener() {}, dispatchEvent() {}, Event: class {},
        SearchIndexDb: {
            getBookmarkVisitStats: async () => structuredClone(snapshot),
            getBookmarkVisitMeta: async () => ({}),
            saveBookmarkVisitStats: async value => { snapshot = structuredClone(value); return true; }
        }
    });
    context.window = context;
    vm.runInContext(canonicalSource, context);
    vm.runInContext(historySource, context);
    const add = (url, pageTitle = title, age = 1000) => {
        let row = items.get(url);
        if (!row) items.set(url, row = { title: pageTitle, visits: [] });
        row.title = pageTitle;
        row.visits.push({ visitId: `${url}-${row.visits.length}`, visitTime: now - age, transition: 'link' });
    };
    return {
        context, api, items, storage, queries,
        get treeReads() { return treeReads; },
        add, stats: context.HistoryStatsService,
        advance: ms => { now += ms; },
        snapshot: () => structuredClone(snapshot),
        setTree: value => { tree = value; },
        setSnapshot: value => { snapshot = structuredClone(value); },
        refresh: () => context.HistoryStatsService.ensureMemoryLoaded({ awaitSync: true }),
        runTimers: async (delay) => {
            const due = [];
            for (const [id, entry] of Array.from(timers)) {
                if (entry.delay === delay) {
                    timers.delete(id);
                    due.push(entry.fn);
                }
            }
            for (const fn of due) {
                const result = fn();
                if (result && typeof result.then === 'function') await result;
            }
        },
        settleAsync: async () => {
            for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
        }
    };
}

test('URL wins before title access; fallback is exact, host-scoped and unambiguous across copies', () => {
    const context = vm.createContext({ URL, Map, Set });
    vm.runInContext(canonicalSource, context);
    const matcher = context.BookmarkCanonicalUrl;
    const canonical = matcher.parseCanonicalUrl(savedUrl).canonicalUrl;
    const targets = new Set([canonical]);
    const index = new Map();
    matcher.addTitleCandidate(index, savedUrl, title, canonical);
    matcher.addTitleCandidate(index, savedUrl, title, canonical);
    assert.equal(matcher.matchBookmarkUrl(nextUrl, title, targets, index), canonical);
    assert.equal(matcher.matchBookmarkUrl(savedUrl, 'different', targets, { get() { throw new Error('URL hit accessed title'); } }), canonical);
    assert.equal(matcher.matchBookmarkUrl(nextUrl, `${title} extra`, targets, index), '');
    assert.equal(matcher.matchBookmarkUrl(nextUrl.replace('linux.do', 'other.test'), title, targets, index), '');
    assert.equal(matcher.matchBookmarkUrl(nextUrl.replace('linux.do', 'linux.do:8443'), title, targets, index), '');
    assert.equal(matcher.matchBookmarkUrl(nextUrl, '', targets, index), '');
    assert.equal(matcher.matchBookmarkUrl('file:///tmp/article', title, targets, index), '');
    const other = 'https://linux.do/t/topic/other';
    matcher.addTitleCandidate(index, other, title, matcher.parseCanonicalUrl(other).canonicalUrl);
    assert.equal(matcher.matchBookmarkUrl(nextUrl, title, targets, index), '');
    assert.equal(matcher.matchBookmarkUrl(savedUrl, title, targets, index), canonical);
});

test('closing a large folder trend stops the next batch of visit reads', async () => {
    const leaves = Array.from({ length: 250 }, (_, i) => ({ url: `https://example.test/${i}` }));
    const h = fixture(leaves);
    const controller = new AbortController();
    let reads = 0;
    h.api.history.getVisits = (_, cb) => {
        reads++;
        controller.abort();
        cb([]);
    };
    await assert.rejects(h.stats.getFolderVisitDays(leaves, () => 100, controller.signal), { name: 'AbortError' });
    assert.ok(reads > 0 && reads < leaves.length);
});

test('history initialization, single queries, folders and restart share fallback visits without the 15 URL-variant limit', async () => {
    const h = fixture();
    h.add(savedUrl, 'A different title still matches the URL');
    for (let post = 5; post <= 25; post++) h.add(`https://linux.do/t/topic/3317939/${post}`);
    h.add('https://other.test/t/topic/3317939/5');
    h.add('https://linux.do/unrelated', `${title} extra`);
    const single = await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    assert.equal(single.visitCount, 22, 'single URL queries use the same title fallback as the index');
    assert.equal(h.queries.filter(query => query.text === title).length, 1);
    assert.equal((await h.stats.getFolderHistoryStats([saved, saved])).totalVisits, 22);
    const daily = () => h.stats.getFolderVisitDays([saved, saved], () => 100);
    assert.equal((await daily()).get(100)[0], 22, 'cold daily lookup counts each URL once');
    await h.refresh();
    assert.equal((await daily()).get(100)[0], 22, 'warm daily lookup retains title matches');
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 22);
    assert.equal(h.stats.computeFolderAggregatedStats([saved, saved]).totalVisits, 22);
    assert.equal(h.snapshot().titleAliases?.[0]?.[1]?.length || 0, 21);

    const restored = fixture([saved], h.snapshot());
    for (const [url, item] of h.items) restored.items.set(url, structuredClone(item));
    restored.advance(DAY);
    restored.add(savedUrl);
    await restored.refresh();
    assert.equal(restored.stats.getBookmarkStatsFromIndex(saved).visitCount, 23, 'older title aliases survive a later-day delta in the index');
    assert.equal((await restored.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 23, 'single URL queries stay aligned after a restart');
});

test('single URL queries scan titles for bookmarks and skip search for non-bookmark URLs', async () => {
    const h = fixture();
    h.add(nextUrl);

    const fallback = await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    assert.equal(fallback.visitCount, 1, 'same-title URL fallback is counted when the target URL is absent');
    assert.equal(h.queries.filter(query => query.text === title).length, 1);
    assert.equal(h.treeReads, 1);

    const searches = h.queries.length;
    const trees = h.treeReads;
    const exact = await h.stats.getSingleUrlHistoryStats(nextUrl, 'renamed in history');
    assert.equal(exact.visitCount, 1);
    assert.equal(h.queries.length, searches, 'URL evidence short-circuits title search');
    assert.equal(h.treeReads, trees, 'URL evidence short-circuits bookmark tree reads');
});

test('an existing URL ledger entry still validates bookmark titles without a full history scan', async () => {
    const h = fixture([saved], {
        archiveItems: [['linux.do/t/topic/3317939/4', 1, Date.UTC(2026, 8, 1)]],
        dayBuckets: [],
        variants: [],
        titleAliases: [],
        missingTargets: [],
        knownTargets: ['linux.do/t/topic/3317939/4'],
        meta: {
            schemaVersion: 4,
            lastSyncTime: Date.UTC(2026, 11, 11, 12),
            lastPurgedAt: 0,
            savedAt: Date.UTC(2026, 11, 11, 12),
            syncedWithCompleteWhitelist: false,
            titleMatchingReady: true
        }
    });
    h.queries.length = 0;

    const trees = h.treeReads;
    const result = await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    assert.equal(result.visitCount, 1);
    assert.equal(h.queries.length, 1);
    assert.equal(h.queries[0].text, title);
    assert.equal(h.treeReads, trees + 1);
});

test('a URL match elsewhere and ambiguous titles across permanent and temporary cards never fall back to this bookmark', async () => {
    const h = fixture();
    h.context.CanvasModule.CanvasState.tempSections = [{ items: [
        { type: 'bookmark', url: savedUrl, title },
        { type: 'bookmark', url: 'https://linux.do/another-topic', title }
    ] }];
    h.add(savedUrl, 'different');
    h.add(nextUrl);
    h.add('https://linux.do/another-topic');
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    const searchesBeforeSingle = h.queries.length;
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.equal(h.queries.length, searchesBeforeSingle, 'ambiguous titles do not trigger history search');
    assert.equal(h.stats.getBookmarkStatsFromIndex({ url: 'https://linux.do/another-topic' }).visitCount, 1);

    h.context.__bookmarkCanvasSearchStateReady = false;
    h.storage['bcs:canvas'] = { nodes: [{ id: 'other' }] };
    h.storage['bcs:section:other'] = { items: [{ type: 'bookmark', url: 'https://linux.do/another-topic', title }] };
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1, 'cold queries inspect other cards in storage');
});

test('history deletion, a newly bookmarked alias and title edits revalidate stored fallback evidence', async () => {
    const h = fixture();
    h.add(savedUrl);
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    h.advance(60000);
    h.items.delete(nextUrl);
    h.storage.canvas_history_deleted_urls = [[nextUrl, h.context.Date.now()]];
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1, 'deleting an alias updates its owner');
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0,
        'deleting an alias also removes its stored title');

    h.advance(60000);
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    const second = { url: nextUrl, title };
    h.setTree([saved, second]);
    h.api.bookmarks.onCreated.emit('2', second);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1, 'new exact URL ownership removes fallback attribution');
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
    assert.equal(h.stats.computeFolderAggregatedStats([saved, second]).totalVisits, 2);

    h.setTree([saved]);
    h.api.bookmarks.onRemoved.emit('2');
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    h.setTree([{ ...saved, title: 'Renamed' }]);
    h.api.bookmarks.onChanged.emit('1', { title: 'Renamed' });
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
});

test('old snapshots discover earlier fallback visits once and respect the history purge boundary', async () => {
    const h = fixture();
    h.add(savedUrl);
    await h.refresh();
    const old = h.snapshot();
    delete old.titleAliases;
    delete old.meta.titleMatchingReady;
    const upgraded = fixture([saved], old);
    upgraded.add(savedUrl);
    upgraded.add(nextUrl, title, DAY);
    await upgraded.refresh();
    assert.equal(upgraded.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    const searches = upgraded.queries.length;
    await upgraded.refresh();
    assert.equal(upgraded.queries.length, searches, 'warm reads use the existing freshness window');
    upgraded.advance(60000);
    upgraded.storage.canvas_history_purged_at = upgraded.context.Date.now();
    upgraded.advance(1000);
    upgraded.add(nextUrl, title, 0);
    await upgraded.refresh();
    assert.equal(upgraded.stats.getBookmarkStatsFromIndex(saved).visitCount, 1, 'older visits stay below the purge boundary');
});

test('an incomplete card load preserves prior evidence and a concurrent title edit is reconciled on the next read', async () => {
    const h = fixture();
    h.add(savedUrl);
    h.add(nextUrl);
    await h.refresh();
    h.context.__bookmarkCanvasSearchStateReady = false;
    h.storage['bcs:canvas'] = { nodes: [{ id: 'loading', type: 'file', file: '临时栏目/loading.json' }] };
    h.advance(60000);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    assert.equal(h.snapshot().titleAliases[0][1].length, 1);
    h.context.__bookmarkCanvasSearchStateReady = true;
    const search = h.api.history.search;
    h.api.history.search = (query, cb) => {
        h.api.history.search = search;
        h.setTree([{ ...saved, title: 'New name during reconciliation' }]);
        h.api.bookmarks.onChanged.emit('1', { title: 'New name during reconciliation' });
        search(query, cb);
    };
    await h.refresh();
    assert.equal(h.snapshot().meta.titleMatchingReady, false);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
});

test('copies of one URL with different titles give consistent cold and indexed totals', async () => {
    const secondTitle = '另一个完整标题';
    const h = fixture([{ ...saved, title: ` ${title} ` }, { ...saved, id: '2', title: secondTitle }]);
    h.add(savedUrl);
    h.add(nextUrl);
    h.add('https://linux.do/t/topic/3317939/6', secondTitle);
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 3);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 3);
});

test('a long thread batches visit detail reads and keeps every matched post', async () => {
    const h = fixture();
    for (let post = 5; post < 235; post++) h.add(`https://linux.do/t/topic/3317939/${post}`);
    const getVisits = h.api.history.getVisits;
    let pending = 0, peak = 0;
    h.api.history.getVisits = (query, cb) => {
        peak = Math.max(peak, ++pending);
        queueMicrotask(() => getVisits(query, rows => { pending--; cb(rows); }));
    };
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 230);
    assert.ok(peak <= 100, `batched at most 100 detail reads, observed ${peak}`);
});


test('repeated and concurrent title fallbacks share references without sharing visit results', async () => {
    const h = fixture();
    h.add(nextUrl);
    const results = await Promise.all(Array.from({ length: 8 }, () => h.stats.getSingleUrlHistoryStats(savedUrl, title)));
    assert.ok(results.every(result => result.visitCount === 1));
    assert.equal(h.treeReads, 1);
    h.add(nextUrl);
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 2);
    assert.equal(h.treeReads, 1);
});

test('reference invalidation works before the aggregate ledger is loaded', async () => {
    const h = fixture();
    h.add(nextUrl);
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.equal(h.stats.isCacheReady(), false);
    h.context.CanvasModule.CanvasState.tempSections.push({ items: [{ url: 'https://linux.do/other', title }] });
    h.api.storage.onChanged.emit({ 'bcs:section:other': { newValue: {} } }, 'local');
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 0);
    h.context.CanvasModule.CanvasState.tempSections.length = 0;
    h.api.storage.onChanged.emit({ 'bcs:canvas': { newValue: { nodes: [] } } }, 'local');
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.equal(h.treeReads, 3);
});

test('in-memory edits invalidate references immediately even before BCS writes', async () => {
    const h = fixture([]);
    const item = { ...saved };
    h.context.CanvasModule.CanvasState.tempSections.push({ items: [item] });
    h.add(nextUrl);
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    item.title = 'Edited in memory';
    h.stats.invalidateTitleReferences();
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 0);
    assert.equal(h.treeReads, 2);
});

test('cold references are reused and canvas readiness or replacement rebuilds them', async () => {
    const h = fixture();
    h.add(nextUrl);
    h.context.__bookmarkCanvasSearchStateReady = false;
    h.storage['bcs:canvas'] = { nodes: [] };
    await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    assert.equal(h.treeReads, 1);
    h.context.CanvasModule.CanvasState.tempSections.push({ items: [{ url: 'https://linux.do/other', title }] });
    h.context.__bookmarkCanvasSearchStateReady = true;
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 0);
    h.context.CanvasModule.CanvasState.tempSections = [];
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.equal(h.treeReads, 3);
});

test('incomplete BCS reads and failed bookmark reads are retried', async () => {
    const h = fixture();
    h.add(nextUrl);
    h.context.__bookmarkCanvasSearchStateReady = false;
    h.storage['bcs:canvas'] = { nodes: [{ id: 'loading', type: 'file', file: '临时栏目/loading.json' }] };
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 0);
    h.storage['bcs:section:loading'] = { items: [] };
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.equal(h.treeReads, 2);
    h.stats.releaseMemory();
    const getTree = h.api.bookmarks.getTree;
    h.api.bookmarks.getTree = cb => cb(null);
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 0);
    h.api.bookmarks.getTree = getTree;
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
});

test('a bookmark edit during a shared build retries before returning a title match', async () => {
    const h = fixture();
    h.add(nextUrl);
    const getTree = h.api.bookmarks.getTree;
    let complete;
    const started = new Promise(resolve => {
        h.api.bookmarks.getTree = cb => getTree(tree => { complete = () => cb(tree); resolve(); });
    });
    const query = h.stats.getSingleUrlHistoryStats(savedUrl, title);
    await started;
    h.setTree([{ ...saved, title: 'Renamed during the read' }]);
    h.api.bookmarks.onChanged.emit(saved.id, { title: 'Renamed during the read' });
    h.api.bookmarks.getTree = getTree;
    complete();
    assert.equal((await query).visitCount, 0);
    assert.equal(h.treeReads, 2);
});

test('release does not let an outstanding build repopulate the reference cache', async () => {
    const h = fixture();
    h.add(nextUrl);
    const getTree = h.api.bookmarks.getTree;
    let complete;
    const started = new Promise(resolve => {
        h.api.bookmarks.getTree = cb => getTree(tree => { complete = () => cb(tree); resolve(); });
    });
    const query = h.stats.getSingleUrlHistoryStats(savedUrl, title);
    await started;
    h.stats.releaseMemory();
    h.api.bookmarks.getTree = getTree;
    complete();
    await query;
    await h.stats.getSingleUrlHistoryStats(savedUrl, title);
    assert.equal(h.treeReads, 2);
});

test('correcting a mislabelled repository removes the alias page from the ledger', async () => {
    const repository = { id: 'repo', url: 'https://github.com/zai-org/Open-AutoGLM', title: 'Repository search results · GitHub' };
    const search = 'https://github.com/zai-org/Open-AutoGLM/blob/main/README.md';
    const h = fixture([repository]);
    h.add(search, repository.title);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(repository).visitCount, 1);
    h.setTree([{ ...repository, title: 'zai-org/Open-AutoGLM' }]);
    h.api.bookmarks.onChanged.emit(repository.id, { title: 'zai-org/Open-AutoGLM' });
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(repository).visitCount, 0);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);
});

test('generic placeholder titles and conflicting search queries never create fallback matches', async () => {
    const context = vm.createContext({ URL, Map, Set });
    vm.runInContext(canonicalSource, context);
    const matcher = context.BookmarkCanonicalUrl;
    for (const generic of ['Search', ' search results ', '首页', 'example.com', 'www.example.com']) {
        assert.equal(matcher.titleKey('https://www.example.com/watch', generic), '', `${generic} must not create a key`);
    }
    assert.equal(matcher.titleKey('https://github.com/org/repo', 'Repository search results · GitHub'),
        JSON.stringify(['github.com', 'Repository search results · GitHub']));

    const pageTitle = '唯一页面标题';
    const repoUrl = 'https://github.com/org/repo';
    const repoCanonical = matcher.parseCanonicalUrl(repoUrl).canonicalUrl;
    const index = new Map();
    matcher.addTitleCandidate(index, repoUrl, pageTitle, repoCanonical);
    const targets = new Set([repoCanonical]);
    assert.equal(matcher.matchBookmarkUrl(repoUrl, pageTitle, targets, index), repoCanonical);
    assert.equal(matcher.matchBookmarkUrl('https://github.com/search?q=example', pageTitle, targets, index), '');

    const searchUrl = 'https://site.test/search?q=alpha';
    const searchCanonical = matcher.parseCanonicalUrl(searchUrl).canonicalUrl;
    const searchIndex = new Map();
    matcher.addTitleCandidate(searchIndex, searchUrl, pageTitle, searchCanonical);
    const searchTargets = new Set([searchCanonical]);
    assert.equal(matcher.matchBookmarkUrl('https://site.test/search?q=beta', pageTitle, searchTargets, searchIndex), '');
    assert.equal(matcher.matchBookmarkUrl('https://site.test/search?q=alpha&page=2', pageTitle, searchTargets, searchIndex), searchCanonical);

    const sharedUrl = 'https://x.com/user/status/1';
    const sharedCanonical = matcher.parseCanonicalUrl(sharedUrl).canonicalUrl;
    const sharedIndex = new Map();
    matcher.addTitleCandidate(sharedIndex, sharedUrl, pageTitle, sharedCanonical);
    assert.equal(matcher.matchBookmarkUrl(`${sharedUrl}?s=20`, pageTitle, new Set([sharedCanonical]), sharedIndex), sharedCanonical,
        'share parameters such as s=20 are not search-term conflicts');
});

test('generic site titles and different search terms are rejected by the ledger matcher', async () => {
    const generic = fixture([{ ...saved, title: 'Search' }]);
    generic.add(nextUrl, 'Search');
    await generic.refresh();
    assert.equal(generic.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);

    const repository = { id: 'repo', url: 'https://github.com/org/repo', title: '仓库页面' };
    const h = fixture([repository]);
    h.add('https://github.com/search?q=example', repository.title);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(repository).visitCount, 0);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);
});

test('bookmarking an alias URL rebuilds the old owner and cold reloads stay corrected', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);

    const second = { id: '2', url: nextUrl, title };
    h.setTree([saved, second]);
    h.api.bookmarks.onCreated.emit('2', second);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0, 'the old owner is recalculated after losing its alias');
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
    assert.equal(h.stats.computeFolderAggregatedStats([saved, second]).totalVisits, 1);

    await h.runTimers(500);
    await h.settleAsync();
    const restored = fixture([saved, second], h.snapshot());
    for (const [url, item] of h.items) restored.items.set(url, structuredClone(item));
    await restored.refresh();
    assert.equal(restored.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(restored.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
});

test('a new same-title bookmark clears ambiguous aliases from the previous owner', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);

    const third = { id: '3', url: 'https://linux.do/another-topic', title };
    h.setTree([saved, third]);
    h.api.bookmarks.onCreated.emit('3', third);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(h.stats.getBookmarkStatsFromIndex(third).visitCount, 0);
    await h.runTimers(500);
    await h.settleAsync();
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);
});

test('deleting a title-alias URL within the freshness window clears its stored title', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 1);

    h.advance(1000);
    h.items.delete(nextUrl);
    h.storage.canvas_history_deleted_urls = [[nextUrl, h.context.Date.now()]];
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);
});

test('an overflow rebuild removes aliases whose history visits are gone', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);

    h.advance(1000);
    h.items.delete(nextUrl);
    h.storage.canvas_history_overflow_at = h.context.Date.now();
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);
});

test('cold folder queries target bookmark titles instead of scanning all history', async () => {
    const h = fixture();
    const baseTime = h.context.Date.now();
    for (let i = 0; i < 5000; i++) {
        h.items.set(`https://unrelated.test/page/${i}`, {
            title: `Unrelated page ${i}`,
            visits: [{ visitId: `unrelated-${i}`, visitTime: baseTime - 3600000, transition: 'link' }]
        });
    }
    h.add(nextUrl);
    h.queries.length = 0;
    const result = await h.stats.getFolderHistoryStats([saved]);
    assert.equal(result.totalVisits, 1);
    assert.ok(h.queries.length > 0);
    assert.ok(h.queries.every(query => query.text === title), 'no empty-text full history scan');

    h.queries.length = 0;
    assert.equal((await h.stats.getSingleUrlHistoryStats(savedUrl, title)).visitCount, 1);
    assert.ok(h.queries.every(query => query.text === title), 'single bookmark cold queries also stay targeted');
});

test('a bookmark renamed while the canvas was closed rescans earlier history after reopening', async () => {
    const oldTitle = '旧标题';
    const newTitle = '新标题';
    const h = fixture([{ ...saved, title: oldTitle }]);
    h.add(savedUrl, oldTitle);
    h.add(nextUrl, newTitle, 6 * DAY);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    const snapshot = h.snapshot();
    assert.equal(typeof snapshot.meta.titleSignature, 'string');
    assert.ok(snapshot.meta.titleSignature.length > 0);

    const restored = fixture([{ ...saved, title: newTitle }], snapshot);
    for (const [url, item] of h.items) restored.items.set(url, structuredClone(item));
    restored.advance(60000);
    await restored.refresh();
    assert.equal(restored.stats.getBookmarkStatsFromIndex(saved).visitCount, 2,
        'the old six-day-old title page is matched after the title signature changes');
});

test('targeted history queries sanitize operator characters and run concurrently', async () => {
    const firstTitle = 'Alpha - docs';
    const secondTitle = 'Beta - docs';
    const thirdTitle = 'He said "hi"';
    const fourthTitle = 'git diff --stat 用法';
    const h = fixture([
        { ...saved, title: firstTitle },
        { ...saved, id: '2', title: secondTitle },
        { ...saved, id: '3', title: thirdTitle },
        { ...saved, id: '4', title: fourthTitle }
    ]);
    h.add(nextUrl, firstTitle);
    h.add('https://linux.do/t/topic/3317939/6', secondTitle);
    h.add('https://linux.do/t/topic/3317939/7', thirdTitle);
    h.add('https://linux.do/t/topic/3317939/8', fourthTitle);
    const queries = [];
    let active = 0, peak = 0;
    h.api.history.search = (query, cb) => {
        queries.push(query);
        active++;
        peak = Math.max(peak, active);
        const text = String(query.text || '').trim();
        const tokens = text.split(/\s+/).filter(Boolean);
        const hasOperator = text.includes('"') || tokens.some(token => token.startsWith('-'));
        const rows = hasOperator ? [] : [...h.items]
            .filter(([url, row]) => row.visits.some(visit => visit.visitTime >= query.startTime) &&
                tokens.every(token => url.includes(token) || row.title.includes(token)))
            .map(([url, row]) => ({ url, title: row.title }));
        const limited = query.maxResults > 0 ? rows.slice(0, query.maxResults) : rows;
        queueMicrotask(() => { active--; cb(limited); });
    };
    const result = await h.stats.getSingleUrlHistoryStats(savedUrl, firstTitle);
    assert.equal(result.visitCount, 4);
    assert.equal(queries.length, 4);
    assert.deepEqual(queries.map(query => query.text).sort(), ['Alpha docs', 'Beta docs', 'He said hi', 'git diff stat 用法']);
    assert.ok(queries.every(query => !query.text.includes('"') && !/(^|\s)-/.test(query.text)));
    assert.ok(peak > 1, `title searches run concurrently, observed peak ${peak}`);
});

test('rebuilding an old owner keeps its own visit and title in the projection', async () => {
    const h = fixture();
    h.add(savedUrl);
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);

    const second = { id: '2', url: nextUrl, title };
    h.setTree([saved, second]);
    h.api.bookmarks.onCreated.emit('2', second);
    await h.runTimers(220);
    const rebuilt = h.stats.getBookmarkStatsFromIndex(saved);
    assert.equal(rebuilt.visitCount, 1);
    assert.equal(rebuilt.title, title, 'the old owner title is preserved after alias removal');
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
});

test('a peer snapshot merge after a seed rebuild keeps the rebuilt ownership', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);

    const second = { id: '2', url: nextUrl, title };
    h.setTree([saved, second]);
    h.api.bookmarks.onCreated.emit('2', second);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);

    const peer = h.snapshot();
    peer.meta.savedAt = (Number(peer.meta.savedAt) || 0) + 10;
    h.setSnapshot(peer);
    await h.runTimers(500);
    await h.settleAsync();

    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0,
        'the stale peer bucket must not revive the old owner count');
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);

    const restored = fixture([saved, second], h.snapshot());
    for (const [url, item] of h.items) restored.items.set(url, structuredClone(item));
    await restored.refresh();
    assert.equal(restored.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(restored.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
});

test('a delete signal keeps an alias whose history visits still exist', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 1);

    h.advance(1000);
    h.storage.canvas_history_deleted_urls = [[nextUrl, h.context.Date.now()]];
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 1,
        'the alias is pruned only after its remaining visits are actually checked');
});

test('a newer peer deletion snapshot is reconciled instead of merging stale local aliases', async () => {
    const h = fixture();
    h.add(savedUrl, title, 2000);
    h.add(nextUrl, title, 1000);
    await h.refresh();
    const savedCanonical = h.stats.normalizeHistoryUrl(savedUrl);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 2);
    const oldSnapshot = h.snapshot();
    assert.equal(oldSnapshot.titleAliases.flatMap(([, aliases]) => aliases).length, 1);

    const newBookmark = { id: '4', url: 'https://linux.do/new-page', title: '新页面' };
    h.add(newBookmark.url, newBookmark.title, 500);
    h.setTree([saved, newBookmark]);
    h.api.bookmarks.onCreated.emit('4', newBookmark);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(newBookmark).visitCount, 1);

    const peer = structuredClone(oldSnapshot);
    peer.titleAliases = [];
    for (const bucket of peer.dayBuckets) {
        for (const row of bucket[1]) {
            if (row[0] !== savedCanonical) continue;
            row[1] = 1;
            row[2] = h.context.Date.now() - 2000;
        }
    }
    peer.meta.savedAt = Number(oldSnapshot.meta.savedAt) + 10;
    h.items.delete(nextUrl);
    h.setSnapshot(peer);

    await h.runTimers(500);
    await h.settleAsync();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1,
        'stale local alias counts and titles are not merged back');
    assert.equal(h.stats.getBookmarkStatsFromIndex(newBookmark).visitCount, 1);
    assert.equal(h.snapshot().titleAliases.flatMap(([, aliases]) => aliases).length, 0);

    const restored = fixture([saved, newBookmark], h.snapshot());
    for (const [url, item] of h.items) restored.items.set(url, structuredClone(item));
    await restored.refresh();
    assert.equal(restored.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);
    assert.equal(restored.stats.getBookmarkStatsFromIndex(newBookmark).visitCount, 1);
});

test('seeding invalidates cached visit-window projections', async () => {
    const h = fixture();
    h.add(nextUrl);
    await h.refresh();
    const nowMs = h.context.Date.now();
    const day = Math.floor(nowMs / DAY);
    const bounds = { start: day * DAY, end: (day + 1) * DAY };
    const savedCanonical = h.stats.normalizeHistoryUrl(savedUrl);
    const before = await h.stats.ensureVisitWindow(bounds);
    assert.equal(before.urlMap.get(savedCanonical).visitCount, 1);

    const second = { id: '2', url: nextUrl, title };
    h.setTree([saved, second]);
    h.api.bookmarks.onCreated.emit('2', second);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
    assert.equal(h.stats.getBookmarkStatsFromIndex(second).visitCount, 1);
    assert.equal(h.stats.getCachedVisitWindow(bounds), null);

    const after = await h.stats.ensureVisitWindow(bounds);
    assert.equal(after.urlMap.get(savedCanonical)?.visitCount || 0, 0);
    assert.equal(after.urlMap.get(h.stats.normalizeHistoryUrl(nextUrl))?.visitCount, 1);
});

test('seed handoff keeps tracking-parameter alias visits on the new bookmark', async () => {
    const trackedUrl = `${nextUrl}?utm_source=share`;
    const h = fixture([saved]);
    h.add(trackedUrl, title);
    await h.refresh();
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 1);

    const newBookmark = { id: '2', url: nextUrl, title };
    h.setTree([saved, newBookmark]);
    h.api.bookmarks.onCreated.emit('2', newBookmark);
    await h.runTimers(220);
    assert.equal(h.stats.getBookmarkStatsFromIndex(newBookmark).visitCount, 1);
    assert.equal(h.stats.getBookmarkStatsFromIndex(saved).visitCount, 0);
});
