const { test } = require('node:test');
const assert = require('node:assert/strict');
const { page, plain, rows } = require('./fixture.cjs');

// Two native folders and a movable folder/bookmark. Mutations affect this tree
// only. The extension's normal create/remove helpers and BCS codec stay in use.
async function native(t) {
  const env = await page(t);
  const { w } = env;
  const db = new Map([
    ['0', { id: '0', title: '' }],
    ['1', { id: '1', title: 'bar', parentId: '0' }],
    ['2', { id: '2', title: 'other', parentId: '0' }],
    ['7', { id: '7', title: 'source', parentId: '1' }],
    ['8', { id: '8', title: 'native', parentId: '1', url: 'https://example.test/native' }]
  ]);
  let next = 100;
  const children = id => Array.from(db.values()).filter(n => n.parentId === id);
  const tree = node => node.url ? plain(node) : { ...node, children: children(node.id).map(tree) };
  const api = w.chrome.bookmarks;
  Object.assign(api, {
    async getTree() { return [tree(db.get('0'))]; },
    get(ids, cb) {
      const result = plain([ids].flat().map(id => db.get(id)).filter(Boolean));
      return cb ? cb(result) : Promise.resolve(result);
    },
    async getChildren(id) { return plain(children(id)); },
    async getSubTree(id) {
      if (!db.has(id)) throw Error('No such bookmark');
      return [tree(db.get(id))];
    },
    async create(data) {
      assert.ok(db.has(data.parentId));
      const id = String(next++);
      db.set(id, { ...plain(data), id });
      return plain(db.get(id));
    },
    async move(id, target) {
      Object.assign(db.get(id), target);
      return plain(db.get(id));
    },
    async remove(id) {
      if (children(id).length) throw Error('Folder not empty');
      db.delete(id);
    },
    async removeTree(id) {
      for (const child of children(id)) await api.removeTree(child.id);
      db.delete(id);
    }
  });
  const sync = () => w.__migratePermanentMainContentFromChromeTree();
  assert.ok(await sync());
  const records = () => Object.keys(env.disk).filter(k => k.startsWith('canvas:pending-permanent:'));
  return { ...env, db, api, children, sync, records };
}

for (const phase of ['normal', 'before-paste', 'before-recheck', 'target-check', 'rename-at-target-check']) {
  test('R2 permanent to temp · ' + phase, async t => {
    const { w, db, first, area, sync, reload, alerts, disk } = await native(t);
    assert.ok(await w.cutPermanentRoots(['7']));
    let changed = false;
    function change() {
      changed = true;
      if (phase === 'rename-at-target-check') db.get('7').title = 'updated';
      else db.set('9', { id: '9', title: 'new', parentId: '7', url: 'https://example.test/new' });
    }
    if (phase === 'before-paste') { change(); await sync(); }
    const get = area.get;
    area.get = (keys, cb) => {
      if (!changed && disk['bcs:section:B'].items.length === 2) {
        if (phase === 'before-recheck' && keys?.includes('bcs:perm:main')) change();
        if (phase.endsWith('target-check') && keys?.includes('bcs:canvas')) change();
      }
      return get(keys, cb);
    };
    await w.pasteIntoTemp({ sectionId: 'B' });
    const persisted = (await reload()).find(s => s.id === 'B').items.at(-1);
    const info = JSON.stringify({ native: db.has('7'), title: persisted.title,
      children: persisted.children.map(n => n.title), state: first()?.cutState, alerts });
    assert.equal(changed, phase !== 'normal');
    if (phase === 'normal' || phase === 'before-paste') {
      assert.equal(first()?.cutState, 'consumed', info);
      assert.equal(db.has('7'), false, info);
      assert.equal(persisted.title, 'source');
      if (changed) assert.equal(persisted.children[0]?.title, 'new', info);
    } else {
      const copied = phase.startsWith('rename') ? persisted.title === 'updated' :
        persisted.children.some(n => n.title === 'new' && n.url === 'https://example.test/new');
      if (!copied) {
        assert.ok(db.has('7') && (phase.startsWith('rename') || db.has('9')), info);
        assert.notEqual(first()?.cutState, 'consumed', info);
        assert.ok(alerts.length, info);
      }
    }
  });
}

