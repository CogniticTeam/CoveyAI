// Creates .xlsx workbooks from a compact description.
import { chartXml, CHART_TYPE, CHART_TYPES, normalizeChart } from './chart.js';
import { cellName, columnName, createEvaluator, formulaProblem, parseCell, parseRange, quoteSheet, rangeName, storedFormula, Unsupported } from './formula.js';
import { dateSerial, formatCode, formatValue, isDateFormat } from './numfmt.js';
import { CONTENT_TYPES, documentProperties, OfficePackage } from './package.js';
import { eastAsianFont, languageOf, palette, themeXml, THEME_TYPE, tint } from './theme.js';
import { textWidth } from './metrics.js';
import { esc, XML_HEAD } from './xml.js';

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
export const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const MAX_CELLS = 400_000;
const TOTALS = { sum: 'SUM', average: 'AVERAGE', min: 'MIN', max: 'MAX', count: 'COUNTA' };
export const CELL_STYLES = ['title', 'subtitle', 'header', 'label', 'input', 'total', 'note'];

/** Cell looks, kept once each. */
class Styles {
  constructor(theme, language) {
    this.colors = palette(theme);
    this.font = eastAsianFont(language);
    this.fonts = [];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    this.formats = new Map();
    this.xfs = [];
    this.id({});
  }
  put(list, xml) { const at = list.indexOf(xml); return at >= 0 ? at : list.push(xml) - 1; }
  id({ bold = false, italic = false, color = '', size = 11, fill = '', bottom = '', top = '', format = 'General', align = '', wrap = false, middle = true }) {
    const font = this.put(this.fonts, `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}<sz val="${size}"/>${color ? `<color rgb="FF${color}"/>` : '<color theme="1"/>'}<name val="${esc(this.font)}"/><family val="2"/></font>`);
    const fillId = fill ? this.put(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const side = (name, value) => (value ? `<${name} style="${value.split(' ')[0]}"><color rgb="FF${value.split(' ')[1]}"/></${name}>` : `<${name}/>`);
    const border = this.put(this.borders, `<border><left/><right/>${side('top', top)}${side('bottom', bottom)}<diagonal/></border>`);
    const number = this.format(format);
    return this.put(this.xfs, `<xf numFmtId="${number}" fontId="${font}" fillId="${fillId}" borderId="${border}" xfId="0"${number ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''} applyAlignment="1"><alignment${align ? ` horizontal="${align}"` : ''}${middle ? ' vertical="center"' : ''}${wrap ? ' wrapText="1"' : ''}/></xf>`);
  }
  format(code) {
    const known = { General: 0, 0: 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '@': 49 }[code];
    if (known !== undefined) return known;
    if (!this.formats.has(code)) this.formats.set(code, 164 + this.formats.size);
    return this.formats.get(code);
  }
  xml() {
    const group = (name, list) => `<${name} count="${list.length}">${list.join('')}</${name}>`;
    return `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${this.formats.size ? group('numFmts', [...this.formats].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`)) : ''}${group('fonts', this.fonts)}${group('fills', this.fills)}${group('borders', this.borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group('cellXfs', this.xfs)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
  }
}

/** Turns what the model wrote into a stored value: formulas, dates for date columns, plain numbers and text. */
export function readValue(value, format = 'General') {
  if (value === null || value === undefined || value === '') return { value: null };
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('单元格里有无效的数字'); return { value }; }
  if (typeof value === 'boolean') return { value };
  if (typeof value !== 'string') throw new Error('单元格只能是文字、数字、布尔值、公式或空');
  if (/^=./.test(value) && format !== '@') return { formula: value };
  if (value.length > 32767) throw new Error('单元格文字不能超过 32767 个字符');
  if (isDateFormat(format)) { const serial = dateSerial(value); if (serial !== null) return { value: serial }; }
  if (format !== '@' && format !== 'General' && /^-?\d+(?:\.\d+)?%?$/.test(value.trim())) return { value: value.trim().endsWith('%') ? Number(value.trim().slice(0, -1)) / 100 : Number(value) };
  return { value };
}

