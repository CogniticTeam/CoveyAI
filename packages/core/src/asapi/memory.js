// 跨会话记忆存储（~/.tora/asapi/memories.json + memory-config.json）
// 存储模式与 store.js 相同（原子写 tmp+rename、损坏隔离 .corrupt-*），但自行实现：
// store.js 的 readJson/writeJson 为模块私有，且直接 import 会形成
// builtin.js → tools/memory.js → 本文件 → store.js → builtin.js 的循环引用。
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TORA_DIR } from '../config.js';
import { namesAppByOldName } from '../product-name.js';

const ASAPI_DIR = join(TORA_DIR, 'asapi');
const MEMORY_PATH = join(ASAPI_DIR, 'memories.json');
const CONFIG_PATH = join(ASAPI_DIR, 'memory-config.json');

export const CONTENT_MAX = 2000;    // 单条 content 字符上限
export const CONTEXT_BUDGET = 6000; // 注入系统提示的字符预算（≈1500 token）

// 'profile' is about the person (name, place, age …). It always reaches the model, whatever the question is.
export const MEMORY_KINDS = ['profile', 'preference', 'fact', 'pitfall', 'convention'];
export const MEMORY_SCOPES = ['global', 'project'];
// 'distill': saved by the assistant on its own; 'tool': saved because the person asked for it in a chat.
export const MEMORY_SOURCES = ['tool', 'distill', 'manual'];

const DEFAULT_CONFIG = { auto_save_enabled: true, inject_enabled: true };
const DEDUP_THRESHOLD = 0.85; // 字符 bigram Jaccard 相似度阈值，≥ 视为同一条

const now = () => new Date().toISOString();
const uid = () => randomUUID();

/** 参数不合法（API 层转 400，工具层转中文提示字符串）。 */
export class MemoryValidationError extends Error {}

// ---------- 存储（复刻 store.js 模式） ----------
function readJson(path, fallback) {
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { }
    console.warn(`[memory] ${path.split('/').pop()} 解析失败，已隔离为 *.corrupt-* 以便人工恢复`);
    return fallback;
  }
}

function writeJson(path, data) {
  mkdirSync(ASAPI_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${uid()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* 保留原始写入错误 */ }
    throw error;
  }
}

function readAll() {
  const data = readJson(MEMORY_PATH, { memories: [] });
  const list = data && Array.isArray(data.memories) ? data.memories : [];
  return list.filter((m) => m && typeof m === 'object' && typeof m.content === 'string');
}

const writeAll = (memories) => writeJson(MEMORY_PATH, { memories });

// ---------- 工具函数 ----------
const normalize = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
// 去重专用：空白在中文里无意义，直接删除，避免"同句不同空格"绕过合并
const normalizeCompact = (s) => String(s).toLowerCase().replace(/\s+/g, '');

function similarity(a, b) {
  const na = normalizeCompact(a);
  const nb = normalizeCompact(b);
  if (na === nb) return 1;
  if (na.length < 2 || nb.length < 2) return 0;
  const A = new Set();
  for (let i = 0; i < na.length - 1; i++) A.add(na.slice(i, i + 2));
  const B = new Set();
  for (let i = 0; i < nb.length - 1; i++) B.add(nb.slice(i, i + 2));
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

const scopeKeyOf = (m) => (m.scope === 'project' ? `project:${m.project_key || ''}` : 'global');

/** query 分词：空白切分后，CJK 连续段取 2-gram，其余整词（中英混合均可命中）。 */
function tokenize(query) {
  const out = new Set();
  const norm = normalize(query || '');
  if (!norm) return [];
  for (const word of norm.split(' ').filter(Boolean)) {
    const parts = word.match(/[\u4e00-\u9fff]+|[^\u4e00-\u9fff]+/g) || [word];
    for (const p of parts) {
      if (/[\u4e00-\u9fff]/.test(p)) {
        if (p.length === 1) { out.add(p); continue; }
        for (let i = 0; i < p.length - 1; i++) out.add(p.slice(i, i + 2));
      } else {
        out.add(p);
      }
    }
  }
  return [...out].filter(Boolean);
}

/** 检索评分：term 命中×2 + 置顶×3 + 30 天线性时间衰减（0~1）；未命中一律 0 分。 */
function scoreOf(item, terms) {
  const text = normalize(item.content);
  let score = 0;
  for (const t of terms) if (text.includes(t)) score += 2;
  if (score === 0) return 0;
  if (item.pinned) score += 3;
  const age = (Date.now() - Date.parse(item.updated_at)) / 86400000;
  if (Number.isFinite(age)) score += Math.max(0, 1 - Math.min(Math.max(age, 0), 30) / 30);
  return score;
}

export const projectKeyOf = (cwd) => {
  if (!cwd || typeof cwd !== 'string') return '';
  try { return realpathSync(cwd); } catch { return cwd; }
};

const byNew = (a, b) => String(b.updated_at).localeCompare(String(a.updated_at));

function assertContent(text) {
  if (typeof text !== 'string' || !text.trim()) throw new MemoryValidationError('content 不能为空');
  const t = text.trim();
  if (t.length > CONTENT_MAX) throw new MemoryValidationError(`content 超长（${t.length} > ${CONTENT_MAX} 字符），请精简为自包含的短句`);
  if (looksSecret(t)) throw new MemoryValidationError('内容疑似包含密钥、令牌或密码，没有保存。记忆里不要放凭证。');
  if (looksLikeIdentityNumber(t)) throw new MemoryValidationError('内容疑似包含证件号码或银行卡号，没有保存。');
  return t;
}

// 常见凭证形态：API key / token 前缀、私钥块、JWT、"password: xxx" 之类的赋值。
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|密码|口令|密钥)\s*(?:[:=：]|是|为)\s*\S{6,}/i,
];