for (const phase of ['normal', 'before-first', 'before-second', 'after-last', 'change-title']) {
  test('R3 temp to permanent · ' + phase, async t => {
    const { w, api, first, db, children, alerts, reload, records } = await native(t);
    assert.ok(await w.cutTempNodes('A', ['Y', 'Z']));
    const read = api.getSubTree;
    let hit = false;
    api.getSubTree = async id => {
      const title = db.get(id)?.title;
      const change = () => {
        const y = children('2').find(n => n.title === 'Y');
        if (!y) throw Error('No permanent Y');
        hit = true;
        if (phase === 'change-title') y.title = 'updated';
        else db.delete(y.id);
      };
      if (!hit && ((phase === 'before-first' && title === 'Y') ||
        (['before-second', 'change-title'].includes(phase) && title === 'Z'))) change();
      const result = await read(id);
      if (!hit && phase === 'after-last' && title === 'Z') change();
      return result;
    };
    await w.pasteBookmark('2', true, 'inside');
    const permanent = children('2').map(n => n.title);
    const temporary = rows(await reload()).map(r => r[0]);
    const info = JSON.stringify({ temporary, permanent, state: first()?.cutState, records: records(), alerts });
    assert.equal(hit, phase !== 'normal', info);
    if (phase === 'normal') {
      assert.equal(first()?.cutState, 'consumed', info);
      assert.deepEqual(permanent, ['Y', 'Z']);
      assert.ok(!temporary.includes('Y') && !temporary.includes('Z'));
      assert.equal(records().length, 0);
    } else {
      assert.ok(temporary.includes('Y'), info);
      assert.notEqual(first()?.cutState, 'consumed', info);
      assert.ok(records().length && alerts.length, info);
    }
  });
}

for (const conflict of ['none', 'stale', 'pending']) {
  test('R6 mixed drag · ' + conflict, async t => {
    const { w, db, disk, evaluate, alerts, children, reload } = await native(t);
    if (conflict === 'stale') disk['bcs:section:A'].items[1].title = 'remote';
    if (conflict === 'pending') disk['canvas:pending-permanent:["Y"]'] = { id: '7', parentId: '1' };
    evaluate(`
      selectMode = true;
      selectedNodes = new Set(['8','Y']);
      selectedNodeMeta = new Map([['8',{treeType:'permanent'}],['Y',{treeType:'temporary',sectionId:'A'}]]);
    `);
    await w.moveBookmark('Y', '2', true, {
      sourceTreeType: 'temporary', sourceSectionId: 'A', targetTreeType: 'permanent'
    });
    const info = JSON.stringify({ nativeParent: db.get('8').parentId, alerts });
    assert.equal(db.get('8').parentId, conflict === 'none' ? '2' : '1', info);
    assert.equal(children('2').filter(n => n.title === 'Y').length, conflict === 'none' ? 1 : 0, info);
    assert.equal(rows(await reload()).some(r => r[0] === 'Y'), conflict !== 'none');
    assert.equal(Boolean(alerts.length), conflict !== 'none', info);
  });
}

