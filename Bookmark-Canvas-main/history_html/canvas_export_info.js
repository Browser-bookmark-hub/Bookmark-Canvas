// Shared contract for analysis-oriented bookmark JSON exports.
(function (root) {
    'use strict';
    const source = isZh => isZh
        ? '来源：Bookmark Canvas（书签画布） · https://github.com/Browser-bookmark-hub/Bookmark-Canvas'
        : 'Source: Bookmark Canvas · https://github.com/Browser-bookmark-hub/Bookmark-Canvas';
    function metricGuide(isZh, fields, currentSession = false) {
        const lines = [];
        if (fields.has('visitCount')) lines.push(isZh
            ? 'visitCount 是浏览器记录的网址访问次数；文件夹可汇总后代网址并去重。'
            : 'visitCount is the browser-recorded visit count for a URL; folders may aggregate unique descendant URLs.');
        if (fields.has('wakeCount')) lines.push(isZh
            ? 'wakeCount 是网址首次活跃后再次回到前台活跃状态的次数，首次活跃不算唤醒。'
            : 'wakeCount counts returns to foreground active state after the first activation; the first activation is not a wake.');
        if (fields.has('activeTime')) lines.push(isZh
            ? 'activeTimeMs 是加权估算的综合时长，单位毫秒，并非纯阅读时长；activeTimeText（如有）是显示文字。'
            : 'activeTimeMs is weighted estimated composite time in milliseconds, not reading time; activeTimeText, when present, is display text.');
        const rangeNames = [['visitCount', 'visitCountRange'], ['wakeCount', 'wakeCountRange'], ['activeTime', 'activeTimeRange']]
            .filter(([field]) => fields.has(field)).map(([, name]) => name).join(isZh ? '、' : ', ');
        if (currentSession) lines.push(isZh
            ? 'sectionMeta.ranges 中的 current-session 表示本轮追踪。'
            : 'In sectionMeta.ranges, current-session covers this session.');
        else if (rangeNames) lines.push(isZh
            ? `sectionMeta.ranges 中的 ${rangeNames} 分别对应所导出的指标；null 表示已有记录的累计值。范围以 UTC 零点毫秒编码本地日历日期，start 包含、end 不包含。`
            : `In sectionMeta.ranges, ${rangeNames} correspond to the exported metrics; null means the available lifetime total. Local calendar dates are encoded as UTC midnight milliseconds; start is inclusive and end is exclusive.`);
        return lines;
    }
    // One registry per snapshot. Folder totals can share a display row but
    // never share a measurement with a descendant, even in a one-URL folder.
    function createMetricRegistry() {
        const windows = new Map();
        let currentRanges, records, nextIndex = 0, shared = false;
        function add(meta, canonicalUrl, ranges, group) {
            if (!meta) return;
            delete meta.metricRecordIndex;
            if (meta.visitCount == null && meta.lastVisitTime == null && meta.wakeCount == null && meta.activeTimeMs == null) return;
            // Group objects and canonical strings are distinct Map keys.
            const key = canonicalUrl || group;
            if (!key) return;
            if (!records || currentRanges !== ranges) {
                currentRanges = ranges;
                const windowKey = JSON.stringify(['visitCountRange', 'wakeCountRange', 'activeTimeRange'].map(name => {
                    const range = ranges?.[name];
                    return range ? [range.start, range.end] : null;
                }));
                records = windows.get(windowKey);
                if (!records) {
                    records = new Map();
                    windows.set(windowKey, records);
                }
            }
            const previous = records.get(key);
            if (!previous) {
                records.set(key, { index: nextIndex++, meta });
                return;
            }
            shared = true;
            previous.meta.metricRecordIndex = previous.index;
            meta.metricRecordIndex = previous.index;
        }
        return { add, get shared() { return shared; } };
    }

    const sharedMetricGuide = isZh => isZh
        ? '同一快照中 metricRecordIndex 相同的条目共享一条统计，编号 0 有效。文件夹汇总与书签统计分开计算。'
        : 'Items with the same metricRecordIndex share one measurement in this snapshot. Zero is valid. Count folder totals separately from bookmarks.';

    function addToProtocol(protocol, options) {
        const result = {};
        const suppliedMeta = protocol && protocol.sectionMeta && typeof protocol.sectionMeta === 'object'
            ? protocol.sectionMeta
            : {};
        const sectionMeta = { ...suppliedMeta };
        sectionMeta.capturedAt = options.capturedAt;
        sectionMeta.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
        if (options.scope) sectionMeta.scope = options.scope;
        if (options.ranges && Object.keys(options.ranges).length) sectionMeta.ranges = options.ranges;
        else delete sectionMeta.ranges;
        sectionMeta.exportInfo = options.guide.replace(/\s*[\r\n]+\s*/g, ' ');
        let inserted = false;
        const insertMeta = () => {
            if (inserted) return;
            result.sectionMeta = sectionMeta;
            if (options.searchMeta) result.searchMeta = options.searchMeta;
            inserted = true;
        };
        Object.entries(protocol).forEach(([key, value]) => {
            if (key === 'sectionMeta' || key === 'exportInfo' || key === 'capturedAt' || key === 'ranges') return;
            if (options.searchMeta && key === 'searchMeta') return;
            if (key === 'items') insertMeta();
            result[key] = value;
            if (key === 'descriptionMd') insertMeta();
        });
        insertMeta();
        return result;
    }
    function createHelpButton(title, renderContent, closeLabel) {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'info-manage-card-help-btn canvas-export-help-btn';
        control.title = title;
        control.setAttribute('aria-label', title);
        control.setAttribute('aria-haspopup', 'dialog');
        const icon = document.createElement('i');
        icon.className = 'fas fa-question-circle';
        icon.setAttribute('aria-hidden', 'true');
        control.appendChild(icon);
        control.addEventListener('click', () => {
            const help = document.createElement('dialog');
            help.className = 'info-manage-state-dialog canvas-export-help-dialog';
            help.setAttribute('aria-label', title);
            help.setAttribute('closedby', 'any');
            const header = document.createElement('header');
            header.className = 'info-manage-state-header';
            const heading = document.createElement('h1');
            const fileIcon = document.createElement('i');
            fileIcon.className = 'fas fa-file-code';
            fileIcon.setAttribute('aria-hidden', 'true');
            heading.append(fileIcon, title);
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'info-manage-close-btn';
            close.setAttribute('aria-label', closeLabel);
            close.title = closeLabel;
            close.autofocus = true;
            const closeIcon = document.createElement('i');
            closeIcon.className = 'fas fa-times';
            closeIcon.setAttribute('aria-hidden', 'true');
            close.appendChild(closeIcon);
            close.addEventListener('click', () => help.close());
            header.append(heading, close);
            const content = document.createElement('div');
            content.className = 'info-manage-state-content';
            renderContent(content);
            help.append(header, content);
            help.addEventListener('close', () => {
                help.remove();
                control.focus({ preventScroll: true });
            }, { once: true });
            document.body.appendChild(help);
            help.showModal();
        });
        return control;
    }
    async function readExportIds() {
        const ids = new Map();
        try {
            const content = await root.CanvasProtocolBridge?.readPermanentMainContentFromBcs?.({
                requireStoredIdentityMap: true, skipIdentityMapHeal: true
            });
            for (const entry of content?.identityMap || []) {
                const id = String(entry?.id || '').trim();
                const syncId = String(entry?.syncId || '').trim();
                if (id && syncId) ids.set(id, syncId);
            }
        } catch (_) { /* A metric export can still carry temporary IDs. */ }
        return ids;
    }

    function resolveIdentity(refs, syncIds) {
        const ids = new Set();
        let missing = false;
        for (const ref of refs) {
            const raw = String(ref?.id || '').trim();
            const id = ref?.source === 'permanent' ? syncIds.get(raw) : ref?.source === 'temporary' ? raw : '';
            if (id) ids.add(id);
            else missing = true;
        }
        return identityFromIds(ids, missing);
    }

    function identityFromIds(ids, missing = false) {
        const identity = ids.size > 1 ? { bookmarks: Array.from(ids, id => ({ id })) }
            : ids.size ? { id: ids.values().next().value } : {};
        if (missing) identity.identityStatus = ids.size ? 'partial' : 'unavailable';
        return identity;
    }

    function identityText(identity) {
        return identity.id || identity.bookmarks?.map(entry => entry.id).join(' | ') || '';
    }

    root.CanvasExportInfo = { createMetricRegistry, sharedMetricGuide, readExportIds, resolveIdentity, identityFromIds, identityText, source, metricGuide, addToProtocol, createHelpButton };
})(window);
