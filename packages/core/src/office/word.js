// Creates .docx documents from Markdown, with real heading styles, lists, tables, pictures and charts.
import { addChartPart, normalizeChart } from './chart.js';
import { chartWorkbook } from './excel.js';
import { addImagePart, loadImage } from './images.js';
import { parseInline, parseMarkdown, plain } from './markdown.js';
import { lineCount, longestWord, textWidth } from './metrics.js';
import { CONTENT_TYPES, documentProperties, OfficePackage } from './package.js';
import { languageOf, LATIN_FONT, palette, themeXml, THEME_TYPE, tint } from './theme.js';
import { esc, XML_HEAD } from './xml.js';

export const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
const TYPE = name => `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`;
const PAGE = { width: 11906, height: 16838, margin: 1361, side: 1474 }; // A4, twips
const HEADING_SIZES = [18, 15, 13, 12, 11, 11];
const BODY = 11;

/** Where new blocks take their styles, numbering and parts from: a new document, or an existing one being edited. */
export class WordWriter {
  constructor(pkg, part, { styles = {}, colors, contentWidth, resolveImage, numbering, headingOffset = 0 }) {
    Object.assign(this, { pkg, part, styles, colors, contentWidth, resolveImage, numbering, headingOffset });
    this.warnings = [];
    this.headings = [];
  }
  style(name) { return this.styles[name]; }
  nextId() { this.drawingId = (this.drawingId ?? 1000) + 1; return this.drawingId; }