/** 内容是否像凭证（保存与同步前都会检查，命中即拒绝）。 */
export function looksSecret(text) {
  const value = String(text || '');
  return SECRET_PATTERNS.some(pattern => pattern.test(value));
}

const luhn = (digits) => [...digits].reverse().reduce((sum, digit, index) => {
  const value = Number(digit) * (index % 2 ? 2 : 1);
  return sum + (value > 9 ? value - 9 : value);
}, 0) % 10 === 0;
const chineseId = (id) => '10X98765432'[[...id.slice(0, 17)].reduce((sum, digit, index) => sum + digit * [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2][index], 0) % 11] === id[17].toUpperCase();
const iban = (value) => [...(value.slice(4) + value.slice(0, 4))].reduce((rest, char) => Number(String(rest) + parseInt(char, 36)) % 97, 0) === 1;
const LABELLED_NUMBER = /(?:身份证|身分證|护照|護照|驾照|駕照|驾驶证|社保|银行卡|銀行卡|信用卡|卡号|卡號|passport|social security|\bssn\b|driver'?s licen[cs]e|national id|identity card|aadhaar|credit card|debit card|card number|bank account)[^\d\n]{0,16}[A-Z]{0,3}\d(?:[ -]?\d){4,}|\b(?:cvv|cvc)2?\b[^\d\n]{0,8}\d{3,4}/i;

/** Identity documents and payment cards: by their own check digits, or by the word in front of the number. */
export function looksLikeIdentityNumber(text) {
  const value = String(text || '').normalize('NFKC');
  return LABELLED_NUMBER.test(value) || /\b\d{3}-\d{2}-\d{4}\b/.test(value)
    || (value.match(/(?<!\d)\d{17}[\dXx](?![\dA-Za-z])/g) ?? []).some(chineseId)
    || (value.match(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g) ?? []).some(number => luhn(number.replace(/\D/g, '')))
    || (value.match(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g) ?? []).some(number => iban(number.replaceAll(' ', '')));
}

// ---------- CRUD ----------
/** 全部记忆：置顶在前，其余 updated_at 新→旧。 */
export function listMemories() {
  return readAll().sort((a, b) => (b.pinned - a.pinned) || byNew(a, b));
}

/** Past its date a memory is still listed in Settings, but no longer used. */
export const isExpired = (memory, at = Date.now()) => Boolean(memory.expires_at) && Date.parse(memory.expires_at) <= at;

export function isMemoryVisible(memory, projectKey) {
  return memory.scope === 'global' ||
    (memory.scope === 'project' && !!projectKey && memory.project_key === projectKey);
}

const sourcePriority = { distill: 0, tool: 1, manual: 2 };
const desktopIdentity = (text) => text.trim().replace(/(?<=\p{Script=Han})。$/u, '');

/**
 * 保存一条记忆（写入路径统一入口，工具 / 提炼 / API 手动创建共用）。
 * 桌面端只合并内容等价的条目，优先保留用户编辑；其他调用方沿用相似度合并。
 */
export function saveMemory({ content, kind = 'fact', scope, project_key = '', source = 'tool', pinned = false, expires_at } = {}, { desktop = false, origin } = {}) {
  const text = assertContent(content);
  if (!MEMORY_KINDS.includes(kind)) throw new MemoryValidationError(`kind 只能是 ${MEMORY_KINDS.join(' / ')} 之一`);
  if (!MEMORY_SOURCES.includes(source)) throw new MemoryValidationError(`source 只能是 ${MEMORY_SOURCES.join(' / ')} 之一`);
  if (scope === undefined || scope === null || scope === '') {
    scope = project_key ? 'project' : 'global'; // 缺省时按 project_key 推断
  } else if (!MEMORY_SCOPES.includes(scope)) {
    throw new MemoryValidationError(`scope 只能是 ${MEMORY_SCOPES.join(' / ')} 之一`);
  }
  const key = scope === 'project' ? projectKeyOf(project_key) : '';
  if (desktop && scope === 'project' && !isAbsolute(key)) throw new MemoryValidationError('项目记忆需要指定绝对路径');
  if (expires_at != null && !Number.isFinite(Date.parse(expires_at))) throw new MemoryValidationError('expires_at 不是有效的日期');
  const targetKey = scopeKeyOf({ scope, project_key: key });

  const list = readAll();
  const desktopText = desktop ? desktopIdentity(text) : null;
  let best = null;
  let bestScore = 0;
  for (const m of list) {
    if (scopeKeyOf(m) !== targetKey) continue;
    if (desktop) {
      if (desktopIdentity(m.content) === desktopText) { best = m; bestScore = 1; break; }
      continue;
    }
    const s = similarity(m.content, text);
    if (s > bestScore) { bestScore = s; best = m; }
  }

  let memory;
  let deduped = false;
  if (best && bestScore >= DEDUP_THRESHOLD) {
    deduped = true;
    memory = { ...best, content: text, kind, updated_at: now() };
    // Saying it again confirms it: the new period counts, and none means it no longer runs out.
    if (expires_at) memory.expires_at = expires_at; else delete memory.expires_at;
    if (desktop) {
      if (sourcePriority[source] < (sourcePriority[best.source] ?? 0)) return { memory: best, deduped };
      memory.source = source;
      memory.pinned = !!(pinned || best.pinned);
      if (origin) memory.origin = origin;
      else if (source === 'manual') delete memory.origin;
    } else if (text !== best.content || kind !== best.kind) delete memory.origin;
    list[list.indexOf(best)] = memory;
  } else {
    memory = {
      id: uid(),
      created_at: now(),
      updated_at: now(),
      scope,
      project_key: key,
      kind,
      source,
      pinned: !!pinned,
      content: text,
      ...(expires_at ? { expires_at } : {}),
      ...(desktop && origin ? { origin } : {}),
    };
    list.push(memory);
  }
  writeAll(list);
  return { memory, deduped };
}

/** 局部更新；id 不存在返回 null。可改 content/kind/scope/project_key/pinned。`source` 与 `origin` 说明是谁改的（默认用户本人）。 */
export function updateMemory(id, patch = {}, { desktop = false, source = 'manual', origin } = {}) {
  const list = readAll();
  const idx = list.findIndex((m) => m.id === id);
  if (idx === -1) return null;
  const next = { ...list[idx] };
  if (patch.content !== undefined) next.content = assertContent(patch.content);
  if (patch.kind !== undefined) {
    if (!MEMORY_KINDS.includes(patch.kind)) throw new MemoryValidationError(`kind 只能是 ${MEMORY_KINDS.join(' / ')} 之一`);
    next.kind = patch.kind;
  }
  if (patch.scope !== undefined) {
    if (!MEMORY_SCOPES.includes(patch.scope)) throw new MemoryValidationError(`scope 只能是 ${MEMORY_SCOPES.join(' / ')} 之一`);
    next.scope = patch.scope;
  }
  if (patch.project_key !== undefined) next.project_key = projectKeyOf(patch.project_key);
  if (next.scope === 'global') next.project_key = '';
  if (desktop && next.scope === 'project' && (patch.scope !== undefined || patch.project_key !== undefined)
      && !isAbsolute(next.project_key || '')) throw new MemoryValidationError('项目记忆需要指定绝对路径');
  if (patch.pinned !== undefined) next.pinned = !!patch.pinned;
  // New words from a chat stand until said otherwise, unless they came with an end of their own.
  if (patch.expires_at) next.expires_at = patch.expires_at; else if (desktop && source !== 'manual') delete next.expires_at;
  if (['content', 'kind', 'scope', 'project_key'].some(key => next[key] !== list[idx][key])) {
    if (desktop) next.source = source;
    delete next.origin;
    if (desktop && origin) next.origin = origin;
  }
  next.updated_at = now();
  list[idx] = next;
  writeAll(list);
  return next;
}

/** 删除单条；id 不存在返回 false。 */
export function deleteMemory(id, { projectKey } = {}) {
  const list = readAll();
  const next = list.filter((m) => m.id !== id || (projectKey !== undefined && !isMemoryVisible(m, projectKey)));
  if (next.length === list.length) return false;
  writeAll(next);
  return true;
}

/**
 * 清除记忆：scope 'global' 只清全局，'project' 只清 projectKey 对应项目（缺省为全部项目），
 * 不传 scope 清除全部。返回删除条数。开着同步时，被删的全局记忆会以删除记录同步到其他设备。
 */
export function clearMemories({ scope, projectKey } = {}) {
  const list = readAll();
  const key = projectKey ? projectKeyOf(projectKey) : '';
  const hit = (m) => !scope ||
    (scope === 'global' && m.scope === 'global') ||
    (scope === 'project' && m.scope === 'project' && (!key || m.project_key === key));
  const next = list.filter((m) => !hit(m));
  if (next.length !== list.length) writeAll(next);
  return list.length - next.length;
}

/** 本地评分检索：得分 > 0 才返回，limit 钳制到 [1, 50]。 */
export function searchMemories(query, { limit = 10 } = {}) {
  const terms = tokenize(query);
  if (!terms.length) return [];
  const max = Math.max(1, Math.min(Number(limit) || 10, 50));
  return readAll()
    .filter((m) => !isExpired(m))
    .map((m) => ({ m, s: scoreOf(m, terms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || byNew(a.m, b.m))
    .slice(0, max)
    .map((x) => x.m);
}

// ---------- 配置 ----------
export function loadMemoryConfig() {
  const cfg = readJson(CONFIG_PATH, null);
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { ...DEFAULT_CONFIG };
  return {
    // Older files hold `distill_enabled: false` for everyone, chosen or not, so it says nothing about this switch.
    auto_save_enabled: cfg.auto_save_enabled === undefined ? true : !!cfg.auto_save_enabled,
    inject_enabled: cfg.inject_enabled === undefined ? true : !!cfg.inject_enabled,
  };
}

export function saveMemoryConfig(patch = {}) {
  const next = { ...loadMemoryConfig() };
  if (patch && typeof patch === 'object') {
    if ('auto_save_enabled' in patch) next.auto_save_enabled = !!patch.auto_save_enabled;
    if ('inject_enabled' in patch) next.inject_enabled = !!patch.inject_enabled;
  }
  writeJson(CONFIG_PATH, next);
  return next;
}

/** Whether the assistant may save on its own. Without the use of memories there is nothing to save them for. */
export function autoSaveEnabled() {
  try { const { auto_save_enabled, inject_enabled } = loadMemoryConfig(); return auto_save_enabled && inject_enabled; } catch { return false; }
}

// ---------- 系统提示注入 ----------
/**
 * 拼装「置顶全部 + 当前 project + global」，组内 updated_at 新→旧，
 * 整块字符预算 CONTEXT_BUDGET，放不下的条目连同后续一并截断；
 * 无记忆（或一条都放不下）返回空串，不浪费 token。
 */
export function renderMemoryContext(cwd) {
  const all = readAll().filter((m) => !namesAppByOldName(m.content) && !isExpired(m));
  if (!all.length) return '';
  const key = projectKeyOf(cwd);
  const pinned = all.filter((m) => m.pinned).sort(byNew);
  const proj = key
    ? all.filter((m) => !m.pinned && m.scope === 'project' && m.project_key === key).sort(byNew)
    : [];
  const glob = all.filter((m) => !m.pinned && m.scope === 'global').sort(byNew);

  let out = '## 长期记忆';
  let used = out.length;
  let any = false;
  for (const [label, items] of [['置顶', pinned], ['项目', proj], ['全局', glob]]) {
    if (!items.length) continue;
    const lines = [];
    for (const m of items) {
      const line = `- [${m.kind}] ${m.content}`;
      const cost = line.length + 1 + (lines.length === 0 ? label.length + 2 : 0);
      if (used + cost > CONTEXT_BUDGET) break;
      used += cost;
      lines.push(line);
    }
    if (lines.length) {
      out += `\n\n${label}：\n${lines.join('\n')}`;
      any = true;
    }
  }
  return any ? out : '';
}

/** 系统提示尾部的记忆使用指引（何时存、何时查、Forget 慎用）。 */
export const MEMORY_GUIDE = `## 记忆使用指引

你可以用 MemorySave / MemorySearch / MemoryList / MemoryForget 管理长期记忆（上文"长期记忆"块即当前相关记忆）：
- 存：用户明确表达稳定偏好、纠正你的做法、给出项目事实或踩坑教训时，主动 MemorySave（自包含短句，≤${CONTENT_MAX} 字符）；一次性任务细节不要存。
- 查：用户提到"之前/上次/还记得吗"，或接到与历史相关的新任务时，先 MemorySearch。
- 忘：仅在用户明确要求删除某条记忆时用 MemoryForget，不要自行清理。
- 重复保存相似内容会自动合并为一条。`;
