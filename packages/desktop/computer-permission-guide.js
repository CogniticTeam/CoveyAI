// 电脑控制的权限引导小窗（主进程）：停在系统设置旁边，一次只带用户开一项，
// 开好自动打勾、打开下一项的设置页，全部开好自动关闭。
//
// · 权限都开给「Covey Computer Use」（独立签名的助手），不是 Covey。
// · 只做系统允许的事：申请、打开对应的设置页、把助手 .app 拖给系统设置；开关由用户自己打开。
// · 状态来自 computer-access.js；文案和系统设置的页名来自 computer-permission-text.js。
// · 小窗高度跟着内容走；默认贴着系统设置窗口，用户拖动过就留在原处。
import { ACCESS_STEPS, HELPER_APP } from './computer-access.js';
import { fillText, guideStrings } from './computer-permission-text.js';

export const GUIDE_WIDTH = 340;
export const GUIDE_HEIGHT = Object.freeze({ initial: 330, min: 120, max: 620 });
const STUCK_MS = 25 * 1000;
const NEXT_STEP_MS = 900;
const DONE_CLOSE_MS = 1600;
const SETTINGS_BUNDLE = 'com.apple.systempreferences';
const GAP = 12;

/**
 * 小窗放在哪：系统设置窗口右边放得下就放右边，否则左边，再不行放在工作区右下角；
 * 没有系统设置窗口时放在工作区右上角。坐标是全局逻辑坐标（左上角原点）。
 */
export function placeBeside(settings, size, workArea) {
  const w = size.width, h = size.height;
  const clampY = (y) => Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - h));
  if (settings) {
    const right = settings.x + settings.w + GAP;
    if (right + w <= workArea.x + workArea.width) return { x: Math.round(right), y: Math.round(clampY(settings.y)) };
    const left = settings.x - GAP - w;
    if (left >= workArea.x) return { x: Math.round(left), y: Math.round(clampY(settings.y)) };
    return { x: Math.round(workArea.x + workArea.width - w - GAP), y: Math.round(workArea.y + workArea.height - h - GAP) };
  }
  return { x: Math.round(workArea.x + workArea.width - w - GAP * 2), y: Math.round(workArea.y + GAP * 2) };
}

/** 窗口表里最上面的系统设置窗口。 */
export function settingsWindow(table) {
  const wins = Array.isArray(table?.windows) ? table.windows : [];
  return wins.find((w) => w.bundle === SETTINGS_BUNDLE && w.layer === 0 && w.w > 200 && w.h > 200) || null;
}

/**
 * 当前这一步显示什么（纯函数）：说明、要不要拖动、提示、主按钮。
 * @param {object} o
 * @param {{ id: string, state: string }} o.step
 * @param {object} o.panes
 * @param {{ opened: boolean, stuck: boolean, settingsFailed: boolean }} o.progress
 */
export function stepView({ step, panes, progress, text }) {
  const t = text.steps[step.id];
  const add = panes.mode === 'override' && step.id === 'accessibility';
  const base = { how: add ? t.howAdd : [t.how], drag: !add, note: null, tone: 'info', busy: false, help: progress.stuck };
  if (step.state === 'restarting') return { ...base, how: [], drag: false, note: text.restarting, busy: true, help: false, primary: null };
  if (step.state === 'restart') return { ...base, how: [], drag: false, note: text.restartHint, tone: 'warn', help: false, primary: { action: 'restart', label: text.restart } };
  if (step.state === 'unavailable') return { ...base, how: [], drag: false, note: text.unavailable, tone: 'warn', help: false, primary: { action: 'restart', label: text.retry } };
  // 从别处带用户去过设置页（例如关掉小窗又打开），同样是在等他打开。
  const opened = progress.opened || step.state === 'waiting';
  const primary = { action: 'open-settings', label: opened ? text.reopen : add ? text.openCopy : text.open };
  if (progress.settingsFailed) return { ...base, note: text.settingsFailed, tone: 'warn', primary };
  if (step.state === 'wrongApp') return { ...base, note: text.wrongApp, tone: 'warn', primary };
  if (step.state === 'revoked' && !progress.opened) return { ...base, note: text.revoked, tone: 'warn', primary };
  return { ...base, ...(opened ? { note: text.waiting, busy: true } : {}), primary };
}

/**
 * @param {object} deps
 * @param {typeof import('electron').BrowserWindow} deps.BrowserWindow
 * @param {import('electron').Screen} deps.screen
 * @param {(size: 'large'|'normal') => Promise<import('electron').NativeImage>|import('electron').NativeImage} deps.getAppIcon
 *   助手的图标。不要用 app.getFileIcon：在 macOS 27.3 上它会让 Electron 44/45 整个进程崩溃
 *   （Chromium IconLoader::ReadIcon 断言，SIGTRAP）。
 * @param {ReturnType<import('./computer-access.js').createComputerAccess>} deps.access
 * @param {() => object|null} deps.helper
 * @param {string} deps.helperAppPath
 * @param {() => boolean} [deps.isDark]
 */
