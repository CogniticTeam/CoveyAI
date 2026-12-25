// 定时任务（Schedule）：cron 定时触发 agent 运行。
//
// 持久化：
//   ~/.tora/schedules.json       —— 任务记录数组（结构对齐前端 ScheduleRecord）
//   ~/.tora/schedule-runs.json   —— 执行历史 { scheduleId: [{session_id, at}] }
//
// 运行时：startScheduler() 单例 setInterval（unref，不挂住进程退出），
//   每 20 秒按任务各自的时区做一次 5 段 cron 匹配；同一「分钟键」只触发一次。
//   触发动作通过 setScheduleFireHandler 注入（server.js 负责建会话 + startChatRun），
//   避免本模块与 bridge/store 形成循环依赖。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TORA_DIR } from '../config.js';
import { missedSlot, sanitizeBrief } from './briefs.js';
import { validateCron, cronMatches, tzParts } from './cron.js';

const SCHEDULES_PATH = join(TORA_DIR, 'schedules.json');
const RUNS_PATH = join(TORA_DIR, 'schedule-runs.json');
const TICK_MS = 20_000;
const MAX_RUNS_PER_SCHEDULE = 50;

let timer = null;
/** @type {(sched: object) => Promise<string|null>|string|null} */
let fireHandler = null;
// 已触发的「分钟键」，防止同一分钟内 tick 重复触发（进程内有效）
const firedKeys = new Set();

function ensureDir() {
  mkdirSync(dirname(SCHEDULES_PATH), { recursive: true });
}

