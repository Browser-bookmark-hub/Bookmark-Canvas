const assert = require('node:assert/strict');
const { beforeEach, afterEach, test } = require('node:test');
const loadCanvasRuntime = require('./helpers/load-canvas-runtime.cjs');

let runtime;
let engine;
let instances;
beforeEach(() => {
  runtime = loadCanvasRuntime();
  engine = runtime.window.CanvasTiptapEngine;
  instances = [];
});
afterEach(() => {
  instances.forEach(instance => instance.destroy());
  runtime.close();
});
function create(source) {
  const container = runtime.window.document.createElement('div');
  runtime.window.document.body.append(container);
  const instance = engine.create(container, { initialMarkdown: source });
  instances.push(instance);
  return instance;
}
function tableNodes(instance) {
  const found = [];
  instance.rawEditor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'canvasMarkdownTable') found.push({ node, pos });
    return true;
  });
  return found;
}

const SIMPLE = '| 名字 | 年龄 |\n| --- | ---: |\n| 张三 | 18 |\n| 李四 | 20 |';

test('pipe table parses into a single text-table node with verbatim source', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].node.textContent, SIMPLE);
  // 不存在结构化表格节点
  let hasStructured = false;
  instance.rawEditor.state.doc.descendants((node) => {
    if (node.type.name === 'table') hasStructured = true;
    return true;
  });
  assert.equal(hasStructured, false);
});

test('markdown serialization round-trips table source byte-for-byte', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.insertContent({ type: 'text', text: '编辑触发' });
  const markdown = instance.rawEditor.storage.markdown.getMarkdown();
  assert.ok(markdown.includes(SIMPLE), markdown);
  // 重载后节点文本一致
  const reloaded = create(`前文\n\n${SIMPLE}\n\n后文`);
  assert.equal(tableNodes(reloaded)[0].node.textContent, SIMPLE);
});

test('single-column pipe table is recognized (regression: closed loop)', () => {
  const single = '| 唯一列 |\n| --- |\n| a |\n| b |';
  const instance = create(single);
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].node.textContent, single);
});

test('escaped pipes inside cells survive verbatim', () => {
  const src = '| a \\| b | c |\n| --- | --- |\n| 1 | 2 |';
  const instance = create(src);
  assert.equal(tableNodes(instance)[0].node.textContent, src);
});

test('tables inside fenced code blocks are NOT converted to table nodes', () => {
  const src = '```\n| not | a table |\n| --- | --- |\n```';
  const instance = create(src);
  assert.equal(tableNodes(instance).length, 0);
});

test('live preview hides source and renders table when selection is outside', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  // 光标在文档开头（表格外）
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview, 'preview widget should render');
  assert.ok(preview.querySelector('table'), 'preview should contain a table element');
  const hidden = instance.rawEditor.view.dom.querySelector('.canvas-md-table-source-hidden');
  assert.ok(hidden, 'source should be hidden');
});

test('live preview disappears when cursor enters table source', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  const { pos, node } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + 2).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.equal(preview, null);
  const hidden = instance.rawEditor.view.dom.querySelector('.canvas-md-table-source-hidden');
  assert.equal(hidden, null);
});

test('preview renders header alignment and row cells', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const previewTable = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview table');
  assert.ok(previewTable);
  const ths = previewTable.querySelectorAll('th');
  assert.equal(ths.length, 2);
  assert.equal(ths[1].style.textAlign, 'right');
  const rows = previewTable.querySelectorAll('tbody tr');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].children[0].textContent, '张三');
});

test('editing table source (adding a row as text) serializes correctly', () => {
  const instance = create(SIMPLE);
  const { pos, node } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + node.nodeSize - 1).insertContent('\n| 王五 | 22 |').run();
  const markdown = instance.rawEditor.storage.markdown.getMarkdown();
  assert.ok(markdown.includes('| 王五 | 22 |'), markdown);
});

