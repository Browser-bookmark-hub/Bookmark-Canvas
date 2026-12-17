const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const ROOT_DIR = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const windowMarkerHtml = fs.readFileSync(path.join(ROOT_DIR, 'window_marker.html'), 'utf8');
const faviconCacheJs = fs.readFileSync(path.join(ROOT_DIR, 'favicon_cache.js'), 'utf8');
const windowMarkerJs = fs.readFileSync(path.join(ROOT_DIR, 'window_marker.js'), 'utf8');
const contextMenuJs = fs.readFileSync(path.join(ROOT_DIR, 'bookmark_tree_context_menu.js'), 'utf8');
const historyHtml = fs.readFileSync(path.join(ROOT_DIR, 'history.html'), 'utf8');
const historyJs = fs.readFileSync(path.join(ROOT_DIR, 'history.js'), 'utf8');

function extractBlock(source, signaturePrefix) {
  const start = source.indexOf(signaturePrefix);
  assert.ok(start >= 0, `Missing block: ${signaturePrefix}`);
  let scanFrom = start;
  if (signaturePrefix.includes('function ')) {
    const paramClose = source.indexOf(') {', start);
    const paramCloseNewline = source.indexOf(')\n{', start);
    if (paramClose >= 0 && (paramCloseNewline < 0 || paramClose < paramCloseNewline)) {
      scanFrom = paramClose + 2;
    } else if (paramCloseNewline >= 0) {
      scanFrom = paramCloseNewline + 2;
    }
  }
  let braceDepth = 0;
  let seenOpen = false;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = scanFrom; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (!escaped && ch === '\\') { escaped = true; continue; }
      if (!escaped && ch === "'") inSingle = false;
      escaped = false;
      continue;
    }
    if (inDouble) {
      if (!escaped && ch === '\\') { escaped = true; continue; }
      if (!escaped && ch === '"') inDouble = false;
      escaped = false;
      continue;
    }
    if (inTemplate) {
      if (!escaped && ch === '\\') { escaped = true; continue; }
      if (!escaped && ch === '`') inTemplate = false;
      escaped = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') {
      braceDepth++;
      seenOpen = true;
    } else if (ch === '}') {
      braceDepth--;
      if (seenOpen && braceDepth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unclosed block: ${signaturePrefix}`);
}

function flushMicrotasks(delayMs = 15) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function createMemoryStorage(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries).map(([k, v]) => [String(k), String(v)]));
  return {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => { store.clear(); }
  };
}

function createMockIndexedDB({ favicons = {}, failures = {} } = {}) {
  const stores = new Map([
    ['favicons', new Map(Object.entries(favicons).map(([domain, val]) => [
      domain,
      typeof val === 'string'
        ? { domain, dataUrl: val, timestamp: Date.now(), lastAccessed: Date.now() }
        : { domain, timestamp: Date.now(), lastAccessed: Date.now(), ...val }
    ]))],
    ['failures', new Map(Object.entries(failures).map(([domain, ts]) => [
      domain,
      typeof ts === 'number'
        ? { domain, timestamp: ts }
        : { domain, timestamp: Date.now(), ...ts }
    ]))]
  ]);

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name)
    },
    createObjectStore: (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return { createIndex: () => {} };
    },
    transaction: (storeNames) => {
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (name) => {
          const map = stores.get(name) || new Map();
          return {
            get: (key) => {
              const req = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = map.get(key);
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                if (!tx.__hasWrite && typeof tx.oncomplete === 'function') tx.oncomplete();
              });
              return req;
            },
            put: (record) => {
              tx.__hasWrite = true;
              const req = { result: record && record.domain, onsuccess: null, onerror: null };
              if (record && record.domain) {
                map.set(record.domain, { ...record });
              }
              queueMicrotask(() => {
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                if (typeof tx.oncomplete === 'function') tx.oncomplete();
              });
              return req;
            },
            delete: (key) => {
              const req = { result: undefined, onsuccess: null, onerror: null };
              map.delete(key);
              queueMicrotask(() => {
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                if (typeof tx.oncomplete === 'function') tx.oncomplete();
              });
              return req;
            },
            clear: () => {
              const req = { result: undefined, onsuccess: null, onerror: null };
              map.clear();
              queueMicrotask(() => {
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                if (typeof tx.oncomplete === 'function') tx.oncomplete();
              });
              return req;
            },
            count: () => {
              const req = { result: map.size, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = map.size;
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
              });
              return req;
            },
            index: () => ({
              openCursor: () => {
                const req = { result: null, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                  if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                });
                return req;
              }
            })
          };
        }
      };
      return tx;
    },
    close: () => {}
  };

  return {
    stores,
    indexedDB: {
      open: () => {
        const request = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null };
        queueMicrotask(() => {
          if (typeof request.onupgradeneeded === 'function') {
            request.onupgradeneeded({ target: request });
          }
          if (typeof request.onsuccess === 'function') {
            request.onsuccess({ target: request });
          }
        });
        return request;
      }
    }
  };
}

function createWindowMarkerHarness({
  search = '?mode=workspace',
  tabs = [],
  groups = [],
  storageInitial = {},
  lang = 'zh_CN',
  subTreeBookmarks = [],
  initialFavicons = {},
  initialFailures = {},
  onFetch,
  onSendMessage
} = {}) {
  const dom = new JSDOM(windowMarkerHtml, {
    url: `chrome-extension://ext123/history_html/window_marker.html${search}`,
    pretendToBeVisual: true
  });

  const storageState = {
    preferredLang: lang,
    ...storageInitial
  };
  const storageListeners = [];
  const runtimeListeners = [];
  const tabListeners = {
    onCreated: [],
    onUpdated: [],
    onRemoved: [],
    onActivated: [],
    onMoved: [],
    onAttached: [],
    onDetached: []
  };
  const tabGroupListeners = {
    onCreated: [],
    onUpdated: [],
    onRemoved: []
  };

  let currentTabs = tabs.map((t) => ({ ...t }));
  const currentGroups = groups.map((g) => ({ ...g }));
  const mockIdb = createMockIndexedDB({ favicons: initialFavicons, failures: initialFailures });

  const chromeMock = {
    i18n: {
      getUILanguage: () => (lang === 'zh_CN' ? 'zh-CN' : 'en-US')
    },
    runtime: {
      getURL: (p) => `chrome-extension://ext123/${String(p).replace(/^\/+/, '')}`,
      onMessage: {
        addListener: (fn) => runtimeListeners.push(fn)
      },
      sendMessage: (msg, cb) => {
        const defaultRes = { ok: false };
        const p = Promise.resolve(typeof onSendMessage === 'function' ? onSendMessage(msg) : defaultRes);
        if (typeof cb === 'function') {
          p.then((res) => cb(res));
          return undefined;
        }
        return p;
      }
    },
    windows: {
      getCurrent: (opts, cb) => {
        const res = { id: 100 };
        if (typeof cb === 'function') cb(res);
        return Promise.resolve(res);
      },
      getAll: (opts, cb) => {
        const res = [{ id: 100 }];
        if (typeof cb === 'function') cb(res);
        return Promise.resolve(res);
      }
    },
    tabs: {
      query: (queryInfo, cb) => {
        const res = queryInfo && queryInfo.windowId != null
          ? currentTabs.filter((t) => t.windowId == null || t.windowId === queryInfo.windowId)
          : currentTabs;
        if (typeof cb === 'function') cb(res);
        return Promise.resolve(res);
      },
      update: (id, props, cb) => {
        const tab = currentTabs.find((t) => t.id === id);
        if (tab && props && typeof props.active === 'boolean') {
          currentTabs.forEach((t) => { t.active = t.id === id ? props.active : false; });
        }
        if (typeof cb === 'function') cb(tab);
        return Promise.resolve(tab);
      },
      create: (props, cb) => {
        const nextId = Math.max(0, ...currentTabs.map((t) => t.id || 0)) + 1;
        const tab = { id: nextId, windowId: 100, index: currentTabs.length, ...props };
        currentTabs.push(tab);
        if (typeof cb === 'function') cb(tab);
        return Promise.resolve(tab);
      },
      remove: (ids, cb) => {
        const idSet = new Set(Array.isArray(ids) ? ids : [ids]);
        currentTabs = currentTabs.filter((t) => !idSet.has(t.id));
        if (typeof cb === 'function') cb();
        return Promise.resolve();
      },
      onCreated: { addListener: (fn) => tabListeners.onCreated.push(fn) },
      onUpdated: { addListener: (fn) => tabListeners.onUpdated.push(fn) },
      onRemoved: { addListener: (fn) => tabListeners.onRemoved.push(fn) },
      onActivated: { addListener: (fn) => tabListeners.onActivated.push(fn) },
      onMoved: { addListener: (fn) => tabListeners.onMoved.push(fn) },
      onAttached: { addListener: (fn) => tabListeners.onAttached.push(fn) },
      onDetached: { addListener: (fn) => tabListeners.onDetached.push(fn) }
    },
    tabGroups: {
      query: (q, cb) => {
        if (typeof cb === 'function') cb(currentGroups);
        return Promise.resolve(currentGroups);
      },
      onCreated: { addListener: (fn) => tabGroupListeners.onCreated.push(fn) },
      onUpdated: { addListener: (fn) => tabGroupListeners.onUpdated.push(fn) },
      onRemoved: { addListener: (fn) => tabGroupListeners.onRemoved.push(fn) }
    },
    bookmarks: {
      getSubTree: (id, cb) => {
        const res = [{ id, title: 'Folder', children: subTreeBookmarks }];
        if (typeof cb === 'function') cb(res);
        return Promise.resolve(res);
      }
    },
    storage: {
      local: {
        get: (keys) => {
          const out = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          keyList.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(storageState, k)) {
              out[k] = storageState[k];
            }
          });
          return Promise.resolve(out);
        },
        set: (patch) => {
          const changes = {};
          Object.entries(patch).forEach(([k, v]) => {
            changes[k] = { oldValue: storageState[k], newValue: v };
            storageState[k] = v;
          });
          storageListeners.forEach((fn) => fn(changes, 'local'));
          return Promise.resolve();
        }
      },
      onChanged: {
        addListener: (fn) => storageListeners.push(fn)
      }
    }
  };

  class MockImage {
    constructor() {
      this._src = '';
      this.width = 0;
      this.height = 0;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
    }
    get src() {
      return this._src;
    }
    set src(val) {
      this._src = String(val || '');
      queueMicrotask(() => {
        if (!this._src || this._src === 'invalid://broken') {
          if (typeof this.onerror === 'function') this.onerror();
          return;
        }
        this.width = 32;
        this.height = 32;
        this.naturalWidth = 32;
        this.naturalHeight = 32;
        if (typeof this.onload === 'function') this.onload();
      });
    }
  }

  class MockFileReader {
    readAsDataURL(blob) {
      queueMicrotask(() => {
        this.result = (blob && blob._dataUrl) || 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        if (typeof this.onload === 'function') this.onload();
        if (typeof this.onloadend === 'function') this.onloadend();
      });
    }
  }

  const fetchMock = async (url, opts) => {
    if (typeof onFetch === 'function') {
      return await onFetch(url, opts);
    }
    return {
      ok: false,
      status: 404,
      headers: { get: () => 'image/png' },
      blob: async () => ({ size: 0, type: 'image/png' })
    };
  };

  const memoryLocalStorage = createMemoryStorage({
    bb_favicon_quality_version: '9',
    bb_favicon_first_install_fast_path_done: '1'
  });

  const context = vm.createContext({
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    navigator: dom.window.navigator,
    localStorage: memoryLocalStorage,
    URL: dom.window.URL,
    URLSearchParams: dom.window.URLSearchParams,
    chrome: chromeMock,
    indexedDB: mockIdb.indexedDB,
    Image: MockImage,
    FileReader: MockFileReader,
    Blob: dom.window.Blob,
    AbortController: globalThis.AbortController,
    fetch: fetchMock,
    alert: () => {},
    confirm: () => true,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Date,
    Error
  });
  dom.window.chrome = chromeMock;

  vm.runInContext(faviconCacheJs, context);
  vm.runInContext(windowMarkerJs, context);
  const faviconExports = vm.runInContext('({ FaviconCache, fallbackIcon })', context);

  return {
    dom,
    document: dom.window.document,
    context,
    FaviconCache: faviconExports.FaviconCache,
    fallbackIcon: faviconExports.fallbackIcon,
    idbStores: mockIdb.stores,
    storageState,
    getTabs: () => currentTabs,
    setTabs: (nextTabs) => { currentTabs = nextTabs.map((t) => ({ ...t })); },
    emitStorageChange: async (patch) => {
      await chromeMock.storage.local.set(patch);
      await flushMicrotasks(70);
    },
    emitTabActivated: async (activeInfo) => {
      if (activeInfo && (activeInfo.windowId == null || activeInfo.windowId === 100)) {
        currentTabs.forEach((t) => {
          t.active = t.id === activeInfo.tabId;
        });
      }
      tabListeners.onActivated.forEach((fn) => fn(activeInfo));
      await flushMicrotasks(30);
    },
    emitTabCreated: async (tab, pushToWindow = true) => {
      if (pushToWindow && (!tab.windowId || tab.windowId === 100)) {
        currentTabs.push({ ...tab });
      }
      tabListeners.onCreated.forEach((fn) => fn(tab));
      await flushMicrotasks(70);
    },
    emitTabUpdated: async (tabId, changeInfo, tabPatch = {}) => {
      const existing = currentTabs.find((t) => t.id === tabId);
      const updatedTab = existing
        ? Object.assign(existing, tabPatch)
        : { id: tabId, windowId: 100, ...tabPatch };
      tabListeners.onUpdated.forEach((fn) => fn(tabId, changeInfo, { ...updatedTab }));
      await flushMicrotasks(70);
    },
    emitTabRemoved: async (tabId, removeInfo = { windowId: 100 }) => {
      if (removeInfo && (removeInfo.windowId == null || removeInfo.windowId === 100)) {
        currentTabs = currentTabs.filter((t) => t.id !== tabId);
      }
      tabListeners.onRemoved.forEach((fn) => fn(tabId, removeInfo));
      await flushMicrotasks(70);
    },
    emitRuntimeMessage: async (msg) => {
      runtimeListeners.forEach((fn) => fn(msg, {}, () => {}));
      await flushMicrotasks(30);
    }
  };
}

