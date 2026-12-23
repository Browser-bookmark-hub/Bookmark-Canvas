// Extension-page only. The host supplies its own CDP connection to an open canvas.
(() => {
    'use strict';
    const apiVersion = 1;
    const chunkSize = 256 * 1024;
    const parameters = new Map([
        ['directory', ['text', 'offset', 'limit']],
        ['full', ['ledgers']],
        ['view', ['view', 'kind', 'id']],
        ['read', ['kind', 'id', 'ledgers']],
        ['ledger', ['kind', 'id', 'ledgers']],
        ['trend', ['kind', 'id', 'itemId', 'start', 'end']],
        ['next', ['cursor']]
    ]);
    let pending = null;

    // Keep one immutable result briefly. A cursor cannot continue a different snapshot.
    function next(cursor) {
        if (!pending || cursor !== pending.cursor || Date.now() >= pending.expires) {
            throw new Error('Invalid or expired cursor. Repeat the original query.');
        }
        let end = pending.offset + chunkSize;
        if (/[\uD800-\uDBFF]/.test(pending.text.charAt(end - 1))) end--;
        const chunk = pending.text.slice(pending.offset, end);
        pending.offset = end;
        if (end >= pending.text.length) {
            clearTimeout(pending.timer);
            pending = null;
        } else pending.cursor = crypto.randomUUID();
        return { apiVersion, chunk, cursor: pending?.cursor ?? null };
    }

    function deliver(result) {
        const text = JSON.stringify(result);
        if (text.length <= chunkSize) return result;
        if (pending) clearTimeout(pending.timer);
        pending = { text, offset: 0, cursor: crypto.randomUUID(), expires: Date.now() + 60000,
            timer: setTimeout(() => { pending = null; }, 60000) };
        return next(pending.cursor);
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
        const matches = entries.filter(row => row.path.some(part => part.toLowerCase().includes(needle)));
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
            case 'search': return window.readCanvasSearchProtocol();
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
            if (!__canvasResearchReady || __canvasTempStateBcsLoadInProgress) throw new Error('Open the canvas and wait for loading');
            const agent = window.navigator?.userAgent || '';
            const result = { apiVersion, extensionVersion: chrome.runtime.getManifest().version,
                extensionId: chrome.runtime.id, request: { ...request },
                browserFamily: agent.includes('Edg/') ? 'Edge' : agent.includes('Chrome/') ? 'Chrome' : 'Chromium',
                capturedAt: new Date().toISOString(), op };
            if (op === 'full') return deliver({ ...result, data: await read(null, request) });
            if (op === 'view') return deliver({ ...result, data: await readView(request) });
            const entries = directory();
            if (op === 'directory') return deliver({ ...result, data: list(entries, request) });
            const target = entries.find(row => row.kind === kind && row.id === id);
            if (!target) throw new Error('Unknown kind or ID. Check the current directory.');
            const selected = member(target);
            const data = op === 'trend' ? await trend(selected, request) : await read(selected, request);
            return deliver({ ...result, target, data });
        } catch (error) {
            return { apiVersion, error: error.message || 'Canvas read failed' };
        }
    }

    window.BookmarkCanvasResearch = Object.freeze({ apiVersion, query });
})();
