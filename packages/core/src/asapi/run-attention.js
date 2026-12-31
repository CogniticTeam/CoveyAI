// 任务需要用户注意的时刻：完成、失败、需要处理（权限确认 / 提问 / 子代理确认）。
//
// bridge.js 的 push() 把每条会话事件交给 classifyRunEvent；命中的才通知订阅者
// （桌面主进程据此发系统通知）。分类只看事件类型和 id；通知要显示的内容由
// notice.content() 现取（见 run-content.js），不需要的订阅者（如历史同步）不会碰到正文，
// 序列化或打印 notice 也不会带出来。

/** @typedef {'completed'|'failed'|'needs_action'|'resolved'} AttentionKind */

/**
 * @param {any} event 推给前端的同一条 AgentEvent
 * @returns {null | { kind: AttentionKind, key: string, reason?: string, action?: 'approval'|'question' }}
 */
export function classifyRunEvent(event) {
  if (!event || typeof event !== 'object') return null;
  if (event.type === 'REPLY_END') {
    const reply = String(event.reply_id || '');
    const reason = String(event.finished_reason || '');
    if (reason === 'completed') return { kind: 'completed', key: `end:${reply}`, reason };
    // 用户自己点了停止：不打扰。
    if (reason === 'interrupted') return { kind: 'resolved', key: `end:${reply}`, reason };
    // 对话被锁定：输入框的位置已经说明，不是任务失败。
    if (event.error?.type === 'conversation_closed') return { kind: 'resolved', key: `end:${reply}`, reason };
    // error / exceed_max_iters / 未知收尾都算没完成。
    return { kind: 'failed', key: `end:${reply}`, reason: reason || 'error' };
  }
  if (event.type === 'REQUIRE_USER_CONFIRM') {
    const ids = (event.tool_calls || []).map(call => call?.id).filter(Boolean).sort().join(',');
    return { kind: 'needs_action', action: 'approval', key: `confirm:${event.reply_id || ''}:${ids}` };
  }
  if (event.type === 'USER_CONFIRM_RESULT') return { kind: 'resolved', key: `confirm-result:${event.reply_id || ''}` };
  if (event.type !== 'CUSTOM') return null;
  const value = event.value || {};
  switch (event.name) {
    case 'user_question_requested':
      return value.ask_id ? { kind: 'needs_action', action: 'question', key: `question:${value.ask_id}` } : null;
    case 'subagent_require_user_confirm':
      return value.worker_session_id && value.reply_id
        ? { kind: 'needs_action', action: 'approval', key: `subagent:${value.worker_session_id}:${value.reply_id}` }
        : null;
    case 'user_question_answered':
    case 'user_question_cancelled':
    case 'subagent_user_confirm_result':
    case 'confirm_invalidated':
      return { kind: 'resolved', key: `${event.name}` };
    default:
      return null;
  }
}

const listeners = new Set();
/** @type {null | ((sessionId: string, kind: AttentionKind) => boolean | null)} true: no notification; null: as usual */
let mutes = null;
/** Projects have notification settings of their own (projects/manager.js). */
export function setAttentionMutes(decide) { mutes = decide; }

/**
 * 订阅所有会话的注意事件。listener 收到
 * { sessionId, agentId, kind, key, reason?, action?, content? }；返回取消订阅函数。
 */
export function onRunAttention(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function broadcast(notice) {
  for (const listener of listeners) {
    try { listener(notice); } catch { /* 通知失败绝不影响任务本身 */ }
  }
}

/** extra.brief：定时简报；extra.content：取通知内容的函数，事件发出时立即调用才准确。 */
export function emitRunAttention(sessionId, agentId, event, extra) {
  if (!listeners.size || !sessionId) return;
  const hit = classifyRunEvent(event);
  if (!hit) return;
  const notice = {
    sessionId, agentId: agentId || null, ...hit,
    ...(extra?.brief ? { brief: true } : {}),
    // 用户不需要为它收到通知：项目会用协调者的汇报代替线程自己的“已完成”。
    ...(hit.kind !== 'resolved' && (mutes?.(sessionId, hit.kind) ?? (extra?.quiet && hit.kind === 'completed')) ? { quiet: true } : {}),
    ...(extra?.content && hit.kind !== 'resolved' ? { content: extra.content } : {}),
  };
  broadcast(notice);
}