for (const retry of ['F', 'G', 'Y']) {
  test('R8 failed child creation · retry ' + retry, async t => {
    const { api, w, manager, db, records, reload } = await native(t);
    const move = id => w.moveTempToPermanent(manager.snapshotTransfer([{ sectionId: 'A', id }]), '2');
    const create = api.create;
    api.create = data => {
      if (data.title === 'leaf') throw Error('injected quota');
      return create(data);
    };
    await assert.rejects(move('F'), /injected quota/);
    const count = name => Array.from(db.values()).filter(n => n.title === name).length;
    assert.equal(count('G'), 1);
    assert.ok(records().length);
    api.create = create;
    let error;
    try { await move(retry); } catch (e) { error = e; }
    if (retry === 'Y') {
      assert.ifError(error);
      assert.equal(count('Y'), 1);
    }
    const info = JSON.stringify(Array.from(db.values()).map(n => [n.title,n.parentId]));
    assert.equal(count('F'), 1, info);
    assert.equal(count('G'), 1, info);
    const leaves = count('leaf') + rows(await reload()).filter(r => r[0] === 'leaf').length;
    assert.equal(leaves, 1, info);
  });
}

test('R2 a child arriving at native removal survives with its folder', async t => {
  const { w, db, api, first, alerts } = await native(t);
  const remove = api.remove;
  let hit = false;
  api.remove = async id => {
    if (id === '7') {
      hit = true;
      db.set('9', { id: '9', parentId: id, title: 'late', url: 'https://example.test/late' });
    }
    return remove(id);
  };
  assert.ok(await w.cutPermanentRoots(['7']));
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.ok(hit && db.has('7') && db.has('9'));
  assert.notEqual(first()?.cutState, 'consumed');
  assert.ok(alerts.length);
});

for (const phase of ['final-read', 'source-write', 'unrelated']) {
  test('R3 native removal event during ' + phase, async t => {
    const { w, db, api, area, records, reload, first, alerts } = await native(t);
    const listeners = new Set();
    api.onRemoved = {
      addListener: fn => listeners.add(fn),
      removeListener: fn => listeners.delete(fn)
    };
    let hits = 0;
    const remove = () => {
      const id = phase === 'unrelated' ? '8' : '100';
      hits++;
      assert.ok(db.delete(id));
      for (const fn of listeners) fn(id);
    };
    const get = api.get, set = area.set;
    api.get = async ids => {
      const result = await get(ids);
      if (phase === 'final-read' && Array.isArray(ids) && ids.includes('100')) remove();
      return result;
    };
    area.set = (changes, cb) => {
      if (phase === 'final-read' || hits || !changes['bcs:section:A']) return set(changes, cb);
      return set(changes, () => { remove(); cb(); });
    };
    assert.ok(await w.cutTempNodes('A', ['Y', 'Z']));
    await w.pasteBookmark('2', true, 'inside');
    assert.equal(hits, 1);
    assert.equal(listeners.size, 0);
    const conflict = phase !== 'unrelated';
    const ids = rows(await reload()).map(row => row[0]);
    for (const id of ['Y','Z']) assert.equal(ids.includes(id), conflict);
    assert.equal(first()?.cutState === 'consumed', !conflict);
    assert.equal(records().length > 0, conflict);
    assert.equal(alerts.length > 0, conflict);
  });
}

test('R6 a later conflict reports which permanent item moved', async t => {
  const { w, api, evaluate, disk, alerts, db, children } = await native(t);
  const move = api.move;
  api.move = async (id, target) => {
    const result = await move(id, target);
    disk['bcs:section:A'].items[1].title = 'changed';
    return result;
  };
  evaluate(`
    selectMode = true;
    selectedNodes = new Set(['8','Y']);
    selectedNodeMeta = new Map([['8',{treeType:'permanent'}],['Y',{treeType:'temporary',sectionId:'A'}]]);
  `);
  await w.moveBookmark('Y', '2', true, {
    sourceTreeType:'temporary', sourceSectionId:'A', targetTreeType:'permanent'
  });
  assert.equal(db.get('8').parentId, '2');
  assert.equal(children('2').length, 1);
  assert.equal(disk['bcs:section:A'].items[1].title, 'changed');
  assert.match(alerts.at(-1), /已移动.*8/);
});

