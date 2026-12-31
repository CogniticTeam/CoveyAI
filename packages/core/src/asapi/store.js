// ASAPI 存储：agents / credentials / sessions（~/.tora/asapi/）
// sessions 双轨存储：internal（OpenAI 格式，供 runAgent/压缩治理）+ display（agentscope Msg[]，供前端）
import { readFileSync, writeFileSync, readdirSync, unlinkSync, mkdirSync, existsSync, statSync, renameSync, copyFileSync, rmSync, constants } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { loadConfig, saveConfig, TORA_DIR } from '../config.js';
import { JOURNAL_VERSION, assertWritableSession, readSessionSnapshot, projectSessionEvents, readSessionEvents, sessionEventPath } from './session-events.js';
import { clearSessionToolOutputs, copySessionToolOutputs, deleteSessionToolOutputs } from './tool-outputs.js';
import { LEGACY_AGENT_NAME, PREVIOUS_AGENT_NAME } from '../legacy-migration.js';
import { listTeams } from './team-store.js';
import { addTemporarySession, isTemporarySessionId, readTemporarySession, removeTemporarySession, temporaryPermissionMode, temporarySessionId, temporarySessionIds, temporarySnapshots, writeTemporarySession } from './temporary-sessions.js';
// 规则里的工具名必须归一化到 PascalCase，否则 decidePermission 查表时
// 对不上（用户从 UI 存 "bash"，agent 里问的是 "Bash"）。builtin.js 不反向
// 依赖 asapi，不存在循环引用。
import { canonicalToolName } from '../tools/builtin.js';
import { CHECKPOINTS_DIR, clearCheckpoints } from '../tools/checkpoint.js';
import { dropSessionCopies } from '../harness/isolated-workspace.js';
import { clearRunLogs, deleteTrace } from '../harness/run-log.js';
import { projectKeyOf } from './memory.js';
import { dropAllJobs, dropSessionJobs } from '../tools/background.js';
import { clearExcept } from './clear-except.js';
import { matchSnippet, normalizeSearchText, searchTerms } from '../search-text.js';
import { maskSecrets } from '../secret-text.js';

export const ASAPI_DIR = join(TORA_DIR, 'asapi');
const AGENTS_PATH = join(ASAPI_DIR, 'agents.json');
// Agent 角色功能已移除：用户自建的角色迁出到这里留档，旧会话改挂到内置 Covey。
const RETIRED_ROLES_PATH = join(ASAPI_DIR, 'agents-retired-roles.json');
const CREDS_PATH = join(ASAPI_DIR, 'credentials.json');
const SESSIONS_DIR = join(ASAPI_DIR, 'sessions');
/** 已下线的多模型议会留下的记录，见 council-history.js。 */
export const COUNCILS_DIR = join(ASAPI_DIR, 'councils');
export const councilSessionId = id => `council-${id}`;
const FORK_SNAPSHOTS_DIR = join(ASAPI_DIR, 'fork-snapshots');
const RECENTS_PATH = join(ASAPI_DIR, 'workspace-recents.json');
const SKILLS_PATH = join(ASAPI_DIR, 'skills.json');

// ---------- 最近工作目录（工作目录选择器「最近」列表） ----------
const RECENTS_MAX = 8;

/** 记录一次工作目录使用（去重置顶，最多保留 RECENTS_MAX 条）。 */
export function addWorkspaceRecent(dir) {
  if (!dir || typeof dir !== 'string') return;
  const list = listWorkspaceRecents();
  const next = [dir, ...list.filter((d) => d !== dir)].slice(0, RECENTS_MAX);
  writeJson(RECENTS_PATH, next);
}

/** 最近工作目录，最新在前。 */
export function listWorkspaceRecents() {
  const list = readJson(RECENTS_PATH, []);
  return Array.isArray(list) ? list.filter((d) => typeof d === 'string') : [];
}

const now = () => new Date().toISOString();
export const uid = () => randomUUID();

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // 损坏 ≠ 不存在：静默当"首次使用"重建会把用户数据直接覆盖丢失
    // （Agent 不存在事故）。隔离留证，人工还有恢复机会。
    try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* 隔离失败时只能重建 */ }
    console.warn(`[store] ${basename(path)} 解析失败，已隔离为 *.corrupt-* 以便人工恢复`);
    return fallback;
  }
}
function writeJson(path, data) {
  mkdirSync(ASAPI_DIR, { recursive: true });
  // 原子写：先落临时文件再 rename，进程崩溃/强退不会把 JSON 截成半截
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, path);
}

// ---------- Agents ----------
function defaultAgent() {
  return {
    id: uid(), created_at: now(), updated_at: now(), user_id: 'local',
    editable: false, builtin: 'covey', role_version: 2,
    data: {
      name: 'Covey', chat_model_config: null, system_prompt: '',
      context_config: { trigger_ratio: 0.8, reserve_ratio: 0.2, tool_result_limit: 6000 },
      react_config: { max_iters: 40, stop_on_reject: true },
      review_config: { enabled: false, max_rounds: 1, min_tool_calls: 1, only_after_mutation: true },
      invite_config: { invitable: false, invite_description: null },
    },
  };
}

/** 团队 worker 是内部 Agent（origin: 'team'，或旧数据里出现在 teams.json 的成员中），不是用户角色。 */
function teamMemberIds() {
  const ids = new Set();
  try { for (const team of listTeams().teams || []) for (const id of team.member_ids || []) ids.add(id); } catch { /* 团队数据不可读时不迁移任何角色 */ return null; }
  return ids;
}