test('insertTable command inserts a pipe-table template node', () => {
  const instance = create('');
  instance.insertTable({ rows: 3, cols: 2 });
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  const text = tables[0].node.textContent;
  assert.ok(text.includes('---'));
  assert.equal(text.split('\n').length, 4);
});

test('copied table selection is plain pipe text (legacy getClipboardSelectionPayload removed)', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  assert.equal(typeof instance.getClipboardSelectionPayload, 'undefined');
  assert.equal(typeof instance.getTableMarkdownByPos, 'undefined');
});

test('multiple tables in one document each become independent nodes', () => {
  const src = `${SIMPLE}\n\n中间文字\n\n${SIMPLE}`;
  const instance = create(src);
  assert.equal(tableNodes(instance).length, 2);
});

test('inline markdown in cells renders in preview but source stays verbatim', () => {
  const src = '| **粗体** | [链接](https://a.com) |\n| --- | --- |\n| `code` | 普通 |';
  const instance = create(`前文\n\n${src}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const previewTable = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview table');
  assert.ok(previewTable.querySelector('strong'), 'bold should render in preview');
  assert.ok(previewTable.querySelector('a[href]'), 'link should render in preview');
  assert.equal(tableNodes(instance)[0].node.textContent, src);
});

test('preview wrapper exposes data-canvas-md-table and mermaid-style edit-source contract', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview);
  assert.equal(preview.hasAttribute('data-canvas-md-table'), true);
  assert.equal(typeof preview.__mermaidEditSource, 'function');
});

test('first click selects with toolbar, second click enters source', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview);
  // 第一次点击：选中态 + 三键工具栏
  preview.dispatchEvent(new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(preview.classList.contains('pele-selected'), true);
  assert.ok(preview.querySelector('.pele-diagram-toolbar'), 'toolbar should appear');
  assert.equal(preview.querySelectorAll('.pele-diagram-toolbar-btn').length, 3);
  // 光标仍在表格外（未进源码）
  assert.notEqual(instance.rawEditor.state.selection.$from.parent.type.name, 'canvasMarkdownTable');
  // 第二次点击：进入源码
  preview.dispatchEvent(new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(instance.rawEditor.state.selection.$from.parent.type.name, 'canvasMarkdownTable');
});

test('moving the cursor or typing deselects the table (mermaid-aligned semantics)', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  preview.dispatchEvent(new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(preview.classList.contains('pele-selected'), true);
  // 对齐 Mermaid：任何移动光标/输入的事务都说明用户已转向别处，取消选中
  instance.rawEditor.chain().focus().setTextSelection(1).insertContent('x').run();
  const after = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview.pele-selected');
  assert.equal(after, null);
});

test('clicking a body cell enters source positioned on the matching source line', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  // 点击第二行 body（李四）第一个单元格
  const cell = preview.querySelectorAll('tbody tr')[1].children[0];
  cell.dispatchEvent(new runtime.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  // 已选中状态下再点才进入；先补一次点击模拟双击路径
  cell.dispatchEvent(new runtime.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'canvasMarkdownTable');
  const srcText = sel.$from.parent.textContent;
  const liStart = srcText.indexOf('| 李四');
  const liEnd = srcText.indexOf('\n', liStart);
  assert.ok(sel.$from.parentOffset >= liStart && sel.$from.parentOffset <= (liEnd < 0 ? srcText.length : liEnd),
    `caret ${sel.$from.parentOffset} should be within 李四 line [${liStart}, ${liEnd}]`);
});

const pressKey = (instance, key) => {
  const evt = new runtime.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  instance.rawEditor.view.dom.dispatchEvent(evt);
  return evt;
};

test('Enter inside table source inserts newline without splitting the table node', () => {
  const instance = create(SIMPLE);
  const { pos, node } = tableNodes(instance)[0];
  // 光标放到第一行末尾
  instance.rawEditor.chain().focus().setTextSelection(pos + 10).run();
  pressKey(instance, 'Enter');
  // 表格节点仍只有一个（未被拆分）
  assert.equal(tableNodes(instance).length, 1);
  const markdown = instance.rawEditor.storage.markdown.getMarkdown();
  assert.ok(markdown.includes('---'), markdown);
});

test('ArrowDown at end of last line exits to a new paragraph below when table is last node', () => {
  const instance = create(`前文\n\n${SIMPLE}`);
  const { pos, node } = tableNodes(instance)[0];
  // 光标移到表格内容最末尾
  instance.rawEditor.chain().focus().setTextSelection(pos + node.nodeSize - 1).run();
  pressKey(instance, 'ArrowDown');
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'paragraph');
  // 表格节点仍然存在且完整
  assert.equal(tableNodes(instance).length, 1);
  const last = instance.rawEditor.state.doc.lastChild;
  assert.equal(last.type.name, 'paragraph');
});

test('ArrowDown at end of last line moves to the node below when one exists', () => {
  const instance = create(`${SIMPLE}\n\n后文`);
  const { pos, node } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + node.nodeSize - 1).run();
  pressKey(instance, 'ArrowDown');
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'paragraph');
  assert.equal(sel.$from.parent.textContent, '后文');
});

test('ArrowUp at start of first line inserts a paragraph above when table is first node', () => {
  const instance = create(`${SIMPLE}\n\n后文`);
  const { pos } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + 1).run();
  pressKey(instance, 'ArrowUp');
  const first = instance.rawEditor.state.doc.firstChild;
  assert.equal(first.type.name, 'paragraph');
  assert.equal(tableNodes(instance).length, 1);
});

test('triple Enter at end exits the table source', () => {
  const instance = create(`前文\n\n${SIMPLE}`);
  const { pos, node } = tableNodes(instance)[0];
  // 在末尾加两个空行后把光标放在最后
  instance.rawEditor.chain().focus().setTextSelection(pos + node.nodeSize - 1).insertContent({ type: 'text', text: '\n\n' }).run();
  const endPos = instance.rawEditor.state.selection.from;
  assert.ok(endPos > 0);
  pressKey(instance, 'Enter');
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'paragraph');
});

test('Enter in the middle of a row never splits it: inserts empty row below with same column count', () => {
  const instance = create(`前文\n\n${SIMPLE}`);
  const { pos } = tableNodes(instance)[0];
  // 光标放到「| 张三 | 18 |」行中间（"张三"内部）
  const srcText = tableNodes(instance)[0].node.textContent;
  const rowStart = srcText.indexOf('| 张三');
  const midOffset = rowStart + 4;
  instance.rawEditor.chain().focus().setTextSelection(pos + 1 + midOffset).run();
  pressKey(instance, 'Enter');
  // 表格仍是一个节点，且原行完好未被劈开
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  const text = tables[0].node.textContent;
  assert.ok(text.includes('| 张三 | 18 |'), `original row intact, got: ${text}`);
  // 张三行下方应插入同列数（2列）空行
  const lines = text.split('\n');
  const rowIdx = lines.findIndex(l => l.includes('张三'));
  const inserted = lines[rowIdx + 1];
  assert.ok(inserted, 'a new line exists below');
  assert.ok(/^\|\s*\|\s*\|\s*$/.test(inserted), `inserted row is an empty 2-col pipe row, got: ${inserted}`);
  // 原表的其余行都还在
  assert.ok(text.includes('| 李四 | 20 |'), 'following rows intact');
  // 光标落在新行第一个单元格内
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'canvasMarkdownTable');
  const newLineStart = text.indexOf(inserted);
  assert.ok(sel.$from.parentOffset >= newLineStart && sel.$from.parentOffset <= newLineStart + inserted.length,
    `caret inside new row [${newLineStart}, ${newLineStart + inserted.length}], got ${sel.$from.parentOffset}`);
});

test('Enter on header row inserts data row after the delimiter line (not between header and delimiter)', () => {
  const instance = create(`前文\n\n${SIMPLE}`);
  const { pos } = tableNodes(instance)[0];
  // 光标放第一行（表头）
  instance.rawEditor.chain().focus().setTextSelection(pos + 3).run();
  pressKey(instance, 'Enter');
  const text = tableNodes(instance)[0].node.textContent;
  const lines = text.split('\n');
  assert.equal(lines[0], '| 名字 | 年龄 |', 'header intact');
  assert.equal(lines[1], '| --- | ---: |', 'delimiter still second');
  assert.ok(/^\|\s*\|\s*\|\s*$/.test(lines[2]), `empty row inserted after delimiter, got: ${lines[2]}`);
  assert.equal(lines[3], '| 张三 | 18 |', 'data rows shifted down');
});

test('Enter on a fully empty pipe row deletes it and exits the table', () => {
  const instance = create(`前文\n\n${SIMPLE}`);
  const { pos, node } = tableNodes(instance)[0];
  // 末行末尾按 Enter 先造出一个空行（光标会落进去）
  instance.rawEditor.chain().focus().setTextSelection(pos + node.nodeSize - 1).run();
  pressKey(instance, 'Enter');
  let text = tableNodes(instance)[0].node.textContent;
  assert.ok(/\|\s*\|\s*\|\s*$/.test(text.split('\n').pop()), 'empty template row inserted');
  // 再按 Enter：空行被删除并跳出表格
  pressKey(instance, 'Enter');
  const sel = instance.rawEditor.state.selection;
  assert.equal(sel.$from.parent.type.name, 'paragraph');
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  assert.ok(!tables[0].node.textContent.split('\n').some(l => /^\|\s*\|\s*\|\s*$/.test(l)),
    'empty row removed from source');
  // 原有数据行完好
  assert.ok(tables[0].node.textContent.includes('| 李四 | 20 |'), 'data intact');
});

test('legacy HTML table survives renderStaticHTML and partial edits elsewhere in the card', () => {
  const legacyHtml = '<table><tbody><tr><th colspan="2"><p>Merged Header</p></th></tr><tr><td><p>Left</p></td><td><p>Right</p></td></tr></tbody></table>';
  const staticHtml = engine.renderStaticHTML(`前文\n\n${legacyHtml}`);
  assert.ok(staticHtml.includes('<table') && staticHtml.includes('colspan="2"'), `renderStaticHTML must preserve table: ${staticHtml}`);

  const instance = create(`前文\n\n${legacyHtml}`);
  let docText = instance.rawEditor.state.doc.textContent;
  assert.ok(docText.includes('Merged Header'));
  // 仅在第一段末尾输入 1 个字符，破坏 initialDocument === doc 的捷径，验证序列化仍保留 HTML 表格
  instance.rawEditor.chain().focus().setTextSelection(3).insertContent('X').run();
  const outMd = instance.getMarkdown();
  assert.ok(outMd.includes('<table') && outMd.includes('colspan="2"'), `Edited card must preserve HTML table: ${outMd}`);
});

test('pasting HTML table (internal clipboard or external) creates canvasMarkdownTable instead of flattening', () => {
  const instance = create('前文');
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const view = instance.rawEditor.view;
  const pasteEvt = new runtime.window.Event('paste', { bubbles: true, cancelable: true });
  pasteEvt.clipboardData = {
    types: ['text/html', 'text/plain'],
    getData(type) {
      if (type === 'text/html') return '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>A1</td><td>A2</td></tr></tbody></table>';
      if (type === 'text/plain') return '| H1 | H2 |\n| --- | --- |\n| A1 | A2 |';
      return '';
    },
  };
  let handled = false;
  for (const plugin of view.state.plugins) {
    if (plugin.props && typeof plugin.props.handlePaste === 'function') {
      if (plugin.props.handlePaste(view, pasteEvt)) {
        handled = true;
        break;
      }
    }
  }
  assert.equal(handled, true, 'Paste plugin should intercept single HTML table');
  const tables = tableNodes(instance);
  assert.equal(tables.length, 1);
  assert.ok(tables[0].node.textContent.includes('| H1 | H2 |') && tables[0].node.textContent.includes('| A1 | A2 |'));
});

test('live preview sanitizes dangerous cell HTML and enforces target="_blank" + rel="noopener noreferrer"', () => {
  const malicious = '| 标题 | 状态 |\n| --- | --- |\n| <iframe src="https://evil.test"></iframe><img src=x onerror="alert(1)"><a href="javascript:alert(1)">bad</a>[Safe](https://example.com) | <mark>ok</mark> |';
  const instance = create(`前文\n\n${malicious}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview);
  assert.equal(preview.querySelector('iframe'), null, 'iframe must be stripped');
  const img = preview.querySelector('img');
  if (img) assert.equal(img.getAttribute('onerror'), null, 'onerror attribute must be stripped');
  const links = Array.from(preview.querySelectorAll('a'));
  assert.equal(links.some(a => String(a.getAttribute('href') || '').toLowerCase().startsWith('javascript:')), false, 'javascript: href must be stripped');
  const safeLink = links.find(a => a.textContent === 'Safe');
  assert.ok(safeLink, 'Safe link must remain');
  assert.equal(safeLink.getAttribute('target'), '_blank');
  assert.equal(safeLink.getAttribute('rel'), 'noopener noreferrer');
  assert.ok(preview.querySelector('mark'), 'Safe <mark> formatting preserved');
});