export function checkSheetName(name, taken) {
  const text = String(name ?? '').trim();
  if (!text || text.length > 31 || /[\\/?*[\]:]/.test(text) || /^'|'$/.test(text)) throw new Error(`工作表名“${text}”不可用：最多 31 个字符，不能含 \\ / ? * [ ] :`);
  if (taken.some(other => other.toLowerCase() === text.toLowerCase())) throw new Error(`工作表名“${text}”重复`);
  return text;
}

/** One sheet of the description as a grid of { value | formula, style, format }. */
export function layoutSheet(spec, styles) {
  const { colors } = styles;
  const grid = new Map();
  const set = (row, column, cell) => {
    if (row >= 1048576 || column >= 16384) throw new Error('单元格位置超出 Excel 的范围');
    grid.set(row * 16384 + column, cell);
    if (grid.size > MAX_CELLS) throw new Error(`一次最多写入 ${MAX_CELLS} 个单元格`);
  };
  const columns = (Array.isArray(spec.columns) ? spec.columns : []).map(column => (typeof column === 'string' ? { header: column } : column ?? {}));
  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  const hairline = `hair ${tint(colors.dark, 0.7)}`;
  const rowCount = rows.length;
  if (rowCount && !columns.length && rows.some(row => !Array.isArray(row))) throw new Error('rows 的每一行都要是数组');
  const numeric = columns.map((column, c) => {
    const code = formatCode(column.format);
    if (code !== 'General') return code !== '@';
    if (column.formula) return true;
    const values = rows.map(row => row?.[c]).filter(value => value !== null && value !== undefined && value !== '');
    return values.length > 0 && values.every(value => typeof value === 'number' || (typeof value === 'string' && value[0] === '='));
  });
  columns.forEach((column, c) => set(0, c, { value: String(column.header ?? ''), header: true, style: styles.id({ bold: true, color: 'FFFFFF', fill: colors.primary, align: numeric[c] ? 'right' : 'left', wrap: true }) }));
  const offset = columns.length ? 1 : 0;
  rows.forEach((row, r) => {
    if (!Array.isArray(row)) throw new Error(`第 ${r + 1} 行数据要写成数组`);
    if (columns.length && row.length > columns.length) throw new Error(`第 ${r + 1} 行有 ${row.length} 个值，多于 ${columns.length} 列`);
    const width = Math.max(columns.length, row.length);
    for (let c = 0; c < width; c++) {
      const column = columns[c] ?? {};
      let format = formatCode(column.format);
      let input = row[c];
      if ((input === undefined || input === null || input === '') && column.formula) input = String(column.formula).replace(/\{row\}/g, String(r + offset + 1)).replace(/^=?/, '=');
      const cell = readValue(input, format);
      if (format === 'General' && typeof cell.value === 'number' && Number.isInteger(cell.value) && Math.abs(cell.value) >= 10000 && !/年|id|编号|編號|号码|year|code|no\./i.test(String(column.header ?? ''))) format = '#,##0';
      const isNumber = numeric[c] ?? typeof cell.value === 'number';
      const wrap = !isNumber && typeof cell.value === 'string' && (cell.value.includes('\n') || cell.value.length > 24);
      set(r + offset, c, { ...cell, format, style: styles.id({ format, align: isNumber ? 'right' : '', wrap, bottom: columns.length ? hairline : '' }) });
    }
  });
  let totalRow = -1;
  if (rowCount && columns.some(column => column.total)) {
    totalRow = rowCount + offset;
    columns.forEach((column, c) => {
      const format = column.total === 'count' ? '#,##0' : formatCode(column.format);
      const how = column.total ? TOTALS[String(column.total).toLowerCase()] : null;
      const cell = how ? { formula: `=${how}(${columnName(c)}${offset + 1}:${columnName(c)}${rowCount + offset})` } : { value: column.total ? String(column.total) : c === 0 ? '合计' : null };
      set(totalRow, c, { ...cell, format, style: styles.id({ bold: true, format: how ? format : 'General', align: numeric[c] ? 'right' : '', top: `thin ${colors.primary}`, fill: colors.soft }) });
    });
  }
  for (const item of Array.isArray(spec.cells) ? spec.cells : []) {
    const at = parseCell(item?.cell);
    if (!at) throw new Error(`单元格地址“${item?.cell}”无效`);
    const format = formatCode(item.format);
    const cell = readValue(item.value, format);
    const align = typeof cell.value === 'number' || cell.formula ? 'right' : '';
    const look = {
      title: { bold: true, size: 16, color: colors.primary }, subtitle: { size: 11, color: '6B7280' }, header: { bold: true, color: 'FFFFFF', fill: colors.primary, align: align || 'left' },
      label: { bold: true }, input: { color: '1F4FBF', fill: 'FFF9E5', align }, total: { bold: true, fill: colors.soft, top: `thin ${colors.primary}`, align }, note: { italic: true, color: '6B7280', size: 10 },
    }[item.style];
    if (item.style && !look) throw new Error(`单元格样式“${item.style}”不支持，可用：${CELL_STYLES.join('、')}`);
    set(at.row, at.column, { ...cell, format, free: true, header: item.style === 'title', style: styles.id({ align, ...look, format }) });
  }
  let height = 0;
  let width = 0;
  for (const key of grid.keys()) { height = Math.max(height, Math.floor(key / 16384) + 1); width = Math.max(width, key % 16384 + 1); }
  if (!height && !spec.charts?.length) throw new Error(`工作表“${spec.name}”没有内容`);
  return { name: spec.name, grid, columns, rowCount, offset, totalRow, height, width, spec };
}

