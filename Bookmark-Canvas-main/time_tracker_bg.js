import './history_html/tracking/canonical_url.js';
import { createRuntime, settle, transition, desiredStates, WEIGHTS, localDay } from './history_html/tracking/time_tracking_core.js';
import { readInitState, readRecords, commitRuntime, writeRefCache, markRefCacheDirty, REF_CACHE_VERSION } from './history_html/tracking/time_tracking_store.js';

const api = globalThis.chrome || globalThis.browser;
const canonical = url => globalThis.BookmarkCanonicalUrl.parseCanonicalUrl(url)?.canonicalUrl || '';
const { addTitleCandidate, addTitleKey, matchBookmarkUrl } = globalThis.BookmarkCanonicalUrl;
const SESSION = 'bcs_active_tracking_sessions';
const REF_VALIDATED = 'bcs_tracking_refs_validated';
const SETTINGS = 'bcs_time_tracking_settings';
const ALARM = 'bcs-time-tracking-flush', REBUILD = 'bcs-time-tracking-rebuild';
const COMMIT_LOG_LIMIT = 64, DELTA_URL_LIMIT = 200, HOLD_LEASE_MS = 3 * 60000;
const defaults = { enabled: true, metricMode: 'composite' };
const normalizeSettings = value => ({ enabled: value?.enabled !== false, metricMode: 'composite' });
let runtime, metadata, ready;
let initializationComplete = false;
let settings = defaults, allUrls = new Set(), allowed = new Set();
let permanentAll = new Set();
let permanentTitles = new Map(), sectionTitles = new Map(), titleIndex = new Map();
let tree = [], sectionUrls = new Map(), sectionKeys = [], requiredSectionKeys = new Set(), referencesReady = false, importing = false;
let revision = 0, referenceEvents = 0, rebuildTimer, referencePauseQueued = false, journalPresent = false, alarmActive = false;
let forceLiveReferencesOnInit = false;
let commitLog = [];
const queue = [];
let queueRunning = false;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('bcs_visit_stats_v5') : null;
const overviewEpoch = `${Date.now()}-${Math.random()}`;
const notice = (extra = {}) => channel?.postMessage({
    type: 'time-tracking-updated',
    revision: metadata?.revision || 0,
    generation: metadata?.generation || 0,
    cleared: !!extra.cleared
});
const hasHolds = () => importing || !!Object.keys(runtime?.holds || {}).length;
async function pruneClosedHolds(now = Date.now()) {
    const entries = Object.entries(runtime?.holds || {});
    if (!entries.length) return false;
    let documents = null;
    if (api.runtime.getContexts) {
        try {
            const contexts = await api.runtime.getContexts({});
            documents = new Set(contexts.map(context => context.documentId).filter(Boolean));
        } catch (_) { documents = null; }
    }
    let pruned = false;
    for (const [owner, hold] of entries) {
        if (documents && hold?.documentId) {
            if (!documents.has(hold.documentId)) { delete runtime.holds[owner]; pruned = true; }
            continue;
        }
        const lastSeen = Number(hold?.lastRenewedAt || hold?.startedAt) || 0;
        if (lastSeen > 0 && now - lastSeen > HOLD_LEASE_MS) {
            delete runtime.holds[owner];
            pruned = true;
        }
    }
    return pruned;
}
function currentStates() {
    return runtime.referencesSuspended ? new Map(Object.keys(runtime.sessions).map(url => [url, 'FROZEN'])) : desiredStates(runtime, allowed);
}
function suspendReferences() {
    runtime.referencesSuspended = true;
    for (const session of Object.values(runtime.sessions)) {
        session.beforeReferences ??= session.state;
        session.beforeReferencesSince ??= session.stateSince;
    }
}
function resumeReferences(now) {
    if (hasHolds()) return;
    runtime.referencesSuspended = false;
    for (const session of Object.values(runtime.sessions)) {
        if (session.beforeReferences) { session.state = session.beforeReferences; delete session.beforeReferences; session.stateSince = session.beforeReferencesSince ?? now; delete session.beforeReferencesSince; }
    }
}
function boundSleepGap(now) {
    for (const [url, session] of Object.entries(runtime.sessions)) {
        if (now - session.anchor > 6 * 60000 && (session.state === 'ACTIVE' || session.state === 'VISIBLE')) {
            const stop = session.anchor + Math.min(60000, now - session.anchor);
            // Account only the known prefix, not the sleep gap or the final minute after wake.
            const isolated = { sessions: { _: session }, pending: {} };
            settle(isolated, stop);
            if (isolated.pending._) {
                const pending = runtime.pending[url] ||= {};
                for (const [day, tuple] of Object.entries(isolated.pending._)) {
                    const target = pending[day] ||= [0, 0, 0, 0];
                    for (let i = 0; i < 3; i++) target[i] += tuple[i]; target[3] = Math.max(target[3], tuple[3]);
                }
            }
            session.anchor = now;
        }
    }
}
const parse = raw => typeof raw === 'string' ? JSON.parse(raw) : raw;
function collectTemp(raw, titles) {
    const urls = new Set();
    function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'bookmark' && node.url) {
            const url = canonical(node.url);
            urls.add(url);
            addTitleCandidate(titles, node.url, node.title, url);
        }
        for (const child of node.items || node.children || []) walk(child);
    }
    walk(parse(raw));
    return urls;
}
function compileReferences(rebuildPermanent = true) {
    const all = new Set(rebuildPermanent ? [] : permanentAll);
    if (rebuildPermanent) permanentTitles = new Map();
    function walk(node) {
        if (node.url) {
            const url = canonical(node.url);
            if (url) {
                all.add(url);
                addTitleCandidate(permanentTitles, node.url, node.title, url);
            }
        }
        for (const child of node.children || []) walk(child);
    }
    if (rebuildPermanent) { tree.forEach(walk); permanentAll = new Set(all); }
    for (const entries of sectionUrls.values()) for (const url of entries) if (url) all.add(url);
    titleIndex = new Map(permanentTitles);
    for (const titles of sectionTitles.values()) {
        for (const [key, url] of titles) addTitleKey(titleIndex, key, url);
    }
    allUrls = all;
    allowed = settings.enabled ? all : new Set();
    revision++;
}
function canvasReferences(raw) {
    return new Map((parse(raw)?.nodes || []).filter(node => node?.id).map(node => [
        `bcs:section:${node.id}`, node.type === 'file' && /临时栏目.*\.json$/i.test(node.file || '')
    ]));
}
function sameCanvasReferences(a, b) {
    return a.size === b.size && [...a].every(([key, required]) => b.get(key) === required);
}
function referencesComplete() { return [...requiredSectionKeys].every(key => sectionUrls.has(key)); }
function hydrateRefCache(refCache, rawSettings) {
    if (!refCache || refCache.cacheVersion !== REF_CACHE_VERSION || refCache.dirty !== false) return false;
    if (!Array.isArray(refCache.permanentUrls) || !Array.isArray(refCache.sectionKeys) ||
        !Array.isArray(refCache.requiredSectionKeys) || !refCache.sectionUrls || typeof refCache.sectionUrls !== 'object' ||
        !Array.isArray(refCache.permanentTitles) || !refCache.sectionTitles) return false;
    const validTitles = rows => Array.isArray(rows) && rows.every(row =>
        Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string');
    if (!validTitles(refCache.permanentTitles) || !Object.values(refCache.sectionTitles).every(validTitles)) return false;
    for (const key of refCache.requiredSectionKeys) {
        if (!Array.isArray(refCache.sectionUrls[key]) || !Array.isArray(refCache.sectionTitles[key])) return false;
    }
    settings = normalizeSettings(rawSettings);
    permanentAll = new Set(refCache.permanentUrls);
    permanentTitles = new Map(refCache.permanentTitles);
    sectionTitles = new Map(Object.entries(refCache.sectionTitles).map(([key, entries]) => [key, new Map(entries)]));
    sectionKeys = [...refCache.sectionKeys];
    requiredSectionKeys = new Set(refCache.requiredSectionKeys);
    sectionUrls = new Map();
    for (const [key, list] of Object.entries(refCache.sectionUrls)) {
        if (Array.isArray(list)) sectionUrls.set(key, new Set(list));
    }
    compileReferences(false);
    referencesReady = !hasHolds() && !runtime?.referencesSuspended && referencesComplete();
    return referencesReady;
}
async function persistRefCacheIfCurrent(expectedEvents) {
    if (expectedEvents !== referenceEvents || !referencesReady || hasHolds() || runtime?.referencesSuspended) return;
    const payload = {
        cacheVersion: REF_CACHE_VERSION,
        dirty: false,
        permanentUrls: [...permanentAll],
        permanentTitles: [...permanentTitles],
        sectionTitles: Object.fromEntries([...sectionTitles].map(([key, titles]) => [key, [...titles]])),
        sectionKeys: [...sectionKeys],
        requiredSectionKeys: [...requiredSectionKeys],
        sectionUrls: Object.fromEntries([...sectionUrls.entries()].map(([key, set]) => [key, [...set]])),
        savedAt: Date.now()
    };
    try {
        await writeRefCache(payload);
        if (expectedEvents !== referenceEvents) { await markRefCacheDirty(); return; }
        await api.storage.session.set({ [REF_VALIDATED]: true });
    } catch (_) {}
}
async function updateTempReferences(next, changes) {
    const snapEvents = referenceEvents;
    const previousKeys = new Set(sectionKeys);
    const added = [...next.keys()].filter(key => (!previousKeys.has(key) || (next.get(key) && !sectionUrls.has(key))) && !Object.hasOwn(changes, key));
    const loaded = added.length ? await api.storage.local.get(added) : {};
    sectionKeys = [...next.keys()];
    requiredSectionKeys = new Set([...next].filter(([, required]) => required).map(([key]) => key));
    for (const key of sectionUrls.keys()) if (!next.has(key)) {
        sectionUrls.delete(key);
        sectionTitles.delete(key);
    }
    for (const key of sectionKeys) {
        if (!Object.hasOwn(changes, key) && !Object.hasOwn(loaded, key)) continue;
        const value = Object.hasOwn(changes, key) ? changes[key].newValue : loaded[key];
        if (value) {
            const titles = new Map();
            sectionUrls.set(key, collectTemp(value, titles));
            sectionTitles.set(key, titles);
        } else {
            sectionUrls.delete(key);
            sectionTitles.delete(key);
        }
    }
    compileReferences(false);
    referencesReady = !hasHolds() && !runtime.referencesSuspended && referencesComplete();
    // Recheck open tabs against newly added references without reading the bookmark tree.
    for (const tab of await api.tabs.query({})) runtime.tabs[tab.id] = updateTab(tab, Date.now());
    await persistRefCacheIfCurrent(snapEvents);
}
async function loadReferences() {
    referencesReady = false;
    const [bookmarks, data] = await Promise.all([api.bookmarks.getTree(), api.storage.local.get([SETTINGS, 'bcs:canvas'])]);
    settings = normalizeSettings(data[SETTINGS]);
    tree = bookmarks;
    const canvas = parse(data['bcs:canvas']);
    const refs = canvasReferences(canvas);
    sectionKeys = [...refs.keys()];
    requiredSectionKeys = new Set([...refs].filter(([, required]) => required).map(([key]) => key));
    const sections = await api.storage.local.get(sectionKeys);
    sectionUrls = new Map();
    sectionTitles = new Map();
    // Canvas also contains markdown nodes, which intentionally have no section shard.
    for (const key of sectionKeys) if (sections[key]) {
        const titles = new Map();
        sectionUrls.set(key, collectTemp(sections[key], titles));
        sectionTitles.set(key, titles);
    }
    compileReferences();
    referencesReady = !hasHolds() && referencesComplete();
}
function updateTab(tab, now, old = runtime.tabs[tab.id]) {
    const url = canonical(tab.url || tab.pendingUrl || '');
    let key = settings.enabled
        ? matchBookmarkUrl(tab.url || tab.pendingUrl || '', tab.title, allowed, titleIndex, { canonicalUrl: url })
        : '';
    const matchedByTitle = !!key && key !== url;
    let attributedAt = now;
    if (!key && !old?.matchedByTitle && old?.canonicalUrl && allowed.has(old.canonicalUrl)) {
        if ((url && url === old.observedUrl) || now - old.attributedAt <= 15000) {
            key = old.canonicalUrl;
            attributedAt = old.attributedAt;
        }
    } else if (old?.canonicalUrl === key) attributedAt = old.attributedAt;
    return { id: tab.id, windowId: tab.windowId, active: !!tab.active, canonicalUrl: key, observedUrl: url, attributedAt, matchedByTitle };
}
async function initialize() {
    if (ready) return ready;
    ready = (async () => {
        const now = Date.now();
        const [data, initData, tabs, window, idle, settingsData] = await Promise.all([
            api.storage.session.get([SESSION, REF_VALIDATED]), readInitState(), api.tabs.query({}), api.windows.getLastFocused(), api.idle.queryState(60), api.storage.local.get(SETTINGS)
        ]);
        const meta = initData?.state;
        metadata = meta;
        const journal = data[SESSION];
        journalPresent = !!journal;
        alarmActive = !!(await api.alarms.get(ALARM));
        // No session journal means a browser restart: never accrue the offline gap.
        runtime = journal || createRuntime(now);
        if (journal && meta?.runtime?.epoch === journal.epoch && meta.runtime.seq >= journal.seq) runtime = meta.runtime;
        // If sleep delayed events, do not project an old ACTIVE state over the gap.
        importing ||= !!runtime.importing;
        const prunedHolds = await pruneClosedHolds(now);
        const initSnapEvents = referenceEvents;
        const skipRefCache = forceLiveReferencesOnInit;
        forceLiveReferencesOnInit = false;
        const hydrated = data[REF_VALIDATED] === true && !skipRefCache && !prunedHolds && !hasHolds() && !runtime.referencesSuspended && hydrateRefCache(initData?.refCache, settingsData[SETTINGS]);
        if (!hydrated) {
            await loadReferences();
        }
        referencesReady &&= !hasHolds();
        boundSleepGap(now);
        settle(runtime, now);
        const previous = runtime.tabs;
        runtime.tabs = {};
        for (const tab of tabs) runtime.tabs[tab.id] = updateTab(tab, now, previous[tab.id]);
        runtime.focus = window?.focused ? window.id : -1;
        runtime.idle = idle;
        if (referencesReady) {
            resumeReferences(now);
            if (!hydrated) await persistRefCacheIfCurrent(initSnapEvents);
            if (!hasHolds()) await api.alarms.clear(REBUILD).catch(() => {});
        }
        transition(runtime, currentStates(), now);
        api.idle.setDetectionInterval(60);
        initializationComplete = true;
    })();
    try { await ready; } catch (error) { ready = null; initializationComplete = false; throw error; }
}
function buildPersistedRuntime(source, now = Date.now()) {
    const tabs = {};
    for (const [id, tab] of Object.entries(source.tabs || {})) {
        if (tab?.canonicalUrl) {
            tabs[id] = tab;
        }
    }
    return { ...source, tabs };
}
function prepareRuntimeForPersist() {
    runtime.seq++;
    runtime.importing = importing;
}
async function syncAlarm() {
    const needsAlarm = runtime.idle === 'active' && Object.values(runtime.sessions).some(s => WEIGHTS[s.state] >= .5);
    if (needsAlarm && !alarmActive) { await api.alarms.create(ALARM, { periodInMinutes: 3 }); alarmActive = true; }
    else if (!needsAlarm && alarmActive) { await api.alarms.clear(ALARM); alarmActive = false; }
}
async function writeSessionJournal(persistedRuntime = buildPersistedRuntime(runtime)) {
    // Non-bookmark browsing does not create a session journal or a periodic alarm.
    if (Object.keys(persistedRuntime.sessions).length || Object.keys(persistedRuntime.pending).length || hasHolds()) {
        await api.storage.session.set({ [SESSION]: persistedRuntime }); journalPresent = true;
    } else if (journalPresent) { await api.storage.session.remove(SESSION); journalPresent = false; }
}
async function checkpoint(operation = null, now = Date.now()) {
    const touchedUrls = Object.keys(runtime.pending);
    if (!touchedUrls.length && !operation) return false;
    const prevRevision = metadata?.revision || 0;
    const liveTabs = runtime.tabs;
    const persistedInput = buildPersistedRuntime(runtime, now);
    const result = await commitRuntime(persistedInput, now, operation);
    metadata = result;
    runtime = { ...result.runtime, tabs: liveTabs };
    if (operation) {
        commitLog = [];
    } else if ((result.revision || 0) > prevRevision) {
        commitLog.push({ revision: result.revision, touchedUrls });
        if (commitLog.length > COMMIT_LOG_LIMIT) commitLog.splice(0, commitLog.length - COMMIT_LOG_LIMIT);
    }
    await writeSessionJournal(result.runtime);
    notice({ cleared: !!operation });
    return true;
}
async function journal(flush = false, now = Date.now()) {
    prepareRuntimeForPersist();
    await syncAlarm();
    if (flush && Object.keys(runtime.pending).length) {
        try { await checkpoint(null, now); }
        catch (error) {
            // Preserve pending accounting if IDB fails. If IDB already committed,
            // runtime contains that committed position and is safe to journal too.
            await writeSessionJournal(buildPersistedRuntime(runtime, now)).catch(() => {});
            throw error;
        }
        return;
    }
    await writeSessionJournal(buildPersistedRuntime(runtime, now));
}
function resolveDeltaUrls(clientRev, currentRev) {
    if (clientRev < 0 || clientRev >= currentRev || !commitLog.length) return null;
    if (commitLog[0].revision > clientRev + 1 || commitLog[commitLog.length - 1].revision !== currentRev) return null;
    const urls = new Set();
    let expected = clientRev + 1;
    for (let i = 0; i < commitLog.length; i++) {
        const entry = commitLog[i];
        if (entry.revision < expected) continue;
        if (entry.revision !== expected) return null;
        for (let j = 0; j < entry.touchedUrls.length; j++) urls.add(entry.touchedUrls[j]);
        if (urls.size > DELTA_URL_LIMIT) return null;
        expected++;
    }
    return expected === currentRev + 1 ? [...urls] : null;
}
function pumpQueue() {
    if (queueRunning) return;
    queueRunning = true;
    (async () => {
        while (queue.length) {
            const item = queue.shift();
            try {
                await initialize();
                item.resolve(await item.task());
            } catch (error) {
                console.warn('[Time tracking]', error);
                ready = null;
                initializationComplete = false;
                if (item.propagate) item.reject(error); else item.resolve(undefined);
            }
        }
        queueRunning = false;
        if (queue.length) pumpQueue();
    })();
}
function enqueue(task, priority = false, propagate = false, barrier = false) {
    return new Promise((resolve, reject) => {
        const item = { task, resolve, reject, propagate, barrier };
        // Preserve the ordering of a short event burst. Only a clearly backed-up
        // queue allows a read to move ahead of stale tab notifications, but never
        // ahead of a pending write command.
        if (priority && queue.length >= 3) {
            let lastBarrierIndex = -1;
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].barrier) { lastBarrierIndex = i; break; }
            }
            if (lastBarrierIndex === -1) queue.unshift(item);
            else queue.splice(lastBarrierIndex + 1, 0, item);
        } else {
            queue.push(item);
        }
        pumpQueue();
    });
}
function sameStateMap(a, b) {
    if (a.size !== b.size) return false;
    for (const [key, value] of a) if (b.get(key) !== value) return false;
    return true;
}
function event(task, flush = false) {
    const at = Date.now();
    return enqueue(async () => {
        boundSleepGap(at);
        settle(runtime, at);
        await task(at);
        const after = Math.max(at, Date.now());
        transition(runtime, currentStates(), after);
        await journal(flush, after);
    });
}
async function rebuild() {
    const snapEvents = referenceEvents;
    await loadReferences();
    const tabs = await api.tabs.query({});
    const now = Date.now();
    for (const tab of tabs) runtime.tabs[tab.id] = updateTab(tab, now);
    resumeReferences(now);
    await persistRefCacheIfCurrent(snapEvents);
    if (referencesReady) await api.alarms.clear(REBUILD).catch(() => {});
}
function structureChanged() {
    referencesReady = false; referenceEvents++;
    markRefCacheDirty().catch(() => {});
    // Stop immediately; debounce the expensive full-tree scan only.
    if (!runtime?.referencesSuspended && !referencePauseQueued) {
        referencePauseQueued = true;
        const pause = event(suspendReferences, true);
        const completed = () => { referencePauseQueued = false; };
        pause.then(completed, completed);
    }
    clearTimeout(rebuildTimer);
    if (!hasHolds()) {
        rebuildTimer = setTimeout(() => event(rebuild), 1500);
        api.alarms.create(REBUILD, { when: Date.now() + 2000 });
    }
}
api.tabs.onActivated.addListener(info => enqueue(async () => {
    const at = Date.now();
    const known = runtime.tabs[info.tabId];
    const fetched = known ? null : await api.tabs.get(info.tabId).catch(() => null);
    const nextTab = known ? { ...known, windowId: info.windowId, active: true } : (fetched ? updateTab(fetched, at) : null);
    const hadActiveTrackedInWindow = Object.values(runtime.tabs).some(t => t.windowId === info.windowId && t.active && t.canonicalUrl);
    if (!hadActiveTrackedInWindow && !nextTab?.canonicalUrl) {
        if (known) known.windowId = info.windowId;
        for (const tab of Object.values(runtime.tabs)) if (tab.windowId === info.windowId) tab.active = tab.id === info.tabId;
        if (fetched) runtime.tabs[fetched.id] = nextTab;
        return;
    }
    boundSleepGap(at);
    settle(runtime, at);
    if (known) known.windowId = info.windowId;
    for (const tab of Object.values(runtime.tabs)) if (tab.windowId === info.windowId) tab.active = tab.id === info.tabId;
    if (fetched) runtime.tabs[fetched.id] = nextTab;
    transition(runtime, currentStates(), at);
    await journal();
}));
// Keep the session/redirect attribution while the tab is between windows.
api.tabs.onDetached?.addListener(id => enqueue(async () => {
    const old = runtime.tabs[id];
    if (!old?.canonicalUrl) {
        if (old) { old.windowId = -1; old.active = false; }
        return;
    }
    const at = Date.now();
    boundSleepGap(at);
    settle(runtime, at);
    old.windowId = -1; old.active = false;
    transition(runtime, currentStates(), at);
    await journal();
}));
api.tabs.onAttached?.addListener((id, info) => enqueue(async () => {
    const at = Date.now();
    const tab = await api.tabs.get(id).catch(() => null);
    if (!tab) return;
    const old = runtime.tabs[id];
    const next = updateTab({ ...tab, windowId: info.newWindowId }, at, old);
    const hadActiveTrackedInWindow = tab.active && Object.values(runtime.tabs).some(t => t.windowId === info.newWindowId && t.active && t.canonicalUrl);
    if (!old?.canonicalUrl && !next.canonicalUrl && !hadActiveTrackedInWindow) {
        runtime.tabs[id] = next;
        if (tab.active) for (const other of Object.values(runtime.tabs)) {
            if (other.windowId === info.newWindowId) other.active = other.id === id;
        }
        return;
    }
    boundSleepGap(at);
    settle(runtime, at);
    runtime.tabs[id] = next;
    if (tab.active) for (const other of Object.values(runtime.tabs)) {
        if (other.windowId === info.newWindowId) other.active = other.id === id;
    }
    transition(runtime, currentStates(), at);
    await journal();
}));
api.tabs.onCreated.addListener(tab => enqueue(async () => {
    const at = Date.now();
    const next = updateTab(tab, at);
    if (!next.canonicalUrl) {
        runtime.tabs[tab.id] = next;
        return;
    }
    boundSleepGap(at);
    settle(runtime, at);
    runtime.tabs[tab.id] = next;
    transition(runtime, currentStates(), at);
    await journal();
}));
api.tabs.onUpdated.addListener((id, change, tab) => {
    if (!change.url && change.title === undefined) return;
    const known = runtime?.tabs[id];
    if (!change.url && known?.canonicalUrl && known.canonicalUrl === known.observedUrl) return;
    enqueue(async () => {
        const at = Date.now();
        const old = runtime.tabs[id];
        const next = updateTab(tab, at, old);
        if (!old?.canonicalUrl && !next.canonicalUrl) {
            runtime.tabs[id] = next;
            return;
        }
        boundSleepGap(at);
        settle(runtime, at);
        runtime.tabs[id] = next;
        transition(runtime, currentStates(), at);
        await journal(true, at);
    });
});
api.tabs.onRemoved.addListener(id => enqueue(async () => {
    const old = runtime.tabs[id];
    if (!old?.canonicalUrl) {
        delete runtime.tabs[id];
        return;
    }
    const at = Date.now();
    boundSleepGap(at);
    settle(runtime, at);
    delete runtime.tabs[id];
    transition(runtime, currentStates(), at);
    await journal(true, at);
}, false, true));
api.tabs.onReplaced?.addListener((addedId, removedId) => enqueue(async () => {
    const at = Date.now();
    const old = runtime.tabs[removedId];
    const live = await api.tabs.get(addedId).catch(() => null);
    const next = live ? updateTab(live, at, old) : null;
    if (!old?.canonicalUrl && !next?.canonicalUrl) {
        delete runtime.tabs[removedId];
        if (next) runtime.tabs[addedId] = next;
        return;
    }
    boundSleepGap(at);
    settle(runtime, at);
    delete runtime.tabs[removedId];
    if (next) runtime.tabs[addedId] = next;
    transition(runtime, currentStates(), at);
    await journal(true, at);
}));
api.windows.onFocusChanged.addListener(id => enqueue(async () => {
    const beforeStates = currentStates();
    const prevFocus = runtime.focus;
    runtime.focus = id;
    const afterStates = currentStates();
    if (sameStateMap(beforeStates, afterStates)) return;
    runtime.focus = prevFocus;
    const at = Date.now();
    boundSleepGap(at);
    settle(runtime, at);
    runtime.focus = id;
    transition(runtime, currentStates(), at);
    await journal(false, at);
}));
api.windows.onRemoved.addListener(id => enqueue(async () => {
    const removedTracked = Object.values(runtime.tabs).some(tab => tab.windowId === id && tab.canonicalUrl);
    if (!removedTracked) {
        for (const [key, tab] of Object.entries(runtime.tabs)) if (tab.windowId === id) delete runtime.tabs[key];
        if (runtime.focus === id) runtime.focus = -1;
        return;
    }
    const at = Date.now();
    boundSleepGap(at);
    settle(runtime, at);
    for (const [key, tab] of Object.entries(runtime.tabs)) if (tab.windowId === id) delete runtime.tabs[key];
    if (runtime.focus === id) runtime.focus = -1;
    transition(runtime, currentStates(), at);
    await journal(true, at);
}));
api.idle.onStateChanged.addListener(state => event(() => { runtime.idle = state; }, true));
api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) enqueue(async () => {
        const now = Date.now(), state = await api.idle.queryState(60);
        boundSleepGap(now); settle(runtime, now); runtime.idle = state;
        transition(runtime, currentStates(), now); await journal(true, now);
    });
    if (alarm.name === REBUILD) enqueue(async () => {
        const pruned = await pruneClosedHolds(Date.now());
        if (!hasHolds() && (pruned || runtime.referencesSuspended || !referencesReady)) {
            const at = Date.now();
            boundSleepGap(at);
            settle(runtime, at);
            await rebuild();
            transition(runtime, currentStates(), Math.max(at, Date.now()));
            await journal(false, Math.max(at, Date.now()));
        } else if (hasHolds()) {
            await api.alarms.create(REBUILD, { when: Date.now() + 60000 });
        } else {
            await api.alarms.clear(REBUILD).catch(() => {});
        }
    });
});
// Title edits refresh fallback candidates; moves and reordering do not change membership.
for (const name of ['onCreated', 'onRemoved']) api.bookmarks[name]?.addListener(structureChanged);
api.bookmarks.onChanged?.addListener((id, change) => { if (change.url !== undefined || change.title !== undefined) structureChanged(); });
api.bookmarks.onImportBegan?.addListener(() => { importing = true; structureChanged(); });
api.bookmarks.onImportEnded?.addListener(() => { importing = false; structureChanged(); });
api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[SETTINGS]) {
        const incoming = normalizeSettings(changes[SETTINGS].newValue);
        if (ready && incoming.enabled === settings.enabled && incoming.metricMode === settings.metricMode) return;
        event(rebuild, true).then(notice);
        return;
    }
    const canvasChange = changes['bcs:canvas'];
    const changedSectionKeys = Object.keys(changes).filter(key => key.startsWith('bcs:section:'));
    if (!canvasChange && !changedSectionKeys.length) return;
    if (canvasChange && !changedSectionKeys.length && Object.hasOwn(canvasChange, 'oldValue') &&
        sameCanvasReferences(canvasReferences(canvasChange.oldValue), canvasReferences(canvasChange.newValue))) {
        return;
    }
    // `ready` is already truthy while initialization is awaiting storage/API reads.
    // In that interval sectionKeys is not authoritative: invalidate the snapshot
    // immediately, then evaluate membership in the queue after initialization.
    if (!initializationComplete) {
        forceLiveReferencesOnInit = true;
        referenceEvents++;
        markRefCacheDirty().catch(() => {});
        enqueue(async () => {
            const at = Date.now();
            const next = canvasChange ? canvasReferences(canvasChange.newValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
            const previous = canvasChange && Object.hasOwn(canvasChange, 'oldValue') ? canvasReferences(canvasChange.oldValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
            const membershipChanged = !!canvasChange && !sameCanvasReferences(previous, next);
            const contentChanged = changedSectionKeys.some(key => next.has(key));
            if (!membershipChanged && !contentChanged) return;
            boundSleepGap(at);
            settle(runtime, at);
            await updateTempReferences(next, changes);
            const after = Math.max(at, Date.now());
            transition(runtime, currentStates(), after);
            await journal(true, after);
        });
        return;
    }
    const next = canvasChange ? canvasReferences(canvasChange.newValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
    const previous = canvasChange && Object.hasOwn(canvasChange, 'oldValue') ? canvasReferences(canvasChange.oldValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
    const membershipChanged = !!canvasChange && !sameCanvasReferences(previous, next);
    const contentChanged = changedSectionKeys.some(key => next.has(key));
    if (membershipChanged || contentChanged) {
        referencesReady = false; referenceEvents++;
        markRefCacheDirty().catch(() => {});
        event(() => updateTempReferences(next, changes), true);
    }
});
api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || message?.action !== 'bcs-time-tracking') return;
    const readOnly = message.command === 'overview' || message.command === 'read';
    enqueue(async () => {
        const now = Date.now();
        if (message.command === 'settings-update') {
            // Serialize field-level edits from every page; obsolete settings are not propagated.
            const data = await api.storage.local.get(SETTINGS);
            const next = normalizeSettings(data[SETTINGS]);
            for (const [field, value] of Object.entries(message.update || {})) {
                if (field === 'enabled' && typeof value === 'boolean') next.enabled = value;
                else if (field === 'metricMode' && value === 'composite') next.metricMode = value;
                else throw new Error('invalid-tracking-setting');
            }
            const changed = next.enabled !== settings.enabled || next.metricMode !== settings.metricMode;
            boundSleepGap(now); settle(runtime, now);
            settings = next;
            await api.storage.local.set({ [SETTINGS]: next });
            if (changed) {
                if (referencesReady && !hasHolds()) {
                    compileReferences(false);
                    const tabs = await api.tabs.query({});
                    for (const tab of tabs) runtime.tabs[tab.id] = updateTab(tab, now, runtime.tabs[tab.id]);
                } else {
                    await rebuild();
                }
            }
            const after = Math.max(now, Date.now());
            transition(runtime, currentStates(), after);
            const flushed = Object.keys(runtime.pending).length > 0;
            await journal(true, after);
            if (!flushed) notice();
            return { success: true, settings };
        }
        if (message.command === 'references-begin' || message.command === 'references-renew' || message.command === 'references-end') {
            const owner = sender.documentId || String(sender.tab?.id || 'canvas');
            runtime.holds ||= {};
            if (message.command === 'references-renew') {
                if (runtime.holds[owner]) {
                    runtime.holds[owner].lastRenewedAt = now;
                    prepareRuntimeForPersist();
                    await syncAlarm();
                    await writeSessionJournal(buildPersistedRuntime(runtime, now));
                    await api.alarms.create(REBUILD, { when: now + 60000 });
                }
                return { success: true };
            }
            settle(runtime, now);
            if (message.command === 'references-begin') {
                runtime.holds[owner] = { startedAt: now, lastRenewedAt: now, documentId: sender.documentId };
                referencesReady = false; suspendReferences();
                markRefCacheDirty().catch(() => {});
                // An interrupted import must not freeze tracking forever after its page closes.
                await api.alarms.create(REBUILD, { when: now + 60000 });
            }
            else { delete runtime.holds[owner]; if (!hasHolds()) await rebuild(); }
            const after = Math.max(now, Date.now());
            transition(runtime, currentStates(), after); await journal(true, after);
            return { success: true };
        }
        if (message.command === 'clear') {
            if (!message.operationId) throw new Error('operation-id-required');
            if (metadata?.receipts?.[message.operationId]) return { success: true, revision: metadata.revision };
            if (message.unbookmarked) {
                if (!referencesReady || hasHolds()) throw new Error('bookmark-references-not-ready');
                const version = revision, events = referenceEvents;
                await loadReferences();
                if (hasHolds() || !referencesReady || revision !== version + 1 || events !== referenceEvents) throw new Error('bookmark-references-changed');
            }
            const range = message.range || {};
            if (!message.unbookmarked && !range.clearAll && (!Number.isInteger(range.startDayNum) || !Number.isInteger(range.endDayNum) || range.startDayNum >= range.endDayNum || range.startDayNum < localDay(now) - 94)) throw new Error('invalid-time-range');
            const cleanupReferenceEvents = referenceEvents;
            const previous = structuredClone(runtime);
            settle(runtime, now);
            runtime.seq++;
            const cleanupRange = message.unbookmarked ? 'unbookmarked' : range.clearAll ? 'all'
                : ['1', '7', '30'].includes(message.cleanupRange) && range.endDayNum - range.startDayNum === Number(message.cleanupRange)
                    ? message.cleanupRange : null;
            try { await checkpoint({ ...range, cleanupRange, id: message.operationId, unbookmarked: !!message.unbookmarked, bookmarks: allUrls, validateReferences: () => referencesReady && !hasHolds() && referenceEvents === cleanupReferenceEvents }); }
            catch (error) { runtime = previous; throw error; }
            return { success: true, revision: metadata.revision };
        }
        if (message.command === 'attribute') {
            let tab = runtime.tabs[message.tabId];
            if (!tab && api.tabs?.get) {
                const live = await api.tabs.get(message.tabId).catch(() => null);
                if (live) tab = runtime.tabs[message.tabId] = updateTab(live, now);
            }
            const url = canonical(message.url);
            if (tab && allowed.has(url)) { settle(runtime, now); tab.canonicalUrl = url; tab.observedUrl ||= url; tab.attributedAt = now; transition(runtime, currentStates(), now); await journal(); }
            return { success: true };
        }
        // A read projects a clone; repeated reads never mutate or persist the ledger.
        const projected = structuredClone(runtime);
        settle(projected, now);
        const currentRev = metadata?.revision || 0;
        const currentGen = metadata?.generation || 0;
        const overviewToken = `${overviewEpoch}:${currentRev}:${revision}`;
        let mode = 'full';
        let rows = null;
        let deltaRecords = null;
        let deltaUrls = null;
        // Only the saved rows are reusable. The current pending time still
        // comes from this read's settled runtime, including on a cache hit.
        if (message.urls && message.ifRevision === currentRev && message.ifGeneration === currentGen) {
            mode = 'unchanged';
        } else if (message.urls) {
            mode = 'subset';
            rows = await readRecords(message.urls);
        } else if (message.command === 'overview') {
            if (message.overviewToken === overviewToken) {
                mode = 'unchanged';
            } else {
                mode = 'full';
                rows = await readRecords();
            }
        } else {
            const clientRev = Number.isInteger(message.revision) ? message.revision : -1;
            const hasClientGen = Number.isInteger(message.generation);
            const genMatches = !hasClientGen || message.generation === currentGen;
            if (genMatches && clientRev === currentRev) {
                mode = 'unchanged';
            } else if (hasClientGen && genMatches && clientRev >= 0 && clientRev < currentRev) {
                const candidateDelta = resolveDeltaUrls(clientRev, currentRev);
                if (candidateDelta) {
                    mode = 'delta';
                    deltaUrls = candidateDelta;
                    deltaRecords = candidateDelta.length ? await readRecords(candidateDelta) : [];
                } else {
                    mode = 'full';
                    rows = await readRecords();
                }
            } else {
                mode = 'full';
                rows = await readRecords();
            }
        }
        const activeSessions = message.command === 'overview' ? Object.entries(projected.sessions).map(([url, session]) => ({
            canonicalUrl: url,
            state: runtime.referencesSuspended ? 'FROZEN' : session.state,
            startedAt: session.totalsStartedAt || session.startedAt || session.stateSince || now,
            stateSince: session.stateSince || now,
            admitted: !!session.admitted,
            provisional: session.provisional,
            totals: session.totals,
            tabs: Object.values(runtime.tabs).filter(t => t.canonicalUrl === url).map(t => ({ id: t.id, windowId: t.windowId, active: !!t.active }))
        })) : undefined;
        return { success: true, mode, records: rows, deltaRecords, deltaUrls, pending: projected.pending, revision: currentRev,
            settings, generation: currentGen, startedAt: metadata?.startedAt || 0, lastClearedAt: metadata?.lastClearedAt || 0,
            lastClearedRange: metadata?.lastClearedRange || null,
            activeTabs: Object.values(runtime.tabs).filter(t => allowed.has(t.canonicalUrl)).length,
            activeSessions,
            overviewToken,
            missingCount: message.command === 'overview' && rows ? rows.filter(r => !allUrls.has(r.canonicalUrl)).length : undefined,
            referencesReady, now };
    }, readOnly, true, !readOnly).then(respond, error => respond({ success: false, error: error.message }));
    return true;
});
// Register first, initialize on startup/install or the first browser event.
api.runtime.onStartup.addListener(() => event(() => {}));
api.runtime.onInstalled.addListener(() => event(() => {}));
