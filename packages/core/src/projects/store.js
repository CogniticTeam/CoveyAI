// What a project is made of, on disk: ~/.tora/asapi/projects/<id>/project.json, and the shared files beside it.
//
// A project has one conversation with the coordinator and any number of threads. Those are ordinary conversations in the
// session store, marked with `config.project = { id, role: 'chat' | 'thread' }`; here is only what belongs to the project
// itself: goal, instructions, folders, the state of its threads, shared memory and shared files. A version of Covey that
// knows no projects shows the conversations as ordinary ones and leaves these files alone.
//
// Nothing here starts a model or knows about running replies. That is manager.js.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { TORA_DIR } from '../config.js';
import { normalizeTitleLanguage } from '../title-rules.js';

const PROJECTS_DIR = join(TORA_DIR, 'asapi', 'projects');
const VERSION = 1;
export const LIMITS = Object.freeze({
  name: 80, goal: 8000, instructions: 32_000, views: 8, viewTitle: 40, view: 40_000, folders: 8, threads: 500,
  memories: 100, memory: 1000, files: 200, fileBytes: 50 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024,
});
/** What new threads may do. Full access is left out: the coordinator starts them, and nobody looks at each one. */
export const PERMISSION_MODES = ['default', 'accept_edits', 'auto', 'explore'];

export const NOTIFY = Object.freeze({ on: true, coordinator: true, threads: 'needs_you' });
/** What a project from before these settings does; `readable` and `messages` are about the person's other projects. */
export const DEFAULTS = Object.freeze({ icon: '', network: 'ask', notify: NOTIFY, continue_after_reset: true, readable: false, messages: true, trusted_folders: [], views: [], archived_at: null });
export const settingOf = (project, key) => project?.[key] ?? DEFAULTS[key];

/** The input does not fit; `message` is for the person. */
export class ProjectError extends Error {
  constructor(message, { status = 422, code = 'project_invalid' } = {}) { super(message); this.status = status; this.code = code; }
}

const now = () => new Date().toISOString();
const isId = id => /^[\w-]{8,64}$/.test(String(id ?? ''));
const dirOf = id => { if (!isId(id)) throw new ProjectError('项目编号无效', { status: 404 }); return join(PROJECTS_DIR, id); };
const fileOf = id => join(dirOf(id), 'project.json');
const text = (value, limit) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, limit);

/** id → the record as saved. This process is the only writer. */
const loaded = new Map();
const listeners = new Set();
/** @param {(projectId: string) => void} listener called after every saved change */
export function onProjectChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }

function write(project) {
  mkdirSync(dirOf(project.id), { recursive: true, mode: 0o700 });
  const path = fileOf(project.id), temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(project, null, 2), { mode: 0o600 });
  renameSync(temp, path);
  loaded.set(project.id, project);
}

function read(id) {
  if (loaded.has(id)) return loaded.get(id);
  const path = fileOf(id);
  if (!existsSync(path)) return null;
  let project;
  try { project = JSON.parse(readFileSync(path, 'utf8')); } catch { /* below */ }
  if (project?.id !== id || !Array.isArray(project.threads)) {
    // Kept for recovery by hand: the next save must not write over it.
    try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* read again next time */ }
    console.warn(`[projects] ${id} 无法读取，已隔离为 *.corrupt-*`);
    return null;
  }
  loaded.set(id, project);
  return project;
}

/** The record itself, to look at. Change it with changeProject only. */
export function getProject(id) { return isId(id) ? read(id) : null; }

