// Native, editable charts. One DrawingML chart part serves all three apps; in Word and PowerPoint it carries a small
// workbook, so “Edit Data” works there too.
import { all, attr, dig, esc, kid, kids, textOf, XML_HEAD } from './xml.js';
import { columnName } from './formula.js';
import { formatCode } from './numfmt.js';

export const CHART_TYPES = ['column', 'bar', 'stacked_column', 'stacked_bar', 'line', 'area', 'pie', 'doughnut'];
export const CHART_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const MAX_POINTS = 2000;

/** Checks a chart description and fills in defaults; throws an Error the model can act on. */
export function normalizeChart(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('图表需要 type、categories 和 series');
  const type = spec.type ?? 'column';
  if (!CHART_TYPES.includes(type)) throw new Error(`图表类型“${type}”不支持，可用：${CHART_TYPES.join('、')}`);
  const categories = (Array.isArray(spec.categories) ? spec.categories : []).map(value => String(value ?? ''));
  const series = (Array.isArray(spec.series) ? spec.series : []).map((item, i) => ({
    name: String(item?.name ?? `系列 ${i + 1}`),
    values: (Array.isArray(item?.values) ? item.values : []).map(value => (value === null || value === '' ? null : Number(value))),
    line: item?.line === true, format: item?.format ? formatCode(item.format) : undefined, refs: item?.refs,
  }));
  if (!categories.length || !series.length) throw new Error('图表至少需要一个类别和一个系列');
  if (categories.length > MAX_POINTS) throw new Error(`图表类别不能超过 ${MAX_POINTS} 个`);
  for (const item of series) {
    if (item.values.length !== categories.length) throw new Error(`图表系列“${item.name}”有 ${item.values.length} 个值，类别有 ${categories.length} 个，数量要一致`);
    if (item.values.some(value => value !== null && !Number.isFinite(value))) throw new Error(`图表系列“${item.name}”里有不是数字的值`);
  }
  const round = type === 'pie' || type === 'doughnut';
  if (round && series.length > 1) throw new Error('饼图和环形图只能有一个系列');
  if (round && series[0].values.some(value => value < 0)) throw new Error('饼图和环形图不能有负数');
  if (series.some(item => item.line) && (type !== 'column' || series.every(item => item.line))) throw new Error('只有柱形图（column）能叠加折线，并且至少保留一个柱形系列');
  return { type, title: spec.title ? String(spec.title) : '', categories, series, format: spec.format ? formatCode(spec.format) : 'General', yTitle: spec.y_title ? String(spec.y_title) : '', labels: spec.labels, categoryRef: spec.categoryRef };
}

