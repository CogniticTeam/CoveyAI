// 电脑控制的可视提示（主进程）：Covey 操作电脑时，在屏幕上画一个虚拟光标和状态条，
// 让人看得到它在点哪里、输入什么，并能随时一键停止。
//
// · 覆盖层是透明、置顶、不抢焦点的窗口，默认鼠标穿透，不拦截真实点击；
//   只有鼠标移到「停止」按钮上时才接收点击（渲染层通知这里切换）。
// · 不能出现在模型自己的截图里：窗口开启内容保护，截屏前再把透明度降到 0，截完恢复。
// · 停止：点状态条上的按钮，或按 ⌘⇧Esc（Windows/Linux 为 Ctrl+Shift+Esc）。会中止当前回复，
//   之后十秒内同一会话的电脑操作也直接拒绝，避免停止前已发出的动作继续执行。
// · 设置 → 通用 里可以关掉（默认开）。关掉后不画光标，但停止快捷键照常可用。
//
// core 通过 setComputerFeedback 在每个动作前后调用 handle(event)，见 core/src/tools/computer.js。
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { nativeTexts } from './native-i18n.js';

export const DEFAULT_OVERLAY = Object.freeze({ enabled: true });
export const STOP_ACCELERATOR = 'CommandOrControl+Shift+Escape';
const IDLE_HIDE_MS = 4000;
const STOP_BLOCK_MS = 10000;
const GLIDE_MS = 360;
const POINTER_ACTIONS = new Set(['click', 'double_click', 'move', 'drag']);

export function sanitizeOverlaySettings(value) {
  return { enabled: typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_OVERLAY.enabled };
}

const TEXT = {
  zh: {
    title: 'Covey 正在操控电脑', stop: '停止', stopped: '已停止电脑控制',
    screenshot: '查看屏幕', click: '点击', double: '双击', right: '右键点击', move: '移动指针', drag: '拖拽',
    scroll: '滚动', type: '输入', key: '按键', open: '打开', windows: '查看窗口', window_focus: '切换到窗口',
    window_move: '移动窗口', window_resize: '调整窗口大小', position: '读取指针位置', screen_info: '读取屏幕信息',
    up: '向上', down: '向下', left: '向左', right_dir: '向右', chars: '个字符',
    paste: '粘贴', wait: '等待界面', apps: '查看应用',
  },
  'zh-TW': {
    title: 'Covey 正在操控電腦', stop: '停止', stopped: '已停止電腦控制',
    screenshot: '查看螢幕', click: '點按', double: '按兩下', right: '右鍵點按', move: '移動指標', drag: '拖移',
    scroll: '捲動', type: '輸入', key: '按鍵', open: '打開', windows: '查看視窗', window_focus: '切換到視窗',
    window_move: '移動視窗', window_resize: '調整視窗大小', position: '讀取指標位置', screen_info: '讀取螢幕資訊',
    up: '向上', down: '向下', left: '向左', right_dir: '向右', chars: '個字元',
    paste: '貼上', wait: '等待介面', apps: '查看應用程式',
  },
  'en-US': {
    title: 'Covey is using your computer', stop: 'Stop', stopped: 'Computer use stopped',
    screenshot: 'Looking at the screen', click: 'Click', double: 'Double-click', right: 'Right-click', move: 'Move pointer', drag: 'Drag',
    scroll: 'Scroll', type: 'Type', key: 'Press', open: 'Open', windows: 'List windows', window_focus: 'Switch to window',
    window_move: 'Move window', window_resize: 'Resize window', position: 'Read pointer position', screen_info: 'Read screen info',
    up: 'up', down: 'down', left: 'left', right_dir: 'right', chars: 'characters',
    paste: 'Paste', wait: 'Waiting', apps: 'List apps',
  },
};
TEXT['zh-HK'] = TEXT['zh-TW'];
TEXT['en-GB'] = TEXT['en-US'];

export function overlayStrings(language) {
  const texts = nativeTexts(language, 'overlay');
  if (texts) return { ...TEXT['en-US'], ...texts };
  return TEXT[language] || (String(language).startsWith('zh') ? TEXT.zh : TEXT['en-US']);
}

const KEY_GLYPHS = { cmd: '⌘', command: '⌘', ctrl: '⌃', control: '⌃', option: '⌥', opt: '⌥', alt: '⌥', shift: '⇧', fn: 'fn' };

