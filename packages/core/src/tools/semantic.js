// 代码语义检索：本地倒排索引（零依赖、零网络）
//
// 和 Grep 的区别：Grep 匹配字面量，这里匹配**词**。
//  - `findUserById` 会被切成 find / user / by / id，所以搜「user find」也能命中；
//  - 中文注释按 bigram 切（搜「重试」能命中注释里的「失败重试」）；
//  - 定义行的权重高于普通引用行，所以搜一个名字时定义会排前面。
//
// 索引按文件存在 ~/.tora/index/<rootHash>.inv.jsonl（第一行是说明，其后每行一个文件）。每次检索先核对文件的 mtime+size，
// 只重扫变了的文件，所以刚改过的代码也能搜到，行号也是现在的。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { walkCodeFiles } from './repomap.js';
import { extractDefinitions } from './lsp.js';
import { TORA_DIR } from '../config.js';
import { runNow, runSlices } from './cooperative.js';
import { toolFailure } from './registry.js';
import { resolveInRoots } from '../security.js';

const INDEX_DIR = join(TORA_DIR, 'index');
const VERSION = 2;
const MAX_LINES_PER_TOKEN = 12; // 同一个词在一个文件里出现再多，也不会让这个文件更相关
const MAX_LINES_SCANNED = 8000;
const MAX_STORED_BYTES = 48 * 1024 * 1024;
const MAX_LOADED = 3; // 内存里同时保留几个项目的索引

const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'not',
  'but', 'you', 'your', 'have', 'has', 'had', 'will', 'would', 'can', 'could', 'should',
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'default', 'class',
  'true', 'false', 'null', 'undefined', 'void', 'new', 'typeof', 'this', 'self',
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try',
  'catch', 'finally', 'throw', 'async', 'await', 'yield', 'static', 'public', 'private'
]);

/**
 * 切词：标识符按 camelCase / snake_case / kebab-case / 数字边界拆开，再补上原词。
 * 同时产出中文 bigram，让中文注释/查询也能命中。
 * @returns {string[]} 去重后的小写词
 */