test('unescapeTablePipes preserves backslash-escaped link titles and emphasis while unescaping pipes', () => {
  const md = '| 标题 | 说明 |\n| --- | --- |\n| [Foo \\] Bar](https://example.com/a) | a \\| b \\*lit\\* |';
  const instance = create(`前文\n\n${md}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview);
  const a = preview.querySelector('tbody td a');
  assert.ok(a, `Link with escaped bracket should stay intact, got HTML: ${preview.innerHTML}`);
  assert.equal(a.getAttribute('href'), 'https://example.com/a');
  const secondTd = preview.querySelectorAll('tbody td')[1];
  assert.equal(secondTd.querySelector('em'), null, '\\*lit\\* should remain literal, not <em>');
  assert.ok(secondTd.textContent.includes('a | b'), `Escaped pipe should unescape cleanly, got: ${secondTd.textContent}`);
});

test('live preview renders nested tables inside blockquote and duplicate identical tables in the same doc', () => {
  const tbl = '| C1 | C2 |\n| --- | --- |\n| v1 | v2 |';
  const instance = create(`前文\n\n> ${tbl.split('\n').join('\n> ')}\n\n${tbl}\n\n${tbl}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const previews = instance.rawEditor.view.dom.querySelectorAll('.canvas-md-table-live-preview');
  assert.equal(previews.length, 3, 'All 3 tables including blockquote-nested and duplicate tables should render');
  assert.ok(previews[0].closest('blockquote'), 'First table preview should be nested inside blockquote');
  assert.ok(previews[0].querySelector('.canvas-md-table-scroll > table'), 'Inner .canvas-md-table-scroll wrapper must exist');
});

test('Backspace at start of table under heading converts to paragraph without merging into heading', () => {
  const instance = create(`## Heading\n\n${SIMPLE}`);
  const { pos } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + 1).run();
  pressKey(instance, 'Backspace');
  const doc = instance.rawEditor.state.doc;
  assert.equal(doc.child(0).type.name, 'heading');
  assert.equal(doc.child(0).textContent, 'Heading');
  assert.equal(doc.child(1).type.name, 'paragraph');
  assert.equal(tableNodes(instance).length, 0);
});

