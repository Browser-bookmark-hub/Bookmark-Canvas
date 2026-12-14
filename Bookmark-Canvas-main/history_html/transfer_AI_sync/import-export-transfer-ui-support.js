/*
 * Bookmark-Canvas transfer_AI_sync supplemental extraction
 *
 * Source: history_html/bookmark_canvas_module.js
 *
 * These are import/export-adjacent runtime helpers that live outside the main
 * `// 导入导出功能` block. They are included so the extracted folder covers
 * the button wiring, drag/drop import helpers, positioning, and group drag
 * behavior. It is loaded by history.html before bookmark_canvas_module.js and
 * still expects the original Bookmark-Canvas runtime globals when executed.
 */


function getOverlayContainer() {
    if (typeof window !== 'undefined' && typeof window.getOverlayContainer === 'function' && window.getOverlayContainer !== getOverlayContainer) {
        return window.getOverlayContainer();
    }
    const container = document.querySelector('.canvas-main-container');
    if (container && (document.fullscreenElement === container || 
                      document.webkitFullscreenElement === container || 
                      document.mozFullScreenElement === container || 
                      document.msFullscreenElement === container)) {
        return container;
    }
    return document.body;
}

const __GITHUB_RELOAD_PROGRESS_KEY = 'bcs:github-reload-progress';
let __githubReloadProgressDialog = null;
let __githubReloadProgressTimer = null;

function __githubReloadProgressIsEn() {
    try {
        if (typeof __getLang === 'function') return !!__getLang().isEn;
    } catch (_) { }
    try {
        return String(localStorage.getItem('language') || '').toLowerCase().startsWith('en');
    } catch (_) { }
    return false;
}

function __githubReloadProgressText(zh, en) {
    return __githubReloadProgressIsEn() ? en : zh;
}

function __getGithubReloadProgressCopy(stage) {
    if (stage === 'refreshing') {
        return {
            title: __githubReloadProgressText('正在刷新画布...', 'Refreshing canvas...'),
            text: __githubReloadProgressText('内容已写入，正在刷新并准备定位...', 'Content is saved. Refreshing and preparing to locate...')
        };
    }
    if (stage === 'complete') {
        return {
            title: __githubReloadProgressText('刷新完成', 'Refresh complete'),
            text: __githubReloadProgressText('已完成刷新和定位。', 'Refresh and location complete.')
        };
    }
    return {
        title: __githubReloadProgressText('正在恢复画布...', 'Restoring canvas...'),
        text: __githubReloadProgressText('刷新完成，正在定位导入内容...', 'Refresh complete. Locating imported content...')
    };
}

function __refreshGithubReloadProgressDialogLanguage() {
    if (!__githubReloadProgressDialog) return;
    const copy = __getGithubReloadProgressCopy(__githubReloadProgressDialog.dataset.status || 'restoring');
    const titleEl = __githubReloadProgressDialog.querySelector('.github-progress-title');
    const textEl = __githubReloadProgressDialog.querySelector('.github-progress-text');
    if (titleEl) titleEl.textContent = copy.title;
    if (textEl) textEl.textContent = copy.text;
}

function __readGithubReloadProgressState() {
    try {
        const raw = localStorage.getItem(__GITHUB_RELOAD_PROGRESS_KEY);
        if (!raw) return null;
        const state = JSON.parse(raw);
        const requestedAt = Number(state && state.requestedAt) || 0;
        if (!requestedAt || Date.now() - requestedAt > 2 * 60 * 1000) {
            localStorage.removeItem(__GITHUB_RELOAD_PROGRESS_KEY);
            return null;
        }
        return state && typeof state === 'object' ? state : null;
    } catch (_) {
        try { localStorage.removeItem(__GITHUB_RELOAD_PROGRESS_KEY); } catch (_) { }
        return null;
    }
}

function __persistGithubReloadProgressState(state = {}) {
    try {
        localStorage.setItem(__GITHUB_RELOAD_PROGRESS_KEY, JSON.stringify({
            operation: state.operation || 'reload',
            requestedAt: Date.now()
        }));
    } catch (_) { }
}

function __clearGithubReloadProgressState() {
    if (__githubReloadProgressTimer) {
        clearTimeout(__githubReloadProgressTimer);
        __githubReloadProgressTimer = null;
    }
    try { localStorage.removeItem(__GITHUB_RELOAD_PROGRESS_KEY); } catch (_) { }
}

function __setGithubReloadProgressStatus(options = {}) {
    if (!__githubReloadProgressDialog) return;
    const titleEl = __githubReloadProgressDialog.querySelector('.github-progress-title');
    const textEl = __githubReloadProgressDialog.querySelector('.github-progress-text');
    const bar = __githubReloadProgressDialog.querySelector('.github-progress-bar');
    const pctEl = __githubReloadProgressDialog.querySelector('.github-progress-percentage');
    const iconContainer = __githubReloadProgressDialog.querySelector('.github-progress-icon-container');
    const title = String(options.title || '');
    const text = String(options.text || '');
    const percent = Math.max(0, Math.min(100, Number(options.percent) || 100));
    if (titleEl && title) titleEl.textContent = title;
    if (textEl && text) textEl.textContent = text;
    if (bar) bar.style.width = `${percent}%`;
    if (pctEl) pctEl.textContent = `${percent}%`;
    if (iconContainer && options.success === true) {
        iconContainer.innerHTML = '<span class="github-progress-success-icon"><i class="fas fa-check-circle"></i></span>';
    } else if (iconContainer) {
        iconContainer.innerHTML = '<span class="github-progress-spinner"></span>';
    }
}

function __getGithubReloadProgressOverlayContainer() {
    const container = document.querySelector('.canvas-main-container');
    if (container && (document.fullscreenElement === container ||
                      document.webkitFullscreenElement === container ||
                      document.mozFullScreenElement === container ||
                      document.msFullscreenElement === container)) {
        return container;
    }
    return document.body || document.documentElement;
}

function __showGithubReloadProgressDialog() {
    if (__githubReloadProgressDialog) return;
    const dialog = document.createElement('div');
    const copy = __getGithubReloadProgressCopy('restoring');
    dialog.className = 'github-progress-dialog';
    dialog.dataset.status = 'restoring';
    dialog.innerHTML = `
        <div class="github-progress-content">
            <div class="github-progress-body">
                <div class="github-progress-icon-container">
                    <span class="github-progress-spinner"></span>
                </div>
                <div class="github-progress-title">${__escapeHtml(copy.title)}</div>
                <div class="github-progress-text">${__escapeHtml(copy.text)}</div>
                <div class="github-progress-bar-container">
                    <div class="github-progress-bar" style="width: 100%"></div>
                </div>
                <div class="github-progress-percentage">100%</div>
            </div>
        </div>
    `;
    __getGithubReloadProgressOverlayContainer().appendChild(dialog);
    __githubReloadProgressDialog = dialog;
}

function __finishGithubReloadProgress(text) {
    __clearGithubReloadProgressState();
    if (!__githubReloadProgressDialog) {
        if (typeof window.__restoreOverwriteImportFeedback === 'function') window.__restoreOverwriteImportFeedback();
        return;
    }
    __githubReloadProgressDialog.dataset.status = 'complete';
    __setGithubReloadProgressStatus({
        title: __githubReloadProgressText('刷新完成', 'Refresh complete'),
        text: text || __githubReloadProgressText('已完成刷新和定位。', 'Refresh and location complete.'),
        percent: 100,
        success: true
    });
    setTimeout(() => {
        const dialog = __githubReloadProgressDialog;
        __githubReloadProgressDialog = null;
        try { if (dialog) dialog.remove(); } catch (_) { }
        if (typeof window.__restoreOverwriteImportFeedback === 'function') window.__restoreOverwriteImportFeedback();
    }, 650);
}

function __restoreGithubReloadProgressDialog() {
    const state = __readGithubReloadProgressState();
    if (!state) return;
    __showGithubReloadProgressDialog();
    __githubReloadProgressTimer = setTimeout(() => {
        __finishGithubReloadProgress(__githubReloadProgressText('画布已恢复。', 'Canvas restored.'));
    }, 4000);
}

function __showCanvasReloadProgressBeforeNavigation(options = {}) {
    const operation = String(options.operation || 'reload');
    if (options.persist !== false) {
        __persistGithubReloadProgressState({ operation });
    }
    __showGithubReloadProgressDialog();
    if (__githubReloadProgressDialog) __githubReloadProgressDialog.dataset.status = 'refreshing';
    __setGithubReloadProgressStatus({
        title: String(options.title || __githubReloadProgressText('正在刷新画布...', 'Refreshing canvas...')),
        text: String(options.text || __githubReloadProgressText('内容已写入，正在刷新并准备定位...', 'Content is saved. Refreshing and preparing to locate...')),
        percent: 100
    });
}

function __reloadCanvasDocumentAfterRestore(reason = 'backup-restore', delayMs = 1500) {
    const delay = Math.max(0, Number(delayMs) || 0);
    try {
        if (typeof window !== 'undefined' && typeof window.__reloadCanvasDocumentOnce === 'function') {
            window.__reloadCanvasDocumentOnce(reason, {
                suspendBcsWrites: false,
                delayMs: delay
            });
            return;
        }
    } catch (_) { }
    const reload = () => {
        try { window.location.reload(); } catch (_) { }
    };
    if (delay > 0) {
        try { setTimeout(reload, delay); } catch (_) { reload(); }
    } else {
        reload();
    }
}

function __hideCanvasReloadProgressPanel(options = {}) {
    if (options.clearState !== false) {
        __clearGithubReloadProgressState();
    } else if (__githubReloadProgressTimer) {
        clearTimeout(__githubReloadProgressTimer);
        __githubReloadProgressTimer = null;
    }
    const dialog = __githubReloadProgressDialog;
    __githubReloadProgressDialog = null;
    try { if (dialog) dialog.remove(); } catch (_) { }
}

function __scheduleGithubReloadProgressRestore() {
    const run = () => __restoreGithubReloadProgressDialog();
    if (document.body) {
        run();
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', run, { once: true });
    } else {
        setTimeout(run, 0);
    }
    window.addEventListener('bcs:post-reload-locate-complete', () => {
        __finishGithubReloadProgress(__githubReloadProgressText('已完成刷新和定位。', 'Refresh and location complete.'));
    });
}

__scheduleGithubReloadProgressRestore();
if (typeof window !== 'undefined') {
    window.addEventListener('bcs:language-changed', __refreshGithubReloadProgressDialogLanguage);
    window.__showCanvasReloadProgressBeforeNavigation = __showCanvasReloadProgressBeforeNavigation;
    window.__hideCanvasReloadProgressPanel = __hideCanvasReloadProgressPanel;
}

