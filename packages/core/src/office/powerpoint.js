// Creates .pptx decks: theme, master and layouts, then one slide after another.
import { CONTENT_TYPES, documentProperties, OfficePackage } from './package.js';
import { LAYOUTS, SLIDE_NS, SlideWriter } from './slides.js';
import { languageOf, themeXml, THEME_TYPE } from './theme.js';
import { esc, XML_HEAD } from './xml.js';

const TYPE = name => `application/vnd.openxmlformats-officedocument.presentationml.${name}+xml`;
const W = 12192000;
const H = 6858000;
const MAX_SLIDES = 80;
const pt = value => Math.round(value * 12700);
const EMPTY_GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const PROMPT = { title: '单击此处编辑标题', body: '单击此处编辑文本' };

const placeholder = (id, name, ph, box, { anchor = '', style = '', text = '', field = false } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${box ? `<a:xfrm><a:off x="${pt(box[0])}" y="${pt(box[1])}"/><a:ext cx="${pt(box[2])}" cy="${pt(box[3])}"/></a:xfrm>` : ''}</p:spPr><p:txBody><a:bodyPr${anchor ? ` anchor="${anchor}"` : ''}>${anchor || !box ? '<a:normAutofit/>' : ''}</a:bodyPr><a:lstStyle>${style}</a:lstStyle><a:p>${field ? '<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld>' : text ? `<a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r>` : '<a:endParaRPr lang="zh-CN"/>'}</a:p></p:txBody></p:sp>`;
const level = (n, { size, bold = false, tone = 'tx1', left = 0, hang = 0, bullet = '', before = 0, align = 'l', spacing = 110 }) => `<a:lvl${n}pPr marL="${pt(left)}" indent="${-pt(hang)}" algn="${align}" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="${spacing * 1000}"/></a:lnSpc><a:spcBef><a:spcPts val="${before * 100}"/></a:spcBef>${bullet ? `<a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${bullet}"/>` : '<a:buNone/>'}<a:defRPr sz="${size * 100}" b="${bold ? 1 : 0}" kern="1200"><a:solidFill><a:schemeClr val="${tone}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
const background = tone => `<p:bg><p:bgPr><a:solidFill><a:schemeClr val="${tone}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
const number = (tone = '') => placeholder(9, 'Slide Number', 'type="sldNum" sz="quarter" idx="12"', null, { field: true, style: tone ? `<a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="${tone}"/></a:solidFill></a:defRPr></a:lvl1pPr>` : '' });

const PLAIN_TEXT = [1, 2, 3, 4, 5].map(n => level(n, { size: 18, left: (n - 1) * 36, spacing: 100 })).join('');

const LAYOUT_PARTS = [
  ['title', 'title', '标题页', background('tx2') + `<p:spTree>${EMPTY_GROUP}${placeholder(2, 'Title', 'type="ctrTitle"', [72, 150, 760, 150], { anchor: 'b', text: PROMPT.title, style: '<a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="110000"/></a:lnSpc><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:defRPr></a:lvl1pPr>' })}${placeholder(3, 'Subtitle', 'type="subTitle" idx="1"', [72, 318, 760, 90], { anchor: 't', text: PROMPT.body, style: '<a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="bg1"><a:lumMod val="85000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>' })}</p:spTree>`],
  ['section', 'secHead', '章节页', background('bg2') + `<p:spTree>${EMPTY_GROUP}${placeholder(2, 'Title', 'type="title"', [72, 170, 760, 120], { anchor: 'b', text: PROMPT.title, style: '<a:lvl1pPr algn="l"><a:defRPr sz="3400" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr>' })}${placeholder(3, 'Text', 'type="body" idx="1"', [72, 304, 760, 90], { anchor: 't', text: PROMPT.body, style: '<a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="1800"/></a:lvl1pPr>' })}${number()}</p:spTree>`],
  ['content', 'obj', '标题和内容', `<p:spTree>${EMPTY_GROUP}${placeholder(2, 'Title', 'type="title"', null, { text: PROMPT.title })}${placeholder(3, 'Content', 'idx="1"', null, { text: PROMPT.body })}${number()}</p:spTree>`],
  ['only', 'titleOnly', '仅标题', `<p:spTree>${EMPTY_GROUP}${placeholder(2, 'Title', 'type="title"', null, { text: PROMPT.title })}${number()}</p:spTree>`],
];

function writeFrame(pkg, spec, language) {
  const main = 'ppt/presentation.xml';
  pkg.addRel('', 'officeDocument', main);
  documentProperties(pkg, spec);
  const master = 'ppt/slideMasters/slideMaster1.xml';
  const masterId = pkg.addRel(main, 'slideMaster', master);
  const ids = LAYOUT_PARTS.map(([, type, name, body], i) => {
    const part = `ppt/slideLayouts/slideLayout${i + 1}.xml`;
    pkg.set(part, `${XML_HEAD}<p:sldLayout ${SLIDE_NS} type="${type}" preserve="1"><p:cSld name="${name}">${body}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`, TYPE('slideLayout'));
    pkg.addRel(part, 'slideMaster', master);
    return pkg.addRel(master, 'slideLayout', part);
  });
  pkg.addRel(master, 'theme', 'ppt/theme/theme1.xml');
  pkg.set('ppt/theme/theme1.xml', themeXml(spec.theme ?? 'ink'), THEME_TYPE);
  const small = '<a:lvl1pPr algn="r"><a:defRPr sz="1100"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>';
  const bodies = [[1, 20, 18, 18, '•', 11], [2, 17, 36, 16, '•', 5], [3, 15, 52, 14, '•', 4], [4, 14, 68, 14, '•', 4], [5, 14, 84, 14, '•', 4]].map(([n, size, left, hang, bullet, before]) => level(n, { size, left, hang, bullet, before })).join('');
  pkg.set(master, `${XML_HEAD}<p:sldMaster ${SLIDE_NS}><p:cSld>${background('bg1')}<p:spTree>${EMPTY_GROUP}${placeholder(2, 'Title', 'type="title"', [48, 34, 864, 60], { anchor: 'ctr', text: PROMPT.title })}${placeholder(3, 'Text', 'type="body" idx="1"', [48, 112, 864, 376], { anchor: 't', text: PROMPT.body })}${placeholder(4, 'Slide Number', 'type="sldNum" sz="quarter" idx="4"', [812, 502, 100, 22], { anchor: 'ctr', field: true, style: small })}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${ids.map((id, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="${id}"/>`).join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(1, { size: 28, bold: true, spacing: 100 }).replaceAll('+mn-', '+mj-')}</p:titleStyle><p:bodyStyle>${bodies}</p:bodyStyle><p:otherStyle>${PLAIN_TEXT}</p:otherStyle></p:txStyles></p:sldMaster>`.replace(/<a:bodyPr anchor/g, '<a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor'), TYPE('slideMaster'));
  return { main, masterId };
}

/** Speaker notes; creates the notes master the first time a deck needs one. */
export function setNotes(pkg, slide, text, language = 'zh-CN') {
  const main = pkg.main();
  let master = pkg.relOf(main, 'notesMaster')?.path;
  if (!master) {
    master = 'ppt/notesMasters/notesMaster1.xml';
    const theme = pkg.freeName('ppt/theme/theme#.xml');
    pkg.set(theme, themeXml('ink'), THEME_TYPE);
    pkg.addRel(master, 'theme', theme);
    pkg.set(master, `${XML_HEAD}<p:notesMaster ${SLIDE_NS}><p:cSld>${background('bg1')}<p:spTree>${EMPTY_GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>${placeholder(3, 'Notes', 'type="body" sz="quarter" idx="3"', [54, 346, 432, 284])}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle>${level(1, { size: 12, spacing: 100 })}</p:notesStyle></p:notesMaster>`, TYPE('notesMaster'));
    const id = pkg.addRel(main, 'notesMaster', master);
    const root = pkg.tree(main);
    const after = root.children.findIndex(child => typeof child !== 'string' && child.name === 'p:sldMasterIdLst');
    root.children.splice(after + 1, 0, { name: 'p:notesMasterIdLst', attrs: [], children: [{ name: 'p:notesMasterId', attrs: [['r:id', id]], children: [] }] });
  }
  const part = pkg.relOf(slide, 'notesSlide')?.path ?? pkg.freeName('ppt/notesSlides/notesSlide#.xml');
  const paragraphs = String(text).split('\n').map(line => (line ? `<a:p><a:r><a:rPr lang="${language}"/><a:t>${esc(line)}</a:t></a:r></a:p>` : '<a:p/>')).join('');
  const fresh = !pkg.has(part);
  pkg.set(part, `${XML_HEAD}<p:notes ${SLIDE_NS}><p:cSld><p:spTree>${EMPTY_GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`, TYPE('notesSlide'));
  if (fresh) { pkg.addRel(part, 'notesMaster', master); pkg.addRel(part, 'slide', slide); pkg.addRel(slide, 'notesSlide', part); }
}

/**
 * Adds the slides described by `specs`; a long table continues on further slides.
 * target: { width, height, layouts: { title, section, content, only }, frameOf(layout) }. Returns [{ part, spec }].
 */
export function addSlides(pkg, specs, target, { resolveImage, language, first = 1, warnings }) {
  const made = [];
  const queue = specs.map(spec => ({ ...spec }));
  while (queue.length) {
    const spec = queue.shift();
    if (made.length >= MAX_SLIDES) throw new Error(`一次最多生成 ${MAX_SLIDES} 页`);
    spec.layout ??= spec.bullets ? (spec.chart ? 'chart' : 'bullets') : spec.table ? 'table' : spec.chart ? 'chart' : spec.items ? 'cards' : 'title';
    const part = pkg.freeName('ppt/slides/slide#.xml');
    pkg.set(part, '', TYPE('slide'));
    const writer = new SlideWriter(pkg, part, { ...target, frame: target.frame, resolveImage, language, where: `第 ${first + made.length} 页：` });
    const { layout, rest } = writer.draw(spec);
    pkg.addRel(part, 'slideLayout', target.layouts[layout] ?? target.layouts.only);
    pkg.set(part, XML_HEAD + writer.xml(target.number !== false && layout !== 'title' ? first + made.length : 0), TYPE('slide'));
    warnings.push(...writer.warnings);
    if (spec.notes) setNotes(pkg, part, spec.notes, language);
    made.push({ part, title: String(spec.title ?? spec.text ?? '') });
    if (rest) queue.unshift(rest);
  }
  return made;
}

/** { slides, title, theme, language, author } → { buffer, warnings, slides }. */
export function createDeck(spec, { resolveImage }) {
  const slides = Array.isArray(spec.slides) ? spec.slides : [];
  if (!slides.length) throw new Error('PPT 至少需要一页（slides）');
  const language = languageOf(spec.language, JSON.stringify(slides).slice(0, 20_000));
  const pkg = new OfficePackage();
  const { main, masterId } = writeFrame(pkg, { ...spec, title: spec.title ?? slides[0].title ?? '' }, language);
  pkg.set(main, `${XML_HEAD}<p:presentation ${SLIDE_NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterId}"/></p:sldMasterIdLst><p:sldIdLst/><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${PLAIN_TEXT}</p:defaultTextStyle></p:presentation>`, CONTENT_TYPES.pptx);
  const warnings = [];
  const layouts = Object.fromEntries(LAYOUT_PARTS.map(([key], i) => [key, `ppt/slideLayouts/slideLayout${i + 1}.xml`]));
  const made = addSlides(pkg, slides, { width: W / 12700, height: H / 12700, layouts }, { resolveImage, language, warnings });
  const list = pkg.tree(main).children.find(child => child.name === 'p:sldIdLst');
  list.children = made.map(({ part }, i) => ({ name: 'p:sldId', attrs: [['id', String(256 + i)], ['r:id', pkg.addRel(main, 'slide', part)]], children: [] }));
  return { buffer: pkg.toBuffer(), warnings, slides: made.map(({ title }) => title) };
}
export { LAYOUTS };
