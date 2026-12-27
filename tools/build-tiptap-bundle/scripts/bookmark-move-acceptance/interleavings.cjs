const { test } = require('node:test');
const assert = require('node:assert/strict');
const { page, rows, plain, tick } = require('./fixture.cjs');

// The second page actually persists a layout patch. Hold just its pending timer,
// without calling the apply routine directly or relying on real-time sleeps.
async function layout(t, live) {
  const { w, disk } = live;
  const other = await page(t, disk);
  other.manager.getSection('B').x = 789;
  assert.ok(await other.w.saveCanvasManifestOnly({ immediate: true }));
  const signal = plain(disk['bcs:signal']);
  assert.equal(signal.kind, 'canvas-patch');
  const schedule = w.setTimeout;
  let release;
  w.setTimeout = (fn, ms, ...args) => {
    if (ms !== 140) return schedule(fn, ms, ...args);
    release = () => fn(...args);
    return 12345;
  };
  try {
    w.__consumeCanvasTempStateRealtimeSignal(signal, 'storage.onChanged');
    await tick();
  } finally { w.setTimeout = schedule; }
  assert.ok(release, 'No layout delivery scheduled, check the timer adapter');
  return release;
}

// Run a second edit at one of the actual storage boundaries. Verify the hook
// fired even when application code catches the exception from a Chrome API.
const phases = ['before', 'preflight', 'written', 'readback', 'after'];
async function interleave(env, phase, edit) {
  const { manager, area } = env;
  const { get, set } = area;
  let calls = 0, written = false, problem, moveError;
  function at(point) {
    if (point !== phase || calls) return;
    calls++;
    try { edit(); } catch (e) { problem = e; }
  }
  area.get = (keys, cb) => {
    if (cb && keys?.includes('bcs:section:B')) return get(keys, result => {
      at(written ? 'readback' : 'preflight');
      cb(result);
    });
    return get(keys, cb);
  };
  area.set = (payload, cb) => {
    if (!cb || !payload['bcs:section:B']) return set(payload, cb);
    return set(payload, () => {
      written = true;
      at('written');
      cb();
    });
  };
  at('before');
  try { await manager.moveAcross('A', 'B', ['Y'], null); }
  catch (e) { moveError = e; }
  finally { Object.assign(area, { get, set }); }
  at('after');
  if (problem) throw problem;
  assert.equal(calls, 1, 'Did not reach ' + phase);
  await env.flush();
  return moveError;
}