test('R8 a child remains protected when both copies change parents', async t => {
  const { w, api, manager, db, records } = await native(t);
  const move = (sectionId, id) => w.moveTempToPermanent(manager.snapshotTransfer([{ sectionId, id }]), '2');
  const create = api.create;
  api.create = data => {
    if (data.title === 'leaf') throw Error('quota');
    return create(data);
  };
  await assert.rejects(move('A', 'F'), /quota/);
  api.create = create;
  await manager.moveAcross('A', 'B', ['G'], null);
  await api.move('101', { parentId:'1' });
  await api.remove('100');
  await assert.rejects(move('B', 'G'), /重复创建/);
  assert.ok(db.has('101') && records().length);
  await api.remove('101');
  await move('B', 'G');
  assert.equal([...db.values()].filter(n => n.title === 'G').length, 1);
  assert.equal(records().some(key => key.includes('"G"') || key.includes('"leaf"')), false);
});

for (const change of ['note', 'color', 'tags', 'unrelated']) {
  test('R10 change permanent ' + change + ' between two native removals', async t => {
    const { w, api, db, disk, sync, alerts, first } = await native(t);
    for (const id of ['9', '10']) {
      db.set(id, { id, title: 'child-' + id, parentId: '7', url: 'https://example.test/' + id });
    }
    await sync();
    const other = await page(t, disk);
    const bridge = other.w.CanvasProtocolBridge;
    if (change === 'color') assert.ok(await bridge.writePermanentNodeNoteMeta('10', 'old', 'red'));
    const remove = api.remove;
    let wrote = false;
    api.remove = async id => {
      await remove(id);
      if (id !== '9') return;
      const result = change === 'tags'
        ? await bridge.writePermanentNodeTags('10', [{ color: 'blue', text: 'late' }])
        : await bridge.writePermanentNodeNoteMeta(change === 'unrelated' ? '8' : '10',
            change === 'color' ? 'old' : 'late', 'blue');
      wrote = !!result;
    };
    await w.cutPermanentRoots(['7']);
    await w.pasteIntoTemp({ sectionId: 'B' });
    assert.ok(wrote);
    const conflict = change !== 'unrelated';
    assert.equal(db.has('10'), conflict);
    assert.equal(db.has('7'), conflict);
    assert.equal(first().cutState, conflict ? 'claimed' : 'consumed');
    assert.equal(alerts.length > 0, conflict);
  });
}

test('R11 reject both tag APIs on departing nodes before mutating them', async t => {
  const { w, area, manager, first, reload } = await native(t);
  const set = area.set;
  let hit = false, problem;
  area.set = (data, cb) => {
    if (hit || !data['bcs:section:A']) return set(data, cb);
    return set(data, () => {
      hit = true;
      try {
        assert.throws(() => w.toggleTempItemTag('A', 'F', { color: 'blue', text: 'late' }), /移动/);
        assert.throws(() => w.setTempItemTags('A', 'leaf', [], { skipSave: true }), /移动/);
        assert.equal(manager.findItem('A', 'leaf').item.tags.length, 1);
        assert.equal(manager.findItem('A', 'F').item.tags.length, 1);
      } catch (e) { problem = e; }
      cb();
    });
  };
  await w.cutTempNodes('A', ['F']);
  await w.pasteBookmark('2', true, 'inside');
  assert.ifError(problem);
  assert.ok(hit);
  assert.equal(first().cutState, 'consumed');
  assert.ok(!rows(await reload()).some(r => r[0] === 'F'));
});

