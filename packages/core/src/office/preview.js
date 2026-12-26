// What the preview window shows, read from the saved file itself: paragraphs and tables, sheets, slides.
// Plain data only; the window draws it, so nothing in a document can run.
import { readChart } from './chart.js';
import { Workbook } from './excel-edit.js';
import { cellName, parseRange } from './formula.js';
import { Colors, Deck } from './slide-read.js';
import { WordFile, tableRows } from './word-edit.js';
import { all, attr, dig, kid, kids, local, textOf } from './xml.js';

const MAX_BLOCKS = 1200;
const MAX_ROWS = 300;
const MAX_COLUMNS = 40;
const MAX_SLIDES = 80;
const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };

/** Pictures as data URLs, within a total so a photo-heavy file stays openable. */
function pictures(pkg, budget = 24 * 1024 * 1024) {
  const seen = new Map();
  return path => {
    if (seen.has(path)) return seen.get(path);
    const type = IMAGE[path?.split('.').pop().toLowerCase()];
    const data = type && pkg.has(path) ? pkg.bytes(path) : null;
    let url = null;
    if (data && data.length <= budget) { budget -= data.length; url = `data:${type};base64,${data.toString('base64')}`; }
    seen.set(path, url);
    return url;
  };
}
const chartOf = (pkg, path, colors) => { const chart = path && pkg.has(path) ? readChart(pkg.tree(path)) : null; return chart && { ...chart, colors: colors.accents() }; };

// ---------------------------------------------------------------- Word

const ROMAN = [['m', 1000], ['cm', 900], ['d', 500], ['cd', 400], ['c', 100], ['xc', 90], ['l', 50], ['xl', 40], ['x', 10], ['ix', 9], ['v', 5], ['iv', 4], ['i', 1]];
const HAN = '零一二三四五六七八九';
function counter(value, format) {
  if (/Letter/.test(format)) { const letter = String.fromCharCode(97 + (value - 1) % 26).repeat(Math.ceil(value / 26)); return format.startsWith('upper') ? letter.toUpperCase() : letter; }
  if (/Roman/.test(format)) { let out = ''; for (const [mark, size] of ROMAN) while (value >= size) { out += mark; value -= size; } return format.startsWith('upper') ? out.toUpperCase() : out; }
  if (/chinese|ideograph|taiwanese/i.test(format) && value < 100) { const tens = Math.floor(value / 10); return `${tens ? (tens > 1 ? HAN[tens] : '') + '十' : ''}${value % 10 || !tens ? HAN[value % 10] : ''}`; }
  if (format === 'decimalZero') return String(value).padStart(2, '0');
  return String(value);
}

