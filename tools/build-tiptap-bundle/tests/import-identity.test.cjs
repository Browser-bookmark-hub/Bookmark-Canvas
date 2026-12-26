const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const base = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const read = name => fs.readFileSync(path.join(base, name), 'utf8');
const plain = data => JSON.parse(JSON.stringify(data));
function extract(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  const endings = /\n[ \t]*}/g;
  endings.lastIndex = start;
  let match;
  while ((match = endings.exec(source))) {
    const text = source.slice(start, endings.lastIndex);
    try { new vm.Script(text); return text; } catch (_) { }
  }
  throw new Error(name);
}
function harness() {
  const dom = new JSDOM('<!doctype html>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const c = dom.getInternalVMContext();
  const state = { tempSections: [], mdNodes: [], edges: [] };
  Object.assign(c, {
    console, structuredClone, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, CanvasState: state,
    __getLang: () => ({ isEn: false }), currentLang: 'zh_CN',
    __cloneCanvasProtocolJson: structuredClone, __normalizePositiveInt: n => Number(n) > 0 ? Number(n) : null,
    toAlphaLabel: n => String.fromCharCode(64 + n),
    __normalizeCanvasRichHtml: s => s, __coerceDescriptionSourceToHtml: s => s,
    __getDefaultTempColorLockedState: () => false,
    getTempSectionDefaultColor: () => '#00ff00', getTempSectionBaseSize: () => ({ width: 300, height: 400 }),
    __resolveCanvasImportPlacement: () => ({ x: 0, y: 0 }),
    formatTimestampForTitle: () => 'date', renderTempNode() {}, applyTempSectionAutoSizeIfNeeded() {},
    saveCanvasSectionDelta: async () => true, showCanvasToast() {}, pulseBreathingEffect() {},
    __getCanvasViewPartitionKey: () => 'page',
    __buildCanvasPartitionedViewStateKey: (kind, key, surface = 'page') => `view:${kind}:${surface}:${key}`,
    __getTempSectionScrollBaseKey: id => `temp-scroll:${id}`,
    CANVAS_VIEW_STATE_STORAGE_NS: 'view', PERMANENT_SECTION_SCROLL_KEY: 'permanent-scroll',
    __normalizePermanentViewDescriptionMarkdown: s => s,
    __normalizePermanentViewCardState: x => x || {},
    __normalizeCanvasMarkdownPath: s => s,
    SPECIAL_TEMP_SOURCE_SET: new Set(), __isSpecialTempSection: s => s.tempKind === 'special',
    convertObsidianColor: x => x, __escapeHtml: s => String(s),
  });
  vm.runInContext(read('storageBCS/storageBCS_core.js'), c);
  vm.runInContext(read('transfer_AI_sync/import-export-transfer-feature.js'), c);
  const canvas = read('bookmark_canvas_module.js');
  for (const name of ['__extractPermanentLayoutFromCanvasNodes', '__isSpecialTempSource', 'buildTempSectionIdFromMeta']) vm.runInContext(extract(canvas, name), c);
  c.permanentBookmarkDateCache = new Map();
  for (const name of ['parseTempItemIdCreationDateForSearch', 'getBookmarkItemCreationTime']) vm.runInContext(extract(read('search/search.js'), name), c);
  return { c, dom, state, close: () => dom.window.close() };
}
test('ledger lookup only accepts persisted sync IDs from the matching tree generation', async () => {
  const h = harness();
  try {
    const storage = {
      'bcs:perm:main': { generation: 'new', descriptionMd: '', tree: {
        id: '0', title: '', children: [{ id: '11', title: 'A', url: 'https://example.test' }]
      } }
    };
    h.c.__bcsStorageGet = async () => structuredClone(storage);
    const readStored = () => h.c.__readPermanentMainContentFromBcs({
      requireStoredIdentityMap: true, skipIdentityMapHeal: true
    });
    assert.equal(await readStored(), null);
    const mapping = { generation: 'old', identityMap: [{ id: '11', syncId: 'syncId_a' }] };
    storage['bcs:perm:main-identity-map'] = mapping;
    assert.equal(await readStored(), null);
    mapping.generation = 'new';
    assert.deepEqual(plain((await readStored()).identityMap), mapping.identityMap);
  } finally { h.close(); }
});

function assertLocalCreation(c, item) {
  const now = new c.Date();
  const day = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
  for (const key of ['creationTime', 'dateAdded', 'createdAt', 'createTime', 'date_added']) assert.equal(item[key], undefined, key);
  // No mounted canvas/rawItem or original metadata is needed to read the new date.
  assert.equal(c.getBookmarkItemCreationTime({ id: item.id, source: 'temporary' }).dateOnly, day);
}
const tree = () => ({ id: 'sync-root', title: '', children: [{ id: 'sync-folder', title: 'Folder', folderType: 'bookmarks-bar', dateAdded: 1700000000000, children: [
  { id: 'sync-book', title: 'Book', url: 'https://example.test', creationTime: { precision: 'date', value: '2020-02-29' } },
  { id: 'sync-unknown', title: 'Unknown', url: 'https://unknown.test', creationTime: { precision: 'unknown' }, dateAdded: 1800000000000 }
] }] });
function files(c, copiesOnly = false) {
  const nodes = [
    ...(!copiesOnly ? [{ id: 'permanent-section', type: 'file', file: 'Permanent/永久栏目1.json', x: 0, y: 0, width: 400, height: 400 }] : []),
    { id: 'permanent-section-copy-b', type: 'file', file: 'Permanent/永久栏目2.json', x: 500, y: 0, width: 400, height: 400 },
    { id: 'permanent-section-copy-c', type: 'file', file: 'Permanent/永久栏目3.json', x: 900, y: 0, width: 400, height: 400 }
  ];
  const data = { ...(copiesOnly ? { packageScope: 'subset' } : {}), nodes, edges: [] };
  const main = { sectionType: 'permanent', format: 'bookmark-canvas-section', schemaVersion: 3, slot: 'A', fileRole: 'primary', tree: tree(), descriptionMd: 'Main', identityMap: [{ syncId: 'sync-book', tags: [{ color: 'red', text: 'Tag' }], note: 'Note' }] };
  const map = new c.Map();
  const put = (name, value) => map.set(name, new TextEncoder().encode(JSON.stringify(value)));
  put('sample.canvas', data);
  put('Permanent/永久栏目1.json', main);
  for (const [slot, n] of [['B', 2], ['C', 3]]) put(`Permanent/永久栏目${n}.json`, { sectionType: 'permanent', slot, fileRole: 'copy-anchor', anchorOnly: true, inheritFrom: '永久栏目1.json', descriptionMd: slot });
  return map;
}
test('three independent imports remap every permanent view and preserve tags and notes', async () => {
  const h = harness();
  try {
    const source = files(h.c);
    const allIds = new Set();
    for (let i = 0; i < 3; i++) {
      const parsed = await h.c.parseCanvasPackageFromFolderFiles(source, 'sample');
      const result = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
      assert.equal(result.remappedNodes.tempSections.length, 3);
      assert.deepEqual(Array.from(result.remappedNodes.tempSections, s => s.descriptionMd), ['Main', 'B', 'C']);
      for (const section of result.remappedNodes.tempSections) {
        assert.match(section.id, /^temp-section-导入(?:-[2-9])?$/);
        assert.match(section.lineageScope, /^temp-lineage-[a-z0-9]{7}$/);
        const visit = items => items.forEach(item => {
          assert.match(item.id, /^tempId_\d{8}_hash_[a-z0-9]{7}$/);
          assert.ok(!allIds.has(item.id)); allIds.add(item.id);
          assert.equal(item.sectionId, section.id);
          for (const child of item.children || []) assert.equal(child.parentId, item.id);
          visit(item.children || []);
        });
        visit(section.items);
        assertLocalCreation(h.c, section.items[0]);
        assertLocalCreation(h.c, section.items[0].children[0]);
        assert.equal(section.items[0].children[0].note, 'Note');
        assert.equal(section.items[0].children[0].tags[0].text, 'Tag');
        assertLocalCreation(h.c, section.items[0].children[1]);
        assert.equal(section.items[0].children[1].dateAdded, undefined);
      }
      h.state.tempSections.push(...result.remappedNodes.tempSections);
    }
    assert.equal(allIds.size, 27);
  } finally { h.close(); }
});
test('copy-only package loads its primary dependency without adding the main card', async () => {
  const h = harness();
  try {
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(files(h.c, true), 'sample');
    const result = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
    assert.equal(result.remappedNodes.tempSections.length, 2);
    assert.equal(result.remappedNodes.tempSections[0].items[0].children.length, 2);
    assert.equal(JSON.parse(parsed.storage['bcs:canvas']).packageScope, 'subset');
    const missing = files(h.c, true); missing.delete('Permanent/永久栏目1.json');
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(missing, 'sample'), /Missing permanent file/);
  } finally { h.close(); }
});
test('permanent dependencies prefer their sibling and reject ambiguous fallback paths', async () => {
  const h = harness();
  try {
    const input = files(h.c, true);
    const main = input.get('Permanent/永久栏目1.json');
    input.set('Other/永久栏目1.json', main);
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
    assert.equal(h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections.length, 2);
    input.delete('Permanent/永久栏目1.json');
    input.set('Another/永久栏目1.json', main);
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(input, 'sample'), /Ambiguous permanent file dependency/);
  } finally { h.close(); }
});
test('root-relative copy-only packages import from ZIP and folder aliases without an extra main card', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    const source = files(h.c, true);
    const rooted = new h.c.Map();
    for (const [name, bytes] of source) {
      const value = JSON.parse(new TextDecoder().decode(bytes));
      if (name.endsWith('.canvas')) value.nodes.forEach(node => { node.file = `sample/${node.file}`; });
      if (value.anchorOnly) value.inheritFrom = 'sample/Permanent/永久栏目1.json';
      rooted.set(`sample/${name}`, new TextEncoder().encode(JSON.stringify(value)));
    }
    const folder = new h.c.Map(rooted);
    for (const [name, bytes] of rooted) folder.set(name.slice('sample/'.length), bytes);
    const zip = h.c.__zipStore(Array.from(rooted, ([name, data]) => ({ name, data })));
    const parsedInputs = [
      await h.c.parseCanvasPackageFromZipFile({ name: 'sample.zip', arrayBuffer: () => zip.arrayBuffer() }),
      await h.c.parseCanvasPackageFromFolderFiles(folder, 'sample')
    ];
    const ids = new Set();
    for (const parsed of parsedInputs) {
      const canvas = JSON.parse(parsed.storage['bcs:canvas']);
      assert.equal(canvas.packageScope, 'subset');
      assert.equal(canvas.nodes.some(node => node.id === 'permanent-section'), false);
      const sections = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections;
      assert.equal(sections.length, 2);
      assert.deepEqual(Array.from(sections, section => section.descriptionMd), ['B', 'C']);
      for (const section of sections) {
        assert.equal(section.items[0].children[0].url, 'https://example.test');
        assert.ok(!ids.has(section.items[0].children[0].id));
        ids.add(section.items[0].children[0].id);
      }
    }
    folder.delete('sample/Permanent/永久栏目1.json');
    folder.delete('Permanent/永久栏目1.json');
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(folder, 'sample'), /Missing permanent file/);
  } finally { h.close(); }
});
test('manual ZIP and folder imports skip attachment bytes before reading files', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    for (const [dir, root] of [['附属文件', '导出/'], ['Attachments', 'Attachments/']]) {
      const name = root + dir + '/nested/extra.canvas';
      const data = new Uint8Array(128 * 1024);
      const entries = [{ name, data }, ...Array.from(files(h.c), ([key, data]) => ({ name: root + key, data }))];
      const zip = h.c.__zipStore(entries);
      const start = 30 + new TextEncoder().encode(name).length;
      const input = {
        name: 'sample.zip', size: zip.size,
        arrayBuffer: () => assert.fail('read the whole archive'),
        slice(from, to) {
          assert.ok(to <= start || from >= start + data.length, 'read an attachment range');
          return zip.slice(from, to);
        }
      };
      for (const importMode of ['snapshot', 'overwrite']) {
        const parsed = await h.c.parseCanvasPackageFromZipFile(input, { importMode });
        assert.ok(parsed.storage['bcs:perm:main'].tree);
      }
      let imported = false;
      const reads = [];
      h.c.__processImportedPackage = (_, storage) => { imported = !!storage['bcs:perm:main'].tree; };
      const selected = entries.map(({ name, data }) => ({
        webkitRelativePath: name,
        async arrayBuffer() { reads.push(name); return data.buffer; }
      }));
      await h.c.handleFolderImport({ target: { files: selected, __canvasImportOptions: { forceSnapshot: true } } });
      assert.ok(imported);
      assert.ok(!reads.includes(name));
    }
  } finally { h.close(); }
});