function __saveImportedTempSectionsDelta(sectionInputs, options = {}) {
    const sections = (Array.isArray(sectionInputs) ? sectionInputs : [sectionInputs])
        .filter((section) => section && typeof section === 'object' && section.id);
    if (!sections.length) return;
    try {
        if (typeof saveCanvasSectionDelta === 'function') {
            saveCanvasSectionDelta({ upsertSections: sections }, options);
            return;
        }
    } catch (_) { }
    try { if (typeof saveTempNodes === 'function') saveTempNodes(options); } catch (_) { }
}

// ---- export-folder-name-helpers: source lines 5-7 ----

// Unified Export Folder Paths - 统一的导出文件夹路径（根据语言动态选择）
const getCanvasExportRootFolder = () => (typeof currentLang !== 'undefined' && currentLang === 'zh_CN') ? '书签画布' : 'Bookmark Canvas';
const getCanvasExportFolder = () => '';
const getCanvasExportDownloadFolder = () => [getCanvasExportRootFolder(), getCanvasExportFolder()].filter(Boolean).join('/');



// ---- geometry helpers ----

function __rectFullyInside(inner, outer, margin = 0) {
    if (!inner || !outer) return false;
    const m = (typeof margin === 'number' && isFinite(margin)) ? margin : 0;
    return (
        inner.x >= outer.x + m &&
        inner.y >= outer.y + m &&
        inner.x + inner.w <= outer.x + outer.w - m &&
        inner.y + inner.h <= outer.y + outer.h - m
    );
}

// ---- import-auto-position-helper: source lines 3092-3234 ----

let importPositionOffset = 0;

function findAvailablePositionInViewport(width = null, height = null) {
    if (typeof window !== 'undefined' && typeof window.calculateUnifiedCanvasImportPlacement === 'function') {
        const unified = window.calculateUnifiedCanvasImportPlacement(width, height);
        if (unified && typeof unified === 'object' && Number.isFinite(unified.x) && Number.isFinite(unified.y)) {
            return {
                x: unified.x,
                y: unified.y,
                needsHigherZIndex: unified.needsHigherZIndex !== false
            };
        }
    }
    const defaults = getTempSectionBaseSize();
    const resolvedWidth = Number.isFinite(width) ? width : defaults.width;
    const resolvedHeight = Number.isFinite(height) ? height : defaults.height;
    const workspace = document.getElementById('canvasWorkspace');
    if (!workspace) {
        return { x: 100, y: 100, needsHigherZIndex: false };
    }

    const rect = workspace.getBoundingClientRect();
    const zoom = CanvasState.zoom || 1;
    const panX = CanvasState.panOffsetX || 0;
    const panY = CanvasState.panOffsetY || 0;

    // 计算当前视口中心的 Canvas 坐标
    const viewportCenterScreenX = rect.width / 2;
    const viewportCenterScreenY = rect.height / 2;
    const viewportCenterCanvasX = (viewportCenterScreenX - panX) / zoom;
    const viewportCenterCanvasY = (viewportCenterScreenY - panY) / zoom;

    // 计算当前视口边界的 Canvas 坐标（用于 clamp，确保新元素在视口内可见）
    const viewportLeftCanvasX = (0 - panX) / zoom;
    const viewportTopCanvasY = (0 - panY) / zoom;
    const viewportRightCanvasX = (rect.width - panX) / zoom;
    const viewportBottomCanvasY = (rect.height - panY) / zoom;

    // 位置策略：
    // - 默认落点在“当前视口中心偏右一点”的空白区域（右偏移以屏幕像素为基准，跨缩放一致）
    // - 多次导入时，轻微右下错位（同样以屏幕像素为基准）
    // - 额外：尽量避免与现有栏目重叠
    // - 最终 clamp 到当前视口内，避免跑到很远的右侧
    const marginPx = 24;
    const marginX = marginPx / zoom;
    const marginY = marginPx / zoom;

    const baseRightBiasPx = Math.min(200, rect.width * 0.18); // 视口宽度的 18%，上限 200px
    const baseRightBiasX = baseRightBiasPx / zoom;

    const clampWithin = (value, min, max) => {
        if (!(typeof min === 'number' && isFinite(min))) return value;
        if (!(typeof max === 'number' && isFinite(max))) return value;
        // 若元素尺寸大于视口，min/max 会反转；此时不强行 clamp（避免跳到奇怪的位置）
        if (max < min) return value;
        return Math.min(max, Math.max(min, value));
    };

    const padPx = 16; // 期望与其它栏目保持的最小间距（屏幕像素）
    const pad = padPx / zoom;

    const overlaps = (ax, ay, aw, ah, bx, by, bw, bh) => {
        if (![ax, ay, aw, ah, bx, by, bw, bh].every(v => typeof v === 'number' && isFinite(v))) return false;
        return !(
            ax + aw + pad <= bx ||
            bx + bw + pad <= ax ||
            ay + ah + pad <= by ||
            by + bh + pad <= ay
        );
    };

    const collidesWithExisting = (x, y) => {
        // 1. 永久栏目主卡片（优先读取状态，避免 DOM 强制重排）
        try {
            const permSize = (typeof getPermanentSectionBaseSize === 'function') ? getPermanentSectionBaseSize() : { width: 600, height: 600 };
            const permPos = (CanvasState && CanvasState.permanentPosition) || {};
            const px = Number.isFinite(Number(permPos.left)) ? Number(permPos.left) : 0;
            const py = Number.isFinite(Number(permPos.top)) ? Number(permPos.top) : 0;
            const pw = Number.isFinite(Number(permPos.width)) ? Number(permPos.width) : (permSize.width || 600);
            const ph = Number.isFinite(Number(permPos.height)) ? Number(permPos.height) : (permSize.height || 600);
            if (overlaps(x, y, resolvedWidth, resolvedHeight, px, py, pw, ph)) return true;
        } catch (_) { }

        // 2. 永久栏目副本
        try {
            const copyStateById = CanvasState.permanentLayout && CanvasState.permanentLayout.copiesById && typeof CanvasState.permanentLayout.copiesById === 'object'
                ? CanvasState.permanentLayout.copiesById
                : {};
            const existingMeta = (typeof __readPermanentSectionCopies === 'function')
                ? ((__readPermanentSectionCopies() || []).filter(item => item && item.id))
                : [];
            const permSize = (typeof getPermanentSectionBaseSize === 'function') ? getPermanentSectionBaseSize() : { width: 600, height: 600 };
            for (const meta of existingMeta) {
                const copyId = meta.id;
                const cardState = copyStateById[copyId] || {};
                const cx = Number.isFinite(Number(cardState.left)) ? Number(cardState.left) : 0;
                const cy = Number.isFinite(Number(cardState.top)) ? Number(cardState.top) : 0;
                const cw = Number.isFinite(Number(cardState.width)) ? Number(cardState.width) : (permSize.width || 600);
                const ch = Number.isFinite(Number(cardState.height)) ? Number(cardState.height) : (permSize.height || 600);
                if (overlaps(x, y, resolvedWidth, resolvedHeight, cx, cy, cw, ch)) return true;
            }
        } catch (_) { }

        // 3. 临时栏目
        for (const sec of (CanvasState.tempSections || [])) {
            if (!sec) continue;
            // 自己还没 push 进 tempSections，此处无需排除 id
            const sx = Number(sec.x);
            const sy = Number(sec.y);
            const sw = Number(sec.width);
            const sh = Number(sec.height);
            if (overlaps(x, y, resolvedWidth, resolvedHeight, sx, sy, sw, sh)) return true;
        }

        // 4. Markdown/空白卡片与卡片组
        for (const node of (CanvasState.mdNodes || [])) {
            if (!node) continue;
            const nx = Number(node.x);
            const ny = Number(node.y);
            const nw = Number(node.width) || 200;
            const nh = Number(node.height) || 100;
            if (overlaps(x, y, resolvedWidth, resolvedHeight, nx, ny, nw, nh)) return true;
        }
        return false;
    };

    const baseX = viewportCenterCanvasX - resolvedWidth / 2 + baseRightBiasX;
    const baseY = viewportCenterCanvasY - resolvedHeight / 2;

    // 搜索候选点：优先“偏右”，上下交替扩展；步长按元素尺寸计算，保证连续导入不会重叠/内嵌
    const minStepPx = 44;
    const stepX = Math.max((resolvedWidth + pad * 2), (minStepPx / zoom));
    const stepY = Math.max((resolvedHeight * 0.65 + pad * 2), ((minStepPx * 0.6) / zoom));
    const yMultipliers = [0, 1, -1, 2, -2, 3, -3, 4, -4];
    const xMultipliers = [0, 1, 2, 3, 4, 5, 6];

    let targetX = baseX;
    let targetY = baseY;
    let found = false;

    const seedX = ((importPositionOffset % 3) * 10) / zoom;
    const seedY = ((importPositionOffset % 5) * 8) / zoom;

    for (let xi = 0; xi < xMultipliers.length && !found; xi++) {
        for (let yi = 0; yi < yMultipliers.length && !found; yi++) {
            const x = clampWithin(
                baseX + xMultipliers[xi] * stepX + seedX,
                viewportLeftCanvasX + marginX,
                viewportRightCanvasX - resolvedWidth - marginX
            );
            const y = clampWithin(
                baseY + yMultipliers[yi] * stepY + seedY,
                viewportTopCanvasY + marginY,
                viewportBottomCanvasY - resolvedHeight - marginY
            );
            if (!collidesWithExisting(x, y)) {
                targetX = x;
                targetY = y;
                found = true;
            }
        }
    }

    // 如果都碰撞，至少保证在视口内
    if (!found) {
        targetX = clampWithin(
            baseX + seedX,
            viewportLeftCanvasX + marginX,
            viewportRightCanvasX - resolvedWidth - marginX
        );
        targetY = clampWithin(
            baseY + seedY,
            viewportTopCanvasY + marginY,
            viewportBottomCanvasY - resolvedHeight - marginY
        );
    }

    // 更新偏移计数器（循环使用，避免偏移过大）
    importPositionOffset = (importPositionOffset + 1) % 8;

    return {
        x: targetX,
        y: targetY,
        needsHigherZIndex: true  // 所有导入的栏目都设置更高z-index，确保可见
    };
}



// ---- drag-drop-bookmark-import-helpers: source lines 5075-5768 ----

