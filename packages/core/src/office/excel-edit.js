// Reads and edits existing .xlsx workbooks. Cell formats, column widths, charts and everything else not named in an
// edit stay as they are; inserting or removing rows moves formulas, merged cells, charts and filters along.
import { chartXml, CHART_TYPE } from './chart.js';
import { calculate, cellXml, chartAnchor, checkSheetName, DRAWING_TYPE, emptyDrawing, layoutSheet, readValue, sheetChart, writeSheet } from './excel.js';
import { cellName, createEvaluator, formulaProblem, parseCell, parseRange, quoteSheet, rangeName, shiftFormula, shiftSpan, shownFormula, storedFormula, tokenize, translateFormula, Unsupported } from './formula.js';
import { builtinFormat, dateSerial, formatCode, formatValue, isDateFormat } from './numfmt.js';
import { eastAsianFont, palette } from './theme.js';
import { textWidth } from './metrics.js';
import { paletteOf } from './word-edit.js';
import { all, attr, clone, dig, esc, fragment, kid, kids, local, setAttr, textOf } from './xml.js';

const MAX_RECALCULATED = 30_000;
const at = (row, column) => row * 16384 + column;
const TOTAL_LABEL = /^(?:合计|总计|總計|合計|小计|小計|汇总|彙總|total|sum|grand total)/i;