function enableAttachments(h, prefs = { visit: true, time: true }) {
  for (const script of ['tracking/canonical_url.js', 'canvas_export_info.js', 'canvas_info_manage.js']) {
    vm.runInContext(read(script), h.c);
  }
  h.c.localStorage.setItem('bcs-canvas-export-ledgers', JSON.stringify(prefs));
  const time = url => ({ canonicalUrl: url, archive: [0, 0, 0, 0], recentDays: { 9: [1, 1, 1, 1] } });
  h.c.SearchIndexDb = {
    readVisitLedgerForExport: async () => ({ record: {
      meta: { schemaVersion: 5, savedAt: 1, titleSignature: 'full', archiveCount: 1, bucketDaysCount: 2, knownTargetsCount: 2 },
      archiveItems: [['old.test', 1, 1, '', 'Old']],
      dayBuckets: [[1, [['old.test', 1, 1]]], [8, [['example.test', 2, 2]]]],
      variants: [['old.test', ['https://old.test']]], titleAliases: [['old.test', []]],
      missingTargets: [['old.test', 1]], knownTargets: ['example.test', 'old.test']
    } }),
    getAllTimeTrackingRecords: async () => [time('example.test'), time('old.test')],
    getTimeTrackingRecordsForUrls: async urls => Array.from(urls).filter(url => url === 'example.test').map(time)
  };
}

test('manual attachments use only exported IDs, filter all buckets and abort on ledger failure', async () => {
  const h = harness();
  try {
    enableAttachments(h);
    const section = { id: 'temp-section-A', label: 'A', title: 'Demo', items: [
      { id: 'one', type: 'bookmark', url: 'https://example.test' },
      { id: 'folder', type: 'folder', children: [{ id: 'two', url: 'http://www.example.test/#part' }] }
    ] };
    h.state.tempSections.push(section, { ...section, id: 'unselected', items: [{ id: 'outside', url: 'https://example.test' }] });
    let files;
    Object.assign(h.c, {
      getBlankNodeDefaultSize: () => ({ width: 300, height: 300 }),
      getTempSectionLabel: s => s.label, getCanvasExportDownloadFolder: () => 'exports',
      __buildExportGuide: async () => 'guide', __downloadCanvasZipPackage: data => { files = data; }
    });
    const run = () => h.c.exportCanvasTempGroupPackage([{ type: 'temp-section', id: section.id }]);
    await run();
    assert.ok(files.some(f => f.name.endsWith('/AGENTS.md')));
    const attachments = files.filter(f => f.name.includes('/附属文件/'));
    assert.equal(attachments.map(f => f.name.split('/').pop()).join(','), '访问统计账本.json,时间追踪账本.json');
    assert.equal(attachments.length, 2);
    for (const file of attachments) {
      const ledger = JSON.parse(new TextDecoder().decode(file.data));
      assert.equal(ledger.sectionMeta.scope.packageScope, 'subset');
      assert.match(ledger.sectionMeta.exportInfo, /局部包/);
      assert.match(ledger.limitations[0], /只读快照/);
      assert.equal(ledger.sectionMeta.scope.filteredByPackageUrls, true);
      assert.equal(ledger.sectionMeta.ranges.recentDays.start, ledger.ledger === 'visitStats' ? 8 : 9);
      if (ledger.ledger === 'visitStats') {
        assert.deepEqual(ledger.stores.visitStats.recordMeta, {
          schemaVersion: 5, savedAt: 1, archiveCount: 0, knownTargetsCount: 1, bucketDaysCount: 1
        });
      }
      const records = ledger.stores[ledger.ledger].records;
      assert.equal(records.length, 1);
      assert.deepEqual(records[0].bookmarks, [{ id: 'one' }, { id: 'two' }]);
    }
    h.c.currentLang = 'en';
    await run();
    assert.ok(files.some(f => f.name.endsWith('/Attachments/bookmark-canvas-visit-ledger.json')));
    assert.ok(files.some(f => f.name.endsWith('/Attachments/bookmark-canvas-time-tracking-ledger.json')));
    assert.ok(!files.some(f => f.name.includes('/附属文件/')));
    h.c.currentLang = 'zh_CN';
    files = null;
    h.c.SearchIndexDb.getTimeTrackingRecordsForUrls = async () => { throw Error('bad store'); };
    await assert.rejects(run(), /取消勾选.*bad store/);
    assert.equal(files, null);
    section.items = [];
    await run();
    assert.ok(!files.some(f => /\/(Attachments|附属文件)\//.test(f.name)));
    section.items = [{ id: 'only', url: 'https://example.test' }];
    h.c.localStorage.clear();
    h.c.SearchIndexDb.readVisitLedgerForExport = async () => { throw Error('not selected'); };
    await run();
    assert.ok(!files.some(f => /\/(Attachments|附属文件)\//.test(f.name)));
  } finally { h.close(); }
});

test('both context-menu exporters round-trip only selected cards through ZIP and folder readers', async () => {
  const h = harness();
  try {
    enableAttachments(h, { visit: true });
    const main = { type: 'permanent-section', id: 'permanent-section' };
    const b = { type: 'permanent-section', id: 'permanent-section-copy-b' };
    const c = { type: 'permanent-section', id: 'permanent-section-copy-c' };
    const note = { type: 'md-node', id: 'md-node-note', text: 'Note', x: 20, y: 20, width: 300, height: 300 };
    const group = { id: 'test-group', subtype: 'card-group', label: 'Copies', x: 0, y: 0, width: 800, height: 800 };
    h.state.mdNodes.push(group, note);
    h.state.edges.push({ id: 'link', fromNode: main.id, toNode: note.id, direction: 'both' });
    const copies = [{ id: 'b', displayIndex: 1 }, { id: 'c', displayIndex: 2 }];
    Object.assign(h.c, {
      Blob,
      __ensurePermanentSectionCopyDisplayIndexes: () => copies,
      __resolvePermanentViewShell: id => copies.find(copy => copy.id === id),
      __collectPermanentViewDescriptionMarkdown: id => `Copy ${id}`,
      __getExportGuideNamesFromStorage: () => [],
      __buildExportGuide: async () => '',
      getCanvasExportDownloadFolder: () => 'exports',
      getBlankNodeDefaultSize: () => ({ width: 300, height: 300 }),
      presetToHex: () => null,
      __ensureMdNodeMarkdownProtocol() {},
      __normalizeCanvasMarkdownSource: text => text,
      __deriveMdNodeMarkdownSource: node => node.text,
      getTempSectionLabel: section => section.label
    });
    h.c.CanvasProtocolBridge.buildExportSandbox = async () => ({ permMain: {
      sectionType: 'permanent', fileRole: 'primary', tree: tree(), descriptionMd: 'Main',
      identityMap: [{ syncId: 'sync-book', tags: [{ color: 'red', text: 'Tag' }], note: 'Note' }]
    } });
    h.c.CanvasProtocolBridge.processExportSandboxForExport = () => {};
    for (const members of [[b], [b, c], [main, note], [main, b]]) {
      h.c.__BCSCardGroup = { getRecursiveGeometricMembers: () => members };
      for (const grouped of [false, true]) {
        const downloads = [];
        h.c.__downloadCanvasZipPackage = (files, name) => downloads.push({ files, name });
        h.c.showCanvasToast = (msg, type) => {
          assert.equal(type, 'success');
          assert.equal(msg, `已导出：${downloads[0].name}`);
        };
        if (grouped) await h.c.exportCanvasCardGroupPackage(group);
        else await h.c.exportCanvasTempGroupPackage(members);
        assert.equal(downloads.length, 1);
        const [{ files: exported, name }] = downloads;
        assert.match(name, /-仅快照\.zip$/);
        const manifest = exported.find(file => file.name.endsWith('.canvas'));
        const readJson = file => JSON.parse(new TextDecoder().decode(file.data));
        const canvas = readJson(manifest);
        const attachments = exported.filter(file => file.name.includes('/附属文件/'));
        assert.equal(attachments.length, 1);
        assert.equal(readJson(attachments[0]).stores.visitStats.records[0].id, 'sync-book');
        assert.equal(canvas.packageScope, 'subset');
        assert.deepEqual(canvas.nodes.map(n => n.id).sort(), (grouped ? [...members, group] : members).map(n => n.id).sort());
        const primary = canvas.nodes.find(node => node.id === main.id);
        for (const node of canvas.nodes.filter(n => n.type === 'file')) {
          const payload = readJson(exported.find(file => file.name === node.file));
          if (node.id === main.id) {
            assert.ok(payload.tree.children.length);
            assert.equal(payload.packageScope, 'subset');
          } else {
            assert.equal(payload.fileRole, 'copy-anchor');
            assert.equal(payload.anchorOnly, true);
            assert.equal(payload.tree, undefined);
            assert.ok(exported.some(file => file.name === payload.inheritFrom));
            if (primary) assert.equal(payload.inheritFrom, primary.file);
          }
        }
        // External layout editors may drop the top-level marker.
        if (primary) delete canvas.packageScope;
        manifest.data = new TextEncoder().encode(JSON.stringify(canvas));
        const folder = new h.c.Map();
        for (const { name, data } of exported) {
          folder.set(name, data);
          folder.set(name.split('/').slice(1).join('/'), data);
        }
        const zip = h.c.__zipStore(exported);
        for (const parsed of [
          await h.c.parseCanvasPackageFromZipFile({ name, arrayBuffer: () => zip.arrayBuffer() }),
          await h.c.parseCanvasPackageFromFolderFiles(folder, manifest.name.split('/')[0])
        ]) {
          assert.equal(JSON.parse(parsed.storage['bcs:canvas']).packageScope, 'subset');
          await assert.rejects(h.c.__performOverwriteImport({ parsedStorage: parsed.storage }), /局部包/);
          const { remappedNodes, remappedEdges } = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
          const descriptions = members.filter(m => m !== note).map(m => m === main ? 'Main' : `Copy ${m.id.at(-1)}`);
          assert.deepEqual(Array.from(remappedNodes.tempSections, section => section.descriptionMd), descriptions);
          for (const section of remappedNodes.tempSections) {
            const book = section.items[0].children[0];
            assert.equal(book.url, 'https://example.test');
            assert.equal(book.note, 'Note');
            assert.equal(book.tags[0].text, 'Tag');
          }
          assert.equal(remappedNodes.mdNodes.length, canvas.nodes.length - descriptions.length);
          if (members.includes(note)) {
            assert.equal(remappedEdges[0].fromNode, remappedNodes.tempSections[0].id);
            assert.equal(remappedEdges[0].toNode, remappedNodes.mdNodes.find(n => n.id.startsWith('md-node-')).id);
            assert.equal(remappedEdges[0].direction, 'both');
          }
        }
      }
    }
  } finally { h.close(); }
});
test('partial and invalid packages hide the overwrite option while complete packages allow it', async () => {
  const h = harness();
  try {
    const style = h.c.document.createElement('style');
    style.textContent = read('bookmark_canvas.css').match(/\.import-mode-option(?:\[hidden\])?\s*\{[^}]+\}/g).join('\n');
    h.c.document.head.appendChild(style);
    h.c.CanvasProtocolBridge = {};
    for (const scope of ['subset', 'invalid', undefined, 'full']) {
      const selecting = h.c.showImportModeConfirmDialog({ packageScope: scope });
      const button = h.c.document.querySelector('[data-mode="overwrite"]');
      const blocked = scope !== undefined;
      assert.equal(button.disabled, blocked);
      assert.equal(h.c.getComputedStyle(button).display, blocked ? 'none' : 'flex');
      h.c.document.getElementById('importModeCancelBtn').click();
      await selecting;
    }
  } finally { h.close(); }
});
test('subset and invalid scope are rejected before any backup or browser writes', async () => {
  const h = harness();
  try {
    let writes = 0;
    h.c.CanvasProtocolBridge = { buildExportSandbox: () => { writes++; throw new Error('must not run'); } };
    for (const scope of ['subset', 'full', 'invalid', null]) {
      await assert.rejects(h.c.__performOverwriteImport({ parsedStorage: { 'bcs:canvas': JSON.stringify({ packageScope: scope }), 'bcs:perm:main': { tree: tree() } } }), /局部包|范围标记/);
      assert.equal(writes, 0);
    }
  } finally { h.close(); }
});
test('ZIP and folder readers reject full and other invalid scope markers in both import modes', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    for (const isEn of [false, true]) {
      h.c.currentLang = isEn ? 'en' : 'zh_CN';
      for (const scope of ['full', 'invalid', null]) {
        const input = files(h.c);
        const canvas = JSON.parse(new TextDecoder().decode(input.get('sample.canvas')));
        canvas.packageScope = scope;
        input.set('sample.canvas', new TextEncoder().encode(JSON.stringify(canvas)));
        const zip = h.c.__zipStore(Array.from(input, ([name, data]) => ({ name, data })));
        const expected = isEn ? /Invalid package scope/ : /范围标记无效/;
        for (const importMode of ['snapshot', 'overwrite']) {
          await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(input, 'sample', { importMode }), expected);
          await assert.rejects(h.c.parseCanvasPackageFromZipFile({ name: 'sample.zip', arrayBuffer: () => zip.arrayBuffer() }, { importMode }), expected);
        }
      }
    }
    assert.equal(h.state.tempSections.length, 0);
    assert.equal(h.state.mdNodes.length, 0);
  } finally { h.close(); }
});
test('snapshot imports retain nested items and edges but reset folder and scroll state', () => {
  const h = harness();
  try {
    const input = { sections: [{ id: 'old-section', items: [{ id: 'folder', title: 'Folder', children: [{ id: 'tempId_20200102_hash_abcde', title: 'Book', url: 'https://example.test' }] }], foldState: { expanded: ['folder'], collapsed: [] } }], mdNodes: [{ id: 'md-node-a', canvasTextKind: 'blank', text: '' }, { id: 'text-a', canvasTextKind: 'native', subtype: 'canvas-native-text', text: 'Native' }, { id: 'card-group-a', subtype: 'card-group' }], edges: [{ id: 'edge-a', fromNode: 'md-node-a', toNode: 'old-section' }, { id: 'outside', fromNode: 'md-node-a', toNode: 'local-card' }] };
    const sourceBefore = JSON.stringify(input);
    const result = h.c.__remapImportedData(input, { 'view:scroll:page:md-node-scroll:md-node-a': { top: 20 } });
    const [section] = result.remappedNodes.tempSections;
    assert.equal(section.foldState, undefined);
    assert.equal(section.items[0].children[0].parentId, section.items[0].id);
    assertLocalCreation(h.c, section.items[0].children[0]);
    assert.match(result.remappedNodes.mdNodes[0].id, /^md-node-[a-z0-9]{7}$/);
    assert.match(result.remappedNodes.mdNodes[1].id, /^native-node-[a-z0-9]{7}$/);
    assert.match(result.remappedNodes.mdNodes[2].id, /^card-group-[a-z0-9]{7}$/);
    assert.equal(result.remappedEdges.length, 1);
    assert.match(result.remappedEdges[0].id, /^edge-[a-z0-9]{7}$/);
    assert.equal(result.remappedEdges[0].toNode, section.id);
    assert.deepEqual(plain(result.remappedScrolls), {});
    assert.equal(JSON.stringify(input), sourceBefore);
    const roundTrip = h.c.__buildTempSectionJsonProtocol(section);
    const restored = h.c.__buildRuntimeTempSectionFromProtocol(roundTrip, { sectionId: section.id });
    assert.equal(restored.items[0].id, section.items[0].id, 'overwrite restoration retains IDs');
    const again = h.c.__remapImportedData({ sections: [restored], mdNodes: [], edges: [] }, {});
    assert.notEqual(again.remappedNodes.tempSections[0].items[0].id, section.items[0].id);
    assertLocalCreation(h.c, again.remappedNodes.tempSections[0].items[0].children[0]);
  } finally { h.close(); }
});
test('single JSON and HTML imports use fresh local IDs and dates', async () => {
  const h = harness();
  try {
    const json = JSON.stringify({ id: 'temp-section-A-1', sectionType: 'temporary', sectionMeta: { title: 'Test', label: 'A-1' }, items: [{ id: 'tempId_20180506_hash_abcde', title: 'Old', url: 'https://example.test' }] });
    const a = await h.c.importJsonBookmarks(json, 'test.json', { suppressSave: true });
    const b = await h.c.importJsonBookmarks(json, 'test.json', { suppressSave: true });
    assert.equal(a.section.id, 'temp-section-A-1');
    assert.equal(b.section.id, 'temp-section-A-1-2');
    assert.notEqual(a.section.items[0].id, b.section.items[0].id);
    const snapA = h.c.__remapImportedData({ sections: [{ id: 'temp-section-B-1', label: 'B-1', items: [] }], mdNodes: [], edges: [] }, {}).remappedNodes.tempSections[0];
    h.state.tempSections.push(snapA);
    const snapB = h.c.__remapImportedData({ sections: [{ id: 'temp-section-B-1', label: 'B-1', items: [] }], mdNodes: [], edges: [] }, {}).remappedNodes.tempSections[0];
    assert.equal(snapA.id, 'temp-section-B-1');
    assert.equal(snapB.id, 'temp-section-B-1-2');
    assertLocalCreation(h.c, a.section.items[0]);
    const html = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><H3 ADD_DATE="1600000000">Folder</H3><DL><DT><A HREF="https://example.test" ADD_DATE="1700000000">Book</A></DL></DL>';
    const result = await h.c.importHtmlBookmarks(html, 'test.html', { suppressSave: true });
    assertLocalCreation(h.c, result.section.items[0]);
    assertLocalCreation(h.c, result.section.items[0].children[0]);
    await assert.rejects(h.c.importJsonBookmarks(JSON.stringify({ sectionType: 'permanent', anchorOnly: true, inheritFrom: 'main.json' })), /主文件/);
  } finally { h.close(); }
});
test('new local imports discard all external date fields and use the current local date after reload', () => {
  const h = harness();
  try {
    const original = [{ id: 'tempId_20100102_hash_abcde', title: 'Folder', dateAdded: 1234, createdAt: '2001-01-01', createTime: 5678, date_added: '12345', creationTime: { precision: 'unknown' }, children: [{ id: 'old', title: 'Book', url: 'https://example.test', creationTime: { precision: 'date', value: '2020-02-29' }, tags: [{ text: 'Keep', color: 'red' }], note: 'Keep note' }] }];
    const first = h.c.__createImportIdentities().items(original, 'section');
    const exported = h.c.__buildTempSectionJsonProtocol({ id: 'section', title: 'Local', items: first });
    const restored = h.c.__buildRuntimeTempSectionFromProtocol(JSON.parse(JSON.stringify(exported)), { sectionId: 'section' });
    assert.equal(restored.items[0].id, first[0].id, 'restore keeps local IDs');
    assertLocalCreation(h.c, restored.items[0]);
    assertLocalCreation(h.c, restored.items[0].children[0]);
    const nextDay = new Date(); nextDay.setDate(nextDay.getDate() + 2);
    h.c.Date = class extends Date { constructor(...args) { super(...(args.length ? args : [nextDay.getTime()])); } static now() { return nextDay.getTime(); } };
    const next = h.c.__remapImportedData({ sections: [restored] }, {}).remappedNodes.tempSections[0];
    assert.notEqual(next.items[0].id, first[0].id);
    assertLocalCreation(h.c, next.items[0]);
    assertLocalCreation(h.c, next.items[0].children[0]);
    assert.equal(next.items[0].children[0].note, 'Keep note');
    assert.equal(original[0].id, 'tempId_20100102_hash_abcde');
  } finally { h.close(); }
});
test('independent JSON selections may repeat source IDs without merging parent and child selections', async () => {
  const h = harness();
  try {
    const child = { id: 'same', title: 'Book', url: 'https://example.test', dateAdded: 1234 };
    const result = await h.c.importJsonBookmarks(JSON.stringify([{ id: 'folder', title: 'Folder', children: [child] }, child, { ...child, title: 'Another section' }]), 'selection.json', { suppressSave: true });
    const items = result.section.items;
    const leaves = [items[0].children[0], items[1], items[2]];
    assert.equal(new Set(leaves.map(item => item.id)).size, 3);
    assert.equal(leaves[0].parentId, items[0].id);
    leaves.forEach(item => assertLocalCreation(h.c, item));
  } finally { h.close(); }
});
test('ambiguous IDs within a source tree fail before any mutation', () => {
  const original = [{ id: 'same', title: 'One' }, { id: 'same', title: 'Two' }];
  const h = harness();
  try { assert.throws(() => h.c.__createImportIdentities().items(original, 's'), /Duplicate item ID/); }
  finally { h.close(); }
  assert.equal(original[0].id, 'same');
});

