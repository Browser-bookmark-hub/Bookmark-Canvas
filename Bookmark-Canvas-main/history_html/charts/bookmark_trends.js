import { readBookmarkDays } from './bookmark_days.js';
import { DAY_MS, localDay } from '../tracking/time_tracking_core.js';

function element(parent, tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
}

function duration(ms, zh) {
    if (!ms) return zh ? '0 秒' : '0s';
    if (ms < 1000) return zh ? '不足 1 秒' : 'Under 1s';
    const seconds = Math.floor(ms / 1000);
    const values = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    const units = zh ? ['小时', '分', '秒'] : ['h', 'm', 's'];
    return values.map((n, i) => n ? n + units[i] : '').filter(Boolean).join(' ');
}

// Each grid uses the same dates. Linking the pointers keeps one tooltip and
// one vertical marker per grid without synchronizing three separate charts.
function chartOptions(host, rows, metrics, zh, format, motion) {
    const style = getComputedStyle(host);
    const ink = style.getPropertyValue('--text-secondary').trim();
    const rule = 'color-mix(in srgb, ' + ink + ' 22%, transparent)';
    const narrow = host.clientWidth < 440;
    const rowHeight = host.clientHeight / metrics.length;
    const dates = rows.map(({ date }) => `${date.getUTCMonth() + 1}/${date.getUTCDate()}`);
    const dayLabel = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
        timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
    });
    const options = {
        animation: motion, animationDuration: 440, animationDurationUpdate: 350,
        animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut',
        grid: [], xAxis: [], yAxis: [], series: [],
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
        tooltip: {
            trigger: 'axis', confine: true, transitionDuration: motion ? 0.4 : 0,
            axisPointer: { type: 'line', snap: true, lineStyle: { color: ink, type: 'dashed', opacity: 0.55 } },
            className: 'usage-trends-tip', backgroundColor: style.getPropertyValue('--bg-primary').trim(),
            borderColor: rule, borderWidth: 1, padding: [10, 14], textStyle: { color: ink, fontSize: 12 },
            formatter(params) {
                const row = rows[params[0]?.dataIndex];
                if (!row) return '';
                // Only translated labels and formatted numbers go into the HTML tooltip.
                return '<strong>' + dayLabel.format(row.date) + '</strong>' + metrics.map(m =>
                    `<div><i style="background:${m.color}"></i>${m.label}<b>${format(m.key, row[m.key])}</b></div>`
                ).join('');
            }
        }
    };
    metrics.forEach(({ key, label, color }, index) => {
        const values = rows.map(r => r[key]);
        const max = Math.max(...values);
        const time = key === 'time';
        const divisor = !time ? 1 : max >= 3600000 ? 3600000 : max >= 60000 ? 60000 : 1000;
        const unit = !time ? '' : divisor === 3600000 ? 'h' : divisor === 60000 ? 'm' : 's';
        options.grid.push({
            left: narrow ? 52 : 66, right: narrow ? 20 : 26,
            top: rowHeight * index + 12, height: rowHeight - 30,
            outerBoundsMode: 'none'
        });
        options.xAxis.push({
            type: 'category', gridIndex: index, data: dates,
            axisTick: { show: false }, axisLine: { lineStyle: { color: rule } },
            axisLabel: {
                color: ink, fontSize: 11, hideOverlap: true, showMaxLabel: true,
                interval: Math.ceil(rows.length / (narrow ? 4 : 8)) - 1
            }
        });
        options.yAxis.push({
            type: 'value', gridIndex: index, min: 0, splitNumber: 3,
            minInterval: time ? 0 : 1, max: max ? null : 1,
            name: label, nameLocation: 'middle', nameGap: narrow ? 34 : 44,
            nameTextStyle: { color: ink, fontSize: 11 },
            axisLabel: { color: ink, fontSize: 11, formatter: n => n + unit },
            splitLine: { lineStyle: { color: rule, type: 'dashed' } }
        });
        options.series.push({
            id: 'metric-' + index, type: 'bar', name: label, xAxisIndex: index, yAxisIndex: index,
            barMaxWidth: 42, barWidth: '68%', data: values.map(n => n == null ? null : n / divisor),
            itemStyle: {
                borderRadius: [4, 4, 0, 0],
                color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                    colorStops: [{ offset: 0, color }, { offset: 1, color: color + '99' }] }
            },
            emphasis: { itemStyle: { color } }
        });
    });
    return options;
}

