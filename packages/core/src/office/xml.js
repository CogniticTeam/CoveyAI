// A small XML reader and writer for the parts of an Office file.
//
// Edits to somebody's document must leave everything they did not ask for alone, so the tree keeps attribute
// order, prefixes and raw text exactly as they were; only the nodes an edit touches change.

/** Escapes text for element content and attribute values, dropping characters XML 1.0 cannot carry. */
export function esc(value) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unesc(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return ENTITIES[entity] ?? match;
    const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

const MAX_DEPTH = 400;

/** Parses one part. Nodes are { name, attrs: [[name, rawValue]], children: [node | rawText] }. */
export function parseXml(source) {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const document = { name: '#document', attrs: [], children: [] };
  const stack = [document];
  const tag = /<(?:!--[\s\S]*?-->|!\[CDATA\[([\s\S]*?)\]\]>|\?[\s\S]*?\?>|(!DOCTYPE)|\/([^\s>]+)\s*>|([^\s/>!?]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>)/g;
  let last = 0;
  for (let match = tag.exec(text); match; match = tag.exec(text)) {
    const parent = stack[stack.length - 1];
    if (match.index > last) {
      const between = text.slice(last, match.index);
      if (between.includes('<')) throw new Error('XML 结构错误');
      if (parent !== document) parent.children.push(between);
    }
    last = tag.lastIndex;
    if (match[2]) throw new Error('XML 含有不允许的 DOCTYPE');
    if (match[1] !== undefined) parent.children.push(esc(match[1]));
    else if (match[3]) {
      if (stack.length < 2 || parent.name !== match[3]) throw new Error(`XML 标签没有正确闭合：${match[3]}`);
      stack.pop();
    } else if (match[4]) {
      const node = { name: match[4], attrs: [], children: [] };
      for (const [, name, double, single] of match[5].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        node.attrs.push([name, double ?? single.replace(/"/g, '&quot;')]);
      }
      parent.children.push(node);
      if (!match[6]) {
        if (stack.length > MAX_DEPTH) throw new Error('XML 嵌套过深');
        stack.push(node);
      }
    }
  }
  if (stack.length !== 1 || text.slice(last).trim()) throw new Error('XML 结构不完整');
  const root = document.children.find(child => typeof child !== 'string');
  if (!root) throw new Error('XML 没有内容');
  return root;
}

export function serialize(node) {
  if (typeof node === 'string') return node;
  const attrs = node.attrs.map(([name, value]) => ` ${name}="${value}"`).join('');
  return node.children.length ? `<${node.name}${attrs}>${node.children.map(serialize).join('')}</${node.name}>` : `<${node.name}${attrs}/>`;
}
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const toPart = root => XML_HEAD + serialize(root);

/** Parses a fragment that uses prefixes declared elsewhere in the part. */
export const fragment = xml => parseXml(`<x>${xml}</x>`).children;

export const local = node => (typeof node === 'string' ? '' : node.name.slice(node.name.indexOf(':') + 1));
export function attr(node, name) {
  const found = node?.attrs.find(([key]) => key === name);
  return found ? unesc(found[1]) : undefined;
}
export function setAttr(node, name, value) {
  const index = node.attrs.findIndex(([key]) => key === name);
  if (value === null || value === undefined) { if (index >= 0) node.attrs.splice(index, 1); return node; }
  if (index >= 0) node.attrs[index][1] = esc(value); else node.attrs.push([name, esc(value)]);
  return node;
}
/** Direct children by local name. */
export const kids = (node, name) => (node ? node.children.filter(child => typeof child !== 'string' && (!name || local(child) === name)) : []);
export const kid = (node, name) => node?.children.find(child => typeof child !== 'string' && local(child) === name);
/** Follows a path of local names. */
export const dig = (node, ...names) => names.reduce((at, name) => at && kid(at, name), node);
/** Every descendant with a local name, in document order. */
export function all(node, name, out = []) {
  for (const child of node?.children ?? []) {
    if (typeof child === 'string') continue;
    if (local(child) === name) out.push(child);
    all(child, name, out);
  }
  return out;
}
export const textOf = node => (typeof node === 'string' ? unesc(node) : (node?.children ?? []).map(textOf).join(''));
export const clone = node => (typeof node === 'string' ? node : { name: node.name, attrs: node.attrs.map(pair => [...pair]), children: node.children.map(clone) });
