const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const scripts = ['storageBCS/storageBCS_core.js', 'bookmark_canvas_module.js'].map(filename =>
  new vm.Script(fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html', filename), 'utf8'), { filename })
);
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');

async function twoPages(t) {
  const disk = {};
  function page() {
    const dom = new JSDOM('', { url: 'https://canvas.test/', runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => w.close());
    const area = {
      get(keys, cb) { cb(plain(Object.fromEntries(keys.map(key => [key, disk[key]])))); },
      set(data, cb) { Object.assign(disk, plain(data)); cb(); }
    };
    w.chrome = { runtime: {}, storage: { local: area } };
    for (const script of scripts) script.runInContext(dom.getInternalVMContext());
    return { w, area };
  }
  const a = page(), b = page();
  const queue = createLockManager();
  // The mock queues exclusive locks. The per-node lock is uncontested here.
  const locks = { request: (name, options, run) =>
    queue.request(name, run ? () => run({ name }) : options) };
  for (const { w } of [a, b]) Object.defineProperty(w.navigator, 'locks', { value: locks });
  const tree = [{ id: '0', title: '', children: [{ id: '1', title: 'bar', children:
    ['7', '8'].map(id => ({ id, title: id, parentId: '1', url: 'https://example.test/' + id }))
  }] }];
  assert.ok(await a.w.__writePermanentMainContentToBcs({ tree: tree[0], descriptionMd: '' }));
  return { a, tree, first: a.w.CanvasProtocolBridge, second: b.w.CanvasProtocolBridge };
}

for (const operation of ['event', 'full sync']) {
  test('permanent ' + operation + ' preserves a concurrent note on a different bookmark', async t => {
    const { a, tree, first, second } = await twoPages(t);
    tree[0].children[0].children[0].title = 'renamed';
    a.w.__getPermanentChromeTreeForStorage = async () => tree;
    a.w.__beginCanvasPermanentBookmarkDirtySyncInBackground = async () =>
      ({ success: true, acquired: true, lease: { id: 'test' } });
    a.w.__finishCanvasPermanentBookmarkDirtySyncInBackground = async () => ({ success: true });

    // Hold the old map after the browser read, before the event can write it back.
    const get = a.area.get;
    let release;
    a.area.get = (keys, cb) => get(keys, data => {
      a.area.get = get;
      release = () => cb(data);
    });
    const changing = operation === 'event'
      ? first.applyPermanentBookmarkEventsToBcs([{ type: 'changed', id: '7', changeInfo: { title: 'renamed' } }])
      : first.syncPermanentMainTreeFromChromeBookmarks();
    await tick();
    assert.ok(release);
    const saving = second.writePermanentNodeNoteMeta('8', 'keep me', 'blue');
    await tick();
    release();
    assert.ok(await changing);
    assert.ok(await saving);
    const current = await first.readPermanentMainContentFromBcs({ requireStoredIdentityMap: true });
    assert.equal(current.tree.children[0].children[0].title, 'renamed');
    assert.equal(current.identityMap.find(item => item.id === '8').note, 'keep me');
    assert.equal(current.identityMap.find(item => item.id === '8').noteColor, 'blue');
  });
}

test('rolling back a failed rename keeps tags saved after the rename was prepared', async t => {
  const { first, second } = await twoPages(t);
  const prepared = await first.updatePermanentNodeInBcs('7', { title: 'tentative' });
  const tags = [{ text: 'keep', color: 'blue' }];
  assert.ok(await second.writePermanentNodeTags('8', tags));
  assert.ok(await first.restorePermanentMainContentSnapshot(prepared.previousContent));
  const current = await first.readPermanentMainContentFromBcs({ requireStoredIdentityMap: true });
  assert.equal(current.tree.children[0].children[0].title, '7');
  assert.deepEqual(plain(await first.readPermanentNodeTags('8')), tags);
});

test('a failed event read cannot replace the stored map with a fresh Chrome migration', async t => {
  const { a, first, second } = await twoPages(t);
  assert.ok(await second.writePermanentNodeNoteMeta('8', 'untouched', 'blue'));
  let migrations = 0;
  a.w.__migratePermanentMainContentFromChromeTree = async () => { migrations++; };
  a.area.get = () => { throw new Error('read failed'); };
  await assert.rejects(first.updatePermanentNodeInBcs('7', { title: 'edit' }), /read failed/);
  assert.equal(migrations, 0);
  assert.equal((await second.readPermanentNodeNoteMeta('8')).note, 'untouched');
});