test('scope marker survives serialization, including invalid input that must not become an unmarked package', () => {
  const h = harness();
  try {
    for (const value of ['full', 'subset', 'invalid', null]) {
      const restored = h.c.__readBcsCanvasPayload(h.c.__formatObsidianCanvasJson({ nodes: [], edges: [], packageScope: value }));
      assert.equal(restored.packageScope, value);
    }
    assert.equal(h.c.__readBcsCanvasPayload(h.c.__formatObsidianCanvasJson({ nodes: [], edges: [] })).packageScope, undefined);
  } finally { h.close(); }
});
test('an undefined scope serializes as an unmarked package and duplicate card errors are localized', () => {
  const h = harness();
  try {
    const canvas = JSON.parse(h.c.__formatObsidianCanvasJson({ nodes: [], edges: [], packageScope: undefined }));
    assert.equal(Object.hasOwn(canvas, 'packageScope'), false);
    for (const isEn of [false, true]) {
      h.c.currentLang = isEn ? 'en' : 'zh_CN';
      assert.match(h.c.__getCanvasImportErrorMessage(new Error('Duplicate canvas node ID: duplicate-card')), isEn ? /Duplicate card ID: duplicate-card/ : /卡片 ID 重复：duplicate-card/);
    }
  } finally { h.close(); }
});
test('complete exports omit scope and round-trip through folder and ZIP imports', async () => {
  const h = harness();
  try {
    const snapshot = {
      permMain: { sectionType: 'permanent', fileRole: 'primary', tree: tree() },
      permCopies: {},
      tempState: { sections: [], mdNodes: [], edges: [] },
      canvasState: { nodes: [], edges: [] }
    };
    Object.assign(h.c, {
      Blob,
      __ensurePermanentSectionCopyDisplayIndexes: () => [],
      __getExportGuideNamesFromStorage: () => [],
      __buildExportGuide: async () => '',
      getCanvasExportDownloadFolder: () => 'exports',
      getBlankNodeDefaultSize: () => ({ width: 300, height: 300 }),
      alert() {},
      chrome: { runtime: {}, downloads: { download() {} } }
    });
    h.c.CanvasProtocolBridge.buildExportSandbox = async () => structuredClone(snapshot);
    h.c.CanvasProtocolBridge.processExportSandboxForExport = () => {};
    h.c.__readPermanentSectionCopies = () => [{ id: 'newer-copy', left: 500, top: 500 }];
    enableAttachments(h);
    const bundle = h.c.__buildBcsObsidianPackageFilesFromSnapshot(snapshot, { exportRoot: 'sample', isEn: true });
    assert.ok(!bundle.files.some(f => /\/(Attachments|附属文件)\//.test(f.name)));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(bundle.files.find(f => f.name.endsWith('.canvas')).data)).nodes.map(n => n.id), ['permanent-section']);
    h.c.__readPermanentSectionCopies = () => [];
    const folderFiles = new h.c.Map(bundle.files.map(file => [file.name, file.data]));
    const folder = await h.c.parseCanvasPackageFromFolderFiles(folderFiles, 'sample');
    assert.equal(Object.hasOwn(JSON.parse(folder.storage['bcs:canvas']), 'packageScope'), false);
    assert.equal(folder.storage['bcs:perm:main'].tree.children[0].children[0].url, 'https://example.test');

    let zipBlob;
    h.c.URL.createObjectURL = blob => { zipBlob = blob; return 'blob:export-test'; };
    await h.c.exportCanvasPackage({ vaultPrefix: 'Personal/Bookmarks/sample' });
    assert.equal(h.c.document.getElementById('canvasExportVaultPrefixDialog'), null);
    assert.ok(zipBlob, 'local export generated a ZIP');
    const entries = await h.c.__unzipStore(await zipBlob.arrayBuffer());
    const canvas = JSON.parse(new TextDecoder().decode(entries.get('sample/sample.canvas')));
    assert.ok(canvas.nodes.find(n => n.id === 'permanent-section').file.startsWith('Personal/Bookmarks/sample/'));
    for (const [name, kind] of [['访问统计账本', 'visitStats'], ['时间追踪账本', 'timeTracking']]) {
      const bytes = entries.get('sample/附属文件/' + name + '.json');
      const ledger = JSON.parse(new TextDecoder().decode(bytes));
      const records = ledger.stores[kind].records;
      assert.equal(records.find(r => r.canonicalUrl === 'example.test').id, 'sync-book');
      assert.equal(records.find(r => r.canonicalUrl === 'old.test').id, undefined);
      assert.equal(ledger.sectionMeta.scope.packageScope, undefined);
    }
    const folderWithAttachments = await h.c.parseCanvasPackageFromFolderFiles(entries, 'sample');
    assert.equal(folderWithAttachments.tempState.sections.length, 0);
    const zip = await h.c.parseCanvasPackageFromZipFile({ name: 'sample.zip', arrayBuffer: () => zipBlob.arrayBuffer() });
    assert.equal(Object.hasOwn(JSON.parse(zip.storage['bcs:canvas']), 'packageScope'), false);
    assert.equal(zip.storage['bcs:perm:main'].tree.children[0].children[0].url, 'https://example.test');
    for (const parsed of [folder, zip]) {
      assert.equal(h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections.length, 1);
    }
    h.c.__ensurePermanentSectionCopyDisplayIndexes = () => [{ id: 'b', displayIndex: 1 }];
    h.c.__resolvePermanentViewShell = () => ({ id: 'b', displayIndex: 1 });
    h.c.__collectPermanentViewDescriptionMarkdown = () => 'Copy';
    await h.c.exportCanvasPackage({ vaultPrefix: 'Personal/Bookmarks/sample' });
    const withCopy = await h.c.__unzipStore(await zipBlob.arrayBuffer());
    const anchor = [...withCopy].filter(([name]) => name.endsWith('.json') && !name.includes('/附属文件/'))
      .map(([, bytes]) => JSON.parse(new TextDecoder().decode(bytes))).find(row => row.anchorOnly);
    assert.equal(anchor.inheritFrom, canvas.nodes.find(n => n.id === 'permanent-section').file);
    h.c.currentLang = 'en';
    await h.c.exportCanvasPackage({ vaultPrefix: 'Personal/Bookmarks/sample' });
    const english = await h.c.__unzipStore(await zipBlob.arrayBuffer());
    assert.ok(![...english.keys()].some(name => name.includes('/附属文件/')));
    for (const name of ['visit', 'time-tracking']) {
      const bytes = english.get('sample/Attachments/bookmark-canvas-' + name + '-ledger.json');
      const ledger = JSON.parse(new TextDecoder().decode(bytes));
      assert.match(ledger.sectionMeta.exportInfo, /Each record covers one canonical URL/);
      assert.match(ledger.limitations[0], /read-only snapshot/);
    }
  } finally { h.close(); }
});
test('unmarked overwrite confirmation describes its effect without calling the package old', async () => {
  for (const isEn of [false, true]) {
    const h = harness();
    try {
      h.c.currentLang = isEn ? 'en' : 'zh_CN';
      h.c.CanvasProtocolBridge = {};
      const messages = [];
      h.c.confirm = message => { messages.push(message); return true; };
      const selecting = h.c.showImportModeConfirmDialog({ defaultMode: 'overwrite' });
      h.c.document.getElementById('importModeConfirmBtn').click();
      const selected = await selecting;
      assert.equal(selected.mode, 'overwrite');
      assert.equal(selected.overwriteConfirmed, true);
      assert.equal(messages.length, 1);
      assert.match(messages[0], isEn ? /replace the entire canvas/ : /替换整张画布/);
      assert.doesNotMatch(messages[0], /older package|旧包|scope marker/);

      const payload = { parsedStorage: { 'bcs:canvas': JSON.stringify({ nodes: [], edges: [] }) } };
      await assert.rejects(h.c.__performOverwriteImport({ ...payload, overwriteConfirmed: selected.overwriteConfirmed }), /永久主体|permanent main/);
      assert.equal(messages.length, 1, 'mode dialog confirmation is not repeated');
      await assert.rejects(h.c.__performOverwriteImport(payload), /永久主体|permanent main/);
      assert.equal(messages.length, 2, 'direct overwrite still requests confirmation');
      assert.match(messages[1], isEn ? /replace the entire canvas/ : /替换整张画布/);
      assert.doesNotMatch(messages[1], /older package|旧包|scope marker/);
      h.c.confirm = () => false;
      await assert.rejects(h.c.__performOverwriteImport(payload), /取消|cancelled/);
    } finally { h.close(); }
  }
});
test('mixed JSON/HTML batch shares allocation and resolves an explicitly supplied copy dependency', async () => {
  const h = harness();
  try {
    const file = (name, data) => ({ name, text: async () => typeof data === 'string' ? data : JSON.stringify(data) });
    const toasts = [];
    h.c.showCanvasToast = (message, options) => toasts.push({ message, options });
    const imports = [
      file('永久栏目2.json', { sectionType: 'permanent', anchorOnly: true, fileRole: 'copy-anchor', inheritFrom: 'Permanent/永久栏目1.json', descriptionMd: 'Copy description' }),
      file('永久栏目1.json', { sectionType: 'permanent', tree: tree() }),
      file('links.html', '<DL><DT><A HREF="https://example.test">Link</A></DL>'),
      file('legacy.HTM', '<DL><DT><A HREF="https://legacy.test">Legacy</A></DL>'),
      file('bad.json', 'broken'),
      file('missing-copy.json', { sectionType: 'permanent', anchorOnly: true, inheritFrom: 'missing-main.json' })
    ];
    const result = await h.c.__importBookmarkFilesBatch('mixed', imports);
    assert.equal(result.importedFiles, 4);
    assert.equal(result.failedFiles, 2);
    assert.equal(result.failures[0].fileName, 'bad.json');
    assert.match(result.failures[0].reason, /JSON 格式无效/);
    assert.match(result.failures[1].reason, /缺少文件.*missing-main/);
    assert.equal(toasts.length, 1, 'one result includes successful and failed files');
    assert.match(toasts[0].message, /bad\.json[\s\S]*missing-copy\.json/);
    assert.equal(toasts[0].options.dismissible, true);
    assert.equal(h.state.tempSections[0].descriptionMd, 'Copy description');
    const ids = h.state.tempSections.flatMap(section => [section.id, ...section.items.flatMap(item => [item.id, ...(item.children || []).map(child => child.id)])]);
    assert.equal(new Set(ids).size, ids.length);
    assertLocalCreation(h.c, h.state.tempSections[2].items[0]);
    assertLocalCreation(h.c, h.state.tempSections[3].items[0]);
  } finally { h.close(); }
});
test('search indexes identical legacy IDs separately by source section', () => {
  const h = harness();
  try {
    Object.assign(h.c, {
      getTempSectionSearchLabel: () => '', getTempSectionOriginDisplayIndex: () => 1,
      getTempSectionSearchColor: () => 'red', getCanvasSearchBoxMetrics: () => ({ x: 0, y: 0, w: 1, h: 1 }),
      normalizeNoteForSearch: s => s || '', normalizeNoteColorForSearch: s => s || 'orange'
    });
    vm.runInContext(extract(read('search/search.js'), 'parseTempSectionSlice'), h.c);
    const db = { bookmarkIndex: [], structureIndex: [], descriptionIndex: [], itemById: new Map() };
    for (const sectionId of ['a', 'b']) h.c.parseTempSectionSlice({ id: sectionId, title: sectionId, items: [{ id: 'same', title: sectionId, type: 'folder', children: [{ id: 'child', title: sectionId, url: 'https://example.test' }] }] }, db, {}, false, { value: 0 });
    assert.equal(db.bookmarkIndex.length, 4);
    assert.equal(db.itemById.get(JSON.stringify(['temporary', 'a', 'same'])).title, 'a');
    assert.equal(db.itemById.get(JSON.stringify(['temporary', 'b', 'same'])).title, 'b');
    assert.equal(db.itemById.has('same'), false);
  } finally { h.close(); }
});
test('large independent import preserves all 10000 entries without merging equal URLs', () => {
  const entries = Array.from({ length: 10000 }, (_, i) => ({ id: `old-${i}`, title: String(i), url: 'https://same.test', dateAdded: 1700000000000 }));
  const h = harness();
  try {
    const first = h.c.__createImportIdentities().items(entries, 'a');
    const second = h.c.__createImportIdentities().items(entries, 'b');
    const ids = new Set([...first, ...second].map(item => item.id));
    assert.equal(ids.size, 20000);
    for (const id of ids) assert.match(id, /^tempId_\d{8}_hash_[a-z0-9]{7}$/);
    assert.equal(first[9999].dateAdded, undefined);
  } finally { h.close(); }
});

test('short IDs retry collisions with the canvas, current batch and previously issued items', () => {
  const h = harness();
  try {
    const prefix = `tempId_${h.c.__formatTodayYYYYMMDD()}_hash_`;
    h.state.tempSections.push({ id: 'temp-section-A', items: [{ id: prefix + 'current' }] });
    h.state.mdNodes.push({ id: 'temp-section-A-2' });
    const ctx = h.c.__createImportIdentities(h.state);
    assert.equal(ctx.section({ label: 'A' }), 'temp-section-A-3');
    assert.equal(ctx.section({ label: 'A' }), 'temp-section-A-4');
    const tokens = ['current', 'first01', 'first01', 'second2', 'second2', 'third03'];
    h.c.__makeBcsIdToken = () => tokens.shift();
    const [folder] = ctx.items([{ syncId: 'old', children: [{}] }], 'a');
    assert.equal(folder.syncId, undefined);
    assert.equal(folder.id, prefix + 'first01');
    assert.equal(folder.children[0].id, prefix + 'second2');
    assert.equal(h.c.__generateTempId(), prefix + 'third03');
  } finally { h.close(); }
});

test('overwrite rebuild and incremental restore retain stable IDs through real BCS normalization', async () => {
  const h = harness();
  try {
    let live = [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Folder', folderType: 'bookmarks-bar', children: [] }] }];
    let nextId = 10, creates = 0, savedContent = null, savedState = null;
    const lookup = id => { const stack = [...live]; while (stack.length) { const node = stack.pop(); if (node.id === id) return node; stack.push(...(node.children || [])); } };
    h.c.chrome = { runtime: {}, storage: { local: { set: (_data, cb) => cb() } }, bookmarks: {
      getTree: cb => cb(structuredClone(live)),
      create: (info, cb) => { const node = { ...info, id: String(nextId++), dateAdded: 1800000000000, ...(info.url ? {} : { children: [] }) }; lookup(info.parentId).children.push(node); creates++; cb(structuredClone(node)); },
      remove: (id, cb) => { const node = lookup(id); const parent = lookup(node.parentId); parent.children = parent.children.filter(n => n.id !== id); cb(); },
      removeTree: (id, cb) => h.c.chrome.bookmarks.remove(id, cb),
      update: (id, patch, cb) => { Object.assign(lookup(id), patch); cb(structuredClone(lookup(id))); }
    } };
    const bridge = h.c.CanvasProtocolBridge;
    const storage = {};
    h.c.__bcsStorageGet = async keys => Object.fromEntries(keys.map(key => [key, structuredClone(storage[key])]));
    h.c.__bcsStorageSet = async values => { Object.assign(storage, structuredClone(values)); return true; };
    bridge.saveCanvasTempStateToBcsStorage = async (state, options) => {
      assert.equal(options.replaceCanvas, true, 'overwrite, rollback and backup restore replace the full canvas');
      savedState = structuredClone(state);
      return true;
    };
    const oldId = `tempId_20200102_hash_${'a'.repeat(32)}`;
    const tempState = { sections: [{ id: 'keep-section', items: [{ id: oldId, url: 'https://local.test', creationTime: { precision: 'unknown' } }] }], mdNodes: [], edges: [] };
    const payload = { parsedTempState: tempState, parsedStorage: { 'bcs:canvas': JSON.stringify({ nodes: [{ type: 'file', id: 'permanent-section', file: 'Permanent/main.json' }], edges: [] }), 'bcs:perm:main': { tree: tree() } }, threshold: 0, skipBackupWrite: true, deferRuntimeApply: true, overwriteConfirmed: true };
    payload.parsedStorage['bcs:perm:main'].descriptionMd = 'Imported view';
    await h.c.__performOverwriteImport(payload);
    savedContent = await bridge.readPermanentMainContentFromBcs();
    assert.equal(savedContent.descriptionMd, 'Imported view');
    assert.equal(creates, 2);
    assert.equal(savedState.sections[0].items[0].id, oldId);
    const known = savedContent.identityMap.find(e => e.syncId === 'sync-book');
    const unknown = savedContent.identityMap.find(e => e.syncId === 'sync-unknown');
    assert.ok(known && unknown);
    assert.equal(known.creationTime, undefined);
    assert.notEqual(known.id, known.syncId);
    const prior = structuredClone(savedContent.identityMap);
    payload.parsedStorage['bcs:perm:main'].descriptionMd = '';
    await h.c.__performOverwriteImport({ ...payload, threshold: 500 });
    savedContent = await bridge.readPermanentMainContentFromBcs();
    assert.equal(savedContent.descriptionMd, '');
    assert.equal(creates, 2, 'incremental restore reuses live Chrome nodes');
    assert.deepEqual(plain(savedContent.identityMap), plain(prior));
    const unmarkedStorage = { ...payload.parsedStorage, 'bcs:canvas': JSON.stringify({ nodes: [{ type: 'file', id: 'permanent-section', file: 'Permanent/main.json' }], edges: [] }) };
    let confirmations = 0;
    h.c.confirm = () => { confirmations++; return true; };
    await h.c.__performOverwriteImport({ ...payload, parsedStorage: unmarkedStorage, threshold: 500, overwriteConfirmed: false });
    assert.equal(confirmations, 1);
    assert.equal(creates, 2, 'unmarked complete packages retain incremental restore behavior');
    assert.deepEqual(plain((await bridge.readPermanentMainContentFromBcs()).identityMap), plain(prior));
    const exported = h.c.__buildPermanentMainSyncPayload(savedContent);
    assert.equal(exported.tree.children[0].children[0].id, 'sync-book');
    assert.equal(exported.tree.children[0].children[1].id, 'sync-unknown');

    const feedback = [];
    h.c.showCanvasToast = (message, type) => feedback.push({ message, type });
    bridge.buildExportSandbox = async () => ({ permMain: structuredClone(savedContent), tempState, canvasState: payload.parsedStorage['bcs:canvas'] });
    const withBackup = { ...payload, skipBackupWrite: false, threshold: 500, willReloadAfterImport: true };
    const saved = await h.c.__performOverwriteImport(withBackup);
    assert.equal(saved.backupSaved, true);
    assert.equal(feedback.length, 0, 'feedback waits until after reload');
    assert.equal(JSON.parse(h.c.sessionStorage.getItem('bcs:overwrite-import-feedback')).backupSaved, true);
    h.c.__restoreOverwriteImportFeedback();
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].type, 'success');
    assert.match(feedback[0].message, /在「备份」中查看覆盖前的画布/);
    h.c.__restoreOverwriteImportFeedback();
    assert.equal(feedback.length, 1, 'completion feedback is consumed once');
    await h.c.__performOverwriteImport({ ...payload, internalRestore: true, threshold: 500 });
    assert.equal(savedState.sections[0].items[0].id, oldId);
    assert.equal(feedback.length, 1, 'backup restore does not advertise another backup');
    bridge.writeBackupSlotFromSandbox = async () => null;
    const beforeCancel = creates;
    h.c.confirm = () => false;
    await assert.rejects(h.c.__performOverwriteImport({ ...withBackup, threshold: 0 }), /取消/);
    assert.equal(creates, beforeCancel, 'cancelling an unprotected overwrite leaves bookmarks untouched');
    h.c.confirm = () => true;
    const unsaved = await h.c.__performOverwriteImport({ ...withBackup, willReloadAfterImport: false });
    assert.equal(unsaved.backupSaved, false);
    assert.equal(feedback[1].type, 'warning');
    assert.match(feedback[1].message, /备份未能保存/);
    const validate = bridge.validateImportedIdentityMapAgainstTree;
    bridge.validateImportedIdentityMapAgainstTree = () => ({ ok: false, errors: ['test failure'] });
    const decisions = [true, false]; // continue without a saved slot, decline recovery
    h.c.confirm = () => decisions.shift();
    const beforeFailure = creates;
    await assert.rejects(h.c.__performOverwriteImport({ ...withBackup, threshold: 0 }), /validation failed/);
    assert.equal(h.c.sessionStorage.getItem('bcs:overwrite-import-feedback'), null);
    assert.equal(feedback.length, 2, 'failed imports do not emit a completion');
    assert.equal(decisions.length, 0);
    assert.equal(creates, beforeFailure + 2, 'no second rebuild when the user declines recovery');

    bridge.validateImportedIdentityMapAgainstTree = validate;
    const save = bridge.saveCanvasTempStateToBcsStorage;
    bridge.saveCanvasTempStateToBcsStorage = async () => {
      bridge.saveCanvasTempStateToBcsStorage = save;
      return false;
    };
    let slotReads = 0;
    bridge.readBackupSlot = async () => { slotReads++; return null; };
    const prompts = [];
    h.c.confirm = msg => { prompts.push(msg); return true; };
    const changed = tree();
    changed.children[0].children[0].title = 'Not the previous title';
    const failed = await h.c.__performOverwriteImport({
      ...withBackup, threshold: 0, parsedStorage: { ...withBackup.parsedStorage, 'bcs:perm:main': { tree: changed } }
    });
    assert.deepEqual(plain(failed), { success: false, rolledBack: true });
    assert.equal(prompts.length, 2);
    assert.equal(slotReads, 0, 'recovery never reads an unrelated shared backup slot');
    assert.equal(live[0].children[0].children[0].title, 'Book');
    assert.equal(h.c.sessionStorage.getItem('bcs:overwrite-import-feedback'), null);
  } finally { h.close(); }
});

test('selective GitHub pull downloads the copy dependency inside the selected package', async () => {
  const h = harness();
  try {
    const src = read('transfer_AI_sync/github-package-transfer.js');
    Object.assign(h.c, { t: (_zh, en) => en, normalizeRepoPath: p => String(p || '').replace(/^\/+|\/+$/g, ''), getPathLeaf: p => String(p).split('/').pop(), joinRepoPath: (...parts) => parts.filter(Boolean).join('/'), updateProgress() {} });
    for (const name of ['getRepoPathDir', 'resolveCanvasNodeRepoPath', 'encodeUtf8Text', 'getCanvasJsonText', 'arrangeSelectiveNodesInGrid', 'buildFilteredSelectiveCanvasData', 'buildSelectivePullFolderMap']) vm.runInContext(extract(src, name), h.c);
    const downloaded = [];
    h.c.downloadRemoteFilesToFolderMap = async ({ files }) => { downloaded.push(...files.map(f => f.path)); return new h.c.Map(files.map(f => [f.path, new TextEncoder().encode(JSON.stringify({ sectionType: 'permanent', tree: tree() }))])); };
    const selected = [{ id: 'permanent-section-copy-b', path: 'packages/sample/Permanent/copy.json', contentBytes: new Uint8Array(new TextEncoder().encode(JSON.stringify({ sectionType: 'permanent', anchorOnly: true, inheritFrom: 'Permanent/main.json' }))) }];
    const plan = { rootPath: 'packages/sample', canvasPath: 'packages/sample/sample.canvas', remoteFiles: [{ path: 'packages/sample/Permanent/main.json' }], canvasData: { nodes: [{ id: 'permanent-section-copy-b', type: 'file', file: 'Permanent/copy.json' }, { id: 'permanent-section', type: 'file', file: 'Permanent/main.json' }], edges: [] } };
    const result = await h.c.buildSelectivePullFolderMap({ api: {}, config: {}, plan, selectedItems: selected });
    assert.deepEqual(downloaded, ['packages/sample/Permanent/main.json']);
    const primary = plan.remoteFiles[0].path;
    plan.items = [...selected, { path: primary, contentBytes: result.get(primary) }];
    const cached = await h.c.buildSelectivePullFolderMap({ api: {}, config: {}, plan, selectedItems: selected });
    assert.equal(cached.get(primary), plan.items[1].contentBytes);
    assert.equal(downloaded.length, 1, 'no extra download after the preview');
    const canvas = JSON.parse(new TextDecoder().decode(result.get(plan.canvasPath)));
    assert.equal(canvas.packageScope, 'subset');
    assert.deepEqual(canvas.nodes.map(n => n.id), ['permanent-section-copy-b']);
  } finally { h.close(); }
});
test('standalone copy export keeps its own BCS description, actual slot and full tree', async () => {
  const h = harness();
  try {
    const src = read('bookmark_tree_context_menu.js');
    for (const name of ['__getBookmarkTreeObjectPermanentCopySlot', '__buildPermanentObjectJsonPayload']) vm.runInContext(extract(src, name), h.c);
    h.c.CanvasModule = { ensurePermanentSectionCopyDisplayIndexes: () => [{ id: 'copy-c', displayIndex: 2 }] };
    h.c.CanvasProtocolBridge.readPermanentMainContentFromBcs = async options => {
      assert.equal(options.skipIdentityMapHeal, true);
      assert.equal(options.requireStoredIdentityMap, true);
      return null;
    };
    await assert.rejects(h.c.__buildPermanentObjectJsonPayload({ type: 'permanent' }), /ID/);
    h.c.CanvasProtocolBridge.readPermanentMainContentFromBcs = async () => ({ tree: tree(), identityMap: [] });
    h.c.CanvasProtocolBridge.buildPermanentMainSyncPayload = content => ({ ...content, slot: 'A', fileRole: 'primary', descriptionMd: 'Main description' });
    h.c.__bcsStorageGet = async () => ({ 'bcs:perm:copy-copy-c': { descriptionMd: 'Saved copy description' } });
    h.c.localStorage.setItem('bcs:perm:tip-copy-copy-c', 'Old local description');
    const result = await h.c.__buildPermanentObjectJsonPayload({ type: 'permanent-copy', copyId: 'copy-c' });
    assert.equal(result.slot, 'C');
    assert.equal(result.fileRole, 'standalone');
    assert.equal(result.descriptionMd, 'Saved copy description');
    assert.equal(result.tree.children[0].children.length, 2);
    assert.equal(result.anchorOnly, undefined);
    const module = read('bookmark_canvas_module.js');
    vm.runInContext("const PERMANENT_TIP_TIMESTAMP_KEY_PREFIX = 'canvas-permanent-tip-updated-at:';", h.c);
    for (const name of ['__buildPermanentTipTimestampStorageKey', '__readPermanentTipTimestamp', '__getPermanentViewTipStorageKey', '__readPermanentViewShellRawValue', '__collectPermanentViewDescriptionMarkdown']) vm.runInContext(extract(module, name), h.c);
    h.c.CanvasProtocolBridge.readPermanentMainContentFromBcs = async () => ({ tree: tree(), identityMap: [], descriptionMd: 'Saved main' });
    for (const target of [{ type: 'permanent' }, { type: 'permanent-copy', copyId: 'copy-c' }]) {
      const key = h.c.__getPermanentViewTipStorageKey(target.copyId);
      h.c.localStorage.setItem(h.c.__buildPermanentTipTimestampStorageKey(key), String(Date.now()));
      h.c.localStorage.setItem(key, 'Fresh **markdown**');
      assert.equal((await h.c.__buildPermanentObjectJsonPayload(target)).descriptionMd, 'Fresh **markdown**');
      h.c.localStorage.removeItem(key);
      assert.equal((await h.c.__buildPermanentObjectJsonPayload(target)).descriptionMd, '');
    }
  } finally { h.close(); }
});

function installLineageFunctions(h) {
  Object.assign(h.c, {
    isTempColorFollowEnabled: () => true,
    getTempSectionLabel: section => section.label || '',
    __isTempSectionManuallyLocked: section => !!section.colorLocked,
    __isTempSectionColorLocked: section => !!section.colorLocked,
    updateTempSectionColor: (section, color) => { section.color = color; },
    escapeRegExp: text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  });
  for (const name of ['getTempSectionLineageScope', 'getParentLabel', 'getParentTempSection', 'buildTempSectionLabelMap', 'isDescendantLabel', 'hasLockedAncestor', 'propagateTempSectionColor', 'syncTempSectionColorFromParent', 'getSplitTempSectionLabel']) {
    vm.runInContext(extract(read('bookmark_canvas_module.js'), name), h.c);
  }
}
function lineageChain() {
  return ['A-1', 'A-1-1', 'A-1-1-1'].map(label => ({
    id: `temp-section-${label}`, label, tempKind: 'regular', title: label,
    color: 'red', items: [{ id: `book-${label}`, title: 'Book', url: 'https://example.test' }]
  }));
}
test('original chain and two snapshot imports retain independent color and unlock behavior after BCS reload', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const original = lineageChain();
    h.state.tempSections.push(...original);
    const batches = [original];
    for (let i = 0; i < 2; i++) {
      const input = new h.c.Map();
      input.set('chain.canvas', new TextEncoder().encode(JSON.stringify({ packageScope: 'subset', nodes: original.map(s => ({ id: s.id, type: 'file', file: `Temporary/${s.label}.json` })), edges: [] })));
      for (const section of original) input.set(`Temporary/${section.label}.json`, new TextEncoder().encode(JSON.stringify(h.c.__buildTempSectionJsonProtocol(section))));
      const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'chain');
      const imported = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections;
      // Exercise the payload written to BCS and the runtime reconstruction used on reload.
      const restored = imported.map(section => h.c.__buildRuntimeTempSectionFromProtocol(JSON.parse(JSON.stringify(h.c.__buildBcsSectionPayloadFromSection(section))), { sectionId: section.id, color: 'red' }));
      h.state.tempSections.push(...restored);
      batches.push(restored);
    }
    assert.equal(new Set(batches.map(batch => batch[0].lineageScope || '')).size, 3);
    for (const [index, batch] of batches.entries()) {
      const [parent, child, grandchild] = batch;
      assert.deepEqual(Array.from(batch, s => s.label), ['A-1', 'A-1-1', 'A-1-1-1']);
      assert.equal(h.c.getParentTempSection(child), parent);
      assert.equal(h.c.getParentTempSection(grandchild), child);
      parent.color = `color-${index}`;
      h.c.propagateTempSectionColor(parent, parent.color);
      assert.equal(child.color, parent.color);
      assert.equal(grandchild.color, parent.color);
      child.colorLocked = true;
      parent.color = `locked-${index}`;
      h.c.propagateTempSectionColor(parent, parent.color);
      assert.equal(child.color, `color-${index}`);
      assert.equal(grandchild.color, `color-${index}`, 'locked ancestor blocks descendants');
      child.colorLocked = false;
      assert.equal(h.c.syncTempSectionColorFromParent(child), true);
      assert.equal(child.color, parent.color);
      assert.equal(grandchild.color, parent.color);
      assert.equal(h.c.getSplitTempSectionLabel(parent), 'A-1-2');
    }
    batches.forEach((batch, i) => batch.forEach(section => assert.equal(section.color, `locked-${i}`)));
    const reimported = h.c.__remapImportedData({ sections: h.state.tempSections, mdNodes: [], edges: [] }, {}).remappedNodes.tempSections;
    assert.equal(new Set(reimported.map(s => s.lineageScope)).size, 3, 'exporting several independent chains must not merge their scopes');
    for (const section of reimported) assert.ok(!batches.some(batch => batch[0].lineageScope === section.lineageScope));
  } finally { h.close(); }
});