let retiredIds = null;
function retiredAgentIds() {
  if (!retiredIds) {
    const list = readJson(RETIRED_ROLES_PATH, []);
    retiredIds = new Set(Array.isArray(list) ? list.map(agent => agent?.id).filter(Boolean) : []);
  }
  return retiredIds;
}

/** 把用户自建角色迁出 agents.json（留档到 agents-retired-roles.json，不删除数据）。 */
function retireUserRoles(agents) {
  const members = teamMemberIds();
  if (!members) return false;
  const retired = agents.filter(agent => agent.builtin !== 'covey' && !agent.origin && !members.has(agent.id));
  if (!retired.length) return false;
  const archive = readJson(RETIRED_ROLES_PATH, []);
  const known = new Set((Array.isArray(archive) ? archive : []).map(agent => agent?.id));
  const next = [...(Array.isArray(archive) ? archive : []), ...retired.filter(agent => !known.has(agent.id)).map(agent => ({ ...agent, retired_at: now() }))];
  writeJson(RETIRED_ROLES_PATH, next);
  retiredIds = null;
  for (const agent of retired) agents.splice(agents.indexOf(agent), 1);
  return true;
}

export function listAgents() {
  let agents = readJson(AGENTS_PATH, null);
  let migrated = false;
  if (!agents?.length) {
    agents = [defaultAgent()];
    migrated = true;
  }
  if (!agents.some(agent => agent.builtin === 'covey')) {
    const first = agents[0];
    // 旧版无来源标记，仅迁移未定制的预置角色，避免锁定同名自建角色。
    if (first.user_id === 'local' && ['Corey', 'Covey', LEGACY_AGENT_NAME, PREVIOUS_AGENT_NAME, 'Tora'].includes(first.data?.name)
      && !first.data.system_prompt && !first.data.personality && !first.data.avatar) {
      first.builtin = 'covey';
      first.data.name = 'Covey';
      first.editable = false;
      first.updated_at = now();
    } else agents.unshift(defaultAgent());
    migrated = true;
  }
  if (retireUserRoles(agents)) migrated = true;
  for (const agent of agents) {
    if (agent.builtin === 'covey' && (agent.editable !== false || agent.data.name !== 'Covey')) {
      agent.editable = false;
      agent.data.name = 'Covey';
      migrated = true;
    }
    if (typeof agent.data.name !== 'string' || !agent.data.name.trim()) {
      agent.data.name = 'Agent';
      migrated = true;
    }
    if (agent.data.system_prompt !== undefined && typeof agent.data.system_prompt !== 'string') {
      agent.data.system_prompt = '';
      migrated = true;
    }
    // 角色头像与性格设定随角色功能一起移除。
    for (const key of ['avatar', 'personality']) {
      if (key in agent.data) { delete agent.data[key]; migrated = true; }
    }
    if (agent.role_version !== 2) {
      agent.role_version = 2;
      migrated = true;
    }
    if (!agent.data.review_config) {
      agent.data.review_config = { enabled: false, max_rounds: 1, min_tool_calls: 1, only_after_mutation: true };
      migrated = true;
    }
  }
  const builtinIndex = agents.findIndex(agent => agent.builtin === 'covey');
  if (builtinIndex > 0) {
    agents.unshift(...agents.splice(builtinIndex, 1));
    migrated = true;
  }
  if (migrated) writeJson(AGENTS_PATH, agents);
  return agents;
}

/** 已移除角色的 id 映射到内置 Covey；其它 id 原样返回。 */
export function canonicalAgentId(id) {
  if (!id || !retiredAgentIds().has(id)) return id;
  return listAgents().find(agent => agent.builtin === 'covey')?.id || id;
}

export function getAgent(id) {
  const agents = listAgents();
  return agents.find((a) => a.id === id) || (retiredAgentIds().has(id) ? agents.find(a => a.builtin === 'covey') : null) || null;
}

/** 内部 Agent（目前只有团队 worker）；用户不能再创建角色。 */
export function createAgent(data) {
  const agents = listAgents();
  const agent = {
    id: uid(), created_at: now(), updated_at: now(), user_id: 'local', editable: false, role_version: 2,
    origin: data.origin === 'team' ? 'team' : 'internal',
    data: {
      name: data.name || 'Agent',
      chat_model_config: data.chat_model_config ? structuredClone(data.chat_model_config) : null,
      system_prompt: data.system_prompt || '',
      context_config: { trigger_ratio: 0.8, reserve_ratio: 0.2, tool_result_limit: 6000, ...(data.context_config || {}) },
      react_config: { max_iters: 40, stop_on_reject: true, ...(data.react_config || {}) },
      review_config: { enabled: false, max_rounds: 1, min_tool_calls: 1, only_after_mutation: true, ...(data.review_config || {}) },
      invite_config: { invitable: false, invite_description: null, ...(data.invite_config || {}) }
    }
  };
  agents.push(agent);
  writeJson(AGENTS_PATH, agents);
  return agent;
}

// ---------- Credentials（自接入模型：openai_compatible = base_url + api_key）----------
export function listCredentials() {
  return readJson(CREDS_PATH, []);
}

export function createCredential(data) {
  const creds = listCredentials();
  const cred = { id: uid(), created_at: now(), updated_at: now(), user_id: 'local', editable: true, data };
  creds.push(cred);
  writeJson(CREDS_PATH, creds);
  return cred;
}

