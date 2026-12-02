// MV3-safe: external script only, no inline code
(function () {
  const urlParams = new URLSearchParams(location.search);
  const t = urlParams.get('t') || '';
  const type = urlParams.get('type') || '';
  const lt = urlParams.get('lt') || '';
  const sid = urlParams.get('sid') || '';
  const nid = urlParams.get('nid') || '';
  const mode = urlParams.get('mode') || '';
  const isHyperlink = type === 'hyperlink';

  const DEFAULT_EXTENSION_ICON = '../icons/icon16.png';

  function getOfficialFallbackIcon() {
    if (typeof fallbackIcon === 'string' && fallbackIcon) {
      return fallbackIcon;
    }
    return DEFAULT_EXTENSION_ICON;
  }

  function isStoredDataUrl(src) {
    if (typeof src !== 'string' || !src) return false;
    if (typeof FaviconCache !== 'undefined' && typeof FaviconCache.isStoredFaviconData === 'function') {
      return FaviconCache.isStoredFaviconData(src);
    }
    return src.startsWith('data:image/');
  }

  function isSafeDirectIconUrl(src) {
    if (typeof src !== 'string') return false;
    const trimmed = src.trim();
    if (!trimmed) return false;
    return /^(?:data:image\/|https?:\/\/|chrome-extension:\/\/)/i.test(trimmed);
  }

  function buildBrowserFaviconUrl(url) {
    if (!url) return '';
    try {
      return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`);
    } catch (_) {
      return '';
    }
  }

  function syncFaviconLanguageState(currentLanguage) {
    try {
      if (typeof window !== 'undefined') {
        window.__bookmarkCanvasCurrentLang = currentLanguage || '';
      }
    } catch (_) {}
  }

  async function prewarmFavicons(urls) {
    const list = Array.isArray(urls) ? urls.filter(Boolean) : [];
    if (list.length === 0) return;
    try {
      if (typeof warmupFaviconCache === 'function') {
        await warmupFaviconCache(list);
      }
    } catch (_) {}
  }

  async function backfillLiveTabFavicon(tab, effectiveUrl) {
    if (!tab || !effectiveUrl || typeof FaviconCache === 'undefined') return false;
    if (typeof FaviconCache.isInvalidUrl === 'function' && FaviconCache.isInvalidUrl(effectiveUrl)) {
      return false;
    }
    const liveFavIconUrl = typeof tab.favIconUrl === 'string' ? tab.favIconUrl.trim() : '';
    if (!liveFavIconUrl || !isSafeDirectIconUrl(liveFavIconUrl) || failedIconSrcs.has(liveFavIconUrl)) {
      return false;
    }
    const dedupeKey = `${tab.id != null ? tab.id : ''}|${effectiveUrl}|${liveFavIconUrl}`;
    if (backfilledTabFaviconKeys.has(dedupeKey)) {
      return false;
    }
    if (backfilledTabFaviconKeys.size >= 500) {
      backfilledTabFaviconKeys.clear();
    }
    backfilledTabFaviconKeys.add(dedupeKey);

    try {
      if (isStoredDataUrl(liveFavIconUrl)) {
        if (typeof handleIncomingTabFaviconUpdate === 'function') {
          return await handleIncomingTabFaviconUpdate(effectiveUrl, liveFavIconUrl);
        }
        return false;
      }
      if (/^https?:\/\//i.test(liveFavIconUrl) && typeof FaviconCache.get === 'function') {
        const existing = await FaviconCache.get(effectiveUrl);
        const needsBackfill = !existing || existing === 'failed' || existing === getOfficialFallbackIcon();
        if (!needsBackfill) return false;
        if (typeof FaviconCache._fetchImageAsDataUrl === 'function') {
          const result = await FaviconCache._fetchImageAsDataUrl(liveFavIconUrl, 16, { speedFirst: true });
          if (result && isStoredDataUrl(result.dataUrl) && typeof handleIncomingTabFaviconUpdate === 'function') {
            return await handleIncomingTabFaviconUpdate(effectiveUrl, result.dataUrl);
          }
        }
      }
    } catch (_) {}
    return false;
  }

  function resolveTabIconSrc(tab, effectiveUrl) {
    const officialFallback = getOfficialFallbackIcon();
    if (!effectiveUrl) return officialFallback;

    const liveFavIconUrl = tab && typeof tab.favIconUrl === 'string' ? tab.favIconUrl.trim() : '';
    const usableLiveFavicon = isSafeDirectIconUrl(liveFavIconUrl) && !failedIconSrcs.has(liveFavIconUrl)
      ? liveFavIconUrl
      : '';

    const hasSharedCache = typeof FaviconCache !== 'undefined' && typeof getFaviconUrl === 'function';
    if (hasSharedCache && !FaviconCache.isInvalidUrl(effectiveUrl)) {
      const resolved = getFaviconUrl(effectiveUrl);
      if (resolved && resolved !== officialFallback && !failedIconSrcs.has(resolved)) {
        return resolved;
      }
      if (usableLiveFavicon) {
        backfillLiveTabFavicon(tab, effectiveUrl);
        return usableLiveFavicon;
      }
      return officialFallback;
    }

    // 本地/内网或 chrome:// 等特殊页面不走外网探测：优先标签页实时图标，其次浏览器原生 /_favicon/
    if (usableLiveFavicon) {
      return usableLiveFavicon;
    }
    if (/^https?:\/\//i.test(effectiveUrl)) {
      const nativeUrl = buildBrowserFaviconUrl(effectiveUrl);
      if (nativeUrl && !failedIconSrcs.has(nativeUrl)) {
        return nativeUrl;
      }
    }
    return officialFallback;
  }

  const MARKER_PREFIXES_TO_STRIP = [
    'same window exclusive group',
    'same-window-exclusive-group',
    'same window',
    'same-window',
    'exclusive window',
    'batch window',
    'batch-window',
    'tab manager',
    'hyperlink',
    '同窗专属组',
    '同一窗口',
    '专属窗口',
    '批量窗口',
    '网页管理',
    '超链接'
  ];

  // Helper to get translated prefix based on type/mode
  function getModePrefix(currentLang) {
    const isZh = currentLang === 'zh_CN';
    if (isHyperlink) {
      return isZh ? '超链接' : 'Hyperlink';
    }
    if (mode === 'same-window') {
      return isZh ? '同一窗口' : 'Same Window';
    }
    if (mode === 'same-window-specific-group') {
      return isZh ? '同窗专属组' : 'Same Window Exclusive Group';
    }
    if (mode === 'scoped-window') {
      return isZh ? '专属窗口' : 'Exclusive Window';
    }
    if (mode === 'batch-window') {
      return isZh ? '批量窗口' : 'Batch Window';
    }
    if (mode === 'workspace') {
      return isZh ? '网页管理' : 'Tab Manager';
    }
    return '';
  }

  function formatMarkerDisplayTitle(rawTitle, currentLang) {
    const cleanT = String(rawTitle || '').trim();
    const prefix = getModePrefix(currentLang);
    let strippedT = cleanT;
    for (const p of MARKER_PREFIXES_TO_STRIP) {
      if (strippedT.toLowerCase().startsWith(p)) {
        strippedT = strippedT.slice(p.length).replace(/^[-—\s]+/, '');
        break;
      }
    }
    if (prefix) {
      return strippedT ? `${prefix} ${strippedT}` : prefix;
    }
    return cleanT;
  }

  // 1. 立即执行：同步设置网页 Tab 标题，防止白屏或闪烁默认文件名
  function updateTabTitle(currentLang) {
    const displayTitle = formatMarkerDisplayTitle(t, currentLang);
    if (displayTitle) {
      document.title = displayTitle;
    }
  }

  // 立即用默认语言初始化网页标题，防止白屏或闪烁默认文件名
  const initialLang = (function () {
    try {
      const ui = (chrome?.i18n?.getUILanguage?.() || navigator.language || '').toLowerCase();
      return ui.startsWith('zh') ? 'zh_CN' : 'en';
    } catch (_) { }
    try {
      const ui = (navigator.language || '').toLowerCase();
      return ui.startsWith('zh') ? 'zh_CN' : 'en';
    } catch (_) { }
    return 'en';
  })();
  updateTabTitle(initialLang);

  // 翻译字典
  const i18n = {
    zh_CN: {
      brand: '工作区监视器',
      modeSameWindow: '同一窗口',
      modeSameWindowSpecificGroup: '同窗专属组',
      modeScopedWindow: '专属窗口',
      modeBatchWindow: '批量窗口',
      modeWorkspace: '网页管理',
      metaWorkspace: '工作区 / 窗口 ID',
      metaTarget: '归属卡片 / 栏目',
      metaWindowCount: '工作区窗口总数',
      metaFolder: '关联目录 ID',
      activeTabs: '当前窗口标签页',
      associatedBookmarks: '关联文件夹书签',
      emptyTabs: '此窗口内没有其他标签页',
      emptyBookmarks: '关联目录无书签',
      loadingBookmarks: '正在加载关联书签...',
      colStatus: '序号',
      colIcon: '图标',
      colTitle: '标题',
      colDomain: '域名',
      colSource: '初始来源',
      colAction: '操作',
      colBookmarkTitle: '书签标题',
      actionFocus: '跳转到标签页',
      actionClose: '关闭标签页',
      actionOpen: '打开书签',
      actionCloseGroup: '关闭标签组',
      actionDrag: '按住拖动调整顺序',
      selectAll: '全选',
      selectGroup: '选择此标签组',
      selectTab: '选择此标签页',
      enterSelectMode: '勾选',
      cancelSelectMode: '取消',
      selectedCount: '已选 {count} 项',
      deleteSelected: '删除所选',
      confirmCloseSelected: '确定要关闭选中的 {count} 个标签页吗？',
      groupDropHint: '松手并入此组',
      dragMovingTabs: '移动 {count} 项',
      dragMovingGroup: '移动「{title}」({count} 项)',
      dragJoinGroup: '并入「{title}」({count} 项)',
      dragDropEndUngrouped: '拖到此处：移出分组并放到末尾',
      dragDropEnd: '拖到此处：放到列表末尾',
      ungrouped: '无分组标签页',
      typeHyperlink: '超链接组',
      typeTemp: '临时分栏',
      typePerm: '永久栏目',
      workspaceTitle: '工作区',
      tabGroupPrefix: '标签组: ',
      langToggleText: 'EN' // 界面当前显示“中文”，按钮显示“EN”以供切换
    },
    en: {
      brand: 'Workspace Monitor',
      modeSameWindow: 'Same Window',
      modeSameWindowSpecificGroup: 'Same Window Exclusive Group',
      modeScopedWindow: 'Exclusive Window',
      modeBatchWindow: 'Batch Window',
      modeWorkspace: 'Tab Manager',
      metaWorkspace: 'Workspace / Window ID',
      metaTarget: 'Target Card / Column',
      metaWindowCount: 'Total Windows',
      metaFolder: 'Folder ID',
      activeTabs: 'Tabs in Current Window',
      associatedBookmarks: 'Associated Bookmarks',
      emptyTabs: 'No other tabs open in this window',
      emptyBookmarks: 'No bookmarks in this folder',
      loadingBookmarks: 'Loading associated bookmarks...',
      colStatus: 'No.',
      colIcon: 'Icon',
      colTitle: 'Title',
      colDomain: 'Domain',
      colSource: 'Initial Source',
      colAction: 'Action',
      colBookmarkTitle: 'Bookmark Title',
      actionFocus: 'Jump to Tab',
      actionClose: 'Close Tab',
      actionOpen: 'Open Bookmark',
      actionCloseGroup: 'Close Tab Group',
      actionDrag: 'Drag to reorder',
      selectAll: 'Select All',
      selectGroup: 'Select Tab Group',
      selectTab: 'Select Tab',
      enterSelectMode: 'Select',
      cancelSelectMode: 'Cancel',
      selectedCount: '{count} selected',
      deleteSelected: 'Close Selected',
      confirmCloseSelected: 'Close {count} selected tabs?',
      groupDropHint: 'Drop to join',
      dragMovingTabs: 'Move {count} item(s)',
      dragMovingGroup: 'Move "{title}" ({count})',
      dragJoinGroup: 'Join "{title}" ({count})',
      dragDropEndUngrouped: 'Drop here to ungroup at end',
      dragDropEnd: 'Drop here to place at end',
      ungrouped: 'Ungrouped Tabs',
      typeHyperlink: 'Hyperlink Group',
      typeTemp: 'Temporary Section',
      typePerm: 'Permanent Column',
      workspaceTitle: 'Workspace',
      tabGroupPrefix: 'Tab groups: ',
      langToggleText: '中文' // 界面当前显示“英文”，按钮显示“中文”以供切换
    }
  };

  let currentWindowId = null;
  let collapsedGroups = new Set(); // 记录用户折叠的 Tab 组 ID
  let currentWindowTabs = []; // 缓存当前窗口的标签页
  let currentWindowGroups = []; // 缓存当前窗口的标签组
  let isSelectMode = false; // 默认不展示勾选列，点击「勾选」进入多选模式后再展示
  let selectedTabIds = new Set(); // 记录勾选的标签页 ID（刷新列表时保持勾选状态）
  let currentTableTotalCols = 6; // 包含勾选列在内的总列数，供同步 #dragEndDropZone colspan 使用
  let lastTabSourceLabels = {}; // 缓存最近一次读取的来源映射，折叠组重渲染时不丢失来源列
  let lastRenderedStructureKey = '';
  let refreshCoalesceTimer = null;
  let refreshInFlightPromise = null;
  let pendingRefreshQueued = false;
  const failedIconSrcs = new Set();
  const backfilledTabFaviconKeys = new Set();
  let dragSession = null; // 当前指针拖拽会话
  let isApplyingDropMove = false;
  let pendingRefreshAfterDrag = false;
  let suppressedClickRow = null;
  let suppressRowClickUntil = 0;
  const DRAG_DISTANCE_THRESHOLD = 6;

  function markSuppressedClickRow(rowEl) {
    suppressedClickRow = rowEl || null;
    suppressRowClickUntil = Date.now() + 300;
  }

  function shouldSuppressRowClick(rowEl) {
    if (suppressedClickRow && rowEl === suppressedClickRow && Date.now() < suppressRowClickUntil) {
      suppressedClickRow = null;
      suppressRowClickUntil = 0;
      return true;
    }
    if (Date.now() >= suppressRowClickUntil) {
      suppressedClickRow = null;
    }
    return false;
  }
  let lang = 'zh_CN';
  let t_str = i18n.zh_CN;
  let currentActiveTheme = 'dark';
  let currentThemePreference = 'dark';
  let themeMediaQuery = null;

  function normalizeThemePreference(value) {
    return value === 'light' || value === 'system' ? value : 'dark';
  }

  function getSystemThemePreference() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    } catch (_) {
      return 'dark';
    }
  }

  function resolveThemePreference(preference) {
    const normalized = normalizeThemePreference(preference);
    return normalized === 'system' ? getSystemThemePreference() : normalized;
  }

  function watchSystemThemeChanges() {
    if (themeMediaQuery || !window.matchMedia) return;
    try {
      themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => {
        if (currentThemePreference === 'system') applyTheme('system');
      };
      if (themeMediaQuery.addEventListener) themeMediaQuery.addEventListener('change', onChange);
      else if (themeMediaQuery.addListener) themeMediaQuery.addListener(onChange);
    } catch (_) { }
  }

  // 2. 自动检测并应用语言和主题
  async function initLanguageAndTheme() {
    // 首先检查本页面是否有手动修改过主题的本地记忆
    const localOverride = localStorage.getItem('marker_theme_override');

    try {
      if (chrome && chrome.storage && chrome.storage.local) {
        const data = await chrome.storage.local.get(['preferredLang', 'currentTheme', 'themePreference']);
        if (data.preferredLang === 'zh_CN' || data.preferredLang === 'en') {
          lang = data.preferredLang;
        } else {
          lang = (function () {
            try {
              const ui = (chrome?.i18n?.getUILanguage?.() || '').toLowerCase();
              return ui.startsWith('zh') ? 'zh_CN' : 'en';
            } catch (_) { }
            return 'en';
          })();
        }
        const localPreference = localStorage.getItem('themePreference');
        const storedPreference = localPreference === 'dark' || localPreference === 'light' || localPreference === 'system'
          ? localPreference
          : (data.themePreference === 'dark' || data.themePreference === 'light' || data.themePreference === 'system'
            ? data.themePreference
            : normalizeThemePreference(data.currentTheme));
        currentThemePreference = localOverride ? normalizeThemePreference(localOverride) : storedPreference;
      } else {
        const localLang = localStorage.getItem('preferredLang');
        if (localLang === 'zh_CN' || localLang === 'en') {
          lang = localLang;
        } else {
          lang = (function () {
            try {
              const ui = (navigator.language || '').toLowerCase();
              return ui.startsWith('zh') ? 'zh_CN' : 'en';
            } catch (_) { }
            return 'en';
          })();
        }

        const localTheme = localStorage.getItem('themePreference');
        currentThemePreference = localOverride
          ? normalizeThemePreference(localOverride)
          : normalizeThemePreference(localTheme);
      }
    } catch (_) {
      lang = (function () {
        try {
          const ui = (navigator.language || '').toLowerCase();
          return ui.startsWith('zh') ? 'zh_CN' : 'en';
        } catch (_) { }
        return 'en';
      })();
      currentThemePreference = normalizeThemePreference(localOverride || 'dark');
    }

    watchSystemThemeChanges();
    applyTheme(currentThemePreference);
    syncFaviconLanguageState(lang);
    t_str = i18n[lang] || i18n.zh_CN;
    updateStaticLabels();
    updateTabTitle(lang);
    updateThemeIcon();
  }

  function applyTheme(theme) {
    const targetTheme = resolveThemePreference(theme);
    currentThemePreference = normalizeThemePreference(theme);
    currentActiveTheme = targetTheme;
    if (targetTheme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    updateThemeIcon();
  }

  function updateThemeIcon() {
    const iconEl = document.getElementById('themeIcon');
    if (!iconEl) return;
    if (currentActiveTheme === 'dark') {
      // 当前是深色，图标显示太阳（点击切为浅色）
      iconEl.className = 'fas fa-sun';
    } else {
      // 当前是浅色，图标显示月亮（点击切为深色）
      iconEl.className = 'fas fa-moon';
    }
  }

  // 3. 填充多语言静态标签
  function updateStaticLabels() {
    let dynamicBrand = t_str.brand;
    if (mode === 'same-window') {
      dynamicBrand = t_str.modeSameWindow;
    } else if (mode === 'same-window-specific-group') {
      dynamicBrand = t_str.modeSameWindowSpecificGroup;
    } else if (mode === 'scoped-window') {
      dynamicBrand = t_str.modeScopedWindow;
    } else if (mode === 'batch-window') {
      dynamicBrand = t_str.modeBatchWindow;
    } else if (mode === 'workspace') {
      dynamicBrand = t_str.modeWorkspace;
    }

    const elMap = {
      'brandTitle': dynamicBrand,
      'lblActiveTabs': t_str.activeTabs,
      'lblAssociatedBookmarks': t_str.associatedBookmarks,
      'txtLangToggle': t_str.langToggleText,
      'thStatus': t_str.colStatus,
      'thIcon': t_str.colIcon,
      'thTitle': t_str.colTitle,
      'thDomain': t_str.colDomain,
      'thSource': t_str.colSource,
      'thAction': t_str.colAction,
      'thBkIcon': t_str.colIcon,
      'thBkTitle': t_str.colBookmarkTitle,
      'thBkDomain': t_str.colDomain,
      'thBkAction': t_str.colAction
    };

    for (const [id, text] of Object.entries(elMap)) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }

    const lblSelectAll = document.getElementById('lblSelectAll');
    if (lblSelectAll) lblSelectAll.title = t_str.selectAll;
    const selectAllCb = document.getElementById('selectAllCheckbox');
    if (selectAllCb) selectAllCb.setAttribute('aria-label', t_str.selectAll);

    if (typeof syncSelectionUI === 'function') {
      syncSelectionUI();
    }
  }

  // 4. DOM 初始化
  function initUI() {
    const metaNameEl = document.getElementById('metaName');
    const btnLangToggle = document.getElementById('btnLangToggle');
    const btnThemeToggle = document.getElementById('btnThemeToggle');

    // 填充窗口 ID
    if (metaNameEl) {
      const windowIdText = formatMarkerDisplayTitle(t, lang) || t_str.workspaceTitle;
      metaNameEl.textContent = `ID: ${windowIdText}`;
    }

    // 绑定右上角中英文切换
    if (btnLangToggle) {
      // 移除可能存在的旧监听器
      const newBtn = btnLangToggle.cloneNode(true);
      btnLangToggle.parentNode.replaceChild(newBtn, btnLangToggle);
      newBtn.addEventListener('click', async () => {
        const newLang = lang === 'zh_CN' ? 'en' : 'zh_CN';
        if (chrome && chrome.storage && chrome.storage.local) {
          await chrome.storage.local.set({ preferredLang: newLang });
        } else {
          localStorage.setItem('preferredLang', newLang);
          // 手动触发模拟
          lang = newLang;
          syncFaviconLanguageState(lang);
          t_str = i18n[lang] || i18n.zh_CN;
          updateStaticLabels();
          initUI();
          refreshTabsList();
        }
      });
    }

    // 绑定右上角深色/浅色切换（仅控制本页面主题，并保存手动设置记忆）
    if (btnThemeToggle) {
      const newBtn = btnThemeToggle.cloneNode(true);
      btnThemeToggle.parentNode.replaceChild(newBtn, btnThemeToggle);
      newBtn.addEventListener('click', () => {
        const newTheme = currentActiveTheme === 'dark' ? 'light' : 'dark';
        localStorage.setItem('marker_theme_override', newTheme);
        applyTheme(newTheme);
      });
    }
  }

  function callChromeApi(apiObj, methodName, ...args) {
    return new Promise(resolve => {
      const fn = apiObj && apiObj[methodName];
      if (typeof fn !== 'function') {
        resolve(undefined);
        return;
      }
      let settled = false;
      const done = (res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      try {
        const ret = fn.apply(apiObj, [...args, done]);
        if (ret && typeof ret.then === 'function') {
          ret.then(done, () => done(undefined));
        }
      } catch (_) {
        done(undefined);
      }
    });
  }

  async function queryWindowTabs() {
    if (currentWindowId === null) return [];
    const tabs = await callChromeApi(chrome && chrome.tabs, 'query', { windowId: currentWindowId });
    return Array.isArray(tabs) ? [...tabs].sort((a, b) => a.index - b.index) : [];
  }

  function getGroupTabAnalysis(tabs, movingSet) {
    const visibleTabs = getVisibleOtherTabs(tabs).sort((a, b) => a.index - b.index);
    const groupMembersMap = new Map();
    visibleTabs.forEach(tab => {
      const gid = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (!gid) return;
      const list = groupMembersMap.get(gid) || [];
      list.push(tab);
      groupMembersMap.set(gid, list);
    });

    const completeGroupIds = new Set();
    groupMembersMap.forEach((members, gid) => {
      if (members.length > 0 && members.every(t => movingSet.has(t.id))) {
        completeGroupIds.add(gid);
      }
    });

    const partialTabIds = [];
    let hasAnyGrouped = false;
    visibleTabs.forEach(tab => {
      if (!movingSet.has(tab.id)) return;
      const gid = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (gid) {
        hasAnyGrouped = true;
        if (!tab.pinned && !completeGroupIds.has(gid)) {
          partialTabIds.push(tab.id);
        }
      }
    });

    return { groupMembersMap, completeGroupIds, partialTabIds, hasAnyGrouped };
  }

  function buildMoveUnits(freshTabs, movingSet, completeGroupIds, pinnedOnly = false) {
    const units = [];
    const seenCompleteGroups = new Set();
    const sorted = [...freshTabs].sort((a, b) => a.index - b.index);

    sorted.forEach(tab => {
      if (!movingSet.has(tab.id)) return;
      if (Boolean(tab.pinned) !== Boolean(pinnedOnly)) return;

      const gid = (!pinnedOnly && tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (gid && completeGroupIds && completeGroupIds.has(gid)) {
        if (seenCompleteGroups.has(gid)) return;
        seenCompleteGroups.add(gid);
        const groupTabs = sorted.filter(t => t.groupId === gid && !t.pinned);
        if (groupTabs.length > 0) {
          units.push({
            kind: 'group',
            groupId: gid,
            tabIds: groupTabs.map(t => t.id),
            startIndex: groupTabs[0].index,
            length: groupTabs.length
          });
          return;
        }
      }

      units.push({
        kind: 'tab',
        tabId: tab.id,
        startIndex: tab.index,
        length: 1
      });
    });

    return units;
  }

  async function moveUnitsToRawIndex(totalTabs, units, rawTargetIndex) {
    if (!Array.isArray(units) || units.length === 0) return;

    const beforeUnits = units.filter(u => u.startIndex < rawTargetIndex);
    const afterUnits = units.filter(u => u.startIndex >= rawTargetIndex);

    const dispatchUnitMove = async (unit, dest) => {
      const apiIndex = (dest >= totalTabs - unit.length) ? -1 : dest;
      if (unit.kind === 'group') {
        if (chrome && chrome.tabGroups && typeof chrome.tabGroups.move === 'function') {
          await callChromeApi(chrome.tabGroups, 'move', unit.groupId, { index: apiIndex });
        } else {
          await callChromeApi(chrome && chrome.tabs, 'move', unit.tabIds, { index: apiIndex });
        }
      } else {
        await callChromeApi(chrome && chrome.tabs, 'move', unit.tabId, { index: apiIndex });
      }
    };

    let cursorBefore = rawTargetIndex;
    for (let i = beforeUnits.length - 1; i >= 0; i--) {
      const unit = beforeUnits[i];
      const dest = cursorBefore - unit.length;
      if (dest !== unit.startIndex) {
        await dispatchUnitMove(unit, dest);
      }
      cursorBefore = dest;
    }

    let cursorAfter = rawTargetIndex;
    for (let i = 0; i < afterUnits.length; i++) {
      const unit = afterUnits[i];
      const dest = cursorAfter;
      if (dest !== unit.startIndex) {
        await dispatchUnitMove(unit, dest);
      }
      cursorAfter += unit.length;
    }
  }

  async function executeDropReorder(movingTabIds, dropTarget) {
    if (!Array.isArray(movingTabIds) || movingTabIds.length === 0 || !dropTarget) return;
    isApplyingDropMove = true;
    try {
      const freshInitial = await queryWindowTabs();
      const movingSet = new Set(movingTabIds);
      const movingTabs = freshInitial.filter(t => movingSet.has(t.id) && !getTabEffectiveUrl(t).includes('window_marker.html'));
      if (movingTabs.length === 0) return;

      const unpinnedMovingTabs = movingTabs.filter(t => !t.pinned);
      const pinnedMovingTabs = movingTabs.filter(t => t.pinned);

      if (unpinnedMovingTabs.length === 0) {
        if (dropTarget.targetGroupId !== null || dropTarget.kind !== 'tab') return;
        const pinnedCount = freshInitial.filter(t => t.pinned).length;
        const anchorTab = freshInitial.find(t => t.id === dropTarget.tabId);
        if (!anchorTab || !anchorTab.pinned) return;
        const rawPinnedIdx = Math.max(0, Math.min(dropTarget.position === 'after' ? anchorTab.index + 1 : anchorTab.index, pinnedCount));
        const pinnedSet = new Set(pinnedMovingTabs.map(t => t.id));
        const units = buildMoveUnits(freshInitial, pinnedSet, null, true);
        await moveUnitsToRawIndex(freshInitial.length, units, rawPinnedIdx);
        return;
      }

      const unpinnedSet = new Set(unpinnedMovingTabs.map(t => t.id));

      // 情况 1：落入目标分组内 -> 拆散并入目标组，再定位到具体位置
      if (dropTarget.targetGroupId !== null) {
        const targetGroupId = dropTarget.targetGroupId;
        const targetGroupTabs = freshInitial.filter(t => t.groupId === targetGroupId && !t.pinned);
        const targetNonMoving = targetGroupTabs.filter(t => !unpinnedSet.has(t.id));

        let anchorTabId = null;
        let anchorPos = 'after';
        if (dropTarget.kind === 'tab') {
          anchorTabId = dropTarget.tabId;
          anchorPos = dropTarget.position;
        } else if (dropTarget.kind === 'group-into-start') {
          anchorTabId = targetNonMoving.length > 0 ? targetNonMoving[0].id : null;
          anchorPos = 'before';
        } else {
          anchorTabId = targetNonMoving.length > 0 ? targetNonMoving[targetNonMoving.length - 1].id : null;
          anchorPos = 'after';
        }

        const tabsNeedingGroup = unpinnedMovingTabs.filter(t => t.groupId !== targetGroupId).map(t => t.id);
        if (tabsNeedingGroup.length > 0) {
          await callChromeApi(chrome && chrome.tabs, 'group', { groupId: targetGroupId, tabIds: tabsNeedingGroup });
        }

        if (anchorTabId !== null) {
          const freshTabs = await queryWindowTabs();
          const anchorTab = freshTabs.find(t => t.id === anchorTabId);
          if (anchorTab) {
            const pinnedCount = freshTabs.filter(t => t.pinned).length;
            const rawTargetIndex = Math.max(
              pinnedCount,
              Math.min(anchorPos === 'after' ? anchorTab.index + 1 : anchorTab.index, freshTabs.length)
            );
            const units = buildMoveUnits(freshTabs, unpinnedSet, null, false);
            await moveUnitsToRawIndex(freshTabs.length, units, rawTargetIndex);
          }
        }

        const verifyTabs = await queryWindowTabs();
        const strayIds = verifyTabs
          .filter(t => !t.pinned && unpinnedSet.has(t.id) && t.groupId !== targetGroupId)
          .map(t => t.id);
        if (strayIds.length > 0) {
          await callChromeApi(chrome && chrome.tabs, 'group', { groupId: targetGroupId, tabIds: strayIds });
        }
        return;
      }

      // 情况 2：落到任何分组之外 -> 完整选中的组保留原组整体移动，散选的组内项先移出组再定位
      const { completeGroupIds, partialTabIds } = getGroupTabAnalysis(freshInitial, unpinnedSet);
      let anchorTabId = null;
      let anchorPos = 'after';

      if (dropTarget.kind === 'tab') {
        anchorTabId = dropTarget.tabId;
        anchorPos = dropTarget.position;
      } else if (dropTarget.kind === 'group-before') {
        const gTabs = freshInitial.filter(t => t.groupId === dropTarget.groupId && !t.pinned);
        const picked = gTabs.find(t => !unpinnedSet.has(t.id)) || gTabs[0];
        anchorTabId = picked ? picked.id : null;
        anchorPos = 'before';
      } else if (dropTarget.kind === 'group-after') {
        const gTabs = freshInitial.filter(t => t.groupId === dropTarget.groupId && !t.pinned);
        const picked = [...gTabs].reverse().find(t => !unpinnedSet.has(t.id)) || gTabs[gTabs.length - 1];
        anchorTabId = picked ? picked.id : null;
        anchorPos = 'after';
      } else {
        anchorPos = 'end';
      }

      if (partialTabIds.length > 0) {
        await callChromeApi(chrome && chrome.tabs, 'ungroup', partialTabIds);
      }

      const freshTabs = await queryWindowTabs();
      const pinnedCount = freshTabs.filter(t => t.pinned).length;
      let rawTargetIndex = freshTabs.length;

      if (anchorPos !== 'end') {
        if (anchorTabId === null) return;
        const anchorTab = freshTabs.find(t => t.id === anchorTabId);
        if (!anchorTab) return;
        rawTargetIndex = anchorPos === 'after' ? anchorTab.index + 1 : anchorTab.index;
      }

      rawTargetIndex = Math.max(pinnedCount, Math.min(rawTargetIndex, freshTabs.length));
      const units = buildMoveUnits(freshTabs, unpinnedSet, completeGroupIds, false);
      await moveUnitsToRawIndex(freshTabs.length, units, rawTargetIndex);
    } catch (err) {
      console.error('[window_marker] drag-drop move failed:', err);
    } finally {
      isApplyingDropMove = false;
      pendingRefreshAfterDrag = false;
      await refreshTabsList();
    }
  }

  function clearDropVisuals() {
    const tabListEl = document.getElementById('tabList');
    if (!tabListEl) return;
    tabListEl.querySelectorAll('.drag-over-before, .drag-over-after, .drag-over-into, .drag-over-end').forEach(el => {
      el.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-into', 'drag-over-end');
    });
  }

  function cleanupDragDOM(session = dragSession) {
    clearDropVisuals();
    const tabListEl = document.getElementById('tabList');
    if (tabListEl) {
      tabListEl.querySelectorAll('.is-dragging-source').forEach(el => {
        el.classList.remove('is-dragging-source');
      });
    }
    const endZoneEl = document.getElementById('dragEndDropZone');
    if (endZoneEl) {
      endZoneEl.classList.remove('is-visible');
    }
    if (session && session.badgeEl && session.badgeEl.parentNode) {
      session.badgeEl.parentNode.removeChild(session.badgeEl);
    }
    if (document.body) {
      document.body.classList.remove('is-dragging-rows');
    }
  }

  function getGroupDisplayTitle(groupId) {
    const g = currentWindowGroups.find(item => item && item.id === groupId);
    return (g && g.title) ? g.title : `${t_str.workspaceTitle} Group`;
  }

  function resolveDragTabIds(spec) {
    const visibleTabs = getVisibleOtherTabs(currentWindowTabs).sort((a, b) => a.index - b.index);
    if (!spec) return [];
    if (spec.kind === 'selection') {
      return visibleTabs.filter(t => selectedTabIds.has(t.id)).map(t => t.id);
    }
    if (spec.kind === 'tab') {
      return visibleTabs.some(t => t.id === spec.tabId) ? [spec.tabId] : [];
    }
    if (spec.kind === 'group') {
      return visibleTabs.filter(t => t.groupId === spec.groupId).map(t => t.id);
    }
    return [];
  }

  function updateDragBadge(session, clientX, clientY, dropTarget) {
    const badgeEl = session.badgeEl;
    if (!badgeEl) return;
    const count = session.movingTabIds.length;
    const targetGid = dropTarget && dropTarget.targetGroupId !== null ? dropTarget.targetGroupId : null;
    const needsJoin = targetGid !== null && session.movingTabs.some(t => !t.pinned && t.groupId !== targetGid);

    if (needsJoin) {
      const title = getGroupDisplayTitle(targetGid);
      badgeEl.textContent = t_str.dragJoinGroup.replace('{title}', title).replace('{count}', String(count));
      badgeEl.classList.add('is-into');
    } else {
      badgeEl.classList.remove('is-into');
      if (session.singleCompleteGroupId !== null) {
        const title = getGroupDisplayTitle(session.singleCompleteGroupId);
        badgeEl.textContent = t_str.dragMovingGroup.replace('{title}', title).replace('{count}', String(count));
      } else {
        badgeEl.textContent = t_str.dragMovingTabs.replace('{count}', String(count));
      }
    }

    const maxLeft = Math.max(8, (window.innerWidth || 800) - 220);
    const maxTop = Math.max(8, (window.innerHeight || 600) - 44);
    badgeEl.style.left = `${Math.max(8, Math.min(clientX + 14, maxLeft))}px`;
    badgeEl.style.top = `${Math.max(8, Math.min(clientY + 14, maxTop))}px`;
  }

  function hitTestDropTarget(session, clientX, clientY) {
    if (typeof document.elementFromPoint !== 'function') return null;
    const hitEl = document.elementFromPoint(clientX, clientY);
    if (!hitEl || typeof hitEl.closest !== 'function') return null;

    const rowEl = hitEl.closest('#tabList tr.group-header-row[data-group-id], #tabList tr.tab-row[data-tab-id], #tabList tr.drag-end-drop-zone');
    if (!rowEl) return null;

    if (rowEl.classList.contains('drag-end-drop-zone')) {
      return {
        kind: 'end',
        targetGroupId: null,
        rowEl,
        cssClass: 'drag-over-end'
      };
    }

    if (rowEl.classList.contains('group-header-row')) {
      const gid = parseInt(rowEl.dataset.groupId, 10);
      if (!Number.isFinite(gid)) return null;
      const allMovingInThisGroup = session.movingTabs.every(t => t.groupId === gid);
      if (allMovingInThisGroup && session.completeGroupIds.has(gid)) {
        return null;
      }

      const rect = rowEl.getBoundingClientRect();
      if (!rect || rect.height <= 0) return null;
      const ratio = (clientY - rect.top) / rect.height;
      const isCollapsed = collapsedGroups.has(gid);

      if (ratio < 0.25) {
        return { kind: 'group-before', groupId: gid, targetGroupId: null, rowEl, cssClass: 'drag-over-before' };
      }
      if (ratio > 0.75) {
        if (isCollapsed) {
          return { kind: 'group-after', groupId: gid, targetGroupId: null, rowEl, cssClass: 'drag-over-after' };
        }
        return { kind: 'group-into-start', groupId: gid, targetGroupId: gid, rowEl, cssClass: 'drag-over-after' };
      }
      if (allMovingInThisGroup) return null;
      return { kind: 'group-into', groupId: gid, targetGroupId: gid, rowEl, cssClass: 'drag-over-into' };
    }

    if (rowEl.classList.contains('tab-row')) {
      const tabId = parseInt(rowEl.dataset.tabId, 10);
      if (!Number.isFinite(tabId) || session.movingSet.has(tabId)) return null;

      const targetTab = currentWindowTabs.find(t => t.id === tabId);
      if (!targetTab) return null;

      const allMovingPinned = session.movingTabs.every(t => t.pinned);
      const hasUnpinnedMoving = session.movingTabs.some(t => !t.pinned);
      if (hasUnpinnedMoving && targetTab.pinned) return null;
      if (allMovingPinned && !targetTab.pinned) return null;

      const rect = rowEl.getBoundingClientRect();
      if (!rect || rect.height <= 0) return null;
      const position = (clientY - rect.top) < (rect.height / 2) ? 'before' : 'after';
      const targetGroupId = (!targetTab.pinned && targetTab.groupId && targetTab.groupId !== -1) ? targetTab.groupId : null;

      return {
        kind: 'tab',
        tabId,
        position,
        targetGroupId,
        rowEl,
        cssClass: position === 'before' ? 'drag-over-before' : 'drag-over-after'
      };
    }

    return null;
  }

  function activateDragSession(session, clientX, clientY) {
    const movingTabIds = resolveDragTabIds(session.spec);
    if (movingTabIds.length === 0) {
      dragSession = null;
      return false;
    }

    const movingSet = new Set(movingTabIds);
    const movingTabs = getVisibleOtherTabs(currentWindowTabs)
      .filter(t => movingSet.has(t.id))
      .sort((a, b) => a.index - b.index);
    const { groupMembersMap, completeGroupIds, hasAnyGrouped } = getGroupTabAnalysis(currentWindowTabs, movingSet);

    let singleCompleteGroupId = null;
    if (completeGroupIds.size === 1) {
      const [onlyGid] = completeGroupIds;
      const gMembers = groupMembersMap.get(onlyGid) || [];
      if (gMembers.length === movingTabs.length) {
        singleCompleteGroupId = onlyGid;
      }
    }

    session.active = true;
    session.movingTabIds = movingTabIds;
    session.movingTabs = movingTabs;
    session.movingSet = movingSet;
    session.completeGroupIds = completeGroupIds;
    session.singleCompleteGroupId = singleCompleteGroupId;

    try {
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.removeAllRanges) sel.removeAllRanges();
    } catch (_) {}

    if (document.body) {
      document.body.classList.add('is-dragging-rows');
    }

    const tabListEl = document.getElementById('tabList');
    if (tabListEl) {
      tabListEl.querySelectorAll('.tab-row[data-tab-id]').forEach(row => {
        const tid = parseInt(row.dataset.tabId, 10);
        if (movingSet.has(tid)) row.classList.add('is-dragging-source');
      });
      tabListEl.querySelectorAll('.group-header-row[data-group-id]').forEach(headerRow => {
        const gid = parseInt(headerRow.dataset.groupId, 10);
        if (completeGroupIds.has(gid)) headerRow.classList.add('is-dragging-source');
      });
    }

    const endZoneEl = document.getElementById('dragEndDropZone');
    const endZoneTextEl = document.getElementById('dragEndDropZoneText');
    if (endZoneEl && movingTabs.some(t => !t.pinned)) {
      if (endZoneTextEl) {
        endZoneTextEl.textContent = hasAnyGrouped ? t_str.dragDropEndUngrouped : t_str.dragDropEnd;
      }
      endZoneEl.classList.add('is-visible');
    }

    const badgeEl = document.createElement('div');
    badgeEl.className = 'drag-floating-badge';
    if (document.body) {
      document.body.appendChild(badgeEl);
    }
    session.badgeEl = badgeEl;
    updateDragBadge(session, clientX, clientY, null);
    return true;
  }

  function onDragPointerMove(e) {
    if (!dragSession || e.pointerId !== dragSession.pointerId) return;
    if (!dragSession.active) {
      const dx = e.clientX - dragSession.startX;
      const dy = e.clientY - dragSession.startY;
      if (Math.hypot(dx, dy) < DRAG_DISTANCE_THRESHOLD) return;
      if (!activateDragSession(dragSession, e.clientX, e.clientY)) return;
    }

    clearDropVisuals();
    const dropTarget = hitTestDropTarget(dragSession, e.clientX, e.clientY);
    dragSession.dropTarget = dropTarget;
    if (dropTarget && dropTarget.rowEl && dropTarget.cssClass) {
      dropTarget.rowEl.classList.add(dropTarget.cssClass);
    }
    updateDragBadge(dragSession, e.clientX, e.clientY, dropTarget);
  }

  function onDragPointerEnd(e) {
    if (!dragSession || e.pointerId !== dragSession.pointerId) return;
    const finishedSession = dragSession;
    dragSession = null;

    if (!finishedSession.active) return;

    markSuppressedClickRow(finishedSession.sourceRowEl);
    const dropTarget = finishedSession.dropTarget;
    const movingTabIds = finishedSession.movingTabIds;
    cleanupDragDOM(finishedSession);

    if (dropTarget) {
      executeDropReorder(movingTabIds, dropTarget);
    } else if (pendingRefreshAfterDrag) {
      pendingRefreshAfterDrag = false;
      refreshTabsList();
    }
  }

  function cancelDragSession() {
    if (!dragSession) return;
    const cancelledSession = dragSession;
    dragSession = null;
    if (cancelledSession.active) {
      markSuppressedClickRow(cancelledSession.sourceRowEl);
      cleanupDragDOM(cancelledSession);
      if (pendingRefreshAfterDrag) {
        pendingRefreshAfterDrag = false;
        refreshTabsList();
      }
    }
  }

  function armPointerDrag(e, spec, sourceRowEl, fromHandle) {
    if (isApplyingDropMove) return;
    if (dragSession) cancelDragSession();
    ensureDragDocumentListeners();
    dragSession = {
      active: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      spec,
      sourceRowEl,
      fromHandle,
      movingTabIds: [],
      movingTabs: [],
      movingSet: new Set(),
      completeGroupIds: new Set(),
      singleCompleteGroupId: null,
      badgeEl: null,
      dropTarget: null
    };
  }

  function ensureDragDocumentListeners() {
    if (!document.documentElement || document.documentElement.dataset.dragListenersBound === 'true') return;
    document.documentElement.dataset.dragListenersBound = 'true';
    document.addEventListener('pointermove', onDragPointerMove);
    document.addEventListener('pointerup', onDragPointerEnd);
    document.addEventListener('pointercancel', cancelDragSession);
    window.addEventListener('blur', cancelDragSession);
  }

  function getTabEffectiveUrl(tab) {
    return String((tab && (tab.url || tab.pendingUrl)) || '');
  }

  function extractDisplayDomain(rawUrl) {
    const urlStr = String(rawUrl || '').trim();
    if (!urlStr) return 'Local Page';
    try {
      const parsed = new URL(urlStr);
      return parsed.hostname || (urlStr.includes(':') ? urlStr.split(':')[0] : '') || 'Local Page';
    } catch (_) {
      return 'Local Page';
    }
  }

  function isSelfMarkerTab(tab) {
    const effectiveUrl = getTabEffectiveUrl(tab);
    return Boolean(effectiveUrl && effectiveUrl.includes('window_marker.html'));
  }

  function getVisibleOtherTabs(tabs) {
    if (!Array.isArray(tabs)) return [];
    return tabs.filter(tab => {
      if (!tab) return false;
      const effectiveUrl = getTabEffectiveUrl(tab);
      return Boolean(effectiveUrl) && !isSelfMarkerTab(tab);
    });
  }

  function syncSelectionUI(otherTabsOverride = null) {
    const otherTabs = Array.isArray(otherTabsOverride)
      ? otherTabsOverride
      : getVisibleOtherTabs(currentWindowTabs);
    const validIds = new Set(otherTabs.map(t => t.id).filter(id => Number.isFinite(id)));
    for (const id of selectedTabIds) {
      if (!validIds.has(id)) selectedTabIds.delete(id);
    }

    const totalCount = otherTabs.length;
    if (totalCount === 0) {
      isSelectMode = false;
      selectedTabIds.clear();
    }

    const panelEl = document.getElementById('activeTabsPanel');
    if (panelEl) {
      panelEl.classList.toggle('is-select-mode', isSelectMode);
    }

    const endDropZoneCell = document.getElementById('dragEndDropZoneText');
    if (endDropZoneCell) {
      endDropZoneCell.colSpan = isSelectMode ? currentTableTotalCols : Math.max(1, currentTableTotalCols - 1);
    }

    const tabListEl = document.getElementById('tabList');
    if (tabListEl) {
      tabListEl.querySelectorAll('.tab-row[data-tab-id]').forEach(row => {
        const tabId = parseInt(row.dataset.tabId, 10);
        const isSelected = isSelectMode && Number.isFinite(tabId) && selectedTabIds.has(tabId);
        row.classList.toggle('is-selected', isSelected);
        const cb = row.querySelector('.tab-select-checkbox');
        if (cb) cb.checked = isSelected;
      });

      const groupStats = new Map();
      otherTabs.forEach(tab => {
        const gid = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
        if (!gid) return;
        const entry = groupStats.get(gid) || { total: 0, selected: 0 };
        entry.total += 1;
        if (selectedTabIds.has(tab.id)) entry.selected += 1;
        groupStats.set(gid, entry);
      });

      tabListEl.querySelectorAll('.group-header-row[data-group-id]').forEach(headerRow => {
        const gid = parseInt(headerRow.dataset.groupId, 10);
        const groupCb = headerRow.querySelector('.group-select-checkbox');
        if (!groupCb || !Number.isFinite(gid)) return;
        const stats = groupStats.get(gid) || { total: 0, selected: 0 };
        const isGroupSelected = isSelectMode && stats.total > 0 && stats.selected === stats.total;
        headerRow.classList.toggle('is-selected', isGroupSelected);
        groupCb.checked = isGroupSelected;
        groupCb.indeterminate = isSelectMode && stats.selected > 0 && stats.selected < stats.total;
      });
    }

    const selectedCount = selectedTabIds.size;

    const selectAllCb = document.getElementById('selectAllCheckbox');
    if (selectAllCb) {
      selectAllCb.disabled = !isSelectMode || totalCount === 0;
      selectAllCb.checked = isSelectMode && totalCount > 0 && selectedCount === totalCount;
      selectAllCb.indeterminate = isSelectMode && selectedCount > 0 && selectedCount < totalCount;
    }

    const batchBar = document.getElementById('batchSelectBar');
    const enterBtn = document.getElementById('btnEnterSelectMode');
    const enterBtnText = document.getElementById('txtEnterSelectMode');
    const countBadge = document.getElementById('selectedCountBadge');
    const deleteBtn = document.getElementById('btnDeleteSelected');
    const cancelBtn = document.getElementById('btnCancelSelect');

    if (batchBar) {
      batchBar.style.display = totalCount > 0 ? 'flex' : 'none';
    }
    if (enterBtn) {
      enterBtn.style.display = (totalCount > 0 && !isSelectMode) ? 'inline-flex' : 'none';
    }
    if (enterBtnText) {
      enterBtnText.textContent = t_str.enterSelectMode;
    }
    if (countBadge) {
      if (isSelectMode && totalCount > 0) {
        countBadge.textContent = t_str.selectedCount.replace('{count}', String(selectedCount));
        countBadge.style.display = '';
      } else {
        countBadge.textContent = '';
        countBadge.style.display = 'none';
      }
    }
    if (deleteBtn) {
      deleteBtn.style.display = isSelectMode ? 'inline-flex' : 'none';
      deleteBtn.disabled = selectedCount === 0;
      deleteBtn.textContent = selectedCount > 0
        ? `${t_str.deleteSelected} (${selectedCount})`
        : t_str.deleteSelected;
    }
    if (cancelBtn) {
      cancelBtn.style.display = isSelectMode ? 'inline-flex' : 'none';
      cancelBtn.textContent = t_str.cancelSelectMode;
    }
  }

  function exitSelectMode(otherTabsOverride = null) {
    isSelectMode = false;
    selectedTabIds.clear();
    syncSelectionUI(otherTabsOverride);
  }

  async function closeSelectedTabs() {
    const validIds = new Set(getVisibleOtherTabs(currentWindowTabs).map(t => t.id).filter(id => Number.isFinite(id)));
    const idsToClose = Array.from(selectedTabIds).filter(id => validIds.has(id));
    if (idsToClose.length === 0) return;

    if (idsToClose.length > 10) {
      const msg = t_str.confirmCloseSelected.replace('{count}', String(idsToClose.length));
      if (!confirm(msg)) return;
    }

    if (chrome && chrome.tabs && chrome.tabs.remove) {
      try {
        await chrome.tabs.remove(idsToClose);
      } catch (_) {
        for (const id of idsToClose) {
          try { await chrome.tabs.remove(id); } catch (_) {}
        }
      }
    }
    exitSelectMode();
  }

  function initSelectionControls() {
    const enterBtn = document.getElementById('btnEnterSelectMode');
    if (enterBtn && enterBtn.dataset.bound !== 'true') {
      enterBtn.dataset.bound = 'true';
      enterBtn.addEventListener('click', () => {
        if (getVisibleOtherTabs(currentWindowTabs).length === 0) return;
        isSelectMode = true;
        syncSelectionUI();
      });
    }

    const selectAllCb = document.getElementById('selectAllCheckbox');
    if (selectAllCb && selectAllCb.dataset.bound !== 'true') {
      selectAllCb.dataset.bound = 'true';
      selectAllCb.addEventListener('change', () => {
        const otherTabs = getVisibleOtherTabs(currentWindowTabs);
        if (selectAllCb.checked) {
          otherTabs.forEach(t => {
            if (Number.isFinite(t.id)) selectedTabIds.add(t.id);
          });
        } else {
          selectedTabIds.clear();
        }
        syncSelectionUI(otherTabs);
      });
    }

    const cancelBtn = document.getElementById('btnCancelSelect');
    if (cancelBtn && cancelBtn.dataset.bound !== 'true') {
      cancelBtn.dataset.bound = 'true';
      cancelBtn.addEventListener('click', () => {
        exitSelectMode();
      });
    }

    const deleteBtn = document.getElementById('btnDeleteSelected');
    if (deleteBtn && deleteBtn.dataset.bound !== 'true') {
      deleteBtn.dataset.bound = 'true';
      deleteBtn.addEventListener('click', () => {
        closeSelectedTabs();
      });
    }

    ensureDragDocumentListeners();

    if (document.documentElement && document.documentElement.dataset.selectEscapeBound !== 'true') {
      document.documentElement.dataset.selectEscapeBound = 'true';
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (dragSession && dragSession.active) {
          cancelDragSession();
          return;
        }
        if (isSelectMode) {
          exitSelectMode();
        }
      });
    }
  }

  // 5. 渲染标签页（包含 Chrome Tab Groups 的折叠显示）
  function applyFaviconSrcIfNeeded(imgEl, nextSrc, effectiveUrl) {
    if (!imgEl) return;
    const fallback = getOfficialFallbackIcon();
    const targetSrc = nextSrc || fallback;
    const prevUrl = (imgEl.dataset && imgEl.dataset.url) || imgEl.getAttribute('data-url') || '';
    if (prevUrl !== effectiveUrl) {
      if (imgEl.dataset) imgEl.dataset.url = effectiveUrl;
      imgEl.setAttribute('data-url', effectiveUrl);
      if (imgEl.getAttribute('src') !== targetSrc) {
        imgEl.src = targetSrc;
      }
      imgEl.style.display = '';
      return;
    }
    const currentAttrSrc = imgEl.getAttribute('src') || '';
    if (!currentAttrSrc) {
      imgEl.src = targetSrc;
    } else if (currentAttrSrc === fallback && targetSrc !== fallback) {
      imgEl.src = targetSrc;
    } else if (isStoredDataUrl(targetSrc) && (!isStoredDataUrl(currentAttrSrc) || currentAttrSrc !== targetSrc)) {
      imgEl.src = targetSrc;
    }
    imgEl.style.display = '';
  }

  function computeSerialCellStyle(isCurrentActive, tabGroupId, groupsMap) {
    if (isCurrentActive) {
      return { color: 'var(--accent)', fontWeight: 'bold' };
    }
    if (tabGroupId) {
      const group = groupsMap && groupsMap.get(tabGroupId);
      if (group && group.color) {
        return { color: `var(--color-group-${group.color})`, fontWeight: '600' };
      }
    }
    return { color: 'var(--text-muted)', fontWeight: '' };
  }

  function resolveTabSourceInfo(tabId, tabSourceLabels) {
    const info = tabSourceLabels ? tabSourceLabels[tabId] : null;
    let sourceLabel = '';
    let sourceColor = '';
    if (info) {
      if (typeof info === 'object') {
        sourceLabel = info.text || '';
        sourceColor = info.color || '';
      } else {
        sourceLabel = String(info);
      }
    }
    return { sourceLabel, sourceColor };
  }

  function buildTabStructureKey(otherTabs, showSource) {
    const parts = [showSource ? 'src:1' : 'src:0'];
    let currentGroupId = null;
    otherTabs.forEach(tab => {
      const tabGroupId = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (tabGroupId !== currentGroupId) {
        currentGroupId = tabGroupId;
        if (currentGroupId) {
          parts.push(`G:${currentGroupId}`);
        }
      }
      parts.push(`T:${tab.id}:${tabGroupId || 0}`);
    });
    return parts.join('|');
  }

  function handleTabActivatedInPlace(activeInfo) {
    if (!activeInfo || typeof activeInfo.tabId !== 'number') {
      scheduleRefreshTabsList(16);
      return;
    }
    if (typeof activeInfo.windowId === 'number' && currentWindowId !== null && activeInfo.windowId !== currentWindowId) {
      return;
    }
    if ((dragSession && dragSession.active) || isApplyingDropMove) {
      pendingRefreshAfterDrag = true;
      return;
    }
    if (currentWindowId === null) {
      if (refreshInFlightPromise) {
        pendingRefreshQueued = true;
      }
      return;
    }
    const tabListEl = document.getElementById('tabList');
    if (!tabListEl || !Array.isArray(currentWindowTabs) || currentWindowTabs.length === 0) {
      scheduleRefreshTabsList(16);
      return;
    }
    const hasTargetTab = currentWindowTabs.some(t => t && t.id === activeInfo.tabId);
    if (!hasTargetTab) {
      scheduleRefreshTabsList(16);
      return;
    }

    const groupsMap = new Map();
    (currentWindowGroups || []).forEach(g => {
      if (g && g.id !== undefined) groupsMap.set(g.id, g);
    });

    currentWindowTabs = currentWindowTabs.map(t => (
      t ? { ...t, active: t.id === activeInfo.tabId } : t
    ));

    currentWindowTabs.forEach(t => {
      if (!t || t.id == null) return;
      const row = tabListEl.querySelector(`.tab-row[data-tab-id="${t.id}"]`);
      if (!row) return;
      const serialCell = row.querySelector('.tab-serial-cell');
      if (!serialCell) return;
      const tabGroupId = (t.groupId && t.groupId !== -1) ? t.groupId : null;
      const serialStyle = computeSerialCellStyle(t.id === activeInfo.tabId, tabGroupId, groupsMap);
      serialCell.style.color = serialStyle.color;
      serialCell.style.fontWeight = serialStyle.fontWeight;
    });
  }

  function tryPatchTabRowsInPlace(tabListEl, { otherTabs, groupsMap, activeTabId, showSource, totalCols, tabSourceLabels }) {
    if (!tabListEl) return false;
    const children = Array.from(tabListEl.children);
    if (children.length === 0) return false;

    const groupCounts = new Map();
    otherTabs.forEach(t => {
      const gId = (t.groupId && t.groupId !== -1) ? t.groupId : null;
      if (gId) groupCounts.set(gId, (groupCounts.get(gId) || 0) + 1);
    });

    const patchPlan = [];
    let cursor = 0;
    let currentGroupId = null;
    for (const tab of otherTabs) {
      const tabGroupId = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (tabGroupId !== currentGroupId) {
        currentGroupId = tabGroupId;
        if (currentGroupId) {
          const headerEl = children[cursor++];
          if (!headerEl || !headerEl.classList.contains('group-header-row') || Number(headerEl.dataset.groupId) !== currentGroupId) {
            return false;
          }
          patchPlan.push({ kind: 'group', el: headerEl, groupId: currentGroupId });
        }
      }
      const rowEl = children[cursor++];
      if (!rowEl || !rowEl.classList.contains('tab-row') || Number(rowEl.dataset.tabId) !== tab.id) {
        return false;
      }
      patchPlan.push({ kind: 'tab', el: rowEl, tab, tabGroupId });
    }
    const endDropEl = children[cursor++];
    if (!endDropEl || endDropEl.id !== 'dragEndDropZone' || cursor !== children.length) {
      return false;
    }

    let tabIndex = 1;
    patchPlan.forEach(entry => {
      if (entry.kind === 'group') {
        const headerEl = entry.el;
        const groupId = entry.groupId;
        const group = groupsMap.get(groupId) || { title: `Group ${groupId}`, color: 'grey', id: groupId };
        const groupColor = group.color || 'grey';
        const colorVar = `var(--color-group-${groupColor})`;
        const isCollapsed = collapsedGroups.has(groupId);
        const groupTitle = group.title || `${t_str.workspaceTitle} Group`;
        const groupTabsCount = groupCounts.get(groupId) || 0;

        headerEl.classList.toggle('collapsed', isCollapsed);
        const selectHit = headerEl.querySelector('.select-checkbox-hit');
        if (selectHit) selectHit.setAttribute('title', t_str.selectGroup);
        const groupCb = headerEl.querySelector('.group-select-checkbox');
        if (groupCb) groupCb.setAttribute('aria-label', `${t_str.selectGroup}: ${groupTitle}`);
        const headerSpanCell = headerEl.children[1];
        if (headerSpanCell) headerSpanCell.colSpan = totalCols - 1;

        const arrowEl = headerEl.querySelector('.group-arrow');
        if (arrowEl) arrowEl.style.color = colorVar;
        const prefixEl = headerEl.querySelector('.group-prefix-label');
        if (prefixEl) {
          prefixEl.textContent = t_str.tabGroupPrefix || '';
          prefixEl.style.color = colorVar;
        }
        const dotEl = headerEl.querySelector('.group-color-dot');
        if (dotEl) dotEl.className = `group-color-dot color-${groupColor}`;
        const titleEl = headerEl.querySelector('.group-title');
        if (titleEl) {
          if (titleEl.textContent !== groupTitle) titleEl.textContent = groupTitle;
          titleEl.style.color = colorVar;
        }
        const countEl = headerEl.querySelector('.panel-count');
        if (countEl) {
          const countText = String(groupTabsCount);
          if (countEl.textContent !== countText) countEl.textContent = countText;
          countEl.style.color = colorVar;
        }
        const hintEl = headerEl.querySelector('.group-drop-hint');
        if (hintEl && hintEl.textContent !== t_str.groupDropHint) {
          hintEl.textContent = t_str.groupDropHint;
        }
        const dragBtn = headerEl.querySelector('.action-group-drag');
        if (dragBtn) {
          dragBtn.setAttribute('title', t_str.actionDrag || 'Drag to Reorder');
          dragBtn.style.color = colorVar;
        }
        const closeGroupBtn = headerEl.querySelector('.action-group-close');
        if (closeGroupBtn) {
          closeGroupBtn.setAttribute('title', t_str.actionCloseGroup || 'Close Tab Group');
          closeGroupBtn.style.color = colorVar;
        }
        return;
      }

      const { el: rowEl, tab, tabGroupId } = entry;
      const isCollapsed = Boolean(tabGroupId && collapsedGroups.has(tabGroupId));
      rowEl.style.display = isCollapsed ? 'none' : '';

      const effectiveUrl = getTabEffectiveUrl(tab);
      const domain = extractDisplayDomain(effectiveUrl);
      const displayTitle = tab.title || effectiveUrl || 'Loading...';
      const serialStyle = computeSerialCellStyle(tab.id === activeTabId, tabGroupId, groupsMap);

      const selectHit = rowEl.querySelector('.select-checkbox-hit');
      if (selectHit) selectHit.setAttribute('title', t_str.selectTab);
      const tabCb = rowEl.querySelector('.tab-select-checkbox');
      if (tabCb) tabCb.setAttribute('aria-label', `${t_str.selectTab}: ${displayTitle}`);

      const serialCell = rowEl.querySelector('.tab-serial-cell');
      if (serialCell) {
        const nextIdx = String(tabIndex++);
        if (serialCell.textContent.trim() !== nextIdx) {
          serialCell.textContent = nextIdx;
        }
        serialCell.style.color = serialStyle.color;
        serialCell.style.fontWeight = serialStyle.fontWeight;
      }

      const imgEl = rowEl.querySelector('.cell-icon img');
      if (imgEl) {
        imgEl.classList.add('marker-favicon-img');
        const resolvedSrc = resolveTabIconSrc(tab, effectiveUrl);
        applyFaviconSrcIfNeeded(imgEl, resolvedSrc, effectiveUrl);
      }

      const titleEl = rowEl.querySelector('.cell-title');
      if (titleEl) {
        if (titleEl.textContent !== displayTitle) titleEl.textContent = displayTitle;
        if (titleEl.getAttribute('title') !== displayTitle) titleEl.setAttribute('title', displayTitle);
      }

      const domainEl = rowEl.querySelector('.cell-domain');
      if (domainEl) {
        if (domainEl.textContent !== domain) domainEl.textContent = domain;
        if (domainEl.getAttribute('title') !== effectiveUrl) domainEl.setAttribute('title', effectiveUrl);
      }

      if (showSource) {
        const sourceEl = rowEl.querySelector('.cell-source');
        if (sourceEl) {
          const { sourceLabel, sourceColor } = resolveTabSourceInfo(tab.id, tabSourceLabels);
          if (sourceEl.textContent !== sourceLabel) sourceEl.textContent = sourceLabel;
          if (sourceEl.getAttribute('title') !== sourceLabel) sourceEl.setAttribute('title', sourceLabel);
          if (sourceColor) {
            sourceEl.style.setProperty('color', sourceColor, 'important');
            sourceEl.style.fontWeight = '600';
          } else {
            sourceEl.style.removeProperty('color');
            sourceEl.style.fontWeight = '';
          }
        }
      }

      const dragBtn = rowEl.querySelector('.action-drag');
      if (dragBtn) dragBtn.setAttribute('title', t_str.actionDrag || 'Drag to Reorder');
      const focusBtn = rowEl.querySelector('.action-focus');
      if (focusBtn) focusBtn.setAttribute('title', t_str.actionFocus);
      const closeBtn = rowEl.querySelector('.action-close');
      if (closeBtn) closeBtn.setAttribute('title', t_str.actionClose);
    });

    const endDropCell = document.getElementById('dragEndDropZoneText');
    if (endDropCell) {
      endDropCell.colSpan = isSelectMode ? totalCols : totalCols - 1;
      if (endDropCell.textContent !== t_str.dragDropEnd) {
        endDropCell.textContent = t_str.dragDropEnd;
      }
    }

    return true;
  }

  function renderTabsUI(tabs, groups, tabSourceLabels = lastTabSourceLabels) {
    lastTabSourceLabels = tabSourceLabels || {};
    if (Array.isArray(tabs)) {
      currentWindowTabs = tabs;
    }
    currentWindowGroups = Array.isArray(groups) ? groups : [];
    const tabListEl = document.getElementById('tabList');
    const tabCountEl = document.getElementById('tabCount');
    if (!tabListEl) return;

    // 过滤掉标识页本身
    const otherTabs = getVisibleOtherTabs(currentWindowTabs);

    tabCountEl.textContent = otherTabs.length;

    const hasAnyDynamicSource = (mode === 'workspace' || isHyperlink) && otherTabs.some(tab => {
      const info = lastTabSourceLabels[tab.id];
      if (!info) return false;
      if (typeof info === 'object') return Boolean(String(info.text || '').trim());
      return Boolean(String(info).trim());
    });
    const showSource = (!isHyperlink && ['same-window', 'scoped-window', 'same-window-specific-group', 'batch-window'].includes(mode)) || hasAnyDynamicSource;
    const totalCols = showSource ? 7 : 6;
    currentTableTotalCols = totalCols;
    const thSource = document.getElementById('thSource');
    if (thSource) {
      thSource.style.display = showSource ? '' : 'none';
    }

    if (otherTabs.length === 0) {
      lastRenderedStructureKey = '__empty__';
      tabListEl.innerHTML = `
        <tr>
          <td colspan="${totalCols - 1}" class="empty-message">${t_str.emptyTabs}</td>
        </tr>
      `;
      exitSelectMode(otherTabs);
      return;
    }

    // 缓存当前活跃 Tab ID
    const activeTab = currentWindowTabs.find(t => t.active);
    const activeTabId = activeTab ? activeTab.id : null;

    // 映射 TabGroups 信息
    const groupsMap = new Map();
    currentWindowGroups.forEach(g => {
      groupsMap.set(g.id, g);
    });

    const nextStructureKey = buildTabStructureKey(otherTabs, showSource);
    if (nextStructureKey === lastRenderedStructureKey) {
      const patched = tryPatchTabRowsInPlace(tabListEl, {
        otherTabs,
        groupsMap,
        activeTabId,
        showSource,
        totalCols,
        tabSourceLabels: lastTabSourceLabels
      });
      if (patched) {
        syncSelectionUI(otherTabs);
        return;
      }
    }

    // 结构发生变化（新增/关闭/移动/分组变更）时，保留既有行的 <img> DOM 节点，避免老图标随整体 innerHTML 重建而闪烁
    const preservedImgs = new Map();
    tabListEl.querySelectorAll('.tab-row').forEach(existingRow => {
      const existingTabId = existingRow.dataset.tabId;
      const existingImg = existingRow.querySelector('.cell-icon img');
      const existingUrl = existingImg && (existingImg.dataset.url || existingImg.getAttribute('data-url') || '');
      if (existingTabId && existingImg && existingUrl) {
        preservedImgs.set(`${existingTabId}|${existingUrl}`, existingImg);
      }
    });

    let tabIndex = 1;
    let html = '';
    let currentGroupId = null;

    otherTabs.forEach(tab => {
      const tabGroupId = (tab.groupId && tab.groupId !== -1) ? tab.groupId : null;
      if (tabGroupId !== currentGroupId) {
        currentGroupId = tabGroupId;
        if (currentGroupId) {
          // 渲染分组的 Header 行
          const group = groupsMap.get(currentGroupId) || { title: `Group ${currentGroupId}`, color: 'grey', id: currentGroupId };
          const isCollapsed = collapsedGroups.has(currentGroupId);
          const arrowClass = isCollapsed ? 'collapsed' : '';
          const groupTitle = group.title || `${t_str.workspaceTitle} Group`;
          const groupTabsCount = otherTabs.filter(t => t.groupId === currentGroupId).length;

          html += `
            <tr class="group-header-row ${arrowClass}" data-group-id="${currentGroupId}">
              <td class="col-select-cell" data-stop-propagation>
                <label class="select-checkbox-hit" title="${escapeHTML(t_str.selectGroup)}">
                  <input type="checkbox" class="marker-checkbox group-select-checkbox" data-group-id="${currentGroupId}" aria-label="${escapeHTML(`${t_str.selectGroup}: ${groupTitle}`)}" />
                </label>
              </td>
              <td colspan="${totalCols - 1}">
                <div class="group-header-content" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
                  <div class="group-header-left" style="display: flex; align-items: center; gap: 8px;">
                    <span class="group-arrow fas fa-chevron-down" style="color: var(--color-group-${group.color});"></span>
                    <span class="group-prefix-label" style="font-size: 11px; color: var(--color-group-${group.color}); font-weight: 600;">${escapeHTML(t_str.tabGroupPrefix || '')}</span>
                    <span class="group-color-dot color-${group.color}"></span>
                    <span class="group-title" style="color: var(--color-group-${group.color}); font-weight: 600;">${escapeHTML(groupTitle)}</span>
                    <span class="panel-count" style="margin-left: 4px; color: var(--color-group-${group.color}); font-weight: 600;">${groupTabsCount}</span>
                    <span class="group-drop-hint">${escapeHTML(t_str.groupDropHint)}</span>
                  </div>
                  <div class="group-header-actions" data-stop-propagation>
                    <button class="btn btn-sm action-group-drag" title="${t_str.actionDrag || 'Drag to Reorder'}" style="cursor: grab; display: inline-flex; align-items: center; justify-content: center; color: var(--color-group-${group.color});">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M6 13V9a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v5a7 7 0 0 0 7 7h3a5 5 0 0 0 5-5v-5"/>
                      </svg>
                    </button>
                    <button class="btn btn-sm action-group-close" title="${t_str.actionCloseGroup || 'Close Tab Group'}" style="color: var(--color-group-${group.color});">
                      <i class="fas fa-times"></i>
                    </button>
                  </div>
                </div>
              </td>
            </tr>
          `;
        }
      }

      // 渲染标签行
      const isCollapsed = tabGroupId && collapsedGroups.has(tabGroupId);
      const rowStyle = isCollapsed ? 'style="display:none;"' : '';
      const isCurrentActive = tab.id === activeTabId;
      const isSelected = selectedTabIds.has(tab.id);
      const effectiveUrl = getTabEffectiveUrl(tab);
      const domain = extractDisplayDomain(effectiveUrl);
      const resolvedSrc = resolveTabIconSrc(tab, effectiveUrl);
      const displayTitle = tab.title || effectiveUrl || 'Loading...';
      const preserveKey = `${tab.id}|${effectiveUrl}`;
      const iconCellHtml = preservedImgs.has(preserveKey)
        ? `<span class="marker-img-slot" data-preserve-key="${escapeHTML(preserveKey)}" data-url="${escapeHTML(effectiveUrl)}" data-target-src="${escapeHTML(resolvedSrc)}"></span>`
        : `<img class="marker-favicon-img" data-url="${escapeHTML(effectiveUrl)}" src="${escapeHTML(resolvedSrc)}" />`;

      const { sourceLabel, sourceColor } = resolveTabSourceInfo(tab.id, lastTabSourceLabels);
      const sourceTd = showSource ? `
        <td>
          <div class="cell-source" title="${escapeHTML(sourceLabel)}" style="${sourceColor ? `color: ${sourceColor} !important; font-weight: 600;` : ''}">${escapeHTML(sourceLabel)}</div>
        </td>
      ` : '';

      const serialStyle = computeSerialCellStyle(isCurrentActive, tabGroupId, groupsMap);
      const serialColorStyle = `color: ${serialStyle.color};${serialStyle.fontWeight ? ` font-weight: ${serialStyle.fontWeight};` : ''}`;

      html += `
        <tr class="tab-row${isSelected ? ' is-selected' : ''}" data-tab-id="${tab.id}" ${rowStyle}>
          <td class="col-select-cell" data-stop-propagation>
            <label class="select-checkbox-hit" title="${escapeHTML(t_str.selectTab)}">
              <input type="checkbox" class="marker-checkbox tab-select-checkbox" data-tab-id="${tab.id}" aria-label="${escapeHTML(`${t_str.selectTab}: ${displayTitle}`)}" ${isSelected ? 'checked' : ''} />
            </label>
          </td>
          <td class="tab-serial-cell" style="text-align: center; font-family: var(--font-mono); padding-left: 4px !important; padding-right: 4px !important; ${serialColorStyle}">
            ${tabIndex++}
          </td>
          <td style="text-align: center; padding-left: 4px !important; padding-right: 4px !important;">
            <div class="cell-icon" style="margin: 0 auto;">
              ${iconCellHtml}
            </div>
          </td>
          <td>
            <div class="cell-title" title="${escapeHTML(displayTitle)}">${escapeHTML(displayTitle)}</div>
          </td>
          <td>
            <div class="cell-domain" title="${escapeHTML(effectiveUrl)}">${escapeHTML(domain)}</div>
          </td>
          ${sourceTd}
          <td style="text-align: center;" data-stop-propagation>
            <div class="action-buttons">
              <button class="btn btn-sm action-drag" title="${t_str.actionDrag || 'Drag to Reorder'}" style="cursor: grab; display: inline-flex; align-items: center; justify-content: center;">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0M6 13V9a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v5a7 7 0 0 0 7 7h3a5 5 0 0 0 5-5v-5"/>
                </svg>
              </button>
              <button class="btn btn-sm action-focus" title="${t_str.actionFocus}">
                <i class="fas fa-external-link-alt"></i>
              </button>
              <button class="btn btn-sm action-close" title="${t_str.actionClose}">
                <i class="fas fa-times"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    });

    html += `
      <tr id="dragEndDropZone" class="drag-end-drop-zone">
        <td colspan="${isSelectMode ? totalCols : totalCols - 1}" id="dragEndDropZoneText">${escapeHTML(t_str.dragDropEnd)}</td>
      </tr>
    `;

    tabListEl.innerHTML = html;
    tabListEl.querySelectorAll('.marker-img-slot').forEach(slotEl => {
      const preserveKey = slotEl.getAttribute('data-preserve-key') || '';
      const targetUrl = slotEl.getAttribute('data-url') || '';
      const targetSrc = slotEl.getAttribute('data-target-src') || getOfficialFallbackIcon();
      const preservedImg = preservedImgs.get(preserveKey);
      if (preservedImg) {
        preservedImgs.delete(preserveKey);
        preservedImg.classList.add('marker-favicon-img');
        applyFaviconSrcIfNeeded(preservedImg, targetSrc, targetUrl);
        slotEl.replaceWith(preservedImg);
      } else {
        const imgEl = document.createElement('img');
        imgEl.className = 'marker-favicon-img';
        imgEl.dataset.url = targetUrl;
        imgEl.src = targetSrc;
        slotEl.replaceWith(imgEl);
      }
    });
    lastRenderedStructureKey = nextStructureKey;

    bindInlineReplacementHandlers(tabListEl);
    const getLiveOtherTabs = () => getVisibleOtherTabs(currentWindowTabs);
    syncSelectionUI(getLiveOtherTabs());

    const toggleGroupSelection = (groupId, nextChecked) => {
      const liveOtherTabs = getLiveOtherTabs();
      const groupTabIds = liveOtherTabs.filter(t => t.groupId === groupId).map(t => t.id).filter(id => Number.isFinite(id));
      const shouldSelect = typeof nextChecked === 'boolean'
        ? nextChecked
        : !(groupTabIds.length > 0 && groupTabIds.every(id => selectedTabIds.has(id)));
      if (shouldSelect) {
        groupTabIds.forEach(id => selectedTabIds.add(id));
      } else {
        groupTabIds.forEach(id => selectedTabIds.delete(id));
      }
      syncSelectionUI(liveOtherTabs);
    };

    // 绑定事件：
    // 1. 点击 Tab 组头部折叠/展开 与 组操作（勾选模式下点组行任意主体区域直接勾选整组，点折叠箭头仍可折叠；按住已勾选组行或把手拖动可触发拖拽）
    tabListEl.querySelectorAll('.group-header-row:not(.collapsed-disabled)').forEach(headerRow => {
      const groupId = parseInt(headerRow.dataset.groupId, 10);
      if (!Number.isFinite(groupId)) return;

      const groupCb = headerRow.querySelector('.group-select-checkbox');
      if (groupCb) {
        groupCb.addEventListener('change', () => {
          toggleGroupSelection(groupId, groupCb.checked);
        });
      }

      headerRow.addEventListener('click', (e) => {
        if (shouldSuppressRowClick(headerRow)) return;
        const clickedArrow = !!(e.target && e.target.closest && e.target.closest('.group-arrow'));
        if (isSelectMode && !clickedArrow) {
          toggleGroupSelection(groupId);
          return;
        }
        if (collapsedGroups.has(groupId)) {
          collapsedGroups.delete(groupId);
        } else {
          collapsedGroups.add(groupId);
        }
        renderTabsUI(currentWindowTabs, currentWindowGroups, lastTabSourceLabels);
      });

      // 绑定组关闭操作
      const closeGroupBtn = headerRow.querySelector('.action-group-close');
      if (closeGroupBtn) {
        closeGroupBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          // 获取属于该组的所有 Tab ID
          const tabIds = getLiveOtherTabs().filter(t => t.groupId === groupId).map(t => t.id);
          if (tabIds.length > 0) {
            if (chrome && chrome.tabs && chrome.tabs.remove) {
              chrome.tabs.remove(tabIds);
            }
          }
        });
      }

      // 绑定组拖拽排序（把手拖拽；勾选模式下若整组已勾选，按住组行主体亦可一起拖起全部已勾选项）
      headerRow.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.isPrimary === false) return;
        const hitHandle = e.target && e.target.closest ? e.target.closest('.action-group-drag') : null;
        const groupTabs = getLiveOtherTabs().filter(t => t.groupId === groupId);
        const isGroupChecked = isSelectMode && groupTabs.length > 0 && groupTabs.every(t => selectedTabIds.has(t.id));
        if (hitHandle) {
          e.preventDefault();
          armPointerDrag(e, isGroupChecked ? { kind: 'selection' } : { kind: 'group', groupId }, headerRow, true);
          return;
        }
        if (!isGroupChecked) return;
        if (e.target && e.target.closest && e.target.closest('.group-arrow, [data-stop-propagation], button, input, label, a')) return;
        armPointerDrag(e, { kind: 'selection' }, headerRow, false);
      });
    });

    // 2. 点击标签页整行直接跳转对应页
    tabListEl.querySelectorAll('.tab-row').forEach(row => {
      const tabId = parseInt(row.dataset.tabId, 10);
      if (!Number.isFinite(tabId)) return;

      const tabCb = row.querySelector('.tab-select-checkbox');
      if (tabCb) {
        tabCb.addEventListener('change', () => {
          if (tabCb.checked) {
            selectedTabIds.add(tabId);
          } else {
            selectedTabIds.delete(tabId);
          }
          syncSelectionUI(getLiveOtherTabs());
        });
      }

      const triggerJump = () => {
        if (chrome && chrome.tabs && chrome.tabs.update) {
          chrome.tabs.update(tabId, { active: true });
        }
      };

      row.addEventListener('click', () => {
        if (shouldSuppressRowClick(row)) return;
        if (isSelectMode) {
          if (selectedTabIds.has(tabId)) {
            selectedTabIds.delete(tabId);
          } else {
            selectedTabIds.add(tabId);
          }
          syncSelectionUI(getLiveOtherTabs());
          return;
        }
        triggerJump();
      });

      // 绑定 Action 里面的跳转按钮 (以防单独点击)
      const focusBtn = row.querySelector('.action-focus');
      if (focusBtn) {
        focusBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          triggerJump();
        });
      }

      // 绑定 Action 里面的关闭标签按钮
      const closeBtn = row.querySelector('.action-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (chrome && chrome.tabs && chrome.tabs.remove) {
            chrome.tabs.remove(tabId);
          }
        });
      }

      // 绑定标签拖拽排序（把手拖拽；勾选模式下若该行已勾选，按住行主体亦可直接拖起全部已勾选项）
      row.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.isPrimary === false) return;
        const hitHandle = e.target && e.target.closest ? e.target.closest('.action-drag') : null;
        if (hitHandle) {
          e.preventDefault();
          const useSelection = isSelectMode && selectedTabIds.has(tabId);
          armPointerDrag(e, useSelection ? { kind: 'selection' } : { kind: 'tab', tabId }, row, true);
          return;
        }
        if (!isSelectMode || !selectedTabIds.has(tabId)) return;
        if (e.target && e.target.closest && e.target.closest('[data-stop-propagation], button, input, label, a')) return;
        armPointerDrag(e, { kind: 'selection' }, row, false);
      });
    });

    // Clean up bookmarkTabSourceLabels to avoid memory leaks (query all tabs globally to support multi-window)
    if (showSource) {
      (async () => {
        try {
          if (chrome.storage && chrome.storage.local && chrome.tabs && chrome.tabs.query) {
            const allTabs = await new Promise(resolve => {
              chrome.tabs.query({}, resolve);
            });
            if (allTabs) {
              const activeTabIds = new Set(allTabs.map(t => String(t.id)));
              let changed = false;
              for (const tid in lastTabSourceLabels) {
                if (!activeTabIds.has(tid)) {
                  delete lastTabSourceLabels[tid];
                  changed = true;
                }
              }
              if (changed) {
                await chrome.storage.local.set({ bookmarkTabSourceLabels: lastTabSourceLabels });
              }
            }
          }
        } catch (_) {}
      })();
    }
  }

  // 6. 获取当前状态并更新列表
  function scheduleRefreshTabsList(delayMs = 40) {
    if (refreshCoalesceTimer) {
      clearTimeout(refreshCoalesceTimer);
    }
    refreshCoalesceTimer = setTimeout(() => {
      refreshCoalesceTimer = null;
      refreshTabsList();
    }, delayMs);
  }

  async function refreshTabsList() {
    if (!chrome || !chrome.tabs) return;
    if ((dragSession && dragSession.active) || isApplyingDropMove) {
      pendingRefreshAfterDrag = true;
      return;
    }
    if (refreshInFlightPromise) {
      pendingRefreshQueued = true;
      return refreshInFlightPromise;
    }

    refreshInFlightPromise = (async () => {
      try {
        if (currentWindowId === null) {
          const currentWin = await new Promise(resolve => {
            chrome.windows.getCurrent({ populate: false }, resolve);
          });
          if (currentWin) {
            currentWindowId = currentWin.id;
          }
        }

        if (currentWindowId === null) return;

        // 1. 获取所有标签页
        const tabs = await new Promise(resolve => {
          chrome.tabs.query({ windowId: currentWindowId }, resolve);
        });
        currentWindowTabs = Array.isArray(tabs) ? tabs : [];

        // 2. 获取标签分组
        let groups = [];
        if (chrome.tabGroups && chrome.tabGroups.query) {
          groups = await new Promise(resolve => {
            chrome.tabGroups.query({ windowId: currentWindowId }, resolve);
          });
        }

        // 3. 获取所有工作区窗口数量
        if (chrome.windows && chrome.windows.getAll) {
          const allWins = await new Promise(resolve => {
            chrome.windows.getAll({ populate: false }, resolve);
          });
          const metaWindowCountEl = document.getElementById('metaWindowCount');
          if (metaWindowCountEl && allWins) {
            metaWindowCountEl.textContent = allWins.length;
          }
        }

        // 4. 获取所有标签来源信息
        let tabSourceLabels = {};
        try {
          if (chrome.storage && chrome.storage.local) {
            const data = await chrome.storage.local.get(['bookmarkTabSourceLabels']);
            tabSourceLabels = data.bookmarkTabSourceLabels || {};
          }
        } catch (_) {}

        // 5. 渲染前先预热官方 FaviconCache 内存缓存，保证首帧直接命中 data:image 缓存而不闪烁
        const otherTabs = getVisibleOtherTabs(currentWindowTabs);
        const urlsToWarm = otherTabs.map(t => getTabEffectiveUrl(t)).filter(Boolean);
        await prewarmFavicons(urlsToWarm);

        if ((dragSession && dragSession.active) || isApplyingDropMove) {
          pendingRefreshAfterDrag = true;
          return;
        }

        // 6. 渲染 UI
        renderTabsUI(currentWindowTabs, groups, tabSourceLabels);

      } catch (e) {
        console.warn('[window_marker] refreshTabsList failed:', e);
      } finally {
        refreshInFlightPromise = null;
        if (pendingRefreshQueued) {
          pendingRefreshQueued = false;
          scheduleRefreshTabsList(16);
        }
      }
    })();

    return refreshInFlightPromise;
  }

  // 7. 获取并渲染关联的书签 (仅永久栏目且提供了 nid 时)
  async function loadAssociatedBookmarks() {
    if (!chrome || !chrome.bookmarks) return;

    if (lt === 'permanent' && nid) {
      try {
        const bookmarksPanel = document.getElementById('bookmarksPanel');
        const bookmarkListEl = document.getElementById('bookmarkList');
        const bookmarkCountEl = document.getElementById('bookmarkCount');

        if (!bookmarksPanel || !bookmarkListEl) return;

        const tree = await new Promise(resolve => {
          chrome.bookmarks.getSubTree(nid, resolve);
        });

        if (!tree || !tree[0] || !tree[0].children) {
          bookmarksPanel.style.display = 'none';
          return;
        }

        const list = tree[0].children.filter(item => item.url);
        if (list.length === 0) {
          bookmarksPanel.style.display = 'none';
          return;
        }

        await prewarmFavicons(list.map(item => item && item.url).filter(Boolean));

        bookmarkCountEl.textContent = list.length;
        bookmarksPanel.style.display = 'flex';

        bookmarkListEl.innerHTML = list.map(item => {
          const domain = extractDisplayDomain(item.url);
          const resolvedSrc = resolveTabIconSrc({ url: item.url }, item.url);
          return `
            <tr class="tab-row" data-url="${escapeHTML(item.url)}">
              <td style="text-align: center; padding-left: 4px !important; padding-right: 4px !important;">
                <div class="cell-icon" style="margin: 0 auto;">
                  <img class="marker-favicon-img" data-url="${escapeHTML(item.url || '')}" src="${escapeHTML(resolvedSrc)}" />
                </div>
              </td>
              <td>
                <div class="cell-title" title="${escapeHTML(item.title || '')}">${escapeHTML(item.title || 'Untitled Bookmark')}</div>
              </td>
              <td>
                <div class="cell-domain" title="${escapeHTML(item.url || '')}">${escapeHTML(domain)}</div>
              </td>
              <td style="text-align: center;" data-stop-propagation>
                <div class="action-buttons">
                  <button class="btn btn-sm btn-primary action-open" title="${t_str.actionOpen}">
                    <i class="fas fa-external-link-alt"></i>
                  </button>
                </div>
              </td>
            </tr>
          `;
        }).join('');
        bindInlineReplacementHandlers(bookmarkListEl);

        // 绑定书签的整行点击打开 / 激活事件
        bookmarkListEl.querySelectorAll('tr').forEach(row => {
          const url = row.dataset.url;
          if (!url) return;

          const triggerOpen = async () => {
            const tabs = await new Promise(resolve => {
              chrome.tabs.query({ windowId: currentWindowId }, resolve);
            });
            const existingTab = tabs.find(t => getTabEffectiveUrl(t) === url);
            if (existingTab && existingTab.id != null) {
              chrome.tabs.update(existingTab.id, { active: true });
            } else {
              chrome.tabs.create({ windowId: currentWindowId, url: url, active: true });
            }
          };

          row.addEventListener('click', triggerOpen);

          const openBtn = row.querySelector('.action-open');
          if (openBtn) {
            openBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              triggerOpen();
            });
          }
        });

      } catch (err) {
        console.warn('[window_marker] loadAssociatedBookmarks failed:', err);
      }
    }
  }

  // 安全过滤 HTML
  function escapeHTML(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // 8. 设置事件监听与主题/语言同步
  function setupTabListeners() {
    if (chrome && chrome.tabs) {
      chrome.tabs.onCreated.addListener((tab) => {
        if (tab && typeof tab.windowId === 'number' && currentWindowId !== null && tab.windowId !== currentWindowId) {
          return;
        }
        if (tab && isSelfMarkerTab(tab)) return;
        scheduleRefreshTabsList(40);
      });
      chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        if (tab && typeof tab.windowId === 'number' && currentWindowId !== null && tab.windowId !== currentWindowId) {
          return;
        }
        if (tab && isSelfMarkerTab(tab)) return;
        if (changeInfo && typeof changeInfo === 'object') {
          if (changeInfo.favIconUrl && tab) {
            const effUrl = getTabEffectiveUrl(tab);
            const idx = currentWindowTabs.findIndex(t => t && t.id === tab.id);
            if (idx !== -1) {
              currentWindowTabs[idx] = { ...currentWindowTabs[idx], ...tab };
            }
            const tabListEl = document.getElementById('tabList');
            const rowImg = tabListEl && tabListEl.querySelector(`.tab-row[data-tab-id="${tabId}"] .cell-icon img`);
            if (rowImg && effUrl) {
              applyFaviconSrcIfNeeded(rowImg, resolveTabIconSrc(tab, effUrl), effUrl);
            } else if (effUrl) {
              backfillLiveTabFavicon(tab, effUrl);
            }
          }
          const hasStructuralOrTextChange = (
            'title' in changeInfo ||
            'url' in changeInfo ||
            'groupId' in changeInfo ||
            'pinned' in changeInfo ||
            'active' in changeInfo ||
            changeInfo.status === 'complete'
          );
          if (!hasStructuralOrTextChange) return;
        }
        scheduleRefreshTabsList(40);
      });
      chrome.tabs.onRemoved.addListener((_tabId, removeInfo) => {
        if (removeInfo && typeof removeInfo.windowId === 'number' && currentWindowId !== null && removeInfo.windowId !== currentWindowId) {
          return;
        }
        scheduleRefreshTabsList(30);
      });
      chrome.tabs.onActivated.addListener((activeInfo) => {
        handleTabActivatedInPlace(activeInfo);
      });
      chrome.tabs.onMoved.addListener((_tabId, moveInfo) => {
        if (moveInfo && typeof moveInfo.windowId === 'number' && currentWindowId !== null && moveInfo.windowId !== currentWindowId) {
          return;
        }
        scheduleRefreshTabsList(30);
      });
      if (chrome.tabs.onAttached && chrome.tabs.onAttached.addListener) {
        chrome.tabs.onAttached.addListener((_tabId, attachInfo) => {
          if (attachInfo && typeof attachInfo.newWindowId === 'number' && currentWindowId !== null && attachInfo.newWindowId !== currentWindowId) {
            return;
          }
          scheduleRefreshTabsList(30);
        });
      }
      if (chrome.tabs.onDetached && chrome.tabs.onDetached.addListener) {
        chrome.tabs.onDetached.addListener((_tabId, detachInfo) => {
          if (detachInfo && typeof detachInfo.oldWindowId === 'number' && currentWindowId !== null && detachInfo.oldWindowId !== currentWindowId) {
            return;
          }
          scheduleRefreshTabsList(30);
        });
      }
    }

    if (chrome && chrome.windows) {
      const updateWindowCountOnly = () => {
        if (!chrome.windows.getAll) return;
        chrome.windows.getAll({ populate: false }, (allWins) => {
          const metaWindowCountEl = document.getElementById('metaWindowCount');
          if (metaWindowCountEl && Array.isArray(allWins)) {
            metaWindowCountEl.textContent = allWins.length;
          }
        });
      };
      if (chrome.windows.onCreated && chrome.windows.onCreated.addListener) {
        chrome.windows.onCreated.addListener(updateWindowCountOnly);
      }
      if (chrome.windows.onRemoved && chrome.windows.onRemoved.addListener) {
        chrome.windows.onRemoved.addListener(updateWindowCountOnly);
      }
    }

    if (chrome && chrome.tabGroups) {
      const handleGroupEvent = (group) => {
        if (group && typeof group.windowId === 'number' && currentWindowId !== null && group.windowId !== currentWindowId) {
          return;
        }
        scheduleRefreshTabsList(30);
      };
      chrome.tabGroups.onCreated.addListener(handleGroupEvent);
      chrome.tabGroups.onUpdated.addListener(handleGroupEvent);
      chrome.tabGroups.onRemoved.addListener(handleGroupEvent);
    }

    // 与官方 FaviconCache 实时同步：接收后台抓到的标签页高分辨率图标 / 清缓存消息
    if (chrome && chrome.runtime && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
      chrome.runtime.onMessage.addListener((message) => {
        if (!message || !message.action) return;
        if (message.action === 'updateFaviconFromTab' && message.url && message.favIconUrl) {
          if (typeof handleIncomingTabFaviconUpdate === 'function') {
            handleIncomingTabFaviconUpdate(message.url, message.favIconUrl);
          }
        } else if (message.action === 'clearFaviconCache' && message.url) {
          if (typeof FaviconCache !== 'undefined' && typeof FaviconCache.clear === 'function') {
            FaviconCache.clear(message.url).then(() => {
              if (typeof updateFaviconImages === 'function') {
                updateFaviconImages(message.url, getOfficialFallbackIcon());
              }
            }).catch(() => {});
          }
        }
      });
    }

    // 监听主应用的主题/语言配置实时同步更新
    if (chrome && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(async (changes, area) => {
        if (area === 'local') {
          if (changes.currentTheme || changes.themePreference) {
            // 只有在用户没有手动更改过本页面主题（无本地 override 记忆）时，才同步主应用的主题更新
            const localOverride = localStorage.getItem('marker_theme_override');
            if (!localOverride) {
              const localPreference = localStorage.getItem('themePreference');
              const changedPreference = changes.themePreference && changes.themePreference.newValue;
              const nextPreference = (changedPreference === 'dark' || changedPreference === 'light' || changedPreference === 'system')
                ? changedPreference
                : ((localPreference === 'dark' || localPreference === 'light' || localPreference === 'system')
                  ? localPreference
                  : (changes.currentTheme ? changes.currentTheme.newValue : 'dark'));
              applyTheme(nextPreference);
            }
          }
          if (changes.preferredLang) {
            lang = changes.preferredLang.newValue;
            syncFaviconLanguageState(lang);
            t_str = i18n[lang] || i18n.zh_CN;
            updateStaticLabels();
            updateTabTitle(lang);
            initUI();
            refreshTabsList();
          }
          if (changes.bookmarkTabSourceLabels) {
            scheduleRefreshTabsList(20);
          }
        }
      });
    }
  }

  // 9. DOM Ready 运行
  // MV3 的 CSP 禁止内联事件属性，这里用正常的事件绑定替代
  function bindInlineReplacementHandlers(root) {
    root.querySelectorAll('[data-stop-propagation]').forEach(el => {
      el.addEventListener('click', (e) => e.stopPropagation());
    });
  }

  document.addEventListener('error', (e) => {
    const target = e.target;
    if (target && target.tagName === 'IMG' && (target.classList.contains('marker-favicon-img') || target.hasAttribute('data-url'))) {
      const failedSrc = target.getAttribute('src') || '';
      const fallback = getOfficialFallbackIcon();
      if (failedSrc && failedSrc !== fallback) {
        failedIconSrcs.add(failedSrc);
        target.src = fallback;
      }
      target.style.display = '';
    }
  }, true);

  async function domReadyInit() {
    await initLanguageAndTheme();
    if (typeof FaviconCache !== 'undefined' && typeof FaviconCache.init === 'function') {
      await FaviconCache.init().catch(() => {});
    }
    initUI();
    initSelectionControls();
    refreshTabsList();
    loadAssociatedBookmarks();
    setupTabListeners();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', domReadyInit, { once: true });
  } else {
    domReadyInit();
  }
})();
