// Local extension-page adapter. No content-script, message or network entry point.
(() => {
    'use strict';
    const apiVersion = 1;
    const session = crypto.randomUUID();
    const encoder = new TextEncoder();
    const maxBytes = 64 * 1024 * 1024;
    const maxChunkBytes = 256 * 1024;
    const maxUploads = 4;
    const maxLiveReceipts = 256;
    const maxIdMaps = 32;
    const directory = () => window.CanvasSidebarDirectory;
    const workspace = () => document.getElementById('canvasWorkspace');
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const temporaryPins = new Map();
    const prefix = 'canvas-import:v1:';
    const mapPrefix = 'canvas-import-map:v1:';
    const mapIndexKey = 'canvas-import-map:index:v1';
    const liveReceipts = new Map();
    const idMapCache = new Map();

    function fail(message, details = null) {
        const error = new Error(message);
        if (details) error.details = details;
        throw error;
    }
    const assert = (ok, message, details = null) => { if (!ok) fail(message, details); };
    const validId = id => typeof id === 'string' && id.trim() && id.length <= 256;
    function keys(obj, allowed) {
        assert(obj && typeof obj === 'object' && !Array.isArray(obj) &&
            Object.keys(obj).every(key => allowed.includes(key)), 'Unsupported import parameter');
    }
    async function digest(text) {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    function canonicalJson(value) {
        if (Array.isArray(value)) return '[' + value.map(v => v === undefined ? 'null' : canonicalJson(v)).join(',') + ']';
        if (value && typeof value === 'object') {
            const entries = Object.keys(value).sort()
                .filter(k => value[k] !== undefined)
                .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k]));
            return '{' + entries.join(',') + '}';
        }
        return JSON.stringify(value);
    }
    const byteLength = text => encoder.encode(text).length;
    function setBounded(map, key, value, limit) {
        if (map.has(key)) map.delete(key);
        map.set(key, value);
        while (map.size > limit) {
            const oldest = map.keys().next().value;
            if (oldest === undefined) break;
            map.delete(oldest);
        }
    }

    function ready() {
        assert(location.protocol === 'chrome-extension:' && location.pathname === '/history_html/history.html' &&
            window.top === window && __getCanvasViewPartitionKey() === 'page' && __canvasResearchReady && !__canvasTempStateBcsLoadInProgress &&
            workspace()?.clientWidth && workspace().clientHeight && !__isCanvasNodeMaximizedActive() &&
            !__canvasTempStateRealtimeSyncApplying,
        'Open the full canvas and wait for loading');
    }
    const camera = () => [CanvasState.zoom, CanvasState.panOffsetX, CanvasState.panOffsetY,
        workspace()?.clientWidth, workspace()?.clientHeight].join(',');
    async function stable() {
        let previous = camera();
        for (let i = 0; i < 20; i++) {
            await delay(90);
            ready();
            const current = camera();
            if (previous === current) return;
            previous = current;
        }
        throw new Error('Camera still moving');
    }

    function storageLocalArea() {
        return typeof chrome !== 'undefined' && chrome?.storage?.local ? chrome.storage.local : null;
    }
    async function storageLocalGet(key) {
        const area = storageLocalArea();
        if (!area || typeof area.get !== 'function') return undefined;
        try {
            return await new Promise(resolve => {
                let settled = false;
                const done = result => {
                    if (settled) return;
                    settled = true;
                    resolve(result && typeof result === 'object' ? result[key] : undefined);
                };
                const maybe = area.get([key], done);
                if (maybe && typeof maybe.then === 'function') maybe.then(done, () => done(undefined));
            });
        } catch (_) {
            return undefined;
        }
    }
    async function storageLocalSet(key, value) {
        const area = storageLocalArea();
        if (!area || typeof area.set !== 'function') return false;
        try {
            return await new Promise(resolve => {
                let settled = false;
                const done = ok => {
                    if (settled) return;
                    settled = true;
                    resolve(ok);
                };
                const maybe = area.set({ [key]: value }, () => {
                    done(!(typeof chrome !== 'undefined' && chrome?.runtime?.lastError));
                });
                if (maybe && typeof maybe.then === 'function') maybe.then(() => done(true), () => done(false));
            });
        } catch (_) {
            return false;
        }
    }
    async function storageLocalRemove(keysToRemove) {
        const area = storageLocalArea();
        if (!area || typeof area.remove !== 'function') return false;
        const list = Array.isArray(keysToRemove) ? keysToRemove : [keysToRemove];
        if (!list.length) return true;
        try {
            return await new Promise(resolve => {
                let settled = false;
                const done = ok => {
                    if (settled) return;
                    settled = true;
                    resolve(ok);
                };
                const maybe = area.remove(list, () => {
                    done(!(typeof chrome !== 'undefined' && chrome?.runtime?.lastError));
                });
                if (maybe && typeof maybe.then === 'function') maybe.then(() => done(true), () => done(false));
            });
        } catch (_) {
            return false;
        }
    }

    function readSyncPersistenceVersion() {
        const signalKey = typeof BCS_SIGNAL_KEY === 'string' && BCS_SIGNAL_KEY ? BCS_SIGNAL_KEY : 'bcs:signal';
        let persistedTs = 0;
        try {
            const raw = localStorage.getItem(signalKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                const ts = Number(parsed?.timestamp);
                if (Number.isFinite(ts) && ts > persistedTs) persistedTs = ts;
            }
        } catch (_) { }
        const localTs = Math.max(
            Number(typeof __canvasTempStateLastSavedTimestamp !== 'undefined' ? __canvasTempStateLastSavedTimestamp : 0) || 0,
            Number(typeof __canvasTempStateLastAppliedTimestamp !== 'undefined' ? __canvasTempStateLastAppliedTimestamp : 0) || 0,
            Number(CanvasState?.tempStateTimestamp) || 0
        );
        return { persistedTs, localTs };
    }
    function ensureSyncPersistenceFresh() {
        ready();
        if (typeof __canvasTempStateRealtimeSyncPending !== 'undefined' && __canvasTempStateRealtimeSyncPending) {
            throw new Error('Canvas sync pending from another tab. Wait for sync and retry');
        }
        const version = readSyncPersistenceVersion();
        if (version.persistedTs > 0 && version.persistedTs > version.localTs) {
            throw new Error('Canvas updated in another tab. Wait for sync and retry');
        }
        return version;
    }
    async function readPersistenceVersion() {
        const signalKey = typeof BCS_SIGNAL_KEY === 'string' && BCS_SIGNAL_KEY ? BCS_SIGNAL_KEY : 'bcs:signal';
        const syncVersion = readSyncPersistenceVersion();
        let persistedTs = syncVersion.persistedTs;
        if (typeof __bcsStorageGet === 'function') {
            try {
                const map = await __bcsStorageGet([signalKey]);
                const ts = Number(map?.[signalKey]?.timestamp);
                if (Number.isFinite(ts) && ts > persistedTs) persistedTs = ts;
            } catch (_) { }
        }
        return { persistedTs, localTs: syncVersion.localTs };
    }
    async function ensurePersistenceFresh() {
        ensureSyncPersistenceFresh();
        const version = await readPersistenceVersion();
        if (version.persistedTs > 0 && version.persistedTs > version.localTs) {
            throw new Error('Canvas updated in another tab. Wait for sync and retry');
        }
        return version;
    }

    const rect = node => ({ x: node.x, y: node.y, w: node.width, h: node.height });
    const validRect = r => [r.x, r.y, r.w, r.h].every(v => Number.isFinite(v) && Math.abs(v) <= 1e8)
        && r.w > 0 && r.h > 0;
    const contains = (a, b) => a.x <= b.x && a.y <= b.y &&
        a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
    const mdKind = node => node.subtype === 'card-group' ? 'card-group' : 'md-node';
    const isWorldPlacement = p => Boolean(p.inside || p.near || p.atAnchor || p.x !== undefined);
    const isViewportBound = p => Boolean(p.current || p.keepView || !isWorldPlacement(p));

    function liveSpace() {
        ready();
        const space = calculateUnifiedCanvasImportPlacement(1, 1, { inspectSpace: true });
        const kinds = new Map(CanvasState.mdNodes.map(n => [n.id, mdKind(n)]));
        for (const s of CanvasState.tempSections) kinds.set(s.id, 'temp-section');
        assert(space.obstacles.length === new Set(space.obstacles.map(r => r.id)).size &&
            space.obstacles.every(validRect) && validRect(space.viewport) &&
            [...kinds.keys()].every(id => space.obstacleMap.has(id)), 'Invalid or ambiguous canvas geometry');
        for (const r of space.obstacles) {
            r.kind = kinds.get(r.id) || (r.id === 'permanent-section' ? 'permanent-main' : 'permanent-copy');
        }
        // Expose directory IDs. The shared placement engine uses a prefixed key for copies.
        space.obstacleMap = new Map();
        for (const r of space.obstacles) {
            if (r.kind === 'permanent-copy') r.id = r.id.slice('permanent-copy-'.length);
            assert(!space.obstacleMap.has(r.id), 'Ambiguous directory ID');
            space.obstacleMap.set(r.id, r);
        }
        space.worldPad = Number.isFinite(space.worldPad) ? space.worldPad : 24;
        return space;
    }
    function anchors() {
        const d = directory();
        const result = [];
        for (const [type, slots] of [['manual', d.getManualAnchorSlots()], ['temporary', d.getTempAnchorSlots()]]) {
            slots.forEach((slot, i) => {
                if (!slot) return;
                const range = d.computeAnchorVisibleRange(slot);
                if (range) result.push({ id: type + ':' + (i + 1), name: slot.name || '',
                    rect: rect(range), updatedAt: slot.timestamp || slot.updatedAt || slot.createdAt || null });
            });
        }
        return result;
    }
    async function inspect({ id, offset = 0, limit = 50 }) {
        assert(Number.isSafeInteger(offset) && offset >= 0 && Number.isInteger(limit) && limit > 0 &&
            limit <= 200 && (id === undefined || validId(id)), 'Invalid space query');
        const { viewport, zoom, obstacles } = liveSpace();
        const list = id === undefined ? obstacles : obstacles.filter(r => r.id === id);
        const pinned = new Set([...CanvasState.tempSections, ...CanvasState.mdNodes].filter(n => n.pinned).map(n => n.id));
        const pins = directory().getPinnedEntitySnapshot();
        const items = list.slice(offset, offset + limit).map(r => ({ ...r,
            selected: CanvasState.selectedMdNodeId === r.id || !!(typeof selectedNodes !== 'undefined' && selectedNodes?.has(r.id)),
            canvasPinned: r.kind.startsWith('permanent-') || pinned.has(r.id),
            directoryPinned: r.kind === 'permanent-main' ? pins.permanentMain :
                r.kind === 'permanent-copy' ? pins.permanentCopies.has(r.id) :
                (r.kind === 'card-group' ? pins.cardGroups : r.kind === 'md-node' ? pins.mdNodes : pins.tempSections).has(r.id) }));
        return { viewport, zoom, items, total: list.length, anchors: anchors(),
            nextOffset: offset + limit < list.length ? offset + limit : null };
    }

    function planSignature(plan, viewportBound) {
        return viewportBound
            ? { bounds: plan.bounds, target: plan.target || null, anchor: plan.anchor || null,
                viewport: plan.viewport, inView: plan.inView }
            : { bounds: plan.bounds, target: plan.target || null, anchor: plan.anchor || null };
    }

    // Candidate coordinates include the viewport edges and both sides of each obstacle.
    // Never use the manual importer's last-resort overlapping position.
    function place(batch, p) {
        const { viewport, obstacles, obstacleMap, pad, worldPad, isBoxFree } = liveSpace();
        const { w, h } = rect(batch.primary);
        const worldMode = isWorldPlacement(p);
        const viewportBound = isViewportBound(p);
        const gap = worldMode ? worldPad : pad;
        const target = obstacleMap.get(p.inside || p.near);
        const anchor = p.atAnchor && anchors().find(a => a.id === p.atAnchor);
        if (p.atAnchor) assert(anchor, 'Anchor unavailable');
        if (p.inside || p.near) assert(target && target.id === (p.inside || p.near), 'Target unavailable');
        const snapped = (x, y) => batch.snap ? getGridSnappedCanvasPosition(x, y) : { x: Math.round(x), y: Math.round(y) };
        let edgeOptions = null;

        function check(x, y, area, exact = false) {
            const pos = snapped(x, y);
            if (exact && (pos.x !== x || pos.y !== y)) return null;
            const bounds = { ...pos, w, h };
            if (!validRect(bounds) || (area && !contains(area, bounds)) ||
                ((p.keepView || p.current) && !contains(viewport, bounds)) ||
                !isBoxFree(pos.x, pos.y, w, h, gap, true, edgeOptions)) return null;
            return { bounds, target, anchor, viewport, inView: contains(viewport, bounds), viewportBound, gap };
        }
        function search(box, preferred = null) {
            let left = box.x, top = box.y, right = box.x + box.w - w, bottom = box.y + box.h - h;
            if (p.keepView || p.current) {
                left = Math.max(left, viewport.x);
                top = Math.max(top, viewport.y);
                right = Math.min(right, viewport.x + viewport.w - w);
                bottom = Math.min(bottom, viewport.y + viewport.h - h);
            }
            if (right < left || bottom < top) return null;
            const cx = preferred ? Math.min(Math.max(preferred.x, left), right) : (left + right) / 2;
            const cy = preferred ? Math.min(Math.max(preferred.y, top), bottom) : (top + bottom) / 2;
            const xs = new Set([left, right, cx]), ys = new Set([top, bottom, cy]);
            for (const o of obstacles) {
                if (o.x > right + w + gap || o.x + o.w < left - gap ||
                    o.y > bottom + h + gap || o.y + o.h < top - gap) continue;
                xs.add(o.x - w - gap); xs.add(o.x + o.w + gap);
                ys.add(o.y - h - gap); ys.add(o.y + o.h + gap);
            }
            const axis = (values, min, max, center) => {
                for (let i = 1; i <= 8; i++) values.add(min + (max - min) * i / 9);
                return [...values].filter(v => v >= min && v <= max)
                    .sort((a, b) => Math.abs(a - center) - Math.abs(b - center)).slice(0, 64);
            };
            const candidates = [];
            const yValues = axis(ys, top, bottom, cy);
            for (const x of axis(xs, left, right, cx)) {
                for (const y of yValues) candidates.push({ x, y, distance: (x - cx) ** 2 + (y - cy) ** 2 });
            }
            for (const c of candidates.sort((a, b) => a.distance - b.distance)) {
                const result = check(c.x, c.y, box);
                if (result) return result;
            }
            return null;
        }
        if (p.x !== undefined) {
            const result = check(p.x, p.y, null, true);
            if (result) return result;
            const snappedPos = snapped(p.x, p.y);
            const offGrid = snappedPos.x !== p.x || snappedPos.y !== p.y;
            const requestedBounds = { x: p.x, y: p.y, w, h };
            const outsideView = Boolean((p.keepView || p.current) && !contains(viewport, requestedBounds));
            const reason = offGrid ? 'off-grid' : outsideView ? 'outside-view' : 'occupied';
            let suggestion = null;
            if (offGrid) {
                const directSnapped = check(snappedPos.x, snappedPos.y, null, false);
                if (directSnapped) suggestion = { x: directSnapped.bounds.x, y: directSnapped.bounds.y };
            }
            if (!suggestion) {
                for (const scale of [1, 2, 4]) {
                    const dx = scale * (w + gap), dy = scale * (h + gap);
                    const found = search({ x: p.x - dx, y: p.y - dy, w: w + 2 * dx, h: h + 2 * dy }, { x: p.x, y: p.y });
                    if (found) {
                        suggestion = { x: found.bounds.x, y: found.bounds.y };
                        break;
                    }
                }
            }
            const suffix = suggestion ? ` (suggested: ${suggestion.x}, ${suggestion.y})` : '';
            fail('Exact point occupied, off grid or outside requested view' + suffix, {
                reason,
                requested: { x: p.x, y: p.y },
                snapped: snappedPos,
                suggestion
            });
        }
        let area = anchor?.rect || viewport;
        if (p.inside) {
            assert(target.kind === 'card-group', 'Expected a card group');
            const excludeBoundaryNodeIds = new Set();
            for (let i = obstacles.length - 1; i >= 0; i--) {
                const r = obstacles[i];
                if (r === target || (r.kind === 'card-group' && contains(r, target) &&
                    (r.w > target.w || r.h > target.h))) {
                    excludeBoundaryNodeIds.add(r.id);
                    obstacles.splice(i, 1);
                }
            }
            edgeOptions = { excludeBoundaryNodeIds };
            area = { x: target.x + gap, y: target.y + gap, w: target.w - 2 * gap, h: target.h - 2 * gap };
        }
        if (p.near) {
            const { x, y, w: tw, h: th } = target;
            const preferredBySide = {
                right: { x: x + tw + gap, y: y + (th - h) / 2 },
                left: { x: x - w - gap, y: y + (th - h) / 2 },
                bottom: { x: x + (tw - w) / 2, y: y + th + gap },
                top: { x: x + (tw - w) / 2, y: y - h - gap }
            };
            const sideOrder = p.side ? [p.side] : ['right', 'left', 'bottom', 'top'];
            const sideBox = (side, reach) => {
                const spanX = w + gap * 2 + reach * (w + gap);
                const spanY = h + gap * 2 + reach * (h + gap);
                const crossY = th + h + reach * (h + gap);
                const crossX = tw + w + reach * (w + gap);
                if (side === 'right') return { x: x + tw + gap, y: y - h / 2 - reach * (h + gap) / 2, w: spanX, h: crossY };
                if (side === 'left') return { x: x - gap - spanX, y: y - h / 2 - reach * (h + gap) / 2, w: spanX, h: crossY };
                if (side === 'bottom') return { x: x - w / 2 - reach * (w + gap) / 2, y: y + th + gap, w: crossX, h: spanY };
                return { x: x - w / 2 - reach * (w + gap) / 2, y: y - gap - spanY, w: crossX, h: spanY };
            };
            for (const reach of [0, 1, 2]) {
                for (const side of sideOrder) {
                    const result = search(sideBox(side, reach), preferredBySide[side]);
                    if (result) return result;
                }
            }
        } else {
            const result = search(area);
            if (result) return result;
            if (!anchor && !p.inside && !p.current && !p.keepView) {
                for (const scale of [1, 2, 4, 8, 16]) {
                    const dx = scale * (w + gap), dy = scale * (h + gap);
                    const outside = search({ x: area.x - dx, y: area.y - dy, w: area.w + 2 * dx, h: area.h + 2 * dy });
                    if (outside) return outside;
                }
            }
        }
        throw new Error('No verified free space in requested area');
    }

    const safePath = name => typeof name === 'string' && !/[\\:\0]/.test(name) &&
        name.split('/').every(part => part && part !== '..' && part !== '.');
    function validateCanvas(canvas) {
        const ids = new Set();
        const add = id => {
            assert(validId(id) && !ids.has(id), 'Missing or duplicate canvas ID');
            ids.add(id);
        };
        assert(Array.isArray(canvas.nodes) && canvas.nodes.length && canvas.nodes.length <= 10000 &&
            Array.isArray(canvas.edges ?? []) && (canvas.edges ?? []).length <= 20000, 'Invalid canvas collection');
        for (const node of canvas.nodes) {
            add(node.id);
            assert(validRect(rect(node)) && ['group', 'text', 'file'].includes(node.type), 'Unsupported canvas node');
            if (node.type === 'file') assert(safePath(node.file), 'Invalid file reference');
        }
        const nodeIds = new Set(ids);
        for (const edge of canvas.edges ?? []) {
            add(edge.id);
            assert(nodeIds.has(edge.fromNode) && nodeIds.has(edge.toNode), 'Missing edge endpoint');
        }
    }
    function normalizePackageFiles(rawFiles) {
        assert(Array.isArray(rawFiles) && rawFiles.length > 0 && rawFiles.length <= 10000, 'Invalid package');
        for (const file of rawFiles) {
            keys(file, ['name', 'text']);
            assert(safePath(file.name) && typeof file.text === 'string' &&
                /\.(canvas|json|md)$/.test(file.name), 'Invalid package file');
        }
        // Accept either a root-level .canvas or one shared single-level root folder
        // (such as the direct output of BookmarkCanvasResearch.query).
        const canvasEntries = rawFiles.filter(file => file.name.endsWith('.canvas'));
        assert(canvasEntries.length === 1, 'Expected one root canvas');
        const canvasName = canvasEntries[0].name;
        const slash = canvasName.indexOf('/');
        let commonPrefix = '';
        if (slash !== -1) {
            assert(canvasName.indexOf('/', slash + 1) === -1, 'Expected one root canvas');
            commonPrefix = canvasName.slice(0, slash + 1);
            assert(rawFiles.every(file => file.name.startsWith(commonPrefix)), 'Mixed package roots');
        }
        const normalized = [];
        const seen = new Set();
        for (const file of rawFiles) {
            const name = commonPrefix ? file.name.slice(commonPrefix.length) : file.name;
            assert(safePath(name) && !seen.has(name), 'Invalid or duplicate package file');
            seen.add(name);
            normalized.push({ name, text: file.text });
        }
        return { files: normalized, commonPrefix };
    }
    async function preparePackage(payload) {
        keys(payload, ['type', 'name', 'files']);
        const { files, commonPrefix } = normalizePackageFiles(payload.files);
        const folderFiles = new Map();
        let canvas;
        for (const file of files) {
            if (file.name.endsWith('.canvas')) {
                assert(!canvas && !file.name.includes('/'), 'Expected one root canvas');
                canvas = JSON.parse(file.text);
                if (commonPrefix && Array.isArray(canvas.nodes)) {
                    for (const node of canvas.nodes) {
                        if (node?.type === 'file' && typeof node.file === 'string' && node.file.startsWith(commonPrefix)) {
                            node.file = node.file.slice(commonPrefix.length);
                        }
                    }
                }
                validateCanvas(canvas);
                folderFiles.set(file.name, encoder.encode(JSON.stringify(canvas)));
                continue;
            }
            if (file.name.endsWith('.json')) {
                assert(JSON.parse(file.text)?.type !== 'bookmark-canvas-ledger-snapshot', 'Remove ledger attachments');
            }
            folderFiles.set(file.name, encoder.encode(file.text));
        }
        assert(canvas, 'Missing canvas');
        const options = { importMode: 'snapshot', prepareOnly: true, importMeta: { source: 'cdp', trigger: 'import' } };
        const parsed = await parseCanvasPackageForTransfer({ folderFiles, folderName: payload.name }, options);
        const batch = await importParsedCanvasPackageForTransfer(parsed, options);
        assert(canvas.nodes.every(n => Object.hasOwn(batch.idMap, n.id)) &&
            batch.edges.length === (canvas.edges || []).length, 'Incomplete import or unresolved reference');
        return batch;
    }
    async function prepare(payload) {
        assert(validId(payload?.name) && safePath(payload.name) && !payload.name.includes('/'), 'Invalid input name');
        if (payload.type === 'package') return preparePackage(payload);
        keys(payload, ['type', 'name', 'text']);
        const { type, name, text } = payload;
        assert(typeof text === 'string' && text.trim(), 'Empty import');
        if (type === 'text') {
            const primary = await createMdNode(0, 0, text, { prepareOnly: true });
            return { primary, sections: [], nodes: [primary], edges: [], snap: true };
        }
        assert(type === 'html' || type === 'json', 'Unknown input type');
        if (type === 'json') assert(JSON.parse(text)?.type !== 'bookmark-canvas-ledger-snapshot', 'Ledger is read only');
        const parse = type === 'json' ? importJsonBookmarks : importHtmlBookmarks;
        // Manual section names can be reused after deletion. Import receipts need a durable identity.
        const identities = __createImportIdentities(CanvasState);
        identities.section = () => identities.id('temp-section-');
        const { ok, section, count, reason } = await parse(text, name, { prepareOnly: true, suppressToast: true, identities });
        assert(ok && section, reason || 'Invalid bookmarks');
        return { primary: section, sections: [section], nodes: [], edges: [], count };
    }
    function validateOptions(r) {
        keys(r, ['op', 'payload', 'requestId', 'placement', 'anchor', 'pin', 'previewToken']);
        const p = r.placement;
        keys(p, ['inside', 'near', 'side', 'x', 'y', 'atAnchor', 'keepView', 'current']);
        const defined = key => p[key] !== undefined;
        assert(['inside', 'near', 'atAnchor', 'x', 'current'].filter(defined).length <= 1 &&
            ['inside', 'near', 'atAnchor'].every(k => !defined(k) || validId(p[k])) &&
            ['current', 'keepView'].every(k => !defined(k) || typeof p[k] === 'boolean') &&
            ((!defined('x') && !defined('y')) || (Number.isFinite(p.x) && Number.isFinite(p.y))) &&
            (!defined('side') || (p.near && ['left', 'right', 'top', 'bottom'].includes(p.side))),
        'Invalid or conflicting placement');
        assert(['none', 'manual', 'temporary'].includes(r.anchor) &&
            ['none', 'temporary', 'directory', 'canvas', 'both'].includes(r.pin), 'Unsupported anchor or pin');
        if (r.previewToken !== undefined) assert(r.op === 'apply' && typeof r.previewToken === 'string' &&
            /^[a-f0-9]{64}$/.test(r.previewToken), 'Invalid preview token');
    }
    function checkBatch(batch) {
        const ids = new Set([...CanvasState.tempSections, ...CanvasState.mdNodes, ...CanvasState.edges].map(n => n.id));
        const bounds = rect(batch.primary);
        for (const n of [...batch.sections, ...batch.nodes, ...batch.edges]) {
            assert(validId(n.id) && !ids.has(n.id) && !document.getElementById(n.id), 'Identity conflict');
            ids.add(n.id);
        }
        for (const n of [...batch.sections, ...batch.nodes]) {
            assert(validRect(rect(n)) && contains(bounds, rect(n)), 'Invalid batch bounds');
        }
    }

    function compactReceipt(receipt) {
        const { idMap, ...rest } = receipt;
        return rest;
    }
    function readLocalReceipt(requestId) {
        try {
            return JSON.parse(localStorage.getItem(prefix + requestId) || 'null');
        } catch (_) {
            return null;
        }
    }
    function receiptRank(r) {
        if (!r || typeof r !== 'object') return -1;
        const rev = Number.isFinite(Number(r.rev)) ? Number(r.rev) : 0;
        const stateWeight = r.state === 'saved' ? 3 : r.state === 'save-failed' ? 2 : r.state === 'pending' ? 1 : 0;
        const stepCount = r.steps && typeof r.steps === 'object' ? Object.keys(r.steps).length : 0;
        return rev * 1000 + stateWeight * 100 + stepCount;
    }
    async function readReceipt(requestId) {
        const candidates = [
            readLocalReceipt(requestId),
            await storageLocalGet(prefix + requestId),
            liveReceipts.get(requestId) || null
        ].filter(r => r && typeof r === 'object');
        if (!candidates.length) return null;
        candidates.sort((a, b) => receiptRank(b) - receiptRank(a));
        return candidates[0];
    }
    async function removeUncommittedReceipt(requestId) {
        liveReceipts.delete(requestId);
        try {
            if (typeof localStorage.removeItem === 'function') localStorage.removeItem(prefix + requestId);
            else localStorage.setItem(prefix + requestId, 'null');
        } catch (_) { }
        await storageLocalRemove(prefix + requestId);
    }
    async function readIdMap(requestId, fallbackReceipt = null) {
        if (idMapCache.has(requestId)) return idMapCache.get(requestId);
        const remote = await storageLocalGet(mapPrefix + requestId);
        if (remote && typeof remote === 'object') {
            setBounded(idMapCache, requestId, remote, maxIdMaps);
            return remote;
        }
        try {
            const raw = localStorage.getItem(mapPrefix + requestId);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    setBounded(idMapCache, requestId, parsed, maxIdMaps);
                    return parsed;
                }
            }
        } catch (_) { }
        if (fallbackReceipt && fallbackReceipt.idMap && typeof fallbackReceipt.idMap === 'object') {
            return fallbackReceipt.idMap;
        }
        return {};
    }
    async function writeIdMap(requestId, idMap) {
        if (!idMap || typeof idMap !== 'object' || !Object.keys(idMap).length) return true;
        setBounded(idMapCache, requestId, idMap, maxIdMaps);
        if (await storageLocalSet(mapPrefix + requestId, idMap)) {
            // Bound persisted large ID maps without touching deduplication receipts.
            const rawIndex = await storageLocalGet(mapIndexKey);
            const list = Array.isArray(rawIndex) ? rawIndex.filter(id => typeof id === 'string' && id !== requestId) : [];
            list.unshift(requestId);
            if (list.length > maxIdMaps) {
                const stale = list.splice(maxIdMaps);
                await storageLocalRemove(stale.map(id => mapPrefix + id));
            }
            await storageLocalSet(mapIndexKey, list);
            return true;
        }
        try {
            localStorage.setItem(mapPrefix + requestId, JSON.stringify(idMap));
            return true;
        } catch (_) {
            return false;
        }
    }
    async function writeReceipt(receipt, { keepInMemoryOnFailure = false } = {}) {
        receipt.rev = (Number.isFinite(Number(receipt.rev)) ? Number(receipt.rev) : 0) + 1;
        const compact = compactReceipt(receipt);
        let localOk = false;
        let localError = null;
        try {
            localStorage.setItem(prefix + receipt.requestId, JSON.stringify(compact));
            localOk = true;
        } catch (error) {
            localError = error;
        }
        const remoteOk = await storageLocalSet(prefix + receipt.requestId, compact);
        if (localOk || remoteOk || keepInMemoryOnFailure) {
            setBounded(liveReceipts, receipt.requestId, compact, maxLiveReceipts);
        }
        if (!localOk && !remoteOk) {
            return { ok: false, error: localError?.message || 'Could not persist import receipt' };
        }
        return { ok: true };
    }
    async function status(requestId, inMemory = null) {
        const saved = inMemory || await readReceipt(requestId);
        if (!saved) return { requestId, state: 'unknown' };
        const live = liveSpace().obstacleMap.get(saved.primary.id);
        const present = live?.kind === saved.primary.kind;
        const idMap = await readIdMap(requestId, saved);
        const out = { ...compactReceipt(saved), idMap, present, currentBounds: live || null };
        if (saved.state === 'pending') out.recoverable = present;
        return out;
    }
    async function locate(id) {
        const target = liveSpace().obstacleMap.get(id);
        assert(target && target.id === id, 'Target no longer available');
        const element = target.kind === 'permanent-main' ? document.getElementById('permanentSection') :
            target.kind === 'permanent-copy' ? document.getElementById('permanent-section-copy-' + id) : null;
        assert(locateCanvasImportResult({ type: target.kind, id, element, zoom: 'fit' }), 'Location unavailable');
        await delay(350);
        await stable();
        const { viewport, obstacleMap } = liveSpace();
        const current = obstacleMap.get(id);
        assert(current && contains(viewport, { x: current.x + current.w / 2, y: current.y + current.h / 2, w: 0, h: 0 }),
            'Target outside visible area');
        return { id, viewport };
    }

    function cameraAnchor(type, target) {
        const { viewport, zoom } = liveSpace();
        assert(contains(viewport, target), 'Camera does not cover result');
        const d = directory(), manual = type === 'manual';
        const find = () => d.findExistingAnchorInSlots(manual ? d.getManualAnchorSlots() : d.getTempAnchorSlots(),
            viewport.x + viewport.w / 2, viewport.y + viewport.h / 2, zoom, workspace());
        const existing = find();
        if (!existing) assert(manual ? d.addManualAnchorFromCurrentViewport() : d.addTempAnchorFromCurrentViewport(),
            'Anchor unavailable or slots full');
        const slot = existing || find();
        assert(slot, 'Anchor not confirmed');
        const result = { id: type + ':' + (slot.index + 1), reused: !!existing };
        if (!manual) {
            assert(d.revealTempAnchorSlot(slot.index), 'Temporary anchor panel unavailable');
            result.lifetime = 'page';
        }
        return result;
    }

    function ensurePrimaryRendered(primary) {
        if (!primary?.id || document.getElementById(primary.id)) return;
        if (primary.kind === 'temp-section') {
            const section = CanvasState.tempSections.find(s => s && s.id === primary.id);
            if (section && typeof renderTempNode === 'function') renderTempNode(section);
        } else {
            const node = CanvasState.mdNodes.find(n => n && n.id === primary.id);
            if (node && typeof renderMdNode === 'function') renderMdNode(node);
        }
        if (typeof scheduleEdgesRender === 'function') scheduleEdgesRender();
        if (typeof scheduleBoundsUpdate === 'function') scheduleBoundsUpdate();
        if (typeof SearchIndexManager !== 'undefined') SearchIndexManager.markDirty({ full: true });
    }

    // Each completed step is durable. Replays must never toggle a user-cancelled pin.
    async function finish(receipt) {
        const { primary: { id, kind }, steps, requestId, anchor, pin } = receipt;
        const step = async (key, enabled, run) => {
            if (!enabled || steps[key]?.done) return;
            try {
                const current = liveSpace().obstacleMap.get(id);
                assert(current?.kind === kind, 'Imported object unavailable');
                steps[key] = { done: true, ...await run(current) };
            } catch (error) {
                steps[key] = { done: false, error: error.message };
            }
            const saved = await writeReceipt(receipt, { keepInMemoryOnFailure: true });
            if (!saved.ok) receipt.warnings.push('Save receipt step ' + key + ': ' + saved.error);
        };
        await step('locate', !receipt.keepView, () => locate(id));
        await step('anchor', anchor !== 'none', current => {
            assert(receipt.keepView || steps.locate?.done, 'Location failed');
            return cameraAnchor(anchor, current);
        });
        await step('temporaryPin', pin === 'temporary', () => {
            temporaryPins.set(requestId, {
                primary: receipt.primary, requestId, name: receipt.name, created: receipt.created
            });
            return { id, lifetime: 'page' };
        });
        await step('directoryPin', ['directory', 'both'].includes(pin), () => {
            const d = directory();
            if (typeof d.pinEntityExact === 'function') {
                const pinned = d.pinEntityExact(kind, id);
                assert(pinned && pinned.ok, 'Directory pin failed');
                return { id, key: pinned.key };
            }
            if (!d.isEntityPinned(kind, id)) d.toggleEntityPin(kind, id);
            assert(d.isEntityPinned(kind, id), 'Directory pin failed');
            return { id };
        });
        await step('canvasPin', ['canvas', 'both'].includes(pin), () => {
            const set = kind === 'temp-section' ? __setTempSectionPinnedState : __setMdNodePinnedState;
            assert(set(id, true), 'Canvas pin failed');
            saveCanvasNodePinState();
            const state = JSON.parse(localStorage.getItem(CANVAS_NODE_UI_STATE_KEY) || '{}');
            assert((kind === 'temp-section' ? state.tempSections : state.mdNodes)?.[id]?.pinned,
                'Canvas pin could not be saved');
            return { id };
        });
        directory().refresh({ force: true });
        return status(requestId, receipt);
    }

    async function execute(input) {
        const r = { pin: 'none', anchor: 'none', placement: {}, ...input };
        validateOptions(r);
        const { requestId, payload, placement, anchor, pin } = r;
        const serialized = canonicalJson([payload, placement, anchor, pin]);
        assert(byteLength(serialized) <= maxBytes, 'Import exceeds 64 MiB');
        const fingerprint = await digest(serialized);
        ready();
        const old = await readReceipt(requestId);
        if (old) {
            let matched = old.fingerprint === fingerprint;
            let migratedFromLegacy = false;
            // Backward compatibility: v1 receipts used insertion-order JSON.stringify.
            if (!matched && (!old.fingerprintVersion || old.fingerprintVersion === 1)) {
                const legacyFingerprint = await digest(JSON.stringify([payload, placement, anchor, pin]));
                if (old.fingerprint === legacyFingerprint) {
                    matched = true;
                    migratedFromLegacy = true;
                }
            }
            assert(matched, 'Request ID already used with different parameters');
            if (migratedFromLegacy) {
                if (old.idMap && typeof old.idMap === 'object' && Object.keys(old.idMap).length) {
                    await writeIdMap(requestId, old.idMap);
                }
                old.fingerprint = fingerprint;
                old.fingerprintVersion = 2;
                old.warnings = Array.isArray(old.warnings) ? old.warnings : [];
                await writeReceipt(old, { keepInMemoryOnFailure: old.state === 'saved' });
            }
            if (r.op === 'apply' && old.state === 'saved') {
                return finish(old);
            }
            if (r.op === 'apply' && old.state === 'pending') {
                const live = liveSpace().obstacleMap.get(old.primary.id);
                if (live?.kind === old.primary.kind) {
                    old.state = 'saved';
                    old.warnings = Array.isArray(old.warnings) ? old.warnings : [];
                    try {
                        ensurePrimaryRendered(old.primary);
                    } catch (error) {
                        old.warnings.push('Refresh canvas: ' + error.message);
                    }
                    const persisted = await writeReceipt(old, { keepInMemoryOnFailure: true });
                    if (!persisted.ok) old.warnings.push('Save receipt: ' + persisted.error);
                    return finish(old);
                }
                return status(requestId, old);
            }
            return status(requestId, old);
        }
        await ensurePersistenceFresh();
        const batch = await prepare(payload);
        await stable();
        checkBatch(batch);
        const plan = place(batch, placement);
        const sig = planSignature(plan, plan.viewportBound);
        const previewToken = await digest(canonicalJson([session, requestId, fingerprint, sig]));
        assert(!r.previewToken || r.previewToken === previewToken, 'Stale preview. Review again');
        const { primary, nodes, sections, edges } = batch;
        const summary = { requestId, name: payload.name, anchor, pin, keepView: !!placement.keepView,
            kind: sections.includes(primary) ? 'temp-section' : mdKind(primary),
            bounds: plan.bounds, inView: plan.inView, counts: { sections: sections.length, nodes: nodes.length,
                edges: edges.length, bookmarks: batch.count, permanentSnapshots: sections.filter(s => s.isSnapshot).length } };
        if (r.op === 'preview') return { ...summary, previewToken, state: 'preview' };

        await ensurePersistenceFresh();
        const receipt = { ...summary, fingerprint, fingerprintVersion: 2, state: 'pending', created: Date.now(), steps: {},
            primary: { id: primary.id, kind: summary.kind }, warnings: [] };
        const pendingSaved = await writeReceipt(receipt);
        if (!pendingSaved.ok) {
            await removeUncommittedReceipt(requestId);
            fail('Could not write pending receipt: ' + pendingSaved.error);
        }

        // Critical synchronous commit section: zero awaits between final freshness/geometry/identity
        // verification and appending objects into CanvasState.
        try {
            ensureSyncPersistenceFresh();
            const freshPlan = place(batch, placement);
            assert(canonicalJson(planSignature(freshPlan, freshPlan.viewportBound)) === canonicalJson(sig),
                'Placement changed. Review again');
            const dx = freshPlan.bounds.x - primary.x, dy = freshPlan.bounds.y - primary.y;
            for (const item of [...nodes, ...sections]) {
                item.x += dx;
                item.y += dy;
                item.pinned = false;
            }
            checkBatch(batch);
        } catch (error) {
            // No canvas mutation happened; clean up the uncommitted pending receipt so retries stay clean.
            await removeUncommittedReceipt(requestId);
            throw error;
        }

        CanvasState.tempSections.push(...sections);
        // Mirror manual package import: generated container renders first (bottom DOM order).
        if (nodes.length >= 1 && nodes[0] === primary && primary.subtype === 'card-group' &&
            !Object.values(batch.idMap || {}).includes(primary.id)) {
            CanvasState.mdNodes.unshift(primary);
            CanvasState.mdNodes.push(...nodes.slice(1));
        } else {
            CanvasState.mdNodes.push(...nodes);
        }
        CanvasState.edges.push(...edges);
        try {
            await __persistCanvasImport(sections, nodes, edges);
        } catch (error) {
            receipt.state = 'save-failed';
            receipt.warnings.push(error.message);
            const failedSaved = await writeReceipt(receipt);
            if (!failedSaved.ok) receipt.warnings.push('Save receipt: ' + failedSaved.error);
            return status(requestId, receipt);
        }
        receipt.state = 'saved';
        const receiptSaved = await writeReceipt(receipt, { keepInMemoryOnFailure: true });
        if (!receiptSaved.ok) receipt.warnings.push('Save receipt: ' + receiptSaved.error);
        const mapSaved = await writeIdMap(requestId, batch.idMap || {});
        if (!mapSaved) receipt.warnings.push('Save ID map: storage unavailable');
        // Always complete necessary canvas rendering even if receipt persistence degraded.
        try {
            for (const s of sections) renderTempNode(s);
            for (const n of nodes) renderMdNode(n);
            scheduleEdgesRender();
            scheduleBoundsUpdate();
            if (typeof SearchIndexManager !== 'undefined') SearchIndexManager.markDirty({ full: true });
        } catch (error) {
            receipt.warnings.push('Refresh canvas: ' + error.message);
            await writeReceipt(receipt, { keepInMemoryOnFailure: true });
        }
        return finish(receipt);
    }

    // Short-lived, ordered UTF-8 JSON streams per page (bounded to maxUploads).
    // Only a verified final frame can dispatch a preview or append.
    const uploads = new Map();
    function clearUpload(id) {
        const entry = uploads.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        uploads.delete(id);
    }
    async function receive(r) {
        if (r.op === 'begin') {
            keys(r, ['op', 'size', 'sha256']);
            assert(Number.isSafeInteger(r.size) && r.size > 0 && r.size <= maxBytes &&
                /^[a-f0-9]{64}$/.test(r.sha256), 'Invalid transfer size or digest');
            while (uploads.size >= maxUploads) {
                const oldest = uploads.keys().next().value;
                if (!oldest) break;
                clearUpload(oldest);
            }
            const id = crypto.randomUUID();
            const entry = { size: r.size, sha256: r.sha256, id, parts: [], offset: 0,
                timer: setTimeout(() => clearUpload(id), 60000) };
            uploads.set(id, entry);
            return { uploadId: id };
        }
        const u = typeof r.uploadId === 'string' ? uploads.get(r.uploadId) : null;
        assert(u, 'Transfer expired');
        if (r.op === 'chunk') {
            keys(r, ['op', 'uploadId', 'offset', 'text']);
            assert(typeof r.text === 'string' && r.text.length > 0, 'Invalid transfer chunk');
            const chunkBytes = byteLength(r.text);
            assert(r.offset === u.offset && chunkBytes > 0 && chunkBytes <= maxChunkBytes &&
                u.offset + chunkBytes <= u.size, 'Invalid transfer chunk');
            u.parts.push(r.text);
            u.offset += chunkBytes;
            return { offset: u.offset };
        }
        keys(r, ['op', 'uploadId']);
        clearUpload(u.id);
        const text = u.parts.join('');
        assert(u.offset === u.size && await digest(text) === u.sha256, 'Incomplete or corrupt transfer');
        const request = JSON.parse(text);
        assert(['preview', 'apply'].includes(request?.op), 'Invalid transfer operation');
        return dispatch(request);
    }

    async function dispatch(r) {
        ready();
        if (['begin', 'chunk', 'complete'].includes(r.op)) return receive(r);
        if (r.op === 'space') {
            keys(r, ['op', 'offset', 'limit', 'id']);
            await stable();
            return inspect(r);
        }
        if (r.op === 'locate') {
            keys(r, ['op', 'id']);
            assert(validId(r.id), 'Missing target');
            return locate(r.id);
        }
        assert(typeof r.requestId === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(r.requestId), 'Invalid request ID');
        if (r.op === 'status') {
            keys(r, ['op', 'requestId']);
            return status(r.requestId);
        }
        assert(['preview', 'apply'].includes(r.op), 'Unknown import operation');
        return navigator.locks.request(prefix + 'append', () => execute(r));
    }
    async function query(request) {
        try {
            return { apiVersion, extensionId: chrome.runtime.id, data: await dispatch(request) };
        } catch (error) {
            const reply = { apiVersion, error: String(error.message).slice(0, 300) };
            if (error && error.details) reply.details = error.details;
            return reply;
        }
    }

    function isPrimaryAlive(primary) {
        if (!primary?.id) return false;
        if (primary.kind === 'temp-section') {
            return CanvasState.tempSections.some(s => s && s.id === primary.id);
        }
        return CanvasState.mdNodes.some(n => n && n.id === primary.id && mdKind(n) === primary.kind);
    }

    function renderTemporaryPins(container) {
        if (!temporaryPins.size) return;
        const { isEn } = __getLang();
        for (const record of [...temporaryPins.values()].sort((a, b) => b.created - a.created)) {
            const alive = isPrimaryAlive(record.primary);
            const line = document.createElement('div');
            line.className = 'canvas-import-row' + (alive ? '' : ' is-stale');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = '↑ ' + record.name + (alive ? '' : (isEn ? ' (missing)' : '（已失效）'));
            button.title = new Date(record.created).toLocaleString() + ' · ' + record.requestId;
            button.className = 'canvas-import-locate';
            button.addEventListener('click', async () => {
                try { await locate(record.primary.id); }
                catch (_) { showCanvasToast(isEn ? 'Import unavailable' : '导入目标已失效或暂时无法定位', 'warning'); }
            });
            line.append(button);
            const close = document.createElement('button');
            close.type = 'button';
            close.textContent = '×';
            close.title = isEn ? 'Dismiss' : '取消临时置顶';
            close.setAttribute('aria-label', close.title);
            close.addEventListener('click', () => {
                temporaryPins.delete(record.requestId);
                line.remove();
            });
            line.append(close);
            container.append(line);
        }
    }

    window.BookmarkCanvasImport = Object.freeze({ apiVersion, query, renderTemporaryPins });
})();