export function listProjects() {
  let names = [];
  try { names = readdirSync(PROJECTS_DIR); } catch { return []; }
  return names.filter(isId).map(read).filter(Boolean).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

/**
 * Changes a copy and saves it; a change that throws leaves everything as it was.
 * @param {(draft: any) => void} apply
 * @param {{ touch?: boolean }} [options] touch: false for what does not count as activity
 */
export function changeProject(id, apply, { touch = true } = {}) {
  const current = getProject(id);
  if (!current) return null;
  const draft = structuredClone(current);
  apply(draft);
  if (touch) draft.updated_at = now();
  write(draft);
  for (const listener of listeners) { try { listener(id); } catch { /* the change is saved */ } }
  return draft;
}

function settings(input, current = {}) {
  const next = { ...current };
  if (input.name !== undefined) {
    next.name = text(input.name, LIMITS.name).replace(/\s+/g, ' ');
    if (!next.name) throw new ProjectError('项目名称不能为空');
  }
  if (input.goal !== undefined) next.goal = text(input.goal, LIMITS.goal);
  if (input.instructions !== undefined) next.instructions = text(input.instructions, LIMITS.instructions);
  if (input.folders !== undefined) {
    if (!Array.isArray(input.folders)) throw new ProjectError('文件夹列表无效');
    const folders = [...new Set(input.folders.map(path => String(path ?? '').trim()).filter(Boolean))];
    if (folders.length > LIMITS.folders) throw new ProjectError(`一个项目最多关联 ${LIMITS.folders} 个文件夹`);
    for (const path of folders) {
      let ok = false;
      try { ok = statSync(path).isDirectory(); } catch { /* missing */ }
      // A folder that is away for now (an external disk) stays linked; a new one has to exist.
      if (!ok && !current.folders?.includes(path)) throw new ProjectError(`找不到文件夹：${path}`);
    }
    next.folders = folders;
  }
  // The model of new threads; null: the one the coordinator uses.
  if (input.thread_model !== undefined) {
    const { chat_model_config: model, model_source: source } = input.thread_model ?? {};
    if (input.thread_model && (typeof model?.model !== 'string' || !model.model)) throw new ProjectError('线程模型无效');
    next.thread_model = input.thread_model ? { chat_model_config: structuredClone(model), model_source: source === 'official' ? 'official' : 'custom' } : null;
  }
  // A folder leaves the list of those that take changes without asking together with the project.
  if (input.trusted_folders !== undefined || input.folders !== undefined) {
    const trusted = input.trusted_folders ?? current.trusted_folders ?? [];
    if (!Array.isArray(trusted)) throw new ProjectError('文件夹列表无效');
    next.trusted_folders = trusted.filter(path => next.folders?.includes(path));
  }
  if (input.network !== undefined) {
    if (!['ask', 'off'].includes(input.network)) throw new ProjectError('联网设置无效');
    next.network = input.network;
  }
  if (input.icon !== undefined) {
    if (!/^[a-z0-9-]{0,24}$/.test(String(input.icon))) throw new ProjectError('图标无效');
    next.icon = String(input.icon);
  }
  if (input.notify !== undefined) {
    const { on, coordinator, threads } = { ...NOTIFY, ...current.notify, ...input.notify };
    if (!['needs_you', 'all', 'off'].includes(threads)) throw new ProjectError('通知设置无效');
    next.notify = { on: on !== false, coordinator: coordinator !== false, threads };
  }
  for (const key of ['continue_after_reset', 'readable', 'messages']) if (input[key] !== undefined) next[key] = input[key] === true;
  if (input.permission_mode !== undefined) {
    if (!PERMISSION_MODES.includes(input.permission_mode)) throw new ProjectError('无效的权限模式');
    next.permission_mode = input.permission_mode;
  }
  return next;
}

export function createProject(input = {}) {
  const at = now();
  const project = {
    version: VERSION, id: randomUUID(), created_at: at, updated_at: at,
    ...settings({ name: input.name, goal: input.goal ?? '', instructions: input.instructions ?? '', folders: input.folders ?? [], permission_mode: input.permission_mode ?? 'default', thread_model: input.thread_model ?? null, icon: input.icon ?? '' }),
    workspace_mode: input.workspace_mode === 'covey' ? 'covey' : 'corvo',
    locale: normalizeTitleLanguage(input.locale) ?? '',
    agent_id: String(input.agent_id ?? ''),
    chat_session_id: null,
    // null, or why nothing new is started for now: { reason: 'restart' | 'offline' | 'quota' | 'user', at }
    paused: null,
    // Rounds the coordinator went on by itself since the person last wrote.
    own_rounds: 0,
    threads: [], events: [], memory: [], files: [],
    usage: { input: 0, output: 0 },
  };
  write(project);
  return project;
}

export const updateProject = (id, input) => changeProject(id, draft => Object.assign(draft, settings(input, draft)));

/** Removes the project's own data. Its conversations and folder copies are the caller's to remove first. */
export function removeProject(id) {
  const dir = dirOf(id);
  loaded.delete(id);
  rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- threads
//
// { id: the conversation, title, brief, access: 'none' | 'read' | 'copy' | 'folder', folder, state, … }
//   state  queued    waits for its turn (`waiting` says for what)
//          running   a reply is under way; whether it waits for the person is known by the bridge
//          paused    cut short from outside (restart, no network, allowance used up): goes on where it stopped
//          failed    ended with an error (`error`)
//          stopped   somebody stopped it
//          finished  the last reply is complete
//   done_at       set aside as done, by the person or the coordinator
//   changes       { files, added, removed } in its copy of the folder and not yet in the folder; null = none

export const threadOf = (project, id) => project?.threads.find(thread => thread.id === id) ?? null;

export function addThread(projectId, thread) {
  return changeProject(projectId, draft => {
    if (draft.threads.length >= LIMITS.threads) throw new ProjectError(`一个项目最多 ${LIMITS.threads} 个线程，请先删除不再需要的`);
    draft.threads.push({ created_at: now(), updated_at: now(), state: 'queued', waiting: null, error: null, result: '', changes: null, done_at: null, seen_at: null, usage: { input: 0, output: 0 }, retries: 0, ...thread });
  });
}

export function changeThread(projectId, threadId, patch, options) {
  let found = null;
  changeProject(projectId, draft => {
    const thread = threadOf(draft, threadId);
    if (!thread) return;
    Object.assign(thread, { updated_at: now() }, typeof patch === 'function' ? patch(thread) : patch);
    found = thread;
  }, options);
  return found;
}

// ---------------------------------------------------------------- memory

const plain = value => String(value).normalize('NFKC').toLowerCase().replace(/[\s。．.，,；;：:]+/g, '');

/**
 * @param {{ content: string, source?: 'user' | 'coordinator' | 'thread', thread_id?: string | null, outside?: string }} entry
 *   outside: the writer had read text from elsewhere (web, services); readers must know (see content-guard.js)
 */
export function saveMemory(projectId, { content, source = 'user', thread_id = null, outside = '' }) {
  const value = text(content, LIMITS.memory + 1);
  if (!value) throw new ProjectError('记忆内容不能为空');
  if (value.length > LIMITS.memory) throw new ProjectError(`一条记忆最多 ${LIMITS.memory} 字`);
  let saved;
  changeProject(projectId, draft => {
    const same = draft.memory.find(entry => plain(entry.content) === plain(value));
    if (same) { saved = same; same.updated_at = now(); return; }
    if (draft.memory.length >= LIMITS.memories) throw new ProjectError(`项目记忆最多 ${LIMITS.memories} 条，请先合并或删除旧的`);
    saved = { id: `mem_${randomUUID().slice(0, 8)}`, content: value, source, thread_id, ...(outside ? { outside } : {}), created_at: now(), updated_at: now() };
    draft.memory.push(saved);
  });
  return saved;
}

export function editMemory(projectId, memoryId, { content, source = 'user', thread_id = null, outside = '' }) {
  const value = text(content, LIMITS.memory + 1);
  if (!value) throw new ProjectError('记忆内容不能为空');
  if (value.length > LIMITS.memory) throw new ProjectError(`一条记忆最多 ${LIMITS.memory} 字`);
  let saved = null;
  changeProject(projectId, draft => {
    const entry = draft.memory.find(item => item.id === memoryId);
    if (!entry) return;
    Object.assign(entry, { content: value, source, thread_id, updated_at: now() });
    // The person's own words replace whatever stood there; an assistant's edit may still carry some of it.
    if (source === 'user') delete entry.outside; else if (outside) entry.outside = outside;
    saved = entry;
  });
  return saved;
}

export function removeMemory(projectId, memoryId) {
  let removed = 0;
  changeProject(projectId, draft => {
    const before = draft.memory.length;
    draft.memory = memoryId ? draft.memory.filter(entry => entry.id !== memoryId) : [];
    removed = before - draft.memory.length;
  });
  return removed;
}

// ---------------------------------------------------------------- views
//
// Pages of the person's own beside the threads: a title and Markdown the coordinator or a thread keeps up to date.

/** @param {{ id?: string, title?: string, content?: string, outside?: string }} input  without an id: a new view */
export function saveView(projectId, { id, title, content, outside = '' }) {
  let saved = null;
  changeProject(projectId, draft => {
    draft.views ??= [];
    const name = title === undefined ? undefined : text(title, LIMITS.viewTitle).replace(/\s+/g, ' ');
    if (name === '') throw new ProjectError('视图需要一个名字');
    if (content !== undefined && String(content).length > LIMITS.view) throw new ProjectError(`一个视图最多 ${LIMITS.view} 字`);
    saved = id ? draft.views.find(view => view.id === id) : null;
    if (id && !saved) return;
    if (!saved) {
      if (draft.views.length >= LIMITS.views) throw new ProjectError(`一个项目最多 ${LIMITS.views} 个自定义视图`);
      draft.views.push(saved = { id: `view_${randomUUID().slice(0, 8)}`, title: name ?? '', content: '', created_at: now() });
    }
    if (name) saved.title = name;
    if (content !== undefined) { saved.content = String(content).trim(); if (outside) saved.outside = outside; else delete saved.outside; }
    saved.updated_at = now();
  });
  return saved;
}
export function removeView(projectId, id) {
  let removed = false;
  changeProject(projectId, draft => { const left = (draft.views ?? []).filter(view => view.id !== id); removed = left.length < (draft.views ?? []).length; draft.views = left; });
  return removed;
}

// ---------------------------------------------------------------- shared files
//
// Stored under an id, never under the name somebody gave: a name cannot lead out of the folder or hide a program.
// `revision` grows with every new content. Who writes says which revision they read, so nobody replaces what another
// thread has just saved without having seen it.

const filesDir = id => join(dirOf(id), 'files');
const pathOfFile = (projectId, file) => join(filesDir(projectId), file.id);
export function cleanFileName(name) {
  // eslint-disable-next-line no-control-regex
  const value = basename(String(name ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f:*?"<>|]/g, ' ').replace(/^\.+/, '').replace(/\s+/g, ' ').trim();
  return value.slice(-120);
}
export const findFile = (project, key) => project?.files.find(file => file.id === key || file.name.toLowerCase() === String(key ?? '').trim().toLowerCase()) ?? null;
export function sharedFile(projectId, key) {
  const file = findFile(getProject(projectId), key);
  return file && { file, path: pathOfFile(projectId, file) };
}

/**
 * Saves a shared file from `data` (a Buffer) or from a file on this computer.
 * @param {{ name: string, data?: Buffer, from?: string, source?: string, thread_id?: string|null, outside?: string,
 *   revision?: number, rename?: boolean }} input  rename: keep both when the name is taken, instead of asking for a revision
 */
export function saveFile(projectId, { name, data, from, source = 'user', thread_id = null, outside = '', revision, rename = false }) {
  const project = getProject(projectId);
  if (!project) throw new ProjectError('项目不存在', { status: 404 });
  let shown = cleanFileName(name);
  if (!shown) throw new ProjectError('文件名无效');
  const size = data ? data.length : statSync(from).size;
  if (size > LIMITS.fileBytes) throw new ProjectError('文件超过 50 MB');
  let old = findFile(project, shown);
  if (old && rename) {
    const dot = shown.lastIndexOf('.'), stem = dot > 0 ? shown.slice(0, dot) : shown, ending = dot > 0 ? shown.slice(dot) : '';
    for (let n = 2; findFile(project, shown); n++) shown = `${stem} (${n})${ending}`;
    old = null;
  }
  if (old && revision !== old.revision) {
    throw new ProjectError(`共享文件里已经有「${old.name}」（版本 ${old.revision}${old.source === 'user' ? '，用户添加' : ''}）。先读取它，再带上 revision 保存；要另存就换个名字。`, { status: 409, code: 'file_changed' });
  }
  if (!old && project.files.length >= LIMITS.files) throw new ProjectError(`共享文件最多 ${LIMITS.files} 个`);
  const others = project.files.reduce((sum, file) => sum + (file === old ? 0 : file.size), 0);
  if (others + size > LIMITS.totalBytes) throw new ProjectError('共享文件合计超过 1 GB');
  const file = {
    id: old?.id ?? `file_${randomUUID().slice(0, 12)}`, name: old?.name ?? shown, size, source, thread_id, ...(outside ? { outside } : {}),
    revision: (old?.revision ?? 0) + 1, created_at: old?.created_at ?? now(), updated_at: now(),
  };
  mkdirSync(filesDir(projectId), { recursive: true, mode: 0o700 });
  const target = pathOfFile(projectId, file), temp = `${target}.tmp`;
  try {
    if (data) writeFileSync(temp, data, { mode: 0o600 }); else copyFileSync(from, temp);
    renameSync(temp, target);
  } catch (error) { rmSync(temp, { force: true }); throw error; }
  changeProject(projectId, draft => { draft.files = [...draft.files.filter(item => item.id !== file.id), file]; });
  return file;
}

export function removeFile(projectId, fileId) {
  const found = sharedFile(projectId, fileId);
  if (!found) return false;
  changeProject(projectId, draft => { draft.files = draft.files.filter(file => file.id !== found.file.id); });
  rmSync(found.path, { force: true });
  return true;
}
