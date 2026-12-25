// 电脑控制覆盖层（主进程）：鼠标穿透、截图时隐藏、停止、设置开关、状态文字。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createComputerOverlay, overlayLabel, sanitizeOverlaySettings, STOP_ACCELERATOR } from '../computer-overlay.js';

function fakes() {
  const windows = [];
  class FakeWindow {
    constructor(options) {
      this.options = options; this.visible = false; this.opacity = 1; this.ignore = null; this.sent = [];
      this.protected = false; this.bounds = null; this.destroyed = false; this.top = null;
      this.webContents = { send: (channel, message) => this.sent.push(message), on() {}, setWindowOpenHandler() {} };
      windows.push(this);
    }
    setAlwaysOnTop(flag, level) { this.top = [flag, level]; }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(value, options) { this.ignore = [value, options]; }
    setContentProtection(value) { this.protected = value; }
    on() {}
    loadFile() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    setOpacity(value) { this.opacity = value; }
    setBounds(bounds) { this.bounds = bounds; }
    destroy() { this.destroyed = true; }
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1800, height: 1169 } };
  const screen = { getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 5, y: 5 }) };
  const shortcuts = new Map();
  const globalShortcut = { register: (acc, fn) => { shortcuts.set(acc, fn); return true; }, unregister: acc => shortcuts.delete(acc) };
  const interrupted = [];
  const overlay = createComputerOverlay({
    BrowserWindow: FakeWindow, screen, globalShortcut, userData: mkdtempSync(join(tmpdir(), 'covey-overlay-')),
    preloadPath: '/x/preload.cjs', htmlPath: '/x/index.html', getLanguage: () => 'zh', interrupt: id => { interrupted.push(id); return true; },
    platform: 'darwin', log: { warn() {} },
  });
  return { overlay, windows, shortcuts, interrupted };
}

test('点击前光标先滑到目标；窗口鼠标穿透、置顶、开启内容保护', async () => {
  const { overlay, windows } = fakes();
  const started = Date.now();
  assert.equal(await overlay.handle({ phase: 'before', action: 'click', x: 400, y: 300, sessionId: 's1', clickCount: 1 }), null);
  assert.ok(Date.now() - started >= 300, '等光标滑过去再真正点击');
  const [win] = windows;
  assert.deepEqual(win.ignore, [true, { forward: true }]);
  assert.equal(win.options.focusable, false);
  assert.equal(win.protected, true);
  assert.deepEqual(win.top, [true, 'screen-saver']);
  assert.equal(win.visible, true);
  const action = win.sent.find(m => m.type === 'action');
  assert.deepEqual(action.at, { x: 400, y: 300 });
  assert.equal(action.label, '点击');
  assert.equal(action.title, 'Covey 正在操控电脑');
  await overlay.handle({ phase: 'after', action: 'click', x: 400, y: 300, sessionId: 's1', ok: true });
  assert.equal(win.sent.at(-1).type, 'done');
  overlay.dispose();
});

test('截屏前把覆盖层透明度降到 0，截完恢复', async () => {
  const { overlay, windows } = fakes();
  await overlay.handle({ phase: 'before', action: 'move', x: 1, y: 1, sessionId: 's1' });
  const [win] = windows;
  await overlay.handle({ phase: 'before', action: 'screenshot', sessionId: 's1' });
  assert.equal(win.opacity, 0);
  await overlay.handle({ phase: 'after', action: 'screenshot', sessionId: 's1' });
  assert.equal(win.opacity, 1);
  overlay.dispose();
});

test('停止：中止当前会话，之后同一会话的动作被拒绝；快捷键只在操控期间注册', async () => {
  const { overlay, shortcuts, interrupted } = fakes();
  assert.equal(shortcuts.size, 0);
  await overlay.handle({ phase: 'before', action: 'type', text: 'hi', length: 2, sessionId: 's9' });
  assert.ok(shortcuts.has(STOP_ACCELERATOR));
  shortcuts.get(STOP_ACCELERATOR)();
  assert.deepEqual(interrupted, ['s9']);
  assert.deepEqual(await overlay.handle({ phase: 'before', action: 'click', x: 1, y: 1, sessionId: 's9' }), { cancel: true });
  assert.equal(await overlay.handle({ phase: 'before', action: 'type', text: 'x', length: 1, sessionId: 'other' }), null, '别的会话不受影响');
  overlay.dispose();
  assert.equal(shortcuts.size, 0);
});

test('只接受覆盖层自己发来的停止和穿透切换', async () => {
  const { overlay, windows, interrupted } = fakes();
  await overlay.handle({ phase: 'before', action: 'key', keys: ['cmd', 'c'], sessionId: 's2' });
  const [win] = windows;
  overlay.setInteractive({}, true);
  assert.deepEqual(win.ignore, [true, { forward: true }]);
  overlay.setInteractive(win.webContents, true);
  assert.deepEqual(win.ignore, [false, { forward: true }]);
  assert.equal(overlay.stopFrom({}), false);
  assert.deepEqual(interrupted, []);
  overlay.stopFrom(win.webContents);
  assert.deepEqual(interrupted, ['s2']);
  overlay.dispose();
});

test('设置关闭后不画光标，但停止照常可用；设置会保存', async () => {
  const { overlay, windows, shortcuts } = fakes();
  assert.equal(overlay.state().settings.enabled, true, '默认开');
  overlay.update({ enabled: false });
  await overlay.handle({ phase: 'before', action: 'click', x: 1, y: 1, sessionId: 's3' });
  assert.equal(windows.length, 0);
  assert.ok(shortcuts.has(STOP_ACCELERATOR));
  assert.deepEqual(sanitizeOverlaySettings({ enabled: 'yes' }), { enabled: true });
  overlay.dispose();
});

test('状态文字：多语言、按键符号、输入预览截断', () => {
  assert.equal(overlayLabel({ action: 'click', clickCount: 2 }, 'zh'), '双击');
  assert.equal(overlayLabel({ action: 'click', button: 'right' }, 'en-US'), 'Right-click');
  assert.equal(overlayLabel({ action: 'key', keys: ['cmd', 'shift', 'z'] }, 'zh'), '按键 ⌘⇧Z');
  assert.equal(overlayLabel({ action: 'type', text: '你好', length: 2 }, 'zh-TW'), '輸入 “你好”');
  assert.match(overlayLabel({ action: 'type', text: 'x'.repeat(40), length: 40 }, 'en-GB'), /…” \(40 characters\)$/);
  assert.equal(overlayLabel({ action: 'scroll', direction: 'up' }, 'zh-HK'), '捲動 向上');
  assert.equal(overlayLabel({ action: 'open', app: 'Finder' }, 'zh'), '打开 Finder');
});

test('覆盖层页面：严格 CSP、不加载外部资源，预加载只暴露三个接口', () => {
  const html = readFileSync(new URL('../assets/computer-overlay/index.html', import.meta.url), 'utf8');
  assert.match(html, /default-src 'none'; script-src 'self'/);
  assert.doesNotMatch(html, /https?:\/\//);
  const preload = readFileSync(new URL('../computer-overlay-preload.cjs', import.meta.url), 'utf8');
  assert.match(preload, /exposeInMainWorld\('coveyOverlay'/);
  for (const name of ['onEvent', 'setInteractive', 'stop']) assert.match(preload, new RegExp(`${name}:`));
});