function createContextMenuHarness({
  initialStorage = {},
  sidePanelMode = false,
  lang = 'zh_CN',
  windowsList = [{ id: 10, incognito: false }],
  tabsByWindow = { 10: [{ id: 101, windowId: 10, index: 0, pinned: false, url: 'https://example.com', active: true }] },
  incognitoDisabled = false,
  bookmarksMap = {},
  folderChildrenMap = {},
  selectedNodeIds = [],
  selectedMetaEntries = [],
  tempSections = {}
} = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="canvasWorkspace"></div></body></html>', {
    url: sidePanelMode
      ? 'chrome-extension://ext123/history_html/history.html?sidepanel=1'
      : 'chrome-extension://ext123/history_html/history.html'
  });

  const storageState = { ...initialStorage };
  const storageListeners = [];
  const tabCreateCalls = [];
  const tabUpdateCalls = [];
  const tabMoveCalls = [];
  const windowCreateCalls = [];
  const bookmarksGetCalls = [];
  const toastCalls = [];

  let nextWinId = 200;
  let nextTabId = 2000;
  const allWindows = new Map(windowsList.map((w) => [w.id, { ...w }]));
  const allTabs = new Map(
    Object.entries(tabsByWindow).map(([wid, list]) => [Number(wid), list.map((t) => ({ ...t }))])
  );

  const chromeMock = {
    runtime: {
      getURL: (p) => `chrome-extension://ext123/${String(p).replace(/^\/+/, '')}`
    },
    windows: {
      getCurrent: async () => allWindows.get(10) || { id: 10, incognito: false },
      get: async (id) => {
        const win = allWindows.get(id);
        if (!win) throw new Error('No window');
        return win;
      },
      create: async (opts) => {
        windowCreateCalls.push(opts);
        if (opts && opts.incognito && incognitoDisabled) {
          throw new Error('Incognito mode is disabled');
        }
        const wid = nextWinId++;
        const urls = Array.isArray(opts.url) ? opts.url : (opts.url ? [opts.url] : []);
        const createdTabs = urls.map((u, idx) => ({
          id: nextTabId++,
          windowId: wid,
          index: idx,
          pinned: false,
          active: idx === 0,
          pendingUrl: u,
          url: ''
        }));
        const winObj = { id: wid, incognito: Boolean(opts && opts.incognito), focused: Boolean(opts && opts.focused), tabs: createdTabs };
        allWindows.set(wid, winObj);
        allTabs.set(wid, [...createdTabs]);
        return { ...winObj, tabs: createdTabs.map((t) => ({ ...t })) };
      }
    },
    tabs: {
      query: async (q) => {
        if (q && Number.isInteger(q.windowId)) {
          return (allTabs.get(q.windowId) || []).map((t) => ({ ...t }));
        }
        return Array.from(allTabs.values()).flat().map((t) => ({ ...t }));
      },
      create: async (props) => {
        tabCreateCalls.push(props);
        const wid = Number.isInteger(props.windowId) ? props.windowId : 10;
        const list = allTabs.get(wid) || [];
        const insertIdx = Number.isInteger(props.index) ? props.index : list.length;
        const created = {
          id: nextTabId++,
          windowId: wid,
          index: insertIdx,
          pinned: Boolean(props.pinned),
          active: Boolean(props.active),
          pendingUrl: props.url || '',
          url: props.url || ''
        };
        if (created.active) {
          list.forEach((t) => { t.active = false; });
        }
        list.splice(insertIdx, 0, created);
        list.forEach((t, idx) => { t.index = idx; });
        allTabs.set(wid, list);
        return { ...created };
      },
      update: async (tabId, props) => {
        tabUpdateCalls.push({ tabId, props });
        for (const list of allTabs.values()) {
          const found = list.find((t) => t.id === tabId);
          if (found) {
            if (typeof props.active === 'boolean' && props.active) {
              list.forEach((t) => { t.active = false; });
            }
            Object.assign(found, props);
            return { ...found };
          }
        }
        return null;
      },
      move: async (tabId, props) => {
        tabMoveCalls.push({ tabId, props });
      },
      group: async ({ tabIds }) => {
        return 777;
      }
    },
    tabGroups: {
      get: async (groupId) => ({ id: groupId, windowId: 10 }),
      update: async () => {}
    },
    bookmarks: {
      get: async (id) => {
        bookmarksGetCalls.push(id);
        const item = bookmarksMap[id];
        return item ? [{ ...item }] : [];
      },
      getChildren: async (folderId) => {
        return (folderChildrenMap[folderId] || []).map((c) => ({ ...c }));
      }
    },
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          keyList.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(storageState, k)) {
              out[k] = storageState[k];
            }
          });
          return out;
        },
        set: async (patch) => {
          const changes = {};
          Object.entries(patch).forEach(([k, v]) => {
            changes[k] = { oldValue: storageState[k], newValue: v };
            storageState[k] = v;
          });
          storageListeners.forEach((fn) => fn(changes, 'local'));
        }
      },
      onChanged: {
        addListener: (fn) => storageListeners.push(fn)
      }
    }
  };

  dom.window.chrome = chromeMock;
  dom.window.__SIDE_PANEL_MODE__ = sidePanelMode;
  dom.window.CanvasModule = {
    temp: {
      getSection: (sid) => tempSections[sid] || null
    }
  };

  const snippet = [
    'const MENU_PANEL_ZINDEX = 100100;',
    'let openFocusSubmenu = document.createElement("div");',
    'openFocusSubmenu.id = "bookmark-open-focus-submenu";',
    'openFocusSubmenu.className = "bookmark-context-menu bookmark-context-submenu is-open-focus-submenu";',
    'openFocusSubmenu.style.display = "none";',
    'document.body.appendChild(openFocusSubmenu);',
    'let lastOpenFocusTriggerItem = null;',
    'let openFocusSubmenuDomain = "single";',
    'let contextMenu = null;',
    'let contextSubmenu = null;',
    `let currentLang = ${JSON.stringify(lang)};`,
    'let currentWindowId = 10;',
    `const selectedNodes = new Set(${JSON.stringify(selectedNodeIds)});`,
    `const selectedNodeMeta = new Map(${JSON.stringify(selectedMetaEntries)});`,
    `const __tempSections = ${JSON.stringify(tempSections)};`,
    'function getTempManager() { return { getSection: (sid) => __tempSections[sid] || null, findItem: (sid, nid) => { const sec = __tempSections[sid]; if (!sec) return null; const item = (sec.items || []).find(i => i.id === nid); return item ? { item } : null; } }; }',
    'function getOverlayContainer() { return document.body; }',
    'function getContextSubmenuScale() { return 1; }',
    'function setOpenFocusHelpWrapState(wrap, open) { if (!wrap) return; wrap.classList.toggle("is-help-open", open); const b = wrap.querySelector(".open-focus-help-btn"); if (b) b.setAttribute("aria-expanded", open ? "true" : "false"); }',
    'function hideTabPlacementSubmenu() {}',
    'function showToast(msg) { __toastCalls.push(msg); }',
    'let specificTabGroups = {};',
    'let hyperlinkSpecificTabGroups = {};',
    'let specificWindowId = null, specificTabGroupId = null, specificGroupWindowId = null;',
    'let hyperlinkDefaultOpenMode = "new-tab", hyperlinkSpecificWindowId = null, hyperlinkSpecificTabGroupId = null, hyperlinkSpecificGroupWindowId = null;',
    'let scopedCurrentGroups = {}, scopedWindows = {}, sameWindowSpecificGroupWindowId = null, sameWindowSpecificGroupScopes = {};',
    'const SAME_WINDOW_SPECIFIC_GROUP_WINDOW_KEY = "bookmarkSameWindowSpecificGroupWindowId";',
    'const SAME_WINDOW_SPECIFIC_GROUP_SCOPES_KEY = "bookmarkSameWindowSpecificGroupScopes";',
    'function __ctxMenuNormalizePositiveInt(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; }',
    'function __ctxMenuResolvePermanentCopyDisplayIndex() { return 0; }',
    'function toAlphaLabel(n) { return String.fromCharCode(64 + n); }',
    'let defaultOpenMode = "new-tab";',
    'const NEW_TAB_PLACEMENT_STORAGE_KEY = "newTabPlacement";',
    'const NEW_TAB_PLACEMENTS = new Set(["root", "before-current", "after-current"]);',
    'let newTabPlacement = "after-current";',
    'const SINGLE_OPEN_FOCUS_PAGE_STORAGE_KEY = "singleOpenFocusInPage";',
    'const SINGLE_OPEN_FOCUS_SIDEPANEL_STORAGE_KEY = "singleOpenFocusInSidePanel";',
    'const SINGLE_OPEN_FOCUS_CROSS_STORAGE_KEY = "singleOpenFocusCrossWindow";',
    'let singleOpenFocusInPage = false;',
    'let singleOpenFocusInSidePanel = false;',
    'let singleOpenFocusCrossWindow = false;',
    'const SINGLE_OPEN_FOCUS_NEWWINDOW_STORAGE_KEY = "singleOpenFocusNewWindow";',
    'let singleOpenFocusNewWindow = true;',
    'const SINGLE_NEW_WINDOW_MARKER_STORAGE_KEY = "singleNewWindowWithMarker";',
    'let singleNewWindowWithMarker = true;',
    'const BATCH_OPEN_FOCUS_PAGE_STORAGE_KEY = "batchOpenFocusInPage";',
    'const BATCH_OPEN_FOCUS_SIDEPANEL_STORAGE_KEY = "batchOpenFocusInSidePanel";',
    'let batchOpenFocusInPage = false;',
    'let batchOpenFocusInSidePanel = false;',
    'const BATCH_OPEN_FOCUS_NEWWINDOW_STORAGE_KEY = "batchOpenFocusNewWindow";',
    'let batchOpenFocusNewWindow = true;',
    'const BATCH_NEW_WINDOW_MARKER_STORAGE_KEY = "batchNewWindowWithMarker";',
    'let batchNewWindowWithMarker = true;',
    'function normalizeNewTabPlacement(v) { return NEW_TAB_PLACEMENTS.has(v) ? v : "after-current"; }',
    'function normalizeOpenFocusBoolean(v, fb = false) { if (typeof v === "boolean") return v; if (v === "true" || v === 1 || v === "1") return true; if (v === "false" || v === 0 || v === "0") return false; return fb; }',
    'async function reportExtensionBookmarkOpen() {}',
    extractBlock(contextMenuJs, 'async function ensureCurrentWindowId()'),
    // Register storage listener block
    contextMenuJs.slice(
      contextMenuJs.indexOf("if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged)"),
      contextMenuJs.indexOf('// 全局：默认打开方式与特定窗口/分组ID')
    ),
    '(' + extractBlock(contextMenuJs, 'async function initDefaultOpenMode()') + ')()',
    extractBlock(contextMenuJs, 'function getOpenFocusDomainState(domain)'),
    extractBlock(contextMenuJs, 'function shouldActivateForDomain(domain)'),
    extractBlock(contextMenuJs, 'function shouldFocusNewWindowForDomain(domain)'),
    extractBlock(contextMenuJs, 'function shouldAttachMarkerForSingleNewWindow()'),
    extractBlock(contextMenuJs, 'function shouldAttachMarkerForBatchNewWindow()'),
    extractBlock(contextMenuJs, 'function resolveReuseWindowJump('),
    extractBlock(contextMenuJs, 'function refreshOpenFocusSubmenuIfVisible()'),
    'const OPEN_FOCUS_SETTING_TARGETS = Object.freeze(' + extractBlock(contextMenuJs, '{\n    page: { keyProp:') + ');',
    extractBlock(contextMenuJs, 'async function setOpenFocusSetting('),
    extractBlock(contextMenuJs, 'function __isSidePanelModeForAdd()'),
    extractBlock(contextMenuJs, 'function getScopeFromContext(context)'),
    extractBlock(contextMenuJs, 'function getWindowMarkerBaseUrl()'),
    extractBlock(contextMenuJs, 'function isWindowMarkerTab('),
    extractBlock(contextMenuJs, 'function buildWindowMarkerUrl('),
    extractBlock(contextMenuJs, 'async function findWindowMarkerTab('),
    'const pendingEnsureWindowMarkerByWindowId = new Map();',
    extractBlock(contextMenuJs, 'async function ensureWindowMarkerTab('),
    extractBlock(contextMenuJs, 'async function openCurrentWindowMarkerPage()'),
    extractBlock(contextMenuJs, 'function buildScopeSourceLabel('),
    extractBlock(contextMenuJs, 'function resolvePermanentNodeContext('),
    extractBlock(contextMenuJs, 'function collectSourceLabelEntriesForTabs('),
    extractBlock(contextMenuJs, 'function resolveHyperlinkSourceMarkerArgs('),
    extractBlock(contextMenuJs, 'async function attachSourceLabelsToCreatedItemsIfMarked('),
    extractBlock(contextMenuJs, 'async function attachSingleCreatedTabSourceIfMarked('),
    extractBlock(contextMenuJs, 'function buildHyperlinkDomContext('),
    'let hyperlinkGroupCounter = 0;',
    'let nextSpecificGroupNum = 1;',
    'let nextScopedGroupNum = 1;',
    'async function getNewTabPlacementProperties() { return {}; }',
    'async function groupCreatedTabIfNeeded() {}',
    'async function resetSpecificGroupInfo() { specificTabGroupId = null; specificGroupWindowId = null; }',
    'async function allocateNextGroupNumber() { return nextSpecificGroupNum++; }',
    'async function setSpecificGroupInfo(gid, wid) { specificTabGroupId = gid; specificGroupWindowId = wid; }',
    'async function registerPluginGroup() {}',
    'async function resetHyperlinkSpecificGroupInfo() { hyperlinkSpecificTabGroupId = null; hyperlinkSpecificGroupWindowId = null; }',
    'async function setHyperlinkSpecificGroupInfo(gid, wid) { hyperlinkSpecificTabGroupId = gid; hyperlinkSpecificGroupWindowId = wid; }',
    'async function allocateNextScopedNumber() { return nextScopedGroupNum++; }',
    'function __formatScopedTempTitle(prefix, num) { return `${prefix || ""} ${num}`.trim(); }',
    'async function setScopedCurrentGroup(k, gid, wid) { scopedCurrentGroups[k] = { groupId: gid, windowId: wid }; }',
    'async function registerScopedGroup() {}',
    'let nextHyperlinkWinNum = 1;',
    'async function resetHyperlinkSpecificWindowId() { hyperlinkSpecificWindowId = null; }',
    'async function allocateNextHyperlinkWindowNumber() { return nextHyperlinkWinNum++; }',
    'async function setHyperlinkSpecificWindowId(wid) { hyperlinkSpecificWindowId = wid; }',
    'async function registerHyperlinkWindow() {}',
    extractBlock(contextMenuJs, 'async function openHyperlinkInSpecificWindow('),
    'async function openBookmarkWithManualSelection() {}',
    extractBlock(contextMenuJs, 'function attachHyperlinkContextMenu('),
    extractBlock(contextMenuJs, 'async function attachMarkerToCreatedWindow('),
    extractBlock(contextMenuJs, 'async function windowHasSourceMarkerPage('),
    extractBlock(contextMenuJs, 'async function saveTabSourceLabel('),
    extractBlock(contextMenuJs, 'async function saveTabSourceLabelsBatch('),
    'const CREATE_TABS_BATCH_SIZE = 6;',
    extractBlock(contextMenuJs, 'async function createTabsParallel('),
    extractBlock(contextMenuJs, 'function getSelectedTempNodes()'),
    extractBlock(contextMenuJs, 'function getSelectedPermanentNodeIds()'),
    extractBlock(contextMenuJs, 'function collectTempUrls('),
    extractBlock(contextMenuJs, 'async function createWindowWithIncognitoFallback('),
    extractBlock(contextMenuJs, 'async function openHyperlinkNewTab('),
    extractBlock(contextMenuJs, 'async function openHyperlinkWindowImpl('),
    extractBlock(contextMenuJs, 'async function openHyperlinkNewWindow('),
    extractBlock(contextMenuJs, 'async function openHyperlinkIncognito('),
    extractBlock(contextMenuJs, 'async function openHyperlinkInSpecificTabGroup('),
    extractBlock(contextMenuJs, 'async function openHyperlinkWithDefaultMode('),
    extractBlock(contextMenuJs, 'async function openBookmarkNewTab('),
    extractBlock(contextMenuJs, 'async function openInNewWindow('),
    extractBlock(contextMenuJs, 'async function openBookmarkNewWindow('),
    extractBlock(contextMenuJs, 'async function openInSpecificTabGroup('),
    extractBlock(contextMenuJs, 'async function openInScopedTabGroup('),
    extractBlock(contextMenuJs, 'async function openUrlList('),
    extractBlock(contextMenuJs, 'async function openTempUrls('),
    extractBlock(contextMenuJs, 'async function openAllBookmarks('),
    extractBlock(contextMenuJs, 'async function openAllInTabGroup('),
    extractBlock(contextMenuJs, 'async function getAllUrlsFromFolder('),
    extractBlock(contextMenuJs, 'async function buildSelectionUrlToScopeMap()'),
    extractBlock(contextMenuJs, 'async function getSelectedUrls('),
    extractBlock(contextMenuJs, 'async function batchOpen()'),
    extractBlock(contextMenuJs, 'async function batchOpenNewWindow()'),
    extractBlock(contextMenuJs, 'async function batchOpenTabGroup()'),
    extractBlock(contextMenuJs, 'function updateOpenFocusSubmenuPosition()'),
    extractBlock(contextMenuJs, 'function renderOpenFocusSubmenu()'),
    'window.renderOpenFocusSubmenu = renderOpenFocusSubmenu;',
    'window.setOpenFocusDomain = (d) => { openFocusSubmenuDomain = d; };',
    'window.getOpenFocusSubmenuEl = () => openFocusSubmenu;',
    'window.openCurrentWindowMarkerPage = openCurrentWindowMarkerPage;',
    'window.ensureWindowMarkerTab = ensureWindowMarkerTab;',
    'window.findWindowMarkerTab = findWindowMarkerTab;',
    'window.windowHasSourceMarkerPage = windowHasSourceMarkerPage;',
    'window.shouldAttachMarkerForSingleNewWindow = shouldAttachMarkerForSingleNewWindow;',
    'window.shouldAttachMarkerForBatchNewWindow = shouldAttachMarkerForBatchNewWindow;',
    'window.setOpenFocusSetting = setOpenFocusSetting;',
    'window.openBookmarkNewWindow = openBookmarkNewWindow;',
    'window.openHyperlinkNewWindow = openHyperlinkNewWindow;',
    'window.openHyperlinkIncognito = openHyperlinkIncognito;',
    'window.openHyperlinkInSpecificWindow = openHyperlinkInSpecificWindow;',
    'window.openInNewWindow = openInNewWindow;',
    'window.batchOpenNewWindow = batchOpenNewWindow;',
    'window.batchOpen = batchOpen;',
    'window.batchOpenTabGroup = batchOpenTabGroup;',
    'window.openAllBookmarks = openAllBookmarks;',
    'window.openTempUrls = openTempUrls;',
    'window.buildSelectionUrlToScopeMap = buildSelectionUrlToScopeMap;',
    'window.buildHyperlinkDomContext = buildHyperlinkDomContext;',
    'window.attachHyperlinkContextMenu = attachHyperlinkContextMenu;',
    'window.openHyperlinkNewTab = openHyperlinkNewTab;',
    'window.openHyperlinkInSpecificTabGroup = openHyperlinkInSpecificTabGroup;',
    'window.openHyperlinkWithDefaultMode = openHyperlinkWithDefaultMode;',
    'window.openBookmarkNewTab = openBookmarkNewTab;',
    'window.openInSpecificTabGroup = openInSpecificTabGroup;',
    'window.openInScopedTabGroup = openInScopedTabGroup;',
    'window.setHyperlinkDefaultOpenMode = (m) => { hyperlinkDefaultOpenMode = m; };'
  ].join('\n\n');

  const ctx = vm.createContext({
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    localStorage: createMemoryStorage(),
    URL: dom.window.URL,
    URLSearchParams: dom.window.URLSearchParams,
    chrome: chromeMock,
    __toastCalls: toastCalls,
    alert: () => {},
    confirm: () => true,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Date,
    Error
  });

  vm.runInContext(snippet, ctx);

  return {
    dom,
    window: dom.window,
    document: dom.window.document,
    chromeMock,
    storageState,
    allTabs,
    tabCreateCalls,
    tabUpdateCalls,
    tabMoveCalls,
    windowCreateCalls,
    bookmarksGetCalls,
    toastCalls,
    setLang: (nextLang) => vm.runInContext(`currentLang = ${JSON.stringify(nextLang)};`, ctx),
    setSidePanelMode: (flag) => { dom.window.__SIDE_PANEL_MODE__ = flag; },
    emitStorageChange: async (patch) => {
      await chromeMock.storage.local.set(patch);
      await flushMicrotasks();
    }
  };
}

