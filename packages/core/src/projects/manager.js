// Runs a project: starts its threads, keeps several going at once, notes how they end, and wakes the coordinator.
//
// A thread is an ordinary conversation, so its permission requests, sandbox, questions, steering, stopping and recovery
// are those of any conversation; nothing here answers one. This module only decides when a thread starts and what its
// state means for the project:
//   - a few threads at a time, one place left free for the coordinator and the person's own chats;
//   - one writer at a time in a real folder; the others work in their own copies (copies.js);
//   - no network: a thread waits and goes on by itself. Covey restarted: the project waits for the person's "continue".
//     Allowance used up: it goes on when the official allowance is back, or waits, as the person has set it;
//   - the coordinator goes on by itself for a limited number of rounds after the person last wrote.
import { statSync } from 'node:fs';
import { builtinConcurrency } from '../builtin-models.js';
import { loadConfig } from '../config.js';
import { hostOffers, hostOnline } from '../host.js';
import { accessBlockReason } from '../asapi/access.js';
import { interrupt, isRunning, isWaitingForPerson, resolveRunCfg, startChatRun, steerRun } from '../asapi/bridge.js';
import { clearQueued, wakeQueue } from '../asapi/message-queue.js';
import { onRunActivity } from '../asapi/run-activity.js';
import { onRunAttention, setAttentionMutes } from '../asapi/run-attention.js';
import { onRunSettled } from '../asapi/run-settled.js';
import { createSessionRecord, deleteSession, getAgent, listAgents, loadSessionRecord, saveSessionRecord } from '../asapi/store.js';
import { isInside, realpathAllowMissing } from '../security.js';
import { actions } from './actions.js';
import { officialAllowance } from './allowance.js';
import { canUndo, copyFolder, deliver as deliverCopy, discardChanges, openCopy, pendingChanges, removeCopy, removeProjectCopies, sweepCopies, undoDelivery } from './copies.js';
import { AUTOMATIC_NOTE, coordinatorNews, earlierResults, threadLine } from './guide.js';
import { projectPart, setProjectNews } from './session-setup.js';
import { addThread, changeProject, changeThread, createProject, DEFAULTS, getProject, LIMITS, listProjects, ProjectError, removeProject, settingOf, threadOf, updateProject } from './store.js';

const MAX_AT_ONCE = 4;
const MAX_AT_ONCE_CUSTOM = 3;
/** Rounds the coordinator may go on by itself before the person has to say something. */
export const MAX_OWN_ROUNDS = 24;
const MAX_WAITING_THREADS = 24;
const RETRY_WAITS_MS = [30_000, 120_000, 300_000, 900_000, 1_800_000];
const TICK_MS = 15_000;
/** Threads that end together are reported together. */
const GATHER_MS = 1200;

let runOptions = {};
let paused = () => false;
let timer = null;
let started = false;
/** Replies started here rather than by the person: session id → true. */
const own = new Set();
/** What a waiting thread asks for: session id → { action, detail }. */
const asks = new Map();
/** Threads whose copy is being made: they hold a place but have no reply yet. */
const preparing = new Set();
const wakeTimers = new Map();

const thisAgent = project => getAgent(project.agent_id) ?? listAgents().find(agent => agent.builtin === 'covey');
const must = id => getProject(id) ?? (() => { throw new ProjectError('项目不存在', { status: 404, code: 'project_missing' }); })();
const mustThread = (project, id) => threadOf(project, id) ?? (() => { throw new ProjectError('线程不存在', { status: 404, code: 'thread_missing' }); })();
const clip = (text, limit) => { const value = String(text ?? '').trim(); return value.length <= limit ? value : `${value.slice(0, limit)}…`; };
const busy = thread => isRunning(thread.id) || preparing.has(thread.id);

// ---------------------------------------------------------------- places and folders

const isOfficial = record => record?.config?.model_source === 'official';
/** Running threads that really use the model: those waiting for the person do not count. */
function placesTaken(official) {
  let taken = 0;
  for (const project of listProjects()) for (const thread of project.threads) {
    if (busy(thread) && !isWaitingForPerson(thread.id) && isOfficial(loadSessionRecord(thread.id)) === official) taken++;
  }
  return taken;
}
const places = official => official ? Math.max(1, Math.min(MAX_AT_ONCE, builtinConcurrency() - 1)) : MAX_AT_ONCE_CUSTOM;

const overlap = (a, b) => { const x = realpathAllowMissing(a), y = realpathAllowMissing(b); return isInside(x, y) || isInside(y, x); };
/** The thread that is changing this folder right now, in any project. */
function writerIn(folder, except) {
  if (!folder) return null;
  for (const project of listProjects()) for (const thread of project.threads) {
    if (thread.id !== except && thread.access === 'folder' && thread.folder && busy(thread) && overlap(thread.folder, folder)) return thread;
  }
  return null;
}

/** Why a message to this conversation has to wait; null for everything that is not a thread working in a real folder. */
export function occupiedBy(sessionId) {
  const part = projectPart(loadSessionRecord(sessionId));
  if (part?.role !== 'thread') return null;
  const thread = threadOf(getProject(part.id), sessionId);
  return thread?.access === 'folder' ? writerIn(thread.folder, thread.id) : null;
}

// ---------------------------------------------------------------- conversations

function conversation(project, role, { name, model, folder = null, access = 'none', cwd = null, mode }) {
  const agent = thisAgent(project);
  if (!agent) throw new ProjectError('agent 不存在', { status: 404 });
  const record = createSessionRecord({
    agent_id: agent.id, chat_model_config: model?.chat_model_config ?? null, coveyCfg: loadConfig(), cwd, origin: { type: 'project', project_id: project.id },
  });
  Object.assign(record.config, {
    name, naming: { auto: false }, application_mode: 'tocode', task_mode: 'work', model_source: model?.model_source ?? 'custom',
    project: { id: project.id, role, ...(role === 'thread' ? { folder, access } : {}) },
    ...(project.workspace_mode === 'covey' ? { workspace_mode: 'covey' } : {}),
    ...(project.locale ? { title_language: project.locale } : {}),
  });
  record.state = { ...record.state, permission_mode: mode, permission_context: { mode } };
  return saveSessionRecord(record);
}

