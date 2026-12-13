// 任务系统通知：任务完成、任务失败、需要你处理（批准操作 / 回答提问）。
//
// 事件来自 core 的 onRunAttention（所有会话，不止当前打开的那个）。这里决定：
// - 发不发：设置总开关关了不发；应用在前台且正显示这个任务时不发；
//   同一事件（会话 + 事件 key）只发一次；
// - 用什么级别：每个平台用 Electron 能给到的最高级别（见 taskNotificationOptions）；
// - 响什么：系统通知静音，改由界面播放 Covey 自己的提示音（同一时刻只响一个，
//   见 frontend/src/lib/sound.ts），避免系统音和提示音叠响。界面不在时才用系统默认音。
//
// 文案固定，不含会话标题、消息正文或工具参数：通知会出现在锁屏和通知中心。

import { sanitizeNotificationKinds, sanitizeQuietHours, shouldShowTaskNotification } from './notification-policy.js';

export const TASK_NOTIFICATION_GROUP = 'covey-tasks';

const COPY = {
  zh: {
    completed: ['任务已完成', 'Covey 完成了一个任务，点击查看结果。'],
    failed: ['任务失败', 'Covey 的任务出错停止了，点击查看原因。'],
    failedLimit: ['任务未完成', 'Covey 的任务达到步数上限后停止，点击查看并继续。'],
    approval: ['需要你批准', 'Covey 在等你批准一个操作，任务已暂停。'],
    question: ['需要你回答', 'Covey 有个问题要问你，任务已暂停。'],
  },
  'zh-Hant': {
    completed: ['任務已完成', 'Covey 完成了一個任務，點擊查看結果。'],
    failed: ['任務失敗', 'Covey 的任務出錯停止了，點擊查看原因。'],
    failedLimit: ['任務未完成', 'Covey 的任務達到步數上限後停止，點擊查看並繼續。'],
    approval: ['需要你批准', 'Covey 在等你批准一個操作，任務已暫停。'],
    question: ['需要你回答', 'Covey 有個問題要問你，任務已暫停。'],
  },
  en: {
    completed: ['Task complete', 'Covey finished a task. Click to see the result.'],
    failed: ['Task failed', 'A Covey task stopped with an error. Click to see what happened.'],
    failedLimit: ['Task not finished', 'A Covey task hit its step limit and stopped. Click to review and continue.'],
    approval: ['Approval needed', 'Covey is waiting for you to approve an action. The task is paused.'],
    question: ['Covey has a question', 'Covey needs your answer to continue. The task is paused.'],
  },
};

function copyLocale(language = '') {
  const value = String(language).toLowerCase().replaceAll('_', '-');
  if (/^zh-(?:hant|tw|hk|mo)/.test(value)) return 'zh-Hant';
  if (/^zh/.test(value)) return 'zh';
  return 'en';
}

function copyKey({ kind, action, reason }) {
  if (kind === 'completed') return 'completed';
  if (kind === 'failed') return reason === 'exceed_max_iters' ? 'failedLimit' : 'failed';
  if (kind === 'needs_action') return action === 'question' ? 'question' : 'approval';
  return null;
}

export function taskNotificationCopy(notice, language) {
  const key = copyKey(notice);
  if (!key) return null;
  const [title, body] = COPY[copyLocale(language)][key];
  return { title, body };
}

/** 完成/失败/需要处理 → 提示音事件（frontend/src/lib/sound.ts 的 SoundEvent）。 */
export function taskSoundEvent(kind) {
  return kind === 'completed' ? 'reply_done' : kind === 'failed' ? 'error' : kind === 'needs_action' ? 'need_confirm' : null;
}

/** os.release() 形如 10.0.22631；不是 Windows 10+ 时返回 0。 */
export function windowsBuild(release = '') {
  const match = /^10\.0\.(\d+)/.exec(String(release));
  return match ? Number(match[1]) : 0;
}

// Toast 的 urgent 场景从 Windows 10 2004（build 19041）起支持。
export const WINDOWS_URGENT_MIN_BUILD = 19041;

const xml = value => String(value).replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]);

export function windowsUrgentToastXml({ title, body, silent }) {
  return '<toast scenario="urgent" activationType="foreground" launch="covey-task">'
    + '<visual><binding template="ToastGeneric">'
    + `<text>${xml(title)}</text><text>${xml(body)}</text>`
    + '</binding></visual>'
    + (silent ? '<audio silent="true"/>' : '')
    + '</toast>';
}

/**
 * 每个平台 Electron 能给到的最高优先级：
 * - Windows 10 2004+：toastXml 的 scenario="urgent"（“重要通知”，用户在系统里
 *   允许后可穿透勿扰/专注）；更老的 Windows：urgency critical + timeoutType never
 *   （排在通知中心前面、不自动消失）。
 * - Linux：urgency critical（多数桌面环境不自动消失）。
 * - macOS：Electron 不提供 interruption level，只能是默认的 active 级别；
 *   是否常驻屏幕（“提醒”样式）、是否穿透专注模式由用户在系统设置里决定。
 */
