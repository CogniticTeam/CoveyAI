// 对话锁定：用户连续辱骂 AI 4 次，或在同一对话里累计 10 次，这个对话就不能再发消息，只能开始新对话。
//
// 判断和计数都在 Covey 服务端（auth-worker 的 tora-conduct.mjs），这里只发送新消息、记下结果并执行锁定：
// - 只检查用官方 DeepSeek 模型发送的新消息。自定义模型、本地模型和 ChatGPT 订阅的内容不会为此发给任何人；
//   官方 Claude 的消息也不检查，因为隐私政策没有写明它们会发给 DeepSeek 做这种检查。
// - 平时与回答同时进行，不增加等待。快到上限时先等结果，免得最后一条还得到回答。
// - 查不到结果（断网、超时、旧服务器）就当作没有问题，不影响聊天。
//
// 状态在 session.config.conduct：{ id, in_a_row, total, locked_at? }。id 是服务端计数用的对话编号；
// 编辑和分支会带着整份设置，所以仍算同一个对话，锁定也跟着走。没有辱骂过的对话没有这个字段。
import { builtinAuth, isOfficialDeepSeekModel } from '../builtin-models.js';
import { modelFetch } from '../model-transport.js';
import { inputToText } from './protocol.js';
import { loadSessionRecord, saveSessionRecord } from './store.js';

const TIMEOUT_MS = 8000;
/** 从这里开始，下一条可能就是最后一条。各留一条的余量：前一条的结果可能还没回来。 */
const NEAR = { in_a_row: 2, total: 8 };
/** 旧服务器没有这个接口：过一阵再问，不必每条都发。 */
const PAUSE_MS = 30 * 60_000;
let pausedUntil = 0;

export const LOCKED = '此对话已结束，请开始新对话';
export const isLocked = (record) => !!record?.config?.conduct?.locked_at;
const isNear = (conduct) => !!conduct && (conduct.in_a_row >= NEAR.in_a_row || conduct.total >= NEAR.total);
const clip = (text) => text.length <= 6000 ? text : `${text.slice(0, 4000)}\n…\n${text.slice(-2000)}`;

/** 服务端对一条消息的判断；没有判断出来时为 null。 */
async function ask(body) {
  const { baseURL, authToken } = builtinAuth({});
  if (!baseURL || !authToken || Date.now() < pausedUntil) return null;
  try {
    const response = await modelFetch(baseURL.replace(/\/+$/, '') + '/tochat/conduct', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken}`, 'x-tora-feature': 'tocode' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) pausedUntil = Date.now() + PAUSE_MS;
    if (!response.ok) return null;
    const { closed, inARow, total } = await response.json();
    return typeof closed === 'boolean' && Number.isSafeInteger(inARow) && Number.isSafeInteger(total) ? { closed, inARow, total } : null;
  } catch { return null; }
}

/** 写进记录；返回是否有变化。 */
function remember(record, verdict) {
  const before = record.config.conduct;
  if (!verdict.closed && !verdict.total && !before) return false;
  if (before?.locked_at || (before && !verdict.closed && before.in_a_row === verdict.inARow && before.total === verdict.total)) return false;
  record.config.conduct = {
    id: before?.id ?? record.id, in_a_row: verdict.inARow, total: verdict.total,
    ...(verdict.closed ? { locked_at: new Date().toISOString() } : {}),
  };
  return true;
}

/**
 * 检查刚发出的一条用户消息。
 * @param {any} session 正在运行的记录，消息已写入 display
 * @param {{ provider?: string, model?: string }} cfg
 * @param {{ id: string, text: string }} message
 * @param {{ active: () => any, changed: () => void }} run active 返回这个会话正在运行的记录（如果有）
 * @returns {null | { near: boolean, closed: Promise<boolean> }} 不需要检查时为 null
 */
export function checkConduct(session, cfg, { id, text }, { active, changed }) {
  if (cfg.provider !== 'tochat-official' || !isOfficialDeepSeekModel(cfg.model) || !text.trim()) return null;
  const { conduct } = session.config;
  const earlier = session.display.filter((message) => message.role === 'user' && message.id !== id && !message.metadata?.project)
    .slice(-3).map((message) => inputToText(message).slice(0, 400)).filter(Boolean);
  const closed = ask({ conversationID: conduct?.id ?? session.id, messageID: id, text: clip(text), earlier }).then((verdict) => {
    if (!verdict) return false;
    // 等待期间对话可能已删除、改名或换了设置：以现在的记录为准。
    const saved = loadSessionRecord(session.id);
    const latest = saved && (active() ?? saved);
    if (latest && remember(latest, verdict)) {
      saveSessionRecord(latest, { touch: false });
      if (verdict.closed) changed();
    }
    return verdict.closed;
  }).catch((error) => { console.error('[conduct] 保存检查结果失败:', error?.message || error); return false; });
  return { near: isNear(conduct), closed };
}

/** 测试用：忘掉“服务器没有这个接口”。 */
export function resetConductPause() { pausedUntil = 0; }
