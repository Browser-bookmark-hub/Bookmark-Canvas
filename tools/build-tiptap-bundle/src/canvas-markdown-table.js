import { Node } from '@tiptap/core';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';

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

function findUnescapedPipePositions(line) {
  const positions = [];
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '|') positions.push(i);
  }
  return positions;
}

/**
 * 把表格预览中的 (rowIndex, colIndex) 精确映射回源码文本内的字符偏移。
 * 统一处理转义 `\|`、首竖线与省略首竖线的 GFM 行，供编辑态与观察态共用。
 */
export function resolvePipeTableCellOffset(sourceText, rowIndex, colIndex) {
  const text = String(sourceText || '');
  if (!Number.isInteger(rowIndex) || rowIndex < 0) return 0;
  const lines = text.split('\n');
  if (!lines.length) return 0;
  // row 0 = 源码第 0 行（表头），body 第 i 行 = 源码第 i + 1 行（跳过第 1 行定界行）
  const lineIndex = rowIndex === 0 ? 0 : Math.min(rowIndex + 1, lines.length - 1);
  let offset = 0;
  for (let i = 0; i < lineIndex; i++) offset += lines[i].length + 1;

  const lineText = lines[lineIndex] || '';
  const targetCol = Number.isInteger(colIndex) && colIndex > 0 ? colIndex : 0;
  const pipes = findUnescapedPipePositions(lineText);
  const trimmedStart = lineText.trimStart();
  const hasLeadingPipe = pipes.length > 0 && trimmedStart.startsWith('|');

  let colStart = 0;
  if (hasLeadingPipe) {
    if (targetCol < pipes.length) {
      colStart = pipes[targetCol] + 1;
    } else if (pipes.length > 0) {
      colStart = pipes[pipes.length - 1] + 1;
    }
  } else if (targetCol > 0) {
    if (targetCol - 1 < pipes.length) {
      colStart = pipes[targetCol - 1] + 1;
    } else if (pipes.length > 0) {
      colStart = pipes[pipes.length - 1] + 1;
    }
  }
  while (colStart < lineText.length && lineText[colStart] === ' ') colStart++;
  return offset + Math.min(colStart, lineText.length);
}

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

// 仅还原单元格里用于表格分列的 `\|`，保留 `\[`、`\]`、`\*` 等 CommonMark 转义符交由 markdown-it 处理
const unescapeTablePipes = (text) => {
  const s = String(text == null ? '' : text);
  if (s.indexOf('\\') === -1) return s.trim();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const next = s[i + 1];
      if (next === '\\') {
        out += '\\\\';
        i++;
        continue;
      }
      if (next === '|') {
        out += '|';
        i++;
        continue;
      }
    }
    out += s[i];
  }
  return out.trim();
};

const SAFE_LINK_PROTOCOL_RE = /^(?:https?:|mailto:|tel:|obsidian:|chrome-extension:)/i;
const SAFE_IMG_SRC_RE = /^(?:https?:|chrome-extension:|data:image\/(?:png|jpeg|jpg|gif|webp|bmp|ico);base64,)/i;
const SAFE_CELL_STYLE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[-+.\d%\s,/]+\)|[a-z]{1,32}|var\(--[a-z0-9_-]+(?:\s*,\s*[^;()]+)?\))$/i;

const CELL_ALLOWED_TAGS = new Set([
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'strike',
  'mark', 'code', 'span', 'font', 'sub', 'sup', 'br', 'img', 'kbd', 'small',
]);
const CELL_DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'svg', 'math',
  'form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup',
  'fieldset', 'legend', 'template', 'slot', 'meta', 'link', 'base', 'title',
  'xmp', 'frame', 'frameset', 'applet', 'video', 'audio', 'source', 'track',
  'canvas', 'html', 'head', 'body',
]);
const CELL_UNWRAP_TAGS = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
  'blockquote', 'pre', 'details', 'summary', 'section', 'article', 'aside',
  'main', 'nav', 'header', 'footer', 'figure', 'figcaption', 'dl', 'dt', 'dd',
  'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'caption', 'col', 'colgroup',
]);
const CELL_ALLOWED_ATTRS = new Set([
  'href', 'title', 'target', 'rel', 'class', 'style', 'color', 'src', 'alt', 'width', 'height',
]);

function findRawTagSpelling(rawHtml, lowerTag) {
  const esc = lowerTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = String(rawHtml || '').match(new RegExp(`<(${esc})(?=[\\s/>])`, 'i'));
  return m ? m[1] : lowerTag;
}