export function taskNotificationOptions(notice, { language, platform, osRelease, silent, sessionId }) {
  const copy = taskNotificationCopy(notice, language);
  if (!copy) return null;
  const options = {
    id: `covey-task-${sessionId}`,
    groupId: TASK_NOTIFICATION_GROUP,
    title: copy.title,
    body: copy.body,
    silent: !!silent,
  };
  if (platform === 'win32') {
    if (windowsBuild(osRelease) >= WINDOWS_URGENT_MIN_BUILD) {
      options.toastXml = windowsUrgentToastXml({ ...copy, silent });
    } else {
      options.urgency = 'critical';
      options.timeoutType = 'never';
    }
  } else if (platform === 'linux') {
    options.urgency = 'critical';
  }
  return options;
}

/**
 * @param {object} deps
 * @param {typeof import('electron').Notification} deps.Notification
 * @param {() => import('electron').BrowserWindow | null} deps.getWindow
 * @param {(target: {sessionId: string, agentId: string|null}) => void} deps.openTask 点击通知
 * @param {(event: string) => boolean} deps.playSound 交给界面播放提示音，界面不在时返回 false
 */
export function createTaskNotifier({ Notification, getWindow, openTask, playSound, platform = process.platform, osRelease = '', log = console, now = () => new Date() }) {
  let enabled = true;
  // 每种通知的开关和免打扰时段（见 notification-policy.js）；缺省等于旧行为：全开、没有时段。
  let prefs = { kinds: sanitizeNotificationKinds(null), quietHours: sanitizeQuietHours(null) };
  let language = 'zh';
  let visibleSessionId = null;
  const seen = new Set();
  const active = new Map(); // sessionId -> { notice, kind }

  const remember = id => {
    seen.add(id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
  };

  function windowShowing(sessionId) {
    const win = getWindow();
    return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
      && !!sessionId && visibleSessionId === sessionId;
  }

  function close(sessionId, onlyKind) {
    const entry = active.get(sessionId);
    if (!entry || (onlyKind && entry.kind !== onlyKind)) return;
    active.delete(sessionId);
    try { entry.notice.close(); } catch { /* 已被系统移除 */ }
  }

  function handle(notice) {
    const { sessionId, kind, key } = notice || {};
    if (!sessionId || !kind) return { status: 'ignored' };
    if (kind === 'resolved') { close(sessionId, 'needs_action'); return { status: 'resolved' }; }
    const id = `${sessionId}|${kind}|${key}`;
    if (seen.has(id)) return { status: 'duplicate' };
    remember(id);
    if (!enabled) return { status: 'disabled' };
    if (windowShowing(sessionId)) {
      // 用户正看着这个任务：界面里已有卡片/结果和提示音，不再弹系统通知。
      close(sessionId);
      return { status: 'suppressed' };
    }
    // 正显示的会话由界面自己的事件流响提示音；其余会话请界面代为播放。
    const soundEvent = taskSoundEvent(kind);
    if (!shouldShowTaskNotification(kind, prefs, now())) {
      // 这类通知关掉了或在免打扰时段：不弹通知，提示音仍按界面自己的设置决定。
      if (visibleSessionId !== sessionId) playSound(soundEvent);
      return { status: 'filtered' };
    }
    if (!Notification.isSupported()) return { status: 'unsupported' };
    const uiPlays = visibleSessionId === sessionId ? !!getWindow() : !!playSound(soundEvent);
    const options = taskNotificationOptions(notice, { language, platform, osRelease, silent: uiPlays, sessionId });
    if (!options) return { status: 'ignored' };
    close(sessionId);
    let shown;
    try { shown = new Notification(options); }
    catch (error) { log.warn?.('[task-notifications] create failed:', error); return { status: 'failed' }; }
    const entry = { notice: shown, kind };
    active.set(sessionId, entry);
    const forget = () => { if (active.get(sessionId) === entry) active.delete(sessionId); };
    shown.on('click', () => { forget(); openTask({ sessionId, agentId: notice.agentId || null }); });
    shown.on('close', forget);
    shown.on('failed', (_event, error) => { forget(); log.warn?.('[task-notifications] show failed:', error); });
    try { shown.show(); }
    catch (error) { forget(); log.warn?.('[task-notifications] show threw:', error); return { status: 'failed' }; }
    return { status: 'shown', options };
  }

  return {
    handle,
    setEnabled(value) { enabled = value !== false; if (!enabled) for (const sessionId of [...active.keys()]) close(sessionId); },
    /** 细分设置：{ kinds: { completed, failed, needs_action }, quietHours }。非法值回到默认。 */
    setPreferences(value) {
      prefs = { kinds: sanitizeNotificationKinds(value?.kinds), quietHours: sanitizeQuietHours(value?.quietHours) };
    },
    setLanguage(value) { language = value || language; },
    /** 界面当前显示的会话；正被看着（窗口在前台）的会话收起它的通知。 */
    setVisibleSession(sessionId) {
      visibleSessionId = typeof sessionId === 'string' && sessionId ? sessionId : null;
      if (visibleSessionId && windowShowing(visibleSessionId)) close(visibleSessionId);
    },
    /** 窗口获得焦点时调用。 */
    windowFocused() { if (visibleSessionId && windowShowing(visibleSessionId)) close(visibleSessionId); },
    get state() { return { enabled, prefs, language, visibleSessionId, active: [...active.keys()] }; },
  };
}