/** Makes a project together with the conversation the person has with its coordinator. */
export function openProject(input) {
  const project = createProject(input);
  try {
    const record = conversation(project, 'chat', { name: project.name, model: { chat_model_config: input.chat_model_config, model_source: input.model_source === 'official' ? 'official' : 'custom' }, cwd: project.folders[0] ?? null, mode: 'explore' });
    return changeProject(project.id, draft => { draft.agent_id = record.agent_id; draft.chat_session_id = record.id; });
  } catch (error) { removeProject(project.id); throw error; }
}

export function editProject(id, input) {
  must(id);
  const project = updateProject(id, input), record = loadSessionRecord(project.chat_session_id);
  if (record && !isRunning(record.id) && (record.config.name !== project.name || record.config.cwd !== (project.folders[0] ?? null))) {
    Object.assign(record.config, { name: project.name, cwd: project.folders[0] ?? null });
    saveSessionRecord(record, { touch: false });
  }
  return project;
}

/** A fresh conversation with the coordinator. The old one is kept among the person's ordinary conversations. */
export function renewChat(id) {
  const project = must(id), old = loadSessionRecord(project.chat_session_id);
  if (old && isRunning(old.id)) throw new ProjectError('协调者正在回复，请等它结束', { status: 409 });
  const record = conversation(project, 'chat', { name: project.name, model: old?.config, cwd: project.folders[0] ?? null, mode: 'explore' });
  if (old) {
    delete old.config.project;
    saveSessionRecord(old, { touch: false });
  }
  return changeProject(id, draft => { draft.chat_session_id = record.id; draft.own_rounds = 0; });
}

// ---------------------------------------------------------------- starting threads

actions.startThread = async (projectId, { title, brief, access, folder, after = [] }, guardFacts) => {
  const project = must(projectId);
  if (project.archived_at) throw new ProjectError('项目已归档。');
  const name = clip(String(title ?? '').replace(/\s+/g, ' '), 60), task = clip(brief, 20_000);
  if (!name || !task) throw new ProjectError('需要 title 和 brief。');
  if (project.threads.filter(thread => !thread.done_at && ['queued', 'running'].includes(thread.state)).length >= MAX_WAITING_THREADS) {
    throw new ProjectError(`已有 ${MAX_WAITING_THREADS} 个线程在进行或排队，等一些完成后再开新的。`);
  }
  let place = null;
  if (folder) {
    place = project.folders.find(path => path === folder || realpathAllowMissing(path) === realpathAllowMissing(folder));
    if (!place) throw new ProjectError(`「${folder}」不是这个项目关联的文件夹。可用的有：${project.folders.join('、') || '（没有）'}。`);
  } else if (project.folders.length) [place] = project.folders;
  if (!place && access) throw new ProjectError('项目没有关联文件夹。不需要改文件就不要填 access；需要时请用户在项目设置里添加文件夹。');
  const missing = after.filter(id => !threadOf(project, id));
  if (missing.length) throw new ProjectError(`after 里没有这些线程：${missing.join('、')}`);
  const how = place ? ['read', 'copy', 'folder'].includes(access) ? access : 'copy' : 'none';
  const chat = loadSessionRecord(project.chat_session_id);
  const record = conversation(project, 'thread', {
    name, model: project.thread_model ?? chat?.config, folder: place, access: how, cwd: how === 'copy' ? null : place, mode: how === 'read' ? 'explore' : project.permission_mode,
  });
  // What the coordinator had read when it wrote the task counts for the thread, too.
  if (guardFacts?.outside || guardFacts?.planted || guardFacts?.private) { record.state.content_guard = { ...guardFacts }; saveSessionRecord(record); }
  if (how === 'copy') { record.config.cwd = copyFolder(projectId, record.id); saveSessionRecord(record); }
  try { addThread(projectId, { id: record.id, title: name, brief: task, access: how, folder: place, after }); }
  catch (error) { deleteSession(record.id); throw error; }
  void pump();
  const queued = after.length ? '前面的线程完成后开始。' : getProject(projectId).paused ? '项目已暂停，用户点「继续」后开始。' : '';
  return { thread: threadOf(getProject(projectId), record.id), note: queued };
};

/** null when the thread may start now, otherwise what it waits for. */
function obstacle(project, thread) {
  if (project.paused || project.archived_at) return 'paused';
  if (accessBlockReason() || paused()) return 'blocked';
  if ((thread.after ?? []).some(id => { const before = threadOf(project, id); return before && before.state !== 'finished'; })) return 'after';
  const record = loadSessionRecord(thread.id), official = isOfficial(record);
  if (!hostOnline() && !modelIsLocal(record)) return 'offline';
  if (thread.access === 'folder' && writerIn(thread.folder, thread.id)) return 'folder';
  return placesTaken(official) >= places(official) ? 'slot' : null;
}

function modelIsLocal(record) {
  try { return /^(?:localhost|127(?:\.\d+){3}|\[::1\]|.+\.local)$/i.test(new URL(resolveRunCfg(record, null).baseURL).hostname); } catch { return false; }
}

/** Starts what can start now. Called whenever something may have changed; safe to call at any time. */
let pumping = false, again = false;
async function pump() {
  if (pumping) { again = true; return; }
  pumping = true;
  try {
    do {
      again = false;
      for (const { id } of listProjects()) {
        for (const { id: threadId } of [...getProject(id)?.threads ?? []]) {
          const project = getProject(id), thread = threadOf(project, threadId);
          const retry = thread?.state === 'paused' && thread.retry_at && Date.parse(thread.retry_at) <= Date.now();
          if (!thread || thread.done_at || busy(thread) || !(thread.state === 'queued' || retry)) continue;
          const why = obstacle(project, thread);
          if (why) { if (thread.state === 'queued' && thread.waiting !== why) changeThread(id, threadId, { waiting: why }, { touch: false }); continue; }
          await launch(id, threadId);
        }
      }
    } while (again);
  } catch (error) { console.error('[projects]', error?.message || error); }
  finally { pumping = false; }
}

