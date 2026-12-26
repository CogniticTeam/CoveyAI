// Reads and edits existing .docx files. Edits touch only the named paragraphs and cells; everything else in the
// file, including styles, headers and tracked changes, is written back as it was.
import { parseMarkdown } from './markdown.js';
import { PALETTES, palette } from './theme.js';
import { abstractNumbering, Numbering, WORD_NS, WordWriter } from './word.js';
import { all, attr, clone, dig, esc, fragment, kid, kids, local, serialize, setAttr, textOf, XML_HEAD } from './xml.js';

const RPR = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];

/** The document body as numbered blocks, with the style names needed to describe and extend it. */
export class WordFile {
  constructor(pkg) {
    this.pkg = pkg;
    this.part = pkg.main();
    this.root = this.part && pkg.tree(this.part);
    this.body = this.root && kid(this.root, 'body');
    if (!this.body) throw new Error('不是有效的 Word（docx）文件');
    this.blocks = kids(this.body).filter(node => !['sectPr', 'bookmarkStart', 'bookmarkEnd', 'proofErr'].includes(local(node)));
    this.styles = new Map();
    const styles = pkg.relOf(this.part, 'styles')?.path;
    for (const node of styles && pkg.has(styles) ? kids(pkg.tree(styles), 'style') : []) {
      this.styles.set(attr(node, 'w:styleId'), { node, type: attr(node, 'w:type'), name: (attr(kid(node, 'name'), 'w:val') ?? '').toLowerCase(), base: attr(kid(node, 'basedOn'), 'w:val') });
    }
    this.defaults = styles && pkg.has(styles) ? kid(pkg.tree(styles), 'docDefaults') : undefined;
  }
  styleOf(paragraph) { return this.styles.get(attr(dig(paragraph, 'pPr', 'pStyle'), 'w:val')); }
  headingLevel(paragraph) {
    let style = this.styleOf(paragraph);
    for (let hops = 0; style && hops < 10; hops++) {
      const named = /^(?:heading|标题)\s*(\d)$/.exec(style.name)?.[1];
      if (named) return Number(named);
      if (style.name === 'title') return 0;
      style = this.styles.get(style.base);
    }
    const outline = Number(attr(dig(paragraph, 'pPr', 'outlineLvl'), 'w:val') ?? 9);
    return outline < 9 ? outline + 1 : null;
  }
  styleId(...names) { for (const [id, style] of this.styles) if (names.includes(style.name)) return id; return undefined; }
  isList(paragraph) { return Boolean(dig(paragraph, 'pPr', 'numPr')) || /^list/.test(this.styleOf(paragraph)?.name ?? ''); }
  /** Printable width of the last section, in twips. */
  contentWidth() {
    const section = kid(this.body, 'sectPr');
    const width = Number(attr(kid(section, 'pgSz'), 'w:w')) || 11906;
    const margin = kid(section, 'pgMar');
    return Math.max(2000, width - (Number(attr(margin, 'w:left')) || 0) - (Number(attr(margin, 'w:right')) || 0));
  }
}

/** Visible text of a paragraph: deleted text is left out, breaks and tabs kept. */
export function paragraphText(node) {
  let out = '';
  for (const child of kids(node)) {
    const name = local(child);
    if (name === 't') out += textOf(child);
    else if (name === 'tab') out += '\t';
    else if (name === 'br' || name === 'cr') out += attr(child, 'w:type') === 'page' ? '' : '\n';
    else if (!['pPr', 'rPr', 'del', 'instrText', 'delText', 'drawing', 'pict', 'object', 'AlternateContent'].includes(name)) out += paragraphText(child);
  }
  return out;
}
export const tableRows = table => kids(table, 'tr').map(row => kids(row, 'tc'));
const cellText = cell => all(cell, 'p').map(paragraphText).join('\n').trim();
const mediaOf = node => [all(node, 'chart').length ? '图表' : '', all(node, 'blip').length ? '图片' : ''].filter(Boolean).join('、');