const owners = (tree, id) => rows(tree).filter(r => r[0] === id).map(r => r[1]);
for (const phase of phases) {
  for (const [section, id] of [['A', 'Z'], ['B', 'D']]) {
    test('R1 ' + phase + ' · layout then rename in ' + section, async t => {
      const env = await page(t);
      const error = await interleave(env, phase, await layout(t, env));
      const memory = owners(env.state.tempSections, 'Y');
      const saved = owners(await env.reload(), 'Y');
      env.manager.renameItem(section, id, 'edited');
      await env.flush();
      const reloaded = await env.reload();
      const trace = { memory, saved, reloaded: owners(reloaded, 'Y') };
      assert.ifError(error);
      assert.deepEqual(trace, { memory: ['B'], saved: ['B'], reloaded: ['B'] }, JSON.stringify(trace));
      assert.equal(rows(reloaded).find(r => r[0] === id)[3], 'edited');
      assert.deepEqual(rows(env.state.tempSections), rows(reloaded));
    });
  }

  for (const action of ['rename', 'note', 'add', 'folder', 'nested', 'remove']) {
    test('R4 ' + phase + ' · ' + action, async t => {
      const env = await page(t);
      const m = env.manager;
      let added, removed;
      const error = await interleave(env, phase, () => {
        if (action === 'rename') m.renameItem('B', 'D', 'edited');
        if (action === 'note') m.setNote('B', 'D', 'edited');
        if (action === 'add') added = m.createBookmark('B', null, 'added', 'https://example.test/new');
        if (action === 'folder') added = m.createFolder('A', null, 'added');
        if (action === 'nested') added = m.createBookmark('B', 'D', 'added', 'https://example.test/new');
        if (action === 'remove') removed = m.removeItems('A', ['Z']);
      });
      // Preflight may reject the move if the source has already changed.
      // Rejection is safe only if it leaves the source and respects the accepted edit.
      const tree = await env.reload();
      const ids = sections => sections.map(s => [s.id, rows([s]).map(r => r[0] === added ? 'added' : r[0])]);
      const diag = JSON.stringify({ error: error?.message, local: ids(env.state.tempSections), disk: ids(tree) });
      if (['add', 'folder', 'nested'].includes(action)) {
        assert.ok(added, 'Addition not acknowledged');
        assert.deepEqual(owners(tree, added), [action === 'folder' ? 'A' : 'B'], diag);
      }
      if (action === 'remove') {
        assert.equal(removed?.[0]?.id, 'Z');
        assert.deepEqual(owners(tree, 'Z'), [], diag);
      }
      const d = tree.find(s => s.id === 'B').items.find(n => n.id === 'D');
      if (action === 'note') assert.equal(d.note, 'edited', diag);
      if (action === 'rename') assert.equal(d.title, 'edited', diag);
      if (phase !== 'preflight') assert.ifError(error);
      assert.deepEqual(owners(tree, 'Y'), [error ? 'A' : 'B'], diag);
      assert.deepEqual(rows(env.state.tempSections), rows(tree));
    });
  }
}

for (const field of ['title', 'descriptionMd', 'descFontSize']) {
  for (const edit of ['rename', 'note']) {
    test('R5 remote ' + field + ' · ' + edit, async t => {
      const env = await page(t);
      const other = await page(t, env.disk);
      const b = other.manager.getSection('B');
      const remote = field === 'descFontSize' ? 18 : 'remote';
      b[field] = remote;
      assert.ok(await other.w.saveTempSectionsPatch(b, { immediate: true }));
      const value = () => env.disk['bcs:section:B'][field];
      assert.equal(value(), remote, 'Remote edit did not persist');
      await env.manager.moveAcross('A', 'B', ['Y'], null);
      assert.equal(value(), remote, 'Move overwrote ' + field);
      if (edit === 'rename') env.manager.renameItem('B', 'Y', 'edited');
      else env.manager.setNote('B', 'Y', 'edited');
      await env.flush();
      const y = env.disk['bcs:section:B'].items.find(n => n.id === 'Y');
      assert.equal(y[edit === 'rename' ? 'title' : 'note'], 'edited');
      assert.equal(value(), remote, edit + ' overwrote ' + field);
    });
  }
}

for (const phase of ['before', 'between', 'after']) {
  test('R7 layout ' + phase + ' two edits', async t => {
    const env = await page(t);
    if (phase === 'before') (await layout(t, env))();
    env.manager.renameItem('B', 'D', 'first');
    if (phase === 'between') (await layout(t, env))();
    env.manager.renameItem('B', 'D', 'second');
    await env.flush();
    if (phase === 'after') (await layout(t, env))();
    assert.equal(env.manager.getSection('B').x, 789);
    assert.equal(rows(await env.reload()).find(r => r[0] === 'D')[3], 'second', 'Reload lost latest title');
  });
}

