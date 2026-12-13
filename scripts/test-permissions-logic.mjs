// 权限首启引导的判定、依次请求和设置里的按钮选择（渲染层 lib/permissions.ts）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = require('typescript');
async function load(path) {
	const source = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^import type .*$/gm, '');
	const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
	return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
globalThis.window = {};
const lib = await load('../packages/desktop/frontend/src/lib/permissions.ts');

const item = (id, status, extra = {}) => ({
	id, status, kind: 'prompt', onboarding: true, canRequest: status === 'not-determined', canOpenSettings: true, ...extra,
});
const mac = (...items) => ({ platform: 'darwin', packaged: true, items });

test('首次打开、系统还没问过时显示引导', () => {
	const snap = mac(item('notifications', 'not-determined'), item('microphone', 'not-determined'),
		item('accessibility', 'denied', { kind: 'settings', onboarding: false, canRequest: false }));
	assert.equal(lib.shouldShowOnboarding(snap, null), true);
	assert.deepEqual(lib.onboardingItems(snap).map(i => i.id), ['notifications', 'microphone']);
});

test('引导只出现一次：继续或以后再说之后都不再出现', () => {
	const snap = mac(item('notifications', 'not-determined'));
	assert.equal(lib.readOnboardingRecord(), null);
	lib.writeOnboardingRecord('skipped');
	assert.equal(lib.readOnboardingRecord(), 'skipped');
	assert.equal(lib.shouldShowOnboarding(snap, lib.readOnboardingRecord()), false);
	lib.writeOnboardingRecord('done');
	assert.equal(lib.shouldShowOnboarding(snap, 'done'), false);
	lib.clearOnboardingRecord();
	assert.equal(lib.shouldShowOnboarding(snap, lib.readOnboardingRecord()), true, '手动验收参数清掉记录后重新出现');
	store.set(lib.ONBOARDING_KEY, 'garbage');
	assert.equal(lib.readOnboardingRecord(), null);
});

test('都已允许或都已拒绝时不显示引导（拒绝过的系统不会再弹窗，不骚扰）', () => {
	assert.equal(lib.shouldShowOnboarding(mac(item('notifications', 'granted'), item('microphone', 'granted')), null), false);
	assert.equal(lib.shouldShowOnboarding(mac(item('notifications', 'denied'), item('microphone', 'denied')), null), false);
	assert.equal(lib.shouldShowOnboarding(null, null), false);
	assert.equal(lib.shouldShowOnboarding({ platform: 'win32', packaged: true, items: [item('notifications', 'unknown', { kind: 'settings', onboarding: false, canRequest: false })] }, null), false);
});

test('依次请求：一项完成后才请求下一项，跳过没勾选的', async () => {
	const order = [];
	let running = 0;
	const request = async id => {
		running += 1;
		assert.equal(running, 1, '不能同时弹两个系统窗');
		order.push(`start:${id}`);
		await new Promise(resolve => setTimeout(resolve, 5));
		order.push(`end:${id}`);
		running -= 1;
		return { ...item(id, id === 'microphone' ? 'denied' : 'granted'), outcome: id === 'microphone' ? 'denied' : 'granted' };
	};
	const items = [item('notifications', 'not-determined'), item('microphone', 'not-determined')];
	const steps = [];
	const all = await lib.requestInOrder(items, new Set(['notifications', 'microphone']), request, id => steps.push(id));
	assert.deepEqual(order, ['start:notifications', 'end:notifications', 'start:microphone', 'end:microphone']);
	assert.deepEqual(steps, ['notifications', 'microphone']);
	assert.deepEqual(all, { notifications: { status: 'granted', outcome: 'granted' }, microphone: { status: 'denied', outcome: 'denied' } });
	order.length = 0;
	const some = await lib.requestInOrder(items, new Set(['notifications']), request);
	assert.deepEqual(order, ['start:notifications', 'end:notifications']);
	assert.deepEqual(some, { notifications: { status: 'granted', outcome: 'granted' } });
});