function previewWord(pkg) {
  const file = new WordFile(pkg);
  const picture = pictures(pkg);
  const theme = pkg.relOf(file.part, 'theme')?.path;
  const colors = new Colors(theme && pkg.has(theme) ? pkg.tree(theme) : undefined, null);
  const numbering = pkg.relOf(file.part, 'numbering')?.path;
  const numbers = numbering && pkg.has(numbering) ? pkg.tree(numbering) : null;
  const abstracts = new Map(kids(numbers, 'abstractNum').map(node => [attr(node, 'w:abstractNumId'), node]));
  const nums = new Map(kids(numbers, 'num').map(node => [attr(node, 'w:numId'), node]));
  const counts = new Map();
  const on = node => node && !['0', 'false', 'none'].includes(attr(node, 'w:val') ?? '1');
  const chain = style => { const out = []; for (let at = style; at && out.length < 12; at = file.styles.get(at.base)) out.push(at.node); return out; };
  const docRun = dig(file.defaults, 'rPrDefault', 'rPr');
  const normal = [...file.styles.values()].find(style => attr(style.node, 'w:default') === '1' && style.type === 'paragraph');

  function marker(props) {
    const num = kid(props.find(node => kid(node, 'numPr')), 'numPr');
    const id = attr(kid(num, 'numId'), 'w:val');
    if (!id || id === '0' || !nums.has(id)) return null;
    const level = Number(attr(kid(num, 'ilvl'), 'w:val')) || 0;
    const levels = kids(abstracts.get(attr(kid(nums.get(id), 'abstractNumId'), 'w:val')), 'lvl');
    const definition = levels.find(node => Number(attr(node, 'w:ilvl')) === level);
    if (!definition) return null;
    const format = attr(kid(definition, 'numFmt'), 'w:val') ?? 'decimal';
    const indent = (Number(attr(dig(definition, 'pPr', 'ind'), 'w:left') ?? attr(dig(definition, 'pPr', 'ind'), 'w:start')) || 420 * (level + 1)) / 20;
    if (format === 'bullet') return { text: '•', level, indent };
    if (!counts.has(id)) counts.set(id, []);
    const list = counts.get(id);
    const startOf = at => Number(attr(dig(kids(nums.get(id), 'lvlOverride').find(node => Number(attr(node, 'w:ilvl')) === at), 'startOverride'), 'w:val') ?? attr(kid(levels.find(node => Number(attr(node, 'w:ilvl')) === at), 'start'), 'w:val') ?? 1);
    list[level] = (list[level] ?? startOf(level) - 1) + 1;
    list.length = level + 1;
    const text = (attr(kid(definition, 'lvlText'), 'w:val') ?? '%1.').replace(/%(\d)/g, (_, n) => counter(list[n - 1] ?? startOf(n - 1), attr(kid(levels.find(node => Number(attr(node, 'w:ilvl')) === n - 1), 'numFmt'), 'w:val') ?? 'decimal'));
    return { text, level, indent };
  }
  function paragraph(node) {
    const own = kid(node, 'pPr');
    const styles = chain(file.styleOf(node) ?? normal);
    const props = [own, ...styles.map(style => kid(style, 'pPr')), dig(file.defaults, 'pPrDefault', 'pPr')].filter(Boolean);
    const base = [...styles.map(style => kid(style, 'rPr')), docRun].filter(Boolean);
    const extras = [];
    const runs = [];
    const look = run => {
      const direct = kid(run, 'rPr');
      const character = file.styles.get(attr(kid(direct, 'rStyle'), 'w:val'));
      const list = [direct, ...(character ? chain(character).map(style => kid(style, 'rPr')) : []), ...base].filter(Boolean);
      const first = name => list.map(item => kid(item, name)).find(Boolean);
      const tone = attr(first('color'), 'w:val');
      return {
        size: (Number(attr(first('sz'), 'w:val')) || 21) / 2, ...(on(first('b')) ? { bold: true } : {}), ...(on(first('i')) ? { italic: true } : {}), ...(on(first('strike')) ? { strike: true } : {}), ...(on(first('u')) ? { underline: true } : {}),
        ...(/^[0-9a-f]{6}$/i.test(tone ?? '') ? { color: `#${tone}` } : {}), ...(/code/.test(character?.name ?? '') ? { code: true } : {}),
      };
    };
    // Field codes (contents, page numbers) are instructions; only their shown result is text.
    let depth = 0;
    let hidden = 0;
    const walk = (parent, href) => {
      for (const child of kids(parent)) {
        const name = local(child);
        if (['pPr', 'rPr', 'del', 'moveFrom'].includes(name)) continue;
        if (name === 'r') {
          const kind = attr(kid(child, 'fldChar'), 'w:fldCharType');
          if (kind === 'begin') { depth++; hidden = depth; continue; }
          if (kind === 'separate') { hidden = 0; continue; }
          if (kind === 'end') { depth--; hidden = 0; continue; }
          if (hidden) continue;
          let text = '';
          const flush = () => { if (text) runs.push({ text, ...look(child), ...(href ? { link: true } : {}) }); text = ''; };
          for (const part of kids(child)) {
            const kind2 = local(part);
            if (kind2 === 't') text += textOf(part);
            else if (kind2 === 'tab') text += '\t';
            else if (kind2 === 'br') { if (attr(part, 'w:type') === 'page') extras.push({ type: 'pagebreak' }); else text += '\n'; }
            else if (['drawing', 'pict', 'AlternateContent', 'object'].includes(kind2)) {
              flush();
              const chart = all(part, 'chart')[0];
              const blip = all(part, 'blip')[0];
              const extent = all(part, 'extent')[0];
              const width = (Number(attr(extent, 'cx')) || 0) / 12700;
              const height = (Number(attr(extent, 'cy')) || 0) / 12700;
              if (chart) extras.push({ type: 'chart', width, height, chart: chartOf(pkg, pkg.rel(file.part, attr(chart, 'r:id'))?.path, colors) });
              else if (blip) extras.push({ type: 'image', width, height, src: picture(pkg.rel(file.part, attr(blip, 'r:embed'))?.path), alt: attr(all(part, 'docPr')[0], 'descr') ?? '' });
              else for (const inner of all(part, 'p')) extras.push(...paragraph(inner));
            }
          }
          flush();
        } else walk(child, name === 'hyperlink' ? true : href);
      }
    };
    walk(node, false);
    const pick = name => props.map(item => kid(item, name)).find(Boolean);
    const space = key => props.map(item => attr(kid(item, 'spacing'), key)).find(value => value !== undefined);
    const heading = file.headingLevel(node);
    const list = marker(props);
    const shade = attr(pick('shd'), 'w:fill');
    const out = [];
    if (on(pick('pageBreakBefore'))) out.push({ type: 'pagebreak' });
    if (runs.length || !extras.length) {
      out.push({
        type: 'paragraph', runs, align: { center: 'center', right: 'right', end: 'right' }[attr(pick('jc'), 'w:val')] ?? 'left', ...(heading !== null ? { heading } : {}), ...(list ? { list } : {}),
        before: (Number(space('w:before')) || 0) / 20, after: (Number(space('w:after')) || 0) / 20, line: space('w:lineRule') === 'exact' || space('w:lineRule') === 'atLeast' ? 0 : (Number(space('w:line')) || 240) / 240,
        indent: (Number(attr(pick('ind'), 'w:left') ?? attr(pick('ind'), 'w:start')) || 0) / 20, first: (Number(attr(pick('ind'), 'w:firstLine')) || 0) / 20,
        ...(/^[0-9a-f]{6}$/i.test(shade ?? '') ? { fill: `#${shade}` } : {}), ...(kid(pick('pBdr'), 'bottom') && !runs.length ? { rule: true } : {}),
      });
    }
    return [...out, ...extras];
  }
  function table(node) {
    const widths = kids(kid(node, 'tblGrid'), 'gridCol').map(col => Number(attr(col, 'w:w')) || 0);
    return { type: 'table', widths, rows: tableRows(node).slice(0, 300).map(row => row.map(cell => {
      const props = kid(cell, 'tcPr');
      const fill = attr(kid(props, 'shd'), 'w:fill');
      const merge = kid(props, 'vMerge');
      return { blocks: blocks(cell), ...(attr(kid(props, 'gridSpan'), 'w:val') ? { span: Number(attr(kid(props, 'gridSpan'), 'w:val')) } : {}), ...(/^[0-9a-f]{6}$/i.test(fill ?? '') ? { fill: `#${fill}` } : {}), ...(merge && attr(merge, 'w:val') !== 'restart' ? { merged: true } : {}) };
    })) };
  }
  function blocks(parent, out = []) {
    for (const node of kids(parent)) {
      if (out.length >= MAX_BLOCKS) break;
      const name = local(node);
      if (name === 'p') out.push(...paragraph(node));
      else if (name === 'tbl') out.push(table(node));
      else if (name === 'sdt') blocks(kid(node, 'sdtContent'), out);
    }
    return out;
  }
  const section = kid(file.body, 'sectPr');
  const size = (node, key, fallback) => (Number(attr(kid(section, node), key)) || fallback) / 20;
  const list = blocks(file.body);
  return { kind: 'docx', page: { width: size('pgSz', 'w:w', 11906), height: size('pgSz', 'w:h', 16838), left: size('pgMar', 'w:left', 1440), right: size('pgMar', 'w:right', 1440), top: size('pgMar', 'w:top', 1440), bottom: size('pgMar', 'w:bottom', 1440) }, blocks: list, truncated: list.length >= MAX_BLOCKS };
}