for (const fault of ['denied', 'lost-ack', 'readback-error', 'partial-A', 'partial-B']) {
  test('FAULT ' + fault, async t => {
    const env = await page(t);
    const { w, manager, area, state } = env;
    const { get, set } = area;
    let hit = false;
    function fail(cb) {
      hit = true;
      w.chrome.runtime.lastError = { message: fault };
      try { cb(); } finally { delete w.chrome.runtime.lastError; }
    }
    area.set = (payload, cb) => {
      area.set = set;
      if (fault === 'denied') return fail(cb);
      if (fault === 'lost-ack') return set(payload, () => fail(cb));
      if (fault === 'readback-error') {
        area.get = (_keys, callback) => { area.get = get; fail(callback); };
        return set(payload, cb);
      }
      hit = true;
      const key = 'bcs:section:' + fault.at(-1);
      return set({ [key]: payload[key] }, cb);
    };
    const move = manager.moveAcross('A', 'B', ['Y'], null);
    if (fault === 'lost-ack') await move;
    else if (fault.startsWith('partial')) await assert.rejects(move, /已恢复原栏目/);
    else await assert.rejects(move, e => fault === 'denied' ? !e.transferUncertain : e.transferUncertain === true);
    assert.ok(hit);
    assert.deepEqual(owners(state.tempSections, 'Y'), [fault === 'lost-ack' ? 'B' : 'A']);
    const disk = owners(await env.reload(), 'Y');
    if (fault.startsWith('partial')) {
      t.diagnostic('probe ' + fault + ' Y=' + JSON.stringify(disk));
      assert.deepEqual(disk, ['A']);
      await manager.moveAcross('A', 'B', ['Y'], null);
      assert.deepEqual(owners(await env.reload(), 'Y'), ['B']);
    } else assert.deepEqual(disk, [fault === 'denied' ? 'A' : 'B']);
  });
}

for (const overlap of ['different', 'same', 'chain']) {
  test('QUEUE two move requests · ' + overlap, async t => {
    const env = await page(t);
    const move = (...args) => env.manager.moveAcross(...args);
    const first = move('A', 'B', ['Y'], null);
    const second = overlap === 'chain' ? move('B', 'A', ['Y'], 'G') :
      move('A', 'B', [overlap === 'same' ? 'Y' : 'Z'], 'D');
    const [one, two] = await Promise.allSettled([first, second]);
    assert.equal(one.status, 'fulfilled');
    assert.equal(two.status, overlap === 'same' ? 'rejected' : 'fulfilled');
    const tree = await env.reload();
    assert.deepEqual(owners(tree, 'Y'), [overlap === 'chain' ? 'A' : 'B']);
    assert.deepEqual(owners(tree, 'Z'), [overlap === 'different' ? 'B' : 'A']);
    assert.equal(rows(tree).find(r => r[0] === 'Y')[2], overlap === 'chain' ? 'G' : null);
    assert.deepEqual(rows(env.state.tempSections), rows(tree));
  });
}

test('QUEUE stale tab cannot move a root after it has left', async t => {
  const env = await page(t);
  const other = await page(t, env.disk);
  await env.manager.moveAcross('A', 'B', ['Y'], 'D');
  await assert.rejects(other.manager.moveWithin('A', ['Y'], 'F'));
  const tree = await other.reload();
  assert.deepEqual(owners(tree, 'Y'), ['B']);
  assert.equal(rows(tree).find(r => r[0] === 'Y')[2], 'D');
  assert.deepEqual(rows(env.state.tempSections), rows(tree));
});

test('R4 a new child follows the moving folder and remains editable', async t => {
  const { manager, area, flush, reload, state } = await page(t);
  const set = area.set;
  let id;
  area.set = (data, cb) => set(data, () => {
    area.set = set;
    id = manager.createBookmark('A', 'G', 'new', 'https://example.test/new');
    cb();
  });
  await manager.moveAcross('A', 'B', ['F'], 'D');
  assert.ok(id);
  await flush();
  assert.equal(manager.findItem('B', id).item.sectionId, 'B');
  manager.renameItem('B', id, 'edited');
  await flush();
  const saved = rows(await reload());
  assert.deepEqual(saved.find(r => r[0] === id), [id, 'B', 'G', 'edited']);
  assert.deepEqual(rows(state.tempSections), saved);
});

