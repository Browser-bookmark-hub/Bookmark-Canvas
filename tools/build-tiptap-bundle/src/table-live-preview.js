import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { buildTablePreviewDom, resolvePipeTableCellOffset } from './canvas-markdown-table.js';

/**
 * Obsidian 风格的表格实时预览（与 Mermaid 同构）：
 * - 光标/选区不在表格源码块内时，隐藏竖线源码并在原位渲染表格；
 * - 点击预览（或方向键移入）后显示源码直接编辑；移出后重新渲染。
 * 预览只是视图装饰（Decoration），不进入文档、Markdown 与 HTML 序列化。
 */
export const tableLivePreviewKey = new PluginKey('canvasTableLivePreview');

const isMdTableBlock = node => node.type.name === 'canvasMarkdownTable';

const isEnglishUi = () => typeof window !== 'undefined'
  && String(window.currentLang || '').toLowerCase().startsWith('en');

function buildPreviewDom(view, getPos, source) {
  const wrapper = document.createElement('div');
  wrapper.className = 'pele-diagram-container canvas-md-table-container canvas-md-table-live-preview';
  // 模块层选中机制（__selectCanvasMermaidDiagram）以此属性区分表格与 Mermaid，决定工具栏文案与行为
  wrapper.setAttribute('data-canvas-md-table', '');
  wrapper.contentEditable = 'false';

  const table = buildTablePreviewDom(source);
  if (table) {
    // 独立横向滚动容器：横向滚宽表格时，左上角悬浮三键工具栏保持固定在可视区域不滚出视野
    const scrollBox = document.createElement('div');
    scrollBox.className = 'canvas-md-table-scroll';
    scrollBox.appendChild(table);
    wrapper.appendChild(scrollBox);
  } else {
    wrapper.classList.add('canvas-md-table-invalid');
    const badge = document.createElement('div');
    badge.className = 'canvas-md-table-invalid-badge';
    badge.textContent = isEnglishUi() ? 'Incomplete table syntax' : '表格格式不完整';
    wrapper.appendChild(badge);
  }

  // 直接返回原始 pipe Markdown 与渲染 HTML，避免经由 DOM 逆向还原丢掉对齐/转义
  wrapper.__getCanvasTableClipboardPayload = () => {
    const tableEl = wrapper.querySelector('table');
    return {
      markdown: source,
      html: tableEl ? tableEl.outerHTML : '',
    };
  };

  // 光标定位：默认进源码开头；若点击了具体单元格，按行列精确映射到对应源码单元格内部
  const placeCaret = (cellTarget) => {
    const widgetPos = typeof getPos === 'function' ? getPos() : null;
    if (!Number.isInteger(widgetPos) || !view.editable) return;
    const node = view.state.doc.nodeAt(widgetPos);
    if (!node || !isMdTableBlock(node)) return;
    const tableStart = widgetPos;
    let offset = 0;
    if (cellTarget && Number.isInteger(cellTarget.tableRowIndex)) {
      offset = resolvePipeTableCellOffset(node.textContent, cellTarget.tableRowIndex, cellTarget.tableColIndex);
    }
    const caretPos = Math.min(tableStart + 1 + offset, tableStart + node.nodeSize - 1);
    const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, caretPos));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  };
  const editSource = () => {
    const deselect = typeof window !== 'undefined' ? window.__deselectCanvasMermaidDiagram : null;
    if (typeof deselect === 'function') deselect(wrapper);
    placeCaret(wrapper.__canvasLastTableCellTarget || null);
  };
  // 模块契约：__triggerDiagramParentEdit 通过此属性识别编辑态预览并直接进源码
  wrapper.__mermaidEditSource = editSource;
  wrapper.__canvasMdTableEditSource = editSource;

  const resolveCellTarget = (event) => {
    if (!event || !event.target || !event.target.closest) return null;
    const cellEl = event.target.closest('th, td');
    const rowEl = cellEl ? cellEl.closest('tr') : null;
    const tableEl = rowEl && wrapper.contains(rowEl) ? rowEl.closest('table') : null;
    if (!cellEl || !rowEl || !tableEl) return null;
    const allRows = Array.from(tableEl.querySelectorAll('tr')).filter(r => r.closest('table') === tableEl);
    const rowIndex = allRows.indexOf(rowEl);
    const colIndex = Array.from(rowEl.children).filter(c => c.tagName === 'TH' || c.tagName === 'TD').indexOf(cellEl);
    if (rowIndex < 0 || colIndex < 0) return null;
    return { tableRowIndex: rowIndex, tableColIndex: colIndex };
  };
  const fromToolbarOrLink = event => !!(event.target && event.target.closest
    && event.target.closest('.pele-diagram-toolbar, a[href]'));

  // mousedown 阻止默认行为，保持编辑器焦点与当前光标，避免卡片/备注因失焦退出编辑。
  wrapper.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  // 与 Mermaid 一致：首次单击选中并显示左上角三键工具栏；再次单击已选中的表格进入源码。
  wrapper.addEventListener('click', (event) => {
    if (event.button !== 0 || fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const cellTarget = resolveCellTarget(event);
    if (cellTarget) wrapper.__canvasLastTableCellTarget = cellTarget;
    const select = typeof window !== 'undefined' ? window.__selectCanvasMermaidDiagram : null;
    if (wrapper.classList.contains('pele-selected') || typeof select !== 'function') {
      editSource();
    } else {
      select(wrapper);
    }
  });
  wrapper.addEventListener('dblclick', (event) => {
    if (fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const cellTarget = resolveCellTarget(event);
    if (cellTarget) wrapper.__canvasLastTableCellTarget = cellTarget;
    editSource();
  });
  return wrapper;
}

// 光标所在文本块在 dir 方向上紧邻的块
function adjacentBlock(state, dir) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const boundary = dir > 0 ? $from.after(depth) : $from.before(depth);
    const $boundary = state.doc.resolve(boundary);
    const node = dir > 0 ? $boundary.nodeAfter : $boundary.nodeBefore;
    if (node) return { node, pos: dir > 0 ? boundary : boundary - node.nodeSize };
  }
  return null;
}