test('Enter handles insertTable() header, multi-line selection, headless GFM table, and hand-typed paragraph conversion', () => {
  // 1. insertTable() empty header -> Enter inserts after delimiter line
  const inst1 = create('前文');
  inst1.rawEditor.chain().focus().setTextSelection(1).run();
  inst1.insertTable();
  const t1 = tableNodes(inst1)[0];
  const initialLineCount = t1.node.textContent.split('\n').length;
  inst1.rawEditor.chain().focus().setTextSelection(t1.pos + 3).run();
  pressKey(inst1, 'Enter');
  const t1After = tableNodes(inst1)[0];
  const lines1 = t1After.node.textContent.split('\n');
  assert.equal(lines1.length, initialLineCount + 1, `Expected empty row inserted after delimiter, got: ${lines1.join('\\n')}`);
  assert.match(lines1[1], /---/);
  const sel1 = inst1.rawEditor.state.selection;
  const thirdLineStart = lines1[0].length + 1 + lines1[1].length + 1;
  assert.ok(sel1.$from.parentOffset >= thirdLineStart && sel1.$from.parentOffset <= thirdLineStart + lines1[2].length,
    `Caret should land in row right after delimiter, got offset ${sel1.$from.parentOffset}`);

  // 2. Non-empty cross-line selection inside table -> Enter deletes selection without splitting cleanly
  const inst2 = create(SIMPLE);
  const t2 = tableNodes(inst2)[0];
  const fromOff = t2.node.textContent.indexOf('张三');
  const toOff = t2.node.textContent.indexOf('20');
  inst2.rawEditor.chain().focus().setTextSelection({ from: t2.pos + 1 + fromOff, to: t2.pos + 1 + toOff }).run();
  pressKey(inst2, 'Enter');
  assert.equal(tableNodes(inst2).length, 1);

  // 3. Headless outer-pipe GFM table -> Enter adds matching headless row
  const inst3 = create('A | B\n--- | ---\n1 | 2');
  const t3 = tableNodes(inst3)[0];
  inst3.rawEditor.chain().focus().setTextSelection(t3.pos + 2).run();
  pressKey(inst3, 'Enter');
  const lines3 = tableNodes(inst3)[0].node.textContent.split('\n');
  assert.equal(lines3[1], '--- | ---');
  assert.equal(lines3[2].trim(), '|');

  // 4. Hand-typed header paragraph + delimiter paragraph -> Enter converts to canvasMarkdownTable
  const inst4 = create('| H1 | H2 |\n\n| --- | --- |');
  const p2 = inst4.rawEditor.state.doc.child(1);
  const p2Pos = inst4.rawEditor.state.doc.child(0).nodeSize;
  inst4.rawEditor.chain().focus().setTextSelection(p2Pos + p2.nodeSize - 1).run();
  pressKey(inst4, 'Enter');
  assert.equal(tableNodes(inst4).length, 1);
  assert.ok(tableNodes(inst4)[0].node.textContent.startsWith('| H1 | H2 |\n| --- | --- |\n'));
});