test('window_marker.html uses --bg-card instead of undefined --bg-panel for drag floating badge', () => {
  assert.match(windowMarkerHtml, /\.drag-floating-badge\s*\{[\s\S]*background:\s*var\(--bg-card\);/);
  assert.doesNotMatch(windowMarkerHtml, /var\(--bg-panel\)/);
});

test('window_marker.js workspace mode handles special URLs, pendingUrl, dynamic source column, and colspan sync', async () => {
  const h = createWindowMarkerHarness({
    search: '?mode=workspace',
    lang: 'zh_CN',
    tabs: [
      { id: 1, windowId: 100, index: 0, pinned: false, active: false, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', title: '网页管理' },
      { id: 2, windowId: 100, index: 1, pinned: false, active: true, url: 'chrome://extensions/', title: 'Extensions' },
      { id: 3, windowId: 100, index: 2, pinned: false, active: false, url: 'about:blank', title: '' },
      { id: 4, windowId: 100, index: 3, pinned: false, active: false, url: '', pendingUrl: 'https://pending.example.com/guide', title: '' }
    ]
  });

  await flushMicrotasks();

  assert.equal(h.document.title, '网页管理');
  assert.equal(h.document.getElementById('brandTitle').textContent, '网页管理');
  assert.equal(h.document.getElementById('metaName').textContent, 'ID: 网页管理');
  assert.equal(h.document.getElementById('tabCount').textContent, '3');

  // No source labels yet -> thSource hidden, dragEndDropZone colspan is 5
  assert.equal(h.document.getElementById('thSource').style.display, 'none');
  assert.equal(h.document.getElementById('dragEndDropZoneText').colSpan, 5);

  const domains = Array.from(h.document.querySelectorAll('#tabList .cell-domain')).map((el) => el.textContent);
  assert.deepEqual(domains, ['extensions', 'about', 'pending.example.com']);
  const titles = Array.from(h.document.querySelectorAll('#tabList .cell-title')).map((el) => el.textContent);
  assert.deepEqual(titles, ['Extensions', 'about:blank', 'https://pending.example.com/guide']);

  // Enter select mode -> colspan grows to 6, exit select mode -> back to 5
  h.document.getElementById('btnEnterSelectMode').click();
  assert.equal(h.document.getElementById('dragEndDropZoneText').colSpan, 6);
  h.document.getElementById('btnCancelSelect').click();
  assert.equal(h.document.getElementById('dragEndDropZoneText').colSpan, 5);

  // When a source label arrives via storage.onChanged, source column automatically becomes visible
  await h.emitStorageChange({
    bookmarkTabSourceLabels: {
      4: { text: '#A - 书签树', color: '#2563eb' }
    }
  });
  assert.equal(h.document.getElementById('thSource').style.display, '');
  assert.equal(h.document.getElementById('dragEndDropZoneText').colSpan, 6);
  const sourceCells = Array.from(h.document.querySelectorAll('#tabList .cell-source')).map((el) => el.textContent);
  assert.equal(sourceCells[2], '#A - 书签树');

  h.document.getElementById('btnEnterSelectMode').click();
  assert.equal(h.document.getElementById('dragEndDropZoneText').colSpan, 7);
});

test('window_marker.js batch-window mode formats titles with and without t and always shows source column', async () => {
  const hWithTitle = createWindowMarkerHarness({
    search: '?mode=batch-window&t=%E5%89%8D%E7%AB%AF%E8%B5%84%E6%96%99',
    lang: 'zh_CN',
    tabs: [
      { id: 1, windowId: 100, index: 0, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=batch-window&t=%E5%89%8D%E7%AB%AF%E8%B5%84%E6%96%99' },
      { id: 2, windowId: 100, index: 1, url: 'https://react.dev', title: 'React' }
    ]
  });
  await flushMicrotasks();

  assert.equal(hWithTitle.document.title, '批量窗口 前端资料');
  assert.equal(hWithTitle.document.getElementById('brandTitle').textContent, '批量窗口');
  assert.equal(hWithTitle.document.getElementById('metaName').textContent, 'ID: 批量窗口 前端资料');
  assert.equal(hWithTitle.document.getElementById('thSource').style.display, '');

  const hNoTitle = createWindowMarkerHarness({
    search: '?mode=batch-window',
    lang: 'en',
    tabs: [
      { id: 1, windowId: 100, index: 0, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=batch-window' }
    ]
  });
  await flushMicrotasks();
  assert.equal(hNoTitle.document.title, 'Batch Window');
  assert.equal(hNoTitle.document.getElementById('brandTitle').textContent, 'Batch Window');
  assert.equal(hNoTitle.document.getElementById('metaName').textContent, 'ID: Batch Window');
  assert.equal(hNoTitle.document.getElementById('thSource').style.display, '');
});

test('ensureWindowMarkerTab is idempotent, respects pinned tabs, and openCurrentWindowMarkerPage obeys single-domain jump rules', async () => {
  const h = createContextMenuHarness({
    initialStorage: {
      singleOpenFocusInPage: false,
      singleOpenFocusInSidePanel: true
    },
    tabsByWindow: {
      10: [
        { id: 100, windowId: 10, index: 0, pinned: true, url: 'https://pinned1.example', active: false },
        { id: 101, windowId: 10, index: 1, pinned: true, url: 'https://pinned2.example', active: false },
        { id: 102, windowId: 10, index: 2, pinned: false, url: 'https://current.example', active: true }
      ]
    }
  });
  await flushMicrotasks();

  // Page mode: singleOpenFocusInPage = false -> inserts after 2 pinned tabs (index 2) with active: false + toast
  const first = await h.window.openCurrentWindowMarkerPage();
  assert.equal(first.existed, false);
  assert.equal(h.tabCreateCalls.length, 1);
  assert.equal(h.tabMoveCalls.length, 0);
  assert.equal(h.tabCreateCalls[0].index, 2);
  assert.equal(h.tabCreateCalls[0].active, false);
  assert.match(h.tabCreateCalls[0].url, /window_marker\.html\?mode=workspace$/);
  assert.equal(h.toastCalls[0], '已在当前窗口左侧开启网页管理页');

  // Re-trigger in page mode with jump=false -> reuses existing tab, does NOT create second, shows already-open toast
  const second = await h.window.openCurrentWindowMarkerPage();
  assert.equal(second.existed, true);
  assert.equal(h.tabCreateCalls.length, 1);
  assert.equal(h.tabUpdateCalls.length, 0);
  assert.equal(h.toastCalls[1], '当前窗口已开启网页管理页');

  // Switch to side panel mode where singleOpenFocusInSidePanel = true -> activates existing marker tab without duplicate
  h.setSidePanelMode(true);
  const third = await h.window.openCurrentWindowMarkerPage();
  assert.equal(third.existed, true);
  assert.equal(h.tabCreateCalls.length, 1);
  assert.equal(h.tabUpdateCalls.length, 1);
  assert.equal(h.tabUpdateCalls[0].tabId, first.tab.id);
  assert.equal(h.tabUpdateCalls[0].props.active, true);

  // windowHasSourceMarkerPage recognizes workspace, batch-window, and existing dedicated modes
  assert.equal(await h.window.windowHasSourceMarkerPage(10), true);
});

test('batchOpenNewWindow, openTempUrls, and openAllBookmarks attach batch-window marker respecting jump & toggle & incognito', async () => {
  const h = createContextMenuHarness({
    initialStorage: {
      batchOpenFocusNewWindow: false // test that Stay on new window is strictly preserved
    },
    selectedNodeIds: ['p1', 'p2', 't1'],
    selectedMetaEntries: [
      ['p1', { treeType: 'permanent', nodeType: 'bookmark' }],
      ['p2', { treeType: 'permanent', nodeType: 'bookmark' }],
      ['t1', { treeType: 'temporary', sectionId: 'sec1', nodeType: 'bookmark' }]
    ],
    bookmarksMap: {
      p1: { id: 'p1', title: 'One', url: 'https://p1.example' },
      p2: { id: 'p2', title: 'Two', url: 'https://p2.example' },
      folder1: { id: 'folder1', title: 'Frontend Docs' }
    },
    folderChildrenMap: {
      folder1: [
        { id: 'c1', title: 'Docs A', url: 'https://docs-a.example' },
        { id: 'c2', title: 'Docs B', url: 'https://docs-b.example' }
      ]
    },
    tempSections: {
      sec1: {
        id: 'sec1',
        label: '1',
        title: 'Temp Card',
        color: '#ef4444',
        items: [
          { id: 't1', type: 'bookmark', title: 'T1', url: 'https://t1.example' },
          {
            id: 'tf1',
            type: 'folder',
            title: 'Temp Folder',
            children: [{ id: 'tfc1', type: 'bookmark', title: 'TF1', url: 'https://tf1.example' }]
          }
        ]
      }
    }
  });
  await flushMicrotasks();

  assert.equal(h.window.shouldAttachMarkerForBatchNewWindow(), true);

  // 1) Batch open new window with default toggle ON & batchOpenFocusNewWindow OFF
  await h.window.batchOpenNewWindow();
  assert.equal(h.windowCreateCalls.length, 1);
  assert.equal(h.windowCreateCalls[0].focused, false);
  const win1Id = 200;
  const win1Tabs = h.allTabs.get(win1Id);
  assert.equal(win1Tabs[0].active, false);
  assert.match(win1Tabs[0].url, /window_marker\.html\?mode=batch-window$/);
  assert.equal(win1Tabs[1].active, true);
  assert.ok(h.storageState.bookmarkTabSourceLabels[win1Tabs[1].id]);
  assert.equal(h.storageState.bookmarkTabSourceLabels[win1Tabs[3].id].text, '1 - Temp Card');

  // 2) Permanent folder -> new window attaches lt=permanent&nid=folder1 and title=Frontend Docs
  await h.window.openAllBookmarks('folder1', true, false);
  const win2Tabs = h.allTabs.get(201);
  const win2Url = new URL(win2Tabs[0].url);
  assert.equal(win2Url.searchParams.get('mode'), 'batch-window');
  assert.equal(win2Url.searchParams.get('lt'), 'permanent');
  assert.equal(win2Url.searchParams.get('nid'), 'folder1');
  assert.equal(win2Url.searchParams.get('t'), 'Frontend Docs');
  assert.equal(win2Tabs[0].active, false);

  // 3) Temp folder -> new window attaches lt=temporary&sid=sec1&nid=tf1
  await h.window.openTempUrls('sec1', 'tf1', { newWindow: true, incognito: false });
  const win3Tabs = h.allTabs.get(202);
  const win3Url = new URL(win3Tabs[0].url);
  assert.equal(win3Url.searchParams.get('mode'), 'batch-window');
  assert.equal(win3Url.searchParams.get('lt'), 'temporary');
  assert.equal(win3Url.searchParams.get('sid'), 'sec1');
  assert.equal(win3Url.searchParams.get('nid'), 'tf1');
  assert.equal(win3Url.searchParams.get('t'), 'Temp Folder');

  // 4) Incognito window succeeds -> skips marker
  const createsBeforeIncognito = h.tabCreateCalls.length;
  await h.window.openAllBookmarks('folder1', true, true);
  assert.equal(h.tabCreateCalls.length, createsBeforeIncognito);

  // 5) Toggle batchNewWindowWithMarker OFF -> zero marker tabs & no extra storage writes
  await h.window.setOpenFocusSetting('newWindowMarker', false, 'batch');
  assert.equal(h.window.shouldAttachMarkerForBatchNewWindow(), false);
  const createsBeforeOff = h.tabCreateCalls.length;
  const labelsSnapshot = JSON.stringify(h.storageState.bookmarkTabSourceLabels);
  await h.window.batchOpenNewWindow();
  assert.equal(h.tabCreateCalls.length, createsBeforeOff);
  assert.equal(JSON.stringify(h.storageState.bookmarkTabSourceLabels), labelsSnapshot);
});

test('buildSelectionUrlToScopeMap fetches permanent bookmarks in parallel', async () => {
  let activeGets = 0;
  let maxConcurrentGets = 0;
  const h = createContextMenuHarness({
    selectedNodeIds: ['p1', 'p2', 'p3'],
    selectedMetaEntries: [
      ['p1', { treeType: 'permanent', nodeType: 'bookmark' }],
      ['p2', { treeType: 'permanent', nodeType: 'bookmark' }],
      ['p3', { treeType: 'permanent', nodeType: 'bookmark' }]
    ],
    bookmarksMap: {
      p1: { id: 'p1', title: '1', url: 'https://p1.example' },
      p2: { id: 'p2', title: '2', url: 'https://p2.example' },
      p3: { id: 'p3', title: '3', url: 'https://p3.example' }
    }
  });
  const origGet = h.chromeMock.bookmarks.get;
  h.chromeMock.bookmarks.get = async (id) => {
    activeGets++;
    maxConcurrentGets = Math.max(maxConcurrentGets, activeGets);
    await new Promise((r) => setTimeout(r, 10));
    try {
      return await origGet(id);
    } finally {
      activeGets--;
    }
  };
  await flushMicrotasks();

  const map = await h.window.buildSelectionUrlToScopeMap();
  assert.equal(maxConcurrentGets, 3);
  assert.ok(map['https://p1.example']);
  assert.ok(map['https://p2.example']);
  assert.ok(map['https://p3.example']);
});

test('openAllBookmarks falls back from disabled incognito to normal window and attaches marker when enabled', async () => {
  const h = createContextMenuHarness({
    incognitoDisabled: true,
    bookmarksMap: {
      folder1: { id: 'folder1', title: 'Fallback Folder' }
    },
    folderChildrenMap: {
      folder1: [{ id: 'c1', title: 'A', url: 'https://a.example' }]
    }
  });
  await flushMicrotasks();

  await h.window.openAllBookmarks('folder1', true, true);
  assert.equal(h.windowCreateCalls.length, 2);
  assert.equal(h.windowCreateCalls[1].incognito, false);
  const winTabs = h.allTabs.get(200);
  assert.match(winTabs[0].url, /mode=batch-window/);
});

test('batchOpen and batchOpenTabGroup only write source labels when current window has a marker tab', async () => {
  const h = createContextMenuHarness({
    selectedNodeIds: ['p1'],
    selectedMetaEntries: [['p1', { treeType: 'permanent', nodeType: 'bookmark' }]],
    bookmarksMap: { p1: { id: 'p1', title: 'One', url: 'https://p1.example' } },
    tabsByWindow: {
      10: [{ id: 101, windowId: 10, index: 0, pinned: false, url: 'https://example.com', active: true }]
    }
  });
  await flushMicrotasks();

  // Ordinary window (no marker) -> no bookmarkTabSourceLabels written
  await h.window.batchOpen();
  assert.equal(h.storageState.bookmarkTabSourceLabels, undefined);

  // Open workspace marker in window 10 -> batchOpenTabGroup now records source labels
  await h.window.openCurrentWindowMarkerPage();
  await h.window.batchOpenTabGroup();
  assert.ok(h.storageState.bookmarkTabSourceLabels);
  const values = Object.values(h.storageState.bookmarkTabSourceLabels);
  assert.ok(values.some((v) => v && v.text && v.text.includes('#A')));
});

test('renderOpenFocusSubmenu renders independent single and batch monitor toggles with On/Off labels and syncs storage changes', async () => {
  const h = createContextMenuHarness({ lang: 'zh_CN' });
  await flushMicrotasks();

  // Single domain renders its own newWindowMarker toggle (default true / 开启)
  h.window.setOpenFocusDomain('single');
  h.window.renderOpenFocusSubmenu();
  const singleToggleBtn = h.document.querySelector('[data-focus-target="newWindowMarker"]');
  assert.ok(singleToggleBtn);
  assert.equal(singleToggleBtn.getAttribute('aria-checked'), 'true');
  assert.equal(singleToggleBtn.querySelector('.open-focus-toggle-state').textContent, '开启');
  assert.ok(h.document.querySelector('.open-focus-help-wrap[data-help-key="monitor"]'));

  // Toggling single does NOT affect batch
  singleToggleBtn.click();
  await flushMicrotasks();
  assert.equal(h.storageState.singleNewWindowWithMarker, false);
  assert.equal(h.window.shouldAttachMarkerForSingleNewWindow(), false);
  assert.equal(h.window.shouldAttachMarkerForBatchNewWindow(), true);

  // Batch domain contains its own independent newWindowMarker toggle with 开启/关闭 labels
  h.window.setOpenFocusDomain('batch');
  h.window.renderOpenFocusSubmenu();
  const toggleBtn = h.document.querySelector('[data-focus-target="newWindowMarker"]');
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.getAttribute('aria-checked'), 'true');
  assert.equal(toggleBtn.querySelector('.open-focus-toggle-state').textContent, '开启');
  assert.ok(h.document.querySelector('.open-focus-help-wrap[data-help-key="monitor"]'));

  // Clicking toggles in-place to 关闭 and updates batch storage without altering single
  toggleBtn.click();
  await flushMicrotasks();
  assert.equal(toggleBtn.getAttribute('aria-checked'), 'false');
  assert.equal(toggleBtn.querySelector('.open-focus-toggle-state').textContent, '关闭');
  assert.equal(h.storageState.batchNewWindowWithMarker, false);
  assert.equal(h.storageState.singleNewWindowWithMarker, false);

  // English labels check
  h.setLang('en');
  h.window.renderOpenFocusSubmenu();
  const enBtn = h.document.querySelector('[data-focus-target="newWindowMarker"]');
  assert.equal(enBtn.querySelector('.open-focus-toggle-state').textContent, 'Off');

  // External storage sync re-renders open panel
  const submenuEl = h.window.getOpenFocusSubmenuEl();
  submenuEl.style.display = 'block';
  await h.emitStorageChange({ batchNewWindowWithMarker: true });
  const refreshedBtn = h.document.querySelector('[data-focus-target="newWindowMarker"]');
  assert.equal(refreshedBtn.getAttribute('aria-checked'), 'true');
  assert.equal(refreshedBtn.querySelector('.open-focus-toggle-state').textContent, 'On');
  assert.equal(h.window.shouldAttachMarkerForSingleNewWindow(), false);
});

test('single bookmark and hyperlink new-window paths obey singleNewWindowWithMarker independently of batch setting', async () => {
  const h = createContextMenuHarness({
    initialStorage: {
      singleOpenFocusNewWindow: false,
      batchNewWindowWithMarker: false
    },
    tempSections: {
      sec1: { id: 'sec1', label: '1', title: 'Temp Card', color: '#22c55e', items: [] }
    }
  });
  await flushMicrotasks();

  // Even with batchNewWindowWithMarker=false, singleNewWindowWithMarker=true attaches workspace marker
  assert.equal(h.window.shouldAttachMarkerForBatchNewWindow(), false);
  assert.equal(h.window.shouldAttachMarkerForSingleNewWindow(), true);

  await h.window.openBookmarkNewWindow('https://bm.example', false, {
    context: { treeType: 'temporary', sectionId: 'sec1' }
  });
  const bmWinTabs = h.allTabs.get(200);
  assert.equal(h.windowCreateCalls[0].focused, false);
  assert.equal(bmWinTabs[0].active, false);
  assert.match(bmWinTabs[0].url, /window_marker\.html\?mode=workspace$/);
  assert.equal(bmWinTabs[1].active, true);
  assert.equal(h.storageState.bookmarkTabSourceLabels[bmWinTabs[1].id].text, '1 - Temp Card');

  // Hyperlink new window (blank card context) attaches workspace marker without writing fake source label
  await h.window.openHyperlinkNewWindow('https://link.example', {
    context: { treeType: 'blank', isHyperlink: true }
  });
  const linkWinTabs = h.allTabs.get(201);
  assert.match(linkWinTabs[0].url, /window_marker\.html\?mode=workspace$/);
  assert.equal((h.storageState.bookmarkTabSourceLabels || {})[linkWinTabs[1].id], undefined);

  // Incognito succeeds -> skips marker
  const createsBeforeIncognito = h.tabCreateCalls.length;
  await h.window.openHyperlinkIncognito('https://secret.example');
  assert.equal(h.tabCreateCalls.length, createsBeforeIncognito);

  // Turn singleNewWindowWithMarker OFF (and turn batch ON to verify independence) -> single creates clean windows
  await h.window.setOpenFocusSetting('newWindowMarker', false, 'single');
  await h.window.setOpenFocusSetting('newWindowMarker', true, 'batch');
  assert.equal(h.window.shouldAttachMarkerForSingleNewWindow(), false);
  assert.equal(h.window.shouldAttachMarkerForBatchNewWindow(), true);

  const createsBeforeSingleOff = h.tabCreateCalls.length;
  await h.window.openBookmarkNewWindow('https://clean-bm.example', false);
  await h.window.openHyperlinkNewWindow('https://clean-link.example');
  await h.window.openInNewWindow('https://clean-legacy-link.example', { isHyperlink: true });
  assert.equal(h.tabCreateCalls.length, createsBeforeSingleOff);
});

test('settings place records above sync and group canvas, side panel and tab management in order', () => {
  const dom = new JSDOM(historyHtml);
  const doc = dom.window.document;
  const menu = doc.getElementById('settingsMenu');
  const records = menu.querySelector('[data-action="open-info-manage"]');
  assert.equal(menu.firstElementChild, records);
  assert.ok(records.nextElementSibling.contains(doc.getElementById('canvasViewSyncToggleBtn')));
  const canvas = menu.querySelector('[data-action="open-canvas-manage"]');
  const sidePanel = canvas.nextElementSibling;
  assert.equal(sidePanel.dataset.action, 'open-sidepanel-settings');
  assert.notEqual(sidePanel.style.display, 'none');
  assert.equal(sidePanel.nextElementSibling.dataset.action, 'open-window-marker');
  assert.equal(menu.querySelector('[data-action="open-canvas-clipboard"]'), null);
  assert.equal(doc.getElementById('settingsWindowMarkerText').textContent, '网页管理');

  // Verify history.js i18n and click dispatch
  assert.match(historyJs, /settingsWindowMarkerText:\s*\{\s*'zh_CN':\s*'网页管理',\s*'en':\s*'Tab Manager'\s*\}/);
  let called = 0;
  dom.window.openCurrentWindowMarkerPage = () => { called++; };
  let panelOpens = 0;
  dom.window.CanvasModule = { openSidePanelSettings: () => { panelOpens++; } };
  let recordOpens = 0;
  dom.window.CanvasInfoManage = { open: () => { recordOpens++; } };
  const setupFnSource = extractBlock(historyJs, 'function setupSidePanelSettingsMenu()');
  const ctx = vm.createContext({
    window: dom.window,
    document: doc,
    currentView: 'canvas',
    collapseCanvasViewSyncPanel: () => {},
    updateThemeControls: () => {},
    updateFloatingToolsModeControlState: () => {},
    SIDE_PANEL_FLOATING_TOOLS_MODES: { HIDDEN: 'hidden', SHOWN: 'shown', NONE: 'none' },
    applySidePanelFloatingToolsMode: () => {},
    setThemePreference: () => {}
  });
  vm.runInContext(`${setupFnSource}\nsetupSidePanelSettingsMenu();`, ctx);

  for (const item of [records, sidePanel, doc.querySelector('[data-action="open-window-marker"]')]) {
    menu.hidden = false;
    item.querySelector('span').click();
    assert.equal(menu.hidden, true);
  }
  assert.equal(called, 1);
  assert.equal(panelOpens, 1);
  assert.equal(recordOpens, 1);
  dom.window.close();
});

test('window_marker shares official favicon_cache.js, prewarms FaviconCache before first render, and falls back to official fallbackIcon on error', async () => {
  assert.match(historyHtml, /<script src="favicon_cache\.js" defer><\/script>/);
  assert.match(windowMarkerHtml, /<script src="favicon_cache\.js"><\/script>\s*<script src="window_marker\.js"><\/script>/);

  const cachedDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAEUlEQVR42mP8z8BQD4wKqQoAB2MBATN4W2kAAAAASUVORK5CYII=';
  const localLiveIcon = 'http://localhost:3000/custom.ico';

  const h = createWindowMarkerHarness({
    search: '?mode=workspace',
    initialFavicons: {
      'cached.example.com': cachedDataUrl
    },
    tabs: [
      { id: 1, windowId: 100, index: 0, active: true, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', title: 'Workspace' },
      { id: 2, windowId: 100, index: 1, active: false, url: 'https://cached.example.com/page', title: 'Cached Site' },
      { id: 3, windowId: 100, index: 2, active: false, url: 'https://uncached.example.com/page', title: 'Uncached Site' },
      { id: 4, windowId: 100, index: 3, active: false, url: 'http://localhost:3000/app', favIconUrl: localLiveIcon, title: 'Local Dev' },
      { id: 5, windowId: 100, index: 4, active: false, url: 'chrome://settings', favIconUrl: 'chrome://theme/IDR_SETTINGS_FAVICON', title: 'Settings' }
    ]
  });

  await flushMicrotasks(40);

  // Official memoryCache was warmed from BookmarkFaviconCache before rendering
  assert.equal(h.FaviconCache.memoryCache.get('cached.example.com'), cachedDataUrl);

  const cachedImg = h.document.querySelector('.tab-row[data-tab-id="2"] .cell-icon img');
  const uncachedImg = h.document.querySelector('.tab-row[data-tab-id="3"] .cell-icon img');
  const localImg = h.document.querySelector('.tab-row[data-tab-id="4"] .cell-icon img');
  const internalImg = h.document.querySelector('.tab-row[data-tab-id="5"] .cell-icon img');

  assert.equal(cachedImg.getAttribute('src'), cachedDataUrl);
  assert.equal(uncachedImg.getAttribute('src'), h.fallbackIcon);
  assert.equal(localImg.getAttribute('src'), localLiveIcon);
  // Disallowed chrome://theme icon must NOT be placed in extension DOM img src
  assert.equal(internalImg.getAttribute('src'), h.fallbackIcon);

  // Simulate load error on local custom icon: falls back visibly to official fallbackIcon instead of display:none
  localImg.dispatchEvent(new h.dom.window.Event('error'));
  assert.equal(localImg.getAttribute('src'), h.fallbackIcon);
  assert.notEqual(localImg.style.display, 'none');
});

test('tabs.onActivated updates active row serial highlight in-place without rebuilding DOM or touching other icons', async () => {
  const iconA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR42mP8z8BQDzAOYBQMAwAA1QEBDjR9mQAAAABJRU5ErkJggg==';
  const iconB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR42mNk+M9QDzAOYBQMAwAA8AEB0A0o8gAAAABJRU5ErkJggg==';

  const h = createWindowMarkerHarness({
    search: '?mode=workspace',
    initialFavicons: {
      'alpha.example': iconA,
      'beta.example': iconB
    },
    tabs: [
      { id: 1, windowId: 100, index: 0, active: false, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', title: 'Workspace' },
      { id: 10, windowId: 100, index: 1, active: true, url: 'https://alpha.example/one', title: 'Alpha' },
      { id: 11, windowId: 100, index: 2, active: false, url: 'https://beta.example/two', title: 'Beta' }
    ]
  });

  await flushMicrotasks(40);

  const row10Before = h.document.querySelector('.tab-row[data-tab-id="10"]');
  const row11Before = h.document.querySelector('.tab-row[data-tab-id="11"]');
  const img10Before = row10Before.querySelector('.cell-icon img');
  const img11Before = row11Before.querySelector('.cell-icon img');

  assert.equal(row10Before.querySelector('.tab-serial-cell').style.color, 'var(--accent)');
  assert.equal(row11Before.querySelector('.tab-serial-cell').style.color, 'var(--text-muted)');

  // Activate tab 11 -> serial highlight moves to tab 11, rows & img nodes stay identical objects
  await h.emitTabActivated({ tabId: 11, windowId: 100 });

  const row10After = h.document.querySelector('.tab-row[data-tab-id="10"]');
  const row11After = h.document.querySelector('.tab-row[data-tab-id="11"]');
  const img10After = row10After.querySelector('.cell-icon img');
  const img11After = row11After.querySelector('.cell-icon img');

  assert.strictEqual(row10After, row10Before);
  assert.strictEqual(row11After, row11Before);
  assert.strictEqual(img10After, img10Before);
  assert.strictEqual(img11After, img11Before);
  assert.equal(img10After.getAttribute('src'), iconA);
  assert.equal(img11After.getAttribute('src'), iconB);
  assert.equal(row10After.querySelector('.tab-serial-cell').style.color, 'var(--text-muted)');
  assert.equal(row11After.querySelector('.tab-serial-cell').style.color, 'var(--accent)');

  // Activation in another window is completely ignored
  await h.emitTabActivated({ tabId: 999, windowId: 202 });
  assert.equal(row11After.querySelector('.tab-serial-cell').style.color, 'var(--accent)');
});

test('opening or updating a tab preserves existing rows live img elements without refreshing other icons', async () => {
  const iconA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR42mP8z8BQDzAOYBQMAwAA1QEBDjR9mQAAAABJRU5ErkJggg==';
  const iconNew = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR42mP4z8BQDzAOYBQMAwAA3QEBwU9bSAAAAABJRU5ErkJggg==';

  const h = createWindowMarkerHarness({
    search: '?mode=workspace',
    initialFavicons: {
      'keep.example': iconA,
      'newly-opened.example': iconNew
    },
    tabs: [
      { id: 1, windowId: 100, index: 0, active: true, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', title: 'Workspace' },
      { id: 20, windowId: 100, index: 1, active: false, groupId: 7, url: 'https://keep.example/docs', title: 'Existing Docs' }
    ],
    groups: [
      { id: 7, windowId: 100, title: 'Docs Group', color: 'blue' }
    ]
  });

  await flushMicrotasks(40);

  const img20Before = h.document.querySelector('.tab-row[data-tab-id="20"] .cell-icon img');
  assert.equal(img20Before.getAttribute('src'), iconA);

  // Folding/unfolding group patches visibility in-place without destroying rows or icons
  const groupHeaderBefore = h.document.querySelector('.group-header-row[data-group-id="7"]');
  groupHeaderBefore.click();
  await flushMicrotasks(20);
  const row20Folded = h.document.querySelector('.tab-row[data-tab-id="20"]');
  assert.equal(row20Folded.style.display, 'none');
  assert.strictEqual(row20Folded.querySelector('.cell-icon img'), img20Before);
  groupHeaderBefore.click();
  await flushMicrotasks(20);
  assert.equal(row20Folded.style.display, '');

  // Open another tab -> triggers structural rebuild, but tab 20 preserves its exact <img> node
  await h.emitTabCreated({
    id: 21,
    windowId: 100,
    index: 2,
    active: false,
    groupId: -1,
    url: 'https://newly-opened.example/home',
    title: 'New Tab'
  });

  const img20AfterNewTab = h.document.querySelector('.tab-row[data-tab-id="20"] .cell-icon img');
  const img21AfterNewTab = h.document.querySelector('.tab-row[data-tab-id="21"] .cell-icon img');
  assert.strictEqual(img20AfterNewTab, img20Before);
  assert.equal(img20AfterNewTab.getAttribute('src'), iconA);
  assert.equal(img21AfterNewTab.getAttribute('src'), iconNew);

  // Updating tab 21 title patches in-place without recreating row 20 or row 21 icons
  await h.emitTabUpdated(21, { title: 'New Tab Ready', status: 'complete' }, { title: 'New Tab Ready' });
  assert.strictEqual(h.document.querySelector('.tab-row[data-tab-id="20"] .cell-icon img'), img20Before);
  assert.strictEqual(h.document.querySelector('.tab-row[data-tab-id="21"] .cell-icon img'), img21AfterNewTab);
  assert.equal(h.document.querySelector('.tab-row[data-tab-id="21"] .cell-title').textContent, 'New Tab Ready');

  // Unrelated window event does not alter rendered rows
  await h.emitTabCreated({ id: 99, windowId: 999, url: 'https://other-window.example', title: 'Other Window' }, false);
  assert.equal(h.document.querySelectorAll('.tab-row').length, 2);
});

test('window_marker syncs incoming updateFaviconFromTab messages and backfills live tab.favIconUrl into FaviconCache', async () => {
  const pushDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAEElEQVR42mNk+M8ABYwKqQoABgMBAV9c8tMAAAAASUVORK5CYII=';
  const backfillDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAEklEQVR42mP8z8BQDzAOYBQMAwAA1QEBDjR9mQAAAABJRU5ErkJggg==';

  const h = createWindowMarkerHarness({
    search: '?mode=workspace',
    onSendMessage: async (msg) => {
      if (msg && msg.action === 'canvasFetchFaviconDataUrl' && msg.url === 'https://live-site.example/custom-32.png') {
        return { success: true, dataUrl: backfillDataUrl, meta: { attempted: true, hardFailure: false, errorCode: '' } };
      }
      return { success: false };
    },
    tabs: [
      { id: 1, windowId: 100, index: 0, active: true, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', title: 'Workspace' },
      { id: 30, windowId: 100, index: 1, active: false, url: 'https://pushed-site.example/app', title: 'Pushed Site' },
      { id: 31, windowId: 100, index: 2, active: false, url: 'https://live-site.example/app', favIconUrl: 'https://live-site.example/custom-32.png', title: 'Live Site' }
    ]
  });

  await flushMicrotasks(60);

  // Live tab.favIconUrl was converted and backfilled into BookmarkFaviconCache and applied to DOM
  const liveImg = h.document.querySelector('.tab-row[data-tab-id="31"] .cell-icon img');
  assert.equal(liveImg.getAttribute('src'), 'https://live-site.example/custom-32.png', 'live browser icon stays visible while the shared cache is backfilled');
  assert.equal(h.idbStores.get('favicons').get('live-site.example').dataUrl, backfillDataUrl);

  // Incoming background broadcast updateFaviconFromTab updates matching DOM img & IndexedDB
  await h.emitRuntimeMessage({
    action: 'updateFaviconFromTab',
    url: 'https://pushed-site.example/app',
    favIconUrl: pushDataUrl
  });
  await flushMicrotasks(30);

  const pushedImg = h.document.querySelector('.tab-row[data-tab-id="30"] .cell-icon img');
  assert.equal(pushedImg.getAttribute('src'), pushDataUrl);
  assert.equal(h.idbStores.get('favicons').get('pushed-site.example').dataUrl, pushDataUrl);

  // clearFaviconCache removes domain from IDB/memory and resets matching DOM img to official fallbackIcon
  await h.emitRuntimeMessage({
    action: 'clearFaviconCache',
    url: 'https://pushed-site.example/app'
  });
  await flushMicrotasks(30);
  assert.equal(pushedImg.getAttribute('src'), h.fallbackIcon);
  assert.equal(h.FaviconCache.memoryCache.has('pushed-site.example'), false);
});

test('live tab favicons replace old cached icons and remain correct across refreshes', async () => {
  const oldIcon = 'data:image/png;base64,b2xk';
  const firstIcon = 'data:image/png;base64,b25l';
  const secondIcon = 'data:image/png;base64,dHdv';
  let fetches = 0;
  const h = createWindowMarkerHarness({
    initialFavicons: { 'live.example': oldIcon },
    onSendMessage: async msg => {
      if (msg.action === 'canvasFetchFaviconDataUrl' && msg.url === 'https://live.example/icon.png') {
        return { success: true, dataUrl: ++fetches === 1 ? firstIcon : secondIcon };
      }
      return { success: false };
    },
    tabs: [
      { id: 1, windowId: 100, index: 0, active: true, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace' },
      { id: 2, windowId: 100, index: 1, active: false, url: 'https://live.example/page', favIconUrl: 'https://live.example/icon.png', title: 'Live' }
    ]
  });
  await flushMicrotasks(80);
  const img = h.document.querySelector('.tab-row[data-tab-id="2"] .cell-icon img');
  assert.equal(img.getAttribute('src'), 'https://live.example/icon.png', 'browser tab icon takes precedence over an old cached image');
  assert.equal(h.idbStores.get('favicons').get('live.example').dataUrl, firstIcon);
  const updateImages = vm.runInContext('updateFaviconImages', h.context);
  updateImages('https://live.example/page', oldIcon);
  updateImages('https://live.example/page', firstIcon);
  assert.equal(img.getAttribute('src'), 'https://live.example/icon.png', 'a later cached/provider result cannot overwrite the live tab icon');
  await h.emitTabUpdated(2, { status: 'complete' });
  await flushMicrotasks(50);
  assert.equal(h.idbStores.get('favicons').get('live.example').dataUrl, secondIcon, 'refresh re-fetches even when the favicon URL is unchanged');
  assert.equal(img.getAttribute('src'), 'https://live.example/icon.png');
});

test('favicon cache preserves browser priority against late providers and stale tab events', async () => {
  const h = createWindowMarkerHarness({ tabs: [] });
  await flushMicrotasks(40);
  const cache = h.FaviconCache;
  const browserIcon = 'data:image/png;base64,YnJvd3Nlcg==';
  const oldLive = 'data:image/png;base64,b2xkbGl2ZQ==';
  const latestLive = 'data:image/png;base64,bGF0ZXN0';
  const external = 'data:image/png;base64,ZXh0ZXJuYWw=';
  await cache.save('https://priority.example/page', external, { source: 'external' });
  await cache.save('https://priority.example/page', browserIcon, { source: 'browser' });
  assert.equal(await cache.save('https://priority.example/page', external, { source: 'external' }), browserIcon);
  await cache.save('https://priority.example/page', latestLive, { source: 'live', observedAt: 200 });
  assert.equal(await cache.save('https://priority.example/page', oldLive, { source: 'live', observedAt: 100 }), latestLive);
  assert.equal(await cache.save('https://priority.example/page', external, { source: 'external' }), latestLive);
  assert.equal(h.idbStores.get('favicons').get('priority.example').source, 'live');
  assert.equal(await cache.save('https://priority.example/page', browserIcon, { source: 'browser', refreshOlderLive: true, observedAt: 150 }), latestLive, 'a browser check started before a tab update cannot replace it');
  assert.equal(await cache.save('https://priority.example/page', browserIcon, { source: 'browser', refreshOlderLive: true, observedAt: 300 }), browserIcon, 'a fresh browser check updates an older live cache');
});

test('browser favicon is preferred but the browser default icon falls through to providers', async () => {
  const h = createWindowMarkerHarness({ tabs: [] });
  await flushMicrotasks(40);
  const cache = h.FaviconCache;
  const generic = 'data:image/png;base64,Z2VuZXJpYw==';
  const native = 'data:image/png;base64,bmF0aXZl';
  cache._tryLoadFavicon = async src => ({ dataUrl: src.includes('bcs-favicon-probe.invalid') ? generic : native });
  assert.equal(await cache._loadBrowserCandidate('https://native.example/page'), native);
  cache.browserDefaultPromises.clear();
  cache._tryLoadFavicon = async () => ({ dataUrl: generic });
  assert.equal(await cache._loadBrowserCandidate('https://missing.example/page'), null, 'browser generic icon must not suppress provider fallback');
});

test('a previously cached provider icon is refreshed from the browser on demand', async () => {
  const external = 'data:image/png;base64,ZXh0ZXJuYWw=';
  const native = 'data:image/png;base64,bmF0aXZl';
  const h = createWindowMarkerHarness({ initialFavicons: { 'cached.example': external }, tabs: [] });
  await flushMicrotasks(40);
  await h.FaviconCache.get('https://cached.example/');
  h.FaviconCache._loadBrowserCandidate = async () => native;
  const getFavicon = vm.runInContext('getFaviconUrl', h.context);
  assert.equal(getFavicon('https://cached.example/'), external, 'the existing icon remains visible while the browser is checked');
  await flushMicrotasks(40);
  assert.equal(h.idbStores.get('favicons').get('cached.example').dataUrl, native);
  assert.equal(h.idbStores.get('favicons').get('cached.example').source, 'browser');
});

test('redirected bookmark icons follow the opened page without changing other bookmarks on the same host', async () => {
  const h = createWindowMarkerHarness({ tabs: [] });
  await flushMicrotasks(40);
  const source = 'https://old.example/shop/one', unrelated = 'https://old.example/shop/two';
  const oldIcon = 'data:image/png;base64,b2xk', newIcon = 'data:image/png;base64,bmV3';
  await h.FaviconCache.save(source, oldIcon, { source: 'external' });
  const first = h.document.createElement('img'), second = h.document.createElement('img');
  first.dataset.bookmarkUrl = source; first.src = oldIcon;
  second.dataset.bookmarkUrl = unrelated; second.src = oldIcon;
  h.document.body.append(first, second);
  const incoming = vm.runInContext('handleIncomingTabFaviconUpdate', h.context);
  await incoming('https://new.example/shop/one', newIcon, { sourceUrl: source, observedAt: Date.now() });
  assert.equal(first.src, newIcon, 'original bookmark receives the redirected page icon');
  assert.equal(second.src, oldIcon, 'other URLs on the source domain remain unchanged');
  const getIcon = vm.runInContext('getFaviconUrl', h.context);
  assert.equal(getIcon(source), newIcon);
  h.FaviconCache.redirectIconCache.clear();
  await vm.runInContext('warmupFaviconCache', h.context)([source]);
  assert.equal(getIcon(source), newIcon, 'redirect-specific icon persists after a reload');
  vm.runInContext('updateFaviconImages', h.context)(unrelated, oldIcon);
  assert.equal(first.src, newIcon, 'domain-wide updates do not overwrite the redirect-specific icon');
});

test('attachHyperlinkContextMenu capture click preserves blank, temporary, and permanent-copy hyperlink contexts', async () => {
  const h = createContextMenuHarness({
    tempSections: {
      sec1: { id: 'sec1', label: '1', title: 'Temp Notes', color: '#22c55e', items: [] }
    }
  });
  await flushMicrotasks();

  h.window.CanvasModule.CanvasState = {
    mdNodes: [
      { id: 'md-1', text: '# 前端资料库\n[Blank Link](https://blank-md.example/doc)', color: '4' }
    ]
  };
  h.window.CanvasSidebarDirectory = {
    getMdNodeTitle: (node) => (node && node.id === 'md-1' ? '前端资料库' : '--'),
    clampCardTitle: (s, n = 30) => (s.length > n ? `${s.slice(0, n)}...` : s)
  };

  const workspace = h.document.getElementById('canvasWorkspace');
  workspace.innerHTML = `
    <div id="permanentSection" class="permanent-bookmark-section">
      <div class="permanent-section-title"><h3>书签树</h3></div>
    </div>
    <div id="permanent-section-copy-copyB" class="permanent-bookmark-section permanent-section-copy" data-permanent-section-copy-id="copyB" data-permanent-section-display-index="1">
      <div class="permanent-section-title"><h3>书签树</h3></div>
      <div class="permanent-section-tip"><a id="permCopyLink" href="https://perm-copy.example/doc">Perm Link</a></div>
    </div>
    <div class="temp-canvas-node" data-section-id="sec1">
      <div class="temp-node-description"><a id="tempDescLink" href="https://temp-desc.example/doc">Temp Link</a></div>
    </div>
    <div id="md-1" class="md-canvas-node" data-has-color="true" style="--section-color: #44cf6e;">
      <div class="md-canvas-text"><h3>前端资料库</h3><a id="blankCardLink" href="https://blank-md.example/doc">Blank Link</a></div>
    </div>
    <div id="md-dom-only" class="md-canvas-node">
      <div class="md-canvas-text">## DOM Fallback Card\n<a id="blankDomOnlyLink" href="https://blank-dom.example/doc">DOM Link</a></div>
    </div>
  `;

  h.window.setHyperlinkDefaultOpenMode('new-window');
  h.window.attachHyperlinkContextMenu();

  // 1) Left click hyperlink inside blank Markdown card -> resolves directory title 'md - 前端资料库' + color
  h.document.getElementById('blankCardLink').dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  const blankWinTabs = h.allTabs.get(200);
  assert.match(blankWinTabs[0].url, /window_marker\.html\?mode=workspace$/);
  assert.equal(h.storageState.bookmarkTabSourceLabels[blankWinTabs[1].id].text, 'md - 前端资料库');
  assert.equal(h.storageState.bookmarkTabSourceLabels[blankWinTabs[1].id].color, '#44cf6e');

  // 2) Left click hyperlink inside permanent copy #B -> label starts with '#B - 书签树'
  h.document.getElementById('permCopyLink').dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  const copyWinTabs = h.allTabs.get(201);
  assert.match(copyWinTabs[0].url, /window_marker\.html\?mode=workspace$/);
  assert.equal(h.storageState.bookmarkTabSourceLabels[copyWinTabs[1].id].text, '#B - 书签树');

  // 3) Left click hyperlink inside temporary card note -> label '1 - Temp Notes'
  h.document.getElementById('tempDescLink').dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  const tempWinTabs = h.allTabs.get(202);
  assert.equal(h.storageState.bookmarkTabSourceLabels[tempWinTabs[1].id].text, '1 - Temp Notes');

  // 4) DOM-only blank card without CanvasState entry falls back to first line text
  h.document.getElementById('blankDomOnlyLink').dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  const domBlankTabs = h.allTabs.get(203);
  assert.equal(h.storageState.bookmarkTabSourceLabels[domBlankTabs[1].id].text, 'md - DOM Fallback Card');
});

test('single same-window opens write bookmarkTabSourceLabels only when window has active marker page', async () => {
  const permContext = { treeType: 'permanent', nodeId: 'bm1' };
  const tempContext = { treeType: 'temporary', sectionId: 'sec1' };
  const blankHyperlinkContext = { treeType: 'blank', isHyperlink: true };

  // A. Window 10 has NO window_marker tab -> zero source labels written
  const unmarked = createContextMenuHarness({
    tabsByWindow: {
      10: [{ id: 101, windowId: 10, index: 0, pinned: false, url: 'https://example.com', active: true }]
    },
    tempSections: {
      sec1: { id: 'sec1', label: '2', title: 'Research', color: '#f97316', items: [] }
    }
  });
  await flushMicrotasks();
  await unmarked.window.openBookmarkNewTab('https://no-marker-1.example', { context: tempContext });
  await unmarked.window.openInSpecificTabGroup('https://no-marker-2.example', { context: tempContext });
  await unmarked.window.openInScopedTabGroup('https://no-marker-3.example', { context: tempContext });
  await unmarked.window.openHyperlinkNewTab('https://no-marker-4.example', { context: blankHyperlinkContext });
  await unmarked.window.openHyperlinkInSpecificTabGroup('https://no-marker-5.example', { context: blankHyperlinkContext });
  assert.equal(unmarked.storageState.bookmarkTabSourceLabels, undefined);

  // B. Window 10 HAS workspace marker -> all single same-window paths attach source labels
  const marked = createContextMenuHarness({
    tabsByWindow: {
      10: [
        { id: 100, windowId: 10, index: 0, pinned: false, url: 'chrome-extension://ext123/history_html/window_marker.html?mode=workspace', active: false },
        { id: 101, windowId: 10, index: 1, pinned: false, url: 'https://example.com', active: true }
      ]
    },
    tempSections: {
      sec1: { id: 'sec1', label: '2', title: 'Research', color: '#f97316', items: [] }
    }
  });
  await flushMicrotasks();

  marked.window.CanvasModule.CanvasState = {
    mdNodes: [
      { id: 'md-1', text: 'API 设计笔记', color: '6' }
    ]
  };
  const blankCardHyperlinkContext = { treeType: 'blank', mdNodeId: 'md-1', isHyperlink: true };

  marked.dom.window.document.body.insertAdjacentHTML(
    'beforeend',
    '<div id="permanentSection" class="permanent-bookmark-section"><div class="permanent-section-title"><h3>书签树</h3></div></div>'
  );

  await marked.window.openBookmarkNewTab('https://marked-new-tab.example', { context: tempContext });
  await marked.window.openInSpecificTabGroup('https://marked-group-1.example', { context: tempContext });
  // Reused specific group also attaches source label
  await marked.window.openInSpecificTabGroup('https://marked-group-2.example', { context: permContext });
  await marked.window.openInScopedTabGroup('https://marked-scoped-1.example', { context: tempContext });
  // Reused scoped group also attaches source label
  await marked.window.openInScopedTabGroup('https://marked-scoped-2.example', { context: tempContext });
  await marked.window.openHyperlinkNewTab('https://marked-link-1.example', { context: blankHyperlinkContext });
  await marked.window.openHyperlinkInSpecificTabGroup('https://marked-link-2.example', { context: tempContext });
  await marked.window.openHyperlinkInSpecificTabGroup('https://marked-link-3.example', { context: blankHyperlinkContext });
  await marked.window.openHyperlinkNewTab('https://marked-link-blank-card.example', { context: blankCardHyperlinkContext });

  const labels = marked.storageState.bookmarkTabSourceLabels;
  const win10Tabs = marked.allTabs.get(10);
  const labelForUrl = (u) => {
    const t = win10Tabs.find((x) => x.url === u);
    assert.ok(t, `missing tab for ${u}`);
    return labels[t.id];
  };

  assert.equal(labelForUrl('https://marked-new-tab.example').text, '2 - Research');
  assert.equal(labelForUrl('https://marked-group-1.example').text, '2 - Research');
  assert.equal(labelForUrl('https://marked-group-2.example').text, '#A - 书签树 (永久栏目)');
  assert.equal(labelForUrl('https://marked-scoped-1.example').text, '2 - Research');
  assert.equal(labelForUrl('https://marked-scoped-2.example').text, '2 - Research');
  assert.equal(labels[win10Tabs.find((x) => x.url === 'https://marked-link-1.example').id], undefined);
  assert.equal(labelForUrl('https://marked-link-2.example').text, '2 - Research');
  assert.equal(labels[win10Tabs.find((x) => x.url === 'https://marked-link-3.example').id], undefined);
  assert.equal(labelForUrl('https://marked-link-blank-card.example').text, 'md - API 设计笔记');
  assert.equal(labelForUrl('https://marked-link-blank-card.example').color, '#a882ff');

  // Verify openHyperlinkInSpecificWindow leaves detached links unlabeled while recording blank-card and temp-card sources
  await marked.window.openHyperlinkInSpecificWindow('https://same-win-blank.example', {
    context: blankHyperlinkContext
  });
  await marked.window.openHyperlinkInSpecificWindow('https://same-win-temp.example', {
    context: tempContext
  });
  await marked.window.openHyperlinkInSpecificWindow('https://same-win-md-card.example', {
    context: blankCardHyperlinkContext
  });
  const hyperlinkWinTabs = marked.allTabs.get(200);
  const blankSameWinTab = hyperlinkWinTabs.find((x) => (x.url || x.pendingUrl) === 'https://same-win-blank.example');
  const tempSameWinTab = hyperlinkWinTabs.find((x) => (x.url || x.pendingUrl) === 'https://same-win-temp.example');
  const mdSameWinTab = hyperlinkWinTabs.find((x) => (x.url || x.pendingUrl) === 'https://same-win-md-card.example');
  assert.ok(blankSameWinTab && tempSameWinTab && mdSameWinTab);
  assert.equal(marked.storageState.bookmarkTabSourceLabels[blankSameWinTab.id], undefined);
  assert.equal(marked.storageState.bookmarkTabSourceLabels[tempSameWinTab.id].text, '2 - Research');
  assert.equal(marked.storageState.bookmarkTabSourceLabels[mdSameWinTab.id].text, 'md - API 设计笔记');

  // Verify history.js and bookmark_canvas_module.js dispatchers forward context
  assert.match(historyJs, /openInSpecificTabGroup\(url,\s*\{\s*context:\s*contextInfo\s*\}\)/);
  assert.match(historyJs, /openBookmarkNewTab\(url,\s*\{\s*context:\s*contextInfo\s*\}\)/);
  const canvasModuleJs = fs.readFileSync(path.join(ROOT_DIR, 'bookmark_canvas_module.js'), 'utf8');
  assert.match(canvasModuleJs, /openInSpecificTabGroup\(url,\s*\{\s*context:\s*scopedContext\s*\}\)/);
  assert.match(canvasModuleJs, /openBookmarkNewTab\(url,\s*\{\s*context:\s*scopedContext\s*\}\)/);
});

test('window_marker.js hides source column in hyperlink same-window mode until a card source exists', async () => {
  const h = createWindowMarkerHarness({
    search: '?t=1&type=hyperlink&mode=same-window',
    lang: 'zh_CN',
    tabs: [
      { id: 1, windowId: 100, index: 0, pinned: false, active: false, url: 'chrome-extension://ext123/history_html/window_marker.html?t=1&type=hyperlink&mode=same-window', title: '超链接 1' },
      { id: 2, windowId: 100, index: 1, pinned: false, active: true, url: 'https://blank-link.example', title: 'Blank Link' }
    ]
  });
  await flushMicrotasks();

  assert.equal(h.document.getElementById('thSource').style.display, 'none');

  await h.emitStorageChange({
    bookmarkTabSourceLabels: {
      2: { text: '1 - Temp Notes', color: '#22c55e' }
    }
  });
  assert.equal(h.document.getElementById('thSource').style.display, '');
  assert.equal(h.document.querySelector('.tab-row[data-tab-id="2"] .cell-source').textContent, '1 - Temp Notes');
});