/** Fills cell.result with calculated values; returns problems worth telling the model about. */
export function calculate(sheets) {
  const by = new Map(sheets.map(sheet => [sheet.name, sheet]));
  const value = createEvaluator({ sheets: [...by.keys()], cell: (sheet, row, column) => by.get(sheet).grid.get(row * 16384 + column), size: sheet => ({ rows: by.get(sheet).height, columns: by.get(sheet).width }) });
  const problems = [];
  const unsupported = new Set();
  for (const sheet of sheets) for (const [key, cell] of sheet.grid) {
    if (cell.formula === undefined) continue;
    const where = `${sheet.name}!${cellName(Math.floor(key / 16384), key % 16384)}`;
    const broken = formulaProblem(cell.formula);
    if (broken) { problems.push({ where, text: `${where} 的公式 ${cell.formula} 有误：${broken}`, fatal: true }); continue; }
    try {
      cell.result = value(sheet.name, Math.floor(key / 16384), key % 16384);
      if (cell.result?.error) problems.push({ where, text: `${where} 的公式 ${cell.formula} 结果是 ${cell.result.error === '#CIRCULAR!' ? '循环引用' : cell.result.error}`, fatal: cell.result.error === '#CIRCULAR!' });
    } catch (error) { if (error instanceof Unsupported) unsupported.add(where); else problems.push({ where, text: `${where} 的公式 ${cell.formula} 有误：${error.message}`, fatal: true }); }
  }
  return { problems, unsupported: [...unsupported] };
}

const shown = cell => formatValue(cell.formula !== undefined ? cell.result ?? null : cell.value, cell.format);
/** Column widths in characters, wide enough that no number shows as ####. */
function columnWidths(sheet) {
  const widths = Array.from({ length: sheet.width }, () => 0);
  let seen = 0;
  for (const [key, cell] of sheet.grid) {
    if (seen++ > 40_000) break;
    if (cell.header && cell.free) continue;
    const column = key % 16384;
    const isNumber = typeof (cell.formula !== undefined ? cell.result : cell.value) === 'number';
    const text = shown(cell);
    if (cell.free && !isNumber && text.length > 30) continue;
    const longest = Math.max(0, ...text.split('\n').map(line => textWidth(line, 11, { bold: cell.header })));
    const characters = longest / 6.1 + (cell.header ? 3.5 : 2);
    widths[column] = Math.max(widths[column], isNumber ? characters : Math.min(characters, 46));
  }
  return widths.map((width, c) => {
    const own = Number(sheet.columns[c]?.width);
    return Math.round(Math.min(80, Math.max(own > 0 ? own : 9, own > 0 ? 4 : width)) * 100) / 100;
  });
}

