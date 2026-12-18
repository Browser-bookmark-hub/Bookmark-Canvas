const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { test } = require('node:test');
const { chromium } = require('playwright-core');
const { dependencies } = require('./package.json');

async function openExtension(t, beforeNavigation, profile = '') {
    const extension = path.resolve(process.env.BCS_EXTENSION_DIR || path.join(__dirname, '../../Bookmark-Canvas-main'));
    const context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.BCS_BROWSER_EXECUTABLE || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        headless: true,
        offline: true,
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    t.after(async () => {
        await Promise.all(context.pages().map(page => page.close()));
        await context.close();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    if (beforeNavigation) await beforeNavigation(page);
    await page.goto(new URL('/history_html/history.html', worker.url()).href);
    return page;
}

async function trackVendorRequests(t) {
    // Resource Timing can omit chrome-extension:// assets. Verify both sides
    // of the first import with the browser's actual requests.
    const requests = [];
    const page = await openExtension(t, async page => {
        const session = await page.context().newCDPSession(page);
        await session.send('Network.enable');
        session.on('Network.requestWillBeSent', ({ request }) => {
            const pathname = new URL(request.url).pathname;
            if (pathname.includes('/vendor/')) requests.push(path.basename(pathname));
        });
        t.after(() => session.detach().catch(() => {}));
    });
    return { page, count: name => requests.filter(file => file === name).length };
}

test('the unpacked extension can load local charts on demand while offline', async t => {
    const { page, count } = await trackVendorRequests(t);
    assert.equal(count('echarts.min.js'), 0);
    const result = await page.evaluate(async () => {
        const url = new URL('vendor/echarts.min.js', location.href).href;
        const charts = await import(url);
        const host = document.createElement('div');
        host.style.cssText = 'width:480px;height:240px';
        document.body.append(host);
        const chart = charts.init(host);
        chart.setOption({
            animation: false,
            tooltip: { trigger: 'axis' },
            xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed'] },
            yAxis: { type: 'value' },
            series: [
                { name: 'Visits', type: 'bar', data: [2, 4, 3] },
                { name: 'Wakes', type: 'bar', data: [1, 3, 1] }
            ]
        });
        const svg = host.querySelector('svg');
        const drawn = [0, 1].every(index => {
            const data = chart.getModel().getSeriesByIndex(index).getData();
            return data.getItemGraphicEl(1)?.getBoundingRect().width > 0;
        });
        chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 1 });
        const tooltip = host.textContent.includes('Tue') && host.querySelector('div + div')?.textContent;
        host.style.width = '320px';
        chart.resize();
        const width = svg.getAttribute('width');
        chart.dispose();
        return { version: charts.version, drawn, tooltip, width, released: !charts.getInstanceByDom(host) };
    });
    assert.equal(count('echarts.min.js'), 1);
    assert.equal(result.version, dependencies.echarts);
    assert.ok(result.drawn);
    assert.match(result.tooltip, /Visits.*4/);
    assert.match(result.tooltip, /Wakes.*3/);
    assert.equal(result.width, '320');
    assert.ok(result.released);
});

test('Mermaid loads on demand and hovering the table toggle warms assets without mounting', async t => {
    const { page, count } = await trackVendorRequests(t);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => document.getElementById('permanentSection') && window.CanvasTiptapEngine);
    await page.evaluate(() => {
        const host = document.createElement('div');
        document.body.append(host);
        host.innerHTML = '<pre><code class="language-js">example</code></pre>';
        renderCanvasMermaidDiagrams(host);
        window.testSearch = (mode, title) => {
            Object.assign(searchUiState, { activeMode: 'structure', viewMode: mode, query: 'test' });
            document.getElementById('searchInput').value = 'test';
            renderCanvasSearchResults([{ id: 'test', type: 'temp-section', title }], { query: 'test' });
        };
        testSearch('grid', 'test card');
    });
    assert.equal(count('canvas-editor-tiptap.bundle.js'), 1);
    for (const name of ['pele.min.js', 'tabulator.min.js', 'tabulator.min.css']) assert.equal(count(name), 0);
    await page.evaluate(() => {
        const edit = document.createElement('div');
        const preview = document.createElement('div');
        document.body.append(edit, preview);
        const initialMarkdown = 'A\n\n```mermaid\nflowchart TD\n A --> B\n```\n\nB';
        window.testEditor = CanvasTiptapEngine.create(edit, { initialMarkdown });
        preview.id = 'test-observation';
        preview.innerHTML = '<h1 data-md-collapsed="true">Folded</h1><pre><code class="language-mermaid">flowchart TD\n C --> D</code></pre>';
        __postProcessCanvasObservationDom(preview);
    });
    await page.waitForSelector('.mermaid-live-preview svg', { state: 'attached' });
    await page.waitForSelector('#test-observation .pele-diagram-container.md-heading-hidden svg', { state: 'attached' });
    assert.equal(count('pele.min.js'), 1);
    await page.evaluate(() => { document.querySelector('link[href="search/search.css"]').href += '?v=test'; });
    await page.locator('.canvas-bookmark-view-toggle-btn[data-view-mode="table"]').first().hover();
    await page.waitForFunction(() => typeof Tabulator === 'function' && document.querySelector('link[href="vendor/tabulator.min.css"]')?.sheet);
    assert.equal(await page.evaluate(() => document.querySelector('link[href="vendor/tabulator.min.css"]')
        .nextElementSibling.href.endsWith('/search/search.css?v=test')), true);
    assert.equal(await page.evaluate(() => !!canvasSearchTabulatorInstance), false);
    await page.evaluate(() => {
        testEditor.destroy();
        testSearch('table', 'test old');
        hideSearchResultsPanel();
    });
    await page.waitForFunction(() => typeof Tabulator === 'function' && document.querySelector('link[href="vendor/tabulator.min.css"]')?.sheet);
    assert.equal(await page.evaluate(() => !!canvasSearchTabulatorInstance), false);
    await page.evaluate(() => testSearch('table', 'test latest'));
    await page.waitForFunction(() => isCanvasSearchTabulatorReady() && document.querySelector('.tabulator-row')?.textContent.includes('latest'));
    assert.equal(count('tabulator.min.js'), 1);
    assert.equal(count('tabulator.min.css'), 1);
    assert.deepEqual(errors, []);
});

