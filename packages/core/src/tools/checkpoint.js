// 检查点与回滚：每轮工具执行前对工作目录做快照（内容寻址，不依赖 git）
//
// 这是敢开 bypass 模式的前提：模型改坏一片文件时，能「回到第 N 轮」。
// 不用 git —— 项目可能根本不是 git 仓库，而且 git 无法回滚未提交的中间态。
//
// 存储布局（~/.tora/checkpoints/<sessionId>/）：
//   objects/<sha1>      内容寻址的文件快照（同内容只存一份）
//   cp-<id>.json        时间线节点：{ id, turn, parent, label, at, cwd, entries }
//   meta.json           { nextId, currentId } —— currentId 是工作区当前所在的节点
//
// 时间线分支：每个节点有 parent 指针。回滚到旧节点后继续快照，新节点的 parent
// 指向旧节点，形成分支（旧的"未来"节点不会被覆盖）。
//
// 回滚语义：把清单里的文件写回原内容，并删除快照之后新增的受管文件。
// 受管范围 = 非忽略目录下的普通文件。两条底线：
//  · 回滚前先给现状拍一张快照，所以回滚本身也能撤销；拍不成就不回滚。
//  · 只删除能证明是「快照之后新增、且内容已存进那张新快照」的文件。快照时因为太大
//    等原因没存下来的文件记在 kept 里，绝不当作新增文件删掉。
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync, statSync, unlinkSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { IGNORE_DIRS } from './repomap.js';
import { TORA_DIR } from '../config.js';
import { isInside, realpathAllowMissing } from '../security.js';

export const CHECKPOINTS_DIR = join(TORA_DIR, 'checkpoints');
const MAX_FILE_BYTES = 2 * 1024 * 1024;   // 单文件上限（超过不入快照）
const MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 单个快照总量上限
const MAX_FILES = 8000;
const KEEP_NODES = 30; // 每个分支保留的节点数（分支化后总量可能 > 10）
const GC_SLACK = 10; // 超出这么多才回收一次：每次回收都要读全部清单
const CLOCK_MARGIN_MS = 2000;
const BEFORE_RESTORE = 'before-restore'; // 界面按这个值显示对应语言的说明

function safeId(id) {
  if (!/^[\w-]+$/.test(String(id || ''))) throw new Error('非法会话 ID');
  return String(id);
}

function sessionDir(sessionId) {
  return join(CHECKPOINTS_DIR, safeId(sessionId));
}

function metaPath(sessionId) {
  return join(sessionDir(sessionId), 'meta.json');
}

function readMeta(sessionId) {
  try { return JSON.parse(readFileSync(metaPath(sessionId), 'utf8')); }
  catch { return { nextId: 1, currentId: null }; }
}

/** 写到一半断电或退出时，旧内容还在。 */
function replaceFile(path, data, mode = 0o600) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, data, { mode, flag: 'wx' }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}

function writeMeta(sessionId, meta) {
  replaceFile(metaPath(sessionId), JSON.stringify(meta));
}

function sha1(buf) {
  return createHash('sha1').update(buf).digest('hex');
}

/** 遍历受管文件（跳过依赖/产物目录与隐藏目录）。complete=false 表示有目录没看完。 */
function walkManaged(cwd) {
  const out = [];
  let visited = 0, complete = true;
  const walk = (dir, depth) => {
    if (depth > 12 || out.length >= MAX_FILES || visited > 40000) { complete = false; return; }
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { complete = false; return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES || visited > 40000) { complete = false; return; }
      if (e.name.startsWith('.') || IGNORE_DIRS.has(e.name)) continue;
      visited++;
      const full = join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.isFile()) continue; // 符号链接等一律跳过，避免跟随到沙箱外
      out.push(full);
    }
  };
  walk(cwd, 0);
  return { files: out, complete };
}

export const listManagedFiles = (cwd) => walkManaged(cwd).files;

const slashPath = (cwd, full) => relative(cwd, full).split(sep).join('/');

/** 未变化的文件不用再读：同一个文件的 inode、大小、mtime 和 ctime 都没变，内容就没变。 */
const hashCache = new Map(); // cwd → Map(path → {revision, hash})
const MAX_CACHED_WORKSPACES = 8;