export function updateCredential(id, data) {
  const creds = listCredentials();
  const i = creds.findIndex((c) => c.id === id);
  if (i < 0) return null;
  creds[i] = { ...creds[i], data: { ...creds[i].data, ...data }, updated_at: now() };
  writeJson(CREDS_PATH, creds);
  return creds[i];
}

export function deleteCredential(id) {
  writeJson(CREDS_PATH, listCredentials().filter((c) => c.id !== id));
  return true;
}

export function getCredential(id) {
  return listCredentials().find((c) => c.id === id) || null;
}

// ---------- Skills（用户已安装的技能库，install 时落盘 SKILL.md）----------
/**
 * SkillView 结构与前端 types.ts 严格对齐：
 *   id, name, enabled, display_name, description, tags, author, icon_url, url,
 *   hub_id, card_id, version, markdown（仅 detail 时设置）
 *
 * markdown 不与 enabled / display_name 等轻量字段混在同一文件 ——
 * 若「详情懒加载」之后引入缓存层，可只写 detail.json；当下落到同一文件
 * 以减少读写。读者用 listSkills() 不返回 markdown，命中一个 null 字段的代价
 * 可忽略（i18n / 列表行不读它）。
 */
function readSkillsDb() {
  const db = readJson(SKILLS_PATH, null);
  if (!db || typeof db !== 'object') return { skills: [] };
  if (!Array.isArray(db.skills)) return { skills: [] };
  return db;
}
function writeSkillsDb(db) {
  writeJson(SKILLS_PATH, db);
}

/** 用 (hub_id + card_id) 查重；同名 name 冲突返回 null 留给上层决定。 */
export function findSkillByCardId(hubId, cardId) {
  return readSkillsDb().skills.find((s) => s.hub_id === hubId && s.card_id === cardId) || null;
}

/** List all installed skills. Returns SkillView[] — markdown stripped for size. */
export function listSkills() {
  return readSkillsDb().skills.map(({ markdown, ...view }) => view);
}

export function getSkill(id) {
  return readSkillsDb().skills.find((s) => s.id === id) || null;
}

export function setSkillEnabled(id, enabled) {
  const db = readSkillsDb();
  const skill = db.skills.find(row => row.id === id);
  if (!skill) return null;
  if ((skill.enabled !== false) !== enabled) {
    skill.enabled = enabled;
    writeSkillsDb(db);
  }
  const { markdown, ...view } = skill;
  return { ...view, enabled };
}

function requireUniqueSkillName(db, name) {
  const conflict = db.skills.find(skill => skill.name === name);
  if (!conflict) return;
  const err = new Error('name conflict');
  err.code = 'NAME_CONFLICT';
  err.existing = conflict;
  throw err;
}

/**
 * Install 落盘：把 hub card 转成 SkillView，自动拉一次 detail 拿 markdown（best-effort）。
 * 失败：name 冲突 → 抛 'NAME_CONFLICT'；其他 → 'CONFLICT'。
 *
 * @returns {{ created: boolean, skill: SkillView & { markdown?: string|null } }}
 */
export async function installSkill({ hub_id, card_id, name, display_name, description, description_zh, tags, author, icon_url, url, version, license, origin, other_files, fetchMarkdown }) {
  const desiredName = name || card_id || 'skill';
  requireUniqueSkillName(readSkillsDb(), desiredName);

  let markdown = null;
  if (typeof fetchMarkdown === 'function') {
    try { markdown = await fetchMarkdown(); } catch { /* markdown 拉不到不阻塞安装 */ }
  }

  const db = readSkillsDb();
  requireUniqueSkillName(db, desiredName);

  const skill = {
    id: uid(),
    name: desiredName,
    enabled: true,
    display_name: display_name || desiredName,
    description: description || '',
    description_zh: description_zh || null,
    tags: Array.isArray(tags) ? tags.slice(0, 8) : [],
    author: author || null,
    icon_url: icon_url || null,
    url: url || null,
    hub_id,
    card_id,
    version: version || null,
    license: license || null,
    // 同一份技能可能出现在两个来源里；origin 相同就是同一份。
    origin: origin || null,
    // 只装 SKILL.md；这里记下没有装的附带文件（脚本、参考资料）的名称。
    other_files: Array.isArray(other_files) ? other_files.slice(0, 100) : [],
    installed_at: now(),
    markdown,
  };
  db.skills.push(skill);
  writeSkillsDb(db);
  return skill;
}

export function deleteSkill(id) {
  const db = readSkillsDb();
  const before = db.skills.length;
  db.skills = db.skills.filter((s) => s.id !== id);
  if (db.skills.length === before) return false;
  writeSkillsDb(db);
  return true;
}

/**
 * 把已安装 skill 的 markdown 缓存兜底：上层拿到 list 但又要 SKILL.md 时调它。
 * 若已有 markdown 直接返回；若网络不可达返回现有库的（可能为 null）。
 */
export async function loadSkillMarkdown(id, fetcher) {
  const skill = getSkill(id);
  if (!skill) return null;
  if (skill.markdown) return skill.markdown;
  if (typeof fetcher !== 'function') return null;
  try {
    const md = await fetcher();
    const db = readSkillsDb();
    const i = db.skills.findIndex(row => row.id === id);
    if (i < 0) return null;
    if (db.skills[i].markdown) return db.skills[i].markdown;
    if (typeof md === 'string' && md.length > 0) {
      db.skills[i] = { ...db.skills[i], markdown: md };
      writeSkillsDb(db);
    }
    return md;
  } catch {
    return null;
  }
}

