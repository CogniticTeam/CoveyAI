// Quick ask: a small window over whatever the person is doing. A shortcut brings it up, the answer streams into it,
// and the conversation is an ordinary Covey conversation that the main window can go on with.
//
// · macOS: a non-activating panel. The app in front stays in front, so it has the keyboard again as soon as the panel
//   goes, and the panel can stand over full-screen apps.
// · The window is made on first use and removed some minutes after it was last seen, so it costs nothing at startup
//   and nothing while it is not in use.
// · Selected text and screenshots are read only when the person presses the button for them (see quick-ask-context.js).
export const QUICK_ASK_WIDTH = 680;
export const QUICK_ASK_HEIGHT = Object.freeze({ min: 96, max: 640 });
/** Within this time the last answer is still there; after it, asking starts afresh. */
export const KEEP_MS = 5 * 60_000;
const BUSY_CHECK_MS = 60_000;
const LOAD_TIMEOUT_MS = 10_000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Centred on the screen, with its top edge a fifth of the way down; growing happens downwards. */
export function placeOnScreen(workArea, height) {
  const width = Math.min(QUICK_ASK_WIDTH, workArea.width - 32);
  const top = Math.round(workArea.height * 0.2);
  return {
    width,
    height: clampHeight(height, workArea),
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + top,
  };
}

/** The window ends above the bottom of the screen; longer answers scroll. */
export function clampHeight(height, workArea) {
  const room = Math.round(workArea.height * 0.72);
  return Math.max(QUICK_ASK_HEIGHT.min, Math.min(Math.round(height), QUICK_ASK_HEIGHT.max, room));
}

/**
 * @param {object} deps
 * @param {typeof import('electron').BrowserWindow} deps.BrowserWindow
 * @param {import('electron').Screen} deps.screen
 * @param {string} deps.preloadPath
 * @param {() => string} deps.getUrl         address of the page on the local service
 * @param {() => string|undefined} deps.getPartition  the main window's session, which holds sign-in, theme and language
 * @param {() => boolean} deps.isDark
 * @param {(url: string) => boolean} deps.isOwnPage
 * @param {(url: string) => unknown} deps.openExternal
 * @param {() => void} deps.onUnavailable    the page could not be loaded
 */