export function cellXml(row, column, cell) {
  const ref = `r="${cellName(row, column)}" s="${cell.style ?? 0}"`;
  if (cell.formula !== undefined) {
    const result = cell.result;
    const formula = `<f>${esc(storedFormula(cell.formula))}</f>`;
    if (result === undefined) return `<c ${ref}>${formula}</c>`;
    if (result?.error) return `<c ${ref} t="e">${formula}<v>${esc(result.error)}</v></c>`;
    if (typeof result === 'string') return `<c ${ref} t="str">${formula}<v>${esc(result)}</v></c>`;
    if (typeof result === 'boolean') return `<c ${ref} t="b">${formula}<v>${result ? 1 : 0}</v></c>`;
    return `<c ${ref}>${formula}<v>${result}</v></c>`;
  }
  if (cell.value === null) return `<c ${ref}/>`;
  if (typeof cell.value === 'number') return `<c ${ref}><v>${cell.value}</v></c>`;
  if (typeof cell.value === 'boolean') return `<c ${ref} t="b"><v>${cell.value ? 1 : 0}</v></c>`;
  return `<c ${ref} t="inlineStr"><is><t${/^\s|\s$|\n/.test(cell.value) ? ' xml:space="preserve"' : ''}>${esc(cell.value)}</t></is></c>`;
}

const absolute = range => range.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
/** Resolves a sheet chart (column names, or ranges) to values and references. at(row, column) → { value, format, text }. */
export function sheetChart(spec, { sheet, at, columns = [], first = 1, last = 0 }) {
  const read = text => {
    const range = parseRange(text);
    if (!range || (range.top !== range.bottom && range.left !== range.right)) throw new Error(`图表区域“${text}”要是一行或一列`);
    const cells = [];
    for (let r = range.top; r <= range.bottom; r++) for (let c = range.left; c <= range.right; c++) cells.push(at(r, c));
    return { cells, ref: `${quoteSheet(sheet)}!${absolute(rangeName(range))}` };
  };
  const byHeader = name => {
    const c = columns.findIndex(header => header === String(name));
    if (c < 0) throw new Error(`图表引用的列“${name}”不存在，可用：${columns.join('、')}`);
    if (last < first) throw new Error('图表引用的列没有数据');
    return { data: rangeName({ top: first, bottom: last, left: c, right: c }), header: cellName(first - 1, c) };
  };
  let categories;
  let series;
  if (spec.x !== undefined || spec.y !== undefined) {
    categories = read(byHeader(spec.x).data);
    series = (Array.isArray(spec.y) ? spec.y : [spec.y]).map(item => {
      const { data, header } = byHeader(typeof item === 'object' ? item.column : item);
      return { ...read(data), name: read(header), line: item?.line === true };
    });
  } else {
    if (typeof spec.categories !== 'string' || !Array.isArray(spec.series)) throw new Error('工作表图表用 x、y（列名），或 categories 与 series[].values（区域，如 A2:A13）');
    categories = read(spec.categories);
    series = spec.series.map(item => ({ ...read(item.values), name: parseCell(item.name) ? read(item.name) : { cells: [{ text: String(item.name ?? '') }] }, line: item.line === true }));
  }
  const format = series[0]?.cells.find(cell => cell?.format && cell.format !== 'General')?.format;
  return normalizeChart({
    ...spec, categories: categories.cells.map(cell => cell?.text ?? ''), format: spec.format ?? format, categoryRef: categories.ref,
    series: series.map(item => ({ name: item.name.cells[0]?.text ?? '', line: item.line, format: item.line ? item.cells.find(cell => cell?.format)?.format : undefined, values: item.cells.map(cell => (typeof cell?.value === 'number' ? cell.value : null)), refs: { name: item.name.ref, values: item.ref } })),
  });
}

const DRAWING_NS = 'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
export const emptyDrawing = `${XML_HEAD}<xdr:wsDr ${DRAWING_NS}/>`;
export const DRAWING_TYPE = 'application/vnd.openxmlformats-officedocument.drawing+xml';
/** The frame of a chart, `cx`×`cy` EMU from a cell. Declares its own prefixes so it can be added to any drawing. */
export function chartAnchor({ row, column, cx = 5760000, cy = 3240000, id, relation, title }) {
  return `<xdr:oneCellAnchor ${DRAWING_NS}><xdr:from><xdr:col>${column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="Chart ${id}" descr="${esc(title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${relation}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`;
}