function localDateValue(date) {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function todayDateValue() {
    // Match the chart's UTC-midnight encoding of local calendar dates.
    return localDateValue(new Date(localDay(Date.now()) * DAY_MS));
}

function parseDateValue(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null;
}

function compareDateValues(a, b) {
    return String(a || '').localeCompare(String(b || ''));
}

function csvCell(value) {
    return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

export function trendCsvHeaders(period, zh) {
    const withPeriod = label => zh ? `${label}（${period}）` : `${label} (${period})`;
    return zh
        ? ['日期', withPeriod('访问次数'), withPeriod('唤醒次数'), withPeriod('综合毫秒')]
        : ['date', withPeriod('visits'), withPeriod('wakes'), withPeriod('activeTimeMs')];
}

export function trendExportName(rows, name, kind, zh) {
    const prefix = zh ? '书签画布' : 'Bookmark-Canvas';
    const type = kind === 'domain' ? (zh ? '域名' : 'Domain')
        : kind === 'folder' ? (zh ? '文件夹' : 'Folder') : (zh ? '书签' : 'Bookmark');
    // Leave space for both dates, the extension and the browser's duplicate suffix.
    const clean = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, '-');
    const part = Array.from(clean).slice(0, 48).join('') || type;
    const stamp = row => localDateValue(row.date).replaceAll('-', '');
    return [prefix, type, part, stamp(rows[0]), stamp(rows.at(-1))].join('-');
}

function trendPeriod(rows, zh) {
    const date = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
        timeZone: 'UTC', year: 'numeric', month: zh ? 'long' : 'short', day: 'numeric'
    });
    const start = date.format(rows[0].date);
    const end = date.format(rows.at(-1).date);
    const range = rows.length === 1 ? start : start + (zh ? ' 至 ' : ' – ') + end;
    return range + (zh ? ` · 共 ${rows.length} 天` : ` · ${rows.length} day${rows.length === 1 ? '' : 's'}`);
}

// Embed the displayed favicon so the saved SVG needs neither a cache nor extension URLs.
async function exportFavicon(icon) {
    if (!icon) return null;
    try {
        if (!icon.complete) await icon.decode();
        if (!icon.naturalWidth || !icon.naturalHeight) return null;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 40;
        const scale = 40 / Math.max(icon.naturalWidth, icon.naturalHeight);
        const width = icon.naturalWidth * scale, height = icon.naturalHeight * scale;
        canvas.getContext('2d').drawImage(icon, (40 - width) / 2, (40 - height) / 2, width, height);
        return canvas.toDataURL('image/png');
    } catch {
        // A broken or cross-origin icon must not block the chart download.
        return null;
    }
}

