// 正在干活的任务：对话 / 定时简报（bridge.js 的会话运行）。
//
// 桌面主进程据此在「运行时禁止系统睡眠」打开时阻止系统睡眠，全部结束后释放
// （见 packages/desktop/power.js）。这里只记 id（chat:<会话 id>），不带任何内容。

const active = new Set();
const listeners = new Set();

/** 标记某个任务开始 / 结束运行；状态没变时不通知。 */
export function setRunActivity(id, running) {
  if (!id) return;
  const key = String(id);
  if (running ? active.has(key) : !active.has(key)) return;
  if (running) active.add(key); else active.delete(key);
  const snapshot = [...active];
  for (const listener of listeners) {
    try { listener(snapshot); } catch { /* 电源管理出错绝不影响任务本身 */ }
  }
}

/** 当前正在运行的任务 id。 */
export function activeRuns() {
  return [...active];
}

/** 订阅变化：listener 收到当前运行中的 id 列表。返回取消订阅函数。 */
export function onRunActivity(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