test('R5 local metadata edits and removals still apply after a remote edit', async t => {
  const { manager, w, disk } = await page(t);
  const b = manager.getSection('B');
  const key = 'bcs:section:B';
  disk[key].descriptionMd = 'other';
  disk[key].sectionMeta = { remote: { keep: true } };
  await manager.moveAcross('A', 'B', ['Y'], null);
  b.descFontSize = 18;
  b.sectionMeta = { local: 'ok' };
  assert.ok(await w.saveTempSectionsPatch(b, { immediate: true }));
  assert.equal(disk[key].descriptionMd, 'other');
  assert.equal(disk[key].descFontSize, 18);
  assert.deepEqual(disk[key].sectionMeta, { remote: { keep: true }, local: 'ok' });
  b.descriptionMd = 'local';
  delete b.descFontSize;
  delete b.sectionMeta.local;
  assert.ok(await w.saveTempSectionsPatch(b, { immediate: true }));
  assert.equal(disk[key].descriptionMd, 'local');
  assert.ok(!Object.hasOwn(disk[key], 'descFontSize'));
  assert.deepEqual(disk[key].sectionMeta, { remote: { keep: true } });
});

// Deliver a second document's real signal while the 320 ms local patch is
// still queued. A subsequent edit must not coalesce away the first one.
for (const action of ['create', 'rename', 'delete', 'flush-first', 'delta']) {
  test('R9 local ' + action + ' survives remote metadata', async t => {
    const { w, manager, disk, flush, reload } = await page(t);
    await manager.moveAcross('A', 'B', ['Y'], null);
    const other = await page(t, disk);
    const section = manager.getSection('B');
    const original = section.items;
    let id = 'Y';
    if (action === 'create') id = manager.createBookmark('B', null, 'mine', 'https://example.test/new');
    else if (action === 'delete') manager.removeItems('B', [id]);
    else manager.renameItem('B', id, 'mine');
    const remote = other.manager.getSection('B');
    remote.descriptionMd = 'remote';
    if (action === 'delta') {
      assert.ok(await other.w.saveCanvasSectionDelta({ upsertSections: [remote] }, { immediate: true }));
    } else {
      assert.ok(await other.w.saveTempSectionsPatch(remote, { immediate: true }));
    }
    w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
    await tick();
    assert.equal(section.descriptionMd, 'remote');
    assert.equal(section.items, original);
    if (action === 'flush-first') {
      await flush();
      assert.equal(disk['bcs:section:B'].descriptionMd, 'remote');
    }
    manager.renameItem('B', 'D', 'second');
    await flush();
    const saved = (await reload()).find(s => s.id === 'B');
    assert.equal(saved.descriptionMd, 'remote');
    assert.equal(saved.items.find(n => n.id === 'D').title, 'second');
    assert.equal(saved.items.find(n => n.id === id)?.title, action === 'delete' ? undefined : 'mine');
  });
}

test('R9 a genuine remote move still updates both trees and their baselines', async t => {
  const { w, manager, disk, flush, reload } = await page(t);
  const other = await page(t, disk);
  await other.manager.moveAcross('A', 'B', ['Y'], null);
  w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
  await tick();
  assert.ok(!manager.findItem('A', 'Y') && manager.findItem('B', 'Y'));
  manager.renameItem('B', 'Y', 'edited');
  await flush();
  assert.deepEqual(rows(await reload()).filter(r => r[0] === 'Y'), [['Y', 'B', null, 'edited']]);
});

test('R9 remote field removals stay removed after the pending write and the next edit', async t => {
  const { w, manager, disk, flush } = await page(t);
  const b = manager.getSection('B');
  b.descFontSize = 22;
  b.sectionMeta = { extra: 'old' };
  assert.ok(await w.saveTempSectionsPatch(b, { immediate: true }));
  const other = await page(t, disk);
  const remote = other.manager.getSection('B');
  manager.renameItem('B', 'D', 'mine');
  delete remote.descFontSize;
  remote.sectionMeta = {};
  assert.ok(await other.w.saveTempSectionsPatch(remote, { immediate: true }));
  w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
  await tick();
  await flush();
  manager.renameItem('B', 'D', 'second');
  await flush();
  const record = disk['bcs:section:B'];
  assert.equal(record.items[0].title, 'second');
  assert.equal(record.descFontSize, undefined);
  assert.equal(record.sectionMeta?.extra, undefined);
});