/**
 * 本地导入技能：把磁盘上的一个技能文件夹（含 SKILL.md）收进技能库。
 *
 * 路径来自用户在原生对话框里亲手选的目录（Electron 壳层桥），与
 * lspServers 同级信任。SKILL.md 的 YAML frontmatter 做轻量解析
 * （name / display_name / description / version / tags，够用即可，
 * 不引入 yaml 依赖 —— core 零依赖纪律）。
 *
 * 失败：目录不存在 / 没有 SKILL.md / name 冲突，都抛带 code 的 Error。
 */
export function importSkillFromLocal({ path } = {}) {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    const err = new Error('需要本地文件夹的绝对路径');
    err.code = 'INVALID_PATH';
    throw err;
  }
  const root = resolve(path);
  let stat;
  try { stat = statSync(root); } catch {
    const err = new Error(`目录不存在：${root}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  if (!stat.isDirectory()) {
    const err = new Error(`不是一个文件夹：${root}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  const mdPath = join(root, 'SKILL.md');
  if (!existsSync(mdPath)) {
    const err = new Error('文件夹里没有 SKILL.md —— 这不是有效的技能目录');
    err.code = 'NO_SKILL_MD';
    throw err;
  }
  const raw = readFileSync(mdPath, 'utf8').slice(0, 200_000);

  // 轻量 frontmatter：只认 "---" 围栏里 key: value 的扁平行
  const fm = {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (m) {
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.+?)\s*$/.exec(line);
      if (kv) fm[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '');
    }
  }

  const base = basename(root);
  const rawName = (fm.name || base).trim().replace(/\s+/g, '-');
  const name = rawName.replace(/[^\w.-]/g, '-').slice(0, 64) || base;
  const db = readSkillsDb();
  requireUniqueSkillName(db, name);

  const tags = (fm.tags ? String(fm.tags).split(/[,，\s]+/).filter(Boolean) : []).slice(0, 8);
  const skill = {
    id: uid(),
    name,
    enabled: true,
    display_name: fm.display_name || fm.name || base,
    description: fm.description || '',
    description_zh: null,
    tags: tags.length ? tags : ['local'],
    author: fm.author || null,
    icon_url: null,
    url: null,
    hub_id: 'local',
    card_id: base,
    version: fm.version || null,
    installed_at: now(),
    markdown: raw,
  };
  db.skills.push(skill);
  writeSkillsDb(db);
  const { markdown, ...view } = skill;
  return view;
}

/** 测试用：清空技能库。 */
export function resetSkills() {
  writeJson(SKILLS_PATH, { skills: [] });
  return { skills_cleared: true };
}

// ---------- Sessions ----------
function sessionPath(id) {
  if (!/^[\w-]+$/.test(id)) throw new Error('非法会话 ID');
  return join(SESSIONS_DIR, `${id}.json`);
}

function forkSnapshotPath(sessionId, replyId) {
  sessionPath(sessionId); // 与会话文件共用 ID 校验
  if (!/^[\w-]+$/.test(replyId)) throw new Error('非法回复 ID');
  return join(FORK_SNAPSHOTS_DIR, sessionId, `${replyId}.json.gz`);
}

/** 完成一轮后保存真实模型上下文与任务状态；压缩历史不再破坏旧轮次的分支边界。 */
export function saveForkSnapshot(session, replyId) {
  const data = gzipSync(JSON.stringify({ internal: session.internal, state: session.state, config: session.config }));
  if (isTemporarySessionId(session.id)) { temporarySnapshots(session.id)?.set(replyId, data); return; }
  const target = forkSnapshotPath(session.id, replyId);
  mkdirSync(join(FORK_SNAPSHOTS_DIR, session.id), { recursive: true, mode: 0o700 });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, target);
  } catch (error) { rmSync(temp, { force: true }); throw error; }
}

export function loadForkSnapshot(sessionId, replyId) {
  try {
    const data = isTemporarySessionId(sessionId) ? temporarySnapshots(sessionId)?.get(replyId) : readFileSync(forkSnapshotPath(sessionId, replyId));
    return data ? JSON.parse(gunzipSync(data).toString('utf8')) : null;
  }
  catch { return null; }
}

export function defaultModelConfig(cfg) {
  return {
    type: 'openai_compatible',
    credential_id: '', // 空 = 直接用 ~/.tora/config.json（CLI 同源配置）
    model: cfg.model,
    parameters: {}
  };
}

export function createSessionRecord({ temporary = false, ...options }) {
  if (temporary) {
    const record = buildSessionRecord({ ...options, id: temporarySessionId() });
    record.config.temporary = true;
    record.config.naming = { auto: false };
    addTemporarySession(record);
    return record;
  }
  const record = buildSessionRecord(options);
  mkdirSync(SESSIONS_DIR, { recursive: true });
  writeJson(sessionPath(record.id), record);
  return record;
}