test('bookmark info opens linked daily trends from local history and tracking', async t => {
    const { page, count } = await trackVendorRequests(t);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof renderInfoSubmenu === 'function' && window.HistoryStatsService);
    const item = await page.evaluate(async () => {
        const bookmark = await chrome.bookmarks.create({ title: 'Web platform · 开发文档', url: 'https://charts.test/guide' });
        await chrome.history.addUrl({ url: bookmark.url });
        const { openSearchDb } = await import('./search/open_search_db.js');
        const { localDay } = await import('./tracking/time_tracking_core.js');
        const db = await openSearchDb();
        const now = Date.now(), day = localDay(now);
        const recentDays = {};
        for (let i = 0; i < 90; i++) {
            recentDays[day - i] = [(i * 19 % 41 + 2) * 60000, (i * 19 % 41 + 2) * 30000, (i * 3 + 1) % 7, now];
        }
        await db.put('time_tracking', { canonicalUrl: 'charts.test/guide', archive: [0,0,0,0], recentDays, updatedAt: now });
        return bookmark;
    });
    await page.waitForFunction(() => document.querySelector('#bookmark-context-submenu'));
    assert.equal(count('echarts.min.js'), 0);
    const open = async (lang, subject = item) => {
        await page.evaluate(async ({ item, lang }) => {
            currentLang = lang;
            const row = document.createElement('div');
            row.className = 'tree-item';
            Object.assign(row.dataset, { nodeId: item.id, nodeTitle: item.title, nodeUrl: item.url || '', nodeType: item.url ? 'bookmark' : 'folder' });
            if (item.url) {
                const icon = new Image();
                icon.className = 'tree-icon';
                icon.src = chrome.runtime.getURL('icons/icon16.png');
                row.append(icon);
            }
            document.body.append(row);
            await showContextMenu(new MouseEvent('contextmenu', { clientX: 100, clientY: 100 }), row);
        }, { item: subject, lang });
        await page.locator('#bookmark-context-menu [data-action="info-submenu-trigger"]').click();
        const trend = page.locator('.info-card-container > .info-trend-btn:has(+ .info-card-tags-row)');
        await trend.waitFor();
        await page.waitForSelector('.info-card-stats > .info-stats-tracking-row');
        const period = page.locator('.info-usage-range');
        assert.equal(await period.locator('button').count(), 4);
        assert.equal(await period.locator('[aria-pressed="true"]').getAttribute('data-days'), '30');
        const suffix = lang === 'zh_CN' ? '（近30天）' : ' (30 days)';
        for (const title of await page.locator('.info-card-stats .info-card-label:not(.info-stats-last-time-row *)').allTextContents()) {
            assert.ok(title.endsWith(suffix), title);
        }
        if (subject.url && lang === 'zh_CN') {
            const wakes = page.locator('.info-stats-tracking-row .info-card-value').first();
            assert.equal(await wakes.textContent(), '89');
            await period.locator('[data-days="7"]').click();
            await wakes.filter({ hasText: /^21$/ }).waitFor();
            assert.match(await page.locator('.info-stats-visits-row .info-card-label').textContent(), /（近7天）$/);
            await period.locator('[data-days="30"]').click();
            await wakes.filter({ hasText: /^89$/ }).waitFor();
        }
        for (let i = 0; i < 80 && !count('echarts.min.js'); i++) await page.waitForTimeout(25);
        assert.equal(count('echarts.min.js'), 1, 'information card warms ECharts before clicking');
        if (process.env.BCS_SCREENSHOTS && lang === 'zh_CN') {
            const filename = subject.url ? 'trend-menu.png' : 'folder-trend-menu.png';
            await page.locator('#bookmark-context-submenu').screenshot({ animations: 'disabled', path: path.join(process.env.BCS_SCREENSHOTS, filename) });
        }
        assert.equal(await page.locator('.info-trend-btn').count(), 1);
        const label = lang === 'zh_CN' ? '使用趋势' : 'Usage trends';
        assert.equal(await trend.textContent(), label);
        await trend.click();
        await page.locator('.usage-trends-plot svg').waitFor();
        assert.equal(await page.locator('.usage-trends-title h2').textContent(), label);
        const badge = page.locator('.usage-trends-object');
        assert.equal(await badge.textContent(), subject.title);
        if (subject.url) {
            assert.ok(await badge.locator('img').evaluate(img => img.src === chrome.runtime.getURL('icons/icon16.png')));
        } else {
            assert.equal(await badge.locator('.fa-folder').count(), 1);
        }
    };
    await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    await open('zh_CN');
    const dialog = page.locator('.usage-trends');
    const checkCustomLayout = async lang => {
        const form = dialog.locator('.usage-trends-custom');
        const month = form.locator('input[data-date-name="start"][data-date-part="month"]');
        assert.ok(await month.evaluate(input => input === document.activeElement &&
            input.selectionStart === 0 && input.selectionEnd === input.value.length), lang + ': start month is ready to replace');
        const bounds = await form.boundingBox();
        const ranges = await dialog.locator('.usage-trends-ranges').boundingBox();
        assert.ok(bounds.width <= 320 && bounds.y >= ranges.y + ranges.height);
        assert.ok(Math.abs(bounds.x + bounds.width - ranges.x - ranges.width) < 1);
        const lastDate = await form.locator('fieldset').last().boundingBox();
        assert.equal(lastDate.y, (await form.locator('fieldset').first().boundingBox()).y);
        const apply = await form.locator('[type="submit"]').boundingBox();
        const cancel = await form.locator('[type="button"]').boundingBox();
        assert.ok(apply.y >= lastDate.y + lastDate.height && apply.y === cancel.y);
        assert.ok(Math.abs(cancel.x + cancel.width - bounds.x - bounds.width) < 1);
        assert.ok(await form.evaluate(node => node.scrollWidth <= node.clientWidth &&
            [...node.querySelectorAll('input')].every(input => input.scrollWidth <= input.clientWidth)));
        if (process.env.BCS_SCREENSHOTS) await dialog.locator('.usage-trends-tools').screenshot({
            path: path.join(process.env.BCS_SCREENSHOTS, 'custom-' + lang + '.png')
        });
    };
    assert.deepEqual(await dialog.locator('.usage-trends-export button').allTextContents(), ['保存图片', '导出 CSV']);
    assert.equal(await dialog.locator('.usage-trends-summary').count(), 0);
    assert.equal(await dialog.locator('.usage-trends-tools > span').count(), 0);
    const plot = dialog.locator('.usage-trends-plot');
    await plot.hover({ position: { x: 350, y: 98 } });
    await page.waitForSelector('.usage-trends-tip:visible');
    assert.match(await dialog.locator('.usage-trends-tip').innerText(), /综合时长/);
    const pointers = await plot.locator('svg path[stroke-dasharray]').evaluateAll(paths =>
        paths.filter(path => path.getBBox().width === 0 && path.getBBox().height > 0).length);
    assert.equal(pointers, 3);
    if (process.env.BCS_SCREENSHOTS) {
        await page.waitForTimeout(550);
        await dialog.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'trend.png') });
    }
    await dialog.getByText('近 7 天').click();
    assert.equal(await dialog.locator('select').count(), 0);
    assert.match(await plot.textContent(), /访问次数/);
    await dialog.getByText('自定义').click();
    await checkCustomLayout('zh');
    assert.deepEqual(await dialog.locator('.usage-trends-date-parts').first().locator('.usage-trends-date-part > span').allTextContents(), ['年', '月', '日']);
    assert.deepEqual(await dialog.locator('.usage-trends-date-parts').first().locator('input').evaluateAll(inputs => inputs.map(input => input.dataset.datePart)), ['year', 'month', 'day']);
    await dialog.getByText('取消').click();
    assert.equal(await dialog.locator('[aria-pressed="true"]').textContent(), '近 7 天');
    await dialog.getByText('自定义').click();
    await dialog.getByText('应用').click();
    assert.equal(await dialog.locator('[aria-pressed="true"]').textContent(), '自定义');
    await dialog.getByText('近 90 天').click();
    await plot.press('ArrowLeft');
    assert.match(await dialog.locator('.usage-trends-live').textContent(), /综合时长/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const folder = (await page.evaluate(id => chrome.bookmarks.get(id), item.parentId))[0];
    await open('zh_CN', folder);
    assert.equal(await dialog.locator('select').count(), 0);
    if (process.env.BCS_SCREENSHOTS) {
        await page.waitForTimeout(550);
        await dialog.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'folder-trend.png') });
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 352, height: 680 });
    // The menu intentionally closes on resize. Let that event run before reopening it.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    await open('en');
    assert.match(await dialog.locator('.usage-trends-plot').textContent(), /Composite time/);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth), true);
    await dialog.getByText('Custom').click();
    await checkCustomLayout('en');
    assert.deepEqual(await dialog.locator('.usage-trends-date-parts').first().locator('input').evaluateAll(inputs => inputs.map(input => input.title)), ['Month', 'Day', 'Year']);
    assert.deepEqual(await dialog.locator('.usage-trends-date-parts').first().locator('input').evaluateAll(inputs => inputs.map(input => input.dataset.datePart)), ['month', 'day', 'year']);
    await dialog.getByText('Cancel').click();
    if (process.env.BCS_SCREENSHOTS) {
        await page.waitForTimeout(550);
        await dialog.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'trend-narrow.png') });
    }
    await dialog.locator('.usage-trends-close').click();
    await dialog.waitFor({ state: 'detached' });
    await open('en', folder);
    assert.equal(count('echarts.min.js'), 1);
    assert.match(await dialog.locator('.usage-trends-scope').textContent(), /1 unique URL$/);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
});

