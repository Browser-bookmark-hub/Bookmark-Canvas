const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const base = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/transfer_AI_sync');

// Load just the dialog functions. No extension storage, network or bookmark APIs.
function setup(t) {
  const { window: w } = new JSDOM('<!doctype html>', { runScripts: 'outside-only' });
  t.after(() => w.close());
  const q = selector => w.document.querySelector(selector);
  Object.assign(w, {
    getOverlayContainer: () => w.document.body, __getLang: () => ({ isEn: false }),
    handleFileImport() {}, handleFolderImport() {},
    __normalizeCanvasImportPosition: () => null, __buildAiGuideCollaborationHtml: () => '',
    t: zh => zh, isEn: () => false, formatGithubDateTime: value => value,
    getSelectivePullTypeLabel: () => '永久栏目', normalizePullMode: mode => mode,
    resolvePullMethod: method => method, activeConfirmDialog: null,
    activeProgressDialog: null, originalProgressTitle: '', clearProgressStuckTimers() {},
    DEFAULT_COMMIT_MSG_TEMPLATE: 'Sync', DEFAULT_COMMIT_DESC_TEMPLATE: '', resolveTemplate: x => x,
  });
  const load = (file, names, indent = '') => {
    const source = fs.readFileSync(path.join(base, file + '.js'), 'utf8');
    for (const name of names) {
      const start = source.search(new RegExp('(?:async )?function ' + name + '[(]'));
      const end = source.indexOf('\n' + indent + '}', start);
      assert.ok(start >= 0 && end > start, name);
      w.eval(source.slice(start, end + indent.length + 2));
    }
  };
  load('github-package-transfer', [
    'escapeHtml', 'buildOperationPathHtml', 'buildOperationNoticeHtml', 'choosePullMode',
    'getSelectivePullSortName', 'showSelectivePullDialog', 'showPushCommitDetailsDialog',
    'showProgressDialog', 'renderProgress', 'updateProgress', 'setProgressDialogStatus', 'closeProgressDialog',
  ], '    ');
  load('import-export-transfer-ui-support', [
    '__normalizeAutoBackupIntervalDays', '__parsePositiveIntFromTextInput', 'showBackupDialog',
  ]);
  load('import-export-transfer-feature', ['showImportModeConfirmDialog', 'showImportDialog', 'showExportModeDialog']);
  return { w, q };
}

test('bulk selection and sorting preserve rows, checked state and original return order', async t => {
  const { w, q } = setup(t);
  const items = [
    { id: 'a', name: 'Section 10', commitDate: '2026-02-02' },
    { id: 'b', name: 'Section 2', commitDate: '2026-02-02' },
    { id: 'c', name: 'Section 1', commitDate: '' },
  ];
  const result = w.showSelectivePullDialog({ items }, 'demo');
  const list = q('#githubSelectiveList');
  const order = () => Array.from(list.querySelectorAll('input'), el => el.dataset.id);
  const sort = mode => {
    const select = q('#githubSelectiveSort');
    select.value = mode;
    select.dispatchEvent(new w.Event('change'));
  };
  const confirm = q('#githubSelectiveConfirm');
  const b = q('[data-id="b"]');
  assert.deepEqual(order(), ['b', 'a', 'c']);
  assert.equal(confirm.disabled, true);
  b.focus();
  q('#githubSelectiveAll').click();
  assert.equal(list.querySelectorAll(':checked').length, 3);
  assert.equal(w.document.activeElement, b);
  q('#githubSelectiveNone').click();
  assert.equal(confirm.disabled, true);
  assert.equal(b.checked, false);
  b.click();
  assert.equal(confirm.disabled, false);
  sort('name-desc');
  assert.deepEqual(order(), ['a', 'b', 'c']);
  sort('name-asc');
  assert.deepEqual(order(), ['c', 'b', 'a']);
  sort('commit-asc');
  assert.deepEqual(order(), ['c', 'b', 'a']);
  assert.equal(b, q('[data-id="b"]'));
  assert.equal(b.checked, true);
  q('[data-id="a"]').click();
  confirm.click();
  assert.deepEqual(await result, items.slice(0, 2));
});

test('backup interval follows the toggle, retains bounds and honours an empty slot', async t => {
  const { w, q } = setup(t);
  let saved = { enabled: false, intervalDays: 7 };
  w.CanvasProtocolBridge = { readBackupSlot: async () => null };
  w.__readAutoBackupSettings = async () => saved;
  w.__writeAutoBackupSettings = async settings => { saved = settings; };
  const done = w.showBackupDialog();
  await new Promise(setImmediate);
  const input = q('#autoBackupIntervalInput');
  assert.equal(input.disabled, true);
  assert.equal(input.value, '7');
  assert.ok(q('#backupRestoreBtn').disabled && q('#backupDownloadBtn').disabled);
  q('#autoBackupEnabledToggle').click();
  assert.equal(input.disabled, false);
  await new Promise(setImmediate);
  input.value = '40';
  input.dispatchEvent(new w.Event('change'));
  await new Promise(setImmediate);
  assert.equal(saved.intervalDays, 30);
  assert.equal(input.value, '30');
  q('#backupCloseBtn').click();
  await done;
});