test('single JSON imports cannot attach to an existing chain; batch imports retain their own parent', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const originals = lineageChain();
    h.state.tempSections.push(...originals);
    const payload = section => JSON.stringify(h.c.__buildTempSectionJsonProtocol(section));
    const first = await h.c.importJsonBookmarks(payload(originals[0]), 'parent.json', { suppressSave: true });
    const second = await h.c.importJsonBookmarks(payload(originals[1]), 'child.json', { suppressSave: true });
    assert.notEqual(first.section.lineageScope, second.section.lineageScope);
    assert.equal(h.c.getParentTempSection(second.section), null, 'a separately imported child has no implicit external parent');
    const file = section => ({ name: `${section.label}.json`, text: async () => payload(section) });
    const before = h.state.tempSections.length;
    await h.c.__importBookmarkFilesBatch('json', originals.map(file));
    const [parent, child] = h.state.tempSections.slice(before);
    assert.equal(h.c.getParentTempSection(child), parent);
    h.c.propagateTempSectionColor(originals[0], 'blue');
    assert.equal(originals[1].color, 'blue');
    assert.notEqual(child.color, 'blue');
    h.c.propagateTempSectionColor(parent, 'green');
    assert.equal(child.color, 'green');
    assert.equal(originals[1].color, 'blue');
    h.state.tempSections.push({ ...parent, id: 'ambiguous-parent' });
    assert.equal(h.c.getParentTempSection(child), null, 'same-scope ambiguity remains safe');
  } finally { h.close(); }
});