async function handleSingleUrlDrop(url, htmlData, dropX, dropY) {
    const { isEn } = __getLang();

    // 从 HTML 获取标题
    let title = '';
    if (htmlData) {
        const match = htmlData.match(/<a[^>]*>([^<]*)<\/a>/i);
        if (match && match[1]) {
            title = match[1].trim();
        }
    }

    // 尝试在书签库中找到这个 URL
    if (browserAPI && browserAPI.bookmarks) {
        try {
            const results = await browserAPI.bookmarks.search({ url: url });
            if (results && results.length > 0) {
                const bookmark = results[0];
                let parentId = String(bookmark.parentId); // 确保是字符串

                ;

                // 根级文件夹的 ID（不应该导入整个根文件夹）
                const rootFolderIds = ['0', '1', '2']; // 0=root, 1=Bookmarks Bar, 2=Other Bookmarks
                const isRootFolder = rootFolderIds.includes(parentId);

                // 获取父文件夹信息
                if (parentId) {
                    const parents = await browserAPI.bookmarks.get(parentId);
                    if (parents && parents[0] && !parents[0].url) {
                        const parentFolder = parents[0];
                        const folderTitle = parentFolder.title || '';

                        // 根级文件夹名称列表（不应该导入整个根文件夹）
                        const rootFolderNames = [
                            'Bookmarks Bar', '书签栏', 'Bookmark Bar',
                            'Other Bookmarks', '其他书签', 'Other bookmarks',
                            'Mobile Bookmarks', '移动设备书签', 'Mobile bookmarks',
                            'Bookmarks', '书签'
                        ];
                        const isRootFolder = rootFolderNames.some(name =>
                            folderTitle.toLowerCase() === name.toLowerCase()
                        );

                        ;

                        if (isRootFolder) {
                            // 书签直接位于根文件夹下，创建单个书签
                            ;
                        } else {
                            // 获取父文件夹内的直接子项数量
                            const children = await browserAPI.bookmarks.getChildren(parentId);
                            const directChildCount = children ? children.length : 0;

                            ;

                            // 如果父文件夹有多个子项，说明用户拖动的是文件夹，自动导入整个文件夹
                            if (directChildCount > 1) {
                                ;
                                await createTempNodeFromBookmarkFolder(parentFolder, dropX, dropY);
                                return;
                            }
                            // 父文件夹只有一个书签，直接创建单个书签
                        }
                    }
                }
            }
        } catch (error) {
            console.warn('[Canvas] 查找书签失败:', error);
        }
    }

    // 如果无法找到父文件夹，或父文件夹只有一个书签，直接创建单个书签的临时栏目
    await createTempNodeFromBrowserBookmark({
        title: title || url,
        url: url,
        type: 'bookmark'
    }, dropX, dropY);
}

function __escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 显示导入选择对话框：让用户选择导入单个书签还是整个文件夹
 */
async function showImportChoiceDialog(bookmark, parentFolder, dropX, dropY) {
    const { isEn } = __getLang();

    // 移除已有的对话框
    const existingDialog = document.getElementById('importChoiceDialog');
    if (existingDialog) existingDialog.remove();

    // 获取文件夹内的书签数量
    let folderBookmarkCount = 0;
    try {
        const subTree = await browserAPI.bookmarks.getSubTree(parentFolder.id);
        if (subTree && subTree[0]) {
            const countBookmarks = (node) => {
                let count = 0;
                if (node.url) count = 1;
                if (node.children) {
                    for (const child of node.children) {
                        count += countBookmarks(child);
                    }
                }
                return count;
            };
            folderBookmarkCount = countBookmarks(subTree[0]);
        }
    } catch (e) { }

    const bookmarkTitleEsc = __escapeHtml(bookmark && (bookmark.title || bookmark.url));
    const parentFolderTitleEsc = __escapeHtml(parentFolder && parentFolder.title);

    // 创建对话框
    const dialog = document.createElement('div');
    dialog.id = 'importChoiceDialog';
    dialog.className = 'import-dialog';
    dialog.innerHTML = `
        <div class="import-dialog-content" style="max-width: 420px;">
            <div class="import-dialog-header">
                <h3>${isEn ? 'Import Options' : '导入选项'}</h3>
                <button class="import-dialog-close"><i class="fas fa-times"></i></button>
            </div>
            <div class="import-dialog-body">
                <p style="margin-bottom: 16px; color: var(--text-secondary);">
                    ${isEn
            ? `This bookmark is in folder "${parentFolderTitleEsc}". What would you like to import?`
            : `此书签位于文件夹「${parentFolderTitleEsc}」中，您要导入什么？`}
                </p>
                <div class="import-options">
                    <button class="import-option-btn" id="importSingleBtn">
                        <i class="fas fa-bookmark" style="color: var(--accent-primary);"></i>
                        <div style="flex: 1; text-align: left;">
                            <div style="font-weight: 600;">${isEn ? 'Single Bookmark' : '单个书签'}</div>
                            <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">
                                ${bookmarkTitleEsc}
                            </div>
                        </div>
                    </button>
                    <button class="import-option-btn" id="importFolderBtn">
                        <i class="fas fa-folder" style="color: var(--warning);"></i>
                        <div style="flex: 1; text-align: left;">
                            <div style="font-weight: 600;">${isEn ? 'Entire Folder' : '整个文件夹'}</div>
                            <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">
                                ${parentFolderTitleEsc} (${folderBookmarkCount} ${isEn ? 'bookmarks' : '个书签'})
                            </div>
                        </div>
                    </button>
                </div>
            </div>
        </div>
    `;

    getOverlayContainer().appendChild(dialog);

    // 绑定事件
    dialog.querySelector('.import-dialog-close').onclick = () => dialog.remove();
    dialog.onclick = (e) => {
        if (e.target === dialog) dialog.remove();
    };

    dialog.querySelector('#importSingleBtn').onclick = async () => {
        dialog.remove();
        await createTempNodeFromBrowserBookmark({
            title: bookmark.title || bookmark.url,
            url: bookmark.url,
            type: 'bookmark'
        }, dropX, dropY);
    };

    dialog.querySelector('#importFolderBtn').onclick = async () => {
        dialog.remove();
        await createTempNodeFromBookmarkFolder(parentFolder, dropX, dropY);
    };
}

/**
 * 获取书签的祖先路径（从根到当前节点的 ID 列表）
 */
async function getBookmarkAncestorPath(bookmarkId) {
    const path = [];
    let currentId = bookmarkId;

    try {
        while (currentId && currentId !== '0') {
            path.unshift(currentId);
            const nodes = await browserAPI.bookmarks.get(currentId);
            if (nodes && nodes[0] && nodes[0].parentId) {
                currentId = nodes[0].parentId;
            } else {
                break;
            }
        }
    } catch (e) {
        console.warn('[Canvas] 获取书签祖先路径失败:', e);
    }

    return path;
}

/**
 * 找到多个路径的最近公共祖先
 * @param {Array<Array<string>>} paths - 多个祖先路径数组
 * @returns {string|null} - 最近公共祖先的 ID
 */
function findLowestCommonAncestor(paths) {
    if (!paths || paths.length === 0) return null;
    if (paths.length === 1) {
        // 单个路径，返回倒数第二个（父文件夹）
        return paths[0].length > 1 ? paths[0][paths[0].length - 2] : null;
    }

    // 找到最短路径长度
    const minLen = Math.min(...paths.map(p => p.length));

    // 从根开始，找最后一个共同的祖先
    let lcaIndex = -1;
    for (let i = 0; i < minLen; i++) {
        const id = paths[0][i];
        if (paths.every(p => p[i] === id)) {
            lcaIndex = i;
        } else {
            break;
        }
    }

    return lcaIndex >= 0 ? paths[0][lcaIndex] : null;
}

/**
 * 从多个 URL 创建临时栏目（文件夹拖拽）
 * 通过书签 API 搜索匹配的书签来获取原始标题和文件夹结构
 */
async function createTempNodeFromMultipleUrls(urls, dropX, dropY) {
    const { isEn } = __getLang();

    if (!urls || urls.length === 0) return;

    // 使用书签 API 搜索每个 URL 对应的书签
    let bookmarks = [];
    let commonParentId = null;
    let commonParentTitle = null;

    if (browserAPI && browserAPI.bookmarks) {
        try {
            // 获取每个 URL 对应的书签及其祖先路径
            const bookmarkInfos = [];

            for (const url of urls) {
                const results = await browserAPI.bookmarks.search({ url: url });
                if (results && results.length > 0) {
                    const bm = results[0];
                    // 获取这个书签的祖先路径
                    const ancestors = await getBookmarkAncestorPath(bm.id);
                    bookmarkInfos.push({
                        bookmark: bm,
                        ancestors: ancestors // 从根到当前的 ID 路径
                    });
                }
            }

            ;

            // 如果成功获取了所有书签信息，找最近公共祖先
            if (bookmarkInfos.length === urls.length && bookmarkInfos.length > 0) {
                // 找到最近公共祖先（LCA）
                const lcaId = findLowestCommonAncestor(bookmarkInfos.map(info => info.ancestors));

                if (lcaId && lcaId !== '0' && lcaId !== '1' && lcaId !== '2') {
                    ;
                    const folder = await browserAPI.bookmarks.get(lcaId);
                    if (folder && folder[0] && !folder[0].url) {
                        // 确认是文件夹，使用 createTempNodeFromBookmarkFolder
                        await createTempNodeFromBookmarkFolder(folder[0], dropX, dropY);
                        return; // 已完成，直接返回
                    }
                }
            }

            // 如果无法确定公共祖先，逐个收集书签信息
            for (const info of bookmarkInfos) {
                bookmarks.push({
                    title: info.bookmark.title || info.bookmark.url,
                    url: info.bookmark.url,
                    parentId: info.bookmark.parentId
                });
            }

            // 补充未找到的 URL
            if (bookmarks.length < urls.length) {
                for (const url of urls) {
                    if (!bookmarks.find(b => b.url === url)) {
                        bookmarks.push({ title: url, url: url, parentId: null });
                    }
                }
            }
        } catch (error) {
            console.warn('[Canvas] 搜索书签失败，使用 URL 作为标题:', error);
        }
    }

    // 如果书签 API 搜索失败或未启用，使用 URL 提取标题
    if (bookmarks.length === 0) {
        for (const url of urls) {
            let title = url;
            try {
                const urlObj = new URL(url);
                const pathParts = urlObj.pathname.split('/').filter(p => p);
                if (pathParts.length > 0) {
                    title = decodeURIComponent(pathParts[pathParts.length - 1]) || urlObj.hostname;
                } else {
                    title = urlObj.hostname;
                }
            } catch (e) { }
            bookmarks.push({ title, url, parentId: null });
        }
    }

    // 创建临时栏目
    const sectionId = allocateTempSectionId({
        label: isEn ? 'Drop' : '拖入',
        source: 'browser-drop'
    });
    const items = [];

    for (const bm of bookmarks) {
        items.push({
            id: allocateTempItemId(sectionId),
            sectionId: sectionId,
            title: bm.title,
            url: bm.url,
            type: 'bookmark',
            children: []
        });
    }

    // 使用默认标题格式

    const section = {
        id: sectionId,
        title: getDefaultTempSectionTitle(),
        label: isEn ? 'Drop' : '拖入',  // 左边标签：拖入
        tempKind: 'special',
        color: getSpecialTempSectionDefaultColor(),
        colorLocked: __getDefaultTempColorLockedState(),
        x: dropX,
        y: dropY,
        width: 0,
        height: 0,
        source: 'browser-drop',  // 标记来源
        items: items
    };
    const specialBaseSize = getTempSectionBaseSize(section);
    section.width = specialBaseSize.width;
    section.height = specialBaseSize.height;

    CanvasState.tempSections.push(section);
    renderTempNode(section);
    applyTempSectionAutoSizeIfNeeded(section);

    // 设置更高的 z-index 和呼吸效果
    const nodeElement = document.getElementById(section.id);
    if (nodeElement) {
        nodeElement.style.zIndex = '500';
        pulseBreathingEffect(nodeElement, 1500);
    }

    __saveImportedTempSectionsDelta(section);

    const message = commonParentTitle
        ? (isEn ? `Imported folder "${commonParentTitle}" with ${items.length} bookmarks`
            : `已导入文件夹「${commonParentTitle}」，共 ${items.length} 个书签`)
        : (isEn ? `Created temporary section with ${items.length} bookmarks`
            : `已创建临时栏目，包含 ${items.length} 个书签`);
    showCanvasToast(message, 'success');
}

