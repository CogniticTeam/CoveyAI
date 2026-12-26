// Opens a finished file again and looks for what makes Office offer to repair it.
import { CONTENT_TYPES, OfficePackage } from './package.js';
import { parseXml } from './xml.js';

const REFERENCE = /\sr:(?:id|embed|link|pict)="([^"]*)"/g;

/** Problems found in the bytes about to be saved; empty when the file is sound. */
export function checkPackage(buffer, kind) {
  let pkg;
  try { pkg = new OfficePackage(buffer); } catch (error) { return [`文件无法打开：${error.message}`]; }
  const problems = [];
  const main = pkg.main();
  if (!main || !pkg.has(main)) return ['文件缺少主文档'];
  // Macro and template variants of a person's own file keep their type; the file must be the same kind.
  const family = { docx: 'wordprocessingml', xlsx: 'spreadsheetml', pptx: 'presentationml' }[kind];
  if (!pkg.typeOf(main)?.includes(family) && pkg.typeOf(main) !== CONTENT_TYPES[kind]) problems.push('主文档类型不正确');
  for (const name of pkg.names()) {
    if (name === '[Content_Types].xml') continue;
    let text;
    try { text = /\.(?:xml|rels|vml)$/i.test(name) ? pkg.text(name) : (pkg.bytes(name), null); } catch (error) { problems.push(`${name} 无法读取：${error.message}`); continue; }
    if (!name.endsWith('.rels') && !pkg.typeOf(name)) problems.push(`${name} 没有登记类型`);
    if (text === null || name.endsWith('.vml')) continue;
    try { parseXml(text); } catch (error) { problems.push(`${name}：${error.message}`); continue; }
    if (name.endsWith('.rels')) continue;
    const ids = new Set(pkg.rels(name).map(rel => rel.id));
    for (const [, id] of text.matchAll(REFERENCE)) if (id && !ids.has(id)) problems.push(`${name} 引用了不存在的内容 ${id}`);
    for (const rel of pkg.rels(name)) if (rel.path && !rel.path.startsWith('#') && rel.target !== 'NULL' && !rel.target.startsWith('#') && !pkg.has(rel.path)) problems.push(`${name} 缺少 ${rel.path}`);
  }
  return problems;
}