test('桥不可用时请求结果记为 unknown，不抛错', async () => {
	const result = await lib.requestInOrder([item('notifications', 'not-determined')], new Set(['notifications']), async () => null);
	assert.deepEqual(result, { notifications: { status: 'unknown', outcome: 'failed' } }, '桥没给结果也要有反馈');
	assert.equal(lib.hasPermissionBridge(), false);
	assert.equal(await lib.listPermissions(), null);
	assert.equal(await lib.requestPermission('notifications'), null);
	assert.equal(await lib.openPermissionSettings('notifications'), false);
});

test('每个请求结果都有反馈：未知结果按失败处理，语气区分成功 / 下一步 / 警告', () => {
	assert.deepEqual(lib.toResult(null), { status: 'unknown', outcome: 'failed' });
	assert.deepEqual(lib.toResult(item('notifications', 'granted')), { status: 'granted', outcome: 'granted' });
	assert.deepEqual(lib.toResult({ ...item('notifications', 'not-determined'), outcome: 'devBuild' }), { status: 'not-determined', outcome: 'devBuild' });
	assert.deepEqual(lib.toResult({ ...item('notifications', 'not-determined'), outcome: 'weird' }), { status: 'not-determined', outcome: 'failed' });
	assert.equal(lib.outcomeTone('granted'), 'success');
	assert.equal(lib.outcomeTone('openedSettings'), 'info');
	for (const outcome of ['denied', 'noPrompt', 'devBuild', 'notAllowed', 'timeout', 'failed', 'settingsFailed']) assert.equal(lib.outcomeTone(outcome), 'warning');
});

test('设置里的按钮：已允许不显示；没问过显示「允许」；拒绝过或只能去设置的显示「打开系统设置」', () => {
	assert.equal(lib.permissionAction(item('notifications', 'granted')), 'none');
	assert.equal(lib.permissionAction(item('notifications', 'not-determined')), 'allow');
	assert.equal(lib.permissionAction(item('notifications', 'denied')), 'settings');
	assert.equal(lib.permissionAction(item('accessibility', 'denied', { kind: 'settings', canRequest: false })), 'settings');
	assert.equal(lib.permissionAction(item('screen', 'not-determined', { kind: 'settings', canRequest: false })), 'settings');
	assert.equal(lib.permissionAction(item('x', 'denied', { canOpenSettings: false })), 'none');
});

test('预加载桥只传权限 id；界面挂载了引导和设置区域', () => {
	const preload = readFileSync(new URL('../packages/desktop/preload.cjs', import.meta.url), 'utf8');
	assert.match(preload, /listPermissions: \(\) => ipcRenderer\.invoke\('permissions:list'\)/);
	assert.match(preload, /requestPermission: \(id\) => ipcRenderer\.invoke\('permissions:request', String\(id\)\)/);
	assert.match(preload, /openPermissionSettings: \(id\) => ipcRenderer\.invoke\('permissions:open-settings', String\(id\)\)/);
	const app = readFileSync(new URL('../packages/desktop/frontend/src/App.tsx', import.meta.url), 'utf8');
	assert.match(app, /<PermissionOnboarding \/>/);
	const settings = readFileSync(new URL('../packages/desktop/frontend/src/components/dialog/SettingsDialog.tsx', import.meta.url), 'utf8');
	assert.match(settings, /<PermissionsSection \/>/);
});

test('每种界面语言都有全部权限文案', () => {
	for (const name of ['en', 'en-US', 'en-GB', 'zh', 'zh-HK', 'zh-TW', 'zh-Hant']) {
		const locale = JSON.parse(readFileSync(new URL(`../packages/desktop/frontend/src/i18n/locales/${name}.json`, import.meta.url), 'utf8'));
		for (const id of ['notifications', 'microphone', 'accessibility', 'screen'])
			assert.ok(locale.permissions.items[id].title && locale.permissions.items[id].reason, `${name} ${id}`);
		assert.match(locale.permissions.devNote, /Electron/);
		assert.match(locale.permissions.devNote, /Covey/);
		for (const outcome of lib.PERMISSION_OUTCOMES) assert.ok(locale.permissions.outcome[outcome], `${name} outcome.${outcome}`);
		assert.ok(locale.permissions.requesting);
	}
});