function hashesFor(cwd) {
  const cached = hashCache.get(cwd) ?? new Map();
  hashCache.delete(cwd);
  if (hashCache.size >= MAX_CACHED_WORKSPACES) hashCache.delete(hashCache.keys().next().value);
  hashCache.set(cwd, cached);
  return cached;
}

/** 读取所有时间线节点（新旧格式兼容）。旧格式 turn-<n>.json → id=n, parent=n-1。 */
function listNodes(sessionId) {
  const dir = sessionDir(sessionId);
  if (!existsSync(dir)) return [];
  const nodes = [];
  for (const f of readdirSync(dir)) {
    let m = /^cp-(\d+)\.json$/.exec(f);
    if (m) {
      try {
        const mf = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        nodes.push({ ...mf, id: mf.id ?? Number(m[1]) });
      } catch { /* corrupt, skip */ }
      continue;
    }
    m = /^turn-(\d+)\.json$/.exec(f);
    if (m) {
      try {
        const mf = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const turn = Number(m[1]);
        nodes.push({
          id: turn, turn, parent: turn > 0 ? turn - 1 : null,
          label: mf.label ?? null, at: mf.at ?? null, cwd: mf.cwd ?? null,
          fileCount: mf.fileCount ?? 0, bytes: mf.bytes ?? 0, entries: mf.entries ?? {},
        });
      } catch { /* corrupt, skip */ }
    }
  }
  return nodes.sort((a, b) => (a.at || '').localeCompare(b.at || ''));
}

function manifestPathById(sessionId, id) {
  return join(sessionDir(sessionId), `cp-${id}.json`);
}

/** 按 id 读节点清单（兼容旧 turn-<n>.json）。 */
function readNode(sessionId, id) {
  const p = manifestPathById(sessionId, id);
  if (existsSync(p)) {
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
  }
  // 兼容旧格式：id 即 turn 号
  const old = join(sessionDir(sessionId), `turn-${id}.json`);
  if (existsSync(old)) {
    try {
      const mf = JSON.parse(readFileSync(old, 'utf8'));
      return { id, turn: id, parent: id > 0 ? id - 1 : null, ...mf };
    } catch { return null; }
  }
  return null;
}

/** 回收没有被任何节点引用的对象，并裁剪旧节点。 */
function gcObjects(sessionId) {
  const dir = sessionDir(sessionId);
  const objectsDir = join(dir, 'objects');
  if (!existsSync(objectsDir)) return;
  const nodes = listNodes(sessionId);
  // 按分支裁剪：从 currentId 沿 parent 回溯保留最近 KEEP_NODES 个；
  // 其余分支（非当前祖先链）也各自保留最近 KEEP_NODES 个，避免把别的分支全删了。
  const live = new Set();
  const keep = new Set();
  // 当前链
  let cur = readMeta(sessionId).currentId;
  let depth = 0;
  while (cur != null && depth < KEEP_NODES) {
    keep.add(cur);
    const n = readNode(sessionId, cur);
    if (!n) break;
    cur = n.parent ?? null;
    depth++;
  }
  // 其它分支：简单策略：所有不在当前链上的节点，按 at 排序保留最新 KEEP_NODES 个
  const others = nodes.filter((n) => !keep.has(n.id)).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  for (let i = 0; i < Math.min(others.length, KEEP_NODES); i++) keep.add(others[i].id);
  // 最早的一份是「审阅改动」的基准，也是回到任务开始前的唯一办法。
  if (nodes.length) keep.add(nodes[0].id);

  for (const n of nodes) {
    if (!keep.has(n.id)) {
      try { unlinkSync(manifestPathById(sessionId, n.id)); } catch { /* ignore */ }
      // 旧格式 turn-<n>.json 也尝试删
      try { unlinkSync(join(sessionDir(sessionId), `turn-${n.id}.json`)); } catch { /* ignore */ }
    }
  }
  for (const n of nodes) {
    if (!keep.has(n.id)) continue;
    for (const h of Object.values(n.entries || {})) live.add(h);
  }
  let removed = 0;
  for (const f of readdirSync(objectsDir)) {
    if (live.has(f)) continue;
    try { unlinkSync(join(objectsDir, f)); removed++; } catch { /* ignore */ }
  }
  return { removedObjects: removed, keptNodes: keep.size };
}