const CUT = 400;
export function describeWord(pkg, { from = 1, limit = 120 } = {}) {
  const file = new WordFile(pkg);
  const start = Math.max(1, from);
  const shown = file.blocks.slice(start - 1, start - 1 + limit);
  const lines = shown.map((node, i) => {
    const label = `[${start + i}]`;
    if (local(node) === 'tbl') {
      const rows = tableRows(node);
      return `${label} 表格 ${rows.length} 行 × ${Math.max(0, ...rows.map(row => row.length))} 列\n${rows.slice(0, 30).map((row, r) => `    ${r + 1}: ${row.map(cell => cellText(cell).replace(/\s*\n\s*/g, ' / ').slice(0, 80)).join(' | ')}`).join('\n')}${rows.length > 30 ? `\n    …共 ${rows.length} 行` : ''}`;
    }
    if (local(node) !== 'p') return `${label} ${all(node, 'instrText').some(item => /TOC/.test(textOf(item))) ? '目录' : '内容控件'}：${all(node, 'p').map(paragraphText).join(' ').slice(0, 120)}`;
    const text = paragraphText(node);
    const media = mediaOf(node);
    const heading = file.headingLevel(node);
    const kind = heading === 0 ? '标题' : heading ? `标题${heading}` : file.isList(node) ? '列表' : /^toc/.test(file.styleOf(node)?.name ?? '') ? '目录项' : media || (text ? '段落' : '空行');
    return `${label} ${kind}：${text.slice(0, CUT)}${text.length > CUT ? `…（共 ${text.length} 字）` : ''}`;
  });
  const end = start - 1 + shown.length;
  return `Word 文档，共 ${file.blocks.length} 个内容块${start > 1 || end < file.blocks.length ? `，本次 ${start}–${end}` : ''}\n${lines.join('\n')}${end < file.blocks.length ? `\n…用 from=${end + 1} 继续读取` : ''}`;
}

/** <w:t> (or <a:t>) nodes belonging to this paragraph, not to a text box nested in it. */
function ownTexts(node, out = []) {
  for (const child of kids(node)) {
    if (['p', 'del', 'moveFrom', 'pPr', 'rPr', 'fld'].includes(local(child))) continue;
    if (local(child) === 't') out.push(child); else ownTexts(child, out);
  }
  return out;
}
/** Replaces text that may be split over several runs, keeping the formatting of where it starts. Returns the count. */
export function replaceInParagraphs(root, find, replace) {
  let count = 0;
  for (const paragraph of all(root, 'p')) {
    const nodes = ownTexts(paragraph);
    const parts = nodes.map(textOf);
    const whole = parts.join('');
    const at = [];
    for (let i = whole.indexOf(find); i >= 0; i = whole.indexOf(find, i + find.length)) at.push(i);
    for (const start of at.reverse()) {
      let offset = 0;
      let first = true;
      for (let i = 0; i < parts.length; i++) {
        const from = Math.max(0, start - offset);
        const to = Math.min(parts[i].length, start + find.length - offset);
        const length = parts[i].length;
        if (from < to) { parts[i] = parts[i].slice(0, from) + (first ? replace : '') + parts[i].slice(to); first = false; }
        offset += length;
      }
      count++;
    }
    if (at.length) nodes.forEach((node, i) => { node.children = parts[i] ? [esc(parts[i])] : []; if (node.name === 'w:t') setAttr(node, 'xml:space', 'preserve'); });
  }
  return count;
}

const PLAIN_RPR = new Set(['rFonts', 'color', 'sz', 'szCs', 'lang', 'spacing', 'kern']);
class EditWriter extends WordWriter {
  run(run, extra) {
    // Runs take the look of the text around them; the order of properties is fixed by the format.
    const node = fragment(super.run(run, extra))[0];
    const inner = local(node) === 'hyperlink' ? kid(node, 'r') : node;
    if (this.runProps?.length && !run.code) {
      let props = kid(inner, 'rPr');
      if (!props) { props = { name: 'w:rPr', attrs: [], children: [] }; inner.children.unshift(props); }
      const present = new Set(kids(props).map(local));
      props.children.push(...this.runProps.filter(item => !present.has(local(item))).map(clone));
      props.children.sort((a, b) => RPR.indexOf(local(a)) - RPR.indexOf(local(b)));
    }
    return serialize(node);
  }
  paragraph(inline, options = {}) {
    const node = fragment(super.paragraph(inline, options))[0];
    if (options.style === this.style('body') && !options.props && this.bodyProps?.length) {
      let props = kid(node, 'pPr');
      if (!props) { props = { name: 'w:pPr', attrs: [], children: [] }; node.children.unshift(props); }
      props.children = [...kids(props), ...this.bodyProps.map(clone)];
    }
    return serialize(node);
  }
  heading(block) {
    if (this.style(`heading${Math.min(6, block.level)}`)) return this.plainHeading(block);
    const size = [18, 15, 13, 12, 11, 11][block.level - 1] * 2;
    return this.paragraph(block.inline.map(run => ({ ...run, bold: true })), { props: '<w:keepNext/><w:spacing w:before="240" w:after="120"/>', extra: `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` });
  }
  plainHeading(block) {
    const saved = this.runProps;
    this.runProps = [];
    const xml = this.paragraph(block.inline, { style: this.style(`heading${Math.min(6, block.level)}`) });
    this.runProps = saved;
    return xml;
  }
}

