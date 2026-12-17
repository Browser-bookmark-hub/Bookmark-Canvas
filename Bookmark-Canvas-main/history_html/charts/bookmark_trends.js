import { readBookmarkDays } from './bookmark_days.js';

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
            left: narrow ? 43 : 55, right: narrow ? 20 : 26,
            top: rowHeight * index + 52, height: rowHeight - 87,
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

export async function openBookmarkTrends({ url, title, loadFolder, lang, initialDays }, signal) {
    // Open at the final size, after both the renderer and the snapshot are ready.
    const [charts, data] = await Promise.all([
        import('../vendor/echarts.min.js'), readBookmarkDays(url, loadFolder, signal)
    ]);
    if (signal?.aborted) return;
    const zh = lang === 'zh_CN';
    const t = (cn, en) => zh ? cn : en;
    const dialog = element(document.body, 'dialog', 'usage-trends');
    dialog.setAttribute('aria-labelledby', 'usage-trends-title');
    dialog.setAttribute('closedby', 'any');
    const header = element(dialog, 'header', 'usage-trends-head');
    const heading = element(header, 'div', 'usage-trends-title');
    element(heading, 'h2', '', loadFolder ? t('文件夹使用趋势', 'Folder trends') : t('使用趋势', 'Usage trends')).id = 'usage-trends-title';
    const name = element(heading, 'span', '', title || url || t('书签根目录', 'Bookmark root'));
    name.title = url || name.textContent;
    const scope = loadFolder ? element(heading, 'small', 'usage-trends-scope') : null;
    const close = element(header, 'button', 'usage-trends-close');
    close.title = t('关闭', 'Close');
    close.setAttribute('aria-label', close.title);
    element(close, 'i', 'fas fa-times').setAttribute('aria-hidden', 'true');
    close.onclick = () => dialog.close();
    const toolbar = element(dialog, 'div', 'usage-trends-tools');
    const rangeLabel = element(toolbar, 'span');
    const ranges = element(toolbar, 'div', 'usage-trends-ranges');
    ranges.setAttribute('role', 'group');
    ranges.setAttribute('aria-label', t('统计范围', 'Date range'));
    const status = element(dialog, 'p', 'usage-trends-status');
    status.setAttribute('role', 'status');
    const scroll = element(dialog, 'div', 'usage-trends-scroll');
    const stage = element(scroll, 'div', 'usage-trends-stage');
    const plot = element(stage, 'div', 'usage-trends-plot');
    plot.tabIndex = 0;
    plot.setAttribute('aria-label', t('按左右方向键查看每日数据', 'Use the arrow keys to inspect daily values'));
    const live = element(dialog, 'span', 'usage-trends-live');
    live.setAttribute('aria-live', 'polite');
    const periods = [7, 30, 90];
    let days = periods.includes(initialDays) ? initialDays : 30;
    let chart, observer, themeObserver, snapshot, rows, selected = -1;
    const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const format = (key, n) => n == null ? '—' : key === 'time'
        ? duration(n, zh) : n.toLocaleString(zh ? 'zh-CN' : 'en-US') + t(' 次', '');
    const metrics = [
        { key: 'visits', label: t('访问次数', 'Visits'), color: '#5185ec' },
        { key: 'wakes', label: t('唤醒次数', 'Wakes'), color: '#ee9147' },
        { key: 'time', label: t('综合时长', 'Composite time'), color: '#19aa91' }
    ];
    metrics.forEach((m, i) => {
        const line = element(stage, 'div', 'usage-trends-summary');
        line.style.top = (100 * i / metrics.length) + '%';
        element(line, 'i').style.backgroundColor = m.color;
        element(line, 'span', '', m.label);
        m.total = element(line, 'strong');
    });
    for (const n of periods) {
        const button = element(ranges, 'button', '', t(`近 ${n} 天`, `${n} days`));
        button.setAttribute('aria-pressed', String(n === days));
        button.onclick = () => {
            days = n;
            for (const b of ranges.children) b.setAttribute('aria-pressed', String(b === button));
            render();
        };
    }

    function render() {
        if (!dialog.open || !chart) return;
        rows = snapshot.slice(-days);
        selected = -1;
        chart.dispatchAction({ type: 'hideTip' });
        const date = r => r.date.toISOString().slice(0, 10);
        rangeLabel.textContent = date(rows[0]) + ' – ' + date(rows.at(-1)) + t(' · 本地日期', ' · Local dates');
        for (const m of metrics) {
            m.total.textContent = rows[0][m.key] == null ? t('读取失败', 'Unavailable')
                : format(m.key, rows.reduce((sum, r) => sum + r[m.key], 0));
        }
        const empty = rows.every(r => metrics.every(m => r[m.key] === 0));
        status.hidden = !empty;
        if (empty) status.textContent = t('这段时间没有使用记录', 'No activity in this period');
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
    }, { once: true });
    window.bindCanvasBackdropDismiss?.(dialog, () => dialog.close());
    if (scope) {
        scope.textContent = t(`含子文件夹 · 去重后共 ${data.count} 个网址`, `Including subfolders · ${data.count} unique URL${data.count === 1 ? '' : 's'}`);
    }
    if (!data.count) {
        toolbar.hidden = true;
        scroll.hidden = true;
        status.textContent = t('此文件夹及其子文件夹中没有可统计的书签', 'No eligible bookmarks in this folder or its subfolders.');
        dialog.showModal();
        return;
    }
    snapshot = data.rows;
    status.hidden = true;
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
        status.textContent = t('无法读取使用趋势，请重新打开。', 'Could not load trends. Please reopen this view.');
    }
}
