// Draws slides from a compact description: real title and body placeholders, editable text boxes, native tables and
// charts. Colors and fonts come from the deck's theme, so slides added to somebody's deck take on its look.
//
// Lengths are points on a canvas 540 high; other slide sizes scale, 4:3 decks are simply narrower.
import { addChartPart, normalizeChart } from './chart.js';
import { chartWorkbook } from './excel.js';
import { addImagePart, loadImage } from './images.js';
import { parseInline, plain } from './markdown.js';
import { longestWord, textHeight, textWidth } from './metrics.js';
import { esc } from './xml.js';

export const SLIDE_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
export const LAYOUTS = ['title', 'section', 'agenda', 'bullets', 'two_columns', 'cards', 'stats', 'steps', 'chart', 'table', 'image', 'quote', 'closing'];
const SPACING = 1.1;

export const color = value => {
  if (/^[0-9A-F]{6}$/i.test(value)) return `<a:srgbClr val="${value}"/>`;
  const [name, soft] = value.split('-');
  return `<a:schemeClr val="${name}">${soft ? `<a:lumMod val="${100 - Number(soft)}000"/><a:lumOff val="${soft}000"/>` : ''}</a:schemeClr>`;
};
const fillXml = value => (value ? `<a:solidFill>${color(value)}</a:solidFill>` : '<a:noFill/>');
const MUTED = 'tx1-35';

export class SlideWriter {
  /** frame: where content goes, below the title. */
  constructor(pkg, part, { width, height, frame, resolveImage, language = 'zh-CN', where = '' }) {
    Object.assign(this, { pkg, part, resolveImage, language, where });
    this.scale = height / 540;
    this.w = width / this.scale;
    this.frame = frame ?? { x: 48, y: 112, w: this.w - 96, h: 376 };
    this.shapes = [];
    this.id = 1;
    this.warnings = [];
  }
  emu(value) { return Math.round(value * this.scale * 12700); }
  xfrm(tag, { x, y, w, h }) { return `<${tag}><a:off x="${this.emu(x)}" y="${this.emu(y)}"/><a:ext cx="${this.emu(w)}" cy="${this.emu(h)}"/></${tag}>`; }

