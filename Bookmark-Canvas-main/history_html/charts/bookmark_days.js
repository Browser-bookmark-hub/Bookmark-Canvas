import { DAY_MS, localDay, mergeRecord } from '../tracking/time_tracking_core.js';

// Day numbers encode local calendar labels. Do not subtract 24 h from local
// timestamps across daylight-saving changes or distribute archive totals.
export function bookmarkDays(today, visits, tracking, canonical) {
    const rows = Array.from({ length: 90 }, (_, index) => {
        const day = today - 89 + index;
        return {
            date: new Date(day * DAY_MS),
            visits: visits ? visits.get(day)?.[0] ?? 0 : null,
            wakes: tracking ? 0 : null,
            time: tracking ? 0 : null
        };
    });
    if (!tracking) return rows;
    const records = new Map(tracking.records.map(row => [row.canonicalUrl, row]));
    for (const url of typeof canonical === 'string' ? [canonical] : canonical) {
        const saved = records.get(url);
        const pending = tracking.pending?.[url];
        const record = pending ? mergeRecord(structuredClone(saved), url, pending, tracking.now) : saved;
        for (const [day, tuple] of Object.entries(record?.recentDays || {})) {
            const row = rows[Number(day) - today + 89];
            if (!row) continue;
            row.time += tuple[0];
            row.wakes += tuple[2];
        }
    }
    return rows;
}

export async function readBookmarkDays(url, loadFolder, signal, options = {}) {
    const service = window.HistoryStatsService;
    const folder = loadFolder ? await loadFolder() : null;
    signal?.throwIfAborted();
    if (loadFolder && !folder) throw new Error('Folder unavailable');
    const leaves = folder ? service.extractLeafBookmarks(folder) : [{ url }];
    const urls = new Set(leaves.map(leaf => service.normalizeHistoryUrl(leaf.url)).filter(Boolean));
    if (!urls.size) {
        if (folder) return { rows: [], count: 0 };
        throw new Error('Invalid bookmark URL');
    }
    const availability = { visits: 'complete', tracking: 'complete' };
    const onPartial = () => { availability.visits = 'partial'; };
    async function readVisits() {
        const days = await (folder ? service.getFolderVisitDays(leaves, undefined, signal, onPartial, options)
            : service.getSingleUrlVisitDays(url, undefined, signal, onPartial, options));
        if (typeof days?.get !== 'function') throw new Error('Visit history unavailable');
        return days;
    }
    async function readTracking() {
        const result = await window.TimeTrackingClient.readDays([...urls], signal);
        if (!Array.isArray(result?.records)) throw new Error('Tracking unavailable');
        return result;
    }
    const [visits, tracking] = await Promise.allSettled([readVisits(), readTracking()]);
    signal?.throwIfAborted();
    if (visits.status === 'rejected') availability.visits = 'unavailable';
    if (tracking.status === 'rejected') availability.tracking = 'unavailable';
    if (visits.status === 'rejected' && tracking.status === 'rejected') throw visits.reason;
    const rows = bookmarkDays(localDay(tracking.value?.now ?? Date.now()), visits.value, tracking.value, urls);
    return { rows, count: urls.size, availability, partialVisits: availability.visits !== 'complete' };
}
