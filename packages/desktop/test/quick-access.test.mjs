// 随时唤起：快捷键校验、冲突处理、托盘图标、设置持久化（Electron 用替身，不弹窗口）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuickAccess, DEFAULT_QUICK_ACCESS, normalizeAccelerator, reservedReason, sanitizeSettings, trayText } from '../quick-access.js';
import { readLocale } from '../../../scripts/lib/locales.mjs';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../frontend/src/lib/quickAccess.ts', import.meta.url), 'utf8')
	.replace("import i18n from '@/i18n';", "const i18n = { t: key => key.replace('common.key', '') };");
const renderer = await import('data:text/javascript,' + encodeURIComponent(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText));

function fakes({ taken = [] } = {}) {
	const registered = new Map();
	const trays = [];
	const actions = [];
	return {
		registered, trays, actions,
		globalShortcut: {
			register: (accelerator, callback) => { if (taken.includes(accelerator) || registered.has(accelerator)) return false; registered.set(accelerator, callback); return true; },
			unregister: accelerator => registered.delete(accelerator),
		},
		Tray: class { constructor(image) { this.image = image; this.destroyed = false; trays.push(this); } setToolTip(text) { this.tooltip = text; } setContextMenu(menu) { this.menu = menu; } on(event, callback) { this[`on_${event}`] = callback; } destroy() { this.destroyed = true; } },
		Menu: { buildFromTemplate: items => ({ items }) },
		nativeImage: { createFromPath: path => ({ path, template: false, setTemplateImage(value) { this.template = value; } }) },
	};
}

function make(platform = 'darwin', options = {}) {
	const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'covey-quick-access-'));
	const f = options.fakes ?? fakes(options);
	let quitCalls = 0;
	const qa = createQuickAccess({ ...f, platform, assetsDir: '/assets', storePath: join(dir, 'quick-access.json'), onAction: action => f.actions.push(action), quit: () => { quitCalls += 1; }, log: { warn() {} } });
	return { qa, f, dir, quits: () => quitCalls };
}

test('快捷键格式：规范化、必须有修饰键、不能只按 Shift', () => {
	assert.equal(normalizeAccelerator('cmdorctrl+shift+space'), 'CommandOrControl+Shift+Space');
	assert.equal(normalizeAccelerator('Shift+Option+k'), 'Alt+Shift+K');
	assert.equal(normalizeAccelerator('F5'), 'F5');
	assert.equal(normalizeAccelerator('K'), null);
	assert.equal(normalizeAccelerator('Shift+K'), null);
	assert.equal(normalizeAccelerator('Ctrl+K+J'), null);
	assert.equal(normalizeAccelerator('Ctrl+Nope'), null);
	assert.equal(normalizeAccelerator(42), null);
	assert.equal(reservedReason('CommandOrControl+Q', 'darwin'), 'system');
	assert.equal(reservedReason('Alt+F4', 'win32'), 'system');
	assert.equal(reservedReason('CommandOrControl+Shift+Space', 'darwin'), null);
	assert.deepEqual(sanitizeSettings({ shortcut: 'bad', trayEnabled: 'yes', shortcutEnabled: false }), { ...DEFAULT_QUICK_ACCESS, shortcutEnabled: false });
});

test('启动时注册默认快捷键并显示菜单栏模板图标；按快捷键触发唤起', () => {
	const { qa, f } = make('darwin');
	const state = qa.start();
	assert.equal(state.shortcutStatus, 'ok');
	assert.ok(f.registered.has('CommandOrControl+Shift+Space'));
	assert.equal(f.trays.length, 1);
	assert.equal(f.trays[0].image.path, '/assets/tray/trayTemplate.png');
	assert.equal(f.trays[0].image.template, true);
	assert.deepEqual(f.trays[0].menu.items.filter(item => item.label).map(item => item.label), ['新对话', '快捷提问', '显示 Covey', '退出 Covey']);
	f.registered.get('CommandOrControl+Shift+Space')();
	f.trays[0].menu.items[0].click();
	f.trays[0].menu.items[1].click();
	f.trays[0].menu.items[2].click();
	f.registered.get('Alt+Shift+Space')();
	assert.deepEqual(f.actions, ['toggle', 'new-chat', 'ask', 'show', 'ask']);
	assert.equal(qa.keepsRunningWithoutWindows(), false, 'macOS 关窗口本来就不退出');
});

test('冲突时报告并保留原来的快捷键，不写入设置', () => {
	const { qa, f, dir } = make('darwin', { taken: ['Alt+Space'] });
	qa.start();
	const result = qa.update({ shortcut: 'Alt+Space' });
	assert.deepEqual(result.rejected, { shortcut: 'Alt+Space', status: 'conflict' });
	assert.equal(result.settings.shortcut, 'CommandOrControl+Shift+Space');
	assert.ok(f.registered.has('CommandOrControl+Shift+Space'), '原快捷键仍然可用');
	assert.equal(qa.update({ shortcut: 'CommandOrControl+Q' }).rejected.status, 'reserved');
	assert.equal(qa.update({ shortcut: 'Shift+A' }).rejected.status, 'invalid');
	const ok = qa.update({ shortcut: 'Control+Alt+C' });
	assert.equal(ok.rejected, undefined);
	assert.deepEqual([...f.registered.keys()].sort(), ['Alt+Shift+Space', 'Control+Alt+C']);
	assert.equal(JSON.parse(readFileSync(join(dir, 'quick-access.json'), 'utf8')).shortcut, 'Control+Alt+C');
	rmSync(dir, { recursive: true, force: true });
});