/** 只组装记录，不落盘。 */
export function buildSessionRecord({ id = uid(), agent_id, chat_model_config, fallback_chat_model_config, coveyCfg, workspace_id, cwd, origin, team_id }) {
  const t = now();
  return {
    id, created_at: t, updated_at: t, user_id: 'local',
    agent_id,
    origin: origin || { type: 'user' },
    team_id: team_id || null,
    config: {
      name: '',
      naming: { auto: true },
      chat_model_config: structuredClone(chat_model_config || getAgent(agent_id)?.data.chat_model_config || defaultModelConfig(coveyCfg)),
      fallback_chat_model_config: fallback_chat_model_config || null,
      tts_model_config: null,
      knowledge_config: null,
      workspace_id: workspace_id || 'default',
      cwd: cwd || null,
    },
    // 权限模式默认 default（写/执行会弹确认卡片）。
    // 之所以历史上是 bypass：当初 HITL 还没落地，default 会被当成 deny 用，
    // 于是干脆默认放行。现在确认卡片链路已经打通，default 才是合理默认值
    // —— 用户在模式选择器里随时可以放宽到 accept_edits / bypass。
    state: { permission_mode: 'default' },
    // covey 内部：OpenAI 格式消息（供 runAgent），display 为 agentscope Msg[]
    internal: [],
    display: []
  };
}

export const sessionExists = id => existsSync(sessionPath(id));

export function listSessionRecords() {
  if (!existsSync(SESSIONS_DIR)) return [];
  return readdirSync(SESSIONS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => loadSessionRecord(f.slice(0, -'.json'.length)))
    .filter(Boolean)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
}

function replayJournal(record) {
  const { events, legacyOffset, v2Offset } = readSessionEvents(record.id, record);
  if (events.length) {
    // Keep the compatibility snapshot intact if a later event in this tail
    // is unsupported or belongs to another history.
    const draft = { ...record, display: record.display?.slice(), internal: record.internal?.slice() };
    projectSessionEvents(draft, events);
    Object.assign(record, draft);
  }
  record.__journal_offset = legacyOffset;
  record.__journal_v2_offset = v2Offset;
  if (v2Offset) record.__journal_version = JOURNAL_VERSION;
}

export function loadSessionRecord(id) {
  if (isTemporarySessionId(id)) return readTemporarySession(id);
  const p = sessionPath(id);
  if (!existsSync(p)) return null;
  let record;
  try {
    record = readSessionSnapshot(p);
  } catch { return null; }
  if (record?.agent_id && retiredAgentIds().has(record.agent_id)) record.agent_id = canonicalAgentId(record.agent_id);
  try {
    replayJournal(record);
    return record;
  } catch (error) {
    if (error.code !== 'SESSION_JOURNAL_CORRUPT') {
      Object.defineProperty(record, '__journal_readonly', { value: error });
    }
    console.warn(`[store] 会话 ${id} 事件日志读取失败，使用 JSON 快照: ${error?.message || error}`);
    return record;
  }
}

/** Permission updates write the JSON snapshot atomically. Transcript events do not change state. */
export function createSessionPermissionReader(id) {
  if (isTemporarySessionId(id)) return () => temporaryPermissionMode(id);
  const path = sessionPath(id);
  let revision = null;
  let mode = 'default';
  return () => {
    try {
      const stat = statSync(path, { bigint: true });
      const current = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
      if (current !== revision) {
        const { state } = JSON.parse(readFileSync(path, 'utf8'));
        mode = state?.permission_mode ?? state?.permission_context?.mode ?? 'default';
        revision = current;
      }
      return mode;
    } catch {
      revision = null;
      mode = 'default';
      return mode;
    }
  };
}

export function saveSessionRecord(record, { touch = true } = {}) {
  if (isTemporarySessionId(record.id)) {
    if (touch) record.updated_at = now();
    writeTemporarySession(record);
    return record;
  }
  assertWritableSession(record.id, record);
  try {
    replayJournal(record);
  } catch (error) {
    if (error.code !== 'SESSION_JOURNAL_CORRUPT') throw error;
    // Keep the damaged log for manual recovery, then let the intact JSON
    // snapshot become the new baseline instead of making the session unwritable.
    const path = error.path;
    const backup = `${path}.corrupt-${Date.now()}`;
    if (existsSync(path)) renameSync(path, backup);
    if (path === sessionEventPath(record.id, 1)) record.__journal_offset = 0;
    else record.__journal_v2_offset = 0;
    console.warn(`[store] 会话 ${record.id} 事件日志损坏，已隔离为 ${basename(backup)}: ${error?.message || error}`);
  }
  // Metadata-only edits (pinning) must not move a conversation in the recency order.
  if (touch || !record.updated_at) record.updated_at = now();
  writeJson(sessionPath(record.id), record);
  return record;
}

export function deleteSession(id) {
  void dropSessionJobs(id); // commands it left running, and their output
  if (isTemporarySessionId(id)) { removeTemporarySession(id); return true; }
  const p = sessionPath(id);
  if (existsSync(p)) unlinkSync(p);
  for (const version of [1, JOURNAL_VERSION]) {
    const journal = sessionEventPath(id, version);
    if (existsSync(journal)) unlinkSync(journal);
  }
  rmSync(join(FORK_SNAPSHOTS_DIR, id), { recursive: true, force: true });
  deleteSessionToolOutputs(id);
  // 检查点里是用户文件的副本，不能比对话留得更久。
  clearCheckpoints(id);
  deleteTrace(id);
  dropSessionCopies(id);
  // 旧议会记录生成的对话：原文件一并删除，否则下次启动又会生成。
  const council = id.startsWith(councilSessionId('')) && id.slice(councilSessionId('').length);
  if (council) rmSync(join(COUNCILS_DIR, `${council}.json`), { force: true });
  return true;
}