test('trend downloads share actual dates, with a self-contained image and a four-column CSV', async t => {
    // Playwright's download interception replaces extension filenames with GUIDs.
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'trend-downloads-'));
    const downloadPath = path.join(profile, 'Downloads');
    await fs.mkdir(downloadPath);
    await fs.mkdir(path.join(profile, 'Default'));
    await fs.writeFile(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
        download: { default_directory: downloadPath, prompt_for_download: false }
    }));
    const page = await openExtension(t, null, profile);
    t.after(() => fs.rm(profile, { recursive: true, force: true }));
    const session = await page.context().newCDPSession(page);
    await session.send('Browser.setDownloadBehavior', { behavior: 'default' });
    await page.waitForFunction(() => window.HistoryStatsService && window.TimeTrackingClient && window.downloadSearchExportTextFile);
    const dialog = page.locator('.usage-trends');
    const save = async (format, subject = 'bookmark') => {
        const button = format === 'csv' ? 'csv' : 'png';
        const previous = await page.evaluate(() => chrome.downloads.search({}));
        await dialog.locator(`[data-export-format="${button}"]`).click();
        let filename;
        for (let attempt = 0; attempt < 60 && !filename; attempt++) {
            const files = await page.evaluate(() => chrome.downloads.search({ state: 'complete' }));
            filename = files.find(file => !previous.some(old => old.id === file.id) && file.filename.endsWith('.' + format))?.filename;
            if (!filename) await page.waitForTimeout(100);
        }
        assert.ok(filename, 'Missing .' + format + ' download');
        const bytes = await fs.readFile(filename);
        if (process.env.BCS_SCREENSHOTS) await fs.writeFile(path.join(process.env.BCS_SCREENSHOTS, subject + '-export.' + format), bytes);
        return { filename: path.basename(filename), directory: path.dirname(filename), bytes };
    };
    await page.evaluate(async () => {
        const { openBookmarkTrends } = await import('./charts/bookmark_trends.js');
        const url = 'https://charts.test/guide?a=1&b=2';
        await chrome.history.addUrl({ url });
        const create = URL.createObjectURL;
        URL.createObjectURL = function (blob) {
            if (blob.type === 'image/svg+xml') window.exportSvg = blob;
            return create.call(URL, blob);
        };
        await openBookmarkTrends({
            title: '资料 & <示例>', url, lang: 'zh_CN', initialDays: 7,
            favicon: chrome.runtime.getURL('icons/icon48.png')
        });
    });
    const csv = await save('csv');
    const lines = csv.bytes.toString('utf8').replace(/^\uFEFF/, '').split('\r\n');
    assert.equal(lines[0], '"date","visits","wakes","activeTimeMs"');
    assert.equal(lines.length, 8);
    assert.ok(lines.every(line => line.split(',').length === 4));
    const stamp = line => line.slice(1, 11).replaceAll('-', '');
    const base = `书签画布-书签-资料-&-_示例_-${stamp(lines[1])}-${stamp(lines.at(-1))}`;
    assert.equal(csv.filename, base + '.csv');
    const image = await save('png');
    assert.equal(image.filename, base + '.png');
    assert.equal(image.directory, csv.directory);
    assert.equal(image.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(image.bytes.readUInt32BE(16), 1800);
    const svg = await page.evaluate(() => window.exportSvg.text());
    assert.match(svg, /<image [^>]*href="data:image\/png;base64,/);
    assert.doesNotMatch(svg, /chrome-extension:\/\//);
    // Check the downloaded pixels too. A reference alone can disappear when the SVG is decoded.
    const iconPixels = await page.evaluate(async png => {
        const chart = new Image();
        chart.src = 'data:image/png;base64,' + png;
        await chart.decode();
        const xml = new DOMParser().parseFromString(await window.exportSvg.text(), 'image/svg+xml');
        const icon = xml.querySelector('image');
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.drawImage(chart, Number(icon.getAttribute('x')) * 2, Number(icon.getAttribute('y')) * 2, 40, 40, 0, 0, 40, 40);
        return new Set(new Uint32Array(context.getImageData(0, 0, 40, 40).data.buffer)).size;
    }, image.bytes.toString('base64'));
    assert.ok(iconPixels > 10, 'The PNG contains the site icon in the name badge');
    assert.match(svg, /书签使用趋势/);
    assert.match(svg, /资料 &amp; &lt;示例&gt;/);
    assert.match(svg, /<text [^>]*y="76"[^>]*>https:\/\/charts\.test\/guide\?a=1&amp;b=2<\/text>/);
    assert.match(svg, /<text [^>]*y="100"[^>]*>[^<]*共 7 天<\/text>/);
    assert.match(svg, /访问次数.*唤醒次数.*综合时长/s);
    assert.doesNotMatch(svg, /保存图片|导出 CSV/);
    await dialog.locator('.usage-trends-close').click();
    await dialog.waitFor({ state: 'detached' });

    const longName = '浏览器书签整理与使用趋势分析 · ' + 'Research notes and references '.repeat(3) + '📚 完整标题';
    await page.evaluate(async title => {
        const { openBookmarkTrends } = await import('./charts/bookmark_trends.js');
        await openBookmarkTrends({ title, url: 'https://charts.test/guide?a=1&b=2', lang: 'zh_CN' });
    }, longName);
    const name = dialog.locator('.usage-trends-object-name');
    assert.ok((await name.boundingBox()).width > 420);
    if (process.env.BCS_SCREENSHOTS) await dialog.locator('.usage-trends-head').screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'long-name.png') });
    const longImage = await save('png', 'long-name');
    assert.equal(longImage.bytes.readUInt32BE(16), image.bytes.readUInt32BE(16));
    assert.ok(longImage.bytes.readUInt32BE(20) > image.bytes.readUInt32BE(20));
    const exportedName = await page.evaluate(async () => {
        const doc = new DOMParser().parseFromString(await window.exportSvg.text(), 'image/svg+xml');
        return doc.querySelector('text[font-weight="600"]').textContent;
    });
    assert.equal(exportedName, longName);
    await dialog.locator('.usage-trends-close').click();
    await dialog.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 352, height: 680 });
    await page.evaluate(async date => {
        document.documentElement.dataset.theme = 'light';
        const { openBookmarkTrends } = await import('./charts/bookmark_trends.js');
        const item = { title: 'Guide', url: 'https://charts.test/guide?a=1&b=2' };
        await openBookmarkTrends({
            title: 'AI Research', lang: 'en',
            loadFolder: () => ({ title: 'AI Research', children: [item, { children: [item] }] }),
            initialRange: { preset: 'custom', start: date, end: date }
        });
    }, lines.at(-1).slice(1, 11));
    const day = stamp(lines.at(-1));
    const folderBase = `Bookmark-Canvas-Folder-AI-Research-${day}-${day}`;
    const folder = await save('png', 'folder');
    assert.equal(folder.filename, folderBase + '.png');
    assert.equal(folder.bytes.readUInt32BE(16), 1800);
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = callback => callback(null); });
    const fallback = await save('svg', 'folder');
    assert.equal(fallback.filename, folderBase + '.svg');
    const vector = fallback.bytes.toString();
    assert.doesNotMatch(vector, /<image /);
    assert.match(vector, /Folder trends.*AI Research.*1 day</s);
    assert.match(vector, /Including subfolders · 1 unique URL</);
    assert.doesNotMatch(vector, /charts\.test|Save image/);
    assert.equal(await dialog.locator('.usage-trends-stage svg').count(), 1);
    await dialog.locator('.usage-trends-close').click();
    await dialog.waitFor({ state: 'detached' });
    await page.evaluate(async title => {
        const { openBookmarkTrends } = await import('./charts/bookmark_trends.js');
        await openBookmarkTrends({ title, lang: 'en', loadFolder: () => ({ title, children: [] }) });
    }, 'LongFolderName'.repeat(14));
    assert.ok(await name.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight > parseFloat(getComputedStyle(el).lineHeight)));
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await dialog.locator('.usage-trends-close').isVisible());
    if (process.env.BCS_SCREENSHOTS) await dialog.locator('.usage-trends-head').screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'long-folder.png') });
});

async function checkAnyTimeButton(button) {
    assert.equal(await button.textContent(), 'Any');
    assert.ok(await button.evaluate(el => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth + 1;
    }), 'Any fits on one line');
}

test('English overview dates and independent highlight controls fit both themes', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => typeof openCanvasInfoOverview === 'function' && document.getElementById('permanentSection'));
    await page.evaluate(async () => {
        await renderTreeView(false);
        currentLang = window.currentLang = 'en';
        openCanvasInfoOverview(document.getElementById('permanentSection'));
    });
    const settings = page.locator('.canvas-info-lightbox-overlay.active .canvas-info-settings');
    await settings.locator('summary').click();
    const anyTime = settings.locator('[data-range-control="created"] [data-preset="all"]');
    await anyTime.click();
    await checkAnyTimeButton(anyTime);
    const panel = settings.locator('.canvas-info-settings-panel');
    const capture = async name => {
        if (process.env.BCS_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, name + '.png'), animations: 'disabled' });
    };
    await capture('overview-settings-en');
    await panel.locator('[data-highlight="created"]').uncheck();
    await panel.locator('[data-range-control="unified"] [data-preset="7"]').click();
    assert.ok(!await panel.locator('[data-highlight="created"]').isChecked());
    await panel.locator('[data-highlight="created"]').check();
    for (const key of ['visits', 'wakes', 'activeTime']) {
        const group = panel.locator(`[data-highlight-metric="${key}"]`);
        const expand = group.locator('button[aria-expanded]');
        assert.ok(await group.locator('input[type="checkbox"]').isChecked());
        assert.equal(await expand.getAttribute('aria-expanded'), 'false');
        await expand.press('Enter');
        assert.equal(await expand.getAttribute('aria-expanded'), 'true');
        assert.equal(await group.locator('input[type="number"]').count(), 8);
        assert.ok(await group.locator('input[type="number"]').first().isEnabled());
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    assert.equal(await panel.locator('input[data-highlight]:checked').count(), 5);
    await capture('overview-highlights-en');
    const color = panel.locator('[data-highlight-metric="activeTime"] input[type="color"]').first();
    const before = await color.inputValue();
    await page.evaluate(() => {
        const doc = document.documentElement;
        doc.dataset.theme = doc.dataset.theme === 'dark' ? 'light' : 'dark';
    });
    assert.notEqual(await color.inputValue(), before);
    await capture('overview-highlights-alt');
});

