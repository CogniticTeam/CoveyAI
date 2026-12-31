// 运行中提交的下一条消息：每个会话一份队列，存成 asapi/message-queue/<会话>.json。
//
// 队列放在本地服务而不是界面里：切到别的对话、界面刷新后照样按顺序接着发。
// - 上一轮正常完成 → 发出最前面一条没有暂停的消息。
// - 停止、出错、步数用尽、应用重启 → 已排队的消息全部暂停（held），由用户决定继续、修改或删除。
// - 等待授权或回答问题时会话仍在运行，队列只是等着。
// 临时对话的队列只在内存里，随对话一起消失。
// 每条消息保留自己的附件、技能和模型。权限模式不随消息保存：始终以会话当前的选择为准，
// 否则用户收紧权限后，早先排队的消息会把权限放宽回去。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { ASAPI_DIR, sessionExists } from './store.js';
import { isTemporarySessionId } from './temporary-sessions.js';

const QUEUE_DIR = join(ASAPI_DIR, 'message-queue');
export const MAX_QUEUED = 20;

/** @type {Map<string, any[]>} */
const queues = new Map();
/** 由 server.js 注入，避免与 bridge.js 循环引用。 */
let runtime = null;

/**
 * @param {{ isRunning: (id: string) => boolean, notify: (id: string) => void,
 *   steer?: (id: string, item: any) => string | null,
 *   mustWait?: (id: string) => boolean,
 *   dispatch: (id: string, item: any, onRejected: (message: string) => void) => string | null }} next
 *   dispatch 同步返回错误说明；开始之后、写入历史之前才失败的，走 onRejected。
 */
export function configureMessageQueue(next) { runtime = next; }

const pathOf = (id) => join(QUEUE_DIR, `${id}.json`);

function load(id) {
  const cached = queues.get(id);
  if (cached) return cached;
  let items = [];
  if (!isTemporarySessionId(id) && existsSync(pathOf(id))) {
    try {
      const saved = JSON.parse(readFileSync(pathOf(id), 'utf8'));
      // 本次启动第一次读到：上次退出时还没发出，不能一打开就自动发。
      if (Array.isArray(saved?.items)) items = saved.items.map((item) => ({ ...item, held: item.held || 'restart', editing: false }));
    } catch {
      try { renameSync(pathOf(id), `${pathOf(id)}.corrupt-${Date.now()}`); } catch { /* 留不下就只能丢弃 */ }
    }
  }
  queues.set(id, items);
  return items;
}

function commit(id, items) {
  if (isTemporarySessionId(id)) { /* 不写文件 */ }
  else if (items.length) {
    mkdirSync(QUEUE_DIR, { recursive: true });
    const tmp = `${pathOf(id)}.tmp`;
    writeFileSync(tmp, JSON.stringify({ items }));
    renameSync(tmp, pathOf(id));
  } else {
    rmSync(pathOf(id), { force: true });
  }
  queues.set(id, items);
  runtime?.notify(id);
}

export function listQueued(id) { return load(id); }

export function enqueueMessage(id, message, { held = null } = {}) {
  const items = load(id);
  if (items.length >= MAX_QUEUED) return { error: `最多排队 ${MAX_QUEUED} 条消息`, code: 'queue_full' };
  commit(id, [...items, { ...message, id: randomUUID(), created_at: new Date().toISOString(), held, editing: false }]);
  dispatchNext(id); // 提交时这一轮可能刚好结束
  return {};
}

/** 正在修改的消息不会被发出，排在它后面的也等它。 */
export function updateQueued(id, itemId, { text, removeBlocks = [], editing }) {
  const items = load(id);
  const at = items.findIndex((item) => item.id === itemId);
  if (at < 0) return { error: '这条消息已发送或已删除', code: 'queue_item_gone' };
  const item = { ...items[at] };
  let content = item.input.content;
  content = content.filter((block) => block.type === 'text' || !removeBlocks.includes(block.id));
  if (typeof text === 'string') {
    const previous = content.find((block) => block.type === 'text');
    content = content.filter((block) => block.type !== 'text');
    if (text.trim()) content.push({ ...(previous ?? { id: randomUUID(), type: 'text' }), text: text.trim() });
  }
  if (!content.length) return { error: '消息不能为空', code: 'queue_item_empty' };
  item.input = { ...item.input, content };
  if (typeof editing === 'boolean') item.editing = editing;
  commit(id, items.with(at, item));
  dispatchNext(id);
  return {};
}

