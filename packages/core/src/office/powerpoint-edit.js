// Outlines and edits existing .pptx decks. New slides use the deck's own layouts, colors and fonts.
import { addChartPart, normalizeChart } from './chart.js';
import { chartWorkbook } from './excel.js';
import { parseInline } from './markdown.js';
import { addSlides, setNotes } from './powerpoint.js';
import { Deck, parasText, slideProblems } from './slide-read.js';
import { detectLanguage } from './theme.js';
import { replaceInParagraphs } from './word-edit.js';
import { all, attr, clone, dig, esc, fragment, kid, kids, local, setAttr, textOf } from './xml.js';

const LABEL = { title: '标题', ctrTitle: '标题', subTitle: '副标题', body: '正文', obj: '正文', dt: '日期', ftr: '页脚', sldNum: '页码' };
export function describePowerPoint(pkg, { from = 1, limit = 20 } = {}) {
  const deck = new Deck(pkg);
  const start = Math.max(1, from);
  const shown = deck.slides.slice(start - 1, start - 1 + limit);
  const out = shown.map(({ part }, i) => {
    const lines = deck.items(part).filter(item => !item.inherited && item.ph !== 'sldNum').map(item => {
      const label = `  #${item.id} `;
      if (item.kind === 'table') return `${label}表格 ${item.table.rows.length} 行 × ${item.table.widths.length} 列\n${item.table.rows.slice(0, 20).map((row, r) => `      ${r + 1}: ${row.cells.map(cell => parasText(cell.paras).replace(/\s+/g, ' ').slice(0, 60)).join(' | ')}`).join('\n')}`;
      if (item.kind === 'chart') return `${label}图表${item.chart ? `（${item.chart.type}）${item.chart.title}：${item.chart.series.map(series => `${series.name} ${series.values.slice(0, 12).join('、')}`).join('；')}；类别 ${item.chart.categories.slice(0, 12).join('、')}` : ''}`;
      if (item.kind === 'image') return `${label}图片${item.alt ? `：${item.alt.slice(0, 60)}` : ''}`;
      const text = parasText(item.paras).trim();
      return text ? `${label}${LABEL[item.ph] ?? '文本框'}：${text.slice(0, 500).replace(/\n/g, '\n      ')}` : '';
    }).filter(Boolean);
    const notes = deck.notes(part);
    return `第 ${start + i} 页（${deck.layoutName(part) || '无版式'}）\n${lines.join('\n') || '  （没有文字）'}${notes ? `\n  备注：${notes.slice(0, 300)}` : ''}`;
  });
  const end = start - 1 + shown.length;
  return `PPT 演示文稿，共 ${deck.slides.length} 页，${deck.width / 12700 / 72 >= deck.height / 12700 / 72 * 1.5 ? '16:9' : '4:3'}\n${out.join('\n')}${end < deck.slides.length ? `\n…用 from=${end + 1} 继续读取` : ''}`;
}