/**
 * 处理文件夹拖拽：通过标题匹配永久栏目中的文件夹
 */
async function handleBrowserBookmarkFolderDrop(folderTitle, dropX, dropY) {
    const { isEn } = __getLang();

    if (!browserAPI || !browserAPI.bookmarks) {
        showCanvasToast(isEn ? 'Bookmarks API not available' : '书签API不可用', 'error');
        return;
    }

    try {
        // 搜索匹配标题的书签节点
        const results = await browserAPI.bookmarks.search({ title: folderTitle });

        // 过滤出文件夹（没有 url 的节点是文件夹）
        const folders = results.filter(node => !node.url);

        if (folders.length === 0) {
            showCanvasToast(
                isEn ? `Folder "${folderTitle}" not found` : `未找到文件夹「${folderTitle}」`,
                'warning'
            );
            return;
        }

        if (folders.length === 1) {
            // 唯一匹配，直接获取内容并创建临时栏目
            await createTempNodeFromBookmarkFolder(folders[0], dropX, dropY);
        } else {
            // 多个匹配，让用户选择
            await showFolderSelectionDialog(folders, dropX, dropY);
        }
    } catch (error) {
        console.error('[Canvas] 搜索书签文件夹失败:', error);
        showCanvasToast(
            isEn ? 'Failed to search bookmark folder' : '搜索书签文件夹失败',
            'error'
        );
    }
}

/**
 * 从书签文件夹创建临时栏目
 */
async function createTempNodeFromBookmarkFolder(folder, dropX, dropY) {
    const { isEn } = __getLang();

    if (!browserAPI || !browserAPI.bookmarks) return;

    try {
        // 获取文件夹的完整子树
        const subTree = await browserAPI.bookmarks.getSubTree(folder.id);
        if (!subTree || !subTree[0]) {
            showCanvasToast(isEn ? 'Folder is empty' : '文件夹为空', 'warning');
            return;
        }

        const folderNode = subTree[0];
        const children = folderNode.children || [];

        if (children.length === 0) {
            showCanvasToast(isEn ? 'Folder is empty' : '文件夹为空', 'warning');
            return;
        }

        // 计算书签总数
        const countBookmarks = (nodes) => {
            let count = 0;
            for (const node of nodes) {
                if (node.url) count++;
                if (node.children) count += countBookmarks(node.children);
            }
            return count;
        };
        const totalCount = countBookmarks(children);

        // 创建临时栏目（使用默认标题格式）
        const sectionId = allocateTempSectionId({
            label: isEn ? 'Drop' : '拖入',
            source: 'browser-drop'
        });
        const section = {
            id: sectionId,
            title: getDefaultTempSectionTitle(),
            label: isEn ? 'Drop' : '拖入',  // 左边标签：拖入
            tempKind: 'special',
            color: getSpecialTempSectionDefaultColor(),
            colorLocked: __getDefaultTempColorLockedState(),
            x: dropX,
            y: dropY,
            width: 0,
            height: 0,
            source: 'browser-drop',  // 标记来源
            items: []
        };
        const specialBaseSize = getTempSectionBaseSize(section);
        section.width = specialBaseSize.width;
        section.height = specialBaseSize.height;

        // 递归转换为临时栏目格式
        const convertToTempItem = (node) => {
            const item = {
                id: allocateTempItemId(sectionId),
                sectionId: sectionId,
                title: node.title || (node.url ? (isEn ? 'Untitled' : '未命名') : (isEn ? 'Folder' : '文件夹')),
                url: node.url || '',
                type: node.url ? 'bookmark' : 'folder',
                children: []
            };

            if (node.children && Array.isArray(node.children)) {
                item.children = node.children.map(convertToTempItem).filter(Boolean);
            }

            return item;
        };

        // 将整个文件夹作为一个顶层项放入临时栏目（保留完整层次结构）
        const folderItem = convertToTempItem(folderNode);
        section.items = [folderItem];

        // Ensure all folders in this section are collapsed recursively
        if (typeof window.collapseTempFoldersRecursively === 'function') {
            window.collapseTempFoldersRecursively(sectionId, section.items);
        }

        // 调试：打印创建的数据结构
        ;
        ;

        CanvasState.tempSections.push(section);
        renderTempNode(section);
        applyTempSectionAutoSizeIfNeeded(section);

        // 设置更高的 z-index
        const nodeElement = document.getElementById(section.id);
        if (nodeElement) {
            nodeElement.style.zIndex = '500';
            pulseBreathingEffect(nodeElement, 1500);
        }

        __saveImportedTempSectionsDelta(section);

        showCanvasToast(
            isEn ? `Imported folder "${folderNode.title}" with ${totalCount} bookmarks`
                : `已导入文件夹「${folderNode.title}」，共 ${totalCount} 个书签`,
            'success'
        );
    } catch (error) {
        console.error('[Canvas] 创建临时栏目失败:', error);
        showCanvasToast(isEn ? 'Failed to import folder' : '导入文件夹失败', 'error');
    }
}

/**
 * 从单个书签创建临时栏目
 */
async function createTempNodeFromBrowserBookmark(bookmark, dropX, dropY) {
    const { isEn } = __getLang();

    // 获取书签的路径
    let sourcePath = '';
    if (browserAPI && browserAPI.bookmarks && bookmark.url) {
        try {
            const results = await browserAPI.bookmarks.search({ url: bookmark.url });
            if (results && results.length > 0 && results[0].parentId) {
                sourcePath = await getBookmarkPathString(results[0].parentId);
            }
        } catch (e) { }
    }

    // 生成标题：时间 + 书签数量 + 来源说明
    const now = new Date();
    const timeStr = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const dateStr = now.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
    const sourceInfo = isEn
        ? `${dateStr} ${timeStr} | 1 bookmark | Browser drop`
        : `${dateStr} ${timeStr} | 1个书签 | 浏览器拖入`;

    // 生成说明：书签路径
    const description = sourcePath
        ? (isEn ? `Source: ${sourcePath}` : `来源路径：${sourcePath}`)
        : '';

    const sectionId = allocateTempSectionId({
        label: isEn ? 'Drop' : '拖入',
        source: 'browser-drop'
    });
    const section = {
        id: sectionId,
        title: sourceInfo,
        descriptionMd: __normalizeCanvasMarkdownSource(description),  // 添加说明
        label: isEn ? 'Drop' : '拖入',  // 左边标签：拖入
        tempKind: 'special',
        color: getSpecialTempSectionDefaultColor(),
        colorLocked: __getDefaultTempColorLockedState(),
        x: dropX,
        y: dropY,
        width: 0,
        height: 0,
        source: 'browser-drop',  // 标记来源
        items: [{
            id: allocateTempItemId(sectionId),
            sectionId: sectionId,
            title: bookmark.title || bookmark.url,
            url: bookmark.url || '',
            type: 'bookmark',
            children: []
        }]
    };
    const baseSize = getTempSectionBaseSize(section);
    section.width = baseSize.width;
    section.height = baseSize.height;

    CanvasState.tempSections.push(section);
    renderTempNode(section);
    applyTempSectionAutoSizeIfNeeded(section);

    // 设置更高的 z-index
    const nodeElement = document.getElementById(section.id);
    if (nodeElement) {
        nodeElement.style.zIndex = '500';
        pulseBreathingEffect(nodeElement, 1500);
    }

    __saveImportedTempSectionsDelta(section);

    showCanvasToast(
        isEn ? 'Created temporary section with 1 bookmark' : '已创建临时栏目，包含 1 个书签',
        'success'
    );
}

/**
 * 显示文件夹选择对话框（当有多个同名文件夹时）
 */
async function showFolderSelectionDialog(folders, dropX, dropY) {
    const { isEn } = __getLang();

    // 移除已有的对话框
    const existingDialog = document.getElementById('folderSelectionDialog');
    if (existingDialog) existingDialog.remove();

    // 获取每个文件夹的路径信息
    const foldersWithPath = await Promise.all(folders.map(async (folder) => {
        let path = folder.title;
        try {
            // 获取父文件夹路径
            let current = folder;
            const pathParts = [folder.title];
            while (current.parentId && current.parentId !== '0') {
                const parents = await browserAPI.bookmarks.get(current.parentId);
                if (parents && parents[0]) {
                    pathParts.unshift(parents[0].title || '');
                    current = parents[0];
                } else {
                    break;
                }
            }
            path = pathParts.filter(p => p).join(' / ');
        } catch (e) {
            console.warn('[Canvas] 获取文件夹路径失败:', e);
        }
        return { ...folder, path };
    }));

    // 创建对话框
    const dialog = document.createElement('div');
    dialog.id = 'folderSelectionDialog';
    dialog.className = 'import-dialog';
    dialog.innerHTML = `
        <div class="import-dialog-content" style="max-width: 500px;">
            <div class="import-dialog-header">
                <h3>${isEn ? 'Multiple folders found' : '找到多个同名文件夹'}</h3>
                <button class="import-dialog-close"><i class="fas fa-times"></i></button>
            </div>
            <div class="import-dialog-body">
                <p style="margin-bottom: 16px; color: var(--text-secondary);">
                    ${isEn ? 'Please select the folder you want to import:' : '请选择要导入的文件夹：'}
                </p>
                <div class="import-options">
                    ${foldersWithPath.map((folder, index) => `
                        <button class="import-option-btn folder-select-btn" data-index="${index}">
                            <i class="fas fa-folder" style="color: var(--warning);"></i>
                            <div style="flex: 1; text-align: left;">
                                <div style="font-weight: 600;">${__escapeHtml(folder.title)}</div>
                                <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">
                                    ${__escapeHtml(folder.path)}
                                </div>
                            </div>
                        </button>
                    `).join('')}
                </div>
            </div>
        </div>
    `;

    getOverlayContainer().appendChild(dialog);

    // 绑定事件
    dialog.querySelector('.import-dialog-close').onclick = () => dialog.remove();
    dialog.onclick = (e) => {
        if (e.target === dialog) dialog.remove();
    };

    dialog.querySelectorAll('.folder-select-btn').forEach(btn => {
        btn.onclick = async () => {
            const index = parseInt(btn.dataset.index, 10);
            const selectedFolder = folders[index];
            dialog.remove();
            await createTempNodeFromBookmarkFolder(selectedFolder, dropX, dropY);
        };
    });
}