test('R12 interrupt during the next creation before any finally block runs', async t => {
  const { w, api, manager, disk, db } = await native(t);
  const create = api.create;
  let entered;
  const paused = new Promise(resolve => { entered = resolve; });
  api.create = data => {
    if (data.title !== 'leaf') return create(data);
    entered();
    return new Promise(() => {});
  };
  const move = w.moveTempToPermanent(manager.snapshotTransfer([{ sectionId: 'A', id: 'F' }]), '2');
  await Promise.race([paused, move.then(() => assert.fail('Did not pause during creation'))]);
  assert.equal(disk['canvas:pending-permanent:["G"]']?.id, '101');
  assert.equal(disk['canvas:pending-permanent:["leaf"]']?.id, null);
  const other = await page(t, disk);
  Object.assign(other.w.chrome.bookmarks, api, { create });
  await api.move('101', { parentId: '1' });
  await api.remove('100');
  await other.manager.moveAcross('A', 'B', ['G'], null);
  const snapshot = other.manager.snapshotTransfer([{ sectionId: 'B', id: 'G' }]);
  await assert.rejects(other.w.moveTempToPermanent(snapshot, '2'), /重复创建/);
  assert.equal([...db.values()].filter(n => n.title === 'G').length, 1);
});

// Chromium resolves a move index in the pre-removal list. The simple Map
// fixture used for existence checks does not model sibling positions.
for (const action of ['cut', 'drag', 'single']) {
  for (const [selection, target, position, expected] of action === 'single' ? [
    ['X', 'Y', 'before', 'XYZDE'],
    ['X', 'D', 'before', 'YZXDE'],
    ['Y', 'E', 'after', 'XZDEY'],
    ['E', 'X', 'after', 'XEYZD']
  ] : [
    ['XY', 'D', 'before', 'ZXYDE'],
    ['DE', 'X', 'after', 'XDEYZ'],
    ['XE', 'Z', 'after', 'YZXED'],
    ['YZ', 'E', 'after', 'XDEYZ']
  ]) {
    test('R13 ' + action + ' ' + selection + ' ' + position + ' ' + target, async t => {
      const { w, db, api, sync, evaluate, alerts } = await native(t);
      const idFor = name => String(20 + 'XYZDE'.indexOf(name));
      const order = [...'XYZDE'].map(idFor);
      for (const [index, title] of [...'XYZDE'].entries()) {
        const id = idFor(title);
        db.set(id, { id, parentId: '2', title, index, url: 'https://example.test/' + title });
      }
      await sync();
      const children = api.getChildren;
      api.getChildren = async id => id === '2' ? plain(order.map(key => db.get(key))) : children(id);
      api.move = async (id, { parentId, index }) => {
        assert.equal(parentId, '2');
        const old = order.indexOf(id);
        order.splice(old, 1);
        order.splice(old < index ? index - 1 : index, 0, id);
        order.forEach((key, i) => { db.get(key).index = i; });
        return plain(db.get(id));
      };
      const ids = [...selection].map(idFor);
      if (action === 'cut') {
        assert.ok(await w.cutPermanentRoots(ids));
        await w.pasteBookmark(idFor(target), false, position);
      } else if (action === 'single') {
        await w.moveBookmark(ids[0], idFor(target), false, { position });
      } else {
        w.batchIds = ids;
        evaluate(`selectMode = true;
          selectedNodes = new Set(batchIds);
          selectedNodeMeta = new Map(batchIds.map(id => [id, { treeType: 'permanent' }]));`);
        await w.moveBookmark(ids[0], idFor(target), false, { position });
      }
      assert.deepEqual(alerts, []);
      assert.deepEqual(order, [...expected].map(idFor));
      const stored = await w.CanvasProtocolBridge.readPermanentMainContentFromBcs();
      const folder = stored.tree.children.find(n => n.id === '2');
      assert.equal(folder.children.map(n => n.title).join(''), expected);
    });
  }
}

for (const id of ['7', '8']) {
  test('R16 note write during last getSubTree for ' + id, async t => {
    const { w, api, db, disk, first, alerts, reload } = await native(t);
    const other = await page(t, disk);
    assert.ok(await w.cutPermanentRoots([id]));
    const get = api.getSubTree;
    let reads = 0, updated = false;
    api.getSubTree = async key => {
      if (key === id && ++reads === 3) {
        updated = !!await other.w.CanvasProtocolBridge.writePermanentNodeNoteMeta(key, 'late', 'blue');
      }
      return get(key);
    };
    await w.pasteIntoTemp({ sectionId: 'B' });
    assert.ok(updated && db.has(id) && alerts.length);
    assert.notEqual(first().cutState, 'consumed');
    const copy = (await reload()).find(s => s.id === 'B').items.at(-1);
    assert.equal(copy.title, db.get(id).title);
  });
}