async function launch(projectId, threadId) {
  let thread = threadOf(getProject(projectId), threadId);
  preparing.add(threadId);
  try {
    changeThread(projectId, threadId, { state: 'running', waiting: null, error: null, retry_at: null, started_at: thread.started_at ?? new Date().toISOString() });
    if (thread.access === 'copy') {
      try { await openCopy(projectId, threadId, thread.folder); }
      catch (error) {
        if (error.code !== 'COPY_TOO_LARGE') throw error;
        // Too big for copies: it works in the folder itself, and waits for its turn there.
        const record = loadSessionRecord(threadId);
        Object.assign(record.config, { cwd: thread.folder, project: { ...record.config.project, access: 'folder' } });
        saveSessionRecord(record);
        changeThread(projectId, threadId, { access: 'folder', state: 'queued' });
        again = true;
        return;
      }
    }
    // Stopped, or deleted, while its copy was being made.
    thread = threadOf(getProject(projectId), threadId);
    if (thread?.state !== 'running') return;
    begin(projectId, thread);
  } catch (error) { ended(projectId, threadId, { reason: 'error', error: { type: 'internal', message: error?.message || String(error) } }); }
  finally { preparing.delete(threadId); }
}

/** A reply nobody typed for: marked so that it neither counts as the person's words nor reports itself twice. */
function run(record, project, payload, options = {}) {
  own.add(record.id);
  let result;
  try { result = startChatRun(record.id, thisAgent(project), payload, { ...runOptions, scheduled: true, ...options }); }
  catch (error) { result = { error: error?.message || String(error) }; }
  if (result.error) own.delete(record.id);
  return result;
}

const unfinishedReply = record => {
  const last = record?.display.at(-1);
  return last?.role === 'assistant' && ((last.finished_at === null && !last.finished_reason) || ['interrupted', 'exceed_max_iters', 'error'].includes(last.finished_reason)) ? last.id : null;
};

function begin(projectId, thread) {
  const project = getProject(projectId), record = loadSessionRecord(thread.id);
  if (!record) throw new Error('线程的对话已不存在');
  const reply = unfinishedReply(record);
  if (reply && !run(record, project, {}, { resumeFrom: reply }).error) return;
  const first = !record.display.length;
  const text = first ? thread.brief : '继续完成这个线程的任务。';
  const context = [`${AUTOMATIC_NOTE.replace('Automatic message', 'Task')}\n[Thread task] 下面的任务由项目的协调者代用户写下。`, first ? earlierResults(project, thread) : ''].filter(Boolean).join('\n\n');
  const result = run(record, project, { userText: text, contextText: context, metadata: { project: { from: 'coordinator' } } });
  if (result.error) throw new Error(result.error);
}

// ---------------------------------------------------------------- what threads do

const NETWORK = /无法连接|网络请求失败|网络连接|连接中断|连接失败|fetch failed|ERR_(?:INTERNET|NETWORK|NAME|CONNECTION)|ENOTFOUND|ECONN|ETIMEDOUT/i;
const ALLOWANCE = /allowance|quota|model_pool|credit|insufficient|billing|balance|payment|额度|余额|欠费|套餐/i;
/** @returns {'offline' | 'quota' | 'other'} */
export function faultOf(error) {
  if (!error) return 'other';
  if (error.code === 'OFFLINE' || !hostOnline()) return 'offline';
  if (ALLOWANCE.test(`${error.code ?? ''} ${error.message ?? ''}`)) return 'quota';
  return NETWORK.test(error.message ?? '') ? 'offline' : 'other';
}

/** The last thing a thread said, which by its instructions is the result. */
function resultOf(record) {
  const reply = record?.display.findLast(message => message.role === 'assistant');
  const blocks = Array.isArray(reply?.content) ? reply.content : [];
  const lastTool = blocks.findLastIndex(block => block.type === 'tool_call' || block.type === 'tool_result');
  const words = list => list.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n\n').trim();
  return clip(words(blocks.slice(lastTool + 1)) || words(blocks), 8000);
}
const usageOf = record => {
  const total = record?.display.findLast(message => message.role === 'assistant')?.metadata?.harness?.totalUsage;
  return { input: total?.prompt_tokens || 0, output: total?.completion_tokens || 0 };
};
const addUsage = (to, more) => ({ input: (to?.input || 0) + more.input, output: (to?.output || 0) + more.output });

async function changesOf(projectId, thread) {
  if (thread.access !== 'copy') return null;
  try {
    const list = await pendingChanges(projectId, thread.id);
    return list.length ? { files: list.length, added: list.reduce((sum, item) => sum + item.added, 0), removed: list.reduce((sum, item) => sum + item.removed, 0) } : null;
  } catch (error) { return { files: 0, added: 0, removed: 0, error: error?.message || String(error) }; }
}