test('backup is a separate action and cannot switch import mode or bypass confirmation', async t => {
  const { w, q } = setup(t);
  let opened = 0;
  w.showBackupDialog = () => opened++;
  const done = w.showImportModeConfirmDialog({ sourceLabel: 'Demo <group>' });
  const jump = q('#importModeBackupJump');
  assert.equal(jump.closest('.import-mode-option'), null);
  jump.click();
  assert.equal(opened, 1);
  assert.equal(q('[aria-pressed="true"]').dataset.mode, 'permanent');
  assert.match(q('.import-mode-source').textContent, /<group>/);
  q('[data-mode="overwrite"]').click();
  assert.equal(q('[aria-pressed="true"]').dataset.mode, 'overwrite');
  w.confirm = () => false;
  q('#importModeConfirmBtn').click();
  q('#importModeCancelBtn').click();
  assert.equal(await done, null);
  const subset = w.showImportModeConfirmDialog({ packageScope: 'subset' });
  assert.equal(q('#importModeBackupJump'), null);
  q('#importModeCancelBtn').click();
  await subset;
});

test('Enter on a pull mode button is reserved for button activation', async t => {
  const { w, q } = setup(t);
  const result = w.choosePullMode({ defaultPullMode: 'snapshot', overwriteThreshold: 500 }, 'demo', 2);
  const overwrite = q('#githubPullOverwrite');
  assert.equal(overwrite.tagName, 'BUTTON');
  assert.equal(overwrite.querySelector('input'), null);
  const key = new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  assert.equal(overwrite.dispatchEvent(key), true);
  overwrite.click();
  assert.equal(overwrite.getAttribute('aria-pressed'), 'true');
  assert.notEqual(q('#githubPullOverwriteThresholdConfig').style.display, 'none');
  q('#githubPullSelective').click();
  assert.equal(q('#githubPullOverwriteThresholdConfig').style.display, 'none');
  q('#githubPullConfirm').click();
  assert.equal(await result, 'selective');
});

test('push preserves full branch, path and commit text without submitting anything', async t => {
  const { w, q } = setup(t);
  const branch = 'feature/' + 'a'.repeat(90);
  const rootPath = 'backup/' + 'b'.repeat(100);
  const done = w.showPushCommitDetailsDialog({ config: {}, branch, rootPath, updatedCount: 5, deletedCount: 2 });
  assert.equal(q('.github-push-summary code').textContent, branch);
  assert.equal(q('.github-push-summary code + strong + code').textContent, rootPath);
  q('#githubPushCommitDescInput').value = '  Notes  ';
  q('#githubPushDetailsConfirm').click();
  const details = await done;
  assert.equal(details.commitMessage, 'Sync');
  assert.equal(details.commitDescription, 'Notes');
});

test('progress ignores repeated values and keeps the bar and accessible value in sync', t => {
  const { w, q } = setup(t);
  w.showProgressDialog('Test');
  w.updateProgress(42, 'working');
  const bar = q('[role="progressbar"]');
  assert.equal(bar.getAttribute('aria-valuenow'), '42');
  const observer = new w.MutationObserver(() => {});
  observer.observe(w.document.body, { subtree: true, attributes: true, childList: true });
  w.updateProgress(42, 'working');
  assert.equal(observer.takeRecords().length, 0);
  observer.disconnect();
  w.setProgressDialogStatus({ percent: 120, success: true });
  assert.equal(bar.getAttribute('aria-valuenow'), '100');
  assert.equal(bar.firstElementChild.style.transform, 'scaleX(1)');
  assert.equal(q('.github-progress-percentage').textContent, '100%');
});

test('only a successful close shows completion before the dialog disappears', async t => {
  const { w, q } = setup(t);
  for (const success of [true, false]) {
    w.showProgressDialog('Test');
    w.updateProgress(95, 'saving');
    const closed = w.closeProgressDialog(0, success);
    assert.equal(q('.github-progress-percentage').textContent, success ? '100%' : '95%');
    assert.equal(!!q('.github-progress-success-icon'), success);
    await closed;
    assert.equal(q('.github-progress-dialog'), null);
  }
});

test('import and export help controls keep the visible panel and expanded state aligned', t => {
  const { w, q } = setup(t);
  w.showImportDialog();
  q('#importDragHintBadge').click();
  assert.equal(q('#importInfoBtn').getAttribute('aria-expanded'), 'true');
  assert.equal(q('#importInfoPopover').style.display, 'block');
  q('#importInfoBtn').click();
  assert.equal(q('#importDragHintBadge').getAttribute('aria-expanded'), 'false');
  q('#closeImportDialog').click();
  w.showExportModeDialog();
  q('#exportSelectionInfoBtn').click();
  q('#guideNameInfoBtn').click();
  assert.equal(q('#exportSelectionInfoPopover').style.display, 'none');
  assert.equal(q('#exportSelectionInfoBtn').getAttribute('aria-expanded'), 'false');
  assert.equal(q('#guideNameInfoBtn').getAttribute('aria-expanded'), 'true');
  q('#guideNameCustom').click();
  assert.equal(q('#guideNameCustomInput').disabled, false);
  assert.equal(q('#guideNameInfoPopover').style.display, 'none');
});

test('restore opens a separate confirmation with focus on cancel', async t => {
  const { w, q } = setup(t);
  w.CanvasProtocolBridge = { readBackupSlot: async () => ({ sandbox: {}, savedAt: 123 }) };
  w.__readAutoBackupSettings = async () => ({ enabled: true, intervalDays: 7 });
  const done = w.showBackupDialog();
  await new Promise(setImmediate);
  q('#backupRestoreBtn').click();
  assert.equal(q('#backupRestoreConfirmPanel').style.display, 'block');
  assert.equal(w.document.activeElement, q('#backupRestoreSecondCancelBtn'));
  q('#backupRestoreSecondCancelBtn').click();
  assert.equal(q('#backupRestoreConfirmPanel').style.display, 'none');
  assert.equal(w.document.activeElement, q('#backupRestoreBtn'));
  q('#backupCloseBtn').click();
  await done;
});