// =============================================================================
// Backup dialog (single-slot backup; auto-saved before export; manual + restore).
// =============================================================================

const CANVAS_AUTO_BACKUP_SETTINGS_KEY = 'bcs:auto-backup:settings:v1';
const CANVAS_AUTO_BACKUP_DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    intervalDays: 2,
    lastAutoBackupAt: 0,
    lastAutoBackupOpenDayKey: '',
    lastObservedOpenDayKey: '',
    openedDaysSinceLastBackup: 0
});

function __normalizeAutoBackupIntervalDays(input) {
    const parsed = parseInt(input, 10);
    if (!Number.isFinite(parsed)) return CANVAS_AUTO_BACKUP_DEFAULT_SETTINGS.intervalDays;
    return Math.max(1, Math.min(30, parsed));
}

function __normalizeAutoBackupSettings(raw) {
    const source = (raw && typeof raw === 'object') ? raw : {};
    return {
        enabled: source.enabled !== false,
        intervalDays: __normalizeAutoBackupIntervalDays(source.intervalDays),
        lastAutoBackupAt: Number.isFinite(Number(source.lastAutoBackupAt)) ? Number(source.lastAutoBackupAt) : 0,
        lastAutoBackupOpenDayKey: String(source.lastAutoBackupOpenDayKey || '').trim(),
        lastObservedOpenDayKey: String(source.lastObservedOpenDayKey || '').trim(),
        openedDaysSinceLastBackup: Math.max(0, parseInt(source.openedDaysSinceLastBackup, 10) || 0)
    };
}

function __parsePositiveIntFromTextInput(value, fallback = CANVAS_AUTO_BACKUP_DEFAULT_SETTINGS.intervalDays) {
    const digits = String(value == null ? '' : value).replace(/[^\d]/g, '');
    if (!digits) return __normalizeAutoBackupIntervalDays(fallback);
    return __normalizeAutoBackupIntervalDays(parseInt(digits, 10));
}

async function __storageReadJsonValue(key, fallback = null) {
    const storage = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
    if (storage && typeof storage.get === 'function') {
        const result = await new Promise((resolve) => {
            try {
                storage.get([key], (data) => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        resolve(null);
                        return;
                    }
                    resolve(data && Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null);
                });
            } catch (_) { resolve(null); }
        });
        if (result !== null && typeof result !== 'undefined') return result;
    }

    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
    } catch (_) {
        return fallback;
    }
}

async function __storageWriteJsonValue(key, value) {
    const storage = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
    if (storage && typeof storage.set === 'function') {
        const ok = await new Promise((resolve) => {
            try {
                storage.set({ [key]: value }, () => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        resolve(false);
                        return;
                    }
                    resolve(true);
                });
            } catch (_) { resolve(false); }
        });
        if (ok) return true;
    }

    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch (_) {
        return false;
    }
}

async function __readAutoBackupSettings() {
    const raw = await __storageReadJsonValue(CANVAS_AUTO_BACKUP_SETTINGS_KEY, null);
    return __normalizeAutoBackupSettings(raw);
}

async function __writeAutoBackupSettings(settingsInput) {
    const normalized = __normalizeAutoBackupSettings(settingsInput);
    await __storageWriteJsonValue(CANVAS_AUTO_BACKUP_SETTINGS_KEY, normalized);
    return normalized;
}

function __getOpenDayKey(ts = Date.now()) {
    const date = new Date(Number(ts) || Date.now());
    const pad2 = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// The safety backup and the scheduled backup share one slot.
async function __recordBackupOpenDay(savedAt) {
    const day = __getOpenDayKey(savedAt);
    await __writeAutoBackupSettings({
        ...await __readAutoBackupSettings(),
        lastAutoBackupAt: savedAt,
        lastAutoBackupOpenDayKey: day,
        lastObservedOpenDayKey: day,
        openedDaysSinceLastBackup: 0
    });
}

async function __maybeRunScheduledAutoBackupOnLaunch(options = {}) {
    const silent = !!(options && options.silent);
    const bridge = (typeof window !== 'undefined') ? window.CanvasProtocolBridge : null;
    if (
        !bridge
        || typeof bridge.readBackupSlot !== 'function'
        || typeof bridge.buildExportSandbox !== 'function'
        || typeof bridge.processExportSandboxForExport !== 'function'
        || typeof bridge.writeBackupSlotFromSandbox !== 'function'
    ) {
        return { skipped: true, reason: 'bridge_unavailable' };
    }

    const settings = await __readAutoBackupSettings();
    if (!settings.enabled) return { skipped: true, reason: 'disabled' };

    const now = Date.now();
    const todayOpenDayKey = __getOpenDayKey(now);
    if (settings.lastAutoBackupOpenDayKey && settings.lastAutoBackupOpenDayKey === todayOpenDayKey) {
        return { skipped: true, reason: 'already_backed_up_today' };
    }

    let nextSettings = { ...settings };
    let touchedOpenDayCounter = false;
    if (nextSettings.lastObservedOpenDayKey !== todayOpenDayKey) {
        touchedOpenDayCounter = true;
        nextSettings.lastObservedOpenDayKey = todayOpenDayKey;
        if (nextSettings.openedDaysSinceLastBackup > 0) {
            nextSettings.openedDaysSinceLastBackup += 1;
        } else {
            nextSettings.openedDaysSinceLastBackup = 1;
        }
    }

    if (nextSettings.openedDaysSinceLastBackup < nextSettings.intervalDays) {
        if (touchedOpenDayCounter) {
            await __writeAutoBackupSettings(nextSettings);
        }
        return { skipped: true, reason: 'not_due' };
    }

    const sandbox = await bridge.buildExportSandbox({ reason: 'scheduled-auto-backup' });
    if (!sandbox) return { skipped: true, reason: 'sandbox_unavailable' };
    bridge.processExportSandboxForExport(sandbox);
    // Another page can finish an overwrite while this page builds its snapshot.
    const slot = await bridge.readBackupSlot();
    if (slot?.sandbox?.sandboxOptions?.reason === 'overwrite-import-pre'
        && (__getOpenDayKey(slot.savedAt) === __getOpenDayKey() || Date.now() - slot.savedAt < 300000)) {
        await __recordBackupOpenDay(Date.now());
        return { skipped: true, reason: 'safety_backup' };
    }
    const saved = await bridge.writeBackupSlotFromSandbox(sandbox);
    if (!saved) return { skipped: true, reason: 'write_failed' };
    await __recordBackupOpenDay(saved.savedAt || now);

    if (!silent) {
        const isEn = (typeof currentLang !== 'undefined' && currentLang === 'en');
        const msg = isEn ? 'Auto backup completed.' : '自动备份已完成。';
        try {
            if (typeof showCanvasToast === 'function') showCanvasToast(msg, 'success', 2400);
        } catch (_) { }
    }

    return { skipped: false, savedAt: now };
}

let __autoBackupLaunchCheckStarted = false;
function __scheduleAutoBackupLaunchCheck() {
    if (__autoBackupLaunchCheckStarted) return;
    __autoBackupLaunchCheckStarted = true;
    const maxAttempts = 8;
    const runWithRetry = async (attempt = 0) => {
        try {
            const result = await __maybeRunScheduledAutoBackupOnLaunch({ silent: true });
            if (!result || result.reason === 'bridge_unavailable') {
                if (attempt < maxAttempts) {
                    const delay = 400 + (attempt * 250);
                    setTimeout(() => runWithRetry(attempt + 1), delay);
                }
            }
        } catch (_) {
            if (attempt < maxAttempts) {
                const delay = 500 + (attempt * 300);
                setTimeout(() => runWithRetry(attempt + 1), delay);
            }
        }
    };
    setTimeout(() => runWithRetry(0), 1200);
}

function __normalizeBackupTempStateForExport(tempStateInput, bridge) {
    const source = (tempStateInput && typeof tempStateInput === 'object') ? tempStateInput : {};
    const rawSections = Array.isArray(source.sections) ? source.sections : [];
    const sections = rawSections
        .map((section, index) => {
            if (!section || typeof section !== 'object') return null;
            const fallbackId = String(
                section.id
                || section.sectionId
                || (section.sectionMeta && section.sectionMeta.id)
                || `backup-temp-section-${index + 1}`
            ).trim() || `backup-temp-section-${index + 1}`;

            if (bridge && typeof bridge.restoreTempSectionFromProtocol === 'function') {
                try {
                    const restored = bridge.restoreTempSectionFromProtocol(section, { sectionId: fallbackId });
                    if (restored && typeof restored === 'object') {
                        if (!restored.id) restored.id = fallbackId;
                        return restored;
                    }
                } catch (_) {}
            }

            let cloned = null;
            if (bridge && typeof bridge.cloneForSandbox === 'function') {
                cloned = bridge.cloneForSandbox(section);
            } else {
                try { cloned = JSON.parse(JSON.stringify(section)); } catch (_) { cloned = null; }
            }
            if (!cloned || typeof cloned !== 'object') return null;
            if (!cloned.id) cloned.id = fallbackId;
            return cloned;
        })
        .filter(Boolean);

    return {
        sections,
        mdNodes: Array.isArray(source.mdNodes) ? source.mdNodes : [],
        edges: Array.isArray(source.edges) ? source.edges : []
    };
}

function __getBackupCopyEntriesFromSandbox(sandbox) {
    const copies = (sandbox && sandbox.permCopies && typeof sandbox.permCopies === 'object')
        ? sandbox.permCopies
        : {};
    return Object.keys(copies)
        .map((key) => {
            const normalizedKey = String(key || '').trim();
            if (!normalizedKey.startsWith('bcs:perm:copy-')) return null;
            const copyId = normalizedKey.slice('bcs:perm:copy-'.length).trim();
            if (!copyId) return null;
            return {
                key: normalizedKey,
                copyId,
                payload: (copies[key] && typeof copies[key] === 'object') ? copies[key] : null
            };
        })
        .filter(Boolean);
}

async function __downloadBackupSlotAsImportPackage(slot, options = {}) {
    const isEn = !!(options && options.isEn);

    if (
        typeof __zipStore !== 'function'
        || typeof __buildBcsObsidianPackageFilesFromSnapshot !== 'function'
    ) {
        throw new Error(isEn ? 'Backup export helpers unavailable.' : '备份导出组件不可用。');
    }

    const sandbox = slot && slot.sandbox && typeof slot.sandbox === 'object' ? slot.sandbox : null;
    if (!sandbox) throw new Error(isEn ? 'No backup found.' : '未找到备份。');

    const bridge = (typeof window !== 'undefined') ? window.CanvasProtocolBridge : null;
    const tempState = __normalizeBackupTempStateForExport(sandbox.tempState, bridge);

    const pad2 = (n) => String(n).padStart(2, '0');
    const savedAtTs = Number(slot && slot.savedAt) || Date.now();
    const savedAtDate = new Date(savedAtTs);
    const ymd = `${savedAtDate.getFullYear()}${pad2(savedAtDate.getMonth() + 1)}${pad2(savedAtDate.getDate())}`;
    const hms = `${pad2(savedAtDate.getHours())}${pad2(savedAtDate.getMinutes())}${pad2(savedAtDate.getSeconds())}`;
    const exportRoot = isEn ? `bookmark-canvas-backup-${ymd}-${hms}` : `书签画布-备份-${ymd}-${hms}`;
    const exportFormat = 'json';
    const copyEntries = __getBackupCopyEntriesFromSandbox(sandbox);

    const packageBundle = __buildBcsObsidianPackageFilesFromSnapshot({
        permMain: sandbox.permMain,
        permCopies: sandbox.permCopies,
        tempState,
        canvasState: sandbox.canvasState
    }, {
        isEn,
        exportRoot,
        exportFormat,
        copyEntries,
        idsAlreadySyncIds: true
    });

    const files = packageBundle && Array.isArray(packageBundle.files) ? packageBundle.files : [];
    if (!files.length) {
        throw new Error(isEn ? 'Backup package is empty.' : '备份包内容为空。');
    }

    const zipBlob = __zipStore(files);
    const zipName = (packageBundle && packageBundle.zipName) ? packageBundle.zipName : `${exportRoot}.zip`;
    const zipUrl = URL.createObjectURL(zipBlob);
    const downloadFolder = getCanvasExportDownloadFolder();

    await new Promise((resolve) => {
        const fallbackDownload = () => {
            try {
                const link = document.createElement('a');
                link.href = zipUrl;
                link.download = zipName;
                document.body.appendChild(link);
                link.click();
                try { document.body.removeChild(link); } catch (_) {}
            } catch (_) {}
            resolve();
        };

        if (typeof chrome !== 'undefined' && chrome.downloads && typeof chrome.downloads.download === 'function') {
            chrome.downloads.download({
                url: zipUrl,
                filename: `${downloadFolder}/${zipName}`,
                saveAs: false,
                conflictAction: 'uniquify'
            }, () => {
                if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                    console.warn('[Backup] chrome.downloads.download failed, fallback to <a> tag:', chrome.runtime.lastError);
                    fallbackDownload();
                    return;
                }
                resolve();
            });
            return;
        }

        fallbackDownload();
    });

    setTimeout(() => URL.revokeObjectURL(zipUrl), 10000);
    return { zipName };
}