/** The deck's layouts by role, and the room below its titles. */
function targetOf(deck) {
  const { pkg } = deck;
  const masters = kids(kid(deck.root, 'sldMasterIdLst'), 'sldMasterId').map(node => pkg.rel(deck.part, attr(node, 'r:id'))?.path).filter(Boolean);
  const used = deck.slides.length ? deck.frame(deck.slides.at(-1).part).masterPart : masters[0];
  const layouts = pkg.relsOf(used ?? masters[0], 'slideLayout').map(rel => rel.path).filter(path => pkg.has(path));
  if (!layouts.length) throw new Error('这个 PPT 没有可用的版式，无法添加页面');
  const roles = path => all(dig(pkg.tree(path), 'cSld', 'spTree'), 'ph').map(node => attr(node, 'type') ?? 'obj');
  const type = name => layouts.find(path => attr(pkg.tree(path), 'type') === name);
  const titled = layouts.filter(path => roles(path).some(role => /title/i.test(role)));
  const only = type('titleOnly') ?? titled.find(path => !roles(path).some(role => ['body', 'obj', 'pic', 'chart', 'tbl'].includes(role))) ?? titled[0] ?? layouts[0];
  const chosen = { only, content: type('obj') ?? type('tx') ?? titled.find(path => roles(path).some(role => ['body', 'obj'].includes(role))) ?? only, title: type('title') ?? only, section: type('secHead') ?? type('title') ?? only };
  const scale = deck.height / 540 / 12700;
  const title = [dig(pkg.tree(only), 'cSld', 'spTree'), dig(deck.frame(only).master, 'cSld', 'spTree')].flatMap(tree => all(tree, 'sp')).filter(shape => /title/i.test(attr(all(shape, 'ph')[0], 'type') ?? '')).map(shape => dig(shape, 'spPr', 'xfrm')).find(Boolean);
  const own = /^Covey /.test(attr(pkg.tree(pkg.relOf(used, 'theme')?.path) ?? { attrs: [] }, 'name') ?? '');
  let frame;
  if (title && !own) {
    const x = Number(attr(kid(title, 'off'), 'x')) / 12700 / scale;
    const y = (Number(attr(kid(title, 'off'), 'y')) + Number(attr(kid(title, 'ext'), 'cy'))) / 12700 / scale + 16;
    const w = Number(attr(kid(title, 'ext'), 'cx')) / 12700 / scale;
    const left = Math.min(80, Math.max(30, x));
    if (y < 260) frame = { x: left, y, w: Math.max(w, deck.width / 12700 / scale - left * 2), h: 492 - y };
  }
  return { width: deck.width / 12700, height: deck.height / 12700, layouts: chosen, frame, number: own || all(dig(pkg.tree(only), 'cSld', 'spTree'), 'ph').some(node => attr(node, 'type') === 'sldNum') };
}