test('R9 a flushed local title stops overriding later remote title edits', async t => {
  const { w, manager, disk, flush } = await page(t);
  const other = await page(t, disk);
  const b = manager.getSection('B');
  const remote = other.manager.getSection('B');
  async function publish() {
    assert.ok(await other.w.saveTempSectionsPatch(remote, { immediate: true }));
    w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
    await tick();
  }
  b.title = 'mine';
  const write = w.saveTempSectionsPatch(b);
  remote.descriptionMd = 'remote';
  await publish();
  assert.equal(b.title, 'mine');
  await flush();
  assert.ok(await write);
  assert.equal(disk['bcs:section:B'].title, 'mine');
  remote.title = 'other';
  await publish();
  manager.renameItem('B', 'D', 'second');
  await flush();
  assert.equal(disk['bcs:section:B'].title, 'other');
  assert.equal(disk['bcs:section:B'].descriptionMd, 'remote');
});

// Deliver a real content change to a document that already has a dirty tree.
// Also exercise late notifications and a dequeued patch waiting on Web Locks.
for (const phase of ['notification', 'no-second-edit', 'late-signal', 'lock-wait', 'nested', 'delta', 'twice']) {
  test('R14 queued insertion plus a remote title · ' + phase, async t => {
    const env = await page(t);
    const { w, manager, state, disk, reload, flush } = env;
    const other = await page(t, disk);
    const parent = phase === 'nested' ? 'G' : null;
    const added = manager.createBookmark('A', parent, 'new-local', 'https://example.test/same');
    const original = manager.findItem('A', added).item;
    const deliver = async to => {
      to.w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
      await tick();
    };
    let release, writing, lock, written;
    if (phase === 'lock-wait') {
      lock = w.CanvasProtocolBridge.withSectionWriteLock(() =>
        new Promise(resolve => { release = resolve; }));
      await tick();
      assert.ok(release);
      writing = w.__bcsStorageSet({}, { immediate: true });
      assert.equal(env.evaluate('!!__canvasTempStateBcsWritePending'), false);
    }
    const remote = other.manager.getSection('A');
    const change = async title => {
      other.manager.renameItem('A', 'Y', title, { skipSave: true });
      if (phase === 'delta') {
        assert.ok(await other.w.saveCanvasSectionDelta({ upsertSections: [remote] }, { immediate: true }));
      } else {
        assert.ok(await other.w.saveTempSectionsPatch(remote, { immediate: true }));
      }
      if (phase !== 'late-signal') await deliver(env);
    };
    try {
      if (phase === 'twice') await change('first');
      await change('other-title');
      if (phase !== 'late-signal') {
        assert.equal(manager.findItem('A', 'Y').item.title, 'other-title');
        assert.equal(manager.findItem('A', added)?.item, original);
      }
      if (phase !== 'no-second-edit') manager.renameItem('A', 'Z', 'next-edit');
    } finally {
      if (release) {
        release();
        await lock;
        written = await writing;
      }
      await flush();
    }
    if (writing) assert.ok(written);
    const saved = rows(await reload());
    assert.deepEqual(saved.filter(r => r[0] === added), [[added, 'A', parent, 'new-local']]);
    assert.equal(saved.find(r => r[0] === 'Y')[3], 'other-title');
    assert.equal(saved.find(r => r[0] === 'Z')[3], phase === 'no-second-edit' ? 'Z' : 'next-edit');
    assert.deepEqual(rows(state.tempSections), saved);
    await deliver(other);
    assert.deepEqual(rows(other.state.tempSections), saved);
    manager.renameItem('A', added, 'still editable');
    await flush();
    assert.equal(rows(await reload()).find(r => r[0] === added)[3], 'still editable');
  });
}