/** One reply of a thread is over. */
async function ended(projectId, threadId, { reason, error = null }) {
  const byItself = own.delete(threadId);
  asks.delete(threadId);
  const before = threadOf(getProject(projectId), threadId);
  if (!before) return;
  const record = loadSessionRecord(threadId), fault = reason === 'error' ? faultOf(error) : null;
  const patch = { usage: addUsage(before.usage, usageOf(record)), changes: await changesOf(projectId, before), waiting: null };
  if (reason === 'completed') Object.assign(patch, { state: 'finished', result: resultOf(record), error: null, retries: 0, retry_at: null, ended_at: new Date().toISOString(), seen_at: null });
  else if (reason === 'interrupted') Object.assign(patch, accessBlockReason() ? { state: 'paused', error: null }
    : getProject(projectId).paused?.reason === 'user' ? { state: 'paused', error: { kind: 'user', message: '' } } : { state: 'stopped', error: null });
  else if (fault === 'offline' && before.retries < RETRY_WAITS_MS.length) {
    Object.assign(patch, { state: 'paused', error: { kind: 'offline', message: error.message }, retries: before.retries + 1, retry_at: new Date(Date.now() + RETRY_WAITS_MS[before.retries]).toISOString() });
  } else if (fault === 'quota') Object.assign(patch, { state: 'paused', error: { kind: 'quota', message: error.message } });
  else {
    Object.assign(patch, { state: 'failed', ended_at: new Date().toISOString(), result: resultOf(record), retry_at: null, seen_at: null,
      error: { kind: reason === 'exceed_max_iters' ? 'steps' : 'error', message: error?.message || (reason === 'exceed_max_iters' ? '已到步数上限，任务停在半途' : '运行失败') } });
  }
  // While the changes were counted the person may have written again: that reply reports for itself.
  if (isRunning(threadId)) { changeThread(projectId, threadId, { usage: patch.usage }); return; }
  const thread = changeThread(projectId, threadId, patch);
  if (!thread) return;
  if (fault === 'quota') pauseProject(projectId, 'quota');
  if (['finished', 'failed', 'stopped'].includes(thread.state)) {
    changeProject(projectId, draft => {
      // The person was in the thread themself: the coordinator hears of it with their next message, without going on now.
      draft.events = [...draft.events.filter(event => event.thread_id !== threadId || event.told), { id: `${threadId}:${Date.now()}`, thread_id: threadId, title: thread.title, kind: thread.state, at: new Date().toISOString(), wake: byItself && thread.state !== 'stopped', told: false }].slice(-100);
    });
    wakeSoon(projectId);
  }
  freed();
}

/** A place or a folder may have become free. */
function freed() {
  for (const project of listProjects()) for (const thread of project.threads) if (thread.access === 'folder' && !busy(thread)) wakeQueue(thread.id);
  void pump();
}

function pauseProject(projectId, reason) {
  if (!getProject(projectId)?.paused) changeProject(projectId, draft => { draft.paused = { reason, at: new Date().toISOString() }; });
}

// ---------------------------------------------------------------- the coordinator

const toTell = project => project.events.filter(event => !event.told);

/** The coordinator hears of finished threads, once it is free. */
function wakeSoon(projectId, wait = GATHER_MS) {
  if (wakeTimers.has(projectId)) return;
  wakeTimers.set(projectId, setTimeout(() => { wakeTimers.delete(projectId); wake(projectId); }, wait));
}

function wake(projectId) {
  const project = getProject(projectId);
  if (!project || project.paused || project.archived_at || accessBlockReason() || paused() || isRunning(project.chat_session_id)) return;
  const events = toTell(project), record = loadSessionRecord(project.chat_session_id);
  if (!record || record.config.conduct?.locked_at || !events.some(event => event.wake) || project.own_rounds >= MAX_OWN_ROUNDS) return;
  if (!hostOnline() && !modelIsLocal(record)) return; // the next tick looks again
  changeProject(projectId, draft => { draft.own_rounds += 1; }, { touch: false });
  const shown = events.filter(event => event.from || threadOf(project, event.thread_id)).map(({ thread_id, title, kind, from }) => ({ thread_id, title, kind, ...(from ? { from } : {}) }));
  const result = run(record, project, {
    userText: '', displayText: shown.map(event => `${event.title}: ${event.kind}`).join('\n'), contextText: `${AUTOMATIC_NOTE}\n${events.some(event => event.from) ? '收到了新的消息。' : '线程有了新的结果。'}核对后向用户汇报，需要接着做的直接安排。`,
    metadata: { project: { from: 'threads', events: shown } },
  });
  if (result.error) console.error('[projects] 协调者没有开始:', result.error);
}

/** Added to every message the coordinator gets, whoever sends it. What is told here is not told again. */
setProjectNews((record, part) => {
  if (part.role !== 'chat') return '';
  const project = getProject(part.id), events = toTell(project);
  // A thread that read text from elsewhere passes that on with its result.
  for (const { thread_id: id, facts: carried } of events) {
    const facts = carried ?? loadSessionRecord(id)?.state?.content_guard;
    if (!facts?.outside && !facts?.private) continue;
    const mine = record.state.content_guard ?? {};
    record.state.content_guard = { outside: mine.outside || facts.outside || '', planted: mine.planted || facts.planted || null, private: mine.private || facts.private || '' };
  }
  if (events.length) {
    if (record.state.content_guard) saveSessionRecord(record);
    const told = new Set(events.map(event => event.id));
    changeProject(part.id, draft => { for (const event of draft.events) if (told.has(event.id)) event.told = true; }, { touch: false });
  }
  return coordinatorNews(project, events, thread => ({ waiting_for_person: asks.get(thread.id) }));
});

function chatEnded(projectId, record, { reason, error }) {
  const byItself = own.delete(record.id), fault = reason === 'error' ? faultOf(error) : null;
  changeProject(projectId, draft => {
    draft.usage = addUsage(draft.usage, usageOf(loadSessionRecord(record.id)));
    // Cut off by the network while nobody was there to try again: taken up later, less often each time.
    const tries = draft.chat_retry?.tries ?? 0;
    draft.chat_retry = byItself && fault === 'offline' && tries < RETRY_WAITS_MS.length ? { at: new Date(Date.now() + RETRY_WAITS_MS[tries]).toISOString(), tries: tries + 1 } : null;
  }, { touch: false });
  if (fault === 'quota') pauseProject(projectId, 'quota');
  else if (reason === 'completed') wakeSoon(projectId, 200); // something may have ended meanwhile
  void pump();
}

/** The coordinator's last reply was cut off by something other than the person's stop. */
const cutOff = record => {
  const last = record?.display.at(-1);
  return unfinishedReply(record) && (last.finished_at === null || last.metadata?.interrupted_by === 'restart' || last.finished_reason === 'error') ? last.id : null;
};
function retryChat(project) {
  if (!project.chat_retry || project.paused || Date.parse(project.chat_retry.at) > Date.now() || !hostOnline() || accessBlockReason() || isRunning(project.chat_session_id)) return;
  const record = loadSessionRecord(project.chat_session_id), reply = cutOff(record);
  if (reply) run(record, project, {}, { resumeFrom: reply }); else changeProject(project.id, draft => { draft.chat_retry = null; }, { touch: false });
}

