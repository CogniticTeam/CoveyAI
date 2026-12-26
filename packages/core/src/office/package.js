// An Office file is a zip of parts, tied together by [Content_Types].xml and .rels files.
import { deflateRawSync, crc32 as zlibCrc32 } from 'node:zlib';
import { posix } from 'node:path';
import { readZip } from '../attachments.js';
import { attr, esc, kids, parseXml, setAttr, toPart, XML_HEAD } from './xml.js';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = typeof zlibCrc32 === 'function' ? buffer => zlibCrc32(buffer) : buffer => {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** entries: iterable of [name, Buffer | string]. */
export function writeZip(entries, date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  let count = 0;
  for (const [name, content] of entries) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const deflated = /\.(?:png|jpe?g|gif|xlsx)$/i.test(name) ? raw : deflateRawSync(raw);
    const stored = deflated.length >= raw.length;
    const data = stored ? raw : deflated;
    const file = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // UTF-8 names
    common.writeUInt16LE(stored ? 0 : 8, 4);
    common.writeUInt16LE(time, 6);
    common.writeUInt16LE(day, 8);
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(file.length, 22);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(0x04034b50);
    parts.push(head, common, file, data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, file);
    offset += 30 + file.length + data.length;
    count++;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const relType = name => (name === 'package' ? `${OFFICE_REL}/package`
  : name === 'core-properties' ? 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties' : `${OFFICE_REL}/${name}`);
const relsPath = part => posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);

export const CONTENT_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
};
const DEFAULT_TYPES = {
  rels: 'application/vnd.openxmlformats-package.relationships+xml', xml: 'application/xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The parts of one file, read lazily and written back unchanged unless they were set. */
export class OfficePackage {
  constructor(buffer) {
    this.parts = new Map();
    this.trees = new Map();
    this.relations = new Map();
    if (buffer) for (const [name, read] of readZip(buffer)) if (!name.endsWith('/')) this.parts.set(name, read);
    this.types = buffer ? parseXml(this.text('[Content_Types].xml') ?? '<Types/>')
      : parseXml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    if (!buffer) { this.defaultType('rels'); this.defaultType('xml'); }
  }

  has(name) { return this.trees.has(name) || this.parts.has(name); }
  names() { return [...new Set([...this.parts.keys(), ...this.trees.keys()])]; }
  bytes(name) {
    if (this.trees.has(name)) return Buffer.from(toPart(this.trees.get(name)), 'utf8');
    const part = this.parts.get(name);
    if (part === undefined) return null;
    return typeof part === 'function' ? part() : Buffer.isBuffer(part) ? part : Buffer.from(part, 'utf8');
  }
  text(name) { return this.bytes(name)?.toString('utf8') ?? null; }
  /** The parsed part; changes to the tree are written back. */
  tree(name) {
    if (!this.trees.has(name)) {
      const text = this.text(name);
      if (text === null) return null;
      this.trees.set(name, parseXml(text));
    }
    return this.trees.get(name);
  }
  set(name, content, contentType) {
    this.trees.delete(name);
    this.parts.set(name, content);
    if (contentType) this.overrideType(name, contentType);
    else this.defaultType(posix.extname(name).slice(1).toLowerCase());
  }
  remove(name) {
    this.trees.delete(name);
    this.parts.delete(name);
    this.relations.delete(name);
    this.parts.delete(relsPath(name));
    this.types.children = this.types.children.filter(child => attr(child, 'PartName') !== `/${name}`);
  }
  overrideType(name, type) {
    const found = kids(this.types, 'Override').find(node => attr(node, 'PartName') === `/${name}`);
    if (found) setAttr(found, 'ContentType', type);
    else this.types.children.push({ name: 'Override', attrs: [['PartName', esc(`/${name}`)], ['ContentType', type]], children: [] });
  }
  defaultType(extension) {
    if (!DEFAULT_TYPES[extension] || kids(this.types, 'Default').some(node => attr(node, 'Extension')?.toLowerCase() === extension)) return;
    this.types.children.unshift({ name: 'Default', attrs: [['Extension', extension], ['ContentType', DEFAULT_TYPES[extension]]], children: [] });
  }
  typeOf(name) {
    return attr(kids(this.types, 'Override').find(node => attr(node, 'PartName') === `/${name}`), 'ContentType')
      ?? attr(kids(this.types, 'Default').find(node => attr(node, 'Extension')?.toLowerCase() === posix.extname(name).slice(1).toLowerCase()), 'ContentType');
  }

  /** Relationships of a part ('' = the package): [{ id, type, target, external, path }]. */
  rels(part) {
    if (!this.relations.has(part)) {
      const text = this.text(part ? relsPath(part) : '_rels/.rels');
      this.relations.set(part, text === null ? [] : kids(parseXml(text), 'Relationship').map(node => {
        const target = attr(node, 'Target') ?? '';
        const external = attr(node, 'TargetMode') === 'External';
        return {
          id: attr(node, 'Id'), type: attr(node, 'Type') ?? '', target, external,
          path: external ? null : target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(part ? posix.dirname(part) : '', target)),
        };
      }));
    }
    return this.relations.get(part);
  }
  rel(part, id) { return this.rels(part).find(rel => rel.id === id); }
  relOf(part, kind) { return this.rels(part).find(rel => rel.type.endsWith(`/${kind}`)); }
  relsOf(part, kind) { return this.rels(part).filter(rel => rel.type.endsWith(`/${kind}`)); }
  addRel(part, kind, target, { external = false } = {}) {
    const rels = this.rels(part);
    const existing = external && rels.find(rel => rel.external && rel.target === target && rel.type.endsWith(`/${kind}`));
    if (existing) return existing.id;
    let number = rels.length + 1;
    while (rels.some(rel => rel.id === `rId${number}`)) number++;
    const id = `rId${number}`;
    rels.push({
      id, type: relType(kind), external, path: external ? null : target,
      target: external ? target : part ? posix.relative(posix.dirname(part), target) : target, changed: true,
    });
    return id;
  }
  removeRel(part, id) { this.relations.set(part, this.rels(part).filter(rel => rel.id !== id)); }
  /** A free name such as word/media/image3.png. */
  freeName(pattern) {
    for (let number = 1; ; number++) {
      const name = pattern.replace('#', String(number));
      if (!this.has(name)) return name;
    }
  }

  /** Drops parts nothing refers to any more, such as the chart of a deleted slide. */
  prune() {
    const reached = new Set(['[Content_Types].xml']);
    const visit = part => { for (const rel of this.rels(part)) if (rel.path && this.has(rel.path) && !reached.has(rel.path)) { reached.add(rel.path); visit(rel.path); } };
    visit('');
    for (const name of this.names()) if (!reached.has(name) && !name.endsWith('.rels')) this.remove(name);
  }

  main() { return this.relOf('', 'officeDocument')?.path; }

  toBuffer() {
    for (const [part, rels] of this.relations) {
      const name = part ? relsPath(part) : '_rels/.rels';
      if (!rels.length) { this.parts.delete(name); continue; }
      this.parts.set(name, `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map(rel =>
        `<Relationship Id="${esc(rel.id)}" Type="${esc(rel.type)}" Target="${esc(rel.target)}"${rel.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`);
    }
    const names = this.names().filter(name => name !== '[Content_Types].xml');
    return writeZip([['[Content_Types].xml', toPart(this.types)], ...names.map(name => [name, this.bytes(name)])]);
  }
}

export function documentProperties(pkg, { title = '', author = '', now = new Date() } = {}) {
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
  pkg.set('docProps/core.xml', `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`,
    'application/vnd.openxmlformats-package.core-properties+xml');
  pkg.set('docProps/app.xml', `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Covey</Application></Properties>`,
    'application/vnd.openxmlformats-officedocument.extended-properties+xml');
  pkg.addRel('', 'core-properties', 'docProps/core.xml');
  pkg.addRel('', 'extended-properties', 'docProps/app.xml');
}