function sanitizeSafeLinkHref(href) {
  const raw = String(href || '').trim();
  if (!raw) return null;
  if (raw.startsWith('#')) return raw;
  const cleaned = raw.replace(/[\u0000-\u0020]+/g, '');
  if (SAFE_LINK_PROTOCOL_RE.test(cleaned)) return raw;
  return null;
}

function sanitizeCellInlineStyle(styleText) {
  const safe = [];
  String(styleText || '').split(';').forEach((decl) => {
    const idx = decl.indexOf(':');
    if (idx === -1) return;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!prop || !val || /["'<>\\;]|javascript:|expression\s*\(|url\s*\(/i.test(val)) return;
    if ((prop === 'color' || prop === 'background-color') && SAFE_CELL_STYLE_COLOR_RE.test(val)) {
      safe.push(`${prop}: ${val}`);
    } else if (prop === 'font-weight' && /^(?:bold|normal|[1-9]00)$/i.test(val)) {
      safe.push(`${prop}: ${val}`);
    } else if (prop === 'font-style' && /^(?:italic|normal|oblique)$/i.test(val)) {
      safe.push(`${prop}: ${val}`);
    } else if (prop === 'text-decoration' && /^(?:none|underline|line-through)(?:\s+(?:underline|line-through))*$/i.test(val)) {
      safe.push(`${prop}: ${val}`);
    }
  });
  return safe.join('; ');
}

function sanitizePreviewCellHtml(html) {
  const raw = String(html || '');
  if (!raw || raw.indexOf('<') === -1 || typeof document === 'undefined') return raw;
  const tpl = document.createElement('template');
  tpl.innerHTML = raw;
  const walk = (parent) => {
    Array.from(parent.childNodes || []).forEach((child) => {
      if (!child || child.nodeType !== 1) return;
      const tag = String(child.tagName || '').toLowerCase();
      if (CELL_DROP_TAGS.has(tag)) {
        child.remove();
        return;
      }
      if (!CELL_ALLOWED_TAGS.has(tag)) {
        if (CELL_UNWRAP_TAGS.has(tag)) {
          walk(child);
          const frag = child.ownerDocument.createDocumentFragment();
          while (child.firstChild) frag.appendChild(child.firstChild);
          child.replaceWith(frag);
          return;
        }
        // 形如 Array<string> / Foo<T> 的未知泛型标签：保留纯文本字面量（剥除任何属性），并继续清洗子节点
        walk(child);
        const literalName = findRawTagSpelling(raw, tag);
        const frag = child.ownerDocument.createDocumentFragment();
        frag.appendChild(child.ownerDocument.createTextNode(`<${literalName}>`));
        while (child.firstChild) frag.appendChild(child.firstChild);
        if (raw.toLowerCase().includes(`</${tag}>`)) {
          frag.appendChild(child.ownerDocument.createTextNode(`</${literalName}>`));
        }
        child.replaceWith(frag);
        return;
      }
      Array.from(child.attributes || []).forEach((attr) => {
        const name = String(attr.name || '').toLowerCase();
        if (name.startsWith('on') || !CELL_ALLOWED_ATTRS.has(name)) {
          child.removeAttribute(attr.name);
        }
      });
      if (tag === 'a') {
        const safeHref = sanitizeSafeLinkHref(child.getAttribute('href'));
        if (!safeHref) {
          child.replaceWith(child.ownerDocument.createTextNode(child.textContent || ''));
          return;
        }
        child.setAttribute('href', safeHref);
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener noreferrer');
      } else if (tag === 'img') {
        const rawSrc = String(child.getAttribute('src') || '').trim();
        if (!SAFE_IMG_SRC_RE.test(rawSrc.replace(/[\u0000-\u0020]+/g, ''))) {
          child.replaceWith(child.ownerDocument.createTextNode(child.getAttribute('alt') || ''));
          return;
        }
        ['width', 'height'].forEach((dim) => {
          if (child.hasAttribute(dim)) {
            const v = String(child.getAttribute(dim) || '').trim().toLowerCase();
            if (!/^\d+(?:px|%)?$/.test(v) && v !== 'auto') child.removeAttribute(dim);
          }
        });
      }
      if (child.hasAttribute('color')) {
        const col = String(child.getAttribute('color') || '').trim();
        if (!SAFE_CELL_STYLE_COLOR_RE.test(col)) child.removeAttribute('color');
      }
      if (child.hasAttribute('style')) {
        const safeStyle = sanitizeCellInlineStyle(child.getAttribute('style'));
        if (safeStyle) child.setAttribute('style', safeStyle);
        else child.removeAttribute('style');
      }
      walk(child);
    });
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

let sharedMd = null;
export const setSharedMarkdownIt = (md) => { sharedMd = md; };

const renderInlineMarkdown = (text) => {
  const plain = unescapeTablePipes(text);
  if (sharedMd && typeof sharedMd.renderInline === 'function') {
    try { return sanitizePreviewCellHtml(sharedMd.renderInline(plain)); } catch (_) { /* 回退纯文本 */ }
  }
  return escapeHtmlText(plain);
};

const TABLE_PREVIEW_HTML_CACHE_LIMIT = 48;
const tablePreviewHtmlCache = new Map();

function buildTableInnerHtmlCached(source) {
  if (tablePreviewHtmlCache.has(source)) {
    const hit = tablePreviewHtmlCache.get(source);
    tablePreviewHtmlCache.delete(source);
    tablePreviewHtmlCache.set(source, hit);
    return hit;
  }
  const parsed = parsePipeTableSource(source);
  if (!parsed) return null;
  const headCells = parsed.header.map((cell, i) => {
    const align = parsed.aligns[i] ? ` style="text-align: ${parsed.aligns[i]};"` : '';
    return `<th${align}>${renderInlineMarkdown(cell)}</th>`;
  }).join('');
  const bodyRows = parsed.rows.map((row) => {
    const tds = [];
    for (let i = 0; i < parsed.header.length; i++) {
      const align = parsed.aligns[i] ? ` style="text-align: ${parsed.aligns[i]};"` : '';
      tds.push(`<td${align}>${renderInlineMarkdown(row[i] || '')}</td>`);
    }
    return `<tr>${tds.join('')}</tr>`;
  }).join('');
  const html = `<thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody>`;
  if (tablePreviewHtmlCache.size >= TABLE_PREVIEW_HTML_CACHE_LIMIT) {
    tablePreviewHtmlCache.delete(tablePreviewHtmlCache.keys().next().value);
  }
  tablePreviewHtmlCache.set(source, html);
  return html;
}

/**
 * 把 pipe 表格源码渲染为 <table> DOM（仅预览用，不进文档）。
 * 渲染失败返回 null（调用方回退为纯文本展示）。
 */
export function buildTablePreviewDom(source) {
  const innerHtml = buildTableInnerHtmlCached(source);
  if (!innerHtml || typeof document === 'undefined') return null;
  const table = document.createElement('table');
  table.className = 'canvas-md-table-preview-table';
  table.innerHTML = innerHtml;
  return table;
}

function inlineDomToCellMarkdown(node) {
  if (!node) return '';
  if (node.nodeType === 3) {
    return String(node.textContent || '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
  }
  if (node.nodeType !== 1) return '';
  const tag = String(node.tagName || '').toLowerCase();
  const childrenMd = () => Array.from(node.childNodes || []).map(inlineDomToCellMarkdown).join('');
  switch (tag) {
    case 'br':
      return ' ';
    case 'strong':
    case 'b': {
      const c = childrenMd();
      return c ? `**${c}**` : '';
    }
    case 'em':
    case 'i': {
      const c = childrenMd();
      return c ? `*${c}*` : '';
    }
    case 'del':
    case 's':
    case 'strike': {
      const c = childrenMd();
      return c ? `~~${c}~~` : '';
    }
    case 'u': {
      const c = childrenMd();
      return c ? `<u>${c}</u>` : '';
    }
    case 'code': {
      const c = String(node.textContent || '').replace(/\u200B/g, '');
      return c ? `\`${c}\`` : '';
    }
    case 'mark': {
      const c = childrenMd();
      return c ? `==${c}==` : '';
    }
    case 'a': {
      const href = sanitizeSafeLinkHref(node.getAttribute('href'));
      const text = childrenMd() || href || '';
      if (!href) return text;
      const escapedText = text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
      const dest = /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, '')}>` : href;
      return `[${escapedText}](${dest})`;
    }
    case 'img': {
      const src = String(node.getAttribute('src') || '').trim();
      if (!SAFE_IMG_SRC_RE.test(src.replace(/[\u0000-\u0020]+/g, ''))) return node.getAttribute('alt') || '';
      const alt = String(node.getAttribute('alt') || '').replace(/[\[\]]/g, '');
      return `![${alt}](${src})`;
    }
    case 'span':
    case 'font': {
      const c = childrenMd();
      if (!c) return '';
      const rawColor = tag === 'font'
        ? String(node.getAttribute('color') || '').trim()
        : String((node.style && node.style.color) || '').trim();
      if (rawColor && SAFE_CELL_STYLE_COLOR_RE.test(rawColor)) {
        return `<span style="color:${rawColor};">${c}</span>`;
      }
      return c;
    }
    default:
      return childrenMd();
  }
}

function getHtmlCellAlign(cell) {
  if (!cell || cell.nodeType !== 1) return '';
  const direct = String((cell.style && cell.style.textAlign) || cell.getAttribute('align') || '').trim().toLowerCase();
  if (/^(?:left|center|right)$/.test(direct)) return direct;
  const onlyP = cell.children && cell.children.length === 1 && cell.firstElementChild && String(cell.firstElementChild.tagName || '').toLowerCase() === 'p'
    ? cell.firstElementChild
    : null;
  if (!onlyP) return '';
  const pAlign = String((onlyP.style && onlyP.style.textAlign) || onlyP.getAttribute('align') || '').trim().toLowerCase();
  return /^(?:left|center|right)$/.test(pAlign) ? pAlign : '';
}

/**
 * 将结构规整的 HTML <table> 转为 GFM pipe 表格源码；含合并单元格/多段落/<br>等复杂结构时返回 null。
 */
export function htmlTableElementToPipeMarkdown(tableEl, { allowHeadless = false } = {}) {
  if (!tableEl || tableEl.nodeType !== 1) return null;
  const rows = Array.from(tableEl.querySelectorAll('tr')).filter(row => row.closest('table') === tableEl);
  if (rows.length < 2) return null;

  const isComplex = rows.some((row, rowIndex) => {
    const cells = Array.from(row.children || []).filter(c => c.tagName === 'TH' || c.tagName === 'TD');
    if (!cells.length) return true;
    return cells.some((cell) => {
      if (!allowHeadless) {
        const expected = rowIndex === 0 ? 'TH' : 'TD';
        if (cell.tagName !== expected) return true;
      }
      if ((cell.colSpan || 1) > 1 || (cell.rowSpan || 1) > 1) return true;
      if (cell.querySelector('table, ul, ol, blockquote, pre, details, br')) return true;
      if (cell.querySelectorAll('p').length > 1) return true;
      return false;
    });
  });
  if (isComplex) return null;

  const rowCells = rows.map(r => Array.from(r.children || []).filter(c => c.tagName === 'TH' || c.tagName === 'TD'));
  const maxCols = Math.max(...rowCells.map(c => c.length), 0);
  if (maxCols === 0) return null;

  const toEscapedCell = (cell) => {
    const onlyP = cell.children && cell.children.length === 1 && cell.firstElementChild && String(cell.firstElementChild.tagName || '').toLowerCase() === 'p'
      ? cell.firstElementChild
      : null;
    const raw = (onlyP ? Array.from(onlyP.childNodes) : Array.from(cell.childNodes)).map(inlineDomToCellMarkdown).join('');
    return raw.replace(/[\r\n]+/g, ' ').trim().replace(/\|/g, '\\|');
  };

  const firstCells = rowCells[0] || [];
  const header = [];
  const sep = [];
  for (let i = 0; i < maxCols; i++) {
    header.push(firstCells[i] ? toEscapedCell(firstCells[i]) : '');
    const align = getHtmlCellAlign(firstCells[i]);
    sep.push(align === 'center' ? ':---:' : (align === 'right' ? '---:' : (align === 'left' ? ':---' : '---')));
  }
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
  ];
  for (let r = 1; r < rowCells.length; r++) {
    const cells = [];
    for (let c = 0; c < maxCols; c++) {
      cells.push(rowCells[r][c] ? toEscapedCell(rowCells[r][c]) : '');
    }
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

function tryConvertSingleRootHtmlTable(html, { allowHeadless = true } = {}) {
  if (!html || typeof document === 'undefined' || !/<table[\s>]/i.test(html)) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const meaningful = Array.from(tpl.content.childNodes || []).filter((n) => {
    if (n.nodeType === 3) return String(n.textContent || '').trim() !== '';
    return n.nodeType === 1 && !/^(meta|link|style|title)$/i.test(n.tagName || '');
  });
  if (meaningful.length !== 1 || String(meaningful[0].tagName || '').toUpperCase() !== 'TABLE') return null;
  return htmlTableElementToPipeMarkdown(meaningful[0], { allowHeadless });
}

function convertPortableTablesInPastedHtml(html) {
  if (!html || typeof document === 'undefined' || !/<table[\s>]/i.test(html)) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  let changed = false;
  tpl.content.querySelectorAll('table').forEach((tableEl) => {
    if (tableEl.closest('pre')) return;
    const pipeMd = htmlTableElementToPipeMarkdown(tableEl, { allowHeadless: true });
    if (!pipeMd) return;
    const pre = document.createElement('pre');
    pre.setAttribute('data-canvas-md-table', '');
    const code = document.createElement('code');
    code.textContent = pipeMd;
    pre.appendChild(code);
    tableEl.replaceWith(pre);
    changed = true;
  });
  return changed ? tpl.innerHTML : html;
}

function buildPipeTemplateRow(colCount, useOuterPipes) {
  const count = Math.max(1, colCount || 1);
  if (useOuterPipes) {
    return '| ' + Array(count).fill(' ').join(' | ') + ' |';
  }
  return Array(count).fill(' ').join(' | ');
}

function isLineInsidePipeTable(lines, lineIdx, currentLine) {
  if (!hasPipe(currentLine)) return false;
  if (currentLine.trimStart().startsWith('|') || isDelimRow(currentLine)) return true;
  const prevLine = lineIdx > 0 ? lines[lineIdx - 1] : '';
  const nextLine = lineIdx + 1 < lines.length ? lines[lineIdx + 1] : '';
  if (isDelimRow(nextLine) || isDelimRow(prevLine)) return true;
  return lines.some((l, idx) => idx !== lineIdx && isDelimRow(l));
}

function serializeParagraphWithInlineMarks(editor, paragraphNode, fallbackText) {
  if (!paragraphNode) return fallbackText;
  let hasInlineFormatting = false;
  paragraphNode.forEach((child) => {
    if (!child.isText || (child.marks && child.marks.length > 0)) {
      hasInlineFormatting = true;
    }
  });
  if (!hasInlineFormatting) return fallbackText;
  const ser = editor && editor.storage && editor.storage.markdown && editor.storage.markdown.serializer;
  if (ser && typeof ser.serialize === 'function') {
    try {
      const wrapped = editor.state.schema.topNodeType.create({}, [paragraphNode]);
      const md = String(ser.serialize(wrapped) || '').trimEnd();
      if (md) return md;
    } catch (_) { }
  }
  return fallbackText;
}

function tryConvertHandTypedParagraphToTable(editor, nodeType) {
  const { state } = editor;
  const { selection } = state;
  const { $from, empty } = selection;
  if (!empty || $from.parent.type.name !== 'paragraph' || $from.depth !== 1) return false;

  // 情况 A：段落内通过 Shift+Enter（hardBreak）手打了 `| A | B |\n| --- | --- |`
  const curLines = [];
  const lineChildBuckets = [[]];
  let curPart = '';
  let hasUnsupported = false;
  $from.parent.forEach((child) => {
    if (child.isText) {
      curPart += child.text || '';
      lineChildBuckets[lineChildBuckets.length - 1].push(child);
    } else if (child.type && child.type.name === 'hardBreak') {
      curLines.push(curPart);
      curPart = '';
      lineChildBuckets.push([]);
    } else {
      hasUnsupported = true;
    }
  });
  curLines.push(curPart);

  if (!hasUnsupported && curLines.length >= 2) {
    const headerLine = curLines[curLines.length - 2];
    const delimLine = curLines[curLines.length - 1];
    if (hasPipe(headerLine) && isDelimRow(delimLine)
      && splitRowCells(headerLine.trim()).length === splitRowCells(delimLine.trim()).length
      && $from.parentOffset >= $from.parent.content.size - delimLine.length) {
      const colCount = splitRowCells(headerLine.trim()).length;
      const useOuter = headerLine.trimStart().startsWith('|');
      const headerChildren = lineChildBuckets[lineChildBuckets.length - 2] || [];
      const headerParagraph = headerChildren.length
        ? state.schema.nodes.paragraph.create({}, headerChildren)
        : null;
      const serializedHeader = serializeParagraphWithInlineMarks(editor, headerParagraph, headerLine);
      const tableText = `${serializedHeader.trimEnd()}\n${delimLine.trimEnd()}\n${buildPipeTemplateRow(colCount, useOuter)}`;
      const tableNode = nodeType.create({}, state.schema.text(tableText));

      const rawPrefixBuckets = lineChildBuckets.slice(0, -2);
      const keptPrefixBuckets = rawPrefixBuckets.filter((bucket, i) => curLines[i] !== '');
      return editor.commands.command(({ tr }) => {
        const from = $from.before();
        const to = $from.after();
        const nodes = [];
        if (keptPrefixBuckets.length) {
          const hardBreakType = state.schema.nodes.hardBreak;
          const paraContent = [];
          keptPrefixBuckets.forEach((bucket, idx) => {
            if (idx > 0 && hardBreakType) {
              paraContent.push(hardBreakType.create());
            }
            paraContent.push(...bucket);
          });
          nodes.push(state.schema.nodes.paragraph.create({}, paraContent));
        }
        nodes.push(tableNode);
        tr.replaceWith(from, to, nodes);
        const tablePos = keptPrefixBuckets.length ? from + nodes[0].nodeSize : from;
        const firstRowStart = tableText.lastIndexOf('\n') + 1 + (useOuter ? 2 : 0);
        tr.setSelection(TextSelection.create(tr.doc, tablePos + 1 + firstRowStart));
        tr.scrollIntoView();
        return true;
      });
    }
  }

  // 情况 B：先输入 `| A | B |` 回车，再输入 `| --- | --- |` 后回车
  const curText = $from.parent.textContent;
  if (!isDelimRow(curText)) return false;
  const idx = $from.index(0);
  if (idx <= 0) return false;
  const prevNode = state.doc.child(idx - 1);
  if (!prevNode || prevNode.type.name !== 'paragraph') return false;
  const headerText = serializeParagraphWithInlineMarks(editor, prevNode, prevNode.textContent);
  if (!hasPipe(headerText)) return false;
  const colCount = splitRowCells(headerText.trim()).length;
  if (colCount !== splitRowCells(curText.trim()).length) return false;

  const useOuter = headerText.trimStart().startsWith('|');
  const tableText = `${headerText.trimEnd()}\n${curText.trimEnd()}\n${buildPipeTemplateRow(colCount, useOuter)}`;
  const tableNode = nodeType.create({}, state.schema.text(tableText));
  return editor.commands.command(({ tr }) => {
    const from = $from.before() - prevNode.nodeSize;
    const to = $from.after();
    tr.replaceWith(from, to, tableNode);
    const firstRowStart = tableText.lastIndexOf('\n') + 1 + (useOuter ? 2 : 0);
    tr.setSelection(TextSelection.create(tr.doc, from + 1 + firstRowStart));
    tr.scrollIntoView();
    return true;
  });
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

  addProseMirrorPlugins() {
    const nodeType = this.type;
    return [
      ...(this.parent?.() || []),
      new Plugin({
        key: new PluginKey('canvasMarkdownTablePaste'),
        props: {
          transformPastedHTML(html) {
            return convertPortableTablesInPastedHtml(html);
          },
          handlePaste(view, event) {
            const cd = event && event.clipboardData;
            if (!cd) return false;
            const html = cd.getData ? String(cd.getData('text/html') || '') : '';
            const plain = cd.getData ? String(cd.getData('text/plain') || '') : '';
            const isInternalCanvasHtml = cd.types && Array.from(cd.types).includes('application/x-bookmark-canvas-html');

            let pipeMd = null;
            if (isInternalCanvasHtml && plain.trim() && parsePipeTableSource(plain.trim())) {
              if (!html || tryConvertSingleRootHtmlTable(html, { allowHeadless: true }) !== null) {
                pipeMd = plain.replace(/\r\n?/g, '\n').trim();
              }
            }
            if (!pipeMd && html) {
              pipeMd = tryConvertSingleRootHtmlTable(html, { allowHeadless: true });
            }
            if (!pipeMd) return false;

            const { state } = view;
            const tableNode = nodeType.create({}, state.schema.text(pipeMd));
            const tr = state.tr.replaceSelectionWith(tableNode).scrollIntoView();
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      // 智能 Enter：pipe 表格的行是逻辑行，绝不能在行中间劈开（会产生无效表格）。
      Enter: ({ editor }) => {
        const { state } = editor;
        const { selection } = state;
        const { $from, $to, empty } = selection;

        if ($from.parent.type !== this.type) {
          return tryConvertHandTypedParagraphToTable(editor, this.type);
        }
        if ($to.parent.type !== this.type) return false;

        const fullText = $from.parent.textContent;
        const contentStart = $from.start();

        // 若当前有非空选区：先删除选中内容，绝不放行给默认换行把表格行从中间劈断
        if (!empty) {
          const fromOffset = selection.from - contentStart;
          const toOffset = selection.to - contentStart;
          const crossesLine = fullText.slice(fromOffset, toOffset).indexOf('\n') !== -1;
          if (crossesLine) {
            return editor.commands.command(({ tr }) => {
              tr.delete(selection.from, selection.to);
              tr.setSelection(Selection.near(tr.doc.resolve(selection.from)));
              tr.scrollIntoView();
              return true;
            });
          }
        }

        const effectiveOffset = selection.from - contentStart;
        const text = empty
          ? fullText
          : (fullText.slice(0, selection.from - contentStart) + fullText.slice(selection.to - contentStart));

        const lines = text.split('\n');
        let acc = 0;
        let lineIdx = 0;
        let lineStart = 0;
        let lineEnd = text.length;
        for (let i = 0; i < lines.length; i++) {
          const end = acc + lines[i].length;
          if (effectiveOffset <= end || i === lines.length - 1) {
            lineIdx = i;
            lineStart = acc;
            lineEnd = end;
            break;
          }
          acc = end + 1;
        }
        const currentLine = lines[lineIdx] || '';
        const nextLine = lineIdx + 1 < lines.length ? lines[lineIdx + 1] : '';
        const isHeaderRow = isDelimRow(nextLine);

        // 空行：跳出表格（删除该空行，避免遗留垃圾空行）
        if (currentLine.trim() === '') {
          return editor.chain().command(({ tr }) => {
            if (!empty) tr.delete(selection.from, selection.to);
            const delFrom = lineStart > 0 ? contentStart + lineStart - 1 : contentStart + lineStart;
            const delTo = contentStart + lineEnd;
            if (delTo > delFrom) tr.delete(delFrom, delTo);
            return true;
          }).exitCode().run();
        }

        const isPipeRow = isLineInsidePipeTable(lines, lineIdx, currentLine);
        // 全空数据行（非表头且非定界行）：用户没填内容就按 Enter = 删除该行并跳出表格
        if (isPipeRow && !isHeaderRow && !isDelimRow(currentLine)) {
          const cells = splitRowCells(currentLine.trim());
          if (cells.length > 0 && cells.every(c => c.trim() === '')) {
            return editor.chain().command(({ tr }) => {
              if (!empty) tr.delete(selection.from, selection.to);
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
            if (!empty) tr.delete(selection.from, selection.to);
            const absEnd = contentStart + lineEnd;
            tr.insertText('\n', absEnd);
            tr.setSelection(Selection.near(tr.doc.resolve(absEnd + 1)));
            return true;
          });
        }

        // 有效表格行：生成同列数空行模板
        const colCount = splitRowCells(currentLine.trim()).length || 1;
        const useOuter = currentLine.trimStart().startsWith('|');
        const template = buildPipeTemplateRow(colCount, useOuter);

        // 表头行（下一行是定界行）时插到定界行之后
        let insertAfterLineEnd = lineEnd;
        if (isHeaderRow) {
          insertAfterLineEnd = lineEnd + 1 + nextLine.length;
        }

        return editor.commands.command(({ tr }) => {
          if (!empty) tr.delete(selection.from, selection.to);
          const absPos = contentStart + insertAfterLineEnd;
          tr.insertText('\n' + template, absPos);
          const cursorPos = absPos + 1 + (useOuter ? 2 : 0);
          tr.setSelection(Selection.near(tr.doc.resolve(cursorPos)));
          tr.scrollIntoView();
          return true;
        });
      },
      // 方向键跳出（Mermaid 同款）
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
      // 起始位置退格：退出表格（节点转普通段落，不并入上方标题/块）
      Backspace: () => {
        const { empty, $anchor } = this.editor.state.selection;
        if (!empty || $anchor.parent.type.name !== this.name) return false;
        if ($anchor.parentOffset === 0 || !$anchor.parent.textContent.length) {
          return this.editor.commands.clearNodes();
        }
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