// Build one self-contained SVG for both the PNG and the vector fallback.
// A separate, static chart keeps narrow panels, hover markers and animations out of the file.
function trendImage(charts, plot, options, { heading, name, kind, icon, period, detail, warning }) {
    const width = 900, height = 612;
    const style = getComputedStyle(plot);
    const ink = style.getPropertyValue('--text-primary').trim();
    const secondary = style.getPropertyValue('--text-secondary').trim();
    const color = kind === 'folder' ? '#d89727' : style.getPropertyValue('--accent-primary').trim();
    const host = element(plot.parentNode, 'div');
    host.style.cssText = `position:fixed;left:-10000px;top:0;visibility:hidden;width:${width}px;height:${height}px`;
    let copy;
    try {
        copy = charts.init(host);
        copy.setOption(options(host));
        const chartSvg = host.querySelector('svg').cloneNode(true);

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', width);
        svg.setAttribute('font-family', 'system-ui, sans-serif');
        host.append(svg);
        function add(tag, attrs) {
            const node = document.createElementNS(svg.namespaceURI, tag);
            for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
            svg.append(node);
            return node;
        }
        function label(text, x, y, size, weight = 400, wrap = false) {
            const node = add('text', { x, y, fill: weight > 400 ? ink : secondary,
                'font-size': size, 'font-weight': weight });
            const limit = width - x - 42;
            node.textContent = text;
            const length = node.getComputedTextLength();
            if (length <= limit) return { width: length, extra: 0 };

            // Measure in the export font. Keep combined characters and emoji intact.
            const chars = Array.from(new Intl.Segmenter().segment(text), part => part.segment);
            const suffix = wrap ? '' : '…';
            let widest = 0, extra = 0;
            node.textContent = '';
            for (let start = 0; start < chars.length;) {
                const line = document.createElementNS(svg.namespaceURI, 'tspan');
                line.setAttribute('x', x);
                line.setAttribute('y', y + extra);
                node.append(line);
                // Bound each search to the next line even for very large pasted titles.
                let low = start + 1, high = Math.min(start + 64, chars.length);
                while (high < chars.length) {
                    line.textContent = chars.slice(start, high).join('') + suffix;
                    if (line.getComputedTextLength() > limit) break;
                    low = high;
                    high = Math.min(start + 2 * (high - start), chars.length);
                }
                while (low < high) {
                    const mid = Math.ceil((low + high) / 2);
                    line.textContent = chars.slice(start, mid).join('') + suffix;
                    if (line.getComputedTextLength() <= limit) low = mid;
                    else high = mid - 1;
                }
                if (wrap && low < chars.length && /[a-z0-9]/i.test(chars[low]) && /[a-z0-9]/i.test(chars[low - 1])) {
                    const space = chars.slice(start, low).lastIndexOf(' ');
                    if (space > 0) low = start + space + 1;
                }
                line.textContent = chars.slice(start, low).join('') + suffix;
                widest = Math.max(widest, line.getComputedTextLength());
                if (!wrap || low === chars.length) break;
                start = low;
                extra += 22;
            }
            return { width: widest, extra };
        }
        const background = add('rect', { width, fill: style.getPropertyValue('--bg-primary').trim() || '#fff' });
        const badgeX = 44 + Math.ceil(label(heading, 28, 43, 22, 650).width);
        const badge = add('rect', { x: badgeX, y: 17, height: 34, rx: 10, fill: color, 'fill-opacity': 0.14 });
        if (icon) {
            add('image', { href: icon, x: badgeX + 12, y: 24, width: 20, height: 20 });
        } else if (kind === 'domain') {
            add('path', { transform: `translate(${badgeX + 12} 24)`, stroke: color, 'stroke-width': 1.5, fill: 'none',
                d: 'M1 10a9 9 0 1 0 18 0a9 9 0 1 0-18 0M6 10a4 9 0 1 0 8 0a4 9 0 1 0-8 0M1 10h18' });
        } else {
            add('path', { transform: `translate(${badgeX + 12} 25)`, fill: color,
                d: kind === 'folder' ? 'M0 3Q0 1 2 1H7L10 4H18Q20 4 20 6V15Q20 17 18 17H2Q0 17 0 15Z'
                    : 'M3 2Q3 0 5 0H15Q17 0 17 2V18L10 14L3 18Z' });
        }
        const title = label(name, badgeX + 40, 40, 16, 600, true);
        badge.setAttribute('width', Math.ceil(title.width) + 54);
        badge.setAttribute('height', 34 + title.extra);
        const top = (warning ? 154 : 130) + title.extra;
        const total = top + height + 16;
        svg.setAttribute('height', total);
        svg.setAttribute('viewBox', `0 0 ${width} ${total}`);
        background.setAttribute('height', total);
        chartSvg.setAttribute('y', top);
        if (kind !== 'bookmark') {
            label(period, 28, 76 + title.extra, 15);
            label(detail, 28, 100 + title.extra, 14);
        } else {
            label(detail, 28, 76 + title.extra, 14);
            label(period, 28, 100 + title.extra, 15);
        }
        if (warning) label(warning, 28, 124 + title.extra, 14);
        add('rect', { x: 28, y: top - 14, width: width - 56, height: 1, fill: secondary, opacity: 0.2 });
        svg.append(chartSvg);
        return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
    } finally {
        copy?.dispose();
        host.remove();
    }
}

async function svgBlobToPngBlob(svgBlob) {
    const image = new Image();
    image.src = URL.createObjectURL(svgBlob);
    try {
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth * 2;
        canvas.height = image.naturalHeight * 2;
        const context = canvas.getContext('2d');
        if (!context) return null;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    } finally {
        URL.revokeObjectURL(image.src);
    }
}

function createDateEditor(parent, name, legendText, initialValue, zh) {
    const fieldset = element(parent, 'fieldset', 'usage-trends-date-editor');
    element(fieldset, 'legend', '', legendText);
    const partsHost = element(fieldset, 'div', 'usage-trends-date-parts');
    partsHost.lang = zh ? 'zh-CN' : 'en-US';
    const order = zh ? ['year', 'month', 'day'] : ['month', 'day', 'year'];
    const labels = zh ? { year: '年', month: '月', day: '日' } : { year: 'Year', month: 'Month', day: 'Day' };
    const fields = {};
    for (const part of order) {
        const partLabel = element(partsHost, 'label', `usage-trends-date-part is-${part}`);
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = 'off';
        input.maxLength = part === 'year' ? 4 : 2;
        input.pattern = part === 'year' ? '[0-9]{4}' : '[0-9]{1,2}';
        input.required = true;
        input.placeholder = part === 'year' ? 'YYYY' : part === 'month' ? 'MM' : 'DD';
        input.dataset.dateName = name;
        input.dataset.datePart = part;
        input.title = labels[part];
        input.setAttribute('aria-label', `${legendText} ${labels[part]}`);
        partLabel.append(input);
        if (zh) element(partLabel, 'span', '', labels[part]).setAttribute('aria-hidden', 'true');
        fields[part] = input;
    }
    const setValue = value => {
        const [year = '', month = '', day = ''] = String(value || '').split('-');
        fields.year.value = year;
        fields.month.value = month;
        fields.day.value = day;
    };
    const getValue = () => `${fields.year.value.trim()}-${fields.month.value.trim().padStart(2, '0')}-${fields.day.value.trim().padStart(2, '0')}`;
    setValue(initialValue);
    return { fieldset, setValue, getValue, focusMonth() {
        fields.month.focus();
        fields.month.select();
    } };
}