for (const phase of ['native-read', 'storage-write']) {
  test('R16 target note cleared during ' + phase, async t => {
    const { w, api, area, disk, first, alerts, reload, records } = await native(t);
    const other = await page(t, disk);
    assert.ok(await w.cutTempNodes('A', ['Y']));
    const get = api.get, set = area.set;
    let updated = false;
    const clear = async () => {
      updated = !!await other.w.CanvasProtocolBridge.writePermanentNodeNoteMeta('100', '', 'orange');
    };
    api.get = async ids => {
      if (phase === 'native-read' && Array.isArray(ids) && ids.includes('100')) await clear();
      return get(ids);
    };
    area.set = (data, cb) => {
      if (phase !== 'storage-write' || !data['bcs:section:A'] || updated) return set(data, cb);
      return set(data, () => clear().then(cb));
    };
    await w.pasteBookmark('2', true, 'inside');
    assert.ok(updated && alerts.length && records().length);
    assert.notEqual(first().cutState, 'consumed');
    assert.deepEqual(rows(await reload()).filter(r => r[0] === 'Y').map(r => r[1]), ['A']);
  });
}

for (const retry of ['7', '10']) {
  test('R16 partial deletion then fresh cut of ' + retry, async t => {
    const { w, db, disk, api, sync, alerts, first, reload } = await native(t);
    for (const id of ['9', '10']) db.set(id, { id, parentId: '7', title: 'child-' + id, url: 'https://example.test/' + id });
    assert.ok(await sync());
    const other = await page(t, disk), remove = api.remove;
    api.remove = async id => {
      await remove(id);
      if (id === '9') await other.w.CanvasProtocolBridge.writePermanentNodeNoteMeta('10', 'late', 'blue');
    };
    assert.ok(await w.cutPermanentRoots(['7']));
    await w.pasteIntoTemp({ sectionId: 'B' });
    assert.equal(first().cutState, 'claimed');
    assert.ok(!db.has('9') && db.has('10') && db.has('7'));
    api.remove = remove;
    assert.ok(await w.cutPermanentRoots([retry]));
    await w.pasteIntoTemp({ sectionId: 'A' });
    assert.ok(db.has('10') && alerts.length >= 2);
    assert.equal(rows(await reload()).filter(r => r[3] === 'child-10').length, 1);
  });
}

test('R16 surviving source follows a moved copy until explicit removal of the temporary copy', async t => {
  const { w, manager, db, api, disk, first, reload } = await native(t);
  const remove = api.remove;
  api.remove = async () => { throw Error('simulated denial'); };
  assert.ok(await w.cutPermanentRoots(['8']));
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'claimed');
  const id = (await reload()).find(s => s.id === 'B').items.at(-1).id;
  api.remove = remove;
  await manager.moveAcross('B', 'A', [id], 'G');
  assert.ok(await w.cutPermanentRoots(['8']));
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.ok(db.has('8'));
  assert.equal(rows(await reload()).filter(r => r[3] === 'native').length, 1);
  manager.removeItems('A', [id]);
  await w.__bcsStorageSet({}, { immediate: true });
  assert.ok(await w.cutPermanentRoots(['8']));
  await w.pasteIntoTemp({ sectionId: 'B' });
  assert.equal(first().cutState, 'consumed');
  assert.ok(!db.has('8'));
  assert.equal(rows(await reload()).filter(r => r[3] === 'native').length, 1);
  assert.equal(Object.keys(disk).filter(key => key.startsWith('canvas:pending-temporary:')).length, 0);
});
