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
