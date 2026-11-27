import { Node } from '@tiptap/core';
import { Selection } from '@tiptap/pm/state';

/**
 * 文本表格节点：把 GFM pipe 表格在编辑器里当作类似 codeBlock 的纯文本块。
 * - 解析：markdown-it 自定义 block ruler 在原生 table 规则之前捕获 pipe 表格，
 *   原样保留源码文本（不重建结构、不丢格式），渲染为 <pre data-canvas-md-table>；
 * - 序列化：原样输出节点文本，零转换、零损耗；
 * - 编辑：和 Mermaid 一样，光标进入即编辑竖线源码，退出后由 live preview 渲染表格。
 */

// 定界行：| --- | :--: | --: | 之类（允许省略首尾竖线，单元格为 :?-+:?）
const DELIM_CELL = /^\s*:?-+:?\s*$/;
const splitRowCells = (line) => {
  // 按未转义的 | 切分；保留转义 \| 为字面量
  const cells = [];
  let cur = '';
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) { cur += ch; escaped = false; continue; }
    if (ch === '\\') { escaped = true; cur += ch; continue; }
    if (ch === '|') { cells.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur);
  // 去掉首尾边界空单元（对应首尾的 | 边框）
  if (cells.length > 1 && cells[0].trim() === '') cells.shift();
  if (cells.length > 1 && cells[cells.length - 1].trim() === '') cells.pop();
  return cells;
};

const isDelimRow = (line) => {
  if (!line || line.indexOf('-') === -1) return false;
  const cells = splitRowCells(line.trim());
  if (cells.length === 0) return false;
  return cells.every(c => DELIM_CELL.test(c));
};

const hasPipe = line => line.indexOf('|') !== -1;

function tokenizeCanvasMdTable(state, startLine, endLine, silent) {
  if (startLine + 1 >= endLine) return false;
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;

  const firstLine = state.src.slice(state.bMarks[startLine] + state.tShift[startLine], state.eMarks[startLine]);
  if (!hasPipe(firstLine)) return false;
  const secondLine = state.src.slice(state.bMarks[startLine + 1] + state.tShift[startLine + 1], state.eMarks[startLine + 1]);
  if (!isDelimRow(secondLine)) return false;
  // 表头与定界行列数需一致（GFM 语义；不一致则不是表格，避免误吞普通文本）
  if (splitRowCells(firstLine.trim()).length !== splitRowCells(secondLine.trim()).length) return false;

  if (silent) return true;

  let nextLine = startLine + 2;
  const lines = [firstLine.trimEnd(), secondLine.trimEnd()];
  while (nextLine < endLine) {
    const text = state.src.slice(state.bMarks[nextLine] + state.tShift[nextLine], state.eMarks[nextLine]);
    if (text.trim() === '' || !hasPipe(text)) break;
    if (state.sCount[nextLine] - state.blkIndent >= 4) break;
    lines.push(text.trimEnd());
    nextLine++;
  }

  state.line = nextLine;
  const token = state.push('canvas_md_table', '', 0);
  token.content = lines.join('\n');
  token.map = [startLine, nextLine];
  return true;
}

const escapeHtmlText = s => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

export function canvasMdTablePlugin(md) {
  // 在原生 table 规则之前插入；随后禁用原生规则，pipe 表格一律走文本节点
  md.block.ruler.before('table', 'canvas_md_table', tokenizeCanvasMdTable, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  try { md.block.ruler.disable('table'); } catch (_) { /* 忽略 */ }
  md.renderer.rules.canvas_md_table = (tokens, idx) => (
    `<pre data-canvas-md-table=""><code>${escapeHtmlText(tokens[idx].content)}</code></pre>\n`
  );
}

/**
 * 解析 pipe 表格源码为结构化数据（供预览渲染与测试）。
 * 返回 { header: [...], aligns: [...], rows: [[...]] }；非法输入返回 null。
 */
export function parsePipeTableSource(source) {
  if (typeof source !== 'string') return null;
  const lines = source.split('\n').filter(l => l.trim() !== '');
  if (lines.length < 2) return null;
  const header = splitRowCells(lines[0].trim());
  const delimLine = lines[1].trim();
  if (!isDelimRow(delimLine)) return null;
  const aligns = splitRowCells(delimLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });
  const rows = [];
  for (let i = 2; i < lines.length; i++) rows.push(splitRowCells(lines[i].trim()));
  if (!header.length) return null;
  return { header, aligns, rows };
}