export function tokenize(text) {
  const out = new Set();
  const s = String(text || '');
  // 英文/数字/下划线的词
  for (const w of s.match(/[A-Za-z_][A-Za-z0-9_]*|\d+/g) || []) {
    if (w.length < 2) continue;
    const low = w.toLowerCase();
    if (!STOP.has(low)) out.add(low);
    // camelCase / PascalCase 拆分（连续大写视为缩写，如 XMLHttp）
    const parts = w
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[_\-\s]+/)
      .filter(Boolean);
    if (parts.length > 1) {
      for (const p of parts) {
        const p2 = p.toLowerCase();
        if (p2.length >= 2 && !STOP.has(p2)) out.add(p2);
      }
    }
  }
  // 中文 bigram（不引入分词器，但足以让中文检索可用）
  const cjk = s.match(/[\u4e00-\u9fa5]+/g) || [];
  for (const run of cjk) {
    if (run.length === 1) { out.add(run); continue; }
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

function rootHash(root) {
  return createHash('sha1').update(root).digest('hex').slice(0, 16);
}

function indexPath(root) {
  return join(INDEX_DIR, `${rootHash(root)}.inv.jsonl`);
}

/** root → { files: Map(path → {mtime, size, defs:Set, tokens:Map(token → lines)}), builtAt } */
const loaded = new Map();

// 读写都逐个文件进行，中间让出：几千个文件的索引一次解析或写成一个大 JSON 会让界面停住半秒。
function* load(root) {
  const cached = loaded.get(root);
  if (cached) { loaded.delete(root); loaded.set(root, cached); return cached; }
  const index = { files: new Map(), builtAt: null };
  try {
    const [head, ...lines] = readFileSync(indexPath(root), 'utf8').split('\n');
    const saved = JSON.parse(head);
    if (saved.version === VERSION && saved.root === root) {
      index.builtAt = saved.builtAt;
      for (const line of lines) {
        if (!line) continue;
        const f = JSON.parse(line);
        index.files.set(f.p, { mtime: f.m, size: f.s, defs: new Set(f.d), tokens: new Map(f.t) });
        yield;
      }
    }
  } catch { index.files.clear(); /* 没有、损坏或旧版本：重新建 */ }
  if (loaded.size >= MAX_LOADED) loaded.delete(loaded.keys().next().value);
  loaded.set(root, index);
  return index;
}

function* save(root, index) {
  const lines = [JSON.stringify({ version: VERSION, root, builtAt: index.builtAt })];
  let size = 0;
  for (const [path, f] of [...index.files]) {
    const line = JSON.stringify({ p: path, m: f.mtime, s: f.size, d: [...f.defs], t: [...f.tokens] });
    size += line.length;
    if (size > MAX_STORED_BYTES) return;
    lines.push(line);
    yield;
  }
  try {
    mkdirSync(INDEX_DIR, { recursive: true });
    const temp = `${indexPath(root)}.${randomUUID()}.tmp`;
    writeFileSync(temp, lines.join('\n'));
    renameSync(temp, indexPath(root));
  } catch { /* 索引失败不该挡路 */ }
}

function rel(cwd, p) {
  return p.startsWith(cwd) ? p.slice(cwd.length + 1) : p;
}

/** 单文件 → 词到行号（整行文本一起切） */
function indexFileText(text, lang) {
  const defs = new Set(extractDefinitions(text, lang).map((d) => d.line));
  const lines = text.split('\n');
  const n = Math.min(lines.length, MAX_LINES_SCANNED);
  const tokens = new Map();
  for (let i = 0; i < n; i++) {
    if (!lines[i].trim()) continue;
    const found = tokenize(lines[i]);
    // 单行 token 太多（压缩过的代码/长数据）就跳过，避免索引被噪声淹没
    if (found.length > 60) continue;
    for (const token of found) {
      const at = tokens.get(token);
      if (!at) tokens.set(token, [i + 1]);
      else if (at.length < MAX_LINES_PER_TOKEN) at.push(i + 1);
      // 定义行一定要留下：前面的引用再多，也不能把它挤掉
      else if (defs.has(i + 1)) at[at.length - 1] = i + 1;
    }
  }
  return { defs, tokens };
}

function* refresh(cwd, { force = false, maxFiles = 4000 } = {}) {
  const index = yield* load(cwd);
  if (force) index.files.clear();
  const walked = walkCodeFiles(cwd, { maxFiles });
  const present = new Set();
  let reused = 0, changed = false;
  for (const f of walked) {
    const key = rel(cwd, f.path);
    present.add(key);
    const old = index.files.get(key);
    if (old && old.mtime === f.mtime && old.size === f.size) { reused++; continue; }
    let text;
    try { text = readFileSync(f.path, 'utf8'); } catch { index.files.delete(key); continue; }
    index.files.set(key, { mtime: f.mtime, size: f.size, ...indexFileText(text, f.lang) });
    changed = true;
    yield;
  }
  for (const key of index.files.keys()) if (!present.has(key)) { index.files.delete(key); changed = true; }
  if (changed) { index.builtAt = Date.now(); yield* save(cwd, index); }
  return { index, files: walked.length, reused };
}

const summary = ({ index, files, reused }) => files
  ? { ok: true, files, reused, tokens: new Set([...index.files.values()].flatMap((f) => [...f.tokens.keys()])).size }
  : { ok: true, files: 0, reused: 0, tokens: 0, reason: '没有可索引的源码文件' };

/**
 * 建立/增量更新索引。
 * @returns {{ok:boolean,files:number,reused:number,tokens:number,reason?:string}}
 */
export function buildSemanticIndex(cwd, options = {}) {
  if (!cwd) return { ok: false, files: 0, reused: 0, tokens: 0, reason: '未选择工作目录' };
  return summary(runNow(refresh(cwd, options)));
}

const NOTHING = { hits: [], tokens: [], candidates: 0, indexed: false };

function rank(cwd, index, query, { limit = 20, path: sub = null } = {}) {
  const qTokens = tokenize(query).slice(0, 12);
  if (!qTokens.length || !index.files.size) return { ...NOTHING, tokens: qTokens, indexed: index.files.size > 0 };
  // 权重：query 里的**整词**（decidepermission）比拆出来的子词（decide / permission）值钱得多；
  // 到处都有的词几乎不提供信息，只在少数文件里出现的词才说明「就是这里」。
  const strong = new Set((String(query).match(/[A-Za-z_][A-Za-z0-9_]*/g) || []).map((w) => w.toLowerCase()));
  const total = index.files.size, frequency = new Map(qTokens.map((t) => [t, 0]));
  for (const f of index.files.values()) for (const t of qTokens) if (f.tokens.has(t)) frequency.set(t, frequency.get(t) + 1);
  const weight = new Map(qTokens.map((t) => [t, (strong.has(t) ? 3 : 1) * Math.log1p((total - frequency.get(t) + 0.5) / (frequency.get(t) + 0.5) + 0.2)]));
  const prefix = sub ? (sub.endsWith('/') ? sub : sub + '/') : '';

  const hits = [];
  for (const [file, f] of index.files) {
    if (prefix && !file.startsWith(prefix) && file !== sub) continue;
    const matched = qTokens.filter((t) => f.tokens.has(t));
    if (!matched.length) continue;
    // 一个文件覆盖的查询词越多，它的每一行越可能是要找的地方
    const coverage = matched.reduce((sum, t) => sum + weight.get(t), 0) * 0.5;
    const lines = new Map();
    for (const t of matched) for (const line of f.tokens.get(t)) lines.set(line, [...(lines.get(line) ?? []), t]);
    for (const [line, found] of lines) {
      const definition = f.defs.has(line);
      const own = found.reduce((sum, t) => sum + weight.get(t), 0);
      hits.push({ file, line, score: (own * (definition ? 1.6 : 1)) + coverage, matched: found, definition });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
  const top = hits.slice(0, limit), texts = new Map();
  for (const h of top) {
    try {
      if (!texts.has(h.file)) texts.set(h.file, readFileSync(join(cwd, h.file), 'utf8').split('\n'));
      h.text = (texts.get(h.file)[h.line - 1] || '').trim().slice(0, 200);
    } catch { h.text = ''; }
  }
  return { hits: top, tokens: qTokens, candidates: hits.length, indexed: true };
}

/**
 * 检索：先把索引更新到文件的现状，再按词的稀有程度、整词、定义行和文件覆盖度排序。
 * @returns {{hits:Array, tokens:string[], candidates:number, indexed:boolean}}
 */
export function searchIndex(cwd, query, options) {
  if (!cwd || !String(query || '').trim()) return NOTHING;
  return rank(cwd, runNow(refresh(cwd)).index, query, options);
}

/** 同上，但不会让界面停顿，也可以中途停止。 */
export async function searchCode(cwd, query, { signal, ...options } = {}) {
  if (!cwd || !String(query || '').trim()) return NOTHING;
  return rank(cwd, (await runSlices(refresh(cwd), { signal })).index, query, options);
}

/** 索引统计（给 /admin/index 与调试用） */
export function indexStats(cwd) {
  const index = runNow(load(cwd));
  if (!index.files.size) return { indexed: false };
  return { indexed: true, files: index.files.size, tokens: summary({ index, files: index.files.size, reused: 0 }).tokens, builtAt: index.builtAt };
}

// ---------------------------------------------------------------- 工具

export const searchTool = {
  name: 'Search',
  description:
    '按词检索整个工作目录的代码（本地倒排索引，不联网）。与 Grep 不同：按词匹配（findUserById 会拆成 find/user/by/id），' +
    '中文注释按二字切分可用中文搜，定义行排在前面。适合「这个功能在哪个文件」。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '关键词，可以是多个词、中英文混排' },
      path: { type: 'string', description: '限定子目录（相对工作目录）' },
      limit: { type: 'number', description: '结果条数，默认 20' }
    },
    required: ['query']
  },
  async execute(args = {}, ctx = {}, options) {
    const cwd = ctx.cwd;
    if (!cwd) return '未选择工作目录。';
    const query = String(args.query || '').trim();
    if (!query) return 'query 不能为空。';
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));

    // 索引以工作目录为根；终端 cd 过之后 ctx.cwd 会变，路径也要落在工作目录内。
    const root = ctx.sandboxRoots?.[0] ?? cwd;
    let sub = null;
    if (args.path && args.path !== '.') {
      const place = resolveInRoots(String(args.path), ctx.sandboxRoots?.length ? ctx.sandboxRoots : [root]);
      if (!place.ok) return toolFailure(options, 'outside-workspace', place.reason);
      sub = rel(root, place.path);
    }
    const r = await searchCode(root, query, { limit, path: sub, signal: ctx.signal });
    if (!r.hits.length) {
      return `没有命中「${query}」（索引词：${r.tokens.join(', ') || '无'}）。可以改用 Grep 做正则匹配，或换个更常见的词。`;
    }
    const head = `# 检索「${query}」→ ${r.candidates} 处命中，显示前 ${r.hits.length}（索引词：${r.tokens.join(', ')}）`;
    return head + '\n' + r.hits.map((h) => `  ${h.definition ? '★ ' : ''}${h.file}:${h.line}: ${h.text}`).join('\n');
  }
};

export const semanticTools = [searchTool];