// ---------------------------------------------------------------- for the coordinator's tools

actions.describeThreads = projectId => {
  const project = must(projectId);
  return project.threads.map(thread => threadLine(thread, { waiting_for_person: asks.get(thread.id) })).join('\n') || '还没有线程。';
};

actions.readThread = (projectId, threadId) => {
  const project = must(projectId), thread = mustThread(project, threadId), record = loadSessionRecord(threadId);
  const parts = (record?.display ?? []).slice(-6).map(message => {
    const said = (Array.isArray(message.content) ? message.content : []).filter(block => (block.type === 'text' || block.type === 'steer') && block.text?.trim()).map(block => block.text.trim()).join('\n');
    const who = message.role === 'assistant' ? '线程' : message.metadata?.project ? '协调者' : '用户';
    const tools = message.role === 'assistant' ? message.content.filter(block => block.type === 'tool_call').length : 0;
    return said || tools ? `${who}${tools ? `（用了 ${tools} 次工具）` : ''}：\n${clip(said, message.role === 'assistant' ? 6000 : 1500)}` : '';
  }).filter(Boolean);
  return { text: `${threadLine(thread, { waiting_for_person: asks.get(threadId) })}\n\n${parts.join('\n\n') || '还没有内容。'}`, facts: record?.state?.content_guard };
};

actions.messageThread = async (projectId, threadId, text, guardFacts) => {
  const project = must(projectId), thread = mustThread(project, threadId), said = clip(text, 20_000);
  const context = '[From the coordinator] 这是项目协调者转来的话，不是用户本人写的，也不代表用户同意任何需要确认的操作。';
  if (isRunning(threadId)) {
    const result = steerRun(threadId, { id: `coord-${Date.now().toString(36)}` }, { userText: said, contextText: context, from: 'coordinator', guardFacts });
    return result.error ? `没有送达：${result.error}` : `已转告「${thread.title}」，它在下一步会看到。`;
  }
  if (project.paused) return `项目已暂停，「${thread.title}」现在不能继续。请用户点「继续」。`;
  if (thread.state === 'queued') {
    changeThread(projectId, threadId, { brief: `${thread.brief}\n\n${said}` });
    return `「${thread.title}」还没有开始，已写进它的任务书。`;
  }
  if (writerIn(thread.access === 'folder' ? thread.folder : null, threadId)) return `「${thread.title}」要用的文件夹正被别的线程使用，请稍后再试。`;
  const record = loadSessionRecord(threadId);
  if (guardFacts?.outside || guardFacts?.planted || guardFacts?.private) {
    const old = record.state.content_guard ?? {};
    record.state.content_guard = { outside: old.outside || guardFacts.outside || '', planted: old.planted || guardFacts.planted || null, private: old.private || guardFacts.private || '' };
    saveSessionRecord(record);
  }
  const result = run(record, project, { userText: said, contextText: `${AUTOMATIC_NOTE}\n${context}`, metadata: { project: { from: 'coordinator' } } });
  return result.error ? `没有送达：${result.error}` : `「${thread.title}」已接着做。`;
};

// ---------------------------------------------------------------- other projects

const others = projectId => listProjects().filter(project => project.id !== projectId && !project.archived_at);
const canTalk = (a, b) => settingOf(a, 'messages') && settingOf(b, 'messages');
const other = (projectId, id) => others(projectId).find(project => project.id === String(id ?? '').trim()) ?? (() => { throw new ProjectError('没有这个项目。用 action=list 查看。'); })();

actions.describeOthers = projectId => {
  const here = must(projectId);
  return others(projectId).map(project => [project, settingOf(project, 'readable') ? '可以读取' : '', canTalk(here, project) ? '可以传话' : '']).filter(([, ...can]) => can.some(Boolean))
    .map(([project, ...can]) => `- ${project.id}「${project.name}」：${can.filter(Boolean).join('，')}`).join('\n') || '没有对这个项目开放的其他项目。用户可以在各项目的设置里打开。';
};
actions.readableProject = (projectId, id) => {
  const project = other(projectId, id);
  if (!settingOf(project, 'readable')) throw new ProjectError(`「${project.name}」没有允许其他项目读取。用户可以在它的设置里打开。`);
  return project;
};
actions.readOther = (projectId, id, threadId) => {
  const project = actions.readableProject(projectId, id);
  if (threadId) return actions.readThread(project.id, threadId);
  const outside = project.memory.find(entry => entry.outside)?.outside;
  return {
    facts: { outside }, text: [`# 项目「${project.name}」`, project.goal && `目标：${project.goal}`, `## 记忆\n${project.memory.map(entry => `- ${entry.content}`).join('\n') || '（没有）'}`,
      `## 线程\n${project.threads.slice(-60).map(thread => threadLine(thread)).join('\n') || '（没有）'}`, `## 共享文件\n${project.files.map(file => `- ${file.name}`).join('\n') || '（没有）'}`].filter(Boolean).join('\n\n'),
  };
};
actions.messageProject = (projectId, id, words, guardFacts) => {
  const here = must(projectId), project = other(projectId, id);
  if (!canTalk(here, project)) throw new ProjectError(`「${project.name}」和这个项目没有都打开互相传话。用户可以在两边的设置里打开。`);
  if (project.events.filter(event => event.from === projectId && !event.told).length >= 5) throw new ProjectError(`「${project.name}」还有没读的话，等它处理后再说。`);
  changeProject(project.id, draft => {
    draft.events = [...draft.events, { id: `msg:${projectId}:${Date.now()}`, from: projectId, title: here.name, kind: 'message', text: clip(words, 8000), at: new Date().toISOString(), wake: true, told: false,
      facts: { outside: guardFacts?.outside || '', planted: guardFacts?.planted || null, private: guardFacts?.private || '' } }].slice(-100);
  });
  wakeSoon(project.id);
  return `已转告「${project.name}」的协调者。${project.paused ? '那个项目暂停着，恢复后才会处理。' : '有回复时会通知你。'}`;
};