// ---------- 会话检索 / 分支 / 导出 ----------
//
// 会话原本是 ~/.tora/asapi/sessions/*.json 平铺文件：没有索引、不能搜索、
// 不能从某一轮 fork 重来。这里补上最小可用的三件事（零依赖，直接扫目录；
// 单个用户几十~几百个会话的量级下，扫描比维护索引更省事也更不容易不一致）。

// 全文搜索用内存索引：每个会话缓存一份「标题 + 每条可见消息」的规范化文本，
// 以会话文件和事件日志的 mtime/size 作为签名，变了才重读。这样搜索只需
// readdir + stat，几千个会话也不必每次解析全部 JSON。索引不落盘、不会与
// 会话文件不一致；进程重启后第一次搜索时重建。
const searchIndex = new Map();

const messageTextOf = (message) => (Array.isArray(message.content)
  ? message.content.filter((b) => (b?.type === 'text' || b?.type === 'steer') && typeof b.text === 'string').map((b) => b.text).join('\n')
  : String(message.content ?? ''));

function sessionFileSignature(id) {
  const parts = [];
  for (const path of [sessionPath(id), sessionEventPath(id, 1), sessionEventPath(id, JOURNAL_VERSION)]) {
    try { const st = statSync(path); parts.push(`${st.mtimeMs}:${st.size}`); } catch { parts.push('-'); }
  }
  return parts.join('|');
}

function indexedSession(id) {
  const signature = sessionFileSignature(id);
  const cached = searchIndex.get(id);
  if (cached?.signature === signature) return cached;
  const rec = loadSessionRecord(id);
  if (!rec) { searchIndex.delete(id); return null; }
  const messages = (rec.display || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => { const text = messageTextOf(m); return { id: m.id, text, norm: normalizeSearchText(text) }; })
    .filter((m) => m.text.trim());
  const entry = {
    signature,
    id: rec.id,
    agent_id: rec.agent_id,
    name: rec.config?.name || '',
    nameNorm: normalizeSearchText(rec.config?.name || ''),
    updated_at: rec.updated_at,
    message_count: (rec.display || []).length,
    messages,
  };
  searchIndex.set(id, entry);
  return entry;
}

/** 测试用：清空内存索引。 */
export function resetSessionSearchIndex() { searchIndex.clear(); }

/**
 * 全文搜索会话标题和可见消息（规则见 ../search-text.js：NFKC、大小写、空白折叠，
 * 多个词按 AND；中日文无需空格）。每个会话返回一处命中：
 * message_id 是包含最多关键词的最新一条消息，snippet 取自它。
 * @param {string} q
 * @param {{agent_id?:string, limit?:number}} [opts]
 */
export function searchSessions(q, { agent_id, limit = 50 } = {}) {
  const terms = searchTerms(q);
  if (!terms.length) return [];
  const ids = existsSync(SESSIONS_DIR)
    ? readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length))
    : [];
  const live = new Set(ids);
  for (const id of searchIndex.keys()) if (!live.has(id)) searchIndex.delete(id);
  const out = [];
  for (const id of ids) {
    const entry = indexedSession(id);
    if (!entry || (agent_id && entry.agent_id !== agent_id)) continue;
    const covered = new Set(terms.filter((t) => entry.nameNorm.includes(t)));
    let best = null;
    let bestScore = 0;
    let matchCount = 0;
    for (let i = entry.messages.length - 1; i >= 0; i--) {
      const message = entry.messages[i];
      const found = terms.filter((t) => message.norm.includes(t));
      if (!found.length) continue;
      matchCount += 1;
      for (const t of found) covered.add(t);
      if (found.length > bestScore) { best = message; bestScore = found.length; }
    }
    if (covered.size < terms.length) continue;
    out.push({
      id: entry.id,
      agent_id: entry.agent_id,
      name: entry.name || '(未命名)',
      updated_at: entry.updated_at,
      message_count: entry.message_count,
      message_id: best?.id ?? null,
      match_count: matchCount,
      title_match: terms.some((t) => entry.nameNorm.includes(t)),
      // 先遮盖再截取：截断之后的半截密钥就认不出来了。
      snippet: best ? matchSnippet(maskSecrets(best.text), terms) : '',
    });
  }
  return out.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, limit);
}

/**
 * 从某一轮 fork 出新会话。
 * @param {string} id 源会话
 * @param {{upto?:number, name?:string}} [opts]
 *   upto = 保留 display 的前 N 条消息（一个"轮"≈ user + assistant 两条）。
 *          缺省 = 原样全量复制（等于"另存为"）。
 * @returns {{id:string}|null}
 */