test('left hover action opens nested folder and bookmark trends without leaving the overview', async t => {
    const page = await openExtension(t);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof openCanvasInfoOverview === 'function' && document.getElementById('permanentSection'));
    const item = await page.evaluate(async () => {
        const bookmark = await chrome.bookmarks.create({ title: '开发文档', url: 'https://charts.test/overview' });
        await chrome.history.addUrl({ url: bookmark.url });
        const folder = await chrome.bookmarks.create({ title: '学习资料', parentId: bookmark.parentId });
        await chrome.bookmarks.create({ title: '文档副本', parentId: folder.id, url: bookmark.url });
        const second = await chrome.bookmarks.create({ title: '工具', parentId: folder.id, url: 'https://charts.test/tool' });
        await chrome.history.addUrl({ url: second.url });
        const { openSearchDb } = await import('./search/open_search_db.js');
        const { localDay } = await import('./tracking/time_tracking_core.js');
        const db = await openSearchDb();
        const now = Date.now(), day = localDay(now);
        for (const [canonicalUrl, n] of [['charts.test/overview', 1], ['charts.test/tool', 2]]) {
            const recentDays = { [day]: [60000 * n, 20000 * n, n, now], [day - 10]: [60000, 10000, 2, now] };
            await db.put('time_tracking', { canonicalUrl, archive: [0,0,0,0], recentDays, updatedAt: now });
        }
        return bookmark;
    });
    // Start with a saved bookmark, outside the incremental onCreated update.
    await page.waitForFunction(async parent => {
        const result = await window.CanvasProtocolBridge.syncPermanentMainTreeFromChromeBookmarks({ reason: 'test-fixture', assumeClean: false });
        if (result?.skipped) return false;
        const tree = await readPermanentNodeForPayload(parent);
        return HistoryStatsService.extractLeafBookmarks(tree).length === 3;
    }, item.parentId, { polling: 150 });
    await page.reload();
    await page.waitForFunction(() => typeof openCanvasInfoOverview === 'function' && document.getElementById('permanentSection'));
    await page.evaluate(async () => {
        await renderTreeView(false);
        currentLang = 'zh_CN';
        openCanvasInfoOverview(document.getElementById('permanentSection'));
    });
    const overview = page.locator('.canvas-info-lightbox-overlay.active');
    const row = overview.locator(`.tree-item[data-node-id="${item.id}"]`);
    const toggle = overview.locator(`.tree-item[data-node-id="${item.parentId}"] .tree-toggle`);
    await toggle.waitFor();
    if (!await row.isVisible()) await toggle.click();
    await row.waitFor();
    const checkHeadingAlignment = async () => {
        const offset = await overview.evaluate(overlay => {
            const summary = overlay.querySelector('.canvas-info-settings summary');
            const range = document.createRange();
            range.selectNodeContents(overlay.querySelector('.canvas-info-metrics-header [data-column]').firstChild);
            const marker = getComputedStyle(summary, '::before');
            if (!parseFloat(marker.width) || marker.clipPath === 'none') throw new Error('Missing disclosure triangle');
            return summary.getBoundingClientRect().left + parseFloat(getComputedStyle(summary).paddingLeft)
                - range.getBoundingClientRect().left;
        });
        assert.ok(Math.abs(offset) < 0.5, `Settings triangle and first heading differ by ${offset}px`);
    };
    await checkHeadingAlignment();
    const treeOffset = await overview.locator('.canvas-info-metrics-header [data-column="tree"]').evaluate(el => {
        const rect = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el.firstChild);
        const text = range.getBoundingClientRect();
        return Math.abs(rect.top + rect.height / 2 - text.top - text.height / 2);
    });
    assert.ok(treeOffset < 2, 'Tree column heading center offset ' + treeOffset);
    // Hold a request across frames to catch the former loading and title-only popups.
    const holdNextRead = async method => page.evaluate(key => {
        const original = HistoryStatsService[key];
        window.releaseRead = null;
        HistoryStatsService[key] = async (...args) => {
            HistoryStatsService[key] = original;
            await new Promise(resolve => { window.releaseRead = resolve; });
            return original(...args);
        };
    }, method);
    const waiting = () => page.waitForFunction(() => typeof window.releaseRead === 'function');
    const release = () => page.evaluate(() => window.releaseRead());
    const info = page.locator('#bookmark-context-submenu.is-info-submenu');
    const parent = overview.locator(`.tree-item[data-node-id="${item.parentId}"]`);
    await holdNextRead('getFolderHistoryStats');
    await parent.hover();
    await parent.locator('.tree-info-icon').click();
    await waiting();
    assert.equal(await info.isVisible(), false);
    // Switch rows before the old folder's statistics arrive.
    await row.hover();
    await row.locator('.tree-info-icon').click();
    await info.locator('.info-stats-tracking-row').first().waitFor();
    await release();
    await info.locator('.info-note-textarea').focus();
    await page.evaluate(() => document.querySelector('#bookmark-context-submenu').__refreshInfoStats());
    assert.ok(await info.locator('.info-note-textarea').evaluate(el => el === document.activeElement));
    assert.equal(await info.locator('.info-card-title-text').textContent(), item.title);
    await info.locator('.info-stats-visits-row .info-card-value').filter({ hasText: /^1 次$/ }).waitFor();
    await holdNextRead('getSingleUrlVisitDays');
    await info.locator('.info-trend-btn').click();
    await waiting();
    assert.equal(await page.locator('dialog.usage-trends[open]').count(), 0);
    await page.keyboard.press('Escape');
    await release();
    assert.ok(await overview.isVisible());
    const settings = overview.locator('.canvas-info-settings');
    await settings.locator('summary').click();
    const panel = settings.locator('.canvas-info-settings-panel');
    const unified = settings.locator('[data-range-control="unified"]');
    await unified.waitFor();
    assert.ok(await unified.evaluate(el => {
        const style = getComputedStyle(el);
        return parseFloat(style.borderLeftWidth) > 0 && parseFloat(style.borderRadius) > 0;
    }));
    if (process.env.BCS_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview-settings.png') });
    const visitLevels = settings.locator('[data-highlight-metric="visits"] .canvas-info-highlight-expand');
    await visitLevels.click();
    await panel.evaluate(el => { el.scrollTop = 0; });
    const state = () => overview.evaluate(el => [el.__getScale(), el.__getTranslate()]);
    const beforeScroll = await state();
    await panel.hover();
    await page.mouse.wheel(0, 1000);
    await page.waitForFunction(el => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1, await panel.elementHandle());
    await page.mouse.wheel(0, 120);
    await page.mouse.wheel(0, -1000);
    await page.waitForFunction(el => el.scrollTop === 0, await panel.elementHandle());
    await page.mouse.wheel(0, -120);
    await panel.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await state(), beforeScroll);
    await visitLevels.click();
    assert.deepEqual(await overview.locator('.canvas-info-range').allTextContents(), Array(5).fill('（近30天）'));
    await settings.locator('[data-range-control="unified"] [data-preset="7"]').click();
    assert.deepEqual(await overview.locator('.canvas-info-range').allTextContents(), Array(5).fill('（近7天）'));
    for (const key of ['visits', 'wakes', 'activeTime']) {
        const group = settings.locator(`[data-highlight-metric="${key}"]`);
        assert.ok(await group.locator('input[type="checkbox"]').isChecked());
        await group.locator('.canvas-info-highlight-expand').click();
        if (key === 'activeTime') {
            const hours = group.locator('.canvas-info-visit-tier').last();
            assert.match(await hours.textContent(), /300小时/);
            assert.ok(await hours.evaluate(el => el.clientHeight <= 28), 'long durations fit one line');
            assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
            if (process.env.BCS_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview-hours-zh.png'), animations: 'disabled' });
        }
        const firstLevel = group.locator('input[type="number"]').first();
        await firstLevel.fill('1');
        await firstLevel.press('Tab');
        await group.locator('.canvas-info-highlight-expand').click();
    }
    await settings.locator('.canvas-info-settings-dismiss').click();
    const highlighted = parent.locator(':scope > .canvas-info-metrics .is-count-match .canvas-info-metric-value');
    await highlighted.nth(2).waitFor();
    const colors = await highlighted.evaluateAll(values => values.map(el => getComputedStyle(el).color));
    assert.equal(new Set(colors).size, 3);
    await overview.locator('[data-action="zoom-in"]').click();
    await checkHeadingAlignment();
    const dialog = page.locator('dialog.usage-trends[open]');
    for (const target of [row, parent]) {
        const folder = target === parent;
        assert.equal(await target.locator(':scope > .canvas-info-metrics .canvas-info-metric-visits .canvas-info-metric-value').textContent(), folder ? '2' : '1');
        const button = target.locator('.canvas-info-trend');
        await target.locator('.canvas-info-metric-visits').click();
        assert.equal(await dialog.count(), 0);
        await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await button.elementHandle());
        const before = await button.boundingBox();
        const inset = await button.evaluate(el => {
            const body = el.closest('.permanent-section-body');
            const scale = body.getBoundingClientRect().width / body.offsetWidth;
            return (el.getBoundingClientRect().left - body.getBoundingClientRect().left) / scale;
        });
        assert.ok(Math.abs(inset - 8) < 0.5, `Unexpected trend column inset: ${inset}px`);
        assert.ok(before.x < (await target.locator('.canvas-info-metric-created').boundingBox()).x);
        if (process.env.BCS_SCREENSHOTS && folder) {
            await button.hover();
            await page.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview.png') });
        }
        await button.hover();
        const rowBefore = await target.boundingBox();
        await page.mouse.down();
        assert.deepEqual(await target.boundingBox(), rowBefore, 'Pressing the trend button must not shrink the row');
        assert.deepEqual(await button.boundingBox(), before, 'Pressing the trend button must not shift it');
        await page.mouse.up();
        await dialog.locator('.usage-trends-plot svg').waitFor();
        assert.equal(await dialog.locator('[aria-pressed="true"]').textContent(), '近 7 天');
        if (folder) {
            assert.match(await dialog.locator('.usage-trends-scope').textContent(), /去重后共 2 个网址/);
            if (process.env.BCS_SCREENSHOTS) {
                await page.waitForTimeout(550);
                await page.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview-trend.png') });
            }
            await dialog.getByText('近 30 天').click();
            assert.equal(await dialog.locator('select').count(), 0);
            assert.match(await dialog.locator('.usage-trends-plot').textContent(), /综合时长/);
        } else {
            assert.equal(await dialog.locator('.usage-trends-object img').getAttribute('src'), await row.locator('img.tree-icon').getAttribute('src'));
            assert.equal(await dialog.locator('.usage-trends-object-name').textContent(), item.title);
            assert.equal(await dialog.locator('.usage-trends-object-name').getAttribute('title'), item.url);
        }
        await dialog.locator('.usage-trends-plot').press('ArrowLeft');
        assert.match(await dialog.locator('.usage-trends-live').textContent(), /访问次数/);
        if (folder) await dialog.locator('.usage-trends-close').click();
        else await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await overview.isVisible(), true);
        assert.deepEqual(await button.boundingBox(), before);
        assert.ok(await button.evaluate(b => b === document.activeElement));
    }
    await page.keyboard.press('Escape');
    await overview.waitFor({ state: 'detached' });
    // A temporary tree may have no rendered descendants at all.
    await page.evaluate(() => {
        const folder = { id: 'temp-folder', type: 'folder', title: '临时资料', children: [] };
        CanvasModule.CanvasState.tempSections.push({ id: 'sample', items: [folder] });
        const card = document.createElement('div');
        card.className = 'temp-canvas-node';
        card.dataset.sectionId = 'sample';
        card.innerHTML = '<div class="temp-node-body"><div class="bookmark-tree"><div class="tree-item" data-node-id="temp-folder" data-node-type="folder">临时资料</div></div></div>';
        document.body.appendChild(card);
        openCanvasInfoOverview(card);
    });
    await overview.locator('.canvas-info-trend').press('Enter');
    await dialog.getByText(/没有可统计的书签/).waitFor();
    assert.equal(await dialog.locator('.usage-trends-tools').isVisible(), false);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.evaluate(() => {
        getTempSection('sample').items[0].children.push({ id: 'temp-child', type: 'bookmark', url: 'https://charts.test/tool' });
    });
    await overview.locator('.canvas-info-trend').click();
    await dialog.locator('.usage-trends-plot svg').waitFor();
    assert.equal(await dialog.locator('.usage-trends-summary').count(), 0);
    assert.deepEqual(errors, []);
});