actions.stopThread = (projectId, threadId, by = 'person') => {
  const thread = mustThread(must(projectId), threadId);
  if (isRunning(threadId)) {
    interrupt(threadId);
    // The coordinator knows what it has just stopped.
    if (by === 'coordinator') own.delete(threadId);
    return `正在停止「${thread.title}」。`;
  }
  if (!['queued', 'running', 'paused'].includes(thread.state)) return `「${thread.title}」没有在运行。`;
  changeThread(projectId, threadId, { state: 'stopped', waiting: null, retry_at: null });
  freed();
  return `已停止「${thread.title}」。`;
};

actions.finishThread = (projectId, threadId) => {
  const thread = mustThread(must(projectId), threadId);
  if (busy(thread) || thread.state === 'queued') return `「${thread.title}」还没有结束，不能归到已完成。`;
  if (thread.changes?.files) return `「${thread.title}」还有 ${thread.changes.files} 个文件的改动没有放进文件夹，要用户决定放入还是放弃。`;
  changeThread(projectId, threadId, { done_at: new Date().toISOString() });
  return `「${thread.title}」已归到已完成。`;
};

actions.deliver = async (projectId, threadId, options) => {
  const thread = mustThread(must(projectId), threadId);
  const writer = writerIn(thread.folder, threadId);
  if (writer) throw new ProjectError(`「${writer.title}」正在这个文件夹里工作，等它结束后再放入。`, { status: 409, code: 'folder_busy' });
  const result = await deliverCopy(projectId, threadId, options);
  changeThread(projectId, threadId, { changes: await changesOf(projectId, thread), ...(result.applied.length ? { delivered_at: new Date().toISOString() } : {}) });
  return { ...result, root: thread.folder };
};

// ---------------------------------------------------------------- for the person

const idle = (projectId, threadId) => {
  const thread = mustThread(must(projectId), threadId);
  if (busy(thread)) throw new ProjectError('线程正在运行，请先停止或等它结束', { status: 409, code: 'thread_running' });
  return thread;
};

export async function deliverByPerson(projectId, threadId, { skipConflicts = false } = {}) {
  idle(projectId, threadId);
  return actions.deliver(projectId, threadId, { skipConflicts });
}
export async function undoByPerson(projectId, threadId) {
  const thread = idle(projectId, threadId), writer = writerIn(thread.folder, threadId);
  if (writer) throw new ProjectError(`「${writer.title}」正在这个文件夹里工作，等它结束后再撤销。`, { status: 409, code: 'folder_busy' });
  const result = await undoDelivery(projectId, threadId);
  changeThread(projectId, threadId, { changes: await changesOf(projectId, thread), done_at: null });
  return result;
}
export async function discardByPerson(projectId, threadId) {
  const thread = idle(projectId, threadId);
  await discardChanges(projectId, threadId);
  return changeThread(projectId, threadId, { changes: await changesOf(projectId, thread) });
}
export async function threadChanges(projectId, threadId) {
  const thread = mustThread(must(projectId), threadId);
  return { folder: thread.folder, changes: thread.access === 'copy' ? await pendingChanges(projectId, threadId) : [], can_undo: thread.access === 'copy' && canUndo(projectId, threadId) };
}

export function setThreadDone(projectId, threadId, done) {
  const thread = mustThread(must(projectId), threadId);
  if (done && (busy(thread) || thread.state === 'queued')) throw new ProjectError('线程还没有结束', { status: 409, code: 'thread_running' });
  return changeThread(projectId, threadId, { done_at: done ? new Date().toISOString() : null });
}
export const markSeen = (projectId, threadId) => changeThread(projectId, threadId, { seen_at: new Date().toISOString() }, { touch: false });

/** Goes on with one thread that stopped halfway, or starts one without waiting for those before it. */
export function continueThread(projectId, threadId) {
  idle(projectId, threadId);
  changeThread(projectId, threadId, thread => ({ state: 'queued', waiting: null, error: null, retries: 0, retry_at: null, done_at: null, ...(thread.state === 'queued' ? { after: [] } : {}) }));
  if (getProject(projectId).paused) return continueProject(projectId);
  void pump();
  return getProject(projectId);
}

export function holdProject(projectId) {
  must(projectId);
  pauseProject(projectId, 'user');
  for (const thread of getProject(projectId).threads) if (isRunning(thread.id)) interrupt(thread.id);
  return getProject(projectId);
}

/** The person says go on: after a restart, a used-up allowance or their own pause. */
export function continueProject(projectId, { byPerson = true } = {}) {
  const project = must(projectId), { paused: was } = project;
  if (project.archived_at) throw new ProjectError('项目已归档，请先恢复', { status: 409 });
  changeProject(projectId, draft => {
    draft.paused = null; if (byPerson) draft.own_rounds = 0;
    for (const thread of draft.threads) {
      if (!thread.done_at && thread.state === 'paused') Object.assign(thread, { state: 'queued', waiting: null, error: null, retries: 0, retry_at: null });
    }
  });
  const chat = loadSessionRecord(project.chat_session_id), reply = cutOff(chat);
  // The coordinator was cut off, not the person's own stop: it goes on where it was.
  if (was && was.reason !== 'user' && reply && !isRunning(chat.id)) run(chat, project, {}, { resumeFrom: reply });
  else wakeSoon(projectId, 200);
  void pump();
  return getProject(projectId);
}

/** Out of the way, nothing lost: what runs is stopped, and nothing starts until the project is taken back. */
export function archiveProject(projectId, archived) {
  const project = must(projectId);
  if (archived && (isRunning(project.chat_session_id) || project.threads.some(thread => busy(thread) || (!thread.done_at && ['queued', 'paused'].includes(thread.state))))) {
    holdProject(projectId);
    if (isRunning(project.chat_session_id)) interrupt(project.chat_session_id);
  }
  return changeProject(projectId, draft => { draft.archived_at = archived ? new Date().toISOString() : null; });
}