test('R14 remote note and tag edits preserve a queued deletion and local rename', async t => {
  const { w, manager, disk, flush, reload } = await page(t);
  const other = await page(t, disk);
  manager.removeItems('A', ['Z']);
  manager.renameItem('A', 'Y', 'mine');
  other.manager.setNote('A', 'Y', 'late', { noteColor: 'blue', skipSave: true });
  other.w.setTempItemTags('A', 'leaf', [], { skipSave: true });
  assert.ok(await other.w.saveTempSectionsPatch(other.manager.getSection('A'), { immediate: true }));
  w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
  await tick();
  await flush();
  const a = (await reload()).find(s => s.id === 'A');
  assert.deepEqual(a.items.map(n => n.id), ['F', 'Y']);
  assert.equal(a.items[1].title, 'mine');
  assert.equal(a.items[1].note, 'late');
  assert.equal(a.items[1].noteColor, 'blue');
  assert.equal(a.items[0].children[0].children[0].tags?.length || 0, 0);
});

test('R14 conflicting titles cannot be silently written over the remote title', async t => {
  const { w, manager, disk, reload } = await page(t);
  const other = await page(t, disk);
  manager.renameItem('A', 'Y', 'mine', { skipSave: true });
  const pending = w.saveTempSectionsPatch(manager.getSection('A'));
  other.manager.renameItem('A', 'Y', 'theirs', { skipSave: true });
  assert.ok(await other.w.saveTempSectionsPatch(other.manager.getSection('A'), { immediate: true }));
  await w.__bcsStorageSet({}, { immediate: true });
  assert.equal(await pending, null);
  assert.equal(rows(await reload()).find(r => r[0] === 'Y')[3], 'theirs');
});

test('R14 a title conflict keeps the local draft visible without advancing its storage baseline', async t => {
  const { w, manager, disk, reload } = await page(t);
  const other = await page(t, disk);
  const added = manager.createBookmark('A', null, 'unsaved', 'https://example.test/new');
  manager.renameItem('A', 'Y', 'mine', { skipSave: true });
  const pending = w.saveTempSectionsPatch(manager.getSection('A'));
  other.manager.renameItem('A', 'Y', 'theirs', { skipSave: true });
  assert.ok(await other.w.saveTempSectionsPatch(other.manager.getSection('A'), { immediate: true }));
  w.__consumeCanvasTempStateRealtimeSignal(plain(disk['bcs:signal']), 'storage.onChanged');
  await tick();
  await w.__bcsStorageSet({}, { immediate: true });
  assert.equal(await pending, null);
  assert.equal(manager.findItem('A', 'Y').item.title, 'mine');
  assert.equal(manager.findItem('A', added).item.title, 'unsaved');
  assert.equal(rows(await reload()).find(r => r[0] === 'Y')[3], 'theirs');
});

// Both pages use ordinary debounced writes. The earlier timer can commit
// the addition before the sidebar has flushed its rename.
for (const phase of ['notify', 'late', 'nested']) {
  test('R14 insertion flushes before sidebar rename · ' + phase, async t => {
    const canvas = await page(t);
    const sidebar = await page(t, canvas.disk);
    const parent = phase === 'nested' ? 'G' : null;
    const id = canvas.manager.createBookmark('A', parent, 'new-local', 'https://example.test/same');
    sidebar.manager.renameItem('A', 'Y', 'other-title');
    canvas.manager.renameItem('A', 'Z', 'next-edit');
    const deliver = async to => {
      to.w.__consumeCanvasTempStateRealtimeSignal(plain(canvas.disk['bcs:signal']), 'storage.onChanged');
      await tick();
    };
    await canvas.flush();
    if (phase !== 'late') await deliver(sidebar);
    await sidebar.flush();
    await deliver(canvas);
    const saved = rows(await canvas.reload());
    assert.deepEqual(saved.filter(r => r[0] === id), [[id, 'A', parent, 'new-local']]);
    assert.equal(saved.find(r => r[0] === 'Y')[3], 'other-title');
    assert.equal(saved.find(r => r[0] === 'Z')[3], 'next-edit');
    assert.deepEqual(rows(sidebar.state.tempSections), saved);
    assert.deepEqual(rows(canvas.state.tempSections), saved);
  });
}

