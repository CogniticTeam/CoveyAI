// 定时任务：到点让 Covey 执行用户写下的任务，或生成一份简报（briefs.js）。
//
// 持久化：
//   ~/.tora/schedules.json       任务数组；字段与旧版「自动化」兼容，旧记录首次读取时升级并留一份备份
//   ~/.tora/schedule-runs.json   执行记录 { scheduleId: [run] }，新的在前
//
// 到点判断不看“现在是不是那一分钟”，而是找 (handled_until, 现在] 之间最近的一个计划时刻：
//   - 每 20 秒看一次；handled_until 在运行前落盘，重启、休眠或改时钟都不会重复运行；
//   - 电脑休眠、Covey 没开、没有网络、上一次还没结束：时刻保持待运行，条件恢复后只补最近的一次；
//   - 晚于 MAX_DELAY_MS 就不再运行，执行记录里写“已错过”。
// 真正的运行由 setScheduleFireHandler 注入（schedule-runs.js），本模块不依赖会话与模型。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TORA_DIR } from '../config.js';
import { sanitizeBrief } from './briefs.js';
import { validateCron, cronMatches, tzParts } from './cron.js';
import { dueBetween, latestDue, nextDue, parseLocalTime, toLocalTime } from './schedule-times.js';

const SCHEDULES_PATH = join(TORA_DIR, 'schedules.json');
const BACKUP_PATH = join(TORA_DIR, 'schedules.before-1.1.14.json');
const RUNS_PATH = join(TORA_DIR, 'schedule-runs.json');
const RECORD_VERSION = 2;
const TICK_MS = 20_000;
/** 两次检查隔了这么久，说明电脑刚从休眠中醒来。 */
const WAKE_GAP_MS = 90_000;
/** 晚于这么久就不再补运行。界面文案写明了 12 小时，改动时要一起改。 */
export const MAX_DELAY_MS = 12 * 60 * 60_000;
/** 比计划晚这么多才算“补运行”。 */
const LATE_MS = 5 * 60_000;
const MAX_RUNS_PER_SCHEDULE = 50;
/** 同一时刻有很多任务时，同时进行的不超过这么多；等用户确认的不算。 */
const MAX_RUNNING = 2;

let timer = null;
let lastTick = 0;
let fireHandler = null;
let conditions = { paused: () => false, online: () => true, busy: () => false };
/** sessionId → { scheduleId, runId, status }：正在进行的定时运行。 */
const activeRuns = new Map();
/** scheduleId → 'busy' | 'offline' | 'paused'：已到点但还不能运行的原因。 */
const waiting = new Map();

const id = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2));
  renameSync(temp, path);
}

/** 读不出来的文件先改名留底，不能让下一次保存把它覆盖成空的。 */
function readJson(path, valid, empty) {
  if (!existsSync(path)) return empty;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (valid(value)) return value;
  } catch { /* 见下 */ }
  try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* 下次再试 */ }
  return empty;
}

// ---------------- 任务 ----------------

/** 无人值守时最宽只到“自动”：风险操作照样等用户确认，命令仍在沙箱里。“完全访问”两样都没有。 */
export function unattendedMode(mode) {
  if (mode === 'bypass') return 'auto';
  return ['auto', 'default', 'accept_edits', 'explore', 'dont_ask'].includes(mode) ? mode : 'dont_ask';
}

/** 旧版「自动化」的“仅一次”只有日和月，没有年份：按创建时间之后的第一次算。 */
function onceAtOf(record) {
  const fields = String(record.data.cron_expression ?? '').trim().split(/\s+/);
  if (fields.length !== 5 || fields[4] !== '*' || !fields.slice(0, 4).every((field) => /^\d+$/.test(field))) return null;
  const due = nextDue({ ...record.data, once_at: null, ended_at: null }, new Date(record.created_at));
  return due && toLocalTime(due, record.data.timezone || 'UTC');
}

/** 把旧版「自动化」的记录升级成定时任务。内容、时间、模型和执行记录都保留。 */
function upgrade(record, runs, now) {
  const data = { ...record.data };
  const onceAt = data.once_at ?? onceAtOf(record);
  // 从上次运行算起：简报和一次性任务刚错过的那次照样补上。其他任务以前错过就算了，升级后也不突然补跑。
  const since = [runs[0]?.at, data.started_at, record.created_at].filter((at) => Number.isFinite(Date.parse(at))).sort().at(-1);
  return {
    ...record, data: { ...data, once_at: onceAt, brief: sanitizeBrief(data.brief), permission_mode: unattendedMode(data.permission_mode) },
    handled_until: (data.brief || onceAt) && since ? since : now.toISOString(),
    version: RECORD_VERSION,
  };
}