const ROW_POINTS = 20;
/** Writes one laid-out sheet into the package. */
export function writeSheet(pkg, sheet, part) {
  const { grid, columns, offset, rowCount, spec } = sheet;
  const widths = columnWidths(sheet);
  const byRow = new Map();
  for (const key of [...grid.keys()].sort((a, b) => a - b)) {
    const row = Math.floor(key / 16384);
    if (!byRow.has(row)) byRow.set(row, []);
    byRow.get(row).push([key % 16384, grid.get(key)]);
  }
  const heights = [];
  const rows = [...byRow].map(([row, cells]) => {
    let lines = 1;
    let tall = ROW_POINTS;
    for (const [column, cell] of cells) {
      if (typeof cell.value !== 'string') continue;
      if (cell.free && cell.header) { tall = 28; continue; }
      if (cell.free && !cell.value.includes('\n')) continue;
      const room = widths[column] * 6.1 - 6;
      lines = Math.max(lines, cell.value.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(textWidth(line, 11, { bold: cell.header }) / room)), 0));
    }
    const height = Math.min(400, Math.max(tall, cells.some(([, cell]) => cell.header && !cell.free) ? 24 : 0, lines > 1 ? lines * 16.5 + 5 : 0));
    heights[row] = height;
    return `<row r="${row + 1}" ht="${height}" customHeight="1">${cells.map(([column, cell]) => cellXml(row, column, cell)).join('')}</row>`;
  });
  const table = columns.length > 0;
  const merges = (Array.isArray(spec.merges) ? spec.merges : []).map(item => { const range = parseRange(item); if (!range) throw new Error(`合并区域“${item}”无效`); return rangeName(range); });
  const charts = Array.isArray(spec.charts) ? spec.charts : [];
  let drawing = '';
  if (charts.length) {
    const at = (row, column) => { const cell = grid.get(row * 16384 + column); return cell ? { value: cell.formula !== undefined ? cell.result : cell.value, format: cell.format, text: shown(cell) } : null; };
    const file = pkg.freeName('xl/drawings/drawing#.xml');
    let nextRow = 1;
    const anchors = charts.map((item, i) => {
      const chart = sheetChart(item, { sheet: sheet.name, at, columns: columns.map(column => String(column.header ?? '')), first: offset, last: offset + rowCount - 1 });
      const name = pkg.freeName('xl/charts/chart#.xml');
      pkg.set(name, chartXml(chart, { size: 10 }), CHART_TYPE);
      const place = item.position ? parseCell(item.position) : null;
      if (item.position && !place) throw new Error(`图表位置“${item.position}”无效`);
      const row = place?.row ?? nextRow;
      if (!place) {
        // The next chart starts below this one, whatever the rows beside it measure.
        let points = 3240000 / 12700;
        nextRow = row;
        while (points > 0) points -= heights[nextRow++] ?? ROW_POINTS;
        nextRow++;
      }
      return chartAnchor({ row, column: place?.column ?? sheet.width + 1, id: i + 2, relation: pkg.addRel(file, 'chart', name), title: chart.title || chart.series.map(series => series.name).join('、') });
    });
    pkg.set(file, `${XML_HEAD}<xdr:wsDr ${DRAWING_NS}>${anchors.join('')}</xdr:wsDr>`, DRAWING_TYPE);
    drawing = `<drawing r:id="${pkg.addRel(part, 'drawing', file)}"/>`;
  }
  const pageWidth = widths.reduce((sum, width) => sum + width, 0);
  const filter = table && rowCount >= 8 ? `<autoFilter ref="${rangeName({ top: 0, left: 0, bottom: rowCount, right: columns.length - 1 })}"/>` : '';
  pkg.set(part, `${XML_HEAD}<worksheet ${NS}><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="${sheet.height ? rangeName({ top: 0, left: 0, bottom: sheet.height - 1, right: sheet.width - 1 }) : 'A1'}"/><sheetViews><sheetView${table ? '' : ' showGridLines="0"'} workbookViewId="0">${table ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : ''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="${ROW_POINTS}" customHeight="1"/>${widths.length ? `<cols>${widths.map((width, c) => `<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.join('')}</sheetData>${filter}${merges.length ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${pageWidth > 95 || charts.length ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>${drawing}</worksheet>`, SHEET_TYPE);
}

/** { sheets, title, theme, language, author } → { buffer, warnings, summary }. */
export function createWorkbook(spec) {
  const list = Array.isArray(spec.sheets) ? spec.sheets : [];
  if (!list.length) throw new Error('Excel 至少需要一个工作表（sheets）');
  if (list.length > 60) throw new Error('一次最多 60 个工作表');
  const language = languageOf(spec.language, JSON.stringify(list).slice(0, 20_000));
  const styles = new Styles(spec.theme, language);
  const names = [];
  const sheets = list.map((item, i) => {
    const name = checkSheetName(item?.name ?? `Sheet${i + 1}`, names);
    names.push(name);
    return layoutSheet({ ...item, name }, styles);
  });
  const { problems, unsupported } = calculate(sheets);
  const fatal = problems.filter(problem => problem.fatal);
  if (fatal.length) throw new Error(fatal.slice(0, 8).map(problem => problem.text).join('；'));
  const pkg = new OfficePackage();
  pkg.addRel('', 'officeDocument', 'xl/workbook.xml');
  documentProperties(pkg, spec);
  const refs = sheets.map((sheet, i) => { const part = `xl/worksheets/sheet${i + 1}.xml`; const id = pkg.addRel('xl/workbook.xml', 'worksheet', part); writeSheet(pkg, sheet, part); return `<sheet name="${esc(sheet.name)}" sheetId="${i + 1}" r:id="${id}"/>`; });
  const filters = sheets.map((sheet, i) => (sheet.columns.length && sheet.rowCount >= 8 ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoteSheet(sheet.name))}!${absolute(rangeName({ top: 0, left: 0, bottom: sheet.rowCount, right: Math.max(1, sheet.columns.length - 1) }))}</definedName>` : '')).join('');
  pkg.addRel('xl/workbook.xml', 'styles', 'xl/styles.xml');
  pkg.addRel('xl/workbook.xml', 'theme', 'xl/theme/theme1.xml');
  pkg.set('xl/workbook.xml', `${XML_HEAD}<workbook ${NS}><bookViews><workbookView activeTab="0"/></bookViews><sheets>${refs.join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`, CONTENT_TYPES.xlsx);
  pkg.set('xl/styles.xml', styles.xml(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml');
  pkg.set('xl/theme/theme1.xml', themeXml(spec.theme ?? 'ink'), THEME_TYPE);
  const warnings = problems.map(problem => problem.text);
  if (unsupported.length) warnings.push(`${unsupported.slice(0, 5).join('、')}${unsupported.length > 5 ? ` 等 ${unsupported.length} 处` : ''} 的公式会在 Excel 或 WPS 打开时计算，未能提前核对`);
  return { buffer: pkg.toBuffer(), warnings, sheets };
}

/** The workbook inside a Word or PowerPoint chart. */
export function chartWorkbook(rows, chart) {
  const styles = new Styles('ink', 'zh-CN');
  const grid = new Map();
  rows.forEach((row, r) => row.forEach((value, c) => grid.set(r * 16384 + c, { value: value === '' ? null : value, style: styles.id({ format: r && c ? chart.series[c - 1].format ?? chart.format : 'General' }), format: 'General' })));
  const sheet = { name: 'Sheet1', grid, columns: [], rowCount: 0, offset: 0, height: rows.length, width: rows[0].length, spec: {} };
  const pkg = new OfficePackage();
  pkg.addRel('', 'officeDocument', 'xl/workbook.xml');
  const id = pkg.addRel('xl/workbook.xml', 'worksheet', 'xl/worksheets/sheet1.xml');
  writeSheet(pkg, sheet, 'xl/worksheets/sheet1.xml');
  pkg.addRel('xl/workbook.xml', 'styles', 'xl/styles.xml');
  pkg.set('xl/styles.xml', styles.xml(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml');
  pkg.set('xl/workbook.xml', `${XML_HEAD}<workbook ${NS}><sheets><sheet name="Sheet1" sheetId="1" r:id="${id}"/></sheets></workbook>`, CONTENT_TYPES.xlsx);
  return pkg.toBuffer();
}
export { CHART_TYPES };