test('关掉快捷键和图标；重启后保持；Windows 托盘让关窗口不退出', () => {
	const { qa, f, dir } = make('win32');
	qa.start();
	assert.equal(f.trays[0].image.path, '/assets/icon.ico');
	assert.equal(qa.keepsRunningWithoutWindows(), true);
	f.trays[0].on_click();
	assert.deepEqual(f.actions, ['show'], 'Windows 单击托盘显示窗口');
	qa.setLanguage('en-US');
	assert.equal(f.trays[0].menu.items[4].label, 'Quit Covey');
	f.trays[0].menu.items[4].click();
	qa.update({ shortcutEnabled: false, askEnabled: false, trayEnabled: false });
	assert.equal(f.registered.size, 0);
	assert.equal(f.trays[0].destroyed, true);
	assert.equal(qa.keepsRunningWithoutWindows(), false);

	const again = make('win32', { dir });
	const state = again.qa.start();
	assert.equal(state.settings.shortcutEnabled, false);
	assert.equal(state.settings.trayEnabled, false);
	assert.equal(state.shortcutStatus, 'off');
	assert.equal(again.f.trays.length, 0);
	assert.equal(trayText('zh-TW').newChat, '新對話');
	rmSync(dir, { recursive: true, force: true });
});

test('快捷提问的快捷键：单独开关，不能和唤起重复，新选时避开切换输入法的组合', () => {
	const { qa, f, dir } = make('darwin');
	assert.equal(qa.start().askStatus, 'ok');
	assert.deepEqual(qa.update({ askShortcut: 'CommandOrControl+Shift+Space' }).rejected, { shortcut: 'CommandOrControl+Shift+Space', status: 'duplicate', ask: true });
	assert.equal(qa.update({ askShortcut: 'Control+Alt+Space' }).rejected.status, 'reserved');
	assert.equal(qa.state().settings.askShortcut, 'Alt+Shift+Space');
	assert.ok(f.registered.has('Alt+Shift+Space'), '原快捷键仍然可用');
	assert.equal(qa.update({ askEnabled: false }).askStatus, 'off');
	assert.deepEqual([...f.registered.keys()], ['CommandOrControl+Shift+Space']);
	rmSync(dir, { recursive: true, force: true });
});

test('录制快捷键：按键转成 accelerator，按平台显示', () => {
	const press = (code, mods = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
	assert.equal(renderer.acceleratorFromEvent(press('Space', { metaKey: true, shiftKey: true }), 'darwin'), 'CommandOrControl+Shift+Space');
	assert.equal(renderer.acceleratorFromEvent(press('KeyK', { ctrlKey: true, altKey: true }), 'darwin'), 'Control+Alt+K');
	assert.equal(renderer.acceleratorFromEvent(press('KeyK', { ctrlKey: true, altKey: true }), 'win32'), 'CommandOrControl+Alt+K');
	assert.equal(renderer.acceleratorFromEvent(press('ShiftLeft', { shiftKey: true }), 'darwin'), null);
	assert.equal(renderer.acceleratorFromEvent(press('Digit1', { metaKey: true }), 'win32'), 'Super+1');
	assert.deepEqual(renderer.acceleratorLabel('CommandOrControl+Shift+Space', 'darwin'), ['⌘', '⇧', 'Space']);
	assert.deepEqual(renderer.acceleratorLabel('CommandOrControl+Shift+Space', 'win32'), ['Ctrl', 'Shift', 'Space']);
	// 录到的每个组合都能被主进程接受（Shift 单独除外）。
	for (const accelerator of ['CommandOrControl+Shift+Space', 'Control+Alt+K', 'Super+1', 'Alt+F2']) assert.ok(normalizeAccelerator(accelerator), accelerator);
});

test('每种界面语言都有随时唤起文案', () => {
	const keys = ['title', 'desc', 'shortcutTitle', 'shortcutDesc', 'keysTitle', 'keysDesc', 'recording', 'recordingHint', 'change', 'reset', 'menuBarTitle', 'menuBarDesc', 'trayTitle', 'trayDesc'];
	for (const name of ['en', 'en-GB', 'en-US', 'zh', 'zh-HK', 'zh-TW', 'zh-Hant']) {
		const locale = readLocale(name);
		for (const key of keys) assert.equal(typeof locale.quickAccess[key], 'string', `${name} quickAccess.${key}`);
		for (const key of ['conflict', 'reserved', 'invalid']) assert.match(locale.quickAccess.problem[key], /\{\{keys\}\}/);
	}
});