export function selectTrendRows(snapshot, selectedRange) {
    const rows = Array.isArray(snapshot) ? snapshot : [];
    if (!selectedRange || selectedRange.preset === 'all') return rows.slice();
    if (selectedRange.preset === 'custom') {
        return rows.filter(row => {
            const date = localDateValue(row.date);
            return compareDateValues(date, selectedRange.start) >= 0 && compareDateValues(date, selectedRange.end) <= 0;
        });
    }
    const days = Number(selectedRange.preset);
    return Number.isInteger(days) && days > 0 ? rows.slice(-days) : rows.slice();
}

function trendWarning(data, t) {
    return [
        data.availability?.visits === 'partial' && t('部分访问记录读取失败，仅显示已读取的次数。', 'Some visits could not be read. Only available visits are shown.'),
        data.availability?.visits === 'unavailable' && t('访问记录读取失败，访问次数不可用。', 'Visit counts are unavailable because history could not be read.'),
        data.availability?.tracking === 'unavailable' && t('时间追踪读取失败，唤醒次数与综合时长不可用。', 'Wakes and composite time are unavailable because tracking could not be read.')
    ].filter(Boolean).join(' ');
}

function trendExportRows(rows) {
    return rows.map(row => ({ date: localDateValue(row.date), visits: row.visits, wakes: row.wakes, activeTimeMs: row.time }));
}

function buildTrendProtocol({ exportRows, identity, kind, objectName, url, capturedAt, origin, period, data, warning, t }) {
    const objectType = identity.sourceSectionId ? 'section' : kind;
    // The chart labels local calendar days. Encode the labels at UTC midnight, including across DST.
    const range = { start: Date.parse(exportRows[0].date), end: Date.parse(exportRows.at(-1).date) + DAY_MS };
    const item = { ...identity, objectType, type: kind === 'bookmark' ? 'bookmark' : 'folder',
        title: objectName, url: kind === 'bookmark' ? url : '', searchMeta: { daily: exportRows } };
    return window.CanvasExportInfo.addToProtocol({
        format: 'bookmark-canvas-section', schemaVersion: 2, sectionType: 'temporary',
        id: 'trend-export-' + Date.now(), title: objectName, source: 'usage-trend',
        ...(identity.identityStatus ? { sectionMeta: { identityStatus: identity.identityStatus } } : {}),
        items: [item]
    }, {
        capturedAt, ranges: { visitCountRange: range, wakeCountRange: range, activeTimeRange: range },
        scope: { kind: 'usage-trend', objectType, origin, period, uniqueUrls: data.count, partialVisits: data.partialVisits, availability: data.availability },
        guide: t('searchMeta.daily 为本地逐日访问次数、唤醒次数和综合毫秒。趋势 ranges 用 UTC 零点毫秒编码本地日期，请按 UTC 读取年月日，勿再次转换时区。含起始日，不含结束日。多个 ID 共用一份统计。',
            'searchMeta.daily lists visits, wakes and weighted milliseconds per local day. Trend ranges encode local dates as UTC midnight milliseconds. Read the UTC date without a timezone conversion. Start inclusive, end exclusive. Linked IDs share one series.')
            + t(' availability 描述本次读取结果，不保证覆盖整个期间。null 表示不可用。', ' availability describes this read and does not guarantee historical coverage. Null means unavailable.')
            + (warning ? ' ' + warning : '')
    });
}