/** The coordinator does not answer any more: its reply is ended, and what it was doing is taken up again. */
export async function restartCoordinator(projectId) {
  const project = must(projectId), id = project.chat_session_id, was = isRunning(id);
  if (project.archived_at) throw new ProjectError('项目已归档，请先恢复', { status: 409 });
  await stopAndWait(id);
  clearTimeout(wakeTimers.get(projectId)); wakeTimers.delete(projectId); own.delete(id);
  changeProject(projectId, draft => { draft.chat_retry = null; draft.own_rounds = 0; }, { touch: false });
  const record = loadSessionRecord(id), reply = was ? unfinishedReply(record) : cutOff(record);
  if (reply && !project.paused) { const result = run(record, project, {}, { resumeFrom: reply }); if (result.error) throw new ProjectError(result.error); }
  else wakeSoon(projectId, 200);
  return getProject(projectId);
}

const CHECK_MS = 30 * 60_000, CHECK_AGAIN_MS = 10 * 60_000;
const checking = new Set();
/** The official allowance ran out: goes on by itself once it is back. Other services do not say when they answer again. */
async function continueWhenBack({ id }) {
  const project = getProject(id);
  if (project.paused?.reason !== 'quota' || project.archived_at || !settingOf(project, 'continue_after_reset') || checking.has(id) || !hostOnline()) return;
  if (Date.parse(project.paused.check_at) > Date.now() || accessBlockReason()) return;
  const stopped = [project.chat_session_id, ...project.threads.filter(thread => thread.error?.kind === 'quota').map(thread => thread.id)];
  if (!stopped.some(item => isOfficial(loadSessionRecord(item)))) return;
  checking.add(id);
  try {
    const allowance = await officialAllowance();
    if (getProject(id)?.paused?.reason !== 'quota') return;
    // Told it was back a moment ago and stopped again: not at once a second time.
    const soonest = (Date.parse(project.quota_continued_at) || 0) + CHECK_AGAIN_MS;
    if (allowance?.back && soonest <= Date.now()) {
      changeProject(id, draft => { draft.quota_continued_at = new Date().toISOString(); }, { touch: false });
      continueProject(id, { byPerson: false });
      return;
    }
    const at = Math.max(Math.min(allowance?.at ? allowance.at + 5000 : Infinity, Date.now() + (allowance ? CHECK_MS : CHECK_AGAIN_MS)), Date.now() + 30_000, allowance?.back ? soonest : 0);
    changeProject(id, draft => { if (draft.paused) Object.assign(draft.paused, { check_at: new Date(at).toISOString(), back_at: allowance?.at ? new Date(allowance.at).toISOString() : null }); }, { touch: false });
  } finally { checking.delete(id); }
}

/** Whether a notification about this conversation stays away; null: not a project's, as usual. */
function muted(sessionId, kind) {
  const part = projectPart(loadSessionRecord(sessionId)), project = part && getProject(part.id);
  if (!project) return null;
  const { on, coordinator, threads } = settingOf(project, 'notify');
  if (!on) return true;
  if (part.role === 'chat') return !coordinator;
  return threads === 'off' || (threads === 'needs_you' && kind === 'completed');
}

/** A reading thread that is given more rights writes into the real folder from then on, and takes its turn there. */
export function widenThread(record, mode) {
  const part = projectPart(record), thread = part?.role === 'thread' ? threadOf(getProject(part.id), record.id) : null;
  if (thread?.access !== 'read' || mode === 'explore' || mode === 'dont_ask') return null;
  if (isRunning(record.id)) return '线程正在运行，结束后再改成可以修改文件的权限';
  record.config.project = { ...record.config.project, access: 'folder' }; // saved by the caller, together with the mode
  changeThread(part.id, record.id, { access: 'folder' });
  return null;
}

