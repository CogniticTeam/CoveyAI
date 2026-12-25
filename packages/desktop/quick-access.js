// 随时唤起 Covey：全局快捷键 + 菜单栏（macOS）/ 系统托盘（Windows、Linux）常驻图标。
// 设置存在 userData/quick-access.json，渲染层通过 quick-access:get / quick-access:set 读写。
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const DEFAULT_QUICK_ACCESS = Object.freeze({
  shortcutEnabled: true,
  shortcut: 'CommandOrControl+Shift+Space',
  trayEnabled: true,
});

const MODIFIERS = new Map([
  ['commandorcontrol', 'CommandOrControl'], ['cmdorctrl', 'CommandOrControl'],
  ['command', 'Command'], ['cmd', 'Command'], ['control', 'Control'], ['ctrl', 'Control'],
  ['alt', 'Alt'], ['option', 'Alt'], ['altgr', 'AltGr'], ['shift', 'Shift'], ['super', 'Super'], ['meta', 'Super'],
]);
const NAMED_KEYS = new Map([
  'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Return', 'Enter', 'Up', 'Down', 'Left', 'Right',
  'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Esc', 'Plus', 'Backquote',
].map(key => [key.toLowerCase(), key === 'Return' ? 'Enter' : key === 'Esc' ? 'Escape' : key]));
const PUNCTUATION = new Set([...'`-=[]\\;\',./']);
const MODIFIER_ORDER = ['CommandOrControl', 'Command', 'Control', 'Super', 'Alt', 'AltGr', 'Shift'];

/**
 * Canonical Electron accelerator, or null when it is not one we accept: at
 * least one modifier (function keys may stand alone), exactly one key, no
 * Shift-only combination (that would just type a capital letter).
 */
export function normalizeAccelerator(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('+').map(part => part.trim()).filter(Boolean);
  if (value.trim().endsWith('++')) parts.push('Plus');
  const modifiers = new Set();
  let key = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (MODIFIERS.has(lower)) { modifiers.add(MODIFIERS.get(lower)); continue; }
    if (key) return null;
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) key = part.toUpperCase();
    else if (/^[a-z0-9]$/i.test(part)) key = part.toUpperCase();
    else if (NAMED_KEYS.has(lower)) key = NAMED_KEYS.get(lower);
    else if (PUNCTUATION.has(part)) key = part;
    else return null;
  }
  if (!key) return null;
  const functionKey = /^F\d+$/.test(key);
  if (!functionKey && (modifiers.size === 0 || (modifiers.size === 1 && modifiers.has('Shift')))) return null;
  return [...MODIFIER_ORDER.filter(name => modifiers.has(name)), key].join('+');
}

/** Combinations the system or nearly every app already uses; registering them would break the user's habits. */
export function reservedReason(accelerator, platform) {
  const mac = platform === 'darwin';
  const expand = value => value.replace('CommandOrControl', mac ? 'Command' : 'Control');
  const a = expand(accelerator);
  const common = ['Command+Q', 'Command+W', 'Command+C', 'Command+V', 'Command+X', 'Command+Z', 'Command+A', 'Command+Tab', 'Command+Space', 'Control+Space', 'Command+Alt+Escape', 'Command+Shift+3', 'Command+Shift+4', 'Command+Shift+5', 'Command+H', 'Command+M'];
  const windows = ['Control+C', 'Control+V', 'Control+X', 'Control+Z', 'Control+A', 'Alt+Tab', 'Alt+F4', 'Control+Alt+Delete', 'Super+L', 'Super+D', 'Super+E', 'Super+Tab', 'Control+Shift+Escape', 'Super+Space'];
  return (mac ? common : windows).includes(a) ? 'system' : null;
}

export function sanitizeSettings(raw) {
  const next = { ...DEFAULT_QUICK_ACCESS };
  if (raw && typeof raw === 'object') {
    if (typeof raw.shortcutEnabled === 'boolean') next.shortcutEnabled = raw.shortcutEnabled;
    if (typeof raw.trayEnabled === 'boolean') next.trayEnabled = raw.trayEnabled;
    const accelerator = normalizeAccelerator(raw.shortcut);
    if (accelerator) next.shortcut = accelerator;
  }
  return next;
}

const TEXT = {
  zh: { newChat: '新对话', show: '显示 Covey', quit: '退出 Covey', tooltip: 'Covey' },
  'zh-Hant': { newChat: '新對話', show: '顯示 Covey', quit: '結束 Covey', tooltip: 'Covey' },
  en: { newChat: 'New Conversation', show: 'Show Covey', quit: 'Quit Covey', tooltip: 'Covey' },
};
export const trayText = language => (/^zh-(hk|tw|hant)/i.test(language) ? TEXT['zh-Hant'] : /^zh/i.test(language) ? TEXT.zh : TEXT.en);