const ARROW_DIRECTIONS = { ArrowUp: ['up', -1], ArrowLeft: ['left', -1], ArrowDown: ['down', 1], ArrowRight: ['right', 1] };

function handleSelectedPreviewKey(view, event) {
  if (event.key !== 'Escape' || event.isComposing) return false;
  if (!view.dom.querySelector('.canvas-md-table-live-preview.pele-selected')) return false;
  const deselect = typeof window !== 'undefined' ? window.__deselectCanvasMermaidDiagram : null;
  if (typeof deselect === 'function') deselect();
  else view.dom.querySelectorAll('.canvas-md-table-live-preview.pele-selected').forEach(el => el.classList.remove('pele-selected'));
  return true;
}

function handleArrowIntoPreview(view, event) {
  const direction = ARROW_DIRECTIONS[event.key];
  if (!direction || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || view.composing) return false;
  const { state } = view;
  const { selection } = state;
  if (!selection.empty || !selection.$from.parent.isTextblock) return false;
  const [textDir, dir] = direction;
  const { $from } = selection;
  if (textDir === 'left' && $from.parentOffset !== 0) return false;
  if (textDir === 'right' && $from.parentOffset !== $from.parent.content.size) return false;
  if (textDir === 'up' || textDir === 'down') {
    let atEdge = false;
    try { atEdge = view.endOfTextblock(textDir); } catch (_) { atEdge = false; }
    if (!atEdge) return false;
  }
  const target = adjacentBlock(state, dir);
  if (!target || !isMdTableBlock(target.node)) return false;
  const decorations = tableLivePreviewKey.getState(state);
  if (!decorations || decorations.find(target.pos, target.pos + target.node.nodeSize).length === 0) return false;
  const caret = dir > 0 ? target.pos + 1 : target.pos + target.node.nodeSize - 1;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, caret)).scrollIntoView());
  return true;
}

const hashText = (text) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

// 选区是否与节点范围相交
const selectionIntersects = (selection, pos, nodeSize) => {
  const nodeStart = pos;
  const nodeEnd = pos + nodeSize;
  return selection.from < nodeEnd && selection.to > nodeStart;
};

function buildDecorations(state) {
  const decorations = [];
  const { selection } = state;
  const seenKeys = new Map();
  state.doc.descendants((node, pos) => {
    if (!isMdTableBlock(node)) return;
    if (selectionIntersects(selection, pos, node.nodeSize)) return false;
    const source = node.textContent;
    const baseHash = hashText(source);
    const seq = seenKeys.get(baseHash) || 0;
    seenKeys.set(baseHash, seq + 1);
    decorations.push(
      // 隐藏源码文本
      Decoration.node(pos, pos + node.nodeSize, {
        class: 'canvas-md-table-source-hidden',
        'data-canvas-md-table-hidden': '',
      }),
      Decoration.widget(pos, (view, getPos) => buildPreviewDom(view, getPos, source), {
        key: `canvas-md-table:${baseHash}:${seq}`,
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
      })
    );
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

export const TableLivePreview = Extension.create({
  name: 'canvasTableLivePreview',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: tableLivePreviewKey,
        state: {
          init: (_, state) => buildDecorations(state),
          apply: (tr, previous, _oldState, newState) => (
            (tr.docChanged || tr.selectionSet) ? buildDecorations(newState) : previous
          ),
        },
        // 选中表格并不产生事务；之后任何移动光标/输入的事务都说明用户已转向别处，取消表格的选中（对齐 Mermaid）
        view: () => ({
          update: (view, prevState) => {
            if (view.state.selection.eq(prevState.selection) && view.state.doc.eq(prevState.doc)) return;
            if (!view.dom.querySelector('.canvas-md-table-live-preview.pele-selected')) return;
            const deselect = typeof window !== 'undefined' ? window.__deselectCanvasMermaidDiagram : null;
            if (typeof deselect === 'function') deselect();
            else view.dom.querySelectorAll('.canvas-md-table-live-preview.pele-selected').forEach(el => el.classList.remove('pele-selected'));
          },
        }),
        props: {
          decorations(state) {
            return this.getState(state);
          },
          handleDOMEvents: {
            // 文末是表格时，点击其下方空白处新起一行普通段落，便于继续输入
            mousedown: (view, event) => {
              if (event.button !== 0 || event.target !== view.dom || !view.editable) return false;
              const { doc, schema } = view.state;
              const last = doc.lastChild;
              if (!last || last.type.name !== 'canvasMarkdownTable' || !schema.nodes.paragraph) return false;
              const children = Array.from(view.dom.children);
              for (let i = children.length - 1; i >= 0; i--) {
                const rect = children[i].getBoundingClientRect();
                if (rect.width > 0 || rect.height > 0) {
                  if (event.clientY <= rect.bottom) return false;
                  break;
                }
              }
              event.preventDefault();
              const end = doc.content.size;
              const tr = view.state.tr.insert(end, schema.nodes.paragraph.create());
              tr.setSelection(TextSelection.create(tr.doc, end + 1));
              view.dispatch(tr.scrollIntoView());
              view.focus();
              return true;
            },
          },
          handleKeyDown(view, event) {
            if (handleSelectedPreviewKey(view, event)) return true;
            return handleArrowIntoPreview(view, event);
          },
        },
      }),
    ];
  },
});

export default TableLivePreview;
