import { openSearchDb } from '../search/open_search_db.js';
import { mergeRecord, clearRecord, localDay, emptyTuple } from './time_tracking_core.js';
const META = 'time_tracking_state';
const REF_CACHE = 'time_tracking_ref_cache';
export const REF_CACHE_VERSION = 2;
export const RECEIPT_LIMIT = 64;
export async function readState() { return (await openSearchDb()).get('meta', META); }
export async function readInitState() {
    const db = await openSearchDb();
    const tx = db.transaction('meta', 'readonly');
    const [state, refCache] = await Promise.all([tx.store.get(META), tx.store.get(REF_CACHE)]);
    await tx.done;
    return { state, refCache };
}
export async function writeRefCache(value) {
    const db = await openSearchDb();
    await db.put('meta', value, REF_CACHE);
}
export async function markRefCacheDirty() {
    const db = await openSearchDb();
    const tx = db.transaction('meta', 'readwrite');
    const existing = await tx.store.get(REF_CACHE);
    if (existing && !existing.dirty) await tx.store.put({ ...existing, dirty: true }, REF_CACHE);
    await tx.done;
}
export async function readRecords(urls) {
    const db = await openSearchDb();
    if (!urls) return db.getAll('time_tracking');
    const tx = db.transaction('time_tracking');
    const rows = await Promise.all([...new Set(urls)].map(url => tx.store.get(url)));
    await tx.done;
    return rows.filter(Boolean);
}
// The ledger, commit position, resulting runtime and cleanup receipt commit together.
// Session storage is only a recoverable journal; it cannot override this position.
export async function commitRuntime(runtime, now, operation = null) {
    const db = await openSearchDb();
    const tx = db.transaction(['meta', 'time_tracking'], 'readwrite');
    const metaStore = tx.objectStore('meta'), store = tx.objectStore('time_tracking');
    const old = await metaStore.get(META) || { revision: 0, generation: 0, receipts: {} };
    if (operation && old.receipts?.[operation.id]) { await tx.done; return old; }
    if (old.runtime?.epoch === runtime.epoch && old.runtime.seq >= runtime.seq) { await tx.done; return old; }
    const committed = structuredClone(runtime);
    const touched = Object.keys(runtime.pending);
    for (const url of touched) await store.put(mergeRecord(await store.get(url), url, runtime.pending[url], now));
    if (operation) {
        let cursor = await store.openCursor();
        while (cursor) {
            const record = cursor.value;
            if (operation.unbookmarked) {
                if (!operation.bookmarks.has(record.canonicalUrl)) await cursor.delete();
            } else {
                const kept = clearRecord(record, operation);
                if (kept) await cursor.update(kept); else await cursor.delete();
            }
            cursor = await cursor.continue();
        }
        if (operation.unbookmarked === true) {
            for (const url of Object.keys(committed.sessions)) {
                if (!operation.bookmarks.has(url)) delete committed.sessions[url];
            }
        }
        // A sub-threshold provisional segment must not resurrect a cleared day.
        for (const session of Object.values(committed.sessions)) {
            for (const day of Object.keys(session.provisional)) {
                if (operation.clearAll || (+day >= operation.startDayNum && +day < operation.endDayNum)) delete session.provisional[day];
            }
            if (!operation.unbookmarked) {
                const today = localDay(now);
                const sessionStartDay = localDay(session.totalsStartedAt || session.startedAt || now);
                const coversToday = today >= operation.startDayNum && today < operation.endDayNum;
                const coversSessionStart = sessionStartDay >= operation.startDayNum && sessionStartDay < operation.endDayNum;
                if (operation.clearAll || coversToday || coversSessionStart) {
                    session.totals = emptyTuple();
                    session.startedAt = now;
                    session.totalsStartedAt = now;
                    session.anchor = now;
                    session.everActive = session.state === 'ACTIVE';
                    // Keep stateSince so capped background/passive sessions do not restart their limit.
                }
            }
        }
    }
    committed.pending = {};
    const receipts = { ...old.receipts };
    if (operation) receipts[operation.id] = { at: now, revision: old.revision + 1 };
    const retainedReceipts = Object.fromEntries(Object.entries(receipts).sort((a, b) => b[1].revision - a[1].revision).slice(0, RECEIPT_LIMIT));
    const meta = { revision: old.revision + 1, generation: old.generation + (operation ? 1 : 0),
        startedAt: old.startedAt || (touched.length ? runtime.startedAt || now : 0), lastClearedAt: operation ? now : old.lastClearedAt || 0,
        lastClearedRange: operation ? operation.cleanupRange || null : old.lastClearedRange || null,
        receipts: retainedReceipts, runtime: committed };
    if (operation?.unbookmarked && operation.validateReferences && !operation.validateReferences()) { tx.abort(); await tx.done; throw new Error('bookmark-references-changed'); }
    await metaStore.put(meta, META);
    await tx.done;
    return meta;
}
