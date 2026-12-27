/*
 * Bookmark-Canvas storageBCS core
 *
 * Source: history_html/bookmark_canvas_module.js
 * Extracted range: lines 28965-39089 at the time this folder was created.
 *
 * This file is loaded by history.html before feature layers and holds the shared
 * BCS storage, canvas protocol, JSON compatibility, and markdown/html conversion
 * helpers used by import/export, AI, and sync flows. It still expects the
 * original Bookmark-Canvas runtime globals when executed.
 *
 * Shared-core protocol
 * --------------------
 * Treat this file as the common data/protocol layer for three feature families:
 * manual import/export, future AI operations, and sync. Keep UI flows, dialogs,
 * downloads, file pickers, and feature-specific orchestration outside this file.
 *
 * Code belongs here when it is reusable data infrastructure:
 * - BCS storage reads/writes, signatures, canonicalization, and state snapshots.
 * - Canvas temp-state normalization, protocol views, and runtime reconstruction.
 * - Permanent-section BCS content, Chrome bookmark tree snapshots, root metadata,
 *   copy anchors, and incremental bookmark-event application.
 * - JSON compatibility formats and compact metadata comments shared by import,
 *   export, AI, and sync.
 * - Markdown/HTML compatibility for descriptions, temp sections, permanent
 *   sections, blank markdown cards, and native text cards.
 *
 * Code should stay in feature files when it is specific to one flow:
 * - Import/export dialogs, previews, file inputs, download actions, and mode
 *   selection UI.
 * - Presentation-only export modes.
 * - Import placement and toolbar button wiring.
 *
 * When adding new operations (create/update/delete/replace/apply), prefer adding
 * a small reusable primitive here and expose it through a stable facade such as
 * CanvasProtocolBridge / a future storageBCS facade. Feature layers should call the
 * facade instead of reaching into private __* helpers directly.
 */

// Shared Canvas data core
// =============================================================================

// Import/export dialogs and manual entry points moved to import-export-transfer-feature.js

const TEMP_SECTION_STORAGE_KEY = 'bcs:temp-state-snapshot';
const BCS_META_KEY = 'bcs:meta';
const BCS_CANVAS_KEY = 'bcs:canvas';
const BCS_SECTION_PREFIX = 'bcs:section:';
const BCS_PERM_MAIN_KEY = 'bcs:perm:main';
const BCS_PERM_MAIN_IDENTITY_MAP_KEY = 'bcs:perm:main-identity-map';
const BCS_PERM_COPY_PREFIX = 'bcs:perm:copy-';
const BCS_SIGNAL_KEY = 'bcs:signal';
const BCS_META_SCHEMA_VERSION = 5;
const PERMANENT_SECTION_COPIES_STORAGE_KEY = 'bcs:perm:copies';
const PERMANENT_MAIN_TIP_STORAGE_KEY = 'bcs:perm:tip-main';
const PERMANENT_COPY_TIP_STORAGE_PREFIX = 'bcs:perm:tip-copy-';
const PERMANENT_ROOT_META_STORAGE_KEY = 'bcs:perm:root-meta';
const BCS_BACKUP_SLOT_KEY = 'bcs:backup:slot';
const BCS_IMPORT_THRESHOLD_KEY = 'canvas-import-threshold-v1';
const BCS_IMPORT_THRESHOLD_DEFAULT = 500;
const BCS_LEGACY_TEMP_MIGRATION_DONE_KEY = 'bcs:legacy-temp-migrated-v1';

// =============================================================================
// ID Generators (sync-stable identifiers)
// =============================================================================
// Three identifier families share one algorithm: `<prefix>_<YYYYMMDD>_hash_<token7>`.
// - syncId_*   binds a Chrome bookmark to a cross-device stable identifier in identityMap.
// - tempId_*   identifies a temp-section item (book / folder) regardless of section.
// - tempSecId_* identifies a temp section itself; the "A-1-1" label is computed separately.
// Issued sets prevent reuse within this page, including across separate imports.

const __BCS_ID_TOKEN_LENGTH = 7;
const __bcsIssuedSyncIds = new Set();
const __bcsIssuedTempIds = new Set();
const __bcsIssuedTempSectionIds = new Set();

function __formatTodayYYYYMMDD() {
    const d = new Date();
    const yyyy = String(d.getFullYear()).padStart(4, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}${mm}${dd}`;
}

function __makeBcsIdToken(length = __BCS_ID_TOKEN_LENGTH) {
    const cryptoApi = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    let token = '';
    while (token.length < length) {
        let chunk = '';
        if (cryptoApi) {
            const bytes = new Uint8Array(8);
            cryptoApi.getRandomValues(bytes);
            for (let i = 0; i < bytes.length; i++) {
                chunk += bytes[i].toString(36);
            }
        } else {
            chunk += Math.random().toString(36).slice(2);
            chunk += Date.now().toString(36);
        }
        token += chunk.replace(/[^a-z0-9]/g, '');
    }
    return token.slice(0, length);
}

function __mintBcsId(prefix, issuedSet, reserved) {
    for (let attempt = 0; attempt < 32; attempt++) {
        const id = prefix + __makeBcsIdToken();
        if (issuedSet.has(id) || reserved?.has(id)) continue;
        issuedSet.add(id);
        reserved?.add(id);
        return id;
    }
    throw new Error(`Cannot allocate a unique ID for ${prefix}`);
}

function __generateSyncId() {
    return __mintBcsId(`syncId_${__formatTodayYYYYMMDD()}_hash_`, __bcsIssuedSyncIds);
}

function __generateTempId(reserved) {
    return __mintBcsId(`tempId_${__formatTodayYYYYMMDD()}_hash_`, __bcsIssuedTempIds, reserved);
}

function __generateTempSectionId() {
    return __mintBcsId(`tempSecId_${__formatTodayYYYYMMDD()}_hash_`, __bcsIssuedTempSectionIds);
}

function __isHashedSyncId(value) {
    return typeof value === 'string' && /^syncId_\d{8}_hash_[a-z0-9]{5,}$/.test(value);
}

function __isHashedTempItemId(value) {
    return typeof value === 'string' && /^tempId_\d{8}_hash_[a-z0-9]{5,}$/.test(value);
}

function __isHashedTempSectionId(value) {
    return typeof value === 'string' && /^tempSecId_\d{8}_hash_[a-z0-9]{5,}$/.test(value);
}

function __isLegacyTempSectionId(value) {
    return typeof value === 'string' && /^temp-section-\d+$/.test(value);
}

function __isLegacyTempItemId(value) {
    return typeof value === 'string' && /^temp-temp-section-\d+-\d+$/.test(value);
}

function __rememberExistingBcsId(value) {
    if (typeof value !== 'string') return;
    if (__isHashedSyncId(value)) __bcsIssuedSyncIds.add(value);
    else if (__isHashedTempItemId(value)) __bcsIssuedTempIds.add(value);
    else if (__isHashedTempSectionId(value)) __bcsIssuedTempSectionIds.add(value);
}

function __normalizeCanvasTempStatePayloadForImport(stateInput, options = {}) {
    const parsedState = typeof stateInput === 'string'
        ? __safeParseCanvasStorageJson(stateInput)
        : stateInput;
    if (!parsedState || typeof parsedState !== 'object') return null;

    const hasPayload = (
        Array.isArray(parsedState.sections)
        || Array.isArray(parsedState.tempSections)
        || Array.isArray(parsedState.mdNodes)
        || Array.isArray(parsedState.cards)
        || Array.isArray(parsedState.edges)
    );
    if (!hasPayload) return null;

    const sections = Array.isArray(parsedState.sections)
        ? parsedState.sections
        : (Array.isArray(parsedState.tempSections) ? parsedState.tempSections : []);
    const mdNodes = Array.isArray(parsedState.mdNodes)
        ? parsedState.mdNodes
        : (Array.isArray(parsedState.cards) ? parsedState.cards : []);
    const edges = Array.isArray(parsedState.edges) ? parsedState.edges : [];
    const preserveRaw = !!(options && options.preserveRaw === true);

    if (preserveRaw) {
        return __normalizeCanvasTempStateForRuntime({
            ...parsedState,
            sections,
            tempSectionCounter: Number(parsedState.tempSectionCounter) || sections.length || 0,
            tempItemCounter: Number(parsedState.tempItemCounter) || 0,
            colorCursor: Number(parsedState.colorCursor) || 0,
            tempSectionLastColor: parsedState.tempSectionLastColor || getTempSectionDefaultColor(),
            tempSectionPrevColor: parsedState.tempSectionPrevColor || null,
            mdNodes,
            mdNodeCounter: Number(parsedState.mdNodeCounter) || mdNodes.length || 0,
            edges,
            edgeCounter: Number(parsedState.edgeCounter) || edges.length || 0,
            timestamp: Number(parsedState.timestamp) || Date.now()
        }, {
            preserveRaw: true
        });
    }

    return __buildCanvasTempStateProtocolView({
        ...parsedState,
        sections,
        tempSectionCounter: Number(parsedState.tempSectionCounter) || sections.length || 0,
        tempItemCounter: Number(parsedState.tempItemCounter) || 0,
        colorCursor: Number(parsedState.colorCursor) || 0,
        tempSectionLastColor: parsedState.tempSectionLastColor || getTempSectionDefaultColor(),
        tempSectionPrevColor: parsedState.tempSectionPrevColor || null,
        mdNodes,
        mdNodeCounter: Number(parsedState.mdNodeCounter) || mdNodes.length || 0,
        edges,
        edgeCounter: Number(parsedState.edgeCounter) || edges.length || 0,
        timestamp: Number(parsedState.timestamp) || Date.now()
    }, options);
}

function __summarizeCanvasTempStateForCanonicalAudit(stateInput) {
    const normalized = __normalizeCanvasTempStatePayloadForImport(stateInput);
    if (!normalized) {
        return {
            sections: 0,
            mdNodes: 0,
            edges: 0,
            tempItems: 0
        };
    }

    const countItems = (itemsInput) => {
        const stack = Array.isArray(itemsInput) ? itemsInput.slice() : [];
        let count = 0;
        while (stack.length) {
            const item = stack.pop();
            if (!item || typeof item !== 'object') continue;
            count += 1;
            if (Array.isArray(item.children) && item.children.length) {
                stack.push(...item.children);
            }
        }
        return count;
    };

    const sections = Array.isArray(normalized.sections) ? normalized.sections : [];
    let tempItems = 0;
    sections.forEach((section) => {
        tempItems += countItems(section && section.items);
    });

    return {
        sections: sections.length,
        mdNodes: Array.isArray(normalized.mdNodes) ? normalized.mdNodes.length : 0,
        edges: Array.isArray(normalized.edges) ? normalized.edges.length : 0,
        tempItems
    };
}

function __buildCanvasStateBackupViewFromProtocolState(stateInput) {
    const state = stateInput && typeof stateInput === 'object' ? stateInput : null;
    if (!state) {
        return {
            tempSections: [],
            mdNodes: [],
            edges: [],
            tempSectionCounter: 0,
            tempItemCounter: 0,
            colorCursor: 0,
            tempSectionLastColor: getTempSectionDefaultColor(),
            tempSectionPrevColor: null,
            mdNodeCounter: 0,
            edgeCounter: 0,
            timestamp: Date.now()
        };
    }

    return {
        tempSections: Array.isArray(state.sections) ? state.sections : [],
        mdNodes: Array.isArray(state.mdNodes) ? state.mdNodes : [],
        edges: Array.isArray(state.edges) ? state.edges : [],
        tempSectionCounter: Number(state.tempSectionCounter) || 0,
        tempItemCounter: Number(state.tempItemCounter) || 0,
        colorCursor: Number(state.colorCursor) || 0,
        tempSectionLastColor: state.tempSectionLastColor || getTempSectionDefaultColor(),
        tempSectionPrevColor: state.tempSectionPrevColor || null,
        mdNodeCounter: Number(state.mdNodeCounter) || 0,
        edgeCounter: Number(state.edgeCounter) || 0,
        timestamp: Number(state.timestamp) || Date.now()
    };
}

function __buildCanonicalImportContract(input = {}, options = {}) {
    const payload = (input && typeof input === 'object') ? input : {};
    const primaryInput = (payload.primaryState && typeof payload.primaryState === 'object') ? payload.primaryState : {};
    const storageInput = (payload.storage && typeof payload.storage === 'object') ? payload.storage : {};
    const source = String(
        (options && typeof options.source === 'string' && options.source.trim())
            ? options.source
            : (payload.source || 'unknown')
    ).trim() || 'unknown';

    const preserveRaw = !!(options && options.preserveRaw === true);
    const tempCandidates = [
        { value: primaryInput.canvasState, source: 'primary.canvasState' },
        { value: storageInput[TEMP_SECTION_STORAGE_KEY], source: `storage.${TEMP_SECTION_STORAGE_KEY}` },
        { value: payload.tempState, source: 'input.tempState' }
    ];

    let resolvedTempState = null;
    let resolvedTempSource = 'none';
    for (let i = 0; i < tempCandidates.length; i++) {
        const candidate = tempCandidates[i];
        const normalized = __normalizeCanvasTempStatePayloadForImport(candidate.value, {
            preserveRaw
        });
        if (!normalized) continue;
        resolvedTempState = normalized;
        resolvedTempSource = candidate.source;
        break;
    }
    if (!resolvedTempState) return null;

    const canonicalPersistedState = __buildPersistedCanvasState(resolvedTempState, {
        preserveRaw
    });
    const canonicalTempState = __normalizeCanvasTempStatePayloadForImport(canonicalPersistedState, {
        preserveRaw
    }) || resolvedTempState;

    const canonicalStorage = __cloneCanvasProtocolJson(storageInput) || {};
    canonicalStorage[TEMP_SECTION_STORAGE_KEY] = __cloneCanvasProtocolJson(canonicalTempState);

    const canonicalPrimaryState = __cloneCanvasProtocolJson(primaryInput) || {};
    canonicalPrimaryState.canvasState = __buildCanvasStateBackupViewFromProtocolState(canonicalTempState);

    const normalizedPermanentTreeSnapshot = __normalizePermanentTreeSnapshotForProtocol(canonicalPrimaryState.permanentTreeSnapshot);
    if (normalizedPermanentTreeSnapshot && normalizedPermanentTreeSnapshot.length) {
        canonicalPrimaryState.permanentTreeSnapshot = normalizedPermanentTreeSnapshot;
    } else {
        delete canonicalPrimaryState.permanentTreeSnapshot;
    }

    return {
        version: 1,
        schema: 'bookmark-canvas.import-contract.v1',
        source,
        resolvedTempSource,
        tempState: canonicalTempState,
        storage: canonicalStorage,
        primaryState: canonicalPrimaryState
    };
}

function __buildImportPayloadFromCanonicalImportContract(contractInput, options = {}) {
    const contract = (contractInput && typeof contractInput === 'object') ? contractInput : null;
    if (!contract || !contract.tempState) return null;
    const includeSource = !!(options && options.includeSource);
    const payload = {
        tempState: __cloneCanvasProtocolJson(contract.tempState),
        storage: __cloneCanvasProtocolJson(contract.storage) || {},
        primaryState: __cloneCanvasProtocolJson(contract.primaryState) || {}
    };
    payload.storage[TEMP_SECTION_STORAGE_KEY] = __cloneCanvasProtocolJson(payload.tempState);
    if (includeSource) {
        payload.source = String(contract.resolvedTempSource || 'none');
    }
    return payload;
}

function __resolveCanonicalTempStateForShadowAudit(tempStateInput, storageInput, primaryStateInput) {
    const canonical = __buildCanonicalImportContract({
        tempState: tempStateInput,
        storage: storageInput,
        primaryState: primaryStateInput,
        source: 'shadow-audit'
    }, {
        source: 'shadow-audit'
    });
    if (canonical && canonical.tempState) {
        return {
            tempState: canonical.tempState,
            source: String(canonical.resolvedTempSource || 'none')
        };
    }

    return {
        tempState: null,
        source: 'none'
    };
}

function __buildCanonicalImportShadowPayload(tempStateInput, storageInput, primaryStateInput) {
    const canonical = __buildCanonicalImportContract({
        tempState: tempStateInput,
        storage: storageInput,
        primaryState: primaryStateInput,
        source: 'shadow-audit'
    }, {
        source: 'shadow-audit'
    });
    if (!canonical || !canonical.tempState) return null;
    return __buildImportPayloadFromCanonicalImportContract(canonical, { includeSource: true });
}

function __normalizeCanonicalImportAuditContext(channelInput, contextInput) {
    const context = (contextInput && typeof contextInput === 'object') ? contextInput : {};
    const normalizedChannel = String(channelInput || context.channel || 'unknown').trim() || 'unknown';
    const normalizedSource = String(context.source || '').trim() || 'unknown';
    const normalizedTrigger = String(context.trigger || '').trim() || 'manual-import';
    return {
        version: 1,
        channel: normalizedChannel,
        source: normalizedSource,
        trigger: normalizedTrigger
    };
}

function __normalizeCanonicalImportAuditSink(input) {
    const raw = (input && typeof input === 'object') ? input : {};
    const rawByChannel = (raw.byChannel && typeof raw.byChannel === 'object') ? raw.byChannel : {};
    const rawMismatchByType = (raw.mismatchByType && typeof raw.mismatchByType === 'object') ? raw.mismatchByType : {};
    return {
        version: 1,
        total: Math.max(0, Number(raw.total) || 0),
        mismatch: Math.max(0, Number(raw.mismatch) || 0),
        byChannel: {
            manualImport: Math.max(0, Number(rawByChannel.manualImport) || 0),
            unknown: Math.max(0, Number(rawByChannel.unknown) || 0)
        },
        mismatchByType: {
            sigChanged: Math.max(0, Number(rawMismatchByType.sigChanged) || 0),
            countChanged: Math.max(0, Number(rawMismatchByType.countChanged) || 0),
            permanentTreeChanged: Math.max(0, Number(rawMismatchByType.permanentTreeChanged) || 0),
            inputHomogeneous: Math.max(0, Number(rawMismatchByType.inputHomogeneous) || 0)
        },
        last: raw.last || null,
        recent: Array.isArray(raw.recent) ? raw.recent.slice() : [],
        updatedAt: Math.max(0, Number(raw.updatedAt) || 0)
    };
}

const CANVAS_CANONICAL_IMPORT_AUDIT_DEBUG_STORAGE_KEY = 'canvasCanonicalImportShadowAuditDebug';
function __isCanonicalImportShadowAuditEnabled() {
    try {
        if (typeof window === 'undefined') return false;
        if (window.__CANVAS_CANONICAL_IMPORT_SHADOW_AUDIT_DEBUG__ === true) return true;
        if (window.__canvasCanonicalImportShadowAuditDebug === true) return true;

        const raw = localStorage.getItem(CANVAS_CANONICAL_IMPORT_AUDIT_DEBUG_STORAGE_KEY);
        if (raw == null) return false;
        const normalized = String(raw).trim().toLowerCase();
        return normalized === '1' || normalized === 'true' || normalized === 'on';
    } catch (_) {
        return false;
    }
}

function __runCanonicalImportShadowAudit(channel, tempStateInput, storageInput, primaryStateInput, contextInput = null) {
    if (!__isCanonicalImportShadowAuditEnabled()) return null;
    const startedAt = Date.now();
    const auditContext = __normalizeCanonicalImportAuditContext(channel, contextInput);
    const legacyTempState = __normalizeCanvasTempStatePayloadForImport(tempStateInput);
    const canonicalPayload = __buildCanonicalImportShadowPayload(tempStateInput, storageInput, primaryStateInput);
    if (!legacyTempState || !canonicalPayload || !canonicalPayload.tempState) return null;

    const legacySignature = __buildCanvasTempStateSignature(legacyTempState);
    const canonicalSignature = __buildCanvasTempStateSignature(canonicalPayload.tempState);
    const legacySummary = __summarizeCanvasTempStateForCanonicalAudit(legacyTempState);
    const canonicalSummary = __summarizeCanvasTempStateForCanonicalAudit(canonicalPayload.tempState);
    const legacyHasPermanentTree = !!(
        primaryStateInput
        && typeof primaryStateInput === 'object'
        && Array.isArray(primaryStateInput.permanentTreeSnapshot)
        && primaryStateInput.permanentTreeSnapshot.length
    );
    const canonicalHasPermanentTree = !!(
        canonicalPayload.primaryState
        && Array.isArray(canonicalPayload.primaryState.permanentTreeSnapshot)
        && canonicalPayload.primaryState.permanentTreeSnapshot.length
    );
    const canonicalSource = String(canonicalPayload.source || 'none');
    const inputHomogeneous = canonicalSource === 'input.tempState'
        || canonicalSource === 'tempStateInput'
        || canonicalSource === 'none';
    const same = legacySignature === canonicalSignature;
    const sigChanged = legacySignature !== canonicalSignature;
    const sectionDelta = Number(canonicalSummary.sections) - Number(legacySummary.sections);
    const mdDelta = Number(canonicalSummary.mdNodes) - Number(legacySummary.mdNodes);
    const edgeDelta = Number(canonicalSummary.edges) - Number(legacySummary.edges);
    const tempItemDelta = Number(canonicalSummary.tempItems) - Number(legacySummary.tempItems);
    const permanentTreeChanged = legacyHasPermanentTree !== canonicalHasPermanentTree;
    const countChanged = !!(sectionDelta || mdDelta || edgeDelta || tempItemDelta || permanentTreeChanged);
    const record = {
        version: 1,
        ts: Date.now(),
        channel: auditContext.channel,
        source: auditContext.source,
        trigger: auditContext.trigger,
        legacy: {
            sig: legacySignature,
            sections: Number(legacySummary.sections) || 0,
            mdNodes: Number(legacySummary.mdNodes) || 0,
            edges: Number(legacySummary.edges) || 0,
            tempItems: Number(legacySummary.tempItems) || 0,
            hasPermanentTree: legacyHasPermanentTree
        },
        canonical: {
            sig: canonicalSignature,
            sections: Number(canonicalSummary.sections) || 0,
            mdNodes: Number(canonicalSummary.mdNodes) || 0,
            edges: Number(canonicalSummary.edges) || 0,
            tempItems: Number(canonicalSummary.tempItems) || 0,
            hasPermanentTree: canonicalHasPermanentTree,
            source: canonicalSource
        },
        diff: {
            same,
            sigChanged,
            countChanged,
            sectionDelta,
            mdDelta,
            edgeDelta,
            tempItemDelta,
            permanentTreeChanged,
            inputHomogeneous
        },
        costMs: Math.max(0, Date.now() - startedAt)
    };

    if (typeof window !== 'undefined') {
        const sink = __normalizeCanonicalImportAuditSink(window.__canvasCanonicalImportAudit);
        sink.total += 1;
        if (auditContext.channel === 'manual-import') {
            sink.byChannel.manualImport += 1;
        } else {
            sink.byChannel.unknown += 1;
        }
        if (!same) {
            sink.mismatch += 1;
            if (sigChanged) sink.mismatchByType.sigChanged += 1;
            if (countChanged) sink.mismatchByType.countChanged += 1;
            if (permanentTreeChanged) sink.mismatchByType.permanentTreeChanged += 1;
        }
        if (inputHomogeneous) {
            sink.mismatchByType.inputHomogeneous += 1;
        }
        sink.last = record;
        sink.recent.push(record);
        if (sink.recent.length > 50) sink.recent.splice(0, sink.recent.length - 50);
        sink.updatedAt = Date.now();
        window.__canvasCanonicalImportAudit = sink;
    }

    if (!same) {
        console.warn('[Canvas Canonical] import shadow mismatch:', record);
    } else {
        ;
    }
    return record;
}

// Manual import/export file handling moved to import-export-transfer-feature.js

// =============================================================================
// Canvas 导入/导出（zip 包：.canvas + .md + 本体json）
// =============================================================================

function __getLang() {
    const lang = (typeof currentLang === 'string' && currentLang) ? currentLang : 'zh_CN';
    const lower = String(lang).toLowerCase();
    const isEn = lower === 'en' || lower.startsWith('en_') || lower.startsWith('en-') || lower.startsWith('en');
    return { lang, isEn };
}

function __frontmatter(meta) {
    const obj = (meta && typeof meta === 'object') ? meta : {};
    const lines = ['---'];
    Object.keys(obj).forEach((key) => {
        const value = obj[key];
        if (value === undefined || value === null) return;
        if (!key || /[^a-zA-Z0-9_.-]/.test(key)) return;

        if (typeof value === 'number' && isFinite(value)) {
            lines.push(`${key}: ${value}`);
            return;
        }
        if (typeof value === 'boolean') {
            lines.push(`${key}: ${value ? 'true' : 'false'}`);
            return;
        }

        const text = String(value).replace(/\r?\n/g, ' ').trim();
        lines.push(`${key}: ${JSON.stringify(text)}`);
    });
    lines.push('---');
    lines.push('');
    return lines.join('\n');
}

function __renderDescriptionMarkdownToHtml(rawDesc) {
    const desc = String(rawDesc || '').trim();
    if (!desc) return '';
    if (typeof marked !== 'undefined') {
        try {
            return marked.parse(desc);
        } catch (_) { }
    }
    return desc.split('\n').map((line) => `<p>${__escapeHtml(line)}</p>`).join('');
}

const __CANVAS_SECTION_JSON_FORMAT = 'bookmark-canvas-section';
const __CANVAS_SECTION_JSON_SCHEMA_VERSION = 1;
const __CANVAS_COMPACT_TAG_DESCRIPTION = '1';
const __CANVAS_COMPACT_TAG_FOLD_STATE = '2';
const __CANVAS_COMPACT_TAG_ROOT_META = '3';
const __CANVAS_COMPACT_TAG_NATIVE_TEXT_META = '4';
const __CANVAS_COMPACT_TAG_EXPORT_FORMAT = '9';

function __normalizeCanvasObsidianExportFormat(value, fallback = 'json') {
    const format = String(value || '').trim().toLowerCase();
    if (format === 'json') return 'json';
    const normalizedFallback = String(fallback || '').trim().toLowerCase();
    if (normalizedFallback === 'json') return 'json';
    return normalizedFallback ? 'json' : '';
}

function __escapeCanvasRegexLiteral(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function __encodeCanvasCompactPayload(rawValue) {
    const text = String(rawValue == null ? '' : rawValue);
    if (!text) return '';
    try {
        if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
            const bytes = new TextEncoder().encode(text);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
        }
    } catch (_) { }
    try {
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(text, 'utf8')
                .toString('base64')
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/g, '');
        }
    } catch (_) { }
    return '';
}

function __decodeCanvasCompactPayload(encodedValue) {
    let encoded = String(encodedValue || '').trim();
    if (!encoded) return '';
    encoded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    while (encoded.length % 4 !== 0) {
        encoded += '=';
    }
    try {
        if (typeof atob === 'function' && typeof TextDecoder !== 'undefined') {
            const binary = atob(encoded);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return new TextDecoder('utf-8').decode(bytes);
        }
    } catch (_) { }
    try {
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(encoded, 'base64').toString('utf8');
        }
    } catch (_) { }
    return '';
}

function __buildCanvasCompactComment(tag, rawPayload) {
    const normalizedTag = String(tag || '').trim();
    if (!normalizedTag) return '';
    const encodedPayload = __encodeCanvasCompactPayload(rawPayload);
    if (!encodedPayload) return '';
    return `<!--bc:${normalizedTag}:${encodedPayload}-->`;
}

function __extractCanvasCompactComment(bodyText, tag) {
    const body = String(bodyText || '').replace(/\r\n?/g, '\n');
    const normalizedTag = String(tag || '').trim();
    if (!normalizedTag) {
        return { body, payload: '', found: false };
    }
    const pattern = new RegExp(`<!--\\s*bc:${__escapeCanvasRegexLiteral(normalizedTag)}:([A-Za-z0-9_-]+)\\s*-->`, 'i');
    const match = body.match(pattern);
    if (!match) {
        return { body, payload: '', found: false };
    }

    const payload = __decodeCanvasCompactPayload(match[1]);
    const index = Number(match.index) || 0;
    const before = body.slice(0, index).replace(/[\t ]*\n?$/, '\n');
    const after = body.slice(index + match[0].length).replace(/^\n?/, '');
    const merged = `${before}${after}`.replace(/\n{3,}/g, '\n\n').trim();
    return {
        body: merged,
        payload,
        found: true
    };
}

function __buildCanvasExportFormatCompactComment(exportFormatInput = '') {
    const format = __normalizeCanvasObsidianExportFormat(exportFormatInput, '');
    if (!format) return '';
    return __buildCanvasCompactComment(__CANVAS_COMPACT_TAG_EXPORT_FORMAT, format);
}

function __extractCanvasExportFormatCompactComment(bodyText) {
    const extracted = __extractCanvasCompactComment(bodyText, __CANVAS_COMPACT_TAG_EXPORT_FORMAT);
    return {
        body: extracted.body,
        exportFormat: __normalizeCanvasObsidianExportFormat(extracted.payload, '')
    };
}

function __parseCanvasProtocolDateValue(value) {
    const numericValue = Number(value);
    if (Number.isFinite(numericValue) && numericValue > 0) {
        return numericValue;
    }
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
        }
    }
    return 0;
}

function __formatCanvasProtocolDateValue(value) {
    const ts = __parseCanvasProtocolDateValue(value);
    if (!ts) return '';
    try {
        return new Date(ts).toISOString();
    } catch (_) {
        return '';
    }
}

function __normalizeCanvasSectionJsonProtocolObject(rawProtocol) {
    const source = __cloneCanvasProtocolJson(rawProtocol);
    if (!source || typeof source !== 'object') return null;

    const sectionType = String(source.sectionType || '').trim().toLowerCase();
    if (sectionType !== 'permanent' && sectionType !== 'temporary') return null;

    const format = String(source.format || __CANVAS_SECTION_JSON_FORMAT).trim() || __CANVAS_SECTION_JSON_FORMAT;
    const schemaVersionRaw = Number(source.schemaVersion);
    const hasSchemaVersion = Number.isFinite(schemaVersionRaw) && schemaVersionRaw > 0;

    if (sectionType === 'permanent') {
        const tree = source.tree;
        const hasTree = !!(tree && typeof tree === 'object');
        const inheritFrom = __normalizeCanvasMarkdownPath(source.inheritFrom || '');
        const selfPath = __normalizeCanvasMarkdownPath(source.selfPath || '');
        if (!hasTree && !inheritFrom) return null;
        const normalized = Object.assign({}, source, {
            format,
            schemaVersion: hasSchemaVersion ? schemaVersionRaw : __CANVAS_SECTION_JSON_SCHEMA_VERSION,
            sectionType
        });
        if (hasTree) {
            normalized.tree = tree;
        } else {
            delete normalized.tree;
        }
        if (inheritFrom) {
            normalized.inheritFrom = inheritFrom;
        } else {
            delete normalized.inheritFrom;
        }
        if (selfPath) {
            normalized.selfPath = selfPath;
        } else {
            delete normalized.selfPath;
        }
        return normalized;
    }

    const items = Array.isArray(source.items) ? source.items : null;
    if (!items) return null;

    return Object.assign({}, source, {
        format,
        schemaVersion: 2,
        sectionType,
        items
    });
}

function __buildCanvasSectionJsonCodeBlock(protocolInput) {
    const normalized = __normalizeCanvasSectionJsonProtocolObject(protocolInput);
    if (!normalized) return '';
    return JSON.stringify(normalized, null, 2);
}

function __extractCanvasSectionJsonCodeBlock(bodyText) {
    const body = String(bodyText || '').replace(/\r\n?/g, '\n');
    const parseProtocol = (jsonText) => {
        try {
            return __normalizeCanvasSectionJsonProtocolObject(JSON.parse(String(jsonText || '').trim()));
        } catch (_) {
            return null;
        }
    };

    const trimmed = body.trim();
    if (!trimmed || !/^[\[{]/.test(trimmed)) {
        return { jsonProtocol: null };
    }
    return { jsonProtocol: parseProtocol(trimmed) };
}

function __resolveCanvasSectionJsonDescriptionMarkdown(protocolInput) {
    const protocol = __normalizeCanvasSectionJsonProtocolObject(protocolInput);
    if (!protocol) return '';
    return String(protocol.descriptionMd == null ? '' : protocol.descriptionMd);
}

function __normalizeBookmarkFolderType(folderType) {
    const raw = String(folderType || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (!raw) return '';
    if (raw === 'bookmarks-bar' || raw === 'bookmark-bar' || raw === 'favorites-bar') return 'bookmarks-bar';
    if (raw === 'other' || raw === 'other-bookmarks' || raw === 'other-bookmark' || raw === 'other-favorites' || raw === 'other-favorite') return 'other';
    if (raw === 'mobile' || raw === 'mobile-bookmarks' || raw === 'mobile-bookmark' || raw === 'mobile-favorites' || raw === 'mobile-favorite' || raw === 'synced') return 'mobile';
    if (raw === 'managed' || raw === 'managed-bookmarks' || raw === 'managed-bookmark') return 'managed';
    return raw;
}

function __normalizeBookmarkRootSyncing(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0) return false;
    const text = String(value ?? '').trim().toLowerCase();
    if (!text) return null;
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
    return null;
}

function __canPersistBookmarkRootSyncing(folderType) {
    const normalized = __normalizeBookmarkFolderType(folderType);
    return normalized === 'bookmarks-bar'
        || normalized === 'other'
        || normalized === 'mobile'
        || normalized === 'managed';
}

function __folderTypeToPermanentRootKey(folderType) {
    const normalized = __normalizeBookmarkFolderType(folderType);
    if (!normalized) return '';
    if (normalized === 'bookmarks-bar') return 'bookmark_bar';
    if (normalized === 'other') return 'other';
    if (normalized === 'mobile') return 'mobile';
    if (normalized === 'managed') return 'managed';
    return `custom:${normalized}`;
}

function __permanentRootKeyToFolderType(rootKey) {
    const key = String(rootKey || '').trim().toLowerCase();
    if (!key) return '';
    if (key === 'bookmark_bar') return 'bookmarks-bar';
    if (key === 'other') return 'other';
    if (key === 'mobile') return 'mobile';
    if (key === 'managed') return 'managed';
    if (key.startsWith('custom:')) return key.slice('custom:'.length);
    return '';
}

function __normalizePermanentRootTitleKey(title) {
    const text = String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!text) return '';
    if (text === 'bookmark bar' || text === 'bookmarks bar' || text === 'favorites bar' || text === '书签栏' || text === '收藏夹栏') return 'bookmark_bar';
    if (text === 'other bookmarks' || text === 'other bookmark' || text === 'other favorites' || text === 'other favorite' || text === '其他书签' || text === '其他收藏夹') return 'other';
    if (text === 'mobile bookmarks' || text === 'mobile bookmark' || text === 'mobile favorites' || text === 'mobile favorite' || text === '移动设备书签' || text === '移动收藏夹' || text === '手机收藏夹' || text === '手机书签') return 'mobile';
    if (text === 'managed bookmarks' || text === 'managed bookmark') return 'managed';
    return `custom:${text}`;
}

function __getPermanentRootMatchKey(node) {
    if (!node || typeof node !== 'object') return '';
    const folderTypeKey = __folderTypeToPermanentRootKey(node.folderType || node.folder_type || '');
    if (folderTypeKey) return folderTypeKey;
    const nodeId = String(node.id || '').trim();
    if (nodeId === '1') return 'bookmark_bar';
    if (nodeId === '2') return 'other';
    if (nodeId === '3') return 'mobile';
    return __normalizePermanentRootTitleKey(node.title || node.name || '');
}

function __getDefaultPermanentRootSectionTitle(folderType) {
    const { isEn } = __getLang();
    const normalized = __normalizeBookmarkFolderType(folderType);
    if (normalized === 'bookmarks-bar') return isEn ? 'Bookmarks Bar' : '书签栏';
    if (normalized === 'other') return isEn ? 'Other Bookmarks' : '其他书签';
    if (normalized === 'mobile') return isEn ? 'Mobile Bookmarks' : '移动设备书签';
    if (normalized === 'managed') return isEn ? 'Managed Bookmarks' : '受管理书签';
    return isEn ? 'Bookmarks' : '书签';
}

function __resolvePermanentRootSectionTitle(node) {
    const explicitTitle = String(node && (node.title || node.name) || '').trim();
    if (explicitTitle) return explicitTitle;
    const folderType = node && (node.folderType || node.folder_type)
        ? (node.folderType || node.folder_type)
        : __permanentRootKeyToFolderType(__getPermanentRootMatchKey(node));
    return __getDefaultPermanentRootSectionTitle(folderType);
}

function __normalizePermanentRootMeta(rawMeta) {
    const source = rawMeta && typeof rawMeta === 'object' ? rawMeta : {};
    const rawRoots = source.standardRoots && typeof source.standardRoots === 'object' ? source.standardRoots : {};
    const rawDescriptors = Array.isArray(source.rootDescriptors) ? source.rootDescriptors : [];
    const normalizedRoots = {};
    const normalizedDescriptors = [];

    Object.keys(rawRoots).forEach((rawKey) => {
        const entry = rawRoots[rawKey];
        if (!entry || typeof entry !== 'object') return;
        const folderType = __normalizeBookmarkFolderType(entry.folderType || __permanentRootKeyToFolderType(rawKey));
        const rootKey = __folderTypeToPermanentRootKey(folderType) || __normalizePermanentRootTitleKey(entry.sectionTitle || rawKey);
        if (!rootKey) return;
        const normalizedEntry = {
            present: entry.present !== false,
            sectionTitle: String(entry.sectionTitle || '').trim() || __getDefaultPermanentRootSectionTitle(folderType || __permanentRootKeyToFolderType(rootKey)),
            folderType: folderType || __permanentRootKeyToFolderType(rootKey)
        };
        const syncing = __canPersistBookmarkRootSyncing(normalizedEntry.folderType)
            ? __normalizeBookmarkRootSyncing(entry.syncing)
            : null;
        if (syncing !== null) {
            normalizedEntry.syncing = syncing;
        }
        normalizedRoots[rootKey] = normalizedEntry;
    });

    rawDescriptors.forEach((entry) => {
        if (!entry || typeof entry !== 'object') return;
        const sectionTitle = String(entry.sectionTitle || entry.title || '').trim();
        const folderType = __normalizeBookmarkFolderType(entry.folderType || '');
        const rootKey = __folderTypeToPermanentRootKey(folderType) || __normalizePermanentRootTitleKey(sectionTitle);
        if (!sectionTitle && !folderType && !rootKey) return;

        const normalizedDescriptor = {
            sectionTitle: sectionTitle || __getDefaultPermanentRootSectionTitle(folderType || __permanentRootKeyToFolderType(rootKey)),
            folderType: folderType || __permanentRootKeyToFolderType(rootKey)
        };
        const syncing = __canPersistBookmarkRootSyncing(normalizedDescriptor.folderType)
            ? __normalizeBookmarkRootSyncing(entry.syncing)
            : null;
        if (syncing !== null) {
            normalizedDescriptor.syncing = syncing;
        }
        normalizedDescriptors.push(normalizedDescriptor);

        if (!rootKey) return;
        const existingRoot = normalizedRoots[rootKey];
        if (existingRoot && existingRoot.present !== false) return;
        const derivedRoot = {
            present: true,
            sectionTitle: normalizedDescriptor.sectionTitle,
            folderType: normalizedDescriptor.folderType
        };
        if (syncing !== null) {
            derivedRoot.syncing = syncing;
        }
        normalizedRoots[rootKey] = derivedRoot;
    });

    const hasSyncing = normalizedDescriptors.some((entry) => typeof entry.syncing === 'boolean')
        || Object.keys(normalizedRoots).some((rootKey) => typeof normalizedRoots[rootKey].syncing === 'boolean');
    const normalizedMeta = {
        schemaVersion: Number(source.schemaVersion) || (hasSyncing ? 2 : 1),
        standardRoots: normalizedRoots
    };
    if (normalizedDescriptors.length) {
        normalizedMeta.rootDescriptors = normalizedDescriptors;
    }
    return normalizedMeta;
}

function __buildPermanentRootMeta(bookmarkTree) {
    const root = Array.isArray(bookmarkTree) ? bookmarkTree[0] : null;
    const roots = root && Array.isArray(root.children) ? root.children : [];
    const standardRoots = {
        bookmark_bar: { present: false, sectionTitle: __getDefaultPermanentRootSectionTitle('bookmarks-bar'), folderType: 'bookmarks-bar' },
        other: { present: false, sectionTitle: __getDefaultPermanentRootSectionTitle('other'), folderType: 'other' },
        mobile: { present: false, sectionTitle: __getDefaultPermanentRootSectionTitle('mobile'), folderType: 'mobile' }
    };
    const rootDescriptors = [];

    roots.forEach((node) => {
        const rootKey = __getPermanentRootMatchKey(node);
        const folderType = __normalizeBookmarkFolderType(node.folderType || node.folder_type || __permanentRootKeyToFolderType(rootKey));
        const syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(node && node.syncing)
            : null;
        const descriptor = {
            sectionTitle: __resolvePermanentRootSectionTitle(node),
            folderType: folderType || __permanentRootKeyToFolderType(rootKey)
        };
        if (syncing !== null) {
            descriptor.syncing = syncing;
        }
        if (descriptor.sectionTitle || descriptor.folderType) {
            rootDescriptors.push(descriptor);
        }

        if (!rootKey || !Object.prototype.hasOwnProperty.call(standardRoots, rootKey)) return;
        if (standardRoots[rootKey].present) return;
        const standardRoot = {
            present: true,
            sectionTitle: __resolvePermanentRootSectionTitle(node),
            folderType: folderType || __permanentRootKeyToFolderType(rootKey)
        };
        if (syncing !== null) {
            standardRoot.syncing = syncing;
        }
        standardRoots[rootKey] = standardRoot;
    });

    return __normalizePermanentRootMeta({
        schemaVersion: 2,
        standardRoots,
        rootDescriptors
    });
}

function __buildCanvasRootMetaCommentBlock(rootMeta) {
    const normalized = __normalizePermanentRootMeta(rootMeta);
    const roots = normalized && normalized.standardRoots && typeof normalized.standardRoots === 'object'
        ? normalized.standardRoots
        : {};
    if (!Object.keys(roots).length) return '';
    return __buildCanvasCompactComment(__CANVAS_COMPACT_TAG_ROOT_META, JSON.stringify(normalized));
}

function __cloneRawChromeBookmarkTreeSnapshot(rawTree) {
    const source = Array.isArray(rawTree)
        ? rawTree
        : ((rawTree && typeof rawTree === 'object' && Array.isArray(rawTree.children)) ? [rawTree] : null);
    if (!source || !source.length) return null;

    let snapshot = null;
    try {
        snapshot = JSON.parse(JSON.stringify(source));
    } catch (_) {
        return null;
    }
    return (Array.isArray(snapshot) && snapshot.length) ? snapshot : null;
}

function __getCanvasBookmarksApiForPermanentStorage() {
    try {
        if (typeof browserAPI !== 'undefined' && browserAPI && browserAPI.bookmarks) return browserAPI.bookmarks;
    } catch (_) { }
    try {
        if (typeof chrome !== 'undefined' && chrome && chrome.bookmarks) return chrome.bookmarks;
    } catch (_) { }
    try {
        if (typeof browser !== 'undefined' && browser && browser.bookmarks) return browser.bookmarks;
    } catch (_) { }
    return null;
}

function __getCanvasRuntimeApiForPermanentStorage() {
    try {
        if (typeof browserAPI !== 'undefined' && browserAPI && browserAPI.runtime) return browserAPI.runtime;
    } catch (_) { }
    try {
        if (typeof chrome !== 'undefined' && chrome && chrome.runtime) return chrome.runtime;
    } catch (_) { }
    try {
        if (typeof browser !== 'undefined' && browser && browser.runtime) return browser.runtime;
    } catch (_) { }
    return null;
}

function __sendCanvasPermanentStorageRuntimeMessage(message) {
    const runtime = __getCanvasRuntimeApiForPermanentStorage();
    if (!runtime || typeof runtime.sendMessage !== 'function') {
        return Promise.resolve({ success: false });
    }
    return new Promise((resolve) => {
        try {
            const maybePromise = runtime.sendMessage(message, (response) => {
                try {
                    if (runtime.lastError) {
                        resolve({ success: false, error: runtime.lastError.message || String(runtime.lastError) });
                        return;
                    }
                } catch (_) { }
                resolve(response || { success: false });
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then((response) => resolve(response || { success: false })).catch(() => resolve({ success: false }));
            }
        } catch (_) {
            resolve({ success: false });
        }
    });
}

async function __getCanvasPermanentBookmarkDirtyStateFromBackground() {
    return await __sendCanvasPermanentStorageRuntimeMessage({
        action: 'getCanvasPermanentBookmarkDirtyState'
    });
}

async function __clearCanvasPermanentBookmarkDirtyStateInBackground(expectedVersion = null) {
    return await __sendCanvasPermanentStorageRuntimeMessage({
        action: 'clearCanvasPermanentBookmarkDirtyState',
        expectedVersion
    });
}

async function __beginCanvasPermanentBookmarkDirtySyncInBackground(reason = '') {
    return await __sendCanvasPermanentStorageRuntimeMessage({
        action: 'beginCanvasPermanentBookmarkDirtySync',
        reason: String(reason || 'full-sync')
    });
}

async function __finishCanvasPermanentBookmarkDirtySyncInBackground(leaseId, completed, reason = '') {
    return await __sendCanvasPermanentStorageRuntimeMessage({
        action: 'finishCanvasPermanentBookmarkDirtySync',
        leaseId: String(leaseId || ''),
        completed: completed === true,
        reason: String(reason || 'full-sync')
    });
}

async function __markCanvasPermanentBookmarksDirtyInBackground(reason = '') {
    return await __sendCanvasPermanentStorageRuntimeMessage({
        action: 'markCanvasPermanentBookmarksDirty',
        reason: String(reason || 'bcs-write-failed')
    });
}

function __getPermanentChromeTreeForStorage() {
    const api = __getCanvasBookmarksApiForPermanentStorage();
    if (!api || typeof api.getTree !== 'function') {
        return Promise.resolve(null);
    }
    return new Promise((resolve) => {
        try {
            const maybePromise = api.getTree((tree) => {
                resolve(Array.isArray(tree) ? tree : null);
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then((tree) => resolve(Array.isArray(tree) ? tree : null)).catch(() => resolve(null));
            }
        } catch (_) {
            resolve(null);
        }
    });
}

function __readPermanentContentPayload(rawInput, options = {}) {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return null;
    if (rawInput.sectionType && String(rawInput.sectionType) !== 'permanent') return null;
    if (options && options.treeOnly === true) {
        // The tree-only reader immediately normalizes this into fresh nodes.
        const tree = rawInput.tree;
        if (!tree || typeof tree !== 'object') return null;
        return {
            format: rawInput.format,
            schemaVersion: rawInput.schemaVersion,
            sectionType: rawInput.sectionType || 'permanent',
            slot: rawInput.slot,
            title: rawInput.title,
            version: rawInput.version,
            fileRole: rawInput.fileRole,
            fileNote: rawInput.fileNote,
            descriptionMd: rawInput.descriptionMd,
            tree
        };
    }
    return __cloneCanvasProtocolJson(rawInput) || null;
}

function __normalizePermanentStorageVersion(value) {
    const text = String(value || '').trim();
    return text || null;
}

function __makePermanentStorageVersion() {
    return `${Date.now().toString(36)}-${__makeBcsIdToken(6)}`;
}

function __readPermanentIdentityMapPayload(rawInput) {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return null;
    const list = Array.isArray(rawInput.identityMap) ? rawInput.identityMap : null;
    return list ? __normalizeIdentityMapArray(list) : null;
}

function __buildPermanentIdentityMapPayload(identityMapInput, options = {}) {
    const identityMap = __normalizeIdentityMapArray(Array.isArray(identityMapInput) ? identityMapInput : []);
    return {
        format: 'bookmark-canvas-permanent-identity-map',
        schemaVersion: 1,
        sectionType: 'permanent',
        slot: String(options && options.slot || 'A'),
        version: __normalizePermanentStorageVersion(options && options.version) || __makePermanentStorageVersion(),
        generation: __normalizePermanentStorageVersion(options && options.generation) || null,
        updatedAt: Date.now(),
        identityMap
    };
}

function __buildPermanentMainStorageContentPayload(content, treeRoot, options = {}) {
    const slot = String(content && content.slot || 'A');
    return {
        format: content && content.format || __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: 3,
        sectionType: 'permanent',
        slot,
        title: String(content && content.title || __getPermanentSectionDisplayTitle(__getLang().isEn)),
        descriptionMd: String((content && content.descriptionMd != null) ? content.descriptionMd : '').replace(/\u200B/g, ''),
        version: __normalizePermanentStorageVersion(options && options.version)
            || __normalizePermanentStorageVersion(content && content.version)
            || __makePermanentStorageVersion(),
        generation: __normalizePermanentStorageVersion(options && options.generation) || null,
        fileRole: 'primary',
        fileNote: String(content && content.fileNote ? content.fileNote : (__getLang().isEn
            ? 'Primary permanent file: canonical bookmark tree source.'
            : '永久栏目主文件：书签树的规范真相源。')),
        tree: treeRoot
    };
}

function __coercePermanentTreeRootInput(treeInput) {
    if (Array.isArray(treeInput) && treeInput.length) {
        return treeInput[0] && typeof treeInput[0] === 'object' ? treeInput[0] : null;
    }
    if (treeInput && typeof treeInput === 'object' && Array.isArray(treeInput.children)) return treeInput;
    return null;
}

function __normalizePermanentTreeSnapshotForLocalStorage(rawTree, options = {}) {
    const rootInput = __coercePermanentTreeRootInput(rawTree);
    if (!rootInput) return null;

    const normalizeNode = (nodeInput, context = {}) => {
        if (!nodeInput || typeof nodeInput !== 'object') return null;
        const rawUrl = String(nodeInput.url || '').trim();
        const isBookmark = !!rawUrl;
        const rawTitle = String(nodeInput.title || nodeInput.name || rawUrl || (isBookmark ? 'Untitled Bookmark' : 'Folder')).trim();
        const chromeId = String(nodeInput.id || '').trim();
        const parentId = String(nodeInput.parentId || '').trim();
        const output = {};
        if (chromeId) output.id = chromeId;
        if (parentId) output.parentId = parentId;
        if (typeof nodeInput.index === 'number' && Number.isFinite(nodeInput.index)) output.index = nodeInput.index;
        output.title = rawTitle || (isBookmark ? rawUrl : 'Folder');

        const dateAdded = __parseCanvasProtocolDateValue(nodeInput.dateAdded);
        if (dateAdded > 0) output.dateAdded = dateAdded;
        const dateGroupModified = __parseCanvasProtocolDateValue(nodeInput.dateGroupModified);
        if (dateGroupModified > 0) output.dateGroupModified = dateGroupModified;

        if (isBookmark) {
            output.url = rawUrl;
            return output;
        }

        if (context && context.isRootChild) {
            const inferredRootKey = __getPermanentRootMatchKey(nodeInput);
            const folderType = __normalizeBookmarkFolderType(
                nodeInput.folderType
                || nodeInput.folder_type
                || __permanentRootKeyToFolderType(inferredRootKey)
            );
            if (!__canPersistBookmarkRootSyncing(folderType)) {
                return null;
            }
            const syncing = __canPersistBookmarkRootSyncing(folderType)
                ? __normalizeBookmarkRootSyncing(nodeInput.syncing)
                : null;
            if (folderType) output.folderType = folderType;
            if (syncing !== null) output.syncing = syncing;
            else if (__canPersistBookmarkRootSyncing(folderType)) output.syncing = false;
        }

        output.children = (Array.isArray(nodeInput.children) ? nodeInput.children : [])
            .map((child, index) => normalizeNode(child, {
                pathKey: `${context.pathKey || 'node'}/${index}`,
                isRootChild: false
            }))
            .filter(Boolean);
        return output;
    };

    const rootChromeId = String(rootInput.id || '').trim();
    const normalizedRoot = {
        ...(rootChromeId ? { id: rootChromeId } : {}),
        title: String(rootInput.title || rootInput.name || '').trim(),
        children: (Array.isArray(rootInput.children) ? rootInput.children : [])
            .map((child, index) => normalizeNode(child, {
                pathKey: `root/${index}`,
                isRootChild: true
            }))
            .filter(Boolean)
    };

    return [normalizedRoot];
}

function __stripPermanentLocalIdsFromTreeNode(nodeInput, context = {}) {
    if (!nodeInput || typeof nodeInput !== 'object') return null;
    const rawUrl = String(nodeInput.url || '').trim();
    const isBookmark = !!rawUrl;
    const title = String(nodeInput.title || nodeInput.name || rawUrl || (isBookmark ? 'Untitled Bookmark' : 'Folder')).trim()
        || (isBookmark ? rawUrl : 'Folder');
    const output = { title };
    if (isBookmark) {
        output.url = rawUrl;
        return output;
    }
    if (context && context.isRootChild) {
        const folderType = __normalizeBookmarkFolderType(nodeInput.folderType || nodeInput.folder_type || '');
        const syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(nodeInput.syncing)
            : null;
        if (folderType) output.folderType = folderType;
        if (syncing !== null) output.syncing = syncing;
    }
    output.children = (Array.isArray(nodeInput.children) ? nodeInput.children : [])
        .map((child) => __stripPermanentLocalIdsFromTreeNode(child))
        .filter(Boolean);
    return output;
}

function __stripPermanentLocalIdsFromTree(treeInput) {
    const root = __coercePermanentTreeRootInput(treeInput);
    if (!root) return null;
    return {
        title: String(root.title || root.name || '').trim(),
        children: (Array.isArray(root.children) ? root.children : [])
            .map((child) => __stripPermanentLocalIdsFromTreeNode(child, { isRootChild: true }))
            .filter(Boolean)
    };
}

// Build an exportable permanent tree from a sandbox tree whose id/parentId already
// hold syncIds (after __applySyncIdReplacementInSandbox). This is the syncId-preserving
// counterpart to __stripPermanentLocalIdsFromTree: we keep id/parentId and only drop
// Chrome-local fields (`index`, transient sort metadata). folderType/syncing are kept.
function __buildPermanentSyncTreeNode(nodeInput, context = {}) {
    if (!nodeInput || typeof nodeInput !== 'object') return null;
    const rawUrl = String(nodeInput.url || '').trim();
    const isBookmark = !!rawUrl;
    const title = String(nodeInput.title || nodeInput.name || rawUrl || (isBookmark ? 'Untitled Bookmark' : 'Folder')).trim()
        || (isBookmark ? rawUrl : 'Folder');
    const id = String(nodeInput.id || '').trim();
    const parentId = String(nodeInput.parentId || '').trim();
    const output = { title };
    if (id) output.id = id;
    if (parentId) output.parentId = parentId;
    const dateAdded = __parseCanvasProtocolDateValue(nodeInput.dateAdded);
    if (dateAdded > 0) output.dateAdded = dateAdded;
    if (isBookmark) {
        output.url = rawUrl;
        return output;
    }
    if (context && context.isRootChild) {
        const folderType = __normalizeBookmarkFolderType(nodeInput.folderType || nodeInput.folder_type || '');
        const syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(nodeInput.syncing)
            : null;
        if (folderType) output.folderType = folderType;
        if (syncing !== null) output.syncing = syncing;
    }
    output.children = (Array.isArray(nodeInput.children) ? nodeInput.children : [])
        .map((child) => __buildPermanentSyncTreeNode(child))
        .filter(Boolean);
    return output;
}

function __buildPermanentSyncTreeFromSandboxTree(treeInput) {
    const root = __coercePermanentTreeRootInput(treeInput);
    if (!root) return null;
    const rootId = String(root.id || '').trim();
    const rootParentId = String(root.parentId || '').trim();
    const output = {
        title: String(root.title || root.name || '').trim()
    };
    if (rootId) output.id = rootId;
    if (rootParentId) output.parentId = rootParentId;
    output.children = (Array.isArray(root.children) ? root.children : [])
        .map((child) => __buildPermanentSyncTreeNode(child, { isRootChild: true }))
        .filter(Boolean);
    return output;
}

function __buildPermanentPrimaryContentPayloadFromTree(treeInput, descriptionOverride = null, options = {}) {
    const { isEn } = __getLang();
    const normalizedTree = __normalizePermanentTreeSnapshotForLocalStorage(treeInput);
    const root = normalizedTree && normalizedTree[0] ? normalizedTree[0] : { id: '0', title: '', children: [] };
    const payload = {
        format: __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: 2,
        sectionType: 'permanent',
        slot: 'A',
        title: __getPermanentSectionDisplayTitle(isEn),
        descriptionMd: __resolvePermanentSectionDescriptionMarkdown(null, descriptionOverride, {
            preserveRawSource: true
        }),
        fileRole: 'primary',
        fileNote: isEn
            ? 'Primary permanent file: canonical bookmark tree source.'
            : '永久栏目主文件：书签树的规范真相源。',
        tree: root
    };
    return payload;
}

function __buildPermanentCopyAnchorContentPayload(copyIdInput, options = {}) {
    const { isEn } = __getLang();
    const copyId = String(copyIdInput || '').trim();
    const shell = __resolvePermanentViewShell(copyId || null, options && options.sourceInput ? options.sourceInput : null);
    const displayIndex = __normalizePositiveInt(shell && shell.displayIndex)
        || __normalizePositiveInt(options && options.displayIndex)
        || 1;
    const slot = toAlphaLabel(displayIndex + 1) || 'B';
    const inheritFrom = __normalizeCanvasMarkdownPath(options && options.inheritFrom || '')
        || __buildPermanentSectionMarkdownRelativePath(1, isEn, __getBcsExportFormatCached());
    const payload = {
        format: __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: 2,
        sectionType: 'permanent',
        slot,
        title: __getPermanentSectionDisplayTitle(isEn),
        fileRole: 'copy-anchor',
        anchorOnly: true,
        fileNote: isEn
            ? 'Permanent copy anchor file: tree content is inherited from primary file; this file keeps per-copy description and canvas anchor.'
            : '永久栏目副本锚点文件：树内容继承自主文件；此文件仅保留副本说明与画布锚点。',
        inheritFrom,
        copyId,
        descriptionMd: __resolvePermanentSectionDescriptionMarkdown(copyId, null, {
            preserveRawSource: true,
            sourceData: options && options.sourceData && typeof options.sourceData === 'object' ? options.sourceData : null,
            allowLiveFallback: true
        })
    };
    if (!(options && options.skipViewState === true)) {
        payload.viewState = {
            scrollState: shell && shell.scrollState ? shell.scrollState : __collectPermanentViewScrollState(copyId),
            foldState: shell && shell.foldState ? shell.foldState : __collectPermanentViewFoldState(copyId),
            cardState: shell && shell.cardState ? shell.cardState : {}
        };
    }
    return payload;
}

// doc 最终修复计划 §3.5: sandbox 路径与 live fallback 路径必须显式区分。
// sandbox 已经把 tree.id/parentId 替换为 syncId；live 路径还是 chromeId，需要现场转换。
// 若无法转换（缺失 identityMap 项），返回 null，让上层中止导出而不是导出 Chrome 本地 id。
function __buildPermanentMainSyncPayload(contentInput, options = {}) {
    const content = __readPermanentContentPayload(contentInput);
    if (!content || content.fileRole === 'copy-anchor' || content.anchorOnly === true) return null;
    const tree = content.tree && typeof content.tree === 'object' ? content.tree : null;
    if (!tree) return null;
    const identityMap = Array.isArray(content.identityMap) ? content.identityMap : [];
    const idsAlreadySyncIds = !!(options && options.idsAlreadySyncIds === true);

    let exportTree = null;
    if (idsAlreadySyncIds) {
        exportTree = __buildPermanentSyncTreeFromSandboxTree(tree);
    } else {
        // Live fallback: identityMap is still { id: chromeId, syncId }. Build a byChromeId
        // index, then deep-clone the tree replacing id/parentId with syncId. If any chromeId
        // lacks a mapping, abort by returning null.
        const byChromeId = new Map();
        for (const entry of identityMap) {
            if (!entry || typeof entry !== 'object') continue;
            const id = String(entry.id || '').trim();
            const syncId = String(entry.syncId || '').trim();
            if (id && syncId) byChromeId.set(id, syncId);
        }
        const clonedTree = __cloneCanvasProtocolJson(tree);
        let conversionOk = true;
        const convert = (node) => {
            if (!node || typeof node !== 'object') return;
            if (Object.prototype.hasOwnProperty.call(node, 'index')) delete node.index;
            const chromeId = String(node.id || '').trim();
            if (chromeId) {
                const mapped = byChromeId.get(chromeId);
                if (mapped) {
                    node.id = mapped;
                } else {
                    conversionOk = false;
                }
            }
            const parentChromeId = String(node.parentId || '').trim();
            if (parentChromeId) {
                const parentMapped = byChromeId.get(parentChromeId);
                if (parentMapped) {
                    node.parentId = parentMapped;
                }
                // Missing parentId mapping is tolerated only at the synthetic root level.
            }
            if (Array.isArray(node.children)) node.children.forEach(convert);
        };
        convert(clonedTree);
        if (!conversionOk) {
            try { console.warn('[BCS export] live fallback found chromeId without syncId mapping; aborting payload build.'); } catch (_) {}
            return null;
        }
        exportTree = __buildPermanentSyncTreeFromSandboxTree(clonedTree);
    }

    // identityMap on the exported payload should keep only entries that actually carry extras:
    // { syncId, ...extras }. For sandbox path, callers will have already pruned. For live
    // fallback, prune here with the same rule.
    let exportIdentityMap = identityMap;
    if (!idsAlreadySyncIds) {
        const pruned = [];
        for (const entry of identityMap) {
            if (!entry || typeof entry !== 'object') continue;
            const syncId = String(entry.syncId || '').trim();
            if (!syncId) continue;
            const out = __normalizeIdentityMapExtrasForExport(entry, syncId);
            if (!out) continue;
            pruned.push(out);
        }
        exportIdentityMap = pruned;
    }

    const payload = {
        format: content.format || __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: Math.max(3, Number(content.schemaVersion) || 3),
        sectionType: 'permanent',
        slot: String(content.slot || 'A'),
        title: String(content.title || __getPermanentSectionDisplayTitle(__getLang().isEn)),
        descriptionMd: String(content.descriptionMd == null ? '' : content.descriptionMd).replace(/\u200B/g, ''),
        fileRole: 'primary',
        fileNote: String(content.fileNote || ''),
        ...(Array.isArray(exportIdentityMap) && exportIdentityMap.length
            ? { identityMap: exportIdentityMap }
            : {}),
        tree: exportTree
    };
    if (!payload.fileNote) {
        payload.fileNote = __getLang().isEn
            ? 'Primary permanent file: canonical bookmark tree source.'
            : '永久栏目主文件：书签树的规范真相源。';
    }
    return payload;
}

// =============================================================================
// identityMap: chromeId <-> syncId binding for permanent BCS.
// =============================================================================
// Entry shape: { id: <chromeBookmarkId>, syncId: <stable-cross-device-id>, ...extras }
// `id` and `syncId` form the "minimum cell" — both must be present, and deleting one
// implicitly deletes the cell. Extras (`tags`, etc.) are introduced by section 3 of the
// design. The logical protocol still exposes identityMap between `descriptionMd` and
// `tree`. For local runtime storage, identityMap is physically split into
// `bcs:perm:main-identity-map` so tree-only reads do not deserialize the mapping table.
// Internally we expose a non-enumerable lookup index `content.__identityMapIndex__`
// for O(1) chromeId/syncId lookups.

function __normalizeNoteInput(raw) {
    if (raw === undefined || raw === null) return '';
    return String(raw).replace(/\r\n?/g, '\n').trim();
}

const __NOTE_COLOR_DEFAULT = 'orange';
const __NOTE_COLOR_PALETTE = new Set(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']);

function __normalizeNoteColorInput(raw, fallback = __NOTE_COLOR_DEFAULT) {
    const color = String(raw || '').trim().toLowerCase();
    if (__NOTE_COLOR_PALETTE.has(color)) return color;
    const fallbackColor = String(fallback || '').trim().toLowerCase();
    return __NOTE_COLOR_PALETTE.has(fallbackColor) ? fallbackColor : __NOTE_COLOR_DEFAULT;
}

function __normalizeNoteMetaInput(noteInput, colorInput, fallbackColor = __NOTE_COLOR_DEFAULT) {
    const note = __normalizeNoteInput(noteInput);
    const color = __normalizeNoteColorInput(colorInput, fallbackColor);
    return note ? { note, color } : { note: '', color };
}

function __normalizeNoteMetaValue(raw, fallbackColor = __NOTE_COLOR_DEFAULT) {
    if (raw && typeof raw === 'object') {
        const colorInput = Object.prototype.hasOwnProperty.call(raw, 'noteColor') ? raw.noteColor : raw.color;
        return __normalizeNoteMetaInput(raw.note, colorInput, fallbackColor);
    }
    return __normalizeNoteMetaInput(raw, undefined, fallbackColor);
}

function __normalizeIdentityMapEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const id = String(entry.id || '').trim();
    const syncId = String(entry.syncId || '').trim();
    if (!id || !syncId) return null;
    const out = { id, syncId };
    const note = __normalizeNoteInput(entry.note);
    if (note) {
        out.note = note;
        out.noteColor = __normalizeNoteColorInput(entry.noteColor);
    }
    if (Array.isArray(entry.tags) && entry.tags.length) {
        const tags = entry.tags
            .map((t) => (t && typeof t === 'object') ? { color: String(t.color || '').trim(), text: String(t.text || '').trim() } : null)
            .filter((t) => t && t.color);
        if (tags.length) {
            out.tags = tags;
        }
    }
    return out;
}

function __normalizeIdentityMapArray(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seenChromeIds = new Set();
    const seenSyncIds = new Set();
    const result = [];
    for (const entry of rawList) {
        const normalized = __normalizeIdentityMapEntry(entry);
        if (!normalized) continue;
        if (seenChromeIds.has(normalized.id) || seenSyncIds.has(normalized.syncId)) continue;
        seenChromeIds.add(normalized.id);
        seenSyncIds.add(normalized.syncId);
        __rememberExistingBcsId(normalized.syncId);
        result.push(normalized);
    }
    return result;
}

function __normalizeIdentityMapExtrasForExport(entry, syncId = null) {
    if (!entry || typeof entry !== 'object') return null;
    const out = {};
    const actualSyncId = syncId || String(entry.syncId || '').trim();
    if (actualSyncId) {
        out.syncId = actualSyncId;
    }

    const noteMeta = __normalizeNoteMetaInput(entry.note, entry.noteColor);
    if (noteMeta.note) {
        out.note = noteMeta.note;
        out.noteColor = noteMeta.color;
    }

    const tags = __normalizeTagArrayInput(Array.isArray(entry.tags) ? entry.tags : []);
    if (tags.length) out.tags = tags;

    for (const key of Object.keys(entry)) {
        if (key === 'id' || key === 'syncId' || key === 'tags' || key === 'note' || key === 'noteColor') continue;
        out[key] = entry[key];
    }

    const hasExtras = Object.keys(out).some(k => k !== 'syncId');
    return hasExtras ? out : null;
}

function __collectChromeIdsFromTree(treeRoot) {
    const ids = new Set();
    if (!treeRoot || typeof treeRoot !== 'object') return ids;
    const stack = [treeRoot];
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        const id = String(node.id || '').trim();
        if (id) ids.add(id);
        const children = Array.isArray(node.children) ? node.children : [];
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    return ids;
}

function __bootstrapIdentityMapFromTree(treeRoot) {
    const chromeIds = __collectChromeIdsFromTree(treeRoot);
    const out = [];
    chromeIds.forEach((chromeId) => {
        out.push({ id: chromeId, syncId: __generateSyncId() });
    });
    return out;
}

function __getIdentityMapIndex(content) {
    if (!content || typeof content !== 'object') return { byChromeId: new Map(), bySyncId: new Map() };
    if (content.__identityMapIndex__) return content.__identityMapIndex__;
    const byChromeId = new Map();
    const bySyncId = new Map();
    const list = Array.isArray(content.identityMap) ? content.identityMap : [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const id = String(entry.id || '').trim();
        const syncId = String(entry.syncId || '').trim();
        if (!id || !syncId) continue;
        byChromeId.set(id, entry);
        bySyncId.set(syncId, entry);
    }
    try {
        Object.defineProperty(content, '__identityMapIndex__', {
            value: { byChromeId, bySyncId },
            enumerable: false,
            configurable: true,
            writable: true
        });
    } catch (_) { content.__identityMapIndex__ = { byChromeId, bySyncId }; }
    return content.__identityMapIndex__;
}

function __invalidateIdentityMapIndex(content) {
    if (content && typeof content === 'object' && content.__identityMapIndex__) {
        try { delete content.__identityMapIndex__; } catch (_) { content.__identityMapIndex__ = null; }
    }
}

function __verifyAndHealIdentityMap(content) {
    if (!content || typeof content !== 'object' || !content.tree) return { added: 0, removed: 0, regenerated: 0 };
    const list = Array.isArray(content.identityMap) ? __normalizeIdentityMapArray(content.identityMap) : [];
    const chromeIds = __collectChromeIdsFromTree(content.tree);
    const byChromeId = new Map();
    const bySyncId = new Map();
    let regenerated = 0;
    for (const entry of list) {
        if (!chromeIds.has(entry.id)) continue;
        if (bySyncId.has(entry.syncId)) {
            const fresh = __generateSyncId();
            const entryCopy = { ...entry };
            delete entryCopy.syncId;
            const replacement = __normalizeIdentityMapEntry({ id: entry.id, syncId: fresh, ...entryCopy });
            byChromeId.set(replacement.id, replacement);
            bySyncId.set(replacement.syncId, replacement);
            regenerated += 1;
            continue;
        }
        byChromeId.set(entry.id, entry);
        bySyncId.set(entry.syncId, entry);
    }
    let added = 0;
    chromeIds.forEach((chromeId) => {
        if (byChromeId.has(chromeId)) return;
        const entry = { id: chromeId, syncId: __generateSyncId() };
        byChromeId.set(chromeId, entry);
        bySyncId.set(entry.syncId, entry);
        added += 1;
    });
    const removed = Math.max(0, list.length - (byChromeId.size - added));
    content.identityMap = Array.from(byChromeId.values());
    __invalidateIdentityMapIndex(content);
    return { added, removed, regenerated };
}

// =============================================================================
// Tag CRUD (doc §3):
//   - Permanent nodes: tags live on identityMap entries, keyed by chromeId.
//   - Temporary items: tags live inline on item.tags (mutations handled in
//     bookmark_canvas_module via the toggleTempItemTag helper which calls
//     normalizeTagArray below for normalization).
// Permanent mutations go through the regular BCS read/write so the bulk-mute
// and identityMap-heal contracts are preserved.
// =============================================================================

function __makeTagKey(color, text) {
    return `${String(color || '').trim().toLowerCase()}::${String(text || '').trim()}`;
}

function __normalizeTagInput(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const color = String(raw.color || '').trim();
    if (!color) return null;
    const text = String(raw.text || '').trim();
    return { color, text };
}

function __normalizeTagArrayInput(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const t of raw) {
        const norm = __normalizeTagInput(t);
        if (!norm) continue;
        const key = __makeTagKey(norm.color, norm.text);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(norm);
    }
    return out;
}

function __getPermanentNodeTagsFromContent(content, chromeId) {
    if (!content || !chromeId) return [];
    const { byChromeId } = __getIdentityMapIndex(content);
    const entry = byChromeId.get(String(chromeId));
    if (!entry || !Array.isArray(entry.tags)) return [];
    return entry.tags.map((t) => ({ color: t.color, text: t.text || '' }));
}

function __setPermanentNodeTagsInContent(content, chromeId, tagsInput) {
    if (!content || !chromeId) return false;
    const tags = __normalizeTagArrayInput(tagsInput);
    const { byChromeId } = __getIdentityMapIndex(content);
    const entry = byChromeId.get(String(chromeId));
    if (!entry) return false;
    if (tags.length) {
        entry.tags = tags;
    } else if (Object.prototype.hasOwnProperty.call(entry, 'tags')) {
        delete entry.tags;
    }
    return true;
}

function __togglePermanentNodeTagInContent(content, chromeId, tagInput) {
    const norm = __normalizeTagInput(tagInput);
    if (!norm) return null;
    const existing = __getPermanentNodeTagsFromContent(content, chromeId);
    const key = __makeTagKey(norm.color, norm.text);
    const idx = existing.findIndex((t) => __makeTagKey(t.color, t.text) === key);
    let nextTags;
    let action;
    if (idx >= 0) {
        nextTags = existing.slice();
        nextTags.splice(idx, 1);
        action = 'removed';
    } else {
        nextTags = existing.concat([norm]);
        action = 'added';
    }
    const ok = __setPermanentNodeTagsInContent(content, chromeId, nextTags);
    return ok ? { action, tags: nextTags } : null;
}

async function __readPermanentNodeTags(chromeId) {
    const content = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
    if (!content) return [];
    return __getPermanentNodeTagsFromContent(content, chromeId);
}

// Tree changes also rewrite the shared identity map. Hold the same lock from
// the initial read through storage.set, even for an unrelated rename. A destructive
// transfer holds the specific node lock through native removal. Refuse a
// concurrent edit to that ID instead of acknowledging a write to a gone node.
async function __withPermanentMetadataWrite(ids, run) {
    const locks = globalThis.navigator?.locks;
    if (!locks) return run();
    const keys = [...new Set(ids.filter(Boolean).map(String))].sort();
    const acquire = i => {
        if (i === keys.length) return run();
        return locks.request('bcs-permanent-node:' + keys[i], { ifAvailable: true }, lock => {
            if (!lock) throw new Error('此永久书签正在移动，未保存修改，请核对目标');
            return acquire(i + 1);
        });
    };
    return locks.request('bcs-permanent-metadata', () => acquire(0));
}

async function __writePermanentNodeTags(chromeId, tagsInput, options = {}) {
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    if (!__setPermanentNodeTagsInContent(content, chromeId, tagsInput)) return null;
    return await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
}

async function __togglePermanentNodeTag(chromeId, tagInput, options = {}) {
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    const result = __togglePermanentNodeTagInContent(content, chromeId, tagInput);
    if (!result) return null;
    const saved = await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
    return saved ? result : null;
}

async function __writePermanentNodeTagsBulk(updates, options = {}) {
    if (!Array.isArray(updates) || !updates.length) return null;
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    let changed = 0;
    for (const u of updates) {
        if (!u || !u.chromeId) continue;
        if (__setPermanentNodeTagsInContent(content, u.chromeId, u.tags)) changed += 1;
    }
    if (!changed) return null;
    const saved = await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
    return saved ? { changed } : null;
}

function __getPermanentNodeNoteFromContent(content, chromeId) {
    return __getPermanentNodeNoteMetaFromContent(content, chromeId).note;
}

function __getPermanentNodeNoteMetaFromContent(content, chromeId) {
    if (!content || !chromeId) return { note: '', noteColor: __NOTE_COLOR_DEFAULT, color: __NOTE_COLOR_DEFAULT };
    const { byChromeId } = __getIdentityMapIndex(content);
    const entry = byChromeId.get(String(chromeId));
    if (!entry) return { note: '', noteColor: __NOTE_COLOR_DEFAULT, color: __NOTE_COLOR_DEFAULT };
    const note = __normalizeNoteInput(entry.note);
    const color = __normalizeNoteColorInput(entry.noteColor);
    return { note, noteColor: color, color };
}

function __setPermanentNodeNoteInContent(content, chromeId, noteInput, options = {}) {
    const colorInput = options && Object.prototype.hasOwnProperty.call(options, 'noteColor')
        ? options.noteColor
        : (options && Object.prototype.hasOwnProperty.call(options, 'color') ? options.color : undefined);
    return __setPermanentNodeNoteMetaInContent(content, chromeId, noteInput, colorInput);
}

function __setPermanentNodeNoteMetaInContent(content, chromeId, noteInput, colorInput) {
    if (!content || !chromeId) return false;
    const { byChromeId } = __getIdentityMapIndex(content);
    const entry = byChromeId.get(String(chromeId));
    if (!entry) return false;
    const previousColor = __normalizeNoteColorInput(entry.noteColor);
    const meta = __normalizeNoteMetaInput(noteInput, colorInput, previousColor);
    if (meta.note) {
        entry.note = meta.note;
        entry.noteColor = meta.color;
    } else if (Object.prototype.hasOwnProperty.call(entry, 'note')) {
        delete entry.note;
        if (Object.prototype.hasOwnProperty.call(entry, 'noteColor')) delete entry.noteColor;
    } else if (Object.prototype.hasOwnProperty.call(entry, 'noteColor')) {
        delete entry.noteColor;
    }
    return true;
}

async function __readPermanentNodeNote(chromeId) {
    const content = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
    if (!content) return '';
    return __getPermanentNodeNoteFromContent(content, chromeId);
}

async function __readPermanentNodeNoteMeta(chromeId) {
    const content = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
    if (!content) return { note: '', noteColor: __NOTE_COLOR_DEFAULT, color: __NOTE_COLOR_DEFAULT };
    return __getPermanentNodeNoteMetaFromContent(content, chromeId);
}

async function __writePermanentNodeNote(chromeId, noteInput, options = {}) {
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    if (!__setPermanentNodeNoteInContent(content, chromeId, noteInput, options)) return null;
    return await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
}

async function __writePermanentNodeNoteMeta(chromeId, noteInput, colorInput, options = {}) {
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    if (!__setPermanentNodeNoteMetaInContent(content, chromeId, noteInput, colorInput)) return null;
    return await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
}

async function __writePermanentNodeNotesBulk(updates, options = {}) {
    if (!Array.isArray(updates) || !updates.length) return null;
    const content = await __readPermanentMainContentFromBcs();
    if (!content) return null;
    let changed = 0;
    for (const u of updates) {
        if (!u || !u.chromeId) continue;
        const colorInput = Object.prototype.hasOwnProperty.call(u, 'noteColor') ? u.noteColor : u.color;
        if (__setPermanentNodeNoteMetaInContent(content, u.chromeId, u.note, colorInput)) changed += 1;
    }
    if (!changed) return null;
    const saved = await __writePermanentMainContentToBcs(content, {
        immediate: !(options && options.immediate === false),
        mergePending: false, skipIdentityMapHeal: true
    });
    return saved ? { changed } : null;
}

function __collectTagsFromIdentityMap(content) {
    const map = new Map();
    if (!content || !Array.isArray(content.identityMap)) return map;
    for (const entry of content.identityMap) {
        if (!entry || !Array.isArray(entry.tags)) continue;
        for (const t of entry.tags) {
            const norm = __normalizeTagInput(t);
            if (!norm) continue;
            const key = __makeTagKey(norm.color, norm.text);
            const prev = map.get(key);
            if (prev) {
                prev.count += 1;
            } else {
                map.set(key, { color: norm.color, text: norm.text, count: 1 });
            }
        }
    }
    return map;
}

function __collectTagsFromTempState(stateInput) {
    const map = new Map();
    if (!stateInput || !Array.isArray(stateInput.sections)) return map;
    const walk = (items) => {
        if (!Array.isArray(items)) return;
        for (const it of items) {
            if (!it) continue;
            if (Array.isArray(it.tags)) {
                for (const t of it.tags) {
                    const norm = __normalizeTagInput(t);
                    if (!norm) continue;
                    const key = __makeTagKey(norm.color, norm.text);
                    const prev = map.get(key);
                    if (prev) {
                        prev.count += 1;
                    } else {
                        map.set(key, { color: norm.color, text: norm.text, count: 1 });
                    }
                }
            }
            if (Array.isArray(it.children) && it.children.length) walk(it.children);
        }
    };
    for (const section of stateInput.sections) {
        if (section && Array.isArray(section.items)) walk(section.items);
    }
    return map;
}

async function __collectAllUsedTags() {
    const content = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
    let tempState = null;
    try { tempState = await __loadCanvasTempStateFromBcs(); } catch (_) {}
    const merged = new Map();
    const mergeFrom = (src) => {
        src.forEach((val, key) => {
            const prev = merged.get(key);
            if (prev) {
                prev.count += val.count;
            } else {
                merged.set(key, { color: val.color, text: val.text, count: val.count });
            }
        });
    };
    if (content) mergeFrom(__collectTagsFromIdentityMap(content));
    if (tempState) mergeFrom(__collectTagsFromTempState(tempState));
    return Array.from(merged.values()).sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;

        // 3) Fallback: A-Z / 1-9 text alphabetical comparison
        const textA = String(a.text || '').trim();
        const textB = String(b.text || '').trim();
        if (textA || textB) {
            if (textA && !textB) return -1;
            if (!textA && textB) return 1;
            const textDelta = textA.localeCompare(textB, undefined, { numeric: true, sensitivity: 'base' });
            if (textDelta !== 0) return textDelta;
        }

        // 4) Fallback: Color name comparison alphabetically
        return String(a.color || '').localeCompare(String(b.color || ''));
    });
}

// doc 第三轮修复 §2.3: 把校验函数从 import-export-transfer-feature.js 迁到协议核心层。
// doc 第三轮修复 §2.2: 通过 options.ignoredChromeIds 跳过非可写 / 非标准的 Chrome 固定根
//                       (典型如 managed root, chromeId='4')，企业策略环境下校验不再误杀。
//
// 入参:
//   treeRoot         — 写入前最新的 chrome 书签树根（chrome.bookmarks.getTree()[0]）
//   identityMap      — 即将写回 BCS 的 [{ id: chromeId, syncId, ...extras }]
//   expectedSyncIds  — 来源于导入包的合法 syncId 集合 (Set / Array / Iterable)
//   options.ignoredChromeIds — 不要求出现在 identityMap 中的 chromeId 集合 (Set / Array)
//
// 返回:
//   { ok: boolean, errors: string[], mapByChromeId: Map<string,string> }
function __validateImportedIdentityMapAgainstTree(treeRoot, identityMap, expectedSyncIds, options = {}) {
    const errors = [];
    if (!treeRoot || typeof treeRoot !== 'object') {
        return { ok: false, errors: ['tree root missing'], mapByChromeId: new Map() };
    }
    if (!Array.isArray(identityMap)) {
        return { ok: false, errors: ['identityMap is not an array'], mapByChromeId: new Map() };
    }
    const expected = expectedSyncIds instanceof Set
        ? expectedSyncIds
        : new Set(expectedSyncIds && typeof expectedSyncIds[Symbol.iterator] === 'function'
            ? Array.from(expectedSyncIds)
            : []);
    const ignoredChromeIds = options && options.ignoredChromeIds instanceof Set
        ? options.ignoredChromeIds
        : new Set(options && Array.isArray(options.ignoredChromeIds) ? options.ignoredChromeIds : []);

    const treeChromeIds = new Set();
    const stack = [treeRoot];
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        const id = String(node.id || '').trim();
        if (id) treeChromeIds.add(id);
        if (Array.isArray(node.children)) {
            for (const child of node.children) stack.push(child);
        }
    }

    const seenChromeIds = new Set();
    const seenSyncIds = new Set();
    const mapByChromeId = new Map();
    for (const entry of identityMap) {
        if (!entry || typeof entry !== 'object') continue;
        const id = String(entry.id || '').trim();
        const syncId = String(entry.syncId || '').trim();
        if (!id) { errors.push('identityMap entry missing chromeId'); continue; }
        if (!syncId) { errors.push(`identityMap entry for chromeId=${id} missing syncId`); continue; }
        if (seenChromeIds.has(id)) errors.push(`duplicate chromeId in identityMap: ${id}`);
        if (seenSyncIds.has(syncId)) errors.push(`duplicate syncId in identityMap: ${syncId}`);
        seenChromeIds.add(id);
        seenSyncIds.add(syncId);
        mapByChromeId.set(id, syncId);
        if (expected.size && !expected.has(syncId)) {
            errors.push(`syncId not in expected set (re-generated?): ${syncId}`);
        }
    }
    treeChromeIds.forEach((id) => {
        if (ignoredChromeIds.has(id)) return;
        if (!mapByChromeId.has(id)) errors.push(`tree chromeId not in identityMap: ${id}`);
    });
    return { ok: errors.length === 0, errors, mapByChromeId };
}

// doc 第三轮修复 §2.2: 默认从 fresh tree 中收集"应当跳过"的 chromeId。
// 当前规则: 顶层 children 中 folderType === 'managed' 的节点（含其后代）整体跳过。
// 日后若需要扩展（例如其它 read-only 根），在这里追加判定即可。
// 额外追加: 任何 id 不为 '1', '2', '3' 的根节点及后代也一并忽略（如 Edge Workspace 文件夹），避免校验失败。
function __collectIgnoredChromeIdsFromFreshTree(treeRoot) {
    const ignored = new Set();
    if (!treeRoot || typeof treeRoot !== 'object') return ignored;
    const topChildren = Array.isArray(treeRoot.children) ? treeRoot.children : [];
    for (const top of topChildren) {
        if (!top || typeof top !== 'object') continue;
        const topId = String(top.id || '').trim();
        const ft = __normalizeBookmarkFolderType(top.folderType || top.folder_type || '');
        if (ft === 'managed' || (topId !== '1' && topId !== '2' && topId !== '3')) {
            const stack = [top];
            while (stack.length) {
                const node = stack.pop();
                if (!node || typeof node !== 'object') continue;
                const id = String(node.id || '').trim();
                if (id) ignored.add(id);
                if (Array.isArray(node.children)) {
                    for (const child of node.children) stack.push(child);
                }
            }
        }
    }
    return ignored;
}

function __rebuildIdentityMapPreservingExisting(prevContent, nextTreeRoot) {
    const prevList = (prevContent && Array.isArray(prevContent.identityMap)) ? prevContent.identityMap : [];
    const prevByChromeId = new Map();
    for (const entry of prevList) {
        if (!entry || typeof entry !== 'object') continue;
        const id = String(entry.id || '').trim();
        const syncId = String(entry.syncId || '').trim();
        if (id && syncId) prevByChromeId.set(id, entry);
    }
    const chromeIds = __collectChromeIdsFromTree(nextTreeRoot);
    const out = [];
    chromeIds.forEach((chromeId) => {
        const prior = prevByChromeId.get(chromeId);
        if (prior) {
            out.push({ ...prior });
        } else {
            out.push({ id: chromeId, syncId: __generateSyncId() });
        }
    });
    return out;
}

function __applyIdentityMapDeltaFromBookmarkEvents(content, events) {
    if (!content || typeof content !== 'object' || !Array.isArray(events) || !events.length) {
        return { changed: false, content };
    }
    if (!Array.isArray(content.identityMap)) content.identityMap = [];
    let list = content.identityMap;
    const idx = __getIdentityMapIndex(content);
    let changed = false;

    for (const ev of events) {
        if (!ev || typeof ev !== 'object') continue;
        const type = ev.type || ev.event || '';
        if (type === 'created') {
            const newId = String(ev.id || (ev.bookmark && ev.bookmark.id) || '').trim();
            if (!newId || idx.byChromeId.has(newId)) continue;
            const entry = { id: newId, syncId: __generateSyncId() };
            list.push(entry);
            idx.byChromeId.set(entry.id, entry);
            idx.bySyncId.set(entry.syncId, entry);
            changed = true;
        } else if (type === 'removed') {
            const targetId = String(ev.id || '').trim();
            if (!targetId) continue;
            const descendants = new Set([targetId]);
            const removeInfo = ev.removeInfo || ev.info;
            const removedNode = removeInfo && removeInfo.node;
            if (removedNode && Array.isArray(removedNode.children)) {
                const stack = [...removedNode.children];
                while (stack.length) {
                    const child = stack.pop();
                    if (!child || typeof child !== 'object') continue;
                    if (child.id) descendants.add(String(child.id));
                    if (Array.isArray(child.children)) stack.push(...child.children);
                }
            }
            
            // Rebuild list in O(N) to optimize splice performance
            let removedAny = false;
            const newList = [];
            for (const item of list) {
                if (descendants.has(String(item.id))) {
                    idx.byChromeId.delete(item.id);
                    idx.bySyncId.delete(item.syncId);
                    removedAny = true;
                } else {
                    newList.push(item);
                }
            }
            if (removedAny) {
                list = newList;
                content.identityMap = list;
                changed = true;
            }
        }
        // 'moved' and 'changed' do not affect identityMap: syncId is bound to chromeId, not to position/title.
    }
    if (changed) {
        __invalidateIdentityMapIndex(content);
    }
    return { changed, content };
}


// Native bookmark reads omit notes and tags. Reuse a verified map only while
// both halves of its stored generation are unchanged. Without storage events,
// read again on every check.
function __watchPermanentTransferMetadata() {
    const events = globalThis.chrome?.storage?.onChanged;
    let entries;
    let revision = 0;
    const invalidate = (changes, area) => {
        if (area !== 'local' || (!changes[BCS_PERM_MAIN_KEY] && !changes[BCS_PERM_MAIN_IDENTITY_MAP_KEY])) return;
        revision++;
        entries = null;
    };
    events?.addListener(invalidate);
    return {
        remove(node, run) {
            const locks = globalThis.navigator?.locks;
            return locks ? locks.request('bcs-permanent-node:' + node.id, run) : run();
        },
        async check(node) {
            if (!entries || !events) {
                const start = revision;
                const content = await window.CanvasProtocolBridge.readPermanentMainContentFromBcs({
                    skipIdentityMapHeal: true, requireStoredIdentityMap: true
                });
                if (!content?.identityMap || start !== revision) throw new Error('永久书签元数据无法确认');
                entries = new Map(content.identityMap.map(entry => [entry.id, entry]));
            }
            const entry = entries.get(node.id);
            if (!entry || (entry.note || '') !== (node.note || '') ||
                (node.note && __normalizeNoteColorInput(entry.noteColor) !== node.noteColor) ||
                __bcsTreeVersion(entry.tags || []) !== __bcsTreeVersion(node.tags || [])) {
                throw new Error('永久来源的备注或标签已变化');
            }
        },
        close() { events?.removeListener(invalidate); }
    };
}

async function __readPermanentMainContentFromBcs(options = {}) {
    const treeOnly = !!(options && options.treeOnly === true);
    const keys = treeOnly
        ? [BCS_PERM_MAIN_KEY]
        : [BCS_PERM_MAIN_KEY, BCS_PERM_MAIN_IDENTITY_MAP_KEY];
    // A failed snapshot read must not trigger migration from Chrome, which
    // would replace the permanent record and its tag and note identities.
    const storage = await __bcsStorageGet(keys, treeOnly || options?.strict === true);
    const raw = storage ? storage[BCS_PERM_MAIN_KEY] : null;
    // Older files kept root metadata on the permanent record. Restore it here
    // so the temporary card loader never needs to fetch the whole tree.
    if (treeOnly && raw?.rootMeta) __persistPermanentRootMetaStorageValue(raw.rootMeta);
    const content = __readPermanentContentPayload(raw, {
        treeOnly
    });
    if (!content || !content.tree || typeof content.tree !== 'object') {
        return null;
    }

    const normalizedTree = __normalizePermanentTreeSnapshotForLocalStorage(content.tree);
    if (!normalizedTree) return null;
    content.tree = normalizedTree[0];
    if (!content.format) content.format = __CANVAS_SECTION_JSON_FORMAT;
    if (!content.schemaVersion) content.schemaVersion = 2;
    if (Number(content.schemaVersion) < 3) content.schemaVersion = 3;
    if (!content.sectionType) content.sectionType = 'permanent';
    if (!content.slot) content.slot = 'A';
    if (!content.title) content.title = __getPermanentSectionDisplayTitle(__getLang().isEn);
    if (!content.fileRole) content.fileRole = 'primary';
    if (!content.fileNote) {
        content.fileNote = __getLang().isEn
            ? 'Primary permanent file: canonical bookmark tree source.'
            : '永久栏目主文件：书签树的规范真相源。';
    }
    if (!Object.prototype.hasOwnProperty.call(content, 'descriptionMd')) {
        content.descriptionMd = __resolvePermanentSectionDescriptionMarkdown(null, null, {
            preserveRawSource: true
        });
    }
    if (!treeOnly) {
        const splitIdentityMapPayload = storage ? storage[BCS_PERM_MAIN_IDENTITY_MAP_KEY] : null;
        const splitIdentityMap = __readPermanentIdentityMapPayload(splitIdentityMapPayload);
        const mainGeneration = __normalizePermanentStorageVersion(raw && raw.generation);
        const identityMapGeneration = __normalizePermanentStorageVersion(splitIdentityMapPayload && splitIdentityMapPayload.generation);
        // Legacy records have no generation and remain readable. Once either
        // side writes one, both sides must agree before callers may trust the
        // map as a basis for incremental Chrome mutations.
        const identityMapCoherent = !(mainGeneration || identityMapGeneration)
            || mainGeneration === identityMapGeneration;
        // Read-only ledger exports must never publish newly minted or stale IDs.
        if (options?.requireStoredIdentityMap && (!splitIdentityMap || !identityMapCoherent)) return null;
        content.identityMap = Array.isArray(splitIdentityMap)
            ? splitIdentityMap
            : __bootstrapIdentityMapFromTree(content.tree);
        try {
            Object.defineProperty(content, '__identityMapGenerationCoherent__', {
                configurable: true,
                enumerable: false,
                value: identityMapCoherent
            });
        } catch (_) {
            content.__identityMapGenerationCoherent__ = identityMapCoherent;
        }
        if (!(options && options.skipIdentityMapHeal === true)) {
            __verifyAndHealIdentityMap(content);
        }
    }

    return content;
}

async function __writePermanentMainContentToBcs(contentInput, options = {}) {
    const content = __readPermanentContentPayload(contentInput);
    if (!content || !content.tree || typeof content.tree !== 'object') return null;
    const normalizedTree = __normalizePermanentTreeSnapshotForLocalStorage(content.tree);
    if (!normalizedTree) return null;
    const treeRoot = normalizedTree[0];
    let identityMap = Array.isArray(content.identityMap)
        ? __normalizeIdentityMapArray(content.identityMap)
        : null;
    if (!identityMap || !identityMap.length) {
        identityMap = __bootstrapIdentityMapFromTree(treeRoot);
    }
    const generation = __normalizePermanentStorageVersion(options && options.generation)
        || __makePermanentStorageVersion();
    const storageContent = __buildPermanentMainStorageContentPayload(content, treeRoot, {
        version: options && options.version,
        generation
    });
    const nextContent = {
        ...storageContent,
        identityMap
    };
    // The import flow already finalized the identityMap with syncIds sourced exclusively
    // from the import package; we MUST NOT let __verifyAndHealIdentityMap mint fresh syncIds
    // for unmatched chromeIds in that case (doc commit2298735 fix plan §2.3 step 4).
    if (!(options && options.skipIdentityMapHeal === true)) {
        __verifyAndHealIdentityMap(nextContent);
        identityMap = Array.isArray(nextContent.identityMap) ? __normalizeIdentityMapArray(nextContent.identityMap) : identityMap;
        nextContent.identityMap = identityMap;
    }
    const identityMapPayload = __buildPermanentIdentityMapPayload(identityMap, {
        slot: storageContent.slot,
        version: __normalizePermanentStorageVersion(options && options.identityMapVersion),
        generation
    });
    // Keep write paths deterministic for callers that immediately read-and-render
    // (e.g. overwrite import). Fire-and-forget can race the next render with stale BCS.
    const saved = await __bcsStorageSet({
        [BCS_PERM_MAIN_KEY]: storageContent,
        [BCS_PERM_MAIN_IDENTITY_MAP_KEY]: identityMapPayload
    }, { immediate: options && options.immediate !== false, mergePending: options.mergePending !== false });
    if (!saved) return null;
    return {
        content: nextContent,
        version: storageContent.version,
        identityMapVersion: identityMapPayload.version,
        generation
    };
}

async function __migratePermanentMainContentFromChromeTree(options = {}) {
    const chromeTree = options && options.chromeTree
        ? options.chromeTree
        : await __getPermanentChromeTreeForStorage();
    if (!chromeTree) return null;

    const content = __buildPermanentPrimaryContentPayloadFromTree(chromeTree);
    if (!content || !content.tree) return null;
    return __writePermanentMainContentToBcs(content, {
        immediate: true
    });
}

async function __ensurePermanentMainContentInBcs(options = {}) {
    const existing = await __readPermanentMainContentFromBcs(options);
    if (existing && !(options && options.forceMigrateFromChrome === true)) return existing;

    const migrated = await __migratePermanentMainContentFromChromeTree();
    return migrated && migrated.content ? migrated.content : null;
}


async function __readPermanentTreeSnapshotFromBcs(options = {}) {
    const record = await __readPermanentTreeSnapshotRecordFromBcs(options);
    return record && Array.isArray(record.tree) ? record.tree : null;
}

async function __readPermanentTreeSnapshotRecordFromBcs(options = {}) {
    const content = await __ensurePermanentMainContentInBcs({
        ...(options && typeof options === 'object' ? options : {}),
        treeOnly: true,
        skipIdentityMapHeal: true
    });
    if (!content || !content.tree) return null;
    return {
        tree: [content.tree],
        version: content.version ?? null
    };
}


async function __writePermanentTreeSnapshotAfterChromeApply(localTreeInput, options = {}) {
    const localNormalized = __normalizePermanentTreeSnapshotForLocalStorage(localTreeInput);
    if (!localNormalized) return null;
    const baseContent = __readPermanentContentPayload(options && options.baseContent);
    const previous = baseContent || await __ensurePermanentMainContentInBcs();
    const content = {
        ...(previous && typeof previous === 'object' ? previous : {}),
        tree: localNormalized[0]
    };
    return __writePermanentMainContentToBcs(content, {
        immediate: true,
        skipIdentityMapHeal: !!(options && options.skipIdentityMapHeal === true)
    });
}

function __findPermanentNodeEntryById(rootInput, nodeIdInput) {
    const nodeId = String(nodeIdInput || '').trim();
    if (!rootInput || typeof rootInput !== 'object' || !nodeId) return null;
    const stack = [{ node: rootInput, parent: null, index: -1 }];
    while (stack.length) {
        const entry = stack.pop();
        const node = entry && entry.node;
        if (!node || typeof node !== 'object') continue;
        if (String(node.id || '').trim() === nodeId) return entry;
        const children = Array.isArray(node.children) ? node.children : [];
        for (let i = children.length - 1; i >= 0; i -= 1) {
            stack.push({ node: children[i], parent: node, index: i });
        }
    }
    return null;
}

function __refreshPermanentLocalChildMeta(parentNode) {
    if (!parentNode || typeof parentNode !== 'object' || !Array.isArray(parentNode.children)) return;
    const parentId = String(parentNode.id || '').trim();
    parentNode.children.forEach((child, index) => {
        if (!child || typeof child !== 'object') return;
        if (parentId) child.parentId = parentId;
        child.index = index;
    });
}

function __normalizePermanentLocalMutationNode(nodeInput) {
    const source = nodeInput && typeof nodeInput === 'object' ? nodeInput : {};
    const rawUrl = String(source.url || '').trim();
    const isBookmark = !!rawUrl;
    const title = String(source.title || source.name || rawUrl || (isBookmark ? 'Untitled Bookmark' : 'Folder')).trim()
        || (isBookmark ? rawUrl : 'Folder');
    const node = {
        ...(source.id ? { id: String(source.id) } : {}),
        title
    };
    if (isBookmark) {
        node.url = rawUrl;
        return node;
    }
    node.children = (Array.isArray(source.children) ? source.children : [])
        .map((child) => __normalizePermanentLocalMutationNode(child))
        .filter(Boolean);
    return node;
}

async function __mutatePermanentMainContentInBcs(mutator, options = {}) {
    return __withPermanentMetadataWrite([], () => __mutatePermanentMainContentLocked(mutator));
}

async function __mutatePermanentMainContentLocked(mutator) {
    const previous = await __ensurePermanentMainContentInBcs({ strict: true });
    if (!previous || !previous.tree) {
        throw new Error('[Permanent JSON] main content is unavailable.');
    }
    const previousContent = __cloneCanvasProtocolJson(previous);
    const nextContent = __cloneCanvasProtocolJson(previous);
    if (!nextContent || !nextContent.tree) {
        throw new Error('[Permanent JSON] failed to clone main content.');
    }
    const mutation = typeof mutator === 'function' ? mutator(nextContent.tree, nextContent) : null;
    if (mutation === false) {
        return { content: nextContent, previousContent, changed: false };
    }
    const writeResult = await __writePermanentMainContentToBcs(nextContent, {
        immediate: true, mergePending: false
    });
    if (!writeResult || !writeResult.content) {
        throw new Error('[Permanent JSON] failed to persist main content.');
    }
    return {
        ...(mutation && typeof mutation === 'object' ? mutation : {}),
        content: writeResult.content,
        previousContent,
        changed: true
    };
}

async function __restorePermanentMainContentSnapshot(contentInput, options = {}) {
    const content = __readPermanentContentPayload(contentInput);
    if (!content || !content.tree) return null;
    return __withPermanentMetadataWrite([], async () => {
        // A failed native operation can finish after another tab saved a note.
        // Restore removed entries from the snapshot, retaining newer metadata
        // (including cleared fields) for bookmarks that kept their identity.
        const current = await __readPermanentMainContentFromBcs({ strict: true, skipIdentityMapHeal: true });
        const { byChromeId } = __getIdentityMapIndex(current);
        if (Array.isArray(content.identityMap)) {
            content.identityMap = content.identityMap.map(entry => {
                const latest = byChromeId.get(entry.id);
                return latest && latest.syncId === entry.syncId ? latest : entry;
            });
        }
        return __writePermanentMainContentToBcs(content, { immediate: true, mergePending: false });
    });
}

async function __preparePermanentCreateNodeInBcs(createInfoInput, options = {}) {
    const createInfo = createInfoInput && typeof createInfoInput === 'object' ? createInfoInput : {};
    const parentId = String(createInfo.parentId || '').trim();
    if (!parentId) throw new Error('[Permanent JSON] create parentId is required.');
    const pendingId = String(options && options.pendingId || `pending:${Date.now()}`).trim();
    const node = __normalizePermanentLocalMutationNode({
        id: pendingId,
        title: createInfo.title,
        url: createInfo.url,
        children: Array.isArray(createInfo.children) ? createInfo.children : []
    });

    return __mutatePermanentMainContentInBcs((root) => {
        const parentEntry = __findPermanentNodeEntryById(root, parentId);
        const parent = parentEntry && parentEntry.node;
        if (!parent) throw new Error('[Permanent JSON] create parent is missing.');
        if (!Array.isArray(parent.children)) parent.children = [];
        const rawIndex = Number(createInfo.index);
        const insertIndex = Number.isFinite(rawIndex)
            ? Math.max(0, Math.min(parent.children.length, Math.floor(rawIndex)))
            : parent.children.length;
        node.parentId = parentId;
        node.index = insertIndex;
        parent.children.splice(insertIndex, 0, node);
        __refreshPermanentLocalChildMeta(parent);
        return { pendingId };
    });
}

async function __commitPermanentCreatedNodeInBcs(pendingIdInput, createdNodeInput) {
    const pendingId = String(pendingIdInput || '').trim();
    const created = createdNodeInput && typeof createdNodeInput === 'object' ? createdNodeInput : {};
    const chromeId = String(created.id || '').trim();
    if (!pendingId || !chromeId) return null;
    return __mutatePermanentMainContentInBcs((root) => {
        const entry = __findPermanentNodeEntryById(root, pendingId);
        const existingEntry = entry ? null : __findPermanentNodeEntryById(root, chromeId);
        const node = entry && entry.node ? entry.node : (existingEntry && existingEntry.node);
        if (!node) throw new Error('[Permanent JSON] pending created node is missing.');
        if (String(node.id || '') !== chromeId) node.id = chromeId;
        if (created.parentId) node.parentId = String(created.parentId);
        if (typeof created.index === 'number' && Number.isFinite(created.index)) node.index = created.index;
        if (typeof created.title === 'string') node.title = created.title;
        if (typeof created.url === 'string') node.url = created.url;
        const parent = entry && entry.parent ? entry.parent : (existingEntry && existingEntry.parent);
        if (parent) __refreshPermanentLocalChildMeta(parent);
        return { chromeId };
    });
}

async function __updatePermanentNodeInBcs(nodeIdInput, updatesInput, options = {}) {
    const nodeId = String(nodeIdInput || '').trim();
    const updates = updatesInput && typeof updatesInput === 'object' ? updatesInput : {};
    if (!nodeId) throw new Error('[Permanent JSON] update nodeId is required.');
    return __mutatePermanentMainContentInBcs((root) => {
        const entry = __findPermanentNodeEntryById(root, nodeId);
        const node = entry && entry.node;
        if (!node) throw new Error('[Permanent JSON] update node is missing.');
        if (typeof updates.title === 'string') node.title = updates.title;
        if (Object.prototype.hasOwnProperty.call(updates, 'url')) {
            const url = String(updates.url || '').trim();
            if (url) node.url = url;
            else delete node.url;
        }
        return { nodeId };
    }, options);
}

async function __removePermanentNodeFromBcs(nodeIdInput, options = {}) {
    const nodeId = String(nodeIdInput || '').trim();
    if (!nodeId) throw new Error('[Permanent JSON] remove nodeId is required.');
    return __mutatePermanentMainContentInBcs((root) => {
        const entry = __findPermanentNodeEntryById(root, nodeId);
        if (!entry || !entry.parent || !Array.isArray(entry.parent.children) || entry.index < 0) {
            throw new Error('[Permanent JSON] remove node is missing or is root.');
        }
        entry.parent.children.splice(entry.index, 1);
        __refreshPermanentLocalChildMeta(entry.parent);
        return { nodeId };
    }, options);
}

async function __movePermanentNodeInBcs(nodeIdInput, targetInput, options = {}) {
    const nodeId = String(nodeIdInput || '').trim();
    const target = targetInput && typeof targetInput === 'object' ? targetInput : {};
    const parentId = String(target.parentId || '').trim();
    if (!nodeId || !parentId) throw new Error('[Permanent JSON] move nodeId and parentId are required.');
    return __mutatePermanentMainContentInBcs((root) => {
        const sourceEntry = __findPermanentNodeEntryById(root, nodeId);
        if (!sourceEntry || !sourceEntry.parent || !Array.isArray(sourceEntry.parent.children) || sourceEntry.index < 0) {
            throw new Error('[Permanent JSON] move source is missing or is root.');
        }
        const [node] = sourceEntry.parent.children.splice(sourceEntry.index, 1);
        __refreshPermanentLocalChildMeta(sourceEntry.parent);
        const parentEntry = __findPermanentNodeEntryById(root, parentId);
        const parent = parentEntry && parentEntry.node;
        if (!parent) {
            sourceEntry.parent.children.splice(sourceEntry.index, 0, node);
            __refreshPermanentLocalChildMeta(sourceEntry.parent);
            throw new Error('[Permanent JSON] move parent is missing.');
        }
        if (!Array.isArray(parent.children)) parent.children = [];
        const rawIndex = Number(target.index);
        const insertIndex = Number.isFinite(rawIndex)
            ? Math.max(0, Math.min(parent.children.length, Math.floor(rawIndex)))
            : parent.children.length;
        node.parentId = parentId;
        node.index = insertIndex;
        parent.children.splice(insertIndex, 0, node);
        __refreshPermanentLocalChildMeta(parent);
        return { nodeId, parentId, index: insertIndex };
    }, options);
}

function __coercePermanentBookmarkEventIndex(value, fallback = null) {
    const raw = Number(value);
    if (!Number.isFinite(raw)) return fallback;
    return Math.max(0, Math.floor(raw));
}

function __buildPermanentBookmarkEventTitle(nodeInput) {
    const node = nodeInput && typeof nodeInput === 'object' ? nodeInput : {};
    const rawUrl = String(node.url || '').trim();
    return String(node.title || node.name || rawUrl || (rawUrl ? 'Untitled Bookmark' : 'Folder')).trim()
        || (rawUrl ? rawUrl : 'Folder');
}

function __findPermanentPendingCreatedNodeEntry(root, parentIdInput, indexInput, titleInput, urlInput) {
    const parentId = String(parentIdInput || '').trim();
    const parentEntry = __findPermanentNodeEntryById(root, parentId);
    const parent = parentEntry && parentEntry.node;
    if (!parent || !Array.isArray(parent.children)) return null;
    const title = String(titleInput || '').trim();
    const url = String(urlInput || '').trim();
    const matches = [];
    parent.children.forEach((child, index) => {
        if (!child || typeof child !== 'object') return;
        const childId = String(child.id || '').trim();
        if (!childId.startsWith('pending:')) return;
        if (String(child.title || '').trim() !== title) return;
        if (String(child.url || '').trim() !== url) return;
        matches.push({ node: child, parent, index });
    });
    if (!matches.length) return null;
    const targetIndex = __coercePermanentBookmarkEventIndex(indexInput, null);
    if (targetIndex !== null) {
        const indexedMatch = matches.find((entry) => entry.index === targetIndex);
        if (indexedMatch) return indexedMatch;
    }
    return matches.length === 1 ? matches[0] : null;
}

function __movePermanentBcsNodeEntry(root, sourceEntry, parentIdInput, indexInput) {
    const parentId = String(parentIdInput || '').trim();
    const node = sourceEntry && sourceEntry.node;
    const sourceParent = sourceEntry && sourceEntry.parent;
    if (!root || !node || !sourceParent || !Array.isArray(sourceParent.children) || sourceEntry.index < 0) {
        throw new Error('[Permanent JSON] event move source is missing or is root.');
    }
    if (!parentId) throw new Error('[Permanent JSON] event move parentId is required.');
    const parentEntry = __findPermanentNodeEntryById(root, parentId);
    const targetParent = parentEntry && parentEntry.node;
    if (!targetParent) throw new Error('[Permanent JSON] event move parent is missing.');

    sourceParent.children.splice(sourceEntry.index, 1);
    __refreshPermanentLocalChildMeta(sourceParent);
    if (!Array.isArray(targetParent.children)) targetParent.children = [];

    const insertIndexFallback = targetParent.children.length;
    const insertIndex = Math.max(0, Math.min(
        __coercePermanentBookmarkEventIndex(indexInput, insertIndexFallback),
        targetParent.children.length
    ));
    node.parentId = parentId;
    node.index = insertIndex;
    targetParent.children.splice(insertIndex, 0, node);
    __refreshPermanentLocalChildMeta(targetParent);
    return true;
}

function __applyPermanentCreatedBookmarkEventToBcsRoot(root, event, resolvedChromeIds) {
    const bookmark = event && event.bookmark && typeof event.bookmark === 'object' ? event.bookmark : {};
    const chromeId = String((event && event.id) || bookmark.id || '').trim();
    const parentId = String(bookmark.parentId || '').trim();
    if (!chromeId || !parentId) throw new Error('[Permanent JSON] created event id and parentId are required.');

    const title = __buildPermanentBookmarkEventTitle(bookmark);
    const rawUrl = String(bookmark.url || '').trim();
    let existingEntry = __findPermanentNodeEntryById(root, chromeId);
    let pendingEntry = null;
    if (!existingEntry) {
        pendingEntry = __findPermanentPendingCreatedNodeEntry(root, parentId, bookmark.index, title, rawUrl);
    }
    const targetIndex = __coercePermanentBookmarkEventIndex(bookmark.index, null);
    let changed = false;

    if (!existingEntry && pendingEntry && pendingEntry.node) {
        const pendingId = String(pendingEntry.node.id || '').trim();
        if (pendingId && pendingId !== chromeId && pendingId.startsWith('pending:')) {
            pendingEntry.node.id = chromeId;
            changed = true;
            existingEntry = pendingEntry;
        }
    }

    if (existingEntry && existingEntry.node) {
        const node = existingEntry.node;
        if (node.title !== title) {
            node.title = title;
            changed = true;
        }
        if (rawUrl) {
            if (node.url !== rawUrl) {
                node.url = rawUrl;
                changed = true;
            }
            if (Array.isArray(node.children)) {
                delete node.children;
                changed = true;
            }
        } else {
            if (node.url) {
                delete node.url;
                changed = true;
            }
            if (!Array.isArray(node.children)) {
                node.children = [];
                changed = true;
            }
        }
        const currentParentId = existingEntry.parent && existingEntry.parent.id ? String(existingEntry.parent.id) : '';
        if (!existingEntry.parent || currentParentId !== parentId || (targetIndex !== null && existingEntry.index !== targetIndex)) {
            changed = __movePermanentBcsNodeEntry(root, existingEntry, parentId, targetIndex) || changed;
        } else if (existingEntry.parent) {
            __refreshPermanentLocalChildMeta(existingEntry.parent);
        }
        if (resolvedChromeIds && typeof resolvedChromeIds.add === 'function') resolvedChromeIds.add(chromeId);
        return changed;
    }

    const parentEntry = __findPermanentNodeEntryById(root, parentId);
    const parent = parentEntry && parentEntry.node;
    if (!parent) throw new Error('[Permanent JSON] created event parent is missing.');
    if (!Array.isArray(parent.children)) parent.children = [];
    const node = __normalizePermanentLocalMutationNode({
        id: chromeId,
        title,
        url: rawUrl,
        children: Array.isArray(bookmark.children) ? bookmark.children : []
    });
    node.parentId = parentId;
    const children = parent.children.filter((child) => String(child && child.id || '') !== chromeId);
    const insertIndex = Math.max(0, Math.min(
        targetIndex === null ? children.length : targetIndex,
        children.length
    ));
    node.index = insertIndex;
    children.splice(insertIndex, 0, node);
    parent.children = children;
    __refreshPermanentLocalChildMeta(parent);
    if (resolvedChromeIds && typeof resolvedChromeIds.add === 'function') resolvedChromeIds.add(chromeId);
    return true;
}

function __applyPermanentRemovedBookmarkEventToBcsRoot(root, event) {
    const nodeId = String(event && event.id || '').trim();
    if (!nodeId) throw new Error('[Permanent JSON] removed event id is required.');
    const entry = __findPermanentNodeEntryById(root, nodeId);
    if (!entry) return false;
    if (!entry.parent || !Array.isArray(entry.parent.children) || entry.index < 0) {
        throw new Error('[Permanent JSON] removed event node is missing or is root.');
    }
    entry.parent.children.splice(entry.index, 1);
    __refreshPermanentLocalChildMeta(entry.parent);
    return true;
}

function __applyPermanentMovedBookmarkEventToBcsRoot(root, event) {
    const nodeId = String(event && event.id || '').trim();
    // Accept the canonical nested moveInfo shape and legacy top-level fields.
    const moveInfo = event && typeof event === 'object'
        ? {
            parentId: event.parentId,
            index: event.index,
            oldParentId: event.oldParentId,
            oldIndex: event.oldIndex,
            ...(event.moveInfo && typeof event.moveInfo === 'object' ? event.moveInfo : {})
        }
        : {};
    const parentId = String(moveInfo.parentId || '').trim();
    if (!nodeId || !parentId) throw new Error('[Permanent JSON] moved event id and parentId are required.');
    const entry = __findPermanentNodeEntryById(root, nodeId);
    if (!entry || !entry.node) throw new Error('[Permanent JSON] moved event source is missing.');
    if (!entry.parent || entry.index < 0) throw new Error('[Permanent JSON] moved event source is root.');
    const targetIndex = __coercePermanentBookmarkEventIndex(moveInfo.index, null);
    if (targetIndex === null) throw new Error('[Permanent JSON] moved event index is required.');
    const currentParentId = String(entry.parent.id || '');
    if (currentParentId === parentId && entry.index === targetIndex) {
        __refreshPermanentLocalChildMeta(entry.parent);
        return false;
    }
    return __movePermanentBcsNodeEntry(root, entry, parentId, targetIndex);
}

function __applyPermanentChangedBookmarkEventToBcsRoot(root, event) {
    const nodeId = String(event && event.id || '').trim();
    const changeInfo = event && event.changeInfo && typeof event.changeInfo === 'object' ? event.changeInfo : {};
    if (!nodeId) throw new Error('[Permanent JSON] changed event id is required.');
    const entry = __findPermanentNodeEntryById(root, nodeId);
    const node = entry && entry.node;
    if (!node) throw new Error('[Permanent JSON] changed event node is missing.');
    let changed = false;
    if (typeof changeInfo.title === 'string' && node.title !== changeInfo.title) {
        node.title = changeInfo.title;
        changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(changeInfo, 'url')) {
        const url = String(changeInfo.url || '').trim();
        if (url) {
            if (node.url !== url) {
                node.url = url;
                changed = true;
            }
        } else if (node.url) {
            delete node.url;
            changed = true;
        }
    }
    return changed;
}

async function __applyPermanentBookmarkEventsToBcs(eventsInput, options = {}) {
    const events = (Array.isArray(eventsInput) ? eventsInput : [eventsInput])
        .filter((event) => event && typeof event === 'object' && event.type);
    if (!events.length) return { changed: false, applied: 0, noops: 0 };

    const resolvedChromeIds = new Set();
    let appliedCount = 0;
    let noopCount = 0;
    const suppressIdentityMapDelta = !!(options && options.suppressIdentityMapDelta === true);
    const result = await __mutatePermanentMainContentInBcs((root, content) => {
        let changed = false;
        appliedCount = 0;
        noopCount = 0;
        for (const event of events) {
            let eventChanged = false;
            if (event.type === 'created') {
                eventChanged = __applyPermanentCreatedBookmarkEventToBcsRoot(root, event, resolvedChromeIds);
            } else if (event.type === 'removed') {
                eventChanged = __applyPermanentRemovedBookmarkEventToBcsRoot(root, event);
            } else if (event.type === 'moved') {
                eventChanged = __applyPermanentMovedBookmarkEventToBcsRoot(root, event);
            } else if (event.type === 'changed') {
                eventChanged = __applyPermanentChangedBookmarkEventToBcsRoot(root, event);
            } else {
                throw new Error(`[Permanent JSON] unsupported bookmark event type: ${String(event.type)}`);
            }
            appliedCount += 1;
            if (eventChanged) changed = true;
            else noopCount += 1;
        }
        let identityMapChanged = false;
        if (!suppressIdentityMapDelta && content && typeof content === 'object') {
            const deltaResult = __applyIdentityMapDeltaFromBookmarkEvents(content, events);
            if (deltaResult && deltaResult.changed) {
                identityMapChanged = true;
            }
        }
        if (!changed && !identityMapChanged) return false;
        return {
            applied: appliedCount,
            noops: noopCount,
            reason: String(options && options.reason || '')
        };
    });

    return {
        ...(result && typeof result === 'object' ? result : {}),
        applied: appliedCount,
        noops: noopCount
    };
}

async function __syncPermanentMainTreeFromChromeBookmarks(options = {}) {
    const reason = String(options && options.reason || 'full-sync');
    const leaseResult = await __beginCanvasPermanentBookmarkDirtySyncInBackground(reason);
    if (!leaseResult || leaseResult.success !== true) {
        throw new Error('[Permanent JSON] failed to begin background dirty sync lease.');
    }
    if (leaseResult.acquired !== true || !leaseResult.lease || !leaseResult.lease.id) {
        return {
            skipped: true,
            reason: String(leaseResult.reason || 'sync_in_progress')
        };
    }

    const leaseId = leaseResult.lease.id;
    let writeResult = null;
    try {
        writeResult = await __withPermanentMetadataWrite([], async () => {
            const chromeTree = await __getPermanentChromeTreeForStorage();
            if (!chromeTree) throw new Error('[Permanent JSON] failed to read Chrome bookmark tree.');
            const previous = await __readPermanentMainContentFromBcs({ strict: true });
            const normalizedTree = __normalizePermanentTreeSnapshotForLocalStorage(chromeTree);
            if (!normalizedTree) throw new Error('[Permanent JSON] failed to normalize Chrome bookmark tree.');
            const content = {
                ...(previous || __buildPermanentPrimaryContentPayloadFromTree(normalizedTree)),
                tree: normalizedTree[0],
                identityMap: __rebuildIdentityMapPreservingExisting(previous, normalizedTree[0])
            };
            return __writePermanentMainContentToBcs(content, { immediate: true, mergePending: false });
        });
        if (!writeResult || !writeResult.content) {
            throw new Error('[Permanent JSON] failed to persist Chrome bookmark tree.');
        }
    } catch (error) {
        const finishResult = await __finishCanvasPermanentBookmarkDirtySyncInBackground(leaseId, false, reason);
        if (!finishResult || finishResult.success !== true) {
            await __markCanvasPermanentBookmarksDirtyInBackground(`${reason}-finish-failed`);
        }
        throw error;
    }

    const finishResult = await __finishCanvasPermanentBookmarkDirtySyncInBackground(leaseId, true, reason);
    if (!finishResult || finishResult.success !== true) {
        await __markCanvasPermanentBookmarksDirtyInBackground(`${reason}-finish-failed`);
        throw new Error('[Permanent JSON] failed to finish background dirty sync lease.');
    }
    return {
        ...writeResult,
        dirtySync: finishResult
    };
}

function __clearPermanentTreeRenderCachesAfterStorageUpdate() {
    try {
        if (typeof cachedTreeData !== 'undefined') cachedTreeData = null;
        if (typeof lastTreeFingerprint !== 'undefined') lastTreeFingerprint = null;
        if (typeof lastTreeSnapshotVersion !== 'undefined') lastTreeSnapshotVersion = null;
        if (typeof cachedCurrentTreeIndex !== 'undefined') cachedCurrentTreeIndex = null;
        if (typeof cachedRenderTreeIndex !== 'undefined') cachedRenderTreeIndex = null;
        if (typeof window !== 'undefined') window.__canvasRenderTreeIndex = null;
    } catch (_) { }
}

function __buildPermanentTreeProtocolNode(nodeInput, options = {}) {
    if (!nodeInput || typeof nodeInput !== 'object') return null;

    const rawUrl = String(nodeInput.url || '').trim();
    const preserveIds = !!(options && options.preserveIds === true);
    const rawId = String(nodeInput.id || nodeInput.syncId || '').trim();
    const rawParentId = String(nodeInput.parentId || '').trim();
    const withPreservedIds = (output) => {
        if (!preserveIds || !output || typeof output !== 'object') return output;
        if (rawId) output.id = rawId;
        if (rawParentId) output.parentId = rawParentId;
        return output;
    };

    if (rawUrl) {
        return withPreservedIds({
            title: String(nodeInput.title || nodeInput.name || rawUrl).trim() || rawUrl,
            url: rawUrl
        });
    }

    const node = {
        title: String(nodeInput.title || nodeInput.name || 'Folder').trim() || 'Folder'
    };
    withPreservedIds(node);

    if (options && options.isRootChild) {
        const folderType = __normalizeBookmarkFolderType(nodeInput.folderType || nodeInput.folder_type || '');
        const syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(nodeInput.syncing)
            : null;
        if (folderType) node.folderType = folderType;
        if (syncing !== null) node.syncing = syncing;
    }

    node.children = (Array.isArray(nodeInput.children) ? nodeInput.children : [])
        .map((child) => __buildPermanentTreeProtocolNode(child, { preserveIds }))
        .filter(Boolean);

    return node;
}

function __normalizePermanentTreeSnapshotForProtocol(rawTree, options = {}) {
    const preserveIds = !!(options && options.preserveIds === true);
    const source = Array.isArray(rawTree)
        ? rawTree
        : ((rawTree && typeof rawTree === 'object' && Array.isArray(rawTree.children)) ? [rawTree] : null);
    if (!source || !source.length) return null;

    const sourceRoot = source[0] && typeof source[0] === 'object' ? source[0] : { title: '', children: [] };
    const rootChildren = Array.isArray(sourceRoot.children) ? sourceRoot.children : [];
    const normalizedRoot = {
        title: String(sourceRoot.title || sourceRoot.name || '').trim()
    };
    if (preserveIds) {
        const rootId = String(sourceRoot.id || sourceRoot.syncId || '').trim();
        const rootParentId = String(sourceRoot.parentId || '').trim();
        if (rootId) normalizedRoot.id = rootId;
        if (rootParentId) normalizedRoot.parentId = rootParentId;
    }
    normalizedRoot.children = rootChildren
        .map((child) => __buildPermanentTreeProtocolNode(child, { isRootChild: true, preserveIds }))
        .filter(Boolean);

    return [normalizedRoot];
}

function __readPermanentRootMetaStorageValue() {
    try {
        const raw = localStorage.getItem(PERMANENT_ROOT_META_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return __normalizePermanentRootMeta(parsed);
    } catch (_) {
        return null;
    }
}

function __persistPermanentRootMetaStorageValue(rootMeta) {
    const normalized = __normalizePermanentRootMeta(rootMeta);
    if (!normalized) return null;
    try { saveSharedState(PERMANENT_ROOT_META_STORAGE_KEY, normalized); } catch (_) { }
    return normalized;
}

function __persistPermanentRootMetaFromTreeSnapshot(treeInput) {
    const normalizedTree = __normalizePermanentTreeSnapshotForProtocol(treeInput);
    if (!normalizedTree) return null;
    const rootMeta = __buildPermanentRootMeta(normalizedTree);
    return __persistPermanentRootMetaStorageValue(rootMeta);
}

function __applyPermanentRootMetaToTreeSnapshot(treeInput, rootMetaInput) {
    const normalizedTree = __normalizePermanentTreeSnapshotForProtocol(treeInput);
    if (!normalizedTree) return null;
    const normalizedRootMeta = __normalizePermanentRootMeta(rootMetaInput);
    if (!normalizedRootMeta) return normalizedTree;

    const root = Array.isArray(normalizedTree) ? normalizedTree[0] : null;
    const rootChildren = root && Array.isArray(root.children) ? root.children : [];
    if (!root || !rootChildren.length) return normalizedTree;

    const standardRoots = normalizedRootMeta && normalizedRootMeta.standardRoots && typeof normalizedRootMeta.standardRoots === 'object'
        ? normalizedRootMeta.standardRoots
        : {};
    const descriptorBuckets = new Map();
    const descriptors = Array.isArray(normalizedRootMeta && normalizedRootMeta.rootDescriptors)
        ? normalizedRootMeta.rootDescriptors
        : [];

    descriptors.forEach((entry) => {
        if (!entry || typeof entry !== 'object') return;
        const titleKey = __normalizePermanentRootTitleKey(entry.sectionTitle || '');
        if (!titleKey) return;
        if (!descriptorBuckets.has(titleKey)) descriptorBuckets.set(titleKey, []);
        descriptorBuckets.get(titleKey).push(entry);
    });

    const takeDescriptorByNode = (node) => {
        const titleKey = __normalizePermanentRootTitleKey(__resolvePermanentRootSectionTitle(node));
        if (!titleKey || !descriptorBuckets.has(titleKey)) return null;
        const bucket = descriptorBuckets.get(titleKey);
        while (bucket.length) {
            const next = bucket.shift();
            if (next && typeof next === 'object') return next;
        }
        return null;
    };

    root.children = rootChildren.map((nodeInput) => {
        if (!nodeInput || typeof nodeInput !== 'object') return nodeInput;
        const node = Object.assign({}, nodeInput);
        const rootKey = __getPermanentRootMatchKey(node);
        const standardEntry = (rootKey && standardRoots[rootKey] && standardRoots[rootKey].present !== false)
            ? standardRoots[rootKey]
            : null;
        const descriptorEntry = takeDescriptorByNode(node);
        const metaEntry = standardEntry || descriptorEntry;

        const folderType = __normalizeBookmarkFolderType(
            node.folderType
            || node.folder_type
            || (metaEntry && metaEntry.folderType)
            || __permanentRootKeyToFolderType(rootKey)
        );
        if (folderType) {
            node.folderType = folderType;
        } else if (Object.prototype.hasOwnProperty.call(node, 'folderType')) {
            delete node.folderType;
        }
        if (Object.prototype.hasOwnProperty.call(node, 'folder_type')) {
            delete node.folder_type;
        }

        let syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(node.syncing)
            : null;
        if (syncing === null && __canPersistBookmarkRootSyncing(folderType)) {
            syncing = __normalizeBookmarkRootSyncing(metaEntry && metaEntry.syncing);
        }
        if (syncing !== null) {
            node.syncing = syncing;
        } else if (Object.prototype.hasOwnProperty.call(node, 'syncing')) {
            delete node.syncing;
        }

        const title = String(node.title || node.name || '').trim();
        if (!title) {
            node.title = __resolvePermanentRootSectionTitle(node);
        }
        return node;
    });

    return __normalizePermanentTreeSnapshotForProtocol(normalizedTree) || normalizedTree;
}

function __buildPermanentTreeSnapshotForJsonProtocol(rawTree, options = {}) {
    const normalizedTree = __normalizePermanentTreeSnapshotForProtocol(rawTree, options);
    if (!normalizedTree) return null;
    if (!(options && options.persistRootMeta === false)) {
        try { __persistPermanentRootMetaFromTreeSnapshot(normalizedTree); } catch (_) { }
    }
    return normalizedTree;
}

function __extractCanvasRootMetaCommentBlock(bodyText) {
    const compactExtracted = __extractCanvasCompactComment(bodyText, __CANVAS_COMPACT_TAG_ROOT_META);
    if (compactExtracted.found) {
        let rootMeta = null;
        try {
            rootMeta = __normalizePermanentRootMeta(JSON.parse(String(compactExtracted.payload || '').trim() || '{}'));
        } catch (_) {
            rootMeta = null;
        }
        return {
            body: compactExtracted.body,
            rootMeta
        };
    }

    return {
        body: String(bodyText || '').replace(/\r\n?/g, '\n'),
        rootMeta: null
    };
}

function __buildCanvasDescriptionCommentBlock(markdownText) {
    const text = String(markdownText == null ? '' : markdownText);
    if (!text.trim()) return '';
    return __buildCanvasCompactComment(__CANVAS_COMPACT_TAG_DESCRIPTION, text);
}

function __extractCanvasDescriptionCommentBlock(bodyText) {
    const compactExtracted = __extractCanvasCompactComment(bodyText, __CANVAS_COMPACT_TAG_DESCRIPTION);
    if (compactExtracted.found) {
        return {
            body: compactExtracted.body,
            descriptionMarkdown: String(compactExtracted.payload == null ? '' : compactExtracted.payload)
        };
    }

    return {
        body: String(bodyText || '').replace(/\r\n?/g, '\n'),
        descriptionMarkdown: ''
    };
}

function __buildCanvasNativeTextMetaCommentBlock(nodeId) {
    const normalizedId = String(nodeId || '').trim();
    if (!normalizedId) return '';
    return __buildCanvasCompactComment(__CANVAS_COMPACT_TAG_NATIVE_TEXT_META, JSON.stringify({ nodeId: normalizedId }));
}

function __extractCanvasNativeTextMetaCommentBlock(bodyText) {
    const compactExtracted = __extractCanvasCompactComment(bodyText, __CANVAS_COMPACT_TAG_NATIVE_TEXT_META);
    if (compactExtracted.found) {
        let nodeId = '';
        try {
            const parsed = JSON.parse(String(compactExtracted.payload || '').trim() || '{}');
            nodeId = String(parsed && parsed.nodeId || '').trim();
        } catch (_) {
            nodeId = String(compactExtracted.payload || '').trim();
        }
        return {
            body: compactExtracted.body,
            nodeId
        };
    }

    return {
        body: String(bodyText || '').replace(/\r\n?/g, '\n'),
        nodeId: ''
    };
}

function __normalizeCanvasFoldStateMeta(rawFoldState, options = {}) {
    const source = rawFoldState && typeof rawFoldState === 'object' ? rawFoldState : {};
    const mode = String(options.mode || '').trim().toLowerCase();
    const normalizeIds = (value) => Array.from(new Set(
        (Array.isArray(value) ? value : [])
            .map((id) => String(id || '').trim())
            .filter(Boolean)
    ));

    const expanded = normalizeIds(source.expanded);
    const expandedSet = new Set(expanded);
    const collapsed = mode === 'permanent'
        ? []
        : normalizeIds(source.collapsed).filter((id) => !expandedSet.has(id));

    return { expanded, collapsed };
}

function __buildCanvasFoldStateCommentBlock(foldState, options = {}) {
    const normalized = __normalizeCanvasFoldStateMeta(foldState, options);
    const hasState = normalized.expanded.length > 0 || normalized.collapsed.length > 0;
    if (!hasState && !options.force) return '';
    return __buildCanvasCompactComment(__CANVAS_COMPACT_TAG_FOLD_STATE, JSON.stringify(normalized));
}

function __extractCanvasFoldStateCommentBlock(bodyText, options = {}) {
    const compactExtracted = __extractCanvasCompactComment(bodyText, __CANVAS_COMPACT_TAG_FOLD_STATE);
    if (compactExtracted.found) {
        let foldState = null;
        try {
            const parsed = JSON.parse(String(compactExtracted.payload || '').trim() || '{}');
            foldState = __normalizeCanvasFoldStateMeta(parsed, options);
        } catch (_) {
            foldState = null;
        }
        return {
            body: compactExtracted.body,
            foldState
        };
    }

    return {
        body: String(bodyText || '').replace(/\r\n?/g, '\n'),
        foldState: null
    };
}

function __buildBookmarkItemsFromProtocolTree(treeInput, options = {}) {
    const includeRootNode = options && options.includeRootNode === true;
    const tagMapByNodeId = options && options.tagMapByNodeId instanceof Map
        ? options.tagMapByNodeId
        : null;
    const noteMapByNodeId = options && options.noteMapByNodeId instanceof Map
        ? options.noteMapByNodeId
        : null;
    const sourceNodes = Array.isArray(treeInput)
        ? treeInput
        : ((treeInput && typeof treeInput === 'object') ? [treeInput] : []);
    const entryNodes = includeRootNode
        ? sourceNodes
        : sourceNodes.flatMap((node) => (Array.isArray(node && node.children) ? node.children : []));

    const convertNode = (nodeInput) => {
        if (!nodeInput || typeof nodeInput !== 'object') return null;

        const rawUrl = String(nodeInput.url || '').trim();
        const kind = rawUrl || String(nodeInput.kind || nodeInput.type || '').trim().toLowerCase() === 'bookmark'
            ? 'bookmark'
            : 'folder';
        const title = String(nodeInput.title || nodeInput.name || rawUrl || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder')).trim()
            || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder');
        const normalizedId = String(nodeInput.id || '').trim();
        const normalizedSyncId = String(nodeInput.syncId || '').trim();
        const dateAdded = __parseCanvasProtocolDateValue(nodeInput.dateAdded);
        const nodeIdForMetadataLookup = normalizedId || normalizedSyncId;
        const inlineTags = __normalizeTagArrayInput(Array.isArray(nodeInput.tags) ? nodeInput.tags : []);
        const mappedTags = (!inlineTags.length && tagMapByNodeId && nodeIdForMetadataLookup)
            ? __normalizeTagArrayInput(tagMapByNodeId.get(nodeIdForMetadataLookup))
            : [];
        const resolvedTags = inlineTags.length ? inlineTags : mappedTags;
        const inlineNoteMeta = __normalizeNoteMetaInput(nodeInput.note, nodeInput.noteColor);
        const mappedNoteMeta = (!inlineNoteMeta.note && noteMapByNodeId && nodeIdForMetadataLookup)
            ? __normalizeNoteMetaValue(noteMapByNodeId.get(nodeIdForMetadataLookup))
            : { note: '', color: __NOTE_COLOR_DEFAULT };
        const resolvedNoteMeta = inlineNoteMeta.note ? inlineNoteMeta : mappedNoteMeta;

        if (kind === 'bookmark') {
            const out = {
                ...(normalizedId ? { id: normalizedId } : {}),
                ...(dateAdded ? { dateAdded } : {}),
                type: 'bookmark',
                title,
                url: rawUrl
            };
            if (resolvedNoteMeta.note) {
                out.note = resolvedNoteMeta.note;
                out.noteColor = resolvedNoteMeta.color;
            }
            if (resolvedTags.length) out.tags = resolvedTags;
            return out;
        }

        const out = {
            ...(normalizedId ? { id: normalizedId } : {}),
            ...(dateAdded ? { dateAdded } : {}),
            type: 'folder',
            title,
            children: (Array.isArray(nodeInput.children) ? nodeInput.children : []).map(convertNode).filter(Boolean)
        };
        if (resolvedNoteMeta.note) {
            out.note = resolvedNoteMeta.note;
            out.noteColor = resolvedNoteMeta.color;
        }
        if (resolvedTags.length) out.tags = resolvedTags;
        return out;
    };

    return entryNodes.map(convertNode).filter(Boolean);
}

function __buildPermanentJsonTreeProtocol(bookmarkTree) {
    const normalizedTree = __buildPermanentTreeSnapshotForJsonProtocol(bookmarkTree)
        || __cloneRawChromeBookmarkTreeSnapshot(bookmarkTree);
    const sourceRoot = Array.isArray(normalizedTree) ? normalizedTree[0] : null;
    if (sourceRoot && typeof sourceRoot === 'object') {
        return sourceRoot;
    }
    return { title: '', children: [] };
}

function __buildBookmarkTreeSnapshotFromPermanentJsonProtocol(protocolInput) {
    const normalizedProtocol = __normalizeCanvasSectionJsonProtocolObject(protocolInput);
    if (!normalizedProtocol || normalizedProtocol.sectionType !== 'permanent') return null;

    const sourceTree = normalizedProtocol.tree && typeof normalizedProtocol.tree === 'object'
        ? normalizedProtocol.tree
        : null;
    const normalizedTree = __normalizePermanentTreeSnapshotForProtocol(sourceTree, { preserveIds: true });
    if (normalizedTree) return normalizedTree;

    const sourceRootChildren = sourceTree && Array.isArray(sourceTree.children) ? sourceTree.children : [];

    return __normalizePermanentTreeSnapshotForProtocol([{
        title: '',
        children: sourceRootChildren
            .map((child) => __buildPermanentTreeProtocolNode(child, { isRootChild: true, preserveIds: true }))
            .filter(Boolean)
    }], { preserveIds: true });
}

function __resolvePermanentSectionDescriptionMarkdown(copyId = null, descriptionOverride = null, options = {}) {
    if (descriptionOverride !== null) {
        if (options && options.preserveRawSource === true) {
            return String(descriptionOverride == null ? '' : descriptionOverride).replace(/\u200B/g, '');
        }
        return __normalizePermanentViewDescriptionMarkdown(descriptionOverride);
    }
    const sourceData = options && typeof options.sourceData === 'object' ? options.sourceData : null;
    const readOptions = sourceData
        ? { allowLiveFallback: options && options.allowLiveFallback === true }
        : {};
    return __collectPermanentViewDescriptionMarkdown(copyId, sourceData, {
        ...readOptions,
        preserveRawSource: options && options.preserveRawSource === true
    });
}

function __buildPermanentSectionJsonProtocol(bookmarkTree, descriptionOverride = null, metaOptions = null) {
    const { isEn } = __getLang();
    const permanentSlot = __normalizePositiveInt(metaOptions && metaOptions.permanentSlot) || 1;
    const slotLabel = toAlphaLabel(permanentSlot) || 'A';
    const title = __getPermanentSectionDisplayTitle(isEn);
    const copyId = String(metaOptions && metaOptions.copyId || '').trim() || null;
    const inheritFrom = __normalizeCanvasMarkdownPath(
        metaOptions && (metaOptions.inheritFrom || '')
    );

    const payload = {
        format: __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: 2,
        sectionType: 'permanent',
        slot: slotLabel,
        title,
        descriptionMd: __resolvePermanentSectionDescriptionMarkdown(copyId, descriptionOverride, {
            preserveRawSource: true
        })
    };
    if (inheritFrom) {
        payload.fileRole = 'copy-anchor';
        payload.anchorOnly = true;
        payload.fileNote = isEn
            ? 'Permanent copy anchor file: tree content is inherited from primary file; this file keeps per-copy description and canvas anchor.'
            : '永久栏目副本锚点文件：树内容继承自主文件；此文件仅保留副本说明与画布锚点。';
        payload.inheritFrom = inheritFrom;
    } else {
        payload.fileRole = 'primary';
        payload.fileNote = isEn
            ? 'Primary permanent file: canonical bookmark tree source.'
            : '永久栏目主文件：书签树的规范真相源。';
        payload.tree = __buildPermanentJsonTreeProtocol(bookmarkTree);
    }
    return payload;
}

function __buildPermanentSectionJsonMarkdown(bookmarkTree, descriptionOverride = null, metaOptions = null) {
    return __buildCanvasSectionJsonCodeBlock(
        __buildPermanentSectionJsonProtocol(bookmarkTree, descriptionOverride, metaOptions)
    ) + '\n';
}

function __buildTempSectionJsonProtocol(section) {
    const normalizedProtocol = __normalizeTempSectionProtocolObject(section) || __buildTempSectionProtocol(section);
    const sectionMeta = normalizedProtocol && normalizedProtocol.sectionMeta ? normalizedProtocol.sectionMeta : {};
    const sectionId = String((section && section.id) || section?.sectionMeta?.id || sectionMeta.id || '').trim();
    const items = __buildTempSectionProtocolItems(
        Array.isArray(section && section.items)
            ? section.items
            : (normalizedProtocol && Array.isArray(normalizedProtocol.items)
                ? normalizedProtocol.items
                : []),
        sectionId
    );
    const normalizedSource = __normalizeTempSectionSourceKey(sectionMeta.source || (section && section.source) || '');
    const explicitTempKind = String(sectionMeta.tempKind || (section && section.tempKind) || '').trim().toLowerCase();
    const tempKind = (explicitTempKind === 'special' || explicitTempKind === 'regular')
        ? explicitTempKind
        : (typeof __isSpecialTempSection === 'function' && __isSpecialTempSection(section) ? 'special' : 'regular');
    const preservedSectionMeta = __supplementalSectionMeta(sectionMeta);
    const payload = {
        format: __CANVAS_SECTION_JSON_FORMAT,
        schemaVersion: 2,
        sectionType: 'temporary',
        id: sectionId || undefined,
        label: String(sectionMeta.label || getTempSectionLabel(section) || '').trim(),
        title: String(sectionMeta.title || (section && section.title) || __getDefaultTempSectionProtocolTitle()).trim()
            || __getDefaultTempSectionProtocolTitle(),
        tempKind,
        source: normalizedSource,
        descriptionMd: String(sectionMeta.descriptionMd == null ? '' : sectionMeta.descriptionMd),
        isSnapshot: sectionMeta.isSnapshot ? true : undefined,
        ...(Object.keys(preservedSectionMeta).length ? { sectionMeta: preservedSectionMeta } : {}),
        items
    };
    [
        'descFontSize',
        'descDisplayMode',
        'descDisplayRows',
        'descEditMode',
        'descEditRows',
        'suppressPlaceholder',
        'lineageScope'
    ].forEach((key) => {
        if (!Object.prototype.hasOwnProperty.call(sectionMeta, key)) return;
        if (typeof sectionMeta[key] === 'undefined') return;
        payload[key] = sectionMeta[key];
    });
    if (!payload.id) delete payload.id;
    return payload;
}

function __buildTempSectionJsonMarkdown(section) {
    return __buildCanvasSectionJsonCodeBlock(__buildTempSectionJsonProtocol(section)) + '\n';
}

function __parseCanvasMarkdownPayload(fileText) {
    const rawBody = String(fileText || '');
    // Use normalized body only for parser robustness; keep rawBody unchanged for source round-trip.
    const parseBody = rawBody.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

    const extractedFormat = __extractCanvasExportFormatCompactComment(parseBody);
    const extractedDesc = __extractCanvasDescriptionCommentBlock(extractedFormat.body);
    const extractedRootMeta = __extractCanvasRootMetaCommentBlock(extractedDesc.body);
    const extractedFold = __extractCanvasFoldStateCommentBlock(extractedRootMeta.body);
    let workingBody = extractedFold.body;
    const extractedJson = __extractCanvasSectionJsonCodeBlock(workingBody);
    const jsonProtocol = extractedJson.jsonProtocol;
    let descriptionMarkdown = extractedDesc.descriptionMarkdown
        || __resolveCanvasSectionJsonDescriptionMarkdown(jsonProtocol);

    const lines = workingBody.split('\n');
    let firstNonEmptyIndex = -1;
    for (let i = 0; i < lines.length; i++) {
        if (String(lines[i] || '').trim()) {
            firstNonEmptyIndex = i;
            break;
        }
    }

    const firstNonEmptyLine = firstNonEmptyIndex >= 0 ? String(lines[firstNonEmptyIndex] || '').trim() : '';
    const looksLikeTreeLine = !!jsonProtocol
        || /^(#{2,}\s+|<|[\[{])/.test(firstNonEmptyLine);
    const hasHeaderLine = !!firstNonEmptyLine && !looksLikeTreeLine;

    let contentToParse = hasHeaderLine
        ? lines.slice(firstNonEmptyIndex + 1).join('\n').trim()
        : workingBody.trim();
    if (jsonProtocol && jsonProtocol.sectionType === 'permanent') {
        const hasJsonTree = !!(jsonProtocol.tree && typeof jsonProtocol.tree === 'object');
        const inheritFrom = __normalizeCanvasMarkdownPath(jsonProtocol.inheritFrom || '').replace(/\.(md|json)$/i, '');
        if (!hasJsonTree && inheritFrom) {
            contentToParse = `![[${inheritFrom}]]`;
        }
    }

    return {
        rawBody,
        headerLine: hasHeaderLine ? firstNonEmptyLine : '',
        descriptionMarkdown,
        descriptionHtml: __renderDescriptionMarkdownToHtml(descriptionMarkdown),
        foldState: null,
        rootMeta: extractedRootMeta.rootMeta,
        exportFormatHint: extractedFormat.exportFormat || '',
        jsonProtocol,
        contentToParse
    };
}

function __stripZwsp(s) {
    return String(s || '').replace(/\u200B/g, '');
}

/**
 * Convert HTML content to Markdown source code for Obsidian rendering.
 * This function traverses the DOM and converts HTML elements to their Markdown equivalents.
 */
function __htmlToMarkdown(html, options = {}) {
    if (!html || typeof html !== 'string') return '';
    const getHtmlTableCellAlign = (cell) => {
        if (!cell || cell.nodeType !== Node.ELEMENT_NODE) return '';
        const cellStyleAlign = String((cell.style && cell.style.textAlign) || '').trim().toLowerCase();
        const cellAttrAlign = String(cell.getAttribute && cell.getAttribute('align') || '').trim().toLowerCase();
        const direct = /^(left|center|right)$/.test(cellStyleAlign)
            ? cellStyleAlign
            : (/^(left|center|right)$/.test(cellAttrAlign) ? cellAttrAlign : '');
        if (direct) return direct;
        const onlyP = cell.children && cell.children.length === 1 && cell.firstElementChild && cell.firstElementChild.tagName === 'P'
            ? cell.firstElementChild
            : null;
        if (!onlyP) return '';
        const pStyleAlign = String((onlyP.style && onlyP.style.textAlign) || '').trim().toLowerCase();
        const pAttrAlign = String(onlyP.getAttribute && onlyP.getAttribute('align') || '').trim().toLowerCase();
        return /^(left|center|right)$/.test(pStyleAlign)
            ? pStyleAlign
            : (/^(left|center|right)$/.test(pAttrAlign) ? pAttrAlign : '');
    };
    const wrapBareHtmlTableParts = (containerEl) => {
        if (!containerEl || !containerEl.childNodes) return;
        const children = Array.from(containerEl.childNodes);
        const isTablePart = (el) => {
            if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
            const t = el.tagName.toLowerCase();
            return t === 'thead' || t === 'tbody' || t === 'tfoot' || t === 'tr' || t === 'th' || t === 'td';
        };
        const isCell = (el) => el && el.nodeType === Node.ELEMENT_NODE && (el.tagName === 'TD' || el.tagName === 'TH');
        const isTr = (el) => el && el.nodeType === Node.ELEMENT_NODE && el.tagName === 'TR';
        const isBlankText = (n) => n && n.nodeType === Node.TEXT_NODE && !String(n.textContent || '').trim();
        let run = [];
        const flushRun = () => {
            if (!run.length) return;
            const elems = run.filter(n => n.nodeType === Node.ELEMENT_NODE);
            const hasRowOrSection = elems.some(el => !isCell(el));
            const cellCount = elems.filter(isCell).length;
            if (!hasRowOrSection && cellCount < 2) {
                run = [];
                return;
            }
            const firstNode = run[0];
            const table = document.createElement('table');
            const tbody = document.createElement('tbody');
            let pendingRow = null;
            const flushPendingRow = () => {
                if (pendingRow) {
                    tbody.appendChild(pendingRow);
                    pendingRow = null;
                }
            };
            if (firstNode.parentNode) {
                firstNode.parentNode.insertBefore(table, firstNode);
            }
            run.forEach((n) => {
                if (n.nodeType !== Node.ELEMENT_NODE) {
                    if (n.parentNode) n.parentNode.removeChild(n);
                    return;
                }
                const t = n.tagName.toLowerCase();
                if (isCell(n)) {
                    if (!pendingRow) pendingRow = document.createElement('tr');
                    pendingRow.appendChild(n);
                } else if (isTr(n)) {
                    flushPendingRow();
                    tbody.appendChild(n);
                } else if (t === 'thead' || t === 'tbody' || t === 'tfoot') {
                    flushPendingRow();
                    if (tbody.children.length > 0) {
                        table.appendChild(tbody.cloneNode(true));
                        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
                    }
                    table.appendChild(n);
                }
            });
            flushPendingRow();
            if (tbody.children.length > 0) {
                table.appendChild(tbody);
            }
            run = [];
        };
        children.forEach((node) => {
            if (isTablePart(node) || (run.length > 0 && isBlankText(node))) {
                run.push(node);
            } else {
                flushRun();
            }
        });
        flushRun();
    };
    const {
        trimResult = true,
        compactNewlines = false,
        paragraphBreaks = false,
        hardLineBreaks = false,
        treatHeadlessTableAsMarkdown = false
    } = options;
    const paragraphSeparator = paragraphBreaks ? '\n\n' : '\n';
    const hardBreakSeparator = hardLineBreaks ? '  \n' : '\n';
    const normalizedInput = __stripZwsp(html).replace(/\r\n?/g, '\n');
    const stripped = trimResult ? normalizedInput.trim() : normalizedInput;
    if (!stripped.trim()) return '';

    // If it doesn't look like HTML, return as-is (already Markdown)
    const looksLikeHtml = __looksLikeHtmlTagContent(stripped);
    if (!looksLikeHtml) return stripped;

    const tmp = document.createElement('div');
    tmp.innerHTML = stripped;
    if (treatHeadlessTableAsMarkdown) {
        wrapBareHtmlTableParts(tmp);
    }

    const processNode = (node) => {
        if (!node) return '';
        if (node.nodeType === Node.TEXT_NODE) {
            const text = (node.textContent || '')
                .replace(/\u200B/g, '')
                .replace(/\u00A0/g, ' ');
            if (node.parentElement && node.parentElement.closest('pre, code')) return text;
            return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return '';

        if (node.classList && (
            node.classList.contains('pele-diagram-error-badge') ||
            node.classList.contains('pele-diagram-toolbar') ||
            node.classList.contains('mermaid-live-preview') ||
            node.classList.contains('table-live-preview') ||
            node.classList.contains('canvas-md-table-live-preview')
        )) {
            return '';
        }
        if (node.hasAttribute && node.hasAttribute('data-mermaid-source')) {
            const raw = (node.getAttribute('data-mermaid-source') || '').trim();
            return `\`\`\`mermaid\n${raw}\n\`\`\`\n\n`;
        }

        const tag = node.tagName.toLowerCase();
        const childContent = () => Array.from(node.childNodes).map(processNode).join('');
        const childHtml = () => String(node.innerHTML || '').replace(/\u200B/g, '');

        switch (tag) {
            case 'br':
                return hardBreakSeparator;
            case 'p':
            case 'div': {
                const content = childContent();
                if (tag === 'p') {
                    const styleAlign = String((node.style && node.style.textAlign) || '').trim().toLowerCase();
                    const attrAlign = String(node.getAttribute('align') || '').trim().toLowerCase();
                    const align = /^(left|center|right|justify)$/.test(styleAlign)
                        ? styleAlign
                        : (/^(left|center|right|justify)$/.test(attrAlign) ? attrAlign : '');
                    if (align && align !== 'left') {
                        return `<p style="text-align: ${align}">${childHtml()}</p>${paragraphBreaks ? paragraphSeparator : '\n'}`;
                    }
                }
                const isVisuallyEmpty = !String(content || '').replace(/[\s\u00A0]+/g, '');
                if (isVisuallyEmpty) {
                    return paragraphBreaks ? paragraphSeparator : '\n';
                }
                if (!paragraphBreaks) {
                    const blockSeparator = hardLineBreaks ? '  \n' : '\n';
                    return content.endsWith('\n') ? content : (content + blockSeparator);
                }
                const trimmedContent = content.replace(/\n+$/g, '');
                return trimmedContent ? (trimmedContent + paragraphSeparator) : paragraphSeparator;
            }
            case 'details':
                return `<details${node.hasAttribute('open') ? ' open' : ''}>${childHtml()}</details>\n`;
            case 'summary':
                return `<summary>${childHtml()}</summary>\n`;
            case 'input': {
                if (node.type === 'checkbox') {
                    const isChecked = node.hasAttribute('checked') || node.checked;
                    return `- [${isChecked ? 'x' : ' '}] `;
                }
                return '';
            }
            case 'strong':
            case 'b':
                return `**${childContent()}**`;
            case 'em':
            case 'i':
                return `_${childContent()}_`;
            case 'u':
                return `<u>${childContent()}</u>`;
            case 'del':
            case 's':
            case 'strike':
                return `~~${childContent()}~~`;
            case 'mark': {
                const bg = String((node.style && node.style.backgroundColor) || '').trim();
                if (bg && !/["'<>\\;]|javascript:|expression\s*\(|url\s*\(/i.test(bg)) {
                    return `<mark style="background-color: ${bg}">${childContent()}</mark>`;
                }
                return `==${childContent()}==`;
            }
            case 'code': {
                if (node.parentElement && node.parentElement.tagName.toLowerCase() === 'pre') {
                    return (node.textContent || '').replace(/\u200B/g, '');
                }
                return `\`${childContent()}\``;
            }
            case 'pre': {
                const codeChild = node.querySelector('code');
                const rawText = codeChild ? (codeChild.textContent || '') : (node.textContent || '');
                if (node.hasAttribute && node.hasAttribute('data-canvas-md-table')) {
                    const tableMd = rawText.replace(/\u200B/g, '').replace(/\r\n?/g, '\n').trim();
                    return tableMd ? `${tableMd}\n\n` : '';
                }
                const langMatch = codeChild && codeChild.className ? codeChild.className.match(/(?:^|\s)language-([\w-]+)/) : null;
                const lang = langMatch ? langMatch[1] : '';
                return '```' + lang + '\n' + rawText.replace(/\u200B/g, '').replace(/\r\n?/g, '\n').trimEnd() + '\n```\n';
            }
            case 'table': {
                const rows = Array.from(node.querySelectorAll('tr')).filter(row => row.closest('table') === node);
                if (!rows.length) return '';
                if (treatHeadlessTableAsMarkdown && rows.length > 1) {
                    const isEmptyDomRow = (tr) => {
                        const cs = Array.from(tr.children).filter(c => c.tagName === 'TH' || c.tagName === 'TD');
                        if (!cs.length) return true;
                        return cs.every(c => !String(c.textContent || '').replace(/[\s\u00A0\u200B]+/g, '') && !c.querySelector('img, svg, input'));
                    };
                    const getRowCellCount = (tr) => Array.from(tr.children).filter(c => c.tagName === 'TH' || c.tagName === 'TD').length;
                    const maxRawCols = Math.max(...rows.map(getRowCellCount), 0);
                    if (isEmptyDomRow(rows[0]) && getRowCellCount(rows[0]) < maxRawCols) {
                        rows.shift();
                    }
                    if (rows.length > 1 && isEmptyDomRow(rows[rows.length - 1]) && getRowCellCount(rows[rows.length - 1]) < maxRawCols) {
                        rows.pop();
                    }
                }
                const hasComplexStructure = rows.some((row, rowIndex) => Array.from(row.children).some(cell => {
                    const isValidTag = treatHeadlessTableAsMarkdown
                        ? (cell.tagName === 'TH' || cell.tagName === 'TD')
                        : (cell.tagName === (rowIndex === 0 ? 'TH' : 'TD'));
                    if (!isValidTag) return true;
                    if (cell.colSpan > 1 || cell.rowSpan > 1) return true;
                    if (cell.querySelector('table, ul, ol, blockquote, pre, details, br')) return true;
                    if (cell.querySelectorAll('p').length > 1) return true;
                    return false;
                }));
                if (hasComplexStructure) return node.outerHTML + '\n\n';
                const rowCells = rows.map(r => Array.from(r.children).filter(c => c.tagName === 'TH' || c.tagName === 'TD'));
                const matrix = rowCells.map(cells => cells.map(c => {
                    const onlyP = (treatHeadlessTableAsMarkdown && c.children && c.children.length === 1 && c.firstElementChild && c.firstElementChild.tagName === 'P')
                        ? c.firstElementChild
                        : null;
                    const rawCellMd = onlyP
                        ? Array.from(onlyP.childNodes).map(processNode).join('')
                        : processNode(c);
                    return rawCellMd.replace(/[\r\n]+/g, ' ').trim().replace(/\|/g, '\\|');
                }));
                const maxCols = Math.max(...matrix.map((r) => r.length), 0);
                if (maxCols === 0) return '';
                const firstRawCells = rowCells[0] || [];
                const sepCells = [];
                for (let i = 0; i < maxCols; i++) {
                    const align = getHtmlTableCellAlign(firstRawCells[i]);
                    sepCells.push(align === 'center' ? ':---:' : (align === 'right' ? '---:' : '---'));
                }
                const lines = [];
                const firstRow = matrix[0] || [];
                const headerCells = [];
                for (let i = 0; i < maxCols; i++) headerCells.push(firstRow[i] || '');
                lines.push('| ' + headerCells.join(' | ') + ' |');
                lines.push('| ' + sepCells.join(' | ') + ' |');
                for (let r = 1; r < matrix.length; r++) {
                    const cells = [];
                    for (let c = 0; c < maxCols; c++) cells.push(matrix[r][c] || '');
                    lines.push('| ' + cells.join(' | ') + ' |');
                }
                return lines.join('\n') + '\n\n';
            }
            case 'thead':
            case 'tbody':
            case 'tfoot':
            case 'tr':
            case 'th':
            case 'td':
                return childContent();
            case 'sup':
                return childContent();
            case 'sub':
                return childContent();
            case 'a': {
                const href = node.getAttribute('href') || '';
                const text = childContent() || href;
                return `[${text}](${href})`;
            }
            case 'h1':
            case 'h2':
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6': {
                const level = Number(tag.slice(1)) || 1;
                const styleAlign = String((node.style && node.style.textAlign) || '').trim().toLowerCase();
                const attrAlign = String(node.getAttribute('align') || '').trim().toLowerCase();
                const align = /^(center|right|justify)$/.test(styleAlign)
                    ? styleAlign
                    : (/^(center|right|justify)$/.test(attrAlign) ? attrAlign : '');
                if (align) {
                    return `<h${level} style="text-align: ${align}">${childHtml()}</h${level}>\n`;
                }
                return `${'#'.repeat(level)} ${childContent()}\n`;
            }
            case 'blockquote':
                return childContent().split('\n').map(line => `> ${line}`).join('\n') + '\n';
            case 'ul':
                return Array.from(node.children).map((li, idx) => {
                    const content = processNode(li).replace(/^- /, '').trim();
                    return `- ${content}`;
                }).join('\n') + '\n';
            case 'ol':
                return Array.from(node.children).map((li, idx) => {
                    const content = processNode(li).replace(/^\d+\. /, '').trim();
                    return `${idx + 1}. ${content}`;
                }).join('\n') + '\n';
            case 'li':
                return childContent();
            case 'hr':
                return '---\n';
            case 'img': {
                const src = node.getAttribute('src') || '';
                const alt = node.getAttribute('alt') || '';
                return `![${alt}](${src})`;
            }
            case 'span': {
                const style = String(node.getAttribute('style') || '').trim();
                if (style && /^(?:\s*(?:color|background-color|text-align|font-weight|font-style|text-decoration)\s*:[^;]+;?)+$/i.test(style)) {
                    return `<span style="${style.replace(/"/g, '&quot;')}">${childContent()}</span>`;
                }
                return childContent();
            }
            case 'font': {
                const color = String(node.getAttribute('color') || '').trim();
                if (color) return `<font color="${color.replace(/"/g, '&quot;')}">${childContent()}</font>`;
                return childContent();
            }
            case 'center': {
                return `<center>${childContent()}</center>`;
            }
            default:
                return childContent();
        }
    };

    const topNodes = Array.from(tmp.childNodes);
    const isTopLevelBlockLike = (node) => {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        const tag = String(node.tagName || '').toLowerCase();
        return /^(p|div|h[1-6]|ul|ol|blockquote|pre|hr|details)$/.test(tag);
    };

    const renderedChunks = [];
    topNodes.forEach((node, index) => {
        let chunk = processNode(node);
        if (!chunk) {
            renderedChunks.push(chunk);
            return;
        }

        if (renderedChunks.length > 0) {
            const prevChunk = renderedChunks[renderedChunks.length - 1] || '';
            const prevNode = index > 0 ? topNodes[index - 1] : null;
            const currentIsBlock = isTopLevelBlockLike(node);
            const prevIsBlock = isTopLevelBlockLike(prevNode);
            // Keep markdown block boundaries explicit to avoid token concatenation
            // like "`code`## heading" after HTML -> markdown conversion.
            if ((currentIsBlock || prevIsBlock) && prevChunk && !prevChunk.endsWith('\n')) {
                renderedChunks[renderedChunks.length - 1] = prevChunk + '\n';
            }
        }

        if (node && node.nodeType === Node.TEXT_NODE) {
            const text = String(node.textContent || '').replace(/\u200B/g, '');
            const next = topNodes[index + 1] || null;
            if (text.trim() && isTopLevelBlockLike(next) && chunk && !chunk.endsWith('\n')) {
                chunk += '\n';
            }
        }

        renderedChunks.push(chunk);
    });

    const rendered = renderedChunks.join('');

    const result = rendered.replace(/\r\n?/g, '\n');
    const compacted = compactNewlines
        ? (paragraphBreaks ? result.replace(/\n{4,}/g, '\n\n\n') : result.replace(/\n{3,}/g, '\n\n'))
        : result;
    return trimResult ? compacted.trim() : compacted;
}

function __flushMdEditorsForExport(options = {}) {
    const editors = document.querySelectorAll('.md-canvas-node .md-canvas-editor');
    if (!editors || !editors.length) return;
    const skipActiveEditor = !!(options && options.skipActiveEditor);

    let changed = false;
    editors.forEach((editor) => {
        if (!editor) return;
        const host = editor.closest('.md-canvas-node');
        if (skipActiveEditor) {
            const activeEl = document.activeElement;
            const isActiveEditor = !!(activeEl && (activeEl === editor || editor.contains(activeEl)));
            const isEditingNode = !!(host && host.classList && host.classList.contains('editing'));
            // Export-time flush only needs to capture in-flight edits.
            // Skip untouched cards to avoid canonicalization churn in preset markdown files.
            if (!isActiveEditor && !isEditingNode) return;
        }
        const nodeId = host && host.id ? String(host.id) : '';
        if (!nodeId) return;
        const node = (CanvasState.mdNodes || []).find((item) => item && item.id === nodeId);
        if (!node) return;

        if (__syncMdNodeFromEditor(node, editor)) {
            changed = true;
        }
    });

    if (changed) {
        try {
            if (typeof saveCanvasManifestOnly === 'function') {
                saveCanvasManifestOnly();
            } else if (typeof saveTempNodes === 'function') {
                saveTempNodes();
            }
        } catch (_) { }
    }
}

function __isValidUrl(url) {
    const normalized = __sanitizeImportUrl(url);
    if (!normalized) return false;
    if (normalized === '#') return false;
    if (String(normalized).startsWith('unsafe:')) return false;
    return true;
}

function __escapeMarkdownLinkText(text) {
    return String(text || '').replace(/]/g, '\\]');
}

const __toAlphaLabel = (n) => {
    if (n <= 0) return '';
    let s = '';
    while (n > 0) {
        n--;
        s = String.fromCharCode(65 + (n % 26)) + s;
        n = Math.floor(n / 26);
    }
    return s;
};

// Helper to get permanent expanded state (main or a copy by copyId).
const __getPermanentExpandedSet = (copyId = null) => {
    try {
        const safeCopyId = (typeof copyId === 'string' && copyId.trim()) ? copyId.trim() : '';
        const baseKey = safeCopyId ? `${PERMANENT_SECTION_EXPANDED_KEY}:${safeCopyId}` : PERMANENT_SECTION_EXPANDED_KEY;
        const currentPartition = __getCanvasViewPartitionKey();
        const currentKey = __buildCanvasPartitionedViewStateKey('expand', baseKey, currentPartition);
        const expanded = __readPartitionedViewJSON(currentKey, null);
        if (Array.isArray(expanded)) return new Set(expanded);

        const otherPartition = currentPartition === 'sidepanel' ? 'page' : 'sidepanel';
        const otherKey = __buildCanvasPartitionedViewStateKey('expand', baseKey, otherPartition);
        const expandedOther = __readPartitionedViewJSON(otherKey, null);
        if (Array.isArray(expandedOther)) return new Set(expandedOther);
    } catch (_) { }

    return new Set();
};

const __getTempSectionCollapsedSet = (sectionId) => {
    if (!sectionId) return new Set();
    try {
        const key = `temp-section-collapsed:${sectionId}`;
        const s = localStorage.getItem(key);
        return new Set(JSON.parse(s || '[]'));
    } catch (_) {
        return new Set();
    }
};

function __getPermanentFoldStateForExport(copyId = null) {
    const expandedSet = __getPermanentExpandedSet(copyId);
    return __normalizeCanvasFoldStateMeta({
        expanded: Array.from(expandedSet)
    }, { mode: 'permanent' });
}

function __getTempSectionFoldStateForExport(sectionId) {
    const normalizedSectionId = String(sectionId || '').trim();
    if (!normalizedSectionId) {
        return __normalizeCanvasFoldStateMeta({ expanded: [], collapsed: [] });
    }

    let sourceState = null;
    try {
        const currentPartition = __getCanvasViewPartitionKey();
        const currentKey = __buildCanvasPartitionedViewStateKey('expand', TEMP_EXPAND_STATE_KEY, currentPartition);
        sourceState = __readPartitionedViewJSON(currentKey, null, 'expand');
        if (sourceState == null) {
            const otherPartition = currentPartition === 'sidepanel' ? 'page' : 'sidepanel';
            const otherKey = __buildCanvasPartitionedViewStateKey('expand', TEMP_EXPAND_STATE_KEY, otherPartition);
            sourceState = __readPartitionedViewJSON(otherKey, null, 'expand');
        }
    } catch (_) {
        sourceState = null;
    }

    if (!sourceState) {
        sourceState = {
            expanded: Array.from(LAZY_LOAD_THRESHOLD && LAZY_LOAD_THRESHOLD.expandedFolders ? LAZY_LOAD_THRESHOLD.expandedFolders : []),
            collapsed: Array.from(LAZY_LOAD_THRESHOLD && LAZY_LOAD_THRESHOLD.collapsedFolders ? LAZY_LOAD_THRESHOLD.collapsedFolders : [])
        };
    }

    const normalized = __normalizeTempExpandStateForSync(sourceState);
    const prefix = `${normalizedSectionId}-`;
    const stripPrefix = (id) => {
        const normalizedId = String(id || '').trim();
        return normalizedId.startsWith(prefix) ? normalizedId.slice(prefix.length) : '';
    };

    return __normalizeCanvasFoldStateMeta({
        expanded: normalized.expanded.map(stripPrefix).filter(Boolean),
        collapsed: normalized.collapsed.map(stripPrefix).filter(Boolean)
    });
}

function __buildTempSectionFoldStateForStorage(sectionId, foldState) {
    const normalizedSectionId = String(sectionId || '').trim();
    if (!normalizedSectionId) {
        return __normalizeCanvasFoldStateMeta({ expanded: [], collapsed: [] });
    }
    const normalized = __normalizeCanvasFoldStateMeta(foldState);
    const prefix = `${normalizedSectionId}-`;
    return {
        expanded: normalized.expanded.map((id) => `${prefix}${id}`),
        collapsed: normalized.collapsed.map((id) => `${prefix}${id}`)
    };
}

function __applyTempSectionFoldStateToStorage(sectionId, foldState) {
    const normalizedSectionId = String(sectionId || '').trim();
    if (!normalizedSectionId) return;

    const sectionState = __buildTempSectionFoldStateForStorage(normalizedSectionId, foldState);
    CANVAS_VIEW_PARTITIONS.forEach((partitionKey) => {
        const targetKey = __buildCanvasPartitionedViewStateKey('expand', TEMP_EXPAND_STATE_KEY, partitionKey);
        const targetRaw = targetKey ? __readPartitionedViewJSON(targetKey, null, 'expand') : null;
        const targetState = __normalizeTempExpandStateForSync(targetRaw);
        const mergedState = __mergeTempExpandStateBySection(sectionState, targetState, normalizedSectionId);
        saveViewState('expand', TEMP_EXPAND_STATE_KEY, mergedState, { partitionKey });
    });
}

function __applyPermanentFoldStateToStorage(copyId, foldState) {
    const baseKey = copyId
        ? `${PERMANENT_SECTION_EXPANDED_KEY}:${String(copyId).trim()}`
        : PERMANENT_SECTION_EXPANDED_KEY;
    const normalized = __normalizeCanvasFoldStateMeta(foldState, { mode: 'permanent' });
    CANVAS_VIEW_PARTITIONS.forEach((partitionKey) => {
        saveViewState('expand', baseKey, normalized.expanded, { partitionKey });
    });
}

function __buildImportedTempSectionFromJsonMarkdown(node, parsedMarkdown, contentToParse, isEn) {
    const parsedJsonProtocol = parsedMarkdown && parsedMarkdown.jsonProtocol && parsedMarkdown.jsonProtocol.sectionType === 'temporary'
        ? __normalizeTempSectionProtocolObject(parsedMarkdown.jsonProtocol)
        : null;
    let items = __parseMarkdownAuto(contentToParse);
    if (parsedJsonProtocol) {
        if (Array.isArray(parsedJsonProtocol.items)) {
            items = parsedJsonProtocol.items;
        }
    }
    const fileName = node.file.split('/').pop().replace(/\.(md|json)$/i, '');
    const parsed = __parseTempSectionLabelAndTitleFromFilename(fileName);
    const headerParsed = __parseTempSectionLabelAndTitleFromFilename(parsedMarkdown.headerLine || '');
    const title = String(
        (parsedJsonProtocol && parsedJsonProtocol.sectionMeta && parsedJsonProtocol.sectionMeta.title)
        || headerParsed.title
        || parsed.title
        || (isEn ? 'Temp Section' : '临时栏目')
    ).trim() || (isEn ? 'Temp Section' : '临时栏目');

    let label = '';
    if (parsedJsonProtocol && parsedJsonProtocol.sectionMeta && parsedJsonProtocol.sectionMeta.label) {
        label = String(parsedJsonProtocol.sectionMeta.label || '').trim();
    } else if (headerParsed.label) {
        label = headerParsed.label;
    } else if (parsed.label) {
        label = parsed.label;
    }

    const parsedTempKindRaw = String(
        parsedJsonProtocol && parsedJsonProtocol.sectionMeta && parsedJsonProtocol.sectionMeta.tempKind || ''
    ).trim().toLowerCase();
    const parsedTempKind = (parsedTempKindRaw === 'special' || parsedTempKindRaw === 'regular')
        ? parsedTempKindRaw
        : '';
    const inferredTempKind = parsedTempKind || __inferTempSectionKindFromFilePath(node.file);
    if (parsedJsonProtocol && inferredTempKind && !parsedTempKind) {
        parsedJsonProtocol.sectionMeta.tempKind = inferredTempKind;
    }

    const inferredSource = String(
        (parsedJsonProtocol && parsedJsonProtocol.sectionMeta && parsedJsonProtocol.sectionMeta.source)
        || __inferTempSectionSourceFromFilePath(node.file)
        || ''
    ).trim();
    label = label || 'unknown';

    const protocolInput = parsedJsonProtocol || {
        sectionMeta: {
            label,
            title,
            tempKind: inferredTempKind,
            source: inferredSource,
            descriptionMd: String(
                parsedMarkdown && parsedMarkdown.descriptionMarkdown == null
                    ? ''
                    : parsedMarkdown.descriptionMarkdown
            )
        },
        items
    };

    const restored = __buildRuntimeTempSectionFromProtocol(protocolInput, {
        sectionId: node.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        color: convertObsidianColor(node.color) || '#fb464c'
    });

    if (restored) {
        const fold = parsedMarkdown?.jsonProtocol?.foldState || parsedMarkdown?.jsonProtocol?.viewState?.foldState || parsedMarkdown?.foldState;
        if (fold) restored.foldState = structuredClone(fold);
        return restored;
    }

    return {
        id: node.id,
        title,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        color: convertObsidianColor(node.color) || '#fb464c',
        items,
        descriptionMd: String(
            parsedMarkdown && parsedMarkdown.descriptionMarkdown == null
                ? ''
                : parsedMarkdown.descriptionMarkdown
        ),
        label,
        source: inferredSource || ''
    };
}

function __buildMdNodeMarkdown(node) {
    const markdownSource = __isCanvasNativeTextNode(node)
        ? __normalizeCanvasMarkdownSource(__resolveCanvasNativeTextNodeBody(node))
        : __normalizeCanvasMarkdownSource(__deriveMdNodeMarkdownSource(node));
    if (!markdownSource.trim()) return '\n';
    return markdownSource;
}

function __extractMdNodeFilenameTitle(markdownText, fallback = 'Untitled') {
    const lines = String(markdownText || '').replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
        let line = __stripZwsp(lines[i] || '').trim();
        if (!line) continue;
        while (/^#{1,6}\s+/.test(line)) {
            line = line.replace(/^#{1,6}\s+/, '').trim();
        }
        line = line
            .replace(/^>+\s*/, '')
            .replace(/^[-*+]\s+/, '')
            .replace(/^\d+[.)]\s+/, '')
            .trim();
        if (line) return line;
    }
    return String(fallback || 'Untitled').trim() || 'Untitled';
}



/**
 * Build Permanent Copy Markdown: description is per-copy, body is embedded from main #A file.
 *
 * Goal:
 * - #A: A description + shared body
 * - #B/#C/...: own description + embed A shared body
 *
 * Implementation:
 * - Embed each root section (Bookmark Bar / Other Bookmarks / Mobile Bookmarks / etc.)
 *   so we don't need to change #A's structure.
 */
/**
 * [SECURITY] Sanitize Imported URL
 * Prevent XSS (javascript:) and other dangerous schemes.
 * Allow common productivity schemes (obsidian:, zotero:, etc.)
 */
function __sanitizeImportUrl(url) {
    if (!url) return '';
    const trimmed = String(url).trim();
    if (!trimmed) return '';

    // Allow relative paths (for Obsidian internal links?) - no, usually bookmarks are absolute.
    // If it starts with #, ok.
    if (trimmed.startsWith('#')) return trimmed;

    try {
        const u = new URL(trimmed);
        const protocol = u.protocol.toLowerCase();
        // Whitelist protocols
        // http, https, ftp, mailto, tel
        // obsidian, zotero, onenote, notion (productivity tools)
        // browser-local bookmark protocols used by users
        const allowed = [
            'http:', 'https:', 'ftp:', 'mailto:', 'tel:',
            'obsidian:', 'zotero:', 'onenote:', 'notion:', 'vscode:', 'raycast:',
            'chrome:', 'edge:', 'file:', 'chrome-extension:'
        ];
        if (allowed.includes(protocol)) return trimmed;

        // Block javascript, data, vbscript
        return `unsafe:${trimmed}`;
    } catch (_) {
        // If URL parsing fails, it might be a relative path or weird string.
        // Check for javascript: explictly
        if (/^\s*(javascript|vbscript|data):/i.test(trimmed)) {
            return `unsafe:${trimmed}`;
        }
        return trimmed; // Return as is (maybe relative path)
    }
}

/**
 * Parse the current JSON Obsidian bookmark tree payload.
 */
function __parseMarkdownAuto(content) {
    if (!content || typeof content !== 'string') return [];

    const trimmed = content.trim();
    const extractedJson = __extractCanvasSectionJsonCodeBlock(trimmed);
    if (extractedJson && extractedJson.jsonProtocol) {
        ;
        if (extractedJson.jsonProtocol.sectionType === 'temporary' && Array.isArray(extractedJson.jsonProtocol.items)) {
            return extractedJson.jsonProtocol.items;
        }
        if (extractedJson.jsonProtocol.sectionType === 'permanent') {
            // Snapshot-import path: convert permanent identityMap metadata into inline
            // item fields so permanent->temporary downgrade keeps tag/note semantics.
            const tagMapByNodeId = new Map();
            const noteMapByNodeId = new Map();
            const identityMap = Array.isArray(extractedJson.jsonProtocol.identityMap)
                ? extractedJson.jsonProtocol.identityMap
                : [];
            identityMap.forEach((entry) => {
                if (!entry || typeof entry !== 'object') return;
                const nodeId = String(entry.syncId || entry.id || '').trim();
                const tags = __normalizeTagArrayInput(Array.isArray(entry.tags) ? entry.tags : []);
                const noteMeta = __normalizeNoteMetaInput(entry.note, entry.noteColor);
                if (!nodeId) return;
                if (tags.length) tagMapByNodeId.set(nodeId, tags);
                if (noteMeta.note) noteMapByNodeId.set(nodeId, noteMeta);
            });
            return __buildBookmarkItemsFromProtocolTree(extractedJson.jsonProtocol.tree, {
                tagMapByNodeId,
                noteMapByNodeId
            });
        }
        return __buildBookmarkItemsFromProtocolTree(extractedJson.jsonProtocol.tree);
    }

    console.warn('[Canvas Import] Unsupported bookmark tree payload; current versions only accept JSON compatibility structure.');
    return [];
}

function __convertImportedTreeItemsToBookmarkSnapshotNodes(items) {
    const list = Array.isArray(items) ? items : [];

    const walk = (nodes) => {
        const output = [];
        const input = Array.isArray(nodes) ? nodes : [];
        input.forEach((node) => {
            if (!node || typeof node !== 'object') return;
            const title = String(node.title || node.name || '').trim();
            const url = String(node.url || '').trim();
            const tags = __normalizeTagArrayInput(Array.isArray(node.tags) ? node.tags : []);
            const noteMeta = __normalizeNoteMetaInput(node.note, node.noteColor);

            if (url) {
                const out = {
                    title: title || url,
                    url
                };
                if (noteMeta.note) {
                    out.note = noteMeta.note;
                    out.noteColor = noteMeta.color;
                }
                if (tags.length) out.tags = tags;
                output.push(out);
                return;
            }

            const children = walk(node.children || node.items || []);
            const out = {
                title: title || 'Folder',
                children
            };
            if (noteMeta.note) {
                out.note = noteMeta.note;
                out.noteColor = noteMeta.color;
            }
            if (tags.length) out.tags = tags;
            output.push(out);
        });
        return output;
    };

    return walk(list);
}

function __buildBookmarkTreeSnapshotFromPermanentMarkdown(contentToParse, rootMeta = null) {
    const body = String(contentToParse || '').replace(/\r\n?/g, '\n').trim();
    if (!body) return null;

    const extractedJson = __extractCanvasSectionJsonCodeBlock(body);
    if (extractedJson && extractedJson.jsonProtocol && extractedJson.jsonProtocol.sectionType === 'permanent') {
        return __buildBookmarkTreeSnapshotFromPermanentJsonProtocol(extractedJson.jsonProtocol);
    }

    const lines = body.split('\n');
    const sections = [];
    let currentTitle = '';
    let currentLines = [];

    const flush = () => {
        const title = String(currentTitle || '').trim();
        if (!title) return;
        sections.push({
            title,
            body: currentLines.join('\n').trim()
        });
    };

    lines.forEach((line) => {
        const m = String(line || '').match(/^##\s+(.+?)\s*$/);
        if (m) {
            flush();
            currentTitle = m[1];
            currentLines = [];
            return;
        }
        if (!currentTitle) return;
        currentLines.push(line);
    });
    flush();

    if (!sections.length) {
        return null;
    }

    const normalizedRootMeta = __normalizePermanentRootMeta(rootMeta);
    const sectionKeyMap = new Map();
    const rootDescriptors = Array.isArray(normalizedRootMeta && normalizedRootMeta.rootDescriptors)
        ? normalizedRootMeta.rootDescriptors
        : [];
    const descriptorBuckets = new Map();
    const usedDescriptorIndexes = new Set();
    const standardRoots = normalizedRootMeta && normalizedRootMeta.standardRoots && typeof normalizedRootMeta.standardRoots === 'object'
        ? normalizedRootMeta.standardRoots
        : {};

    rootDescriptors.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') return;
        const normalizedTitle = String(entry.sectionTitle || '').trim().toLowerCase().replace(/\s+/g, ' ').trim();
        if (!normalizedTitle) return;
        if (!descriptorBuckets.has(normalizedTitle)) {
            descriptorBuckets.set(normalizedTitle, []);
        }
        descriptorBuckets.get(normalizedTitle).push({ entry, index });
    });

    Object.keys(standardRoots).forEach((rootKey) => {
        const entry = standardRoots[rootKey];
        if (!entry || entry.present === false) return;
        const resolvedFolderType = __normalizeBookmarkFolderType(entry.folderType || __permanentRootKeyToFolderType(rootKey));
        const sectionTitle = String(entry.sectionTitle || '').trim();
        if (!sectionTitle) return;
        const normalizedTitle = sectionTitle.toLowerCase().replace(/\s+/g, ' ').trim();
        if (!normalizedTitle || sectionKeyMap.has(normalizedTitle)) return;
        sectionKeyMap.set(normalizedTitle, {
            rootKey,
            folderType: resolvedFolderType,
            syncing: __canPersistBookmarkRootSyncing(resolvedFolderType)
                ? __normalizeBookmarkRootSyncing(entry.syncing)
                : null
        });
    });

    const takeDescriptorEntry = (sectionTitle, index) => {
        const normalizedTitle = String(sectionTitle || '').trim().toLowerCase().replace(/\s+/g, ' ').trim();
        const bucket = normalizedTitle ? descriptorBuckets.get(normalizedTitle) : null;
        if (bucket && bucket.length) {
            while (bucket.length) {
                const next = bucket.shift();
                if (!next || usedDescriptorIndexes.has(next.index)) continue;
                usedDescriptorIndexes.add(next.index);
                return next.entry;
            }
        }
        if (index >= 0 && index < rootDescriptors.length && !usedDescriptorIndexes.has(index)) {
            usedDescriptorIndexes.add(index);
            return rootDescriptors[index];
        }
        return null;
    };

    const rootNodes = sections.map((section, index) => {
        const items = __parseMarkdownAuto(section.body || '');
        const children = __convertImportedTreeItemsToBookmarkSnapshotNodes(items);
        const sectionTitle = String(section.title || '').trim();
        const normalizedTitle = sectionTitle.toLowerCase().replace(/\s+/g, ' ').trim();
        const descriptorEntry = takeDescriptorEntry(sectionTitle, index);
        const metaEntry = descriptorEntry || (normalizedTitle ? sectionKeyMap.get(normalizedTitle) : null);
        const fallbackRootKey = metaEntry ? '' : __normalizePermanentRootTitleKey(sectionTitle);
        const folderType = __normalizeBookmarkFolderType(
            (metaEntry && metaEntry.folderType)
            || __permanentRootKeyToFolderType(metaEntry && metaEntry.rootKey)
            || __permanentRootKeyToFolderType(fallbackRootKey)
        );
        const syncing = __canPersistBookmarkRootSyncing(folderType)
            ? __normalizeBookmarkRootSyncing(metaEntry && metaEntry.syncing)
            : null;
        const rootNode = {
            title: sectionTitle || 'Bookmarks',
            children
        };
        if (folderType) rootNode.folderType = folderType;
        if (syncing !== null) rootNode.syncing = syncing;
        return rootNode;
    }).filter(Boolean);

    return [{
        title: '',
        children: rootNodes
    }];
}

function __rebuildPermanentTreeSnapshotFromSyncFolderFiles(folderFiles) {
    const files = folderFiles instanceof Map ? folderFiles : new Map();
    const fileLookupHelpers = __buildCanvasPackageFileLookupHelpers(files);
    const readFileTextByPath = fileLookupHelpers && typeof fileLookupHelpers.readFileTextByPath === 'function'
        ? fileLookupHelpers.readFileTextByPath
        : () => '';
    const permanentPathCandidates = [];
    const genericCandidates = [];

    for (const [name, bytes] of files.entries()) {
        const path = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/g, '').replace(/\/+/g, '/');
        if (!path || !/\.(md|json)$/i.test(path)) continue;
        if (!(bytes instanceof Uint8Array) || !bytes.length) continue;
        if (__isPermanentMarkdownPath(path)) {
            permanentPathCandidates.push({ path, bytes, sourcePriority: 0 });
            continue;
        }
        genericCandidates.push({ path, bytes, sourcePriority: 1 });
    }

    if (!permanentPathCandidates.length && !genericCandidates.length) {
        return null;
    }

    const isLikelyPermanentPayload = (parsedMarkdown, path = '') => {
        const jsonProtocol = parsedMarkdown && parsedMarkdown.jsonProtocol && typeof parsedMarkdown.jsonProtocol === 'object'
            ? parsedMarkdown.jsonProtocol
            : null;
        if (jsonProtocol && jsonProtocol.sectionType === 'permanent') return true;
        if (__isPermanentMarkdownPath(path)) return true;

        const rootMeta = parsedMarkdown && parsedMarkdown.rootMeta && typeof parsedMarkdown.rootMeta === 'object'
            ? parsedMarkdown.rootMeta
            : null;
        const hasRootMeta = !!(
            rootMeta
            && (
                (Array.isArray(rootMeta.rootDescriptors) && rootMeta.rootDescriptors.length > 0)
                || (rootMeta.standardRoots && typeof rootMeta.standardRoots === 'object' && Object.keys(rootMeta.standardRoots).length > 0)
            )
        );
        if (hasRootMeta) return true;

        const headerLine = String(parsedMarkdown && parsedMarkdown.headerLine || '').trim();
        const hasPermanentSlotHeader = /^#[A-Za-z]+(?:\s+|$)/.test(headerLine);
        const contentToParse = String(parsedMarkdown && parsedMarkdown.contentToParse || '');
        const hasSectionHeading = /^##\s+.+$/m.test(contentToParse);
        return hasPermanentSlotHeader && hasSectionHeading;
    };

    const decodeCandidates = (entries, options = {}) => {
        const decoded = [];
        const requireLikelyPermanent = !!(options && options.requireLikelyPermanent);
        entries
            .slice()
            .sort((left, right) => String(left.path || '').localeCompare(String(right.path || '')))
            .forEach((entry, index) => {
                try {
                    const fileText = new TextDecoder('utf-8').decode(entry.bytes);
                    const parsedMarkdown = __parseCanvasMarkdownPayload(fileText);
                    if (parsedMarkdown.jsonProtocol?.sectionType === 'temporary') return;
                    if (requireLikelyPermanent && !isLikelyPermanentPayload(parsedMarkdown, entry.path)) {
                        return;
                    }
                    decoded.push({
                        path: entry.path,
                        sourcePriority: Number(entry.sourcePriority) || 0,
                        slot: __resolvePermanentSectionSlotForImport(parsedMarkdown, entry.path, index + 1),
                        contentToParse: parsedMarkdown && typeof parsedMarkdown.contentToParse === 'string'
                            ? parsedMarkdown.contentToParse
                            : '',
                        rootMeta: parsedMarkdown && parsedMarkdown.rootMeta ? parsedMarkdown.rootMeta : null
                    });
                } catch (_) { }
            });
        return decoded;
    };

    let decodedCandidates = decodeCandidates(permanentPathCandidates, {
        requireLikelyPermanent: false
    });
    if (!decodedCandidates.length) {
        decodedCandidates = decodeCandidates(genericCandidates, {
            requireLikelyPermanent: true
        });
    }
    if (!decodedCandidates.length) {
        decodedCandidates = decodeCandidates(
            permanentPathCandidates.concat(genericCandidates),
            { requireLikelyPermanent: true }
        );
    }
    if (!decodedCandidates.length) {
        return null;
    }

    decodedCandidates = decodedCandidates
        .sort((left, right) => {
            const leftPriority = Number(left && left.sourcePriority) || 0;
            const rightPriority = Number(right && right.sourcePriority) || 0;
            if (leftPriority !== rightPriority) return leftPriority - rightPriority;
            const leftSlot = Number(left && left.slot) || Number.MAX_SAFE_INTEGER;
            const rightSlot = Number(right && right.slot) || Number.MAX_SAFE_INTEGER;
            if (leftSlot !== rightSlot) return leftSlot - rightSlot;
            return String(left && left.path || '').localeCompare(String(right && right.path || ''));
        });

    const tryBuildFromEntry = (entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const resolvedContentToParse = __resolveCanvasMarkdownEmbeddedContent(
            entry.contentToParse || '',
            entry.path || '',
            readFileTextByPath
        );
        const snapshotTree = __buildBookmarkTreeSnapshotFromPermanentMarkdown(resolvedContentToParse, entry.rootMeta || null);
        return snapshotTree || null;
    };

    for (const entry of decodedCandidates) {
        if (Number(entry.slot) !== 1) continue;
        const snapshotTree = tryBuildFromEntry(entry);
        if (snapshotTree) return snapshotTree;
    }

    for (const entry of decodedCandidates) {
        const snapshotTree = tryBuildFromEntry(entry);
        if (snapshotTree) return snapshotTree;
    }

    return null;
}

function __toUint8(text) {
    return new TextEncoder().encode(String(text || ''));
}

const __crc32Table = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function __crc32(bytes) {
    let crc = 0 ^ -1;
    for (let i = 0; i < bytes.length; i++) {
        crc = (crc >>> 8) ^ __crc32Table[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc ^ -1) >>> 0;
}

function __zipStore(files) {
    // files: Array<{ name: string, data: Uint8Array }>
    const parts = [];
    const central = [];
    let offset = 0;

    const writeU16 = (v) => {
        const b = new Uint8Array(2);
        new DataView(b.buffer).setUint16(0, v, true);
        return b;
    };
    const writeU32 = (v) => {
        const b = new Uint8Array(4);
        new DataView(b.buffer).setUint32(0, v >>> 0, true);
        return b;
    };

    const dosTime = 0;
    const dosDate = 0;
    const gpFlag = 0x0800; // UTF-8
    const method = 0; // store

    files.forEach((f) => {
        const name = String(f.name || '').replace(/^\/+/, '');
        const nameBytes = __toUint8(name);
        const data = f.data instanceof Uint8Array ? f.data : new Uint8Array();
        const crc = __crc32(data);

        const localHeader = [
            writeU32(0x04034b50),
            writeU16(20),
            writeU16(gpFlag),
            writeU16(method),
            writeU16(dosTime),
            writeU16(dosDate),
            writeU32(crc),
            writeU32(data.length),
            writeU32(data.length),
            writeU16(nameBytes.length),
            writeU16(0)
        ];
        parts.push(...localHeader, nameBytes, data);

        const centralHeader = [
            writeU32(0x02014b50),
            writeU16(0x031E),
            writeU16(20),
            writeU16(gpFlag),
            writeU16(method),
            writeU16(dosTime),
            writeU16(dosDate),
            writeU32(crc),
            writeU32(data.length),
            writeU32(data.length),
            writeU16(nameBytes.length),
            writeU16(0),
            writeU16(0),
            writeU16(0),
            writeU16(0),
            writeU32(0),
            writeU32(offset)
        ];
        central.push(...centralHeader, nameBytes);

        const localSize = localHeader.reduce((sum, b) => sum + b.length, 0) + nameBytes.length + data.length;
        offset += localSize;
    });

    const centralSize = central.reduce((sum, b) => sum + b.length, 0);
    const end = [
        writeU32(0x06054b50),
        writeU16(0),
        writeU16(0),
        writeU16(files.length),
        writeU16(files.length),
        writeU32(centralSize),
        writeU32(offset),
        writeU16(0)
    ];

    return new Blob([...parts, ...central, ...end], { type: 'application/zip' });
}

function __sanitizeFilename(name) {
    return (name || '').replace(/[<>:"/\\|?*#\x00-\x1F]/g, '_').replace(/^\.+/, '').trim() || 'Untitled';
}

function __getStableBuiltinBlankSectionFilename(nodeId) {
    const id = String(nodeId || '').trim();
    if (!id) return '';
    if (id === 'md-node-demo-bookmark-guide') return 'Canvas Basics';
    if (id === 'md-node-demo-shortcut-guide') return 'Quick Actions';
    if (id === 'md-node-demo-batch-feature') return 'Features';
    if (id === 'md-node-demo-open-source-guide') return 'Open Source';
    return '';
}

const __OBSIDIAN_SAFE_FILENAME_MAX_BYTES = 120;
const __OBSIDIAN_SAFE_FILENAME_MIN_BASE_BYTES = 24;

function __getUtf8ByteLength(text) {
    if (typeof TextEncoder === 'undefined') {
        return String(text || '').length;
    }
    try {
        return new TextEncoder().encode(String(text || '')).length;
    } catch (_) {
        return String(text || '').length;
    }
}

function __truncateUtf8ByBytes(text, maxBytes) {
    const input = String(text || '');
    if (!input || maxBytes <= 0) return '';
    if (typeof TextEncoder === 'undefined') {
        return input.slice(0, maxBytes);
    }
    try {
        const encoder = new TextEncoder();
        let bytes = 0;
        let output = '';
        for (const ch of input) {
            const size = encoder.encode(ch).length;
            if (bytes + size > maxBytes) break;
            output += ch;
            bytes += size;
        }
        return output;
    } catch (_) {
        return input.slice(0, maxBytes);
    }
}

function __hashFilenameSeed(seed) {
    const input = String(seed || '');
    let hash = 2166136261;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash.toString(36).slice(0, 8) || '0';
}

function __normalizeSafeFilenameStem(stem, fallback = 'Untitled') {
    const normalized = __sanitizeFilename(stem).replace(/[. ]+$/g, '').trim();
    if (normalized) return normalized;
    return __sanitizeFilename(fallback).replace(/[. ]+$/g, '').trim() || 'Untitled';
}

function __buildObsidianSafeFilenameStem(name, fallback = 'Untitled', uniqueSeed = '') {
    const base = __normalizeSafeFilenameStem(name, fallback);
    if (__getUtf8ByteLength(base) <= __OBSIDIAN_SAFE_FILENAME_MAX_BYTES) {
        return base;
    }

    const suffix = `_${__hashFilenameSeed(uniqueSeed || name || fallback || base)}`;
    const allowedBytes = Math.max(
        __OBSIDIAN_SAFE_FILENAME_MIN_BASE_BYTES,
        __OBSIDIAN_SAFE_FILENAME_MAX_BYTES - __getUtf8ByteLength(suffix)
    );
    const truncated = __normalizeSafeFilenameStem(__truncateUtf8ByBytes(base, allowedBytes), fallback);
    return `${truncated}${suffix}`;
}

function __appendObsidianFilenameSuffix(stem, uniqueSeed = 'dup') {
    const suffix = `_${__hashFilenameSeed(uniqueSeed)}`;
    const allowedBytes = Math.max(
        __OBSIDIAN_SAFE_FILENAME_MIN_BASE_BYTES,
        __OBSIDIAN_SAFE_FILENAME_MAX_BYTES - __getUtf8ByteLength(suffix)
    );
    const truncated = __normalizeSafeFilenameStem(__truncateUtf8ByBytes(stem, allowedBytes), stem);
    return `${truncated}${suffix}`;
}

function __resolveObsidianExportDataFileExtension(exportFormatInput = 'json') {
    return 'json';
}

function __getPermanentSectionDisplayTitle(isEn) {
    const titleEl = document.getElementById('permanentSectionTitle');
    const titleFromDom = titleEl ? String(titleEl.textContent || '').replace(/\u200B/g, '').trim() : '';
    return titleFromDom || (isEn ? 'Permanent Bookmarks' : '书签树 (永久栏目)');
}

function __buildPermanentSectionMarkdownRelativePath(permanentSlot, isEn, exportFormat = 'json') {
    const slot = __normalizePositiveInt(permanentSlot) || 1;
    const slotLabel = toAlphaLabel(slot) || 'A';
    const folder = isEn ? 'Permanent' : '永久栏目';
    const fixedBaseName = isEn
        ? `${slotLabel}-PermanentBookmarks`
        : `${slotLabel}书签树（永久栏目）`;
    const fileName = __sanitizeFilename(fixedBaseName);
    const fileExt = __resolveObsidianExportDataFileExtension(exportFormat);
    return `${folder}/${fileName}.${fileExt}`;
}

function __normalizeObsidianExportRoot(path, isEn, options = {}) {
    const allowEmpty = !!(options && options.allowEmpty);
    const fallback = isEn ? 'bookmark-canvas' : '书签画布';
    const normalized = String(path == null ? '' : path)
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
        .replace(/\/+/g, '/');
    const migrated = (normalized === 'bookmark-canvas-sync'
        || normalized === 'bookmark-canvas'
        || normalized === '书签画布同步'
        || normalized === '书签画布'
        || normalized === 'Bookmark Canvas')
        ? fallback
        : normalized;
    if (allowEmpty) return migrated;
    return migrated || fallback;
}

function __joinObsidianExportPath(root, rel) {
    const normalizedRoot = String(root || '').replace(/^\/+/, '').replace(/\/+$/, '');
    const normalizedRel = String(rel || '').replace(/^\/+/, '');
    return normalizedRoot ? `${normalizedRoot}/${normalizedRel}` : normalizedRel;
}

const CANVAS_NATIVE_TEXT_SUBTYPE = 'canvas-native-text';
const CANVAS_NATIVE_TEXT_SOURCE = 'obsidian-canvas-text';
const CANVAS_PLUGIN_MARKDOWN_SUBTYPE = 'canvas-markdown-blank';
const CANVAS_PLUGIN_MARKDOWN_SOURCE = 'bookmark-canvas-blank';

function __isCanvasNativeTextNode(node) {
    if (!node || typeof node !== 'object') return false;
    const kind = String(node.canvasTextKind || '').trim().toLowerCase();
    if (kind === 'blank') return false;
    if (kind === 'native') return true;
    const subtype = String(node.subtype || '').trim().toLowerCase();
    const source = String(node.source || '').trim().toLowerCase();
    const hasNativeMarker = subtype === CANVAS_NATIVE_TEXT_SUBTYPE || source === CANVAS_NATIVE_TEXT_SOURCE;
    if (!hasNativeMarker) return false;
    const id = String(node.id || '').trim().toLowerCase();
    if (id.startsWith('md-node-')) return false;
    return true;
}

function __isCanvasPluginMarkdownNode(node) {
    if (!node || typeof node !== 'object') return false;
    const kind = String(node.canvasTextKind || '').trim().toLowerCase();
    if (kind === 'blank') return true;
    const subtype = String(node.subtype || '').trim().toLowerCase();
    const source = String(node.source || '').trim().toLowerCase();
    return subtype === CANVAS_PLUGIN_MARKDOWN_SUBTYPE || source === CANVAS_PLUGIN_MARKDOWN_SOURCE;
}

function __resolveCanvasNativeTextNodeBody(node) {
    if (!node || typeof node !== 'object') return '';
    const directText = String(node.text == null ? '' : node.text);
    if (directText.length) return directText;
    const rawHtml = String(node.html == null ? '' : node.html).trim();
    if (!rawHtml) return '';
    try {
        const div = document.createElement('div');
        div.innerHTML = rawHtml;
        return String(div.innerText || div.textContent || '');
    } catch (_) {
        return '';
    }
}

function __detectCanvasMarkdownExportFormatFromContent(fileText) {
    const parsedMarkdown = __parseCanvasMarkdownPayload(fileText);
    if (parsedMarkdown && parsedMarkdown.jsonProtocol) {
        return 'json';
    }
    const formatHint = __normalizeCanvasObsidianExportFormat(parsedMarkdown && parsedMarkdown.exportFormatHint, '');
    if (formatHint) {
        return formatHint;
    }
    return '';
}

// Export package assembly and zip import helpers moved to import-export-transfer-feature.js

function __resetCanvasDomAndStateForImport() {
    const container = document.getElementById('canvasContent');
    if (container) {
        container.querySelectorAll('.temp-canvas-node, .md-canvas-node').forEach(el => {
            try { if (typeof __cleanupCanvasNodeTiptapInstances === 'function') __cleanupCanvasNodeTiptapInstances(el); } catch (_) { }
            try { el.remove(); } catch (_) { }
        });
    }
    CanvasState.tempSections = [];
    CanvasState.mdNodes = [];
    CanvasState.edges = [];
    CanvasState.tempSectionCounter = 0;
    CanvasState.tempItemCounter = 0;
    CanvasState.colorCursor = 0;
    CanvasState.tempSectionLastColor = getTempSectionDefaultColor();
    CanvasState.tempSectionPrevColor = null;
    CanvasState.mdNodeCounter = 0;
    CanvasState.edgeCounter = 0;
    CanvasState.selectedTempSectionId = null;
    CanvasState.selectedMdNodeId = null;
    CanvasState.selectedEdgeId = null;
    try { hideEdgeToolbar(); } catch (_) { }
    try { clearTempSelection(); } catch (_) { }
    try { clearMdSelection(); } catch (_) { }
}

function __applyImportedTempState(state) {
    if (!state || typeof state !== 'object') throw new Error('导入失败：状态文件无效');
    const normalizedState = __normalizeCanvasTempStateForRuntime(state);
    if (!normalizedState) throw new Error('导入失败：状态文件无效');

    CanvasState.tempSections = Array.isArray(normalizedState.sections) ? normalizedState.sections : [];
    CanvasState.tempSectionCounter = normalizedState.tempSectionCounter || CanvasState.tempSections.length;
    CanvasState.tempItemCounter = normalizedState.tempItemCounter || 0;
    CanvasState.colorCursor = normalizedState.colorCursor || 0;
    CanvasState.tempSectionLastColor = normalizedState.tempSectionLastColor || getTempSectionDefaultColor();
    CanvasState.tempSectionPrevColor = normalizedState.tempSectionPrevColor || null;
    CanvasState.mdNodes = Array.isArray(normalizedState.mdNodes) ? normalizedState.mdNodes : [];
    CanvasState.mdNodeCounter = normalizedState.mdNodeCounter || CanvasState.mdNodes.length || 0;
    CanvasState.edges = Array.isArray(normalizedState.edges) ? normalizedState.edges : [];
    CanvasState.edgeCounter = normalizedState.edgeCounter || CanvasState.edges.length || 0;

    // 区块休眠替代旧休眠：导入时不保留运行态 dormant 标记，避免“空白/隐藏栏目”
    try {
        (CanvasState.tempSections || []).forEach((s) => {
            if (!s || typeof s !== 'object') return;
            if ('dormant' in s) {
                try { delete s.dormant; } catch (_) { s.dormant = false; }
            }
        });
    } catch (_) { }

    const shouldRenderShellOnly = isCanvasVirtualizationEnabled() || isCanvasBlockDormancyEnabled();
    CanvasState.tempSections.forEach(section => {
        try { renderTempNode(section, shouldRenderShellOnly ? { skipTree: true } : {}); } catch (e) { console.warn('[Canvas] 渲染临时栏目失败:', e); }
    });
    CanvasState.mdNodes.forEach(node => {
        try { renderMdNode(node); } catch (e) { console.warn('[Canvas] 渲染空白栏目失败:', e); }
    });
    try { renderEdges(); } catch (_) { }

    try { refreshTempSectionCounters(); } catch (_) { }
    try { __refreshCanvasNodeCounters(); } catch (_) { }
    try { updateCanvasScrollBounds(); } catch (_) { }
    try { updateScrollbarThumbs(); } catch (_) { }
    try { scheduleDormancyUpdate(60); } catch (_) { }
}

function __alphaLabelToNumber(label) {
    const s = String(label || '').trim().toUpperCase();
    if (!s || !/^[A-Z]+$/.test(s)) return null;
    let num = 0;
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        // 'A' => 1 ... 'Z' => 26
        num = (num * 26) + (code - 64);
    }
    return num > 0 ? num : null;
}

function __parseTempSectionLabelAndTitleFromFilename(fileNameNoExt) {
    let name = String(fileNameNoExt || '').trim();
    // Safety check: Strip potential leading '#' if user manually added it or old version data
    if (name.startsWith('#')) name = name.substring(1).trim();

    // [Fix] Restore time format from sanitized filename (e.g. "12_30_45" -> "12:30:45")
    // Applies to basic HH_MM_SS or partial patterns if they look like timestamps
    const restoreTimeFormat = (str) => {
        if (!str) return str;
        return str.replace(/(\d{1,2})_(\d{2})_(\d{2})/g, '$1:$2:$3');
    };

    if (!name) return { label: null, title: '' };

    // Format A: "A-1 Title"
    const spaceMatch = name.match(/^([A-Za-z]+(?:-\d+)+)\s+(.+)$/);
    if (spaceMatch) {
        const label = spaceMatch[1].trim();
        const title = spaceMatch[2].trim();
        return { label: label || null, title: restoreTimeFormat(title) || name };
    }

    // Format B: "A-1" only
    const labelOnlyMatch = name.match(/^([A-Za-z]+(?:-\d+)+)$/);
    if (labelOnlyMatch) {
        const label = labelOnlyMatch[1].trim();
        return { label: label || null, title: '' };
    }

    return { label: null, title: restoreTimeFormat(name) };
}

function __normalizeTempSectionSourceKey(sourceRaw) {
    const source = String(sourceRaw || '').trim().toLowerCase();
    if (!source) return '';
    const normalized = source.replace(/[_\s]+/g, '-').replace(/-+/g, '-');

    if (SPECIAL_TEMP_SOURCE_SET.has(normalized)) return normalized;

    if (normalized === 'drop' || normalized === '拖入' || normalized === '拖放') return 'browser-drop';
    if (normalized === 'search' || normalized === '搜索' || normalized === 'search-results') return 'search-result';
    if (normalized === 'batch' || normalized === '批量') return 'batch';
    if (normalized === 'add' || normalized === 'quickadd' || normalized === '添加') return 'quick-add';
    if (normalized === 'import' || normalized === '导入') return 'file-import';
    if (normalized === 'import-file' || normalized === 'importfile' || normalized === '导入文件') return 'file-import';
    if (normalized === 'import-html' || normalized === 'html-bookmarks' || normalized === '导入html' || normalized === '导入html书签') return 'import-html-bookmarks';
    if (normalized === 'import-json' || normalized === 'json-bookmarks' || normalized === '导入json' || normalized === '导入json书签') return 'import-json-bookmarks';

    return normalized;
}

function __buildTempSectionMarkdownRelativePath(section, safeTitle, isEn, exportFormat = 'json') {
    const tempRoot = isEn ? 'Temporary' : '临时栏目';
    const fileExt = __resolveObsidianExportDataFileExtension(exportFormat);
    if (__isSpecialTempSection(section)) {
        const specialRoot = isEn ? 'Special temporary' : '特殊临时栏目';
        return `${tempRoot}/${specialRoot}/${safeTitle}.${fileExt}`;
    }
    const regularRoot = isEn ? 'General Chain' : '常规链式';
    return `${tempRoot}/${regularRoot}/${safeTitle}.${fileExt}`;
}

function __inferTempSectionSourceFromFilePath(filePath) {
    const normalizedPath = String(filePath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/g, '')
        .replace(/\/+$/g, '');
    if (!normalizedPath) return '';

    const segments = normalizedPath.split('/').filter(Boolean);
    if (!segments.length) return '';

    const tempRootIndex = segments.findIndex(seg => seg === 'Temporary' || seg === 'Temporary Sections' || seg === '临时栏目');
    if (tempRootIndex < 0) return '';

    const lv1 = segments[tempRootIndex + 1] || '';
    const lv2 = segments[tempRootIndex + 2] || '';
    const lv1Lower = lv1.toLowerCase();

    if (lv1Lower === 'general chain' || lv1Lower === 'regular' || lv1 === '常规链式' || lv1 === '普通临时栏目') return '';

    if (lv1Lower === 'special temporary' || lv1Lower === 'special' || lv1 === '特殊临时栏目') {
        const source = __normalizeTempSectionSourceKey(lv2);
        return SPECIAL_TEMP_SOURCE_SET.has(source) ? source : '';
    }

    if (segments.length >= tempRootIndex + 3) {
        const source = __normalizeTempSectionSourceKey(lv1);
        if (SPECIAL_TEMP_SOURCE_SET.has(source)) return source;
    }

    return '';
}

function __inferTempSectionKindFromFilePath(filePath) {
    const normalizedPath = String(filePath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/g, '')
        .replace(/\/+$/g, '');
    if (!normalizedPath) return '';

    const segments = normalizedPath.split('/').filter(Boolean);
    if (!segments.length) return '';

    const tempRootIndex = segments.findIndex(seg => seg === 'Temporary' || seg === 'Temporary Sections' || seg === '临时栏目');
    if (tempRootIndex < 0) return '';

    const lv1 = segments[tempRootIndex + 1] || '';
    const lv1Lower = lv1.toLowerCase();

    if (lv1Lower === 'general chain' || lv1Lower === 'regular' || lv1 === '常规链式' || lv1 === '普通临时栏目') return 'regular';
    if (lv1Lower === 'special temporary' || lv1Lower === 'special' || lv1 === '特殊临时栏目') return 'special';

    return '';
}

function __getSpecialTempSectionLabelBySource(sourceKey, isEn) {
    const source = __normalizeTempSectionSourceKey(sourceKey);
    if (!SPECIAL_TEMP_SOURCE_SET.has(source)) return '';

    const enMap = {
        'browser-drop': 'Drop',
        'search-result': 'Search',
        'batch': 'Batch',
        'quick-add': 'Add',
        'file-import': 'Import File',
        'import-html-bookmarks': 'Import HTML',
        'import-json-bookmarks': 'Import JSON'
    };
    const zhMap = {
        'browser-drop': '拖入',
        'search-result': '搜索',
        'batch': '批量',
        'quick-add': '添加',
        'file-import': '导入文件',
        'import-html-bookmarks': '导入HTML',
        'import-json-bookmarks': '导入JSON'
    };

    return isEn ? (enMap[source] || '') : (zhMap[source] || '');
}

function __parsePermanentSectionSlotFromHeaderLine(headerLine) {
    const header = String(headerLine || '').trim();
    if (!header) return null;
    const match = header.match(/^#([A-Za-z]+)(?:\s+|$)/);
    if (!match) return null;
    return __alphaLabelToNumber(match[1]) || null;
}

function __parsePermanentSectionSlotFromFilename(fileNameNoExt) {
    const name = String(fileNameNoExt || '').trim();
    if (!name) return null;

    let match = name.match(/^#([A-Za-z]+)(?:\s+|$)/);
    if (!match) match = name.match(/\(#([A-Za-z]+)\)/i);
    if (!match) match = name.match(/^([A-Za-z]{1,4})(?![A-Za-z])/);
    if (!match) return null;

    return __alphaLabelToNumber(match[1]) || null;
}

function __resolvePermanentSectionSlotForImport(parsedMarkdown, filePath, fallbackSlot = 1) {
    const headerSlot = __parsePermanentSectionSlotFromHeaderLine(parsedMarkdown && parsedMarkdown.headerLine);
    if (headerSlot) return headerSlot;

    const fileNameNoExt = String(filePath || '').split('/').pop().replace(/\.(md|json)$/i, '');
    const fileSlot = __parsePermanentSectionSlotFromFilename(fileNameNoExt);
    if (fileSlot) return fileSlot;

    const n = parseInt(fallbackSlot, 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
}

function __isPermanentMarkdownPath(path) {
    const normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) return false;
    // Only match directories. A temporary file can be named "[Snapshot] Permanent Sections …".
    return /(^|\/)(永久栏目|永久书签|Permanent(?:\s*Sections|\s*Bookmarks)?)\//i.test(normalized);
}

function __isExportedPermanentCanvasNode(node) {
    if (!node || typeof node !== 'object') return false;
    const nodeId = String(node.id || '').trim();
    if (!nodeId) return false;
    return nodeId === 'permanent-section' || nodeId.startsWith('permanent-section-copy-');
}

function __buildImportedTempSectionFromPermanentMarkdown(node, parsedMarkdown, descriptionHtml, contentToParse, isEn) {
    const jsonProtocol = parsedMarkdown && parsedMarkdown.jsonProtocol && parsedMarkdown.jsonProtocol.sectionType === 'permanent'
        ? parsedMarkdown.jsonProtocol
        : null;
    const headerLine = String(parsedMarkdown && parsedMarkdown.headerLine || '').trim();
    const fallbackTitle = String(node && node.file || '').split('/').pop().replace(/\.(md|json)$/i, '').trim();
    const title = String(
        (jsonProtocol && jsonProtocol.title)
        || headerLine
        || fallbackTitle
        || (isEn ? 'Temp Section' : '临时栏目')
    ).trim() || (isEn ? 'Temp Section' : '临时栏目');
    const snapshotLabel = isEn ? 'Import' : '导入';
    const protocolInput = {
        sectionMeta: {
            title,
            source: 'obsidian-permanent-reference',
            tempKind: 'special',
            label: snapshotLabel,
            isSnapshot: true,
            descriptionMd: String(
                (parsedMarkdown && typeof parsedMarkdown.descriptionMarkdown === 'string')
                    ? parsedMarkdown.descriptionMarkdown
                    : __htmlToMarkdown(descriptionHtml)
            )
        },
        items: __parseMarkdownAuto(contentToParse)
    };

    const restored = __buildRuntimeTempSectionFromProtocol(protocolInput, {
        sectionId: node.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        color: convertObsidianColor(node.color) || '#fb464c',
        isSnapshot: true
    });
    if (restored) return restored;

    return {
        id: node.id,
        title,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        color: convertObsidianColor(node.color) || '#fb464c',
        items: __parseMarkdownAuto(contentToParse),
        descriptionMd: String(
            (parsedMarkdown && typeof parsedMarkdown.descriptionMarkdown === 'string')
                ? parsedMarkdown.descriptionMarkdown
                : __htmlToMarkdown(descriptionHtml)
        ),
        source: 'obsidian-permanent-reference',
        isSnapshot: true,
        tempKind: 'special',
        label: snapshotLabel
    };
}

function __normalizeCanvasMarkdownPath(path) {
    return String(path || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/g, '')
        .replace(/\/+/g, '/')
        .replace(/\/+$/g, '');
}

function __buildCanvasMarkdownEmbedLookupCandidates(targetPath, currentFilePath = '') {
    const normalizedTarget = __normalizeCanvasMarkdownPath(targetPath).replace(/\.(md|json)$/i, '');
    if (!normalizedTarget) return [];

    const normalizedCurrentPath = __normalizeCanvasMarkdownPath(currentFilePath);
    const currentDir = normalizedCurrentPath.includes('/')
        ? normalizedCurrentPath.slice(0, normalizedCurrentPath.lastIndexOf('/'))
        : '';

    const candidates = [];
    const seen = new Set();

    const pushCandidate = (value) => {
        const normalized = __normalizeCanvasMarkdownPath(value);
        if (!normalized) return;

        if (!seen.has(normalized)) {
            seen.add(normalized);
            candidates.push(normalized);
        }

        const withMd = /\.(md|json)$/i.test(normalized) ? normalized : `${normalized}.md`;
        if (!seen.has(withMd)) {
            seen.add(withMd);
            candidates.push(withMd);
        }
        const withJson = /\.(md|json)$/i.test(normalized) ? normalized.replace(/\.md$/i, '.json') : `${normalized}.json`;
        if (!seen.has(withJson)) {
            seen.add(withJson);
            candidates.push(withJson);
        }
    };

    pushCandidate(normalizedTarget);
    if (currentDir) {
        pushCandidate(`${currentDir}/${normalizedTarget}`);
        const fileName = normalizedTarget.split('/').pop();
        if (fileName) {
            pushCandidate(`${currentDir}/${fileName}`);
        }
    }

    return candidates;
}

function __parseCanvasMarkdownEmbedReference(line) {
    const match = String(line || '').trim().match(/^!\[\[([^\]]+)\]\]$/);
    if (!match) return null;

    let inner = String(match[1] || '').trim();
    if (!inner) return null;

    const aliasIndex = inner.indexOf('|');
    if (aliasIndex >= 0) {
        inner = inner.slice(0, aliasIndex).trim();
    }
    if (!inner) return null;

    const hashIndex = inner.indexOf('#');
    const targetPath = hashIndex >= 0 ? inner.slice(0, hashIndex).trim() : inner;
    const sectionTitle = hashIndex >= 0 ? inner.slice(hashIndex + 1).trim() : '';
    if (!targetPath) return null;

    return {
        targetPath,
        sectionTitle
    };
}

function __normalizeCanvasMarkdownHeadingKey(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function __extractCanvasMarkdownSectionBody(markdownText, sectionTitle) {
    const body = String(markdownText || '').replace(/\r\n?/g, '\n');
    const targetKey = __normalizeCanvasMarkdownHeadingKey(sectionTitle);
    if (!body.trim() || !targetKey) return '';

    const lines = body.split('\n');
    const collected = [];
    let isInsideSection = false;
    let targetLevel = 0;

    for (const line of lines) {
        const headingMatch = String(line || '').match(/^(#{1,6})\s+(.+?)\s*$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const headingKey = __normalizeCanvasMarkdownHeadingKey(headingMatch[2]);

            if (!isInsideSection) {
                if (headingKey === targetKey) {
                    isInsideSection = true;
                    targetLevel = level;
                }
                continue;
            }

            if (level <= targetLevel) {
                break;
            }
        }

        if (isInsideSection) {
            collected.push(line);
        }
    }

    return isInsideSection ? collected.join('\n').trim() : '';
}

function __resolveCanvasMarkdownEmbeddedContent(contentToParse, currentFilePath, readFileTextByPath) {
    const body = String(contentToParse || '').replace(/\r\n?/g, '\n').trim();
    if (!body || typeof readFileTextByPath !== 'function') return body;

    const embedRefs = body
        .split('\n')
        .map(__parseCanvasMarkdownEmbedReference)
        .filter(Boolean);

    if (!embedRefs.length) {
        return body;
    }

    const resolvedLines = [];
    let resolvedCount = 0;

    embedRefs.forEach((embedRef) => {
        const targetFileText = readFileTextByPath(embedRef.targetPath, currentFilePath);
        if (!targetFileText) return;

        const parsedTarget = __parseCanvasMarkdownPayload(targetFileText);
        if (!embedRef.sectionTitle) {
            const targetBody = String(parsedTarget && parsedTarget.contentToParse || '').trim();
            if (!targetBody) return;
            resolvedLines.push(targetBody);
            resolvedLines.push('');
            resolvedCount += 1;
            return;
        }
        const sectionBody = __extractCanvasMarkdownSectionBody(
            parsedTarget && parsedTarget.contentToParse ? parsedTarget.contentToParse : '',
            embedRef.sectionTitle
        );
        if (!sectionBody) return;

        resolvedLines.push(`## ${embedRef.sectionTitle}`);
        resolvedLines.push(sectionBody);
        resolvedLines.push('');
        resolvedCount += 1;
    });

    if (!resolvedCount) {
        return body;
    }

    return resolvedLines.join('\n').trim();
}

function __buildCanvasPackageFileLookupHelpers(sourceFiles, packageLeaf = '') {
    const files = sourceFiles instanceof Map ? sourceFiles : new Map();
    const normalizePath = (value) => String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
    const normalizedLeaf = packageLeaf ? String(packageLeaf).trim() : '';
    const leaf = normalizedLeaf ? `${normalizedLeaf}/` : '';

    let entries;
    const findFileBytes = (relPath, exactOnly = false, kind = 'canvas file') => {
        const normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return null;
        if (files.has(normalizedRel)) return files.get(normalizedRel);
        if (!entries) entries = Array.from(files, ([key, value]) => [normalizePath(key), value]);
        const uniqueMatch = predicate => {
            let match = null;
            for (const entry of entries) {
                const [key, value] = entry;
                if (!predicate(key)) continue;
                // Folder drops index the same bytes both with and without the root directory.
                if (!match) { match = entry; continue; }
                const [otherKey, otherValue] = match;
                if (otherValue !== value || !(key === otherKey || key.endsWith('/' + otherKey) || otherKey.endsWith('/' + key))) {
                    throw new Error(`Ambiguous ${kind}: ${normalizedRel}`);
                }
            }
            return match ? match[1] : null;
        };
        const exact = uniqueMatch(key => key === normalizedRel);
        if (exact) return exact;
        if (exactOnly) return null;
        const leafIndex = leaf ? normalizedRel.indexOf(leaf) : -1;
        if (leafIndex >= 0) {
            const match = uniqueMatch(key => key.includes(leaf) && key.slice(key.indexOf(leaf)) === normalizedRel.slice(leafIndex));
            if (match) return match;
        }
        const suffix = uniqueMatch(key => key.endsWith(`/${normalizedRel}`))
            || uniqueMatch(key => normalizedRel.endsWith(`/${key}`));
        if (suffix) return suffix;
        // Legacy packages may rename only their top-level directory. Never pick
        // an arbitrary file when multiple candidates satisfy that fallback.
        const stripRoot = value => value.split('/').slice(1).join('/');
        const tail = stripRoot(normalizedRel);
        return tail.includes('/') ? uniqueMatch(key => stripRoot(key) === tail) : null;
    };

    const readFileTextByPath = (targetPath, currentFilePath = '') => {
        const candidates = __buildCanvasMarkdownEmbedLookupCandidates(targetPath, currentFilePath);
        for (const candidate of candidates) {
            const bytes = findFileBytes(candidate);
            if (!bytes) continue;
            try {
                return new TextDecoder('utf-8').decode(bytes);
            } catch (_) { }
        }
        return '';
    };

    return {
        findFileBytes,
        readFileTextByPath
    };
}

function __rebuildTempStateFromObsidianCanvasPackage(canvasData, sourceFiles, primaryState, options = {}) {
    const isEn = !!(options && options.isEn);
    const overwriteMode = !!(options && options.importMode === 'overwrite');
    const tempState = {
        sections: [],
        mdNodes: [],
        edges: [],
        tempSectionCounter: 0,
        mdNodeCounter: 0,
        edgeCounter: 0
    };
    const { findFileBytes, readFileTextByPath } = __buildCanvasPackageFileLookupHelpers(sourceFiles, options.packageLeaf);
    const nodes = Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes : [];
    const edges = Array.isArray(canvasData && canvasData.edges) ? canvasData.edges : [];
    const nodeIds = new Set();
    nodes.forEach((node) => {
        if (node.id && nodeIds.has(node.id)) throw new Error(`Duplicate canvas node ID: ${node.id}`);
        nodeIds.add(node.id);
        if (node.type === 'file' && !String(node.file || '').trim()) {
            throw new Error(`Invalid canvas file: ${node.id}`);
        }
        if (node.type === 'group') {
            const labelRaw = (typeof node.label === 'string') ? node.label : '';
            const convertedColor = convertObsidianColor(node.color);
            const isHex = convertedColor && convertedColor.startsWith('#');

            tempState.mdNodes.push({
                id: node.id,
                type: 'md',
                subtype: 'card-group',
                x: node.x,
                y: node.y,
                width: node.width,
                height: node.height,
                label: labelRaw || (isEn ? 'Card Group' : '卡片组'),
                color: null,
                colorHex: isHex ? convertedColor : null,
                pinned: false
            });
            return;
        }

        if (node.type === 'file' && node.file && /\.(md|json)$/i.test(String(node.file || ''))) {
            const fileBytes = findFileBytes(node.file);
            if (!fileBytes) throw new Error(`Missing canvas file: ${node.file}`);

            const fileText = new TextDecoder('utf-8').decode(fileBytes);
            const parsedMarkdown = __parseCanvasMarkdownPayload(fileText);
            // A missing section must never look like a deliberate deletion on overwrite.
            if (/\.json$/i.test(node.file) && !parsedMarkdown.jsonProtocol) {
                throw new Error(`Invalid canvas file: ${node.file}`);
            }
            const descriptionHtml = parsedMarkdown.descriptionHtml || '';
            const contentToParse = parsedMarkdown.contentToParse || '';
            const sectionType = parsedMarkdown.jsonProtocol?.sectionType;
            const isLivePermanentNode = __isExportedPermanentCanvasNode(node);
            const isPermanent = sectionType ? sectionType === 'permanent'
                : isLivePermanentNode || __isPermanentMarkdownPath(node.file);
            const isTempSection = sectionType ? sectionType === 'temporary'
                : /(^|\/)(Temporary|Temporary Sections|临时栏目)\//i.test(node.file);
            if (sectionType && isLivePermanentNode && !isPermanent) {
                throw new Error(`Invalid canvas file: ${node.file}`);
            }
            // Permanent content was already resolved (including copy dependencies)
            // by __buildImportedStorageFromCanvasPackage. Do not resolve anchors twice.
            if (isLivePermanentNode) return;

            if (isPermanent) {
                if (overwriteMode) {
                    return;
                }
                const resolvedContentToParse = __resolveCanvasMarkdownEmbeddedContent(contentToParse, node.file, readFileTextByPath);
                tempState.sections.push(
                    __buildImportedTempSectionFromPermanentMarkdown(node, parsedMarkdown, descriptionHtml, resolvedContentToParse, isEn)
                );
                return;
            }

            if (isTempSection) {
                tempState.sections.push(
                    __buildImportedTempSectionFromJsonMarkdown(node, parsedMarkdown, contentToParse, isEn)
                );
                return;
            }

            return;
        }

        if (node.type === 'text') {
            const convertedColor = convertObsidianColor(node.color);
            const isHex = convertedColor && convertedColor.startsWith('#');
            const isBlankCard = node.id && String(node.id).startsWith('md-node-');
            tempState.mdNodes.push({
                id: node.id,
                x: node.x,
                y: node.y,
                width: node.width,
                height: node.height,
                color: isHex ? null : node.color,
                colorHex: isHex ? convertedColor : null,
                text: String(node.text || ''),
                subtype: isBlankCard ? CANVAS_PLUGIN_MARKDOWN_SUBTYPE : CANVAS_NATIVE_TEXT_SUBTYPE,
                source: isBlankCard ? CANVAS_PLUGIN_MARKDOWN_SOURCE : CANVAS_NATIVE_TEXT_SOURCE,
                canvasTextKind: isBlankCard ? 'blank' : 'native'
            });
        }
    });

    tempState.edges = edges.map((edge) => {
        const convertedColor = convertObsidianColor(edge.color);
        const isHex = convertedColor && convertedColor.startsWith('#');
        return {
            id: edge.id,
            fromNode: edge.fromNode,
            toNode: edge.toNode,
            fromSide: edge.fromSide || '',
            toSide: edge.toSide || '',
            label: edge.label || '',
            direction: edge.toEnd === 'none' ? 'none' : (edge.fromEnd === 'arrow' ? 'both' : 'forward'),
            color: isHex ? null : edge.color,
            colorHex: isHex ? convertedColor : null
        };
    });

    return tempState;
}

// Canvas package file entry points moved to import-export-transfer-feature.js

function __normalizeImportFolderFilesMap(filesByPath) {
    const output = new Map();
    const normalizePath = (path) => String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');

    const assign = (path, value) => {
        const normalizedPath = normalizePath(path);
        if (!normalizedPath) return;

        let bytes = null;
        if (value instanceof Uint8Array) {
            bytes = value;
        } else if (value instanceof ArrayBuffer) {
            bytes = new Uint8Array(value);
        } else if (typeof value === 'string') {
            bytes = new TextEncoder().encode(value);
        } else if (value && typeof value === 'object') {
            if (value.bytes instanceof Uint8Array) {
                bytes = value.bytes;
            } else if (value.bytes instanceof ArrayBuffer) {
                bytes = new Uint8Array(value.bytes);
            } else if (typeof value.content === 'string') {
                bytes = new TextEncoder().encode(value.content);
            }
        }

        if (!bytes) return;
        output.set(normalizedPath, bytes);
    };

    if (filesByPath instanceof Map) {
        for (const [path, value] of filesByPath.entries()) {
            assign(path, value);
        }
        return output;
    }

    if (filesByPath && typeof filesByPath === 'object') {
        Object.keys(filesByPath).forEach((path) => assign(path, filesByPath[path]));
    }

    return output;
}

function __rebuildPermanentViewShellSnapshotFromSyncFolderFiles(filesByPath) {
    const normalizedFiles = __normalizeImportFolderFilesMap(filesByPath);
    const emptySnapshot = __normalizePermanentViewShellSnapshotProtocol({ version: 1, views: [] });
    if (!normalizedFiles.size) {
        return emptySnapshot;
    }

    const normalizePath = (path) => String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
    const findFileBytes = (relPath) => {
        const normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return null;
        if (normalizedFiles.has(normalizedRel)) return normalizedFiles.get(normalizedRel);

        let bestMatch = null;
        for (const [key, val] of normalizedFiles.entries()) {
            const normalizedKey = normalizePath(key);
            if (!normalizedKey) continue;
            if (normalizedKey.endsWith(normalizedRel)) {
                if (!bestMatch || normalizedKey.length < bestMatch.key.length) {
                    bestMatch = { key: normalizedKey, bytes: val };
                }
            }
        }
        if (bestMatch) return bestMatch.bytes;

        for (const [key, val] of normalizedFiles.entries()) {
            const normalizedKey = normalizePath(key);
            if (!normalizedKey) continue;
            if (normalizedKey.includes(normalizedRel)) return val;
        }
        return null;
    };

    const isPermanentMarkdownPath = (path) => {
        const normalized = normalizePath(path);
        if (!normalized) return false;
        if (/(^|\/)(永久栏目|Permanent)(\/|$)/i.test(normalized)) return true;
        if (/Permanent\s*Sections/i.test(normalized)) return true;
        if (/Permanent\s*Bookmarks/i.test(normalized)) return true;
        if (/(^|\/)永久书签(\/|$)/.test(normalized)) return true;
        return false;
    };

    let canvasData = null;
    for (const [key, bytes] of normalizedFiles.entries()) {
        const normalizedKey = normalizePath(key);
        if (!normalizedKey || !/\.canvas$/i.test(normalizedKey) || !bytes) continue;
        try {
            const text = new TextDecoder('utf-8').decode(bytes);
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.nodes)) {
                canvasData = parsed;
                break;
            }
        } catch (_) { }
    }
    if (!canvasData) {
        return emptySnapshot;
    }

    const toPx = (value) => {
        const n = parseFloat(String(value == null ? '' : value));
        if (!Number.isFinite(n)) return '';
        return `${Math.round(n)}px`;
    };

    const views = [];
    let permanentFallbackIndex = 0;
    const nodes = Array.isArray(canvasData.nodes) ? canvasData.nodes : [];

    nodes.forEach((node) => {
        if (!node || node.type !== 'file') return;
        const nodeId = String(node.id || '').trim();
        const filePath = String(node.file || '').trim();
        if (!nodeId || !filePath || !/\.(md|json)$/i.test(filePath)) return;
        if (!isPermanentMarkdownPath(filePath) || !__isExportedPermanentCanvasNode(node)) return;

        const fileBytes = findFileBytes(filePath);
        const fileText = fileBytes ? new TextDecoder('utf-8').decode(fileBytes) : '';
        const parsedMarkdown = __parseCanvasMarkdownPayload(fileText);
        permanentFallbackIndex += 1;
        const slot = __resolvePermanentSectionSlotForImport(parsedMarkdown, filePath, permanentFallbackIndex);
        const slotNumber = Number.isFinite(slot) && slot > 0 ? slot : 1;
        const rawDescSource = parsedMarkdown && typeof parsedMarkdown.descriptionMarkdown === 'string'
            ? parsedMarkdown.descriptionMarkdown
            : ((parsedMarkdown && typeof parsedMarkdown.descriptionHtml === 'string')
                ? __htmlToMarkdown(parsedMarkdown.descriptionHtml)
                : '');
        const descriptionMd = String(rawDescSource == null ? '' : rawDescSource);
        const cardState = {
            left: toPx(node.x),
            top: toPx(node.y),
            width: toPx(node.width),
            height: toPx(node.height)
        };

        if (nodeId === 'permanent-section' || slotNumber === 1) {
            views.push({
                copyId: null,
                descriptionMd,
                cardState
            });
            return;
        }

        const copyId = nodeId.startsWith('permanent-section-copy-')
            ? nodeId.slice('permanent-section-copy-'.length)
            : '';
        if (!copyId) return;

        views.push({
            copyId,
            displayIndex: Math.max(1, slotNumber - 1),
            descriptionMd,
            cardState
        });
    });

    return __normalizePermanentViewShellSnapshotProtocol({
        version: 1,
        views
    }, {
        preserveDescriptionRaw: true
    });
}

/**
 * 全局统一的画布导入物理落点计算引擎
 * 核心依据：当前画布视野的 panOffsetX, panOffsetY, zoom 以及可视窗口尺寸
 * 放置规则：
 * 1. 显式指定坐标（如右键菜单）优先并做就近微调避让；
 * 2. 默认以当前视野正中心为绝对第 1 候选点（无障碍时正正好好落在当前屏幕中央）；
 * 3. 视野中心有卡片时，在该障碍物的正右方（保持当前视野垂直居中对齐）排布，绝无负 Y 右上天花板偏移；
 * 4. 全要素实体（永久栏目本体、永久栏目副本、临时栏目、普通卡片、卡片组）与连线走廊防穿透避让；
 * 5. 若右侧排满则在下方顺延排布。
 * 
 * @param {number} targetWidth 目标元素宽度
 * @param {number} targetHeight 目标元素高度
 * @param {Object} [options] 额外配置
 * @returns {{ x: number, y: number, needsHigherZIndex: boolean }}
 */
function calculateUnifiedCanvasImportPlacement(targetWidth, targetHeight, options = {}) {
    const defaults = (typeof getTempSectionBaseSize === 'function')
        ? getTempSectionBaseSize()
        : { width: 360, height: 280 };
    const resolvedWidth = Number.isFinite(targetWidth) && targetWidth > 0 ? targetWidth : defaults.width;
    const resolvedHeight = Number.isFinite(targetHeight) && targetHeight > 0 ? targetHeight : defaults.height;

    // 0. 显式指定坐标处理（如右键菜单、光标位置），安全提取数值，避免 0 被当作假值转换为 NaN
    const explicitPos = (options && options.canvasPosition && typeof options.canvasPosition === 'object')
        ? options.canvasPosition
        : null;
    const getValidCoord = (pos, keys) => {
        if (!pos || typeof pos !== 'object') return null;
        for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(pos, k)) {
                const n = Number(pos[k]);
                if (Number.isFinite(n)) return n;
            }
        }
        return null;
    };
    const explicitLeft = getValidCoord(explicitPos, ['left', 'x']);
    const explicitTop = getValidCoord(explicitPos, ['top', 'y']);

    // 1. 获取画布视口三要素：panOffsetX, panOffsetY, zoom
    const zoom = (CanvasState && CanvasState.zoom && CanvasState.zoom > 0) ? CanvasState.zoom : 1;
    const panX = (CanvasState && Number.isFinite(CanvasState.panOffsetX)) ? CanvasState.panOffsetX : 0;
    const panY = (CanvasState && Number.isFinite(CanvasState.panOffsetY)) ? CanvasState.panOffsetY : 0;

    const workspace = document.getElementById('canvasWorkspace');
    const workspaceRect = workspace ? workspace.getBoundingClientRect() : {
        width: (typeof window !== 'undefined' ? window.innerWidth : 1200),
        height: (typeof window !== 'undefined' ? window.innerHeight : 800)
    };

    const viewportLeft = -panX / zoom;
    const viewportTop = -panY / zoom;
    const viewportW = (workspaceRect.width || 1200) / zoom;
    const viewportH = (workspaceRect.height || 800) / zoom;
    const viewportRight = viewportLeft + viewportW;
    const viewportBottom = viewportTop + viewportH;
    const viewportCenterX = viewportLeft + viewportW / 2;
    const viewportCenterY = viewportTop + viewportH / 2;

    // 2. 全要素障碍物收集（纯基于 CanvasState 内存状态，杜绝 DOM forced reflow，兼容休眠与虚拟化）
    const obstacles = [];
    const obstacleMap = new Map();

    // 2.1 主永久栏目
    try {
        const permSize = (typeof getPermanentSectionBaseSize === 'function') ? getPermanentSectionBaseSize() : { width: 600, height: 600 };
        const permPos = (CanvasState && CanvasState.permanentPosition) || {};
        const left = Number.isFinite(Number(permPos.left)) ? Number(permPos.left) : 0;
        const top = Number.isFinite(Number(permPos.top)) ? Number(permPos.top) : 0;
        const w = Number.isFinite(Number(permPos.width)) ? Number(permPos.width) : (permSize.width || 600);
        const h = Number.isFinite(Number(permPos.height)) ? Number(permPos.height) : (permSize.height || 600);
        const obs = { x: left, y: top, w, h, id: 'permanent-section' };
        obstacles.push(obs);
        obstacleMap.set('permanent-section', obs);
        obstacleMap.set('permanentSection', obs);
    } catch (_) { }

    // 2.2 永久栏目副本
    try {
        const copyStateById = CanvasState.permanentLayout && CanvasState.permanentLayout.copiesById && typeof CanvasState.permanentLayout.copiesById === 'object'
            ? CanvasState.permanentLayout.copiesById
            : {};
        const existingMeta = (typeof __readPermanentSectionCopies === 'function')
            ? ((__readPermanentSectionCopies() || []).filter(item => item && item.id))
            : [];
        const permSize = (typeof getPermanentSectionBaseSize === 'function') ? getPermanentSectionBaseSize() : { width: 600, height: 600 };
        existingMeta.forEach(meta => {
            const copyId = meta.id;
            const cardState = copyStateById[copyId] || {};
            const left = Number.isFinite(Number(cardState.left)) ? Number(cardState.left) : 0;
            const top = Number.isFinite(Number(cardState.top)) ? Number(cardState.top) : 0;
            const w = Number.isFinite(Number(cardState.width)) ? Number(cardState.width) : (permSize.width || 600);
            const h = Number.isFinite(Number(cardState.height)) ? Number(cardState.height) : (permSize.height || 600);
            const obs = { x: left, y: top, w, h, id: `permanent-copy-${copyId}` };
            obstacles.push(obs);
            obstacleMap.set(obs.id, obs);
            obstacleMap.set(`permanent-section-copy-${copyId}`, obs);
        });
    } catch (_) { }

    // 2.3 临时栏目卡片（纯内存状态，不读取 DOM 避免 Layout Thrashing）
    try {
        (Array.isArray(CanvasState.tempSections) ? CanvasState.tempSections : []).forEach(sec => {
            if (!sec || !sec.id) return;
            const x = Number.isFinite(Number(sec.x)) ? Number(sec.x) : 0;
            const y = Number.isFinite(Number(sec.y)) ? Number(sec.y) : 0;
            const baseSize = (typeof getTempSectionBaseSize === 'function') ? getTempSectionBaseSize(sec) : { width: 360, height: 280 };
            const w = Number.isFinite(Number(sec.width)) && Number(sec.width) > 0 ? Number(sec.width) : (baseSize.width || 360);
            const h = Number.isFinite(Number(sec.height)) && Number(sec.height) > 0 ? Number(sec.height) : (baseSize.height || 280);
            const obs = { x, y, w, h, id: sec.id };
            obstacles.push(obs);
            obstacleMap.set(sec.id, obs);
        });
    } catch (_) { }

    // 2.4 空白卡片、Markdown 卡片、已有卡片组（纯内存状态）
    try {
        (Array.isArray(CanvasState.mdNodes) ? CanvasState.mdNodes : []).forEach(node => {
            if (!node || !node.id) return;
            const x = Number.isFinite(Number(node.x)) ? Number(node.x) : 0;
            const y = Number.isFinite(Number(node.y)) ? Number(node.y) : 0;
            const w = Number.isFinite(Number(node.width)) && Number(node.width) > 0 ? Number(node.width) : 300;
            const h = Number.isFinite(Number(node.height)) && Number(node.height) > 0 ? Number(node.height) : 200;
            const obs = { x, y, w, h, id: node.id };
            obstacles.push(obs);
            obstacleMap.set(node.id, obs);
        });
    } catch (_) { }

    // 2.5 连线走廊（从对象边界起算，避免组对外连线误穿组内空地）
    const resolveEdgeEndpoint = (node, other, side) => {
        const cx = node.x + node.w / 2;
        const cy = node.y + node.h / 2;
        if (side === 'left') return { x: node.x, y: cy, nx: -1, ny: 0 };
        if (side === 'right') return { x: node.x + node.w, y: cy, nx: 1, ny: 0 };
        if (side === 'top') return { x: cx, y: node.y, nx: 0, ny: -1 };
        if (side === 'bottom') return { x: cx, y: node.y + node.h, nx: 0, ny: 1 };
        const dx = (other.x + other.w / 2) - cx;
        const dy = (other.y + other.h / 2) - cy;
        if (dx === 0 && dy === 0) return { x: cx, y: cy, nx: 0, ny: 0 };
        const halfW = node.w / 2;
        const halfH = node.h / 2;
        const tx = dx !== 0 ? halfW / Math.abs(dx) : Infinity;
        const ty = dy !== 0 ? halfH / Math.abs(dy) : Infinity;
        const t = Math.min(tx, ty);
        const len = Math.hypot(dx, dy) || 1;
        return { x: cx + dx * t, y: cy + dy * t, nx: dx / len, ny: dy / len };
    };
    const edgeSegments = [];
    try {
        (Array.isArray(CanvasState.edges) ? CanvasState.edges : []).forEach(edge => {
            if (!edge || !edge.fromNode || !edge.toNode) return;
            const from = obstacleMap.get(edge.fromNode);
            const to = obstacleMap.get(edge.toNode);
            if (from && to) {
                const start = resolveEdgeEndpoint(from, to, edge.fromSide);
                const end = resolveEdgeEndpoint(to, from, edge.toSide);
                edgeSegments.push({
                    x1: start.x,
                    y1: start.y,
                    nx1: start.nx,
                    ny1: start.ny,
                    x2: end.x,
                    y2: end.y,
                    nx2: end.nx,
                    ny2: end.ny,
                    fromNode: from.id,
                    toNode: to.id
                });
            }
        });
    } catch (_) { }

    const pad = Math.max(20, Math.round(24 / zoom));
    const worldPad = 24;
    const rectOverlaps = (ax, ay, aw, ah, bx, by, bw, bh, m = pad) => {
        if (![ax, ay, aw, ah, bx, by, bw, bh].every(v => typeof v === 'number' && Number.isFinite(v))) return false;
        return !(
            ax + aw + m <= bx ||
            bx + bw + m <= ax ||
            ay + ah + m <= by ||
            by + bh + m <= ay
        );
    };

    const lineIntersectsRect = (x1, y1, x2, y2, rx, ry, rw, rh, m = pad) => {
        const minX = rx - m, maxX = rx + rw + m;
        const minY = ry - m, maxY = ry + rh + m;
        if (Math.max(x1, x2) < minX || Math.min(x1, x2) > maxX ||
            Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) {
            return false;
        }
        if ((x1 >= minX && x1 <= maxX && y1 >= minY && y1 <= maxY) ||
            (x2 >= minX && x2 <= maxX && y2 >= minY && y2 <= maxY)) {
            return true;
        }
        const p = [ -(x2 - x1), x2 - x1, -(y2 - y1), y2 - y1 ];
        const q = [ x1 - minX, maxX - x1, y1 - minY, maxY - y1 ];
        let u1 = 0, u2 = 1;
        for (let i = 0; i < 4; i++) {
            if (p[i] === 0) {
                if (q[i] < 0) return false;
            } else {
                const t = q[i] / p[i];
                if (p[i] < 0) {
                    if (t > u2) return false;
                    if (t > u1) u1 = t;
                } else {
                    if (t < u1) return false;
                    if (t > u2) u2 = t;
                }
            }
        }
        return u1 <= u2;
    };

    const isBoxFree = (x, y, w, h, m = pad, checkEdges = true, edgeOptions = null) => {
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            if (rectOverlaps(x, y, w, h, obs.x, obs.y, obs.w, obs.h, m)) return false;
        }
        if (checkEdges) {
            const boundaryExclude = edgeOptions && edgeOptions.excludeBoundaryNodeIds instanceof Set
                ? edgeOptions.excludeBoundaryNodeIds
                : null;
            for (let i = 0; i < edgeSegments.length; i++) {
                const seg = edgeSegments[i];
                let { x1, y1, x2, y2 } = seg;
                if (boundaryExclude) {
                    // When placing inside a group, an external edge attached to the group's
                    // outer rim should not intrude into the group's interior through padding.
                    const push = m + 1;
                    const dx = x2 - x1;
                    const dy = y2 - y1;
                    const segLen = Math.hypot(dx, dy);
                    if (boundaryExclude.has(seg.fromNode) && segLen > 0) {
                        const dot = dx * (seg.nx1 || 0) + dy * (seg.ny1 || 0);
                        if (dot >= 0) {
                            if (segLen <= push) continue;
                            const step = push / segLen;
                            x1 += dx * step;
                            y1 += dy * step;
                        }
                    }
                    const rdx = x2 - x1;
                    const rdy = y2 - y1;
                    const rLen = Math.hypot(rdx, rdy);
                    if (boundaryExclude.has(seg.toNode) && rLen > 0) {
                        const dot = (-rdx) * (seg.nx2 || 0) + (-rdy) * (seg.ny2 || 0);
                        if (dot >= 0) {
                            if (rLen <= push) continue;
                            const step = push / rLen;
                            x2 -= rdx * step;
                            y2 -= rdy * step;
                        }
                    }
                }
                if (lineIntersectsRect(x1, y1, x2, y2, x, y, w, h, m)) return false;
            }
        }
        return true;
    };

    // CDP previews use the same live obstacle set, without the manual overlap fallback.
    if (options.inspectSpace) return {
        viewport: { x: viewportLeft, y: viewportTop, w: viewportW, h: viewportH },
        zoom, pad, worldPad, obstacles, obstacleMap, isBoxFree
    };

    // 显式指定坐标处理
    if (explicitLeft !== null && explicitTop !== null) {
        if (isBoxFree(explicitLeft, explicitTop, resolvedWidth, resolvedHeight)) {
            return { x: explicitLeft, y: explicitTop, needsHigherZIndex: true };
        }
        const offsets = [
            [0, 0], [40, 0], [0, 40], [-40, 0], [0, -40],
            [80, 0], [0, 80], [-80, 0], [0, -80],
            [120, 60], [-120, 60], [120, -60], [-120, -60]
        ];
        for (const [dx, dy] of offsets) {
            const cx = explicitLeft + dx / zoom;
            const cy = explicitTop + dy / zoom;
            if (isBoxFree(cx, cy, resolvedWidth, resolvedHeight)) {
                return { x: cx, y: cy, needsHigherZIndex: true };
            }
        }
        return { x: explicitLeft, y: explicitTop, needsHigherZIndex: true };
    }

    // 3. 常规导入：以【当前视野正中心】为第 1 候选点
    // 侧边栏/窄视口自适应：当视口宽度比导入内容还窄时，防止 centerBaseX 变成极大的负数
    let centerBaseX = viewportCenterX - resolvedWidth / 2;
    if (viewportW < resolvedWidth) {
        centerBaseX = viewportLeft + pad;
    }
    const centerBaseY = viewportCenterY - resolvedHeight / 2;

    if (isBoxFree(centerBaseX, centerBaseY, resolvedWidth, resolvedHeight)) {
        return { x: centerBaseX, y: centerBaseY, needsHigherZIndex: false };
    }

    // 4. 避让逻辑：视野中心有障碍物时，出现在对应障碍物的正右方（保持当前视野垂直居中对齐）
    let maxRightOfObstacles = centerBaseX + resolvedWidth;
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        const centerOverlap = rectOverlaps(centerBaseX, centerBaseY, resolvedWidth, resolvedHeight, obs.x, obs.y, obs.w, obs.h, 0);
        const verticalOverlap = !(obs.y + obs.h <= viewportTop || obs.y >= viewportBottom);
        if (centerOverlap || (verticalOverlap && obs.x >= viewportLeft && obs.x <= viewportRight)) {
            maxRightOfObstacles = Math.max(maxRightOfObstacles, obs.x + obs.w);
        }
    }

    const stepX = resolvedWidth + pad;
    const rightStart = Math.max(centerBaseX, maxRightOfObstacles) + pad;
    const yNudges = [0, 32 / zoom, -32 / zoom, 64 / zoom, -64 / zoom];

    // 两轮探测：第 1 轮严格避让卡片与连线；第 2 轮软化连线（防止跨屏长连线阻断全部 15 列候选点）
    for (const checkEdges of [true, false]) {
        for (let col = 0; col <= 14; col++) {
            const candX = rightStart + col * stepX;
            for (let n = 0; n < yNudges.length; n++) {
                const candY = centerBaseY + yNudges[n];
                if (n === 0 || (candY >= (viewportTop + pad) && (candY + resolvedHeight) <= (viewportBottom - pad))) {
                    if (isBoxFree(candX, candY, resolvedWidth, resolvedHeight, pad, checkEdges)) {
                        return { x: candX, y: candY, needsHigherZIndex: false };
                    }
                }
            }
        }
    }

    // 5. 若右侧极度拥挤，沿正下方（水平居中对齐）顺延排布
    let maxBottomOfObstacles = centerBaseY + resolvedHeight;
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (rectOverlaps(centerBaseX, centerBaseY, resolvedWidth, resolvedHeight, obs.x, obs.y, obs.w, obs.h, 0)) {
            maxBottomOfObstacles = Math.max(maxBottomOfObstacles, obs.y + obs.h);
        }
    }
    const bottomStart = Math.max(centerBaseY, maxBottomOfObstacles) + pad;
    const stepY = resolvedHeight + pad;
    for (const checkEdges of [true, false]) {
        for (let row = 0; row <= 8; row++) {
            const candY = bottomStart + row * stepY;
            if (isBoxFree(centerBaseX, candY, resolvedWidth, resolvedHeight, pad, checkEdges)) {
                return { x: centerBaseX, y: candY, needsHigherZIndex: false };
            }
        }
    }

    // 保底：正右方首位
    return { x: rightStart, y: centerBaseY, needsHigherZIndex: true };
}

if (typeof window !== 'undefined') {
    window.calculateUnifiedCanvasImportPlacement = calculateUnifiedCanvasImportPlacement;
}

/**
 * 使用官方右键菜单与目录树统一的“定位并放大 (fit)”引擎
 * 对齐右键菜单与侧边栏定位标准，取代旧的手写平移缩放逻辑
 * @param {Object} options
 * @param {string} [options.type] - 'card-group' | 'temp-section' | 'element'
 * @param {string} [options.id] - 节点 ID 或 sectionId
 * @param {HTMLElement} [options.element] - DOM 元素
 * @param {string|number} [options.zoom] - 默认 'fit'
 * @returns {boolean}
 */
function locateCanvasImportResult(options = {}) {
    const { type, id, element, zoom = 'fit' } = options;
    const performLocate = () => {
        try {
            const module = (typeof window !== 'undefined' && window.CanvasModule) || {};
            const directory = (typeof window !== 'undefined' && window.CanvasSidebarDirectory) || {};

            // 1. 卡片组：优先调用目录树/右键菜单统一的 locateCardGroup
            if (type === 'card-group' || (id && String(id).startsWith('card-group'))) {
                if (id && typeof directory.locateCardGroup === 'function') {
                    const ok = directory.locateCardGroup(id, zoom);
                    if (ok) return true;
                }
                const el = element || (id ? document.getElementById(id) : null);
                if (el && typeof module.locateElement === 'function') {
                    module.locateElement(el, zoom);
                    return true;
                }
            }

            // 2. 临时栏目卡片：优先调用右键菜单同款 locateSection 或 locateElement
            if (type === 'temp-section' || (id && String(id).startsWith('temp-'))) {
                if (id && typeof module.locateSection === 'function') {
                    module.locateSection(id, zoom);
                    return true;
                }
                const el = element || (id ? (document.getElementById(id) || document.querySelector(`[data-section-id="${CSS.escape(id)}"]`)) : null);
                if (el && typeof module.locateElement === 'function') {
                    module.locateElement(el, zoom);
                    return true;
                }
            }

            // 3. 通用元素定位（右键菜单同款 locateElement）
            const el = element || (id ? document.getElementById(id) : null);
            if (el && typeof module.locateElement === 'function') {
                module.locateElement(el, zoom);
                return true;
            }
        } catch (e) {
            console.warn('[Canvas] locateCanvasImportResult error:', e);
        }
        return false;
    };

    let immediateOk = performLocate();
    // 仅当首轮定位未命中（DOM 尚未完成挂载）时，才做轻微延时复验，避免已定位状态下的双重计算
    if (!immediateOk && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
            performLocate();
        });
    }
    return immediateOk;
}

if (typeof window !== 'undefined') {
    window.locateCanvasImportResult = locateCanvasImportResult;
}

// Runtime objects are inserted before saving because the manifest is built from CanvasState.
// Keep unrelated edits intact when either the delta or its full-save fallback fails.
async function __persistCanvasImport(sections, mdNodes = [], edges = []) {
    const options = { immediate: true, skipValidation: true };
    try {
        let saved;
        if (sections.length && typeof saveCanvasSectionDelta === 'function') {
            saved = await saveCanvasSectionDelta({ upsertSections: sections }, options);
        } else if (!sections.length && typeof saveCanvasManifestOnly === 'function') {
            saved = await saveCanvasManifestOnly(options);
        } else {
            saved = await saveTempNodes(options);
        }
        if (saved) return saved;
    } catch (error) {
        console.error('[Canvas] Import save failed', error);
    }

    const discard = (list, added) => {
        if (!added.length) return;
        const batch = new Set(added);
        for (let i = list.length - 1; i >= 0; i--) {
            if (batch.has(list[i])) list.splice(i, 1);
        }
    };
    discard(CanvasState.tempSections, sections);
    discard(CanvasState.mdNodes, mdNodes);
    discard(CanvasState.edges, edges);
    for (const node of [...sections, ...mdNodes]) document.getElementById(node.id)?.remove();
    const { isEn } = __getLang();
    throw new Error(isEn ? 'Could not save the import. Please try again.' : '未能保存导入内容，请重试。');
}

/**
 * 沙箱导入核心处理逻辑
 * 被 importCanvasPackageZip 和 importCanvasPackageFolder 共同使用
 * @param {Object} tempState - 临时栏目状态数据
 * @param {Object} storage - 存储数据（滚动位置等）
 * @param {Object} primaryState - 原始状态对象（用于获取书签树快照等）
 * @param {string} [importFileName] - 导入的文件名
 * @param {Object} [importMeta] - 审计上下文（source/trigger）
 */
async function __processImportedPackage(tempState, storage, primaryState, importFileName = '', importMeta = null, importOptions = {}) {
    const { isEn } = __getLang();
    const importMode = __getCanvasImportRuntimeMode();
    const normalizedImportMeta = (importMeta && typeof importMeta === 'object') ? importMeta : {};
    const normalizedImportOptions = (importOptions && typeof importOptions === 'object') ? importOptions : {};
    const deferRuntimeRender = normalizedImportOptions.deferRuntimeRender === true
        || normalizedImportOptions.willReloadAfterImport === true;
    try {
        if (!normalizedImportOptions.prepareOnly && __isCanonicalImportShadowAuditEnabled()) {
            __runCanonicalImportShadowAudit('manual-import', tempState, storage, primaryState, {
                source: (typeof normalizedImportMeta.source === 'string' && normalizedImportMeta.source.trim())
                    ? normalizedImportMeta.source.trim()
                    : 'unknown',
                trigger: (typeof normalizedImportMeta.trigger === 'string' && normalizedImportMeta.trigger.trim())
                    ? normalizedImportMeta.trigger.trim()
                    : 'manual-import'
            });
        }
    } catch (_) { }

    // 不再覆盖localStorage，而是直接进行沙箱导入
    // localStorage.setItem(TEMP_SECTION_STORAGE_KEY, JSON.stringify(tempState));

    // 1. Conflict Resolution & ID Remapping
    // We must remap ALL IDs in the imported state to prevent collision with existing nodes.
    // Also converts the imported "permanent-section" into a "Snapshot Temp Section".
    const { remappedNodes, remappedEdges, idMap } = __remapImportedData(tempState, storage, primaryState);
    // 2. Calculate Bounding Box of the imported batch
    const bounds = __calculateNodesBoundingBox(remappedNodes);
    const requestedCanvasPosition = (() => {
        const source = normalizedImportMeta && normalizedImportMeta.canvasPosition && typeof normalizedImportMeta.canvasPosition === 'object'
            ? normalizedImportMeta.canvasPosition
            : null;
        if (!source) return null;
        const left = Number(Object.prototype.hasOwnProperty.call(source, 'left') ? source.left : source.x);
        const top = Number(Object.prototype.hasOwnProperty.call(source, 'top') ? source.top : source.y);
        if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
        return { left, top };
    })();

    // 3. Find "Empty Space" near current viewport (guarantee non-overlap)
    const workspace = document.getElementById('canvasWorkspace');
    const workspaceRect = workspace ? workspace.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
    const zoom = (CanvasState.zoom && CanvasState.zoom > 0) ? CanvasState.zoom : 1;
    const panX = CanvasState.panOffsetX || 0;
    const panY = CanvasState.panOffsetY || 0;

    // 4. Create the "Group Container"
    const PADDING = 60;
    // 使用传入的文件名作为标题
    const rawImportLabel = (typeof importFileName === 'string' && importFileName.trim())
        ? importFileName.trim().replace(/^📦\s*/, '')
        : '';
    const containerLabel = rawImportLabel || (isEn
        ? `Imported Package(${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()})`
        : `导入的包(${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()})`);

    const getRuntimeRect = (node) => {
        if (!node) return null;
        const x = Number(node.x);
        const y = Number(node.y);
        const w = Number(node.width) || 300;
        const h = Number(node.height) || 300;
        if (![x, y, w, h].every(v => Number.isFinite(v))) return null;
        return { x, y, w, h };
    };
    const rectFullyInside = (inner, outer, margin = 0) => {
        if (!inner || !outer) return false;
        const m = Number.isFinite(Number(margin)) ? Number(margin) : 0;
        return (
            inner.x >= outer.x + m &&
            inner.y >= outer.y + m &&
            inner.x + inner.w <= outer.x + outer.w - m &&
            inner.y + inner.h <= outer.y + outer.h - m
        );
    };
    const explicitContainerGroup = (() => {
        const mdNodes = Array.isArray(remappedNodes.mdNodes) ? remappedNodes.mdNodes : [];
        const groups = mdNodes.filter((node) => node && node.subtype === 'card-group');
        if (!groups.length) return null;
        const tempSections = Array.isArray(remappedNodes.tempSections) ? remappedNodes.tempSections : [];
        const candidates = groups.filter((group) => {
            const groupRect = getRuntimeRect(group);
            if (!groupRect) return false;
            const children = [
                ...tempSections,
                ...mdNodes.filter((node) => node && node.id !== group.id)
            ];
            return children.every((node) => rectFullyInside(getRuntimeRect(node), groupRect, 0));
        });
        if (!candidates.length) return null;
        candidates.sort((a, b) => {
            const ar = getRuntimeRect(a);
            const br = getRuntimeRect(b);
            const aa = ar ? ar.w * ar.h : 0;
            const ba = br ? br.w * br.h : 0;
            return ba - aa;
        });
        return candidates[0] || null;
    })();
    const useExplicitContainerGroup = !!explicitContainerGroup;
    const explicitContainerRect = useExplicitContainerGroup ? getRuntimeRect(explicitContainerGroup) : null;
    const containerWidth = useExplicitContainerGroup && explicitContainerRect
        ? explicitContainerRect.w
        : bounds.width + (PADDING * 2);
    const containerHeight = useExplicitContainerGroup && explicitContainerRect
        ? explicitContainerRect.h
        : bounds.height + (PADDING * 2);

    // 3. 计算物理落点（调用全局统一的智能寻位避让引擎：首选当前视野正中心，避让时正右方排布）
    const bestPlacement = normalizedImportOptions.prepareOnly ? { x: 0, y: 0 } : calculateUnifiedCanvasImportPlacement(containerWidth, containerHeight, {
        canvasPosition: requestedCanvasPosition
    });
    const containerX = (bestPlacement && Number.isFinite(bestPlacement.x)) ? bestPlacement.x : 0;
    const containerY = (bestPlacement && Number.isFinite(bestPlacement.y)) ? bestPlacement.y : 0;
    const targetBoundsMinX = containerX + (useExplicitContainerGroup ? 0 : PADDING);
    const targetBoundsMinY = containerY + (useExplicitContainerGroup ? 0 : PADDING);

    // Calculate offset to move the batch near the viewport
    const offsetX = targetBoundsMinX - bounds.minX;
    const offsetY = targetBoundsMinY - bounds.minY;

    const containerNode = useExplicitContainerGroup
        ? explicitContainerGroup
        : {
            id: __createImportIdentities({
                tempSections: [...CanvasState.tempSections, ...remappedNodes.tempSections],
                mdNodes: [...CanvasState.mdNodes, ...remappedNodes.mdNodes],
                edges: [...CanvasState.edges, ...remappedEdges]
            }).id('card-group-'),
            type: 'md',
            subtype: 'card-group',
            x: (targetBoundsMinX - PADDING),
            y: (targetBoundsMinY - PADDING),
            width: containerWidth,
            height: containerHeight,
            label: containerLabel,
            color: null,
            pinned: false
        };

    // 5. Apply Offset to all imported nodes
    remappedNodes.tempSections.forEach(s => { s.x += offsetX; s.y += offsetY; });
    remappedNodes.mdNodes.forEach(n => { n.x += offsetX; n.y += offsetY; });
    // 临时导入沙箱模式已下线：导入内容一律作为正式内容处理并持久化。

    if (normalizedImportOptions.prepareOnly) {
        // Keep edge IDs out of the node lookup during endpoint remapping.
        if ((tempState.edges || []).length !== remappedEdges.length) throw new Error('Missing edge endpoints');
        remappedEdges.forEach((edge, i) => idMap.set(tempState.edges[i].id, edge.id));
        return {
            primary: containerNode, sections: remappedNodes.tempSections,
            nodes: useExplicitContainerGroup ? remappedNodes.mdNodes : [containerNode, ...remappedNodes.mdNodes],
            edges: remappedEdges, idMap: Object.fromEntries(idMap)
        };
    }

    // 6. Merge into CanvasState
    CanvasState.tempSections.push(...remappedNodes.tempSections);
    // Put generated container FIRST so it renders at the bottom (DOM order).
    // If the imported package already contains one real JsonCanvas group wrapping all members,
    // reuse that group instead of creating a second wrapper.
    if (!useExplicitContainerGroup) {
        CanvasState.mdNodes.unshift(containerNode);
    }
    CanvasState.mdNodes.push(...remappedNodes.mdNodes);
    CanvasState.edges.push(...remappedEdges);

    const persistResult = await __persistCanvasImport(
        remappedNodes.tempSections,
        useExplicitContainerGroup ? remappedNodes.mdNodes : [containerNode, ...remappedNodes.mdNodes],
        remappedEdges
    );

    // 只渲染本次导入新增的节点（避免每次导入都重建全量 DOM）。
    // GitHub pull 等导入完成后会刷新页面的路径，不在刷新前做这批 DOM 重画。
    if (!deferRuntimeRender) {
        const useVirtual = isCanvasVirtualizationEnabled();
        remappedNodes.tempSections.forEach(s => {
            try { renderTempNode(s, useVirtual ? { skipTree: true } : {}); } catch (_) { }
        });
        if (!useExplicitContainerGroup) {
            try { renderMdNode(containerNode); } catch (_) { }
        }
        remappedNodes.mdNodes.forEach(n => {
            try { renderMdNode(n); } catch (_) { }
        });
    }

    if (deferRuntimeRender) {
        if (normalizedImportOptions.willReloadAfterImport === true) {
            try {
                localStorage.setItem('bcs:post-reload-locate', JSON.stringify({
                    target: 'snapshot-card-group',
                    reason: 'snapshot-import',
                    nodeId: String(containerNode && containerNode.id || ''),
                    title: String(containerNode && containerNode.label || ''),
                    rect: {
                        x: Number(containerNode && containerNode.x) || 0,
                        y: Number(containerNode && containerNode.y) || 0,
                        w: Number(containerNode && containerNode.width) || 1,
                        h: Number(containerNode && containerNode.height) || 1
                    },
                    requestedAt: Date.now()
                }));
            } catch (_) { }
        }
        // 保留快照导入后的镜头定位，但不做边、bounds、metadata 等刷新前可丢弃的 UI 工作。
        try {
            const cx = containerNode.x + containerNode.width / 2;
            const cy = containerNode.y + containerNode.height / 2;
            const ws = document.getElementById('canvasWorkspace') || document.querySelector('.canvas-workspace');
            const viewW = (ws && ws.clientWidth > 50) ? ws.clientWidth : (window.innerWidth || 1200);
            const viewH = (ws && ws.clientHeight > 50) ? ws.clientHeight : (window.innerHeight || 800);
            const fitZoom = Math.min(1, (viewW - 100) / (containerNode.width || 1));
            const z = Math.max(0.2, Math.min(1, fitZoom));
            if (typeof setCanvasZoom === 'function') {
                setCanvasZoom(z, null, null, { recomputeBounds: false });
            }
            CanvasState.panOffsetX = (viewW / 2) - (cx * z);
            CanvasState.panOffsetY = (viewH / 2) - (cy * z);
            if (typeof applyPanOffset === 'function') applyPanOffset();
            if (typeof savePanOffsetThrottled === 'function') savePanOffsetThrottled();
        } catch (_) { }
        __setCanvasImportRuntimeMode('permanent');
        return persistResult;
    }

    // 边：大数据/极限模式下延后或跳过，优先保证交互流畅
    try { scheduleEdgesRender(); } catch (_) { }
    try { scheduleBoundsUpdate(); } catch (_) { }

    // 9. 使用官方成熟的卡片组定位与自适应放大引擎（对齐右键菜单与目录树标准）
    try {
        locateCanvasImportResult({
            type: 'card-group',
            id: containerNode.id,
            element: document.getElementById(containerNode.id),
            zoom: 'fit'
        });
    } catch (locErr) {
        console.warn('[Snapshot Import] locateCanvasImportResult fallback:', locErr);
        try {
            const groupEl = document.getElementById(containerNode.id);
            if (groupEl && typeof window.CanvasModule !== 'undefined' && typeof window.CanvasModule.locateElement === 'function') {
                window.CanvasModule.locateElement(groupEl, 'fit');
            }
        } catch (_) { }
    }
    // 导入后按需加载一次（只加载视口附近少量栏目）
    try { scheduleCanvasVirtualizationUpdate(60); } catch (_) { }

    // Snapshot-package import appends new sections/nodes in-place (no full overwrite teardown).
    // Metadata UI uses cached indexes + marker injection, so trigger a lightweight refresh pass here.
    try {
        const refreshAllMetadataMarkers = () => {
            try {
                if (typeof window !== 'undefined' && typeof window.__refreshAllTagDots === 'function') {
                    window.__refreshAllTagDots();
                }
            } catch (_) { }
            try {
                if (typeof window !== 'undefined' && typeof window.__refreshAllNoteMarkers === 'function') {
                    window.__refreshAllNoteMarkers();
                }
            } catch (_) { }
            try {
                if (typeof window !== 'undefined' && typeof window.invalidateCanvasNoteSearchCaches === 'function') {
                    window.invalidateCanvasNoteSearchCaches();
                }
            } catch (_) { }
        };
        const preloaders = [];
        if (typeof window !== 'undefined' && window.TagSystem && typeof window.TagSystem.ensurePermTagsLoaded === 'function') {
            preloaders.push(window.TagSystem.ensurePermTagsLoaded(true));
        }
        if (typeof window !== 'undefined' && window.NoteSystem && typeof window.NoteSystem.ensurePermNotesLoaded === 'function') {
            preloaders.push(window.NoteSystem.ensurePermNotesLoaded(true));
        }
        if (preloaders.length) {
            Promise.allSettled(preloaders).then(refreshAllMetadataMarkers).catch(refreshAllMetadataMarkers);
        } else {
            refreshAllMetadataMarkers();
        }
    } catch (_) { }

    // 原地挂载后刷新左侧目录树，确保新增的卡片组和栏目立即可见
    try {
        if (typeof window !== 'undefined' && window.CanvasSidebarDirectory && typeof window.CanvasSidebarDirectory.refresh === 'function') {
            window.CanvasSidebarDirectory.refresh({ force: true });
        }
    } catch (_) { }

    // 标记搜索索引脏，以便闲时增量更新
    try {
        if (typeof window !== 'undefined' && window.SearchIndexManager && typeof window.SearchIndexManager.markDirty === 'function') {
            window.SearchIndexManager.markDirty({ full: true });
        }
    } catch (_) { }

    __setCanvasImportRuntimeMode('permanent');
    return persistResult;
}

/**
 * 5.1 数据结构适配器 (Adapter Layer)
 * 将 chrome.bookmarks.getTree 返回的数据结构转换为 Canvas 内部的 TempSection items 格式
 * @param {Array} chromeTree - Chrome 书签树 (chrome.bookmarks.getTree 返回值)
 * @returns {Array} Canvas items 格式
 */
function __adaptChromeTreeToCanvasItems(chromeTree, options = {}) {
    if (!chromeTree || !Array.isArray(chromeTree)) return [];
    const tagsBySyncId = options && options.tagsBySyncId instanceof Map
        ? options.tagsBySyncId
        : null;
    const notesBySyncId = options && options.notesBySyncId instanceof Map
        ? options.notesBySyncId
        : null;

    const convertNode = (node) => {
        if (!node) return null;
        const nodeId = String(node.id || '').trim();
        const inlineTags = __normalizeTagArrayInput(Array.isArray(node.tags) ? node.tags : []);
        const mappedTags = (!inlineTags.length && tagsBySyncId && nodeId)
            ? __normalizeTagArrayInput(tagsBySyncId.get(nodeId))
            : [];
        const resolvedTags = inlineTags.length ? inlineTags : mappedTags;
        const inlineNoteMeta = __normalizeNoteMetaInput(node.note, node.noteColor);
        const mappedNoteMeta = (!inlineNoteMeta.note && notesBySyncId && nodeId)
            ? __normalizeNoteMetaValue(notesBySyncId.get(nodeId))
            : { note: '', color: __NOTE_COLOR_DEFAULT };
        const resolvedNoteMeta = inlineNoteMeta.note ? inlineNoteMeta : mappedNoteMeta;

        // 书签
        if (node.url) {
            const out = {
                id: options.preserveIds && nodeId ? nodeId : __generateTempId(),
                type: 'bookmark',
                title: node.title || node.name || node.url,
                url: node.url
            };
            if (resolvedNoteMeta.note) {
                out.note = resolvedNoteMeta.note;
                out.noteColor = resolvedNoteMeta.color;
            }
            if (resolvedTags.length) out.tags = resolvedTags;
            return out;
        }

        // 文件夹
        const children = Array.isArray(node.children)
            ? node.children.map(convertNode).filter(Boolean)
            : [];

        const out = {
            id: options.preserveIds && nodeId ? nodeId : __generateTempId(),
            type: 'folder',
            title: node.title || node.name || 'Folder',
            children: children
        };
        if (resolvedNoteMeta.note) {
            out.note = resolvedNoteMeta.note;
            out.noteColor = resolvedNoteMeta.color;
        }
        if (resolvedTags.length) out.tags = resolvedTags;
        return out;
    };

    // Chrome 书签树的根节点结构：[{ id: "0", children: [书签栏, 其他书签, ...] }]
    const root = chromeTree[0];
    if (!root || !Array.isArray(root.children)) return [];

    // 返回根节点下的所有子节点（书签栏、其他书签等）
    return root.children.map(convertNode).filter(Boolean);
}

// Reserve live and pending IDs together, before any imported card is mounted.
function __createImportIdentities(state = {}) {
    const used = new Set();
    const collect = node => {
        if (!node) return;
        if (node.id) used.add(String(node.id));
        if (node.lineageScope) used.add(String(node.lineageScope));
        node.items?.forEach(collect);
        node.children?.forEach(collect);
    };
    for (const key of ['tempSections', 'mdNodes', 'edges']) state[key]?.forEach(collect);
    const id = prefix => __mintBcsId(prefix, used);
    const section = meta => {
        const base = buildTempSectionIdFromMeta(meta);
        let candidate = base;
        for (let suffix = 2; used.has(candidate); suffix++) candidate = `${base}-${suffix}`;
        used.add(candidate);
        return candidate;
    };
    // Legacy chains have no explicit scope. Group by root label, keeping
    // repeated independent copies of the same label in separate scopes.
    const scopes = new Map();
    const lineage = meta => {
        const source = String(meta.lineageScope || '').trim();
        const label = String(meta.label || '').trim();
        if (source) used.add(source);
        const root = label.replace(/(?:-\d+)+$/, '').replace(/^([A-Z]+)\d+$/, '$1');
        const key = source ? `scope:${source}` : `label:${root}`;
        let chain = scopes.get(key);
        if (!chain || chain.labels.has(label)) {
            chain = { scope: id('temp-lineage-'), labels: new Set() };
            scopes.set(key, chain);
        }
        chain.labels.add(label);
        return chain.scope;
    };
    const items = (input, sectionId) => {
        const seen = new Set();
        const walk = (node, parentId) => {
            if (node.id) {
                const old = String(node.id);
                if (seen.has(old)) throw new Error(`Duplicate item ID in imported section: ${old}`);
                seen.add(old);
                used.add(old);
            }
            // Creation time is derived from the new local ID.
            for (const key of ['creationTime', 'dateAdded', 'createdAt', 'createTime', 'date_added', '__canvasPayloadSource', 'syncId', 'parentId']) delete node[key];
            if (node.searchMeta) delete node.searchMeta.dateAdded;
            node.id = __generateTempId(used);
            node.sectionId = sectionId;
            if (parentId) node.parentId = parentId;
            node.children = (node.children || []).map(child => walk(child, node.id));
            return node;
        };
        return structuredClone(input || []).map(node => walk(node, null));
    };
    return { id, section, items, lineage, used };
}

function __remapImportedData(tempState, fullStorage, primaryState = {}) {
    const { isEn } = __getLang();
    const idMap = new Map(); // old object ID -> new local object ID
    const identities = __createImportIdentities(typeof CanvasState === 'object' ? CanvasState : {});
    const sourceNodeIds = new Set();
    [...(tempState.sections || []), ...(tempState.mdNodes || [])].forEach(node => {
        if (!node.id) return;
        const id = String(node.id);
        if (sourceNodeIds.has(id)) throw new Error(`Duplicate canvas node ID: ${id}`);
        sourceNodeIds.add(id);
    });

    for (const node of [...(tempState.mdNodes || []), ...(tempState.edges || [])]) {
        if (node.id) identities.used.add(String(node.id));
    }
    const getNewId = (old, prefix = 'section', label = '') => {
        const next = prefix === 'section'
            ? identities.section({ label: label || (isEn ? 'Import' : '导入') }) : identities.id(prefix);
        if (old) idMap.set(old, next);
        return next;
    };

    const newTempSections = [];
    const newMdNodes = [];
    const newEdges = [];
    // New snapshots start with fresh folder/scroll state. Backup restoration
    // uses its own path and retains the saved view state.
    const importedPermanentLayout = __collectImportedPermanentLayoutFromStorage(fullStorage);
    const importedPermMainPayload = fullStorage && fullStorage[BCS_PERM_MAIN_KEY] && typeof fullStorage[BCS_PERM_MAIN_KEY] === 'object'
        ? fullStorage[BCS_PERM_MAIN_KEY]
        : (primaryState && primaryState[BCS_PERM_MAIN_KEY] && typeof primaryState[BCS_PERM_MAIN_KEY] === 'object'
            ? primaryState[BCS_PERM_MAIN_KEY]
            : null);
    const importedPermTagsBySyncId = (() => {
        const map = new Map();
        if (!importedPermMainPayload || !Array.isArray(importedPermMainPayload.identityMap)) return map;
        importedPermMainPayload.identityMap.forEach((entry) => {
            if (!entry || typeof entry !== 'object') return;
            const syncId = String(entry.syncId || '').trim();
            const tags = __normalizeTagArrayInput(Array.isArray(entry.tags) ? entry.tags : []);
            if (!syncId || !tags.length) return;
            map.set(syncId, tags);
        });
        return map;
    })();
    const importedPermNotesBySyncId = (() => {
        const map = new Map();
        if (!importedPermMainPayload || !Array.isArray(importedPermMainPayload.identityMap)) return map;
        importedPermMainPayload.identityMap.forEach((entry) => {
            if (!entry || typeof entry !== 'object') return;
            const syncId = String(entry.syncId || '').trim();
            const noteMeta = __normalizeNoteMetaInput(entry.note, entry.noteColor);
            if (!syncId || !noteMeta.note) return;
            map.set(syncId, noteMeta);
        });
        return map;
    })();
    if (!primaryState.permanentTreeSnapshot && importedPermMainPayload?.tree) {
        primaryState.permanentTreeSnapshot = [importedPermMainPayload.tree];
    }
    if ((importedPermanentLayout?.main || importedPermanentLayout?.copies?.length) && !primaryState.permanentTreeSnapshot) {
        throw new Error(isEn ? 'Missing primary permanent tree.' : '缺少永久栏目主文件的书签树。');
    }
    const toNumber = (value, fallback) => {
        const parsed = parseFloat(String(value == null ? '' : value));
        return Number.isFinite(parsed) ? parsed : fallback;
    };

    // 1. Handle Permanent Section (Convert to Snapshot - 永久栏目降级策略)
    // 导入包中的"永久栏目"不可覆盖浏览器真实书签
    // 它将自动转换为一个"快照临时栏目"
    if (importedPermanentLayout && importedPermanentLayout.main) {
        const permPos = importedPermanentLayout.main;
        const snapshotId = getNewId('permanent-section');

        let snapshotItems = [];
        if (primaryState && primaryState.permanentTreeSnapshot) {
            const bookmarkTree = primaryState.permanentTreeSnapshot;
            snapshotItems = __adaptChromeTreeToCanvasItems(bookmarkTree, {
                tagsBySyncId: importedPermTagsBySyncId,
                preserveIds: true,
                notesBySyncId: importedPermNotesBySyncId
            });
        }

        const dateStr = new Date().toISOString().slice(0, 10);
        const slotLabel = toAlphaLabel(1) || 'A';
        const snapshotTitle = isEn
            ? `[Snapshot] Permanent Sections (${dateStr}) (#${slotLabel})`
            : `[快照] 永久栏目 (${dateStr}) (#${slotLabel})`;
        const originalTip = (importedPermMainPayload && typeof importedPermMainPayload.descriptionMd === 'string')
            ? importedPermMainPayload.descriptionMd
            : ((fullStorage && fullStorage[PERMANENT_MAIN_TIP_STORAGE_KEY]) || '');

        newTempSections.push({
            id: snapshotId,
            title: snapshotTitle,
            x: toNumber(permPos.left, 0),
            y: toNumber(permPos.top, 0),
            width: toNumber(permPos.width, 600),
            height: toNumber(permPos.height, 600),
            color: '#44cf6e',
            items: identities.items(snapshotItems, snapshotId),
            descriptionMd: __normalizePermanentViewDescriptionMarkdown(originalTip),
            isSnapshot: true,
            tempKind: 'special',
            lineageScope: identities.id('temp-lineage-'),
            label: isEn ? 'Import' : '导入'
        });

    }

    // 1.1 Handle Permanent Section Copies (Convert to Snapshot - 永久栏目副本降级策略)
    // 副本同样不可覆盖浏览器真实书签，因此导入时也转换为“快照临时栏目”
    if (importedPermanentLayout && Array.isArray(importedPermanentLayout.copies) && importedPermanentLayout.copies.length) {
        let snapshotItems = [];
        if (primaryState && primaryState.permanentTreeSnapshot) {
            try {
                snapshotItems = __adaptChromeTreeToCanvasItems(primaryState.permanentTreeSnapshot, {
                    tagsBySyncId: importedPermTagsBySyncId,
                    preserveIds: true,
                    notesBySyncId: importedPermNotesBySyncId
                });
            } catch (_) { }
        }

        importedPermanentLayout.copies.forEach((copyPos, idx) => {
            if (!copyPos) return;
            const oldCopyId = String(copyPos.id || '').trim() || `copy-${idx + 1}`;
            const snapshotId = getNewId(`permanent-section-copy:${oldCopyId}`);
            idMap.set(`permanent-section-copy-${oldCopyId}`, snapshotId); // Map the canvas node ID as well!
            const displayIndex = __normalizePositiveInt(copyPos.displayIndex) || (idx + 1);
            const alphaBadge = toAlphaLabel(displayIndex + 1);
            const dateStr = new Date().toISOString().slice(0, 10);
            const snapshotTitle = isEn
                ? `[Snapshot] Permanent Sections (${dateStr}) (#${alphaBadge})`
                : `[快照] 永久栏目 (${dateStr}) (#${alphaBadge})`;
            const copyTipKey = `${PERMANENT_COPY_TIP_STORAGE_PREFIX}${oldCopyId}`;
            const copyPayload = fullStorage && fullStorage[`bcs:perm:copy-${oldCopyId}`];
            const originalTip = (copyPayload && typeof copyPayload.descriptionMd === 'string')
                ? copyPayload.descriptionMd
                : ((fullStorage && fullStorage[copyTipKey]) || '');
            const copyCardState = (copyPos.cardState && typeof copyPos.cardState === 'object') ? copyPos.cardState : {};

            newTempSections.push({
                id: snapshotId,
                title: snapshotTitle,
                x: toNumber(copyCardState.left, 0),
                y: toNumber(copyCardState.top, 0),
                width: toNumber(copyCardState.width, 600),
                height: toNumber(copyCardState.height, 600),
                color: '#44cf6e',
                items: identities.items(snapshotItems, snapshotId),
                descriptionMd: __normalizePermanentViewDescriptionMarkdown(originalTip),
                isSnapshot: true,
                tempKind: 'special',
                lineageScope: identities.id('temp-lineage-'),
                label: isEn ? 'Import' : '导入'
            });

        });
    }

    // 2. Remap Temp Sections
    if (Array.isArray(tempState.sections)) {
        tempState.sections.forEach(sec => {
            const newId = getNewId(sec.id, 'section', sec.label);
            const { items, ...meta } = sec;
            const newSec = structuredClone(meta);
            newSec.id = newId;
            newSec.lineageScope = identities.lineage(sec);
            newSec.items = identities.items(items, newId);
            delete newSec.foldState;
            delete newSec.viewState;

            newTempSections.push(newSec);

        });
    }

    // 3. Remap Md Nodes
    if (Array.isArray(tempState.mdNodes)) {
        tempState.mdNodes.forEach(node => {
            const prefix = node.subtype === 'card-group' || String(node.id).startsWith('card-group-')
                ? 'card-group-' : (node.subtype === CANVAS_NATIVE_TEXT_SUBTYPE || node.canvasTextKind === 'native') ? 'native-node-' : 'md-node-';
            const newId = getNewId(node.id, prefix);
            const newNode = { ...node, id: newId };
            newMdNodes.push(newNode);
        });
    } else {
        console.warn('[Canvas] Import: No mdNodes found in tempState', tempState);
    }

    // 4. Remap Edges
    if (Array.isArray(tempState.edges)) {
        tempState.edges.forEach(edge => {
            const newFrom = idMap.has(edge.fromNode) ? idMap.get(edge.fromNode) : null;
            const newTo = idMap.has(edge.toNode) ? idMap.get(edge.toNode) : null;

            // Only keep edge if both ends exist in the imported set (or maybe connected to existing? No, pure import)
            // If linked to 'permanent-section', it maps to our new snapshot.
            if (newFrom && newTo) {
                const newEdge = { ...edge, id: identities.id('edge-'), fromNode: newFrom, toNode: newTo };
                newEdges.push(newEdge);
            } else {
                console.warn(`[Canvas] Skipping edge ${edge.id}: Ends not found in import batch.From: ${edge.fromNode} -> ${newFrom}, To: ${edge.toNode} -> ${newTo} `);
            }
        });
    } else {
        console.warn('[Canvas] Import: No edges found in tempState');
    }

    return { remappedNodes: { tempSections: newTempSections, mdNodes: newMdNodes }, remappedEdges: newEdges, remappedScrolls: {}, idMap };
}

function __calculateNodesBoundingBox(nodesPayload) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const all = [...nodesPayload.tempSections, ...nodesPayload.mdNodes];

    if (all.length === 0) return { minX: 0, minY: 0, width: 800, height: 600 };

    all.forEach(n => {
        const x = parseFloat(n.x) || 0;
        const y = parseFloat(n.y) || 0;
        const w = parseFloat(n.width) || 300;
        const h = parseFloat(n.height) || 300;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + w > maxX) maxX = x + w;
        if (y + h > maxY) maxY = y + h;
    });

    return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function __findCurrentContentRightBound() {
    let maxX = -Infinity;

    // Check Permanent Section
    const perm = document.getElementById('permanentSection');
    if (perm) {
        const rect = perm.getBoundingClientRect(); // This is viewport relative. We need Canvas Coords.
        // Better to check style or saved state
        const left = parseFloat(perm.style.left) || 0;
        const width = perm.offsetWidth || 600;
        if (left + width > maxX) maxX = left + width;
    }

    // Check Temp Sections
    CanvasState.tempSections.forEach(s => {
        const r = s.x + (s.width || 400);
        if (r > maxX) maxX = r;
    });

    // Check Md Nodes
    CanvasState.mdNodes.forEach(n => {
        const r = n.x + (n.width || 300);
        if (r > maxX) maxX = r;
    });

    return maxX === -Infinity ? 100 : maxX;
}

function formatSectionText(section) {
    const lines = [`# ${section.title || '临时栏目'} `, ''];

    const appendItem = (item, depth = 0) => {
        const indent = '  '.repeat(depth);
        if (item.type === 'bookmark') {
            const title = item.title || item.url || '未命名书签';
            const url = item.url || '#';
            lines.push(`${indent} -[${title}](${url})`);
        } else {
            lines.push(`${indent} - ${item.title || '未命名文件夹'} `);
            if (item.children && item.children.length) {
                item.children.forEach(child => appendItem(child, depth + 1));
            }
        }
    };

    section.items.forEach(item => appendItem(item, 0));

    return lines.join('\n');
}

// =============================================================================
// 数据持久化
// =============================================================================


let __canvasTempStateBcsLoadInProgress = false;
let __canvasTempStateBcsWriteTimer = null;
let __canvasTempStateBcsWritePending = null;
let __canvasTempStateBcsWriteWaiters = [];
let __bcsExportRootCache = '';
let __bcsExportFormatCache = '';
let __canvasTempStateRealtimeSyncBound = false;
let __canvasTempStateRealtimeSyncApplying = false;
let __canvasTempStateRealtimeSyncTimer = null;
let __canvasTempStateRealtimeSyncPending = null;
let __canvasTempStateLastSavedTimestamp = 0;
let __canvasTempStateLastAppliedTimestamp = 0;
let __canvasTempStateLastPersistedSignature = '';
let __canvasImportRuntimeMode = 'permanent';

function __isBcsWriteSuspendedByCanvasLifecycle() {
    try {
        if (typeof window !== 'undefined') {
            if (typeof window.__isCanvasLifecycleBcsWriteSuspended === 'function') {
                return window.__isCanvasLifecycleBcsWriteSuspended() === true;
            }
            return window.__canvasLifecycleBcsWriteSuspended === true;
        }
    } catch (_) { }
    return false;
}

function __cancelPendingBcsStorageWrite() {
    if (!__canvasTempStateBcsWriteTimer && !__canvasTempStateBcsWritePending && !__canvasTempStateBcsWriteWaiters.length) return;
    if (__canvasTempStateBcsWriteTimer) {
        try { clearTimeout(__canvasTempStateBcsWriteTimer); } catch (_) { }
        __canvasTempStateBcsWriteTimer = null;
    }
    __canvasTempStateBcsWritePending = null;
    const waiters = __canvasTempStateBcsWriteWaiters.slice();
    __canvasTempStateBcsWriteWaiters = [];
    waiters.forEach((resolve) => {
        try { resolve(false); } catch (_) { }
    });
}

function __dropPendingBcsStorageKeys(keys) {
    if (!__canvasTempStateBcsWritePending || typeof __canvasTempStateBcsWritePending !== 'object') return;
    const list = Array.isArray(keys) ? keys : [keys];
    list.forEach((key) => {
        if (!key) return;
        try { delete __canvasTempStateBcsWritePending[key]; } catch (_) { }
    });
}

function __setCanvasImportRuntimeMode(mode) {
    void mode;
    __canvasImportRuntimeMode = 'permanent';
}

function __getCanvasImportRuntimeMode() {
    return 'permanent';
}

function __isPermanentCanvasNodeId(nodeId) {
    const id = String(nodeId || '').trim();
    return !!(id && (id === 'permanent-section' || id.startsWith('permanent-section-copy-')));
}

function __buildPersistedCanvasState(state, options = {}) {
    const safe = (state && typeof state === 'object') ? state : {};
    const preserveRaw = !!(options && options.preserveRaw === true);

    const sourceSections = Array.isArray(safe.sections) ? safe.sections : [];
    const sourceMdNodes = Array.isArray(safe.mdNodes) ? safe.mdNodes : [];
    const sourceEdges = Array.isArray(safe.edges) ? safe.edges : [];

    const persistedSections = sourceSections
        .map((section) => {
            // Startup owns the new tree and only normalizes top-level fields here.
            // Saves still need an independent snapshot while async writes are pending.
            const cloned = options?.startupRestore === true && section && typeof section === 'object'
                ? { ...section }
                : __cloneCanvasProtocolJson(section);
            if (!cloned || typeof cloned !== 'object') return null;
            if (!preserveRaw) {
                cloned.descriptionMd = __normalizeTempSectionDescriptionMarkdown(cloned);
                if (Object.prototype.hasOwnProperty.call(cloned, 'description')) {
                    delete cloned.description;
                }
            }
            return cloned;
        })
        .filter(Boolean);
    const persistedMdNodes = sourceMdNodes
        .map((node) => {
            const cloned = __cloneCanvasProtocolJson(node);
            if (!cloned || typeof cloned !== 'object') return null;
            if (!preserveRaw) {
                const isGroupNode = cloned.subtype === 'card-group';
                const markedApi = (typeof marked !== 'undefined' && marked && typeof marked.parse === 'function')
                    ? marked
                    : (typeof window !== 'undefined' && window && window.marked && typeof window.marked.parse === 'function' ? window.marked : null);
                const isMarkedLoaded = !!markedApi;
                const refreshCachesFromMarkdown = !isGroupNode && !(typeof cloned.html === 'string' && cloned.html.trim());
                if (!isGroupNode && !(options && options.skipValidation === true)) {
                    __ensureMdNodeMarkdownProtocol(cloned, {
                        refreshCachesFromMarkdown
                    });
                }
                if (!isGroupNode && __isCanvasNativeTextNode(cloned)) {
                    try { delete cloned.markdownSource; } catch (_) { }
                } else if (!isGroupNode) {
                    cloned.markdownSource = __normalizeCanvasMarkdownSource(__deriveMdNodeMarkdownSource(cloned));
                }
            }
            return cloned;
        })
        .filter(Boolean);

    let persistedEdges = [];
    if (preserveRaw) {
        persistedEdges = sourceEdges
            .map((edge) => __cloneCanvasProtocolJson(edge))
            .filter((edge) => edge && typeof edge === 'object');
    } else {
        const validIds = new Set();
        persistedSections.forEach((section) => {
            if (section && section.id) validIds.add(section.id);
        });
        persistedMdNodes.forEach((node) => {
            if (node && node.id) validIds.add(node.id);
        });

        persistedEdges = sourceEdges.filter((edge) => {
            if (!edge || typeof edge !== 'object') return false;
            const fromNode = String(edge.fromNode || '');
            const toNode = String(edge.toNode || '');
            if (!fromNode || !toNode) return false;
            const fromValid = validIds.has(fromNode) || __isPermanentCanvasNodeId(fromNode);
            const toValid = validIds.has(toNode) || __isPermanentCanvasNodeId(toNode);
            return fromValid && toValid;
        });
    }

    const persistedState = {
        ...safe,
        sections: persistedSections,
        mdNodes: persistedMdNodes,
        edges: persistedEdges,
        timestamp: (() => {
            const rawTimestamp = Number(safe.timestamp);
            return Number.isFinite(rawTimestamp) && rawTimestamp > 0
                ? rawTimestamp
                : Date.now();
        })()
    };

    return persistedState;
}

function __buildCanvasTempStateSignature(state, options = {}) {
    const persistedState = options && options.alreadyPersisted === true
        ? state
        : __buildPersistedCanvasState(state, options);
    if (!persistedState || typeof persistedState !== 'object') return '';
    const comparableState = {
        ...persistedState,
        timestamp: 0
    };
    try {
        return JSON.stringify(comparableState);
    } catch (_) {
        return '';
    }
}


function __collectBcsFileRefsFromState(stateInput, options = {}) {
    const { isEn } = __getLang();
    const exportFormat = __normalizeCanvasObsidianExportFormat(
        (options && typeof options.exportFormat === 'string') ? options.exportFormat : __getBcsExportFormatCached(),
        'json'
    );
    const exportRoot = __normalizeObsidianExportRoot(
        (options && typeof options.exportRoot === 'string') ? options.exportRoot : __getBcsExportRootCached(),
        isEn,
        { allowEmpty: true }
    );

    const state = stateInput && typeof stateInput === 'object' ? stateInput : {};
    const sections = Array.isArray(state.sections) ? state.sections : [];

    const tempSectionPaths = [];
    const tempSectionPathById = {};
    const usedTempRelPaths = new Set();

    sections.forEach((section) => {
        if (!section || !section.id) return;
        const seqLabel = getTempSectionLabel(section);
        const rawTitle = section.title || (isEn ? 'Temp Section' : '临时栏目');
        const fileTitle = seqLabel ? `${seqLabel} ${rawTitle}` : rawTitle;
        const safeTitle = __buildObsidianSafeFilenameStem(
            fileTitle,
            seqLabel || rawTitle || section.id || 'section',
            section.id || fileTitle
        );
        let rel = __buildTempSectionMarkdownRelativePath(section, safeTitle, isEn, exportFormat);
        if (usedTempRelPaths.has(rel)) {
            const slashIndex = rel.lastIndexOf('/');
            const relFolder = slashIndex >= 0 ? rel.slice(0, slashIndex) : '';
            const relFile = slashIndex >= 0 ? rel.slice(slashIndex + 1) : rel;
            const relStem = relFile.replace(/\.(md|json)$/i, '');
            const relExt = /\.json$/i.test(relFile) ? 'json' : 'md';
            const uniqueStem = __appendObsidianFilenameSuffix(relStem, section.id || relStem || 'section');
            const uniqueFile = `${uniqueStem}.${relExt}`;
            rel = relFolder ? `${relFolder}/${uniqueFile}` : uniqueFile;
        }
        usedTempRelPaths.add(rel);
        const path = __joinObsidianExportPath(exportRoot, rel);
        tempSectionPaths.push({ id: section.id, rel, path });
        tempSectionPathById[section.id] = path;
    });

    const permanentMdRel = __buildPermanentSectionMarkdownRelativePath(1, isEn, exportFormat);
    const permanentPath = __joinObsidianExportPath(exportRoot, permanentMdRel);
    const copyFileMap = {};
    try {
        const copies = options.copies ?? __ensurePermanentSectionCopyDisplayIndexes();
        if (Array.isArray(copies)) {
            copies.forEach((copy) => {
                const copyId = copy && copy.id;
                const idx = __normalizePositiveInt(copy && copy.displayIndex);
                if (!copyId) return;
                const copyMdRel = __buildPermanentSectionMarkdownRelativePath(idx + 1, isEn, exportFormat);
                copyFileMap[copyId] = copyMdRel;
            });
        }
    } catch (_) { }

    const copyPathById = {};
    Object.keys(copyFileMap).forEach((copyId) => {
        copyPathById[copyId] = __joinObsidianExportPath(exportRoot, copyFileMap[copyId]);
    });

    return {
        exportRoot,
        exportFormat,
        permanentMdRel,
        permanentPath,
        copyFileMap,
        copyPathById,
        tempSectionPaths,
        tempSectionPathById
    };
}

function __buildBcsObsidianPackageFilesFromSnapshot(snapshotInput, options = {}) {
    const snapshot = snapshotInput && typeof snapshotInput === 'object' ? snapshotInput : {};
    const isEn = !!(options && options.isEn);
    const exportFormat = __normalizeCanvasObsidianExportFormat(
        (options && typeof options.exportFormat === 'string') ? options.exportFormat : 'json',
        'json'
    );
    const exportRoot = __normalizeObsidianExportRoot(
        (options && typeof options.exportRoot === 'string') ? options.exportRoot : '',
        isEn,
        { allowEmpty: false }
    );

    const tempState = __buildPersistedCanvasState(
        (snapshot.tempState && typeof snapshot.tempState === 'object') ? snapshot.tempState : {},
        options
    );
    const fileRefs = __collectBcsFileRefsFromState(tempState, { exportRoot, exportFormat, copies: [] });

    const permanentPayload = __buildPermanentMainSyncPayload(snapshot.permMain, {
        idsAlreadySyncIds: !(options && options.idsAlreadySyncIds === false)
    }) || (snapshot.permMain && typeof snapshot.permMain === 'object' ? snapshot.permMain : null);

    if (!permanentPayload || !permanentPayload.tree) {
        throw new Error(isEn ? 'Backup slot missing permanent main content.' : '备份槽缺少永久主体内容。');
    }

    const sectionById = new Map();
    const sections = Array.isArray(tempState.sections) ? tempState.sections : [];
    sections.forEach((section, index) => {
        if (!section || typeof section !== 'object') return;
        const fallbackId = String(section.id || `temp-section-${index + 1}`).trim() || `temp-section-${index + 1}`;
        if (!section.id) section.id = fallbackId;
        sectionById.set(String(section.id), section);
    });

    const slotToIndex = (slotValue) => {
        const slot = String(slotValue || '').trim().toUpperCase().replace(/^#/, '');
        if (!/^[A-Z]$/.test(slot)) return null;
        return slot.charCodeAt(0) - 64;
    };

    const resolveCopyEntries = () => {
        const preferred = (options && Array.isArray(options.copyEntries)) ? options.copyEntries : [];
        if (preferred.length) return preferred;

        const copies = (snapshot.permCopies && typeof snapshot.permCopies === 'object') ? snapshot.permCopies : {};
        return Object.keys(copies)
            .map((key) => {
                const normalizedKey = String(key || '').trim();
                if (!normalizedKey.startsWith('bcs:perm:copy-')) return null;
                const copyId = normalizedKey.slice('bcs:perm:copy-'.length).trim();
                if (!copyId) return null;
                const payload = copies[key];
                return {
                    key: normalizedKey,
                    copyId,
                    payload: (payload && typeof payload === 'object') ? payload : null
                };
            })
            .filter(Boolean);
    };

    const rawCopyEntries = resolveCopyEntries()
        .slice()
        .sort((a, b) => String((a && a.copyId) || '').localeCompare(String((b && b.copyId) || '')));

    const usedSlotIndexes = new Set([1]);
    const copyFileMap = {};
    const copyPathById = {};
    const normalizedCopyEntries = [];

    rawCopyEntries.forEach((entry, index) => {
        const payload = (entry && entry.payload && typeof entry.payload === 'object') ? entry.payload : null;
        if (!payload) return;
        const copyId = String((entry && (entry.copyId || entry.id || entry.copyID)) || '').trim() || `copy-${index + 1}`;

        let slotIndex = __normalizePositiveInt(entry && entry.slotIndex);
        if (!(slotIndex > 1)) slotIndex = slotToIndex(entry && entry.slot);
        if (!(slotIndex > 1)) slotIndex = slotToIndex(payload.slot);
        if (!(slotIndex > 1) || usedSlotIndexes.has(slotIndex)) {
            slotIndex = 2;
            while (usedSlotIndexes.has(slotIndex)) slotIndex += 1;
        }
        usedSlotIndexes.add(slotIndex);

        const rel = __buildPermanentSectionMarkdownRelativePath(slotIndex, isEn, exportFormat);
        copyFileMap[copyId] = rel;
        copyPathById[copyId] = __joinObsidianExportPath(exportRoot, rel);
        normalizedCopyEntries.push({ copyId, payload });
    });

    const files = [];
    const pushedNames = new Set();
    const pushFile = (name, content) => {
        const fileName = String(name || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '')
            .replace(/\/+/g, '/');
        if (!fileName || pushedNames.has(fileName)) return;
        pushedNames.add(fileName);
        files.push({
            name: fileName,
            data: __toUint8(String(content == null ? '' : content))
        });
    };

    const permanentMdRel = fileRefs.permanentMdRel;
    const permanentPath = fileRefs.permanentPath;
    pushFile(
        __joinObsidianExportPath(exportRoot, permanentMdRel),
        `${__buildCanvasSectionJsonCodeBlock(permanentPayload)}\n`
    );

    normalizedCopyEntries.forEach((entry) => {
        const rel = copyFileMap[entry.copyId];
        if (!rel) return;
        let payload = entry.payload;
        try { payload = JSON.parse(JSON.stringify(entry.payload)); } catch (_) { payload = entry.payload; }
        if (payload && typeof payload === 'object') {
            if (String(payload.fileRole || '').trim() === 'copy-anchor') {
                payload.inheritFrom = permanentPath;
            }
            delete payload.viewState;
        }
        pushFile(
            __joinObsidianExportPath(exportRoot, rel),
            `${__buildCanvasSectionJsonCodeBlock(payload)}\n`
        );
    });

    const tempSectionPaths = Array.isArray(fileRefs.tempSectionPaths) ? fileRefs.tempSectionPaths : [];
    const tempSectionPathById = (fileRefs.tempSectionPathById && typeof fileRefs.tempSectionPathById === 'object')
        ? { ...fileRefs.tempSectionPathById }
        : {};

    tempSectionPaths.forEach((item) => {
        if (!item || !item.id || !item.rel) return;
        const section = sectionById.get(String(item.id));
        if (!section) return;
        pushFile(
            __joinObsidianExportPath(exportRoot, item.rel),
            __buildTempSectionJsonMarkdown(section)
        );
    });

    const canvasData = __buildBcsCanvasDataFromState(tempState, {
        permanentPath,
        tempSectionPathById,
        copyFileMap,
        copyPathById
    }, {
        preferStoragePermanentLayout: true,
        storageMap: { 'bcs:canvas': snapshot.canvasState }
    });
    const canvasFileName = `${exportRoot}.canvas`;
    pushFile(
        __joinObsidianExportPath(exportRoot, canvasFileName),
        __formatObsidianCanvasJson(canvasData)
    );

    return {
        exportRoot,
        exportFormat,
        zipName: `${exportRoot}.zip`,
        canvasFileName,
        files,
        permanentPath,
        copyFileMap,
        copyPathById,
        tempSectionPathById
    };
}

function __buildObsidianCanvasFileNode({ id, file, x, y, width, height, color = null }) {
    const node = {
        id,
        type: 'file',
        file: String(file == null ? '' : file),
        x: Math.round(Number(x) || 0),
        y: Math.round(Number(y) || 0),
        width: Math.round(Number(width) || 0),
        height: Math.round(Number(height) || 0)
    };
    if (color != null && String(color).trim()) node.color = color;
    return node;
}

function __buildObsidianCanvasTextNode({ id, text, x, y, width, height, color = null }) {
    const node = {
        id,
        type: 'text',
        text: __normalizeCanvasMarkdownSource(text || ''),
        x: Math.round(Number(x) || 0),
        y: Math.round(Number(y) || 0),
        width: Math.round(Number(width) || 0),
        height: Math.round(Number(height) || 0)
    };
    if (color != null && String(color).trim()) node.color = color;
    return node;
}

function __buildObsidianCanvasGroupNode({ id, label = null, x, y, width, height, color = null }) {
    const node = {
        id,
        type: 'group',
        x: Math.round(Number(x) || 0),
        y: Math.round(Number(y) || 0),
        width: Math.round(Number(width) || 0),
        height: Math.round(Number(height) || 0)
    };
    if (label != null && String(label).trim()) node.label = label;
    if (color != null && String(color).trim()) node.color = color;
    return node;
}

function __buildObsidianCanvasEdge(edgeInput) {
    const edge = edgeInput && typeof edgeInput === 'object' ? edgeInput : {};
    const dir = edge.direction || 'none';
    const fromEnd = edge.fromEnd || ((dir === 'both') ? 'arrow' : 'none');
    const toEnd = edge.toEnd || ((dir === 'forward' || dir === 'both') ? 'arrow' : 'none');
    const colorHex = edge.colorHex || presetToHex(edge.color) || null;
    const base = {
        id: edge.id,
        fromNode: edge.fromNode,
        fromSide: edge.fromSide || 'right',
        toNode: edge.toNode,
        toSide: edge.toSide || 'left'
    };
    if (fromEnd === 'arrow') base.fromEnd = 'arrow';
    if (toEnd === 'none') base.toEnd = 'none';
    if (colorHex) base.color = colorHex;
    if (edge.label && String(edge.label).trim()) base.label = edge.label;
    return base;
}

function __buildBcsCanvasDataFromState(stateInput, fileRefs, options = {}) {
    const normalizedRefs = fileRefs && typeof fileRefs === 'object' ? fileRefs : {};
    const storageMap = options && options.storageMap && typeof options.storageMap === 'object'
        ? options.storageMap
        : null;
    const preferStoragePermanentLayout = !!(options && options.preferStoragePermanentLayout === true);
    const state = stateInput && typeof stateInput === 'object' ? stateInput : {};
    const persisted = __buildPersistedCanvasState(state, options);
    const sections = Array.isArray(persisted.sections) ? persisted.sections : [];
    const mdNodes = Array.isArray(persisted.mdNodes) ? persisted.mdNodes : [];
    const edges = Array.isArray(persisted.edges) ? persisted.edges : [];

    const canvasData = { nodes: [], edges: [] };

    const existingCanvasLayout = __extractPermanentLayoutFromCanvasNodes(
        (() => {
            const canvasRaw = storageMap ? storageMap[BCS_CANVAS_KEY] : null;
            const canvas = __readBcsCanvasPayload(canvasRaw);
            return Array.isArray(canvas && canvas.nodes) ? canvas.nodes : [];
        })()
    );
    const existingMainCardState = existingCanvasLayout && existingCanvasLayout.main
        ? existingCanvasLayout.main
        : null;
    const existingCopyCardStateById = existingCanvasLayout && existingCanvasLayout.copiesById && typeof existingCanvasLayout.copiesById === 'object'
        ? existingCanvasLayout.copiesById
        : {};

    const permanentSectionEl = document.getElementById('permanentSection');
    const isMainPermanentMaximized = !!(permanentSectionEl
        && permanentSectionEl.classList
        && permanentSectionEl.classList.contains('canvas-node-maximized'));
    const readPermanentGeometryValue = (element, styleKey, maxPrevKey) => {
        if (!element) return null;
        const raw = (element.classList
            && element.classList.contains('canvas-node-maximized'))
            ? (element.dataset && element.dataset[maxPrevKey])
            : element.style[styleKey];
        return __parsePermanentViewCssPixelValue(raw);
    };
    const toNumber = (value, fallback) => {
        const n = parseFloat(String(value == null ? '' : value));
        return Number.isFinite(n) ? n : fallback;
    };
    const mainDomLeft = readPermanentGeometryValue(permanentSectionEl, 'left', 'maxPrevLeft');
    const mainDomTop = readPermanentGeometryValue(permanentSectionEl, 'top', 'maxPrevTop');
    const mainDomWidth = readPermanentGeometryValue(permanentSectionEl, 'width', 'maxPrevWidth');
    const mainDomHeight = readPermanentGeometryValue(permanentSectionEl, 'height', 'maxPrevHeight');
    const hasMainDomPixelAnchor = mainDomLeft !== null && mainDomTop !== null;
    const permanentLeft = (permanentSectionEl && !preferStoragePermanentLayout && !isMainPermanentMaximized)
        ? (hasMainDomPixelAnchor
            ? mainDomLeft
            : toNumber(
                existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'left')
                    ? existingMainCardState.left
                    : null,
                0
            ))
        : toNumber(
            existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'left')
                ? existingMainCardState.left
                : null,
            0
        );
    const permanentTop = (permanentSectionEl && !preferStoragePermanentLayout && !isMainPermanentMaximized)
        ? (hasMainDomPixelAnchor
            ? mainDomTop
            : toNumber(
                existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'top')
                    ? existingMainCardState.top
                    : null,
                0
            ))
        : toNumber(
            existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'top')
                ? existingMainCardState.top
                : null,
            0
        );
    const permanentW = (permanentSectionEl && !preferStoragePermanentLayout && !isMainPermanentMaximized)
        ? (mainDomWidth !== null
            ? mainDomWidth
            : toNumber(
                existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'width')
                    ? existingMainCardState.width
                    : null,
                600
            ))
        : toNumber(
            existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'width')
                ? existingMainCardState.width
                : null,
            600
        );
    const permanentH = (permanentSectionEl && !preferStoragePermanentLayout && !isMainPermanentMaximized)
        ? (mainDomHeight !== null
            ? mainDomHeight
            : toNumber(
                existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'height')
                    ? existingMainCardState.height
                    : null,
                600
            ))
        : toNumber(
            existingMainCardState && Object.prototype.hasOwnProperty.call(existingMainCardState, 'height')
                ? existingMainCardState.height
                : null,
            600
        );

    canvasData.nodes.push(__buildObsidianCanvasFileNode({
        id: 'permanent-section',
        file: String(normalizedRefs.permanentPath || ''),
        x: Math.round(permanentLeft),
        y: Math.round(permanentTop),
        width: Math.round(permanentW),
        height: Math.round(permanentH),
        color: '4'
    }));

    try {
        const copyIds = new Set();
        const domPositions = new Map();
        const storedPositions = new Map();
        try {
            Object.keys(normalizedRefs.copyFileMap || {}).forEach((id) => { if (id) copyIds.add(String(id)); });
        } catch (_) { }
        // During overwrite the package owns the entire copy set, including an empty set.
        if (!preferStoragePermanentLayout) {
            try {
                const stored = __readPermanentSectionCopies();
                if (Array.isArray(stored)) {
                    stored.forEach((payload) => {
                        if (!payload || !payload.id) return;
                        const id = String(payload.id);
                        if (!id) return;
                        copyIds.add(id);
                        storedPositions.set(id, payload);
                    });
                }
            } catch (_) { }
            try {
                const canvasContent = document.getElementById('canvasContent');
                const scope = canvasContent || document;
                scope.querySelectorAll('.permanent-bookmark-section.permanent-section-copy').forEach((el) => {
                    if (!el) return;
                    const copyId = el.dataset ? el.dataset.permanentSectionCopyId : null;
                    if (!copyId) return;
                    const id = String(copyId);
                    copyIds.add(id);
                    const left = readPermanentGeometryValue(el, 'left', 'maxPrevLeft');
                    const top = readPermanentGeometryValue(el, 'top', 'maxPrevTop');
                    if (left === null || top === null) return;
                    domPositions.set(id, {
                        left,
                        top,
                        width: readPermanentGeometryValue(el, 'width', 'maxPrevWidth') || permanentW,
                        height: readPermanentGeometryValue(el, 'height', 'maxPrevHeight') || permanentH
                    });
                });
            } catch (_) { }
        }

        try {
            const isBackground = typeof localStorage === 'undefined' || typeof document === 'undefined';
            if (preferStoragePermanentLayout || isBackground) {
                Object.keys(existingCopyCardStateById || {}).forEach((id) => {
                    if (id) copyIds.add(String(id));
                });
            }
        } catch (_) { }

        Array.from(copyIds.values()).forEach((copyId) => {
            if (!copyId) return;
            const domPos = domPositions.get(copyId) || null;
            const canvasPos = existingCopyCardStateById[copyId] || null;
            const storedPos = storedPositions.get(copyId) || null;
            const left = (domPos && !preferStoragePermanentLayout)
                ? domPos.left
                : (canvasPos
                    ? toNumber(canvasPos.left, permanentLeft)
                    : (storedPos ? toNumber(storedPos.left, permanentLeft) : permanentLeft));
            const top = (domPos && !preferStoragePermanentLayout)
                ? domPos.top
                : (canvasPos
                    ? toNumber(canvasPos.top, permanentTop)
                    : (storedPos ? toNumber(storedPos.top, permanentTop) : permanentTop));
            const w = (domPos && !preferStoragePermanentLayout)
                ? domPos.width
                : (canvasPos
                    ? toNumber(canvasPos.width, permanentW)
                    : (storedPos ? toNumber(storedPos.width, permanentW) : permanentW));
            const h = (domPos && !preferStoragePermanentLayout)
                ? domPos.height
                : (canvasPos
                    ? toNumber(canvasPos.height, permanentH)
                    : (storedPos ? toNumber(storedPos.height, permanentH) : permanentH));
            canvasData.nodes.push(__buildObsidianCanvasFileNode({
                id: `permanent-section-copy-${copyId}`,
                file: String(normalizedRefs.copyPathById && normalizedRefs.copyPathById[copyId] || normalizedRefs.permanentPath || ''),
                x: Math.round(left),
                y: Math.round(top),
                width: Math.round(w),
                height: Math.round(h),
                color: '4'
            }));
        });
    } catch (_) { }

    try {
        const exportMdBase = getBlankNodeDefaultSize();
        mdNodes.filter((n) => n && n.subtype === 'card-group').forEach((n) => {
            const label = (typeof n.label === 'string' && n.label.trim()) ? n.label : null;
            const color = n && (n.colorHex || n.color) ? (n.colorHex || n.color) : null;
            canvasData.nodes.push(__buildObsidianCanvasGroupNode({
                id: n.id,
                x: Math.round(n.x || 0),
                y: Math.round(n.y || 0),
                width: Math.round(n.width || exportMdBase.width),
                height: Math.round(n.height || exportMdBase.height),
                label,
                color
            }));
        });
    } catch (_) { }

    const exportTempBase = getTempSectionBaseSize();
    const exportMdBase = getBlankNodeDefaultSize();

    sections.forEach((section) => {
        if (!section || !section.id) return;
        const filePath = normalizedRefs.tempSectionPathById && normalizedRefs.tempSectionPathById[section.id];
        if (!filePath) return;
        canvasData.nodes.push(__buildObsidianCanvasFileNode({
            id: section.id,
            file: String(filePath),
            x: Math.round(section.x || 0),
            y: Math.round(section.y || 0),
            width: Math.round(section.width || exportTempBase.width),
            height: Math.round(section.height || exportTempBase.height),
            color: section.color || null
        }));
    });

    mdNodes.forEach((node) => {
        if (!node || !node.id) return;
        if (node.subtype === 'card-group') return;
        const color = node.colorHex || node.color || null;
        const body = __isCanvasNativeTextNode(node)
            ? __resolveCanvasNativeTextNodeBody(node)
            : __deriveMdNodeMarkdownSource(node);
        canvasData.nodes.push(__buildObsidianCanvasTextNode({
            id: node.id,
            text: __normalizeCanvasMarkdownSource(body || ''),
            x: Math.round(node.x || 0),
            y: Math.round(node.y || 0),
            width: Math.round(node.width || exportMdBase.width),
            height: Math.round(node.height || exportMdBase.height),
            color
        }));
    });

    if (Array.isArray(edges)) {
        canvasData.edges = edges.map((edge) => __buildObsidianCanvasEdge(edge));
    }

    return canvasData;
}

function __toStableCanvasJson(value) {
    try {
        return JSON.stringify(value);
    } catch (_) {
        return '';
    }
}

function __normalizeTempSectionProtocolLabel(section) {
    const rawLabel = section && typeof section.label === 'string' ? section.label : '';
    return rawLabel.trim() || 'unknown';
}

function __normalizeTempSectionProtocolRootId(section) {
    const label = __normalizeTempSectionProtocolLabel(section);
    if (label) return `tmp/${label}`;

    const rawSectionId = String(section && section.id || '').trim();
    const safeSectionId = rawSectionId
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (safeSectionId) return `tmp/${safeSectionId}`;

    return 'tmp/section';
}

function __normalizeTempSectionDescriptionMarkdown(section) {
    if (!section || typeof section !== 'object') return '';
    return String(section.descriptionMd == null ? '' : section.descriptionMd).replace(/\u200B/g, '');
}

function __getDefaultTempSectionProtocolTitle() {
    return (typeof currentLang !== 'undefined' && String(currentLang).toLowerCase().startsWith('en'))
        ? 'Temp Section'
        : '临时栏目';
}

function __resolveTempBookmarkTreeProtocolNodeKind(nodeInput) {
    const rawUrl = String(nodeInput && nodeInput.url || '').trim();
    const kindRaw = String(nodeInput && (nodeInput.kind || nodeInput.type) || '').trim().toLowerCase();
    return (kindRaw === 'bookmark' || (rawUrl && kindRaw !== 'folder')) ? 'bookmark' : 'folder';
}

const TEMP_SECTION_PROTOCOL_ITEM_RESERVED_KEYS = new Set([
    'id',
    'sectionId',
    'title',
    'name',
    'url',
    'type',
    'kind',
    'children',
    'createdAt',
    'updatedAt',
    'dateAdded',
    'parentId',
    'index',
    'syncing',
    'note',
    'noteColor',
    'tags'
]);

function __buildTempSectionProtocolItems(itemsInput, sectionIdFallback = '', startupRestore = false) {
    const list = Array.isArray(itemsInput) ? itemsInput : [];
    return list
        .map((item) => __buildTempSectionProtocolItemPayload(item, sectionIdFallback, startupRestore))
        .filter(Boolean);
}

function __buildTempSectionProtocolItemPayload(itemInput, sectionIdFallback = '', startupRestore = false) {
    if (!itemInput || typeof itemInput !== 'object') return null;
    // The startup version check builds fresh payloads without cloning each subtree.
    const source = startupRestore ? itemInput : __cloneCanvasProtocolJson(itemInput);
    if (!source || typeof source !== 'object') return null;

    const rawUrl = String(source.url || '').trim();
    const kind = __resolveTempBookmarkTreeProtocolNodeKind(source);
    const itemId = String(source.id || '').trim();
    const sectionId = String(source.sectionId || sectionIdFallback || '').trim();
    const title = String(
        source.title
        || source.name
        || rawUrl
        || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder')
    ).trim() || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder');
    const children = __buildTempSectionProtocolItems(
        Array.isArray(source.children) ? source.children : [],
        sectionId,
        startupRestore
    );

    const payload = {};
    if (itemId) payload.id = itemId;
    if (sectionId) payload.sectionId = sectionId;
    payload.title = title;
    payload.url = rawUrl;
    payload.type = kind;

    const dateAdded = __parseCanvasProtocolDateValue(source.dateAdded);
    if (dateAdded > 0) payload.dateAdded = dateAdded;

    const parentId = String(source.parentId || '').trim();
    if (parentId) payload.parentId = parentId;

    const index = Number(source.index);
    if (Number.isFinite(index) && index >= 0) payload.index = Math.floor(index);

    if (typeof source.syncing === 'boolean') {
        payload.syncing = source.syncing;
    }

    const noteMeta = __normalizeNoteMetaInput(source.note, source.noteColor);
    if (noteMeta.note) {
        payload.note = noteMeta.note;
        payload.noteColor = noteMeta.color;
    }

    const tags = __normalizeTagArrayInput(Array.isArray(source.tags) ? source.tags : []);
    if (tags.length) {
        payload.tags = tags;
    }

    Object.keys(source).sort().forEach((key) => {
        if (!key || TEMP_SECTION_PROTOCOL_ITEM_RESERVED_KEYS.has(key)) return;
        if (typeof source[key] === 'undefined') return;
        payload[key] = __cloneCanvasProtocolJson(source[key]);
    });

    payload.children = children;

    return payload;
}

function __supplementalSectionMeta(sectionMeta) {
    const structuralMetaKeys = new Set([
        'id', 'label', 'title', 'tempKind', 'source', 'descriptionMd', 'isSnapshot',
        'descFontSize', 'descDisplayMode', 'descDisplayRows', 'descEditMode',
        'descEditRows', 'suppressPlaceholder', 'lineageScope'
    ]);
    const preservedSectionMeta = {};
    Object.entries(sectionMeta).forEach(([key, value]) => {
        if (structuralMetaKeys.has(key) || typeof value === 'undefined') return;
        preservedSectionMeta[key] = value;
    });
    return preservedSectionMeta;
}

function __buildTempSectionProtocolMeta(section) {
    const normalizedSource = __normalizeTempSectionSourceKey(section && section.source);
    const normalizedLabel = __normalizeTempSectionProtocolLabel(section);
    const explicitTempKind = String(section && section.tempKind || '').trim().toLowerCase();
    const resolvedTempKind = (explicitTempKind === 'special' || explicitTempKind === 'regular')
        ? explicitTempKind
        : (normalizedSource && SPECIAL_TEMP_SOURCE_SET.has(normalizedSource)
            ? 'special'
            : (typeof __isSpecialTempSection === 'function' && __isSpecialTempSection(section) ? 'special' : 'regular'));
    const suppliedMeta = section && section.sectionMeta && typeof section.sectionMeta === 'object'
        ? __cloneCanvasProtocolJson(section.sectionMeta)
        : {};
    const meta = suppliedMeta && typeof suppliedMeta === 'object' && !Array.isArray(suppliedMeta)
        ? __supplementalSectionMeta(suppliedMeta)
        : {};
    Object.assign(meta, {
        tempKind: resolvedTempKind,
        title: String(section && section.title || '').trim(),
        descriptionMd: __normalizeTempSectionDescriptionMarkdown(section)
    });
    if (section && section.isSnapshot) meta.isSnapshot = true;

    meta.label = normalizedLabel;
    const lineageScope = String(section && section.lineageScope || '').trim();
    if (lineageScope) meta.lineageScope = lineageScope;
    if (normalizedSource) meta.source = normalizedSource;

    const descFontSize = Number(section && section.descFontSize);
    if (Number.isFinite(descFontSize) && descFontSize > 0) {
        meta.descFontSize = descFontSize;
    }

    const descDisplayMode = String(section && section.descDisplayMode || '').trim();
    if (descDisplayMode) meta.descDisplayMode = descDisplayMode;

    const descDisplayRows = __normalizePositiveInt(section && section.descDisplayRows);
    if (descDisplayRows) meta.descDisplayRows = descDisplayRows;

    const descEditMode = String(section && section.descEditMode || '').trim();
    if (descEditMode) meta.descEditMode = descEditMode;

    const descEditRows = __normalizePositiveInt(section && section.descEditRows);
    if (descEditRows) meta.descEditRows = descEditRows;

    if (section && Object.prototype.hasOwnProperty.call(section, 'suppressPlaceholder')) {
        meta.suppressPlaceholder = !!section.suppressPlaceholder;
    }

    return meta;
}

function __buildTempSectionProtocol(section) {
    if (!section || typeof section !== 'object') return null;
    return {
        sectionMeta: __buildTempSectionProtocolMeta(section),
        items: Array.isArray(section.items) ? section.items : []
    };
}

function __buildTempSectionProtocolSnapshot(stateInput) {
    const state = stateInput && typeof stateInput === 'object' ? stateInput : {};
    const sections = Array.isArray(state.sections)
        ? state.sections
        : (Array.isArray(state.tempSections) ? state.tempSections : []);

    return {
        version: 2,
        sections: sections
            .filter((section) => section && typeof section === 'object')
            .map((section) => __normalizeTempSectionProtocolObject(section) || __buildTempSectionProtocol(section))
            .filter(Boolean)
    };
}

function __readTempSectionProtocolParts(source) {
    if (!source || typeof source !== 'object') return null;

    // Older protocols nest structural fields. Current runtime edits and JSON
    // exports keep them at the top level, alongside supplemental sectionMeta.
    const nestedMeta = source.sectionMeta && typeof source.sectionMeta === 'object'
        ? source.sectionMeta
        : {};
    const rawMeta = Object.prototype.hasOwnProperty.call(source, 'title') && source.id
        ? source : { ...nestedMeta, ...source };
    const sectionLike = {
        id: source.sectionId || source.id || nestedMeta.id || null,
        tempKind: rawMeta.tempKind,
        label: rawMeta.label,
        lineageScope: rawMeta.lineageScope,
        title: rawMeta.title,
        source: rawMeta.source,
        descriptionMd: rawMeta.descriptionMd,
        descFontSize: rawMeta.descFontSize,
        descDisplayMode: rawMeta.descDisplayMode,
        descDisplayRows: rawMeta.descDisplayRows,
        descEditMode: rawMeta.descEditMode,
        descEditRows: rawMeta.descEditRows,
        isSnapshot: !!rawMeta.isSnapshot
    };
    if (Object.prototype.hasOwnProperty.call(rawMeta, 'suppressPlaceholder')) {
        sectionLike.suppressPlaceholder = rawMeta.suppressPlaceholder;
    }
    sectionLike.sectionMeta = nestedMeta;
    const sectionMeta = __buildTempSectionProtocolMeta(sectionLike);
    let sourceItems = [];
    if (Array.isArray(source.items)) {
        sourceItems = source.items;
    } else if (Array.isArray(source.bookmarkTree)) {
        sourceItems = source.bookmarkTree;
    } else if (source.bookmarkTree && typeof source.bookmarkTree === 'object') {
        sourceItems = [source.bookmarkTree];
    }
    return { sectionMeta, items: sourceItems, sectionId: String(sectionLike.id || '').trim() };
}

function __normalizeTempSectionProtocolObject(protocolInput) {
    const parts = __readTempSectionProtocolParts(__cloneCanvasProtocolJson(protocolInput));
    if (!parts) return null;
    return {
        sectionMeta: parts.sectionMeta,
        items: __buildTempSectionProtocolItems(parts.items, parts.sectionId)
    };
}

function __buildRuntimeTempSectionFromProtocol(protocolInput, options = {}) {
    const startupRestore = options.startupRestore === true;
    // The runtime converter already normalizes every field and copies extension
    // data. Avoid constructing an intermediate protocol tree for each card.
    const normalized = startupRestore
        ? __readTempSectionProtocolParts(protocolInput)
        : __normalizeTempSectionProtocolObject(protocolInput);
    if (!normalized) return null;

    const sectionMeta = normalized.sectionMeta || {};
    __buildRuntimeTempSectionFromProtocol.__counter = (__buildRuntimeTempSectionFromProtocol.__counter || 0) + 1;
    const sectionId = String(options.sectionId || '').trim()
        || __generateTempSectionId();
    const hasItemPayloads = Array.isArray(normalized.items);
    const payloads = hasItemPayloads ? normalized.items : [];
    let restoredItemCounter = 0;
    const convertPayloadToRuntimeItem = (payload) => {
        if (!payload || typeof payload !== 'object') return null;
        const payloadSource = startupRestore ? payload : __cloneCanvasProtocolJson(payload);
        if (!payloadSource || typeof payloadSource !== 'object') return null;

        const rawUrl = String(payloadSource.url || '').trim();
        const kind = __resolveTempBookmarkTreeProtocolNodeKind(payloadSource);
        const payloadId = String(payloadSource.id || '').trim();
        const runtimeItem = {
            id: (hasItemPayloads && payloadId)
                ? payloadId
                : `temp-${sectionId}-${++restoredItemCounter}`,
            sectionId,
            title: String(payloadSource.title || payloadSource.name || rawUrl || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder')).trim()
                || (kind === 'bookmark' ? 'Untitled Bookmark' : 'Folder'),
            url: rawUrl,
            type: kind,
            children: []
        };

        const dateAdded = __parseCanvasProtocolDateValue(payloadSource.dateAdded);
        if (dateAdded > 0) runtimeItem.dateAdded = dateAdded;

        const parentId = String(payloadSource.parentId || '').trim();
        if (parentId) runtimeItem.parentId = parentId;

        const index = Number(payloadSource.index);
        if (Number.isFinite(index) && index >= 0) runtimeItem.index = Math.floor(index);

        if (typeof payloadSource.syncing === 'boolean') {
            runtimeItem.syncing = payloadSource.syncing;
        }

        const noteMeta = __normalizeNoteMetaInput(payloadSource.note, payloadSource.noteColor);
        if (noteMeta.note) {
            runtimeItem.note = noteMeta.note;
            runtimeItem.noteColor = noteMeta.color;
        }

        const tags = __normalizeTagArrayInput(Array.isArray(payloadSource.tags) ? payloadSource.tags : []);
        if (tags.length) {
            runtimeItem.tags = tags;
        }

        Object.keys(payloadSource).sort().forEach((key) => {
            if (!key || TEMP_SECTION_PROTOCOL_ITEM_RESERVED_KEYS.has(key)) return;
            if (typeof payloadSource[key] === 'undefined') return;
            runtimeItem[key] = __cloneCanvasProtocolJson(payloadSource[key]);
        });

        const payloadChildren = Array.isArray(payloadSource.children) ? payloadSource.children : [];
        if (payloadChildren.length) {
            runtimeItem.children = payloadChildren.map(convertPayloadToRuntimeItem).filter(Boolean);
        }
        return runtimeItem;
    };
    const items = payloads.map(convertPayloadToRuntimeItem).filter(Boolean);

    const restored = {
        id: sectionId,
        title: String(sectionMeta.title || '').trim()
            || __getDefaultTempSectionProtocolTitle(),
        items,
        x: Number.isFinite(Number(options.x)) ? Number(options.x) : 0,
        y: Number.isFinite(Number(options.y)) ? Number(options.y) : 0,
        width: Number.isFinite(Number(options.width)) ? Number(options.width) : 0,
        height: Number.isFinite(Number(options.height)) ? Number(options.height) : 0,
        color: String(options.color || '').trim() || getTempSectionDefaultColor(sectionMeta),
        colorLocked: typeof options.colorLocked === 'boolean' ? options.colorLocked : __getDefaultTempColorLockedState(),
        pinned: !!options.pinned
    };
    restored.sectionMeta = __supplementalSectionMeta(__cloneCanvasProtocolJson(sectionMeta) || {});

    const optionLabel = String(options && options.label || '').trim();
    const optionTempKind = String(options && options.tempKind || '').trim().toLowerCase();
    restored.label = sectionMeta.label || optionLabel || 'unknown';
    restored.lineageScope = sectionMeta.lineageScope || '';
    if (sectionMeta.source) restored.source = sectionMeta.source;
    if (sectionMeta.tempKind) restored.tempKind = sectionMeta.tempKind;
    else if (optionTempKind === 'special' || optionTempKind === 'regular') restored.tempKind = optionTempKind;
    const restoredDescriptionMd = String(sectionMeta.descriptionMd == null ? '' : sectionMeta.descriptionMd);
    restored.descriptionMd = restoredDescriptionMd;
    restored.description = __normalizeCanvasRichHtml(__coerceDescriptionSourceToHtml(restoredDescriptionMd));
    if (Number.isFinite(Number(sectionMeta.descFontSize)) && Number(sectionMeta.descFontSize) > 0) {
        restored.descFontSize = Number(sectionMeta.descFontSize);
    }
    if (sectionMeta.descDisplayMode) restored.descDisplayMode = sectionMeta.descDisplayMode;
    if (sectionMeta.descDisplayRows) restored.descDisplayRows = sectionMeta.descDisplayRows;
    if (sectionMeta.descEditMode) restored.descEditMode = sectionMeta.descEditMode;
    if (sectionMeta.descEditRows) restored.descEditRows = sectionMeta.descEditRows;
    if (Object.prototype.hasOwnProperty.call(sectionMeta, 'suppressPlaceholder')) {
        restored.suppressPlaceholder = !!sectionMeta.suppressPlaceholder;
    }
    if (options.isSnapshot || sectionMeta.isSnapshot) {
        restored.isSnapshot = true;
        restored.tempKind = restored.tempKind || 'special';
    }

    return restored;
}

function __buildCanvasTempStateProtocolView(stateInput, options = {}) {
    const state = stateInput && typeof stateInput === 'object' ? stateInput : {};
    const sections = Array.isArray(state.sections)
        ? state.sections
        : (Array.isArray(state.tempSections) ? state.tempSections : []);
    const mdNodes = Array.isArray(state.mdNodes)
        ? state.mdNodes
        : (Array.isArray(state.cards) ? state.cards : []);
    const edges = Array.isArray(state.edges) ? state.edges : [];

    const normalizedMdNodes = mdNodes
        .map((node) => {
            const cloned = __cloneCanvasProtocolJson(node);
            if (!cloned) return null;
            if (cloned.subtype === 'card-group') {
                return cloned;
            }
            if (options && options.skipValidation === true) {
                return cloned;
            }
            const markedApi = (typeof marked !== 'undefined' && marked && typeof marked.parse === 'function')
                ? marked
                : (typeof window !== 'undefined' && window && window.marked && typeof window.marked.parse === 'function' ? window.marked : null);
            const isMarkedLoaded = !!markedApi;
            const refreshCachesFromMarkdown = !(typeof cloned.html === 'string' && cloned.html.trim());
            __ensureMdNodeMarkdownProtocol(cloned, {
                refreshCachesFromMarkdown
            });
            return cloned;
        })
        .filter(Boolean);

    return __buildPersistedCanvasState({
        ...state,
        sections,
        mdNodes: normalizedMdNodes,
        edges: edges.map((edge) => __cloneCanvasProtocolJson(edge)).filter(Boolean)
    }, {
        preserveRaw: !!(options && options.preserveRaw === true),
        startupRestore: options?.startupRestore === true
    });
}

// =============================================================================
// One-shot migration: drop legacy temp-section-<N> storage residue.
// =============================================================================
// The temp-section ID scheme changed to stable hash IDs (tempSecId_*). Old chrome.storage.local
// keys like `temp-section-scroll:temp-section-3` are not parseable under the new rules. The
// doc explicitly authorizes wiping legacy temp-section state on first boot under the new
// codebase, so we do exactly that, then mark the migration as done.

async function __migrateLegacyTempSectionKeysOnce() {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('bcs_legacy_temp_migration_done') === 'true') {
        return { skipped: true };
    }
    try {
        const flag = await __bcsStorageGet([BCS_LEGACY_TEMP_MIGRATION_DONE_KEY]);
        if (flag && flag[BCS_LEGACY_TEMP_MIGRATION_DONE_KEY]) {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('bcs_legacy_temp_migration_done', 'true');
            }
            return { skipped: true };
        }
    } catch (_) { return { skipped: true }; }

    const all = await __bcsStorageGetAll();
    const toRemove = [];
    Object.keys(all || {}).forEach((key) => {
        if (typeof key !== 'string') return;
        if (
            /^temp-section-scroll:temp-section-\d+$/.test(key)
            || /^temp-section-collapsed:temp-section-\d+$/.test(key)
            || /^temp-section-scroll:temp-section-protocol-/.test(key)
            || /^temp-section-collapsed:temp-section-protocol-/.test(key)
        ) {
            toRemove.push(key);
        }
    });

    if (toRemove.length) {
        try { await __bcsStorageRemove(toRemove); } catch (_) {}
        try { ; } catch (_) {}
    }

    try {
        await __bcsStorageSet({ [BCS_LEGACY_TEMP_MIGRATION_DONE_KEY]: { migratedAt: Date.now(), removed: toRemove.length } }, { immediate: true });
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('bcs_legacy_temp_migration_done', 'true');
        }
    } catch (_) {}
    return { removed: toRemove.length };
}

// =============================================================================
// Export Sandbox: build an in-memory clone of the local state for export/sync/backup.
// =============================================================================
// All "sensitive" mutation work — replacing chromeIds with syncIds, dropping `index`,
// pruning identityMap, embedding tags — happens against this sandbox copy, never against
// live storage. Pipeline:
//   1. __buildExportSandbox()              snapshot local BCS into a plain object
//   2. __applySyncIdReplacementInSandbox() rewrite tree.id/parentId → syncId, drop index
//   3. __pruneIdentityMapEntriesInSandbox() strip entries with only {id, syncId}
//   4. __embedTempSectionTagsInSandbox()   (placeholder for phase 3 tag system)
// The same pipeline feeds both export downloads and the single-slot backup.

function __cloneForSandbox(state) {
    if (state == null) return state;
    try {
        if (typeof structuredClone === 'function') return structuredClone(state);
    } catch (_) {}
    try { return JSON.parse(JSON.stringify(state)); } catch (_) { return null; }
}

async function __refreshPermanentTreeForExport(reason = 'export') {
    try {
        const dirtyState = await __getCanvasPermanentBookmarkDirtyStateFromBackground();
        if (dirtyState && dirtyState.dirty) {
            const syncResult = await __syncPermanentMainTreeFromChromeBookmarks({
                reason,
                assumeClean: false
            });
            if (syncResult && !syncResult.skipped) {
                try { __clearPermanentTreeRenderCachesAfterStorageUpdate(); } catch (_) { }
            }
        }
    } catch (e) {
        console.warn('[Export Sandbox] background dirty sync failed; continuing with current BCS state:', e);
    }
}

async function __buildExportSandbox(options = {}) {
    if (!(options && options.skipRuntimeFlush === true)) {
        await __flushRuntimeCanvasStateToBcs(options);
    }
    if (!(options && options.skipBackgroundDirtySync === true)) {
        await __refreshPermanentTreeForExport(String(options && options.reason || 'export'));
    }
    const all = await __bcsStorageGetAll();
    const permMainRaw = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
    const metaRaw = all && all[BCS_META_KEY] ? all[BCS_META_KEY] : null;
    const tempStateRaw = __buildCanvasTempStateFromBcsStorage(all, metaRaw, { skipValidation: true });
    const copyKeys = Object.keys(all || {}).filter((key) => typeof key === 'string' && key.startsWith(BCS_PERM_COPY_PREFIX));
    const copies = {};
    for (const key of copyKeys) {
        copies[key] = __cloneForSandbox(all[key]);
    }
    const canvasRaw = all && all[BCS_CANVAS_KEY] ? all[BCS_CANVAS_KEY] : null;
    const rootMetaRaw = all && all[PERMANENT_ROOT_META_STORAGE_KEY] ? all[PERMANENT_ROOT_META_STORAGE_KEY] : null;
    return {
        sandboxBuiltAt: Date.now(),
        sandboxOptions: { reason: String(options && options.reason || 'export') },
        permMain: __cloneForSandbox(permMainRaw),
        permCopies: copies,
        tempState: __cloneForSandbox(tempStateRaw),
        canvasState: __cloneForSandbox(canvasRaw),
        bcsMeta: __cloneForSandbox(metaRaw),
        permRootMeta: __cloneForSandbox(rootMetaRaw)
    };
}

async function __flushRuntimeCanvasStateToBcs(options = {}) {
    try {
        if (typeof __flushPermanentSectionScrollStates === 'function') {
            __flushPermanentSectionScrollStates();
        }
    } catch (_) { }
    try {
        __flushMdEditorsForExport(options);
    } catch (_) { }
    try {
        const saveFn = (typeof saveTempNodes === 'function')
            ? saveTempNodes
            : ((typeof window !== 'undefined' && typeof window.saveTempNodes === 'function') ? window.saveTempNodes : null);
        if (saveFn) {
            const result = saveFn({
                immediate: true
            });
            if (result && typeof result.then === 'function') {
                await result;
            }
        }
    } catch (_) { }
}

function __replaceIdsWithSyncIdsInTree(treeRoot, byChromeId) {
    if (!treeRoot || typeof treeRoot !== 'object') return treeRoot;
    const stack = [treeRoot];
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (Object.prototype.hasOwnProperty.call(node, 'index')) delete node.index;
        const chromeId = String(node.id || '').trim();
        if (chromeId) {
            const mapped = byChromeId.get(chromeId);
            if (mapped) node.id = mapped.syncId;
        }
        const parentChromeId = String(node.parentId || '').trim();
        if (parentChromeId) {
            const parentMapped = byChromeId.get(parentChromeId);
            if (parentMapped) node.parentId = parentMapped.syncId;
        }
        if (Array.isArray(node.children)) {
            for (const child of node.children) stack.push(child);
        }
    }
    return treeRoot;
}

function __applySyncIdReplacementInSandbox(sandbox) {
    if (!sandbox || typeof sandbox !== 'object') return sandbox;
    const targets = [];
    if (sandbox.permMain) targets.push(sandbox.permMain);
    if (sandbox.permCopies && typeof sandbox.permCopies === 'object') {
        for (const key of Object.keys(sandbox.permCopies)) {
            const copy = sandbox.permCopies[key];
            if (copy) targets.push(copy);
        }
    }
    for (const content of targets) {
        if (!content || typeof content !== 'object' || !content.tree) continue;
        const list = Array.isArray(content.identityMap) ? content.identityMap : [];
        const byChromeId = new Map();
        for (const entry of list) {
            if (!entry || typeof entry !== 'object') continue;
            const id = String(entry.id || '').trim();
            const syncId = String(entry.syncId || '').trim();
            if (id && syncId) byChromeId.set(id, entry);
        }
        __replaceIdsWithSyncIdsInTree(content.tree, byChromeId);
    }
    return sandbox;
}

function __pruneIdentityMapEntriesInSandbox(sandbox) {
    if (!sandbox || typeof sandbox !== 'object') return sandbox;
    const targets = [];
    if (sandbox.permMain) targets.push(sandbox.permMain);
    if (sandbox.permCopies && typeof sandbox.permCopies === 'object') {
        for (const key of Object.keys(sandbox.permCopies)) {
            const copy = sandbox.permCopies[key];
            if (copy) targets.push(copy);
        }
    }
    // Doc requirement (current execution baseline):
    // - 本地 identityMap: { id: chromeId, syncId, ...extras }
    // - 导出沙盒 identityMap: 去掉 id，仅保留含扩展字段的 { syncId, ...extras }
    // - 若某项除 id/syncId 外无任何扩展字段，则整项不导出。
    // - 若全部项都被裁剪，则不输出 identityMap 字段。
    for (const content of targets) {
        if (!content || !Array.isArray(content.identityMap)) continue;
        const next = [];
        for (const entry of content.identityMap) {
            if (!entry || typeof entry !== 'object') continue;
            const syncId = String(entry.syncId || '').trim();
            if (!syncId) continue;
            const pruned = __normalizeIdentityMapExtrasForExport(entry, syncId);
            if (!pruned) continue;
            next.push(pruned);
        }
        if (next.length) {
            content.identityMap = next;
        } else {
            delete content.identityMap;
        }
    }
    return sandbox;
}

function __embedTempSectionTagsInSandbox(sandbox) {
    // Placeholder. Tag fields on temp-section tree-node JSON live alongside `createdAt`
    // and move with the node by virtue of being nested in the node itself. The sandbox
    // already deep-clones temp state, so any pre-existing `tags` arrays survive untouched.
    // When phase 3 lands the tag UI, this function becomes the post-processing hook.
    return sandbox;
}

function __processExportSandboxForExport(sandbox) {
    __applySyncIdReplacementInSandbox(sandbox);
    __pruneIdentityMapEntriesInSandbox(sandbox);
    __embedTempSectionTagsInSandbox(sandbox);
    return sandbox;
}

async function __writeBackupSlotFromSandbox(sandbox) {
    if (!sandbox || typeof sandbox !== 'object') return null;
    const payload = {
        savedAt: Date.now(),
        sandbox: __cloneForSandbox(sandbox)
    };
    try {
        const saved = await __bcsStorageSet({ [BCS_BACKUP_SLOT_KEY]: payload }, { immediate: true });
        return saved ? payload : null;
    } catch (_) {
        return null;
    }
}

async function __readBackupSlot() {
    const all = await __bcsStorageGet([BCS_BACKUP_SLOT_KEY]);
    return (all && all[BCS_BACKUP_SLOT_KEY]) || null;
}

async function __getImportOverwriteThreshold() {
    try {
        const result = await __bcsStorageGet([BCS_IMPORT_THRESHOLD_KEY]);
        const stored = result && result[BCS_IMPORT_THRESHOLD_KEY];
        if (stored && typeof stored === 'object' && Number.isFinite(Number(stored.value))) {
            const v = Number(stored.value);
            if (v > 0) return v;
        }
        if (Number.isFinite(Number(stored))) {
            const v = Number(stored);
            if (v > 0) return v;
        }
    } catch (_) {}
    return BCS_IMPORT_THRESHOLD_DEFAULT;
}

async function __setImportOverwriteThreshold(value) {
    const v = Math.max(1, Math.min(100000, Math.round(Number(value) || BCS_IMPORT_THRESHOLD_DEFAULT)));
    try { await __bcsStorageSet({ [BCS_IMPORT_THRESHOLD_KEY]: { value: v, savedAt: Date.now() } }, { immediate: true }); } catch (_) {}
    return v;
}

if (typeof window !== 'undefined') {
    window.CanvasProtocolBridge = Object.assign(window.CanvasProtocolBridge || {}, {
        version: 1,
        generateSyncId() { return __generateSyncId(); },
        generateTempId() { return __generateTempId(); },
        generateTempSectionId() { return __generateTempSectionId(); },
        rememberExistingBcsId(value) { __rememberExistingBcsId(value); },
        isHashedTempSectionId(value) { return __isHashedTempSectionId(value); },
        isHashedTempItemId(value) { return __isHashedTempItemId(value); },
        isHashedSyncId(value) { return __isHashedSyncId(value); },
        isLegacyTempSectionId(value) { return __isLegacyTempSectionId(value); },
        async migrateLegacyTempSectionKeysOnce() {
            return await __migrateLegacyTempSectionKeysOnce();
        },
        getIdentityMapIndex(content) { return __getIdentityMapIndex(content); },
        normalizeIdentityMapArray(rawList) { return __normalizeIdentityMapArray(rawList); },
        verifyAndHealIdentityMap(content) { return __verifyAndHealIdentityMap(content); },
        validateImportedIdentityMapAgainstTree(treeRoot, identityMap, expectedSyncIds, options = {}) {
            return __validateImportedIdentityMapAgainstTree(treeRoot, identityMap, expectedSyncIds, options);
        },
        collectIgnoredChromeIdsFromFreshTree(treeRoot) {
            return __collectIgnoredChromeIdsFromFreshTree(treeRoot);
        },
        rebuildIdentityMapPreservingExisting(prev, treeRoot) { return __rebuildIdentityMapPreservingExisting(prev, treeRoot); },
        applyIdentityMapDeltaFromBookmarkEvents(content, events) { return __applyIdentityMapDeltaFromBookmarkEvents(content, events); },
        bootstrapIdentityMapFromTree(treeRoot) { return __bootstrapIdentityMapFromTree(treeRoot); },
        // ----- Tag CRUD (doc §3) -----
        makeTagKey(color, text) { return __makeTagKey(color, text); },
        normalizeTagInput(raw) { return __normalizeTagInput(raw); },
        normalizeTagArray(rawList) { return __normalizeTagArrayInput(rawList); },
        getPermanentNodeTagsFromContent(content, chromeId) { return __getPermanentNodeTagsFromContent(content, chromeId); },
        setPermanentNodeTagsInContent(content, chromeId, tagsInput) { return __setPermanentNodeTagsInContent(content, chromeId, tagsInput); },
        togglePermanentNodeTagInContent(content, chromeId, tagInput) { return __togglePermanentNodeTagInContent(content, chromeId, tagInput); },
        async readPermanentNodeTags(chromeId, content) {
            return content ? __getPermanentNodeTagsFromContent(content, chromeId) : __readPermanentNodeTags(chromeId);
        },
        async writePermanentNodeTags(chromeId, tagsInput, options = {}) {
            return __withPermanentMetadataWrite([chromeId],
                () => __writePermanentNodeTags(chromeId, tagsInput, options));
        },
        async togglePermanentNodeTag(chromeId, tagInput, options = {}) {
            return __withPermanentMetadataWrite([chromeId],
                () => __togglePermanentNodeTag(chromeId, tagInput, options));
        },
        async writePermanentNodeTagsBulk(updates, options = {}) {
            return __withPermanentMetadataWrite(Array.isArray(updates) ? updates.map(u => u?.chromeId) : [],
                () => __writePermanentNodeTagsBulk(updates, options));
        },
        normalizeNoteInput(raw) { return __normalizeNoteInput(raw); },
        normalizeNoteColorInput(raw, fallback) { return __normalizeNoteColorInput(raw, fallback); },
        normalizeNoteMetaInput(noteInput, colorInput, fallbackColor) { return __normalizeNoteMetaInput(noteInput, colorInput, fallbackColor); },
        getPermanentNodeNoteFromContent(content, chromeId) { return __getPermanentNodeNoteFromContent(content, chromeId); },
        getPermanentNodeNoteMetaFromContent(content, chromeId) { return __getPermanentNodeNoteMetaFromContent(content, chromeId); },
        setPermanentNodeNoteInContent(content, chromeId, noteInput, options = {}) { return __setPermanentNodeNoteInContent(content, chromeId, noteInput, options); },
        setPermanentNodeNoteMetaInContent(content, chromeId, noteInput, colorInput) { return __setPermanentNodeNoteMetaInContent(content, chromeId, noteInput, colorInput); },
        async readPermanentNodeNote(chromeId) { return await __readPermanentNodeNote(chromeId); },
        async readPermanentNodeNoteMeta(chromeId, content) {
            return content ? __getPermanentNodeNoteMetaFromContent(content, chromeId) : __readPermanentNodeNoteMeta(chromeId);
        },
        async writePermanentNodeNote(chromeId, noteInput, options = {}) {
            return __withPermanentMetadataWrite([chromeId],
                () => __writePermanentNodeNote(chromeId, noteInput, options));
        },
        async writePermanentNodeNoteMeta(chromeId, noteInput, colorInput, options = {}) {
            return __withPermanentMetadataWrite([chromeId],
                () => __writePermanentNodeNoteMeta(chromeId, noteInput, colorInput, options));
        },
        async writePermanentNodeNotesBulk(updates, options = {}) {
            return __withPermanentMetadataWrite(Array.isArray(updates) ? updates.map(u => u?.chromeId) : [],
                () => __writePermanentNodeNotesBulk(updates, options));
        },
        collectTagsFromIdentityMap(content) { return __collectTagsFromIdentityMap(content); },
        collectTagsFromTempState(stateInput) { return __collectTagsFromTempState(stateInput); },
        async collectAllUsedTags() { return await __collectAllUsedTags(); },
        async buildExportSandbox(options = {}) { return await __buildExportSandbox(options); },
        async flushRuntimeCanvasStateToBcs(options = {}) { return await __flushRuntimeCanvasStateToBcs(options); },
        cloneForSandbox(state) { return __cloneForSandbox(state); },
        applySyncIdReplacementInSandbox(sandbox) { return __applySyncIdReplacementInSandbox(sandbox); },
        pruneIdentityMapEntriesInSandbox(sandbox) { return __pruneIdentityMapEntriesInSandbox(sandbox); },
        embedTempSectionTagsInSandbox(sandbox) { return __embedTempSectionTagsInSandbox(sandbox); },
        processExportSandboxForExport(sandbox) { return __processExportSandboxForExport(sandbox); },
        async writeBackupSlotFromSandbox(sandbox) { return await __writeBackupSlotFromSandbox(sandbox); },
        async readBackupSlot() { return await __readBackupSlot(); },
        async getImportOverwriteThreshold() { return await __getImportOverwriteThreshold(); },
        async setImportOverwriteThreshold(value) { return await __setImportOverwriteThreshold(value); },
        buildObsidianPackageFilesFromSnapshot(snapshotInput, options = {}) {
            return __buildBcsObsidianPackageFilesFromSnapshot(snapshotInput, options);
        },
        normalizeBlankMarkdownNode(node, options = {}) {
            const cloned = __cloneCanvasProtocolJson(node);
            if (!cloned) return null;
            return __ensureMdNodeMarkdownProtocol(cloned, {
                refreshCachesFromMarkdown: options.refreshCachesFromMarkdown === true
            });
        },
        normalizeCanvasTempState(stateInput, options = {}) {
            return __buildCanvasTempStateProtocolView(stateInput, options);
        },
        async loadCanvasTempStateFromBcs(options = {}) {
            return await __loadCanvasTempStateFromBcs(options);
        },
        async loadCanvasManifestFromBcs(options = {}) {
            return await __loadCanvasManifestFromBcs(options);
        },
        async saveCanvasTempStateToBcsStorage(stateInput, options = {}) {
            return await __saveCanvasTempStateToBcsStorage(stateInput, options);
        },
        async saveCanvasManifestToBcsStorage(stateInput, options = {}) {
            return await __saveCanvasManifestToBcsStorage(stateInput, options);
        },
        async saveCanvasSectionDeltaToBcsStorage(deltaInput, options = {}) {
            return await __saveCanvasSectionDeltaToBcsStorage(deltaInput, options);
        },
        withSectionWriteLock: __withBcsSectionWriteLock,
        watchPermanentTransferMetadata: __watchPermanentTransferMetadata,
        checkTransferSources(sections, afterCheck) {
            return __withBcsSectionWriteLock(async () => {
                await __flushBcsBeforeTransfer();
                const expected = [...new Set(sections)];
                if (!expected.length || expected.some(section => !section?.id)) throw new Error('临时来源已失效');
                const keys = expected.map(section => __buildBcsSectionKey(section.id));
                const data = await __bcsStorageGet([...keys, BCS_CANVAS_KEY]);
                const canvas = __readBcsCanvasPayload(data[BCS_CANVAS_KEY], { allowEmptyFallback: false });
                for (const [i, section] of expected.entries()) {
                    if (!canvas?.nodes.some(node => node.id === section.id) ||
                        __bcsTreeVersion(data[keys[i]]?.items) !== __bcsTreeVersion(__buildTempSectionProtocolItems(section.items, section.id))) {
                        throw new Error('临时栏目已变化，请刷新后重试');
                    }
                }
                // Keep the same section lock through a destructive final step.
                if (afterCheck) return afterCheck();
            });
        },
        rememberSectionTree: __rememberBcsSectionTree,
        reconcileSectionPatch: __reconcileBcsSectionPatch,
        async saveTempSectionsToBcsStorage(sectionInputs, options = {}) {
            return await __saveTempSectionsToBcsStorage(sectionInputs, options);
        },
        async loadTempSectionsFromBcs(sectionIds, options = {}) {
            return await __loadTempSectionsFromBcs(sectionIds, options);
        },
        normalizeTempSectionProtocol(sectionInput) {
            return __normalizeTempSectionProtocolObject(sectionInput) || __buildTempSectionProtocol(sectionInput);
        },
        buildTempSectionJsonProtocol(sectionInput) {
            return __buildTempSectionJsonProtocol(sectionInput);
        },
        buildObsidianSafeFilenameStem(name, fallback = 'Untitled', uniqueSeed = '') {
            return __buildObsidianSafeFilenameStem(name, fallback, uniqueSeed);
        },
        buildTempSectionMarkdownRelativePath(sectionInput, safeTitle, isEn, exportFormat = 'json') {
            return __buildTempSectionMarkdownRelativePath(sectionInput, safeTitle, isEn, exportFormat);
        },
        collectTempSectionProtocolSnapshot(stateInput) {
            return __buildTempSectionProtocolSnapshot(stateInput);
        },
        restoreTempSectionFromProtocol(protocolInput, options = {}) {
            return __buildRuntimeTempSectionFromProtocol(protocolInput, options);
        },
        clonePermanentTreeSnapshotRaw(treeInput) {
            return __cloneRawChromeBookmarkTreeSnapshot(treeInput);
        },
        normalizePermanentTreeSnapshot(treeInput, options = {}) {
            return __buildPermanentTreeSnapshotForJsonProtocol(treeInput, options);
        },
        async ensurePermanentMainContentInBcs(options = {}) {
            return await __ensurePermanentMainContentInBcs(options);
        },
        buildPermanentMainSyncPayload(contentInput, options = {}) {
            return __buildPermanentMainSyncPayload(contentInput, options);
        },
        buildPermanentSectionMarkdownRelativePath(permanentSlot, isEn, exportFormat = 'json') {
            return __buildPermanentSectionMarkdownRelativePath(permanentSlot, isEn, exportFormat);
        },
        async readPermanentMainContentFromBcs(options = {}) {
            return await __readPermanentMainContentFromBcs(options);
        },
        // Display indexes only need the split metadata. Writes and exports still
        // use the full reader with their existing tree and generation checks.
        async readPermanentIdentityMapForDisplay() {
            const storage = await __bcsStorageGet([BCS_PERM_MAIN_IDENTITY_MAP_KEY]);
            const entries = __readPermanentIdentityMapPayload(storage[BCS_PERM_MAIN_IDENTITY_MAP_KEY]);
            if (entries) return entries;
            const content = await __readPermanentMainContentFromBcs({ skipIdentityMapHeal: true });
            return content?.identityMap || [];
        },
        async readPermanentTreeSnapshotFromBcs(options = {}) {
            return await __readPermanentTreeSnapshotFromBcs(options);
        },
        async readPermanentTreeSnapshotRecordFromBcs(options = {}) {
            return await __readPermanentTreeSnapshotRecordFromBcs(options);
        },
        async writePermanentTreeSnapshotAfterChromeApply(localTreeInput, options = {}) {
            return await __writePermanentTreeSnapshotAfterChromeApply(localTreeInput, options);
        },
        async preparePermanentCreateNodeInBcs(createInfo, options = {}) {
            return await __preparePermanentCreateNodeInBcs(createInfo, options);
        },
        async commitPermanentCreatedNodeInBcs(pendingId, createdNode, options = {}) {
            return await __commitPermanentCreatedNodeInBcs(pendingId, createdNode, options);
        },
        async updatePermanentNodeInBcs(nodeId, updates, options = {}) {
            return await __updatePermanentNodeInBcs(nodeId, updates, options);
        },
        async removePermanentNodeFromBcs(nodeId, options = {}) {
            return await __removePermanentNodeFromBcs(nodeId, options);
        },
        async movePermanentNodeInBcs(nodeId, target, options = {}) {
            return await __movePermanentNodeInBcs(nodeId, target, options);
        },
        async applyPermanentBookmarkEventsToBcs(events, options = {}) {
            return await __applyPermanentBookmarkEventsToBcs(events, options);
        },
        async restorePermanentMainContentSnapshot(contentInput, options = {}) {
            return await __restorePermanentMainContentSnapshot(contentInput, options);
        },
        async syncPermanentMainTreeFromChromeBookmarks(options = {}) {
            return await __syncPermanentMainTreeFromChromeBookmarks(options);
        },
        stripPermanentLocalIdsFromTree(treeInput) {
            return __stripPermanentLocalIdsFromTree(treeInput);
        },
        clearPermanentTreeRenderCaches() {
            return __clearPermanentTreeRenderCachesAfterStorageUpdate();
        },
        applyPermanentRootMetaToTreeSnapshot(treeInput, rootMetaInput) {
            return __applyPermanentRootMetaToTreeSnapshot(treeInput, rootMetaInput);
        },
        persistPermanentRootMetaFromTree(treeInput) {
            return __persistPermanentRootMetaFromTreeSnapshot(treeInput);
        },
        readPermanentRootMeta() {
            return __readPermanentRootMetaStorageValue();
        },
        collectPermanentViewShellSnapshot(sourceInput = null, options = {}) {
            return __buildPermanentViewShellSnapshotProtocol(sourceInput, options);
        },
        normalizePermanentViewShellSnapshot(snapshotInput, options = {}) {
            return __normalizePermanentViewShellSnapshotProtocol(snapshotInput, options);
        },
        resolvePermanentViewShell(copyId = null, sourceInput = null) {
            return __resolvePermanentViewShell(copyId, sourceInput);
        },
        resolvePermanentSectionElement(copyId = null, options = {}) {
            return __resolvePermanentSectionElement(copyId, options);
        },
        resolvePermanentSectionContext(sectionEl, options = {}) {
            return __resolvePermanentSectionContext(sectionEl, options);
        },
        applyPermanentViewShellSnapshot(snapshotInput, options = {}) {
            return __applyPermanentViewShellSnapshotProtocol(snapshotInput, options);
        }
    });
}

function __isCanvasTempStateBcsMarker(state) {
    return !!(state && typeof state === 'object' && state.__storage === 'bcs');
}

function __getCanvasStorageLocalArea() {
    try {
        if (typeof browserAPI !== 'undefined' && browserAPI && browserAPI.storage && browserAPI.storage.local) return browserAPI.storage.local;
    } catch (_) { }
    try {
        if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local) return chrome.storage.local;
    } catch (_) { }
    try {
        if (typeof browser !== 'undefined' && browser && browser.storage && browser.storage.local) return browser.storage.local;
    } catch (_) { }
    return null;
}


function __buildBcsSectionKey(sectionId) {
    const id = String(sectionId || '').trim();
    return id ? `${BCS_SECTION_PREFIX}${id}` : '';
}

function __buildBcsPermCopyKey(copyId) {
    const id = String(copyId || '').trim();
    return id ? `${BCS_PERM_COPY_PREFIX}${id}` : '';
}

function __isBcsMetaPayload(meta) {
    return !!(meta && typeof meta === 'object' && Number(meta.schemaVersion) >= BCS_META_SCHEMA_VERSION);
}

function __bcsStorageGet(keys, strict = false) {
    const storage = __getCanvasStorageLocalArea();
    const wantAll = keys == null;
    return new Promise((resolve, reject) => {
        const fail = error => strict ? reject(error) : resolve({});
        if (!storage || typeof storage.get !== 'function') {
            if (wantAll) {
                resolve({});
                return;
            }
            const list = Array.isArray(keys) ? keys : [keys];
            const result = {};
            list.forEach((key) => {
                if (!key) return;
                try {
                    const raw = localStorage.getItem(key);
                    result[key] = strict && raw != null ? JSON.parse(raw) : __safeParseCanvasStorageJson(raw);
                } catch (error) {
                    if (strict) throw error;
                }
            });
            resolve(result);
            return;
        }
        try {
            const receive = result => result && typeof result === 'object'
                ? resolve(result) : fail(new Error('BCS storage read failed'));
            const maybePromise = storage.get(wantAll ? null : (Array.isArray(keys) ? keys : [keys]), (result) => {
                const error = __getCanvasRuntimeApiForPermanentStorage()?.lastError;
                if (error) fail(new Error(error.message));
                else receive(result);
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then(receive, fail);
            }
        } catch (error) {
            fail(error);
        }
    });
}

function __bcsStorageGetAll() {
    return __bcsStorageGet(null);
}

function __bcsStorageRemove(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    const storage = __getCanvasStorageLocalArea();
    if (!list.length) return Promise.resolve(false);
    if (__isBcsWriteSuspendedByCanvasLifecycle()) return Promise.resolve(false);
    __dropPendingBcsStorageKeys(list);
    if (!storage || typeof storage.remove !== 'function') {
        list.forEach((key) => {
            if (!key) return;
            try { localStorage.removeItem(key); } catch (_) { }
        });
        return Promise.resolve(true);
    }
    const remove = () => new Promise((resolve) => {
        if (__isBcsWriteSuspendedByCanvasLifecycle()) return resolve(false);
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            resolve(ok !== false);
        };
        try {
            const maybePromise = storage.remove(list, () => {
                try {
                    const runtime = __getCanvasRuntimeApiForPermanentStorage();
                    done(!(runtime && runtime.lastError));
                } catch (_) {
                    done(true);
                }
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then(() => done(true)).catch(() => done(false));
            }
        } catch (_) {
            done(false);
        }
    });
    // A whole-card deletion must also wait for destination verification.
    return list.some(key => key.startsWith(BCS_SECTION_PREFIX))
        ? __withBcsSectionWriteLock(remove)
        : remove();
}

// Share the transfer lock with physical autosaves, without holding a lock
// during the debounce interval. Keep ordering in environments without Web Locks.
let __bcsSectionWriteTail = Promise.resolve();
function __withBcsSectionWriteLock(run) {
    if (globalThis.navigator?.locks) return navigator.locks.request('bcs-temp-bookmark-transfer', run);
    const task = __bcsSectionWriteTail.then(run);
    __bcsSectionWriteTail = task.catch(() => {});
    return task;
}

// The baseline belongs to a particular live tree. Replacing that tree on
// another page's signal must not authorize a queued write from the old tree.
const __bcsTreeVersions = new WeakMap();
const __bcsPatchVersions = new WeakMap();
const __bcsPermanentDescriptionPatches = new WeakMap();
function __bcsTreeVersion(items) {
    return JSON.stringify(__buildBcsStableJsonValue(items));
}

function __rememberBcsSectionTree(section, payload, startupRestore = false) {
    if (!Array.isArray(section?.items)) return;
    // Always derive the startup baseline from the restored tree, after ID repair.
    const items = payload?.items || __buildTempSectionProtocolItems(section.items, section.id, startupRestore);
    const previous = __bcsTreeVersions.get(section.items);
    __bcsTreeVersions.set(section.items, {
        version: __bcsTreeVersion(items),
        // A transfer confirms only items. Keep the local metadata baseline even
        // when the confirmed record contains another page's newer description.
        fields: previous?.fields || { meta: __buildTempSectionProtocolMeta(section) }
    });
}

// Ordinary edits change fields or add/remove children. Moves have their own
// locked commit. Replay ordinary edits on the confirmed remote order, keeping
// live node/array references. Stage every mutation until all snapshots agree.
function __planBcsTreeMerge(original, incoming, local, sectionId, allowNewIds, apply) {
    function index(items, byId = new Map(), parent = null) {
        if (!Array.isArray(items)) return null;
        for (const node of items) {
            if (!node?.id || byId.has(node.id) || (node.sectionId && node.sectionId !== sectionId)) return null;
            byId.set(node.id, { node, parent });
            if (!index(node.children || [], byId, node.id)) return null;
        }
        return byId;
    }
    const before = index(original), remote = index(incoming), mine = index(local);
    if (!before || !remote || !mine) return false;
    const same = (a, b) => a === b || __bcsTreeVersion(a) === __bcsTreeVersion(b);
    const fields = (node) => {
        const { children, ...data } = node;
        return data;
    };
    for (const [id, { node, parent }] of before) {
        const here = mine.get(id), there = remote.get(id);
        if (here && here.parent !== parent) return false;
        if (!here || !there) {
            // A removed subtree must not swallow an edit by the other writer.
            if (here && !same(fields(node), fields(here.node))) return false;
            if (there && (there.parent !== parent || !same(fields(node), fields(there.node)))) return false;
            continue;
        }
        const changed = __changedBcsSectionFields(fields(node), fields(there.node));
        if (!changed.length) continue;
        if (changed.includes('note') || changed.includes('noteColor')) changed.push('note', 'noteColor');
        const matches = source => changed.every(key => same(here.node[key], source[key]));
        if (matches(there.node)) continue;
        if (!matches(node)) return false;
        apply.push(() => {
            for (const key of changed) {
                if (!Object.hasOwn(there.node, key)) delete here.node[key];
                else here.node[key] = __cloneCanvasProtocolJson(there.node[key]);
            }
        });
    }
    for (const [id, { parent }] of remote) {
        if (before.has(id)) continue;
        if (!allowNewIds || mine.has(id) || (parent && before.has(parent) && !mine.has(parent))) return false;
    }
    for (const [id, { parent }] of mine) {
        if (!before.has(id) && parent && before.has(parent) && !remote.has(parent)) return false;
    }

    // Anchor local additions before their next surviving sibling. For two
    // appends to the same gap, the already committed append comes first.
    function mergeList(old, next, list, parent) {
        const remaining = old.filter(n => mine.has(n.id));
        const retained = list.filter(n => before.has(n.id));
        if (remaining.length !== retained.length || retained.some((n, i) => remaining[i].id !== n.id)) return false;
        const groups = new Map();
        let anchor = null;
        for (let i = list.length - 1; i >= 0; i--) {
            const node = list[i];
            if (before.has(node.id)) {
                if (remote.get(node.id)?.parent === parent) anchor = node.id;
            } else {
                if (!groups.has(anchor)) groups.set(anchor, []);
                groups.get(anchor).push(node);
            }
        }
        const result = [];
        const append = key => {
            const additions = groups.get(key);
            if (additions) for (let i = additions.length - 1; i >= 0; i--) result.push(additions[i]);
        };
        for (const nextNode of next) {
            const id = nextNode.id;
            const previous = before.get(id)?.node;
            if (previous && !mine.has(id)) continue;
            append(id);
            const item = mine.get(id)?.node || { ...__cloneCanvasProtocolJson(fields(nextNode)), children: [] };
            result.push(item);
            if (!Array.isArray(item.children) && nextNode.children?.length) return false;
            if (!mergeList(previous?.children || [], nextNode.children || [], item.children || [], id)) return false;
        }
        append(null);
        if (result.length !== list.length || result.some((node, i) => node !== list[i])) {
            apply.push(() => {
                list.length = 0;
                for (const node of result) list.push(node);
            });
        }
        return true;
    }
    return mergeList(original, incoming, local, null);
}

// A dirty, unmergeable tree is never interchangeable with a clean tree.
// Use the same decision on notification and under the storage write lock.
function __rebaseBcsItemEdits(section, base, incoming, version, signal, notified = false) {
    if (!section || !base || __bcsTreeVersions.get(section.items) !== base) return 'clean';
    const queued = __canvasTempStateBcsWritePending?.[__buildBcsSectionKey(section.id)];
    const pending = new Set(base.writes);
    if (queued) pending.add(queued);
    const patches = [...pending].filter(value => {
        const patch = __bcsPatchVersions.get(value);
        return patch?.base === base && patch.section === section;
    });
    if (!patches.length) return base.unsaved ? 'conflict' : 'clean';
    if (typeof base.version !== 'string' || !Array.isArray(incoming)) return 'conflict';
    const original = JSON.parse(base.version);
    // A stale single-column disk read cannot verify the other half of an
    // incoming move. Only accept new IDs from a known patch for this section.
    const allowNewIds = signal?.kind === 'section-patch' && signal.sectionIds?.includes(section.id)
        && (notified || signal.sectionIds.length === 1);
    const apply = [];
    for (const tree of [section, ...patches]) {
        if (!__planBcsTreeMerge(original, incoming, tree.items, section.id, allowNewIds, apply)) return 'conflict';
    }
    for (const commit of apply) commit();
    base.version = version;
    for (const payload of patches) __bcsPatchVersions.get(payload).rebased = true;
    __bcsPatchVersions.get(patches[0]).onRebase?.(section);
    return 'merged';
}

// Compare against the last confirmed tree, not the locally edited one.
function __reconcileBcsSectionPatch(section, restored, payload, signal) {
    const base = __bcsTreeVersions.get(section?.items);
    const version = __bcsTreeVersion(payload?.items);
    if (!base || !Array.isArray(payload?.items) || base.version !== version) {
        const decision = __rebaseBcsItemEdits(section, base, payload?.items, version, signal, true);
        if (decision === 'conflict') return section;
        if (decision === 'clean') {
            __rememberBcsSectionTree(restored, payload);
            if (!base) return restored;
            // Object.assign must also clear removed fields on a full tree replacement.
            return __clearRemovedBcsSectionFields(restored, base.fields.meta);
        }
    }
    const remote = __buildTempSectionProtocolMeta(restored);
    const local = __buildTempSectionProtocolMeta(section);
    const before = base.fields.meta;
    const merged = __mergeBcsSectionFields(restored, section, before, local);
    if (local.descriptionMd !== before.descriptionMd) merged.description = section.description;
    // The caller applies this patch with Object.assign. Explicitly clear
    // optional protocol fields that disappeared, without touching UI state.
    __clearRemovedBcsSectionFields(merged, before);
    // Pending writes keep their own metadata baseline. They can still advance
    // the shared tree version, but cannot undo the newly received fields.
    base.fields = { meta: remote };
    return merged;
}

function __clearRemovedBcsSectionFields(merged, before) {
    const supplemental = __supplementalSectionMeta(before);
    for (const field of Object.keys(before)) {
        if (!Object.hasOwn(supplemental, field) && !Object.hasOwn(merged, field)) merged[field] = undefined;
    }
    merged.sectionMeta ||= {};
    return merged;
}

function __getBcsSectionPatch(section, creating) {
    let base = __bcsTreeVersions.get(section.items);
    const meta = __buildTempSectionProtocolMeta(section);
    if (!base) {
        const key = __buildBcsSectionKey(section.id);
        base = {
            version: creating ? undefined : __bcsStorageGet([key]).then(data => __bcsTreeVersion(data[key]?.items)),
            fields: { meta }
        };
        if (Array.isArray(section.items)) __bcsTreeVersions.set(section.items, base);
    }
    return { base, fields: base.fields, meta };
}

function __changedBcsSectionFields(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter(field => __bcsTreeVersion(before[field]) !== __bcsTreeVersion(after[field]));
}

// Compare the local fields at enqueue time against their last local values.
// Starting with the disk record also preserves metadata from newer clients.
function __mergeBcsSectionFields(current, next, before, after) {
    const merged = { ...current, items: next.items };
    const extra = { ...current.sectionMeta };
    const supplementalFields = __supplementalSectionMeta({ ...before, ...after });
    for (const field of __changedBcsSectionFields(before, after)) {
        const supplemental = Object.hasOwn(supplementalFields, field);
        const target = supplemental ? extra : merged;
        const source = supplemental ? next.sectionMeta : next;
        if (source?.[field] === undefined) delete target[field];
        else target[field] = source[field];
    }
    if (Object.keys(extra).length) merged.sectionMeta = extra;
    else delete merged.sectionMeta;
    return merged;
}

function __trackBcsSectionPatch(section, payload, creating = false, options = {}) {
    const patch = __getBcsSectionPatch(section, creating);
    if (!creating) Object.assign(patch, { section, onRebase: options.onRebase, onRelated: options.onRelated,
        onConflict: options.onConflict, onPublishing: options.onPublishing });
    __bcsPatchVersions.set(payload, patch);
}

// Layout saves can wait in another page's debounce queue while a split is
// committed. Only explicit section deltas own temporary card membership.
function __mergeBcsTempMembership(payload, current) {
    const next = __readBcsCanvasPayload(payload[BCS_CANVAS_KEY], { allowEmptyFallback: false });
    const previous = __readBcsCanvasPayload(current, { allowEmptyFallback: false });
    if (!next || !previous) throw new Error('Invalid canvas manifest');
    const deleted = new Set(payload[BCS_SIGNAL_KEY].deleteSectionIds || []);
    const isTemp = node => node.type === 'file' && !__isPermanentCanvasNodeId(node.id);
    const existing = new Set(previous.nodes.map(node => node.id));
    const nodes = next.nodes.filter(node => !isTemp(node) || existing.has(node.id)
        || payload[__buildBcsSectionKey(node.id)]);
    const ids = new Set(nodes.map(node => node.id));
    const added = new Set();
    for (const node of previous.nodes) {
        if (!isTemp(node) || ids.has(node.id) || deleted.has(node.id)) continue;
        nodes.push(node);
        ids.add(node.id);
        added.add(node.id);
    }
    if (!added.size && nodes.length === next.nodes.length) return;
    const connected = edge => ids.has(edge.fromNode) && ids.has(edge.toNode);
    const edges = next.edges.filter(connected);
    const edgeIds = new Set(edges.map(edge => edge.id));
    for (const edge of previous.edges) {
        if ((added.has(edge.fromNode) || added.has(edge.toNode)) && connected(edge) && !edgeIds.has(edge.id)) {
            edges.push(edge);
        }
    }
    payload[BCS_CANVAS_KEY] = __formatObsidianCanvasJson({ nodes, edges });
}

async function __writeBcsPayload(storage, payload) {
    const checks = Object.keys(payload).filter(key => __bcsPatchVersions.has(payload[key]));
    const layout = payload[BCS_CANVAS_KEY] &&
        ['canvas-patch', 'canvas-section-delta'].includes(payload[BCS_SIGNAL_KEY]?.kind);
    if (checks.length || layout) {
        const keys = layout ? [...checks, BCS_CANVAS_KEY] : [...checks];
        const signal = payload[BCS_SIGNAL_KEY];
        if (signal?.kind === 'section-patch') keys.push(BCS_SIGNAL_KEY);
        const description = layout && payload[BCS_PERM_MAIN_KEY];
        const descriptionOnly = description && __bcsPermanentDescriptionPatches.has(description);
        if (descriptionOnly) keys.push(BCS_PERM_MAIN_KEY);
        const disk = await __bcsStorageGet(keys, true);
        payload = { ...payload };
        const priorSignal = disk[BCS_SIGNAL_KEY];
        let syncedRelated = false;
        if (descriptionOnly) {
            const current = disk[BCS_PERM_MAIN_KEY];
            if (current && current.descriptionMd === __bcsPermanentDescriptionPatches.get(description)) {
                payload[BCS_PERM_MAIN_KEY] = { ...current, descriptionMd: description.descriptionMd };
            } else {
                delete payload[BCS_PERM_MAIN_KEY];
            }
        }
        for (const key of checks) {
            const patch = __bcsPatchVersions.get(payload[key]);
            const base = patch.snapshot || patch.base;
            const expected = typeof base.version === 'string' ? base.version : await base.version;
            const actual = __bcsTreeVersion(disk[key]?.items);
            // A create delta and its first edits can share one flush.
            const creating = !disk[key] && expected === undefined &&
                __readBcsCanvasPayload(payload[BCS_CANVAS_KEY], { allowEmptyFallback: false })
                    ?.nodes.some(node => node.id === payload[key].id);
            patch.conflict = !creating && !disk[key];
            if (disk[key] && expected !== actual && actual !== __bcsTreeVersion(payload[key].items)) {
                patch.conflict = __rebaseBcsItemEdits(patch.section, base, disk[key].items, actual, disk[BCS_SIGNAL_KEY]) !== 'merged';
            }
            // Unrelated edits and permanent writes may share this batch.
            if (patch.conflict) {
                patch.onConflict?.(payload[key]);
                // An ID migration must not drop the old ID if its replacement failed.
                if (layout && payload[BCS_SIGNAL_KEY].deleteSectionIds?.length) return false;
                delete payload[key];
            } else if (!creating) {
                const before = patch.snapshot?.fields || patch.fields;
                payload[key] = __mergeBcsSectionFields(disk[key], payload[key], before.meta, patch.meta);
                __bcsPatchVersions.set(payload[key], patch);
                if (patch.rebased && signal?.kind === 'section-patch') {
                    // Publishing a newer timestamp also suppresses delivery of
                    // the other half of a late cross-column move. Read it under
                    // the same lock, without replacing another queued edit.
                    if (!syncedRelated && priorSignal?.kind === 'section-patch' &&
                        priorSignal.sectionIds?.includes(payload[key].id) && patch.onRelated) {
                        const related = priorSignal.sectionIds.filter(id => !checks.includes(__buildBcsSectionKey(id)));
                        if (related.length) {
                            const records = await __loadTempSectionsFromBcs(related);
                            patch.onRelated(records, priorSignal);
                            signal.sectionIds = [...new Set([...signal.sectionIds, ...related])];
                        }
                        syncedRelated = true;
                    }
                    // A delayed edit can predate the remote notification it
                    // incorporates. Publish a newer signal to the other page.
                    signal.timestamp = Math.max(signal.timestamp, Date.now(), (Number(disk[BCS_SIGNAL_KEY]?.timestamp) || 0) + 1);
                    if (signal.meta) signal.meta.timestamp = signal.timestamp;
                    if (!signal.sectionIds.includes(payload[key].id)) signal.sectionIds.push(payload[key].id);
                    patch.onPublishing?.(signal.timestamp);
                }
            }
        }
        if (signal?.kind === 'section-patch' && checks.length > 1) {
            // Debounced writes share one signal, including edits to different columns.
            const committed = checks.filter(key => payload[key]).map(key => payload[key].id);
            signal.sectionIds = [...new Set([...signal.sectionIds, ...committed])];
        }
        if (layout && disk[BCS_CANVAS_KEY] != null) __mergeBcsTempMembership(payload, disk[BCS_CANVAS_KEY]);
        if (!Object.keys(payload).some(key => key !== BCS_META_KEY && key !== BCS_SIGNAL_KEY)) return false;
    }
    if (__isBcsWriteSuspendedByCanvasLifecycle()) return false;
    const ok = await __writeBcsLocal(storage, payload);
    if (ok) {
        for (const key of checks) {
            if (!payload[key]) continue;
            const { base, fields, meta, snapshot } = __bcsPatchVersions.get(payload[key]);
            base.version = __bcsTreeVersion(payload[key].items);
            if (fields !== base.fields) {
                // A remote metadata patch arrived while this write was pending.
                // Confirm only the fields this write actually changed.
                const confirmed = { ...base.fields.meta };
                for (const field of __changedBcsSectionFields(snapshot?.fields.meta || fields.meta, meta)) {
                    if (Object.hasOwn(meta, field)) confirmed[field] = meta[field];
                    else delete confirmed[field];
                }
                base.fields.meta = confirmed;
            }
            fields.meta = meta;
        }
    }
    return ok;
}

function __bcsStorageSet(payload, { immediate = false, locked = false, mergePending = true } = {}) {
    if (!payload || typeof payload !== 'object') return Promise.resolve(false);
    if (__isBcsWriteSuspendedByCanvasLifecycle()) return Promise.resolve(false);
    let effectivePayload = payload;
    let consumedWaiters = [];
    if (immediate && mergePending && (__canvasTempStateBcsWriteTimer || __canvasTempStateBcsWritePending || __canvasTempStateBcsWriteWaiters.length)) {
        if (__canvasTempStateBcsWriteTimer) {
            try { clearTimeout(__canvasTempStateBcsWriteTimer); } catch (_) { }
            __canvasTempStateBcsWriteTimer = null;
        }
        const pending = __canvasTempStateBcsWritePending;
        consumedWaiters = __canvasTempStateBcsWriteWaiters.slice();
        __canvasTempStateBcsWritePending = null;
        __canvasTempStateBcsWriteWaiters = [];
        if (pending && typeof pending === 'object') {
            effectivePayload = Object.assign({}, pending, payload);
        }
    }
    const resolveConsumedWaiters = (ok, written = effectivePayload) => {
        if (!consumedWaiters.length) return;
        const result = ok !== false;
        const waiters = consumedWaiters.slice();
        consumedWaiters = [];
        waiters.forEach((resolve) => {
            try { resolve(result, written); } catch (_) { }
        });
    };
    const storage = __getCanvasStorageLocalArea();
    if (!storage || typeof storage.set !== 'function') {
        Object.keys(effectivePayload).forEach((key) => {
            if (!key) return;
            try { saveSharedState(key, effectivePayload[key]); } catch (_) { }
        });
        resolveConsumedWaiters(true);
        return Promise.resolve(true);
    }

    if (!immediate) {
        __canvasTempStateBcsWritePending = Object.assign({}, __canvasTempStateBcsWritePending || {}, effectivePayload);
        const waiter = new Promise((resolve) => {
            // Coalescing is safe only within the same live tree generation.
            // A newer snapshot may itself conflict while another key succeeds.
            const tracked = [];
            for (const key of Object.keys(payload)) {
                const patch = __bcsPatchVersions.get(payload[key]);
                if (patch?.section) tracked.push({ key, base: patch.base });
            }
            __canvasTempStateBcsWriteWaiters.push((ok, written) => resolve(!!ok && tracked.every(({ key, base }) => {
                const last = __bcsPatchVersions.get(written?.[key]);
                return last && !last.conflict && last.base === base;
            })));
        });
        if (!__canvasTempStateBcsWriteTimer) {
            __canvasTempStateBcsWriteTimer = setTimeout(() => {
                __canvasTempStateBcsWriteTimer = null;
                const pending = __canvasTempStateBcsWritePending;
                const waiters = __canvasTempStateBcsWriteWaiters.slice();
                __canvasTempStateBcsWritePending = null;
                __canvasTempStateBcsWriteWaiters = [];
                if (!pending) {
                    waiters.forEach((resolve) => {
                        try { resolve(false); } catch (_) { }
                    });
                    return;
                }
                __bcsStorageSet(pending, { immediate: true }).then((ok) => {
                    waiters.forEach((resolve) => {
                        try { resolve(ok, pending); } catch (_) { }
                    });
                });
            }, 320);
        }
        return waiter;
    }

    // Keep snapshots visible to incoming notifications after leaving the
    // debounce queue, including while another document holds the lock.
    const writing = [];
    for (const value of Object.values(effectivePayload)) {
        const patch = __bcsPatchVersions.get(value);
        if (!patch?.section) continue;
        const writes = patch.base.writes ||= new Set();
        writes.add(value);
        writing.push({ writes, value, patch });
    }
    const write = () => __writeBcsPayload(storage, effectivePayload);
    const needsLock = !locked && Object.keys(effectivePayload).some(key =>
        key.startsWith(BCS_SECTION_PREFIX) || key === BCS_CANVAS_KEY);
    const task = needsLock ? __withBcsSectionWriteLock(write) : write();
    return task.catch(error => {
        console.warn('[Canvas] BCS write failed', error);
        return false;
    }).then(ok => {
        for (const { writes, value, patch } of writing) {
            writes.delete(value);
            patch.base.unsaved = !ok || patch.conflict;
        }
        resolveConsumedWaiters(ok, effectivePayload);
        return ok;
    });
}

function __writeBcsLocal(storage, payload) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            const result = ok !== false;
            resolve(result);
        };
        try {
            const maybePromise = storage.set(payload, () => {
                try {
                    const runtime = __getCanvasRuntimeApiForPermanentStorage();
                    done(!(runtime && runtime.lastError));
                } catch (_) {
                    done(true);
                }
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then(() => done(true)).catch(() => done(false));
            }
        } catch (_) {
            done(false);
        }
    });
}

function __buildBcsStableJsonValue(value) {
    if (Array.isArray(value)) {
        return value.map((item) => __buildBcsStableJsonValue(item));
    }
    if (value && typeof value === 'object') {
        return Object.keys(value).sort().reduce((acc, key) => {
            acc[key] = __buildBcsStableJsonValue(value[key]);
            return acc;
        }, {});
    }
    return value;
}

function __hashBcsString(input) {
    const text = String(input == null ? '' : input);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = (hash >>> 0) * 0x01000193;
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function __buildBcsSignature(value) {
    const stable = __buildBcsStableJsonValue(value);
    let raw = '';
    try {
        raw = JSON.stringify(stable);
    } catch (_) {
        raw = '';
    }
    return __hashBcsString(raw);
}

function __buildBcsTextSignature(value) {
    return __hashBcsString(String(value == null ? '' : value));
}

function __getBcsExportRootCached() {
    const { isEn } = __getLang();
    return __normalizeObsidianExportRoot(__bcsExportRootCache || '', isEn, { allowEmpty: true });
}

function __getBcsExportFormatCached() {
    return __normalizeCanvasObsidianExportFormat(__bcsExportFormatCache || '', 'json');
}

function __canonicalizeObsidianCanvasNodeForJson(nodeInput) {
    const node = (nodeInput && typeof nodeInput === 'object') ? nodeInput : {};
    const type = String(node.type || '').trim();
    if (type === 'file') {
        const result = {
            id: node.id,
            type: 'file',
            file: String(node.file == null ? '' : node.file),
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height
        };
        if (node.color != null && String(node.color).trim()) result.color = node.color;
        return result;
    }
    if (type === 'text') {
        const result = {
            id: node.id,
            type: 'text',
            text: String(node.text == null ? '' : node.text),
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height
        };
        if (node.color != null && String(node.color).trim()) result.color = node.color;
        return result;
    }
    if (type === 'group') {
        const result = {
            id: node.id,
            type: 'group',
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height
        };
        if (node.label != null && String(node.label).trim()) result.label = node.label;
        if (node.color != null && String(node.color).trim()) result.color = node.color;
        return result;
    }
    return {
        id: node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height
    };
}

function __canonicalizeObsidianCanvasEdgeForJson(edgeInput) {
    const edge = (edgeInput && typeof edgeInput === 'object') ? edgeInput : {};
    const result = {
        id: edge.id,
        fromNode: edge.fromNode,
        fromSide: edge.fromSide || 'right',
        toNode: edge.toNode,
        toSide: edge.toSide || 'left'
    };
    const fromEnd = edge.fromEnd === 'arrow' ? 'arrow' : 'none';
    const toEnd = edge.toEnd === 'none' ? 'none' : 'arrow';
    if (fromEnd !== 'none') result.fromEnd = fromEnd;
    if (toEnd !== 'arrow') result.toEnd = toEnd;
    if (edge.color != null && String(edge.color).trim()) result.color = edge.color;
    if (edge.label != null && String(edge.label).trim()) result.label = edge.label;
    return result;
}

function __formatObsidianCanvasJson(canvasDataInput) {
    const canvasData = (canvasDataInput && typeof canvasDataInput === 'object') ? canvasDataInput : { nodes: [], edges: [] };
    const nodes = Array.isArray(canvasData.nodes) ? canvasData.nodes.map(__canonicalizeObsidianCanvasNodeForJson) : [];
    const edges = Array.isArray(canvasData.edges) ? canvasData.edges.map(__canonicalizeObsidianCanvasEdgeForJson) : [];
    const lines = ['{'];
    if (Object.prototype.hasOwnProperty.call(canvasData, 'packageScope') && canvasData.packageScope !== undefined) {
        lines.push(`\t"packageScope":${JSON.stringify(canvasData.packageScope)},`);
    }
    lines.push('	"nodes":[');

    nodes.forEach((node, index) => {
        const suffix = index < (nodes.length - 1) ? ',' : '';
        lines.push(`		${JSON.stringify(node)}${suffix}`);
    });

    lines.push('	],', '	"edges":[');

    edges.forEach((edge, index) => {
        const suffix = index < (edges.length - 1) ? ',' : '';
        lines.push(`		${JSON.stringify(edge)}${suffix}`);
    });

    lines.push('	]', '}');
    return lines.join('\n');
}

function __normalizeBcsCanvasPayload(payloadInput) {
    const source = (payloadInput && typeof payloadInput === 'object') ? payloadInput : {};
    return {
        ...(Object.prototype.hasOwnProperty.call(source, 'packageScope') ? { packageScope: source.packageScope } : {}),
        nodes: Array.isArray(source.nodes) ? source.nodes : [],
        edges: Array.isArray(source.edges) ? source.edges : []
    };
}

function __readBcsCanvasPayload(rawValue, options = {}) {
    let value = rawValue;
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch (_) { value = null; }
    }
    if (options?.requireNodes && !Array.isArray(value?.nodes)) return null;
    if (value && typeof value === 'object') return __normalizeBcsCanvasPayload(value);
    return options?.allowEmptyFallback === false ? null : __normalizeBcsCanvasPayload(null);
}

function __canonicalizeBcsCanvasStorageIfNeeded(storageMap, options = {}) {
    const storage = storageMap && typeof storageMap === 'object' ? storageMap : {};
    if (!Object.prototype.hasOwnProperty.call(storage, BCS_CANVAS_KEY)) return false;

    const canvasRaw = storage[BCS_CANVAS_KEY];
    const parsedPayload = __readBcsCanvasPayload(canvasRaw, { allowEmptyFallback: false });
    if (!parsedPayload) return false;

    const canonicalText = __formatObsidianCanvasJson(parsedPayload);
    const needsCanvasRewrite = (typeof canvasRaw !== 'string') || (canvasRaw !== canonicalText);
    if (!needsCanvasRewrite) return false;

    const updates = {};
    if (needsCanvasRewrite) updates[BCS_CANVAS_KEY] = canonicalText;
    __bcsStorageSet(updates, { immediate: !!(options && options.immediate) });
    return true;
}

function __buildBcsCanvasFilePath(exportRoot, canvasFileName = '') {
    const { isEn } = __getLang();
    const normalizedRoot = String(exportRoot || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    const defaultName = isEn ? 'bookmark-canvas' : '书签画布';
    const leaf = normalizedRoot.split('/').filter(Boolean).slice(-1)[0] || defaultName;
    const fileName = String(canvasFileName || '').trim() || `${leaf}.canvas`;
    return __joinObsidianExportPath(normalizedRoot, fileName);
}

function __buildBcsMetaPayloadFromState(stateInput) {
    const state = stateInput && typeof stateInput === 'object' ? stateInput : {};
    return {
        schemaVersion: BCS_META_SCHEMA_VERSION,
        tempSectionCounter: Number(state.tempSectionCounter) || 0,
        tempItemCounter: Number(state.tempItemCounter) || 0,
        mdNodeCounter: Number(state.mdNodeCounter) || 0,
        edgeCounter: Number(state.edgeCounter) || 0,
        colorCursor: Number(state.colorCursor) || 0,
        tempSectionLastColor: state.tempSectionLastColor || getTempSectionDefaultColor(),
        tempSectionPrevColor: state.tempSectionPrevColor || null,
        timestamp: Number(state.timestamp) || Date.now()
    };
}

function __buildBcsSectionPayloadFromSection(section) {
    if (!section || typeof section !== 'object') return null;
    const protocol = __buildTempSectionJsonProtocol(section);
    if (!protocol || typeof protocol !== 'object') return null;
    if (!protocol.id && section.id) {
        protocol.id = String(section.id);
    }
    return protocol;
}

function __buildBcsPermanentPayload(copyId = null) {
    if (copyId) return __buildPermanentCopyAnchorContentPayload(copyId);
    return null;
}

async function __buildBcsDocumentsFromState(stateInput, options = {}) {
    const state = options && options.alreadyPersisted === true
        ? stateInput
        : __buildPersistedCanvasState(stateInput, options);
    if (!state || typeof state !== 'object') return null;
    const storage = options && options.storage && typeof options.storage === 'object'
        ? options.storage
        : null;
    const fileRefs = options && options.fileRefs && typeof options.fileRefs === 'object'
        ? options.fileRefs
        : __collectBcsFileRefsFromState(state, {
            exportRoot: (options && typeof options.exportRoot === 'string') ? options.exportRoot : __getBcsExportRootCached(),
            exportFormat: (options && typeof options.exportFormat === 'string') ? options.exportFormat : __getBcsExportFormatCached()
        });
    const canvasData = __buildBcsCanvasDataFromState(state, fileRefs, {
        storageMap: storage,
        preferStoragePermanentLayout: options && options.preferStoragePermanentLayout === true
    });
    const updates = {};
    const removals = [];
    const sections = Array.isArray(state.sections) ? state.sections : [];
    const sectionById = new Map();
    const sectionIdSet = new Set();

    sections.forEach((section) => {
        const id = String(section && section.id || '').trim();
        if (!id) return;
        sectionById.set(id, section);
        sectionIdSet.add(id);
    });

    updates[BCS_META_KEY] = __buildBcsMetaPayloadFromState(state);
    updates[BCS_CANVAS_KEY] = __formatObsidianCanvasJson({
        nodes: Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes : [],
        edges: Array.isArray(canvasData && canvasData.edges) ? canvasData.edges : []
    });

    Array.from(sectionIdSet.values()).forEach((idInput) => {
        const id = String(idInput || '').trim();
        if (!id) return;
        const section = sectionById.get(id);
        if (!section) return;
        const payload = __buildBcsSectionPayloadFromSection(section);
        if (!payload) return;
        updates[__buildBcsSectionKey(id)] = payload;
    });

    const permContentBase = await __ensurePermanentMainContentInBcs();
    const permContent = permContentBase && typeof permContentBase === 'object'
        ? {
            ...permContentBase,
            descriptionMd: options.importedViews?.descriptionMd ?? __resolvePermanentSectionDescriptionMarkdown(null, null, {
                preserveRawSource: true
            })
        }
        : null;
    // A routine export must not replay a cached permanent tree and its ID map
    // after Chrome has already moved a bookmark out of it.
    if (permContent && !options.replaceCanvas) {
        if (permContent.descriptionMd !== permContentBase.descriptionMd) {
            const patch = __buildPermanentMainStorageContentPayload(permContent, permContent.tree, {
                generation: permContentBase.generation
            });
            __bcsPermanentDescriptionPatches.set(patch, permContentBase.descriptionMd);
            updates[BCS_PERM_MAIN_KEY] = patch;
        }
    } else if (permContent) {
        const permTree = __normalizePermanentTreeSnapshotForLocalStorage(permContent.tree);
        if (permTree) {
            const permGeneration = __makePermanentStorageVersion();
            const permMainStorage = __buildPermanentMainStorageContentPayload(permContent, permTree[0], {
                version: permContent.version,
                generation: permGeneration
            });
            updates[BCS_PERM_MAIN_KEY] = permMainStorage;
            updates[BCS_PERM_MAIN_IDENTITY_MAP_KEY] = __buildPermanentIdentityMapPayload(permContent.identityMap, {
                slot: permMainStorage.slot,
                generation: permGeneration
            });
        }
    }

    const copyIds = Object.keys((fileRefs && fileRefs.copyPathById) ? fileRefs.copyPathById : {});
    const copyIdSet = new Set(copyIds.map((id) => String(id || '').trim()).filter(Boolean));
    copyIds.forEach((copyId) => {
        const id = String(copyId || '').trim();
        if (!id) return;
        const key = __buildBcsPermCopyKey(id);
        updates[key] = options.importedViews?.copiesByKey[key] ?? __buildBcsPermanentPayload(id);
    });

    if (storage && typeof storage === 'object') {
        Object.keys(storage).forEach((key) => {
            if (!key) return;
            if (options.replaceCanvas && key.startsWith(BCS_SECTION_PREFIX)) {
                const id = key.slice(BCS_SECTION_PREFIX.length);
                if (!sectionIdSet.has(id)) removals.push(key);
            } else if (key.startsWith(BCS_PERM_COPY_PREFIX)) {
                const id = key.slice(BCS_PERM_COPY_PREFIX.length);
                if (!copyIdSet.has(id)) removals.push(key);
            }
        });
    }

    return {
        state,
        fileRefs,
        canvasData,
        updates,
        removals,
        sectionIdSet,
        copyIdSet
    };
}

async function __saveCanvasTempStateToBcsStorage(stateInput, options = {}) {
    try {
        if (__isBcsWriteSuspendedByCanvasLifecycle()) return false;
        const state = options && options.alreadyPersisted === true
            ? stateInput
            : __buildPersistedCanvasState(stateInput, options);
        if (!state || typeof state !== 'object') return false;
        // Persisted sections are clones. Capture the live trees' baselines before
        // any await, while they still describe exactly this snapshot.
        const replaceCanvas = options.replaceCanvas === true;
        const patches = new Map();
        const pendingAtStart = __canvasTempStateBcsWritePending;
        if (!replaceCanvas) {
            for (const section of options.liveSections || stateInput?.sections || []) {
                if (!section?.id) continue;
                const patch = __getBcsSectionPatch(section, true);
                // A later edit can advance the shared base while this save is
                // building its documents. Only a successful write may advance it.
                patch.snapshot = { version: patch.base.version, fields: { ...patch.fields } };
                patches.set(String(section.id).trim(), patch);
            }
        }
        const fileRefs = __collectBcsFileRefsFromState(state, {
            copies: options.importedViews?.copies,
            exportRoot: __getBcsExportRootCached(),
            exportFormat: __getBcsExportFormatCached()
        });
        const storage = await __bcsStorageGetAll();
        const storagePatch = (options && options.storagePatch && typeof options.storagePatch === 'object')
            ? options.storagePatch
            : null;
        if (storagePatch) {
            Object.assign(storage, storagePatch);
        }
        const documents = await __buildBcsDocumentsFromState(state, {
            fileRefs,
            storage,
            replaceCanvas,
            importedViews: options.importedViews,
            alreadyPersisted: true,
            preferStoragePermanentLayout: options && options.preferStoragePermanentLayout === true
        });
        if (!documents) return false;
        const immediate = replaceCanvas || !!options.immediate;
        const updates = documents.updates || {};
        let signal;
        if (replaceCanvas) {
            __cancelPendingBcsStorageWrite();
            signal = { __storage: 'bcs', timestamp: Number(state.timestamp) || Date.now() };
        } else {
            // Missing cards may have been created in another tab. Only explicit
            // deletes or a user-requested replacement may remove their records.
            for (const id of documents.sectionIdSet) {
                const patch = patches.get(id);
                if (!patch) return false;
                const key = __buildBcsSectionKey(id);
                const pending = __canvasTempStateBcsWritePending?.[key];
                if (pending && pending !== pendingAtStart?.[key]) {
                    // Preserve a newer local edit when the two writes coalesce.
                    delete updates[key];
                    continue;
                }
                __bcsPatchVersions.set(updates[key], patch);
            }
            signal = __buildBcsCanvasSectionDeltaSignal([...documents.sectionIdSet], [], state.timestamp);
            signal.meta = updates[BCS_META_KEY];
            updates[BCS_SIGNAL_KEY] = signal;
        }

        const saved = await __bcsStorageSet(updates, { immediate });
        if (!saved || __isBcsWriteSuspendedByCanvasLifecycle()) return false;
        let removals = documents.removals;
        if (!replaceCanvas && removals.length) {
            // Permanent copies use a shared list, unlike the tab-local temporary
            // sections. Recheck it before cleaning obsolete copy files for export.
            const copies = new Set(__readPermanentSectionCopies().map(copy => __buildBcsPermCopyKey(copy.id)));
            removals = removals.filter(key => key.startsWith(BCS_PERM_COPY_PREFIX) && !copies.has(key));
        }
        if (removals.length && !await __bcsStorageRemove(removals)) return false;
        if (replaceCanvas) {
            // Publish a replacement only after it succeeds and old records are gone.
            if (!await __bcsStorageSet({ [BCS_SIGNAL_KEY]: signal }, { immediate: true })
                || __isBcsWriteSuspendedByCanvasLifecycle()) return false;
        }
        try { saveSharedState(BCS_SIGNAL_KEY, signal); } catch (_) { }
        return ![...patches.values()].some(patch => patch.conflict);
    } catch (e) {
        console.warn('[Canvas] BCS 分片写入失败:', e);
        return false;
    }
}

async function __saveCanvasManifestToBcsStorage(stateInput, options = {}) {
    try {
        if (__isBcsWriteSuspendedByCanvasLifecycle()) return null;
        const state = options && options.alreadyPersisted === true
            ? stateInput
            : __buildPersistedCanvasState(stateInput, options);
        if (!state || typeof state !== 'object') return null;

        const timestamp = Number(options && options.timestamp) || Number(state.timestamp) || Date.now();
        state.timestamp = timestamp;

        const fileRefs = __collectBcsFileRefsFromState(state, {
            exportRoot: __getBcsExportRootCached(),
            exportFormat: __getBcsExportFormatCached()
        });
        const storage = await __bcsStorageGet([BCS_CANVAS_KEY]);
        const canvasData = __buildBcsCanvasDataFromState(state, fileRefs, {
            storageMap: storage,
            alreadyPersisted: true,
            preferStoragePermanentLayout: options && options.preferStoragePermanentLayout === true
        });
        const meta = __buildBcsMetaPayloadFromState(state);
        const signal = __buildBcsCanvasManifestPatchSignal(timestamp, meta);
        const updates = {
            [BCS_META_KEY]: meta,
            [BCS_CANVAS_KEY]: __formatObsidianCanvasJson({
                nodes: Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes : [],
                edges: Array.isArray(canvasData && canvasData.edges) ? canvasData.edges : []
            }),
            [BCS_SIGNAL_KEY]: signal
        };

        const saved = await __bcsStorageSet(updates, { immediate: !!(options && options.immediate) });
        if (!saved || __isBcsWriteSuspendedByCanvasLifecycle()) return null;
        try {
            saveSharedState(BCS_SIGNAL_KEY, signal);
        } catch (_) { }

        return {
            timestamp,
            nodeCount: Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes.length : 0,
            edgeCount: Array.isArray(canvasData && canvasData.edges) ? canvasData.edges.length : 0
        };
    } catch (e) {
        console.warn('[Canvas] BCS canvas manifest 写入失败:', e);
        return null;
    }
}

function __getPendingBcsStorageSignal() {
    return __canvasTempStateBcsWritePending
        && __canvasTempStateBcsWritePending[BCS_SIGNAL_KEY]
        && typeof __canvasTempStateBcsWritePending[BCS_SIGNAL_KEY] === 'object'
            ? __canvasTempStateBcsWritePending[BCS_SIGNAL_KEY]
            : null;
}

function __normalizeBcsSectionDeltaInput(deltaInput) {
    const delta = deltaInput && typeof deltaInput === 'object' ? deltaInput : {};
    const upsertSections = __normalizeBcsSectionPatchInputs(delta.upsertSections || delta.sections || []);
    const deleteSectionIds = Array.from(new Set((Array.isArray(delta.deleteSectionIds) ? delta.deleteSectionIds : [delta.deleteSectionIds])
        .map((id) => String(id || '').trim())
        .filter(Boolean)));
    const upsertIds = new Set(upsertSections.map((section) => String(section && section.id || '').trim()).filter(Boolean));
    return {
        state: delta.state && typeof delta.state === 'object' ? delta.state : null,
        upsertSections,
        deleteSectionIds: deleteSectionIds.filter((id) => !upsertIds.has(id))
    };
}

function __buildBcsCanvasSectionDeltaSignal(upsertSectionIds, deleteSectionIds, timestamp) {
    const normalizeIds = (ids) => (Array.isArray(ids) ? ids : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean);
    const upserted = new Set();
    const deleted = new Set();
    const applyUpsert = (id) => {
        if (!id) return;
        deleted.delete(id);
        upserted.add(id);
    };
    const applyDelete = (id) => {
        if (!id) return;
        upserted.delete(id);
        deleted.add(id);
    };

    const pendingSignal = __getPendingBcsStorageSignal();

    if (pendingSignal && pendingSignal.__storage === 'bcs') {
        if (pendingSignal.kind === 'canvas-section-delta') {
            normalizeIds(pendingSignal.upsertSectionIds).forEach(applyUpsert);
            normalizeIds(pendingSignal.deleteSectionIds).forEach(applyDelete);
        } else if (pendingSignal.kind === 'section-patch') {
            normalizeIds(pendingSignal.sectionIds).forEach(applyUpsert);
        } else if (pendingSignal.kind && pendingSignal.kind !== 'canvas-patch') {
            return {
                __storage: 'bcs',
                timestamp: Math.max(Number(pendingSignal.timestamp) || 0, Number(timestamp) || Date.now())
            };
        }
    }
    normalizeIds(upsertSectionIds).forEach(applyUpsert);
    normalizeIds(deleteSectionIds).forEach(applyDelete);

    return {
        __storage: 'bcs',
        kind: 'canvas-section-delta',
        upsertSectionIds: Array.from(upserted),
        deleteSectionIds: Array.from(deleted),
        timestamp: Math.max(Number(timestamp) || Date.now(), Number(pendingSignal && pendingSignal.timestamp) || 0)
    };
}

function __buildBcsCanvasManifestPatchSignal(timestamp, meta) {
    const pendingSignal = __getPendingBcsStorageSignal();
    if (pendingSignal && pendingSignal.__storage === 'bcs') {
        if (pendingSignal.kind === 'section-patch' || pendingSignal.kind === 'canvas-section-delta') {
            const signal = __buildBcsCanvasSectionDeltaSignal([], [], timestamp);
            if ((Array.isArray(signal.upsertSectionIds) && signal.upsertSectionIds.length)
                || (Array.isArray(signal.deleteSectionIds) && signal.deleteSectionIds.length)) {
                signal.meta = meta;
                return signal;
            }
        }
        if (pendingSignal.kind && pendingSignal.kind !== 'canvas-patch') {
            return {
                __storage: 'bcs',
                timestamp: Math.max(Number(pendingSignal.timestamp) || 0, Number(timestamp) || Date.now()),
                meta
            };
        }
    }
    return {
        __storage: 'bcs',
        kind: 'canvas-patch',
        timestamp: Number(timestamp) || Date.now(),
        meta
    };
}

async function __flushBcsBeforeTransfer() {
    // Flush guarded edits first. A pending snapshot alone says nothing about
    // whether another page has already changed the stored tree.
    const pending = __canvasTempStateBcsWritePending;
    if (pending && (!await __bcsStorageSet({}, { immediate: true, locked: true })
        || Object.values(pending).some(value => __bcsPatchVersions.get(value)?.conflict))) {
        throw new Error('待保存的修改与存储冲突或写入失败，请刷新后核对');
    }
}

// Explicit bookmark transfers require a real extension write. Compare the
// affected trees with their last visible versions, including pending edits.
// A callback alone cannot distinguish an interrupted write from a failed one.
async function __commitBcsBookmarkTransfer(updates, ids, options) {
    const storage = __getCanvasStorageLocalArea();
    if (!storage?.get || !storage.set || __isBcsWriteSuspendedByCanvasLifecycle()) return false;
    const keys = ids.map(id => __buildBcsSectionKey(id));
    const expected = options.beforeSections;
    if (keys.length !== expected.length + (options.newSectionId ? 1 : 0)
        || !keys.every(key => updates[key])) return false;
    const same = (a, b) => JSON.stringify(__buildBcsStableJsonValue(a)) === JSON.stringify(__buildBcsStableJsonValue(b));
    if (options.newSectionId) {
        const canvas = __readBcsCanvasPayload(updates[BCS_CANVAS_KEY]);
        if (!canvas?.nodes || !ids.every(id => canvas.nodes.some(node => node.id === id))) return false;
        keys.push(BCS_CANVAS_KEY, BCS_META_KEY);
    }
    await __flushBcsBeforeTransfer();
    const before = await __bcsStorageGet([...new Set([...keys, BCS_CANVAS_KEY])]);
    const previous = __readBcsCanvasPayload(before[BCS_CANVAS_KEY], { allowEmptyFallback: false });
    if (!previous || !expected.every(section => previous.nodes.some(node => node.id === section.id))) {
        throw new Error('临时栏目已不在画布中，请刷新后重试');
    }
    for (const section of expected) {
        const key = __buildBcsSectionKey(section.id);
        const current = before[key];
        if (!current || !updates[key] || !same(current.items, __buildBcsSectionPayloadFromSection(section).items)) {
            throw new Error('临时栏目已变化或尚未保存，请刷新后重试');
        }
        // A tree edit must not revert a title, description or other metadata
        // saved by a different page while this page was inactive.
        updates[key] = { ...current, items: updates[key].items };
    }
    if (options.newSectionId) {
        const key = __buildBcsSectionKey(options.newSectionId);
        if (before[key]) throw new Error('新栏目 ID 冲突');
        const next = __readBcsCanvasPayload(updates[BCS_CANVAS_KEY]);
        const members = canvas => canvas?.nodes?.map(node => node.id).sort();
        if (!same(members(previous), members(next).filter(id => id !== options.newSectionId))) {
            throw new Error('画布成员已变化，请刷新后重试');
        }
        // Append only the new card and its split edge. Preserve unrelated
        // layout edits made by another page since our last canvas refresh.
        const edge = options.edge && next.edges.find(item => item.id === options.edge.id);
        if (options.edge && !edge) throw new Error('无法保存分裂连线');
        updates[BCS_CANVAS_KEY] = __formatObsidianCanvasJson({
            nodes: previous.nodes.concat(next.nodes.filter(node => node.id === options.newSectionId)),
            edges: edge ? [...previous.edges, edge] : previous.edges
        });
    }
    if (options.permanentSources) {
        // A fresh cut can include only a surviving descendant. Check all IDs
        // while holding the section lock, even if its copy changed columns.
        const journalKeys = Object.keys(options.permanentSources);
        const prior = await __bcsStorageGet(journalKeys, true);
        const copies = new Set(journalKeys.filter(key => prior[key]).map(key => prior[key].id));
        if (copies.size) {
            const sectionKeys = previous.nodes.filter(node => node.type === 'file' && !__isPermanentCanvasNodeId(node.id))
                .map(node => __buildBcsSectionKey(node.id));
            const data = await __bcsStorageGet(sectionKeys, true);
            const contains = items => items.some(item => copies.has(item.id) || contains(item.children || []));
            for (const key of sectionKeys) {
                if (!Array.isArray(data[key]?.items)) throw new Error('无法核对上次移动的临时目标');
                if (contains(data[key].items)) {
                    throw new Error('上次移动已创建临时副本，请先核对永久来源和临时栏目「' +
                        (data[key].title || data[key].id) + '」，避免重复创建');
                }
            }
        }
        for (const key of journalKeys) {
            before[key] = prior[key];
            updates[key] = options.permanentSources[key];
            keys.push(key);
        }
    }
    const destinationsIntact = options.beforeSourceRemoval && await options.beforeSourceRemoval();
    if (!options.isCurrent()) throw new Error('操作期间栏目已变化，请重试');
    const saved = await __bcsStorageSet(updates, { immediate: true, locked: true, mergePending: false });
    const actual = await __bcsStorageGet(keys);
    if (!saved && keys.every(key => same(actual[key], before[key]))) return false;
    const complete = keys.every(key => actual[key] != null && same(actual[key], updates[key]));
    // Restore only a verified mix of our exact pre/post images under the
    // original lock. An unknown third version must never be rolled back.
    const torn = !complete && !options.newSectionId && !options.permanentSources &&
        options.onRestoring && keys.some(key => !same(actual[key], before[key])) &&
        keys.every(key => same(actual[key], before[key]) || same(actual[key], updates[key]));
    if (torn || (complete && destinationsIntact && !await destinationsIntact())) {
        const restore = {};
        for (const key of keys) if (!same(actual[key], before[key])) restore[key] = before[key];
        const timestamp = Math.max(Date.now(), options.timestamp + 1);
        restore[BCS_SIGNAL_KEY] = { __storage: 'bcs', kind: 'section-patch', sectionIds: ids, timestamp };
        options.onRestoring?.(timestamp);
        await __bcsStorageSet(restore, { immediate: true, locked: true, mergePending: false });
        const restored = await __bcsStorageGet(keys);
        if (keys.every(key => same(restored[key], before[key]))) {
            throw new Error(torn ? '移动未完整保存，已恢复原栏目，请重试' : '永久目标在保存期间已变化');
        }
        throw Object.assign(new Error('无法确认临时来源是否已恢复'), { transferUncertain: true });
    }
    if (complete) {
        // Only the caller knows when the draft has become the live tree.
        for (const id of ids) options.confirmedTrees?.set(id, actual[__buildBcsSectionKey(id)]);
        return true;
    }
    throw Object.assign(new Error('无法确认写入结果，请重新加载并核对来源和目标'), { transferUncertain: true });
}

async function __saveCanvasSectionDeltaToBcsStorage(deltaInput, options = {}) {
    try {
        if (__isBcsWriteSuspendedByCanvasLifecycle()) return null;
        const delta = __normalizeBcsSectionDeltaInput(deltaInput);
        if (!delta.upsertSections.length && !delta.deleteSectionIds.length) return null;

        const stateSource = delta.state || (deltaInput && deltaInput.state);
        const state = options && options.alreadyPersisted === true
            ? stateSource
            : __buildPersistedCanvasState(stateSource, options);
        if (!state || typeof state !== 'object') return null;

        const timestamp = Number(options && options.timestamp) || Number(state.timestamp) || Date.now();
        state.timestamp = timestamp;

        const fileRefs = __collectBcsFileRefsFromState(state, {
            exportRoot: __getBcsExportRootCached(),
            exportFormat: __getBcsExportFormatCached()
        });
        const storage = await __bcsStorageGet([BCS_CANVAS_KEY]);
        const canvasData = __buildBcsCanvasDataFromState(state, fileRefs, {
            storageMap: storage,
            alreadyPersisted: true,
            preferStoragePermanentLayout: options && options.preferStoragePermanentLayout === true
        });
        const meta = __buildBcsMetaPayloadFromState(state);
        const updates = {
            [BCS_META_KEY]: meta,
            [BCS_CANVAS_KEY]: __formatObsidianCanvasJson({
                nodes: Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes : [],
                edges: Array.isArray(canvasData && canvasData.edges) ? canvasData.edges : []
            })
        };
        const upsertSectionIds = [];
        delta.upsertSections.forEach((section) => {
            const id = String(section && section.id || '').trim();
            if (!id) return;
            const payload = __buildBcsSectionPayloadFromSection(section);
            if (!payload) return;
            // Establish the baseline at creation, before the first edit on
            // this page could mistake a remote move for its own last write.
            if (!options.beforeSections) __trackBcsSectionPatch(section, payload, true);
            updates[__buildBcsSectionKey(id)] = payload;
            upsertSectionIds.push(id);
        });

        const removalKeys = delta.deleteSectionIds
            .map((id) => __buildBcsSectionKey(id))
            .filter(Boolean);
        // Keep the original records until the replacement manifest and any
        // renamed sections have been written successfully.
        if (removalKeys.length) __dropPendingBcsStorageKeys(removalKeys);

        const signal = __buildBcsCanvasSectionDeltaSignal(upsertSectionIds, delta.deleteSectionIds, timestamp);
        signal.meta = meta;
        updates[BCS_SIGNAL_KEY] = signal;

        const saved = options.beforeSections
            ? await __commitBcsBookmarkTransfer(updates, upsertSectionIds, options)
            : await __bcsStorageSet(updates, { immediate: !!(options && options.immediate) });
        if (!saved || (!options.beforeSections && __isBcsWriteSuspendedByCanvasLifecycle())) return null;
        if (upsertSectionIds.some(id => __bcsPatchVersions.get(updates[__buildBcsSectionKey(id)])?.conflict)) return null;
        if (removalKeys.length && !await __bcsStorageRemove(removalKeys)) return null;
        try {
            saveSharedState(BCS_SIGNAL_KEY, signal);
        } catch (_) { }

        return {
            upsertSectionIds,
            deleteSectionIds: delta.deleteSectionIds,
            timestamp,
            nodeCount: Array.isArray(canvasData && canvasData.nodes) ? canvasData.nodes.length : 0,
            edgeCount: Array.isArray(canvasData && canvasData.edges) ? canvasData.edges.length : 0
        };
    } catch (e) {
        if (options.beforeSections) throw e;
        console.warn('[Canvas] BCS canvas/section delta 写入失败:', e);
        return null;
    }
}

function __normalizeBcsSectionPatchInputs(sectionInputs) {
    const sourceList = Array.isArray(sectionInputs) ? sectionInputs : [sectionInputs];
    const sectionById = new Map();
    sourceList.forEach((section) => {
        if (!section || typeof section !== 'object') return;
        const id = String(section.id || '').trim();
        if (!id) return;
        sectionById.set(id, section);
    });
    return Array.from(sectionById.values());
}

function __buildBcsSectionPatchSignal(sectionIds, timestamp) {
    let ids = Array.isArray(sectionIds)
        ? sectionIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];

    const pendingSignal = __getPendingBcsStorageSignal();

    if (pendingSignal && pendingSignal.__storage === 'bcs') {
        if (pendingSignal.kind === 'section-patch') {
            ids = Array.from(new Set([
                ...((Array.isArray(pendingSignal.sectionIds) ? pendingSignal.sectionIds : [])
                    .map((id) => String(id || '').trim())
                    .filter(Boolean)),
                ...ids
            ]));
        } else if (pendingSignal.kind === 'canvas-section-delta' || pendingSignal.kind === 'canvas-patch') {
            return __buildBcsCanvasSectionDeltaSignal(ids, [], timestamp);
        } else {
            return {
                __storage: 'bcs',
                timestamp: Math.max(Number(pendingSignal.timestamp) || 0, Number(timestamp) || Date.now())
            };
        }
    }

    return {
        __storage: 'bcs',
        kind: 'section-patch',
        sectionIds: ids,
        timestamp: Number(timestamp) || Date.now()
    };
}

async function __saveTempSectionsToBcsStorage(sectionInputs, options = {}) {
    try {
        if (__isBcsWriteSuspendedByCanvasLifecycle()) return null;
        const sections = __normalizeBcsSectionPatchInputs(sectionInputs);
        if (!sections.length) return null;

        const timestamp = Number(options && options.timestamp) || Date.now();
        const updates = {};
        const sectionIds = [];

        sections.forEach((section) => {
            const id = String(section && section.id || '').trim();
            if (!id) return;
            const payload = __buildBcsSectionPayloadFromSection(section);
            if (!payload) return;
            if (!options.beforeSections) __trackBcsSectionPatch(section, payload, false, options);
            updates[__buildBcsSectionKey(id)] = payload;
            sectionIds.push(id);
        });

        if (!sectionIds.length) return null;

        if (!(options && options.skipMeta === true)) {
            updates[BCS_META_KEY] = __buildBcsMetaPayloadFromState({
                ...(options && options.state && typeof options.state === 'object' ? options.state : {}),
                timestamp
            });
        }

        const signal = __buildBcsSectionPatchSignal(sectionIds, timestamp);
        if (updates[BCS_META_KEY] && typeof updates[BCS_META_KEY] === 'object') {
            signal.meta = updates[BCS_META_KEY];
        }
        updates[BCS_SIGNAL_KEY] = signal;

        const saved = options.beforeSections
            ? await __commitBcsBookmarkTransfer(updates, sectionIds, options)
            : await __bcsStorageSet(updates, { immediate: !!(options && options.immediate) });
        if (!saved || (!options.beforeSections && __isBcsWriteSuspendedByCanvasLifecycle())) return null;
        if (sectionIds.some(id => __bcsPatchVersions.get(updates[__buildBcsSectionKey(id)])?.conflict)) return null;
        try {
            saveSharedState(BCS_SIGNAL_KEY, signal);
        } catch (_) { }

        return {
            sectionIds,
            timestamp: signal.timestamp
        };
    } catch (e) {
        if (options.beforeSections) throw e;
        console.warn('[Canvas] BCS 临时栏目 section patch 写入失败:', e);
        return null;
    }
}

async function __loadTempSectionsFromBcs(sectionIds, options = {}) {
    try {
        const ids = Array.from(new Set((Array.isArray(sectionIds) ? sectionIds : [sectionIds])
            .map((id) => String(id || '').trim())
            .filter(Boolean)));
        if (!ids.length) return [];

        const keys = ids.map((id) => __buildBcsSectionKey(id)).filter(Boolean);
        const storage = await __bcsStorageGet(keys);
        return ids.map((id) => {
            const key = __buildBcsSectionKey(id);
            const payload = storage && storage[key] && typeof storage[key] === 'object'
                ? storage[key]
                : null;
            if (payload && !payload.id) payload.id = id;
            return {
                id,
                payload
            };
        });
    } catch (e) {
        if (!(options && options.silent === true)) {
            console.warn('[Canvas] BCS 临时栏目 section patch 读取失败:', e);
        }
        return [];
    }
}

async function __loadCanvasTempStateFromBcs(options = {}) {
    try { await __migrateLegacyTempSectionKeysOnce(); } catch (_) {}
    const bundle = await __loadCanvasTempStateBundleFromBcs(options);
    return bundle ? bundle.state : null;
}

async function __loadCanvasManifestFromBcs(options = {}) {
    try {
        const storage = await __bcsStorageGet([BCS_META_KEY, BCS_CANVAS_KEY]);
        const meta = storage ? storage[BCS_META_KEY] : null;
        if (!__isBcsMetaPayload(meta)) return null;
        const canvas = __readBcsCanvasPayload(storage ? storage[BCS_CANVAS_KEY] : null) || {};
        return {
            meta,
            canvas: {
                nodes: Array.isArray(canvas.nodes) ? canvas.nodes : [],
                edges: Array.isArray(canvas.edges) ? canvas.edges : []
            },
            storage
        };
    } catch (e) {
        if (!(options && options.silent === true)) {
            console.warn('[Canvas] BCS canvas manifest 读取失败:', e);
        }
        return null;
    }
}

async function __loadCanvasTempStateBundleFromBcs(options = {}) {
    // Only a successful read of an empty store may trigger first-run seeding.
    const startup = options.startupRestore === true;
    const signal = startup ? options.signal : null;
    signal?.throwIfAborted();
    const keys = startup ? [BCS_META_KEY, BCS_CANVAS_KEY] : [BCS_META_KEY, BCS_CANVAS_KEY, BCS_PERM_MAIN_KEY];
    const initialStorage = await __bcsStorageGet(keys, startup);
    signal?.throwIfAborted();
    const meta = initialStorage[BCS_META_KEY];
    const canvasRaw = initialStorage[BCS_CANVAS_KEY];
    if (!__isBcsMetaPayload(meta)) {
        if (startup && (meta != null || canvasRaw != null)) throw new Error('Invalid canvas metadata');
        return null;
    }
    const canvas = __readBcsCanvasPayload(canvasRaw, { requireNodes: startup });
    if (!canvas) throw new Error('Invalid canvas layout');
    const nodes = canvas.nodes;

    // A rendering failure must never abort the data restore.
    try { options?.onLayout?.(nodes, initialStorage); } catch (error) {
        console.warn('[Canvas] Skipping initial card layout', error);
    }

    // Text, groups and permanent views have no temporary section payload.
    const sectionKeys = nodes
        .filter(node => node?.id && node.type !== 'text' && node.type !== 'group' && !__isPermanentCanvasNodeId(node.id))
        .map(node => BCS_SECTION_PREFIX + node.id);
    const sectionStorage = sectionKeys.length ? await __bcsStorageGet(sectionKeys, startup) : {};
    signal?.throwIfAborted();

    const storage = {
        ...initialStorage,
        ...sectionStorage
    };

    try {
        __canonicalizeBcsCanvasStorageIfNeeded(storage, {
            immediate: true
        });
    } catch (_) { }
    const mergedOptions = { skipValidation: true, ...options };
    return {
        state: __buildCanvasTempStateFromBcsStorage(storage, meta, mergedOptions),
        storage
    };
}

function __buildCanvasTempStateFromBcsStorage(storageMap, metaPayload, options = {}) {
    const storage = storageMap && typeof storageMap === 'object' ? storageMap : {};
    const meta = metaPayload && typeof metaPayload === 'object' ? metaPayload : {};
    const canvasRaw = storage[BCS_CANVAS_KEY];
    const canvas = __readBcsCanvasPayload(canvasRaw);
    const nodes = Array.isArray(canvas && canvas.nodes) ? canvas.nodes : [];
    const edges = Array.isArray(canvas && canvas.edges) ? canvas.edges : [];

    const nodeById = new Map();
    nodes.forEach((node) => {
        if (!node || !node.id) return;
        nodeById.set(String(node.id), node);
    });

    const tempState = {
        sections: [],
        mdNodes: [],
        edges: [],
        tempSectionCounter: Number(meta.tempSectionCounter) || 0,
        tempItemCounter: Number(meta.tempItemCounter) || 0,
        mdNodeCounter: Number(meta.mdNodeCounter) || 0,
        edgeCounter: Number(meta.edgeCounter) || 0,
        colorCursor: Number(meta.colorCursor) || 0,
        tempSectionLastColor: meta.tempSectionLastColor || getTempSectionDefaultColor(),
        tempSectionPrevColor: Object.prototype.hasOwnProperty.call(meta, 'tempSectionPrevColor') ? meta.tempSectionPrevColor : null,
        timestamp: Number(meta.timestamp) || Date.now()
    };

    const rootMeta = storage[BCS_PERM_MAIN_KEY]?.rootMeta;
    if (rootMeta) __persistPermanentRootMetaStorageValue(rootMeta);

    const sectionPayloadById = new Map();
    Object.keys(storage).forEach((key) => {
        if (!key || !key.startsWith(BCS_SECTION_PREFIX)) return;
        const id = key.slice(BCS_SECTION_PREFIX.length);
        if (!id) return;
        const payload = storage[key];
        if (!payload || typeof payload !== 'object') return;
        if (!payload.id) payload.id = id;
        sectionPayloadById.set(String(id), payload);
    });

    const orderedSectionIds = [];
    const seenSectionIds = new Set();
    nodes.forEach((node) => {
        const id = String(node && node.id || '').trim();
        if (!id || !sectionPayloadById.has(id) || seenSectionIds.has(id)) return;
        seenSectionIds.add(id);
        orderedSectionIds.push(id);
    });
    Array.from(sectionPayloadById.keys())
        .sort((a, b) => String(a).localeCompare(String(b)))
        .forEach((id) => {
            if (seenSectionIds.has(id)) return;
            seenSectionIds.add(id);
            orderedSectionIds.push(id);
        });

    orderedSectionIds.forEach((id) => {
        const payload = sectionPayloadById.get(id);
        if (!payload) return;
        const layout = nodeById.get(id) || null;
        const convertedColor = layout && layout.color ? convertObsidianColor(layout.color) : null;
        const section = __buildRuntimeTempSectionFromProtocol(payload, {
            startupRestore: options?.startupRestore === true,
            sectionId: id,
            x: layout ? layout.x : 0,
            y: layout ? layout.y : 0,
            width: layout ? layout.width : 0,
            height: layout ? layout.height : 0,
            color: convertedColor || getTempSectionDefaultColor(payload),
            pinned: false
        });
        if (section) tempState.sections.push(section);
    });

    const { isEn } = __getLang();

    nodes.forEach((node) => {
        if (!node || !node.id) return;

        if (node.type === 'group') {
            const labelRaw = (typeof node.label === 'string') ? node.label : '';
            const convertedColor = convertObsidianColor(node.color);
            const isHex = convertedColor && convertedColor.startsWith('#');

            tempState.mdNodes.push({
                id: node.id,
                type: 'md',
                subtype: 'card-group',
                x: node.x,
                y: node.y,
                width: node.width,
                height: node.height,
                label: labelRaw || (isEn ? 'Card Group' : '卡片组'),
                color: null,
                colorHex: isHex ? convertedColor : null,
                pinned: false
            });
            return;
        }

        if (node.type === 'text') {
            const convertedColor = convertObsidianColor(node.color);
            const isHex = convertedColor && convertedColor.startsWith('#');
            const isBlankCard = node.id && String(node.id).startsWith('md-node-');

            tempState.mdNodes.push({
                id: node.id,
                x: node.x,
                y: node.y,
                width: node.width,
                height: node.height,
                color: isHex ? null : node.color,
                colorHex: isHex ? convertedColor : null,
                text: String(node.text || ''),
                subtype: isBlankCard ? CANVAS_PLUGIN_MARKDOWN_SUBTYPE : CANVAS_NATIVE_TEXT_SUBTYPE,
                source: isBlankCard ? CANVAS_PLUGIN_MARKDOWN_SOURCE : CANVAS_NATIVE_TEXT_SOURCE,
                canvasTextKind: isBlankCard ? 'blank' : 'native'
            });
        }
    });

    tempState.edges = edges.map((edge) => {
        const convertedColor = convertObsidianColor(edge.color);
        const isHex = convertedColor && convertedColor.startsWith('#');
        const fromEnd = edge && edge.fromEnd === 'arrow' ? 'arrow' : 'none';
        const toEnd = edge && edge.toEnd === 'none' ? 'none' : 'arrow';
        const direction = (fromEnd === 'arrow' && toEnd === 'arrow')
            ? 'both'
            : (toEnd === 'arrow' ? 'forward' : 'none');

        return {
            id: edge.id,
            fromNode: edge.fromNode,
            toNode: edge.toNode,
            fromSide: edge.fromSide || '',
            toSide: edge.toSide || '',
            label: edge.label || '',
            direction,
            color: isHex ? null : edge.color,
            colorHex: isHex ? convertedColor : null
        };
    });

    return __buildCanvasTempStateProtocolView(tempState, options);
}
