// Reads .pptx slides with everything a shape inherits from its layout, master and theme: position, text size, color.
// Shared by the outline for the model, the overflow check and the preview.
import { readChart } from './chart.js';
import { textHeight } from './metrics.js';
import { all, attr, dig, kid, kids, local, textOf } from './xml.js';

const EMU = 12700;

/** Theme colors of a part, with the changes (lumMod, tint…) Office applies to them. */
export class Colors {
  constructor(theme, map) {
    this.scheme = new Map(kids(dig(theme, 'themeElements', 'clrScheme')).map(node => { const value = kids(node)[0]; return [local(node), attr(value, 'val') === 'windowText' || attr(value, 'val') === 'window' ? attr(value, 'lastClr') : attr(value, 'val')]; }));
    this.map = new Map((map?.attrs ?? []).map(([name, value]) => [name, value]));
  }
  /** The first color inside a fill or run property, as #RRGGBB, or null. */
  of(node) {
    const color = kids(node).find(child => /Clr$/.test(local(child)));
    if (!color) return null;
    const value = attr(color, 'val');
    let hex = local(color) === 'schemeClr' ? this.scheme.get(this.map.get(value) ?? value) : local(color) === 'srgbClr' ? value : local(color) === 'sysClr' ? attr(color, 'lastClr') : null;
    if (!/^[0-9a-f]{6}$/i.test(hex ?? '')) return null;
    let [r, g, b] = [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
    let alpha = 1;
    for (const change of kids(color)) {
      const amount = Number(attr(change, 'val')) / 100000;
      const name = local(change);
      if (name === 'alpha') alpha = amount;
      else if (name === 'tint') [r, g, b] = [r, g, b].map(c => c * amount + 1 - amount);
      else if (name === 'shade') [r, g, b] = [r, g, b].map(c => c * amount);
      else if (name === 'lumMod' || name === 'lumOff') {
        const max = Math.max(r, g, b); const min = Math.min(r, g, b);
        let l = (max + min) / 2; const d = max - min;
        const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
        const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        l = Math.min(1, Math.max(0, name === 'lumMod' ? l * amount : l + amount));
        const c = (1 - Math.abs(2 * l - 1)) * s; const x = c * (1 - Math.abs(h % 2 - 1)); const m = l - c / 2;
        [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h) % 6].map(v => v + m);
      }
    }
    hex = [r, g, b].map(c => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');
    return `#${hex}${alpha < 1 ? Math.round(alpha * 255).toString(16).padStart(2, '0') : ''}`;
  }
  fill(node) {
    if (kid(node, 'noFill')) return 'none';
    const solid = kid(node, 'solidFill');
    if (solid) return this.of(solid);
    const stop = dig(node, 'gradFill', 'gsLst', 'gs');
    return stop ? this.of(stop) : null;
  }
  accents() { return [1, 2, 3, 4, 5, 6].map(i => `#${this.scheme.get(`accent${i}`) ?? '888888'}`); }
}

const placeholderOf = shape => dig(kids(shape).find(node => /^nv/.test(local(node))), 'nvPr', 'ph');
const typeOf = ph => (ph ? attr(ph, 'type') ?? 'obj' : null);
const same = (a, b) => a === b || (/^(?:title|ctrTitle)$/.test(a) && /^(?:title|ctrTitle)$/.test(b)) || (/^(?:body|obj|subTitle)$/.test(a) && /^(?:body|obj)$/.test(b));

export class Deck {
  constructor(pkg) {
    this.pkg = pkg;
    this.part = pkg.main();
    this.root = this.part && pkg.tree(this.part);
    if (!this.root || local(this.root) !== 'presentation') throw new Error('不是有效的 PPT（pptx）文件');
    const size = kid(this.root, 'sldSz');
    this.width = Number(attr(size, 'cx')) || 9144000;
    this.height = Number(attr(size, 'cy')) || 6858000;
    this.list = kid(this.root, 'sldIdLst');
    this.frames = new Map();
    this.refresh();
  }
  refresh() { this.slides = kids(this.list, 'sldId').map(node => ({ node, part: this.pkg.rel(this.part, attr(node, 'r:id'))?.path })).filter(slide => slide.part && this.pkg.has(slide.part)); }
  slide(number) {
    const slide = this.slides[Number(number) - 1];
    if (!slide || !Number.isInteger(Number(number))) throw new Error(`没有第 ${number} 页，共 ${this.slides.length} 页`);
    return slide;
  }
  /** Layout, master and colors behind a slide (or behind a layout itself). */
  frame(part) {
    const layout = this.pkg.relOf(part, 'slideLayout')?.path ?? (part.includes('/slideLayouts/') ? part : null);
    if (!this.frames.has(layout)) {
      const master = layout && this.pkg.relOf(layout, 'slideMaster')?.path;
      const theme = master && this.pkg.relOf(master, 'theme')?.path;
      const masterTree = master && this.pkg.tree(master);
      this.frames.set(layout, { layout: layout && this.pkg.tree(layout), layoutPart: layout, master: masterTree, masterPart: master, colors: new Colors(theme && this.pkg.tree(theme), kid(masterTree, 'clrMap')) });
    }
    return this.frames.get(layout);
  }
  layoutName(part) { return attr(kid(this.frame(part).layout, 'cSld'), 'name') ?? ''; }