/** 状态条上的一句话，比如「点击」「输入 “你好”」「按键 ⌘C」。 */
export function overlayLabel(event, language) {
  const base = actionLabel(event, language);
  const a = event?.action;
  // 操作某个应用时带上应用名（「点击 · 访达」），像 ChatGPT 那样让人知道它在用哪个应用。
  const withApp = event?.app && !(a === 'open' || a?.startsWith('window_') || a === 'screenshot');
  return withApp ? `${base} · ${event.app}` : base;
}

function actionLabel(event, language) {
  const t = overlayStrings(language);
  const a = event?.action === 'double_click' ? 'click' : event?.action;
  if (a === 'click') {
    if (event.button === 'right') return t.right;
    return event.clickCount > 1 ? t.double : t.click;
  }
  if (a === 'scroll') return `${t.scroll} ${t[event.direction === 'right' ? 'right_dir' : event.direction] || ''}`.trim();
  if (a === 'type' || a === 'paste') {
    const preview = String(event.text ?? '').replace(/\s+/g, ' ');
    const shown = preview.length > 24 ? `${preview.slice(0, 24)}…` : preview;
    const verb = a === 'paste' ? t.paste : t.type;
    return event.length > 24 ? `${verb} “${shown}” (${event.length} ${t.chars})` : `${verb} “${shown}”`;
  }
  if (a === 'key') {
    const keys = (event.keys || []).map((k) => KEY_GLYPHS[String(k).toLowerCase()] || (String(k).length === 1 ? String(k).toUpperCase() : String(k)));
    return `${t.key} ${keys.join('')}`.trim();
  }
  if ((a === 'open' || a?.startsWith('window_')) && event.app) return `${t[a]} ${event.app}`;
  if (a === 'screenshot' && event.app) return `${t.screenshot} · ${event.app}`;
  return t[a] || a || '';
}

function readSettings(path) {
  try { return sanitizeOverlaySettings(JSON.parse(readFileSync(path, 'utf8'))); } catch { return { ...DEFAULT_OVERLAY }; }
}

function writeSettings(path, settings) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2));
  renameSync(tmp, path);
}

const wait = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

/**
 * @param {object} deps
 * @param {typeof import('electron').BrowserWindow} deps.BrowserWindow
 * @param {import('electron').Screen} deps.screen
 * @param {import('electron').GlobalShortcut} deps.globalShortcut
 * @param {string} deps.userData
 * @param {string} deps.preloadPath
 * @param {string} deps.htmlPath
 * @param {() => string} deps.getLanguage  当前界面语言
 * @param {(sessionId: string) => boolean} deps.interrupt  中止某个会话的回复
 */