async function showBackupDialog() {
    const isEn = (typeof currentLang !== 'undefined' && currentLang === 'en');
    const bridge = (typeof window !== 'undefined') ? window.CanvasProtocolBridge : null;
    if (!bridge) {
        alert(isEn ? 'Storage bridge unavailable.' : '存储桥不可用。');
        return;
    }

    const existing = await bridge.readBackupSlot();
    const changedMessage = isEn ? 'The backup has changed. Reopen Backup to review it.' : '备份已变更，请重新打开「备份」核对保存时间。';
    const hasBackupPayload = !!(existing && existing.sandbox);
    const savedAt = existing && existing.savedAt ? new Date(existing.savedAt) : null;
    const autoBackupSettings = await __readAutoBackupSettings();
    const autoBackupEnabled = autoBackupSettings.enabled !== false;
    const autoBackupIntervalDays = __normalizeAutoBackupIntervalDays(autoBackupSettings.intervalDays);
    const savedLabel = savedAt ? savedAt.toLocaleString(isEn ? 'en-US' : 'zh-CN') : (isEn ? 'No backup yet' : '暂无备份');
    const pad2 = (n) => String(n).padStart(2, '0');
    const savedStampDate = savedAt || new Date();
    const savedStamp = `${savedStampDate.getFullYear()}${pad2(savedStampDate.getMonth() + 1)}${pad2(savedStampDate.getDate())}-${pad2(savedStampDate.getHours())}${pad2(savedStampDate.getMinutes())}${pad2(savedStampDate.getSeconds())}`;
    const backupFileNamePreview = `${isEn ? 'bookmark-canvas-backup' : '书签画布-备份'}-${savedStamp}.zip`;
    const backupFileNamePreviewLabel = isEn ? `Backup filename: ${backupFileNamePreview}` : `备份文件名：${backupFileNamePreview}`;
    const backupHintLine1 = isEn
        ? 'A safety backup is saved before local overwrite import and Git pull overwrite import.'
        : '本地「覆盖导入」与从 Git 拉取的「覆盖导入」前会做一次备份，作为安全备份。';
    const autoBackupHintLine = isEn
        ? 'Runs on page/panel open when due by open-day interval.'
        : '按“打开天数”间隔触发：到期后首次打开页面/侧边栏时自动备份。';
    const restoreConfirmLine = isEn
        ? 'This will fully overwrite current local data. Please confirm again.'
        : '这会完整覆盖当前本地数据，请再次确认。';

    return new Promise((resolve) => {
        const dialog = document.createElement('div');
        dialog.className = 'import-dialog';
        dialog.id = 'canvasBackupDialog';
        dialog.innerHTML = `
            <div class="import-dialog-content">
                <div class="import-dialog-header">
                    <h3>${isEn ? 'Backup' : '备份'}</h3>
                    <button class="import-dialog-close" id="closeBackupDialog"><i class="fas fa-times"></i></button>
                </div>
                <div class="import-dialog-body" style="padding: 16px; display: flex; flex-direction: column; min-height: 220px;">
                    <div style="margin-bottom: 10px;">
                        <div style="margin: 0 0 8px;">${isEn ? 'Single-slot backup. Last save:' : '单槽备份。上次保存：'}</div>
                        <div style="margin: 0; font-weight: 600; text-align: center; border: 1px solid var(--border-color, rgba(255,255,255,0.2)); border-radius: 8px; padding: 8px 10px; background: var(--surface-hover, rgba(0,0,0,0.05));">${savedLabel}</div>
                        <div style="margin-top: 6px; font-size: 11px; opacity: 0.72; text-align: center; word-break: break-all;">${backupFileNamePreviewLabel}</div>
                    </div>
                    <div id="autoBackupPanel" style="margin: 0 0 10px; padding: 10px; border: 1px solid var(--border-color, rgba(255,255,255,0.2)); border-radius: 8px; background: var(--surface-hover, rgba(0,0,0,0.05)); transition: opacity .18s ease, filter .18s ease;">
                        <div style="display:flex; align-items:center; justify-content:space-between; gap: 10px;">
                            <label style="display:flex; align-items:center; gap:8px; cursor:pointer; user-select:none;">
                                <input type="checkbox" id="autoBackupEnabledToggle" ${autoBackupEnabled ? 'checked' : ''} />
                                <span style="font-weight:600;">${isEn ? 'Auto Backup' : '自动备份'}</span>
                            </label>
                            <label id="autoBackupIntervalWrap" style="display:flex; align-items:center; gap:4px;">
                                <span style="font-size:12px; opacity:0.9;">${isEn ? 'Interval' : '间隔'}</span>
                                <input type="text" inputmode="numeric" pattern="[0-9]*" id="autoBackupIntervalInput" value="${autoBackupIntervalDays}" style="width:52px; text-align:center; padding:4px 4px; border:1px solid color-mix(in srgb, var(--text-normal, #9ca3af) 22%, transparent); border-radius:6px; background:color-mix(in srgb, var(--surface, #111827) 28%, transparent); color: var(--text-normal, #e5e7eb);" />
                                <span style="font-size:12px; opacity:0.9;">${isEn ? 'days' : '天'}</span>
                            </label>
                        </div>
                        <div style="font-size:12px; margin-top:8px; line-height:1.55; opacity:0.85;">${autoBackupHintLine}</div>
                    </div>
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 10px 0;">
                        <div style="font-size: 12px; color: #f59e0b; line-height: 1.55;">${backupHintLine1}</div>
                        <button type="button" class="import-mode-btn" id="backupDownloadBtn" ${hasBackupPayload ? '' : 'disabled'}>${isEn ? 'Download' : '下载备份'}</button>
                    </div>
                    <div id="backupRestoreConfirmPanel" style="display: none; margin: 0 0 10px; padding: 10px; border: 1px solid var(--border-color, rgba(255,255,255,0.2)); border-radius: 8px; background: var(--surface-hover, rgba(0,0,0,0.05));">
                        <div style="font-size: 12px; line-height: 1.5; margin-bottom: 8px;">${restoreConfirmLine}</div>
                        <div style="display:flex; gap:8px; justify-content:flex-end;">
                            <button type="button" class="import-mode-btn import-mode-btn-cancel" id="backupRestoreSecondCancelBtn">${isEn ? 'Cancel' : '取消'}</button>
                            <button type="button" class="import-mode-btn import-mode-btn-confirm" id="backupRestoreSecondConfirmBtn">${isEn ? 'Confirm Restore' : '确认恢复'}</button>
                        </div>
                    </div>
                    <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:auto;">
                        <button type="button" class="import-mode-btn import-mode-btn-confirm" id="backupManualBtn">${isEn ? 'Manual Backup' : '手动备份'}</button>
                        <button type="button" class="import-mode-btn import-mode-btn-confirm" id="backupRestoreBtn" ${hasBackupPayload ? '' : 'disabled'}>${isEn ? 'Restore' : '恢复'}</button>
                        <button type="button" class="import-mode-btn import-mode-btn-cancel" id="backupCloseBtn">${isEn ? 'Close' : '关闭'}</button>
                    </div>
                </div>
            </div>
        `;
        getOverlayContainer().appendChild(dialog);
        const cleanup = () => { try { dialog.remove(); } catch (_) {} resolve(); };
        document.getElementById('closeBackupDialog').addEventListener('click', cleanup);
        document.getElementById('backupCloseBtn').addEventListener('click', cleanup);

        const restoreBtn = document.getElementById('backupRestoreBtn');
        const restoreConfirmPanel = document.getElementById('backupRestoreConfirmPanel');
        const restoreSecondCancelBtn = document.getElementById('backupRestoreSecondCancelBtn');
        const restoreSecondConfirmBtn = document.getElementById('backupRestoreSecondConfirmBtn');
        const autoBackupEnabledToggle = document.getElementById('autoBackupEnabledToggle');
        const autoBackupIntervalInput = document.getElementById('autoBackupIntervalInput');
        const autoBackupPanel = document.getElementById('autoBackupPanel');
        const autoBackupIntervalWrap = document.getElementById('autoBackupIntervalWrap');
        let restoreInProgress = false;
        window.bindCanvasBackdropDismiss?.(dialog, () => { if (!restoreInProgress) cleanup(); });
        const hideRestoreConfirmPanel = () => {
            if (restoreConfirmPanel) restoreConfirmPanel.style.display = 'none';
        };

        const applyAutoBackupPanelEnabledState = (enabled) => {
            if (autoBackupIntervalInput) autoBackupIntervalInput.disabled = !enabled;
            if (autoBackupIntervalWrap) {
                autoBackupIntervalWrap.style.opacity = enabled ? '1' : '0.55';
                autoBackupIntervalWrap.style.pointerEvents = enabled ? 'auto' : 'none';
            }
            if (autoBackupPanel) {
                autoBackupPanel.style.opacity = enabled ? '1' : '0.62';
                autoBackupPanel.style.filter = enabled ? 'none' : 'grayscale(0.35)';
            }
        };

        const persistAutoBackupSettingsFromUi = async () => {
            const enabled = !!(autoBackupEnabledToggle && autoBackupEnabledToggle.checked);
            const intervalDays = __parsePositiveIntFromTextInput(
                autoBackupIntervalInput && autoBackupIntervalInput.value,
                autoBackupIntervalDays
            );
            if (autoBackupIntervalInput) autoBackupIntervalInput.value = String(intervalDays);
            await __writeAutoBackupSettings({
                ...await __readAutoBackupSettings(),
                enabled,
                intervalDays
            });
            applyAutoBackupPanelEnabledState(enabled);
        };
        if (autoBackupEnabledToggle) {
            autoBackupEnabledToggle.addEventListener('change', () => {
                persistAutoBackupSettingsFromUi().catch(() => {});
            });
        }
        if (autoBackupIntervalInput) {
            applyAutoBackupPanelEnabledState(!!(autoBackupEnabledToggle && autoBackupEnabledToggle.checked));
            autoBackupIntervalInput.addEventListener('input', () => {
                autoBackupIntervalInput.value = String(autoBackupIntervalInput.value || '').replace(/[^\d]/g, '');
            });
            autoBackupIntervalInput.addEventListener('change', () => {
                persistAutoBackupSettingsFromUi().catch(() => {});
            });
            autoBackupIntervalInput.addEventListener('blur', () => {
                persistAutoBackupSettingsFromUi().catch(() => {});
            });
        }

        document.getElementById('backupDownloadBtn').addEventListener('click', async () => {
            try {
                const slot = await bridge.readBackupSlot();
                if (slot?.savedAt !== existing?.savedAt) {
                    alert(changedMessage);
                    cleanup();
                    return;
                }
                if (!slot || !slot.sandbox) {
                    alert(isEn ? 'No backup found.' : '未找到备份。');
                    return;
                }

                const result = await __downloadBackupSlotAsImportPackage(slot, { isEn });
                const msg = isEn
                    ? `Backup package downloaded: ${result && result.zipName ? result.zipName : ''}`
                    : `备份包已下载：${result && result.zipName ? result.zipName : ''}`;
                try { (typeof showCanvasToast === 'function') ? showCanvasToast(msg, 'success', 2500) : null; } catch (_) {}
            } catch (e) {
                console.error('[Backup] download failed:', e);
                alert(isEn ? `Download failed: ${e.message}` : `下载失败：${e.message}`);
            }
        });
        document.getElementById('backupManualBtn').addEventListener('click', async () => {
            try {
                const sandbox = await bridge.buildExportSandbox({ reason: 'manual-backup' });
                if (sandbox) bridge.processExportSandboxForExport(sandbox);
                if (!sandbox || !await bridge.writeBackupSlotFromSandbox(sandbox)) {
                    throw new Error(isEn ? 'Could not save the backup.' : '无法保存备份。');
                }
                const msg = isEn ? 'Manual backup saved.' : '手动备份已保存。';
                try { (typeof showCanvasToast === 'function') ? showCanvasToast(msg, 'success', 3000) : alert(msg); } catch (_) { alert(msg); }
            } catch (e) {
                console.error('[Backup] manual save failed:', e);
                alert(isEn ? `Backup failed: ${e.message}` : `备份失败：${e.message}`);
            }
            cleanup();
        });

        if (restoreSecondCancelBtn) {
            restoreSecondCancelBtn.addEventListener('click', () => {
                if (restoreInProgress) return;
                hideRestoreConfirmPanel();
            });
        }

        if (restoreBtn) {
            restoreBtn.addEventListener('click', () => {
                if (restoreInProgress || !hasBackupPayload) return;
                if (restoreConfirmPanel) restoreConfirmPanel.style.display = 'block';
            });
        }

        if (restoreSecondConfirmBtn) {
            restoreSecondConfirmBtn.addEventListener('click', async () => {
                if (restoreInProgress) return;
                restoreInProgress = true;
                if (restoreSecondConfirmBtn) restoreSecondConfirmBtn.disabled = true;
                if (restoreSecondCancelBtn) restoreSecondCancelBtn.disabled = true;
                if (restoreBtn) restoreBtn.disabled = true;

            try {
                const slot = await bridge.readBackupSlot();
                if (slot?.savedAt !== existing?.savedAt) {
                    alert(changedMessage);
                    cleanup();
                    return;
                }
                if (!slot || !slot.sandbox) {
                    alert(isEn ? 'No backup found.' : '未找到备份。');
                    cleanup();
                    return;
                }
                const sandbox = slot.sandbox;
                // Keep the pre-restore state in memory so a failed destructive
                // rebuild can be rolled back without overwriting the backup
                // slot that is currently being restored.
                let preRestoreSandbox = null;
                try {
                    const current = await bridge.buildExportSandbox({ reason: 'backup-restore-pre' });
                    if (current) {
                        bridge.processExportSandboxForExport(current);
                        preRestoreSandbox = current;
                    }
                } catch (_) {}
                const parsedStorage = {};
                if (sandbox.permMain) parsedStorage['bcs:perm:main'] = sandbox.permMain;
                if (sandbox.canvasState) parsedStorage['bcs:canvas'] = sandbox.canvasState;
                if (sandbox.permCopies && typeof sandbox.permCopies === 'object') {
                    for (const k of Object.keys(sandbox.permCopies)) parsedStorage[k] = sandbox.permCopies[k];
                }
                __showCanvasReloadProgressBeforeNavigation({
                    operation: 'backup-restore',
                    persist: false,
                    title: isEn ? 'Restoring backup...' : '正在恢复备份...',
                    text: isEn ? 'Writing backup into local data...' : '正在将备份写入本地数据...'
                });
                const result = await __performOverwriteImport({
                    parsedTempState: sandbox.tempState,
                    parsedStorage,
                    parsedPrimaryState: null,
                    importFileName: 'backup-slot',
                    internalRestore: true,
                    threshold: 0, // force overwrite branch
                    skipBackupWrite: true, // doc §2.6 step 3: don't overwrite the slot we're restoring from
                    rollbackSandbox: preRestoreSandbox,
                    deferRuntimeApply: true,
                    willReloadAfterImport: true
                });
                if (!result?.success) {
                    __hideCanvasReloadProgressPanel();
                    cleanup();
                    return;
                }
                __showCanvasReloadProgressBeforeNavigation({
                    operation: 'backup-restore',
                    title: isEn ? 'Refreshing canvas...' : '正在刷新画布...',
                    text: isEn ? 'Backup restore is saved. Refreshing and preparing to locate...' : '备份恢复已写入，正在刷新并准备定位...'
                });
                __reloadCanvasDocumentAfterRestore('backup-restore');
            } catch (e) {
                __hideCanvasReloadProgressPanel();
                console.error('[Backup] restore failed:', e);
                alert(isEn ? `Restore failed: ${e.message}` : `恢复失败：${e.message}`);
            }
            cleanup();
            });
        }

        dialog.addEventListener('click', (e) => {
            if (!restoreConfirmPanel || restoreConfirmPanel.style.display === 'none') return;
            const target = e.target;
            if (!(target instanceof Element)) return;
            if (target.id === 'backupRestoreBtn') return;
            if (target.closest('#backupRestoreConfirmPanel')) return;
            hideRestoreConfirmPanel();
        });
    });
}