  /** The shapes a placeholder inherits from, nearest first. */
  parents(frame, ph) {
    if (!ph) return [];
    const type = typeOf(ph);
    const index = attr(ph, 'idx');
    const find = tree => {
      const shapes = all(dig(tree, 'cSld', 'spTree'), 'sp').map(shape => [shape, placeholderOf(shape)]).filter(([, other]) => other);
      return (index !== undefined && shapes.find(([, other]) => attr(other, 'idx') === index && (attr(ph, 'type') === undefined || same(type, typeOf(other))))) || shapes.find(([, other]) => typeOf(other) === type) || shapes.find(([, other]) => same(type, typeOf(other)));
    };
    const layout = find(frame.layout);
    const masterType = layout ? typeOf(layout[1]) : type;
    const masters = all(dig(frame.master, 'cSld', 'spTree'), 'sp').map(shape => [shape, placeholderOf(shape)]).filter(([, other]) => other);
    const master = masters.find(([, other]) => typeOf(other) === masterType) ?? masters.find(([, other]) => same(masterType, typeOf(other)));
    return [layout?.[0], master?.[0]].filter(Boolean);
  }

  /** Every visible item of a slide in points, in drawing order. */
  items(part, { media = false } = {}) {
    const frame = this.frame(part);
    const out = [];
    const walk = (tree, source, inherited, move, skipPlaceholders) => {
      for (const node of kids(tree)) {
        const kind = local(node);
        if (kind === 'AlternateContent') { walk(kid(node, 'Fallback') ?? kid(node, 'Choice'), source, inherited, move, skipPlaceholders); continue; }
        if (!['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'].includes(kind)) continue;
        const meta = kids(node).find(child => /^nv/.test(local(child)));
        const props = kid(meta, 'cNvPr');
        if (attr(props, 'hidden') === '1') continue;
        const ph = placeholderOf(node);
        if (ph && skipPlaceholders) continue;
        const chain = [node, ...(source === part ? this.parents(frame, ph) : [])];
        const xfrm = chain.map(shape => kid(shape, 'xfrm') ?? dig(shape, 'spPr', 'xfrm') ?? dig(shape, 'grpSpPr', 'xfrm')).find(found => found && kid(found, 'off'));
        const number = (item, key) => Number(attr(item, key)) || 0;
        const raw = { x: number(kid(xfrm, 'off'), 'x'), y: number(kid(xfrm, 'off'), 'y'), w: number(kid(xfrm, 'ext'), 'cx'), h: number(kid(xfrm, 'ext'), 'cy') };
        const box = { x: move.x + raw.x * move.sx, y: move.y + raw.y * move.sy, w: raw.w * move.sx, h: raw.h * move.sy };
        if (kind === 'grpSp') {
          const child = { x: number(kid(xfrm, 'chOff'), 'x'), y: number(kid(xfrm, 'chOff'), 'y'), w: number(kid(xfrm, 'chExt'), 'cx') || raw.w, h: number(kid(xfrm, 'chExt'), 'cy') || raw.h };
          const sx = move.sx * (raw.w / child.w || 1); const sy = move.sy * (raw.h / child.h || 1);
          walk(node, source, inherited, { x: box.x - child.x * sx, y: box.y - child.y * sy, sx, sy }, skipPlaceholders);
          continue;
        }
        const item = { id: number(props, 'id'), name: attr(props, 'name') ?? '', x: box.x / EMU, y: box.y / EMU, w: box.w / EMU, h: box.h / EMU, node, ...(ph ? { ph: typeOf(ph) } : {}), ...(attr(xfrm, 'rot') ? { rotate: Number(attr(xfrm, 'rot')) / 60000 } : {}), ...(inherited ? { inherited } : {}) };
        const looks = chain.map(shape => kid(shape, 'spPr')).filter(Boolean);
        if (kind === 'graphicFrame') {
          const data = dig(node, 'graphic', 'graphicData');
          const chart = kid(data, 'chart');
          const table = kid(data, 'tbl');
          if (chart) { const path = this.pkg.rel(source, attr(chart, 'r:id'))?.path; item.chartPart = path; item.chart = path && this.pkg.has(path) ? readChart(this.pkg.tree(path)) : null; item.kind = 'chart'; }
          else if (table) { item.kind = 'table'; item.table = this.table(table, frame); } else { item.kind = 'other'; item.text = '智能图形或嵌入对象'; }
        } else if (kind === 'pic') {
          item.kind = 'image';
          item.alt = attr(props, 'descr') ?? '';
          const path = this.pkg.rel(source, attr(dig(node, 'blipFill', 'blip'), 'r:embed'))?.path;
          if (media && path && this.pkg.has(path)) item.image = path;
          const crop = dig(node, 'blipFill', 'srcRect');
          if (crop) item.crop = ['l', 't', 'r', 'b'].map(side => (Number(attr(crop, side)) || 0) / 100000);
        } else {
          item.kind = kind === 'cxnSp' ? 'line' : 'shape';
          item.shape = attr(dig(node, 'spPr', 'prstGeom'), 'prst') ?? 'rect';
          item.fill = looks.map(look => frame.colors.fill(look)).find(Boolean) ?? (kid(node, 'style') ? frame.colors.of(dig(node, 'style', 'fillRef')) : null);
          const line = looks.map(look => kid(look, 'ln')).find(Boolean);
          item.line = line ? frame.colors.fill(line) : kid(node, 'style') ? frame.colors.of(dig(node, 'style', 'lnRef')) : null;
          item.lineWidth = (Number(attr(line, 'w')) || 9525) / EMU;
          const body = kid(node, 'txBody');
          if (body) this.text(item, body, chain, frame, ph);
        }
        out.push(item);
      }
    };
    const root = { x: 0, y: 0, sx: 1, sy: 1 };
    const tree = this.pkg.tree(part);
    if (attr(tree, 'showMasterSp') !== '0' && frame.layout) {
      if (attr(frame.layout, 'showMasterSp') !== '0' && frame.master) walk(dig(frame.master, 'cSld', 'spTree'), frame.masterPart, 'master', root, true);
      walk(dig(frame.layout, 'cSld', 'spTree'), frame.layoutPart, 'layout', root, true);
    }
    walk(dig(tree, 'cSld', 'spTree'), part, null, root, false);
    return out;
  }
  text(item, body, chain, frame, ph) {
    const bodies = chain.map(shape => dig(shape, 'txBody', 'bodyPr')).filter(Boolean);
    const setting = name => bodies.map(node => attr(node, name)).find(value => value !== undefined);
    const inset = (name, fallback) => (setting(name) === undefined ? fallback : Number(setting(name)) / EMU);
    item.inset = [inset('tIns', 3.6), inset('rIns', 7.2), inset('bIns', 3.6), inset('lIns', 7.2)];
    item.anchor = setting('anchor') ?? 't';
    item.vertical = !['horz', undefined].includes(setting('vert'));
    item.wrap = setting('wrap') !== 'none';
    const auto = bodies.find(node => ['normAutofit', 'spAutoFit', 'noAutofit'].some(name => kid(node, name)));
    const shrink = kid(auto, 'normAutofit');
    item.grows = Boolean(kid(auto, 'spAutoFit'));
    item.shrinks = Boolean(shrink);
    const scale = (Number(attr(shrink, 'fontScale')) || 100000) / 100000;
    const type = typeOf(ph);
    const styles = kid(frame.master, 'txStyles');
    const base = /^(?:title|ctrTitle)$/.test(type) ? kid(styles, 'titleStyle') : /^(?:body|obj|subTitle)$/.test(type) ? kid(styles, 'bodyStyle') : null;
    const lists = [...chain.map(shape => dig(shape, 'txBody', 'lstStyle')), base, kid(this.root, 'defaultTextStyle')].filter(Boolean);
    const styleColor = kid(chain[0], 'style') ? frame.colors.of(dig(chain[0], 'style', 'fontRef')) : null;
    item.paras = kids(body, 'p').map(paragraph => {
      const own = kid(paragraph, 'pPr');
      const level = Number(attr(own, 'lvl')) || 0;
      const levels = [own, ...lists.map(list => kid(list, `lvl${level + 1}pPr`))].filter(Boolean);
      const defaults = levels.map(node => kid(node, 'defRPr')).filter(Boolean);
      const pick = key => levels.map(node => attr(node, key)).find(value => value !== undefined);
      const bullet = levels.map(node => kids(node).find(child => /^bu(?:None|Char|AutoNum|Blip)$/.test(local(child)))).find(Boolean);
      const spacing = levels.map(node => dig(node, 'lnSpc', 'spcPct')).find(Boolean);
      const before = levels.map(node => dig(node, 'spcBef', 'spcPts')).find(Boolean);
      const look = run => {
        const props = [kid(run, 'rPr'), ...defaults].filter(Boolean);
        const value = key => props.map(node => attr(node, key)).find(found => found !== undefined);
        return {
          size: (Number(value('sz')) || 1800) / 100 * scale, ...(value('b') === '1' ? { bold: true } : {}), ...(value('i') === '1' ? { italic: true } : {}),
          color: props.map(node => frame.colors.fill(node)).find(found => found && found !== 'none') ?? styleColor ?? `#${frame.colors.scheme.get('dk1') ?? '000000'}`,
        };
      };
      const runs = [];
      for (const run of kids(paragraph)) {
        if (local(run) === 'r' || local(run) === 'fld') runs.push({ text: textOf(kid(run, 't')), ...look(run) });
        else if (local(run) === 'br') runs.push({ text: '\n', ...look(run) });
      }
      const hasText = runs.some(run => run.text);
      return {
        level, align: pick('algn') ?? 'l', runs, spacing: spacing ? Number(attr(spacing, 'val')) / 100000 : 1, before: before ? Number(attr(before, 'val')) / 100 : 0,
        indent: (Number(pick('marL')) || 0) / EMU, hang: -(Number(pick('indent')) || 0) / EMU, size: runs[0]?.size ?? look(null).size,
        ...(hasText && bullet && local(bullet) !== 'buNone' ? { bullet: local(bullet) === 'buChar' ? attr(bullet, 'char') : '1.' } : {}),
      };
    });
  }
  table(table, frame) {
    return {
      widths: kids(kid(table, 'tblGrid'), 'gridCol').map(col => Number(attr(col, 'w')) / EMU),
      rows: kids(table, 'tr').map(row => ({
        height: Number(attr(row, 'h')) / EMU,
        cells: kids(row, 'tc').map(cell => {
          const holder = {};
          this.text(holder, kid(cell, 'txBody') ?? { children: [], attrs: [] }, [{ name: 'tc', attrs: [], children: cell.children }], frame, null);
          const props = kid(cell, 'tcPr');
          return { paras: holder.paras, fill: props ? frame.colors.fill(props) : null, ...(attr(cell, 'gridSpan') ? { span: Number(attr(cell, 'gridSpan')) } : {}), ...(attr(cell, 'rowSpan') ? { rowSpan: Number(attr(cell, 'rowSpan')) } : {}), ...(attr(cell, 'hMerge') === '1' || attr(cell, 'vMerge') === '1' ? { merged: true } : {}) };
        }),
      })),
    };
  }
  background(part) {
    const frame = this.frame(part);
    for (const tree of [this.pkg.tree(part), frame.layout, frame.master]) {
      const bg = dig(tree, 'cSld', 'bg');
      if (!bg) continue;
      const fill = kid(bg, 'bgPr') ? frame.colors.fill(kid(bg, 'bgPr')) : frame.colors.of(kid(bg, 'bgRef'));
      return fill && fill !== 'none' ? fill : '#ffffff';
    }
    return '#ffffff';
  }
  notes(part) {
    const notes = this.pkg.relOf(part, 'notesSlide')?.path;
    if (!notes || !this.pkg.has(notes)) return '';
    const body = all(this.pkg.tree(notes), 'sp').find(shape => typeOf(placeholderOf(shape)) === 'body');
    return body ? kids(kid(body, 'txBody'), 'p').map(node => all(node, 't').map(textOf).join('')).join('\n').trim() : '';
  }
}

export const parasText = paras => (paras ?? []).map(para => para.runs.map(run => run.text).join('')).join('\n');

/** How far text runs past its box, as a share of the box height; 0 when it fits. */
export function overflow(item) {
  if (!item.paras || item.vertical || item.grows || !item.wrap || item.h < 1 || !parasText(item.paras).trim()) return 0;
  const [top, right, bottom, left] = item.inset;
  const room = item.w - left - right;
  const need = item.paras.reduce((sum, para, i) => sum + textHeight(para.runs.map(run => run.text).join('') || ' ', para.size, room - para.indent, { spacing: para.spacing, bold: para.runs[0]?.bold }) + (i ? para.before : 0), 0);
  const have = item.h - top - bottom;
  return need > have * 1.08 + 2 ? need / have - 1 : 0;
}
/** Text that does not fit and shapes outside the slide, in words. */
export function slideProblems(deck, numbers) {
  const problems = [];
  for (const number of numbers) {
    const { part } = deck.slide(number);
    for (const item of deck.items(part)) {
      if (item.inherited) continue;
      const over = overflow(item);
      const what = `第 ${number} 页 #${item.id}“${parasText(item.paras).replace(/\s+/g, ' ').slice(0, 16)}”`;
      if (over) problems.push(`${what}文字约超出文本框 ${Math.ceil(over * 100)}%，请精简、缩短或拆页`);
      if (item.x < -2 || item.y < -2 || item.x + item.w > deck.width / EMU + 2 || item.y + item.h > deck.height / EMU + 2) if (item.kind !== 'line') problems.push(`第 ${number} 页 #${item.id}（${item.name}）超出页面边缘`);
    }
  }
  return problems;
}