test('closing before idle cancels warmup; a direct click still works with partial or failed history', async t => {
    const { page, count } = await trackVendorRequests(t);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.evaluate(async () => {
        const owner = new AbortController();
        CanvasInfoMetrics.warmTrends(owner.signal);
        owner.abort();
        await new Promise(resolve => requestIdleCallback(() => resolve(), { timeout: 1000 }));
    });
    assert.equal(count('echarts.min.js'), 0);
    // Inject an API failure for one address while keeping the other history read real.
    await page.evaluate(async () => {
        const good = { url: 'https://status.test/good' };
        const bad = { url: 'https://status.test/bad' };
        await chrome.history.addUrl(good);
        const getVisits = chrome.history.getVisits.bind(chrome.history);
        chrome.history.getVisits = (q, cb) => {
            if (q.url === bad.url) throw new Error('test read failure');
            getVisits(q, cb);
        };
        window.failedTrend = () => CanvasInfoMetrics.openTrends({ lang: 'en', url: bad.url });
        await CanvasInfoMetrics.openTrends({ lang: 'en', loadFolder: () => ({ children: [good, bad] }) });
    });
    const dialog = page.locator('dialog.usage-trends[open]');
    assert.match(await dialog.locator('.usage-trends-status').innerText(), /Some visits/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.evaluate(() => failedTrend());
    assert.equal(await dialog.locator('.usage-trends-summary').count(), 0);
    assert.equal(count('echarts.min.js'), 1);
    assert.deepEqual(errors, []);
});

test('large variant batches stop on Escape and leave the next trend independent', async t => {
    const { page } = await trackVendorRequests(t);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.evaluate(async () => {
        // Many raw tracking URLs share each canonical. Hold the first batch so
        // that Escape arrives with both in-flight and queued reads.
        const children = Array.from({ length: 1300 }, (_, i) => ({
            url: 'https://batch.test/' + (i % 100) + '?utm_source=' + i
        }));
        const original = chrome.history.getVisits.bind(chrome.history);
        window.heldVisits = [];
        chrome.history.getVisits = (q, cb) => {
            if (q.url.startsWith('https://batch.test/')) heldVisits.push(cb);
            else original(q, cb);
        };
        window.openBatch = CanvasInfoMetrics.openTrends({ lang: 'en', loadFolder: () => ({ children }) });
    });
    await page.waitForFunction(() => heldVisits.length >= 64);
    await page.keyboard.press('Escape');
    const calls = await page.evaluate(async () => {
        for (const callback of heldVisits.slice()) callback([]);
        await openBatch;
        await CanvasInfoMetrics.openTrends({ lang: 'en', url: 'https://other.test/' });
        return heldVisits.length;
    });
    assert.equal(calls, 64);
    assert.equal(await page.locator('dialog.usage-trends[open] h2').textContent(), 'Usage trends');
    assert.deepEqual(errors, []);
});

test('warm folder trends skip unused addresses and notice new visits and deletions', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => window.CanvasModule?.CanvasState && window.HistoryStatsService &&
        document.getElementById('permanentSection') && isCanvasSearchStateReady());
    const session = await page.context().newCDPSession(page);
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
        awaitPromise: true, returnByValue: true,
        expression: `(async () => {
            const items = Array.from({length: 200}, (_, i) => ({
                id: 'perf-' + i, type: 'bookmark', title: 'Test article ' + i, url: 'https://trend-check.test/' + i
            }));
            const first = { url: items[0].url };
            const next = { url: items[1].url + '?utm_source=latest' };
            await chrome.history.addUrl(first);
            CanvasModule.CanvasState.tempSections.push({id: 'perf', items});
            const service = HistoryStatsService;
            service.invalidateTitleReferences();
            await service.ensureMemoryLoaded({awaitSync: true});
            await service.ensureMemoryLoaded({force: true, awaitSync: true});
            const getVisits = chrome.history.getVisits.bind(chrome.history);
            let calls = 0;
            chrome.history.getVisits = (q, cb) => { calls++; getVisits(q, cb); };
            async function count() {
                calls = 0;
                const rows = await service.getFolderVisitDays(items);
                return [[...rows.values()].reduce((sum, tuple) => sum + tuple[0], 0), calls];
            }
            const initial = await count();
            await chrome.history.addUrl(next);
            const added = await count();
            await chrome.history.deleteUrl(first);
            const removed = await count();
            await chrome.history.deleteUrl(next);
            return [initial, added, removed, await count()];
        })()`
    });
    assert.equal(exceptionDetails, undefined);
    const [initial, added, removed, empty] = result.value;
    assert.deepEqual([initial[0], added[0], removed[0], empty[0]], [1, 2, 1, 0]);
    assert.ok(initial[1] < 10 && added[1] < 10, JSON.stringify(result.value));
});

