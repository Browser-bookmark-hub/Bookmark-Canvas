const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js'), 'utf8');
const start = source.indexOf('async function handleFileImport(');
const end = source.indexOf('\n}', start);
assert.ok(start >= 0 && end >= 0);
const handler = source.slice(start, end + 2);
function harness(isEn, mode = 'permanent', fail = false) {
  const events = [];
  const context = vm.createContext({
    document: { getElementById: () => null },
    __getLang: () => ({ isEn }),
    __normalizeCanvasImportPosition: position => position || null,
    parseCanvasPackageFromZipFile: async () => ({ tempState: {}, storage: {}, primaryState: {} }),
    __setCanvasImportRuntimeMode: () => {},
    __buildImportPreviewDataFromTempState: () => ({}),
    showImportModeConfirmDialog: async () => ({ mode }),
    __processImportedPackage: async () => { if (fail) throw new Error('storage unavailable'); events.push('saved'); },
    __performOverwriteImport: async () => { throw new Error('overwrite unavailable'); },
    __showImportReloadProgress() {}, __hideImportReloadProgress() {},
    alert: message => events.push(message),
    showCanvasToast: (message, type) => events.push({ message, type }),
  });
  const errorStart = source.indexOf('function __getCanvasImportErrorMessage(');
  const errorEnd = source.indexOf('\n}', errorStart);
  vm.runInContext(source.slice(errorStart, errorEnd + 2), context);
  vm.runInContext(handler, context);
  return { context, events };
}
for (const isEn of [false, true]) for (const forceSnapshot of [false, true]) {
  test(`ZIP snapshot success reports success after save (english=${isEn}, forced=${forceSnapshot})`, async () => {
    const h = harness(isEn);
    const target = { files: [{ name: 'snapshot.zip' }], dataset: { type: 'package-archive' }, value: 'selected', __canvasImportOptions: { forceSnapshot } };
    await h.context.handleFileImport({ target });
    assert.equal(h.events[0], 'saved');
    assert.deepEqual(h.events[1], { message: isEn ? 'Snapshot package imported successfully.' : '快照包导入成功。', type: 'success' });
    assert.equal(h.events.length, 2);
    assert.equal(target.value, '');
    assert.equal(target.__canvasImportOptions, null);
  });
}
test('a real snapshot import failure still reports the error', async () => {
  const h = harness(false, 'permanent', true);
  await h.context.handleFileImport({ target: { files: [{ name: 'snapshot.zip' }], dataset: { type: 'package-archive' } } });
  assert.deepEqual(h.events, [{ message: '导入失败: storage unavailable', type: 'error' }]);
});
test('overwrite import failure uses the selected language', async () => {
  const h = harness(true, 'overwrite');
  await h.context.handleFileImport({ target: { files: [{ name: 'snapshot.zip' }], dataset: { type: 'package-archive' } } });
  assert.deepEqual(h.events, [{ message: 'Overwrite import failed: overwrite unavailable', type: 'error' }]);
});