function genId() {
  return 'sch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}


// ---------------- 持久化 CRUD ----------------

export function listSchedules() {
  if (!existsSync(SCHEDULES_PATH)) return [];
  let list = [];
  try { list = JSON.parse(readFileSync(SCHEDULES_PATH, 'utf8')) || []; }
  catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

export function getSchedule(id) {
  return listSchedules().find((s) => s.id === id) || null;
}

function saveSchedules(list) {
  ensureDir();
  writeFileSync(SCHEDULES_PATH, JSON.stringify(list, null, 2));
}

/** 新建任务。body 字段对齐前端 CreateScheduleRequest。 */
export function createSchedule(body = {}) {
  const now = new Date().toISOString();
  const record = {
    id: genId(),
    created_at: now,
    updated_at: now,
    user_id: 'local',
    agent_id: String(body.agent_id || ''),
    data: {
      name: String(body.name || '未命名任务'),
      description: String(body.description ?? ''),
      enabled: body.enabled !== false,
      timezone: String(body.timezone || 'UTC'),
      cron_expression: String(body.cron_expression || '').trim(),
      started_at: now,
      ended_at: null,
      chat_model_config: body.chat_model_config || null,
      stateful: !!body.stateful,
      permission_mode: String(body.permission_mode || 'dont_ask'),
      // 定时简报（briefs.js）：有值时到点生成简报指令、只读运行、错过可补跑
      brief: sanitizeBrief(body.brief),
      source: 'USER',
      source_session_id: '',
    },
  };
  const list = listSchedules();
  list.push(record);
  saveSchedules(list);
  return record;
}

const UPDATABLE = ['name', 'description', 'enabled', 'timezone', 'cron_expression', 'stateful', 'permission_mode', 'ended_at', 'brief'];

/** 更新任务（patch 为 data 层字段）。返回新记录；不存在返回 null。 */
export function updateSchedule(id, patch = {}) {
  const list = listSchedules();
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) return null;
  if (patch.cron_expression !== undefined) validateCron(patch.cron_expression);
  for (const key of UPDATABLE) {
    if (patch[key] !== undefined) list[idx].data[key] = key === 'brief' ? sanitizeBrief(patch[key]) : patch[key];
  }
  list[idx].updated_at = new Date().toISOString();
  saveSchedules(list);
  return list[idx];
}

export function deleteSchedule(id) {
  const list = listSchedules().filter((s) => s.id !== id);
  saveSchedules(list);
  // 执行历史一并清理
  const runs = readRunsAll();
  if (runs[id]) {
    delete runs[id];
    saveRunsAll(runs);
  }
  return { ok: true };
}

// ---------------- 执行历史 ----------------

function readRunsAll() {
  if (!existsSync(RUNS_PATH)) return {};
  try { return JSON.parse(readFileSync(RUNS_PATH, 'utf8')) || {}; }
  catch { return {}; }
}

function saveRunsAll(all) {
  ensureDir();
  writeFileSync(RUNS_PATH, JSON.stringify(all, null, 2));
}

/** 追加一条触发记录（session_id 可能为 null = 触发失败）。 */
export function recordRun(scheduleId, sessionId) {
  const all = readRunsAll();
  const arr = all[scheduleId] || [];
  arr.unshift({ session_id: sessionId, at: new Date().toISOString() });
  if (arr.length > MAX_RUNS_PER_SCHEDULE) arr.length = MAX_RUNS_PER_SCHEDULE;
  all[scheduleId] = arr;
  saveRunsAll(all);
}

export function listRuns(scheduleId) {
  return readRunsAll()[scheduleId] || [];
}

// ---------------- 调度运行时 ----------------

export function setScheduleFireHandler(fn) {
  fireHandler = typeof fn === 'function' ? fn : null;
}
let schedulePaused=()=>false;
const deferredSchedules=new Map();
export function setSchedulePauseProvider(fn){schedulePaused=typeof fn==='function'?fn:()=>false;}

let lastEvaluation = null;

/**
 * 定时简报的补跑：启动后第一轮、或距上一轮超过 90 秒（电脑睡眠、Covey 没开）时，
 * 找出 12 小时内错过且之后没有运行过的一次，补跑一次。普通自动化任务不补跑。
 */
function catchUps(schedules, now) {
  const gap = lastEvaluation === null || now - lastEvaluation > 90_000;
  lastEvaluation = now.getTime();
  if (!gap) return [];
  const out = [];
  for (const sched of schedules) {
    if (!sched.data?.enabled || !sched.data.brief) continue;
    const lastRun = listRuns(sched.id)[0]?.at;
    const since = [lastRun, sched.data.started_at, sched.created_at].filter(Boolean).sort().at(-1);
    const slot = missedSlot(sched.data.cron_expression, sched.data.timezone || 'UTC', since, now);
    if (slot) out.push({ key: `${sched.id}:catch-up:${slot.toISOString()}`, sched, slot });
  }
  return out;
}

/** 评估一轮：匹配到点的任务并触发（供定时器与测试调用）。 */
export async function evaluateSchedules(now = new Date()) {
  const fired = [];
  const current=listSchedules(),due=new Map(),catchUpOf=new Map();
  for (const { key, sched, slot } of catchUps(current, now)) {
    if (firedKeys.has(key)) continue;
    due.set(key, sched);
    catchUpOf.set(key, slot);
  }
  for(const [key,id] of deferredSchedules){const sched=current.find(item=>item.id===id&&item.data?.enabled);if(sched&&!firedKeys.has(key))due.set(key,sched);else deferredSchedules.delete(key);}
  for (const sched of current) {
    if (!sched.data?.enabled) continue;
    const parts = tzParts(now, sched.data.timezone || 'UTC');
    const key = `${sched.id}:${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
    if (firedKeys.has(key)) continue;
    if (!cronMatches(sched.data.cron_expression, parts)) continue;
    due.set(key,sched);
  }
  for(const [key,sched] of due){
    if(!getSchedule(sched.id)?.data?.enabled){deferredSchedules.delete(key);continue;}
    if(schedulePaused()){deferredSchedules.set(key,sched.id);continue;}
    deferredSchedules.delete(key);
    firedKeys.add(key);
    let sessionId = null;
    try {
      sessionId = fireHandler ? await fireHandler(sched, { catchUpFrom: catchUpOf.get(key) || null, now }) : null;
    } catch {
      // 触发失败不重试（分钟键已标记），避免失败风暴；历史里留 null 可审计
    }
    recordRun(sched.id, sessionId);
    fired.push({ scheduleId: sched.id, sessionId });
    // 一次性任务（日、月两段均固定）：触发后自动停用
    const seg = sched.data.cron_expression.trim().split(/\s+/);
    if (seg[2] !== '*' && seg[3] !== '*') updateSchedule(sched.id, { enabled: false });
  }
  if (firedKeys.size > 1000) {
    for (const k of [...firedKeys].slice(0, 500)) firedKeys.delete(k);
  }
  return fired;
}

/** 启动调度单例（幂等；interval unref 不阻止进程退出）。 */
export function startScheduler() {
  if (timer) return timer;
  evaluateSchedules().catch(() => {});
  timer = setInterval(() => { evaluateSchedules().catch(() => {}); }, TICK_MS);
  timer.unref?.();
  return timer;
}

export function stopScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
}

export { validateCron, cronMatches, tzParts };
