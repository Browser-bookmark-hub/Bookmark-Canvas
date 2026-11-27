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

test('copied table selection is plain pipe text (no structured serialization needed)', () => {
  const instance = create(`前文\n\n${SIMPLE}\n\n后文`);
  // 表格为纯文本节点，getClipboardSelectionPayload 不再需要介入
  assert.equal(instance.getClipboardSelectionPayload(), null);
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