export function forkSession(id, { upto, name } = {}) {
  const src = loadSessionRecord(id);
  if (!src) return null;
  // 分支会写进历史。
  if (src.config?.temporary) return { error: '临时对话不能创建分支' };
  if (src.__journal_readonly) return { error: src.__journal_readonly.message };
  const display = Array.isArray(src.display) ? src.display : [];
  const internal = Array.isArray(src.internal) ? src.internal : [];
  const keep = Number.isFinite(upto) ? Math.max(0, Math.min(Math.floor(upto), display.length)) : display.length;

  let snapshot = null;
  if (keep < display.length) {
    if (keep > 0 && display[keep - 1]?.role !== 'assistant') {
      return { error: '只能从已完成的助手回复处分支，请选中该轮回复。' };
    }
    snapshot = keep === 0 ? { internal: [], state: { permission_mode: 'default' } }
      : loadForkSnapshot(id, display[keep - 1].id);
    if (!snapshot || !Array.isArray(snapshot.internal)) {
      return { error: '该历史轮次没有精确上下文快照，无法安全地从此处创建分支。' };
    }
  }

  return writeFork(src, {
    display: display.slice(0, keep),
    internal: snapshot?.internal ?? internal,
    state: snapshot?.state ?? src.state,
    cwd: (snapshot?.config ?? src.config)?.cwd,
    name,
  });
}

/**
 * 把一段历史写成新会话。会话设置（模式、模型、知识库等）沿用原会话当前的值；
 * 权限也以原会话当前为准，历史快照里更宽的权限不会随分支复活。原会话只读不写。
 */
export function writeFork(src, { display, internal, state, cwd, name, branchFrom }) {
  // 分支、编辑和从更早的提问重新生成都会写进历史。
  if (isTemporarySessionId(src.id)) return { error: '临时对话不能创建分支' };
  const record = createSessionRecord({ agent_id: src.agent_id, coveyCfg: loadConfig() });
  // 「本次对话内都允许」只属于原来的对话
  if (state) { const { permission_rules: _rules, ...rest } = state; state = rest; }
  // 分支是普通对话：项目的线程只有一份状态和一份文件夹副本。
  const { pinned_at: _pinned, brief: _brief, branch_from: _origin, project, ...config } = structuredClone(src.config ?? {});
  record.config = {
    ...record.config, ...config,
    cwd: project ? project.folder ?? null : cwd || null,
    name: name || `${src.config?.name || '会话'}（分支）`,
    naming: { auto: false },
    ...(branchFrom ? { branch_from: branchFrom } : {}),
  };
  record.state = { ...structuredClone(state ?? {}) };
  for (const key of ['permission_mode', 'permission_context']) {
    if (src.state?.[key] !== undefined) record.state[key] = structuredClone(src.state[key]);
    else delete record.state[key];
  }
  record.state.permission_mode ??= 'default';
  record.display = structuredClone(display);
  record.internal = structuredClone(internal);
  try {
    saveSessionRecord(record);
    const references = new Set(record.internal.map(message => message.tool_metadata?.tool_output_id).filter(Boolean));
    for (const message of record.display) {
      for (const block of message.content ?? []) {
        if (block.type === 'tool_result' && block.metadata?.tool_output_id) references.add(block.metadata.tool_output_id);
      }
    }
    copySessionToolOutputs(src.id, record.id, references);
    for (const message of record.display) {
      if (message.role !== 'assistant' || !message.id) continue;
      const source = forkSnapshotPath(src.id, message.id);
      if (!existsSync(source)) continue;
      const target = forkSnapshotPath(record.id, message.id);
      mkdirSync(join(FORK_SNAPSHOTS_DIR, record.id), { recursive: true, mode: 0o700 });
      // 每轮一份完整上下文；写时复制让很长的对话分支时几乎不占新空间。
      copyFileSync(source, target, constants.COPYFILE_FICLONE);
    }
  } catch (error) {
    deleteSession(record.id);
    return { error: `复制分支快照失败：${error?.message || String(error)}` };
  }
  return { id: record.id, name: record.config.name, messages: record.display.length };
}

/** 导出会话为 markdown 或 json */
export function exportSession(id, format = 'md') {
  const rec = loadSessionRecord(id);
  if (!rec) return null;
  if (format === 'json') return { format: 'json', body: JSON.stringify(rec, null, 2) };
  const lines = [
    `# ${rec.config?.name || '会话'}`,
    '',
    `- 会话 ID: \`${rec.id}\``,
    `- 创建: ${rec.created_at}`,
    `- 更新: ${rec.updated_at}`,
    `- 工作目录: ${rec.config?.cwd || '(未设置)'}`,
    `- 权限模式: ${rec.state?.permission_mode || rec.state?.permission_context?.mode || '(默认)'}`,
    '',
    '---',
    ''
  ];
  for (const m of rec.display || []) {
    const who = m.role === 'user' ? '## 用户' : '## 助手';
    lines.push(who, '');
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === 'text') lines.push(b.text, '');
      else if (b.type === 'steer') lines.push(`> 用户补充：${String(b.text).replace(/\n/g, '\n> ')}`, '');
      else if (b.type === 'tool_call') lines.push('```tool_call', `${b.name} ${b.input || ''}`.slice(0, 2000), '```', '');
      else if (b.type === 'tool_result') {
        const t = Array.isArray(b.output)
          ? b.output.filter((o) => o.type === 'text').map((o) => o.text).join('\n')
          : String(b.output ?? '');
        lines.push(`<details><summary>工具结果 ${b.name || ''} (${b.state})</summary>`, '', '```', t.slice(0, 4000), '```', '', '</details>', '');
      }
    }
  }
  return { format: 'md', body: lines.join('\n') };
}

// ---------- 权限规则（允许清单）----------
// ConfirmCard 的 suggested_rules 结构 → 落盘到 ~/.tora/config.json 的
// permissionRules，由 agent.js 的 decidePermission 查表。这样"这条命令以后
// 都别问我"才是真的持久有效，而不是只在当前这一轮的内存里。