test('a visible seven-day ranking reconciles deleted visits without another view refreshing it', async t => {
    const page = await openExtension(t);
    const cdp = await page.context().newCDPSession(page);
    t.after(() => cdp.detach().catch(() => {}));
    await page.waitForFunction(() => window.CanvasInfoManage && isCanvasSearchStateReady());
    const url = 'https://consistency.test/ranking';
    await page.evaluate(async url => {
        await chrome.bookmarks.create({ title: 'Ranking probe', url });
        await chrome.history.addUrl({ url });
        await HistoryStatsService.ensureMemoryLoaded({ force: true, awaitSync: true });
        localStorage.setItem('bcs_info_manage_section_open_v1', JSON.stringify({ ranking: true }));
        localStorage.setItem('bcs_info_manage_ranking_preferences_v1', JSON.stringify({ range: '7', metric: 'visits' }));
        await CanvasInfoManage.open();
    }, url);
    const list = page.locator('[data-role="ranking-list"]');
    await list.locator('.info-ranking-primary').first().waitFor();
    assert.equal(parseInt(await list.locator('.info-ranking-primary').first().innerText()), 1);
    assert.equal(await page.locator('[data-range="7"].is-active').count(), 1);
    // Switching periods after a successful read must not rescan history.
    const calls = await page.evaluate(async () => {
        const counts = { search: 0, getVisits: 0 };
        for (const key of Object.keys(counts)) {
            const original = chrome.history[key].bind(chrome.history);
            chrome.history[key] = (...args) => { counts[key]++; return original(...args); };
        }
        const d = new Date();
        const end = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        for (const days of [30, 90, 7]) {
            await HistoryStatsService.ensureMemoryLoaded({ awaitSync: true });
            await HistoryStatsService.ensureVisitWindow({ start: end - days * 86400000, end });
        }
        return counts;
    });
    assert.deepEqual(calls, { search: 0, getVisits: 0 });
    await page.evaluate(url => chrome.history.deleteUrl({ url }), url);
    await page.waitForFunction(async url => {
        const key = 'canvas_history_deleted_urls';
        return (await chrome.storage.local.get(key))[key]?.some(([raw]) => raw === url);
    }, url);
    const { result } = await cdp.send('Runtime.evaluate', {
        expression: 'document.visibilityState'
    });
    assert.equal(result.value, 'visible');
    await list.locator('.info-manage-empty').waitFor({ timeout: 7500 });
    assert.equal(await list.locator('.info-ranking-item').count(), 0);
});

test('visible folder rankings follow bookmark moves, removal and restore', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => window.CanvasInfoManage && isCanvasSearchStateReady());
    const { a, b, item } = await page.evaluate(async () => {
        const a = await chrome.bookmarks.create({ title: 'Source test folder' });
        const b = await chrome.bookmarks.create({ title: 'Destination test folder' });
        const item = await chrome.bookmarks.create({ title: 'Probe', parentId: a.id, url: 'https://move.test/one' });
        await chrome.history.addUrl({ url: item.url });
        await HistoryStatsService.ensureMemoryLoaded({ force: true, awaitSync: true });
        localStorage.setItem('bcs_info_manage_section_open_v1', JSON.stringify({ ranking: true }));
        localStorage.setItem('bcs_info_manage_ranking_preferences_v1', JSON.stringify({ entity: 'folder', metric: 'visits' }));
        await CanvasInfoManage.open();
        return { a, b, item };
    });
    const folder = title => page.locator('.info-ranking-title').filter({ hasText: title });
    const source = folder(a.title), destination = folder(b.title);
    await source.waitFor();
    await page.evaluate(({ item, b }) => chrome.bookmarks.move(item.id, { parentId: b.id }), { item, b });
    await destination.waitFor({ timeout: 7500 });
    assert.equal(await source.count(), 0);
    await page.evaluate(id => chrome.bookmarks.remove(id), item.id);
    await destination.waitFor({ state: 'detached', timeout: 7500 });
    await page.evaluate(({ title, url, parentId }) => chrome.bookmarks.create({ title, url, parentId }), item);
    await source.waitFor({ timeout: 7500 });
});

test('main page and panel agree after incremental sync, history purge and independent tracking clear', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => window.CanvasSearchFilters && isCanvasSearchStateReady());
    const item = await page.evaluate(async () => {
        const item = await chrome.bookmarks.create({ title: 'Shared item', url: 'https://shared.test/doc' });
        await chrome.history.addUrl({ url: item.url });
        await chrome.history.addUrl({ url: 'https://shared.test/unrelated' });
        const { openSearchDb } = await import('./search/open_search_db.js');
        const { localDay } = await import('./tracking/time_tracking_core.js');
        const db = await openSearchDb(), now = Date.now();
        await db.put('time_tracking', { canonicalUrl: 'shared.test/doc', archive: [0,0,0,0],
            recentDays: { [localDay(now)]: [60000, 20000, 2, now] }, updatedAt: now });
        TimeTrackingClient.release();
        await HistoryStatsService.ensureMemoryLoaded({ force: true, awaitSync: true });
        return item;
    });
    const shell = await page.context().newPage();
    await shell.goto(new URL('/panel-shell.html', page.url()).href);
    const frame = await shell.locator('#canvasSidePanelFrame').elementHandle();
    const panel = await frame.contentFrame();
    await panel.waitForFunction(() => window.CanvasSearchFilters && isCanvasSearchStateReady());
    async function check(target, visits, wakes = 2, time = 60000) {
        const readings = await target.evaluate(async item => {
            const s = HistoryStatsService;
            const { readBookmarkDays } = await import('./charts/bookmark_days.js');
            const children = [item, { ...item, id: 'copy' }];
            const result = {};
            const metrics = row => [row.visitCount, row.wakeCount, row.activeTimeMs];
            await CanvasSearchFilters.prepareStats();
            result.search = metrics(s.getBookmarkStatsFromIndex(item, CanvasSearchFilters.countIndex()));
            result.overview = metrics(s.getBookmarkStatsFromIndex({ children }, await s.ensureMetrics()));
            result.single = metrics(await s.getSingleUrlHistoryStats(item.url));
            const folder = await s.getFolderHistoryStats(children);
            result.folder = [folder.totalVisits, folder.totalWakes, folder.totalActiveTimeMs];
            const { rows } = await readBookmarkDays(null, () => ({ children }));
            result.trend = ['visits', 'wakes', 'time'].map(key => rows.reduce((total, row) => total + row[key], 0));
            return result;
        }, item);
        for (const [source, values] of Object.entries(readings)) {
            assert.deepEqual(values, [visits, wakes, time], target.url() + ' ' + source + ' ' + JSON.stringify(readings));
        }
    }
    await check(page, 1);
    await check(panel, 1);
    await page.evaluate(async url => {
        await chrome.history.addUrl({ url: url + '?utm_source=panel' });
        await HistoryStatsService.performIncrementalDeltaSync();
    }, item.url);
    await check(page, 2);
    await check(panel, 2);
    await panel.evaluate(() => chrome.history.deleteAll());
    await page.waitForFunction(async () => (await chrome.storage.local.get('canvas_history_purged_at')).canvas_history_purged_at);
    await check(page, 0);
    await check(panel, 0);
    await page.evaluate(async url => {
        await chrome.history.addUrl({ url });
        await HistoryStatsService.performIncrementalDeltaSync();
    }, item.url);
    await check(panel, 1);
    await panel.evaluate(() => TimeTrackingClient.command({ command: 'clear', range: { clearAll: true }, operationId: crypto.randomUUID() }));
    await check(page, 1, 0, 0);
    await check(panel, 1, 0, 0);
    await page.evaluate(() => HistoryStatsService.resetVisitStats());
    await check(panel, 0, 0, 0);
    await panel.evaluate(() => HistoryStatsService.performIncrementalDeltaSync());
    await check(page, 0, 0, 0);
});

test('v4 rebuild persists local days and folder trends reuse untouched buckets across midnight', async t => {
    const page = await openExtension(t);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
    await page.waitForFunction(() => window.CanvasModule?.CanvasState && isCanvasSearchStateReady());
    const result = await page.evaluate(async () => {
        const { readBookmarkDays } = await import('./charts/bookmark_days.js');
        const { localDay, DAY_MS } = await import('./tracking/time_tracking_core.js');
        const items = Array.from({ length: 200 }, (_, i) => ({
            type: 'bookmark', id: 'dates-' + i, title: 'Local dates ' + i, url: 'https://date-policy.test/' + i
        }));
        const service = HistoryStatsService;
        await service.ensureMemoryLoaded({ awaitSync: true });
        service.releaseMemory();
        CanvasModule.CanvasState.tempSections.push({ id: 'dates', items });
        service.invalidateTitleReferences();
        const now = Date.now(), today = localDay(now), d = new Date(now);
        const key = service.normalizeHistoryUrl(items[0].url);
        const midnight = +new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6);
        const visits = [midnight - 1, midnight + 1, midnight - 34 * DAY_MS].map((visitTime, i) => ({
            visitTime, visitId: String(i + 1), transition: 'link'
        }));
        // Only the browser history API is simulated. Use the extension's actual IDB,
        // bookmark matching, date windows, tracking client and chart projection.
        let details = 0;
        chrome.history.search = (q, cb) => cb(visits.some(v => v.visitTime >= q.startTime) ? [items[0]] : []);
        chrome.history.getVisits = (q, cb) => { details++; cb(q.url === items[0].url ? visits : []); };
        await SearchIndexDb.saveBookmarkVisitStats({
            archiveItems: [], dayBuckets: [[today, [[key, 777, now]]]], variants: [],
            missingTargets: [], knownTargets: [key],
            meta: { schemaVersion: 4, savedAt: now, lastSyncTime: now, syncedWithCompleteWhitelist: true, titleMatchingReady: true }
        });
        await service.ensureMemoryLoaded({ awaitSync: true });
        const saved = await SearchIndexDb.getBookmarkVisitStats();
        const buckets = saved.dayBuckets.map(([day, rows]) => [day - today, rows.find(row => row[0] === key)[1]]);
        service.releaseMemory();
        await service.ensureMemoryLoaded({ awaitSync: true });
        const ranges = [];
        details = 0;
        const read = () => readBookmarkDays(null, () => ({ children: [...items, items[0]] }));
        const { rows } = await read();
        for (const n of [7, 30, 90]) {
            const bounds = { start: (today - n + 1) * DAY_MS, end: (today + 1) * DAY_MS };
            const win = await service.ensureVisitWindow(bounds);
            ranges.push([win.urlMap.get(key).visitCount, rows.slice(-n).reduce((v, row) => v + row.visits, 0)]);
        }
        const reused = details;
        visits.push({ visitId: '4', visitTime: now, transition: 'link' });
        const updated = await read();
        return { version: saved.meta.schemaVersion, buckets, ranges, reused, details,
            updated: updated.rows.reduce((v, row) => v + row.visits, 0) };
    });
    assert.deepEqual(result, {
        version: 5, buckets: [[-40, 1], [-7, 1], [-6, 1]],
        ranges: [[1, 1], [2, 2], [3, 3]], reused: 0, details: 1, updated: 4
    });
});