// Edits on separate IDs must survive both a notification and a late disk read.
// Check the local tree and the reloaded tree, including the *other* column.
for (const remote of ['move', 'insert', 'remove', 'reorder']) {
  for (const local of ['insert', 'rename', 'note', 'remove']) {
    for (const phase of ['notify', 'next-edit', 'late']) {
      test('R15 ' + local + ' with remote ' + remote + ' · ' + phase, async t => {
        const a = await page(t), b = await page(t, a.disk);
        const warnings = [];
        a.w.showCanvasToast = msg => warnings.push(msg);
        const m = a.manager, n = b.manager;
        let id = 'leaf', added;
        if (local === 'insert') id = m.createBookmark('A', 'G', 'local', 'https://example.test/new');
        if (local === 'rename') m.renameItem('A', id, 'mine');
        if (local === 'note') m.setNote('A', id, 'mine', { noteColor: 'blue' });
        if (local === 'remove') m.removeItems('A', [id]);
        if (remote === 'move') await n.moveAcross('A', 'B', ['Y'], null);
        if (remote === 'insert') added = n.createBookmark('A', 'G', 'other', 'https://example.test/other');
        if (remote === 'remove') n.removeItems('A', ['Y']);
        if (remote === 'reorder') await n.moveWithin('A', ['Z'], null, 0);
        await b.flush();
        const check = sections => {
          const all = rows(sections);
          const find = key => all.filter(r => r[0] === key);
          assert.deepEqual(find('Y').map(r => r[1]), remote === 'remove' ? [] : [remote === 'move' ? 'B' : 'A']);
          if (added) assert.deepEqual(find(added).map(r => r[2]), ['G']);
          if (remote === 'reorder') assert.equal(sections[0].items[0].id, 'Z');
          assert.equal(find(id).length, local === 'remove' ? 0 : 1);
          if (local === 'insert') assert.equal(find(id)[0][2], 'G');
          if (local === 'rename') assert.equal(find(id)[0][3], 'mine');
          if (local === 'note') {
            const folder = sections[0].items.find(item => item.id === 'F');
            assert.equal(folder.children[0].children[0].note, 'mine');
          }
        };
        if (phase !== 'late') {
          a.w.__consumeCanvasTempStateRealtimeSignal(plain(a.disk['bcs:signal']), 'storage.onChanged');
          await tick();
          check(a.state.tempSections);
        }
        if (phase !== 'notify') m.renameItem('A', 'Z', 'next');
        await a.flush();
        const saved = await a.reload();
        check(saved);
        check(a.state.tempSections);
        if (phase !== 'notify') assert.equal(rows(saved).find(r => r[0] === 'Z')[3], 'next');
        assert.deepEqual(warnings, []);
      });
    }
  }
}

test('R15 mixed item edits and field removal stay cleared after another save', async t => {
  const a = await page(t);
  const section = a.manager.getSection('A');
  Object.assign(section, { descFontSize: 22, suppressPlaceholder: true });
  assert.ok(await a.w.saveTempSectionsPatch(section, { immediate: true }));
  const b = await page(t, a.disk);
  const next = b.manager.getSection('A');
  delete next.descFontSize;
  delete next.suppressPlaceholder;
  b.manager.renameItem('A', 'Y', 'other', { skipSave: true });
  assert.ok(await b.w.saveTempSectionsPatch(next, { immediate: true }));
  a.w.__consumeCanvasTempStateRealtimeSignal(plain(a.disk['bcs:signal']), 'storage.onChanged');
  await tick();
  a.manager.renameItem('A', 'Z', 'next');
  await a.flush();
  for (const obj of [section, a.disk['bcs:section:A']]) {
    assert.equal(obj.descFontSize, undefined);
    assert.equal(obj.suppressPlaceholder, undefined);
    assert.deepEqual(Array.from(obj.items, n => n.title), ['F', 'other', 'next']);
  }
});