  run(run, extra = '') {
    const props = `${run.code && this.style('code') ? `<w:rStyle w:val="${esc(this.style('code'))}"/>` : run.href && this.style('link') ? `<w:rStyle w:val="${esc(this.style('link'))}"/>` : ''}${run.code && !this.style('code') ? '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo"/>' : ''}${run.bold ? '<w:b/><w:bCs/>' : ''}${run.italic ? '<w:i/><w:iCs/>' : ''}${run.strike ? '<w:strike/>' : ''}${extra}${run.underline ? '<w:u w:val="single"/>' : run.href && !this.style('link') ? '<w:color w:val="1F6FB2"/><w:u w:val="single"/>' : ''}`;
    const body = run.text.split('\n').map(part => part.split('\t').map(text => (text ? `<w:t xml:space="preserve">${esc(text)}</w:t>` : '')).join('<w:tab/>')).join('<w:br/>');
    const xml = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${body}</w:r>`;
    return run.href ? `<w:hyperlink r:id="${this.pkg.addRel(this.part, 'hyperlink', run.href, { external: true })}" w:history="1">${xml}</w:hyperlink>` : xml;
  }
  runs(list, extra) { return list.map(run => this.run(run, extra)).join(''); }
  paragraph(inline, { style, props = '', extra = '' } = {}) {
    if (this.breakNext) {
      this.breakNext = false;
      const keep = /^<w:keepNext\/>/.test(props);
      props = `${keep ? '<w:keepNext/>' : ''}<w:pageBreakBefore/>${keep ? props.slice(13) : props}`;
    }
    const all = `${style ? `<w:pStyle w:val="${esc(style)}"/>` : ''}${props}`;
    return `<w:p>${all ? `<w:pPr>${all}</w:pPr>` : ''}${typeof inline === 'string' ? inline : this.runs(inline, extra)}</w:p>`;
  }

  heading(block) {
    const level = Math.min(6, Math.max(1, block.level + this.headingOffset));
    const text = plain(block.inline);
    const id = this.headings.push({ level, text });
    const mark = `_Covey${id}`;
    const body = `<w:bookmarkStart w:id="${9000 + id}" w:name="${mark}"/>${this.runs(block.inline)}<w:bookmarkEnd w:id="${9000 + id}"/>`;
    return this.paragraph(body, { style: this.style(`heading${level}`), props: this.style(`heading${level}`) ? '' : '<w:keepNext/>' });
  }
  list(block) {
    const numbers = this.numbering.start(block.items);
    return block.items.map(item => {
      if (item.checked !== undefined) return this.paragraph(`<w:r><w:t xml:space="preserve">${item.checked ? '☑' : '☐'}  </w:t></w:r>${this.runs(item.inline)}`, { style: this.style('list'), props: `<w:ind w:left="${420 * (item.level + 1)}" w:hanging="420"/>` });
      return this.paragraph(item.inline, { style: this.style('list'), props: `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${numbers[item.ordered ? 'ordered' : 'bullet']}"/></w:numPr>` });
    }).join('');
  }
  table(block) {
    const columns = block.align.length;
    const size = columns > 7 ? 9 : columns > 5 ? 9.5 : 10;
    const room = this.contentWidth / 20; // points
    const cells = block.rows.map(row => row.map(cell => plain(cell)));
    // Numbers line up on the right unless the author chose an alignment.
    const align = block.align.map((value, c) => value || (cells.length > 1 && cells.slice(1).every(row => /^[-+¥$€£]?\s*[\d,]*\.?\d+\s*(?:%|％|万|亿|元)?$|^[-—–/]?$/.test(row[c].trim())) && cells.slice(1).some(row => /\d/.test(row[c])) ? 'right' : 'left'));
    const padding = 12;
    const least = align.map((_, c) => Math.max(...cells.map((row, r) => Math.max(longestWord(row[c], size, { bold: r === 0 }), r === 0 ? Math.min(textWidth(row[c], size, { bold: true }), size * 6) : 0))) + padding);
    const ideal = align.map((_, c) => Math.max(least[c], Math.min(room * 0.6, Math.max(...cells.map((row, r) => Math.max(...row[c].split('\n').map(line => textWidth(line, size, { bold: r === 0 }))))) + padding)));
    const sum = list => list.reduce((a, b) => a + b, 0);
    let widths;
    if (sum(least) > room) {
      widths = least.map(width => width * room / sum(least));
      this.warnings.push(`表格“${cells[0].slice(0, 3).join('、')}…”有 ${columns} 列，内容太宽，单词可能在中间断开。建议减少列数，或把文档设为横向（orientation: landscape）`);
    } else if (sum(ideal) <= room) widths = sum(ideal) > room * 0.7 || columns > 3 ? ideal.map(width => width * room / sum(ideal)) : ideal.map(width => width + (room - sum(ideal)) / columns);
    else { const spare = room - sum(least); const want = sum(ideal) - sum(least); widths = least.map((width, c) => width + (ideal[c] - width) * spare / want); }
    const twips = widths.map(width => Math.round(width * 20));
    twips[twips.length - 1] += this.contentWidth - sum(twips);
    const { primary, soft, dark } = this.colors;
    const line = tint(dark, 0.78);
    const cellXml = (inline, c, r) => `<w:tc><w:tcPr><w:tcW w:w="${twips[c]}" w:type="dxa"/>${r === 0 ? `<w:tcBorders><w:bottom w:val="single" w:sz="8" w:space="0" w:color="${primary}"/></w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="${soft}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr>${r === 0 ? '<w:keepNext/>' : ''}<w:spacing w:before="50" w:after="50" w:line="264" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="${align[c] === 'right' ? 'right' : align[c] === 'center' ? 'center' : 'left'}"/></w:pPr>${this.runs(r === 0 ? inline.map(run => ({ ...run, bold: true })) : inline, `<w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/>`)}</w:p></w:tc>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${this.contentWidth}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="${primary}"/><w:bottom w:val="single" w:sz="8" w:space="0" w:color="${primary}"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="${line}"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${twips.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${block.rows.map((row, r) => `<w:tr><w:trPr><w:cantSplit/>${r === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${row.map((cell, c) => cellXml(cell, c, r)).join('')}</w:tr>`).join('')}</w:tbl>${this.paragraph([], { props: '<w:spacing w:before="0" w:after="60" w:line="200" w:lineRule="exact"/>' })}`;
  }
  inlineDrawing(cx, cy, name, alt, graphic) {
    const id = this.nextId();
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="${name} ${id}" descr="${esc(alt)}"/><wp:cNvGraphicFramePr/>${graphic(id)}</wp:inline></w:drawing></w:r>`;
  }
  image(block) {
    const image = loadImage(block.path, this.resolveImage);
    if (image.turned) this.warnings.push(`图片“${block.path}”带有旋转信息，Word 里可能是横着的，请先转正再插入`);
    const full = this.contentWidth * 635;
    let cx = block.width ? full * block.width / 100 : Math.min(full, image.width * 6350);
    let cy = cx * image.height / image.width;
    const tallest = 7_400_000;
    if (cy > tallest) { cx *= tallest / cy; cy = tallest; }
    const relation = this.pkg.addRel(this.part, 'image', addImagePart(this.pkg, 'word', image));
    [cx, cy] = [Math.round(cx), Math.round(cy)];
    const drawing = this.inlineDrawing(cx, cy, 'Picture', block.alt, id => `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(block.alt || `image${id}`)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${relation}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`);
    return this.figure(drawing, block.alt);
  }
  chart(block) {
    const chart = normalizeChart(block.spec);
    const cx = this.contentWidth * 635;
    const horizontal = chart.type.endsWith('bar');
    const cy = Math.round(horizontal ? Math.min(6_500_000, Math.max(2_700_000, chart.categories.length * 330_000 + 700_000)) : 3_050_000);
    const relation = this.pkg.addRel(this.part, 'chart', addChartPart(this.pkg, chart, { folder: 'word', size: 9, workbook: chartWorkbook }));
    return this.figure(this.inlineDrawing(cx, cy, 'Chart', chart.title || '图表', () => `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${relation}"/></a:graphicData></a:graphic>`), block.spec.caption);
  }
  figure(drawing, caption) {
    const props = `${caption ? '<w:keepNext/>' : ''}<w:spacing w:before="120" w:after="${caption ? 60 : 160}"/><w:ind w:firstLine="0"/><w:jc w:val="center"/>`;
    return this.paragraph(drawing, { props }) + (caption ? this.paragraph([{ text: String(caption) }], { style: this.style('caption'), props: this.style('caption') ? '' : '<w:jc w:val="center"/>' }) : '');
  }

  blocks(list) {
    return list.map(block => {
      // A page break belongs to the paragraph after it, so no empty line is left at the top of the page.
      if (block.type === 'pagebreak') { this.breakNext = true; return ''; }
      if (this.breakNext && block.type === 'table') return this.paragraph([], { props: '<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>' }) + this.table(block);
      switch (block.type) {
        case 'heading': return this.heading(block);
        case 'paragraph': return this.paragraph(block.inline, { style: this.style('body') });
        case 'list': return this.list(block);
        case 'table': return this.table(block);
        case 'code': return block.text.split('\n').map((line, i, all) => this.paragraph([{ text: line }], { style: this.style('codeBlock'), props: this.style('codeBlock') ? (i < all.length - 1 ? '<w:keepNext/>' : '') : '<w:ind w:left="240"/>' })).join('');
        case 'quote': return block.blocks.map(item => (item.type === 'list' ? this.list(item) : this.paragraph(item.inline, { style: this.style('quote'), props: this.style('quote') ? '' : '<w:ind w:left="420"/>' }))).join('');
        case 'rule': return this.paragraph([], { props: `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="${tint(this.colors.dark, 0.75)}"/></w:pBdr><w:spacing w:before="60" w:after="160"/>` });
        case 'image': return this.image(block);
        case 'chart': return this.chart(block);
        default: return '';
      }
    }).join('');
  }
}