/**
 * 对工作目录做一次快照，作为时间线上的新节点。
 * @param {string} cwd
 * @param {{sessionId:string, turn:number, label?:string}} opts
 * @returns {{ok:boolean, id?:number, turn?:number, fileCount?:number, bytes?:number, skipped?:number, parent?:number|null, reason?:string}}
 */
export function snapshot(cwd, { sessionId, turn, label }) {
  if (!cwd || !sessionId || !Number.isFinite(turn)) return { ok: false, reason: '缺少 cwd / sessionId / turn' };
  const dir = sessionDir(sessionId);
  const objectsDir = join(dir, 'objects');
  mkdirSync(objectsDir, { recursive: true, mode: 0o700 });

  const meta = readMeta(sessionId);
  const parent = meta.currentId;
  const at = new Date().toISOString();
  // 写到一半退出会留下半截对象。标记还在就说明上次没写完：那时的对象都不当真，按内容重写。
  const unfinished = join(dir, 'writing');
  const stored = new Set(existsSync(unfinished) ? [] : readdirSync(objectsDir));
  writeFileSync(unfinished, '', { mode: 0o600 });
  const known = hashesFor(cwd), seen = new Map();

  const entries = {}, modes = {}, kept = [];
  let bytes = 0;
  const { files, complete } = walkManaged(cwd);
  for (const full of files) {
    const rel = slashPath(cwd, full);
    let st;
    try { st = statSync(full, { bigint: true }); } catch { kept.push(rel); continue; }
    const size = Number(st.size);
    if (size > MAX_FILE_BYTES || bytes + size > MAX_TOTAL_BYTES) { kept.push(rel); continue; }
    const revision = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    let hash = known.get(full)?.revision === revision ? known.get(full).hash : null;
    if (!hash || !stored.has(hash)) {
      try {
        const buf = readFileSync(full);
        hash = sha1(buf);
        if (!stored.has(hash)) {
          writeFileSync(join(objectsDir, hash), buf, { mode: 0o600 });
          stored.add(hash);
        }
      } catch { kept.push(rel); continue; }
    }
    seen.set(full, { revision, hash });
    bytes += size;
    entries[rel] = hash;
    if (Number(st.mode) & 0o111) modes[rel] = Number(st.mode) & 0o777;
  }
  hashCache.set(cwd, seen);
  rmSync(unfinished, { force: true });

  const fileCount = Object.keys(entries).length;
  // 每轮自动建点时，什么都没变就沿用当前节点：时间线上只留有区别的点。
  const current = label ? null : parent == null ? null : readNode(sessionId, parent);
  if (current?.cwd === cwd && current.fileCount === fileCount && (current.kept?.length ?? 0) === kept.length &&
      Object.entries(entries).every(([rel, hash]) => current.entries?.[rel] === hash)) {
    return { ok: true, id: parent, turn, parent: current.parent ?? null, fileCount, bytes, skipped: kept.length, unchanged: true };
  }

  const id = meta.nextId++;
  const manifest = {
    id, turn, parent, label: label || null, at, cwd, fileCount, bytes, skipped: kept.length,
    ...(kept.length ? { kept } : {}), complete, ...(Object.keys(modes).length ? { modes } : {}), entries
  };
  replaceFile(manifestPathById(sessionId, id), JSON.stringify(manifest));
  meta.currentId = id;
  writeMeta(sessionId, meta);
  const count = readdirSync(dir).filter((name) => /^(?:cp|turn)-\d+\.json$/.test(name)).length;
  const gc = count > KEEP_NODES + GC_SLACK ? gcObjects(sessionId) : undefined;
  return { ok: true, id, turn, parent, fileCount, bytes, skipped: kept.length, gc };
}

/**
 * 列出该会话的时间线节点，带 current 标记。
 * 按 at 升序返回（旧→新），前端可自行排序。
 */
export function listCheckpoints(sessionId) {
  const meta = readMeta(sessionId);
  return listNodes(sessionId).map((n) => ({
    id: n.id,
    turn: n.turn,
    parent: n.parent ?? null,
    at: n.at || null,
    fileCount: n.fileCount ?? 0,
    bytes: n.bytes ?? 0,
    label: n.label ?? null,
    current: n.id === meta.currentId,
  }));
}