export class Workbook {
  constructor(pkg) {
    this.pkg = pkg;
    this.part = pkg.main();
    this.root = this.part && pkg.tree(this.part);
    if (!this.root || local(this.root) !== 'workbook') throw new Error('不是有效的 Excel（xlsx）文件');
    this.date1904 = ['1', 'true'].includes(attr(kid(this.root, 'workbookPr'), 'date1904'));
    const strings = pkg.relOf(this.part, 'sharedStrings')?.path;
    this.strings = strings && pkg.has(strings) ? kids(pkg.tree(strings), 'si').map(si => kids(si).filter(node => ['t', 'r'].includes(local(node))).map(node => (local(node) === 't' ? textOf(node) : textOf(kid(node, 't')))).join('')) : [];
    const styles = pkg.relOf(this.part, 'styles')?.path;
    this.styles = styles && pkg.has(styles) ? pkg.tree(styles) : null;
    this.codes = new Map(kids(kid(this.styles, 'numFmts'), 'numFmt').map(node => [Number(attr(node, 'numFmtId')), attr(node, 'formatCode') ?? 'General']));
    this.sheets = kids(kid(this.root, 'sheets'), 'sheet').map(node => this.open(node)).filter(Boolean);
  }
  open(node) {
    const rel = this.pkg.rel(this.part, attr(node, 'r:id'));
    if (!rel?.type.endsWith('/worksheet') || !this.pkg.has(rel.path)) return null;
    const tree = this.pkg.tree(rel.path);
    const sheet = { node, name: attr(node, 'name') ?? '', part: rel.path, tree, data: kid(tree, 'sheetData'), hidden: (attr(node, 'state') ?? 'visible') !== 'visible' };
    this.index(sheet);
    return sheet;
  }
  /** Finds every cell and writes shared formulas out, so each cell stands on its own. */
  index(sheet) {
    sheet.cells = new Map();
    sheet.rows = new Map();
    sheet.height = 0;
    sheet.width = 0;
    const shared = new Map();
    let row = -1;
    for (const node of kids(sheet.data, 'row')) {
      row = attr(node, 'r') ? Number(attr(node, 'r')) - 1 : row + 1;
      setAttr(node, 'r', row + 1);
      sheet.rows.set(row, node);
      let column = -1;
      for (const cell of kids(node, 'c')) {
        column = parseCell(attr(cell, 'r'))?.column ?? column + 1;
        setAttr(cell, 'r', cellName(row, column));
        sheet.cells.set(at(row, column), cell);
        const formula = kid(cell, 'f');
        if (formula && attr(formula, 't') === 'shared') {
          const id = attr(formula, 'si');
          if (textOf(formula)) shared.set(id, { text: textOf(formula), row, column });
          const master = shared.get(id);
          if (master) { formula.attrs = []; formula.children = [esc(translateFormula(master.text, row - master.row, column - master.column))]; }
        }
        if (kids(cell).length) { sheet.height = Math.max(sheet.height, row + 1); sheet.width = Math.max(sheet.width, column + 1); }
      }
    }
  }
  sheet(name) {
    if (name === undefined && this.sheets.length === 1) return this.sheets[0];
    const found = this.sheets.find(sheet => sheet.name === name) ?? this.sheets.find(sheet => sheet.name.toLowerCase() === String(name ?? '').toLowerCase());
    if (!found) throw new Error(`${name === undefined ? '请用 sheet 指明工作表' : `没有工作表“${name}”`}，现有：${this.sheets.map(sheet => sheet.name).join('、')}`);
    return found;
  }
  format(cell) {
    const xf = kids(kid(this.styles, 'cellXfs'), 'xf')[Number(attr(cell, 's') ?? 0)];
    const id = Number(attr(xf, 'numFmtId') ?? 0);
    return this.codes.get(id) ?? builtinFormat(id);
  }
  /** { value } or { formula, value } as stored in the file. */
  read(cell) {
    if (!cell) return null;
    const type = attr(cell, 't');
    const raw = kid(cell, 'v') ? textOf(kid(cell, 'v')) : null;
    const value = type === 's' ? this.strings[Number(raw)] ?? '' : type === 'inlineStr' ? all(kid(cell, 'is') ?? cell, 't').map(textOf).join('') : raw === null ? null
      : type === 'b' ? raw === '1' : type === 'e' ? { error: raw } : type === 'str' ? raw : type === 'd' ? dateSerial(raw) : Number(raw);
    const formula = kid(cell, 'f');
    return formula ? { formula: `=${shownFormula(textOf(formula))}`, value, array: attr(formula, 't') === 'array' || attr(formula, 't') === 'dataTable' } : { value };
  }
  shown(cell) {
    const content = this.read(cell);
    if (!content) return '';
    const code = this.format(cell);
    return formatValue(this.date1904 && typeof content.value === 'number' && isDateFormat(code) ? content.value + 1462 : content.value, code);
  }
  /** A style like `base` with another number format. */
  styleWith(base, code) {
    const list = kid(this.styles, 'cellXfs');
    const xf = clone(kids(list, 'xf')[Number(base ?? 0)] ?? kids(list, 'xf')[0]);
    let id = [...this.codes].find(([, known]) => known === code)?.[0] ?? { General: 0, 0: 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '@': 49 }[code];
    if (id === undefined) {
      id = Math.max(163, ...this.codes.keys()) + 1;
      this.codes.set(id, code);
      let formats = kid(this.styles, 'numFmts');
      if (!formats) { formats = { name: 'numFmts', attrs: [['count', '0']], children: [] }; this.styles.children.unshift(formats); }
      formats.children.push({ name: 'numFmt', attrs: [['numFmtId', String(id)], ['formatCode', esc(code)]], children: [] });
      setAttr(formats, 'count', kids(formats).length);
    }
    setAttr(setAttr(xf, 'numFmtId', id), 'applyNumberFormat', 1);
    return this.addStyle(xf);
  }
  addStyle(xf) {
    const list = kid(this.styles, 'cellXfs');
    const text = JSON.stringify(xf);
    this.known ??= new Map(kids(list, 'xf').map((node, i) => [JSON.stringify(node), i]).reverse());
    if (!this.known.has(text)) { this.known.set(text, kids(list, 'xf').length); list.children.push(xf); setAttr(list, 'count', kids(list, 'xf').length); }
    return this.known.get(text);
  }
  rowNode(sheet, row) {
    if (sheet.rows.has(row)) return sheet.rows.get(row);
    const node = { name: sheet.data.name.replace('sheetData', 'row'), attrs: [['r', String(row + 1)]], children: [] };
    const next = sheet.data.children.findIndex(child => typeof child !== 'string' && Number(attr(child, 'r')) > row + 1);
    sheet.data.children.splice(next < 0 ? sheet.data.children.length : next, 0, node);
    sheet.rows.set(row, node);
    return node;
  }
  write(sheet, row, column, input, format, model) {
    if (row >= 1048576 || column >= 16384) throw new Error('单元格位置超出 Excel 的范围');
    const old = sheet.cells.get(at(row, column));
    if (this.read(old)?.array) throw new Error(`${cellName(row, column)} 属于数组公式，不能单独修改`);
    let style = attr(old ?? model, 's');
    const current = old || model ? this.format(old ?? model) : 'General';
    const code = format ? formatCode(format) : current;
    const cell = readValue(input, code);
    if (this.date1904 && isDateFormat(code) && typeof cell.value === 'number' && typeof input === 'string') cell.value -= 1462;
    if (cell.formula) { const problem = formulaProblem(cell.formula); if (problem) throw new Error(`${cellName(row, column)} 的公式有误：${problem}`); }
    if (format && code !== current) style = this.styleWith(style, code);
    const prefix = sheet.data.name.replace('sheetData', '');
    const node = fragment(cellXml(row, column, { ...cell, style: style ?? 0 }))[0];
    if (prefix) (function rename(item) { if (typeof item !== 'string') { item.name = prefix + item.name; item.children.forEach(rename); } })(node);
    if (style === undefined) setAttr(node, 's', null);
    const parent = this.rowNode(sheet, row);
    if (old) parent.children[parent.children.indexOf(old)] = node;
    else {
      const next = parent.children.findIndex(child => typeof child !== 'string' && parseCell(attr(child, 'r'))?.column > column);
      parent.children.splice(next < 0 ? parent.children.length : next, 0, node);
      setAttr(parent, 'spans', null);
    }
    sheet.cells.set(at(row, column), node);
    sheet.height = Math.max(sheet.height, row + 1);
    sheet.width = Math.max(sheet.width, column + 1);
    // A longer number would show as ####; the column grows with it.
    if (typeof cell.value === 'number') this.widen(sheet, column, formatValue(cell.value, code));
  }
  widen(sheet, column, text) {
    const need = textWidth(text, 11) / 6.1 + 2;
    for (const col of kids(kid(sheet.tree, 'cols'), 'col')) {
      if (Number(attr(col, 'min')) === column + 1 && Number(attr(col, 'max')) === column + 1 && Number(attr(col, 'width')) < need) setAttr(setAttr(col, 'width', Math.round(need * 100) / 100), 'customWidth', 1);
    }
  }
  last(sheet) {
    let row = sheet.height - 1;
    while (row >= 0 && !kids(sheet.rows.get(row), 'c').some(cell => { const content = this.read(cell); return content && (content.formula || (content.value !== null && content.value !== '')); })) row--;
    return row;
  }
  /** Whether a row sums up the rows above it. */
  isTotal(sheet, row) {
    return kids(sheet.rows.get(row), 'c').some(cell => {
      const content = this.read(cell);
      if (typeof content?.value === 'string' && !content.formula && TOTAL_LABEL.test(content.value.trim())) return true;
      const ranges = content?.formula && /\b(?:SUM|AVERAGE|SUBTOTAL|COUNTA?|MAX|MIN)\(/i.test(content.formula) ? content.formula.match(/\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/gi) ?? [] : [];
      return ranges.some(text => { const range = parseRange(text); return range.bottom === row - 1 && range.bottom > range.top; });
    });
  }

  /** Inserts (count > 0) or removes (count < 0) rows at 0-based `from`. */
  shiftRows(sheet, from, count) {
    const { pkg } = this;
    if (pkg.relOf(sheet.part, 'pivotTable')) throw new Error(`工作表“${sheet.name}”含有数据透视表，不能插入或删除行。请直接修改单元格`);
    if (pkg.relOf(sheet.part, 'comments') || pkg.relOf(sheet.part, 'threadedComment')) throw new Error(`工作表“${sheet.name}”含有批注，插入或删除行会让批注错位。请直接修改单元格`);
    const end = from - count;
    for (const cell of sheet.cells.values()) if (this.read(cell)?.array) throw new Error(`工作表“${sheet.name}”含有数组公式，不能插入或删除行`);
    sheet.data.children = sheet.data.children.filter(child => {
      if (typeof child === 'string') return false;
      const row = Number(attr(child, 'r')) - 1;
      if (count < 0 && row >= from && row < end) return false;
      if (row >= from) {
        setAttr(child, 'r', row + count + 1);
        for (const cell of kids(child, 'c')) setAttr(cell, 'r', cellName(row + count, parseCell(attr(cell, 'r')).column));
      }
      return true;
    });
    const move = (text, grow = false) => { const range = parseRange(text); if (!range) return text; const next = shiftSpan(range, from, count, grow); return next ? rangeName({ ...range, ...next }) : null; };
    const moveAll = (node, key, grow) => { const next = (attr(node, key) ?? '').split(/\s+/).filter(Boolean).map(text => move(text, grow)).filter(Boolean).join(' '); setAttr(node, key, next); return next; };
    const drop = (parent, name, keep) => { const holder = parent; holder.children = holder.children.filter(child => typeof child === 'string' || local(child) !== name || keep(child)); };
    const { tree } = sheet;
    const merges = kid(tree, 'mergeCells');
    if (merges) { drop(merges, 'mergeCell', node => { const next = moveAll(node, 'ref'); return next && next.includes(':'); }); setAttr(merges, 'count', kids(merges).length); if (!kids(merges).length) tree.children.splice(tree.children.indexOf(merges), 1); }
    drop(tree, 'conditionalFormatting', node => moveAll(node, 'sqref', true));
    const checks = kid(tree, 'dataValidations');
    if (checks) { drop(checks, 'dataValidation', node => moveAll(node, 'sqref', true)); setAttr(checks, 'count', kids(checks).length); if (!kids(checks).length) tree.children.splice(tree.children.indexOf(checks), 1); }
    const links = kid(tree, 'hyperlinks');
    if (links) { drop(links, 'hyperlink', node => moveAll(node, 'ref')); if (!kids(links).length) tree.children.splice(tree.children.indexOf(links), 1); }
    if (kid(tree, 'autoFilter')) moveAll(kid(tree, 'autoFilter'), 'ref', true);
    for (const rel of pkg.relsOf(sheet.part, 'table')) {
      const table = pkg.tree(rel.path);
      const totals = Number(attr(table, 'totalsRowCount') ?? 0);
      const range = parseRange(attr(table, 'ref'));
      if (count > 0 && from === range.bottom + 1 && !totals) setAttr(table, 'ref', rangeName({ ...range, bottom: range.bottom + count })); else moveAll(table, 'ref');
      const filter = kid(table, 'autoFilter');
      if (filter) { const now = parseRange(attr(table, 'ref')); setAttr(filter, 'ref', rangeName({ ...now, bottom: now.bottom - totals })); }
    }
    const drawing = pkg.relOf(sheet.part, 'drawing')?.path;
    for (const anchor of drawing ? kids(pkg.tree(drawing)) : []) for (const name of ['from', 'to']) {
      const row = dig(anchor, name, 'row');
      if (row && Number(textOf(row)) >= from) row.children = [String(Math.max(from, Number(textOf(row)) + count))];
    }
    this.index(sheet);
    const rewrite = own => text => shiftFormula(text, { sheet: sheet.name, own, at: from, count });
    this.eachFormula(rewrite);
  }
  /** Applies change(ownSheet)(text) to formulas in cells, rules, names and charts. */
  eachFormula(change) {
    const { pkg } = this;
    const apply = (node, how) => { const text = textOf(node); const next = text && how(text); if (next && next !== text) node.children = [esc(next)]; };
    for (const sheet of this.sheets) {
      const how = change(sheet.name);
      for (const cell of sheet.cells.values()) { const formula = kid(cell, 'f'); if (formula) apply(formula, how); }
      for (const name of ['formula', 'formula1', 'formula2']) all(sheet.tree, name).forEach(node => apply(node, how));
      for (const rel of pkg.relsOf(sheet.part, 'drawing')) for (const chart of pkg.relsOf(rel.path, 'chart')) all(pkg.tree(chart.path), 'f').forEach(node => apply(node, how));
    }
    kids(kid(this.root, 'definedNames'), 'definedName').forEach(node => apply(node, change('')));
  }

  /** Recalculates stored results; returns the cells whose formula fails now and did not before. */
  recalculate() {
    const formulas = this.sheets.flatMap(sheet => [...sheet.cells].filter(([, cell]) => kid(cell, 'f')).map(([key, cell]) => ({ sheet, key, cell })));
    const calc = kid(this.root, 'calcPr');
    if (calc) setAttr(calc, 'fullCalcOnLoad', 1);
    else {
      const before = ['oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst'];
      const next = this.root.children.findIndex(child => before.includes(local(child)));
      this.root.children.splice(next < 0 ? this.root.children.length : next, 0, { name: this.root.name.replace('workbook', 'calcPr'), attrs: [['calcId', '191029'], ['fullCalcOnLoad', '1']], children: [] });
    }
    const chain = this.pkg.relOf(this.part, 'calcChain');
    if (chain) { this.pkg.removeRel(this.part, chain.id); this.pkg.remove(chain.path); }
    if (formulas.length > MAX_RECALCULATED || this.date1904) return { errors: [], unsupported: formulas.length };
    const by = new Map(this.sheets.map(sheet => [sheet.name, sheet]));
    const value = createEvaluator({
      sheets: [...by.keys()], names: new Set(kids(kid(this.root, 'definedNames'), 'definedName').map(node => (attr(node, 'name') ?? '').toLowerCase())),
      cell: (name, row, column) => { const content = this.read(by.get(name).cells.get(at(row, column))); return content && (content.array ? { value: content.value } : content.formula ? { formula: content.formula } : content); },
      size: name => ({ rows: by.get(name).height, columns: by.get(name).width }),
    });
    const errors = [];
    let unsupported = 0;
    for (const { sheet, key, cell } of formulas) {
      if (this.read(cell).array) continue;
      const [row, column] = [Math.floor(key / 16384), key % 16384];
      let result;
      try { result = value(sheet.name, row, column); } catch (error) { if (!(error instanceof Unsupported)) errors.push(`${quoteSheet(sheet.name)}!${cellName(row, column)}：${error.message}`); else unsupported++; continue; }
      const old = this.read(cell).value;
      if (result?.error) {
        if (!old?.error) errors.push(`${quoteSheet(sheet.name)}!${cellName(row, column)} 结果是 ${result.error === '#CIRCULAR!' ? '循环引用' : result.error}`);
        if (result.error === '#CIRCULAR!') continue;
      }
      const prefix = cell.name.slice(0, -1);
      cell.children = cell.children.filter(child => local(child) !== 'v');
      setAttr(cell, 't', result?.error ? 'e' : typeof result === 'string' ? 'str' : typeof result === 'boolean' ? 'b' : null);
      cell.children.push({ name: `${prefix}v`, attrs: [], children: [esc(result?.error ?? (typeof result === 'boolean' ? Number(result) : result))] });
      if (typeof result === 'number') this.widen(sheet, column, formatValue(result, this.format(cell)));
    }
    this.refreshCharts();
    return { errors, unsupported };
  }
  /** Charts keep a copy of their numbers; without this a preview would show the old ones. */
  refreshCharts() {
    for (const sheet of this.sheets) for (const rel of this.pkg.relsOf(sheet.part, 'drawing')) for (const chart of this.pkg.relsOf(rel.path, 'chart')) {
      for (const ref of [...all(this.pkg.tree(chart.path), 'numRef'), ...all(this.pkg.tree(chart.path), 'strRef')]) {
        const [, quoted, plain, area] = /^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/.exec(textOf(kid(ref, 'f'))) ?? [];
        const target = this.sheets.find(item => item.name === (quoted?.replace(/''/g, "'") ?? plain));
        const range = target && parseRange(area);
        const cache = kid(ref, 'numCache') ?? kid(ref, 'strCache');
        if (!range || !cache || (range.bottom - range.top + 1) * (range.right - range.left + 1) > 5000) continue;
        const cells = [];
        for (let r = range.top; r <= range.bottom; r++) for (let c = range.left; c <= range.right; c++) cells.push(target.cells.get(at(r, c)));
        const prefix = cache.name.split(':')[0];
        const isNumber = local(cache) === 'numCache';
        cache.children = [...kids(cache, 'formatCode'), ...fragment(`<${prefix}:ptCount val="${cells.length}"/>${cells.map((cell, i) => { const v = isNumber ? this.read(cell)?.value : this.shown(cell); return (isNumber ? typeof v === 'number' : v) ? `<${prefix}:pt idx="${i}"><${prefix}:v>${esc(v)}</${prefix}:v></${prefix}:pt>` : ''; }).join('')}`)];
      }
    }
  }
}

/** Looks for new sheets, added to the styles the workbook already has. */
class AddedStyles {
  constructor(book, language) { this.book = book; this.colors = palette(paletteOf(book.pkg, book.pkg.relOf(book.part, 'theme')?.path)); this.font = attr(dig(book.styles, 'fonts', 'font', 'name'), 'val') ?? eastAsianFont(language); }
  add(group, xml) { const list = kid(this.book.styles, group); list.children.push(...fragment(xml)); setAttr(list, 'count', kids(list).length); return kids(list).length - 1; }
  id(look) {
    this.cache ??= new Map();
    const key = JSON.stringify(look);
    if (this.cache.has(key)) return this.cache.get(key);
    const { bold, italic, color, size = 11, fill, bottom, top, format = 'General', align, wrap } = look;
    const font = this.add('fonts', `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}<sz val="${size}"/>${color ? `<color rgb="FF${color}"/>` : '<color theme="1"/>'}<name val="${esc(this.font)}"/></font>`);
    const fillId = fill ? this.add('fills', `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const side = (name, value) => (value ? `<${name} style="${value.split(' ')[0]}"><color rgb="FF${value.split(' ')[1]}"/></${name}>` : `<${name}/>`);
    const border = top || bottom ? this.add('borders', `<border><left/><right/>${side('top', top)}${side('bottom', bottom)}<diagonal/></border>`) : 0;
    const base = this.book.addStyle(fragment(`<xf numFmtId="0" fontId="${font}" fillId="${fillId}" borderId="${border}" xfId="0" applyFont="1"${fillId ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''} applyAlignment="1"><alignment${align ? ` horizontal="${align}"` : ''} vertical="center"${wrap ? ' wrapText="1"' : ''}/></xf>`)[0]);
    const id = format === 'General' ? base : this.book.styleWith(base, format);
    this.cache.set(key, id);
    return id;
  }
}

export function describeExcel(pkg, { sheet, range, limit = 60 } = {}) {
  const book = new Workbook(pkg);
  const head = `Excel 工作簿，${book.sheets.length} 个工作表：${book.sheets.map(item => `${item.name}（${item.height} 行 × ${item.width} 列${item.hidden ? '，已隐藏' : ''}）`).join('、')}`;
  const chosen = sheet === undefined ? book.sheets.slice(0, 6) : [book.sheet(sheet)];
  const area = range ? parseRange(range) : null;
  if (range && !area) throw new Error(`区域“${range}”无效，写法如 A1:F40`);
  const most = sheet === undefined && book.sheets.length > 1 ? Math.max(8, Math.floor(limit / chosen.length)) : limit;
  const out = chosen.map(item => {
    const box = { top: area?.top ?? 0, left: area?.left ?? 0, bottom: Math.min(area?.bottom ?? Infinity, item.height - 1), right: Math.min(area?.right ?? Infinity, item.width - 1, (area?.left ?? 0) + 29) };
    const lines = [];
    let row = box.top;
    for (; row <= box.bottom && lines.length < most; row++) {
      const cells = [];
      for (let column = box.left; column <= box.right; column++) {
        const cell = item.cells.get(at(row, column));
        const content = book.read(cell);
        if (!content || (content.value === null && !content.formula)) continue;
        cells.push(`${cellName(row, column)}=${book.shown(cell).replace(/\s*\n\s*/g, ' / ').slice(0, 120)}${content.formula ? ` {${content.formula.slice(0, 160)}}` : ''}`);
      }
      if (cells.length) lines.push(cells.join(' | '));
    }
    const charts = pkg.relsOf(item.part, 'drawing').reduce((sum, rel) => sum + pkg.relsOf(rel.path, 'chart').length, 0);
    return `## ${item.name}${charts ? `（${charts} 个图表）` : ''}\n${lines.join('\n') || '（空表）'}${row <= box.bottom ? `\n…用 sheet、range（如 A${row + 1}:${cellName(Math.min(item.height, row + limit) - 1, box.right)}）继续读取` : ''}`;
  });
  return `${head}\n大括号里是公式。\n${out.join('\n')}`;
}

export function editExcel(pkg, edits, { language = 'zh-CN' } = {}) {
  const book = new Workbook(pkg);
  if (!book.styles) throw new Error('这个工作簿缺少样式信息，无法安全修改');
  const done = [];
  const rowsOf = edit => { if (!Array.isArray(edit.rows) || !edit.rows.length || edit.rows.some(row => !Array.isArray(row))) throw new Error(`${edit.op} 需要 rows（二维数组）`); return edit.rows; };
  const fillRows = (sheet, first, rows, model) => {
    const source = sheet.rows.get(model);
    const width = Math.max(...rows.map(row => row.length), ...kids(source, 'c').map(cell => parseCell(attr(cell, 'r')).column + 1));
    rows.forEach((values, r) => {
      for (let column = 0; column < width; column++) {
        const above = sheet.cells.get(at(model, column));
        let value = values[column];
        // A calculated column carries on by itself.
        if (value === undefined || value === null) { const formula = book.read(above)?.formula; if (formula) value = `=${translateFormula(formula.slice(1), first + r - model, 0)}`; }
        if (value === undefined && !above) continue;
        book.write(sheet, first + r, column, value ?? null, undefined, above);
      }
      const height = attr(source, 'ht');
      if (height && attr(source, 'customHeight')) setAttr(setAttr(book.rowNode(sheet, first + r), 'ht', height), 'customHeight', 1);
    });
  };
  for (const edit of edits) {
    switch (edit.op) {
      case 'set': case 'set_range': {
        const sheet = book.sheet(edit.sheet);
        const start = parseCell(edit.cell);
        if (!start) throw new Error(`单元格地址“${edit.cell}”无效`);
        const values = edit.op === 'set' ? [[edit.value]] : edit.values;
        if (!Array.isArray(values) || values.some(row => !Array.isArray(row))) throw new Error('set_range 需要 values（二维数组）');
        values.forEach((row, r) => row.forEach((value, c) => book.write(sheet, start.row + r, start.column + c, value, edit.format)));
        done.push(`${sheet.name}!${edit.cell}${edit.op === 'set' ? '' : ` 起 ${values.length} 行`}`);
        break;
      }
      case 'append_rows': {
        const sheet = book.sheet(edit.sheet);
        const rows = rowsOf(edit);
        let last = book.last(sheet);
        const total = last > 0 && book.isTotal(sheet, last);
        if (total) { last--; book.shiftRows(sheet, last + 1, rows.length); }
        else if (last >= 0) for (const rel of pkg.relsOf(sheet.part, 'table')) { const table = pkg.tree(rel.path); const area = parseRange(attr(table, 'ref')); if (area.bottom === last && !Number(attr(table, 'totalsRowCount') ?? 0)) { const ref = rangeName({ ...area, bottom: last + rows.length }); setAttr(table, 'ref', ref); if (kid(table, 'autoFilter')) setAttr(kid(table, 'autoFilter'), 'ref', ref); } }
        if (!total && last > 0) book.eachFormula(own => text => shiftFormula(text, { sheet: sheet.name, own, at: last + 1, count: rows.length }));
        fillRows(sheet, last + 1, rows, Math.max(0, last));
        done.push(`${sheet.name} 增加 ${rows.length} 行${total ? '（在合计行之前）' : ''}`);
        break;
      }
      case 'insert_rows': {
        const sheet = book.sheet(edit.sheet);
        const rows = rowsOf(edit);
        const after = Number(edit.after);
        if (!Number.isInteger(after) || after < 1) throw new Error('insert_rows 需要 after（行号，新行插在它下面）');
        book.shiftRows(sheet, after, rows.length);
        fillRows(sheet, after, rows, after === 1 && sheet.rows.has(after + rows.length) ? after + rows.length : after - 1);
        done.push(`${sheet.name} 第 ${after} 行后插入 ${rows.length} 行`);
        break;
      }
      case 'delete_rows': {
        const sheet = book.sheet(edit.sheet);
        const row = Number(edit.row);
        const count = Number(edit.count ?? 1);
        if (!Number.isInteger(row) || row < 1 || !Number.isInteger(count) || count < 1) throw new Error('delete_rows 需要 row（起始行号）和 count');
        book.shiftRows(sheet, row - 1, -count);
        done.push(`${sheet.name} 删除第 ${row}${count > 1 ? `–${row + count - 1}` : ''} 行`);
        break;
      }
      case 'add_sheet': {
        const spec = edit.content ?? {};
        const name = checkSheetName(spec.name ?? edit.name, kids(kid(book.root, 'sheets')).map(node => attr(node, 'name') ?? ''));
        const laid = layoutSheet({ ...spec, name }, new AddedStyles(book, language));
        // Formulas may point at existing sheets, so the results come from the whole workbook afterwards.
        const { problems } = calculate([laid]);
        const syntax = problems.filter(problem => problem.fatal);
        if (syntax.length) throw new Error(syntax.map(problem => problem.text).join('；'));
        for (const cell of laid.grid.values()) if (cell.result?.error) delete cell.result;
        const part = pkg.freeName('xl/worksheets/sheet#.xml');
        writeSheet(pkg, laid, part);
        const sheets = kid(book.root, 'sheets');
        const id = Math.max(0, ...kids(sheets).map(node => Number(attr(node, 'sheetId')) || 0)) + 1;
        const node = { name: `${sheets.name.slice(0, -6)}sheet`, attrs: [['name', esc(name)], ['sheetId', String(id)], ['r:id', pkg.addRel(book.part, 'worksheet', part)]], children: [] };
        sheets.children.push(node);
        book.sheets.push(book.open(node));
        done.push(`新增工作表“${name}”`);
        break;
      }
      case 'rename_sheet': {
        const sheet = book.sheet(edit.sheet);
        const name = checkSheetName(edit.name, book.sheets.filter(item => item !== sheet).map(item => item.name));
        const old = sheet.name;
        book.eachFormula(() => text => tokenize(text).map(token => (token.type === 'sheet' && token.text.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase() === old.toLowerCase() ? `${quoteSheet(name)}!` : token.text)).join(''));
        setAttr(sheet.node, 'name', name);
        sheet.name = name;
        done.push(`工作表“${old}”改名为“${name}”`);
        break;
      }
      case 'add_chart': {
        const sheet = book.sheet(edit.sheet);
        const header = [];
        for (let column = 0; column < sheet.width; column++) header.push(book.shown(sheet.cells.get(at(0, column))));
        let last = book.last(sheet);
        if (last > 1 && book.isTotal(sheet, last)) last--;
        const chart = sheetChart(edit.chart ?? {}, { sheet: sheet.name, columns: header, first: 1, last, at: (row, column) => { const cell = sheet.cells.get(at(row, column)); return cell ? { value: book.read(cell).value, format: book.format(cell), text: book.shown(cell) } : null; } });
        let drawing = pkg.relOf(sheet.part, 'drawing')?.path;
        if (!drawing) {
          drawing = pkg.freeName('xl/drawings/drawing#.xml');
          pkg.set(drawing, emptyDrawing, DRAWING_TYPE);
          const id = pkg.addRel(sheet.part, 'drawing', drawing);
          if (!sheet.tree.attrs.some(([name]) => name === 'xmlns:r')) sheet.tree.attrs.push(['xmlns:r', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships']);
          const later = ['legacyDrawing', 'legacyDrawingHF', 'drawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];
          const next = sheet.tree.children.findIndex(child => later.includes(local(child)));
          sheet.tree.children.splice(next < 0 ? sheet.tree.children.length : next, 0, { name: sheet.tree.name.replace('worksheet', 'drawing'), attrs: [['r:id', id]], children: [] });
        }
        const root = pkg.tree(drawing);
        const name = pkg.freeName('xl/charts/chart#.xml');
        pkg.set(name, chartXml(chart, { size: 10 }), CHART_TYPE);
        const place = edit.chart.position ? parseCell(edit.chart.position) : null;
        const below = Math.max(1, ...kids(root).map(anchor => Number(textOf(dig(anchor, 'to', 'row') ?? dig(anchor, 'from', 'row')) || 0) + (kid(anchor, 'to') ? 2 : 15)));
        const id = Math.max(1, ...all(root, 'cNvPr').map(node => Number(attr(node, 'id')) || 0)) + 1;
        root.children.push(...fragment(chartAnchor({ row: place?.row ?? (kids(root).length ? below : 1), column: place?.column ?? sheet.width + 1, id, relation: pkg.addRel(drawing, 'chart', name), title: chart.title })));
        done.push(`${sheet.name} 增加图表`);
        break;
      }
      case 'replace_text': {
        if (!edit.find) throw new Error('replace_text 需要 find');
        let count = 0;
        for (const sheet of edit.sheet === undefined ? book.sheets : [book.sheet(edit.sheet)]) for (const [key, cell] of [...sheet.cells]) {
          const content = book.read(cell);
          if (typeof content.value !== 'string' || content.formula || !content.value.includes(edit.find)) continue;
          count += content.value.split(edit.find).length - 1;
          book.write(sheet, Math.floor(key / 16384), key % 16384, content.value.replaceAll(edit.find, () => String(edit.replace ?? '')), '@' === book.format(cell) ? '@' : undefined);
        }
        if (!count) throw new Error(`没有找到文字“${edit.find}”`);
        done.push(`替换“${edit.find}” ${count} 处`);
        break;
      }
      default: throw new Error(`Excel 修改操作“${edit.op}”不支持，可用：set、set_range、append_rows、insert_rows、delete_rows、add_sheet、rename_sheet、add_chart、replace_text`);
    }
  }
  for (const sheet of book.sheets) if (sheet.height && kid(sheet.tree, 'dimension')) setAttr(kid(sheet.tree, 'dimension'), 'ref', rangeName({ top: 0, left: 0, bottom: sheet.height - 1, right: Math.max(0, sheet.width - 1) }));
  const { errors, unsupported } = book.recalculate();
  const warnings = errors.slice(0, 12);
  if (unsupported) warnings.push(`有 ${unsupported} 个公式会在 Excel 或 WPS 打开时重新计算，未能提前核对`);
  return { done, warnings };
}
