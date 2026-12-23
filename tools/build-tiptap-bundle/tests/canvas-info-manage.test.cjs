const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');

const historyRoot = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const canonicalSrc = fs.readFileSync(path.join(historyRoot, 'tracking/canonical_url.js'), 'utf8');
const clientSrc = fs.readFileSync(path.join(historyRoot, 'tracking/time_tracking_client.js'), 'utf8');
const manageSrc = fs.readFileSync(path.join(historyRoot, 'canvas_info_manage.js'), 'utf8');

function assertIdentity(record, ...ids) {
  assert.equal('bookmarkIds' in record, false);
  if (ids.length === 1) {
    assert.equal(Object.keys(record)[0], 'id');
    assert.equal(record.id, ids[0]);
  } else if (ids.length) {
    assert.equal(Object.keys(record)[0], 'bookmarks');
    assert.deepEqual(record.bookmarks, ids.map(id => ({ id })));
  } else {
    assert.equal('bookmarks' in record, false);
  }
}

test('Info & Tracking modal renders origin banner, live sessions, multi-mode rankings, exports, and collapsible unified sections', async () => {
  const dom = new JSDOM('<!doctype html><body><span id="settingsInfoManageText"></span></body>', {
    url: pathToFileURL(path.join(historyRoot, 'history.html')).href,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const { window } = dom;
  const localValues = new Map();
  Object.defineProperty(window, 'localStorage', { value: {
    getItem: key => localValues.has(key) ? localValues.get(key) : null,
    setItem: (key, value) => localValues.set(key, String(value)),
    removeItem: key => localValues.delete(key)
  } });
  // Polyfill <dialog>.showModal / close for JSDOM
  window.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close ||= function (val = '') {
    if (val !== undefined) this.returnValue = val;
    this.open = false;
    this.removeAttribute('open');
    this.dispatchEvent(new window.Event('close'));
  };

  const now = +new Date(2026, 11, 8, 12, 0, 0);
  const today = Date.UTC(2026, 11, 8) / 86400000;
  const storage = {
    bcs_time_tracking_settings: { enabled: true, metricMode: 'composite' },
    bcs_time_tracking_blocked: { domains: [], folders: [], bookmarks: [] }
  };
  let backgroundUnsupported = false;
  let legacyOverview = false, sessionReads = 0, legacyJournal = null;
  let reminderState = { enabled: true, intervalMonths: 6, initializedAt: now - 86400000, lastAcknowledgedAt: null, nextDueAt: now + 86400000 };
  const downloads = [];
  let tick;
  window.setInterval = callback => { tick = callback; return 1; };
  window.clearInterval = () => {};
  const storageListeners = [];
  let overviewCalls = 0, summarizeCalls = 0;
  let waitForOverview = null;
  const activatedTabs = [];
  let createdTempCard = null;
  let openSourceOpened = 0;

  window.currentLang = 'zh_CN';
  window.crypto = globalThis.crypto;
  window.structuredClone = globalThis.structuredClone;
  window.Intl = globalThis.Intl;
  let visitMetaReads = 0, visitLedgerReads = 0;
  window.SearchIndexDb = {
    getBookmarkVisitMeta: async () => { visitMetaReads++; return { savedAt: 1, manualResetAt: 0 }; },
    getBookmarkVisitStats: async () => ({ archiveItems: [['github.com/a', 2]], dayBuckets: [[1, [['github.com/a', 1]]]], variants: [], missingTargets: [], knownTargets: [], meta: { savedAt: 1, manualResetAt: 0 } }),
    getAllTimeTrackingRecords: async () => [{ canonicalUrl: 'github.com/a', archive: [0, 0, 0, 0], recentDays: { [today]: [7200000, 5400000, 6, now] }, updatedAt: now }],
    readBookmarkVisitStatsForOverview: async () => { visitLedgerReads++; return { archiveItems: [['github.com/a', 2]],
      dayBuckets: [[1, [['github.com/a', 1], ['orphan.example', 1]]]], variants: [],
      missingTargets: [], knownTargets: [], meta: { savedAt: 1, manualResetAt: 0 } }; }
  };
  window.downloadSearchExportTextFile = async (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
    return true;
  };
  window.copySearchExportText = async () => true;
  window.CanvasModule = {
    openOpenSource: () => { openSourceOpened++; },
    createEmptyTempSection: (x, y, opts) => { createdTempCard = { x, y, opts, items: [] }; return 'sec-1'; },
    temp: {
      getSection: () => createdTempCard,
      insertFromPayload: (_id, parentId, items) => { assert.equal(parentId, ''); createdTempCard.items = items; }
    },
    renderTempSection: () => {},
    saveCanvasState: () => {}
  };
  let visitsLoaded = false;
  window.HistoryStatsService = {
    isCacheReady: () => visitsLoaded,
    ensureMemoryLoaded: async () => { visitsLoaded = true; },
    getCachedMetrics: () => ({
      urlMap: visitsLoaded && new Map([
        ['github.com/a', { visitCount: 25, lastVisitTime: now - 1000, domain: 'github.com', title: 'Alpha Repo' }],
        ['docs.example/b', { visitCount: 4, lastVisitTime: now - 5000, domain: 'docs.example', title: 'Beta Docs' }]
      ])
    }),
    ensureVisitWindow: async bounds => ({ urlMap: new Map([
      ['github.com/a', { visitCount: bounds.end - bounds.start === 7 * 86400000 ? 3 : 25 }], ['docs.example/b', { visitCount: 4 }]
    ]) }),
    performIncrementalDeltaSync: async () => {},
    resetVisitStats: async () => now
  };
  window.chrome = {
    bookmarks: {
      getTree: async () => [{
        id: '0',
        children: [{
          id: '10',
          title: '研发目录',
          children: [
            { id: '11', title: 'Alpha Repo', url: 'https://github.com/a' },
            { id: '12', title: 'Beta Docs', url: 'https://docs.example/b' }
          ]
        }]
      }]
    },
    storage: {
      onChanged: { addListener: fn => storageListeners.push(fn) },
      session: { get: async k => { sessionReads++; return { [k]: structuredClone(legacyJournal) }; } },
      local: {
        get: async (k) => (typeof k === 'string' ? { [k]: storage[k] } : storage),
        set: async (obj) => { Object.assign(storage, structuredClone(obj)); }
      }
    },
    tabs: {
      update: (id, info) => { activatedTabs.push({ id, info }); },
      create: () => {}
    },
    windows: {
      update: () => {}
    },
    runtime: {
      sendMessage: async (msg) => {
        if (msg.action === 'bcs-maintenance-reminder' && backgroundUnsupported) return { success: false, error: 'Unsupported action' };
        if (msg.action === 'bcs-maintenance-reminder') {
          if (msg.command === 'configure' || msg.command === 'configure-patch') {
            reminderState = { ...reminderState, ...(msg.enabled === undefined ? {} : { enabled: msg.enabled }), ...(msg.intervalMonths === undefined ? {} : { intervalMonths: msg.intervalMonths }) };
            reminderState.nextDueAt = reminderState.enabled ? now + 86400000 : null;
          }
          return { success: true, state: structuredClone(reminderState) };
        }
        if (msg.command === 'settings-update') Object.assign(storage.bcs_time_tracking_settings, msg.update);
        if (msg.command === 'overview' || msg.command === 'read') {
          overviewCalls++;
          if (waitForOverview) await waitForOverview;
          const result = {
            success: true,
            revision: 1,
            overviewToken: 'snapshot-1',
            now,
            settings: structuredClone(storage.bcs_time_tracking_settings),
            blocked: structuredClone(storage.bcs_time_tracking_blocked),
            startedAt: now - 86400000,
            lastClearedAt: 0,
            activeTabs: 2,
            missingCount: 0,
            referencesReady: true,
            records: [
              { canonicalUrl: 'github.com/a', archive: [0, 0, 0, 0], recentDays: { [today]: [7200000, 5400000, 6, now] }, updatedAt: now },
              { canonicalUrl: 'docs.example/b', archive: [0, 0, 0, 0], recentDays: { [today]: [300000, 240000, 2, now] }, updatedAt: now }
            ],
            pending: {},
            activeSessions: [{
              canonicalUrl: 'github.com/a',
              state: 'ACTIVE',
              startedAt: now - 60000,
              stateSince: now - 60000,
              admitted: true,
              provisional: {},
              totals: [60000, 30000, 1, now],
              tabs: [{ id: 77, windowId: 1, active: true }, { id: 78, windowId: 1, active: false }]
            }]
          };
          if (legacyOverview) delete result.activeSessions;
          if (msg.overviewToken === result.overviewToken) result.records = null;
          return result;
        }
        return { success: true, revision: 2 };
      }
    }
  };

  const ctx = dom.getInternalVMContext();
  ctx.globalThis = window;
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'canvas_export_info.js'), 'utf8'), ctx);
  vm.runInContext(canonicalSrc, ctx);
  vm.runInContext(clientSrc, ctx);
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'favicon_cache.js'), 'utf8'), ctx);
  window.getFaviconUrl = () => 'data:image/svg+xml,%3Csvg/%3E';
  Object.defineProperty(window.navigator, 'locks', { value: createLockManager() });
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'maintenance_reminder_store.js'), 'utf8'), ctx);
  // Dynamic import() inside VM needs importModuleDynamically; pre-seed core module import via Function override if needed
  const coreModule = await import(pathToFileURL(path.join(historyRoot, 'tracking/time_tracking_core.js')).href);
  const patchedManage = manageSrc.replace("import('./tracking/time_tracking_core.js')", 'Promise.resolve(window.__testTrackingCore)');
  window.__testTrackingCore = { ...coreModule, summarize(...args) { if (args[0]) summarizeCalls++; return coreModule.summarize(...args); } };
  vm.runInContext(patchedManage, ctx);

  try {
    await window.CanvasInfoManage.open();
    const modal = window.document.getElementById('canvasInfoManageModal');
    assert.ok(modal.open, 'modal opens');
    assert.equal(modal.querySelector('[data-range="30"]').getAttribute('aria-pressed'), 'true');
    assert.equal(modal.querySelector('select[aria-label="排行指标"]').value, 'composite');
    assert.equal(modal.querySelector('.info-ranking-secondary').textContent, '唤醒 6 · 访问 25',
      'first render includes visits before changing metrics or polling');

    // Both sections default to collapsed, and the empty status bar stays hidden (no phantom bottom gap).
    let rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    let maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    await new Promise(r => setTimeout(r, 0));
    assert.match(maintenanceSectionInit.textContent, /访问统计账本/);
    assert.match(maintenanceSectionInit.textContent, /时间追踪账本/);
    assert.doesNotMatch(maintenanceSectionInit.textContent, /首次累计|逐日明细/);
    assert.equal(modal.querySelector('[data-ledger-summary="visit-count"]').textContent, '待计算');
    assert.equal(visitMetaReads, 0, 'collapsed maintenance does not query visit metadata');
    assert.equal(visitLedgerReads, 0, 'collapsed maintenance does not load the visit ledger');
    assert.equal(rankingSectionInit.open, false, 'ranking starts collapsed by default');
    assert.equal(maintenanceSectionInit.open, false, 'maintenance starts collapsed by default');
    const statusBar = modal.querySelector('[data-role="info-manage-status"]');
    assert.equal(statusBar.hidden, true, 'empty status bar is hidden');

    // Header "说明" button toggles the ecosystem origin banner referencing Bookmark Record and Recommend.
    const originBtn = modal.querySelector('.info-manage-origin-btn');
    const originBanner = modal.querySelector('#info-manage-origin-banner');
    assert.ok(originBanner && originBanner.hidden, 'origin banner starts hidden');
    assert.equal(originBtn.getAttribute('aria-expanded'), 'false');
    originBtn.click();
    assert.equal(originBanner.hidden, false, 'origin banner opens on click');
    assert.equal(originBtn.getAttribute('aria-expanded'), 'true');
    assert.match(originBanner.textContent, /书签记录与推荐/);
    assert.match(originBanner.textContent, /时间追踪/);
    assert.equal(originBanner.querySelector('a').href, 'https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend');
    originBtn.click();
    assert.equal(originBanner.hidden, true, 'origin banner closes on second click');

    // Header "全部" button expands and collapses both sections like Appearance.
    const toggleAllBtn = [...modal.querySelectorAll('.info-manage-tool-btn')].find(b => b.textContent.includes('全部'));
    assert.ok(toggleAllBtn, 'header toggle-all button exists');
    assert.equal(toggleAllBtn.getAttribute('aria-label'), '展开全部');
    toggleAllBtn.click();
    assert.equal(toggleAllBtn.getAttribute('aria-label'), '收起全部');
    assert.equal(rankingSectionInit.open, true);
    assert.equal(maintenanceSectionInit.open, true);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(modal.querySelector('[data-ledger-summary="visit-count"]').textContent, '2');
    assert.match(modal.querySelector('[data-ledger-summary="time-size"]').textContent, /约/);
    assert.equal(visitLedgerReads, 1, 'expansion computes the missing summary once');
    toggleAllBtn.click();
    assert.equal(rankingSectionInit.open, false);
    assert.equal(maintenanceSectionInit.open, false);
    await new Promise(r => setTimeout(r, 20));
    const metaReadsWhileClosed = visitMetaReads;
    [...modal.querySelectorAll('.info-manage-tool-btn')].find(b => b.textContent.includes('刷新')).click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(visitMetaReads, metaReadsWhileClosed, 'refresh while collapsed does not query the summary');
    maintenanceSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(modal.querySelector('[data-ledger-summary="visit-count"]').textContent, '2');
    assert.equal(visitLedgerReads, 1, 'reopening reuses the unchanged visit ledger summary');
    const ledgerExports = maintenanceSectionInit.querySelectorAll('.info-manage-ledger-heading .is-export');
    assert.equal(ledgerExports.length, 2);
    const getTree = window.chrome.bookmarks.getTree;
    let scans = 0;
    window.chrome.bookmarks.getTree = async () => {
      scans++;
      const tree = await getTree();
      tree[0].children.push({ id: '13', url: 'https://github.com/a#readme' });
      return tree;
    };
    window.CanvasProtocolBridge = { readPermanentMainContentFromBcs: async () => ({
      identityMap: [{ id: '11', syncId: 'syncId_a' }, { id: '13', syncId: 'syncId_b' }, { id: '12', syncId: 'syncId_docs' }]
    }) };
    window.CanvasModule.CanvasState = { tempSections: [{ id: 'tmp', items: [
      { type: 'bookmark', id: 'tempId_a', url: 'https://github.com/a/' },
      { type: 'bookmark', id: 'tempId_a', url: 'https://github.com/a' }
    ] }] };
    storageListeners.forEach(fn => fn({ 'bcs:canvas': {} }, 'local'));
    const snapshot = {
      archiveItems: [['github.com/a', 2, 123, 'github.com', 'Repo']],
      dayBuckets: [[1, [['github.com/a', 1, 456], ['orphan.example', 2, 789]]], [2, [['github.com/a', 3, 999]]]],
      variants: [['github.com/a', ['https://github.com/a/']]],
      titleAliases: [['github.com/a', [['https://github.com/old', 'Repo']]]],
      missingTargets: [['orphan.example', 1000]], knownTargets: ['github.com/a', 'known.example', 'docs.example/b'],
      meta: { schemaVersion: 5, savedAt: 1 }
    };
    const original = structuredClone(snapshot);
    window.SearchIndexDb.getBookmarkVisitStats = async () => snapshot;
    window.SearchIndexDb.readVisitLedgerForExport = async () => ({ meta: { savedAt: 1 }, record: snapshot });
    const ids = ['syncId_a', 'syncId_b', 'tempId_a'];
    const bookmarks = ids.map(id => ({ id }));
    async function exportLedger(index, ledger) {
      const before = downloads.length;
      ledgerExports[index].click();
      await new Promise(r => setTimeout(r, 20));
      assert.equal(downloads.length, before + 1);
      const result = JSON.parse(downloads.at(-1).content);
      assert.equal(result.type, 'bookmark-canvas-ledger-snapshot');
      assert.equal(result.schemaVersion, 2);
      assert.equal(result.readOnly, true);
      assert.equal(result.ledger, ledger);
      assert.ok(result.sectionMeta);
      assert.ok(result.sectionMeta.capturedAt);
      assert.equal(result.sectionMeta.scope.ledger, ledger);
      assert.match(result.sectionMeta.exportInfo, /每条记录对应一个规范网址/);
      const title = ledger === 'visitStats' ? '访问统计账本' : '时间追踪账本';
      assert.ok(downloads.at(-1).filename.startsWith(title + '-'));
      assert.ok(result.limitations[0].includes(title));
      assert.deepEqual(Object.keys(result.stores), [ledger]);
      assert.doesNotMatch(downloads.at(-1).content, /bookmarkIds/);
      return result.stores[ledger];
    }
    const db = window.SearchIndexDb;
    const readVisits = db.readVisitLedgerForExport;
    const readTime = db.getAllTimeTrackingRecords;
    db.readVisitLedgerForExport = async () => ({});
    assert.deepEqual((await exportLedger(0, 'visitStats')).records, []);
    const count = downloads.length;
    for (const invalid of [null, { ...snapshot, dayBuckets: [[1, [['x', -1, 0]]]] },
      { ...snapshot, variants: null }, { ...snapshot, meta: { ...snapshot.meta, savedAt: 2 } }]) {
      db.readVisitLedgerForExport = async () => ({ meta: { savedAt: 1 }, record: invalid });
      ledgerExports[0].click();
      await new Promise(r => setTimeout(r, 10));
    }
    db.getAllTimeTrackingRecords = async () => null;
    ledgerExports[1].click();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(downloads.length, count);
    db.readVisitLedgerForExport = readVisits;
    db.getAllTimeTrackingRecords = readTime;
    const visits = await exportLedger(0, 'visitStats');
    assert.ok(downloads.at(-1).content.length < JSON.stringify(JSON.parse(downloads.at(-1).content), null, 2).length);
    assert.deepEqual(visits.recordMeta, snapshot.meta);
    assertIdentity(visits.records[0], ...ids);
    assertIdentity(visits.records[3], 'syncId_docs');
    assert.deepEqual(visits.records, [
      { bookmarks, canonicalUrl: 'github.com/a', knownTarget: true,
        archive: { visitCount: 2, lastVisitTime: 123, domain: 'github.com', title: 'Repo' },
        recentDays: { 1: [1, 456], 2: [3, 999] }, variants: snapshot.variants[0][1], titleAliases: snapshot.titleAliases[0][1] },
      { canonicalUrl: 'orphan.example', recentDays: { 1: [2, 789] }, missingSinceMs: 1000 },
      { canonicalUrl: 'known.example', knownTarget: true },
      { id: 'syncId_docs', canonicalUrl: 'docs.example/b', knownTarget: true }
    ]);
    assert.deepEqual(snapshot, original);
    const time = await exportLedger(1, 'timeTracking');
    assertIdentity(time.records[0], ...ids);
    assert.deepEqual(time.records, [{ bookmarks, ...(await window.SearchIndexDb.getAllTimeTrackingRecords())[0] }]);
    assert.equal(scans, 1, 'both exports reuse the catalog until it changes');
    delete window.CanvasProtocolBridge;
    const unmapped = await exportLedger(1, 'timeTracking');
    assertIdentity(unmapped.records[0], 'tempId_a');
    assert.equal(unmapped.records[0].identityStatus, 'partial');
    window.chrome.bookmarks.getTree = getTree;
    delete window.CanvasModule.CanvasState;
    storageListeners.forEach(fn => fn({ 'bcs:canvas': {} }, 'local'));
    downloads.length = 0;
    maintenanceSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));

    const foldKey = 'bcs_info_manage_section_open_v1';
    rankingSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: true, maintenance: false });
    modal.close();
    await window.CanvasInfoManage.open();
    rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    assert.equal(rankingSectionInit.open, true, 'ranking is restored when reopening');
    assert.equal(maintenanceSectionInit.open, false, 'sections are remembered independently');

    window.localStorage.setItem(foldKey, JSON.stringify({ ranking: false, maintenance: true }));
    window.dispatchEvent(new window.StorageEvent('storage', { key: foldKey, newValue: window.localStorage.getItem(foldKey) }));
    assert.equal(rankingSectionInit.open, false, 'another window can collapse ranking');
    assert.equal(maintenanceSectionInit.open, true, 'another window can expand maintenance');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: false, maintenance: true }, 'synchronization does not rewrite the saved state');
    maintenanceSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));
    await window.CanvasInfoManage.open({ section: 'maintenance', target: 'unbookmarked' });
    assert.equal(modal.querySelector('[data-section="maintenance"]').open, true, 'reminder still opens maintenance');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: false, maintenance: false }, 'reminder navigation does not change the saved preference');
    await window.CanvasInfoManage.open();
    rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    assert.equal(maintenanceSectionInit.open, false, 'normal reopening restores the preference after reminder navigation');

    // Maintenance cards use structured rows, clear buttons, and inline header help toggles (no dangling ? circles).
    assert.equal(modal.querySelector('.info-manage-help-btn'), null, 'legacy standalone ? button removed');
    const helpButtons = [...maintenanceSectionInit.querySelectorAll('.info-manage-card-help-btn')];
    assert.equal(helpButtons.length, 3, 'each maintenance card has a clean header help button');
    const firstNote = maintenanceSectionInit.querySelector('.info-manage-help-note');
    assert.equal(firstNote.hidden, true);
    helpButtons[0].click();
    assert.equal(firstNote.hidden, false);
    helpButtons[0].click();
    assert.equal(firstNote.hidden, true);
    const visitHelp = maintenanceSectionInit.querySelectorAll('.info-manage-help-note')[1];
    helpButtons[1].click();
    assert.equal(visitHelp.hidden, false);
    assert.match(visitHelp.textContent, /清空全部历史/);
    assert.match(visitHelp.textContent, /超过 500 个.*近期约 90 天/);
    helpButtons[1].click();
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('重新校准')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清空重置')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清除数据')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清理废弃记录')));
    const orphanRow = maintenanceSectionInit.querySelector('[data-reminder-target="unbookmarked"]');
    assert.match(orphanRow.textContent, /废弃记录是已不在永久或临时书签中的网址的时间追踪记录/);
    assert.match(orphanRow.textContent, /清理前重新收藏可接续累计，清理后无法恢复/);
    orphanRow.querySelector('button').click();
    const orphanConfirm = window.document.querySelector('.canvas-info-manage-confirm');
    assert.match(orphanConfirm.textContent, /书签与访问统计不受影响/);
    assert.ok(orphanConfirm.querySelector('button[value="cancel"]'));
    orphanConfirm.close('cancel');

    // Expand ranking section for live session & leaderboard assertions.
    rankingSectionInit.open = true;
    rankingSectionInit.dispatchEvent(new window.Event('toggle'));
    const rankingViewport = modal.querySelector('.info-manage-ranking-viewport');
    assert.equal(rankingViewport.querySelector('.info-manage-ranking-list').nextElementSibling, rankingViewport.querySelector('.info-manage-ranking-actions'));
    const summary = modal.querySelector('[data-role="kpi-strip"]');
    assert.equal(summary.querySelectorAll('.info-manage-kpi').length, 3);
    assert.match(summary.textContent, /废弃记录/);
    assert.doesNotMatch(summary.textContent, /追踪数据|长期累计/);
    assert.match(maintenanceSectionInit.textContent, /废弃记录/);

    const preferencesBefore = JSON.stringify(window.localStorage);
    for (const kind of ['live', 'ranking']) {
      const result = await window.CanvasInfoManage.readTracking(kind);
      assert.equal(result.sectionMeta.scope.kind, kind === 'live' ? 'current-session' : 'ranking');
      assert.ok(result.items.length);
    }
    assert.equal(JSON.stringify(window.localStorage), preferencesBefore);

    // 2. Currently Tracking live table & click-to-switch-tab
    const liveRow = modal.querySelector('.info-manage-live-row');
    assert.ok(liveRow);
    assert.match(liveRow.textContent, /Alpha Repo/);
    assert.match(liveRow.textContent, /×2/);
    assert.equal(liveRow.querySelector('.col-wakes').textContent, '1次');
    assert.equal(liveRow.querySelector('.col-ratio').textContent, '50%');
    const liveHeaders = () => [...window.document.querySelectorAll('.info-manage-live-table th')];
    assert.deepEqual(liveHeaders().map(th => th.textContent), ['状态', '书签', '本轮综合时长', '本轮唤醒次数', '本轮活跃率']);
    assert.ok(liveHeaders().slice(2).every(th => th.scope === 'col' && th.title && th.firstElementChild.textContent === '本轮'));
    const liveIcon = liveRow.querySelector('img.info-manage-favicon');
    assert.ok(liveIcon, 'uncached tracking icons keep an image binding for asynchronous updates');
    const resolvedIcon = 'data:image/png;base64,dGVzdA==';
    vm.runInContext('FaviconCache.memoryCache.set("github.com", "data:image/png;base64,dGVzdA=="); updateFaviconImages("https://github.com/a", "data:image/png;base64,dGVzdA==")', ctx);
    assert.equal(liveIcon.getAttribute('src'), resolvedIcon, 'asynchronously resolved icon reaches tracking UI');
    const trends = [];
    window.CanvasInfoMetrics = { openTrends: options => trends.push(options) };
    const liveTrend = liveRow.querySelector('.info-manage-trend');
    liveTrend.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    liveTrend.click();
    assert.equal(activatedTabs.length, 0);
    assert.equal(trends[0].initialDays, 30);
    assert.match(trends[0].url, /github.com/);
    liveRow.click();
    assert.equal(activatedTabs[0].id, 77);
    assert.equal(sessionReads, 0, 'modern background does not read the compatibility journal');

    legacyOverview = true;
    legacyJournal = { sessions: { 'github.com/a': { state: 'VISIBLE', stateSince: now - 10000, anchor: now - 10000,
      startedAt: now - 10000, admitted: true, provisional: {}, totals: [2000, 1000, 0, now - 10000] } }, pending: {},
      tabs: { 77: { id: 77, windowId: 1, active: true, canonicalUrl: 'github.com/a' } } };
    await tick();
    assert.match(modal.querySelector('.info-manage-live-row').textContent, /Alpha Repo/, 'old background renders journal sessions');
    assert.match(modal.querySelector('.info-manage-live-row').textContent, /可见/);
    legacyJournal = null;
    await tick();
    assert.match(modal.querySelector('[data-role="live-tbody"]').textContent, /后台追踪数据仍在恢复/, 'unavailable legacy journal is reported as a recovery state');
    legacyOverview = false;
    await tick();

    const initialItem = modal.querySelector('.info-ranking-item');
    const beforeSummary = summarizeCalls;
    await tick();
    assert.equal(modal.querySelector('.info-ranking-item'), initialItem, 'unchanged visible ranking retains DOM/focus');
    assert.equal(summarizeCalls - beforeSummary, 0, 'live sessions read their own totals; saved history uses its cached summary');
    let unblock;
    waitForOverview = new Promise(resolve => { unblock = resolve; });
    const firstTick = tick();
    const requests = overviewCalls;
    await tick();
    assert.equal(overviewCalls, requests, 'slow refresh never overlaps with the next tick');
    unblock(); await firstTick; waitForOverview = null;

    // 3. Leaderboard modes (Bookmark -> Folder -> Domain & Visits metric)
    const rankItems = () => [...modal.querySelectorAll('.info-ranking-item .info-ranking-title')].map(el => el.textContent);
    assert.deepEqual(rankItems(), ['Alpha Repo', 'Beta Docs']);
    modal.querySelector('[data-entity="folder"]').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(rankItems(), ['研发目录']);
    modal.querySelector('.info-ranking-item .info-manage-trend').click();
    assert.ok(trends.at(-1).loadFolder().children.length > 0);
    modal.querySelector('[data-entity="domain"]').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(rankItems(), ['github.com', 'docs.example']);
    modal.querySelector('.info-ranking-item .info-manage-trend').click();
    assert.equal(trends.at(-1).title, 'github.com');
    assert.ok(trends.at(-1).loadDomain().some(bm => bm.url.includes('github.com')));
    modal.querySelector('[data-entity="bookmark"]').click();
    await new Promise(r => setTimeout(r, 20));

    // Exercise the real protocol bridge, including its normalization of item metadata.
    const canvasSrc = fs.readFileSync(path.join(historyRoot, 'bookmark_canvas_module.js'), 'utf8');
    const storageSrc = fs.readFileSync(path.join(historyRoot, 'storageBCS/storageBCS_core.js'), 'utf8');
    const extract = name => {
      const start = canvasSrc.search(new RegExp(`function ${name}\\(`));
      const end = canvasSrc.indexOf('\n}', start);
      assert.ok(start >= 0 && end >= 0);
      return canvasSrc.slice(start, end + 2);
    };
    const sourcesStart = canvasSrc.indexOf('const SPECIAL_TEMP_SOURCE_SET =');
    vm.runInContext([
      canvasSrc.slice(sourcesStart, canvasSrc.indexOf('\n', sourcesStart)),
      extract('__cloneCanvasProtocolJson'), extract('__normalizePositiveInt'), storageSrc
    ].join('\n'), ctx);

    // 4. Ranking exports (note JSON, field JSON, CSV, and Canvas Temp Card)
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    const exportBtns = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')];
    assert.deepEqual(exportBtns.map(b => b.textContent.trim()), ['JSON · 备注', 'JSON · 字段', '导出 CSV', '生成临时卡片']);
    assert.ok(modal.querySelector('.info-manage-json-help .fa-question-circle'));
    assert.equal(modal.querySelector('.info-manage-json-help').parentElement.className, 'info-manage-export-heading');
    assert.doesNotMatch(modal.querySelector('.info-manage-export-drawer').textContent, /卡片中显示统计备注/);
    const exportHelpButton = modal.querySelector('.info-manage-json-help');
    const exportHelpBubble = modal.querySelector('.info-manage-export-help-bubble');
    assert.equal(exportHelpBubble.hidden, true);
    exportHelpButton.click();
    assert.equal(exportHelpBubble.hidden, false);
    assert.equal(exportHelpButton.getAttribute('aria-expanded'), 'true');
    assert.match(exportHelpBubble.textContent, /导入不会保留这些额外字段/);
    assert.equal(window.document.querySelector('.canvas-export-help-dialog'), null);
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(exportHelpBubble.hidden, true);
    assert.equal(exportHelpButton.getAttribute('aria-expanded'), 'false');
    assert.equal(modal.open, true);
    assert.equal(window.document.activeElement, exportHelpButton);
    assert.equal(downloads.length, 0);
    assert.equal(modal.querySelector('[data-role="ranking-export-btn"]').className, modal.querySelector('[data-role="live-export-btn"]').className);
    for (const label of ['JSON · 备注', 'JSON · 字段', '导出 CSV']) {
      modal.querySelector('[data-role="ranking-export-btn"]').click();
      if (!modal.querySelector('.info-manage-export-drawer')) modal.querySelector('[data-role="ranking-export-btn"]').click();
      const target = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes(label));
      target.click();
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(downloads.length, 3);
    const exportedJson = JSON.parse(downloads[0].content);
    assert.equal(exportedJson.format, 'bookmark-canvas-section');
    assert.equal(exportedJson.items.length, 2);
    assert.match(exportedJson.items[0].note, /^#1（近30天）.*综合时长/);
    assert.equal(exportedJson.items[0].noteColor, 'gray');
    assert.ok(exportedJson.sectionMeta.timezone);
    assert.equal(exportedJson.sectionMeta.scope.kind, 'ranking');
    assert.equal(exportedJson.items[0].searchMeta.compositeMs, exportedJson.items[0].searchMeta.activeTimeMs);
    assert.equal(exportedJson.items[0].searchMeta.wakeCount, 6);
    assert.equal(exportedJson.exportInfo, undefined);
    assert.match(exportedJson.descriptionMd, /来源：Bookmark Canvas（书签画布） · https:\/\/github\.com\/Browser-bookmark-hub\/Bookmark-Canvas/);
    const metaJson = JSON.parse(downloads[1].content);
    assert.ok(Object.keys(metaJson).indexOf('sectionMeta') < Object.keys(metaJson).indexOf('items'), 'sectionMeta precedes items in ranking JSON');
    assert.equal(metaJson.descriptionMd, '');
    assert.equal(metaJson.items[0].note, undefined);
    assert.ok(metaJson.items[0].searchMeta.activeTimeMs > 0);
    assert.equal(metaJson.items[0].searchMeta.wakeCount, 6);
    assert.ok(metaJson.sectionMeta.capturedAt);
    assert.equal(typeof metaJson.sectionMeta.exportInfo, 'string');
    assert.doesNotMatch(metaJson.sectionMeta.exportInfo, /[\r\n]/);
    assert.ok(metaJson.sectionMeta.ranges);
    for (const line of window.CanvasExportInfo.metricGuide(true, new Set(['visitCount', 'wakeCount', 'activeTime']))) assert.ok(metaJson.sectionMeta.exportInfo.includes(line));
    assert.equal(metaJson.items[0].searchMeta.capturedAt, undefined);
    assert.equal(metaJson.items[0].searchMeta.activeTimeRange, undefined);
    for (const field of Object.keys(metaJson.items[0].searchMeta)) {
      assert.ok(metaJson.sectionMeta.exportInfo.includes(field), `ranking guide explains ${field}`);
    }
    assert.match(metaJson.sectionMeta.exportInfo, /来源：Bookmark Canvas/);
    assert.match(metaJson.sectionMeta.exportInfo, /visitCountRange/);
    const transferSrc = fs.readFileSync(path.join(historyRoot, 'transfer_AI_sync/import-export-transfer-feature.js'), 'utf8');
    const importStart = transferSrc.indexOf('async function importJsonBookmarks(');
    const importEnd = transferSrc.indexOf('\n}', importStart);
    assert.ok(importStart >= 0 && importEnd > importStart);
    vm.runInContext(transferSrc.slice(importStart, importEnd + 2), ctx);
    Object.assign(ctx, {
      CanvasState: { tempSections: [] },
      getTempSectionBaseSize: () => ({ width: 200, height: 200 }),
      __resolveCanvasImportPlacement: () => ({ x: 0, y: 0 }),
      buildTempSectionIdFromMeta: meta => `temp-section-${meta.label}`,
      formatTimestampForTitle: () => '', getTempSectionDefaultColor: () => '#123456',
      __getDefaultTempColorLockedState: () => true,
      __coerceDescriptionSourceToHtml: value => value, __normalizeCanvasRichHtml: value => value,
      renderTempNode: () => {}, applyTempSectionAutoSizeIfNeeded: () => {}
    });
    const importedNote = await ctx.importJsonBookmarks(JSON.stringify(exportedJson), '', { suppressSave: true, suppressToast: true });
    const importedMeta = await ctx.importJsonBookmarks(JSON.stringify(metaJson), '', { suppressSave: true, suppressToast: true });
    assert.match(importedNote.section.items[0].note, /综合时长/);
    assert.equal(importedNote.section.items[0].noteColor, 'gray');
    assert.equal(importedMeta.section.items[0].note, undefined);
    assert.equal(importedMeta.section.items[0].searchMeta, undefined);
    assert.notEqual(importedNote.section.items[0].id, importedMeta.section.items[0].id);
    assert.match(downloads[2].content, /"Alpha Repo"/);
    const csvLines = downloads[2].content.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(csvLines[0], /^"#","名称"/);
    assert.match(csvLines[0], /"导出时间","对象类型","原始ID","关联状态"$/);
    assert.doesNotMatch(downloads[2].content, /阅读说明|来源：Bookmark Canvas/);
    const columnCounts = csvLines.map(line => (line.match(/"(?:[^"]|"")*"(?:,|$)/g) || []).length);
    assert.ok(columnCounts.every(count => count === 13));

    modal.querySelector('[data-range="7"]').click();
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const timeWindow = JSON.parse(downloads.at(-1).content).sectionMeta.ranges;
    assert.ok(timeWindow.activeTimeRange.start < timeWindow.activeTimeRange.end);
    assert.deepEqual(timeWindow.activeTimeRange, timeWindow.wakeCountRange);
    assert.deepEqual(timeWindow.visitCountRange, timeWindow.activeTimeRange);
    assert.equal(JSON.parse(downloads.at(-1).content).items[0].searchMeta.visitCount, 3);
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('导出 CSV')).click();
    await new Promise(r => setTimeout(r, 20));
    const [header, firstRow] = downloads.at(-1).content.split('\r\n');
    assert.match(header, /访问次数（近7天）/);
    assert.match(firstRow, /"3","https:\/\/github.com\/a"/);
    assert.equal(timeWindow.ranges, undefined);
    const originalWindow = window.HistoryStatsService.ensureVisitWindow;
    let resolveSlow;
    window.HistoryStatsService.ensureVisitWindow = () => new Promise(resolve => { resolveSlow = resolve; });
    modal.querySelector('[data-range="30"]').click();
    await new Promise(r => setTimeout(r, 10));
    const trigger = modal.querySelector('[data-role="ranking-export-btn"]');
    assert.equal(trigger.disabled, true);
    window.HistoryStatsService.ensureVisitWindow = originalWindow;
    modal.querySelector('[data-range="7"]').click();
    await new Promise(r => setTimeout(r, 20));
    resolveSlow({ urlMap: new Map([['github.com/a', { visitCount: 987 }]]) });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(trigger.disabled, false);
    let resolveLiveRefresh;
    window.HistoryStatsService.ensureVisitWindow = () => new Promise(resolve => { resolveLiveRefresh = resolve; });
    const liveTick = tick();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(trigger.disabled, false, 'background live refresh keeps export triggers enabled');
    assert.equal(modal.querySelector('[data-role="live-export-btn"]').disabled, false);
    resolveLiveRefresh({ urlMap: new Map([['github.com/a', { visitCount: 3 }]]) });
    await liveTick;
    window.HistoryStatsService.ensureVisitWindow = originalWindow;
    trigger.click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const latest = JSON.parse(downloads.at(-1).content);
    assert.deepEqual(latest.sectionMeta.ranges, timeWindow);
    assert.equal(latest.items[0].searchMeta.visitCount, 3);
    const metricSelect = modal.querySelector('select[aria-label="排行指标"]');
    metricSelect.value = 'visits';
    metricSelect.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(JSON.parse(downloads.at(-1).content).sectionMeta.ranges.visitCountRange.start > 0);
    metricSelect.value = 'composite';
    metricSelect.dispatchEvent(new window.Event('change'));
    modal.querySelector('[data-range="all"]').click();
    await new Promise(r => setTimeout(r, 20));

    for (const entity of ['folder', 'domain']) {
      modal.querySelector(`[data-entity="${entity}"]`).click();
      await new Promise(r => setTimeout(r, 20));
      modal.querySelector('[data-role="ranking-export-btn"]').click();
      [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
      await new Promise(r => setTimeout(r, 20));
      const group = JSON.parse(downloads.at(-1).content).items[0];
      assert.equal(group.type, 'folder');
      assert.equal(group.note, undefined);
      assert.ok(group.searchMeta.bookmarkCount > 0);
      assert.ok(group.searchMeta.activeTimeMs > 0);
      assert.match(JSON.parse(downloads.at(-1).content).sectionMeta.exportInfo, /bookmarkCount/);
    }
    modal.querySelector('[data-role="live-export-btn"]').click();
    modal.querySelector('.info-manage-json-help').click();
    assert.match(modal.querySelector('.info-manage-export-help-bubble').textContent, /导入不会保留这些额外字段/);
    assert.equal(modal.querySelector('.info-manage-export-help-bubble').hidden, false);
    assert.equal(window.document.querySelector('.canvas-export-help-dialog'), null);
    modal.querySelector('.info-manage-json-help').click();
    assert.equal(modal.querySelector('.info-manage-export-help-bubble').hidden, true);
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const live = JSON.parse(downloads.at(-1).content).items[0];
    assert.equal(live.note, undefined);
    assert.equal(live.searchMeta.state, 'ACTIVE');
    assert.ok(Number.isFinite(live.searchMeta.activeRatio));
    assert.equal(live.searchMeta.visitCount, undefined);
    const liveExport = JSON.parse(downloads.at(-1).content);
    assert.ok(Object.keys(liveExport).indexOf('sectionMeta') < Object.keys(liveExport).indexOf('items'), 'sectionMeta precedes items in live JSON');
    assert.deepEqual(liveExport.sectionMeta.ranges, { wakeCountRange: {kind:'current-session'}, activeTimeRange: {kind:'current-session'} });
    const liveGuide = liveExport.sectionMeta.exportInfo;
    for (const field of Object.keys(live.searchMeta)) assert.ok(liveGuide.includes(field), `live guide explains ${field}`);
    modal.querySelector('[data-role="live-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 备注')).click();
    await new Promise(r => setTimeout(r, 20));
    const liveNote = JSON.parse(downloads.at(-1).content).items[0];
    assert.equal(liveNote.searchMeta.visitCount, undefined);
    assert.equal(liveNote.noteColor, 'gray');
    assert.equal(liveNote.searchMeta.compositeMs, liveNote.searchMeta.activeTimeMs);
    modal.querySelector('[data-role="live-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('导出 CSV')).click();
    await new Promise(r => setTimeout(r, 20));
    assert.doesNotMatch(downloads.at(-1).content, /阅读说明|来源：Bookmark Canvas/);
    assert.match(downloads.at(-1).content, /导出时间/);
    modal.querySelector('[data-entity="bookmark"]').click();
    await new Promise(r => setTimeout(r, 20));

    // Generate Temp Card directly on Canvas
    window.localStorage.setItem('bcs_info_manage_export_metric_note', '0');
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    const toTempBtn = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('生成临时卡片'));
    toTempBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(createdTempCard && createdTempCard.items.length === 2, 'creates temporary card on canvas');
    assert.equal(createdTempCard.items[0].id, undefined, 'canvas temp card does not inherit external bookmark IDs');
    assert.equal(createdTempCard.items[0].bookmarks, undefined);
    assert.equal(createdTempCard.items[0].noteColor, 'gray');

    // Ranking & live JSON exports resolve stable bookmark/folder IDs (including English Temporary/ bcs:canvas fallback)
    window.chrome.bookmarks.getTree = async () => [{
      id: '0',
      children: [{
        id: '10',
        title: '研发目录',
        children: [
          { id: '11', title: 'Alpha Repo', url: 'https://github.com/a' },
          { id: '12', title: 'Beta Docs', url: 'https://docs.example/b' },
          { id: '13', title: 'Alpha Copy', url: 'https://github.com/a#readme' }
        ]
      }]
    }];
    window.CanvasProtocolBridge = { readPermanentMainContentFromBcs: async () => ({
      identityMap: [
        { id: '10', syncId: 'syncId_folder_10' },
        { id: '11', syncId: 'syncId_a' },
        { id: '12', syncId: 'syncId_docs' },
        { id: '13', syncId: 'syncId_b' }
      ]
    }) };
    storage['bcs:canvas'] = JSON.stringify({
      nodes: [{ id: 'temp-sec-en', type: 'file', file: 'Temporary/Special temporary/en-card.json' }]
    });
    storage['bcs:section:temp-sec-en'] = JSON.stringify({
      title: 'English Temp Card',
      items: [{ type: 'bookmark', id: 'tempId_en_a', title: 'Alpha Temp', url: 'https://github.com/a/' }]
    });
    storageListeners.forEach(fn => fn({ 'bcs:canvas': {} }, 'local'));
    await window.CanvasInfoManage.open();
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const rankedWithIds = JSON.parse(downloads.at(-1).content);
    assert.ok(Object.keys(rankedWithIds).indexOf('sectionMeta') < Object.keys(rankedWithIds).indexOf('items'));
    assert.match(rankedWithIds.sectionMeta.exportInfo, /bookmarks\[\]\.id/);
    assertIdentity(rankedWithIds.items[0], 'syncId_a', 'syncId_b', 'tempId_en_a');
    assertIdentity(rankedWithIds.items[1], 'syncId_docs');

    modal.querySelector('[data-entity="folder"]').click();
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const folderRankedWithIds = JSON.parse(downloads.at(-1).content);
    const permFolderItem = folderRankedWithIds.items.find(it => it.title === '研发目录');
    const tempFolderItem = folderRankedWithIds.items.find(it => it.title === 'English Temp Card');
    assert.equal(permFolderItem.id, 'syncId_folder_10');
    assert.equal(permFolderItem.objectType, undefined);
    assert.deepEqual(permFolderItem.children.map(child => child.id), ['syncId_a', 'syncId_docs', 'syncId_b']);
    assert.equal(tempFolderItem.sourceSectionId, 'temp-sec-en');
    assert.equal(tempFolderItem.id, 'temp-sec-en');
    assert.equal(tempFolderItem.objectType, 'section');

    modal.querySelector('[data-entity="domain"]').click();
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const domainRankedWithIds = JSON.parse(downloads.at(-1).content);
    const ghDomain = domainRankedWithIds.items.find(it => it.title === 'github.com');
    const docsDomain = domainRankedWithIds.items.find(it => it.title === 'docs.example');
    assert.equal(ghDomain.id, undefined);
    assertIdentity(ghDomain.children[0], 'syncId_a', 'syncId_b', 'tempId_en_a');
    assertIdentity(docsDomain.children[0], 'syncId_docs');

    modal.querySelector('[data-role="live-export-btn"]').click();
    [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('JSON · 字段')).click();
    await new Promise(r => setTimeout(r, 20));
    const liveWithIds = JSON.parse(downloads.at(-1).content);
    assertIdentity(liveWithIds.items[0], 'syncId_a', 'syncId_b', 'tempId_en_a');

    // Restore original fixtures for remaining assertions
    delete storage['bcs:canvas'];
    delete storage['bcs:section:temp-sec-en'];
    delete window.CanvasProtocolBridge;
    window.chrome.bookmarks.getTree = getTree;
    storageListeners.forEach(fn => fn({ 'bcs:canvas': {} }, 'local'));
    modal.querySelector('[data-entity="bookmark"]').click();
    await new Promise(r => setTimeout(r, 20));

    // Settings live inside tracking, and the state help uses a separate dialog.
    await window.CanvasInfoManage.open();
    assert.equal(modal.querySelector('[role="tablist"]'), null);
    assert.equal(modal.querySelectorAll('details.info-manage-section').length, 2);
    const rankingSection = modal.querySelector('[data-section="ranking"]');
    const settingsSection = rankingSection.querySelector('[data-role="tracking-settings"]');
    assert.ok(settingsSection.querySelector('[data-role="header-tracking-toggle"]'));
    assert.doesNotMatch(settingsSection.textContent, /屏蔽|纳入画布/);
    assert.match(modal.textContent, /访问记录 · 校准与重置/);
    assert.match(modal.textContent, /时间追踪 · 清理/);
    rankingSection.open = true;
    rankingSection.dispatchEvent(new window.Event('toggle'));
    modal.querySelector('[aria-label="时间捕捉状态说明"]').click();
    const help = window.document.querySelector('.info-manage-state-dialog');
    assert.ok(help.open);
    assert.equal(help.querySelectorAll('tbody tr').length, 5);
    assert.match(help.textContent, /综合时间/);
    assert.match(help.textContent, /正在阅读、滚动页面、打字/);
    assert.doesNotMatch(modal.textContent, /纯活跃时长/);
    assert.equal(help.querySelectorAll('thead th').length, 5);
    help.querySelector('[aria-label="关闭"]').click();
    assert.equal(window.document.querySelector('.info-manage-state-dialog'), null);
    rankingSection.open = false;
    rankingSection.dispatchEvent(new window.Event('toggle'));
    const beforeHidden = overviewCalls;
    await tick();
    assert.equal(overviewCalls, beforeHidden, 'closed rankings do not poll');
    await window.CanvasInfoManage.open();
    assert.equal(modal.querySelector('[data-section="ranking"]').open, false, 'disclosure state survives rerender');

    storage.bcs_time_tracking_settings.enabled = false;
    for (const listener of storageListeners) listener({ bcs_time_tracking_settings: { newValue: structuredClone(storage.bcs_time_tracking_settings) } }, 'local');
    await new Promise(r => setTimeout(r, 20));
    const trackingSwitch = modal.querySelector('[data-role="header-tracking-toggle"]');
    assert.equal(trackingSwitch.checked, false, 'another sidebar pause updates this switch');
    assert.equal(trackingSwitch.getAttribute('aria-label'), '时间追踪');
    assert.equal(trackingSwitch.closest('.info-manage-switch-row').querySelector('h2').textContent, '时间追踪');
    assert.equal(modal.querySelector('[data-role="toggle-label"]'), null);
    assert.equal(modal.querySelectorAll('[data-role="header-tracking-toggle"]').length, 1);

    // Toggling the switch on is quiet and does not show a sticky "已完成" footer bar.
    trackingSwitch.checked = true;
    trackingSwitch.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(storage.bcs_time_tracking_settings.enabled, true);
    assert.equal(modal.querySelector('[data-role="info-manage-status"]').hidden, true);

    assert.equal(await window.CanvasInfoManage.open({ section: 'maintenance', target: 'unbookmarked' }), true);
    assert.equal(modal.querySelector('[data-section="maintenance"]').open, true, 'reminder opens maintenance section');
    assert.equal(window.document.activeElement, modal.querySelector('[data-reminder-target="unbookmarked"]'), 'reminder focuses the cleanup row');
    await new Promise(r => setTimeout(r, 20));
    const reminder = modal.querySelector('.info-reminder-settings');
    assert.match(reminder.textContent, /上次确认 \/ 首次开始/);
    assert.equal(reminder.querySelectorAll('.info-manage-kv-row').length, 2);
    for (const value of reminder.querySelectorAll('.info-manage-kv-value')) {
      assert.doesNotMatch(value.textContent, /\d:\d\d/, 'reminder dates do not include a time');
    }
    assert.equal(reminder.querySelector('input[type=checkbox]').checked, true, 'recurring reminders are enabled by default');
    assert.match(reminder.textContent, /下次提醒/);
    assert.equal(reminder.querySelector('input[type=number]').value, '6');
    const months = reminder.querySelector('input[type=number]');
    months.value = '12'; months.dispatchEvent(new window.Event('input'));
    months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 12);
    assert.doesNotMatch(reminder.textContent, /已自动保存|确认提醒后更新起点/);
    assert.doesNotMatch(reminder.textContent, /保存设置/);
    const toggle = reminder.querySelector('input[type=checkbox]');
    assert.equal(toggle.getAttribute('role'), 'switch');
    assert.equal(toggle.getAttribute('aria-labelledby'), 'info-reminder-label');
    assert.equal(toggle.labels[0].textContent, '启用定期提醒（1–120 个月）');
    assert.equal(months.getAttribute('aria-describedby'), 'info-reminder-range');
    assert.ok(months.compareDocumentPosition(toggle) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'interval precedes the reminder switch');
    toggle.checked = false; toggle.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.enabled, false);
    assert.equal(months.disabled, true);
    assert.equal(months.closest('.info-reminder-interval').classList.contains('is-disabled'), true);
    assert.match(reminder.textContent, /已关闭/);
    for (const value of [true, false, true]) {
      toggle.checked = value; toggle.dispatchEvent(new window.Event('change'));
    }
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.enabled, true, 'rapid changes retain the latest switch value');
    assert.equal(toggle.checked, true);
    assert.equal(months.disabled, false);
    assert.equal(months.closest('.info-reminder-interval').classList.contains('is-disabled'), false);
    months.value = '121'; months.dispatchEvent(new window.Event('input')); months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 12, 'invalid values are not saved');
    assert.equal(months.getAttribute('aria-invalid'), 'true');
    months.value = '3'; months.dispatchEvent(new window.Event('input')); months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 3);
    assert.equal(months.hasAttribute('aria-invalid'), false);


    // Manual upgrade: new page with an old background that rejects the new action.
    backgroundUnsupported = true;
    delete storage.bcs_maintenance_reminder_v1;
    await window.CanvasInfoManage.open({ section: 'maintenance' });
    await new Promise(r => setTimeout(r, 20));
    const fallback = modal.querySelector('.info-reminder-settings');
    const fallbackToggle = fallback.querySelector('input[type=checkbox]');
    assert.equal(fallbackToggle.disabled, false, 'unsupported old worker does not leave the switch disabled');
    assert.equal(fallbackToggle.checked, true);
    assert.ok(storage.bcs_maintenance_reminder_v1.initializedAt, 'manual upgrade initializes a real start date');
    fallbackToggle.checked = false;
    fallbackToggle.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(storage.bcs_maintenance_reminder_v1.enabled, false, 'switch saves despite old background');
    assert.match(fallback.textContent, /已关闭/);

    // Preferences survive a fresh module/page; search text and expansion state are temporary.
    const prefKey = 'bcs_info_manage_ranking_preferences_v1';
    const cleanupKey = 'bcs_info_manage_cleanup_range_v1';
    const savedMetric = modal.querySelector('select[aria-label="排行指标"]');
    savedMetric.value = 'visits';
    savedMetric.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-range="30"]').click();
    await new Promise(r => setTimeout(r, 20));
    modal.querySelector('[data-entity="domain"]').click();
    await new Promise(r => setTimeout(r, 20));
    const savedLimit = modal.querySelector('select[aria-label="展示条数"]');
    savedLimit.value = 'all';
    savedLimit.dispatchEvent(new window.Event('change'));
    const savedCleanup = modal.querySelector('select[aria-label="清理范围"]');
    savedCleanup.value = 'all';
    savedCleanup.dispatchEvent(new window.Event('change'));
    const query = modal.querySelector('.info-manage-search-input');
    query.value = 'temporary search';
    query.dispatchEvent(new window.Event('input'));
    await new Promise(r => setTimeout(r, 150));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(prefKey)), { metric: 'visits', entity: 'domain', range: '30', limit: 'all' });
    assert.equal(window.localStorage.getItem(cleanupKey), 'all');
    modal.close();
    modal.remove();
    vm.runInContext(patchedManage, ctx);
    await window.CanvasInfoManage.open();
    const restored = window.document.getElementById('canvasInfoManageModal');
    assert.equal(restored.querySelector('select[aria-label="排行指标"]').value, 'visits');
    assert.equal(restored.querySelector('[data-range="30"]').getAttribute('aria-pressed'), 'true');
    assert.equal(restored.querySelector('[data-entity="domain"]').getAttribute('aria-pressed'), 'true');
    assert.equal(restored.querySelector('select[aria-label="展示条数"]').value, 'all');
    assert.equal(restored.querySelector('select[aria-label="清理范围"]').value, 'all');
    assert.equal(restored.querySelector('.info-manage-search-input').value, '');
    const clearControl = restored.querySelector('select[aria-label="清理范围"]');
    clearControl.closest('.info-manage-row-control').querySelector('button').click();
    const allConfirm = window.document.querySelector('.canvas-info-manage-confirm');
    assert.match(allConfirm.textContent, /全部时间追踪记录/);
    allConfirm.close('cancel');

    // A change from another window is read on reopening, not applied during a pending cleanup.
    window.localStorage.setItem(cleanupKey, '7');
    window.localStorage.setItem(prefKey, JSON.stringify({ metric: 'wakes', entity: 'folder', range: '7', limit: '100' }));
    window.dispatchEvent(new window.StorageEvent('storage', { key: cleanupKey, newValue: '7' }));
    assert.equal(clearControl.value, 'all');
    restored.close();
    await window.CanvasInfoManage.open();
    assert.equal(restored.querySelector('select[aria-label="清理范围"]').value, '7');
    assert.equal(restored.querySelector('select[aria-label="排行指标"]').value, 'wakes');
    assert.equal(restored.querySelector('[data-entity="folder"]').getAttribute('aria-pressed'), 'true');
    assert.equal(restored.querySelector('[data-range="7"]').getAttribute('aria-pressed'), 'true');
    assert.equal(restored.querySelector('select[aria-label="展示条数"]').value, '100');
    restored.close();
    restored.remove();

    // Corrupt or unknown saved values cannot turn into an unintended cleanup scope.
    window.localStorage.setItem(cleanupKey, 'invalid');
    window.localStorage.setItem(prefKey, JSON.stringify({ metric: 'invalid', entity: 'folder', range: 'invalid', limit: 'invalid' }));
    vm.runInContext(patchedManage, ctx);
    await window.CanvasInfoManage.open();
    const sanitized = window.document.getElementById('canvasInfoManageModal');
    assert.equal(sanitized.querySelector('select[aria-label="清理范围"]').value, '1');
    assert.equal(sanitized.querySelector('select[aria-label="排行指标"]').value, 'composite');
    assert.equal(sanitized.querySelector('[data-entity="folder"]').getAttribute('aria-pressed'), 'true');
    assert.equal(sanitized.querySelector('[data-range="30"]').getAttribute('aria-pressed'), 'true');
    assert.equal(sanitized.querySelector('select[aria-label="展示条数"]').value, '15');
    sanitized.close();
    window.currentLang = 'en';
    await window.CanvasInfoManage.open();
    assert.deepEqual(liveHeaders().map(th => th.textContent), ['State', 'Bookmark', 'Session time', 'Session wakes', 'Session active %']);
    assert.ok(liveHeaders().slice(2).every(th => th.scope === 'col' && th.title && th.firstElementChild.textContent === 'Session '));
    sanitized.close();
    assert.equal(openSourceOpened, 0);
  } finally {
    dom.window.close();
  }
});