test('resolveTableCellOffset accurately places caret with escaped pipes and column 0', () => {
  const escapedSrc = '| col0 | col1 |\n| --- | --- |\n| a \\| b | target |';
  const offsetCol0 = engine.resolveTableCellOffset(escapedSrc, 1, 0);
  const offsetCol1 = engine.resolveTableCellOffset(escapedSrc, 1, 1);
  assert.equal(escapedSrc.slice(offsetCol0, offsetCol0 + 6), 'a \\| b');
  assert.equal(escapedSrc.slice(offsetCol1, offsetCol1 + 6), 'target');
});

test('insertTable inside an existing canvasMarkdownTable inserts a new table below without splitting', () => {
  const instance = create(`| A | B |\n| --- | --- |\n| 1 | 2 |`);
  const { pos } = tableNodes(instance)[0];
  instance.rawEditor.chain().focus().setTextSelection(pos + 3).run();
  assert.equal(instance.insertTable({ rows: 2, cols: 2 }), true);
  const tables = tableNodes(instance);
  assert.equal(tables.length, 2, 'Should have original intact table plus newly inserted table');
  assert.equal(tables[0].node.textContent, '| A | B |\n| --- | --- |\n| 1 | 2 |');
  assert.equal(instance.rawEditor.state.selection.$from.parent.type.name, 'canvasMarkdownTable');
});