test('splitting an imported section inherits its scope and counts only its own siblings', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const parent = { ...lineageChain()[0], lineageScope: 'imported-scope' };
    h.state.tempSections.push(parent, { id: 'other', label: 'A-1-99' });
    Object.assign(h.c, {
      getTempSection: id => h.state.tempSections.find(s => s.id === id),
      getCanvasAppearanceSettings: () => ({}), getDefaultTempSectionTitle: () => 'Child',
      __resolveTempSplitTitle: () => '', allocateTempSectionId: meta => `split-${meta.label}`,
      getGridSnappedCanvasPosition: (x, y) => ({ x, y }), shouldAutoLinkTempSplit: () => false,
      resolveBookmarkNode: async () => ({ title: 'Book', url: 'https://example.test' }),
      convertBookmarkNodeToTempItem: node => node, __collapseTempFolderRecursively() {},
      scheduleDormancyUpdate() {}, saveCanvasSectionDelta() {}
    });
    vm.runInContext(extract(read('bookmark_canvas_module.js'), 'createTempNode'), h.c);
    const id = await h.c.createTempNode({ source: 'temporary', sectionId: parent.id }, 0, 0);
    const child = h.c.getTempSection(id);
    assert.equal(child.label, 'A-1-1');
    assert.equal(child.lineageScope, parent.lineageScope);
    assert.equal(h.c.getParentTempSection(child), parent);
    h.c.propagateTempSectionColor(parent, 'blue');
    assert.equal(child.color, 'blue');
    assert.notEqual(h.state.tempSections[1].color, 'blue');
  } finally { h.close(); }
});