// ---- toolbar-import-export-bindings: source lines 28699-28720 ----

    // 工具栏按钮
    const importBtn = document.getElementById('importCanvasBtn');
    const exportBtn = document.getElementById('exportCanvasBtn');
    const importOtherBtn = document.getElementById('importCanvasOtherBtn');
    const exportOtherBtn = document.getElementById('exportCanvasOtherBtn');
    const backupBtn = document.getElementById('backupCanvasBtn');
    const backupOtherBtn = document.getElementById('backupCanvasOtherBtn');
    const githubConfigBtn = document.getElementById('githubConfigBtn');
    const githubPushBtn = document.getElementById('githubPushBtn');
    const githubPullBtn = document.getElementById('githubPullBtn');
    const githubConfigOtherBtn = document.getElementById('githubConfigOtherBtn');
    const githubPushOtherBtn = document.getElementById('githubPushOtherBtn');
    const githubPullOtherBtn = document.getElementById('githubPullOtherBtn');

    const __githubSyncLoadedScripts = new Map();
    const __loadGithubSyncScript = (src) => {
        if (__githubSyncLoadedScripts.has(src)) return __githubSyncLoadedScripts.get(src);
        const promise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = () => resolve();
            script.onerror = () => {
                __githubSyncLoadedScripts.delete(src);
                reject(new Error(`Failed to load script: ${src}`));
            };
            document.head.appendChild(script);
        });
        __githubSyncLoadedScripts.set(src, promise);
        return promise;
    };

    const runGithubAction = async (action) => {
        let transfer = (typeof window !== 'undefined') ? window.BookmarkCanvasGithubTransfer : null;
        if (!transfer) {
            try {
                await __loadGithubSyncScript('transfer_AI_sync/github-repo-api.js');
                await __loadGithubSyncScript('transfer_AI_sync/github-package-transfer.js');

                transfer = (typeof window !== 'undefined') ? window.BookmarkCanvasGithubTransfer : null;
            } catch (err) {
                console.error('[GitHub Transfer] failed to load scripts:', err);
                const isEn = (typeof __getLang === 'function' && __getLang().isEn) || (typeof currentLang !== 'undefined' && currentLang === 'en');
                const errorMsg = isEn ? 'Failed to load GitHub module.' : '加载 GitHub 同步模块失败。';
                if (typeof showCanvasToast === 'function') showCanvasToast(errorMsg, 'error', 3000);
                return;
            }
        }
        if (!transfer || typeof transfer[action] !== 'function') return;
        try {
            const result = transfer[action]();
            if (result && typeof result.catch === 'function') {
                result.catch((err) => console.warn('[GitHub Transfer] action failed:', err));
            }
        } catch (err) {
            console.warn('[GitHub Transfer] action failed:', err);
        }
    };

    const closeCanvasManageModal = () => {
        try { document.getElementById('canvasManageModal').style.display = 'none'; } catch (_) { }
    };

    if (importBtn) importBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        showImportDialog();
    });
    if (exportBtn) exportBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        exportCanvas();
    });
    if (backupBtn) backupBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        try { showBackupDialog(); } catch (e) { console.warn(e); }
    });
    if (githubConfigBtn) githubConfigBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        runGithubAction('showConfigDialog');
    });
    if (githubPushBtn) githubPushBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        runGithubAction('push');
    });
    if (githubPullBtn) githubPullBtn.addEventListener('click', () => {
        closeCanvasManageModal();
        runGithubAction('pull');
    });
    if (importOtherBtn) {
        importOtherBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            try { document.getElementById('canvasOtherManageModal').style.display = 'none'; } catch (_) { }
            showImportDialog();
        });
    }
    if (exportOtherBtn) {
        exportOtherBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            try { document.getElementById('canvasOtherManageModal').style.display = 'none'; } catch (_) { }
            exportCanvas();
        });
    }
    if (backupOtherBtn) {
        backupOtherBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            try { document.getElementById('canvasOtherManageModal').style.display = 'none'; } catch (_) { }
            try { showBackupDialog(); } catch (err) { console.warn(err); }
        });
    }
    const bindGithubOtherButton = (button, action) => {
        if (!button) return;
        button.addEventListener('click', (e) => {
            e.stopPropagation();
            try { document.getElementById('canvasOtherManageModal').style.display = 'none'; } catch (_) { }
            runGithubAction(action);
        });
    };
    bindGithubOtherButton(githubConfigOtherBtn, 'showConfigDialog');
    bindGithubOtherButton(githubPushOtherBtn, 'push');
    bindGithubOtherButton(githubPullOtherBtn, 'pull');

    // Auto backup check on first launch in this page context.
    try { __scheduleAutoBackupLaunchCheck(); } catch (_) { }



