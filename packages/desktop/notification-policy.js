// 提示音和系统通知的细分规则，主进程（系统通知）和界面（提示音）共用。
// - 每种任务通知（完成、出错、需要处理）可单独关闭；总开关仍在外层。
// - 免打扰时段：开始和结束都是本地时间 HH:MM，可以跨午夜（22:00–08:00）；
//   开始等于结束视为没有时段。时段内可选择仍提醒“需要处理”。

export const NOTIFICATION_KINDS = ['completed', 'failed', 'needs_action'];

export const DEFAULT_QUIET_HOURS = Object.freeze({ enabled: false, start: '22:00', end: '08:00', allowNeedsAction: true });
export const DEFAULT_NOTIFICATION_KINDS = Object.freeze({ completed: true, failed: true, needs_action: true });

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight for "HH:MM", or null. */
export function parseClock(value) {
  const match = TIME.exec(typeof value === 'string' ? value.trim() : '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function sanitizeQuietHours(raw) {
  const out = { ...DEFAULT_QUIET_HOURS };
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (parseClock(raw.start) !== null) out.start = raw.start.trim();
  if (parseClock(raw.end) !== null) out.end = raw.end.trim();
  if (typeof raw.allowNeedsAction === 'boolean') out.allowNeedsAction = raw.allowNeedsAction;
  return out;
}

export function sanitizeNotificationKinds(raw) {
  const out = { ...DEFAULT_NOTIFICATION_KINDS };
  if (!raw || typeof raw !== 'object') return out;
  for (const kind of NOTIFICATION_KINDS) if (typeof raw[kind] === 'boolean') out[kind] = raw[kind];
  return out;
}

/** Whether `date` (local time) falls inside the quiet hours. */
export function isQuietTime(date, quietHours) {
  const quiet = sanitizeQuietHours(quietHours);
  if (!quiet.enabled) return false;
  const start = parseClock(quiet.start);
  const end = parseClock(quiet.end);
  if (start === end) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Task notification kind ('completed' | 'failed' | 'needs_action'), or the sound event names. */
const kindOf = event => (event === 'reply_done' ? 'completed' : event === 'error' ? 'failed' : event === 'need_confirm' ? 'needs_action' : event);

/** Quiet hours let this event through? ("needs action" may stay on.) */
export function passesQuietHours(event, quietHours, date = new Date()) {
  if (!isQuietTime(date, quietHours)) return true;
  return kindOf(event) === 'needs_action' && sanitizeQuietHours(quietHours).allowNeedsAction;
}

/** Should the system notification for `kind` be shown? `prefs` = { kinds, quietHours }. */
export function shouldShowTaskNotification(kind, prefs, date = new Date()) {
  const kinds = sanitizeNotificationKinds(prefs?.kinds);
  if (kinds[kind] === false) return false;
  return passesQuietHours(kind, prefs?.quietHours, date);
}
