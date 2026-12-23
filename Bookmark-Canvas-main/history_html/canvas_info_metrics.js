/* Information-view columns decorate the live bookmark tree only while it is open. */
(function (root) {
    'use strict';
    let settingsSequence = 0;
    let scrollSequence = 0;
    let controlSequence = 0;

    const trendColors = Object.freeze({ visits: '#5185ec', wakes: '#ee9147', activeTime: '#19aa91' });
    const highlightKeys = Object.keys(trendColors);
    const tierKeys = ['warm', 'strong', 'deep', 'deepest', 'extra', 'maximum'];
    const maxTiers = 12;
    const thresholdsByMetric = {
        visits: [10, 30, 100, 300, 600, 1200, 3000, 6000],
        wakes: [5, 20, 50, 100, 200, 500, 2000, 8000],
        activeTime: [30, 60, 120, 300, 600, 1800, 6000, 18000] // minutes
    };
    const legacyThresholds = {
        visits: [10, 50, 100, 150, 200, 300],
        wakes: [5, 20, 50],
        activeTime: [30, 60, 120]
    };
    const colorSettingsKey = 'canvasInfoOverviewVisitColors';

    // On light surfaces, deepen the high end through saturation and hue
    // as well as luminance so the three columns keep their distinct colors.
    const numberStops = {
        light: {
            visits: ['#336ca8', '#0b4ed2', '#0328b6'],
            wakes: ['#9c5a00', '#a43800', '#8e2600'],
            activeTime: ['#307476', '#006a5a', '#005446']
        },
        dark: {
            visits: ['#d6ebff', '#77c0ff', '#278cff'],
            wakes: ['#ffe9c7', '#ffab49', '#ff5900'],
            activeTime: ['#bbffed', '#49dabc', '#00a083']
        }
    };

    function numberPalette(key, tiers) {
        const dark = document.documentElement.dataset.theme === 'dark';
        const stops = (dark ? numberStops.dark : numberStops.light)[key]
            .map(color => color.slice(1).match(/../g).map(hex => parseInt(hex, 16)));
        const sorted = tiers.slice().sort((a, b) => a.threshold - b.threshold);
        return Object.fromEntries(sorted.map((tier, index) => {
            const position = sorted.length === 1 ? 1 : 2 * index / (sorted.length - 1);
            const segment = position < 1 ? 0 : 1;
            const amount = position - segment;
            const shade = '#' + stops[segment].map((channel, i) =>
                Math.round(channel + (stops[segment + 1][i] - channel) * amount).toString(16).padStart(2, '0')
            ).join('');
            return [tier.threshold, shade];
        }));
    }

    function defaultLevels(key, thresholds = thresholdsByMetric[key]) {
        return thresholds.map((threshold, index) => ({
            threshold, color: null, defaultKey: tierKeys[Math.round(index * (tierKeys.length - 1) / (thresholds.length - 1))]
        }));
    }

    function matchesLevels(levels, thresholds) {
        return levels.length === thresholds.length &&
            levels.every((tier, i) => tier.threshold === thresholds[i] && tier.color === null);
    }

    function validLevels(levels) {
        return Array.isArray(levels) && levels.length > 0 && levels.length <= maxTiers &&
            levels.every(tier => tier && Number.isInteger(tier.threshold) && tier.threshold >= 1 && tier.threshold <= 1000000000 &&
                (tier.color === null || /^#[\da-f]{6}$/i.test(tier.color)) && tierKeys.includes(tier.defaultKey)) &&
            new Set(levels.map(tier => tier.threshold)).size === levels.length;
    }

    function loadHighlights() {
        let stored;
        try { stored = JSON.parse(root.localStorage.getItem(colorSettingsKey)); } catch (_) { }
        const result = { created: { enabled: true }, visited: { enabled: true } };
        for (const key of highlightKeys) result[key] = { enabled: true, tiers: defaultLevels(key) };
        if (!stored) return result;
        if (stored.version === 4 || stored.version === 5) {
            for (const [key, config] of Object.entries(result)) {
                const saved = stored.highlights?.[key];
                if (typeof saved?.enabled === 'boolean') config.enabled = saved.enabled;
                if (!config.tiers || !validLevels(saved?.tiers)) continue;
                if (stored.version === 4 && matchesLevels(saved.tiers, legacyThresholds[key])) {
                    config.previousTiers = saved.tiers;
                } else {
                    config.tiers = saved.tiers;
                    if (validLevels(saved.previousTiers)) config.previousTiers = saved.previousTiers;
                }
            }
            return result;
        }

        // The old selector chose which levels to edit. Only the master switch
        // recorded an explicit opt-out. Keep custom levels on their original metric.
        const target = highlightKeys.includes(stored.target) ? stored.target : 'visits';
        for (const key of highlightKeys) result[key].enabled = stored.enabled !== false;
        if (!validLevels(stored.tiers)) return result;
        const defaults = defaultLevels('visits', legacyThresholds.visits);
        const tiers = stored.tiers;
        if (matchesLevels(tiers, legacyThresholds.visits)) {
            result[target].previousTiers = tiers;
            return result;
        }
        if ((!stored.version || stored.version < 3) && [2, 4].includes(tiers.length) &&
            tiers.every((tier, i) => tier.threshold === defaults[i].threshold && tier.defaultKey === defaults[i].defaultKey && tier.color === null)) return result;
        if (!stored.version) {
            tiers.slice().sort((a, b) => a.threshold - b.threshold).forEach((tier, index) => {
                tier.defaultKey = tierKeys[Math.min(index, tierKeys.length - 1)];
            });
        }
        if (!stored.version || stored.version < 3) {
            defaults.slice(3).forEach(tier => {
                if (tiers.length < maxTiers && !tiers.some(existing => existing.threshold === tier.threshold)) tiers.push(tier);
            });
            tiers.sort((a, b) => a.threshold - b.threshold);
        }
        result[target].tiers = tiers;
        return result;
    }

    let pendingTrends = null;
    // Dynamic imports share the page's module cache with an immediate click.
    // Warming the code must never start a history or tracking query.
    function warmTrends(signal) {
        if (!root.requestIdleCallback || signal.aborted) return;
        let idle;
        function cancel() {
            if (idle !== undefined) root.cancelIdleCallback(idle);
            idle = undefined;
        }
        function schedule() {
            cancel();
            if (document.hidden) return;
            idle = root.requestIdleCallback(() => {
                idle = undefined;
                if (document.hidden || signal.aborted) return;
                document.removeEventListener('visibilitychange', schedule);
                Promise.all([import('./charts/bookmark_trends.js'), import('./vendor/echarts.min.js')])
                    .catch(() => {}); // A user-initiated open handles failures.
            });
        }
        document.addEventListener('visibilitychange', schedule, { signal });
        signal.addEventListener('abort', cancel, { once: true });
        schedule();
    }

    let returnTarget, returnTimer;
    function clearTrendReturn() {
        clearTimeout(returnTimer);
        returnTarget?.classList.remove('is-trend-return');
        returnTarget = null;
    }

    function markTrendReturn(target) {
        clearTrendReturn();
        if (!target?.isConnected) return;
        returnTarget = target;
        target.classList.add('is-trend-return');
        returnTimer = setTimeout(clearTrendReturn, 1000);
    }

    async function openTrends({ getReturnTarget, ...options }, trigger, ownerSignal) {
        if (document.querySelector('dialog.usage-trends[open]')) return;
        clearTrendReturn();
        pendingTrends?.abort();
        const request = new AbortController();
        pendingTrends = request;
        ownerSignal?.addEventListener('abort', () => request.abort(), { signal: request.signal });
        root.addEventListener('pagehide', () => request.abort(), { signal: request.signal });
        const cancel = event => {
            if (event.type === 'keydown') {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
            }
            request.abort();
        };
        const listener = { capture: true, signal: request.signal };
        root.addEventListener('pointerdown', cancel, listener);
        root.addEventListener('keydown', cancel, listener);
        try {
            const { openBookmarkTrends } = await import('./charts/bookmark_trends.js');
            if (request.signal.aborted || (trigger && !trigger.isConnected)) return;
            await openBookmarkTrends({
                ...options,
                onClose() {
                    if (!ownerSignal?.aborted) markTrendReturn(getReturnTarget ? getReturnTarget() : trigger);
                    options.onClose?.();
                }
            }, request.signal);
        } catch (error) {
            if (request.signal.aborted) return;
            console.error('[Bookmark trends]', error);
            root.showToast?.(options.lang === 'zh_CN' ? '无法打开使用趋势' : 'Could not open usage trends');
        } finally {
            request.abort();
            if (pendingTrends === request) pendingTrends = null;
        }
    }

    const overviewReaders = new Map();

    function readOverview(kind, id) {
        const reader = overviewReaders.get(kind + ':' + id);
        if (!reader) throw new Error('Open the information overview for this section first');
        return reader();
    }

    function attach(card) {
        if (!card || !card.querySelector('.bookmark-tree')) return () => {};
        const lifetime = new AbortController();
        warmTrends(lifetime.signal);
        const isEn = typeof currentLang !== 'undefined' && currentLang === 'en';
        const labels = isEn
            ? { created: 'Created', visited: 'Last visited', visits: 'Visits', wakes: 'Wakes', activeTime: 'Composite time', tree: 'Bookmarks', fields: 'Fields', pending: 'Loading', unknown: 'Unavailable', empty: 'No visits recorded', folder: 'Visits to bookmarks in this folder' }
            : { created: '创建时间', visited: '最近访问', visits: '访问次数', wakes: '唤醒次数', activeTime: '综合时长', tree: '书签树', fields: '字段', pending: '加载中', unknown: '暂无数据', empty: '暂无访问记录', folder: '文件夹内书签的访问次数' };
        const service = root.HistoryStatsService;
        let status = 'pending';
        let closed = false;
        let frame = 0;
        let midnightTimer = 0;
        const resizeCleanups = new Set();
        const settingsCleanups = new Set();
        const scrollControllers = new Map();
        let generation = 0;
        let savedTreeIndex = null;
        const metricKeys = ['counted', 'wakes', 'activeTime'];
        const timeKeys = ['created', 'visited', ...metricKeys];
        const timeSettings = Object.fromEntries(timeKeys.map(key => [key, { preset: '30' }]));
        function commonRange() {
            const first = timeSettings.created;
            return Object.values(timeSettings).every(value => value.preset === first.preset &&
                value.start === first.start && value.end === first.end) ? first : null;
        }
        function rangeText(key) {
            const { preset, start, end } = timeSettings[key];
            if (preset === 'custom') {
                const format = date => isEn ? date.replace(/^(....)-(..)-(..)$/, '$2/$3/$1') : date;
                return format(start) + ' – ' + format(end);
            }
            if (preset === 'all') return metricKeys.includes(key) ? (isEn ? 'Lifetime' : '累计') : (isEn ? 'Any' : '不限');
            return isEn ? preset + ' days' : '近' + preset + '天';
        }
        function showRange(badge) {
            const key = badge.dataset.rangeKey;
            const metric = metricKeys.includes(key);
            if (!metric && !highlights[key].enabled) {
                badge.textContent = '';
                badge.title = '';
                return;
            }
            const text = rangeText(key);
            badge.textContent = isEn ? `(${text})` : `（${text}）`;
            badge.title = metric || timeSettings[key].preset === 'all' ? text : (isEn ? 'Date highlight · ' : '日期高亮 · ') + text;
        }
        const highlights = loadHighlights();
        const palette = Object.fromEntries(highlightKeys.map(key => [key, numberPalette(key, highlights[key].tiers)]));
        let windowIndex = null;
        let metricsSnapshot = null;
        let windowStatus = 'pending';
        let windowRevision = 0;
        const metricUnavailable = { counted: false, wakes: false, activeTime: false };
        const enabled = { created: true, visited: true, visits: true, wakes: true, activeTime: true };
        const layoutKey = 'canvasInfoOverviewColumnLayout';
        const defaults = { order: ['created', 'visited', 'visits', 'wakes', 'activeTime', 'tree'], widths: { created: 106, visited: 106, visits: 72, wakes: 72, activeTime: 84, tree: 360 } };
        let storedLayout = null;
        try { storedLayout = JSON.parse(root.localStorage.getItem(layoutKey) || 'null'); } catch (_) { }
        const order = storedLayout && Array.isArray(storedLayout.order) && ['created', 'visited', 'visits', 'tree'].every(key => storedLayout.order.includes(key))
            ? [...new Set(storedLayout.order.filter(key => defaults.order.includes(key)))] : defaults.order.slice();
        let insert = order.indexOf('visits') + 1;
        for (const key of ['wakes', 'activeTime']) { if (!order.includes(key)) order.splice(insert, 0, key); insert = order.indexOf(key) + 1; }
        for (const key of Object.keys(enabled)) { if (typeof storedLayout?.enabled?.[key] === 'boolean') enabled[key] = storedLayout.enabled[key]; card.classList.toggle(`canvas-info-hide-${key}`, !enabled[key]); }
        const widths = { ...defaults.widths };
        defaults.order.forEach(key => {
            const value = Number(storedLayout && storedLayout.widths && storedLayout.widths[key]);
            if (Number.isFinite(value) && value >= (key === 'tree' ? 180 : 50) && value <= 1600) widths[key] = value;
        });
        const trees = new Set();
        const locale = isEn ? 'en-US' : 'zh-CN';
        const dateFormatter = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
        let appliedOrder = '';

        function saveLayout() {
            try { root.localStorage.setItem(layoutKey, JSON.stringify({ order, widths, enabled })); } catch (_) { }
        }

        function saveHighlight() {
            try { root.localStorage.setItem(colorSettingsKey, JSON.stringify({ version: 5, highlights })); } catch (_) { }
        }

        function applyLayout() {
            const before = order.slice(0, order.indexOf('tree')).reduce((sum, key) => sum + (enabled[key] ? widths[key] : 0), 0);
            const after = order.slice(order.indexOf('tree') + 1).reduce((sum, key) => sum + (enabled[key] ? widths[key] : 0), 0);
            card.style.setProperty('--canvas-info-before-width', `${before}px`);
            card.style.setProperty('--canvas-info-after-width', `${after}px`);
            card.style.setProperty('--canvas-info-tree-width', `${widths.tree}px`);
            order.forEach((key, index) => {
                card.style.setProperty(`--canvas-info-${key}-position`, String(index + 1));
                if (key !== 'tree') card.style.setProperty(`--canvas-info-${key}-size`, `${widths[key]}px`);
            });
            card.style.setProperty('--canvas-info-grid-template', order.map(key => `var(--canvas-info-${key}-width)`).join(' '));
            const signature = order.join(',');
            if (signature !== appliedOrder) {
                appliedOrder = signature;
                const focused = document.activeElement;
                card.querySelectorAll('.canvas-info-metrics-header .canvas-info-metrics-columns, .canvas-info-metrics').forEach(container => {
                    const parts = order.map(key => container.querySelector(`:scope > .canvas-info-metric-${key}`)).filter(Boolean);
                    parts.forEach((part, index) => {
                        const before = container.children[index] || null;
                        if (before === part) return;
                        if (typeof container.moveBefore === 'function' && part.isConnected) container.moveBefore(part, before);
                        else container.insertBefore(part, before);
                    });
                });
                if (focused && focused.isConnected && document.activeElement !== focused && typeof focused.focus === 'function') focused.focus({ preventScroll: true });
            }
            scrollControllers.forEach(controller => controller.schedule());
        }

        function moveColumn(key, target) {
            const from = order.indexOf(key);
            const to = order.indexOf(target);
            if (from < 0 || to < 0 || from === to) return;
            order.splice(to, 0, order.splice(from, 1)[0]);
            applyLayout();
            saveLayout();
        }

        function moveColumnBefore(key, reference) {
            const next = order.filter(value => value !== key);
            const index = reference ? next.indexOf(reference) : next.length;
            if (index < 0) return;
            next.splice(index, 0, key);
            if (next.every((value, i) => value === order[i])) return;
            order.splice(0, order.length, ...next);
            applyLayout();
            saveLayout();
        }

        function timeRange(setting) {
            if (setting.preset === 'all') return null;
            const now = new Date();
            let start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            let end = new Date(start);
            end.setDate(end.getDate() + 1);
            if (setting.preset === 'custom') {
                const parse = value => {
                    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
                    if (!m) return null;
                    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
                    return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
                };
                start = parse(setting.start);
                end = parse(setting.end);
                if (!start || !end || start > end) return null;
                end.setDate(end.getDate() + 1);
            } else start.setDate(start.getDate() - (Number(setting.preset) - 1));
            return { start: +start, end: +end };
        }

        function inRange(value, setting) {
            const bounds = timeRange(setting);
            return !!bounds && Number(value) >= bounds.start && Number(value) < bounds.end;
        }

        async function updateVisitWindow({ silent = false } = {}) {
            const revision = ++windowRevision;
            const dayLabel = value => { const d = new Date(value); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
            const options = {};
            for (const key of metricKeys) { const bounds = timeRange(timeSettings[key]); options[key] = bounds ? { start: dayLabel(bounds.start), end: dayLabel(bounds.end) } : null; }
            if (!silent) {
                windowStatus = 'pending';
                windowIndex = null;
                for (const key of metricKeys) metricUnavailable[key] = false;
                schedule();
            }
            try {
                if (!service || typeof service.ensureMetrics !== 'function') throw new Error('unavailable');
                const result = await service.ensureMetrics(options);
                if (closed || revision !== windowRevision) return;
                for (const key of metricKeys) metricUnavailable[key] = false;
                windowIndex = result;
                metricsSnapshot = {
                    index: result, capturedAt: new Date().toISOString(),
                    labels: Object.fromEntries(metricKeys.map(key => [key, rangeText(key)])),
                    ranges: { visitCountRange: options.counted, wakeCountRange: options.wakes, activeTimeRange: options.activeTime }
                };
                windowStatus = 'ready';
                status = 'ready';
            } catch (_) {
                if (closed || revision !== windowRevision) return;
                for (const key of metricKeys) metricUnavailable[key] = false;
                const activeKeys = metricKeys.filter(key => options[key]);
                const validOptions = { counted: null, wakes: null, activeTime: null };
                if (activeKeys.length <= 1) {
                    if (activeKeys[0]) metricUnavailable[activeKeys[0]] = true;
                } else {
                    for (const key of activeKeys) {
                        try {
                            await service.ensureMetrics({ counted: null, wakes: null, activeTime: null, [key]: options[key] });
                            validOptions[key] = options[key];
                        } catch (_) {
                            metricUnavailable[key] = true;
                        }
                        if (closed || revision !== windowRevision) return;
                    }
                }
                if (service && typeof service.ensureMetrics === 'function') {
                    try {
                        const partial = await service.ensureMetrics(validOptions);
                        if (closed || revision !== windowRevision) return;
                        windowIndex = partial;
                        status = 'ready';
                    } catch (_) {
                        if (closed || revision !== windowRevision) return;
                        status = 'unavailable';
                    }
                } else status = 'unavailable';
                windowStatus = 'unavailable';
            }
            card.querySelectorAll('.canvas-info-settings-status').forEach(note => {
                note.textContent = windowStatus === 'unavailable'
                    ? (isEn ? 'Daily details are unavailable for this period. Choose a recent period or Lifetime.' : '该时间范围的逐日明细不可用，请选择较近的时间或累计。')
                    : '';
            });
            schedule();
        }

        function createSettings() {
            const settingsId = ++settingsSequence;
            const details = document.createElement('details');
            details.className = 'canvas-info-settings';
            const summary = document.createElement('summary');
            summary.textContent = isEn ? 'Settings' : '设置';
            const panel = document.createElement('div');
            panel.className = 'canvas-info-settings-panel';
            const heading = document.createElement('div');
            heading.className = 'canvas-info-settings-heading';
            const headingText = document.createElement('strong');
            headingText.textContent = isEn ? 'Settings' : '设置';
            const help = document.createElement('button');
            help.type = 'button';
            help.className = 'canvas-temp-bubble-help-btn canvas-info-settings-help';
            const helpIcon = document.createElement('i');
            helpIcon.className = 'fas fa-question-circle';
            helpIcon.setAttribute('aria-hidden', 'true');
            help.appendChild(helpIcon);
            help.setAttribute('aria-label', isEn ? 'Column layout help' : '表头操作说明');
            help.title = isEn ? 'Column layout help' : '表头操作说明';
            help.setAttribute('aria-expanded', 'false');
            const description = document.createElement('p');
            description.className = 'canvas-info-settings-help-text';
            description.id = `canvas-info-settings-help-${settingsId}`;
            description.hidden = true;
            description.textContent = isEn
                ? 'Hover over a row and click the chart icon on the left to see daily trends. Drag a column heading to change its position. Drag its right edge to adjust its width. The layout is saved on this device.'
                : '悬停在书签或文件夹行上，点击最左侧的图表按钮可查看每日趋势。拖动表头可调整列顺序，拖动表头右边缘可调整列宽。布局会保存在本设备。';
            help.setAttribute('aria-controls', description.id);
            help.addEventListener('click', () => {
                description.hidden = !description.hidden;
                help.setAttribute('aria-expanded', String(!description.hidden));
                help.classList.toggle('active', !description.hidden);
                positionPanel();
            });
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'canvas-info-settings-dismiss';
            dismiss.textContent = '×';
            dismiss.setAttribute('aria-label', isEn ? 'Close settings' : '关闭设置');
            dismiss.addEventListener('click', () => { details.open = false; summary.focus(); });
            heading.append(headingText, help, dismiss);
            panel.append(heading, description);
            let positionFrame = 0;
            function positionPanel() {
                if (!details.open || closed) return;
                if (positionFrame) root.cancelAnimationFrame(positionFrame);
                positionFrame = root.requestAnimationFrame(() => {
                    positionFrame = 0;
                    if (!details.open || closed) return;
                    const sheet = card.closest('.canvas-info-lightbox-sheet');
                    const scale = sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 1;
                    panel.style.transform = '';
                    const rect = panel.getBoundingClientRect();
                    const maxBottom = root.innerHeight - 70;
                    let dy = Math.min(0, maxBottom - rect.bottom);
                    if (rect.top + dy < 12) dy = 12 - rect.top;
                    let dx = Math.min(0, root.innerWidth - 12 - rect.right);
                    if (rect.left + dx < 12) dx = 12 - rect.left;
                    panel.style.transform = `translate(${dx / (scale || 1)}px, ${dy / (scale || 1)}px)`;
                });
            }
            details.addEventListener('toggle', positionPanel);
            panel.addEventListener('click', positionPanel);
            root.addEventListener('resize', positionPanel);
            const onWheel = event => { if (details.open && !panel.contains(event.target)) positionPanel(); };
            root.addEventListener('wheel', onWheel, true);
            settingsCleanups.add(() => {
                if (positionFrame) root.cancelAnimationFrame(positionFrame);
                root.removeEventListener('resize', positionPanel);
                root.removeEventListener('wheel', onWheel, true);
            });
            const sectionTitle = text => {
                const section = document.createElement('div');
                section.className = 'canvas-search-filter-section-title canvas-info-settings-section-title';
                section.textContent = text;
                panel.appendChild(section);
            };
            sectionTitle(isEn ? 'Time range' : '时间范围');
            const choices = [['all', isEn ? 'Any' : '不限'], ['7', isEn ? '7 days' : '近7天'], ['30', isEn ? '30 days' : '近30天'], ['90', isEn ? '90 days' : '近90天'], ['custom', isEn ? 'Custom' : '自定义']];
            const controls = new Map();
            function highlightToggle(key, onChange) {
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.dataset.highlight = key;
                input.checked = highlights[key].enabled;
                input.setAttribute('aria-label', isEn ? `Highlight ${labels[key]}` : `高亮${labels[key]}`);
                input.addEventListener('change', () => {
                    highlights[key].enabled = input.checked;
                    saveHighlight();
                    onChange();
                    schedule();
                });
                return input;
            }
            ['unified', ...metricKeys, 'created', 'visited'].forEach(key => {
                const unified = key === 'unified';
                const current = () => unified ? commonRange() : timeSettings[key];
                const field = document.createElement('fieldset');
                const legend = document.createElement('legend');
                field.dataset.rangeControl = key;
                if (key === 'created') sectionTitle(isEn ? 'Highlight' : '高亮');
                const date = !unified && !metricKeys.includes(key);
                const updateLegend = () => {
                    if (unified) {
                        legend.textContent = (isEn ? 'Set all columns' : '统一设置') +
                            (current() ? '' : (isEn ? ' · Mixed ranges' : '（各列不同）'));
                    }
                };
                if (date) {
                    const label = document.createElement('label');
                    const input = highlightToggle(key, () => {
                        field.disabled = !input.checked;
                        card.querySelectorAll('.canvas-info-range').forEach(showRange);
                    });
                    field.disabled = !input.checked;
                    label.append(input, labels[key]);
                    legend.appendChild(label);
                } else if (!unified) {
                    legend.textContent = labels[key === 'counted' ? 'visits' : key];
                }
                updateLegend();
                field.appendChild(legend);
                const row = document.createElement('div');
                row.className = 'canvas-info-settings-choices';
                const dates = document.createElement('div');
                dates.className = 'canvas-info-settings-dates';
                dates.hidden = true;
                const error = document.createElement('span');
                error.className = 'canvas-info-settings-error';
                error.id = `canvas-info-dates-${settingsId}-${key}-error`;
                error.setAttribute('role', 'alert');
                const fields = document.createElement('div');
                fields.className = 'canvas-info-date-fields';
                function dateEditor(name) {
                    const editor = document.createElement('fieldset');
                    editor.className = 'canvas-info-date-editor';
                    const title = document.createElement('legend');
                    title.textContent = name === 'start' ? (isEn ? 'Start date' : '开始日期') : (isEn ? 'End date (inclusive)' : '结束日期（含当天）');
                    const parts = document.createElement('div');
                    parts.className = 'canvas-search-date-parts';
                    parts.lang = isEn ? 'en-US' : 'zh-CN';
                    const inputs = {};
                    const labels = isEn ? { year: 'Year', month: 'Month', day: 'Day' } : { year: '年', month: '月', day: '日' };
                    (isEn ? ['month', 'day', 'year'] : ['year', 'month', 'day']).forEach(part => {
                        const label = document.createElement('label');
                        label.className = `canvas-search-date-part is-${part}`;
                        const input = document.createElement('input');
                        input.type = 'text';
                        input.className = 'canvas-temp-custom-input';
                        input.id = `canvas-info-dates-${settingsId}-${key}-${name}-${part}`;
                        input.dataset.datePart = part;
                        input.inputMode = 'numeric';
                        input.autocomplete = 'off';
                        input.maxLength = part === 'year' ? 4 : 2;
                        input.pattern = part === 'year' ? '[0-9]{4}' : '[0-9]{1,2}';
                        input.required = true;
                        input.placeholder = isEn ? ({ year: 'YYYY', month: 'MM', day: 'DD' })[part] : labels[part];
                        input.setAttribute('aria-describedby', error.id);
                        input.addEventListener('input', () => {
                            error.textContent = '';
                            dates.querySelectorAll('[aria-invalid]').forEach(field => field.removeAttribute('aria-invalid'));
                        });
                        label.htmlFor = input.id;
                        const labelText = document.createElement('span');
                        labelText.textContent = labels[part];
                        label.append(labelText, input);
                        parts.appendChild(label);
                        inputs[part] = input;
                    });
                    editor.append(title, parts);
                    return {
                        element: editor,
                        inputs,
                        set(value) {
                            const [year, month, day] = value.split('-');
                            inputs.year.value = year || '';
                            inputs.month.value = month || '';
                            inputs.day.value = day || '';
                        },
                        value() {
                            const year = inputs.year.value.trim(), month = inputs.month.value.trim(), day = inputs.day.value.trim();
                            return /^\d{4}$/.test(year) && /^\d{1,2}$/.test(month) && /^\d{1,2}$/.test(day)
                                ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : '';
                        }
                    };
                }
                const start = dateEditor('start');
                const end = dateEditor('end');
                fields.append(start.element, end.element);
                const apply = document.createElement('button');
                apply.type = 'button';
                apply.textContent = isEn ? 'Apply' : '应用';
                dates.append(fields, error, apply);
                let initialized = false;
                function initializeDates() {
                    if (initialized) return;
                    initialized = true;
                    const now = new Date();
                    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                    start.set(current()?.start || String(now.getFullYear()));
                    end.set(current()?.end || today);
                }
                const setActive = preset => row.querySelectorAll('button').forEach(btn => {
                    const active = btn.dataset.preset === preset;
                    btn.setAttribute('aria-pressed', String(active));
                    btn.classList.toggle('active', active);
                });
                controls.set(key, reset => {
                    updateLegend();
                    setActive(current()?.preset);
                    if (reset) {
                        initialized = false;
                        dates.hidden = true;
                        error.textContent = '';
                        dates.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
                    }
                });
                const commit = value => {
                    for (const target of unified ? timeKeys : [key]) timeSettings[target] = { ...value };
                    for (const [target, sync] of controls) sync(target !== key && (unified || target === 'unified'));
                    card.querySelectorAll('.canvas-info-range').forEach(showRange);
                    if (unified || metricKeys.includes(key)) updateVisitWindow(); else schedule();
                };
                choices.forEach(([preset, name]) => {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = `canvas-temp-bubble-chip${preset === current()?.preset ? ' active' : ''}`;
                    btn.dataset.preset = preset;
                    btn.textContent = metricKeys.includes(key) && preset === 'all' ? (isEn ? 'Lifetime' : '累计') : name;
                    if (date && preset === 'all') btn.title = isEn ? 'No date highlighting' : '不限日期时不高亮';
                    btn.setAttribute('aria-pressed', String(preset === current()?.preset));
                    btn.addEventListener('click', () => {
                        dates.hidden = preset !== 'custom';
                        if (preset !== 'custom') commit({ preset });
                        else { initializeDates(); start.inputs.month.focus(); start.inputs.month.select(); }
                    });
                    row.appendChild(btn);
                });
                apply.addEventListener('click', () => {
                    const value = { preset: 'custom', start: start.value(), end: end.value() };
                    if (!timeRange(value)) {
                        error.textContent = isEn ? 'Enter valid dates with the start on or before the end.' : '请填写有效的起止日期，开始日期不能晚于结束日期。';
                        const target = !timeRange({ preset: 'custom', start: value.start, end: value.start }) ? start : end;
                        const invalid = Object.values(target.inputs).find(input => !input.checkValidity()) || target.inputs.day;
                        invalid.setAttribute('aria-invalid', 'true');
                        invalid.focus();
                        return;
                    }
                    error.textContent = '';
                    dates.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
                    commit(value);
                });
                field.append(row, dates);
                panel.appendChild(field);
            });
            for (const key of highlightKeys) {
                const highlight = highlights[key];
                const section = document.createElement('div');
                section.className = 'canvas-info-highlight-card';
                section.dataset.highlightMetric = key;
                section.style.setProperty('--metric-accent', trendColors[key]);
                const header = document.createElement('div');
                header.className = 'canvas-info-visit-threshold';
                const toggle = highlightToggle(key, renderTiers);
                const expand = document.createElement('button');
                expand.type = 'button';
                expand.className = 'canvas-info-highlight-expand';
                expand.setAttribute('aria-expanded', 'false');
                const arrow = document.createElement('i');
                arrow.className = 'fas fa-chevron-down appearance-section-chevron';
                arrow.setAttribute('aria-hidden', 'true');
                expand.append(labels[key], arrow);
                const body = document.createElement('div');
                body.className = 'canvas-info-highlight-body';
                body.id = `canvas-info-levels-${settingsId}-${key}`;
                body.hidden = true;
                expand.setAttribute('aria-controls', body.id);
                expand.addEventListener('click', () => {
                    body.hidden = !body.hidden;
                    expand.setAttribute('aria-expanded', String(!body.hidden));
                    if (!body.hidden) {
                        const bottom = section.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
                        if (bottom > 0) panel.scrollTop += bottom * panel.offsetHeight / panel.getBoundingClientRect().height;
                    }
                });
                header.append(toggle, expand);
                const tierList = document.createElement('div');
                tierList.className = 'canvas-info-visit-tiers';
                const addTier = document.createElement('button');
                addTier.type = 'button';
                addTier.className = 'canvas-info-visit-add';
                const actions = document.createElement('div');
                actions.className = 'canvas-info-level-actions';
                const defaultsButton = document.createElement('button');
                defaultsButton.type = 'button';
                defaultsButton.className = 'canvas-info-level-defaults';
                actions.append(addTier, defaultsButton);
                function updateActions() {
                    const isDefault = matchesLevels(highlight.tiers, thresholdsByMetric[key]);
                    defaultsButton.hidden = isDefault && !highlight.previousTiers;
                    defaultsButton.disabled = !highlight.enabled;
                    defaultsButton.textContent = isDefault ? (isEn ? 'Restore previous' : '恢复原档位') : (isEn ? 'Use defaults' : '使用默认档位');
                    addTier.disabled = !highlight.enabled || highlight.tiers.length >= maxTiers;
                    addTier.textContent = (isEn ? '+ Add level' : '+ 添加档位') + ` (${highlight.tiers.length}/${maxTiers})`;
                }
                defaultsButton.addEventListener('click', () => {
                    if (matchesLevels(highlight.tiers, thresholdsByMetric[key])) {
                        if (!highlight.previousTiers) return;
                        highlight.tiers = highlight.previousTiers;
                        delete highlight.previousTiers;
                    } else {
                        highlight.previousTiers = highlight.tiers;
                        highlight.tiers = defaultLevels(key);
                    }
                    renderTiers();
                    saveHighlight();
                    schedule();
                });
                function renderTiers() {
                    highlight.tiers.sort((a, b) => a.threshold - b.threshold);
                    palette[key] = numberPalette(key, highlight.tiers);
                    tierList.replaceChildren();
                    highlight.tiers.forEach((tier, index) => {
                        const group = document.createElement('div');
                        const row = document.createElement('div');
                        row.className = 'canvas-info-visit-tier';
                        const thresholdLabel = document.createElement('label');
                        const threshold = document.createElement('input');
                        threshold.type = 'number';
                        threshold.id = `canvas-info-${key}-threshold-${settingsId}-${index}`;
                        threshold.name = `${key}-threshold`;
                        threshold.min = '1';
                        threshold.max = '1000000000';
                        threshold.step = '1';
                        threshold.value = String(tier.threshold);
                        threshold.disabled = !highlight.enabled;
                        thresholdLabel.htmlFor = threshold.id;
                        thresholdLabel.textContent = isEn ? 'At least' : '达到';
                        threshold.setAttribute('aria-label', isEn ? `${labels[key]} level ${index + 1}, minimum ${key === 'activeTime' ? 'minutes' : 'count'}` : `${labels[key]}第 ${index + 1} 档下限（${key === 'activeTime' ? '分钟' : '次'}）`);
                        const unit = document.createElement('span');
                        function updateUnit() {
                            const minutes = Number(threshold.value);
                            unit.textContent = key === 'activeTime' ? (isEn ? 'min' : '分钟') : (isEn ? 'count' : '次');
                            if (key === 'activeTime' && minutes >= 60 && minutes % 60 === 0) {
                                unit.textContent += isEn ? ` (${minutes / 60} h)` : `（${minutes / 60}小时）`;
                            }
                        }
                        updateUnit();
                        const color = document.createElement('input');
                        color.type = 'color';
                        color.value = tier.color || palette[key][tier.threshold];
                        if (!tier.color) color.dataset.shade = tier.threshold;
                        color.disabled = !highlight.enabled;
                        color.setAttribute('aria-label', isEn ? `Color for level ${index + 1}` : `第 ${index + 1} 档数字颜色`);
                        color.title = isEn ? 'Choose a number color' : '选择数字颜色';
                        const remove = document.createElement('button');
                        remove.type = 'button';
                        remove.className = 'canvas-info-visit-remove';
                        remove.textContent = '×';
                        remove.title = isEn ? 'Remove level' : '删除档位';
                        remove.setAttribute('aria-label', isEn ? `Remove level ${index + 1}` : `删除第 ${index + 1} 档`);
                        remove.disabled = !highlight.enabled || highlight.tiers.length === 1;
                        const error = document.createElement('div');
                        error.className = 'canvas-info-settings-error';
                        error.id = `${threshold.id}-error`;
                        error.setAttribute('role', 'alert');
                        threshold.setAttribute('aria-describedby', error.id);
                        threshold.addEventListener('input', () => { updateUnit(); error.textContent = ''; threshold.removeAttribute('aria-invalid'); });
                        threshold.addEventListener('change', () => {
                            const value = Number(threshold.value);
                            if (!threshold.value || !Number.isInteger(value) || value < 1 || value > 1000000000 || highlight.tiers.some(other => other !== tier && other.threshold === value)) {
                                error.textContent = isEn ? 'Enter a unique whole number from 1 to 1,000,000,000.' : '请输入不重复的 1 到 10 亿之间的整数。';
                                threshold.setAttribute('aria-invalid', 'true');
                                return;
                            }
                            error.textContent = '';
                            threshold.removeAttribute('aria-invalid');
                            tier.threshold = value;
                            const moved = value < highlight.tiers[index - 1]?.threshold || value > highlight.tiers[index + 1]?.threshold;
                            if (moved) {
                                renderTiers();
                            } else {
                                palette[key] = numberPalette(key, highlight.tiers);
                                if (!tier.color) color.dataset.shade = value;
                                updateUnit();
                                updateActions();
                            }
                            saveHighlight();
                            schedule();
                        });
                        color.addEventListener('input', () => { delete color.dataset.shade; tier.color = color.value; updateActions(); saveHighlight(); schedule(); });
                        remove.addEventListener('click', () => { highlight.tiers.splice(index, 1); saveHighlight(); renderTiers(); schedule(); addTier.focus(); });
                        row.append(thresholdLabel, threshold, unit, color, remove);
                        group.append(row, error);
                        tierList.appendChild(group);
                    });
                    updateActions();
                }
                addTier.addEventListener('click', () => {
                    const highest = Math.max(...highlight.tiers.map(tier => tier.threshold));
                    let next = Math.min(1000000000, highest * 2);
                    while (highlight.tiers.some(tier => tier.threshold === next)) next--;
                    highlight.tiers.push({ threshold: next, color: null, defaultKey: 'maximum' });
                    renderTiers();
                    saveHighlight();
                    tierList.children[highlight.tiers.findIndex(tier => tier.threshold === next)].querySelector('input[type="number"]').focus();
                    schedule();
                });
                renderTiers();
                body.append(tierList, actions);
                section.append(header, body);
                panel.appendChild(section);
            }
            const note = document.createElement('div');
            note.className = 'canvas-info-settings-status canvas-info-settings-error';
            note.setAttribute('role', 'status');
            panel.appendChild(note);
            details.append(summary, panel);
            return details;
        }

        function buildIndex(nodes) {
            const map = new Map();
            const stack = Array.isArray(nodes) ? nodes.slice() : [];
            while (stack.length) {
                const node = stack.pop();
                if (!node) continue;
                if (node.id != null) map.set(String(node.id), node);
                if (Array.isArray(node.children)) {
                    for (const child of node.children) stack.push(child);
                }
            }
            return map;
        }

        function getIndexes() {
            const temporary = card.classList.contains('temp-canvas-node');
            if (temporary) {
                const sectionId = card.dataset.sectionId || card.id;
                const section = typeof getTempSection === 'function' ? getTempSection(sectionId) : null;
                return { temporary, nodes: buildIndex(section && section.items) };
            }
            let nodes = null;
            try { if (typeof getCachedCurrentTreeIndex === 'function') nodes = getCachedCurrentTreeIndex(); } catch (_) { }
            return { temporary, nodes: nodes || savedTreeIndex || new Map() };
        }

        const overviewOrigin = () => card.classList.contains('temp-canvas-node')
            ? { entry: 'information-overview', source: 'temporary', sectionId: card.dataset.sectionId || card.id }
            : { entry: 'information-overview', source: 'permanent', copyId: card.dataset.permanentSectionCopyId || null };

        // Read the underlying section, not the rendered rows: collapsed or lazy
        // branches are not necessarily present in the information-view DOM.
        async function exportOverview(format, readOnly = false) {
            const original = metricsSnapshot;
            if (!metricsSnapshot || status !== 'ready' || windowStatus !== 'ready' || Object.values(metricUnavailable).some(Boolean)) {
                throw new Error(isEn ? 'Statistics are loading or unavailable.' : '统计数据仍在加载或所选时间范围不可用。');
            }
            const { index: exportIndex, capturedAt, labels: rangeLabels, ranges: metricRanges } = metricsSnapshot;
            const temporary = card.classList.contains('temp-canvas-node');
            let items, protocol, title, description;
            const chromeIds = new Map();
            if (temporary) {
                const sectionId = card.dataset.sectionId || card.id;
                const section = typeof getTempSection === 'function' ? getTempSection(sectionId) : null;
                if (!section) throw new Error(isEn ? 'Section not found.' : '未找到当前栏目。');
                // Start with the same section as the context-menu JSON export.
                // Keep runtime layout/state out of the download even without the bridge.
                if (format === 'json') {
                    protocol = root.CanvasProtocolBridge?.buildTempSectionJsonProtocol?.(section) || {
                        format: 'bookmark-canvas-section', schemaVersion: 2, sectionType: 'temporary',
                        id: section.id || sectionId, label: section.label, title: section.title || section.label || labels.tree,
                        tempKind: section.tempKind, source: section.source, descriptionMd: section.descriptionMd || '',
                        isSnapshot: section.isSnapshot, lineageScope: section.lineageScope, sectionMeta: section.sectionMeta
                    };
                }
                items = protocol?.items || section.items || [];
            } else {
                if (typeof __buildPermanentObjectJsonPayload !== 'function' || typeof __parseMarkdownAuto !== 'function') {
                    throw new Error(isEn ? 'Bookmark export is unavailable.' : '书签导出功能不可用。');
                }
                const copyId = card.dataset.permanentSectionCopyId || '';
                const content = await root.CanvasProtocolBridge?.readPermanentMainContentFromBcs?.({ requireStoredIdentityMap: true, skipIdentityMapHeal: true });
                const payload = await __buildPermanentObjectJsonPayload({ type: copyId ? 'permanent-copy' : 'permanent', copyId }, content);
                items = __parseMarkdownAuto(JSON.stringify(payload));
                title = card.querySelector('.permanent-section-title')?.textContent?.trim() || labels.tree;
                description = payload.descriptionMd || '';
                for (const entry of content?.identityMap || []) {
                    if (entry.syncId && entry.id) chromeIds.set(String(entry.syncId), String(entry.id));
                }
            }
            if (!Array.isArray(items)) throw new Error(isEn ? 'Bookmark tree unavailable.' : '书签树不可用。');
            const indexes = getIndexes();
            const structureGuide = isEn
                ? 'Structure: items is the bookmark tree. Each item has a title, type and optional URL, tags, note and children; searchMeta contains that item’s statistics.'
                : '结构：items 是书签树。每个节点的 title、type、url、tags、note、children 分别是名称、类型、网址、标签、备注和子项；searchMeta 是该节点的统计。';
            const sourceLine = root.CanvasExportInfo.source(!isEn);
            const metrics = format === 'json' ? root.CanvasExportInfo.createMetricRegistry() : null;
            const csvRows = format === 'csv' ? [] : null;
            const visit = (list, path, depth) => {
                const output = csvRows ? null : [];
                list.forEach((item, index) => {
                    const name = String(item.title || item.name || item.url || '');
                    const folder = !item.url && item.type !== 'bookmark';
                    const itemId = String(item.id || '');
                    const raw = indexes.nodes.get(temporary ? itemId : chromeIds.get(itemId) || itemId) || item;
                    const canonical = metrics && !folder ? service.normalizeHistoryUrl?.(raw.url || item.url) : undefined;
                    const stats = service.getBookmarkStatsFromIndex(raw, exportIndex, canonical);
                    const created = typeof getBookmarkItemCreationTime === 'function'
                        ? getBookmarkItemCreationTime({ id: raw.id, source: temporary ? 'temporary' : 'permanent', rawItem: raw }) : null;
                    const snapshot = {
                        dateAdded: created?.isDateOnly ? 0 : Number(created?.timestamp || raw.dateAdded) || 0,
                        lastVisitTime: Number(stats?.lastVisitTime) || 0,
                        visitCount: Number(stats?.visitCount) || 0,
                        wakeCount: stats?.hasTrackingData === false ? undefined : stats?.wakeCount,
                        activeTimeMs: stats?.hasTrackingData === false ? undefined : stats?.activeTimeMs
                    };
                    const createdText = String(created?.text || '').trim();
                    if (csvRows) {
                        const itemPath = [...path, name];
                        csvRows.push([index + 1, depth, folder ? 'folder' : 'bookmark', name, item.url || '', itemPath.join(' / '),
                            item.note || '', JSON.stringify(item.tags || []), snapshot.dateAdded ? new Date(snapshot.dateAdded).toISOString() : createdText,
                            snapshot.lastVisitTime ? new Date(snapshot.lastVisitTime).toISOString() : '', snapshot.visitCount,
                            snapshot.wakeCount, snapshot.activeTimeMs, capturedAt, itemId]);
                        if (folder) visit(item.children || [], itemPath, depth + 1);
                        return;
                    }
                    const { dateAdded, ...searchMeta } = snapshot;
                    for (const key of ['locations', 'locationDetails', 'path']) {
                        if (item.searchMeta?.[key] != null) searchMeta[key] = item.searchMeta[key];
                    }
                    if (createdText) searchMeta.dateAdded = createdText;
                    if (canonical) metrics.add(searchMeta, canonical, metricRanges);
                    output.push({ ...item, dateAdded: dateAdded || undefined, searchMeta,
                        children: folder ? visit(item.children || [], null, depth + 1) : [] });
                });
                return output;
            };
            const capturedItems = visit(items, [], 0);
            if (format === 'json') {
                if (temporary) {
                    protocol = { ...protocol, items: capturedItems };
                } else {
                    const section = { title, tempKind: 'regular', source: 'information-overview', isSnapshot: true, descriptionMd: description, items: capturedItems };
                    protocol = root.CanvasProtocolBridge?.buildTempSectionJsonProtocol?.(section)
                        || { format: 'bookmark-canvas-section', schemaVersion: 2, sectionType: 'temporary', ...section };
                }
                protocol.sectionMeta = { ...protocol.sectionMeta, origin: overviewOrigin() };
            }
            const rangeSuffix = key => {
                const text = rangeLabels[key];
                return isEn ? ` (${text})` : `（${text}）`;
            };
            const headers = isEn
                ? ['Order','Depth','Type','Title','URL','Path','Note','Tags','Created','Last visited',`Visits${rangeSuffix('counted')}`,`Wakes${rangeSuffix('wakes')}`,`Composite ms${rangeSuffix('activeTime')}`,'Exported','Original ID']
                : ['同级顺序','层级','类型','名称','网址','路径','备注','标签','创建时间','最近访问',`访问次数${rangeSuffix('counted')}`,`唤醒次数${rangeSuffix('wakes')}`,`综合毫秒${rangeSuffix('activeTime')}`,'导出时间','原始ID'];
            const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
            const jsonGuide = [sourceLine, structureGuide,
                ...(metrics?.shared ? [root.CanvasExportInfo.sharedMetricGuide(!isEn)] : []),
                ...root.CanvasExportInfo.metricGuide(!isEn, new Set(['visitCount', 'wakeCount', 'activeTime'])),
                isEn ? 'Folder visit, wake and composite-time statistics aggregate unique descendant URLs. The metrics can use different periods. dateAdded is the creation time as a Unix timestamp in milliseconds; searchMeta.dateAdded is readable text. lastVisitTime is the latest visit in Unix milliseconds, or the latest among a folder’s descendants (0 means no record). Creation may have only date precision.' : '文件夹的访问次数、唤醒次数和综合时长汇总所有后代书签，同一网址只计算一次。各指标的统计范围可不同。dateAdded 是创建时间的 Unix 毫秒时间戳，searchMeta.dateAdded 是便于阅读的文字；lastVisitTime 是最近访问的 Unix 毫秒时间戳，文件夹取后代网址中最近一次，0 表示无记录。创建时间可能只有日期精度。',
                isEn ? 'capturedAt is the UTC snapshot time. Statistics are local snapshots, may be affected by tracking pauses or clearing, and do not update automatically; bookmark JSON import does not retain extra analysis fields or restore the statistics ledger.' : 'capturedAt 是 UTC 快照时间。统计来自本机已有记录，会受追踪暂停或数据清理影响，不会自动更新；书签 JSON 导入不会保留用于分析的额外字段，也不会恢复统计账本。'
            ].join('\n');
            if (format === 'json') {
                protocol = root.CanvasExportInfo.addToProtocol(protocol, { guide: jsonGuide, capturedAt, ranges: metricRanges });
                if (readOnly) {
                    if (closed || !card.isConnected || original !== metricsSnapshot) throw new Error('Overview changed');
                    return protocol;
                }
            }
            const content = format === 'json'
                ? JSON.stringify(protocol, null, 2)
                : '\uFEFF' + [headers, ...csvRows].map(row => row.map(csvCell).join(',')).join('\r\n');
            const filename = `bookmark-canvas-information-${Date.now()}.${format}`;
            if (typeof root.downloadSearchExportTextFile !== 'function') throw new Error(isEn ? 'Download unavailable.' : '下载功能不可用。');
            const ok = await root.downloadSearchExportTextFile(content, filename, format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8');
            if (ok === false) throw new Error(isEn ? 'Export cancelled or failed.' : '导出已取消或失败。');
        }

        function renderExportHelp(content) {
            const add = (parent, tag, text) => {
                const el = document.createElement(tag);
                el.textContent = text;
                parent.appendChild(el);
                return el;
            };
            add(content, 'p', isEn
                ? 'The JSON file includes the entire section, even collapsed folders, along with tags, notes and a snapshot of local statistics.'
                : '导出当前栏目的完整书签树、标签、备注和本机统计快照。折叠的文件夹也会保留全部内容。');
            add(content, 'h2', isEn ? 'Current reporting periods' : '当前统计范围');
            const ranges = document.createElement('dl');
            for (const key of metricKeys) {
                const field = key === 'counted' ? 'visits' : key;
                const term = add(ranges, 'dt', labels[field]);
                term.style.setProperty('--metric-color', trendColors[field]);
                add(ranges, 'dd', rangeText(key));
            }
            content.appendChild(ranges);
            add(content, 'h2', isEn ? 'For analysis' : '用于分析');
            add(content, 'p', isEn
                ? 'Use the original JSON to match bookmark IDs to a sync package. Each folder counts a URL once. Bookmarks sharing a measurement have the same metricRecordIndex. Composite time is a weighted estimate.'
                : '可用文件中的书签 ID 关联原同步包。每个文件夹内的相同网址只统计一次。共享统计的书签会标上相同的 metricRecordIndex。综合时长是加权估算值。');
            add(content, 'h2', isEn ? 'Importing into Canvas' : '导回画布');
            add(content, 'p', isEn
                ? 'Import creates a temporary section with the bookmark tree, tags and notes. It discards the statistics and date ranges and leaves both local ledgers unchanged.'
                : '画布会新建临时栏目，保留书签树、标签和备注。导入时不会保留统计快照和时间范围，也不会改动本机的两个账本。');
        }

        function createExportControl() {
            const details = document.createElement('details');
            details.className = 'canvas-info-export';
            const summary = document.createElement('summary');
            summary.textContent = isEn ? 'Export' : '导出';
            details.appendChild(summary);
            const panel = document.createElement('div');
            panel.className = 'canvas-info-fields-panel canvas-info-export-panel';
            for (const format of ['json', 'csv']) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'canvas-info-export-btn';
                btn.textContent = isEn ? `Export ${format.toUpperCase()}` : `导出 ${format.toUpperCase()}`;
                btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    try {
                        await exportOverview(format);
                        details.open = false;
                        summary.focus();
                        root.showCanvasToastSafe?.(isEn ? 'Export started.' : '已开始导出。', 'success', 2400);
                    } catch (error) {
                        root.showCanvasToastSafe?.(error.message || (isEn ? 'Export failed.' : '导出失败。'), 'warning', 3000);
                    } finally { btn.disabled = false; }
                });
                if (format === 'json') {
                    const row = document.createElement('div');
                    row.className = 'canvas-info-export-row';
                    row.appendChild(btn);
                    const help = root.CanvasExportInfo.createHelpButton(
                        isEn ? 'About JSON export' : 'JSON 导出说明',
                        renderExportHelp,
                        isEn ? 'Close' : '关闭'
                    );
                    help.classList.add('canvas-info-export-help');
                    row.appendChild(help);
                    panel.appendChild(row);
                } else panel.appendChild(btn);
            }
            details.appendChild(panel);
            details.addEventListener('keydown', event => {
                if (event.key !== 'Escape' || !details.open) return;
                details.open = false;
                summary.focus();
                event.preventDefault();
                event.stopPropagation();
            });
            return details;
        }

        function setupTopScroll(tree, header) {
            const body = tree.closest('.temp-node-body, .permanent-section-body');
            if (!body || tree.parentElement !== body || body.parentElement !== card || scrollControllers.has(body)) return;
            const bar = document.createElement('div');
            bar.className = 'canvas-info-top-scroll';
            bar.setAttribute('role', 'scrollbar');
            bar.setAttribute('aria-label', isEn ? 'Scroll bookmark columns horizontally' : '横向滚动书签列');
            bar.setAttribute('aria-orientation', 'horizontal');
            bar.setAttribute('aria-valuemin', '0');
            const originalBodyId = body.getAttribute('id');
            if (!originalBodyId) body.id = `canvas-info-scroll-body-${++scrollSequence}`;
            bar.setAttribute('aria-controls', body.id);
            bar.tabIndex = 0;
            bar.hidden = true;
            const thumb = document.createElement('div');
            thumb.className = 'canvas-info-top-scroll-thumb';
            bar.appendChild(thumb);
            const controls = document.createElement('div');
            controls.className = 'canvas-info-control-row';
            controls.append(header.querySelector('.canvas-info-settings'), header.querySelector('.canvas-info-fields'), header.querySelector('.canvas-info-export'));
            card.insertBefore(bar, body);
            card.insertBefore(controls, body);
            card.classList.add('canvas-info-external-controls');
            let pending = 0, dragFrame = 0, drag = null;
            let metrics = { range: 0, trackWidth: 0, thumbWidth: 0, travel: 0 };
            const syncThumb = () => {
                const position = metrics.range ? Math.max(0, Math.min(metrics.range, body.scrollLeft)) : 0;
                const left = metrics.range ? position / metrics.range * metrics.travel : 0;
                thumb.style.transform = `translateX(${left}px)`;
                bar.setAttribute('aria-valuemax', String(Math.round(metrics.range)));
                bar.setAttribute('aria-valuenow', String(Math.round(position)));
                bar.setAttribute('aria-valuetext', `${metrics.range ? Math.round(position / metrics.range * 100) : 0}%`);
            };
            const update = () => {
                pending = 0;
                if (closed) return;
                const style = root.getComputedStyle(body);
                const range = Math.max(0, body.scrollWidth - body.clientWidth);
                const active = /^(auto|scroll)$/.test(style.overflowX) && range > 1;
                if (bar.hidden === active) bar.hidden = !active;
                body.classList.toggle('canvas-info-top-scroll-host', active);
                controls.style.marginLeft = `${parseFloat(style.paddingLeft) || 0}px`;
                controls.style.marginRight = `${parseFloat(style.paddingRight) || 0}px`;
                bar.style.width = `${Math.max(0, body.clientWidth)}px`;
                if (!active) return;
                const trackWidth = bar.clientWidth || body.clientWidth;
                const visualWidth = bar.getBoundingClientRect().width || trackWidth;
                const scale = trackWidth > 0 ? visualWidth / trackWidth : 1;
                const minThumb = 32 / (scale || 1);
                const thumbWidth = Math.min(trackWidth, Math.max(minThumb, (body.clientWidth / body.scrollWidth) * trackWidth));
                metrics = { range, trackWidth, thumbWidth, travel: Math.max(0, trackWidth - thumbWidth) };
                thumb.style.width = `${thumbWidth}px`;
                syncThumb();
            };
            const schedule = () => { if (!pending) pending = root.requestAnimationFrame(update); };
            const setScroll = value => { body.scrollLeft = Math.max(0, Math.min(metrics.range, value)); syncThumb(); };
            const onTrack = event => {
                if (event.button !== 0 || thumb.contains(event.target) || !metrics.travel) return;
                const rect = bar.getBoundingClientRect();
                const width = rect.width || metrics.trackWidth;
                const pointer = (event.clientX - rect.left) * metrics.trackWidth / width;
                setScroll((pointer - metrics.thumbWidth / 2) / metrics.travel * metrics.range);
                event.preventDefault();
                event.stopPropagation();
            };
            const onKey = event => {
                let next = body.scrollLeft;
                if (event.key === 'ArrowLeft') next -= 40;
                else if (event.key === 'ArrowRight') next += 40;
                else if (event.key === 'PageUp') next -= body.clientWidth;
                else if (event.key === 'PageDown') next += body.clientWidth;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = metrics.range;
                else return;
                setScroll(next);
                event.preventDefault();
                event.stopPropagation();
            };
            const viewport = card.closest('.canvas-mermaid-lightbox-viewport') || card;
            let lastVerticalWheel = -Infinity;
            const rememberVerticalWheel = event => {
                if (!event.shiftKey && !event.ctrlKey && !event.metaKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                    lastVerticalWheel = event.timeStamp;
                }
            };
            const onWheel = event => {
                if (event.ctrlKey || event.metaKey || (typeof isCustomCtrlKeyPressed === 'function' && isCustomCtrlKeyPressed(event))) return;
                // 纵滚时横条移到指针下方，延续画布的 180ms 保护窗口。主动横滑和 Shift 不等待。
                if (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.5) {
                    if (event.deltaX || event.timeStamp - lastVerticalWheel < 180 || root.__isCanvasPanTouchpadInput?.(event)) return;
                }
                const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? body.clientWidth : 1;
                const delta = (event.deltaX || event.deltaY) * factor;
                if (!delta) return;
                setScroll(body.scrollLeft + delta);
                event.preventDefault();
                event.stopPropagation();
            };
            const applyDrag = () => {
                dragFrame = 0;
                if (drag) setScroll(drag.next);
            };
            const moveDrag = event => {
                if (!drag || event.pointerId !== drag.pointerId) return;
                const dx = event.clientX - drag.startX;
                // 与画布滑块一样按屏幕像素判断，缩放不改变起拖距离。
                if (!drag.confirmed) {
                    if (Math.abs(dx) < 3) return;
                    drag.confirmed = true;
                    bar.classList.add('is-dragging');
                    try { thumb.setPointerCapture(drag.pointerId); } catch (_) { }
                }
                const delta = dx / drag.visualTravel * drag.range;
                drag.next = Math.max(0, Math.min(drag.range, drag.startScroll + delta));
                if (!dragFrame) dragFrame = root.requestAnimationFrame(applyDrag);
                event.preventDefault();
            };
            const endDrag = event => {
                if (!drag || (event && event.pointerId !== drag.pointerId)) return;
                if (dragFrame) { root.cancelAnimationFrame(dragFrame); dragFrame = 0; setScroll(drag.next); }
                const pointerId = drag.pointerId;
                drag = null;
                bar.classList.remove('is-dragging');
                try { if (thumb.hasPointerCapture && thumb.hasPointerCapture(pointerId)) thumb.releasePointerCapture(pointerId); } catch (_) { }
                root.removeEventListener('pointermove', moveDrag, true);
                root.removeEventListener('pointerup', endDrag, true);
                root.removeEventListener('pointercancel', endDrag, true);
                root.removeEventListener('blur', cancelScrollDrag);
            };
            const cancelScrollDrag = () => endDrag();
            const startDrag = event => {
                if (event.button !== 0 || !metrics.travel || drag) return;
                const rect = bar.getBoundingClientRect();
                const actualScale = metrics.trackWidth ? (rect.width || metrics.trackWidth) / metrics.trackWidth : 1;
                drag = { pointerId: event.pointerId, confirmed: false, startX: event.clientX, startScroll: body.scrollLeft, next: body.scrollLeft,
                    visualTravel: metrics.travel * (actualScale || 1), range: metrics.range };
                root.addEventListener('pointermove', moveDrag, true);
                root.addEventListener('pointerup', endDrag, true);
                root.addEventListener('pointercancel', endDrag, true);
                root.addEventListener('blur', cancelScrollDrag);
                event.preventDefault();
                event.stopPropagation();
            };
            bar.addEventListener('pointerdown', onTrack);
            bar.addEventListener('keydown', onKey);
            bar.addEventListener('wheel', onWheel, { passive: false });
            viewport.addEventListener('wheel', rememberVerticalWheel, { passive: true });
            thumb.addEventListener('pointerdown', startDrag);
            thumb.addEventListener('lostpointercapture', endDrag);
            body.addEventListener('scroll', syncThumb, { passive: true });
            root.addEventListener('resize', schedule);
            const observer = typeof root.ResizeObserver === 'function' ? new root.ResizeObserver(schedule) : null;
            if (observer) { observer.observe(body); observer.observe(tree); observer.observe(card); }
            scrollControllers.set(body, {
                schedule,
                cleanup() {
                    endDrag();
                    if (pending) root.cancelAnimationFrame(pending);
                    if (observer) observer.disconnect();
                    root.removeEventListener('resize', schedule);
                    bar.removeEventListener('pointerdown', onTrack);
                    bar.removeEventListener('keydown', onKey);
                    bar.removeEventListener('wheel', onWheel);
                    viewport.removeEventListener('wheel', rememberVerticalWheel);
                    thumb.removeEventListener('pointerdown', startDrag);
                    thumb.removeEventListener('lostpointercapture', endDrag);
                    body.removeEventListener('scroll', syncThumb);
                    body.classList.remove('canvas-info-top-scroll-host');
                    if (!originalBodyId) body.removeAttribute('id');
                    bar.remove();
                    controls.remove();
                    card.classList.remove('canvas-info-external-controls');
                }
            });
            schedule();
        }

        function createHeader(tree) {
            let header = tree.querySelector(':scope > .canvas-info-metrics-header');
            if (header) return;
            header = document.createElement('div');
            header.className = 'canvas-info-metrics-header';
            const columns = document.createElement('div');
            columns.className = 'canvas-info-metrics-columns';
            order.forEach(key => {
                const label = document.createElement('span');
                label.className = `canvas-info-metric-${key}`;
                label.dataset.column = key;
                label.appendChild(document.createTextNode(labels[key]));
                if (key !== 'tree') {
                    const badge = document.createElement('small');
                    badge.className = 'canvas-info-range';
                    badge.dataset.rangeKey = key === 'visits' ? 'counted' : key;
                    showRange(badge);
                    label.appendChild(badge);
                }
                label.addEventListener('pointerdown', event => {
                    if (event.button !== 0 || event.target.closest('button')) return;
                    const startX = event.clientX, startY = event.clientY, pointerId = event.pointerId;
                    let dragging = false, hasPosition = false, reference = null, marker = null;
                    const sheet = card.closest('.canvas-info-lightbox-sheet');
                    const scale = sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 1;
                    columns.querySelectorAll('[data-column]').forEach(item => {
                        if (typeof item.getAnimations === 'function') item.getAnimations().forEach(animation => animation.finish());
                    });
                    const activate = () => { dragging = true; label.classList.add('is-dragging'); };
                    const holdTimer = root.setTimeout(activate, 200);
                    try { label.setPointerCapture(pointerId); } catch (_) { }
                    const move = e => {
                        if (e.pointerId !== pointerId) return;
                        if (!dragging && Math.hypot(e.clientX - startX, e.clientY - startY) < 10) return;
                        if (!dragging) { root.clearTimeout(holdTimer); activate(); }
                        hasPosition = true;
                        label.style.translate = `${(e.clientX - startX) / (scale || 1)}px 0`;
                        const siblings = order.filter(value => value !== key && (value === 'tree' || enabled[value])).map(value => columns.querySelector(`[data-column="${value}"]`)).filter(Boolean);
                        const next = siblings.find(item => { const r = item.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; }) || null;
                        reference = next ? next.dataset.column : null;
                        const remaining = order.filter(value => value !== key);
                        const insertAt = reference ? remaining.indexOf(reference) : remaining.length;
                        remaining.splice(insertAt, 0, key);
                        const changed = remaining.some((value, i) => value !== order[i]);
                        if (!marker) {
                            marker = document.createElement('div');
                            marker.className = 'canvas-info-column-drop-marker';
                            marker.setAttribute('aria-hidden', 'true');
                            columns.appendChild(marker);
                        }
                        const boundary = next ? next.getBoundingClientRect().left : (siblings.length ? siblings[siblings.length - 1].getBoundingClientRect().right : e.clientX);
                        marker.style.left = `${(boundary - columns.getBoundingClientRect().left) / (scale || 1)}px`;
                        marker.hidden = !changed;
                    };
                    const finish = e => {
                        if (e && e.pointerId !== pointerId) return;
                        root.clearTimeout(holdTimer);
                        const items = [...columns.querySelectorAll('[data-column]')];
                        const oldRects = dragging ? items.map(item => item.getBoundingClientRect()) : [];
                        root.removeEventListener('pointermove', move, true);
                        root.removeEventListener('pointerup', finish, true);
                        root.removeEventListener('pointercancel', cancel, true);
                        root.removeEventListener('keydown', onKey, true);
                        root.removeEventListener('blur', cancel);
                        label.removeEventListener('lostpointercapture', cancel);
                        resizeCleanups.delete(cancel);
                        label.classList.remove('is-dragging');
                        label.style.removeProperty('translate');
                        if (marker) marker.remove();
                        try { if (label.hasPointerCapture(pointerId)) label.releasePointerCapture(pointerId); } catch (_) { }
                        if (e && e.type === 'pointerup' && dragging && hasPosition) moveColumnBefore(key, reference);
                        const reduced = typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
                        if (dragging && !reduced) items.forEach((item, index) => {
                            if (typeof item.animate !== 'function') return;
                            const dx = (oldRects[index].left - item.getBoundingClientRect().left) / (scale || 1);
                            if (Math.abs(dx) > 0.5) item.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: 160, easing: 'ease-out' });
                        });
                    };
                    const cancel = () => finish();
                    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel(); } };
                    resizeCleanups.add(cancel);
                    root.addEventListener('pointermove', move, true);
                    root.addEventListener('pointerup', finish, true);
                    root.addEventListener('pointercancel', cancel, true);
                    root.addEventListener('keydown', onKey, true);
                    root.addEventListener('blur', cancel);
                    label.addEventListener('lostpointercapture', cancel);
                    event.preventDefault();
                    event.stopPropagation();
                });
                const earlier = document.createElement('button');
                const later = document.createElement('button');
                earlier.type = later.type = 'button';
                earlier.className = later.className = 'canvas-info-column-move';
                earlier.textContent = '‹'; later.textContent = '›';
                earlier.setAttribute('aria-label', `${labels[key]} ${isEn ? 'move left' : '左移'}`);
                later.setAttribute('aria-label', `${labels[key]} ${isEn ? 'move right' : '右移'}`);
                earlier.addEventListener('click', () => moveColumn(key, order[order.indexOf(key) - 1]));
                later.addEventListener('click', () => moveColumn(key, order[order.indexOf(key) + 1]));
                const resize = document.createElement('button');
                resize.type = 'button';
                resize.className = 'canvas-info-column-resize';
                resize.setAttribute('aria-label', `${labels[key]} ${isEn ? 'column width; use arrow keys' : '列宽，使用方向键调整'}`);
                resize.title = isEn ? 'Drag to resize' : '拖动调整列宽';
                const changeWidth = value => { widths[key] = Math.min(1600, Math.max(key === 'tree' ? 180 : 50, Math.round(value))); applyLayout(); };
                resize.addEventListener('pointerdown', event => {
                    if (event.button !== 0) return;
                    const start = event.clientX, initial = widths[key];
                    const sheet = card.closest('.canvas-info-lightbox-sheet');
                    const scale = sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 1;
                    const move = e => changeWidth(initial + (e.clientX - start) / (scale || 1));
                    const up = () => { root.removeEventListener('pointermove', move, true); root.removeEventListener('pointerup', up, true); root.removeEventListener('pointercancel', up, true); root.removeEventListener('blur', up); resizeCleanups.delete(up); saveLayout(); };
                    resizeCleanups.add(up);
                    root.addEventListener('pointermove', move, true); root.addEventListener('pointerup', up, true); root.addEventListener('pointercancel', up, true);
                    root.addEventListener('blur', up);
                    event.preventDefault(); event.stopPropagation();
                });
                resize.addEventListener('keydown', event => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    changeWidth(widths[key] + (event.key === 'ArrowRight' ? 10 : -10)); saveLayout(); event.preventDefault(); event.stopPropagation();
                });
                label.append(earlier, later, resize);
                columns.appendChild(label);
            });
            header.append(columns);
            tree.prepend(header);
            trees.add(tree);
            // A tree refresh replaces its header but leaves the external controls in place.
            if (scrollControllers.has(tree.parentElement)) return;
            const fields = document.createElement('details');
            fields.className = 'canvas-info-fields';
            const summary = document.createElement('summary');
            summary.textContent = labels.fields;
            fields.appendChild(summary);
            const panel = document.createElement('div');
            panel.className = 'canvas-info-fields-panel';
            ['created', 'visited', 'visits', 'wakes', 'activeTime'].forEach(key => {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = enabled[key];
                input.addEventListener('change', () => {
                    enabled[key] = input.checked;
                    card.classList.toggle(`canvas-info-hide-${key}`, !input.checked);
                    applyLayout(); saveLayout();
                });
                label.append(input, document.createTextNode(labels[key]));
                panel.appendChild(label);
            });
            fields.appendChild(panel);
            const controls = [createSettings(), fields, createExportControl()];
            const groupName = `canvas-info-controls-${++controlSequence}`;
            controls.forEach(control => control.setAttribute('name', groupName));
            if (!Object.hasOwn(root.HTMLDetailsElement.prototype, 'name')) {
                const closeOthers = current => controls.forEach(control => {
                    if (control !== current) control.open = false;
                });
                controls.forEach(control => {
                    control.querySelector('summary').addEventListener('click', () => {
                        if (!control.open) closeOthers(control);
                    });
                    control.addEventListener('toggle', () => {
                        if (control.open) closeOthers(control);
                    });
                });
            }
            header.append(...controls);
            setupTopScroll(tree, header);
        }

        function indentation(row, tree, styleCache) {
            let offset = 0;
            for (let node = row.parentElement; node && node !== tree; node = node.parentElement) {
                if (!node.classList.contains('tree-children')) continue;
                let amount = styleCache.get(node);
                if (amount == null) {
                    const style = root.getComputedStyle(node);
                    amount = (parseFloat(style.marginLeft) || 0) + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0);
                    styleCache.set(node, amount);
                }
                offset += amount;
            }
            return offset;
        }

        function onMetricClick(event) {
            event.stopPropagation();
            const button = event.target.closest('.canvas-info-trend');
            const row = event.currentTarget.closest('.tree-item');
            if (!button || closed || !row) return;
            event.preventDefault();
            const { nodeId, nodeType, nodeTitle, nodeUrl } = row.dataset;
            const { temporary, nodes } = getIndexes();
            const raw = nodes.get(nodeId);
            const folder = nodeType === 'folder';
            const url = folder ? '' : nodeUrl || raw?.url;
            if (!url && !folder) return;
            openTrends({
                origin: overviewOrigin(),
                identityRefs: [{ source: temporary ? 'temporary' : 'permanent', id: nodeId }],
                url, title: nodeTitle || raw?.title || url || labels.tree,
                favicon: row.querySelector('img.tree-icon')?.src,
                getReturnTarget: () => row,
                loadFolder: folder ? () => temporary ? raw : readPermanentNodeForPayload(nodeId) : null,
                lang: isEn ? 'en' : 'zh_CN'
            }, button, lifetime.signal);
        }

        function cell(metrics, key, text, description, spokenLabel = labels[key]) {
            const target = metrics.querySelector(`.canvas-info-metric-${key}`);
            if (!target) return;
            const value = target.querySelector('.canvas-info-metric-value');
            if (value.textContent !== text) value.textContent = text;
            target.title = description;
            target.querySelector('.canvas-info-metric-label').textContent = `${spokenLabel}：`;
        }

        function decorate(row, tree, indexes, styleCache, statsCache) {
            const id = String(row.dataset.nodeId || '');
            if (!id) return;
            const raw = indexes.nodes.get(id) || null;
            const isFolder = row.dataset.nodeType === 'folder';
            const url = row.dataset.nodeUrl || (raw && raw.url) || '';
            const item = raw || { id, url, nodeType: isFolder ? 'folder' : 'bookmark' };
            const forDate = { id, source: indexes.temporary ? 'temporary' : 'permanent', rawItem: item };
            let metrics = row.querySelector(':scope > .canvas-info-metrics');
            if (!metrics) {
                metrics = document.createElement('span');
                metrics.className = 'canvas-info-metrics canvas-info-metrics-columns';
                metrics.addEventListener('click', onMetricClick);
                order.filter(key => key !== 'tree').forEach(key => {
                    const part = document.createElement('span');
                    part.className = `canvas-info-metric-${key}`;
                    const label = document.createElement('span');
                    label.className = 'canvas-info-metric-label';
                    const value = document.createElement('span');
                    value.className = 'canvas-info-metric-value';
                    part.append(label, value);
                    metrics.appendChild(part);
                });
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'canvas-info-trend';
                button.setAttribute('aria-haspopup', 'dialog');
                metrics.append(button);
                row.prepend(metrics);
            }
            const trend = metrics.querySelector('.canvas-info-trend');
            trend.hidden = !isFolder && !url;
            trend.title = isEn ? 'Usage trends' : '使用趋势';
            trend.setAttribute('aria-label', trend.title + ' · ' + (row.dataset.nodeTitle || raw?.title || url || labels.tree));
            const indent = `${indentation(row, tree, styleCache)}px`;
            metrics.style.setProperty('--canvas-info-indent', indent);
            row.style.setProperty('--canvas-info-row-indent', indent);
            let created = null;
            try { if (typeof getBookmarkItemCreationTime === 'function') created = getBookmarkItemCreationTime(forDate); } catch (_) { }
            cell(metrics, 'created', (created && created.dateOnly) || '—', (created && created.text) || labels.unknown);
            metrics.querySelector('.canvas-info-metric-created').classList.toggle('is-match', highlights.created.enabled && !!created?.timestamp && inRange(created.timestamp, timeSettings.created));

            let stats = null;
            if (status === 'ready' && service && typeof service.getBookmarkStatsFromIndex === 'function' && (!isFolder || raw)) {
                if (statsCache.has(item)) stats = statsCache.get(item);
                else {
                    try { stats = service.getBookmarkStatsFromIndex(item, windowIndex); } catch (_) { }
                    statsCache.set(item, stats);
                }
            }
            const waiting = status === 'pending';
            const rawLast = Number(stats && stats.lastVisitTime) || 0;
            const last = rawLast > 0 && Number.isFinite(new Date(rawLast).getTime()) ? rawLast : 0;
            const count = Number(stats && stats.visitCount) || 0;
            const lastText = last > 0 ? dateFormatter.format(new Date(last)) : (waiting ? '…' : '—');
            const countUnavailable = timeSettings.counted.preset !== 'all' && metricUnavailable.counted;
            const countPending = timeSettings.counted.preset !== 'all' && (windowStatus === 'pending' || countUnavailable);
            const countText = countPending ? (windowStatus === 'pending' ? '…' : '—') : count > 0 ? count.toLocaleString(locale) : (waiting ? '…' : '—');
            const missing = waiting ? labels.pending : (stats ? labels.empty : labels.unknown);
            cell(metrics, 'visited', lastText, last > 0 ? new Date(last).toLocaleString(locale) : missing);
            metrics.querySelector('.canvas-info-metric-visited').classList.toggle('is-match', highlights.visited.enabled && last > 0 && inRange(last, timeSettings.visited));
            cell(metrics, 'visits', countText, countUnavailable ? (isEn ? 'This visit period is unavailable' : '该时间范围的逐日明细不可用') : stats && isFolder ? labels.folder : (count > 0 ? labels.visits : missing), isFolder ? labels.folder : labels.visits);
            const wakes = Number(stats?.wakeCount) || 0, duration = Number(stats?.activeTimeMs) || 0;
            for (const key of ['wakes', 'activeTime']) {
                const isKeyPending = timeSettings[key].preset !== 'all' && windowStatus === 'pending';
                const unavailable = timeSettings[key].preset !== 'all' && metricUnavailable[key];
                const value = key === 'wakes' ? (wakes > 0 ? wakes.toLocaleString(locale) : '—') : service?.formatActiveTime?.(duration, true) || '—';
                const title = key === 'wakes' ? labels.wakes : `${service?.formatActiveTime?.(duration) || '—'}${stats?.lastActiveTime ? ` · ${new Date(stats.lastActiveTime).toLocaleString(locale)}` : ''}`;
                cell(metrics, key, waiting || isKeyPending ? '…' : unavailable ? '—' : value, unavailable ? labels.unknown : title, labels[key]);
            }
            for (const key of highlightKeys) {
                const config = highlights[key];
                const target = metrics.querySelector(`.canvas-info-metric-${key}`);
                const rangeKey = key === 'visits' ? 'counted' : key;
                const pending = timeSettings[rangeKey].preset !== 'all' && (windowStatus === 'pending' || metricUnavailable[rangeKey]);
                const value = key === 'wakes' ? wakes : key === 'activeTime' ? duration / 60000 : count;
                const match = config.enabled && stats && !waiting && !pending
                    ? config.tiers.reduce((best, tier) => value >= tier.threshold && (!best || tier.threshold > best.threshold) ? tier : best, null)
                    : null;
                target.classList.toggle('is-count-match', !!match);
                if (!match) {
                    target.style.removeProperty('--canvas-info-visit-color');
                    continue;
                }
                target.style.setProperty('--canvas-info-visit-color', match.color || palette[key][match.threshold]);
                const unit = key === 'activeTime' ? (isEn ? ' min' : ' 分钟') : '';
                const description = `${labels[key]} ≥ ${match.threshold}${unit}`;
                const baseLabel = key === 'visits' && isFolder ? labels.folder : labels[key];
                target.title += ` · ${description}`;
                target.querySelector('.canvas-info-metric-label').textContent = isEn ? `${baseLabel} (${description}):` : `${baseLabel}（${description}）：`;
            }
        }

        function refresh() {
            if (closed) return;
            const revision = ++generation;
            const indexes = getIndexes();
            const styleCache = new WeakMap();
            const statsCache = new WeakMap();
            const work = [];
            card.querySelectorAll('.bookmark-tree').forEach(tree => {
                createHeader(tree);
                tree.querySelectorAll('.tree-item[data-node-id]').forEach(row => work.push({ row, tree }));
            });
            let cursor = 0;
            function batch() {
                if (closed || revision !== generation) return;
                const end = Math.min(cursor + 80, work.length);
                while (cursor < end) {
                    const { row, tree } = work[cursor++];
                    if (card.contains(row)) {
                        decorate(row, tree, indexes, styleCache, statsCache);
                    }
                }
                if (cursor < work.length) frame = root.requestAnimationFrame(batch);
                else { frame = 0; scrollControllers.forEach(controller => controller.schedule()); }
            }
            batch();
        }

        function schedule() {
            if (closed) return;
            if (frame) root.cancelAnimationFrame(frame);
            frame = root.requestAnimationFrame(() => { frame = 0; refresh(); });
        }

        const observer = new MutationObserver(records => {
            if (records.some(record => {
                if (record.type === 'attributes') return true;
                return Array.from(record.addedNodes).concat(Array.from(record.removedNodes)).some(node =>
                    node.nodeType === 1 && (node.matches('.tree-item[data-node-id], .bookmark-tree') || node.querySelector('.tree-item[data-node-id], .bookmark-tree')));
            })) schedule();
        });
        observer.observe(card, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-node-id', 'data-node-url', 'data-node-type'] });
        const themeObserver = new MutationObserver(() => {
            for (const key of highlightKeys) palette[key] = numberPalette(key, highlights[key].tiers);
            card.querySelectorAll('[data-highlight-metric] input[data-shade]').forEach(input => {
                const key = input.closest('[data-highlight-metric]').dataset.highlightMetric;
                input.value = palette[key][input.dataset.shade];
            });
            schedule();
        });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        const onStats = () => {
            if (service && (typeof service.ensureMetrics === 'function' || (typeof service.isCacheReady === 'function' && service.isCacheReady()))) {
                status = 'ready';
                // The service may replace its map after a background reconciliation.
                updateVisitWindow({ silent: windowIndex !== null });
                return;
            }
            schedule();
        };
        root.addEventListener('canvas-history-stats-updated', onStats);
        applyLayout();
        updateVisitWindow();
        refresh();
        function scheduleMidnight() {
            const next = new Date();
            next.setHours(24, 0, 0, 0);
            midnightTimer = root.setTimeout(() => {
                updateVisitWindow();
                scheduleMidnight();
            }, Math.max(1, next.getTime() - Date.now()));
        }
        scheduleMidnight();

        if (typeof ensurePermanentBookmarkDateCacheLoaded === 'function' && !card.classList.contains('temp-canvas-node')) {
            (async () => { try { await ensurePermanentBookmarkDateCacheLoaded(); } catch (_) { } schedule(); })();
        }
        if (!card.classList.contains('temp-canvas-node') && typeof getBookmarkTreeSnapshot === 'function') {
            (async () => {
                try {
                    const snapshot = await getBookmarkTreeSnapshot();
                    if (closed) return;
                    savedTreeIndex = buildIndex(snapshot && snapshot.tree);
                    schedule();
                } catch (_) { }
            })();
        }

        const origin = overviewOrigin();
        const key = origin.sectionId ? 'temp-section:' + origin.sectionId
            : origin.copyId ? 'permanent-copy:' + origin.copyId : 'permanent-main:permanent-section';
        const reader = () => exportOverview('json', true);
        overviewReaders.set(key, reader);
        return () => {
            if (overviewReaders.get(key) === reader) overviewReaders.delete(key);
            closed = true;
            lifetime.abort();
            generation++;
            observer.disconnect();
            themeObserver.disconnect();
            root.removeEventListener('canvas-history-stats-updated', onStats);
            if (frame) root.cancelAnimationFrame(frame);
            if (midnightTimer) root.clearTimeout(midnightTimer);
            resizeCleanups.forEach(cleanup => cleanup());
            settingsCleanups.forEach(cleanup => cleanup());
            scrollControllers.forEach(controller => controller.cleanup());
            scrollControllers.clear();
            trees.forEach(tree => {
                tree.querySelectorAll('.tree-item[data-node-id]').forEach(row => row.style.removeProperty('--canvas-info-row-indent'));
                tree.querySelectorAll('.canvas-info-metrics-header, .canvas-info-metrics').forEach(el => el.remove());
            });
            ['created', 'visited', 'visits', 'wakes', 'activeTime'].forEach(key => card.classList.remove(`canvas-info-hide-${key}`));
            ['before-width', 'after-width', 'tree-width', 'grid-template', ...defaults.order.map(key => `${key}-position`), ...defaults.order.filter(key => key !== 'tree').map(key => `${key}-size`)].forEach(key => card.style.removeProperty(`--canvas-info-${key}`));
        };
    }

    root.CanvasInfoMetrics = { readOverview, trendColors, attach, warmTrends, openTrends, get loadingTrends() { return !!pendingTrends && !pendingTrends.signal.aborted; } };
})(window);