  runs(text, { size, bold, tone }) {
    return parseInline(String(text ?? '')).map(run => run.text.split('\n').map(part => {
      const link = run.href ? `<a:hlinkClick r:id="${this.pkg.addRel(this.part, 'hyperlink', run.href, { external: true })}"/>` : '';
      return part ? `<a:r><a:rPr lang="${this.language}" altLang="en-US"${size ? ` sz="${Math.round(size * this.scale * 100)}"` : ''}${bold || run.bold ? ' b="1"' : ''}${run.italic ? ' i="1"' : ''} dirty="0">${tone && !link ? `<a:solidFill>${color(tone)}</a:solidFill>` : ''}${link}</a:rPr><a:t>${esc(part)}</a:t></a:r>` : '';
    }).join('<a:br/>')).join('');
  }
  /** paras: [{ text, size, bold, tone, align, bullet, level, before }]. ph: placeholder attributes. */
  text(paras, { ph, box, fill, anchor = 't', geometry = 'rect', inset = 0, name, line }) {
    const id = ++this.id;
    const body = paras.map(para => {
      const level = para.level ?? 0;
      const bullet = ph && para.bullet !== false ? '' : para.bullet ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : '<a:buNone/>';
      const indent = para.bullet && !ph ? ` marL="${this.emu(16 * (level + 1))}" indent="-${this.emu(16)}"` : ph ? '' : ' marL="0" indent="0"';
      const props = `<a:pPr${indent}${level && ph ? ` lvl="${level}"` : ''}${para.align ? ` algn="${para.align}"` : ''}>${ph ? '' : `<a:lnSpc><a:spcPct val="${Math.round(SPACING * 100000)}"/></a:lnSpc>`}${para.before !== undefined ? `<a:spcBef><a:spcPts val="${Math.round(para.before * this.scale * 100)}"/></a:spcBef>` : ''}${bullet}</a:pPr>`;
      return `<a:p>${props}${this.runs(para.text, para)}</a:p>`;
    }).join('') || '<a:p><a:endParaRPr lang="zh-CN"/></a:p>';
    const margin = this.emu(inset);
    this.shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name ?? (ph ? 'Placeholder' : 'Text'))} ${id}"/><p:cNvSpPr${ph ? '><a:spLocks noGrp="1"/></p:cNvSpPr>' : !fill && geometry === 'rect' ? ' txBox="1"/>' : '/>'}<p:nvPr>${ph ? `<p:ph ${ph}/>` : ''}</p:nvPr></p:nvSpPr><p:spPr>${box ? this.xfrm('a:xfrm', box) : ''}${ph ? '' : `<a:prstGeom prst="${geometry}"><a:avLst>${geometry === 'roundRect' ? '<a:gd name="adj" fmla="val 4000"/>' : ''}</a:avLst></a:prstGeom>${fillXml(fill)}<a:ln${line ? ` w="${this.emu(1)}">${fillXml(line)}` : '><a:noFill/>'}</a:ln>`}</p:spPr><p:txBody>${ph ? '<a:bodyPr><a:normAutofit/></a:bodyPr>' : `<a:bodyPr wrap="square" lIns="${margin}" tIns="${margin}" rIns="${margin}" bIns="${margin}" rtlCol="0" anchor="${anchor}"><a:noAutofit/></a:bodyPr>`}<a:lstStyle/>${body}</p:txBody></p:sp>`);
    return id;
  }

  measure(paras, width) {
    return paras.reduce((sum, para, i) => sum + textHeight(plain(parseInline(String(para.text ?? ''))), para.size, width - (para.bullet ? 16 * ((para.level ?? 0) + 1) : 0), { bold: para.bold, spacing: SPACING }) + (i ? para.before ?? 0 : 0), 0);
  }
  /** Largest text that fits; reports what does not fit even at the smallest readable size. */
  fit(make, sizes, { w, h }, what) {
    for (const size of sizes) { const paras = make(size); if (this.measure(paras, w) <= h) return { paras, size }; }
    const paras = make(sizes.at(-1));
    this.warnings.push(`${this.where}${what}放不下（约超出 ${Math.ceil((this.measure(paras, w) / h - 1) * 100)}%），请精简文字或拆成两页`);
    return { paras, size: sizes.at(-1) };
  }

  title(text, { type = 'title', width = this.w - 96, size = 28, lines = 1 } = {}) {
    if (!String(text ?? '').trim()) throw new Error(`${this.where}缺少标题（title）`);
    const shown = plain(parseInline(String(text)));
    const limit = 58 * lines;
    let fitted = size;
    while (fitted > size * 0.7 && textHeight(shown, fitted, width, { bold: true }) > limit) fitted -= 2;
    if (textHeight(shown, fitted, width, { bold: true }) > limit) this.warnings.push(`${this.where}标题太长，请缩短到 ${lines > 1 ? '两行' : '一行'}以内`);
    this.text([{ text, bullet: false, ...(fitted !== size ? { size: fitted } : {}) }], { ph: `type="${type}"`, name: 'Title' });
  }
  /** Bullets may be strings, or { text, sub: [...] }. */
  bulletParas(items, size) {
    return (Array.isArray(items) ? items : [items]).filter(Boolean).flatMap((item, i) => [
      { text: typeof item === 'string' ? item : item.text, size, bullet: true, before: i ? size * 0.55 : 0 },
      ...(Array.isArray(item?.sub) ? item.sub.map(sub => ({ text: sub, size: Math.max(13, size - 3), bullet: true, level: 1, before: size * 0.25, tone: MUTED })) : []),
    ]);
  }
  bullets(items, box, { ph, what = '要点' } = {}) {
    const { paras, size } = this.fit(at => this.bulletParas(items, at), [20, 18, 16, 15, 14], box, what);
    if (!ph) return this.text(paras, { box });
    // A placeholder keeps its own size and bullets unless the text had to be made smaller.
    return this.text(paras.map(para => ({ ...para, ...(size === 20 ? { size: undefined, before: undefined, tone: undefined } : {}) })), { ph, box, name: 'Content' });
  }
  chart(spec, box) {
    let chart;
    try { chart = normalizeChart(spec); } catch (error) { throw new Error(`${this.where}${error.message}`); }
    const relation = this.pkg.addRel(this.part, 'chart', addChartPart(this.pkg, chart, { folder: 'ppt', size: Math.round(12 * this.scale), workbook: chartWorkbook }));
    const id = ++this.id;
    this.shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}" descr="${esc(chart.title || chart.series.map(item => item.name).join('、'))}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${this.xfrm('p:xfrm', box)}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${relation}"/></a:graphicData></a:graphic></p:graphicFrame>`);
  }
  image(path, box, { alt = '', cover = false } = {}) {
    let image;
    try { image = loadImage(path, this.resolveImage); } catch (error) { throw new Error(`${this.where}${error.message}`); }
    if (image.turned) this.warnings.push(`${this.where}图片“${path}”带有旋转信息，可能是横着的，请先转正再插入`);
    const relation = this.pkg.addRel(this.part, 'image', addImagePart(this.pkg, 'ppt', image));
    const ratio = image.width / image.height;
    let crop = '';
    let place = box;
    if (cover) {
      const cut = ratio > box.w / box.h ? 1 - box.w / box.h / ratio : 1 - ratio / (box.w / box.h);
      const half = Math.round(cut * 50000);
      crop = ratio > box.w / box.h ? `<a:srcRect l="${half}" r="${half}"/>` : `<a:srcRect t="${half}" b="${half}"/>`;
    } else {
      const w = Math.min(box.w, box.h * ratio);
      place = { w, h: w / ratio, x: box.x + (box.w - w) / 2, y: box.y + (box.h - w / ratio) / 2 };
    }
    const id = ++this.id;
    this.shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${esc(alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relation}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${this.xfrm('a:xfrm', place)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
  }

  /** Splits a table into slide-sized pieces; returns the rows that did not fit. */
  table(spec, box) {
    const header = (spec?.columns ?? []).map(String);
    const rows = Array.isArray(spec?.rows) ? spec.rows : [];
    if (!header.length || !rows.length) throw new Error(`${this.where}表格需要 columns 和 rows`);
    if (rows.some(row => !Array.isArray(row) || row.length > header.length)) throw new Error(`${this.where}表格每一行的值不能多于列数（${header.length} 列）`);
    const cells = rows.map(row => header.map((_, c) => String(row[c] ?? '')));
    const shown = text => plain(parseInline(text));
    const numeric = header.map((_, c) => cells.every(row => /^[-+¥$€£]?\s*[\d,]*\.?\d+\s*(?:%|％|万|亿|元|x|倍)?$|^[-—–]?$/.test(shown(row[c]).trim())) && cells.some(row => /\d/.test(row[c])));
    const pad = 9;
    const layout = size => {
      const least = header.map((name, c) => Math.max(...[name, ...cells.map(row => row[c])].map((text, i) => longestWord(shown(text), size, { bold: i === 0 }))) + pad * 2);
      const ideal = header.map((name, c) => Math.max(least[c], Math.min(box.w * 0.5, Math.max(...[name, ...cells.map(row => row[c])].map((text, i) => textWidth(shown(text), size, { bold: i === 0 }))) + pad * 2)));
      const sum = list => list.reduce((a, b) => a + b, 0);
      const widths = sum(ideal) <= box.w ? ideal.map(width => width * box.w / sum(ideal))
        : sum(least) >= box.w ? least.map(width => width * box.w / sum(least)) : least.map((width, c) => width + (ideal[c] - width) * (box.w - sum(least)) / (sum(ideal) - sum(least)));
      const height = (row, bold) => Math.max(size * 2, ...row.map((text, c) => textHeight(shown(text), size, widths[c] - pad * 2, { bold }) + 12));
      return { size, widths, head: height(header, true), heights: cells.map(row => height(row, false)), tight: sum(least) > box.w };
    };
    let plan;
    for (const size of [16, 14, 13, 12]) { plan = layout(size); if (!plan.tight && plan.head + plan.heights.reduce((a, b) => a + b, 0) <= box.h) break; }
    if (plan.tight) this.warnings.push(`${this.where}表格有 ${header.length} 列，放不下，请减少列数或缩短内容`);
    let used = plan.head;
    let count = 0;
    while (count < cells.length && used + plan.heights[count] <= box.h) used += plan.heights[count++];
    if (!count) { count = 1; used += plan.heights[0]; this.warnings.push(`${this.where}表格有一行内容过长，请精简`); }
    // A short table gets a little more air instead of leaving half the slide empty.
    const air = count === cells.length ? Math.min(1.4, Math.max(1, box.h * 0.92 / used)) : 1;
    plan.head *= air;
    plan.heights = plan.heights.map(height => height * air);
    used *= air;
    const none = side => `<a:${side} w="0"><a:noFill/></a:${side}>`;
    const cell = (text, c, head, last) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${numeric[c] ? 'r' : 'l'}"/>${this.runs(text, { size: plan.size, bold: head, tone: head ? 'bg1' : 'tx1' }) || `<a:endParaRPr lang="${this.language}" sz="${Math.round(plan.size * this.scale * 100)}"/>`}</a:p></a:txBody><a:tcPr marL="${this.emu(pad)}" marR="${this.emu(pad)}" marT="${this.emu(5)}" marB="${this.emu(5)}" anchor="ctr">${none('lnL')}${none('lnR')}${none('lnT')}<a:lnB w="${this.emu(head || last ? 1 : 0.6)}"><a:solidFill>${color(head || last ? 'tx2' : 'tx1-80')}</a:solidFill></a:lnB>${head ? fillXml('tx2') : '<a:noFill/>'}</a:tcPr></a:tc>`;
    const row = (values, height, head, last) => `<a:tr h="${this.emu(height)}">${values.map((text, c) => cell(text, c, head, last)).join('')}</a:tr>`;
    const id = ++this.id;
    this.shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${this.xfrm('p:xfrm', { ...box, h: used })}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${plan.widths.map(width => `<a:gridCol w="${this.emu(width)}"/>`).join('')}</a:tblGrid>${row(header, plan.head, true)}${cells.slice(0, count).map((values, i) => row(values, plan.heights[i], false, i === count - 1)).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
    return rows.slice(count);
  }

  items(spec, least, most) {
    const items = Array.isArray(spec.items) ? spec.items : [];
    if (items.length < least || items.length > most) throw new Error(`${this.where}版式 ${spec.layout} 需要 ${least}–${most} 个 items，现在有 ${items.length} 个`);
    return items.map(item => (typeof item === 'string' ? { title: item } : item ?? {}));
  }

  /** Draws one slide; returns { layout, rest } where rest is a slide that continues it. */
  draw(spec) {
    const { x, y, w, h } = this.frame;
    const side = (box, left) => ({ ...box, x: left ? x : x + w - box.w });
    switch (spec.layout) {
      case 'title': case 'closing':
        this.title(spec.title, { type: 'ctrTitle', size: 40, lines: 2, width: this.w * 0.75 });
        if (spec.subtitle) this.text([{ text: spec.subtitle, bullet: false }], { ph: 'type="subTitle" idx="1"', name: 'Subtitle' });
        return { layout: 'title' };
      case 'section':
        this.title(spec.title, { size: 34, lines: 2, width: this.w * 0.75 });
        if (spec.subtitle) this.text([{ text: spec.subtitle, bullet: false }], { ph: 'type="body" idx="1"', name: 'Text' });
        return { layout: 'section' };
      case 'agenda': {
        this.title(spec.title);
        const items = this.items(spec, 2, 8);
        const columns = items.length > 5 ? 2 : 1;
        const perColumn = Math.ceil(items.length / columns);
        const row = Math.min(72, h / perColumn);
        const width = (w - (columns - 1) * 40) / columns;
        items.forEach((item, i) => {
          const at = { x: x + Math.floor(i / perColumn) * (width + 40), y: y + (i % perColumn) * row };
          this.text([{ text: String(i + 1).padStart(2, '0'), size: 24, bold: true, tone: 'accent1' }], { box: { ...at, w: 52, h: row - 12 }, anchor: 'ctr', name: 'Number' });
          const box = { x: at.x + 58, y: at.y, w: width - 58, h: row - 12 };
          const { paras } = this.fit(size => [{ text: item.title, size, bold: true }, ...(item.text ? [{ text: item.text, size: 14, tone: MUTED, before: 2 }] : [])], [20, 18, 16], box, `第 ${i + 1} 项`);
          this.text(paras, { box, anchor: 'ctr', name: 'Agenda' });
        });
        return { layout: 'only' };
      }
      case 'bullets': {
        this.title(spec.title);
        if (!spec.bullets?.length) throw new Error(`${this.where}版式 bullets 需要 bullets`);
        if (spec.image) {
          const box = { x, y, w: w * 0.52, h };
          this.bullets(spec.bullets, box, { ph: 'idx="1"' });
          this.image(spec.image, side({ x, y, w: w * 0.42, h }, false), { alt: spec.caption });
        } else this.bullets(spec.bullets, { x, y, w, h }, { ph: 'idx="1"' });
        return { layout: 'content' };
      }
      case 'two_columns': {
        this.title(spec.title);
        const width = (w - 28) / 2;
        [spec.left, spec.right].forEach((column, i) => {
          if (!column) throw new Error(`${this.where}版式 two_columns 需要 left 和 right`);
          const box = { x: x + i * (width + 28), y, w: width, h };
          this.text([], { box, fill: 'bg2', geometry: 'roundRect', name: 'Panel' });
          const inner = { x: box.x + 22, y: y + 20, w: width - 44, h: h - 40 };
          if (column.heading) { this.text([{ text: column.heading, size: 20, bold: true, tone: 'tx2' }], { box: { ...inner, h: 30 }, name: 'Heading' }); inner.y += 42; inner.h -= 42; }
          this.bullets(column.bullets ?? (column.text ? [column.text] : []), inner, { what: `${i ? '右' : '左'}栏文字` });
        });
        return { layout: 'only' };
      }
      case 'cards': {
        this.title(spec.title);
        const items = this.items(spec, 2, 6);
        const columns = items.length > 4 ? 3 : items.length;
        const lines = Math.ceil(items.length / columns);
        const gap = 20;
        const width = (w - gap * (columns - 1)) / columns;
        const room = (h - gap * (lines - 1)) / lines;
        const make = item => size => [{ text: item.title, size: size + 3, bold: true, tone: 'tx2' }, ...(item.text ? [{ text: item.text, size, before: 8 }] : [])];
        const fits = items.map((item, i) => this.fit(make(item), [18, 16, 15, 14, 13], { w: width - 40, h: room - 40 }, `第 ${i + 1} 张卡片文字`));
        const size = Math.min(...fits.map(fit => fit.size));
        const paras = items.map(item => make(item)(size));
        const height = Math.min(room, Math.max(room * (lines === 1 ? 0.6 : 1), ...paras.map(list => this.measure(list, width - 40) + 44)));
        items.forEach((_, i) => this.text(paras[i], { box: { x: x + (i % columns) * (width + gap), y: y + Math.floor(i / columns) * (height + gap), w: width, h: height }, fill: 'bg2', geometry: 'roundRect', inset: 20, name: 'Card' }));
        return { layout: 'only' };
      }
      case 'stats': {
        this.title(spec.title);
        const items = this.items(spec, 1, 4);
        const gap = 28;
        const width = (w - gap * (items.length - 1)) / items.length;
        const values = items.map(item => String(item.value ?? item.title ?? ''));
        let size = 60;
        while (size > 28 && values.some(value => textWidth(value, size, { bold: true }) > width)) size -= 2;
        const top = y + (spec.text ? 12 : 48);
        items.forEach((item, i) => {
          const at = x + i * (width + gap);
          this.text([{ text: values[i], size, bold: true, tone: `accent${i % 2 ? 2 : 1}` }], { box: { x: at, y: top, w: width, h: size * 1.45 }, anchor: 'b', name: 'Value' });
          const box = { x: at, y: top + size * 1.45 + 8, w: width, h: 96 };
          const { paras } = this.fit(at2 => [{ text: item.label ?? '', size: at2 + 2, bold: true }, ...(item.note ? [{ text: item.note, size: at2 - 1, tone: MUTED, before: 4 }] : [])], [16, 15, 14], box, `第 ${i + 1} 个数字的说明`);
          this.text(paras, { box, name: 'Label' });
        });
        if (spec.text) {
          const box = { x, y: Math.min(y + h - 100, top + size * 1.45 + 112), w, h: 100 };
          const { paras } = this.fit(at => [{ text: spec.text, size: at }], [18, 16, 14], { w: w - 44, h: box.h - 36 }, '说明文字');
          this.text(paras, { box, fill: 'bg2', geometry: 'roundRect', inset: 20, anchor: 'ctr', name: 'Note' });
        }
        return { layout: 'only' };
      }
      case 'steps': {
        this.title(spec.title);
        const items = this.items(spec, 2, 6);
        const width = w / items.length;
        const top = y + 24;
        this.shapes.push(`<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${++this.id}" name="Line ${this.id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${this.xfrm('a:xfrm', { x: x + 20, y: top + 20, w: width * (items.length - 1), h: 0 })}<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${this.emu(1.5)}">${fillXml('tx1-75')}</a:ln></p:spPr></p:cxnSp>`);
        const fits = items.map((item, i) => {
          const make = size => [{ text: item.title ?? '', size: size + 3, bold: true }, ...(item.text ? [{ text: item.text, size, before: 6, tone: 'tx1-15' }] : [])];
          return { make, ...this.fit(make, [18, 16, 15, 14, 13], { w: width - 22, h: h - 100 }, `第 ${i + 1} 步文字`) };
        });
        const size = Math.min(...fits.map(fit => fit.size));
        items.forEach((item, i) => {
          const at = x + i * width;
          this.text([{ text: String(i + 1), size: 18, bold: true, tone: 'bg1', align: 'ctr' }], { box: { x: at, y: top, w: 40, h: 40 }, fill: 'accent1', geometry: 'ellipse', anchor: 'ctr', name: 'Step' });
          let textTop = top + 56;
          if (item.time) { this.text([{ text: item.time, size: 14, bold: true, tone: 'accent2' }], { box: { x: at, y: textTop, w: width - 22, h: 22 }, name: 'Time' }); textTop += 24; }
          this.text(fits[i].make(size), { box: { x: at, y: textTop, w: width - 22, h: y + h - textTop }, name: 'Text' });
        });
        return { layout: 'only' };
      }
      case 'chart': {
        this.title(spec.title);
        if (!spec.chart) throw new Error(`${this.where}版式 chart 需要 chart`);
        const notes = spec.bullets ?? (spec.text ? [spec.text] : null);
        this.chart(spec.chart, { x, y, w: notes ? w * 0.63 : w, h });
        if (notes) this.bullets(notes, { x: x + w * 0.67, y: y + 16, w: w * 0.33, h: h - 32 }, { what: '图表旁的文字' });
        return { layout: 'only' };
      }
      case 'table': {
        this.title(spec.title);
        const note = spec.text ? 40 : 0;
        const rest = this.table(spec.table, { x, y, w, h: h - note });
        if (spec.text && !rest.length) { const box = { x, y: y + h - 30, w, h: 30 }; this.text(this.fit(size => [{ text: spec.text, size, tone: MUTED }], [14, 13, 12], box, '表格说明').paras, { box, anchor: 'b', name: 'Note' }); }
        const more = { 'zh-CN': '（续）', 'zh-TW': '（續）', 'en-US': ' (continued)' }[this.language] ?? '（续）';
        return { layout: 'only', rest: rest.length ? { ...spec, notes: undefined, title: String(spec.title).endsWith(more) ? spec.title : `${spec.title}${more}`, table: { ...spec.table, rows: rest } } : null };
      }
      case 'image': {
        this.title(spec.title);
        if (!spec.image) throw new Error(`${this.where}版式 image 需要 image（工作目录里的图片路径）`);
        const caption = spec.caption ? 34 : 0;
        this.image(spec.image, { x, y, w, h: h - caption }, { alt: spec.caption });
        if (caption) this.text([{ text: spec.caption, size: 14, tone: MUTED, align: 'ctr' }], { box: { x, y: y + h - 26, w, h: 26 }, name: 'Caption' });
        return { layout: 'only' };
      }
      case 'quote': {
        const box = { x: x + w * 0.06, y: 130, w: w * 0.88, h: 240 };
        const quote = String(spec.text ?? spec.title ?? '');
        if (!quote) throw new Error(`${this.where}版式 quote 需要 text`);
        const { size } = this.fit(at => [{ text: quote, size: at, bold: true }], [34, 30, 26, 24], box, '引用文字');
        const tall = Math.min(box.h, this.measure([{ text: quote, size, bold: true }], box.w) + 16);
        const from = 240 - tall / 2;
        this.text([{ text: quote, size, tone: 'tx2', bullet: false }], { ph: 'type="title"', box: { ...box, y: from, h: tall }, name: 'Title' });
        if (spec.by) this.text([{ text: spec.by, size: 18, tone: MUTED }], { box: { ...box, y: from + tall + 14, h: 32 }, name: 'Source' });
        return { layout: 'only' };
      }
      default: throw new Error(`${this.where}版式“${spec.layout}”不支持，可用：${LAYOUTS.join('、')}`);
    }
  }
  xml(number) {
    if (number) this.shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${++this.id}" name="Slide Number ${this.id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>${number}</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`);
    return `<p:sld ${SLIDE_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${this.shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  }
}
