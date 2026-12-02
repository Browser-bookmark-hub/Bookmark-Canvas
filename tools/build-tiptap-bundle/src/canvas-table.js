import { getHTMLFromFragment } from '@tiptap/core';
import { Table } from '@tiptap/extension-table';
import { Fragment } from '@tiptap/pm/model';

/**
 * 历史 HTML 表格兼容节点：
 * - 普通 pipe Markdown 表格与剪贴板粘贴的规整表格一律走 CanvasMarkdownTable（纯文本块）；
 * - 旧卡片中已有的 <table>（含合并单元格、colwidth 等富结构）由此节点承接，
 *   防止观察态与局部编辑时被压扁成普通段落。
 */
export default Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          let simple = node.childCount > 0;
          node.forEach((row, _offset, rowIndex) => {
            row.forEach((cell) => {
              const paragraph = cell.firstChild;
              let hasNonTextChild = false;
              if (paragraph && paragraph.type.name === 'paragraph') {
                paragraph.forEach((child) => {
                  if (!child.isText) {
                    hasNonTextChild = true;
                  }
                });
              }
              if (
                cell.type.name !== (rowIndex === 0 ? 'tableHeader' : 'tableCell') ||
                cell.attrs.colspan > 1 || cell.attrs.rowspan > 1 || cell.attrs.colwidth || cell.attrs.align ||
                cell.childCount !== 1 || !paragraph || paragraph.type.name !== 'paragraph' ||
                hasNonTextChild ||
                (paragraph.attrs.textAlign && paragraph.attrs.textAlign !== 'left')
              ) {
                simple = false;
              }
            });
          });
          if (!simple) {
            state.write(getHTMLFromFragment(Fragment.from(node), node.type.schema));
            state.closeBlock(node);
            return;
          }
          const wasInTable = state.inTable;
          state.inTable = true;
          node.forEach((row, _offset, rowIndex) => {
            state.write('| ');
            row.forEach((cell, _cellOffset, columnIndex) => {
              if (columnIndex) state.write(' | ');
              const cellState = new state.constructor(state.nodes, state.marks, state.options);
              cellState.inTable = true;
              cellState.render(cell.firstChild);
              state.write(cellState.out.replace(/\|/g, '\\|'));
            });
            state.write(' |');
            state.ensureNewLine();
            if (rowIndex === 0) {
              state.write(`| ${Array(row.childCount).fill('---').join(' | ')} |`);
              state.ensureNewLine();
            }
          });
          state.inTable = wasInTable;
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
});
