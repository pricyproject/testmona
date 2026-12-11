import { marked } from 'marked';
import TurndownService from 'turndown';

// Markdown <-> HTML conversion, split out of the TipTap editor module so
// read-only pages (public docs, release notes) don't pull the whole editor
// bundle in just to render Markdown.

const turndown = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '_',
});

turndown.addRule('taskListItems', {
  filter: (node) =>
    node.nodeName === 'LI' && (node.parentNode as HTMLElement | null)?.getAttribute?.('data-type') === 'taskList',
  replacement: (content, node) => {
    const checked = (node as HTMLElement).getAttribute('data-checked') === 'true';
    return `- [${checked ? 'x' : ' '}] ${content.replace(/^\s+|\s+$/g, '')}\n`;
  },
});

turndown.addRule('taskLists', {
  filter: (node) => node.nodeName === 'UL' && (node as HTMLElement).getAttribute('data-type') === 'taskList',
  replacement: (content) => `\n${content}\n`,
});

turndown.addRule('fencedCodeBlockWithLang', {
  filter: (node) => node.nodeName === 'PRE' && !!(node.firstChild && node.firstChild.nodeName === 'CODE'),
  replacement: (_content, node) => {
    const code = (node as HTMLElement).querySelector('code');
    const text = code?.textContent || '';
    const className = code?.getAttribute('class') || '';
    const langMatch = className.match(/language-([\w-]+)/);
    const lang = langMatch ? langMatch[1] : '';
    return `\n\n\`\`\`${lang}\n${text.replace(/\n$/, '')}\n\`\`\`\n\n`;
  },
});

const escapeHtmlText = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Read a column's persisted pixel width from a cell's TipTap `data-colwidth`
// attribute (a comma list for merged cells; the first entry is this column).
const cellWidth = (cell: Element): number | null => {
  const raw = cell.getAttribute('data-colwidth');
  if (!raw) return null;
  const n = parseInt(raw.split(',')[0], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

// Serialize HTML tables into canonical Markdown (default turndown drops tables).
// Plain tables become portable GFM; tables with resized columns or merged cells
// are emitted as raw HTML so the column widths / spans survive the round-trip —
// the editor restores them from `data-colwidth` and the reader honors <colgroup>.
turndown.addRule('gfmTable', {
  filter: 'table',
  replacement: (_content, node) => {
    const table = node as HTMLTableElement;
    const rows = Array.from(table.querySelectorAll('tr'));
    if (!rows.length) return '';
    const rowCells = rows.map((row) => Array.from(row.querySelectorAll('th,td')));
    const colCount = Math.max(...rowCells.map((cells) => cells.length));

    // Column widths from cell data-colwidth, falling back to a <colgroup>.
    const colEls = Array.from(table.querySelectorAll('colgroup > col'));
    const widths: (number | null)[] = [];
    for (let c = 0; c < colCount; c++) {
      let w: number | null = null;
      for (const cells of rowCells) {
        if (cells[c]) { w = cellWidth(cells[c]); if (w) break; }
      }
      if (!w && colEls[c]) {
        const m = (colEls[c].getAttribute('style') || '').match(/width:\s*([\d.]+)px/);
        if (m) w = Math.round(parseFloat(m[1]));
      }
      widths.push(w);
    }
    const hasWidths = widths.some(Boolean);
    const hasMerges = rowCells.some((cells) =>
      cells.some((cell) => Number(cell.getAttribute('colspan') || 1) > 1 || Number(cell.getAttribute('rowspan') || 1) > 1),
    );

    if (hasWidths || hasMerges) {
      const colgroup = hasWidths
        ? `<colgroup>${widths.map((w) => (w ? `<col style="width: ${w}px">` : '<col>')).join('')}</colgroup>`
        : '';
      const rowsHtml = rows.map((row) => {
        const cells = Array.from(row.querySelectorAll('th,td'));
        const cellsHtml = cells.map((cell) => {
          const tag = cell.nodeName.toLowerCase();
          const attrs: string[] = [];
          const dc = cell.getAttribute('data-colwidth');
          if (dc) attrs.push(`data-colwidth="${dc}"`);
          const w = cellWidth(cell);
          if (w) attrs.push(`style="width: ${w}px"`);
          const cs = cell.getAttribute('colspan');
          if (cs && cs !== '1') attrs.push(`colspan="${cs}"`);
          const rs = cell.getAttribute('rowspan');
          if (rs && rs !== '1') attrs.push(`rowspan="${rs}"`);
          const text = escapeHtmlText((cell.textContent || '').replace(/\r?\n+/g, ' ').trim());
          return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${text}</${tag}>`;
        }).join('');
        return `<tr>${cellsHtml}</tr>`;
      }).join('');
      return `\n\n<table>${colgroup}<tbody>${rowsHtml}</tbody></table>\n\n`;
    }

    const cellText = (cell: Element) =>
      (cell.textContent || '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();
    const matrix = rowCells.map((cells) => cells.map(cellText));
    const padded = matrix.map((row) => {
      const copy = row.slice();
      while (copy.length < colCount) copy.push('');
      return copy;
    });
    const toLine = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const header = padded[0];
    const separator = header.map(() => '---');
    const body = padded.slice(1);
    return `\n\n${[toLine(header), toLine(separator), ...body.map(toLine)].join('\n')}\n\n`;
  },
});

marked.setOptions({ gfm: true, breaks: false });

export function markdownToHtml(md: string): string {
  if (!md) return '';
  try {
    return marked.parse(md, { async: false }) as string;
  } catch {
    return md;
  }
}

export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  try {
    return turndown.turndown(html);
  } catch {
    return html;
  }
}
