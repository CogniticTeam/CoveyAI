import {
  sanitizeNotificationKinds,
  sanitizeQuietHours,
  type NotificationKinds,
  type QuietHours,
} from '../../../notification-policy.js';

// 系统通知总开关：管任务通知（完成 / 失败 / 需要处理）和账户消息通知。
// 值存在渲染层 localStorage；桌面端主进程看不到，所以每次读写后同步过去。
const SYSTEM_NOTIFICATIONS_KEY = 'tora:system-message-notifications:v1';


// 细分设置（v1.1.5 起）：每种任务通知单独开关，和提示音共用的免打扰时段。
// 新键缺省时等于旧行为：全部开、没有免打扰。
/** Fired on window whenever a sound or notification setting is saved, so open settings panels stay in step. */
export const NOTIFICATION_SETTINGS_EVENT = 'covey:notification-settings-changed';

const NOTIFICATION_KINDS_KEY = 'covey:notification-kinds:v1';
const QUIET_HOURS_KEY = 'covey:quiet-hours:v1';

type NotificationBridge = {
  setTaskNotificationsEnabled?: (enabled: boolean) => void;
  setTaskNotificationPreferences?: (prefs: { enabled: boolean; kinds: NotificationKinds; quietHours: QuietHours }) => void;
};

function readJson(key: string): unknown {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
  catch { return null; }
}

export function loadNotificationKinds(): NotificationKinds {
  return sanitizeNotificationKinds(readJson(NOTIFICATION_KINDS_KEY));
}

export function loadQuietHours(): QuietHours {
  return sanitizeQuietHours(readJson(QUIET_HOURS_KEY));
}

export function saveNotificationKinds(next: NotificationKinds): void {
  try { localStorage.setItem(NOTIFICATION_KINDS_KEY, JSON.stringify(sanitizeNotificationKinds(next))); }
  catch { /* 无存储时仅本次界面状态生效。 */ }
  syncSystemNotificationPreference();
}

export function saveQuietHours(next: QuietHours): void {
  try { localStorage.setItem(QUIET_HOURS_KEY, JSON.stringify(sanitizeQuietHours(next))); }
  catch { /* 无存储时仅本次界面状态生效。 */ }
  syncSystemNotificationPreference();
}

function bridge(): NotificationBridge | undefined {
  return (window as unknown as { toraWindow?: NotificationBridge }).toraWindow;
}

export function systemMessageNotificationsEnabled(): boolean {
  try { return localStorage.getItem(SYSTEM_NOTIFICATIONS_KEY) !== '0'; }
  catch { return true; }
}

/** 把当前开关告诉主进程（启动时和每次修改后）。 */
export function syncSystemNotificationPreference(): void {
  try { window.dispatchEvent(new Event(NOTIFICATION_SETTINGS_EVENT)); } catch { /* 无窗口（测试） */ }
  try {
    const desktop = bridge();
    if (desktop?.setTaskNotificationPreferences) {
      desktop.setTaskNotificationPreferences({ enabled: systemMessageNotificationsEnabled(), kinds: loadNotificationKinds(), quietHours: loadQuietHours() });
    } else desktop?.setTaskNotificationsEnabled?.(systemMessageNotificationsEnabled());
  }
  catch { /* 网页版没有主进程 */ }
}

export function setSystemMessageNotificationsEnabled(enabled: boolean): void {
  try { localStorage.setItem(SYSTEM_NOTIFICATIONS_KEY, enabled ? '1' : '0'); }
  catch { /* 无存储时仅本次界面状态生效。 */ }
  syncSystemNotificationPreference();
}