// ---- card-group-drag-edge-helpers: source lines 13765-13953 ----

function __initCardGroupDragEdgeFollow(meta, containerSection) {
    if (!meta || meta.cardGroupEdgeFollowInit) return;
    meta.cardGroupEdgeFollowInit = true;

    const movedIds = new Set();
    const movedRects = new Map();

    if (containerSection && containerSection.id) {
        movedIds.add(containerSection.id);
        const containerEl = document.getElementById(containerSection.id);
        const domW = containerEl ? (containerEl.offsetWidth || 0) : 0;
        const domH = containerEl ? (containerEl.offsetHeight || 0) : 0;
        movedRects.set(containerSection.id, {
            x: Number(containerSection.x) || 0,
            y: Number(containerSection.y) || 0,
            width: domW || (Number(containerSection.width) || 0),
            height: domH || (Number(containerSection.height) || 0)
        });
    }

    const children = Array.isArray(CanvasState.dragState.childElements) ? CanvasState.dragState.childElements : [];
    children.forEach((child) => {
        if (!child || !child.data || !child.data.id) return;
        const id = child.data.id;
        movedIds.add(id);

        const isTemp = child.type === 'temp-section';
        const childEl = child.element || null;
        const domW = childEl ? (childEl.offsetWidth || 0) : 0;
        const domH = childEl ? (childEl.offsetHeight || 0) : 0;
        const width = domW || Number(child.data.width) || (isTemp ? 360 : 120);
        const height = domH || Number(child.data.height) || (isTemp ? 280 : 60);
        const baseX = (typeof child.startX === 'number') ? child.startX : (Number(child.data.x) || 0);
        const baseY = (typeof child.startY === 'number') ? child.startY : (Number(child.data.y) || 0);

        movedRects.set(id, {
            x: baseX,
            y: baseY,
            width,
            height
        });
    });

    meta.cardGroupMovedIds = movedIds;
    meta.cardGroupMovedRects = movedRects;

    const allEdges = Array.isArray(CanvasState.edges) ? CanvasState.edges : [];
    meta.cardGroupAffectedEdges = allEdges.length
        ? allEdges.filter(e => e && e.id && (movedIds.has(e.fromNode) || movedIds.has(e.toNode)))
        : [];

    const svg = document.querySelector('.canvas-edges');
    if (!svg) {
        meta.cardGroupEdgeDomMap = null;
        return;
    }

    const domMap = new Map();
    const els = svg.querySelectorAll('.canvas-edge, .canvas-edge-glow, .canvas-edge-hit-area, .canvas-edge-label, .canvas-edge-label-bg, foreignObject.edge-label-fo');
    els.forEach((el) => {
        const edgeId = (el && el.dataset && el.dataset.edgeId) ? el.dataset.edgeId : (el ? el.getAttribute('data-edge-id') : null);
        if (!edgeId) return;

        let entry = domMap.get(edgeId);
        if (!entry) {
            entry = { path: null, glow: null, hitArea: null, label: null, labelBg: null, labelFo: null };
            domMap.set(edgeId, entry);
        }

        if (el.classList && el.classList.contains('canvas-edge-hit-area')) {
            entry.hitArea = el;
        } else if (el.classList && el.classList.contains('canvas-edge-glow')) {
            entry.glow = el;
        } else if (el.classList && el.classList.contains('canvas-edge')) {
            entry.path = el;
        } else if (el.classList && el.classList.contains('canvas-edge-label-bg')) {
            entry.labelBg = el;
        } else if (el.classList && el.classList.contains('edge-label-fo')) {
            entry.labelFo = el;
        } else if (el.classList && el.classList.contains('canvas-edge-label')) {
            entry.label = el;
        }
    });
    meta.cardGroupEdgeDomMap = domMap;
}

function __getEdgeCurveMidpointFromAnchors(edge, start, end) {
    if (!edge || !start || !end) return null;
    const x1 = start.x, y1 = start.y;
    const x2 = end.x, y2 = end.y;
    const { cp1x, cp1y, cp2x, cp2y } = computeEdgeControlPoints(x1, y1, x2, y2, edge.fromSide, edge.toSide);
    const midX = (x1 + 3 * cp1x + 3 * cp2x + x2) / 8;
    const midY = (y1 + 3 * cp1y + 3 * cp2y + y2) / 8;
    return { x: midX, y: midY };
}

function __getAnchorPositionForCardGroupDrag(meta, nodeId, side) {
    if (!meta || !nodeId) return getAnchorPosition(nodeId, side);
    if (meta.cardGroupMovedIds && meta.cardGroupMovedIds.has && meta.cardGroupMovedIds.has(nodeId)) {
        const rect = meta.cardGroupMovedRects && meta.cardGroupMovedRects.get ? meta.cardGroupMovedRects.get(nodeId) : null;
        if (rect) {
            const dx = (typeof meta.cardGroupDx === 'number' && isFinite(meta.cardGroupDx)) ? meta.cardGroupDx : 0;
            const dy = (typeof meta.cardGroupDy === 'number' && isFinite(meta.cardGroupDy)) ? meta.cardGroupDy : 0;
            const left = (Number(rect.x) || 0) + dx;
            const top = (Number(rect.y) || 0) + dy;
            const width = Number(rect.width) || 0;
            const height = Number(rect.height) || 0;
            switch (side) {
                case 'top': return { x: left + width / 2, y: top };
                case 'bottom': return { x: left + width / 2, y: top + height };
                case 'left': return { x: left, y: top + height / 2 };
                case 'right': return { x: left + width, y: top + height / 2 };
                default: return { x: left + width / 2, y: top + height / 2 };
            }
        }
    }
    return getAnchorPosition(nodeId, side);
}

function __updateCardGroupDragEdges(meta) {
    if (!meta || !meta.cardGroupDrag) return;

    const edges = Array.isArray(meta.cardGroupAffectedEdges) ? meta.cardGroupAffectedEdges : [];
    if (!edges.length) {
        try { updateEdgeToolbarPosition(); } catch (_) { }
        return;
    }

    const domMap = meta.cardGroupEdgeDomMap;
    if (!domMap || !domMap.get) {
        try { updateEdgeToolbarPosition(); } catch (_) { }
        return;
    }

    edges.forEach((edge) => {
        if (!edge || !edge.id) return;
        const dom = domMap.get(edge.id);
        if (!dom) return;

        const start = __getAnchorPositionForCardGroupDrag(meta, edge.fromNode, edge.fromSide);
        const end = __getAnchorPositionForCardGroupDrag(meta, edge.toNode, edge.toSide);
        const d = (start && end) ? getEdgePathD(start.x, start.y, end.x, end.y, edge.fromSide, edge.toSide) : '';

        if (dom.hitArea) {
            try { dom.hitArea.setAttribute('d', d); } catch (_) { }
        }
        if (dom.path) {
            try { dom.path.setAttribute('d', d); } catch (_) { }
        }
        if (dom.glow) {
            try { dom.glow.setAttribute('d', d); } catch (_) { }
        }

        // 标签/编辑器跟随（不重建，只更新坐标）
        if (!dom.label && !dom.labelBg && !dom.labelFo) return;
        if (!start || !end) return;
        const mid = __getEdgeCurveMidpointFromAnchors(edge, start, end);
        if (!mid) return;

        if (dom.label) {
            try {
                dom.label.setAttribute('x', mid.x);
                dom.label.setAttribute('y', mid.y);
            } catch (_) { }
        }
        if (dom.labelBg) {
            try {
                const w = parseFloat(dom.labelBg.getAttribute('width')) || 0;
                const h = parseFloat(dom.labelBg.getAttribute('height')) || 0;
                dom.labelBg.setAttribute('x', (mid.x - w / 2).toString());
                dom.labelBg.setAttribute('y', (mid.y - h / 2).toString());
            } catch (_) { }
        }
        if (dom.labelFo) {
            try {
                const w = parseFloat(dom.labelFo.getAttribute('width')) || 0;
                const h = parseFloat(dom.labelFo.getAttribute('height')) || 0;
                dom.labelFo.setAttribute('x', (mid.x - w / 2).toString());
                dom.labelFo.setAttribute('y', (mid.y - h / 2).toString());
            } catch (_) { }
        }
    });

    try { updateEdgeToolbarPosition(); } catch (_) { }
}

function __scheduleCardGroupDragEdgeUpdate(meta) {
    if (!meta || !meta.cardGroupDrag) return;
    if (meta.cardGroupEdgeRaf) return;
    meta.cardGroupEdgeRaf = requestAnimationFrame(() => {
        meta.cardGroupEdgeRaf = 0;
        try { __updateCardGroupDragEdges(meta); } catch (_) { }
    });
}