export function editPowerPoint(pkg, edits, { resolveImage }) {
  const deck = new Deck(pkg);
  const original = [...deck.slides];
  const gone = new Set();
  const touched = new Set();
  const warnings = [];
  const done = [];
  // Page numbers always mean the deck as it was read, whatever earlier edits did.
  const slideOf = (number, what = 'slide') => {
    const slide = original[Number(number) - 1];
    if (!slide || !Number.isInteger(Number(number))) throw new Error(`${what}=${number} 不存在，共 ${original.length} 页`);
    if (gone.has(slide)) throw new Error(`第 ${number} 页已在前面的修改里被删除`);
    return slide;
  };
  const shapeOf = (slide, id) => {
    const item = deck.items(slide.part).find(shape => !shape.inherited && shape.id === Number(id));
    if (!item) throw new Error(`这一页没有 #${id}，请先 read 查看编号`);
    touched.add(slide.part);
    return item;
  };
  const language = detectLanguage(original.slice(0, 5).map(({ part }) => deck.items(part).map(item => parasText(item.paras)).join('')).join('')) || 'zh-CN';
  const position = slide => deck.list.children.indexOf(slide.node);
  const section = (after, id) => {
    const lists = all(deck.root, 'sectionLst');
    for (const list of lists) {
      const mark = all(list, 'sldId').find(node => attr(node, 'id') === attr(after?.node, 'id'));
      const holder = mark ? all(list, 'sldIdLst').find(node => node.children.includes(mark)) : all(list, 'sldIdLst')[0];
      if (holder) holder.children.splice(mark ? holder.children.indexOf(mark) + 1 : 0, 0, { name: (mark ?? holder).name.replace('sldIdLst', 'sldId'), attrs: [['id', id]], children: [] });
    }
  };
  const insert = (specs, afterNode, slide) => {
    const list = (Array.isArray(specs) ? specs : [specs]).filter(Boolean);
    if (!list.length) throw new Error('需要 slides');
    const at = afterNode ? deck.list.children.indexOf(afterNode) + 1 : 0;
    const made = addSlides(pkg, list, targetOf(deck), { resolveImage, language, warnings, first: at + 1 });
    let id = Math.max(255, ...kids(deck.list).map(node => Number(attr(node, 'id')) || 0));
    const nodes = made.map(({ part }) => { touched.add(part); return { name: 'p:sldId', attrs: [['id', String(++id)], ['r:id', pkg.addRel(deck.part, 'slide', part)]], children: [] }; });
    deck.list.children.splice(at, 0, ...nodes);
    [...nodes].reverse().forEach(node => section(slide, attr(node, 'id')));
    return nodes;
  };
  const remove = slide => {
    const linked = original.findIndex(other => other !== slide && !gone.has(other) && pkg.rels(other.part).some(rel => rel.path === slide.part));
    if (linked >= 0) throw new Error(`第 ${linked + 1} 页有链接指向要删除的这一页，请先在 PowerPoint 里去掉链接`);
    if (kids(deck.list).length < 2) throw new Error('不能删除最后一页');
    const id = attr(slide.node, 'id');
    deck.list.children.splice(position(slide), 1);
    for (const list of all(deck.root, 'sectionLst')) for (const holder of all(list, 'sldIdLst')) holder.children = holder.children.filter(node => attr(node, 'id') !== id);
    pkg.removeRel(deck.part, attr(slide.node, 'r:id'));
    gone.add(slide);
  };
  const setText = (body, lines) => {
    const old = kids(body, 'p');
    const sample = old.find(node => all(node, 't').some(item => textOf(item).trim())) ?? old[0];
    const props = kid(kids(sample).find(node => ['r', 'fld'].includes(local(node))), 'rPr') ?? kid(sample, 'endParaRPr');
    const nodes = lines.map((line, i) => {
      const model = old[i] ?? old.at(-1) ?? sample;
      const lead = kid(model, 'pPr') ?? kid(sample, 'pPr');
      const runs = parseInline(line).map(run => {
        const look = props ? clone(props) : { name: 'a:rPr', attrs: [['lang', language]], children: [] };
        look.name = 'a:rPr';
        if (run.bold) setAttr(look, 'b', 1);
        if (run.italic) setAttr(look, 'i', 1);
        return { name: 'a:r', attrs: [], children: [look, { name: 'a:t', attrs: [], children: [esc(run.text)] }] };
      });
      return { name: 'a:p', attrs: [], children: [...(lead ? [clone(lead)] : []), ...runs] };
    });
    body.children = [...body.children.filter(child => typeof child !== 'string' && local(child) !== 'p'), ...(nodes.length ? nodes : fragment('<a:p/>'))];
  };
  const tails = new Map();
  for (const edit of edits) {
    switch (edit.op) {
      case 'replace_text': {
        if (!edit.find) throw new Error('replace_text 需要 find');
        const slides = edit.slide === undefined ? original.filter(slide => !gone.has(slide)) : [slideOf(edit.slide)];
        let count = 0;
        for (const slide of slides) { const n = replaceInParagraphs(pkg.tree(slide.part), String(edit.find), String(edit.replace ?? '').replace(/\s*\n\s*/g, ' ')); if (n) touched.add(slide.part); count += n; }
        if (!count) throw new Error(`没有找到文字“${edit.find}”。请先 read 核对原文`);
        done.push(`替换“${edit.find}” ${count} 处`);
        break;
      }
      case 'set_text': {
        const item = shapeOf(slideOf(edit.slide), edit.shape);
        const body = kid(item.node, 'txBody');
        if (!body) throw new Error(`#${edit.shape} 不是文本框`);
        setText(body, Array.isArray(edit.text) ? edit.text.map(String) : String(edit.text ?? '').split('\n'));
        done.push(`第 ${edit.slide} 页 #${edit.shape} 改写文字`);
        break;
      }
      case 'set_cell': {
        const item = shapeOf(slideOf(edit.slide), edit.shape);
        const cell = kids(kids(dig(item.node, 'graphic', 'graphicData', 'tbl'), 'tr')[Number(edit.row) - 1], 'tc')[Number(edit.column) - 1];
        if (!cell) throw new Error(`#${edit.shape} 里没有第 ${edit.row} 行第 ${edit.column} 列`);
        setText(kid(cell, 'txBody'), String(edit.text ?? '').split('\n'));
        done.push(`第 ${edit.slide} 页表格第 ${edit.row} 行第 ${edit.column} 列`);
        break;
      }
      case 'set_chart': {
        const slide = slideOf(edit.slide);
        const item = shapeOf(slide, edit.shape);
        if (item.kind !== 'chart') throw new Error(`#${edit.shape} 不是图表`);
        const part = addChartPart(pkg, normalizeChart(edit.chart), { folder: 'ppt', size: Math.round(12 * deck.height / 6858000), workbook: chartWorkbook });
        setAttr(dig(item.node, 'graphic', 'graphicData', 'chart'), 'r:id', pkg.addRel(slide.part, 'chart', part));
        pkg.removeRel(slide.part, pkg.rels(slide.part).find(rel => rel.path === item.chartPart)?.id);
        done.push(`第 ${edit.slide} 页更新图表`);
        break;
      }
      case 'set_notes': setNotes(pkg, slideOf(edit.slide).part, String(edit.text ?? ''), language); done.push(`第 ${edit.slide} 页备注`); break;
      case 'insert_slides': {
        const after = Number(edit.after ?? original.length);
        const slide = after ? slideOf(after, 'after') : null;
        const nodes = insert(edit.slides, tails.get(after) ?? slide?.node, slide);
        tails.set(after, nodes.at(-1));
        done.push(`${after ? `第 ${after} 页后` : '开头'}插入 ${nodes.length} 页`);
        break;
      }
      case 'replace_slide': {
        const slide = slideOf(edit.slide);
        const notes = deck.notes(slide.part);
        const specs = Array.isArray(edit.slides) ? edit.slides : [edit.slides];
        if (notes && specs[0] && specs[0].notes === undefined) specs[0] = { ...specs[0], notes };
        const nodes = insert(specs, slide.node, slide);
        remove(slide);
        done.push(`重做第 ${edit.slide} 页${nodes.length > 1 ? `（变为 ${nodes.length} 页）` : ''}`);
        break;
      }
      case 'delete_slide': remove(slideOf(edit.slide)); done.push(`删除第 ${edit.slide} 页`); break;
      case 'move_slide': {
        const slide = slideOf(edit.slide);
        const to = Number(edit.to);
        if (!Number.isInteger(to) || to < 1 || to > kids(deck.list).length) throw new Error(`to 要在 1–${kids(deck.list).length} 之间`);
        deck.list.children = kids(deck.list).filter(node => node !== slide.node);
        deck.list.children.splice(to - 1, 0, slide.node);
        for (const list of all(deck.root, 'sectionLst')) for (const holder of all(list, 'sldIdLst')) holder.children = holder.children.filter(node => attr(node, 'id') !== attr(slide.node, 'id'));
        section({ node: deck.list.children[to - 2] ?? { attrs: [] } }, attr(slide.node, 'id'));
        done.push(`第 ${edit.slide} 页移到第 ${to} 页`);
        break;
      }
      default: throw new Error(`PPT 修改操作“${edit.op}”不支持，可用：replace_text、set_text、set_cell、set_chart、set_notes、insert_slides、replace_slide、delete_slide、move_slide`);
    }
  }
  pkg.prune();
  deck.refresh();
  const numbers = deck.slides.map((slide, i) => (touched.has(slide.part) ? i + 1 : 0)).filter(Boolean);
  for (const problem of slideProblems(deck, numbers)) if (!warnings.some(known => known.slice(0, 6) === problem.slice(0, 6))) warnings.push(problem);
  return { done, warnings };
}
