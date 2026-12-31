// 随时唤起 Covey：两个全局快捷键（打开主窗口、快捷提问）+ 菜单栏（macOS）/ 系统托盘（Windows、Linux）常驻图标。
// 设置存在 userData/quick-access.json，渲染层通过 quick-access:get / quick-access:set 读写。
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { nativeText } from './native-i18n.js';

export const DEFAULT_QUICK_ACCESS = Object.freeze({
  shortcutEnabled: true,
  shortcut: 'CommandOrControl+Shift+Space',
  trayEnabled: true,
  // 快捷提问的小窗口（见 quick-ask.js）。⌥Space 会打出不换行空格，⌃Space、⌃⌥Space 切换输入法，
  // ⌥⌘Space 打开访达搜索，Windows 的 Alt+Space 是窗口菜单；⌥⇧Space 都不占用。
  askEnabled: true,
  askShortcut: 'Alt+Shift+Space',
});

/** 设置里的两个快捷键：开关字段、组合键字段、按下时的动作。 */
const SHORTCUTS = Object.freeze({
  toggle: { enabled: 'shortcutEnabled', key: 'shortcut', action: 'toggle' },
  ask: { enabled: 'askEnabled', key: 'askShortcut', action: 'ask' },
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

/** Also refused when picked now (input sources, Finder search); a choice saved by an earlier version keeps working. */
const TAKEN_WHEN_PICKED = { mac: ['Control+Alt+Space', 'Command+Alt+Space'], other: ['Control+Space'] };
function takenWhenPicked(accelerator, platform) {
  const mac = platform === 'darwin';
  return TAKEN_WHEN_PICKED[mac ? 'mac' : 'other'].includes(accelerator.replace('CommandOrControl', mac ? 'Command' : 'Control'));
}

export function sanitizeSettings(raw) {
  const next = { ...DEFAULT_QUICK_ACCESS };
  if (raw && typeof raw === 'object') {
    if (typeof raw.shortcutEnabled === 'boolean') next.shortcutEnabled = raw.shortcutEnabled;
    if (typeof raw.trayEnabled === 'boolean') next.trayEnabled = raw.trayEnabled;
    if (typeof raw.askEnabled === 'boolean') next.askEnabled = raw.askEnabled;
    for (const { key } of Object.values(SHORTCUTS)) {
      const accelerator = normalizeAccelerator(raw[key]);
      if (accelerator) next[key] = accelerator;
    }
  }
  return next;
}

const TEXT = {
  zh: { newChat: '新对话', ask: '快捷提问', show: '显示 Covey', quit: '退出 Covey', tooltip: 'Covey' },
  'zh-Hant': { newChat: '新對話', ask: '快速提問', show: '顯示 Covey', quit: '結束 Covey', tooltip: 'Covey' },
  en: { newChat: 'New Conversation', ask: 'Quick Ask', show: 'Show Covey', quit: 'Quit Covey', tooltip: 'Covey' },
};
const translatedTray = language => ({
  newChat: nativeText(language, TEXT.en.newChat), ask: nativeText(language, TEXT.en.ask), show: nativeText(language, TEXT.en.show), quit: nativeText(language, TEXT.en.quit), tooltip: 'Covey',
});
export const trayText = language => (/^zh-(hk|tw|hant)/i.test(language) ? TEXT['zh-Hant'] : /^zh/i.test(language) ? TEXT.zh : translatedTray(language));

/**
 * @param {object} deps Electron pieces and callbacks (injected so tests can fake them).
 * @param {string} deps.storePath  quick-access.json
 * @param {(action: 'new-chat'|'show'|'toggle'|'ask') => void} deps.onAction
 * @param {() => void} deps.quit
 */
export function createQuickAccess({ globalShortcut, Tray, Menu, nativeImage, platform, assetsDir, storePath, onAction, quit, log = console }) {
  let settings = load();
  const registered = { toggle: null, ask: null };
  const status = { toggle: 'off', ask: 'off' };
  let tray = null;
  let language = 'zh';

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

  function unregister(name) {
    if (registered[name]) { try { globalShortcut.unregister(registered[name]); } catch { /* already gone */ } }
    registered[name] = null;
  }

  /** Registers one shortcut; returns 'ok' | 'conflict' | 'duplicate' | 'reserved' | 'invalid'. */
  function register(name) {
    const normalized = normalizeAccelerator(settings[SHORTCUTS[name].key]);
    if (!normalized) return 'invalid';
    if (reservedReason(normalized, platform)) return 'reserved';
    if (registered[name] === normalized) return 'ok';
    if (Object.values(registered).includes(normalized)) return 'duplicate';
    let ok = false;
    try { ok = globalShortcut.register(normalized, () => onAction(SHORTCUTS[name].action)); }
    catch { return 'invalid'; }
    if (!ok) return 'conflict';
    registered[name] = normalized;
    return 'ok';
  }

  function applyShortcuts() {
    const names = Object.keys(SHORTCUTS), on = name => settings[SHORTCUTS[name].enabled];
    // Free what changed first, so one shortcut can take the keys the other gives up.
    for (const name of names) if (!on(name) || registered[name] !== settings[SHORTCUTS[name].key]) unregister(name);
    for (const name of names) status[name] = on(name) ? register(name) : 'off';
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
      { label: text.newChat, accelerator: registered.toggle ?? undefined, registerAccelerator: false, click: () => onAction('new-chat') },
      { label: text.ask, accelerator: registered.ask ?? undefined, registerAccelerator: false, click: () => onAction('ask') },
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
    return { settings: { ...settings }, shortcutStatus: status.toggle, askStatus: status.ask, trayActive: !!tray, platform, defaults: { ...DEFAULT_QUICK_ACCESS } };
  }

  return {
    start() { applyShortcuts(); applyTray(); return state(); },
    state,
    /** Applies a partial change. A shortcut that cannot be registered is reported and not saved. */
    update(patch) {
      const previous = settings;
      const given = patch && typeof patch === 'object' ? patch : {};
      const changed = Object.keys(SHORTCUTS).find(name => SHORTCUTS[name].key in given);
      const key = changed && SHORTCUTS[changed].key;
      const refused = (shortcut, reason) => ({ ...state(), rejected: { shortcut, status: reason, ...(changed === 'ask' ? { ask: true } : {}) } });
      if (changed && !normalizeAccelerator(given[key])) return refused(String(given[key] ?? ''), 'invalid');
      const candidate = sanitizeSettings({ ...settings, ...given });
      if (changed && candidate[key] !== settings[key] && takenWhenPicked(candidate[key], platform)) return refused(candidate[key], 'reserved');
      settings = candidate;
      applyShortcuts();
      if (changed && candidate[SHORTCUTS[changed].enabled] && status[changed] !== 'ok') {
        const reason = status[changed];
        settings = previous;
        applyShortcuts();
        return refused(candidate[key], reason);
      }
      save();
      applyTray();
      return state();
    },
    setLanguage(next) { language = next || 'zh'; if (tray) { tray.setToolTip(trayText(language).tooltip); tray.setContextMenu(trayMenu()); } },
    /** With a tray icon on Windows / Linux, closing the last window keeps Covey running. */
    keepsRunningWithoutWindows() { return !!tray && platform !== 'darwin'; },
    stop() { for (const name of Object.keys(SHORTCUTS)) unregister(name); tray?.destroy(); tray = null; },
  };
}

export const quickAccessStorePath = userData => join(userData, 'quick-access.json');
