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
    else await assert.rejects(move, e => fault === 'denied' ? !e.transferUncertain : e.transferUncertain === true);
    assert.ok(hit);
    assert.deepEqual(owners(state.tempSections, 'Y'), [fault === 'lost-ack' ? 'B' : 'A']);
    // A torn write is simulated only to check acknowledgement. Record the
    // actual persisted state separately from detecting an ambiguous result.
    const disk = owners(await env.reload(), 'Y');
    if (fault.startsWith('partial')) t.diagnostic('probe ' + fault + ' Y=' + JSON.stringify(disk));
    else assert.deepEqual(disk, [fault === 'denied' ? 'A' : 'B']);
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