test('automatic package wrapper allocation avoids existing and imported IDs and reuses an enclosing group', async () => {
  const h = harness();
  try {
    const tokens = ['taken01', 'pending', 'fresh02'];
    h.c.__makeBcsIdToken = () => tokens.shift();
    h.state.mdNodes.push({ id: 'card-group-taken01' });
    h.c.__remapImportedData = () => ({ remappedNodes: { tempSections: [], mdNodes: [{ id: 'card-group-pending', x: 0, y: 0, width: 100, height: 100 }] }, remappedEdges: [], remappedScrolls: {} });
    h.c.calculateUnifiedCanvasImportPlacement = () => ({ x: 0, y: 0 });
    h.c.saveCanvasManifestOnly = async () => true;
    await h.c.__processImportedPackage({}, {}, {}, 'test', null, { deferRuntimeRender: true });
    assert.equal(h.state.mdNodes[0].id, 'card-group-fresh02');
    assert.equal(new Set(h.state.mdNodes.map(n => n.id)).size, h.state.mdNodes.length);
    const group = { id: 'enclosing-group', subtype: 'card-group', x: 0, y: 0, width: 300, height: 300 };
    h.c.__remapImportedData = () => ({ remappedNodes: { tempSections: [], mdNodes: [group] }, remappedEdges: [], remappedScrolls: {} });
    const count = h.state.mdNodes.length;
    await h.c.__processImportedPackage({}, {}, {}, 'test', null, { deferRuntimeRender: true });
    assert.equal(h.state.mdNodes.length, count + 1);
    assert.equal(h.state.mdNodes.at(-1), group);
  } finally { h.close(); }
});

for (const source of ['permanent', 'html', 'json', 'temporary']) {
  test(`independent ${source} cards in one batch split and propagate color independently after BCS reload`, async () => {
    const h = harness();
    try {
      installLineageFunctions(h);
      h.c.CSS = { escape: value => value };
      let imported;
      if (source === 'permanent') {
        const parsed = await h.c.parseCanvasPackageFromFolderFiles(files(h.c), 'sample');
        parsed.storage['bcs:perm:main'].viewState = { foldState: { expanded: ['sync-folder'] } };
        imported = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections;
        assert.ok(imported.every(section => !section.foldState));
      } else {
        const format = source === 'html' ? 'html' : 'json';
        const data = {
          html: '<DL><DT><A HREF="https://example.test">Book</A></DL>',
          json: JSON.stringify({ sectionType: 'permanent', fileRole: 'standalone', tree: tree() }),
          temporary: JSON.stringify({ sectionType: 'temporary', tempKind: 'special', label: '导入', items: [{ url: 'https://example.test' }] })
        };
        await h.c.__importBookmarkFilesBatch(format, [1, 2].map(() => ({ name: `same.${format}`, text: async () => data[source] })));
        imported = h.state.tempSections.splice(0);
      }
      const parents = imported.map(section => h.c.__buildRuntimeTempSectionFromProtocol(JSON.parse(JSON.stringify(h.c.__buildBcsSectionPayloadFromSection(section))), { sectionId: section.id, color: 'red' }));
      h.state.tempSections.push(...parents);
      assert.equal(new Set(parents.map(section => section.lineageScope)).size, parents.length);
      const firstSplitLabel = h.c.getSplitTempSectionLabel(parents[0]);
      for (const [index, parent] of parents.entries()) {
        const label = h.c.getSplitTempSectionLabel(parent);
        assert.equal(label, firstSplitLabel, 'another card must not consume this parent’s first split number');
        const child = { id: `child-${index}`, label, lineageScope: parent.lineageScope, tempKind: 'regular', color: 'red', items: [] };
        h.state.tempSections.push(child);
        assert.equal(h.c.getParentTempSection(child), parent);
        h.c.propagateTempSectionColor(parent, `color-${index}`);
        assert.equal(child.color, `color-${index}`);
        for (const other of parents.filter(value => value !== parent)) assert.equal(other.color, 'red');
        child.colorLocked = true;
        parent.color = `locked-${index}`;
        h.c.propagateTempSectionColor(parent, parent.color);
        assert.equal(child.color, `color-${index}`);
        child.colorLocked = false;
        assert.equal(h.c.syncTempSectionColorFromParent(child), true);
        assert.equal(child.color, parent.color);
        parent.color = 'red';
      }
    } finally { h.close(); }
  });
}

test('old copy references resolve beside their anchor before falling back to a same-named file', async () => {
  const h = harness();
  try {
    for (const prefix of ['', 'renamed/']) {
      const input = new h.c.Map(Array.from(files(h.c, true), ([path, bytes]) => [prefix + path, bytes]));
      const other = tree();
      other.children[0].children[0].title = 'Unrelated';
      const bytes = new TextEncoder().encode(JSON.stringify({ sectionType: 'permanent', tree: other }));
      input.set('永久栏目1.json', bytes);
      input.set(prefix + 'Other/永久栏目1.json', bytes.slice());
      const p = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
      assert.equal(p.storage['bcs:perm:main'].tree.children[0].children[0].title, 'Book');
    }
  } finally { h.close(); }
});

test('unmarked copy-only exports cannot overwrite the canvas even with a valid primary dependency', async () => {
  const h = harness();
  try {
    const input = files(h.c, true);
    const canvas = JSON.parse(new TextDecoder().decode(input.get('sample.canvas')));
    delete canvas.packageScope;
    input.set('sample.canvas', new TextEncoder().encode(JSON.stringify(canvas)));
    const p = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
    const dialog = h.c.showImportModeConfirmDialog({ canvas, defaultMode: 'overwrite' });
    assert.equal(h.c.document.querySelector('[data-mode="overwrite"]').hidden, true);
    h.c.document.getElementById('importModeCancelBtn').click();
    await dialog;
    assert.ok(p.storage['bcs:perm:main'].tree);
    await assert.rejects(h.c.__performOverwriteImport({ parsedStorage: p.storage, parsedTempState: p.tempState, overwriteConfirmed: true }), /永久主体卡片/);
  } finally { h.close(); }
});