export function createComputerOverlay({ BrowserWindow, screen, globalShortcut, userData, preloadPath, htmlPath, getLanguage = () => 'zh', interrupt = () => false, platform = process.platform, log = console }) {
  const storePath = join(userData, 'computer-overlay.json');
  let settings = readSettings(storePath);
  let win = null;
  let ready = null;
  let display = null;
  let lastSession = null;
  let idleTimer = null;
  let shortcutOn = false;
  const stoppedUntil = new Map();

  const alive = () => win && !win.isDestroyed();
  const send = (message) => { if (alive()) win.webContents.send('computer-overlay:event', message); };

  function ensureWindow() {
    if (alive()) return ready;
    win = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
      focusable: false, skipTaskbar: true, fullscreenable: false, enableLargerThanScreen: true,
      backgroundColor: '#00000000', title: 'Covey',
      webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    // 不让覆盖层出现在截图和录屏里（macOS：NSWindowSharingNone）。截屏前仍会再藏一次，双保险。
    win.setContentProtection?.(true);
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => { win = null; ready = null; display = null; });
    ready = win.loadFile(htmlPath).catch((error) => { log.warn?.('[computer-overlay] load failed:', error?.message || error); });
    return ready;
  }

  /** 覆盖层铺满目标点所在的那块显示器。返回该显示器原点，用来把全局坐标换成窗口内坐标。 */
  function placeOn(point) {
    const target = point ? screen.getDisplayNearestPoint(point) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (!display || display.id !== target.id) {
      display = target;
      win.setBounds(target.bounds);
      send({ type: 'reset', cursor: local(screen.getCursorScreenPoint()) });
    }
    if (!win.isVisible()) {
      win.setOpacity(1);
      win.showInactive();
    }
    return target.bounds;
  }

  function local(point) {
    if (!point || !display) return null;
    return { x: point.x - display.bounds.x, y: point.y - display.bounds.y };
  }

  function armShortcut() {
    if (shortcutOn) return;
    try { shortcutOn = globalShortcut.register(STOP_ACCELERATOR, () => stop('shortcut')); }
    catch { shortcutOn = false; }
  }

  function disarmShortcut() {
    if (!shortcutOn) return;
    try { globalShortcut.unregister(STOP_ACCELERATOR); } catch { /* already gone */ }
    shortcutOn = false;
  }

  function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      send({ type: 'idle' });
      disarmShortcut();
      // 淡出动画后再隐藏；这期间又有新动作就不隐藏。
      setTimeout(() => { if (alive() && idleTimer === null) win.hide(); }, 320).unref?.();
    }, IDLE_HIDE_MS);
    idleTimer.unref?.();
  }

  function stop(source = 'button') {
    if (!lastSession) return false;
    stoppedUntil.set(lastSession, Date.now() + STOP_BLOCK_MS);
    let ok = false;
    try { ok = interrupt(lastSession) !== false; } catch (error) { log.warn?.('[computer-overlay] interrupt failed:', error?.message || error); }
    send({ type: 'stopped', text: overlayStrings(getLanguage()).stopped, source });
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (alive()) win.hide(); disarmShortcut(); idleTimer = null; }, 1600);
    idleTimer.unref?.();
    return ok;
  }

  function isStopped(sessionId) {
    const until = stoppedUntil.get(sessionId);
    if (!until) return false;
    if (until < Date.now()) { stoppedUntil.delete(sessionId); return false; }
    return true;
  }

  /** core 的回调。返回 { cancel: true } 时这个动作不执行。 */
  async function handle(event) {
    if (!event || typeof event !== 'object') return null;
    const sessionId = event.sessionId || null;
    if (event.phase === 'before' && sessionId && isStopped(sessionId)) return { cancel: true };
    if (sessionId) lastSession = sessionId;
    armShortcut();
    touch();
    if (!settings.enabled) return null;

    const action = event.action;
    if (action === 'screenshot') {
      if (!alive() || !win.isVisible()) return null;
      if (event.phase === 'before') { win.setOpacity(0); await wait(90); }
      else win.setOpacity(1);
      return null;
    }

    await ensureWindow();
    if (!alive()) return null;
    const point = Number.isFinite(event.x) && Number.isFinite(event.y) ? { x: event.x, y: event.y } : null;
    placeOn(point || undefined);
    const t = overlayStrings(getLanguage());
    const message = {
      type: event.phase === 'before' ? 'action' : 'done',
      action: action === 'double_click' ? 'click' : action, ok: event.ok !== false,
      label: overlayLabel(event, getLanguage()),
      title: t.title, stop: t.stop, shortcut: platform === 'darwin' ? '⌘⇧Esc' : 'Ctrl+Shift+Esc',
      at: local(point) || local(screen.getCursorScreenPoint()),
      to: Number.isFinite(event.toX) && Number.isFinite(event.toY) ? local({ x: event.toX, y: event.toY }) : null,
      direction: event.direction || null,
      button: event.button || null,
      clickCount: event.clickCount || 1,
    };
    send(message);
    // 指针动作：先让虚拟光标滑到目标，再真正点下去，人才看得清。
    if (event.phase === 'before' && POINTER_ACTIONS.has(action) && point) await wait(GLIDE_MS);
    return null;
  }

  /** 渲染层：鼠标在「停止」按钮上时接收点击，其余时间穿透。 */
  function setInteractive(sender, interactive) {
    if (!alive() || sender !== win.webContents) return;
    win.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  function stopFrom(sender) {
    if (!alive() || sender !== win.webContents) return false;
    return stop('button');
  }

  function state() { return { settings: { ...settings }, shortcut: platform === 'darwin' ? '⌘⇧Esc' : 'Ctrl+Shift+Esc', platform }; }

  function update(patch) {
    settings = sanitizeOverlaySettings({ ...settings, ...patch });
    try { writeSettings(storePath, settings); } catch (error) { log.warn?.('[computer-overlay] save failed:', error?.message || error); }
    if (!settings.enabled && alive()) win.hide();
    return state();
  }

  function dispose() {
    clearTimeout(idleTimer);
    disarmShortcut();
    if (alive()) win.destroy();
  }

  return { handle, setInteractive, stopFrom, stop, state, update, dispose, isStopped };
}