// 去掉单元格文本中的转义反斜杠（仅用于展示）
const unescapeCell = text => text.replace(/\\([|\\`*_[\]])/g, '$1').trim();

let sharedMd = null;
export const setSharedMarkdownIt = (md) => { sharedMd = md; };

const renderInlineMarkdown = (text) => {
  const plain = unescapeCell(text);
  if (sharedMd && typeof sharedMd.renderInline === 'function') {
    try { return sharedMd.renderInline(plain); } catch (_) { /* 回退纯文本 */ }
  }
  return escapeHtmlText(plain);
};

/**
 * 把 pipe 表格源码渲染为 <table> DOM（仅预览用，不进文档）。
 * 渲染失败返回 null（调用方回退为纯文本展示）。
 */
export function buildTablePreviewDom(source) {
  const parsed = parsePipeTableSource(source);
  if (!parsed) return null;
  const table = document.createElement('table');
  table.className = 'canvas-md-table-preview-table';
  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  parsed.header.forEach((cell, i) => {
    const th = document.createElement('th');
    if (parsed.aligns[i]) th.style.textAlign = parsed.aligns[i];
    th.innerHTML = renderInlineMarkdown(cell);
    headTr.appendChild(th);
  });
  thead.appendChild(headTr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  parsed.rows.forEach((row) => {
    const tr = document.createElement('tr');
    for (let i = 0; i < parsed.header.length; i++) {
      const td = document.createElement('td');
      if (parsed.aligns[i]) td.style.textAlign = parsed.aligns[i];
      td.innerHTML = renderInlineMarkdown(row[i] || '');
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  return table;
}

export const CanvasMarkdownTable = Node.create({
  name: 'canvasMarkdownTable',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,

  parseHTML() {
    // codeBlock 的裸 pre 规则会抢匹配，提高优先级确保先命中本节点
    return [{ tag: 'pre[data-canvas-md-table]', priority: 1000 }];
  },

  renderHTML() {
    return ['pre', { 'data-canvas-md-table': '', class: 'canvas-md-table-source' }, ['code', {}, 0]];
  },

  addKeyboardShortcuts() {
    return {
      // 智能 Enter：pipe 表格的行是逻辑行，绝不能在行中间劈开（会产生无效表格）。
      // - 光标在有效表格行：在当前行末尾下方插入同列数的空行，光标落到新行第一个单元格
      //   （若下一行是定界行——即当前行为表头——则插到定界行之后，避免破坏表头结构）
      // - 光标在空行：删除该空行并跳出表格到下方段落
      // - 光标在无效行（损坏内容）：移到行尾换行，至少不把行劈成两截
      Enter: ({ editor }) => {
        const { state } = editor;
        const { selection } = state;
        const { $from, empty } = selection;
        if (!empty || $from.parent.type !== this.type) return false;

        const text = $from.parent.textContent;
        const offset = $from.parentOffset;
        const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
        let lineEnd = text.indexOf('\n', offset);
        if (lineEnd === -1) lineEnd = text.length;
        const currentLine = text.slice(lineStart, lineEnd);
        const contentStart = $from.start(); // textContent 偏移 0 对应的文档位置

        // 空行：跳出表格（删除该空行，避免遗留垃圾空行）
        if (currentLine.trim() === '') {
          return editor.chain().command(({ tr }) => {
            const delFrom = lineStart > 0 ? contentStart + lineStart - 1 : contentStart + lineStart;
            const delTo = contentStart + lineEnd;
            if (delTo > delFrom) tr.delete(delFrom, delTo);
            return true;
          }).exitCode().run();
        }

        const isPipeRow = currentLine.trimStart().startsWith('|');
        // 全空 pipe 行（如刚插入的模板行）：用户没填内容就按 Enter = 不需要这行，
        // 删除该行并跳出表格（Notion/Obsidian 同款语义，也是用 Enter 退出表格的唯一途径）
        if (isPipeRow) {
          const cells = splitRowCells(currentLine.trim());
          if (cells.length > 0 && cells.every(c => c.trim() === '') && !isDelimRow(currentLine)) {
            return editor.chain().command(({ tr }) => {
              const delFrom = lineStart > 0 ? contentStart + lineStart - 1 : contentStart + lineStart;
              const delTo = contentStart + lineEnd;
              if (delTo > delFrom) tr.delete(delFrom, delTo);
              return true;
            }).exitCode().run();
          }
        }
        if (!isPipeRow) {
          // 无效行：仅移到行尾后换行，不劈开行
          return editor.commands.command(({ tr }) => {
            const absEnd = contentStart + lineEnd;
            tr.insertText('\n', absEnd);
            tr.setSelection(Selection.near(tr.doc.resolve(absEnd + 1)));
            return true;
          });
        }

        // 有效表格行：生成同列数空行模板
        const colCount = splitRowCells(currentLine.trim()).length || 1;
        const template = '| ' + Array(colCount).fill(' ').join(' | ') + ' |';

        // 表头行（下一行是定界行）时插到定界行之后
        let insertAfterLineEnd = lineEnd;
        const nextLineStart = lineEnd + 1;
        if (lineEnd < text.length) {
          let nextLineEnd = text.indexOf('\n', nextLineStart);
          if (nextLineEnd === -1) nextLineEnd = text.length;
          const nextLine = text.slice(nextLineStart, nextLineEnd);
          if (isDelimRow(nextLine)) insertAfterLineEnd = nextLineEnd;
        }

        return editor.commands.command(({ tr }) => {
          const absPos = contentStart + insertAfterLineEnd;
          tr.insertText('\n' + template, absPos);
          // 光标落到新行第一个单元格内（`| ` 之后）
          const cursorPos = absPos + 1 + 2;
          tr.setSelection(Selection.near(tr.doc.resolve(cursorPos)));
          tr.scrollIntoView();
          return true;
        });
      },
      // 方向键跳出（Mermaid 同款）：光标在首行开头按 ↑，在文首时上方新起段落；光标在末行末尾按 ↓，移出到下方节点，文末时自动新起段落
      ArrowUp: ({ editor }) => {
        const { state } = editor;
        const { selection } = state;
        const { $from, empty } = selection;
        if (!empty || $from.parent.type !== this.type) return false;
        if ($from.parentOffset !== 0) return false;
        const before = $from.before();
        if (before > 0) return false;
        return editor.commands.insertDefaultBlock({ pos: before });
      },
      ArrowDown: ({ editor }) => {
        const { state } = editor;
        const { selection, doc } = state;
        const { $from, empty } = selection;
        if (!empty || $from.parent.type !== this.type) return false;
        if (!($from.parentOffset === $from.parent.nodeSize - 2)) return false;
        const after = $from.after();
        if (after === void 0) return false;
        if (doc.nodeAt(after)) return editor.commands.command(({ tr }) => {
          tr.setSelection(Selection.near(doc.resolve(after)));
          return true;
        });
        return editor.commands.exitCode();
      },
      // 起始位置退格：退出表格（节点转普通段落），与 codeBlock 一致
      Backspace: () => {
        const { empty, $anchor } = this.editor.state.selection;
        const isAtStart = $anchor.pos === 1;
        if (!empty || $anchor.parent.type.name !== this.name) return false;
        if (isAtStart || !$anchor.parent.textContent.length) return this.editor.commands.clearNodes();
        return false;
      },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.write(node.textContent);
          state.closeBlock(node);
        },
        parse: {
          setup(markdownit) {
            if (markdownit.__canvasMdTableLoaded) return;
            markdownit.__canvasMdTableLoaded = true;
            markdownit.use(canvasMdTablePlugin);
            setSharedMarkdownIt(markdownit);
          },
        },
      },
    };
  },
});

export default CanvasMarkdownTable;