test('legacy temporary files named after permanent sections preserve identity across ZIP and folder reads', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    const input = new h.c.Map();
    const nodes = [];
    for (const [i, title] of ['[Snapshot] Permanent Sections', 'Permanent Bookmarks', '永久栏目'].entries()) {
      const id = 'temp-section-' + i;
      const file = 'Temporary/' + title + '.json';
      nodes.push({ id, file, type: 'file' });
      input.set(file, new TextEncoder().encode(JSON.stringify({
        id, title, sectionType: 'temporary', tempKind: 'special', label: 'Import',
        lineageScope: 'chain-' + i, items: [{ id: 'legacy-' + i, url: 'https://example.test' }]
      })));
    }
    for (const complete of [false, true]) {
      if (complete) {
        for (const [path, bytes] of files(h.c)) if (!path.endsWith('.canvas')) input.set(path, bytes);
        nodes.unshift({ type: 'file', id: 'permanent-section', file: 'Permanent/永久栏目1.json' });
      }
      input.set('sample.canvas', new TextEncoder().encode(JSON.stringify({ nodes, edges: [] })));
      const zip = h.c.__zipStore(Array.from(input, ([name, data]) => ({ name, data })));
      for (const importMode of ['snapshot', 'overwrite']) {
        const options = { importMode };
        for (const parsed of [
          await h.c.parseCanvasPackageFromFolderFiles(input, 'sample', options),
          await h.c.parseCanvasPackageFromZipFile({ name: 'sample.zip', arrayBuffer: () => zip.arrayBuffer() }, options)
        ]) {
          assert.deepEqual(Array.from(parsed.tempState.sections, s => s.lineageScope), ['chain-0', 'chain-1', 'chain-2']);
          assert.equal(!!parsed.storage['bcs:perm:main'], complete);
          const imported = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections;
          assert.equal(new Set(imported.map(s => s.lineageScope)).size, complete ? 4 : 3);
        }
      }
    }
  } finally { h.close(); }
});

test('Chrome bookmark ID 5 is removable below a writable root but top-level folders stay protected', async () => {
  const h = harness();
  try {
    const removed = [];
    const remove = (id, cb) => { removed.push(id); cb(); };
    h.c.chrome = { runtime: {}, bookmarks: { remove, removeTree: remove } };
    for (const node of [{ id: '5', parentId: '0' }, { id: '0' }, { id: '7', parentId: '1', unmodifiable: 'managed' }]) {
      assert.equal(await h.c.__chromeBookmarksRemoveNodeByType(node), false);
    }
    assert.equal(await h.c.__chromeBookmarksRemoveNodeByType({ id: '5', parentId: '1', url: 'https://example.test' }), true);
    assert.deepEqual(removed, ['5']);
  } finally { h.close(); }
});

test('failed backup and canvas writes do not claim success or remove previous sections', async () => {
  const h = harness();
  try {
    h.c.__bcsStorageSet = async () => false;
    assert.equal(await h.c.CanvasProtocolBridge.writeBackupSlotFromSandbox({ tempState: {} }), null);
    let removed = false;
    h.c.__bcsStorageGetAll = async () => ({});
    h.c.__collectBcsFileRefsFromState = () => ({});
    h.c.__buildBcsDocumentsFromState = async () => ({ updates: { 'bcs:canvas': '{}' }, removals: ['bcs:section:previous'] });
    h.c.__bcsStorageRemove = async () => { removed = true; return true; };
    const save = () => h.c.CanvasProtocolBridge.saveCanvasTempStateToBcsStorage({}, { immediate: true, replaceCanvas: true });
    assert.equal(await save(), false);
    assert.equal(removed, false);
    h.c.__bcsStorageSet = async () => true;
    assert.equal(await save(), true);
    assert.equal(removed, true);
  } finally { h.close(); }
});

test('missing, malformed or ambiguous card files abort both readers before importing', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    const input = files(h.c);
    const canvas = JSON.parse(new TextDecoder().decode(input.get('sample.canvas')));
    const encode = value => new TextEncoder().encode(JSON.stringify(value));
    canvas.nodes.push({ type: 'file', id: 't', file: 'Temporary/lost.json' });
    input.set('sample.canvas', encode(canvas));
    const read = async message => {
      const zip = h.c.__zipStore(Array.from(input, ([name, data]) => ({ name, data })));
      for (const importMode of ['snapshot', 'overwrite']) {
        await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(input, 'sample', { importMode }), message);
        await assert.rejects(h.c.parseCanvasPackageFromZipFile({ name: 'bad.zip', arrayBuffer: () => zip.arrayBuffer() }, { importMode }), message);
      }
    };
    await read(/Missing canvas file: Temporary\/lost.json/);
    input.set('Temporary/lost.json', encode({ sectionType: 'temporary' }));
    await read(/Invalid canvas file/);
    input.delete('Temporary/lost.json');
    for (const root of ['one', 'two']) input.set(root + '/Temporary/lost.json', encode({ sectionType: 'temporary', items: [] }));
    await read(/Ambiguous canvas file/);
  } finally { h.close(); }
});

test('failed imports discard exactly their own sections, wrapper and edges and never report success', async () => {
  const h = harness();
  try {
    const original = { id: 'keep', items: [] };
    h.state.tempSections.push(original);
    const messages = [];
    const card = JSON.stringify([{ title: 'Title', url: 'https://example.test' }]);
    const html = '<a href="https://example.test">Title</a>';
    Object.assign(h.c, {
      calculateUnifiedCanvasImportPlacement: () => ({ x: 10, y: 10 }),
      showCanvasToast: text => messages.push(text),
      renderTempNode: s => {
        const el = h.c.document.createElement('div');
        el.id = s.id;
        h.c.document.body.appendChild(el);
      },
      saveCanvasSectionDelta: async () => false
    });
    await assert.rejects(h.c.importJsonBookmarks(card), /未能保存/);
    await assert.rejects(h.c.importHtmlBookmarks(html), /未能保存/);
    await assert.rejects(h.c.__importBookmarkFilesBatch('mixed', [
      { name: '1.json', text: async () => card }, { name: '2.htm', text: async () => html }
    ]), /未能保存/);
    assert.equal(h.c.document.body.children.length, 0);
    const section = { id: 's', items: [], x: 0, y: 0, width: 300, height: 200 };
    const note = { id: 'md-node-1', x: 400, y: 0, width: 300, height: 200 };
    const edge = { id: 'edge-1', fromNode: section.id, toNode: note.id };
    h.c.saveCanvasSectionDelta = async () => { throw new Error('disk full'); };
    await assert.rejects(h.c.__processImportedPackage({ sections: [section], mdNodes: [note], edges: [edge] }, {}, {}, 'test', null, { deferRuntimeRender: true }), /未能保存/);
    assert.deepEqual(h.state.tempSections, [original]);
    assert.equal(h.state.mdNodes.length, 0);
    assert.equal(h.state.edges.length, 0);
    assert.deepEqual(messages, []);
  } finally { h.close(); }
});

test('read-only ledger snapshots with sectionMeta are rejected instead of creating empty temporary sections', async () => {
  const h = harness();
  try {
    const toasts = [];
    h.c.showCanvasToast = (text, type) => toasts.push({ text, type });
    const ledger = JSON.stringify({
      type: 'bookmark-canvas-ledger-snapshot',
      schemaVersion: 2,
      ledger: 'visitStats',
      readOnly: true,
      sectionMeta: { capturedAt: '2026-12-21T00:00:00.000Z', ranges: { recentDays: null } },
      stores: { visitStats: { meta: null, recordMeta: null, records: [] } }
    });
    const zhResult = await h.c.importJsonBookmarks(ledger, 'visit-ledger.json', { suppressSave: true });
    assert.equal(zhResult.ok, false);
    assert.match(zhResult.reason, /只读统计账本快照/);
    assert.equal(h.state.tempSections.length, 0);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].type, 'error');

    h.c.currentLang = 'en';
    const enResult = await h.c.importJsonBookmarks(ledger, 'visit-ledger.json', { suppressSave: true, suppressToast: true });
    assert.equal(enResult.ok, false);
    assert.match(enResult.reason, /read-only ledger snapshot/i);
    assert.equal(h.state.tempSections.length, 0);
    assert.equal(toasts.length, 1);
  } finally { h.close(); }
});

test('a single C copy keeps its own slot in the preview and imported snapshot', async () => {
  const h = harness();
  try {
    const input = files(h.c, true);
    const canvas = JSON.parse(new TextDecoder().decode(input.get('sample.canvas')));
    canvas.nodes.shift();
    input.set('sample.canvas', new TextEncoder().encode(JSON.stringify(canvas)));
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
    h.c.getPermanentSectionDefaultColor = () => '#ffffff';
    assert.equal(h.c.__buildImportPreviewSyntheticPermanentSections(parsed.storage, false)[0].previewBadge, '#C');
    const mapped = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
    assert.match(mapped.remappedNodes.tempSections[0].title, /#C/);
  } finally { h.close(); }
});

test('overwrite replaces local permanent views in both the manifest and section documents', async () => {
  const h = harness();
  try {
    const old = { id: 'stale', displayIndex: 1 };
    const staleKey = 'bcs:perm:copy-stale';
    const el = h.c.document.createElement('div');
    el.className = 'permanent-bookmark-section permanent-section-copy';
    el.dataset.permanentSectionCopyId = old.id;
    h.c.document.body.appendChild(el);
    Object.assign(h.c, {
      __readPermanentSectionCopies: () => [old],
      __ensurePermanentSectionCopyDisplayIndexes: () => [old],
      __ensurePermanentMainContentInBcs: async () => null,
      getBlankNodeDefaultSize: () => ({ width: 300, height: 300 })
    });
    for (const copies of [[], [{ id: 'incoming', displayIndex: 2 }]]) {
      const nodes = copies.map(({ id }) => ({ type: 'file', id: 'permanent-section-copy-' + id, x: 2, y: 5, width: 300, height: 400 }));
      const key = 'bcs:perm:copy-incoming';
      const copiesByKey = { [key]: { slot: 'C', descriptionMd: 'Only imported' }, [staleKey]: { slot: 'B' } };
      const state = { sections: [], mdNodes: [], edges: [] };
      const refs = h.c.__collectBcsFileRefsFromState(state, { copies, exportRoot: 'test', exportFormat: 'json' });
      const docs = await h.c.__buildBcsDocumentsFromState(state, {
        alreadyPersisted: true, fileRefs: refs, preferStoragePermanentLayout: true,
        storage: { 'bcs:canvas': JSON.stringify({ nodes, edges: [] }), [staleKey]: {} },
        importedViews: { copies, copiesByKey }
      });
      assert.ok(docs.removals.includes(staleKey));
      assert.equal(docs.updates[staleKey], undefined);
      const written = JSON.parse(docs.updates['bcs:canvas']).nodes.filter(node => node.id.startsWith('permanent-section-copy-'));
      assert.deepEqual(written.map(node => node.id), nodes.map(node => node.id));
      if (copies.length) {
        assert.equal(docs.updates[key].descriptionMd, 'Only imported');
        assert.match(written[0].file, /\/C/);
      }
    }
  } finally { h.close(); }
});

function installAutoBackup(h) {
  const src = read('transfer_AI_sync/import-export-transfer-ui-support.js');
  vm.runInContext(src.slice(src.indexOf('const CANVAS_AUTO_BACKUP_SETTINGS_KEY'), src.indexOf('let __autoBackupLaunchCheckStarted')), h.c);
}

test('a due auto backup rechecks the slot after building its snapshot, and resumes on the next due day', async () => {
  const h = harness();
  try {
    installAutoBackup(h);
    const bridge = h.c.CanvasProtocolBridge;
    const now = Date.now();
    const slot = { savedAt: now, sandbox: { sandboxOptions: { reason: 'overwrite-import-pre' } } };
    await h.c.__writeAutoBackupSettings({ intervalDays: 3, openedDaysSinceLastBackup: 2 });
    let writes = 0;
    bridge.readBackupSlot = async () => slot;
    bridge.buildExportSandbox = async ({ reason }) => ({ sandboxOptions: { reason } });
    bridge.writeBackupSlotFromSandbox = async sandbox => { writes++; return { savedAt: now, sandbox }; };
    assert.equal((await h.c.__maybeRunScheduledAutoBackupOnLaunch()).reason, 'safety_backup');
    assert.equal(writes, 0);
    const settings = await h.c.__readAutoBackupSettings();
    assert.equal(settings.intervalDays, 3);
    assert.equal(settings.openedDaysSinceLastBackup, 0);
    slot.savedAt -= 4 * 86400000;
    await h.c.__writeAutoBackupSettings({ intervalDays: 3, openedDaysSinceLastBackup: 2 });
    assert.equal((await h.c.__maybeRunScheduledAutoBackupOnLaunch()).skipped, false);
    assert.equal(writes, 1);

    let reads = 0;
    bridge.readBackupSlot = async () => { reads++; return slot; };
    h.c.sessionStorage.setItem('bcs:overwrite-import-feedback', JSON.stringify({ savedAt: now, backupSaved: true }));
    h.c.__restoreOverwriteImportFeedback();
    assert.equal(reads, 0, 'feedback never reads the shared backup slot');
  } finally { h.close(); }
});

test('single-root arrays preserve syncId metadata and inline notes in files, ZIPs and folders', async () => {
  const h = harness();
  try {
    h.c.Blob = Blob;
    const input = files(h.c);
    const key = 'Permanent/永久栏目1.json';
    const main = JSON.parse(new TextDecoder().decode(input.get(key)));
    const [book, other] = main.tree.children[0].children;
    book.syncId = book.id;
    delete book.id;
    other.note = 'Inline';
    main.tree = [main.tree];
    const json = JSON.stringify(main);
    input.set(key, new TextEncoder().encode(json));
    const zip = h.c.__zipStore(Array.from(input, ([name, data]) => ({ name, data })));
    const standalone = await h.c.importJsonBookmarks(json, 'main.json', { suppressSave: true });
    const sections = [standalone.section];
    for (const parsed of [
      await h.c.parseCanvasPackageFromFolderFiles(input, 'sample'),
      await h.c.parseCanvasPackageFromZipFile({ name: 'sample.zip', arrayBuffer: () => zip.arrayBuffer() })
    ]) {
      assert.equal(parsed.storage['bcs:perm:main'].tree.children[0].children[0].id, 'sync-book');
      sections.push(...h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections);
    }
    for (const section of sections) {
      assert.equal(section.items[0].children[0].tags[0].text, 'Tag');
      assert.equal(section.items[0].children[0].note, 'Note');
      assert.equal(section.items[0].children[1].note, 'Inline');
    }
    main.tree.push(tree());
    input.set(key, new TextEncoder().encode(JSON.stringify(main)));
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(input, 'sample', { importMode: 'overwrite' }), /Invalid canvas file/);
  } finally { h.close(); }
});

