const { test } = require('node:test');
const assert = require('node:assert/strict');
const { page, rows, plain } = require('./fixture.cjs');

for (const entry of ['move', 'pointer', 'drag', 'cut', 'copy']) {
  test('ENTRY ' + entry + ' · nested subtree', async t => {
    const { manager, state, w, reload, alerts, first } = await page(t);
    if (entry === 'move') await manager.moveAcross('A', 'B', ['G', 'F', 'G'], 'D');
    if (entry === 'pointer') {
      const element = (sectionId, nodeId) =>
        ({ dataset: { treeType: 'temporary', sectionId, nodeId, nodeType: 'folder' } });
      const done = w.performDrop(element('A', 'F'), element('B', 'D'), {});
      assert.equal(typeof done?.then, 'function');
      await done;
    }
    if (entry === 'drag') {
      await w.moveBookmark('F', 'D', true, {
        sourceTreeType: 'temporary', sourceSectionId: 'A', targetTreeType: 'temporary', targetSectionId: 'B'
      });
    }
    if (entry === 'copy' || entry === 'cut') {
      if (entry === 'cut') assert.ok(await w.cutTempNodes('A', ['F', 'G']));
      else await w.CanvasClipboard.addStructured({
        source: 'temporary', action: 'copy', payload: manager.extractPayload('A', ['F'])
      });
      await w.pasteIntoTemp({ sectionId: 'B', nodeId: 'D', isFolder: true });
      assert.equal(first()?.cutState, entry === 'cut' ? 'consumed' : null);
    }
    assert.deepEqual(alerts, []);
    const tree = await reload(), data = rows(tree);
    assert.deepEqual(rows(state.tempSections), data);
    assert.equal(new Set(data.map(r => r[0])).size, entry === 'copy' ? 9 : 6);
    assert.equal(data.length, entry === 'copy' ? 9 : 6);
    const folder = tree.find(s => s.id === 'B').items[0].children[0];
    const child = folder.children[0], leaf = child.children[0];
    assert.equal(leaf.note, 'note-leaf');
    assert.equal(leaf.tags[0].text, 'leaf');
    assert.deepEqual([folder,child,leaf].map(n => n.sectionId), ['B','B','B']);
    assert.deepEqual([folder.parentId,child.parentId,leaf.parentId], ['D',folder.id,child.id]);
    if (entry === 'copy') assert.deepEqual(data.filter(r => r[1] === 'A').map(r => r[0]), ['F','G','leaf','Y','Z']);
    else assert.deepEqual([folder.id,child.id,leaf.id], ['F','G','leaf']);
  });
}

// The reference tree has no persistence, callbacks or UI. Generate choices in
// traversal order so the seed replays even when the application mints new IDs.
function index(tree) {
  const nodes = [], places = [];
  function visit(list, section, ancestors) {
    places.push({ section, list, ancestors, parent: ancestors.at(-1) || null });
    for (const node of list) {
      nodes.push({ section, list, node });
      if (node.type === 'folder') visit(node.children, section, [...ancestors, node.id]);
    }
  }
  for (const s of tree) visit(s.items, s.id, []);
  return { nodes, places };
}

function snapshot(tree) {
  const result = [];
  function visit(list, section, parent) {
    for (const n of list) {
      assert.equal(n.sectionId, section, 'stale sectionId ' + n.id);
      if (n.parentId != null) assert.equal(n.parentId, parent, 'stale parentId ' + n.id);
      result.push([section, parent, n.id, n.type, n.title, n.url, n.note, n.noteColor, n.tags,
        n.dateAdded, n.extra]);
      visit(n.children || [], section, n.id);
    }
  }
  for (const s of tree) visit(s.items, s.id, null);
  return plain(result);
}

for (let seed = 1; seed <= 16; seed++) {
  test('MODEL seed=' + seed + ' · 64 operations', async t => {
    const { w, state, manager, reload, flush, load, alerts, disk } = await page(t);
    const expected = plain(state.tempSections);
    const issued = new Set(index(expected).nodes.map(r => r.node.id));
    let random = seed;
    const choose = list => {
      random = (Math.imul(1664525, random) + 1013904223) >>> 0;
      return list[Math.floor(random / 4294967296 * list.length)];
    };
    for (let step = 0; step < 64; step++) {
      const { nodes, places } = index(expected);
      const { node, section, list } = choose(nodes);
      const dest = choose(places.filter(p => !p.ancestors.includes(node.id)));
      let op = choose(['move', 'cut', 'move', 'remove', 'rename', 'note', 'add', 'folder', 'copy']);
      if (op === 'remove' && node.children.length) op = 'move';
      if (op === 'remove' && nodes.length <= 3) op = 'add';
      const title = 'op-' + step;
      const url = 'https://example.test/same';
      try {
        if (op === 'move' || op === 'cut') {
          if (op === 'move') await manager.moveAcross(section, dest.section, [node.id], dest.parent);
          else {
            assert.ok(await w.cutTempNodes(section, [node.id]));
            await w.pasteIntoTemp({ sectionId: dest.section, nodeId: dest.parent, isFolder: !!dest.parent });
          }
          list.splice(list.indexOf(node), 1);
          dest.list.push(node);
          function relocate(n, parent) {
            n.sectionId = dest.section;
            n.parentId = parent;
            for (const child of n.children) relocate(child, n.id);
          }
          relocate(node, dest.parent);
        } else if (op === 'remove') {
          manager.removeItems(section, [node.id]);
          list.splice(list.indexOf(node), 1);
        } else if (op === 'rename') {
          manager.renameItem(section, node.id, title);
          node.title = title;
        } else if (op === 'note') {
          manager.setNote(section, node.id, title, { noteColor: 'orange' });
          Object.assign(node, { note: title, noteColor: 'orange' });
        } else {
          const folder = op === 'folder';
          const payload = { type: folder ? 'folder' : 'bookmark', title, url: folder ? '' : url, children: [] };
          let id;
          if (op === 'copy') {
            const source = choose(nodes.filter(x => x.node.type === 'bookmark'));
            if (source) {
              Object.assign(payload, { title: source.node.title, url: source.node.url, note: source.node.note,
                noteColor: source.node.noteColor, tags: source.node.tags });
            }
            const copied = source ? manager.extractPayload(source.section, [source.node.id]) : [plain(payload)];
            id = manager.insertFromPayload(dest.section, dest.parent, copied)[0].id;
          } else {
            id = folder ? manager.createFolder(dest.section, dest.parent, title) :
              manager.createBookmark(dest.section, dest.parent, title, url);
          }
          assert.ok(id && !issued.has(id), 'ID collision or missing ID');
          issued.add(id);
          dest.list.push({ ...payload, sectionId: dest.section, id });
        }
        await flush();
        const restored = await reload();
        const model = snapshot(expected);
        assert.deepEqual(alerts, []);
        assert.deepEqual(snapshot(state.tempSections), model, 'live');
        assert.deepEqual(snapshot(['A','B'].map(k => disk['bcs:section:' + k])), model, 'storage');
        assert.deepEqual(snapshot(restored), model, 'reload');
        if (step % 8 === 7) load(restored);
      } catch (error) {
        throw Error('seed=' + seed + ' step=' + (step + 1) + ' op=' + op + ' ' + section + ' → ' + dest.section +
          ': ' + error.message.slice(0, 800), { cause: error });
      }
    }
  });
}
