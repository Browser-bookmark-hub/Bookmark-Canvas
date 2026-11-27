import { Extension } from '@tiptap/core';
import { DOMSerializer } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * Obsidian / Mermaid 同款 Markdown 表格实时预览（编辑态）：
 * - 光标/选区不在表格内时，隐藏原始可编辑表格并在原位显示带工具栏的预览表格；
 * - 单击保持选中态并展示三键工具栏（大图查看 / 编辑表格 / 退出）；
 * - 双击、点击编辑按钮、或用方向键从相邻块移入时自动进入表格单元格编辑；移出后恢复预览。
 * 预览只是视图装饰（Decoration），不进入文档、Markdown 与 HTML 序列化。
 */
export const tableLivePreviewKey = new PluginKey('canvasTableLivePreview');

const isTableNode = node => !!(node && node.type && node.type.name === 'table');

const hashHtml = (text) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

function serializeTableNodeHtml(schema, node) {
  if (!schema || !node || typeof document === 'undefined') return '';
  try {
    const serializer = DOMSerializer.fromSchema(schema);
    const dom = serializer.serializeNode(node);
    const tmp = document.createElement('div');
    tmp.appendChild(dom);
    const tableEl = tmp.querySelector('table');
    if (!tableEl) return '';
    tableEl.querySelectorAll('a[href]').forEach((a) => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });
    return tableEl.outerHTML;
  } catch (_) {
    return '';
  }
}

function buildTablePreviewDom(view, getPos, tableHtml) {
  const wrapper = document.createElement('div');
  wrapper.className = 'pele-diagram-container canvas-md-table-container table-live-preview';
  wrapper.setAttribute('data-canvas-md-table', '1');
  wrapper.contentEditable = 'false';

  const scrollBox = document.createElement('div');
  scrollBox.className = 'canvas-md-table-scroll';
  scrollBox.innerHTML = tableHtml;
  wrapper.appendChild(scrollBox);

  // 进入表格单元格编辑：把光标放到表格第一个可编辑单元格内（装饰随之移除）
  const editTable = () => {
    const pos = typeof getPos === 'function' ? getPos() : null;
    if (!Number.isInteger(pos) || !view.editable) return;
    const node = view.state.doc.nodeAt(pos);
    if (!node || !isTableNode(node)) return;
    const sel = TextSelection.near(view.state.doc.resolve(pos + 1), 1);
    const tr = view.state.tr.setSelection(sel);
    view.dispatch(tr.scrollIntoView());
    view.focus();
  };

  // 供画布三键工具栏「编辑表格」调用
  wrapper.__mermaidEditSource = editTable;

  const fromToolbarOrLink = event => !!(event.target && event.target.closest
    && event.target.closest('.pele-diagram-toolbar, button, a[href], input'));

  // 单击持续保持选中态并显示左上角三键工具栏；双击或点「编辑表格」进入表格编辑。
  // mousedown 阻止默认行为，保持编辑器焦点，避免卡片/备注因失焦退出编辑。
  wrapper.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || fromToolbarOrLink(event)) return;
    event.stopPropagation();
  });
  wrapper.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  wrapper.addEventListener('click', (event) => {
    if (event.button !== 0 || fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const select = typeof window !== 'undefined' ? window.__selectCanvasMermaidDiagram : null;
    if (typeof select === 'function') {
      select(wrapper);
    } else {
      editTable();
    }
  });
  wrapper.addEventListener('dblclick', (event) => {
    if (fromToolbarOrLink(event)) return;
    event.preventDefault();
    event.stopPropagation();
    editTable();
  });

  return wrapper;
}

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

const ARROW_DIRECTIONS = {
  ArrowUp: ['up', -1],
  ArrowLeft: ['left', -1],
  ArrowDown: ['down', 1],
  ArrowRight: ['right', 1],
};

function handleSelectedTablePreviewKey(view, event) {
  if (event.key !== 'Escape' || event.isComposing) return false;
  if (!view.dom.querySelector('.table-live-preview.pele-selected')) return false;
  const deselect = typeof window !== 'undefined' ? window.__deselectCanvasMermaidDiagram : null;
  if (typeof deselect === 'function') deselect();
  else view.dom.querySelectorAll('.table-live-preview.pele-selected').forEach(el => el.classList.remove('pele-selected'));
  return true;
}

function handleArrowIntoTablePreview(view, event) {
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
  if (!target || !isTableNode(target.node)) return false;
  const decorations = tableLivePreviewKey.getState(state);
  if (!decorations || decorations.find(target.pos, target.pos + target.node.nodeSize).length === 0) return false;
  const anchorPos = dir > 0 ? target.pos + 1 : target.pos + target.node.nodeSize - 1;
  const sel = TextSelection.near(state.doc.resolve(anchorPos), dir > 0 ? 1 : -1);
  view.dispatch(state.tr.setSelection(sel).scrollIntoView());
  return true;
}

function buildDecorations(state) {
  const { from, to } = state.selection;
  const decorations = [];
  state.doc.descendants((node, pos) => {
    if (!isTableNode(node)) return;
    const contentStart = pos + 1;
    const contentEnd = pos + node.nodeSize - 1;
    if (from <= contentEnd && to >= contentStart) return false;
    const tableHtml = serializeTableNodeHtml(state.schema, node);
    if (!tableHtml) return false;
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'table-live-source-hidden' }));
    decorations.push(Decoration.widget(pos, (view, getPos) => buildTablePreviewDom(view, getPos, tableHtml), {
      side: -1,
      key: `table-live-${hashHtml(tableHtml)}`,
      ignoreSelection: true,
      stopEvent: () => true,
    }));
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

export default Extension.create({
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
        view: () => ({
          update: (view, prevState) => {
            if (view.state.selection.eq(prevState.selection) && view.state.doc.eq(prevState.doc)) return;
            if (!view.dom.querySelector('.table-live-preview.pele-selected')) return;
            const deselect = typeof window !== 'undefined' ? window.__deselectCanvasMermaidDiagram : null;
            if (typeof deselect === 'function') deselect();
            else view.dom.querySelectorAll('.table-live-preview.pele-selected').forEach(el => el.classList.remove('pele-selected'));
          },
        }),
        props: {
          decorations: state => tableLivePreviewKey.getState(state),
          handleKeyDown: (view, event) => handleSelectedTablePreviewKey(view, event) || handleArrowIntoTablePreview(view, event),
          handleDOMEvents: {
            // 文末是表格时，点击其下方空白处新起一行普通段落，便于继续输入
            mousedown: (view, event) => {
              if (event.button !== 0 || event.target !== view.dom || !view.editable) return false;
              const { doc, schema } = view.state;
              const last = doc.lastChild;
              if (!last || !isTableNode(last) || !schema.nodes.paragraph) return false;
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
        },
      }),
    ];
  },
});