test('canvas arrow defaults and explicit ends survive package import and re-export', async () => {
  const h = harness();
  try {
    h.c.presetToHex = () => null;
    const input = files(h.c);
    const canvas = JSON.parse(new TextDecoder().decode(input.get('sample.canvas')));
    canvas.edges = [{}, { fromEnd: 'arrow' }, { toEnd: 'none' }].map((ends, i) => ({
      id: 'edge-' + i, fromNode: canvas.nodes[0].id, toNode: canvas.nodes[1].id, ...ends
    }));
    input.set('sample.canvas', new TextEncoder().encode(JSON.stringify(canvas)));
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
    const edges = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedEdges;
    assert.deepEqual(Array.from(edges, edge => edge.direction), ['forward', 'both', 'none']);
    assert.deepEqual(Array.from(edges, edge => {
      const out = h.c.__buildObsidianCanvasEdge(edge);
      return [out.fromEnd, out.toEnd];
    }), [[undefined, undefined], ['arrow', undefined], [undefined, 'none']]);
  } finally { h.close(); }
});

test('Canvas research only reads exact cards and scoped ledgers, with no flush, persistence or download', async () => {
  const h = harness();
  const { c, state, dom } = h;
  try {
    dom.reconfigure({ url: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/history_html/history.html' });
    const writes = [];
    const section = { id: 'alpha', label: 'A', title: 'Shared title', descriptionMd: 'Sample', items: [
      { id: 'one', title: 'First', url: 'https://example.test/a' },
      { id: 'two', title: 'Second', url: 'https://example.test/a' }
    ] };
    state.tempSections = [section, { id: 'beta', title: 'Shared title', items: [
      { id: 'three', title: 'Other', url: 'https://other.test/' }
    ] }];
    const before = plain(state);
    Object.defineProperty(c, 'crypto', { value: require('node:crypto').webcrypto, configurable: true });
    Object.assign(c, {
      chrome: { runtime: { getManifest: () => ({ version: 'test' }) } },
      getTempSectionLabel: x => x.label, getBlankNodeDefaultSize: () => ({ width: 100, height: 100 }),
      __readPermanentSectionCopies: () => [],
      CanvasSidebarDirectory: { readDirectory: () => state.tempSections.map(({ id, title }) => ({
        title, preview: 'secret preview', target: { kind: 'temp-section', sectionId: id }
      })) },
      SearchIndexDb: {
        readVisitLedgerForExport: async () => ({ record: { meta: { schemaVersion: 5, savedAt: 123 },
          variants: [], archiveItems: [], knownTargets: [], missingTargets: [],
          dayBuckets: [[20000, [['example.test/a', 4, 100], ['other.test/', 2, 110]]]] } }),
        getTimeTrackingRecordsForUrls: async urls => [...urls].map(canonicalUrl => ({
          canonicalUrl, archive: [0, 0, 0, 0], recentDays: { 20000: [2000, 300, 0, 100] }
        }))
      }
    });
    for (const name of ['saveTempNodes', 'savePermanentSectionPosition', '__flushMdEditorsForExport',
      '__downloadCanvasZipPackage', '__ensurePermanentSectionCopyDisplayIndexes']) c[name] = () => writes.push(name);
    vm.runInContext('let __canvasResearchReady = true;', c);
    for (const file of ['tracking/canonical_url.js', 'canvas_export_info.js', 'canvas_info_manage.js', 'canvas_research.js']) {
      vm.runInContext(read(file), c);
    }
    const { query } = c.BookmarkCanvasResearch;
    const list = await query({ op: 'directory', text: 'shared', limit: 1 });
    assert.equal(list.data.total, 2);
    assert.equal(list.data.nextOffset, 1);
    assert.ok(!JSON.stringify(list).includes('secret preview'));
    const target = { op: 'read', kind: 'temp-section', id: 'alpha' };
    assert.match((await query({ ...target, id: 'unknown' })).error, /Unknown/);
    assert.match((await query({ ...target, kind: 'card-group' })).error, /Unknown/);
    assert.match((await query({ ...target, op: 'trend', itemId: 'three' })).error, /item ID/);
    const ordinary = await query(target);
    assert.equal(ordinary.error, undefined);
    assert.equal(ordinary.data.files.length, 2);
    assert.equal(ordinary.data.files[0].text, c.__packageTempSectionJson(section, null));
    assert.deepEqual(JSON.parse(ordinary.data.files[1].text).nodes.map(n => n.id), ['alpha']);
    assert.deepEqual(plain(ordinary.request), target);
    assert.match((await query({op: 'full', id: 'alpha'})).error, /Unsupported/);
    assert.match((await query({op: 'view', view: 'unknown'})).error, /Unknown/);
    assert.match((await query({op: 'view', view: 'live'})).error, /Open/);
    c.__readPermanentResearchPayload = async () => ({
      format: 'bookmark-canvas-section', sectionType: 'permanent', slot: 'A', tree: { children: [] }
    });
    const complete = await query({op: 'full'});
    assert.equal(complete.error, undefined);
    assert.equal(complete.data.files.length, 4);
    const graph = JSON.parse(complete.data.files.find(f => f.name.endsWith('.canvas')).text);
    assert.ok(!('packageScope' in graph));
    for (const id of ['alpha', 'beta']) assert.ok(graph.nodes.some(n => n.id === id));
    const withStats = await query({ ...target, ledgers: ['time', 'visit'] });
    assert.equal(withStats.error, undefined);
    assert.equal(withStats.data.files.length, 4);
    assert.ok(!JSON.stringify(withStats).includes('other.test'));
    for (const [index, kind] of ['visit', 'time'].entries()) {
      const single = await query({ ...target, op: 'ledger', ledgers: [kind] });
      const file = JSON.parse(withStats.data.files[2 + index].text);
      assert.deepEqual(plain(single.data.stores), file.stores);
      const rows = file.stores[file.ledger].records;
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].bookmarks, [{ id: 'one' }, { id: 'two' }]);
      assert.equal(file.sectionMeta.scope.packageScope, 'subset');
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(plain(state), before);

    section.descriptionMd = '文🙂'.repeat(100000);
    const first = await query(target);
    assert.ok(first.cursor);
    assert.ok(first.transferId);
    assert.equal(first.sequence, 0);
    assert.equal(first.offset, 0);
    assert.match(first.sha256, /^[a-f0-9]{64}$/);
    section.descriptionMd = 'edited after capture';
    const last = await query({ op: 'next', cursor: first.cursor });
    assert.equal(last.cursor, null);
    assert.equal(last.transferId, first.transferId);
    assert.equal(last.sequence, 1);
    assert.equal(last.offset, first.chunkBytes);
    assert.equal(last.offset + last.chunkBytes, first.totalBytes);
    assert.equal(last.sha256, first.sha256);
    const captured = JSON.parse(first.chunk + last.chunk);
    assert.equal(JSON.parse(captured.data.files[0].text).descriptionMd, '文🙂'.repeat(100000));
    assert.match((await query({ op: 'next', cursor: first.cursor })).error, /cursor/);
  } finally { h.close(); }
});

test('maximized JSON and HTML exports read the selected card without preparing the whole canvas', async () => {
  const h = harness();
  const { c, state } = h;
  try {
    const menu = read('bookmark_tree_context_menu.js');
    for (const name of ['__buildTemporaryObjectJsonPayload', '__getBookmarkTreeObjectPermanentCopySlot', '__buildPermanentObjectJsonPayload']) {
      vm.runInContext(extract(menu, name), c);
    }
    const section = { id: 'temp-a', title: 'Selected', label: '1', descriptionMd: 'TempNote',
      items: [{ id: 'item-a', type: 'bookmark', title: 'Local', url: 'https://local.test' }] };
    state.tempSections.push({ id: 'temp-b', title: 'Other', items: [{ url: 'https://other.test' }] }, section);
    const copies = () => [{ id: 'copy-c', displayIndex: 2 }];
    const globalWork = [], downloads = [], reads = [];
    Object.assign(c, {
      Blob, getTempSectionLabel: s => s.label, getCanvasExportDownloadFolder: () => 'exports',
      CanvasModule: { temp: { getSection: id => state.tempSections.find(s => s.id === id) }, ensurePermanentSectionCopyDisplayIndexes: copies },
      __ensurePermanentSectionCopyDisplayIndexes: copies,
      __getCanvasPermanentBookmarkDirtyStateFromBackground: async () => ({ dirty: true }),
      __syncPermanentMainTreeFromChromeBookmarks: async () => { reads.push('refresh'); return { skipped: false }; },
      __ensurePermanentMainContentInBcs: async options => {
        assert.equal(options.treeOnly, true);
        reads.push('html');
        return { tree: tree() };
      },
      __bcsStorageGet: async () => ({ 'bcs:perm:copy-copy-c': { descriptionMd: 'CopyNote' } }),
      alert() {}, chrome: { runtime: {}, downloads: { download: opts => downloads.push(opts) } }
    });
    c.localStorage.setItem('bcs:perm:tip-main', 'MainNote');
    c.localStorage.setItem('bcs:perm:tip-copy-copy-c', 'CopyNote');
    c.URL.createObjectURL = blob => blob;
    const bridge = c.CanvasProtocolBridge;
    bridge.readPermanentMainContentFromBcs = async options => {
      assert.equal(options.requireStoredIdentityMap, true);
      reads.push('json');
      return { tree: tree(), identityMap: [], descriptionMd: 'MainNote' };
    };
    bridge.buildPermanentMainSyncPayload = content => ({ ...content, slot: 'A' });
    for (const key of ['saveTempNodes', 'savePermanentSectionPosition', '__flushMdEditorsForExport', '__bcsStorageGetAll']) {
      c[key] = () => globalWork.push(key);
    }
    bridge.buildExportSandbox = () => globalWork.push('sandbox');
    bridge.processExportSandboxForExport = () => globalWork.push('process');
    for (const [target, note] of [
      [{ type: 'temp-node', id: section.id }, 'TempNote'],
      [{ type: 'permanent' }, 'MainNote'],
      [{ type: 'permanent-copy', copyId: 'copy-c' }, 'CopyNote']
    ]) {
      for (const format of ['json', 'html']) {
        await c.exportCanvasPackage({ singleFile: true, mode: 'fullscreen-' + format, fullscreenTarget: target });
        const temp = target.type === 'temp-node';
        assert.deepEqual(reads.splice(0), temp ? [] : ['refresh', format]);
        assert.equal(downloads.length, 1);
        const { filename, url } = downloads.shift();
        assert.ok(filename.startsWith('exports/书签画布-全屏-') && filename.endsWith('.' + format));
        const data = await url.text();
        assert.ok(data.includes(note));
        assert.ok(data.includes(temp ? 'https://local.test' : 'https://example.test'));
        assert.doesNotMatch(data, /other\.test/);
        assert.ok(!data.includes(temp ? 'https://example.test' : 'https://local.test'));
        if (format === 'html') assert.match(data, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
        else if (temp) assert.equal(JSON.parse(data).id, section.id);
        else assert.equal(JSON.parse(data).slot, target.copyId ? 'C' : 'A');
      }
    }
    assert.deepEqual(globalWork, []);
  } finally { h.close(); }
});