export function createPermissionGuide({
  BrowserWindow, screen, getAppIcon, access, helper, helperAppPath, appName = HELPER_APP, preloadPath, htmlPath,
  getLanguage = () => 'zh', isDark = () => false, revealInFinder = () => {}, copyText = () => {},
  log = console, now = () => Date.now(), nextStepMs = NEXT_STEP_MS, doneCloseMs = DONE_CLOSE_MS,
}) {
  let win = null;
  let release = null;
  let unsubscribe = null;
  let followTimer = null;
  let doneTimer = null;
  let stuckTimer = null;
  let nextTimer = null;
  let height = GUIDE_HEIGHT.initial;
  let pinned = false;          // 用户拖动过小窗，不再跟着系统设置走
  let iconUrl = '';
  let dragIcon = null;
  // 每次打开引导的进度：当前停在哪一步、有没有打开过设置页、等了多久。
  let shown = null;
  let progress = null;
  let copied = false;
  let forTask = false;
  let only = null;             // 只要其中一项时（快捷提问的截图、读取选中文字），引导不提另一项

  const alive = () => !!win && !win.isDestroyed();
  const freshProgress = () => ({ opened: false, openedAt: 0, stuck: false, settingsFailed: false });

  async function loadIcon() {
    if (iconUrl) return;
    try {
      const big = await getAppIcon('large');
      iconUrl = big?.isEmpty?.() ? '' : big.toDataURL();
      dragIcon = await getAppIcon('normal');
    } catch (error) { log.warn?.('[permission-guide] icon failed:', error?.message || error); }
  }

  /** 这次引导涉及的那几项的状态。 */
  function wanted() {
    const state = access.snapshot();
    if (!only) return state;
    const steps = state.steps.filter((s) => s.id === only);
    return { ...state, steps, ready: steps.every((s) => s.state === 'granted'), current: steps.find((s) => s.state !== 'granted')?.id ?? null };
  }

  function snapshot() {
    const state = wanted();
    const text = fillText(guideStrings(getLanguage()), { app: appName });
    const steps = state.steps.map((s) => ({ id: s.id, state: s.state, title: text.steps[s.id].title }));
    const step = state.steps.find((s) => s.id === shown);
    const vars = { app: appName, pane: state.panes[shown], master: state.panes.master };
    // 刚打勾的那一步停一下再换，用户看得到它变成「已开启」。
    const view = step && step.state !== 'granted'
      ? stepView({ step, panes: state.panes, progress, text: fillText(text, vars) }) : null;
    return {
      app: appName, icon: iconUrl, language: getLanguage(), dark: isDark(),
      title: state.ready ? text.done : text.title,
      detail: state.ready && forTask ? text.doneTask : null,
      done: state.ready, steps, current: shown, view, copied,
      text: { on: text.on, drag: text.drag, target: text.target, help: text.help, helpItems: text.helpItems, copyPath: text.copyPath, copied: text.copied, reveal: text.reveal, later: text.later, close: text.close },
    };
  }

  const push = () => { if (alive()) win.webContents.send('permission-guide:state', snapshot()); };

  function sync() {
    if (!alive()) return;
    const state = wanted();
    if (state.waiting.length) forTask = true;
    if (state.ready) {
      shown = null;
      if (!doneTimer) { doneTimer = setTimeout(() => close(), doneCloseMs); doneTimer.unref?.(); }
    } else {
      // 完成动画期间又被关掉一项：不要自动关窗。
      clearTimeout(doneTimer); doneTimer = null;
      const current = state.steps.find((s) => s.id === shown);
      if (!current) select(state.current);
      else if (current.state === 'granted' && !nextTimer) {
        const engaged = progress.opened;
        nextTimer = setTimeout(() => {
          nextTimer = null;
          if (!alive()) return;
          select(wanted().current);
          push();
          // 用户已经在系统设置里了，直接带到下一项的那一页。
          if (engaged && shown) void openSettings();
        }, nextStepMs);
        nextTimer.unref?.();
      }
    }
    push();
  }

  function select(id) {
    shown = id;
    progress = freshProgress();
    copied = false;
    clearTimeout(stuckTimer);
  }

  async function openSettings() {
    const id = shown;
    if (!ACCESS_STEPS.includes(id)) return;
    const ok = await access.open(id);
    if (!alive() || shown !== id) return;
    progress = { ...progress, opened: ok || progress.opened, openedAt: now(), settingsFailed: !ok };
    clearTimeout(stuckTimer);
    if (ok) {
      stuckTimer = setTimeout(() => { if (shown === id) { progress = { ...progress, stuck: true }; push(); } }, STUCK_MS);
      stuckTimer.unref?.();
    }
    void follow();
    push();
  }

  async function follow() {
    if (!alive() || pinned) return;
    let table = null;
    try { table = await helper()?.call?.('windows', {}, { timeoutMs: 3000 }); } catch { /* 没有窗口表就不跟随 */ }
    if (!alive() || pinned) return;
    const sw = settingsWindow(table);
    const area = screen.getDisplayNearestPoint(sw ? { x: sw.x, y: sw.y } : screen.getCursorScreenPoint()).workArea;
    const pos = placeBeside(sw, { width: GUIDE_WIDTH, height }, area);
    const [x, y] = win.getPosition();
    if (Math.abs(x - pos.x) > 2 || Math.abs(y - pos.y) > 2) win.setPosition(pos.x, pos.y, false);
  }

  function ensureWindow() {
    if (alive()) return;
    pinned = false;
    height = GUIDE_HEIGHT.initial;
    win = new BrowserWindow({
      width: GUIDE_WIDTH, height, show: false, frame: false, resizable: false,
      maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: true,
      // 圆角和阴影用系统窗口自己的，和旁边的系统设置一致。
      roundedCorners: true, backgroundColor: isDark() ? '#1e1f22' : '#ffffff', title: appName,
      // 鼠标在系统设置里时，第一下按住图标就能直接拖，不用先点一下激活小窗。
      acceptFirstMouse: true,
      webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('will-move', () => { pinned = true; });
    win.on('closed', () => { win = null; stop(); });
    win.webContents.once('did-finish-load', push);
    win.loadFile(htmlPath).catch((error) => log.warn?.('[permission-guide] load failed:', error?.message || error));
  }

  function stop() {
    release?.(); release = null;
    unsubscribe?.(); unsubscribe = null;
    clearInterval(followTimer); followTimer = null;
    for (const t of [doneTimer, stuckTimer, nextTimer]) clearTimeout(t);
    doneTimer = stuckTimer = nextTimer = null;
  }

  /** 打开引导（已经打开就带到前面）。都开好了也能打开，显示完成。step：只引导这一项。返回是否显示了。 */
  async function open(step = null) {
    if (!helper()) return false;
    // 已经在带用户开全部权限时，不因为又有人只要一项就缩小范围。
    if (!alive() || only) only = ACCESS_STEPS.includes(step) ? step : null;
    await Promise.all([access.refresh({ force: true }), loadIcon()]);
    if (!alive()) {
      forTask = false;
      select(wanted().current);
      ensureWindow();
      release = access.hold('guide');
      unsubscribe = access.subscribe(sync);
      followTimer = setInterval(() => { void follow(); }, 1000);
      followTimer.unref?.();
      await follow();
    }
    if (!alive()) return false;
    sync();
    if (!win.isVisible()) win.show(); else win.moveTop?.();
    return true;
  }

  function close() {
    stop();
    if (alive()) win.close();
  }

  const fromGuide = (sender) => alive() && sender === win.webContents;

  /** 小窗里的按钮，只认固定的几种动作。 */
  async function act(sender, action) {
    if (!fromGuide(sender)) return null;
    switch (action?.type) {
      case 'open-settings':
        // 新版系统设置只能用「＋」添加：按钮上写明了会拷贝路径。
        if (!progress.opened && shown === 'accessibility' && access.snapshot().panes.mode === 'override') copyPath();
        await openSettings();
        break;
      case 'restart':
        await access.restart();
        break;
      case 'copy-path':
        copyPath();
        break;
      case 'reveal':
        try { revealInFinder(helperAppPath); } catch (error) { log.warn?.('[permission-guide] reveal failed:', error?.message || error); }
        break;
      case 'later':
        access.postpone();
        close();
        return null;
      case 'close':
        close();
        return null;
      default:
        return null;
    }
    return alive() ? snapshot() : null;
  }

  function copyPath() {
    try { copyText(helperAppPath); copied = true; }
    catch (error) { log.warn?.('[permission-guide] copy failed:', error?.message || error); }
  }

  /** 内容高度变了：调整窗口，底边不超出屏幕。 */
  function resize(sender, value) {
    if (!fromGuide(sender) || !Number.isFinite(value)) return;
    const next = Math.round(Math.max(GUIDE_HEIGHT.min, Math.min(GUIDE_HEIGHT.max, value)));
    if (next === height) return;
    height = next;
    const [x, y] = win.getPosition();
    const area = screen.getDisplayNearestPoint({ x, y }).workArea;
    win.setBounds({ x, y: Math.max(area.y, Math.min(y, area.y + area.height - height)), width: GUIDE_WIDTH, height }, false);
  }

  /** 拖图标：把助手 .app 当文件拖出去，系统设置的权限列表收到就会加上它。 */
  function startDrag(sender) {
    if (!fromGuide(sender) || !dragIcon) return false;
    try { sender.startDrag({ file: helperAppPath, icon: dragIcon }); return true; }
    catch (error) { log.warn?.('[permission-guide] drag failed:', error?.message || error); return false; }
  }

  return { open, close, act, startDrag, resize, isOpen: alive, themeChanged: push };
}