const BULLETS = ['•', '–', '▪', '•', '–'];
const level = (index, ordered) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? ['decimal', 'lowerLetter', 'lowerRoman'][index % 3] : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${index + 1}.` : BULLETS[index]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (index + 1)}" w:hanging="${ordered ? 420 : 300}"/></w:pPr>${ordered ? '' : '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:hint="default"/></w:rPr>'}</w:lvl>`;
export const abstractNumbering = (id, ordered) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${[0, 1, 2, 3, 4].map(index => level(index, ordered)).join('')}</w:abstractNum>`;
/** List numbering: every ordered list restarts from its own first number. */
export class Numbering {
  constructor({ bullet = 1, ordered = 2, next = 3, nums = [] } = {}) { Object.assign(this, { bullet, ordered, next, nums }); this.bulletNum = 0; }
  num(abstract, starts = []) {
    const id = this.next++;
    this.nums.push(`<w:num w:numId="${id}"><w:abstractNumId w:val="${abstract}"/>${starts.map((start, index) => (start ? `<w:lvlOverride w:ilvl="${index}"><w:startOverride w:val="${start}"/></w:lvlOverride>` : '')).join('')}</w:num>`);
    return id;
  }
  start(items) {
    if (items.some(item => !item.ordered)) this.bulletNum ||= this.num(this.bullet);
    const first = [0, 1, 2, 3, 4].map(index => items.find(item => item.ordered && item.level === index)?.start ?? 0);
    return { bullet: this.bulletNum, ordered: first.some(Boolean) ? this.num(this.ordered, first.map(start => start || 1)) : 0 };
  }
}

const STYLE_IDS = {
  body: 'BodyText', list: 'ListParagraph', caption: 'Caption', quote: 'Quote', code: 'CodeChar', codeBlock: 'CodeBlock', link: 'Hyperlink',
  heading1: 'Heading1', heading2: 'Heading2', heading3: 'Heading3', heading4: 'Heading4', heading5: 'Heading5', heading6: 'Heading6',
};
function stylesXml(colors, language, formal) {
  const fonts = latin => (latin ? `<w:rFonts w:ascii="${latin}" w:hAnsi="${latin}" w:eastAsiaTheme="minorEastAsia" w:cs="${latin}"/>` : '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia" w:cstheme="minorBidi"/>');
  const style = (id, name, { based = 'Normal', next = '', p = '', r = '', type = 'paragraph', q = true, priority = 9 }) => `<w:style w:type="${type}" w:styleId="${id}"${/^(?:Code|Cover)/.test(id) ? ' w:customStyle="1"' : ''}><w:name w:val="${name}"/>${based ? `<w:basedOn w:val="${based}"/>` : ''}${next ? `<w:next w:val="${next}"/>` : ''}<w:uiPriority w:val="${priority}"/>${q ? '<w:qFormat/>' : ''}${p ? `<w:pPr>${p}</w:pPr>` : ''}${r ? `<w:rPr>${r}</w:rPr>` : ''}</w:style>`;
  const size = points => `<w:sz w:val="${points * 2}"/><w:szCs w:val="${points * 2}"/>`;
  const color = value => `<w:color w:val="${value}"/>`;
  const muted = tint(colors.dark, 0.4);
  const chinese = language !== 'en-US';
  const heads = HEADING_SIZES.map((points, i) => style(`Heading${i + 1}`, `heading ${i + 1}`, {
    next: 'BodyText', p: `<w:keepNext/><w:keepLines/><w:spacing w:before="${[400, 320, 260, 220, 200, 200][i]}" w:after="${[160, 120, 100, 80, 80, 80][i]}" w:line="288" w:lineRule="auto"/><w:outlineLvl w:val="${i}"/>`,
    r: `<w:b/><w:bCs/>${color(i < 2 && !formal ? colors.primary : colors.dark)}${size(points)}`,
  })).join('');
  const toc = [1, 2, 3].map(i => style(`TOC${i}`, `toc ${i}`, { q: false, priority: 39, p: `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="8950"/></w:tabs><w:spacing w:before="${i === 1 ? 100 : 20}" w:after="40"/><w:ind w:left="${(i - 1) * 320}"/>`, r: i === 1 ? '<w:b/>' : '' })).join('');
  return `${XML_HEAD}<w:styles ${WORD_NS}><w:docDefaults><w:rPrDefault><w:rPr>${fonts()}${color(colors.dark)}${size(BODY)}<w:lang w:val="en-US" w:eastAsia="${chinese ? language : 'zh-CN'}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="324" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${fonts()}</w:rPr></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
    + style('BodyText', 'Body Text', { priority: 1, p: formal && chinese ? '<w:ind w:firstLineChars="200" w:firstLine="440"/><w:jc w:val="both"/>' : '' })
    + heads
    + style('Title', 'Title', { next: 'Subtitle', priority: 10, p: `<w:keepNext/><w:spacing w:before="0" w:after="120" w:line="288" w:lineRule="auto"/>${formal ? '<w:jc w:val="center"/>' : ''}`, r: `<w:b/><w:bCs/>${color(colors.dark)}${size(24)}` })
    + style('Subtitle', 'Subtitle', { next: 'BodyText', priority: 11, p: `<w:spacing w:after="320"/>${formal ? '<w:jc w:val="center"/>' : ''}`, r: `${color(muted)}${size(12)}` })
    + style('CoverTitle', 'Cover Title', { next: 'CoverText', priority: 12, p: '<w:spacing w:before="4200" w:after="240" w:line="288" w:lineRule="auto"/>', r: `<w:b/><w:bCs/>${color(colors.primary)}${size(34)}` })
    + style('CoverText', 'Cover Text', { priority: 12, p: '<w:spacing w:after="80"/>', r: `${color(muted)}${size(13)}` })
    + style('ListParagraph', 'List Paragraph', { priority: 34, p: '<w:spacing w:after="60"/>' })
    + style('Caption', 'caption', { next: 'BodyText', priority: 35, p: '<w:spacing w:before="40" w:after="200"/><w:jc w:val="center"/>', r: `${color(muted)}${size(9.5)}` })
    + style('Quote', 'Quote', { next: 'BodyText', priority: 29, p: `<w:shd w:val="clear" w:color="auto" w:fill="${colors.soft}"/><w:spacing w:before="60" w:after="120"/><w:ind w:left="240" w:right="240"/>`, r: color(tint(colors.dark, 0.15)) })
    + style('CodeBlock', 'Code Block', { priority: 36, p: '<w:shd w:val="clear" w:color="auto" w:fill="F4F5F7"/><w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/><w:ind w:left="160" w:right="160"/>', r: `${fonts('Courier New')}${size(9.5)}` })
    + style('CodeChar', 'Code Char', { type: 'character', based: 'DefaultParagraphFont', priority: 36, r: `${fonts('Courier New')}${size(10)}<w:shd w:val="clear" w:color="auto" w:fill="F1F2F4"/>` })
    + style('Hyperlink', 'Hyperlink', { type: 'character', based: 'DefaultParagraphFont', priority: 99, q: false, r: `${color('1F6FB2')}<w:u w:val="single"/>` })
    + style('Header', 'header', { priority: 99, q: false, p: '<w:tabs><w:tab w:val="right" w:pos="8950"/></w:tabs><w:spacing w:after="0"/>', r: `${color(muted)}${size(9)}` })
    + style('Footer', 'footer', { priority: 99, q: false, p: '<w:spacing w:after="0"/><w:jc w:val="center"/>', r: `${color(muted)}${size(9)}` })
    + style('TOCHeading', 'TOC Heading', { priority: 39, p: '<w:keepNext/><w:spacing w:after="200"/>', r: `<w:b/>${color(colors.dark)}${size(16)}` })
    + toc + '</w:styles>';
}

