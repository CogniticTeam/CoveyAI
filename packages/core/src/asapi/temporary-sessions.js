// 临时对话：整段只留在本进程内存里，不写 sessions/、事件日志、分支快照和工具输出文件。
// 关闭对话、关闭窗口或退出应用后即不存在。唯一会落盘的是文件检查点（回滚改动要用），随对话一起删除。
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { CHECKPOINTS_DIR, clearCheckpoints } from '../tools/checkpoint.js';

const PREFIX = 'temp-';
const records = new Map(); // id -> { record, outputs: Map<string, string>, snapshots: Map<string, Buffer> }

export const isTemporarySessionId = id => typeof id === 'string' && id.startsWith(PREFIX);
export const temporarySessionId = () => `${PREFIX}${randomUUID()}`;
export const temporarySessionIds = () => [...records.keys()];

/** 与从磁盘读取一致：每次都是独立副本，改动要保存才生效。 */
export function readTemporarySession(id) {
  const entry = records.get(id);
  return entry ? structuredClone(entry.record) : null;
}

export function addTemporarySession(record) {
  records.set(record.id, { record: structuredClone(record), outputs: new Map(), snapshots: new Map() });
}

/** 已关闭的对话不会因为迟到的保存而重新出现。 */
export function writeTemporarySession(record) {
  const entry = records.get(record.id);
  if (entry) entry.record = structuredClone(record);
}

/** 就地改内存里的记录，省去长回复每次进度都整份复制。 */
export function updateTemporarySession(id, change) {
  const entry = records.get(id);
  if (entry) change(entry.record);
}

export const temporaryPermissionMode = id => {
  const state = records.get(id)?.record.state;
  return state?.permission_mode ?? state?.permission_context?.mode ?? 'default';
};

/** 较大的工具结果，对应 tool-outputs.js 的文件。 */
export const temporaryToolOutputs = id => records.get(id)?.outputs ?? null;

/** 每轮的模型上下文，对应 store.js 的分支快照：重新生成最后一轮时据此还原。 */
export const temporarySnapshots = id => records.get(id)?.snapshots ?? null;

export function removeTemporarySession(id) {
  records.delete(id);
  clearCheckpoints(id);
}

/** 上次异常退出没来得及删的检查点。 */
export function sweepTemporaryCheckpoints() {
  let names = [];
  try { names = readdirSync(CHECKPOINTS_DIR); } catch { return; }
  for (const name of names) if (isTemporarySessionId(name) && !records.has(name)) clearCheckpoints(name);
}

process.once('exit', () => { for (const id of records.keys()) clearCheckpoints(id); });