// Use the same daily query and serializer as the chart, without opening a dialog.
export async function readTrendProtocol({ node, identity, start, end, zh }) {
    if (typeof start !== 'string' || typeof end !== 'string' || !parseDateValue(start) || !parseDateValue(end) || start > end) {
        throw new Error('Expected inclusive local dates YYYY-MM-DD');
    }
    const today = localDay(Date.now());
    if (Date.parse(start) < (today - 89) * DAY_MS || Date.parse(end) > today * DAY_MS) {
        throw new Error('Trend dates must be within the last 90 local days');
    }
    const kind = node.url ? 'bookmark' : 'folder';
    const data = await readBookmarkDays(node.url, kind === 'folder' ? async () => node : null, undefined, { readOnly: true });
    const rows = selectTrendRows(data.rows, { preset: 'custom', start, end });
    if (!rows.length || localDateValue(rows[0].date) !== start || localDateValue(rows.at(-1).date) !== end) {
        throw new Error('No matching daily window');
    }
    const t = (cn, en) => zh ? cn : en;
    return buildTrendProtocol({ exportRows: trendExportRows(rows), identity, kind, objectName: node.title || node.url || '',
        url: node.url, capturedAt: new Date().toISOString(), origin: 'canvas-research',
        period: start + t('至', ' – ') + end, data, warning: trendWarning(data, t), t });
}