test('trend status whitespace stays inside, only backdrop gestures dismiss', async t => {
    const page = await openExtension(t);
    for (const empty of [true, false]) {
        await page.evaluate(empty => CanvasInfoMetrics.openTrends(empty
            ? { lang: 'en', loadFolder: () => ({ children: [] }) }
            : { lang: 'en', url: 'https://no-activity.test/' }), empty);
        const dialog = page.locator('dialog.usage-trends[open]');
        const rect = await dialog.locator('.usage-trends-status').boundingBox();
        await page.mouse.click(rect.x - 7, rect.y + 5);
        assert.equal(await dialog.count(), 1);
        await page.mouse.click(2, 2);
        await dialog.waitFor({ state: 'detached' });
    }
});

test('modifier keys do not cancel pending trends', async t => {
    const page = await openExtension(t);
    await page.evaluate(() => {
        window.opening = CanvasInfoMetrics.openTrends({
            lang: 'en', loadFolder: () => new Promise(resolve => {
                window.finishRead = () => resolve({ children: [] });
            })
        });
    });
    await page.waitForFunction(() => typeof window.finishRead === 'function');
    for (const key of ['Shift', 'Control', 'Meta', 'Alt']) await page.keyboard.press(key);
    await page.evaluate(async () => { finishRead(); await opening; });
    assert.equal(await page.locator('dialog.usage-trends[open]').count(), 1);
});

test('a newly opened trend accepts arrows without Tab and keeps close reachable', async t => {
    const page = await openExtension(t);
    await page.evaluate(() => CanvasInfoMetrics.openTrends({ url: 'https://arrows.test/' }));
    const dialog = page.locator('dialog.usage-trends[open]');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'usage-trends-plot');
    await page.keyboard.press('ArrowLeft');
    const live = dialog.locator('.usage-trends-live');
    const first = await live.textContent();
    assert.match(first, /^\d{4}-\d{2}-\d{2}/);
    await page.keyboard.press('ArrowLeft');
    assert.notEqual(await live.textContent(), first);
    await page.keyboard.press('ArrowRight');
    assert.equal(await live.textContent(), first);
    await dialog.locator('.usage-trends-close').focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
});

test('a trend can use the card read once, but a new visit or removal invalidates it', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => window.HistoryStatsService && isCanvasSearchStateReady());
    const samples = await page.evaluate(async () => {
        const service = HistoryStatsService;
        const url = 'https://handoff.test/doc';
        await chrome.history.addUrl({ url });
        const { readBookmarkDays } = await import('./charts/bookmark_days.js');
        let requests = 0;
        for (const key of ['search', 'getVisits']) {
            const original = chrome.history[key].bind(chrome.history);
            chrome.history[key] = (...args) => { requests++; return original(...args); };
        }
        const results = [];
        async function trend() {
            requests = 0;
            const { rows } = await readBookmarkDays(url);
            results.push([rows.reduce((sum, row) => sum + row.visits, 0), requests > 0]);
        }
        async function change(event, method) {
            const observed = new Promise(resolve => {
                function done() { event.removeListener(done); resolve(); }
                event.addListener(done);
            });
            await chrome.history[method]({ url });
            await observed;
        }
        await service.getSingleUrlHistoryStats(url);
        await trend();
        await trend();
        await service.getSingleUrlHistoryStats(url);
        await change(chrome.history.onVisited, 'addUrl');
        await trend();
        await service.getSingleUrlHistoryStats(url);
        await change(chrome.history.onVisitRemoved, 'deleteUrl');
        await trend();
        return results;
    });
    assert.deepEqual(samples, [[1, false], [1, true], [2, true], [0, true]]);
});

test('bookmark search keeps unused bookmarks while switching usage periods', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => window.CanvasSearchFilters && isCanvasSearchStateReady());
    await page.evaluate(async () => {
        await chrome.bookmarks.create({ title: 'RangeFixture unused', url: 'https://unused.test/doc' });
        await chrome.bookmarks.create({ title: 'RangeFixture used', url: 'https://used.test/doc' });
        await chrome.history.addUrl({ url: 'https://used.test/doc' });
        await CanvasProtocolBridge.syncPermanentMainTreeFromChromeBookmarks({ reason: 'test-fixture', assumeClean: false });
        await HistoryStatsService.ensureMemoryLoaded({ force: true, awaitSync: true });
    });
    const input = page.locator('#searchInput');
    await input.fill('RangeFixture');
    await input.press('Enter');
    const panel = page.locator('#searchResultsPanel');
    await panel.getByText(/RangeFixture unused/).first().waitFor();
    await panel.locator('.canvas-search-filter-btn').click();
    const pop = page.locator('#canvasSearchFilterPopover');
    assert.equal(await pop.locator('.canvas-search-filter-time').count(), 5);
    assert.equal(await pop.locator('[data-time-key="counted"][aria-checked="true"]').getAttribute('data-preset'), '30');
    await pop.locator('[data-time-key="counted"][data-preset="7"]').click();
    await pop.locator('[data-time-key="wakes"][data-preset="90"]').click();
    await page.waitForFunction(() => CanvasSearchFilters.statsReady() && searchUiState.results.length === 2);
    await pop.locator('[data-positive="counted"]').check();
    await page.waitForFunction(() => searchUiState.results.length === 1);
    await panel.getByText(/RangeFixture used/).first().waitFor();
    if (process.env.BCS_SCREENSHOTS) await pop.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'search-periods.png') });
    await pop.locator('[data-filter-action="close"]').click();
    await page.evaluate(() => setSearchPanelViewMode('table', { rerender: true }));
    const heading = key => panel.locator(`.tabulator-col[tabulator-field="${key}"] .tabulator-col-title`).first();
    await heading('visitCount').waitFor();
    for (const [key, days] of [['visitCount', 7], ['wakeCount', 90], ['activeTime', 30]]) {
        assert.match(await heading(key).textContent(), new RegExp('（近' + days + '天）'), key);
    }
    for (const field of ['title', 'visitCount', 'wakeCount']) {
        const offset = await heading(field).evaluate(el => {
            const parent = el.closest('.tabulator-col').getBoundingClientRect();
            const title = el.getBoundingClientRect();
            return Math.abs(parent.top + parent.height / 2 - title.top - title.height / 2);
        });
        assert.ok(offset < 2, field + ' heading center offset ' + offset);
    }
    const resizeVisits = async width => {
        await page.evaluate(width => canvasSearchTabulatorInstance.getColumn('visitCount').setWidth(width), width);
        return heading('visitCount').evaluate(el => {
            const label = el.querySelector('.canvas-search-period-heading > span').getBoundingClientRect();
            const period = el.querySelector('small').getBoundingClientRect();
            return period.top < label.bottom;
        });
    };
    assert.equal(await resizeVisits(200), true, 'a wide visit column fits its range on the same line');
    assert.equal(await resizeVisits(90), false, 'the range moves below the title in a narrow column');
    await heading('activeTime').scrollIntoViewIfNeeded();
    if (process.env.BCS_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'search-table-periods.png') });
    await page.evaluate(() => {
        document.documentElement.dataset.theme = 'light';
        currentLang = window.currentLang = 'en';
    });
    await panel.locator('.canvas-search-filter-btn').click();
    await pop.locator('[data-time-key="counted"][data-preset="custom"]').click();
    const form = pop.locator('[data-time-form="counted"]');
    await checkAnyTimeButton(pop.locator('[data-time-key="created"][data-preset="all"]'));
    assert.ok(await form.locator('[data-date-name="start"] [data-date-part="month"]').evaluate(el => el === document.activeElement));
    assert.ok(await pop.evaluate(el => el.scrollWidth <= el.clientWidth &&
        [...el.querySelectorAll('.canvas-search-filter-presets button')].every(button => button.scrollWidth <= button.clientWidth + 1)));
    assert.equal(await page.evaluate(() => CanvasSearchFilters.metricLabel('wakes')), 'Wakes (90 days)');
    if (process.env.BCS_SCREENSHOTS) await pop.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'search-en-light.png') });
});