// ---------------------------------------------------------------- Excel

function previewExcel(pkg) {
  const book = new Workbook(pkg);
  const theme = pkg.relOf(book.part, 'theme')?.path;
  const colors = new Colors(theme && pkg.has(theme) ? pkg.tree(theme) : undefined, null);
  const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
  const tone = node => {
    if (!node) return null;
    let hex = attr(node, 'rgb')?.slice(-6) ?? colors.scheme.get(order[Number(attr(node, 'theme'))]);
    if (!/^[0-9a-f]{6}$/i.test(hex ?? '')) return null;
    const change = Number(attr(node, 'tint')) || 0;
    if (change) hex = [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16)).map(c => Math.round(change < 0 ? c * (1 + change) : c + (255 - c) * change).toString(16).padStart(2, '0')).join('');
    return `#${hex}`;
  };
  const group = (list, item) => kids(kid(book.styles, list), item);
  const [fonts, fills, borders, xfs] = [group('fonts', 'font'), group('fills', 'fill'), group('borders', 'border'), group('cellXfs', 'xf')];
  const looks = xfs.map(xf => {
    const font = fonts[Number(attr(xf, 'fontId')) || 0];
    const pattern = kid(fills[Number(attr(xf, 'fillId')) || 0], 'patternFill');
    const border = borders[Number(attr(xf, 'borderId')) || 0];
    const align = kid(xf, 'alignment');
    const color = tone(kid(font, 'color'));
    return {
      ...(kid(font, 'b') && attr(kid(font, 'b'), 'val') !== '0' ? { bold: true } : {}), ...(kid(font, 'i') ? { italic: true } : {}), ...(color ? { color } : {}), size: Number(attr(kid(font, 'sz'), 'val')) || 11,
      ...(attr(pattern, 'patternType') === 'solid' ? { fill: tone(kid(pattern, 'fgColor')) } : {}), ...(attr(align, 'horizontal') ? { align: attr(align, 'horizontal') } : {}), ...(attr(align, 'wrapText') === '1' ? { wrap: true } : {}),
      ...(attr(kid(border, 'top'), 'style') ? { top: tone(kid(kid(border, 'top'), 'color')) ?? '#999999' } : {}),
    };
  });
  const sheets = book.sheets.filter(sheet => !sheet.hidden).slice(0, 30).map(sheet => {
    const rows = Math.min(sheet.height, MAX_ROWS);
    const columns = Math.min(sheet.width, MAX_COLUMNS);
    const widths = Array.from({ length: columns }, () => Number(attr(kid(sheet.tree, 'sheetFormatPr'), 'defaultColWidth')) || 9);
    for (const col of kids(kid(sheet.tree, 'cols'), 'col')) for (let c = Number(attr(col, 'min')) - 1; c < Math.min(columns, Number(attr(col, 'max'))); c++) widths[c] = attr(col, 'hidden') === '1' ? 0 : Number(attr(col, 'width')) || 9;
    const covered = new Map();
    for (const merge of kids(kid(sheet.tree, 'mergeCells'), 'mergeCell')) {
      const range = parseRange(attr(merge, 'ref'));
      if (!range || range.top >= rows || range.left >= columns) continue;
      for (let r = range.top; r <= Math.min(range.bottom, rows - 1); r++) for (let c = range.left; c <= Math.min(range.right, columns - 1); c++) covered.set(cellName(r, c), r === range.top && c === range.left ? { rows: Math.min(range.bottom, rows - 1) - r + 1, columns: Math.min(range.right, columns - 1) - c + 1 } : null);
    }
    const data = Array.from({ length: rows }, (_, r) => ({
      height: Number(attr(sheet.rows.get(r), 'ht')) || 20,
      cells: Array.from({ length: columns }, (__, c) => {
        const merge = covered.get(cellName(r, c));
        if (merge === null) return { merged: true };
        const cell = sheet.cells.get(r * 16384 + c);
        if (!cell) return merge ? { text: '', merge } : null;
        const content = book.read(cell);
        return { text: book.shown(cell).slice(0, 2000), style: Number(attr(cell, 's')) || 0, ...(typeof content.value === 'number' ? { number: true } : {}), ...(content.value?.error ? { error: true } : {}), ...(content.formula ? { formula: content.formula.slice(0, 500) } : {}), ...(merge ? { merge } : {}) };
      }),
    }));
    const charts = pkg.relsOf(sheet.part, 'drawing').flatMap(rel => pkg.relsOf(rel.path, 'chart').map(chart => chartOf(pkg, chart.path, colors))).filter(Boolean);
    return { name: sheet.name, widths, rows: data, charts, total: { rows: sheet.height, columns: sheet.width } };
  });
  return { kind: 'xlsx', looks, sheets };
}

// ---------------------------------------------------------------- PowerPoint

function previewPowerPoint(pkg) {
  const deck = new Deck(pkg);
  const picture = pictures(pkg);
  const slides = deck.slides.slice(0, MAX_SLIDES).map(({ part }, i) => {
    const { colors } = deck.frame(part);
    const items = deck.items(part, { media: true }).filter(item => !(item.inherited && item.kind === 'other')).map(({ node, chartPart, name, grows, shrinks, ...item }) => {
      if (item.image) item.src = picture(item.image);
      delete item.image;
      if (item.chart) item.chart.colors = colors.accents();
      if (item.ph === 'sldNum') for (const para of item.paras ?? []) for (const run of para.runs) if (/^\d+$|#/.test(run.text)) run.text = String(i + 1);
      return item;
    });
    return { background: deck.background(part), items, notes: deck.notes(part) };
  });
  return { kind: 'pptx', width: deck.width / 12700, height: deck.height / 12700, slides, total: deck.slides.length };
}

export function previewOffice(pkg, kind) {
  return kind === 'docx' ? previewWord(pkg) : kind === 'xlsx' ? previewExcel(pkg) : previewPowerPoint(pkg);
}
