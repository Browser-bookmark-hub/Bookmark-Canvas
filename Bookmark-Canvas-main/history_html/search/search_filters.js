/* Search conditions are session-local. This module owns no bookmark/history data. */
(function (global) {
    'use strict';
    const metricKeys = ['counted', 'wakes', 'activeTime'];
    // A display period alone must not exclude bookmarks with no activity.
    const metricDefaults = () => Object.fromEntries(metricKeys.map(key => [key, { preset: '30', statsOnly: true }]));
    const filtersMetric = value => value.preset !== 'all' && !value.statsOnly;
    const hasMetricFilter = s => metricKeys.some(key => filtersMetric(s[key]));
    const defaults = () => ({ onlyPinned: false, created: { preset: 'all' }, visited: { preset: 'all' }, ...metricDefaults(), contentOldest: { preset: 'all' }, contentNewest: { preset: 'all' }, sort: 'default', dir: 'desc' });
    const states = new Map();
    let context = null;
    let popover = null;
    let trigger = null;
    let drafts = new Map();
    let scopeDraft = null;
    let revision = 0;
    let refreshTimer = null;
    let positionFrame = null;
    let tableValues = new WeakMap();
    const ui = () => typeof searchUiState !== 'undefined' ? searchUiState : {};
    const mode = () => ui().activeMode || 'bookmark';
    const zh = () => typeof getCurrentLangSafe !== 'function' || getCurrentLangSafe() === 'zh_CN';
    const t = (cn, en) => zh() ? cn : en;
    const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    function alpha(value) {
        const numeric = Number(value);
        let slot = Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
        let out = '';
        while (slot > 0) {
            slot -= 1;
            out = String.fromCharCode(65 + (slot % 26)) + out;
            slot = Math.floor(slot / 26);
        }
        return out;
    }
    const state = (key = mode()) => {
        if (!states.has(key)) states.set(key, defaults());
        return states.get(key);
    };
    const active = (key = mode()) => {
        const s = state(key);
        return s.onlyPinned || (key === 'structure' && (s.contentOldest.preset !== 'all' || s.contentNewest.preset !== 'all')) || (key === 'bookmark' && (s.created.preset !== 'all' || s.visited.preset !== 'all' || hasMetricFilter(s) || s.sort !== 'default'));
    };
    function parseDate(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
        const [year, month, day] = value.split('-').map(Number);
        const date = new Date(0);
        date.setFullYear(year, month - 1, day);
        date.setHours(0, 0, 0, 0);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
    }
    function range(value, now = new Date()) {
        if (!value || value.preset === 'all') return null;
        let start, end;
        if (value.preset === 'custom') {
            start = parseDate(value.start);
            end = parseDate(value.end);
            if (!start || !end || start > end) throw new Error('invalid-date-range');
            end.setDate(end.getDate() + 1);
        } else {
            start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            end = new Date(start);
            end.setDate(end.getDate() + 1);
            if (value.preset === 'yesterday') {
                end = new Date(start);
                start.setDate(start.getDate() - 1);
            } else if (value.preset === 'year') start.setMonth(0, 1);
            else if (/^(7|30|90)$/.test(value.preset)) start.setDate(start.getDate() - (Number(value.preset) - 1));
            else if (value.preset !== 'today') throw new Error('invalid-date-preset');
        }
        return { start: +start, end: +end };
    }
    const inRange = (value, bounds) => !bounds || (Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) >= bounds.start && Number(value) < bounds.end);
    const signature = () => JSON.stringify([mode(), state(), ui().areaSearchScope && [ui().areaSearchScope.kind, ui().areaSearchScope.id, ui().areaSearchScope.copyId, ui().areaSearchScope.memberIds], context?.created, context?.visited, context?.metrics, context?.contentOldest, context?.contentNewest, context?.browseRoot, revision]);
    function needsStats() {
        if (context?.browseRoot) return false;
        const s = state('bookmark');
        return mode() === 'bookmark' && (s.visited.preset !== 'all' || hasMetricFilter(s) || s.sort === 'wakeCount' || s.sort === 'activeTime' || s.sort === 'visitCount' || s.sort === 'lastVisitTime' || s.tableSorters?.some(sorter => ['visitCount', 'lastVisitTime', 'wakeCount', 'activeTime'].includes(sorter.column)));
    }
    function countRange(value, now = new Date()) {
        const dates = range(value, now);
        if (!dates) return null;
        const dayLabel = timestamp => {
            const local = new Date(timestamp);
            const utc = new Date(0);
            utc.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate());
            utc.setUTCHours(0, 0, 0, 0);
            return +utc;
        };
        return { start: dayLabel(dates.start), end: dayLabel(dates.end) };
    }
    function countBounds() {
        return metricOptions().counted || null;
    }
    function metricOptions() {
        if (mode() !== 'bookmark' || context?.browseRoot) return {};
        return context?.metrics || Object.fromEntries(metricKeys.map(key => [key, countRange(state('bookmark')[key])]));
    }
    function countIndex() {
        return global.HistoryStatsService?.getCachedMetrics?.(metricOptions()) || (countBounds() ? global.HistoryStatsService?.getCachedVisitWindow?.(countBounds()) : null);
    }
    function statsReady() {
        const index = countIndex();
        return (!countBounds() || !!index?.urlMap) && (!global.TimeTrackingClient || !!index?.timeMap);
    }
    async function prepareStats() {
        if (global.HistoryStatsService.ensureMetrics) await global.HistoryStatsService.ensureMetrics(metricOptions());
        else {
            await global.HistoryStatsService.ensureHistoryStatsIndex();
            if (countBounds()) await global.HistoryStatsService.ensureVisitWindow(countBounds());
        }
    }
    function metricLabel(key) {
        const label = key === 'wakes' ? t('唤醒次数', 'Wakes') : t('综合时长', 'Composite time');
        const value = state('bookmark')[key];
        return withPeriod(label, metricPeriod(value));
    }
    function statsErrorMessage(code, details) {
        if (code === 'time-window-out-of-range' && details) return t(`所选追踪日期的明细已归档。最早可查询 ${new Date(details.earliest).toISOString().slice(0, 10)}；更早数据请选择累计。`, `Tracking daily detail has been archived. Earliest date: ${new Date(details.earliest).toISOString().slice(0, 10)}. Select Lifetime for older totals.`);
        if (code === 'visit-window-out-of-range' && details && Number.isFinite(details.earliest)) {
            const date = time => new Date(time).toISOString().slice(0, 10);
            return t(
                `访问次数区间：${date(details.start)} — ${date(details.end - 1)}。这些日期的部分日记录已合并为累计次数，当前最早保留的日期为 ${date(details.earliest)}。请选择近7天、近30天或近90天；查看更早的总次数请选择“累计”。`,
                `Visit count period: ${date(details.start)} — ${date(details.end - 1)}. Some daily records have been merged into lifetime totals. The earliest retained date is ${date(details.earliest)}. Select Last 7, 30 or 90 days, or Lifetime for older totals.`
            );
        }
        return t('访问统计暂不可用，请重新应用筛选重试，或选择累计。', 'Visit statistics unavailable. Reapply the filter or select Lifetime.');
    }
    function countLabel() {
        const value = state('bookmark').counted;
        return withPeriod(t('访问次数', 'Visits'), metricPeriod(value));
    }
    function syncCommand(query, source = 'input') {
        const s = state();
        const trimmed = String(query || '').trim();
        if (mode() === 'bookmark' && (source === 'input' || s.commandQuery !== trimmed)) {
            const isHot = typeof isCanvasClickSearchQuery === 'function' && isCanvasClickSearchQuery(trimmed);
            const isRecent = typeof isCanvasTimeSearchQuery === 'function' && isCanvasTimeSearchQuery(trimmed);
            const isCreated = typeof isCanvasHistorySearchQuery === 'function' && isCanvasHistorySearchQuery(trimmed);
            const isWake = typeof isCanvasWakeSearchQuery === 'function' && isCanvasWakeSearchQuery(trimmed);
            const isActive = typeof isCanvasActiveTimeSearchQuery === 'function' && isCanvasActiveTimeSearchQuery(trimmed);
            if (isHot || isRecent || isCreated || isWake || isActive) {
                if (!s.commandSort) {
                    s.savedSort = {
                        sort: s.sort,
                        dir: s.dir,
                        manualSort: !!s.manualSort,
                        tableSorters: s.tableSorters ? s.tableSorters.map(sorter => ({ column: sorter.column, dir: sorter.dir })) : null,
                        tableField: s.tableField
                    };
                }
                s.sort = isWake ? 'wakeCount' : isActive ? 'activeTime' : isHot ? 'visitCount' : isRecent ? 'lastVisitTime' : 'dateAdded';
                s.dir = 'desc';
                s.commandSort = true;
                s.manualSort = false;
                s.tableSorters = null;
            } else if (s.commandSort) {
                if (s.savedSort) Object.assign(s, s.savedSort);
                else Object.assign(s, { sort: 'default', dir: 'desc', manualSort: false, tableSorters: null });
                s.commandSort = false;
                s.savedSort = null;
            }
            s.commandQuery = trimmed;
        }
        return active();
    }
    function begin(query, source) {
        tableValues = new WeakMap();
        if (typeof invalidateCanvasBookmarkVisitStatsCache === 'function') invalidateCanvasBookmarkVisitStatsCache();
        const s = state();
        syncCommand(query, source);
        const now = new Date();
        const pins = typeof refreshCanvasSearchPinnedSnapshot === 'function' ? refreshCanvasSearchPinnedSnapshot() : null;
        const scope = ui().areaSearchScope || (typeof getActiveFullscreenSearchScopeForFiltering === 'function' ? getActiveFullscreenSearchScopeForFiltering() : null);
        const copies = typeof getPermanentCopyShellsForSearch === 'function' ? getPermanentCopyShellsForSearch() : [];
        // Root browsers have no result-filter controls. Keep their navigation
        // available, while retaining the conditions for the next detail page.
        const tag = ui().tagBrowseDetail;
        const note = ui().noteBrowseDetail;
        const browseRoot = mode() === 'bookmark' && (
            (typeof isTagBrowseRootQuery === 'function' && isTagBrowseRootQuery(query) &&
                (!tag?.active || (tag.kind === 'color' && !tag.showBookmarks))) ||
            (typeof isNoteBrowseRootQuery === 'function' && isNoteBrowseRootQuery(query) && !note?.active)
        );
        context = { now, pins, scope, copies, browseRoot, created: range(s.created, now), visited: range(s.visited, now), contentOldest: range(s.contentOldest, now), contentNewest: range(s.contentNewest, now) };
        context.metrics = {};
        for (const key of metricKeys) {
            const bounds = mode() === 'bookmark' ? countRange(s[key], now) : null;
            context.metrics[key] = bounds;
            context[key] = filtersMetric(s[key]) ? bounds : null;
        }
        context.signature = signature();
        return context;
    }
    function locationAllowed(item, copyId) {
        if (Array.isArray(item._searchAllowedCopyIds)) return item._searchAllowedCopyIds.includes(String(copyId || ''));
        return true;
    }
    function allowedCopies(ctx, pinned) {
        const candidates = ['', ...ctx.copies.map(c => String(c.copyId || '')).filter(Boolean)];
        return candidates.filter(copyId => {
            const scope = ctx.scope;
            if (scope) {
                if (Array.isArray(scope.memberIds)) {
                    const ids = scope.memberIdSet || new Set(scope.memberIds);
                    if (copyId ? !(ids.has(copyId) || ids.has(`permanent-section-copy-${copyId}`)) : !(ids.has('permanentSection') || ids.has('permanent-section'))) return false;
                } else if (scope.kind !== 'permanent' || String(scope.copyId || '') !== copyId) return false;
            }
            if (!pinned) return true;
            if (!ctx.pins) return false;
            return typeof ctx.pins.isPinned === 'function'
                ? ctx.pins.isPinned(copyId ? 'permanent-copy' : 'permanent-main', copyId, false)
                : (copyId ? ctx.pins.permanentCopies.has(copyId) : ctx.pins.permanentMain);
        });
    }
    function filterIndex(items, key = mode()) {
        const ctx = context || begin(ui().query || '', 'system');
        const s = ctx.browseRoot ? defaults() : state(key);
        if ((ctx.browseRoot || !active(key)) && !ctx.scope) return items;
        const result = [];
        const copies = key === 'bookmark' ? allowedCopies(ctx, s.onlyPinned) : [];
        for (const original of items || []) {
            if (!original) continue;
            let item = original;
            if (key !== 'bookmark') {
                if (s.onlyPinned) {
                    const target = getCanvasSearchPinTarget(item);
                    if (!target || !isCanvasSearchTargetPinned(target.kind, target.id, true)) continue;
                }
                if (key === 'structure' && (!inRange(item.contentOldestCreated, ctx.contentOldest) || !inRange(item.contentNewestCreated, ctx.contentNewest))) continue;
            } else {
                if (item.source === 'permanent') {
                    if (!copies.length) continue;
                    if (s.onlyPinned || ctx.scope) item = Object.assign({}, item, { _searchAllowedCopyIds: copies });
                } else if (s.onlyPinned) {
                    const secId = String(item.sectionId || '');
                    const secPinned = !!(ctx.pins && (typeof ctx.pins.isPinned === 'function'
                        ? ctx.pins.isPinned('temp-section', secId, false)
                        : ctx.pins.tempSections.has(secId)));
                    if (!secPinned) continue;
                }
                if (!ctx.browseRoot && !inRange(item.dateAdded, ctx.created)) continue;
                if (!ctx.browseRoot && (ctx.visited || ctx.counted || ctx.wakes || ctx.activeTime)) {
                    const stats = getCanvasBookmarkVisitStats(item);
                    if (!inRange(stats.lastVisitTime, ctx.visited)) continue;
                    if (ctx.counted && !(Number(stats.visitCount) > 0)) continue;
                    if (ctx.wakes && !(Number(stats.wakeCount) > 0)) continue;
                    if (ctx.activeTime && !(Number(stats.activeTimeMs) > 0)) continue;
                }
            }
            result.push(item);
        }
        return result;
    }
    function domainIndex(items) {
        if (ui()._awaitingHistoryStatsRender || ui()._historyStatsUnavailable) return [];
        const result = [];
        for (const item of filterIndex(items, 'bookmark')) {
            if (item.source !== 'permanent') { result.push(item); continue; }
            const ids = item._searchAllowedCopyIds || allowedCopies(context, state('bookmark').onlyPinned);
            if (ids.length) result.push(Object.assign({}, item, { copyId: ids[0] || null, _searchAllowedCopyIds: ids }));
        }
        return result;
    }
    function domainLocations(item) {
        if (item.source !== 'permanent' || !Array.isArray(item._searchAllowedCopyIds)) return [item];
        return item._searchAllowedCopyIds.map(copyId => {
            const index = context.copies.findIndex(copy => String(copy.copyId) === copyId);
            const display = index < 0 ? 1 : typeof getPermanentCopySearchDisplayIndex === 'function' ? getPermanentCopySearchDisplayIndex(context.copies[index], index) : index + 2;
            const label = `#${alpha(display) || 'A'}`;
            return Object.assign({}, item, { copyId: copyId || null, label, sectionLabel: label });
        });
    }
    // A folder is a selected result; its expanded content still uses the same
    // conditions. Keep structural ancestors, never fetch excluded children back.
    function snapshot() {
        const current = context || begin(ui().query || '', 'system');
        return { state: JSON.parse(JSON.stringify(state('bookmark'))), context: { ...current, countIndex: countIndex() } };
    }
    function pruneTree(root, owner, payload = null, frozen = null) {
        const s = frozen?.state || state('bookmark');
        if (!root || (s.created.preset === 'all' && s.visited.preset === 'all' && !hasMetricFilter(s))) return payload || root;
        const ctx = frozen?.context || context || begin(ui().query || '', 'system');
        const clones = new Map();
        const stack = [[root, false, payload]];
        while (stack.length) {
            const [node, visited, projected] = stack.pop();
            if (!visited) {
                stack.push([node, true, projected]);
                (node.children || []).forEach((child, index) => stack.push([child, false, projected?.children?.[index]]));
                continue;
            }
            const children = (node.children || []).map(child => clones.get(child)).filter(Boolean);
            const candidate = Object.assign({}, node, { source: owner.source, sectionId: owner.sectionId, nodeType: node.url ? 'bookmark' : 'folder', rawItem: node });
            const stats = ctx.visited || ctx.counted || ctx.wakes || ctx.activeTime
                ? (frozen && (ctx.counted || ctx.wakes || ctx.activeTime)
                    ? global.HistoryStatsService.getBookmarkStatsFromIndex(candidate, ctx.countIndex)
                    : getCanvasBookmarkVisitStats(candidate))
                : null;
            const match = inRange(node.dateAdded, ctx.created)
                && (!ctx.visited || inRange(stats?.lastVisitTime, ctx.visited))
                && (!ctx.counted || Number(stats?.visitCount) > 0)
                && (!ctx.wakes || Number(stats?.wakeCount) > 0)
                && (!ctx.activeTime || Number(stats?.activeTimeMs) > 0);
            clones.set(node, node === root || match || children.length ? Object.assign({}, projected || node, { children }) : null);
        }
        return clones.get(root);
    }
    function prunePayload(payload, owner, frozen = null) {
        const s = frozen?.state || state('bookmark');
        if (s.created.preset === 'all' && s.visited.preset === 'all' && !hasMetricFilter(s)) return payload;
        const canvas = typeof getActiveCanvasState === 'function' ? getActiveCanvasState() : global.CanvasModule?.CanvasState;
        const section = canvas?.tempSections?.find(section => String(section.id) === String(owner.sectionId));
        const stack = (section?.items || []).slice();
        while (stack.length) {
            const node = stack.pop();
            if (String(node.id) === String(owner.id)) return pruneTree(node, owner, payload, frozen);
            stack.push(...(node.children || []));
        }
        return pruneTree(owner.rawItem || payload, owner, payload, frozen);
    }
    function compare(a, b) {
        const s = state('bookmark');
        if (s.sort === 'default') {
            if (!s.manualSort) return 0;
            if (a.type === 'domain-group' && b.type === 'domain-group') return (b.count || 0) - (a.count || 0) || String(a.id).localeCompare(String(b.id));
            if (typeof compareCanvasBookmarkScoredPairs === 'function') return compareCanvasBookmarkScoredPairs(a.groupModel?.firstChild || { item: a }, b.groupModel?.firstChild || { item: b }, context?.scope);
            return 0;
        }
        const rowFor = item => {
            if (typeof buildCanvasTabulatorData === 'function') {
                if (!tableValues.has(item)) tableValues.set(item, buildCanvasTabulatorData([item], ui().query || '', { isZh: zh() })[0] || item);
                return tableValues.get(item);
            }
            return null;
        };
        const value = (item, field) => {
            if (field === 'dateAdded') {
                const timestamp = typeof getBookmarkItemCreationTime === 'function' ? getBookmarkItemCreationTime(item).timestamp : Number(item.dateAdded) || 0;
                return timestamp || (typeof getItemOrFolderTimestamp === 'function' ? getItemOrFolderTimestamp(item) : 0);
            }
            if (['visitCount', 'lastVisitTime', 'wakeCount', 'activeTime'].includes(field)) {
                const direct = field === 'activeTime'
                    ? item.activeTimeMs ?? item.activeTime ?? item.header?.activeTimeMs ?? item.header?.activeTime
                    : item[field] ?? item.header?.[field];
                if (direct != null) return Number(direct) || 0;
                const stats = getCanvasBookmarkVisitStats(item);
                return Number(field === 'activeTime' ? stats.activeTimeMs ?? stats.activeTime : stats[field]) || 0;
            }
            const row = rowFor(item);
            if (row) return row[field] ?? '';
            return item[field] ?? item.rawItem?.[field] ?? '';
        };
        for (const sorter of tableSort()) {
            if (typeof compareCanvasSearchFieldValues === 'function' && !['dateAdded', 'lastVisitTime', 'visitCount', 'wakeCount', 'activeTime'].includes(sorter.column)) {
                const delta = compareCanvasSearchFieldValues(a, b, sorter.column, sorter.dir, rowFor(a), rowFor(b));
                if (delta) return delta;
                continue;
            }
            const av = value(a, sorter.column), bv = value(b, sorter.column);
            if (['wakeCount', 'activeTime'].includes(sorter.column) && typeof hasCanvasSearchTrackingData === 'function') {
                const hasA = hasCanvasSearchTrackingData(a, getCanvasBookmarkVisitStats(a));
                const hasB = hasCanvasSearchTrackingData(b, getCanvasBookmarkVisitStats(b));
                if (hasA !== hasB) return hasA ? -1 : 1;
            } else if (['dateAdded', 'lastVisitTime', 'wakeCount', 'activeTime'].includes(sorter.column)) {
                if (!av && bv) return 1;
                if (av && !bv) return -1;
            }
            const delta = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true });
            if (delta) return sorter.dir === 'asc' ? delta : -delta;
        }
        return String(a.id || '').localeCompare(String(b.id || ''));
    }

    function sortResults(items) {
        // Domain parents and their expanded rows are already ordered together.
        if (items.some(item => item && item.domainChild)) return items;
        return mode() === 'bookmark' && (state().sort !== 'default' || state().manualSort) ? items.slice().sort(compare) : items;
    }
    function changed({ clearSelection = true } = {}) {
        revision++;
        context = null;
        ui().domainIndexCache = null;
        ui().resultPagingKey = '';
        if (clearSelection && typeof exitCanvasSearchSelectionMode === 'function') exitCanvasSearchSelectionMode({ silent: true });
        const input = document.getElementById('searchInput');
        searchCanvasAndRender(input ? input.value.trim() : ui().query || '', { source: 'filter', keepTagBrowseDetail: true, keepNoteBrowseDetail: true });
        syncButtons();
    }
    function scheduleRefresh() {
        if (refreshTimer) global.clearTimeout(refreshTimer);
        const panel = typeof getSearchResultsPanel === 'function' ? getSearchResultsPanel() : null;
        if (!panel?.classList.contains('visible') || (!active() && !ui().areaSearchScope)) return;
        const expectedMode = mode();
        refreshTimer = global.setTimeout(async () => {
            refreshTimer = null;
            try {
                if (typeof ensureIndexForModeLoaded === 'function') await ensureIndexForModeLoaded(expectedMode);
                if (mode() === expectedMode && panel.classList.contains('visible') && (active() || ui().areaSearchScope)) changed();
            } catch (error) { console.warn('[Search filters] Could not refresh index', error); }
        }, 60);
    }
    const presets = () => [['all', t('不限', 'Any')], ['7', t('近7天', '7 days')], ['30', t('近30天', '30 days')], ['90', t('近90天', '90 days')], ['custom', t('自定义', 'Custom')]];
    function timeLabel(value) {
        if (value.preset === 'custom') {
            const format = date => zh() ? date : date.replace(/^(....)-(..)-(..)$/, '$2/$3/$1');
            return format(value.start) + ' — ' + format(value.end);
        }
        const extra = { today: t('今天', 'Today'), yesterday: t('昨天', 'Yesterday'), year: t('今年', 'This year') };
        return presets().find(([id]) => id === value.preset)?.[1] || extra[value.preset] || value.preset;
    }
    const metricPeriod = value => value.preset === 'all' ? t('累计', 'Lifetime') : timeLabel(value);
    const withPeriod = (label, period) => zh() ? `${label}（${period}）` : `${label} (${period})`;
    function dateLabel(key, label) {
        const value = state('bookmark')[key];
        return mode() === 'bookmark' ? withPeriod(label, timeLabel(value)) : label;
    }
    function conditions() {
        const s = state();
        const labels = [];
        if (s.onlyPinned) labels.push(['onlyPinned', t('仅置顶', 'Pinned only')]);
        if (mode() === 'bookmark') {
            if (s.created.preset !== 'all') labels.push(['created', `${t('创建', 'Created')}: ${timeLabel(s.created)}`]);
            if (s.visited.preset !== 'all') labels.push(['visited', `${t('最近访问', 'Last visited')}: ${timeLabel(s.visited)}`]);
            if (filtersMetric(s.counted)) labels.push(['counted', countLabel()]);
            for (const key of ['wakes', 'activeTime']) if (filtersMetric(s[key])) labels.push([key, metricLabel(key)]);
        }
        if (mode() === 'structure') {
            if (s.contentOldest.preset !== 'all') labels.push(['contentOldest', `${t('最早内容', 'Oldest content')}: ${timeLabel(s.contentOldest)}`]);
            if (s.contentNewest.preset !== 'all') labels.push(['contentNewest', `${t('最新内容', 'Newest content')}: ${timeLabel(s.contentNewest)}`]);
        }
        return labels;
    }
    function buttonHtml() {
        const count = conditions().length + (ui().areaSearchScope ? 1 : 0);
        const label = t('筛选', 'Filter') + (count ? ` (${count})` : '');
        const expanded = String(!!popover && !popover.hidden);
        return `<button type="button" class="canvas-search-filter-btn${count ? ' active' : ''}" data-tooltip="${label}" aria-label="${label}" aria-haspopup="dialog" aria-expanded="${expanded}" aria-controls="canvasSearchFilterPopover"><i class="fas fa-filter" aria-hidden="true"></i></button>`;
    }
    function chipsHtml() {
        const labels = conditions();
        if (!labels.length) return '';
        return `<div class="canvas-search-filter-chips">${labels.map(([key, label]) => `<button type="button" data-clear-search-filter="${key}" aria-label="${esc(t('移除', 'Remove') + ' ' + label)}">${esc(label)} <span aria-hidden="true">×</span></button>`).join('')}</div>`;
    }
    function syncButtons() {
        const count = conditions().length + (ui().areaSearchScope ? 1 : 0);
        const label = t('筛选', 'Filter') + (count ? ` (${count})` : '');
        document.querySelectorAll('.canvas-search-filter-btn').forEach(btn => {
            btn.setAttribute('aria-expanded', String(!!popover && !popover.hidden));
            btn.setAttribute('aria-label', label);
            btn.setAttribute('data-tooltip', label);
            btn.classList.toggle('active', count > 0);
        });
    }
    function close(restore = false) {
        if (!popover || popover.hidden) return;
        popover.hidden = true;
        drafts.clear();
        scopeDraft = null;
        syncButtons();
        if (restore) (document.querySelector('.canvas-search-filter-btn') || trigger)?.focus();
    }
    function position() {
        if (!popover || popover.hidden) return;
        const anchor = document.querySelector('.canvas-search-filter-btn') || trigger;
        if (!anchor || !anchor.isConnected) { close(); return; }
        const r = anchor.getBoundingClientRect();
        const width = Math.min(mode() === 'bookmark' ? 320 : 344, Math.max(0, global.innerWidth - 20));
        popover.style.width = `${width}px`;
        popover.style.maxHeight = `${Math.max(0, global.innerHeight - 16)}px`;
        const height = popover.offsetHeight;
        const below = global.innerHeight - r.bottom - 8;
        const above = r.top - 8;
        const top = below >= height || below >= above ? r.bottom + 6 : r.top - height - 6;
        popover.style.left = `${Math.max(8, Math.min(r.right - width, global.innerWidth - width - 8))}px`;
        popover.style.top = `${Math.max(8, Math.min(top, global.innerHeight - height - 8))}px`;
    }
    function reposition() {
        if (!popover || popover.hidden) return;
        if (positionFrame !== null) global.cancelAnimationFrame(positionFrame);
        positionFrame = global.requestAnimationFrame(() => { positionFrame = null; position(); });
    }
    const localDateValue = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const draftKey = key => `${mode()}:${key}`;
    function buildSideDraft(stored, isEnd, today) {
        const initial = stored || (isEnd ? localDateValue(today) : '');
        const parts = initial ? initial.split('-') : [String(today.getFullYear()), '', ''];
        return { year: parts[0], month: parts[1], day: parts[2], value: initial };
    }
    function setPeriod(key, value) {
        const s = state();
        s[key] = metricKeys.includes(key) ? { ...value, statsOnly: !filtersMetric(s[key]) } : value;
        drafts.delete(draftKey(key));
    }
    function ensureDraft(key) {
        const dk = draftKey(key);
        if (!drafts.has(dk)) {
            const today = new Date();
            const v = state()[key] || {};
            drafts.set(dk, { start: buildSideDraft(v.start, false, today), end: buildSideDraft(v.end, true, today) });
        }
        return drafts.get(dk);
    }
    function dateEditor(key, name, stored, sideDraft) {
        const today = new Date();
        const side = sideDraft || buildSideDraft(stored, name === 'end', today);
        const initial = side.value;
        const values = { year: side.year, month: side.month, day: side.day };
        const labels = { year: t('年', 'Year'), month: t('月', 'Month'), day: t('日', 'Day') };
        const order = zh() ? ['year', 'month', 'day'] : ['month', 'day', 'year'];
        const label = name === 'start' ? t('开始日期', 'Start date') : t('结束日期（含当天）', 'End date (inclusive)');
        return `<fieldset class="canvas-search-date-editor" data-date-name="${name}"><legend>${label}</legend><input type="hidden" name="${name}" value="${esc(initial)}"><div class="canvas-search-date-parts" lang="${zh() ? 'zh-CN' : 'en-US'}">${order.map(part => `<label class="canvas-search-date-part is-${part}" for="filter-${key}-${name}-${part}"><span>${labels[part]}</span><input type="text" class="canvas-temp-custom-input" inputmode="numeric" autocomplete="off" name="${name}-${part}" id="filter-${key}-${name}-${part}" data-date-part="${part}" maxlength="${part === 'year' ? 4 : 2}" pattern="[0-9]{${part === 'year' ? '4' : '1,2'}}" placeholder="${zh() ? labels[part] : part === 'year' ? 'YYYY' : part === 'month' ? 'MM' : 'DD'}" value="${esc(values[part])}" required aria-describedby="filter-${key}-error"></label>`).join('')}</div></fieldset>`;
    }
    function syncDateEditor(input) {
        const editor = input.closest('[data-date-name]');
        const form = input.closest('[data-time-form]');
        if (!editor) return;
        const parts = {};
        editor.querySelectorAll('[data-date-part]').forEach(field => { parts[field.dataset.datePart] = field.value.trim(); });
        const complete = /^\d{4}$/.test(parts.year) && /^\d{1,2}$/.test(parts.month) && /^\d{1,2}$/.test(parts.day);
        const value = complete ? `${parts.year}-${parts.month.padStart(2, '0')}-${parts.day.padStart(2, '0')}` : '';
        editor.querySelector('input[type="hidden"]').value = value;
        const draft = form && drafts.get(draftKey(form.dataset.timeForm));
        if (draft && draft[editor.dataset.dateName]) {
            Object.assign(draft[editor.dataset.dateName], { year: parts.year, month: parts.month, day: parts.day, value });
        }
    }
    function renderPopover() {
        if (!popover) return;
        const s = state();
        popover.dataset.mode = mode();
        const icon = name => `<i class="fas fa-${name}" aria-hidden="true"></i>`;
        const divider = mode() === 'bookmark' ? '' : '<div class="canvas-temp-bubble-divider" aria-hidden="true"></div>';

        const timeGroup = (key, label, glyph) => {
            const value = s[key];
            const metric = metricKeys.includes(key);
            const positive = metric && value.preset !== 'all'
                ? ` <label class="canvas-metric-positive"><input type="checkbox" data-positive="${key}"${filtersMetric(value) ? ' checked' : ''}> ${t('仅显示非零项', 'Nonzero only')}</label>` : '';
            const draft = drafts.get(draftKey(key));
            const edit = !!draft;
            const activeId = edit ? 'custom' : value.preset;
            return `<fieldset class="canvas-search-filter-time"><legend id="filter-${key}-legend"><span>${mode() === 'bookmark' ? '' : icon(glyph)} ${label}</span>${positive}</legend><div class="canvas-search-filter-presets" role="radiogroup" aria-labelledby="filter-${key}-legend">${presets().map(([id, text]) => {
                const checked = activeId === id;
                return `<button type="button" role="radio" aria-checked="${checked}" tabindex="${checked ? '0' : '-1'}" class="canvas-temp-bubble-chip${checked ? ' active' : ''}" data-time-key="${key}" data-preset="${id}">${esc(metric && id === 'all' ? t('累计', 'Lifetime') : text)}</button>`;
            }).join('')}</div>${edit ? `<form class="canvas-search-filter-dates" data-time-form="${key}" aria-label="${label} ${t('自定义日期', 'custom dates')}" novalidate>
                <div class="canvas-search-filter-date-fields">${dateEditor(key, 'start', value.start, draft.start)}${dateEditor(key, 'end', value.end, draft.end)}</div>
                <p id="filter-${key}-error" role="alert" class="canvas-search-filter-error"></p><div class="canvas-search-filter-date-actions"><button class="canvas-temp-custom-confirm-btn" type="submit">${t('应用', 'Apply')}</button><button class="canvas-export-op-btn" type="button" data-filter-action="cancel">${t('取消', 'Cancel')}</button></div></form>` : value.preset === 'custom' ? `<p class="canvas-search-filter-date-summary">${esc(timeLabel(value))}</p>` : ''}</fieldset>`;
        };
        const timeHeading = `<div class="canvas-search-filter-section-title">${t('时间', 'Time')}</div>`;
        const bookmarkBody = mode() === 'bookmark' ? `${timeHeading}${timeGroup('created', t('创建时间', 'Created'), 'calendar-plus')}${timeGroup('visited', t('最近访问', 'Last visited'), 'history')}<div class="canvas-search-filter-section-title">${t('使用统计', 'Usage statistics')}</div>${timeGroup('counted', t('访问次数', 'Visit count'), 'chart-bar')}${timeGroup('wakes', t('唤醒次数', 'Wakes'), 'bolt')}${timeGroup('activeTime', t('综合时长', 'Composite time'), 'clock')}` : mode() === 'structure' ? `${timeHeading}${timeGroup('contentOldest', t('最早内容创建', 'Oldest content created'), 'calendar-plus')}${timeGroup('contentNewest', t('最新内容创建', 'Newest content created'), 'calendar-check')}` : '';
        const directory = global.CanvasSidebarDirectory;
        const anchorOptions = (slots, kind) => (Array.isArray(slots) ? slots : []).map((slot, index) => {
            if (!slot) return '';
            const fallback = kind === 'manual' ? t(`槽位 ${index + 1}`, `Slot ${index + 1}`) : t(`临时槽位 ${index + 1}`, `Temp slot ${index + 1}`);
            const optionValue = `${kind}:${index}`;
            return `<option value="${optionValue}" data-anchor-snapshot="${esc(JSON.stringify(slot))}">${esc(String(slot.name || '').trim() || fallback)}</option>`;
        }).join('');
        const manualOptions = anchorOptions(directory?.getManualAnchorSlots?.(), 'manual');
        const tempOptions = anchorOptions(directory?.getTempAnchorSlots?.(), 'temp');
        const currentScope = ui().areaSearchScope || (typeof getActiveFullscreenSearchScopeForFiltering === 'function' ? getActiveFullscreenSearchScopeForFiltering() : null);
        const currentLabel = currentScope ? (currentScope.label || (currentScope.source === 'fullscreen' ? t('当前全屏卡片', 'Fullscreen card') : t('局部范围', 'Local area'))) : '';
        const isViewport = currentScope?.id === 'current-viewport';
        const hasAnchors = !!(manualOptions || tempOptions);
        const selectedSpace = scopeDraft ? 'custom' : !currentScope ? 'all' : isViewport ? 'viewport' : 'custom';
        const spatialBody = `<div class="canvas-search-filter-section-title" id="canvas-search-space-title">${t('空间', 'Space')}</div>
            <div class="canvas-search-filter-presets canvas-search-filter-scope-presets" role="radiogroup" aria-labelledby="canvas-search-space-title">${[['all', t('全部', 'All')], ['viewport', t('当前视野', 'Current viewport')], ['custom', t('自定义', 'Custom')]].map(([id, label]) => {
                const checked = selectedSpace === id;
                return `<button type="button" role="radio" aria-checked="${checked}" tabindex="${checked ? '0' : '-1'}" class="canvas-temp-bubble-chip${checked ? ' active' : ''}" data-space-preset="${id}">${esc(label)}</button>`;
            }).join('')}</div>
            ${scopeDraft ? `<div class="canvas-search-filter-dates canvas-search-filter-scope-editor"><label for="canvas-search-filter-anchor">${t('锚点', 'Anchor')}</label><select id="canvas-search-filter-anchor" name="anchorScope" aria-describedby="canvas-search-scope-error"${hasAnchors ? '' : ' disabled'}><option value="">${hasAnchors ? t('选择锚点', 'Choose an anchor') : t('暂无锚点', 'No anchors')}</option>${manualOptions ? `<optgroup label="${t('手动锚点', 'Manual anchors')}">${manualOptions}</optgroup>` : ''}${tempOptions ? `<optgroup label="${t('临时锚点', 'Temporary anchors')}">${tempOptions}</optgroup>` : ''}</select></div>` : currentScope && !isViewport ? `<div class="canvas-search-filter-scope-status" role="status" title="${esc(currentLabel)}">${esc(currentLabel)}</div>` : ''}<p id="canvas-search-scope-error" class="canvas-search-filter-error" role="alert" data-scope-error></p>`;
        const helpTitle = t('筛选说明', 'About filters');
        const helpText = mode() === 'bookmark'
            ? t('使用统计默认显示近30天。只有勾选“仅显示非零项”才会按该指标过滤结果。多项条件同时生效。<br>表格视图中，<u>点击表头可排序</u>。', 'Usage statistics default to 30 days. Select Nonzero only to filter by a metric. All selected conditions must match.<br>In table view, <u>click a column header to sort</u>.')
            : mode() === 'structure'
                ? t('空间、置顶和时间条件可组合使用。<br>最早／最新内容时间取自卡片内书签和文件夹的创建时间，不代表卡片本身的创建时间。<br>表格视图中，<u>点击表头可排序</u>。', 'Space, pinned status, and time conditions can be combined.<br>Oldest and newest content dates come from bookmarks and folders in the card, not the card creation date.<br>In table view, <u>click a column header to sort</u>.')
                : t('空间和置顶条件可组合使用。<br>表格视图中，<u>点击表头可排序</u>。', 'Space and pinned conditions can be combined.<br>In table view, <u>click a column header to sort</u>.');
        const modeLabel = mode() === 'bookmark' ? t('书签', 'Bookmarks') : mode() === 'structure' ? t('卡片', 'Cards') : t('说明', 'Descriptions');
        popover.innerHTML = `<header class="canvas-temp-bubble-header"><div class="canvas-temp-bubble-header-left"><span class="canvas-temp-bubble-icon">${icon('filter')}</span><span class="canvas-temp-bubble-title" id="canvas-search-filter-title">${modeLabel} · ${t('筛选', 'Filter')}</span><button type="button" class="canvas-temp-bubble-help-btn" data-filter-action="help" title="${helpTitle}" aria-label="${helpTitle}" aria-expanded="false" aria-controls="canvas-search-time-help">${icon('question-circle')}</button></div><div class="canvas-temp-bubble-header-right"><button type="button" class="canvas-search-filter-reset" data-filter-action="reset" title="${t('重置当前模式筛选', 'Reset this mode')}">${t('重置', 'Reset')}</button><button type="button" class="canvas-temp-bubble-close-btn" data-filter-action="close" aria-label="${t('关闭', 'Close')}" title="${t('关闭 (Esc)', 'Close (Esc)')}">${icon('times')}</button></div></header>${divider}
            <div class="canvas-search-filter-body"><p id="canvas-search-time-help" hidden>${helpText}</p><search aria-labelledby="canvas-search-filter-title">${spatialBody}<div class="canvas-temp-bubble-action-row"><span class="canvas-search-filter-row-label">${icon('thumbtack')} ${t('置顶', 'Pinned')}</span><label class="canvas-temp-bubble-chip canvas-search-filter-choice canvas-search-filter-pin${s.onlyPinned ? ' active' : ''}"><input type="checkbox" name="onlyPinned"${s.onlyPinned ? ' checked' : ''}><span>${icon('check')} ${t('仅置顶', 'Pinned only')}</span></label></div>${bookmarkBody}</search></div>`;
        position();
    }
    function open(button) {
        if (popover && !popover.hidden) { close(true); return; }
        if (typeof hideTempSectionBubble === 'function') hideTempSectionBubble(true);
        if (typeof hideSearchExportConfigPopover === 'function') hideSearchExportConfigPopover();
        trigger = button;
        drafts.clear();
        scopeDraft = null;
        if (!popover) {
            popover = document.createElement('section');
            popover.id = 'canvasSearchFilterPopover';
            popover.className = 'canvas-search-filter-popover';
            popover.setAttribute('role', 'dialog');
            popover.setAttribute('aria-labelledby', 'canvas-search-filter-title');
            document.body.appendChild(popover);
            popover.addEventListener('change', onChange);
            popover.addEventListener('click', onPopoverClick);
            popover.addEventListener('submit', onSubmit);
            popover.addEventListener('keydown', event => {
                const radio = event.target.closest('[role="radio"]');
                const group = radio && radio.closest('[role="radiogroup"]');
                if (!group || !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
                event.preventDefault();
                const radios = Array.from(group.querySelectorAll('[role="radio"]'));
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
                const next = radios[(radios.indexOf(radio) + step + radios.length) % radios.length];
                if (!next) return;
                if (next.dataset.spacePreset) {
                    chooseSpacePreset(next.dataset.spacePreset, false);
                    return;
                }
                const key = next.dataset.timeKey, preset = next.dataset.preset;
                if (preset === 'custom') {
                    ensureDraft(key);
                    renderPopover();
                } else {
                    setPeriod(key, { preset });
                    changed();
                    renderPopover();
                }
                popover.querySelector(`[data-time-key="${key}"][data-preset="${preset}"]`)?.focus();
            });
            popover.addEventListener('input', event => {
                if (!event.target.dataset.datePart) return;
                syncDateEditor(event.target);
                event.target.form.querySelectorAll('[data-date-part]').forEach(field => { field.setCustomValidity(''); field.removeAttribute('aria-invalid'); });
                event.target.form.querySelector('[role="alert"]').textContent = '';
            });
        }
        popover.hidden = false;
        renderPopover();
        syncButtons();
        (popover.querySelector('input:not(:disabled):not([type="hidden"])') || popover.querySelector('button'))?.focus();
    }
    function onChange(event) {
        const input = event.target;
        const s = state();
        if (input.name === 'anchorScope') {
            if (!input.value) return;
            const { kind, index, slot } = getAnchorSelection(input.value);
            const directory = global.CanvasSidebarDirectory;
            const unchanged = slot && input.selectedOptions[0]?.dataset.anchorSnapshot === JSON.stringify(slot);
            const scope = unchanged && directory?.buildAnchorViewportSearchScope?.(slot, index, kind === 'temp');
            if (!scope || !directory?.activateViewportSearchScope) {
                renderPopover();
                popover.querySelector('[data-scope-error]').textContent = t('该锚点已变化或不可用，请重新选择。', 'This anchor changed or is unavailable. Choose again.');
                const updated = popover.querySelector('[name="anchorScope"]');
                updated?.setAttribute('aria-invalid', 'true');
                (updated?.disabled ? popover.querySelector('[data-space-preset="custom"]') : updated)?.focus();
                return;
            }
            directory.activateViewportSearchScope(scope, { silent: true });
            scopeDraft = null;
            renderPopover();
            syncButtons();
            popover.querySelector('[data-space-preset="custom"]')?.focus();
            return;
        }
        if (metricKeys.includes(input.dataset.positive)) {
            s[input.dataset.positive].statsOnly = !input.checked;
            changed();
            return;
        }
        if (input.name !== 'onlyPinned') return;
        if (input.name === 'onlyPinned') s.onlyPinned = input.checked;
        else s[input.name] = input.value;
        changed();
        renderPopover();
        popover.querySelector(`[name="${input.name}"]${input.type === 'radio' ? ':checked' : ''}`)?.focus();
    }
    function getAnchorSelection(value) {
        const match = /^(manual|temp):(\d+)$/.exec(value || '');
        if (!match) return {};
        const kind = match[1], index = Number(match[2]);
        const directory = global.CanvasSidebarDirectory;
        const slots = kind === 'manual' ? directory?.getManualAnchorSlots?.() : directory?.getTempAnchorSlots?.();
        return { kind, index, slot: slots?.[index] };
    }
    function chooseSpacePreset(preset, focusEditor = true) {
        if (preset === 'custom') {
            scopeDraft = scopeDraft || {};
        } else if (preset === 'viewport') {
            const directory = global.CanvasSidebarDirectory;
            const scope = directory?.buildCurrentViewportSearchScope?.();
            if (!scope || !directory?.activateViewportSearchScope) {
                popover.querySelector('[data-scope-error]').textContent = t('当前画布视野不可用，请先打开画布。', 'Canvas viewport unavailable. Open the canvas first.');
                return;
            }
            directory.activateViewportSearchScope(scope, { silent: true });
            scopeDraft = null;
        } else if (preset === 'all') {
            const fullscreenScope = typeof getActiveFullscreenSearchScopeForFiltering === 'function' ? getActiveFullscreenSearchScopeForFiltering() : null;
            if ((ui().areaSearchScope || fullscreenScope) && typeof global.exitAreaSearch === 'function') global.exitAreaSearch();
            scopeDraft = null;
        } else return;
        renderPopover();
        syncButtons();
        if (preset === 'custom' && focusEditor) (popover.querySelector('[name="anchorScope"]:not(:disabled)') || popover.querySelector('[data-space-preset="custom"]'))?.focus();
        else popover.querySelector(`[data-space-preset="${preset}"]`)?.focus();
    }
    function onPopoverClick(event) {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.dataset.spacePreset) { chooseSpacePreset(button.dataset.spacePreset); return; }
        if (button.dataset.preset) {
            const key = button.dataset.timeKey;
            if (button.dataset.preset === 'custom') { ensureDraft(key); renderPopover(); popover.querySelector(`[data-time-form="${key}"] [data-date-name="start"] [data-date-part="month"]`)?.focus(); return; }
            setPeriod(key, { preset: button.dataset.preset });
            changed();
            renderPopover();
            popover.querySelector(`[data-time-key="${key}"][data-preset="${button.dataset.preset}"]`)?.focus();
        }
        const action = button.dataset.filterAction;
        if (action === 'close') close(true);
        if (action === 'cancel') {
            const key = button.closest('[data-time-form]')?.dataset.timeForm;
            if (key) drafts.delete(draftKey(key));
            renderPopover();
            if (key) popover.querySelector(`[data-time-key="${key}"][data-preset="custom"]`)?.focus();
        }
        if (action === 'reset') { Object.assign(state(), { onlyPinned: false, created: { preset: 'all' }, visited: { preset: 'all' }, ...metricDefaults(), contentOldest: { preset: 'all' }, contentNewest: { preset: 'all' } }); drafts.clear(); scopeDraft = null; changed(); renderPopover(); popover.querySelector('[data-filter-action="reset"]')?.focus(); }
        if (action === 'help') {
            const help = popover.querySelector('#canvas-search-time-help');
            help.hidden = !help.hidden;
            button.setAttribute('aria-expanded', String(!help.hidden));
            button.classList.toggle('active', !help.hidden);
            position();
        }
    }
    function onSubmit(event) {
        event.preventDefault();
        const form = event.target;
        const key = form.dataset.timeForm;
        if (!key) return;
        const start = form.elements.start, end = form.elements.end;
        const value = { preset: 'custom', start: start.value, end: end.value };
        try { range(value); } catch (_) {
            const name = !parseDate(start.value) ? 'start' : 'end';
            const fields = Array.from(form.querySelectorAll(`[data-date-name="${name}"] [data-date-part]`));
            const invalid = fields.find(field => !field.value || !field.checkValidity()) || fields.find(field => field.dataset.datePart === 'day') || fields[0];
            const message = t('请填写有效的起止日期，开始日期不能晚于结束日期。', 'Enter valid dates with the start on or before the end.');
            invalid.setCustomValidity(message);
            invalid.setAttribute('aria-invalid', 'true');
            form.querySelector('[role="alert"]').textContent = message;
            invalid.focus();
            return;
        }
        setPeriod(key, value);
        changed();
        renderPopover();
        popover.querySelector(`[data-time-key="${key}"][data-preset="custom"]`)?.focus();
    }
    function tableSort() {
        const s = state('bookmark');
        if (s.sort === 'default') return [];
        // Tabulator replaces descriptor.column with its own Column object,
        // which refers back to initialSort. Never lend it our state objects.
        return (s.tableSorters || [{ column: s.sort === 'table' ? s.tableField : s.sort, dir: s.dir }])
            .map(sorter => ({ column: sorter.column, dir: sorter.dir }));
    }
    function setTitleSort(direction) {
        if (mode() !== 'bookmark') return;
        const s = state('bookmark');
        const existing = tableSort().filter(sorter => sorter.column !== 'title');
        const next = direction === 'asc' || direction === 'desc'
            ? [{ column: 'title', dir: direction }]
            : existing;
        s.sort = next.length ? 'table' : 'default';
        s.tableField = next.length ? next[0].column : null;
        s.dir = next.length ? next[0].dir : 'desc';
        s.tableSorters = next.length ? next : null;
        s.manualSort = !!next.length;
        s.commandSort = false;
        s.savedSort = null;
        changed({ clearSelection: false });
    }
    function syncTable(table) {
        if (mode() !== 'bookmark' || !table) return;
        const desired = tableSort();
        const current = (table.getSorters() || []).map(s => ({ column: s.field, dir: s.dir }));
        if (JSON.stringify(current) === JSON.stringify(desired)) return;
        desired.length ? table.setSort(desired) : table.clearSort();
    }
    function bindTable(table, container) {
        if (!container) return;
        if (container._searchFilterSortHandler) {
            container.removeEventListener('click', container._searchFilterSortHandler, true);
            container.removeEventListener('keydown', container._searchFilterSortHandler, true);
        }
        // Data replacement also emits sorting events. Only a header gesture is
        // an instruction to change shared search ordering.
        const handleHeader = event => {
            if (event.target.closest('.canvas-search-title-settings-btn')) return;
            const header = event.target.closest('.tabulator-col.tabulator-sortable');
            if (!header || (event.type === 'keydown' && !['Enter', ' '].includes(event.key))) return;
            global.setTimeout(() => {
                if (mode() !== 'bookmark' || (typeof canvasSearchTabulatorInstance !== 'undefined' && table !== canvasSearchTabulatorInstance)) return;
                const sorters = table.getSorters() || [];
                const first = sorters[0];
                const s = state('bookmark');
                const field = first && (first.field || (typeof first.column === 'string' ? first.column : first.column?.getField?.()));
                const next = ['visitCount', 'lastVisitTime', 'dateAdded', 'wakeCount', 'activeTime'].includes(field) ? field : first ? 'table' : 'default';
                const descriptors = sorters.map(sorter => ({ column: sorter.field || (typeof sorter.column === 'string' ? sorter.column : sorter.column?.getField?.()), dir: sorter.dir })).filter(sorter => sorter.column);
                if (JSON.stringify(tableSort()) === JSON.stringify(descriptors)) return;
                s.tableSorters = descriptors.length ? descriptors : null;
                s.sort = next; s.dir = first?.dir || 'desc'; s.tableField = field; s.commandSort = false; s.savedSort = null; s.manualSort = !!first;
                changed({ clearSelection: false });
            }, 0);
        };
        container._searchFilterSortHandler = handleHeader;
        container.addEventListener('click', handleHeader, true);
        container.addEventListener('keydown', handleHeader, true);
    }
    document.addEventListener('click', event => {
        const button = event.target.closest('.canvas-search-filter-btn');
        if (button) { event.preventDefault(); event.stopPropagation(); open(button); return; }
        const clear = event.target.closest('[data-clear-search-filter]');
        if (clear) {
            const allChips = Array.from(document.querySelectorAll('[data-clear-search-filter]'));
            const index = Math.max(0, allChips.indexOf(clear));
            const key = clear.dataset.clearSearchFilter;
            if (metricKeys.includes(key)) state()[key].statsOnly = true;
            else state()[key] = key === 'onlyPinned' ? false : { preset: 'all' };
            drafts.delete(draftKey(key));
            changed();
            if (popover && !popover.hidden) renderPopover();
            const panel = typeof getSearchResultsPanel === 'function' ? getSearchResultsPanel() : null;
            if (!panel || panel.classList.contains('visible')) {
                const remaining = document.querySelectorAll('[data-clear-search-filter]');
                (remaining[Math.min(index, remaining.length - 1)] || document.querySelector('.canvas-search-filter-btn') || document.getElementById('searchInput'))?.focus();
            } else {
                document.getElementById('searchInput')?.focus();
            }
            return;
        }
        if (popover && !popover.hidden && !popover.contains(event.target)) close();
    }, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Tab' && popover && !popover.hidden && popover.contains(document.activeElement)) {
            const focusables = Array.from(popover.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([type="hidden"]), select:not([disabled])')).filter(el => !el.closest('[hidden]'));
            if (focusables.length) {
                const first = focusables[0], last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); return; }
                if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); return; }
            }
        }
        if (event.key === 'Escape' && popover && !popover.hidden && (popover.contains(document.activeElement) || document.activeElement?.closest?.('.canvas-search-filter-btn') || !document.activeElement || document.activeElement === document.body)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            close(true);
        }
        if (event.isComposing && event.key === 'Enter' && popover?.contains(event.target)) event.stopImmediatePropagation();
    }, true);
    global.addEventListener('resize', reposition);
    global.addEventListener('scroll', reposition, true);
    global.CanvasSearchFilters = { dateLabel, metricOptions, metricLabel, state, active, syncCommand, statsErrorMessage, reposition, countBounds, countIndex, statsReady, prepareStats, countLabel, countRange, range, inRange, signature, needsStats, begin, filterIndex, domainIndex, domainLocations, pruneTree, prunePayload, snapshot, locationAllowed, sortResults, compare, buttonHtml, chipsHtml, close, changed, scheduleRefresh, tableSort, setTitleSort, syncTable, bindTable };
})(window);