const field = (instruction, shown, props = '') => `<w:r>${props}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${props}<w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r><w:r>${props}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${props}<w:t>${esc(shown)}</w:t></w:r><w:r>${props}<w:fldChar w:fldCharType="end"/></w:r>`;
const TOC_TITLE = { 'zh-CN': '目录', 'zh-TW': '目錄', 'en-US': 'Contents' };

/** A rough page for each heading, so the contents list reads sensibly before Word refreshes it. */
function estimatePages(blocks, room, first) {
  const perPage = 690;
  let used = 0;
  let page = first;
  const pages = [];
  const take = height => { used += height; while (used > perPage) { used -= perPage; page++; } };
  for (const block of blocks) {
    if (block.type === 'heading') { if (used > perPage - 60) { page++; used = 0; } pages.push(page); take(HEADING_SIZES[block.level - 1] * 1.6 + 22); }
    else if (block.type === 'paragraph') take(lineCount(plain(block.inline), BODY, room) * 19.5 + 6);
    else if (block.type === 'list') for (const item of block.items) take(lineCount(plain(item.inline), BODY, room - 21) * 19.5 + 3);
    else if (block.type === 'table') take(block.rows.length * 24 + 12);
    else if (block.type === 'code') take(block.text.split('\n').length * 15);
    else if (block.type === 'image' || block.type === 'chart') take(270);
    else if (block.type === 'pagebreak') { page++; used = 0; } else take(24);
  }
  return { pages, total: page };
}

