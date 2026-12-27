// Run the extension scripts as classic scripts sharing one global lexical environment.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const scripts = ['bookmark_tree_context_menu', 'bookmark_tree_drag_drop', 'pointer_drag',
  'storageBCS/storageBCS_core', 'bookmark_canvas_module', 'canvas_clipboard'].map(file => {
  const name = file + '.js';
  return new vm.Script(fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html', name), 'utf8'),
    { filename: name });
});

const plain = x => JSON.parse(JSON.stringify(x));
let time = 1800000000000;
const tick = () => new Promise(resolve => setImmediate(resolve));
const item = (id, children, sectionId = 'A') => ({
  id, title: id, sectionId, type: children ? 'folder' : 'bookmark', children: children || [],
  url: children ? '' : 'https://example.test/same', dateAdded: 1720000000000,
  note: 'note-' + id, noteColor: 'orange', tags: [{ color: 'red', text: id }], extra: { mark: id }
});

function memory(disk) {
  return {
    get(keys, cb) {
      const data = plain(keys == null ? disk : Object.fromEntries([keys].flat()
        .filter(key => Object.hasOwn(disk, key)).map(key => [key, disk[key]])));
      if (cb) cb(data);
      else return Promise.resolve(data);
    },
    set(data, cb) {
      Object.assign(disk, plain(data));
      if (cb) cb();
      else return Promise.resolve();
    },
    async remove(keys) { for (const key of [keys].flat()) delete disk[key]; }
  };
}

async function page(t, disk = {}) {
  const dom = new JSDOM('<div id="canvasContent"><div id="canvasWorkspace"></div></div>', {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window, ctx = dom.getInternalVMContext();
  t.after(() => w.close());
  const area = memory(disk), alerts = [];
  Object.assign(w, { BroadcastChannel: class { postMessage() {} }, currentLang: 'zh_CN', alert: msg => alerts.push(String(msg)),
    chrome: { runtime: {}, storage: { local: area }, bookmarks: {} } });
  for (const script of scripts) script.runInContext(ctx);
  const evaluate = source => vm.runInContext(source, ctx);
  evaluate(`
    renderTempNode = refreshTempSectionTreeInPlace = applyTempSectionAutoSizeIfNeeded =
      scheduleDormancyUpdate = showPasteButton = hidePasteButton = markCutNode = unmarkCutNode = () => {};
  `);
  await w.CanvasClipboard.init();
  // A deterministic clock makes the order of the two page timestamps explicit.
  w.Date.now = () => ++time;
  const state = w.CanvasModule.CanvasState, manager = w.CanvasModule.temp;
  const reload = async () => plain((await w.__loadCanvasTempStateBundleFromBcs()).state.sections);
  function load(sections) {
    state.tempSections = sections;
    for (const section of sections) w.CanvasProtocolBridge.rememberSectionTree(section);
  }
  if (disk['bcs:canvas']) load(await reload());
  else {
    load([
      { id: 'A', title: 'A', x: 20, y: 10, width: 240, height: 300, items: [item('F', [item('G', [item('leaf')])]), item('Y'), item('Z')] },
      { id: 'B', title: 'B', x: 400, y: 10, width: 240, height: 300, items: [item('D', [], 'B')] }
    ]);
    assert.equal(await w.saveTempNodes({ immediate: true, replaceCanvas: true }), true);
  }
  async function flush() {
    await tick();
    if (evaluate('!!__canvasTempStateBcsWritePending')) await w.__bcsStorageSet({}, { immediate: true });
    await tick();
  }
  return { w, disk, manager, state, area, alerts, evaluate, reload, load, flush,
    first: () => disk['bcs:clipboard-history']?.entries[0] };
}

// Compare the two trees as an ordered list. Do not collapse duplicate IDs into a map.
function rows(sections) {
  const result = [];
  function visit(nodes, section, parent = null) {
    for (const n of nodes) {
      result.push([n.id, section, parent, n.title]);
      visit(n.children || [], section, n.id);
    }
  }
  for (const s of sections) visit(s.items, s.id);
  return result;
}

module.exports = { page, plain, tick, rows, item };
