const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js'), 'utf8');
const search = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js'), 'utf8');
function extract(text, name) {
  const start = text.indexOf(`function ${name}(`);
  const end = text.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return text.slice(start, end + 2);
}
function harness() {
  const c = vm.createContext({
    console, __BCS_ID_TOKEN_LENGTH: 7, __bcsIssuedTempIds: new Set(),
    __normalizeTagArrayInput: tags => tags || [],
    __normalizeNoteMetaInput: (note, color) => ({ note: note || '', color: color || 'orange' }),
    __normalizeNoteMetaValue: value => value || { note: '', color: 'orange' },
    __NOTE_COLOR_DEFAULT: 'orange',
    __normalizeTempSectionProtocolObject: data => data,
    __cloneCanvasProtocolJson: data => structuredClone(data),
    __resolveTempBookmarkTreeProtocolNodeKind: x => x.url ? 'bookmark' : 'folder',
    __parseCanvasProtocolDateValue: value => Number(value) || 0,
    TEMP_SECTION_PROTOCOL_ITEM_RESERVED_KEYS: new Set(['id', 'sectionId', 'parentId', 'title', 'url', 'type', 'children', 'dateAdded', 'tags', 'note', 'noteColor']),
    __getDefaultTempColorLockedState: () => false,
    __normalizeCanvasRichHtml: x => x, __coerceDescriptionSourceToHtml: x => x,
    permanentBookmarkDateCache: new Map(),
  });
  vm.runInContext(['__formatTodayYYYYMMDD', '__makeBcsIdToken', '__mintBcsId', '__generateTempId', '__adaptChromeTreeToCanvasItems', '__supplementalSectionMeta', '__buildRuntimeTempSectionFromProtocol'].map(n => extract(source, n)).join('\n'), c);
  vm.runInContext(['parseTempItemIdCreationDateForSearch', 'getBookmarkItemCreationTime'].map(n => extract(search, n)).join('\n'), c);
  return c;
}
test('permanent tree snapshots allocate dated temporary IDs to nested items without losing metadata', () => {
  const c = harness();
  const tree = [{ children: [{ id: 'syncId_20260101_hash_abcde', title: 'Folder', children: [
    { id: 'syncId_20260201_hash_abcde', title: 'Bookmark', url: 'https://example.test', note: 'note', noteColor: 'red', tags: [{ color: 'blue', text: 'tag' }] }
  ] }] }];
  const [folder] = c.__adaptChromeTreeToCanvasItems(tree);
  const bookmark = folder.children[0];
  assert.match(folder.id, /^tempId_\d{8}_hash_[a-z0-9]{5,}$/);
  assert.match(bookmark.id, /^tempId_\d{8}_hash_[a-z0-9]{5,}$/);
  assert.notEqual(folder.id, bookmark.id);
  assert.equal(bookmark.note, 'note');
  assert.equal(bookmark.tags[0].text, 'tag');
  assert.ok(c.getBookmarkItemCreationTime({ ...bookmark, source: 'temporary' }).timestamp);
});
test('protocol restoration preserves source IDs and parent links even for snapshots', () => {
  const c = harness();
  const protocol = { sectionMeta: { title: 'Snapshot' }, items: [{ id: 'old-parent', title: 'Folder', children: [
    { id: 'old-child', parentId: 'old-parent', title: 'Bookmark', url: 'https://example.test' }
  ] }] };
  const options = { sectionId: 'section', isSnapshot: true, color: 'green' };
  const section = c.__buildRuntimeTempSectionFromProtocol(protocol, options);
  const folder = section.items[0], child = folder.children[0];
  assert.equal(folder.id, 'old-parent');
  assert.equal(child.id, 'old-child');
  assert.equal(child.parentId, folder.id);
  assert.equal(child.sectionId, 'section');
});
