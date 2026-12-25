// 系统权限：读状态、主动请求、打开对应的系统设置页（主进程）。
//
// 只列 Covey 真正用到的权限，并且如实区分两类：
//   kind 'prompt'   系统允许应用弹窗请求：用户在系统弹窗里点「允许」就生效。
//                   通知（macOS，UNUserNotificationCenter）、麦克风（macOS，askForMediaAccess）。
//   kind 'settings' 系统不允许应用代替用户授予，只能由用户去系统设置里打开。
//                   辅助功能、屏幕录制、自动化 → System Events（macOS，仅「让 Covey 操作电脑」时需要）；
//                   Windows 上的通知和麦克风（Windows 没有请求接口，默认一般已开）。
// macOS 对辅助功能和屏幕录制会在第一次请求时弹出一个系统提示，里面的按钮也只是带用户去系统设置。
//
// 渲染层只能传权限 id，打开哪个设置页由这里的固定表决定。
import { createRequire } from 'node:module';

export const PERMISSION_IDS = ['notifications', 'microphone', 'accessibility', 'screen', 'automation'];
export const STATUSES = ['granted', 'denied', 'not-determined', 'restricted', 'unknown'];

const MAC_PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?';
const SETTINGS_URLS = {
  darwin: {
    notifications: bundleId => `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${encodeURIComponent(bundleId)}`,
    microphone: () => `${MAC_PRIVACY}Privacy_Microphone`,
    accessibility: () => `${MAC_PRIVACY}Privacy_Accessibility`,
    screen: () => `${MAC_PRIVACY}Privacy_ScreenCapture`,
    automation: () => `${MAC_PRIVACY}Privacy_Automation`,
  },
  win32: {
    notifications: () => 'ms-settings:notifications',
    microphone: () => 'ms-settings:privacy-microphone',
  },
};

/** 各平台列哪些权限、哪类、是否首启引导里出现（optional 的只在设置里）。 */
const PLAN = {
  darwin: [
    { id: 'notifications', kind: 'prompt', onboarding: true },
    { id: 'microphone', kind: 'prompt', onboarding: true },
    { id: 'accessibility', kind: 'settings', onboarding: false },
    { id: 'screen', kind: 'settings', onboarding: false },
    // 列出、移动、调整窗口要控制 System Events。系统第一次会弹窗询问，拒绝后只能去设置里打开。
    { id: 'automation', kind: 'settings', onboarding: false },
  ],
  win32: [
    { id: 'notifications', kind: 'settings', onboarding: false },
    { id: 'microphone', kind: 'settings', onboarding: false },
  ],
};

const TIMED_OUT = Symbol('timed-out');
// UNErrorCodeNotificationsNotAllowed：应用不被允许申请通知（例如临时签名的 Electron.app），不会弹窗。
const UN_NOT_ALLOWED = 1;

export function normalizeStatus(value) {
  if (value === true) return 'granted';
  if (value === 'provisional' || value === 'authorized') return 'granted';
  return STATUSES.includes(value) ? value : 'unknown';
}

let nativeAddon;
export function loadPermissionAddon(platform = process.platform) {
  if (nativeAddon !== undefined) return nativeAddon;
  if (platform !== 'darwin') return (nativeAddon = null);
  try { nativeAddon = createRequire(import.meta.url)('./native/build/covey_permissions.node'); }
  catch { nativeAddon = null; }
  return nativeAddon;
}

/**
 * @param {object} deps
 * @param {string} deps.platform
 * @param {object} deps.systemPreferences  Electron systemPreferences
 * @param {(url: string) => Promise<void>} deps.openExternal
 * @param {object|null} deps.native  covey_permissions.node，缺失时通知状态为 unknown
 * @param {string} deps.bundleId  打包版 com.cocode.desktop，npm start 时是 com.github.Electron
 * @param {boolean} deps.packaged
 * @param {() => object|null} [deps.computerHelper]  电脑控制助手（Covey Computer Use）。有它时辅助功能和
 *   屏幕录制授给助手，状态从助手读，请求也由助手发起（系统弹窗里写的是助手的名字）。
 */