/**
 * @param {object} deps Electron pieces and callbacks (injected so tests can fake them).
 * @param {string} deps.storePath  quick-access.json
 * @param {(action: 'new-chat'|'show'|'toggle') => void} deps.onAction
 * @param {() => void} deps.quit
 */
export function createQuickAccess({ globalShortcut, Tray, Menu, nativeImage, platform, assetsDir, storePath, onAction, quit, log = console }) {
  let settings = load();
  let registered = null;
  let tray = null;
  let language = 'zh';
  let shortcutStatus = 'off';

  function load() {
    try { return sanitizeSettings(JSON.parse(readFileSync(storePath, 'utf8'))); }
    catch { return { ...DEFAULT_QUICK_ACCESS }; }
  }
  function save() {
    try {
      mkdirSync(dirname(storePath), { recursive: true });
      const staging = `${storePath}.${process.pid}.tmp`;
      writeFileSync(staging, JSON.stringify(settings), { mode: 0o600 });
      renameSync(staging, storePath);
    } catch (error) { log.warn('[quick-access] Could not save settings:', error.code); }
  }

  function unregister() {
    if (registered) { try { globalShortcut.unregister(registered); } catch { /* already gone */ } }
    registered = null;
  }

  /** Registers `accelerator`; returns 'ok' | 'conflict' | 'reserved' | 'invalid'. */
  function register(accelerator) {
    const normalized = normalizeAccelerator(accelerator);
    if (!normalized) return 'invalid';
    if (reservedReason(normalized, platform)) return 'reserved';
    if (registered === normalized) return 'ok';
    let ok = false;
    try { ok = globalShortcut.register(normalized, () => onAction('toggle')); }
    catch { return 'invalid'; }
    if (!ok) return 'conflict';
    registered = normalized;
    return 'ok';
  }

  function applyShortcut() {
    if (!settings.shortcutEnabled) { unregister(); shortcutStatus = 'off'; return; }
    const previous = registered;
    if (previous && previous !== settings.shortcut) unregister();
    shortcutStatus = register(settings.shortcut);
  }

  function trayImage() {
    const file = platform === 'darwin' ? 'trayTemplate.png' : platform === 'win32' ? '../icon.ico' : 'tray.png';
    const image = nativeImage.createFromPath(join(assetsDir, 'tray', file));
    if (platform === 'darwin') image.setTemplateImage(true);
    return image;
  }

  function trayMenu() {
    const text = trayText(language);
    return Menu.buildFromTemplate([
      { label: text.newChat, accelerator: settings.shortcutEnabled && shortcutStatus === 'ok' ? settings.shortcut : undefined, registerAccelerator: false, click: () => onAction('new-chat') },
      { label: text.show, click: () => onAction('show') },
      { type: 'separator' },
      { label: text.quit, click: () => quit() },
    ]);
  }

  function applyTray() {
    if (!settings.trayEnabled) { tray?.destroy(); tray = null; return; }
    try {
      if (!tray) {
        tray = new Tray(trayImage());
        tray.setToolTip(trayText(language).tooltip);
        // Windows / Linux: a click shows the window; the menu is on right-click.
        if (platform !== 'darwin') tray.on('click', () => onAction('show'));
      }
      tray.setContextMenu(trayMenu());
    } catch (error) {
      log.warn('[quick-access] Tray unavailable:', error.message);
      tray = null;
    }
  }

  function state() {
    return { settings: { ...settings }, shortcutStatus, trayActive: !!tray, platform, defaults: { ...DEFAULT_QUICK_ACCESS } };
  }

  return {
    start() { applyShortcut(); applyTray(); return state(); },
    state,
    /** Applies a partial change. A shortcut that cannot be registered is reported and not saved. */
    update(patch) {
      const previous = settings;
      const candidate = sanitizeSettings({ ...settings, ...(patch && typeof patch === 'object' ? patch : {}) });
      if (patch && 'shortcut' in patch && !normalizeAccelerator(patch.shortcut)) {
        return { ...state(), rejected: { shortcut: String(patch.shortcut ?? ''), status: 'invalid' } };
      }
      settings = candidate;
      applyShortcut();
      if (settings.shortcutEnabled && shortcutStatus !== 'ok' && patch && 'shortcut' in patch) {
        const status = shortcutStatus;
        settings = previous;
        applyShortcut();
        return { ...state(), rejected: { shortcut: candidate.shortcut, status } };
      }
      save();
      applyTray();
      return state();
    },
    setLanguage(next) { language = next || 'zh'; if (tray) { tray.setToolTip(trayText(language).tooltip); tray.setContextMenu(trayMenu()); } },
    /** With a tray icon on Windows / Linux, closing the last window keeps Covey running. */
    keepsRunningWithoutWindows() { return !!tray && platform !== 'darwin'; },
    stop() { unregister(); tray?.destroy(); tray = null; },
  };
}

export const quickAccessStorePath = userData => join(userData, 'quick-access.json');