test('right-click resize stays local to the active lightbox and follows shortcut changes', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => typeof openCanvasInfoOverview === 'function' && document.getElementById('permanentSection'));
    const original = await page.evaluate(async () => {
        await renderTreeView(false);
        currentLang = window.currentLang = 'zh_CN';
        const card = document.getElementById('permanentSection');
        const size = [card.style.width, card.style.height];
        openCanvasInfoOverview(card);
        return size;
    });
    const info = page.locator('.canvas-info-lightbox-overlay.active');
    const card = info.locator('.canvas-info-lightbox-card');
    const bind = key => page.evaluate(key => {
        currentLang = window.currentLang = 'en';
        canvasShortcuts.ctrlKey = key;
        window.dispatchEvent(new CustomEvent('canvas-shortcuts-updated'));
    }, key);
    const view = overlay => overlay.evaluate(el => [el.__getScale(), el.__getTranslate()]);
    const resize = async (overlay, target, key) => {
        await target.waitFor();
        await target.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const start = await target.boundingBox();
        const before = await view(overlay);
        const x = Math.round(start.x + start.width * .4);
        const y = Math.round(start.y + Math.min(86, start.height / 2));
        const rightClick = (x, y) => page.mouse.click(x, y, { button: 'right' });
        const begin = async () => {
            await page.keyboard.down(key);
            await rightClick(x, y);
            await page.keyboard.up(key);
            assert.ok(await overlay.evaluate(el => el.classList.contains('is-resizing-preview')), key);
        };
        if (key !== 'Control') {
            await page.keyboard.down('Control');
            await rightClick(x, y);
            await page.keyboard.up('Control');
            assert.ok(!await overlay.evaluate(el => el.classList.contains('is-resizing-preview')));
        }
        await begin();
        await page.mouse.move(x + 95, y + 42);
        const enlarged = await target.boundingBox();
        assert.ok(enlarged.width > start.width + 35 && enlarged.height > start.height, JSON.stringify({ start, enlarged }));
        assert.deepEqual(await view(overlay), before);
        await rightClick(x + 95, y + 42);
        await page.mouse.move(x, y);
        assert.deepEqual(await target.boundingBox(), enlarged);
        await begin();
        await page.mouse.move(x - 60, y - 20);
        assert.ok((await target.boundingBox()).width < enlarged.width);
        await page.keyboard.press('Escape');
        assert.deepEqual(await target.boundingBox(), enlarged);
        assert.deepEqual(await view(overlay), before);
        return enlarged;
    };
    assert.match(await info.locator('.canvas-mermaid-lightbox-hint').textContent(), /调整栏目尺寸.*Ctrl.*右键/);
    const enlargedCard = await resize(info, card, 'Control');
    assert.equal(await info.locator('#bookmark-context-menu:visible').count(), 0);
    for (const [type, setting, key] of [['mermaid', 'Alt', 'Alt'], ['table', 'KeyR', 'r']]) {
        await page.evaluate(type => {
            const host = document.createElement('div');
            host.id = type + '-source';
            host.innerHTML = type === 'table'
                ? '<table><tbody><tr><td>One</td><td>Two</td></tr></tbody></table>'
                : '<svg viewBox="0 0 500 180"><rect width="500" height="180"/></svg>';
            if (type === 'table') host.setAttribute('data-canvas-md-table', 'true');
            document.body.appendChild(host);
            window.__openCanvasMermaidLightbox(host);
        }, type);
        const overlay = page.locator('.canvas-mermaid-lightbox-overlay.active:not(.canvas-info-lightbox-overlay)');
        const source = page.locator('#' + type + '-source');
        const markup = await source.innerHTML();
        await bind(setting);
        assert.match(await overlay.locator('.canvas-mermaid-lightbox-hint').textContent(),
            type === 'table' ? /Scale tableR \+ right-click/ : /Scale diagram(Alt|Option) \+ right-click/);
        await resize(overlay, overlay.locator('.pele-lightbox-cloned-svg, .pele-lightbox-cloned-table'), key);
        await overlay.locator('[data-action="close"]').click();
        assert.equal(await source.innerHTML(), markup);
        assert.deepEqual(await card.boundingBox(), enlargedCard);
    }
    await info.locator(':scope > .canvas-mermaid-lightbox-header [data-action="close"]').click();
    assert.deepEqual(await page.locator('#permanentSection').evaluate(el => [el.style.width, el.style.height]), original);
});

test('page brightness covers information, Mermaid and table lightboxes exactly once', async t => {
    const page = await openExtension(t);
    await page.waitForFunction(() => typeof openCanvasInfoOverview === 'function' && document.getElementById('permanentSection'));
    await page.evaluate(async () => {
        await renderTreeView(false);
        setThemePreference('light');
        currentLang = window.currentLang = 'zh_CN';
        const host = document.createElement('div');
        host.id = 'brightness-test';
        host.innerHTML = '<pre><code class="language-mermaid">flowchart LR\n A[Bookmarks] --> B[Overview] --> C[Table]</code></pre>';
        document.body.appendChild(host);
        renderCanvasMermaidDiagrams(host);
    });
    await page.locator('#brightness-test .pele-diagram-container svg').first().waitFor({ state: 'attached' });
    const brightness = value => page.evaluate(value => {
        const slider = document.getElementById('pageBrightness');
        slider.value = value;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    const sample = async (sheet, name) => {
        // The browser's top layer is ordered separately from CSS z-index. Read a
        // rendered pixel inside the left margin, clear of the card and its shadow.
        const rect = await sheet.boundingBox();
        const clip = { x: Math.round(rect.x + 10), y: Math.round(rect.y + rect.height / 2), width: 3, height: 3 };
        if (process.env.BCS_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, name + '.png') });
        const png = await page.screenshot({ clip });
        return page.evaluate(async bytes => {
            const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
            const ctx = new OffscreenCanvas(3, 3).getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();
            return [...ctx.getImageData(1, 1, 1, 1).data].slice(0, 3);
        }, [...png]);
    };
    for (const type of ['info', 'mermaid', 'table']) {
        await brightness(60);
        await page.evaluate(type => {
            if (type === 'info') return openCanvasInfoOverview(document.getElementById('permanentSection'));
            if (type === 'mermaid') {
                window.__openCanvasMermaidLightbox(document.querySelector('#brightness-test .pele-diagram-container'));
                return;
            }
            const wrapper = document.createElement('div');
            wrapper.className = 'pele-diagram-container';
            wrapper.setAttribute('data-canvas-md-table', 'true');
            wrapper.innerHTML = '<table><tbody><tr><td>Table</td><td>123</td></tr><tr><td>Sample</td><td>456</td></tr></tbody></table>';
            document.body.appendChild(wrapper);
            window.__openCanvasMermaidLightbox(wrapper);
            wrapper.remove();
        }, type);
        const overlay = page.locator(type === 'info' ? '.canvas-info-lightbox-overlay.active' : '.canvas-mermaid-lightbox-overlay.active:not(.canvas-info-lightbox-overlay)');
        const sheet = overlay.locator('.pele-lightbox-sheet');
        await sheet.waitFor();
        await overlay.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        if (type === 'info') await sheet.locator('.canvas-info-lightbox-card').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        const dim = await sample(sheet, type + '-60');
        await brightness(100);
        const full = await sample(sheet, type + '-100');
        const maxChannel = type === 'info' ? 225 : 245;
        assert.ok(full.every(channel => channel > 205 && channel < maxChannel), type + ' light background: ' + full);
        assert.ok(full.every((channel, i) => Math.abs(dim[i] - channel * .6) <= 2), type + ' brightness');
        await brightness(95);
        const normal = await sample(sheet, type + '-95');
        assert.ok(full.every((channel, i) => Math.abs(normal[i] - channel * .95) <= 2), type + ' default brightness');
        // Keep the overview open underneath both nested lightboxes.
        if (type !== 'info') await overlay.locator('[data-action="close"]').click();
    }
    await page.evaluate(() => setThemePreference('dark'));
    const info = page.locator('.canvas-info-lightbox-overlay.active .canvas-info-lightbox-sheet');
    await info.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    assert.equal(await info.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(36, 37, 38)');
});