function readSchedules() {
  const list = readJson(SCHEDULES_PATH, Array.isArray, []);
  if (list.every((record) => record?.version >= RECORD_VERSION)) return list;
  if (!existsSync(BACKUP_PATH)) writeJson(BACKUP_PATH, list);
  const runs = readRuns(), now = new Date();
  const upgraded = list.filter((record) => record?.id && record.data)
    .map((record) => (record.version >= RECORD_VERSION ? record : upgrade(record, runs[record.id] ?? [], now)));
  writeJson(SCHEDULES_PATH, upgraded);
  return upgraded;
}

export function listSchedules() {
  return readSchedules().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

export const getSchedule = (scheduleId) => readSchedules().find((record) => record.id === scheduleId) ?? null;

function change(scheduleId, apply) {
  const list = readSchedules(), record = list.find((item) => item.id === scheduleId);
  if (!record) return null;
  apply(record);
  writeJson(SCHEDULES_PATH, list);
  return record;
}

/** 时间写得不对时抛错；“仅一次”必须是将来的时间。 */
function checkTime(data, now) {
  if (!data.once_at) return validateCron(data.cron_expression);
  const at = parseLocalTime(data.once_at, data.timezone || 'UTC');
  if (!at) throw new Error('once_at 必须是 YYYY-MM-DDTHH:mm');
  if (at <= now) throw new Error('请选择一个将来的时间');
}

/** 新建任务。body 字段对齐前端 CreateScheduleRequest。 */
export function createSchedule(body = {}) {
  const now = new Date(), at = now.toISOString();
  const data = {
    name: String(body.name || '未命名任务'),
    description: String(body.description ?? ''),
    enabled: body.enabled !== false,
    timezone: String(body.timezone || 'UTC'),
    // “仅一次”同时写着日和月的 cron，旧版本读到也认得。
    cron_expression: String(body.cron_expression || '').trim(),
    once_at: body.once_at || null,
    started_at: at,
    ended_at: body.ended_at || null,
    chat_model_config: body.chat_model_config || null,
    stateful: !!body.stateful,
    permission_mode: unattendedMode(body.permission_mode),
    // 定时简报（briefs.js）：有值时到点生成简报指令、只读运行
    brief: sanitizeBrief(body.brief),
    workspace_mode: body.workspace_mode === 'covey' ? 'covey' : 'corvo',
    locale: String(body.locale || ''),
    source: 'USER',
    source_session_id: '',
  };
  checkTime(data, now);
  const record = {
    id: id('sch_'), created_at: at, updated_at: at, user_id: 'local', agent_id: String(body.agent_id || ''),
    data, handled_until: at, version: RECORD_VERSION,
  };
  writeJson(SCHEDULES_PATH, [...readSchedules(), record]);
  return record;
}

const TIME_FIELDS = ['timezone', 'cron_expression', 'once_at', 'ended_at'];
const UPDATABLE = ['name', 'description', 'enabled', 'stateful', 'permission_mode', 'brief', 'chat_model_config', 'locale', ...TIME_FIELDS];

/** 更新任务（patch 为 data 层字段）。返回新记录；不存在返回 null；时间不对抛错。 */
export function updateSchedule(scheduleId, patch = {}) {
  return change(scheduleId, (record) => {
    const now = new Date(), next = { ...record.data };
    for (const key of UPDATABLE) if (patch[key] !== undefined) next[key] = patch[key];
    next.brief = sanitizeBrief(next.brief);
    next.permission_mode = unattendedMode(next.permission_mode);
    next.enabled = !!next.enabled;
    const moved = TIME_FIELDS.some((key) => next[key] !== record.data[key]), resumed = next.enabled && !record.data.enabled;
    if (moved || resumed) {
      checkTime(next, now);
      // 换了时间或重新开启：只看以后的时刻，不补暂停期间的。
      record.handled_until = now.toISOString();
      waiting.delete(scheduleId);
    }
    if (!next.enabled) waiting.delete(scheduleId);
    record.data = next;
    record.updated_at = now.toISOString();
  });
}

/** 删除任务和它的执行记录。运行产生的对话是普通对话，保留。 */
export function deleteSchedule(scheduleId) {
  writeJson(SCHEDULES_PATH, readSchedules().filter((record) => record.id !== scheduleId));
  waiting.delete(scheduleId);
  const runs = readRuns();
  if (runs[scheduleId]) {
    delete runs[scheduleId];
    writeJson(RUNS_PATH, runs);
  }
  return { ok: true };
}

/** 界面用的任务：带上下次运行时间、等待原因和最近一次执行。 */
export function describeSchedules(now = new Date()) {
  const runs = readRuns();
  return listSchedules().map((record) => {
    const handled = new Date(record.handled_until ?? now), next = record.data.enabled ? nextDue(record.data, handled > now ? handled : now) : null;
    return {
      ...record, next_run_at: next?.toISOString() ?? null, waiting: waiting.get(record.id) ?? null,
      last_run: runs[record.id]?.[0] ?? null,
    };
  });
}

/** 日历用：这段时间里已有的执行和将来的计划时刻。 */
export function scheduleCalendar(from, to, now = new Date()) {
  const runs = readRuns(), out = [], start = new Date(Math.max(from.getTime() - 1, now.getTime()));
  for (const record of readSchedules()) {
    for (const run of runs[record.id] ?? []) {
      const at = new Date(run.at);
      if (at >= from && at <= to) out.push({ schedule_id: record.id, at: run.at, run });
    }
    if (record.data.enabled) for (const at of dueBetween(record.data, start, to)) out.push({ schedule_id: record.id, at: at.toISOString(), run: null });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------------- 执行记录 ----------------
//
// run：{ id, session_id, at, scheduled_for, trigger, status, error? }
//   trigger  schedule 到点 / late 补运行 / manual 立即运行
//   status   running / needs_action / completed / failed / stopped / interrupted / missed
// 旧记录只有 { session_id, at }，没有 status（界面按对话结果显示，见 routes/schedules.js）。

const readRuns = () => readJson(RUNS_PATH, (value) => value && typeof value === 'object' && !Array.isArray(value), {});

export const listRuns = (scheduleId) => readRuns()[scheduleId] ?? [];

function addRun(scheduleId, run) {
  const all = readRuns();
  all[scheduleId] = [run, ...(all[scheduleId] ?? [])].slice(0, MAX_RUNS_PER_SCHEDULE);
  writeJson(RUNS_PATH, all);
  return run;
}

function changeRun(scheduleId, runId, patch) {
  const all = readRuns(), run = all[scheduleId]?.find((item) => item.id === runId);
  if (!run) return; // 任务已经删除
  Object.assign(run, patch);
  writeJson(RUNS_PATH, all);
}

/** 一次定时运行的进展。不是定时运行的会话直接忽略。 */
export function noteRunProgress(sessionId, status, error = '') {
  const active = activeRuns.get(sessionId);
  if (!active || active.status === status) return;
  active.status = status;
  if (status !== 'running' && status !== 'needs_action') activeRuns.delete(sessionId);
  changeRun(active.scheduleId, active.runId, { status, ...(error ? { error } : {}) });
}

/** 启动时：上次没跑完就退出的，记为中断。 */
export function closeInterruptedRuns() {
  const all = readRuns();
  let changed = false;
  for (const run of Object.values(all).flat()) {
    if (!['running', 'needs_action'].includes(run.status) || activeRuns.has(run.session_id)) continue;
    run.status = 'interrupted';
    changed = true;
  }
  if (changed) writeJson(RUNS_PATH, all);
}

// ---------------- 运行 ----------------

/**
 * 注入运行动作。handler 建好对话后先调用 begin(sessionId)，再开始运行；返回会话 id，失败抛错。
 * @param {null | ((schedule: object, options: { catchUpFrom: Date|null, now: Date, begin: (sessionId: string) => void }) => Promise<string|null>|string|null)} handler
 */
export function setScheduleFireHandler(handler) { fireHandler = typeof handler === 'function' ? handler : null; }

/**
 * 能不能运行，由外面回答。paused：整个应用暂不接受任务；online：这个任务要用的网络；busy：它要接着用的对话正忙。
 * @param {{ paused?: () => boolean, online?: (schedule: object) => boolean, busy?: (schedule: object) => boolean }} next
 */
export function setScheduleConditions(next = {}) { conditions = { paused: () => false, online: () => true, busy: () => false, ...next }; }

const isRunning = (record) => [...activeRuns.values()].some((run) => run.scheduleId === record.id) || conditions.busy(record);

function obstacle(record) {
  if (conditions.paused()) return 'paused';
  if (isRunning(record) || [...activeRuns.values()].filter((run) => run.status === 'running').length >= MAX_RUNNING) return 'busy';
  return conditions.online(record) ? null : 'offline';
}

async function launch(record, { trigger, due = null, now }) {
  const run = addRun(record.id, {
    id: id('run_'), session_id: null, at: now.toISOString(), scheduled_for: due?.toISOString() ?? null, trigger, status: 'running',
  });
  const begin = (sessionId) => {
    activeRuns.set(sessionId, { scheduleId: record.id, runId: run.id, status: 'running' });
    changeRun(record.id, run.id, { session_id: sessionId });
  };
  try {
    const sessionId = await fireHandler?.(record, { catchUpFrom: trigger === 'late' ? due : null, now, begin }) ?? null;
    if (!sessionId) throw new Error('任务没有开始');
    if (!activeRuns.has(sessionId)) changeRun(record.id, run.id, { session_id: sessionId });
    return sessionId;
  } catch (error) {
    // 不自动重试：模型、登录或额度的问题重试也一样，用户可以在界面上再运行一次。
    for (const [sessionId, active] of activeRuns) if (active.runId === run.id) activeRuns.delete(sessionId);
    changeRun(record.id, run.id, { session_id: null, status: 'failed', error: error?.message || String(error) });
    return null;
  }
}

/** 检查一轮，运行到点的任务。@returns {Promise<{ scheduleId: string, sessionId: string|null }[]>} */
export async function evaluateSchedules(now = new Date()) {
  const fired = [];
  for (const { id: scheduleId } of listSchedules()) {
    const record = getSchedule(scheduleId); // 前一个任务启动期间可能被改过
    if (!record?.data.enabled) { waiting.delete(scheduleId); continue; }
    const handled = Date.parse(record.handled_until);
    // 时钟曾经走快、后来调回来：从现在重新算，否则要等到那个将来的时刻才恢复。
    if (!Number.isFinite(handled) || handled > now.getTime() + 24 * 60 * 60_000) {
      change(scheduleId, (item) => { item.handled_until = now.toISOString(); });
      continue;
    }
    const due = latestDue(record.data, new Date(handled), now);
    if (!due) {
      waiting.delete(scheduleId);
      if (!nextDue(record.data, new Date(Math.max(handled, now.getTime())))) change(scheduleId, (item) => { item.data.enabled = false; }); // 已到结束日期
      continue;
    }
    const missed = now.getTime() - due.getTime() > MAX_DELAY_MS;
    const reason = missed ? null : obstacle(record);
    if (reason) { waiting.set(scheduleId, reason); continue; }
    waiting.delete(scheduleId);
    // 先记下“处理过了”再运行：中途退出宁可少跑一次，也不重复。
    change(scheduleId, (item) => {
      item.handled_until = now.toISOString();
      if (item.data.once_at) item.data.enabled = false;
    });
    if (missed) {
      addRun(scheduleId, { id: id('run_'), session_id: null, at: now.toISOString(), scheduled_for: due.toISOString(), trigger: 'schedule', status: 'missed' });
      continue;
    }
    const late = now.getTime() - due.getTime() > LATE_MS;
    fired.push({ scheduleId, sessionId: await launch(record, { trigger: late ? 'late' : 'schedule', due, now }) });
  }
  return fired;
}

/** 立即运行一次，不影响原来的计划。@returns {Promise<{ sessionId?: string|null, busy?: true } | null>} null：任务不存在 */
export async function runScheduleNow(scheduleId, now = new Date()) {
  const record = getSchedule(scheduleId);
  if (!record) return null;
  if (isRunning(record)) return { busy: true };
  return { sessionId: await launch(record, { trigger: 'manual', now }) };
}

function tick() {
  const now = Date.now(), awake = now - lastTick < WAKE_GAP_MS;
  lastTick = now;
  // 刚醒来时网络和登录还没恢复，等下一轮；到点的任务不会丢。
  if (awake) evaluateSchedules().catch((error) => console.error('[schedules]', error?.message || error));
}

/** 启动调度单例（幂等；interval unref 不阻止进程退出）。 */
export function startScheduler() {
  if (timer) return timer;
  lastTick = Date.now();
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  return timer;
}

export function stopScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
}

export { validateCron, cronMatches, tzParts };