function numberingOf(pkg, part) {
  let path = pkg.relOf(part, 'numbering')?.path;
  if (!path) {
    path = 'word/numbering.xml';
    pkg.set(path, `${XML_HEAD}<w:numbering ${WORD_NS}></w:numbering>`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml');
    pkg.addRel(part, 'numbering', path);
  }
  const root = pkg.tree(path);
  const most = (name, key) => Math.max(0, ...kids(root, name).map(node => Number(attr(node, key)) || 0));
  const bullet = most('abstractNum', 'w:abstractNumId') + 1;
  const numbering = new Numbering({ bullet, ordered: bullet + 1, next: most('num', 'w:numId') + 1 });
  numbering.save = () => {
    if (!numbering.nums.length) return;
    const firstNum = root.children.findIndex(child => local(child) === 'num');
    const lead = firstNum < 0 ? root.children.findLastIndex(child => ['abstractNum', 'numPicBullet'].includes(local(child))) + 1 : firstNum;
    root.children.splice(lead, 0, ...fragment(abstractNumbering(bullet, false) + abstractNumbering(bullet + 1, true)));
    root.children.splice(root.children.findLastIndex(child => ['abstractNum', 'num'].includes(local(child))) + 1, 0, ...fragment(numbering.nums.join('')));
  };
  return numbering;
}

/** The palette a Covey file was made with; neutral for other files. */
export function paletteOf(pkg, themePart) {
  const name = themePart && pkg.has(themePart) ? /^Covey (\w+)$/.exec(attr(pkg.tree(themePart), 'name') ?? '')?.[1] : null;
  return PALETTES[name] ? name : 'graphite';
}

export function editWord(pkg, edits, { resolveImage }) {
  const file = new WordFile(pkg);
  const { blocks, body } = file;
  const numbering = numberingOf(pkg, file.part);
  const warnings = [];
  const done = [];
  const gone = new Set();
  const pick = (number, what = 'block') => {
    const index = Number(number);
    if (!Number.isInteger(index) || index < 1 || index > blocks.length) throw new Error(`${what}=${number} 不存在，文档共 ${blocks.length} 块（编号以修改前的 read 结果为准）`);
    if (gone.has(index)) throw new Error(`第 ${index} 块已在前面的修改里被替换或删除`);
    return blocks[index - 1];
  };
  const isBody = node => local(node) === 'p' && file.headingLevel(node) === null && !file.isList(node) && !/^(?:toc|caption|title|subtitle|quote|cover|code)/.test(file.styleOf(node)?.name ?? '') && paragraphText(node).trim().length > 8;
  const render = (content, near) => {
    const parsed = parseMarkdown(content);
    if (!parsed.length) throw new Error('content 不能为空');
    let sample;
    for (let hop = 0; hop < blocks.length && !sample; hop++) sample = [blocks[near - 1 - hop], blocks[near - 1 + hop]].find(node => node && isBody(node));
    const runProps = sample ? kids(kids(sample, 'r').map(run => kid(run, 'rPr')).find(Boolean)).filter(node => PLAIN_RPR.has(local(node))) : [];
    const styles = { body: attr(dig(sample, 'pPr', 'pStyle'), 'w:val'), list: file.styleId('list paragraph'), caption: file.styleId('caption'), quote: file.styleId('quote'), code: file.styleId('code char'), codeBlock: file.styleId('code block'), link: file.styleId('hyperlink') };
    for (let i = 1; i <= 6; i++) styles[`heading${i}`] = file.styleId(`heading ${i}`, `标题 ${i}`);
    const writer = new EditWriter(pkg, file.part, { styles, colors: palette(paletteOf(pkg, pkg.relOf(file.part, 'theme')?.path)), contentWidth: file.contentWidth(), resolveImage, numbering });
    writer.runProps = runProps;
    writer.bodyProps = kids(kid(sample, 'pPr')).filter(node => ['spacing', 'ind', 'jc'].includes(local(node)));
    writer.drawingId = Math.max(1000, ...all(body, 'docPr').map(node => Number(attr(node, 'id')) || 0));
    const nodes = fragment(writer.blocks(parsed));
    warnings.push(...writer.warnings);
    return nodes;
  };
  const place = node => body.children.indexOf(node);
  const removeRange = (from, to) => {
    for (let index = from; index <= to; index++) {
      const node = pick(index);
      if (dig(node, 'pPr', 'sectPr')) throw new Error(`第 ${index} 块带有分节设置，删除会改变页面方向或页眉，请只修改它的文字`);
    }
    for (let index = from; index <= to; index++) { body.children.splice(place(blocks[index - 1]), 1); gone.add(index); }
  };
  const span = edit => { const from = Number(edit.block); const to = Number(edit.to ?? edit.block); pick(from); pick(to, 'to'); if (to < from) throw new Error('to 不能小于 block'); return [from, to]; };
  const cellOf = edit => {
    const table = pick(edit.block);
    if (local(table) !== 'tbl') throw new Error(`第 ${edit.block} 块不是表格`);
    const cell = tableRows(table)[Number(edit.row) - 1]?.[Number(edit.column) - 1];
    if (!cell) throw new Error(`表格里没有第 ${edit.row} 行第 ${edit.column} 列`);
    return cell;
  };
  const fill = (cell, text) => {
    const paragraphs = kids(cell, 'p');
    const first = paragraphs[0];
    const props = all(first, 'rPr').find(node => node !== dig(first, 'pPr', 'rPr'));
    cell.children = cell.children.filter(child => typeof child === 'string' || !paragraphs.includes(child) || child === first);
    first.children = first.children.filter(child => local(child) === 'pPr');
    first.children.push(...fragment(`<w:r>${props ? serialize(props) : ''}${String(text ?? '').split('\n').map(line => `<w:t xml:space="preserve">${esc(line)}</w:t>`).join('<w:br/>')}</w:r>`));
  };
  // Insertions behind the same block keep the order they were given in.
  const tails = new Map();
  for (const edit of edits) {
    switch (edit.op) {
      case 'replace_text': {
        if (!edit.find) throw new Error('replace_text 需要 find');
        const replace = String(edit.replace ?? '').replace(/\s*\n\s*/g, ' ');
        const parts = [file.part, ...['header', 'footer', 'footnotes', 'endnotes'].flatMap(kind => pkg.relsOf(file.part, kind).map(rel => rel.path))].filter(name => pkg.has(name));
        const count = parts.reduce((sum, name) => sum + replaceInParagraphs(pkg.tree(name), String(edit.find), replace), 0);
        if (!count) throw new Error(`没有找到文字“${edit.find}”。请先 read 核对原文，查找内容不能跨段落`);
        done.push(`替换“${edit.find}” ${count} 处`);
        break;
      }
      case 'replace_block': {
        const [from, to] = span(edit);
        const at = place(blocks[from - 1]);
        const nodes = render(edit.content, from);
        removeRange(from, to);
        body.children.splice(at, 0, ...nodes);
        done.push(`重写第 ${from}${to > from ? `–${to}` : ''} 块`);
        break;
      }
      case 'insert': {
        const after = Number(edit.after ?? blocks.length);
        if (!Number.isInteger(after) || after < 0 || after > blocks.length) throw new Error(`after=${edit.after} 不存在，文档共 ${blocks.length} 块`);
        if (after) pick(after, 'after');
        const nodes = render(edit.content, Math.max(1, after));
        const anchor = tails.get(after) ?? blocks[after - 1];
        body.children.splice(anchor ? place(anchor) + 1 : 0, 0, ...nodes);
        tails.set(after, nodes.at(-1));
        done.push(after ? `在第 ${after} 块后插入内容` : '在开头插入内容');
        break;
      }
      case 'delete_block': { const [from, to] = span(edit); removeRange(from, to); done.push(`删除第 ${from}${to > from ? `–${to}` : ''} 块`); break; }
      case 'set_cell': fill(cellOf(edit), edit.text); done.push(`修改表格第 ${edit.row} 行第 ${edit.column} 列`); break;
      case 'add_row': {
        const table = pick(edit.block);
        if (local(table) !== 'tbl') throw new Error(`第 ${edit.block} 块不是表格`);
        const rows = kids(table, 'tr');
        const after = rows[Number(edit.after ?? rows.length) - 1];
        if (!after || !Array.isArray(edit.values)) throw new Error('add_row 需要 values，after 是表格里已有的行号');
        const model = after === rows[0] && rows[1] ? rows[1] : after;
        const row = clone(model);
        const cells = kids(row, 'tc');
        if (edit.values.length > cells.length) throw new Error(`这个表格每行只有 ${cells.length} 格`);
        cells.forEach((cell, c) => fill(cell, edit.values[c] ?? ''));
        table.children.splice(table.children.indexOf(after) + 1, 0, row);
        done.push('表格增加一行');
        break;
      }
      default: throw new Error(`Word 修改操作“${edit.op}”不支持，可用：replace_text、replace_block、insert、delete_block、set_cell、add_row`);
    }
  }
  if (!kids(body).some(node => local(node) !== 'sectPr')) body.children.unshift(...fragment('<w:p/>'));
  numbering.save();
  if (blocks.some(node => all(node, 'instrText').some(item => /\bTOC\b/.test(textOf(item)))) && edits.some(edit => edit.op !== 'set_cell' && edit.op !== 'add_row')) warnings.push('文档里有目录。标题或页数变化后，请在 Word 里右键目录选“更新域”');
  if (all(body, 'ins').length || all(body, 'del').length) warnings.push('文档里有修订记录，已原样保留；本次修改没有记为修订');
  return { done, warnings };
}
