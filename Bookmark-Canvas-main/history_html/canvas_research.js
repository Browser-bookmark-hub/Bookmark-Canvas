// Extension-page only. The host supplies its own CDP connection to an open canvas.
(() => {
    'use strict';
    const apiVersion = 1;
    const chunkSize = 256 * 1024;
    const maxPending = 8;
    const encoder = new TextEncoder();
    const parameters = new Map([
        ['directory', ['text', 'offset', 'limit']],
        ['full', ['ledgers']],
        ['view', ['view', 'kind', 'id']],
        ['read', ['kind', 'id', 'ledgers']],
        ['ledger', ['kind', 'id', 'ledgers']],
        ['trend', ['kind', 'id', 'itemId', 'start', 'end']],
        ['next', ['cursor']]
    ]);
    const pending = new Map();

    async function sha256Hex(bytes) {
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    }

    function dropPending(cursor) {
        const entry = pending.get(cursor);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(cursor);
    }

    // Keep immutable chunked results briefly with transfer integrity metadata.
    // Each cursor can only continue its own snapshot.
    function next(cursor) {
        const entry = typeof cursor === 'string' ? pending.get(cursor) : null;
        if (!entry || Date.now() >= entry.expires) {
            if (entry) dropPending(cursor);
            throw new Error('Invalid or expired cursor. Repeat the original query.');
        }
        pending.delete(cursor);
        let end = entry.offset + chunkSize;
        if (/[\uD800-\uDBFF]/.test(entry.text.charAt(end - 1))) end--;
        const chunk = entry.text.slice(entry.offset, end);
        const chunkBytes = encoder.encode(chunk).length;
        const sequence = entry.sequence++;
        const byteOffset = entry.byteOffset;
        entry.offset = end;
        entry.byteOffset += chunkBytes;
        let nextCursor = null;
        if (end >= entry.text.length) {
            clearTimeout(entry.timer);
        } else {
            nextCursor = crypto.randomUUID();
            entry.cursor = nextCursor;
            pending.set(nextCursor, entry);
        }
        return {
            apiVersion,
            transferId: entry.transferId,
            sequence,
            offset: byteOffset,
            chunkBytes,
            totalBytes: entry.totalBytes,
            sha256: entry.sha256,
            chunk,
            cursor: nextCursor
        };
    }

    async function deliver(result) {
        const text = JSON.stringify(result);
        if (text.length <= chunkSize) return result;
        const bytes = encoder.encode(text);
        const sha256 = await sha256Hex(bytes);
        const now = Date.now();
        for (const [key, entry] of pending) {
            if (now >= entry.expires) dropPending(key);
        }
        while (pending.size >= maxPending) {
            const oldest = pending.keys().next().value;
            if (!oldest) break;
            dropPending(oldest);
        }
        const cursor = crypto.randomUUID();
        const entry = {
            transferId: crypto.randomUUID(),
            text, offset: 0, byteOffset: 0, sequence: 0,
            totalBytes: bytes.length, sha256,
            cursor, expires: now + 60000,
            timer: setTimeout(() => { dropPending(entry.cursor); }, 60000)
        };
        pending.set(cursor, entry);
        return next(cursor);
    }

    function directory() {
        const entries = new Map();
        function visit(node, parents) {
            if (!node || node.placeholder) return;
            const title = String(node.title || '');
            const path = title ? [...parents, title] : parents;
            const target = node.target;
            let kind = target?.kind;
            let id;
            if (kind === 'permanent-main') id = 'permanent-section';
            if (kind === 'permanent-copy') id = target.copyId;
            if (kind === 'temp-section') id = target.sectionId;
            if (kind === 'md-node') {
                id = target.nodeId;
                if (target.subtype === 'card-group' || node.variant === 'card-group-item') kind = 'card-group';
            }
            if (id) {
                const key = kind + ':' + id;
                // The sidebar may also list the same card under a geometric group.
                if (!entries.has(key) || entries.get(key).path.length < path.length) {
                    entries.set(key, { kind, id, title, path });
                }
            }
            for (const child of node.children || []) visit(child, path);
        }
        for (const root of window.CanvasSidebarDirectory.readDirectory()) visit(root, []);
        return [...entries.values()];
    }

    function list(entries, { text = '', offset = 0, limit = 50 }) {
        if (typeof text !== 'string' || !Number.isSafeInteger(offset) || offset < 0 ||
            !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid directory query');
        const needle = text.toLowerCase();
        const matches = !needle ? entries : entries.filter(row => row.path.some(part => part.toLowerCase().includes(needle)));
        return { items: matches.slice(offset, offset + limit), total: matches.length,
            nextOffset: offset + limit < matches.length ? offset + limit : null };
    }

    function member({ kind, id }) {
        if (kind === 'permanent-main') return { type: 'permanent-section', id };
        if (kind === 'permanent-copy') return { type: 'permanent-section', id: 'permanent-section-copy-' + id };
        const temp = kind === 'temp-section';
        const matches = (temp ? CanvasState.tempSections : CanvasState.mdNodes).filter(node => node?.id === id);
        const data = matches[0];
        if (matches.length !== 1 || (!temp && (data.subtype === 'card-group') !== (kind === 'card-group'))) {
            throw new Error('Missing or ambiguous card ID');
        }
        if (kind === 'card-group' && !window.__BCSCardGroup?.getRecursiveGeometricMembers) {
            throw new Error('Group membership unavailable');
        }
        return { type: temp ? 'temp-section' : 'md-node', id, data };
    }

    async function trend(selected, { itemId, start, end }) {
        if (selected.type === 'md-node') throw new Error('Select a bookmark section for trends');
        const section = selected.type === 'temp-section'
            ? __buildTempSectionJsonProtocol(selected.data)
            : await __readPermanentResearchPayload();
        const children = section.tree ? [section.tree] : section.items;
        let node = { title: section.title, children };
        let identity = { sourceSectionId: selected.id };
        if (itemId !== undefined) {
            if (typeof itemId !== 'string' || !itemId.trim()) throw new Error('Invalid item ID');
            const matches = [];
            function visit(item) {
                if (item.id === itemId) matches.push(item);
                item.children?.forEach(visit);
            }
            children.forEach(visit);
            if (matches.length !== 1) throw new Error('Missing or ambiguous item ID in section');
            node = matches[0];
            identity = { id: itemId };
        }
        const { readTrendProtocol } = await import('./charts/bookmark_trends.js');
        return readTrendProtocol({ node, identity, start, end, zh: !__getLang().isEn });
    }

    async function read(selected, { op, ledgers = [] }) {
        if (!Array.isArray(ledgers) || ledgers.some(k => !['visit', 'time'].includes(k)) ||
            (op === 'ledger' && ledgers.length !== 1)) throw new Error('Choose visit or time');
        const preferences = { visit: ledgers.includes('visit'), time: ledgers.includes('time') };
        const subset = await __buildCanvasSubsetFiles(selected ? [selected] : [], { label: 'research' }, { preferences, full: op === 'full' });
        const { files, exportRoot } = subset;
        const count = files.length;
        await subset.ledgers?.append(files, exportRoot);
        if (ledgers.length && count === files.length) throw new Error('No eligible URLs in this selection');
        const decoder = new TextDecoder();
        if (op === 'ledger') return JSON.parse(decoder.decode(files[count].data));
        return { files: files.map(file => ({ name: file.name, text: decoder.decode(file.data) })) };
    }

    async function readView({ view, kind, id }) {
        if (view !== 'overview' && (kind !== undefined || id !== undefined)) throw new Error('Unexpected view selection');
        switch (view) {
            case 'overview':
                if (!id || !['permanent-main', 'permanent-copy', 'temp-section'].includes(kind)) {
                    throw new Error('Specify the overview section kind and ID');
                }
                return window.CanvasInfoMetrics.readOverview(kind, id);
            case 'search': return window.readCanvasSearchProtocol({ withViewScope: true });
            case 'ranking':
            case 'live': return window.CanvasInfoManage.readTracking(view);
            case 'info': return window.readCanvasInfoCard();
            default: throw new Error('Unknown view');
        }
    }

    async function query(request) {
        try {
            const { op, kind, id } = request;
            const allowed = parameters.get(op);
            if (!allowed) throw new Error('Unknown read operation');
            // A misspelled itemId must not silently widen a trend to the whole section.
            if (Object.keys(request).some(key => key !== 'op' && !allowed.includes(key))) {
                throw new Error('Unsupported parameter for ' + op);
            }
            if (op === 'next') return next(request.cursor);
            const isFullCanvasPage = (typeof location === 'undefined'
                || (location.protocol === 'chrome-extension:' && location.pathname === '/history_html/history.html'))
                && (typeof window.top === 'undefined' || window.top === window)
                && (typeof __getCanvasViewPartitionKey !== 'function' || __getCanvasViewPartitionKey() === 'page');
            const realtimeSyncing = typeof __canvasTempStateRealtimeSyncApplying !== 'undefined' && __canvasTempStateRealtimeSyncApplying;
            if (!isFullCanvasPage || !__canvasResearchReady || __canvasTempStateBcsLoadInProgress || realtimeSyncing) {
                throw new Error('Open the full canvas and wait for loading');
            }
            const agent = window.navigator?.userAgent || '';
            const result = { apiVersion, extensionVersion: chrome.runtime.getManifest().version,
                extensionId: chrome.runtime.id, request: { ...request },
                browserFamily: agent.includes('Edg/') ? 'Edge' : agent.includes('Chrome/') ? 'Chrome' : 'Chromium',
                capturedAt: new Date().toISOString(), op };
            if (op === 'full') return await deliver({ ...result, data: await read(null, request) });
            if (op === 'view') {
                const rawView = await readView(request);
                const hasWrappedScope = request.view === 'search' && rawView && typeof rawView === 'object'
                    && 'protocol' in rawView && 'viewScope' in rawView;
                const viewData = hasWrappedScope ? rawView.protocol : rawView;
                const viewScope = hasWrappedScope ? rawView.viewScope : undefined;
                return await deliver({ ...result, ...(viewScope ? { viewScope } : {}), data: viewData });
            }
            const entries = directory();
            if (op === 'directory') return await deliver({ ...result, data: list(entries, request) });
            const target = entries.find(row => row.kind === kind && row.id === id);
            if (!target) throw new Error('Unknown kind or ID. Check the current directory.');
            const selected = member(target);
            const data = op === 'trend' ? await trend(selected, request) : await read(selected, request);
            return await deliver({ ...result, target, data });
        } catch (error) {
            return { apiVersion, error: error.message || 'Canvas read failed' };
        }
    }

    window.BookmarkCanvasResearch = Object.freeze({ apiVersion, query });
})();