/**
 * 该会话在这个目录里最早的一份快照，连同读取其中文件的方法。
 * 审阅改动用它作基准：Git 之外的项目没有别的「改动前」可比。
 * @returns {{at:string, entries:Record<string,string>, objectPath:(hash:string)=>string}|null}
 */
export function earliestSnapshot(sessionId, cwd) {
  const node = listNodes(sessionId).find((n) => n.at && n.cwd === cwd);
  if (!node) return null;
  return { at: node.at, entries: node.entries ?? {}, objectPath: (hash) => join(sessionDir(sessionId), 'objects', hash) };
}

/** 单个文件进不进快照的大小上限。 */
export const SNAPSHOT_FILE_LIMIT = MAX_FILE_BYTES;

/** 当前工作区所在的检查点 id（回滚后指向被回滚的节点）。 */
export function getCurrentCheckpointId(sessionId) {
  return readMeta(sessionId).currentId;
}

/** 写回一个文件：只写工作目录里的真实位置，绝不顺着链接写到外面；内容相同就不动它。 */
function restoreFile(root, rel, data, mode) {
  const dest = join(root, rel);
  const parent = realpathAllowMissing(dirname(dest));
  if (!isInside(parent, root)) throw new Error('目录是指向工作目录之外的链接');
  let before = null;
  try { before = lstatSync(dest); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (before?.isDirectory()) throw new Error('同名位置现在是一个目录');
  if (before?.isFile()) {
    const fd = openSync(dest, 'r');
    try { if (fstatSync(fd).size === data.length && readFileSync(fd).equals(data)) return false; }
    finally { closeSync(fd); }
  }
  mkdirSync(parent, { recursive: true });
  const target = mode ?? (before?.isFile() ? before.mode & 0o777 : 0o644);
  replaceFile(dest, data, target);
  chmodSync(dest, target); // 创建时的权限受 umask 影响
  return true;
}

/**
 * 回滚到指定检查点：写回清单里的文件，删除之后新增的文件。
 * 回滚前的状态另存为一个节点（undo_id），可以再回滚回去。
 * 回滚后 currentId 指向目标节点，后续快照会以它为 parent（形成分支）。
 * @returns {{ok:boolean, restored?:number, deleted?:number, missing?:number, kept?:string[], failed?:string[], undo_id?:number, target?:string, reason?:string}}
 */
export function restore(sessionId, id, cwd) {
  const manifest = readNode(sessionId, id);
  if (!manifest) return { ok: false, reason: `没有找到 id=${id} 的检查点` };
  const chosen = cwd || manifest.cwd;
  if (!chosen || !existsSync(chosen)) return { ok: false, reason: `工作目录不存在: ${chosen}` };
  const target = realpathAllowMissing(chosen);
  if (manifest.cwd && realpathAllowMissing(manifest.cwd) !== target) {
    return { ok: false, reason: `这个检查点属于另一个目录：${manifest.cwd}` };
  }
  const objectsDir = join(sessionDir(sessionId), 'objects');
  let now;
  try { now = snapshot(chosen, { sessionId, turn: manifest.turn ?? 0, label: BEFORE_RESTORE }); }
  catch (error) { return { ok: false, reason: `没能先保存当前状态，没有回滚：${error.message}` }; }
  if (!now.ok) return { ok: false, reason: `没能先保存当前状态，没有回滚：${now.reason}` };
  const saved = readNode(sessionId, now.id)?.entries ?? {};

  let restored = 0, deleted = 0, missing = 0;
  const failed = [], kept = [];
  for (const [rel, hash] of Object.entries(manifest.entries)) {
    let data;
    try { data = readFileSync(join(objectsDir, hash)); } catch { missing++; continue; }
    try { if (restoreFile(target, rel, data, manifest.modes?.[rel])) restored++; }
    catch (error) { failed.push(`${rel}：${error.message}`); }
  }
  // 清单里没有、现在有的文件，多半是之后新增的；不能证明这一点就留下。
  const skippedThen = new Set(manifest.kept ?? []);
  // 旧版本的清单只记了有几个文件没存，没记是哪些。
  const unlisted = manifest.complete === false || (!manifest.kept && manifest.skipped > 0);
  const since = Date.parse(manifest.at) - CLOCK_MARGIN_MS;
  for (const full of listManagedFiles(target)) {
    const rel = slashPath(target, full);
    if (rel in manifest.entries || skippedThen.has(rel)) continue;
    let created = NaN;
    try { created = statSync(full).birthtimeMs; } catch { continue; }
    if (unlisted || !(created >= since) || !saved[rel]) { kept.push(rel); continue; }
    try { unlinkSync(full); deleted++; } catch (error) { failed.push(`${rel}：${error.message}`); }
  }
  // 更新 currentId：工作区现在处于这个节点
  const meta = readMeta(sessionId);
  meta.currentId = Number(id);
  writeMeta(sessionId, meta);
  return { ok: true, restored, deleted, missing, kept, failed, undo_id: now.id, target };
}

/** 删掉某个会话的全部检查点 */
export function clearCheckpoints(sessionId) {
  const dir = sessionDir(sessionId);
  if (!existsSync(dir)) return { ok: true, cleared: false };
  try { rmSync(dir, { recursive: true, force: true }); } catch { return { ok: false }; }
  return { ok: true, cleared: true };
}

export const checkpointTool = {
  name: 'Checkpoint',
  description:
    '查看/创建/回滚工作目录检查点（时间线）。每轮开始前系统会自动建点；如果改坏了文件，' +
    '用 action=restore + id=<节点id> 回到那个节点（会覆盖文件、删除该节点之后新增的文件；回滚前的状态会先另存为一个节点）。' +
    '回滚后继续工作会形成时间线分支，旧的"未来"节点仍保留。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'create', 'restore'], description: 'list 列出时间线；create 手动建点；restore 回滚到某节点' },
      id: { type: 'number', description: 'restore 时的目标节点 id（list 返回的 id）' },
      turn: { type: 'number', description: '兼容旧用法：restore 的目标轮号（等同 id）' },
      label: { type: 'string', description: 'create 时的备注' }
    },
    required: ['action']
  },
  async execute({ action, id, turn, label }, ctx) {
    const sessionId = ctx?.sessionId;
    if (!sessionId) return '工具不可用：当前没有会话上下文，无法使用检查点。';
    if (action === 'list') {
      const list = listCheckpoints(sessionId);
      if (!list.length) return '当前会话还没有检查点（每轮工具执行前会自动创建）。';
      return '检查点时间线：\n' + list.map((c) => `  id=${c.id} 第${c.turn}轮 ${c.current ? '←当前' : ''} ${c.fileCount} 文件 ${new Date(c.at).toLocaleString('zh-CN')}${c.label ? ` · ${c.label === BEFORE_RESTORE ? '回滚前的状态' : c.label}` : ''}${c.parent != null ? ` (parent=${c.parent})` : ''}`).join('\n');
    }
    if (action === 'create') {
      const t = ctx?.currentTurn ?? 0;
      const r = snapshot(ctx.cwd, { sessionId, turn: t, label: label || 'manual' });
      return r.ok ? `已创建检查点 id=${r.id}（第 ${r.turn} 轮，${r.fileCount} 个文件）。` : `创建失败: ${r.reason}`;
    }
    if (action === 'restore') {
      const n = Number(id ?? turn);
      if (!Number.isFinite(n)) return '参数错误：restore 需要 id 或 turn。';
      const r = restore(sessionId, n, ctx.cwd);
      return r.ok
        ? `已回滚到 id=${n}：写回 ${r.restored} 个文件，删除 ${r.deleted} 个之后新增的文件。回滚前的状态存为 id=${r.undo_id}。` +
          (r.missing ? `\n${r.missing} 个文件的旧内容已不在快照里，没有写回。` : '') +
          (r.kept.length ? `\n以下文件不在快照里，也不能确定是之后新增的，已保留：${r.kept.slice(0, 20).join('、')}` : '') +
          (r.failed.length ? `\n没有处理成功：${r.failed.slice(0, 20).join('；')}` : '')
        : `回滚失败: ${r.reason}`;
    }
    return `未知 action: ${action}`;
  }
};

export const checkpointTools = [checkpointTool];