export function removeQueued(id, itemId) {
  const items = load(id);
  if (items.some((item) => item.id === itemId)) commit(id, items.filter((item) => item.id !== itemId));
  dispatchNext(id); // 删掉的可能正是挡在前面、处于修改中的那条
}

/** ids 里没有的（刚加入的）保持原有先后，排在最后。 */
export function reorderQueued(id, ids) {
  const rank = new Map(ids.map((itemId, index) => [itemId, index]));
  commit(id, load(id).toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0));
}

/** 用户决定继续：给了 itemId 就先发这一条（运行中则排到最前），否则全部恢复。 */
export function releaseQueued(id, itemId) {
  const items = load(id);
  const release = (item) => ({ ...item, held: null, error: undefined });
  if (itemId) {
    const target = items.find((item) => item.id === itemId);
    if (!target) return { error: '这条消息已发送或已删除', code: 'queue_item_gone' };
    commit(id, [{ ...release(target), editing: false }, ...items.filter((item) => item !== target)]);
  } else {
    commit(id, items.map(release));
  }
  dispatchNext(id);
  return {};
}

/**
 * 把一条排队的消息交给正在进行的任务，而不是等它结束。steer 同步返回错误说明或空值；
 * 成功后这条消息就离开队列。
 */
export function steerQueued(id, itemId) {
  const items = load(id);
  const target = items.find((item) => item.id === itemId);
  if (!target) return { error: '这条消息已发送或已删除', code: 'queue_item_gone' };
  if (!runtime?.isRunning(id)) return releaseQueued(id, itemId);
  const error = runtime.steer?.(id, target) ?? (runtime.steer ? null : '当前没有可以补充的任务');
  if (error) return { error, code: 'steer_refused' };
  commit(id, items.filter((item) => item !== target));
  return {};
}

/** 任务收尾时还没交出去的补充：放回最前，按普通消息继续。 */
export function putBackSteered(id, items) {
  commit(id, [...items.map((item) => ({ ...item, held: null, editing: false })), ...load(id)]);
}

export function holdQueued(id, reason) {
  const items = load(id);
  if (items.some((item) => !item.held)) commit(id, items.map((item) => (item.held ? item : { ...item, held: reason })));
}

/** 一轮结束（bridge 已清理完运行状态）。 */
export function queueRunSettled(id, finishedReason) {
  try {
    if (finishedReason === 'completed') dispatchNext(id);
    else holdQueued(id, finishedReason === 'interrupted' ? 'interrupted' : 'failed');
  } catch (e) { console.error('[queue] 处理排队消息失败:', e?.message || e); }
}

export function clearQueued(id) {
  queues.delete(id);
  rmSync(pathOf(id), { force: true });
}

/** 旧版本删除对话时不认识队列文件，启动时补删，不留下里面的文字。 */
export function sweepQueued() {
  let names = [];
  try { names = readdirSync(QUEUE_DIR); } catch { return; }
  for (const name of names) if (!sessionExists(name.split('.')[0])) rmSync(join(QUEUE_DIR, name), { force: true });
}

/** 对话清空之后：没有对话的队列都不留。 */
export function clearAllQueued() {
  for (const id of queues.keys()) if (isTemporarySessionId(id) || !sessionExists(id)) queues.delete(id);
  sweepQueued();
}

/** mustWait 的原因消失后，由知道原因的一方叫醒（项目线程等文件夹空出来）。 */
export function wakeQueue(id) { dispatchNext(id); }

function dispatchNext(id) {
  if (!runtime || runtime.isRunning(id) || runtime.mustWait?.(id)) return;
  const items = load(id);
  const next = items.find((item) => !item.held);
  if (!next || next.editing) return;
  const at = items.indexOf(next);
  // 没发成：放回原位并暂停，后面的也不再自动发。
  const restore = (message) => {
    const left = [...load(id)];
    left.splice(Math.min(at, left.length), 0, { ...next, error: message });
    commit(id, left.map((item) => (item.held ? item : { ...item, held: 'failed' })));
  };
  commit(id, items.filter((item) => item !== next));
  let error;
  try { error = runtime.dispatch(id, next, restore); }
  catch (e) { error = e?.message || String(e); }
  if (error) restore(error);
}
