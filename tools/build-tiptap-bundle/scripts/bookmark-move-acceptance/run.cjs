// Run from any directory in the repository. Only test trusted revisions.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('node:test');
const { parseArgs } = require('node:util');

const baseline = '1fb508b19d5334989dcd1fb9429f92c2b7e62894';
const { values } = parseArgs({ options: {
  ref: { type: 'string' }, worktree: { type: 'boolean' }, json: { type: 'boolean' }
} });
if (values.worktree && values.ref) throw Error('Use either --worktree or --ref REV');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const root = git('rev-parse', '--show-toplevel').trim();
const target = values.worktree ? 'worktree' :
  git('rev-parse', '--verify', '--end-of-options', (values.ref || baseline) + '^{commit}').trim();
const packages = 'tools/build-tiptap-bundle';
const original = ['temp-bookmark-move', 'canvas-move', 'canvas-section-color-follow', 'import-identity'];
const checks = ['interleavings', 'permanent', 'sequences'];
const sourceFiles = [
  'bookmark_canvas_module.js', 'bookmark_tree_context_menu.js', 'bookmark_tree_drag_drop.js',
  'pointer_drag.js', 'canvas_clipboard.js', 'storageBCS/storageBCS_core.js', 'canvas_move.js', 'canvas_sidebar_directory.js',
  'transfer_AI_sync/import-export-transfer-feature.js', 'transfer_AI_sync/github-package-transfer.js',
  'transfer_AI_sync/import-export-transfer-ui-support.js', 'search/search.js', 'tracking/canonical_url.js',
  'canvas_export_info.js', 'canvas_info_manage.js', 'canvas_research.js', 'bookmark_canvas.css'
];

async function verify(dir) {
  // Keep the original 105 tests fixed when comparing a proposed fix against the original.
  function stage(name, rev) {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (rev === 'worktree') fs.copyFileSync(path.join(root, name), dest);
    else fs.writeFileSync(dest, git('show', rev + ':' + name));
    return dest;
  }
  stage('Bookmark-Canvas-main/background.js', target);
  for (const name of sourceFiles) stage('Bookmark-Canvas-main/history_html/' + name, target);
  const files = original.map(name => stage(packages + '/tests/' + name + '.test.cjs', baseline));
  const suite = path.join(dir, packages, 'tests');
  for (const name of ['fixture', ...checks]) {
    const dest = path.join(suite, name + '.cjs');
    fs.copyFileSync(path.join(__dirname, name + '.cjs'), dest);
    if (name !== 'fixture') files.push(dest);
  }
  process.env.NODE_PATH = path.join(root, packages, 'node_modules');
  const groups = {}, failures = [], diagnostics = [];
  const minimum = { original: 105, ENTRY: 5, MODEL: 16, QUEUE: 4, FAULT: 6,
    R1: 10, R2: 6, R3: 8, R4: 31, R5: 7, R6: 4, R7: 3, R8: 4,
    R9: 8, R10: 4, R11: 1, R12: 1, R13: 12, R14: 13, R15: 52, R16: 7 };
  const names = new Set();
  for await (const { type, data } of run({ files, concurrency: 1, timeout: 30000 })) {
    if (type === 'test:diagnostic' && data.message.startsWith('probe ')) diagnostics.push(data.message);
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const old = data.file?.endsWith('.test.cjs');
    const group = old ? 'original' : data.name.split(' ')[0];
    const counts = groups[group] ??= { passed: 0, failed: 0 };
    if (names.has(data.name)) failures.push({ name: data.name, reason: 'Duplicate case' });
    names.add(data.name);
    if (type === 'test:pass' && !data.skip && !data.todo) {
      counts.passed++;
    } else {
      counts.failed++;
      const error = data.details?.error;
      failures.push({ name: data.name, reason: error?.cause?.message || error?.message || 'skipped/todo' });
    }
  }
  for (const [name, count] of Object.entries(minimum)) {
    const actual = groups[name];
    if (!actual || actual.passed + actual.failed < count) {
      failures.push({ name, reason: 'Incomplete coverage, expected at least ' + count });
    }
  }
  const passed = Object.values(groups).reduce((sum, g) => sum + g.passed, 0);
  const failed = Object.values(groups).reduce((sum, g) => sum + g.failed, 0);
  const result = { target, baseline, node: process.version, passed, failed, automatedPass: !failures.length, groups, diagnostics, failures };
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('Target', target, '·', process.version);
    console.table(groups);
    for (const note of diagnostics) console.log(note);
    for (const { name, reason } of failures) console.log('FAIL', name, '\n ', reason.split('\n')[0]);
    console.log(result.automatedPass ? 'AUTOMATED CHECKS PASSED' : 'BLOCKED', { passed, failed });
  }
  if (!result.automatedPass) process.exitCode = 1;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-moves-'));
verify(dir).catch(err => { console.error(err); process.exitCode = 2; })
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