export function createQuickAsk({
  BrowserWindow, screen, preloadPath, getUrl, getPartition = () => undefined, isDark = () => false,
  isOwnPage = () => false, openExternal = () => {}, onUnavailable = () => {},
  platform = process.platform, log = console, keepMs = KEEP_MS,
}) {
  let win = null;
  let ready = false;          // the page has drawn itself
  let wanted = false;         // shown as soon as it has
  let holding = 0;            // hidden for a moment by Covey itself: losing the keyboard then does not close it
  let height = QUICK_ASK_HEIGHT.min;
  let conversation = { sessionId: null, busy: false };
  let idleTimer = null;
  let loadTimer = null;
  let dark = null;            // as the page draws itself

  const alive = () => !!win && !win.isDestroyed();
  const visible = () => alive() && win.isVisible();
  const send = (channel, value) => { if (alive()) win.webContents.send(channel, value); };
  const background = () => ((dark ?? isDark()) ? '#1f2023' : '#ffffff');

  function create() {
    ready = false;
    height = QUICK_ASK_HEIGHT.min;
    conversation = { sessionId: null, busy: false };
    const partition = getPartition();
    const created = win = new BrowserWindow({
      ...placeOnScreen(currentDisplay().workArea, height),
      show: false, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      skipTaskbar: true, hasShadow: true, roundedCorners: true, backgroundColor: background(), title: 'Covey',
      ...(platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false,
        backgroundThrottling: true, ...(partition ? { partition } : {}),
      },
    });
    // No higher than this: input methods put their candidate window just above ordinary floating windows.
    created.setAlwaysOnTop(true, 'floating');
    // A panel may join full-screen spaces as it is; without skipTransformProcessType the Dock icon would flicker.
    if (platform !== 'win32') created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    created.webContents.setAudioMuted(true);
    created.webContents.on('will-navigate', (event, url) => { if (!isOwnPage(url)) { event.preventDefault(); void openExternal(url); } });
    created.webContents.setWindowOpenHandler(({ url }) => { if (!isOwnPage(url)) void openExternal(url); return { action: 'deny' }; });
    created.webContents.on('render-process-gone', () => { if (win === created) dispose(); });
    created.on('blur', () => { if (!holding && win === created) hide(); });
    created.on('closed', () => { if (win === created) { win = null; ready = false; wanted = false; clearTimeout(idleTimer); clearTimeout(loadTimer); } });
    const failed = reason => {
      if (win !== created || ready) return;
      log.warn?.('[quick-ask] The window did not load:', reason);
      dispose();
      onUnavailable();
    };
    loadTimer = setTimeout(() => failed('timeout'), LOAD_TIMEOUT_MS);
    loadTimer.unref?.();
    created.loadURL(getUrl()).catch(error => failed(error?.message || error));
  }

  const currentDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  function reveal() {
    wanted = false;
    clearTimeout(idleTimer);
    win.setBounds(placeOnScreen(currentDisplay().workArea, height), false);
    win.webContents.setAudioMuted(false);
    win.show();
    win.focus();
    send('quick-ask:shown');
  }

  function show() {
    if (!alive()) create();
    if (visible()) { win.focus(); return; }
    if (ready) reveal(); else wanted = true;
  }

  function hide() {
    wanted = false;
    if (!alive()) return;
    if (win.isVisible()) win.hide();
    // Finishing a reply out of sight is announced by the task notification, which has the sound.
    win.webContents.setAudioMuted(true);
    expire(keepMs);
  }

  function expire(after) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (visible()) return;
      if (conversation.busy) expire(BUSY_CHECK_MS); else dispose();
    }, after);
    idleTimer.unref?.();
  }

  function dispose() {
    clearTimeout(idleTimer);
    clearTimeout(loadTimer);
    wanted = false;
    if (!alive()) { win = null; return; }
    win.destroy();
    win = null;
    ready = false;
  }

  const owns = event => alive() && event.sender === win.webContents
    && (!event.senderFrame || event.senderFrame === win.webContents.mainFrame);

  return {
    /** The shortcut: brings the window up, or puts it away. */
    toggle() {
      if (visible() || wanted) hide(); else show();
    },
    show, hide, dispose, owns,
    /** Requests of this window carry the local service's key, like the main window's. */
    trusts: id => alive() && win.webContents.id === id,
    isVisible: visible,
    isFocused: () => visible() && win.isFocused(),
    /** The person is looking at this conversation here. */
    isShowing: sessionId => visible() && !!sessionId && conversation.sessionId === sessionId,
    newQuestion: () => send('quick-ask:new'),

    pageReady() {
      if (!alive()) return;
      clearTimeout(loadTimer);
      ready = true;
      if (wanted) reveal(); else expire(keepMs);
    },
    resize(value) {
      if (!alive() || !Number.isFinite(value)) return;
      const bounds = win.getBounds();
      const { workArea } = screen.getDisplayMatching(bounds);
      const next = clampHeight(value, workArea);
      if (next === height && bounds.height === next) return;
      height = next;
      // Moved low on the screen by hand: it goes up rather than past the bottom edge.
      const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - next));
      win.setBounds({ ...bounds, y, height: next }, false);
    },
    setConversation(value) {
      conversation = { sessionId: typeof value?.sessionId === 'string' ? value.sessionId : null, busy: value?.busy === true };
    },
    themeChanged(value) { dark = value; if (alive()) win.setBackgroundColor(background()); },

    /** The screen the window is on. */
    display: () => (alive() ? screen.getDisplayMatching(win.getBounds()) : currentDisplay()),
    /** Runs `task` while the window cannot be seen, but still has the keyboard: for a picture of the screen. */
    async unseen(task) {
      if (!alive()) return task();
      const target = win;
      holding += 1;
      target.setOpacity(0);
      try { await wait(120); return await task(); }
      finally { holding -= 1; if (!target.isDestroyed()) target.setOpacity(1); }
    },
    /** Runs `task` while the app underneath has the keyboard. */
    async away(task) {
      if (!alive()) return task();
      const target = win;
      holding += 1;
      target.hide();
      try { await wait(160); return await task(); }
      finally {
        if (!target.isDestroyed()) { target.show(); target.focus(); }
        holding -= 1;
      }
    },
  };
}
