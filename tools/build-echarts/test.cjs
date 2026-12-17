const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright-core');
const { dependencies } = require('./package.json');

async function openExtension(t, beforeNavigation) {
    const extension = path.resolve(process.env.BCS_EXTENSION_DIR || path.join(__dirname, '../../Bookmark-Canvas-main'));
    const context = await chromium.launchPersistentContext('', {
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
            legend: {},
            xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed'] },
            yAxis: { type: 'value' },
            series: [
                { name: 'Visits', type: 'bar', data: [2, 4, 3] },
                { name: 'Wakes', type: 'line', data: [1, 3, 1] }
            ]
        });
        const svg = host.querySelector('svg');
        const bars = chart.getModel().getSeriesByIndex(0).getData();
        const line = chart.getModel().getSeriesByIndex(1).getData();
        const drawn = [bars, line].every(data => data.getItemGraphicEl(1)?.getBoundingRect().width > 0);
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

test('Mermaid previews and table search fetch their offline libraries only on first use', async t => {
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
    const page = await openExtension(t);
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
    const open = async (lang, subject = item) => {
        await page.evaluate(async ({ item, lang }) => {
            currentLang = lang;
            const row = document.createElement('div');
            row.className = 'tree-item';
            Object.assign(row.dataset, { nodeId: item.id, nodeTitle: item.title, nodeUrl: item.url || '', nodeType: item.url ? 'bookmark' : 'folder' });
            document.body.append(row);
            await showContextMenu(new MouseEvent('contextmenu', { clientX: 100, clientY: 100 }), row);
        }, { item: subject, lang });
        await page.locator('#bookmark-context-menu [data-action="info-submenu-trigger"]').click();
        const trend = page.locator('.info-card-container > .info-trend-btn:has(+ .info-card-tags-row)');
        await trend.waitFor();
        await page.waitForSelector('.info-card-stats > .info-stats-tracking-row');
        if (process.env.BCS_SCREENSHOTS && lang === 'zh_CN') {
            const filename = subject.url ? 'trend-menu.png' : 'folder-trend-menu.png';
            await page.locator('#bookmark-context-submenu').screenshot({ animations: 'disabled', path: path.join(process.env.BCS_SCREENSHOTS, filename) });
        }
        assert.equal(await page.locator('.info-trend-btn').count(), 1);
        assert.equal(await trend.textContent(), lang === 'zh_CN'
            ? (subject.url ? '使用趋势' : '文件夹使用趋势')
            : (subject.url ? 'Usage trends' : 'Folder trends'));
        await trend.click();
        await page.locator('.usage-trends-plot svg').waitFor();
    };
    await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    await open('zh_CN');
    const dialog = page.locator('.usage-trends');
    const totals = dialog.locator('.usage-trends-summary strong');
    assert.equal(await totals.count(), 3);
    assert.equal(await totals.first().textContent(), '1 次');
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
    assert.equal(await totals.nth(1).textContent(), '21 次');
    assert.equal(await dialog.locator('select').count(), 0);
    assert.deepEqual(await dialog.locator('.usage-trends-summary span').allTextContents(), ['访问次数', '唤醒次数', '综合时长']);
    await dialog.getByText('近 90 天').click();
    assert.match(await totals.nth(2).textContent(), /小时/);
    await plot.press('ArrowLeft');
    assert.match(await dialog.locator('.usage-trends-live').textContent(), /综合时长/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const folder = (await page.evaluate(id => chrome.bookmarks.get(id), item.parentId))[0];
    await open('zh_CN', folder);
    assert.equal(await dialog.locator('h2').textContent(), '文件夹使用趋势');
    assert.deepEqual(await dialog.locator('.usage-trends-summary span').allTextContents(), ['访问次数', '唤醒次数', '综合时长']);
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
    assert.equal(await dialog.locator('.usage-trends-summary span').last().textContent(), 'Composite time');
    assert.match(await totals.nth(2).textContent(), /h/);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth), true);
    if (process.env.BCS_SCREENSHOTS) {
        await page.waitForTimeout(550);
        await dialog.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'trend-narrow.png') });
    }
    await dialog.locator('.usage-trends-close').click();
    await dialog.waitFor({ state: 'detached' });
    await open('en', folder);
    assert.match(await dialog.locator('.usage-trends-scope').textContent(), /1 unique URL$/);
    assert.equal(await totals.nth(1).textContent(), '89');
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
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
    await holdNextRead('getSingleUrlVisitDays');
    await info.locator('.info-trend-btn').click();
    await waiting();
    assert.equal(await page.locator('dialog.usage-trends[open]').count(), 0);
    await page.keyboard.press('Escape');
    await release();
    assert.ok(await overview.isVisible());
    const settings = overview.locator('.canvas-info-settings');
    await settings.locator('summary').click();
    await settings.locator('fieldset').filter({ hasText: '访问次数' }).locator('[data-preset="7"]').click();
    await settings.locator('.canvas-info-settings-dismiss').click();
    await overview.locator('[data-action="zoom-in"]').click();
    await checkHeadingAlignment();
    const dialog = page.locator('dialog.usage-trends[open]');
    for (const target of [row, parent]) {
        const folder = target === parent;
        const button = target.locator('.canvas-info-trend');
        await target.locator('.canvas-info-metric-visits').click();
        assert.equal(await dialog.count(), 0);
        await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await button.elementHandle());
        const before = await button.boundingBox();
        assert.ok(before.x < (await target.locator('.canvas-info-metric-created').boundingBox()).x);
        if (process.env.BCS_SCREENSHOTS && folder) {
            await button.hover();
            await page.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview.png') });
        }
        if (folder) await button.click();
        else await button.press('Enter');
        await dialog.locator('.usage-trends-plot svg').waitFor();
        assert.equal(await dialog.locator('[aria-pressed="true"]').textContent(), '近 7 天');
        if (folder) {
            assert.match(await dialog.locator('.usage-trends-scope').textContent(), /去重后共 2 个网址/);
            const totals = dialog.locator('.usage-trends-summary strong');
            assert.deepEqual(await totals.allTextContents(), ['2 次', '3 次', '3分']);
            if (process.env.BCS_SCREENSHOTS) {
                await page.waitForTimeout(550);
                await page.screenshot({ path: path.join(process.env.BCS_SCREENSHOTS, 'overview-trend.png') });
            }
            await dialog.getByText('近 30 天').click();
            assert.deepEqual(await totals.allTextContents(), ['2 次', '7 次', '5分']);
            assert.equal(await dialog.locator('select').count(), 0);
            assert.equal(await dialog.locator('.usage-trends-summary span').last().textContent(), '综合时长');
        } else {
            assert.equal(await dialog.locator('.usage-trends-title span').textContent(), item.title);
            assert.equal(await dialog.locator('.usage-trends-title span').getAttribute('title'), item.url);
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
    await overview.locator('.canvas-info-trend').click();
    await dialog.getByText(/没有可统计的书签/).waitFor();
    assert.equal(await dialog.locator('.usage-trends-tools').isVisible(), false);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.evaluate(() => {
        getTempSection('sample').items[0].children.push({ id: 'temp-child', type: 'bookmark', url: 'https://charts.test/tool' });
    });
    await overview.locator('.canvas-info-trend').click();
    await dialog.locator('.usage-trends-plot svg').waitFor();
    assert.deepEqual(await dialog.locator('.usage-trends-summary strong').allTextContents(), ['1 次', '4 次', '3分']);
    assert.deepEqual(errors, []);
});