test('live preview preserves angle-bracket generics like Array<string> and Foo<T> safely while still blocking dangerous tags', () => {
  const md = '| 类型 | 结果 |\n| --- | --- |\n| Array<string> 与 Foo<T> **ok** | <video onerror="alert(1)"></video><details open ontoggle="alert(1)">inner</details> |';
  const instance = create(`前文\n\n${md}\n\n后文`);
  instance.rawEditor.chain().focus().setTextSelection(1).run();
  const preview = instance.rawEditor.view.dom.querySelector('.canvas-md-table-live-preview');
  assert.ok(preview);
  const cells = preview.querySelectorAll('tbody td');
  assert.ok(cells[0].textContent.includes('Array<string>'), `Expected Array<string>, got: ${cells[0].textContent}`);
  assert.ok(cells[0].textContent.includes('Foo<T>'), `Expected Foo<T>, got: ${cells[0].textContent}`);
  assert.ok(cells[0].querySelector('strong')?.textContent === 'ok', 'Bold formatting after generics should remain');
  assert.equal(cells[1].querySelector('video'), null);
  assert.equal(cells[1].querySelector('details'), null);
  assert.equal(cells[1].textContent.trim(), 'inner');
});

test('Enter on headless delim row keeps headless format, and hand-typed prefix hardBreaks & header formatting survive', () => {
  // 1. Headless table cursor on delim row (`--- | ---`) -> Enter inserts headless row (not `| |`)
  const instHeadless = create('A | B\n--- | ---\n1 | 2');
  const tHeadless = tableNodes(instHeadless)[0];
  const delimOffset = tHeadless.node.textContent.indexOf('--- | ---') + 2;
  instHeadless.rawEditor.chain().focus().setTextSelection(tHeadless.pos + 1 + delimOffset).run();
  pressKey(instHeadless, 'Enter');
  const hLines = tableNodes(instHeadless)[0].node.textContent.split('\n');
  assert.equal(hLines[2].startsWith('|'), false, `Headless delim Enter must not add leading pipe, got: ${JSON.stringify(hLines[2])}`);

  // 2. Two paragraphs where paragraph 1 header has bold + link -> Enter on delim converts preserving marks
  const instTwoPara = create('**H1** | [L](https://a.test)\n\n--- | ---');
  const p2Node = instTwoPara.rawEditor.state.doc.child(1);
  const p2Pos = instTwoPara.rawEditor.state.doc.child(0).nodeSize;
  instTwoPara.rawEditor.chain().focus().setTextSelection(p2Pos + p2Node.nodeSize - 1).run();
  pressKey(instTwoPara, 'Enter');
  assert.equal(tableNodes(instTwoPara).length, 1);
  assert.ok(tableNodes(instTwoPara)[0].node.textContent.startsWith('**H1** | [L](https://a.test)\n--- | ---'),
    `Header formatting lost: ${tableNodes(instTwoPara)[0].node.textContent}`);

  // 3. Single paragraph with multi-line hardBreak prefix + Shift+Enter table lines preserves hardBreak nodes
  const instShiftEnter = create('');
  instShiftEnter.rawEditor.chain().focus().setContent('<p>P1<br>P2<br>| C1 | C2 |<br>| --- | --- |</p>').run();
  const docSize = instShiftEnter.rawEditor.state.doc.content.size;
  instShiftEnter.rawEditor.chain().focus().setTextSelection(docSize - 1).run();
  pressKey(instShiftEnter, 'Enter');
  assert.equal(tableNodes(instShiftEnter).length, 1);
  const firstPara = instShiftEnter.rawEditor.state.doc.firstChild;
  assert.equal(firstPara.type.name, 'paragraph');
  let hardBreakCount = 0;
  firstPara.forEach((c) => { if (c.type.name === 'hardBreak') hardBreakCount++; });
  assert.equal(hardBreakCount, 1, 'Multi-line prefix before hand-typed table should keep real hardBreak node');
});