const text = (size, { bold = false, color = 'tx1', soft = true } = {}) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size * 100}" b="${bold ? 1 : 0}"><a:solidFill><a:schemeClr val="${color}">${soft ? '<a:lumMod val="75000"/><a:lumOff val="25000"/>' : ''}</a:schemeClr></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>`;
const richTitle = (value, size, bold) => `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size * 100}" b="${bold ? 1 : 0}"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="${size * 100}" b="${bold ? 1 : 0}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${esc(value)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
const accent = index => `<a:solidFill><a:schemeClr val="accent${index % 6 + 1}">${index >= 6 ? '<a:lumMod val="60000"/><a:lumOff val="40000"/>' : ''}</a:schemeClr></a:solidFill>`;
const strings = (ref, values) => `<c:strRef><c:f>${esc(ref)}</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((value, i) => `<c:pt idx="${i}"><c:v>${esc(value)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
const numbers = (ref, values, format) => `<c:numRef><c:f>${esc(ref)}</c:f><c:numCache><c:formatCode>${esc(format)}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((value, i) => (value === null ? '' : `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`)).join('')}</c:numCache></c:numRef>`;

/** chart: from normalizeChart. size: base text size in points. embed: relationship id of the workbook. */
export function chartXml(chart, { size = 10, embed = '' } = {}) {
  const { type, categories, series, format } = chart;
  const count = categories.length;
  const round = type === 'pie' || type === 'doughnut';
  const stacked = type.startsWith('stacked');
  const horizontal = type.endsWith('bar');
  const labels = chart.labels ?? (round || (series.length === 1 && count <= 12 && type !== 'area') || (stacked && series.length <= 4 && count <= 6));
  const cat = `<c:cat>${strings(chart.categoryRef ?? `Sheet1!$A$2:$A$${count + 1}`, categories)}</c:cat>`;
  const labelXml = (code, position, color) => (labels
    ? `<c:dLbls><c:numFmt formatCode="${esc(round ? '0.0%' : code)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(size, { color, soft: color === 'tx1' })}${position ? `<c:dLblPos val="${position}"/>` : ''}<c:showLegendKey val="0"/><c:showVal val="${round ? 0 : 1}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${round ? 1 : 0}"/><c:showBubbleSize val="0"/>${round ? '<c:showLeaderLines val="1"/>' : ''}</c:dLbls>` : '');
  const ser = (item, i, kind) => {
    const code = item.format ?? format;
    const name = item.refs?.name ?? `Sheet1!$${columnName(i + 1)}$1`;
    const values = item.refs?.values ?? `Sheet1!$${columnName(i + 1)}$2:$${columnName(i + 1)}$${count + 1}`;
    const line = kind === 'line';
    const shape = line ? `<c:spPr><a:ln w="28575" cap="rnd">${accent(i)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="${count > 24 ? 'none' : 'circle'}"/>${count > 24 ? '' : `<c:size val="6"/><c:spPr>${accent(i)}<a:ln w="9525"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:ln></c:spPr>`}</c:marker>`
      : round ? '' : `<c:spPr>${accent(i)}</c:spPr>${kind === 'bar' ? '<c:invertIfNegative val="0"/>' : ''}`;
    const points = round ? categories.map((_, p) => `<c:dPt><c:idx val="${p}"/><c:bubble3D val="0"/><c:spPr>${accent(p)}<a:ln w="19050"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join('') : '';
    const position = type === 'pie' ? 'outEnd' : type === 'doughnut' || kind === 'area' ? '' : line ? 't' : stacked ? 'ctr' : 'outEnd';
    const own = kind === 'line' && type === 'column' ? '' : labelXml(code, position, stacked || type === 'doughnut' ? 'bg1' : 'tx1');
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${item.refs && !item.refs.name ? `<c:v>${esc(item.name)}</c:v>` : strings(name, [item.name])}</c:tx>${shape}${points}${own}${cat}<c:val>${numbers(values, item.values, code)}</c:val>${line ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  };
  const indexed = series.map((item, i) => [item, i]);
  const bars = indexed.filter(([item]) => !item.line);
  const lines = indexed.filter(([item]) => item.line);
  let plot;
  if (round) {
    plot = `<c:${type}Chart><c:varyColors val="1"/>${ser(series[0], 0, 'pie')}<c:firstSliceAng val="0"/>${type === 'doughnut' ? '<c:holeSize val="58"/>' : ''}</c:${type}Chart>`;
  } else {
    const ids = '<c:axId val="50010"/><c:axId val="50020"/>';
    if (type === 'line') plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${bars.map(([item, i]) => ser(item, i, 'line')).join('')}<c:marker val="1"/>${ids}</c:lineChart>`;
    else if (type === 'area') plot = `<c:areaChart><c:grouping val="${series.length > 1 ? 'stacked' : 'standard'}"/><c:varyColors val="0"/>${bars.map(([item, i]) => ser(item, i, 'area')).join('')}${ids}</c:areaChart>`;
    else plot = `<c:barChart><c:barDir val="${horizontal ? 'bar' : 'col'}"/><c:grouping val="${stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${bars.map(([item, i]) => ser(item, i, 'bar')).join('')}<c:gapWidth val="${series.length === 1 ? 80 : 60}"/>${stacked ? '<c:overlap val="100"/>' : '<c:overlap val="-5"/>'}${ids}</c:barChart>`;
    if (lines.length) plot += `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lines.map(([item, i]) => ser(item, i, 'line')).join('')}<c:marker val="1"/><c:axId val="50030"/><c:axId val="50040"/></c:lineChart>`;
    const quiet = '<c:spPr><a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="25000"/><a:lumOff val="75000"/></a:schemeClr></a:solidFill></a:ln></c:spPr>';
    const none = '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>';
    const grid = '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln></c:spPr></c:majorGridlines>';
    const catAxis = (id, cross, hidden) => `<c:catAx><c:axId val="${id}"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="${hidden ? 1 : 0}"/><c:axPos val="${horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${quiet}${text(size)}<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
    const valAxis = (id, cross, { code, title = '', secondary = false }) => `<c:valAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${secondary ? 'r' : horizontal ? 'b' : 'l'}"/>${secondary ? '' : grid}${title ? richTitle(title, size, false) : ''}<c:numFmt formatCode="${esc(code)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${none}${text(size)}<c:crossAx val="${cross}"/><c:crosses val="${secondary || horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="${type === 'area' ? 'midCat' : 'between'}"/></c:valAx>`;
    plot += catAxis(50010, 50020) + valAxis(50020, 50010, { code: format, title: chart.yTitle });
    if (lines.length) plot += catAxis(50030, 50040, true) + valAxis(50040, 50030, { code: lines[0][0].format ?? 'General', secondary: true });
  }
  const legend = round || series.length > 1 ? `<c:legend><c:legendPos val="${round ? 'r' : 'b'}"/><c:overlay val="0"/>${text(size)}</c:legend>` : '';
  return `${XML_HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${chart.title ? richTitle(chart.title, size + 2, true) : ''}<c:autoTitleDeleted val="${chart.title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>${embed ? `<c:externalData r:id="${embed}"><c:autoUpdate val="0"/></c:externalData>` : ''}</c:chartSpace>`;
}

/** Rows of the workbook behind a Word or PowerPoint chart. */
export const chartRows = chart => [['', ...chart.series.map(item => item.name)], ...chart.categories.map((name, i) => [name, ...chart.series.map(item => item.values[i])])];

/** Adds a chart part with its workbook to a Word or PowerPoint package; returns the chart part name. */
export function addChartPart(pkg, chart, { folder, size, workbook }) {
  const name = pkg.freeName(`${folder}/charts/chart#.xml`);
  const book = pkg.freeName(`${folder}/embeddings/Microsoft_Excel_Sheet#.xlsx`);
  pkg.set(book, workbook(chartRows(chart), chart));
  const id = pkg.addRel(name, 'package', book);
  pkg.set(name, chartXml(chart, { size, embed: id }), CHART_TYPE);
  return name;
}

const points = node => {
  const cache = node && (all(node, 'strCache')[0] ?? all(node, 'numCache')[0] ?? all(node, 'strLit')[0] ?? all(node, 'numLit')[0]);
  if (!cache) return [];
  const list = Array.from({ length: Math.min(MAX_POINTS, Number(attr(kid(cache, 'ptCount'), 'val')) || 0) }, () => null);
  for (const pt of kids(cache, 'pt')) if (Number(attr(pt, 'idx')) < list.length) list[Number(attr(pt, 'idx'))] = textOf(kid(pt, 'v'));
  return list;
};
/** Reads a chart part back into { type, title, categories, series } for previews and outlines. */
export function readChart(root) {
  const area = dig(root, 'chart', 'plotArea');
  const plots = kids(area).filter(node => node.name.endsWith('Chart'));
  if (!plots.length) return null;
  const kind = plot => {
    const name = plot.name.replace(/^.*:/, '').replace(/3D/, '').replace(/Chart$/, '');
    if (name === 'bar') return `${/tacked/.test(attr(kid(plot, 'grouping'), 'val') ?? '') ? 'stacked_' : ''}${attr(kid(plot, 'barDir'), 'val') === 'bar' ? 'bar' : 'column'}`;
    return name;
  };
  const type = kind(plots[0]);
  let categories = [];
  const series = plots.flatMap((plot, index) => kids(plot, 'ser').map(node => {
    const cat = points(kid(node, 'cat') ?? kid(node, 'xVal'));
    if (cat.length > categories.length) categories = cat;
    const values = kid(node, 'val') ?? kid(node, 'yVal');
    return {
      name: points(kid(node, 'tx'))[0] ?? textOf(dig(node, 'tx', 'v')), values: points(values).map(value => (value === null ? null : Number(value))),
      format: textOf(all(values, 'formatCode')[0]) || 'General', ...(index > 0 && kind(plot) === 'line' ? { line: true } : {}),
    };
  }));
  return { type: CHART_TYPES.includes(type) ? type : type === 'scatter' ? 'scatter' : 'column', title: all(kid(kid(root, 'chart'), 'title') ?? { children: [] }, 't').map(textOf).join(''), categories: categories.map(value => value ?? ''), series };
}
