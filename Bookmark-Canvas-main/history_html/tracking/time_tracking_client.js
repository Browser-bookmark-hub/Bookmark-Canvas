(function (root) {
    'use strict';
    let records = null, revision = -1, ledgerGeneration = -1, pending = {}, settings = { metricMode: 'composite' }, now = 0, loadedAt = 0;
    let releaseGeneration = 0, pendingSignature = '';
    let loading = null, corePromise = null, view = new Map(), cache = new Map();
    const core = () => corePromise ||= import('./time_tracking_core.js');
    async function command(payload) {
        const result = await (root.chrome || root.browser).runtime.sendMessage({ action: 'bcs-time-tracking', ...payload });
        if (!result?.success) throw new Error(result?.error || 'time-tracking-unavailable');
        return result;
    }
    function release() {
        releaseGeneration++; loadedAt = 0; pendingSignature = '';
        records = null; revision = -1; ledgerGeneration = -1;
        pending = {}; view = new Map(); cache.clear();
    }
    function markStale(nextRevision, nextGeneration) {
        if (Number.isInteger(nextGeneration) && ledgerGeneration >= 0 && nextGeneration !== ledgerGeneration) {
            release();
            return;
        }
        loadedAt = 0;
    }
    async function readDays(urls, signal) {
        // Capture the immutable, committed rows, never the pending-inclusive view.
        // A cold read requests only the selected URLs, even after a version change.
        for (;;) {
            signal?.throwIfAborted();
            const epoch = releaseGeneration;
            const saved = records;
            const payload = { command: 'read', urls };
            if (saved && ledgerGeneration >= 0 && loadedAt) {
                payload.ifGeneration = ledgerGeneration;
                payload.ifRevision = revision;
            }
            const result = await command(payload);
            signal?.throwIfAborted();
            if (epoch !== releaseGeneration) continue;
            if (result.mode !== 'unchanged') return result;
            if (saved !== records || !loadedAt) continue;
            return { ...result, records: urls.map(url => saved.get(url)).filter(Boolean) };
        }
    }
    async function load(urls, options = {}) {
        const requestGeneration = releaseGeneration;
        const payload = { command: 'read', revision, urls };
        if (ledgerGeneration >= 0) payload.generation = ledgerGeneration;
        const [result, accounting] = await Promise.all([command(payload), core()]);
        if (requestGeneration !== releaseGeneration) return load(urls, options);
        const dateChanged = now && accounting.localDay(now) !== accounting.localDay(result.now);
        const modeChanged = settings.metricMode !== result.settings.metricMode;
        if (dateChanged || modeChanged) cache.clear();
        settings = result.settings;
        now = result.now;
        if (urls) {
            const map = new Map(result.records.map(row => [row.canonicalUrl, row]));
            for (const url of urls) if (result.pending[url]) map.set(url, accounting.mergeRecord(map.get(url), url, result.pending[url], now));
            return project(map, options, accounting);
        }
        const resGen = Number.isInteger(result.generation) ? result.generation : ledgerGeneration;
        const resRev = Number.isFinite(result.revision) ? result.revision : revision;
        if (records !== null && ledgerGeneration >= 0 && resGen >= 0 && (resGen < ledgerGeneration || (resGen === ledgerGeneration && resRev < revision))) {
            return;
        }
        const isDelta = result.mode === 'delta' && Array.isArray(result.deltaRecords) && Array.isArray(result.deltaUrls);
        if (isDelta && records === null) {
            revision = -1; ledgerGeneration = -1;
            return load(urls, options);
        }
        const signature = JSON.stringify(result.pending);
        const changed = !!result.records || isDelta || signature !== pendingSignature || dateChanged || modeChanged;
        if (result.records) {
            records = new Map(result.records.map(row => [row.canonicalUrl, row]));
        } else if (isDelta) {
            const nextRecords = new Map(records);
            for (let i = 0; i < result.deltaUrls.length; i++) nextRecords.delete(result.deltaUrls[i]);
            for (let i = 0; i < result.deltaRecords.length; i++) {
                const row = result.deltaRecords[i];
                if (row && row.canonicalUrl) nextRecords.set(row.canonicalUrl, row);
            }
            records = nextRecords;
        }
        revision = resRev;
        if (resGen >= 0) ledgerGeneration = resGen;
        pending = result.pending;
        pendingSignature = signature;
        loadedAt = Date.now();
        if (changed) {
            const snapshot = new Map(records || []);
            for (const [url, days] of Object.entries(pending)) snapshot.set(url, accounting.mergeRecord(structuredClone(snapshot.get(url)), url, days, now));
            view = snapshot;
            cache.clear();
        }
    }
    function project(source, options, accounting) {
        // Validate even when no URL has a record: missing daily detail is not zero.
        accounting.summarize(null, options.wakes, now);
        accounting.summarize(null, options.activeTime, now);
        const map = new Map();
        for (const [url, record] of source) {
            const wakes = accounting.summarize(record, options.wakes, now);
            const duration = accounting.summarize(record, options.activeTime, now);
            const mode = 'composite';
            map.set(url, { ...duration, wakeCount: wakes.wakeCount, activeTimeMs: duration.compositeMs, metricMode: mode });
        }
        return map;
    }
    const key = options => JSON.stringify([options.wakes || null, options.activeTime || null, options.metricMode || settings.metricMode]);
    async function ensure(options = {}) {
        if (!loading) loading = load().finally(() => { loading = null; });
        await loading;
        const cached = cache.get(key(options));
        if (cached) return cached;
        const map = project(view, options, await core());
        cache.set(key(options), map);
        return map;
    }
    const get = options => cache.get(key(options || {})) || null;
    const durationFormatters = new Map();
    function format(ms, compact = false) {
        if (!(ms > 0)) return '—';
        if (compact) return ms < 60000 ? '<1m' : ms < 3600000 ? `${Math.floor(ms / 60000)}m` : `${(ms / 3600000).toFixed(1)}h`;
        const seconds = Math.floor(ms / 1000), h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
        const chinese = typeof currentLang !== 'undefined' && currentLang === 'zh_CN';
        if (chinese && typeof Intl.DurationFormat === 'function') {
            let formatter = durationFormatters.get('zh-CN');
            if (!formatter) { formatter = new Intl.DurationFormat('zh-CN', { style: 'long', secondsDisplay: 'always' }); durationFormatters.set('zh-CN', formatter); }
            return formatter.format({ hours: h, minutes: m, seconds: s });
        }
        if (chinese) return `${h ? `${h}小时 ` : ''}${m ? `${m}分钟 ` : ''}${s}秒`;
        return `${h ? `${h}h ` : ''}${m ? `${m}m ` : ''}${s}s`;
    }
    root.TimeTrackingClient = {
        ensure, get, loadSingle: (url, options) => load([url], options), readDays, command, release, markStale, format,
        isFresh: (ttlMs = 5000) => records !== null && Date.now() - loadedAt < ttlMs,
        get revision() { return revision; },
        get generation() { return ledgerGeneration; },
        get signature() { return `${ledgerGeneration}:${revision}:${settings.metricMode}:${pendingSignature}`; }
    };
})(globalThis);