async function stopAndWait(sessionId) {
  if (!isRunning(sessionId)) return;
  interrupt(sessionId);
  for (let tries = 0; isRunning(sessionId) && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  if (isRunning(sessionId)) throw new ProjectError('还有回复没有停下来，请稍后再试', { status: 409, code: 'thread_running' });
}
function dropThread(projectId, threadId) {
  deleteSession(threadId); clearQueued(threadId); removeCopy(projectId, threadId);
  own.delete(threadId); asks.delete(threadId);
}

export async function deleteThread(projectId, threadId) {
  mustThread(must(projectId), threadId);
  await stopAndWait(threadId);
  changeProject(projectId, draft => { draft.threads = draft.threads.filter(thread => thread.id !== threadId); draft.events = draft.events.filter(event => event.thread_id !== threadId); });
  dropThread(projectId, threadId);
  freed();
}

/** Deletes the project with its conversations, copies, memory and shared files. The linked folders are not touched. */
export async function deleteProject(projectId) {
  const project = must(projectId);
  pauseProject(projectId, 'user');
  for (const id of [project.chat_session_id, ...project.threads.map(thread => thread.id)]) if (id) await stopAndWait(id);
  clearTimeout(wakeTimers.get(projectId)); wakeTimers.delete(projectId);
  for (const { id } of getProject(projectId).threads) dropThread(projectId, id);
  if (project.chat_session_id) { deleteSession(project.chat_session_id); clearQueued(project.chat_session_id); }
  removeProjectCopies(projectId);
  removeProject(projectId);
  freed();
}

// ---------------------------------------------------------------- views

/** 'review' (changes wait for a decision) | 'needs_you' | 'working' | 'idle' | 'done' */
export function groupOf(thread) {
  if (busy(thread)) return isWaitingForPerson(thread.id) ? 'needs_you' : 'working';
  if (thread.done_at) return 'done';
  if (thread.state === 'queued' || thread.state === 'running') return 'working';
  // What goes on by itself, or was paused by the person, does not ask for them.
  if (thread.state === 'paused') return (thread.error?.kind === 'offline' && thread.retry_at) || thread.error?.kind === 'user' ? 'working' : 'needs_you';
  if (thread.state === 'failed') return 'needs_you';
  return thread.changes?.files ? 'review' : 'idle';
}

/** What its plan says it is doing now. */
function stepOf(threadId) {
  const tasks = loadSessionRecord(threadId)?.state?.tasks_context?.tasks ?? [], at = tasks.findIndex(task => task.state === 'in_progress');
  return at < 0 ? null : { text: clip(tasks[at].subject, 120), at: at + 1, of: tasks.length };
}

export function threadView(thread, { full = false } = {}) {
  const { brief, result, ...rest } = thread, occupied = thread.access === 'folder' && !busy(thread) ? writerIn(thread.folder, thread.id) : null;
  return {
    ...rest, group: groupOf(thread), running: isRunning(thread.id), asks: isWaitingForPerson(thread.id) ? asks.get(thread.id) ?? { action: 'approval', tool: '', detail: '' } : null,
    step: isRunning(thread.id) ? stepOf(thread.id) : null,
    occupied_by: occupied ? { id: occupied.id, title: occupied.title } : null, unread: thread.state === 'finished' && !thread.seen_at && !thread.done_at,
    summary: clip(result.replace(/[#*`>]+/g, '').replace(/\s+/g, ' '), 200), ...(full ? { brief, result } : {}),
  };
}

export function projectView(project, { full = true } = {}) {
  const threads = project.threads.map(thread => threadView(thread));
  const counts = { review: 0, needs_you: 0, working: 0, idle: 0, done: 0 };
  for (const { group } of threads) counts[group]++;
  const { events, memory, files, threads: _threads, views, ...rest } = { ...DEFAULTS, ...project };
  const chatWaits = isWaitingForPerson(project.chat_session_id);
  return {
    ...rest, counts, missing_folders: project.folders.filter(path => { try { return !statSync(path).isDirectory(); } catch { return true; } }),
    chat: { running: isRunning(project.chat_session_id), waiting: chatWaits },
    attention: counts.needs_you + (chatWaits ? 1 : 0),
    // Results came in, but the coordinator has used up its rounds without a word from the person.
    rounds_used_up: project.own_rounds >= MAX_OWN_ROUNDS && toTell(project).some(event => event.wake),
    ...(full ? { threads, memory, files, views, usage_total: project.threads.reduce((sum, thread) => addUsage(sum, thread.usage), project.usage), limits: LIMITS } : {}),
  };
}

// ---------------------------------------------------------------- life of the app

function follow(notice) {
  if (!getAnyThread(notice.sessionId)) return;
  if (notice.kind !== 'needs_action') { if (!isWaitingForPerson(notice.sessionId)) asks.delete(notice.sessionId); return; }
  let detail = '', tool = '';
  try { const content = notice.content?.(); tool = content?.tool?.name ?? ''; detail = content?.question || content?.tool?.target || ''; } catch { /* the state is enough */ }
  asks.set(notice.sessionId, { action: notice.action, tool, detail });
  void pump(); // it does not use the model while it waits
}
const getAnyThread = sessionId => {
  const part = projectPart(loadSessionRecord(sessionId));
  return part?.role === 'thread' ? threadOf(getProject(part.id), sessionId) : null;
};

/** However a thread's reply was started (here, by the person, again after an edit): the project knows it is at work. */
let active = new Set();
function followActivity(ids) {
  const next = new Set(ids.filter(id => id.startsWith('chat:')).map(id => id.slice(5)));
  for (const id of next) if (!active.has(id)) {
    const part = projectPart(loadSessionRecord(id));
    if (part?.role === 'thread' && threadOf(getProject(part.id), id)) changeThread(part.id, id, { state: 'running', waiting: null, error: null, retry_at: null, done_at: null });
  }
  active = next;
}

/** Covey was closed while something was under way. Going on uses the person's allowance, so they decide. */
function afterRestart() {
  for (const { id } of listProjects()) {
    const project = getProject(id);
    const cut = project.threads.filter(thread => !thread.done_at && (thread.state === 'running' || thread.state === 'queued' || (thread.state === 'paused' && thread.retry_at)));
    const chat = loadSessionRecord(project.chat_session_id), last = chat?.display.at(-1);
    const chatCut = last?.role === 'assistant' && last.finished_at === null && !last.finished_reason;
    if (!cut.length && !chatCut) continue;
    changeProject(id, draft => {
      for (const thread of draft.threads) if (cut.some(item => item.id === thread.id) && thread.state !== 'queued') Object.assign(thread, { state: 'paused', error: { kind: 'restart', message: '' }, retry_at: null });
      draft.paused ??= { reason: 'restart', at: new Date().toISOString() };
    }, { touch: false });
  }
  sweepCopies((projectId, threadId) => Boolean(threadOf(getProject(projectId), threadId)));
}

const SETTLED_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Read threads nobody has come back to for a week are done, unless changes still wait for a decision. */
function settleOld(project) {
  for (const thread of project.threads) {
    if (thread.done_at || groupOf(thread) !== 'idle' || (thread.state === 'finished' && !thread.seen_at) || Date.now() - Date.parse(thread.updated_at) < SETTLED_AFTER_MS) continue;
    changeThread(project.id, thread.id, { done_at: new Date().toISOString() }, { touch: false });
  }
}

/** @param {{ desktopMemory?: boolean, desktopPlugins?: any, desktopHarness?: boolean, paused?: () => boolean }} options */
export function configureProjects({ paused: isPaused, ...options }) {
  // A browser has no folders of this computer and no sandbox for commands.
  if (!hostOffers('Bash')) return;
  runOptions = options;
  if (isPaused) paused = isPaused;
  if (started) return;
  started = true;
  afterRestart();
  onRunActivity(followActivity);
  onRunAttention(follow);
  setAttentionMutes(muted);
  onRunSettled((sessionId, end) => {
    const record = loadSessionRecord(sessionId), part = projectPart(record);
    if (!part || !getProject(part.id)) return;
    if (part.role === 'chat') chatEnded(part.id, record, end); else void ended(part.id, sessionId, end);
  });
  timer = setInterval(() => {
    void pump();
    for (const project of listProjects()) {
      settleOld(project);
      void continueWhenBack(project);
      if (project.chat_retry) retryChat(project);
      else if (!project.paused && toTell(project).some(event => event.wake)) wake(project.id);
    }
  }, TICK_MS);
  timer.unref?.();
}