export function createPermissionService({ platform, systemPreferences, openExternal, native = null, bundleId = '', packaged = false, log = console, requestTimeoutMs = 120000, computerHelper = () => null }) {
  const HELPER_IDS = new Set(['accessibility', 'screen']);
  const helperFor = id => (platform === 'darwin' && HELPER_IDS.has(id) ? computerHelper() : null);

  async function helperStatus(helper, id) {
    try {
      const st = await helper.refreshStatus();
      return st?.[id] ? 'granted' : 'denied';
    } catch (error) {
      log.warn?.('[permissions] computer helper status failed:', error?.message || error);
      return 'unknown';
    }
  }

  const plan = PLAN[platform] || [];

  async function status(id) {
    try {
      switch (id) {
        case 'notifications':
          if (platform === 'darwin' && native?.notificationStatus) {
            const value = await native.notificationStatus();
            return normalizeStatus(typeof value === 'object' ? value?.status : value);
          }
          return 'unknown';
        case 'microphone':
          return normalizeStatus(systemPreferences.getMediaAccessStatus?.('microphone'));
        case 'accessibility':
          if (helperFor(id)) return helperStatus(helperFor(id), id);
          return systemPreferences.isTrustedAccessibilityClient?.(false) ? 'granted' : 'denied';
        case 'screen': {
          if (helperFor(id)) return helperStatus(helperFor(id), id);
          if (native?.screenCaptureAllowed?.()) return 'granted';
          const value = normalizeStatus(systemPreferences.getMediaAccessStatus?.('screen'));
          return value === 'granted' ? 'granted' : value;
        }
        case 'automation':
          return normalizeStatus(native?.automationStatus?.());
        default: return 'unknown';
      }
    } catch (error) {
      log.warn?.('[permissions] status failed:', id, error?.message || error);
      return 'unknown';
    }
  }

  // 本次运行里系统没有弹窗的项：之后不再显示「允许」，改为「打开系统设置」，避免按钮点了没反应。
  const noPrompt = new Set();

  function describe(entry, value) {
    return {
      id: entry.id,
      kind: entry.kind,
      onboarding: entry.onboarding,
      status: value,
      // 'prompt' 类只有尚未决定时才能再弹窗；一旦拒绝，系统不会再弹，只能去设置。
      // 自动化第一次也能弹窗；System Events 没在运行时读不到状态，请求时会启动它再问。
      canRequest: !noPrompt.has(entry.id) && ((entry.kind === 'prompt' && value === 'not-determined')
        || (entry.id === 'automation' && !!native?.requestAutomation && (value === 'not-determined' || value === 'unknown'))),
      canOpenSettings: !!SETTINGS_URLS[platform]?.[entry.id],
      // 系统设置里该打开哪个应用的开关（电脑控制助手持有的权限写助手的名字）。
      ...(helperFor(entry.id) ? { holder: 'Covey Computer Use' } : {}),
    };
  }

  async function list() {
    return Promise.all(plan.map(async entry => describe(entry, await status(entry.id))));
  }

  async function openSettings(id) {
    const url = SETTINGS_URLS[platform]?.[id]?.(bundleId);
    if (!url) return false;
    try { await openExternal(url); return true; }
    catch (error) { log.warn?.('[permissions] open settings failed:', id, error?.message || error); return false; }
  }

  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise(resolve => { const t = setTimeout(() => resolve(TIMED_OUT), ms); t.unref?.(); }),
  ]);

  /**
   * 请求一项权限。返回请求后的描述，加上 outcome（界面据此给出明确反馈，不静默）：
   *   granted        已允许
   *   denied         用户在系统弹窗里拒绝了
   *   openedSettings 系统不让应用弹窗（或已拒绝过），已打开对应的系统设置页
   *   settingsFailed 想打开系统设置但失败了
   *   notAllowed     macOS 不允许这个应用申请通知（签名有问题），已无法弹窗
   *   noPrompt       系统没有弹出请求窗口，状态也没变（之后按钮改为打开系统设置）
   *   devBuild       npm start 运行的 Electron.app 是临时签名，macOS 不允许它申请通知
   *   timeout        系统一直没有回应
   *   failed         其它错误
   */
  async function request(id) {
    const entry = plan.find(item => item.id === id);
    if (!entry) return null;
    const before = await status(id);
    if (before === 'granted') return { ...describe(entry, before), outcome: 'granted' };
    let outcome = null;
    try {
      if (entry.kind === 'prompt' && before === 'not-determined' && !noPrompt.has(id)) {
        let reply = null;
        if (id === 'notifications') reply = await withTimeout(native?.requestNotifications?.() ?? Promise.resolve(null), requestTimeoutMs);
        if (id === 'microphone') reply = await withTimeout(Promise.resolve(systemPreferences.askForMediaAccess?.('microphone')), requestTimeoutMs);
        if (reply === TIMED_OUT) outcome = 'timeout';
        else if (id === 'notifications' && reply?.error === UN_NOT_ALLOWED) outcome = packaged ? 'notAllowed' : 'devBuild';
        else if (id === 'notifications' && !native?.requestNotifications) outcome = 'failed';
      } else if (helperFor(id)) {
        // 由助手自己申请：系统提示里写的是「Covey Computer Use」，设置里出现的也是它。
        try { await helperFor(id).call('request', { kind: id }, { timeoutMs: 10000 }); }
        catch (error) { log.warn?.('[permissions] computer helper request failed:', error?.message || error); }
        outcome = (await openSettings(id)) ? 'openedSettings' : 'settingsFailed';
      } else if (id === 'accessibility') {
        // 首次会弹出系统提示（带「打开系统设置」按钮）；之后不再弹，所以总是再直接打开设置页。
        systemPreferences.isTrustedAccessibilityClient?.(true);
        outcome = (await openSettings(id)) ? 'openedSettings' : 'settingsFailed';
      } else if (id === 'screen') {
        native?.requestScreenCapture?.();
        outcome = (await openSettings(id)) ? 'openedSettings' : 'settingsFailed';
      } else if (id === 'automation') {
        // 还没问过时系统会弹「Covey 想要控制 System Events」；已经拒绝过就只能去设置里打开。
        let reply = before === 'denied' ? null : await withTimeout(native?.requestAutomation?.() ?? Promise.resolve(null), requestTimeoutMs);
        if (reply === TIMED_OUT) outcome = 'timeout';
        else if (normalizeStatus(reply) === 'granted') outcome = 'granted';
        else if (normalizeStatus(reply) === 'denied' && before !== 'denied') outcome = 'denied';
        else outcome = (await openSettings(id)) ? 'openedSettings' : 'settingsFailed';
      } else if (id === 'notifications' && platform === 'darwin' && !packaged && noPrompt.has(id)) {
        // 开发运行时系统设置里也没有可打开的开关，直接再说明一次原因。
        outcome = 'devBuild';
      } else {
        outcome = (await openSettings(id)) ? 'openedSettings' : 'settingsFailed';
      }
    } catch (error) {
      log.warn?.('[permissions] request failed:', id, error?.message || error);
      outcome = 'failed';
    }
    const after = await status(id);
    if (after === 'granted') outcome = 'granted';
    else if (!outcome) outcome = after === 'not-determined' ? 'noPrompt' : 'denied';
    if (['noPrompt', 'devBuild', 'notAllowed', 'timeout', 'failed'].includes(outcome) && after !== 'granted') noPrompt.add(id);
    if (outcome !== 'granted') log.warn?.('[permissions] request did not grant:', id, outcome, after);
    return { ...describe(entry, after), outcome };
  }

  return { list, request, openSettings, status, packaged, platform };
}