test('FAULT never repair a third version as a torn transfer', async t => {
  const env = await page(t);
  const { area, manager } = env;
  let writes = 0;
  const set = area.set;
  area.set = (payload, cb) => {
    writes++;
    const other = plain(payload['bcs:section:B']);
    other.items[0].title = 'third version';
    return set({ 'bcs:section:B': other }, cb);
  };
  await assert.rejects(manager.moveAcross('A', 'B', ['Y'], null), e => e.transferUncertain === true);
  assert.equal(writes, 1);
  assert.equal(rows(await env.reload()).find(row => row[0] === 'D')[3], 'third version');
});

test('R15 a successful unrelated flush does not acknowledge either of two superseded conflicting edits', async t => {
  const a = await page(t), b = await page(t, a.disk);
  const section = a.manager.getSection('A');
  a.manager.renameItem('A', 'Y', 'my title', { skipSave: true });
  const first = a.w.saveTempSectionsPatch(section);
  a.manager.renameItem('A', 'Z', 'next', { skipSave: true });
  const second = a.w.saveTempSectionsPatch(section);
  b.manager.renameItem('A', 'Y', 'their title');
  await b.flush();
  a.manager.renameItem('B', 'D', 'independent', { skipSave: true });
  assert.ok(await a.w.saveTempSectionsPatch(a.manager.getSection('B'), { immediate: true }));
  assert.equal(await first, null);
  assert.equal(await second, null);
  const saved = rows(await a.reload());
  assert.equal(saved.find(r => r[0] === 'Y')[3], 'their title');
  assert.equal(saved.find(r => r[0] === 'D')[3], 'independent');
  b.manager.renameItem('A', 'Z', 'further edit');
  await b.flush();
  a.w.__consumeCanvasTempStateRealtimeSignal(plain(a.disk['bcs:signal']), 'storage.onChanged');
  await tick();
  assert.equal(a.manager.findItem('A', 'Y').item.title, 'my title');
});

test('R15 conflict draft survives same-tab reload without replacing the committed version', async t => {
  const a = await page(t), b = await page(t, a.disk);
  const id = a.manager.createBookmark('A', 'G', 'unsaved', 'https://example.test/local');
  a.manager.renameItem('A', 'Y', 'mine');
  b.manager.renameItem('A', 'Y', 'theirs');
  await b.flush();
  await a.flush();
  const key = 'canvas:section-conflict-drafts';
  const saved = a.w.sessionStorage.getItem(key);
  assert.ok(saved);
  const after = await page(t, a.disk);
  after.w.sessionStorage.setItem(key, saved);
  after.w.__bindCanvasTempStateRealtimeSync();
  await tick();
  assert.ok(Array.from(after.w.document.querySelectorAll('button')).some(btn => btn.textContent === '下载草稿'));
  const draft = JSON.parse(saved)[0].section;
  assert.equal(rows([draft]).find(r => r[0] === 'Y')[3], 'mine');
  assert.equal(rows([draft]).filter(r => r[0] === id).length, 1);
  assert.equal(after.manager.findItem('A', 'Y').item.title, 'theirs');
});

test('R15 a single debounced signal notifies both edited columns', async t => {
  const a = await page(t), b = await page(t, a.disk);
  a.manager.renameItem('A', 'Y', 'first');
  a.manager.renameItem('B', 'D', 'second');
  await a.flush();
  const signal = plain(a.disk['bcs:signal']);
  assert.deepEqual(signal.sectionIds.slice().sort(), ['A', 'B']);
  b.w.__consumeCanvasTempStateRealtimeSignal(signal, 'storage.onChanged');
  await tick();
  assert.equal(b.manager.findItem('A', 'Y').item.title, 'first');
  assert.equal(b.manager.findItem('B', 'D').item.title, 'second');
});
