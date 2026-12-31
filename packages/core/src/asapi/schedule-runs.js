// 定时任务真正运行的部分：为一次运行准备对话，开始运行，并把进展记到执行记录里。何时运行见 schedules.js。
import { loadConfig } from '../config.js';
import { hostOnline } from '../host.js';
import { accessBlockReason } from './access.js';
import { isRunning, resolveRunCfg, startChatRun } from './bridge.js';
import { briefPrompt, briefSessionName, previousBriefText } from './briefs.js';
import { onRunAttention } from './run-attention.js';
import { closeInterruptedRuns, listRuns, noteRunProgress, setScheduleConditions, setScheduleFireHandler, unattendedMode } from './schedules.js';
import { createSessionRecord, deleteSession, getAgent, listAgents, loadSessionRecord, saveSessionRecord } from './store.js';

const STATUS = { completed: 'completed', failed: 'failed', needs_action: 'needs_action' };

/** 会话的注意事件 → 执行记录的状态。 */
function follow(notice) {
  if (notice.kind !== 'resolved') {
    let error = '';
    if (notice.kind === 'failed') {
      try { error = notice.content?.()?.error?.message || ''; } catch { /* 没有原因也要记下失败 */ }
      if (notice.reason === 'exceed_max_iters') error ||= '已到步数上限，任务停在半途';
    }
    return noteRunProgress(notice.sessionId, STATUS[notice.kind], error);
  }
  // 回答了确认或提问，继续运行；回复以“中断”收尾则是用户停止了它。
  noteRunProgress(notice.sessionId, notice.reason === 'interrupted' ? 'stopped' : 'running');
}
let following = false;

const lastSession = (schedule) => {
  for (const run of listRuns(schedule.id)) {
    const record = run.session_id && loadSessionRecord(run.session_id);
    if (record) return record;
  }
  return null;
};

/** 开启“接着同一个对话”时，下一次运行用的对话。 */
function continuedSession(schedule) {
  if (!schedule.data.stateful || schedule.data.brief) return null;
  const record = lastSession(schedule);
  return record && !record.__journal_readonly ? record : null;
}

const LOCAL_HOST = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|.+\.local)$/i;
/** 模型在本机上时，没有网络也能运行。 */
function modelIsLocal(schedule) {
  try {
    const cfg = resolveRunCfg({ config: { chat_model_config: schedule.data.chat_model_config } }, null);
    return LOCAL_HOST.test(new URL(cfg.baseURL).hostname);
  } catch { return false; }
}

const dayLabel = (now, timeZone, locale) => {
  for (const language of [locale, 'zh-CN']) {
    try { if (language) return new Intl.DateTimeFormat(language, { timeZone, month: 'short', day: 'numeric' }).format(now); } catch { /* 换下一个 */ }
  }
  return '';
};

/** 对话的名字带日期，每天的结果在列表里分得清；接着同一个对话时只用任务名。 */
const sessionName = ({ name, stateful, locale }, now, timeZone) => [name, stateful ? '' : dayLabel(now, timeZone, locale)].filter(Boolean).join(' · ');

/** 说给模型的情况，不显示在对话里。 */
const situation = (schedule, now, timeZone) => '[Scheduled task]\n'
  + `- This message was sent by a schedule the person set up, not typed just now. Local time: ${now.toLocaleString('sv-SE', { timeZone })} (${timeZone}).\n`
  + '- The person may be away. Decide small things yourself and finish with the result. Actions that need their confirmation wait for it; do not look for a way around it.\n'
  + (schedule.data.stateful ? '- Earlier runs of the same task are above in this conversation.\n' : '');

/** @param {{ desktopMemory?: boolean, desktopPlugins?: any, desktopHarness?: boolean, paused: () => boolean }} options */
export function configureScheduleRuns({ desktopMemory = false, desktopPlugins = null, desktopHarness = false, paused }) {
  if (!following) { onRunAttention(follow); following = true; }
  closeInterruptedRuns();
  setScheduleConditions({
    paused: () => paused() || !!accessBlockReason(),
    online: (schedule) => hostOnline() || modelIsLocal(schedule),
    busy: (schedule) => { const record = continuedSession(schedule); return !!record && isRunning(record.id); },
  });

  setScheduleFireHandler((schedule, { catchUpFrom = null, now = new Date(), begin = () => {} } = {}) => {
    const { data } = schedule, { brief } = data, timeZone = data.timezone || 'UTC';
    // 旧任务可能属于已经移除的智能体角色，改由内置的 Covey 执行。
    const agent = getAgent(schedule.agent_id) ?? listAgents().find((item) => item.builtin === 'covey');
    if (!agent) throw new Error('agent 不存在');
    const continued = continuedSession(schedule);
    const record = continued ?? createSessionRecord({
      agent_id: agent.id, chat_model_config: data.chat_model_config || null, fallback_chat_model_config: null,
      coveyCfg: loadConfig(), cwd: null, origin: { type: 'schedule', schedule_id: schedule.id },
    });
    let userText = data.description || data.name || '';
    let contextText = '';
    if (brief) {
      // 定时简报：只读（explore + 禁用本机工具，见 briefs.js），按期命名，带上一期用于去重。
      userText = briefPrompt(brief, { now, timeZone, previous: previousBriefText(lastSession(schedule)), catchUpFrom });
      record.config.name = briefSessionName(brief, now, timeZone);
      record.config.brief = { schedule_id: schedule.id, ...(catchUpFrom ? { catch_up: true } : {}) };
    } else {
      contextText = situation(schedule, now, timeZone);
      if (!continued) record.config.name = sessionName(data, now, timeZone);
    }
    record.config.naming = { auto: false };
    if (continued && data.chat_model_config) record.config.chat_model_config = structuredClone(data.chat_model_config);
    if (!continued && data.workspace_mode === 'covey') record.config.workspace_mode = 'covey';
    const mode = brief ? 'explore' : unattendedMode(data.permission_mode);
    record.state = { ...record.state, permission_mode: mode, permission_context: { ...record.state?.permission_context, mode } };
    saveSessionRecord(record);
    begin(record.id);
    const run = startChatRun(record.id, agent, { userText, contextText },
      { desktopMemory, desktopHarness, desktopPlugins: brief ? null : desktopPlugins, scheduled: true });
    if (run.error) {
      if (!continued) deleteSession(record.id);
      throw new Error(run.error);
    }
    return record.id;
  });
}