export function listPermissionRules() {
  const list = loadConfig().permissionRules;
  return Array.isArray(list) ? list : [];
}

export function addPermissionRule(rule) {
  if (!rule || typeof rule !== 'object' || !rule.tool_name) return null;
  const clean = {
    tool_name: canonicalToolName(rule.tool_name),
    rule_content: rule.rule_content == null ? null : String(rule.rule_content),
    behavior: ['allow', 'deny', 'ask'].includes(rule.behavior) ? rule.behavior : 'allow',
    source: rule.source || 'userSettings'
  };
  if (!clean.tool_name) return null;
  const list = listPermissionRules();
  const dup = list.findIndex((r) => r.tool_name === clean.tool_name
    && (r.rule_content ?? null) === clean.rule_content && r.behavior === clean.behavior);
  if (dup >= 0) return list[dup];
  list.push(clean);
  saveConfig({ permissionRules: list });
  return clean;
}

const MAX_SESSION_RULES = 200;
/**
 * 记住用户在确认卡上选的「以后都允许」，范围以卡片上写的为准：
 *  - session（默认）：只在这个对话里有效，随对话一起删除；
 *  - project：在这个文件夹里的所有对话有效；
 *  - always：处处有效。电脑控制的「始终允许某个应用」属于这一类。
 * @returns {boolean} 是否改了全局规则
 */
export function rememberPermissionRule(rule, { sessionId, cwd = null }) {
  const scope = ['session', 'project', 'always'].includes(rule.scope) ? rule.scope
    : rule.tool_name === 'Computer' && String(rule.rule_content ?? '').startsWith('app:') ? 'always' : 'session';
  const { scope: _scope, ...plain } = rule;
  if (scope === 'session' || (scope === 'project' && !cwd)) {
    const record = loadSessionRecord(sessionId);
    if (!record) return false;
    const kept = sessionPermissionRules(record);
    if (kept.some((r) => sameRule(r, plain))) return false;
    record.state = { ...(record.state ?? {}), permission_rules: [...kept, plain].slice(-MAX_SESSION_RULES) };
    saveSessionRecord(record);
    return false;
  }
  const next = scope === 'project' ? { ...plain, cwd: projectKeyOf(cwd) } : plain;
  const list = listPermissionRules();
  if (!list.some((r) => sameRule(r, next))) saveConfig({ permissionRules: [...list, next] });
  return true;
}

const sameRule = (a, b) => a.tool_name === b.tool_name && (a.rule_content ?? null) === (b.rule_content ?? null) && a.behavior === b.behavior && (a.cwd ?? null) === (b.cwd ?? null);

export const sessionPermissionRules = (record) => (Array.isArray(record?.state?.permission_rules) ? record.state.permission_rules : []);

/** 按下标或精确匹配删除规则 */
export function deletePermissionRule({ index, rule }) {
  const list = listPermissionRules();
  let idx = -1;
  if (Number.isFinite(index)) idx = index;
  else if (rule) {
    const want = canonicalToolName(rule.tool_name);
    idx = list.findIndex((r) => r.tool_name === want
      && (r.rule_content ?? null) === (rule.rule_content ?? null)
      && r.behavior === (rule.behavior || 'allow'));
  }
  if (idx < 0 || idx >= list.length) return false;
  list.splice(idx, 1);
  saveConfig({ permissionRules: list });
  return true;
}

export function clearPermissionRules() {
  saveConfig({ permissionRules: [] });
  return true;
}

/**
 * 清空全部对话及其附带记录，供设置窗口的「清空所有会话」使用。
 * 只删对话：技能、凭证、模型、Agent 和设置都不动。
 * 一处失败不影响其他；complete 为 false 时调用方必须告诉用户。
 * @returns {{sessions:number, complete:boolean}}
 */
export function clearAllSessions() {
  // 项目的聊天和线程属于项目：线程的副本里可能还有没放进文件夹的改动，随项目一起删除，不在这里删。
  const kept = new Set();
  let complete = true;
  const attempt = (run) => {
    try { run(); } catch (error) {
      complete = false;
      console.error('[reset] 部分对话未能删除:', error?.code || error?.name);
    }
  };
  let sessions = 0;
  attempt(() => {
    for (const record of listSessionRecords()) if (record.config?.project) kept.add(record.id); else sessions += 1;
  });
  // 读不出哪些属于项目时什么都不删。
  if (!complete) return { sessions: 0, complete };
  attempt(() => { void dropAllJobs(kept); });
  attempt(() => { for (const id of temporarySessionIds()) removeTemporarySession(id); });
  attempt(() => {
    if (!existsSync(SESSIONS_DIR)) return;
    for (const f of readdirSync(SESSIONS_DIR)) {
      // .jsonl 是同一批对话的事件日志，里面有完整内容
      if (/\.jsonl?(?:\.corrupt-\d+)?$/.test(f) && !kept.has(f.split('.')[0])) attempt(() => rmSync(join(SESSIONS_DIR, f), { force: true }));
    }
  });
  attempt(() => rmSync(COUNCILS_DIR, { recursive: true, force: true }));
  for (const dir of [FORK_SNAPSHOTS_DIR, CHECKPOINTS_DIR]) attempt(() => clearExcept(dir, kept));
  attempt(() => clearSessionToolOutputs(kept));
  attempt(() => clearRunLogs(kept));
  return { sessions, complete, kept: kept.size };
}