test('leaderboard loads batches within the selected top limit and preserves scroll and focus', () => {
  const dom = new JSDOM('<!doctype html><div id="viewport" tabindex="0"><div id="list"></div><div id="actions"></div></div>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const { window } = dom;
  try {
    const start = manageSrc.indexOf('    function populateRankingList(');
    const end = manageSrc.indexOf('    function renderSettingsSection(', start);
    assert.ok(start >= 0 && end > start);
    const harness = `
      const RANKING_BATCH_SIZE = 15;
      const rankingState = { limit: '50', metric: 'composite', entity: 'bookmark', range: 'all', query: '' };
      let cachedRankingRows = [];
      const t = (zh, en) => zh;
      const isZh = () => true;
      function node(tag, text, parent, cls) { const el = document.createElement(tag); if (text) el.textContent = text; if (cls) el.className = cls; if (parent) parent.append(el); return el; }
      function button(text, parent, action, cls) { const el = node('button', text, parent, cls); el.type = 'button'; el.addEventListener('click', action); return el; }
      function createFaviconElement() { return document.createElement('span'); }
      function openBookmarkTarget() {}
      function formatDuration(ms) { return String(ms); }
      function buildRowMetricSummary(row) { return row.title; }
      ${manageSrc.slice(manageSrc.indexOf('    function addUsageTrendButton('), manageSrc.indexOf('    function populateLiveTableBody('))}
      ${manageSrc.slice(start, end)}
      window.rankingTest = { state: rankingState, setRows(rows) { cachedRankingRows = rows; }, render: populateRankingList };
    `;
    vm.runInContext(harness, dom.getInternalVMContext());
    const { state, setRows, render } = window.rankingTest;
    const list = window.document.getElementById('list');
    const viewport = window.document.getElementById('viewport');
    const actions = window.document.getElementById('actions');
    assert.equal(actions.parentElement, viewport, 'loading controls scroll with the ranking list');
    list._rankingViewport = viewport;
    list._rankingActions = actions;
    const rows = Array.from({ length: 120 }, (_, index) => ({ kind: 'bookmark', title: `Bookmark ${index + 1}`, url: `https://example.com/${index + 1}`, compositeMs: 1000 - index, wakeCount: 1, visitCount: 1 }));
    const count = () => list.querySelectorAll('.info-ranking-item').length;
    const action = name => actions.querySelector(`[data-ranking-action="${name}"]`);
    setRows(rows);
    render(list, rows, '');
    assert.equal(count(), 15);
    assert.match(actions.textContent, /剩 35/);
    assert.equal(action('less'), null);
    viewport.scrollTop = 55;
    action('more').focus();
    action('more').click();
    assert.equal(count(), 30);
    assert.equal(viewport.scrollTop, 55);
    assert.equal(window.document.activeElement, viewport);
    assert.match(actions.textContent, /剩 20/);
    assert.equal(state.limit, '50');
    action('more').focus();
    action('more').click();
    assert.equal(count(), 45);
    assert.match(actions.textContent, /剩 5/);
    assert.equal(action('more'), null, 'one batch remaining does not duplicate the expand-all action');
    assert.ok(action('all'));
    assert.equal(window.document.activeElement, viewport);
    action('all').focus();
    action('all').click();
    assert.equal(count(), 50);
    assert.equal(state.limit, '50');
    assert.equal(action('more'), null);
    assert.equal(window.document.activeElement, viewport);
    viewport.scrollTop = 150;
    action('less').focus();
    action('less').click();
    assert.equal(count(), 15);
    assert.equal(viewport.scrollTop, 0);
    assert.equal(window.document.activeElement, viewport);
    state.limit = '100';
    render(list, rows, '');
    assert.equal(count(), 15);
    assert.match(actions.textContent, /剩 85/);
    state.limit = 'all';
    render(list, rows, '');
    assert.equal(count(), 15);
    assert.match(actions.textContent, /剩 105/);
    action('more').click();
    viewport.scrollTop = 80;
    const selected = list.querySelectorAll('.info-ranking-item')[8];
    selected.focus();
    rows[0].compositeMs += 10;
    render(list, rows, '');
    assert.equal(count(), 30, 'refresh keeps the expanded count');
    assert.equal(viewport.scrollTop, 80, 'refresh preserves scroll position');
    assert.match(window.document.activeElement.textContent, /Bookmark 9/, 'refresh preserves the focused row');
    state.limit = '50';
    const thirtyRows = rows.slice(0, 30);
    setRows(thirtyRows);
    render(list, thirtyRows, '');
    assert.equal(count(), 15);
    assert.match(actions.textContent, /剩 15/);
    assert.equal(action('more'), null, 'exactly one batch remaining uses a single expand action');
    assert.ok(action('all'));
    action('all').click();
    assert.equal(count(), 30);
    assert.ok(action('less'));
    state.query = 'different';
    const subset = rows.slice(0, 3);
    setRows(subset);
    render(list, subset, '');
    assert.equal(count(), 3);
    assert.equal(actions.children.length, 0);
    assert.equal(viewport.scrollTop, 0, 'changing filters resets the view');
    render(list, [], 'no statistics');
    assert.match(list.textContent, /no statistics/);
    assert.equal(actions.children.length, 0);
  } finally { dom.window.close(); }
});

test('time tracking ledger export computes recentDays bounds without overflowing the call stack on large ledgers', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const { window } = dom;
  try {
    const ctx = dom.getInternalVMContext();
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
    window.currentLang = 'zh_CN';
    const downloads = [];
    const toasts = [];
    window.showCanvasToastSafe = (msg, type) => toasts.push({ msg, type });
    window.downloadSearchExportTextFile = async (content, filename) => { downloads.push({ filename, content }); return true; };

    const largeRecords = Array.from({ length: 1500 }, (_, i) => {
      const recentDays = {};
      for (let d = 0; d < 95; d++) recentDays[String(20000 + d)] = [60000, 30000, 1, 1730000000000];
      return { canonicalUrl: `example.com/p/${i}`, archive: [0, 0, 0, 0], recentDays };
    });

    window.chrome = {
      bookmarks: { getTree: async () => [{ id: '0', children: [] }] },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } }
    };
    window.BookmarkCanonicalUrl = { parseCanonicalUrl: (u) => ({ canonicalUrl: String(u).replace(/^https?:\/\//, ''), domain: 'example.com' }) };
    window.TimeTrackingClient = {
      revision: 1,
      command: async () => ({ now: Date.now(), records: [], activeSessions: [], settings: { enabled: true }, pending: {} })
    };
    window.SearchIndexDb = {
      getBookmarkVisitStats: async () => ({ archiveItems: [], dayBuckets: [], variants: [], titleAliases: [], missingTargets: [], knownTargets: [] }),
      getBookmarkVisitMeta: async () => ({ savedAt: Date.now() }),
      getAllTimeTrackingRecords: async () => largeRecords
    };
    window.CanvasProtocolBridge = { readPermanentMainContentFromBcs: async () => ({ tree: { id: '0', children: [] }, identityMap: [] }) };

    vm.runInContext(fs.readFileSync(path.join(historyRoot, 'canvas_export_info.js'), 'utf8'), ctx);
    vm.runInContext(manageSrc.replace(/import\('\.\/tracking\/time_tracking_core\.js'\)/g, 'Promise.resolve(window.__trackingCoreMock)'), ctx);
    window.__trackingCoreMock = { DAY_MS: 86400000, summarizeRecord: () => ({ compositeMs: 0, pureActiveMs: 0, wakeCount: 0, lastActiveTime: 0 }), localDay: () => 20094, RETAIN_DAYS: 95 };

    await window.CanvasInfoManage.open();
    const modal = window.document.getElementById('canvasInfoManageModal');
    const timeBtn = [...modal.querySelectorAll('button')].find(b => b.textContent.includes('导出时间追踪账本'));
    assert.ok(timeBtn);
    timeBtn.click();
    await new Promise(r => setTimeout(r, 80));
    modal.close();

    assert.equal(downloads.length, 1);
    assert.equal(toasts.at(-1)?.type, 'success');
    const parsed = JSON.parse(downloads[0].content);
    assert.deepEqual(parsed.sectionMeta.ranges.recentDays, { start: 20000, end: 20095, unit: 'local-day-number' });
    assert.equal(parsed.stores.timeTracking.records.length, 1500);
  } finally {
    dom.window.close();
  }
});

test('batchExportJSON translates permanent syncIds, preserves tempIds, strips internal markers, and deduplicates parent/child', async () => {
  const ctxMenuSrc = fs.readFileSync(path.join(historyRoot, 'bookmark_tree_context_menu.js'), 'utf8');
  const start = ctxMenuSrc.indexOf('async function batchExportJSON()');
  const end = ctxMenuSrc.indexOf('\n// 合并为新文件夹', start);
  assert.ok(start >= 0 && end > start);
  const serializeStart = ctxMenuSrc.indexOf('function serializeBookmarkNode(node)');
  const serializeEnd = ctxMenuSrc.indexOf('\nfunction markClipboardPayloadSource(', serializeStart);
  assert.ok(serializeStart >= 0 && serializeEnd > serializeStart);

  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const { window } = dom;
  try {
    const ctx = dom.getInternalVMContext();
    let capturedJson = null;
    const alerts = [];
    const permTree = {
      id: '0',
      children: [{
        id: '1',
        title: 'Bookmarks bar',
        children: [{
          id: '10',
          title: 'Perm Folder',
          children: [{ id: '11', title: 'Perm Child', url: 'https://example.com/p1' }]
        }]
      }]
    };
    let identityPayload = {
      tree: permTree,
      identityMap: [
        { id: '10', syncId: 'syncId_20261220_hash_pf01' },
        { id: '11', syncId: 'syncId_20261220_hash_pc01' }
      ]
    };
    const tempItemsByKey = new Map([
      ['sec-1::tempId_folder_1', { id: 'tempId_folder_1', type: 'folder', title: 'Temp Folder', url: '', children: [
        { id: 'tempId_child_1', type: 'bookmark', title: 'Temp Child', url: 'https://example.com/t1', note: 'hi', noteColor: 'blue', tags: [{ color: 'green', text: 'dev' }], children: [] }
      ] }],
      ['sec-1::tempId_child_1', { id: 'tempId_child_1', type: 'bookmark', title: 'Temp Child', url: 'https://example.com/t1', note: 'hi', noteColor: 'blue', tags: [{ color: 'green', text: 'dev' }], children: [] }]
    ]);

    Object.assign(ctx, {
      currentLang: 'zh_CN',
      chrome: { bookmarks: {}, downloads: { download: (_opts, cb) => cb && cb(1) }, runtime: {} },
      Blob: function MockBlob(parts) { capturedJson = parts.join(''); },
      URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
      alert: (msg) => alerts.push(msg),
      formatTimestampForTitle: () => '2026-12-20',
      getTreeExportDownloadFolder: () => 'exports',
      __ctxEnsurePermanentMetadataLoaded: async () => {},
      __ctxNormalizeNote: (n) => String(n || '').trim(),
      __ctxNormalizeNoteColor: (c) => c || 'orange',
      // Select BOTH folder AND its child for both permanent and temporary trees
      getSelectedPermanentNodeIds: () => ['10', '11'],
      getSelectedTempNodes: () => [
        { sectionId: 'sec-1', id: 'tempId_folder_1' },
        { sectionId: 'sec-1', id: 'tempId_child_1' }
      ],
      getTempManager: () => ({ findItem: (secId, id) => { const item = tempItemsByKey.get(`${secId}::${id}`); return item ? { item } : null; } })
    });
    window.CanvasProtocolBridge = {
      readPermanentMainContentFromBcs: async (opts) => {
        assert.equal(opts.requireStoredIdentityMap, true);
        assert.equal(opts.skipIdentityMapHeal, true);
        return identityPayload;
      }
    };

    vm.runInContext(ctxMenuSrc.slice(serializeStart, serializeEnd), ctx);
    vm.runInContext(ctxMenuSrc.slice(start, end), ctx);

    await ctx.batchExportJSON();
    assert.ok(capturedJson, 'batchExportJSON wrote JSON');
    const parsed = JSON.parse(capturedJson);
    assert.equal(parsed.items.length, 2, 'deduplicates selected children already inside selected folders');
    assert.equal(parsed.items[0].id, 'syncId_20261220_hash_pf01');
    assert.equal(parsed.items[0].__canvasPayloadSource, undefined);
    assert.equal(parsed.items[0].children[0].id, 'syncId_20261220_hash_pc01');
    assert.equal(parsed.items[0].children[0].__canvasPayloadSource, undefined);
    assert.equal(parsed.items[1].id, 'tempId_folder_1');
    assert.equal(parsed.items[1].children[0].id, 'tempId_child_1');
    assert.equal(parsed.items[1].children[0].url, 'https://example.com/t1');

    // When identityMap is unavailable, permanent batch export must fail instead of leaking Chrome IDs
    capturedJson = null;
    identityPayload = null;
    alerts.length = 0;
    await ctx.batchExportJSON();
    assert.equal(capturedJson, null);
    assert.match(alerts[0], /同步 ID 暂不可用/);
  } finally {
    dom.window.close();
  }
});