export async function openBookmarkTrends({ url, title, favicon, loadFolder, loadDomain, lang, initialDays, initialRange, onClose, identityRefs = [], getIdentity, origin }, signal) {
    const kind = loadDomain ? 'domain' : loadFolder ? 'folder' : 'bookmark';
    const loadGroup = loadDomain ? async () => ({ children: await loadDomain() }) : loadFolder;
    // Open at the final size, after both the renderer and the snapshot are ready.
    const [charts, data] = await Promise.all([
        import('../vendor/echarts.min.js'), readBookmarkDays(url, loadGroup, signal)
    ]);
    if (signal?.aborted) return;
    const capturedAt = new Date().toISOString();
    const zh = lang === 'zh_CN';
    const t = (cn, en) => zh ? cn : en;
    const dialog = element(document.body, 'dialog', 'usage-trends');
    dialog.setAttribute('aria-labelledby', 'usage-trends-title');
    dialog.setAttribute('closedby', 'any');
    const header = element(dialog, 'header', 'usage-trends-head');
    const heading = element(header, 'div', 'usage-trends-title');
    element(heading, 'h2', '', t('使用趋势', 'Usage trends')).id = 'usage-trends-title';
    const objectName = String(title || '').trim() || url || t('书签根目录', 'Bookmark root');
    const object = element(heading, 'div', 'usage-trends-object');
    object.dataset.objectType = kind;
    object.title = url || objectName;
    const iconUrl = !loadGroup && (favicon || window.getFaviconUrl?.(url));
    if (iconUrl) {
        const icon = element(object, 'img');
        icon.alt = '';
        icon.dataset.bookmarkUrl = url;
        icon.addEventListener('error', () => {
            icon.style.display = 'none';
            const fallback = document.createElement('i');
            fallback.className = 'fas fa-bookmark';
            fallback.setAttribute('aria-hidden', 'true');
            icon.before(fallback);
        }, { once: true });
        icon.src = iconUrl;
    } else {
        element(object, 'i', loadDomain ? 'fas fa-globe' : loadFolder ? 'fas fa-folder' : 'fas fa-bookmark').setAttribute('aria-hidden', 'true');
    }
    const objectNameLabel = element(object, 'span', 'usage-trends-object-name', objectName);
    objectNameLabel.title = url || objectName;
    const scope = loadGroup ? element(heading, 'small', 'usage-trends-scope') : null;
    const close = element(header, 'button', 'usage-trends-close');
    close.title = t('关闭', 'Close');
    close.setAttribute('aria-label', close.title);
    element(close, 'i', 'fas fa-times').setAttribute('aria-hidden', 'true');
    close.onclick = () => dialog.close();
    const toolbar = element(dialog, 'div', 'usage-trends-tools');
    const exportTools = element(toolbar, 'div', 'usage-trends-export');
    exportTools.setAttribute('aria-label', t('趋势导出', 'Trend exports'));
    const ranges = element(toolbar, 'div', 'usage-trends-ranges');
    ranges.setAttribute('role', 'group');
    ranges.setAttribute('aria-label', t('统计范围', 'Date range'));
    const customForm = element(toolbar, 'form', 'usage-trends-custom');
    customForm.hidden = true;
    customForm.noValidate = true;
    const customStart = createDateEditor(customForm, 'start', t('开始日期', 'Start date'), '', zh);
    const customEnd = createDateEditor(customForm, 'end', t('结束日期（含当天）', 'End date (inclusive)'), '', zh);
    const customActions = element(customForm, 'div', 'usage-trends-custom-actions');
    const customApply = element(customActions, 'button', '', t('应用', 'Apply'));
    customApply.type = 'submit';
    const customCancel = element(customActions, 'button', '', t('取消', 'Cancel'));
    customCancel.type = 'button';
    const exportButton = (format, label) => {
        const button = element(exportTools, 'button', '', label);
        button.type = 'button';
        button.dataset.exportFormat = format;
        return button;
    };
    const imageExportLabel = t('保存图片', 'Save image');
    const imageExport = exportButton('png', imageExportLabel);
    imageExport.title = t('保存当前趋势图表的 PNG 图片', 'Save the current trend chart as a PNG image');
    const csvExport = exportButton('csv', t('导出 CSV', 'Export CSV'));
    const jsonExport = exportButton('json', t('导出 JSON', 'Export JSON'));
    const status = element(dialog, 'p', 'usage-trends-status');
    status.setAttribute('role', 'status');
    const scroll = element(dialog, 'div', 'usage-trends-scroll');
    const stage = element(scroll, 'div', 'usage-trends-stage');
    const plot = element(stage, 'div', 'usage-trends-plot');
    plot.tabIndex = 0;
    plot.setAttribute('aria-label', t('按左右方向键查看每日数据', 'Use the arrow keys to inspect daily values'));
    const live = element(dialog, 'span', 'usage-trends-live');
    live.setAttribute('aria-live', 'polite');
    const periods = initialRange?.preset === '1' ? [1, 7, 30, 90] : [7, 30, 90];
    const initialPreset = initialRange?.preset === 'custom' && parseDateValue(initialRange.start) && parseDateValue(initialRange.end)
        ? { preset: 'custom', start: initialRange.start, end: initialRange.end }
        : initialRange?.preset === 'all'
            ? { preset: 'all' }
            : periods.includes(initialDays)
                ? { preset: String(initialDays) }
                : { preset: '30' };
    let selectedRange = initialPreset;
    let chart, observer, themeObserver, snapshot, rows, selected = -1;
    const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const format = (key, n) => n == null ? '—' : key === 'time'
        ? duration(n, zh) : n.toLocaleString(zh ? 'zh-CN' : 'en-US') + t(' 次', '');
    const { trendColors } = window.CanvasInfoMetrics;
    const metrics = [
        { key: 'visits', label: t('访问次数', 'Visits'), color: trendColors.visits },
        { key: 'wakes', label: t('唤醒次数', 'Wakes'), color: trendColors.wakes },
        { key: 'time', label: t('综合时长', 'Composite time'), color: trendColors.activeTime }
    ];
    const rangeButtons = new Map();
    const setRangeButtonState = () => {
        for (const [preset, button] of rangeButtons) {
            button.setAttribute('aria-pressed', String(selectedRange.preset === preset));
        }
    };
    const showCustomForm = () => {
        const fallbackEnd = snapshot?.at(-1)?.date ? localDateValue(snapshot.at(-1).date) : todayDateValue();
        const fallbackStart = snapshot?.[Math.max(0, (snapshot?.length || 1) - 30)]?.date
            ? localDateValue(snapshot[Math.max(0, snapshot.length - 30)].date)
            : fallbackEnd;
        customStart.setValue(selectedRange.preset === 'custom' ? selectedRange.start : fallbackStart);
        customEnd.setValue(selectedRange.preset === 'custom' ? selectedRange.end : fallbackEnd);
        customForm.hidden = false;
        customStart.focusMonth();
    };
    const addRangeButton = (preset, label, title) => {
        const button = element(ranges, 'button', '', label);
        button.type = 'button';
        button.title = title;
        button.setAttribute('aria-pressed', 'false');
        button.dataset.preset = preset;
        rangeButtons.set(preset, button);
        button.onclick = () => {
            if (preset === 'custom') {
                showCustomForm();
                return;
            }
            selectedRange = { preset };
            customForm.hidden = true;
            setRangeButtonState();
            render();
        };
        return button;
    };
    addRangeButton('all', t('全部', 'All'), t('全部可用日明细', 'All available daily details'));
    for (const n of periods) {
        if (n === 1) addRangeButton('1', t('今天', 'Today'), t('今天', 'Today'));
        else addRangeButton(String(n), t(`近 ${n} 天`, `${n} days`), t(`近 ${n} 天`, `Last ${n} days`));
    }
    addRangeButton('custom', t('自定义', 'Custom'), t('选择自定义日期范围', 'Choose a custom date range'));
    customCancel.onclick = () => { customForm.hidden = true; };
    customForm.addEventListener('submit', event => {
        event.preventDefault();
        const start = parseDateValue(customStart.getValue());
        const end = parseDateValue(customEnd.getValue());
        const first = snapshot?.[0] ? localDateValue(snapshot[0].date) : '';
        const last = snapshot?.at(-1) ? localDateValue(snapshot.at(-1).date) : '';
        const today = todayDateValue();
        let error = '';
        if (!start || !end || compareDateValues(start, end) > 0) error = t('请填写有效的起止日期。', 'Enter a valid start and end date.');
        else if (compareDateValues(end, today) > 0) error = t('结束日期不能晚于今天。', 'The end date cannot be later than today.');
        else if (first && (compareDateValues(start, first) < 0 || compareDateValues(end, last) > 0)) {
            error = t(`每日明细仅保留 ${first} 至 ${last}。`, `Daily details are available from ${first} to ${last}.`);
        }
        if (error) {
            status.hidden = false;
            status.textContent = error;
            return;
        }
        selectedRange = { preset: 'custom', start, end };
        customForm.hidden = true;
        setRangeButtonState();
        render();
    });
    setRangeButtonState();

    const warning = trendWarning(data, t);
    const exportName = () => trendExportName(rows, objectName, kind, zh);
    const selectedRangeLabel = () => {
        if (selectedRange.preset === 'custom') return `${selectedRange.start}${zh ? '至' : ' – '}${selectedRange.end}`;
        if (selectedRange.preset === 'all') return t('全部可用日明细', 'All available days');
        if (selectedRange.preset === '1') return t('今天', 'Today');
        return t(`近${selectedRange.preset}天`, `Last ${selectedRange.preset} days`);
    };
    async function exportCurrent(format) {
        if (!rows?.length) return;
        const exportRows = trendExportRows(rows);
        const period = selectedRangeLabel();
        const filename = exportName() + '.' + format;
        const info = window.CanvasExportInfo;
        const identity = kind === 'domain' ? {} : getIdentity ? await getIdentity()
            : info.resolveIdentity(identityRefs, identityRefs.some(ref => ref.source === 'permanent') ? await info.readExportIds() : new Map());
        if (!dialog.open) return;
        const objectType = identity.sourceSectionId ? 'section' : kind;
        let content;
        if (format === 'json') {
            const protocol = buildTrendProtocol({ exportRows, identity, kind, objectName, url,
                capturedAt, origin, period, data, warning, t });
            content = JSON.stringify(protocol, null, 2);
        } else {
            const extra = zh ? ['对象类型', '原始ID', '关联状态', '访问数据不完整', '访问读取状态', '追踪读取状态']
                : ['Object Type', 'Original ID', 'Identity Status', 'Partial Visits', 'Visit Availability', 'Tracking Availability'];
            const values = [objectType, info.identityText(identity), identity.identityStatus || '', data.partialVisits, data.availability.visits, data.availability.tracking];
            content = '\uFEFF' + [
                [...trendCsvHeaders(period, zh), ...extra],
                ...exportRows.map(row => [row.date, row.visits, row.wakes, row.activeTimeMs, ...values])
            ].map(row => row.map(csvCell).join(',')).join('\r\n');
        }
        const downloader = window.downloadSearchExportTextFile;
        if (typeof downloader !== 'function') throw new Error(t('下载功能不可用。', 'Download unavailable.'));
        const ok = await downloader(content, filename, format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8');
        if (ok === false) throw new Error(t('导出已取消或失败。', 'Export cancelled or failed.'));
        if (identity.identityStatus) return window.showCanvasToastSafe?.(t('已导出，部分 ID 暂不可用。', 'Exported with missing IDs.'), 'warning', 3000);
        window.showCanvasToastSafe?.(t('趋势数据已导出。', 'Trend data exported.'), 'success', 2200);
    }
    async function exportImage() {
        if (!chart || !rows?.length) throw new Error(t('图表尚未准备好，请稍后重试。', 'The chart is not ready yet. Please try again.'));
        if (typeof window.downloadCanvasExportBlob !== 'function') throw new Error(t('下载功能不可用。', 'Download unavailable.'));
        const filename = exportName();
        const imageRows = rows;
        const icon = await exportFavicon(object.querySelector('img'));
        if (!dialog.open) return;
        const svg = trendImage(charts, plot, host => chartOptions(host, imageRows, metrics, zh, format, false), {
            heading: loadDomain ? t('域名使用趋势', 'Domain trends')
                : loadFolder ? t('文件夹使用趋势', 'Folder trends') : t('书签使用趋势', 'Bookmark trends'),
            name: objectName, kind, icon, period: trendPeriod(imageRows, zh),
            detail: scope ? scope.textContent : url,
            warning
        });
        const png = await svgBlobToPngBlob(svg).catch(error => {
            console.warn('[Bookmark trends] PNG conversion failed', error);
            return null;
        });
        if (!dialog.open) return;
        const ok = await window.downloadCanvasExportBlob(png || svg, filename + (png ? '.png' : '.svg'));
        if (!ok) throw new Error(t('图片下载未启动，请重试。', 'The image download could not be started. Please try again.'));
        window.showCanvasToastSafe?.(png
            ? t('已开始下载趋势图片。', 'Trend image download started.')
            : t('无法转换为 PNG，已开始下载 SVG 图表。', 'PNG conversion failed. Downloading the SVG chart.'),
            'success', 2800);
    }
    csvExport.onclick = jsonExport.onclick = async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await exportCurrent(button.dataset.exportFormat); }
        catch (error) { window.showCanvasToastSafe?.(error?.message || t('导出失败。', 'Export failed.'), 'warning', 2800); }
        finally { button.disabled = false; }
    };
    imageExport.onclick = async () => {
        imageExport.disabled = true;
        imageExport.setAttribute('aria-busy', 'true');
        imageExport.textContent = t('生成中…', 'Preparing…');
        try { await exportImage(); }
        catch (error) {
            console.error('[Bookmark trends image export]', error);
            const message = error?.message || t('图片导出失败。', 'Image export failed.');
            window.showCanvasToastSafe?.(message, 'warning', 2800);
        }
        finally {
            imageExport.textContent = imageExportLabel;
            imageExport.removeAttribute('aria-busy');
            imageExport.disabled = false;
        }
    };

    function render() {
        if (!dialog.open || !chart) return;
        rows = selectTrendRows(snapshot, selectedRange);
        if (!rows.length) {
            status.hidden = false;
            status.textContent = t('所选范围没有可用日明细。', 'No daily details are available for this range.');
            return;
        }
        selected = -1;
        chart.dispatchAction({ type: 'hideTip' });
        const empty = rows.every(r => metrics.every(m => r[m.key] === 0));
        status.hidden = !empty && !warning;
        if (warning) status.textContent = warning;
        else if (empty) status.textContent = t('这段时间没有使用记录', 'No activity in this period');
        chart.setOption(chartOptions(plot, rows, metrics, zh, format, motion));
    }

    plot.onkeydown = event => {
        if (!chart || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const step = event.key === 'ArrowLeft' ? -1 : 1;
        selected = selected < 0 ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, selected + step));
        chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: selected });
        const row = rows[selected];
        live.textContent = [row.date.toISOString().slice(0, 10), ...metrics.map(m => m.label + ' ' + format(m.key, row[m.key]))].join(', ');
    };
    dialog.addEventListener('keydown', e => e.stopPropagation());
    dialog.addEventListener('close', () => {
        observer?.disconnect();
        themeObserver?.disconnect();
        chart?.dispose();
        dialog.remove();
        onClose?.();
    }, { once: true });
    // Native light dismiss distinguishes ::backdrop from empty space inside the dialog.
    if (!('closedBy' in dialog)) window.bindCanvasBackdropDismiss?.(dialog, () => dialog.close());
    if (scope) {
        const prefix = loadDomain ? t('当前域名分组', 'Current domain group') : t('含子文件夹', 'Including subfolders');
        scope.textContent = prefix + t(` · 去重后共 ${data.count} 个网址`, ` · ${data.count} unique URL${data.count === 1 ? '' : 's'}`);
    }
    if (!data.count) {
        toolbar.hidden = true;
        scroll.hidden = true;
        status.textContent = loadDomain ? t('此域名分组中没有可统计的网址', 'No eligible URLs in this domain group.')
            : t('此文件夹及其子文件夹中没有可统计的书签', 'No eligible bookmarks in this folder or its subfolders.');
        dialog.showModal();
        return;
    }
    snapshot = data.rows;
    status.hidden = true;
    plot.autofocus = true;
    dialog.showModal();
    try {
        chart = charts.init(plot);
        render();
        observer = new ResizeObserver(() => {
            if (!dialog.open || (chart.getWidth() === plot.clientWidth && chart.getHeight() === plot.clientHeight)) return;
            chart.resize();
            render();
        });
        observer.observe(plot);
        themeObserver = new MutationObserver(render);
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch (error) {
        console.error('[Bookmark trends]', error);
        status.hidden = false;
        scroll.hidden = true;
        close.focus();
        status.textContent = t('无法读取使用趋势，请重新打开。', 'Could not load trends. Please reopen this view.');
    }
}