/** { content, title, subtitle, cover, toc, header, footer, page_numbers, orientation, style, theme, language, author } → { buffer, warnings, headings, pages }. */
export function createDocument(spec, { resolveImage }) {
  const language = languageOf(spec.language, `${spec.title ?? ''}${spec.content ?? ''}`);
  const colors = palette(spec.theme);
  const blocks = parseMarkdown(spec.content);
  if (!blocks.length) throw new Error('Word 文档的正文（content）不能为空');
  // A leading “# Title” that repeats the title would print it twice.
  if (spec.title && blocks[0].type === 'heading' && plain(blocks[0].inline).trim() === String(spec.title).trim()) blocks.shift();
  const landscape = spec.orientation === 'landscape';
  const width = landscape ? PAGE.height : PAGE.width;
  const contentWidth = width - PAGE.side * 2;
  const pkg = new OfficePackage();
  const part = 'word/document.xml';
  pkg.addRel('', 'officeDocument', part);
  documentProperties(pkg, spec);
  const numbering = new Numbering();
  const writer = new WordWriter(pkg, part, { styles: STYLE_IDS, colors, contentWidth, resolveImage, numbering });
  const cover = Boolean(spec.cover === true && spec.title);
  const headed = blocks.filter(block => block.type === 'heading' && block.level <= 3).length;
  const toc = spec.toc === true && headed > 1;
  // Without a cover the title comes first on the page after the contents, and takes the break instead.
  writer.breakNext = cover || (toc && !spec.title);
  const body = writer.blocks(blocks);
  writer.breakNext = false;
  const text = value => [{ text: String(value) }];
  let front = '';
  if (cover) {
    front += writer.paragraph(text(spec.title), { style: 'CoverTitle' });
    if (spec.subtitle) front += writer.paragraph(text(spec.subtitle), { style: 'CoverText' });
    for (const line of String(spec.cover_note ?? '').split('\n').filter(Boolean)) front += writer.paragraph(text(line), { style: 'CoverText' });
  }
  const estimate = estimatePages(blocks, contentWidth / 20, 1 + (cover ? 1 : 0) + (toc ? 1 : 0));
  if (toc) {
    let index = 0;
    const entries = writer.headings.map((heading, i) => ({ ...heading, mark: `_Covey${i + 1}`, page: estimate.pages[i] ?? 1 })).filter(heading => heading.level <= 3);
    writer.breakNext = cover;
    front += writer.paragraph(text(TOC_TITLE[language]), { style: 'TOCHeading' });
    front += entries.map((entry, i, all) => {
      index = i;
      const open = i === 0 ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : '';
      const close = index === all.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : '';
      return `<w:p><w:pPr><w:pStyle w:val="TOC${entry.level}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${contentWidth}"/></w:tabs></w:pPr>${open}<w:hyperlink w:anchor="${entry.mark}" w:history="1"><w:r><w:t xml:space="preserve">${esc(entry.text)}</w:t></w:r><w:r><w:tab/></w:r>${field(`PAGEREF ${entry.mark} \\h`, String(entry.page))}</w:hyperlink>${close}</w:p>`;
    }).join('');
  }
  writer.breakNext = toc && !cover;
  if (!cover && spec.title) front += writer.paragraph(text(spec.title), { style: 'Title' }) + (spec.subtitle ? writer.paragraph(text(spec.subtitle), { style: 'Subtitle' }) : '');
  let refs = '';
  if (spec.header) {
    pkg.set('word/header1.xml', `${XML_HEAD}<w:hdr ${WORD_NS}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr><w:r><w:t xml:space="preserve">${esc(spec.header)}</w:t></w:r></w:p></w:hdr>`, TYPE('header'));
    refs += `<w:headerReference w:type="default" r:id="${pkg.addRel(part, 'header', 'word/header1.xml')}"/>`;
  }
  if (spec.footer || spec.page_numbers !== false) {
    pkg.set('word/footer1.xml', `${XML_HEAD}<w:ftr ${WORD_NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${spec.footer ? `<w:r><w:t xml:space="preserve">${esc(spec.footer)}${spec.page_numbers !== false ? '   ·   ' : ''}</w:t></w:r>` : ''}${spec.page_numbers !== false ? field('PAGE', '1') : ''}</w:p></w:ftr>`, TYPE('footer'));
    refs += `<w:footerReference w:type="default" r:id="${pkg.addRel(part, 'footer', 'word/footer1.xml')}"/>`;
  }
  const section = `<w:sectPr>${refs}<w:pgSz w:w="${width}" w:h="${landscape ? PAGE.width : PAGE.height}"${landscape ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.side}" w:bottom="${PAGE.margin}" w:left="${PAGE.side}" w:header="720" w:footer="680" w:gutter="0"/>${cover ? '<w:titlePg/>' : ''}</w:sectPr>`;
  pkg.set(part, `${XML_HEAD}<w:document ${WORD_NS}><w:body>${front}${body}${section}</w:body></w:document>`, CONTENT_TYPES.docx);
  pkg.set('word/styles.xml', stylesXml(colors, language, spec.style === 'formal'), TYPE('styles'));
  pkg.set('word/numbering.xml', `${XML_HEAD}<w:numbering ${WORD_NS}>${abstractNumbering(1, false)}${abstractNumbering(2, true)}${numbering.nums.join('')}</w:numbering>`, TYPE('numbering'));
  pkg.set('word/settings.xml', `${XML_HEAD}<w:settings ${WORD_NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:eastAsia="${language === 'en-US' ? 'zh-CN' : language}"/></w:settings>`, TYPE('settings'));
  const font = (name, alternative, charset, family) => `<w:font w:name="${name}">${alternative ? `<w:altName w:val="${alternative}"/>` : ''}<w:charset w:val="${charset}"/><w:family w:val="${family}"/><w:pitch w:val="variable"/></w:font>`;
  pkg.set('word/fontTable.xml', `${XML_HEAD}<w:fonts ${WORD_NS}>${font(LATIN_FONT, '', '00', 'swiss')}${font('Microsoft YaHei', 'PingFang SC', '86', 'swiss')}${font('Microsoft JhengHei', 'PingFang TC', '88', 'swiss')}</w:fonts>`, TYPE('fontTable'));
  pkg.set('word/theme/theme1.xml', themeXml(spec.theme ?? 'ink'), THEME_TYPE);
  for (const [kind, name] of [['styles', 'styles'], ['numbering', 'numbering'], ['settings', 'settings'], ['fontTable', 'fontTable'], ['theme', 'theme/theme1']]) pkg.addRel(part, kind, `word/${name}.xml`);
  return { buffer: pkg.toBuffer(), warnings: writer.warnings, headings: writer.headings, pages: estimate.total };
}
export { parseInline };
