// 任务系统通知的界面一侧：路由、提示音白名单、总开关同步、预加载桥接口。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadTs } from './lib/load-ts.mjs';

const require = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = require('typescript');
async function load(path) {
	const source = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^import type .*$/gm, '');
	const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
	return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const store = new Map();
const sent = [];
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.window = { toraWindow: { setTaskNotificationsEnabled: enabled => sent.push(enabled) } };

const route = await load('../packages/desktop/frontend/src/lib/taskNotifications.ts');
const prefs = await loadTs('packages/desktop/frontend/src/lib/systemNotifications.ts');

test('点击通知打开对应任务的路由，拒绝不合法的 id', () => {
	assert.equal(route.taskRoute({ sessionId: 's-1', agentId: 'agent_1' }), '/chat/agent_1/s-1');
	assert.equal(route.taskRoute({ sessionId: '../x', agentId: 'a' }), null);
	assert.equal(route.taskRoute({ sessionId: 's', agentId: null }), null);
	assert.equal(route.taskRoute(null), null);
});

test('主进程只能请求完成、需要处理、出错三种提示音', () => {
	for (const sound of ['reply_done', 'need_confirm', 'error']) assert.equal(route.isTaskNotificationSound(sound), true);
	for (const sound of ['send', 'custom', '', null, 3]) assert.equal(route.isTaskNotificationSound(sound), false);
});

test('总开关默认开；同步和修改都会告诉主进程', () => {
	assert.equal(prefs.systemMessageNotificationsEnabled(), true);
	prefs.syncSystemNotificationPreference();
	prefs.setSystemMessageNotificationsEnabled(false);
	assert.equal(prefs.systemMessageNotificationsEnabled(), false);
	prefs.syncSystemNotificationPreference();
	assert.deepEqual(sent, [true, false, false]);
});

test('预加载桥暴露任务通知接口，任务通知不接受渲染层传入的标题或正文', () => {
	const preload = readFileSync(new URL('../packages/desktop/preload.cjs', import.meta.url), 'utf8');
	for (const name of ['setTaskNotificationsEnabled', 'reportVisibleSession', 'takePendingTaskOpen', 'onOpenTaskFromNotification', 'onNotificationSound'])
		assert.match(preload, new RegExp(`\\b${name}:`));
	assert.match(preload, /'notifications:task-prefs', \{ enabled: enabled !== false \}/);
	const main = readFileSync(new URL('../packages/desktop/main.js', import.meta.url), 'utf8');
	for (const channel of ['notifications:task-prefs', 'notifications:visible-session', 'notifications:take-pending-task'])
		assert.match(main, new RegExp(`ipcMain\\.on\\('${channel}', \\(?event[^]*?isMainWindowSender\\(event\\)`), channel);
	// Everything goes to the notifier, except a conversation the person is looking at in the quick ask window and what a project keeps quiet.
	assert.match(main, /asapi\.onRunAttention\?\.\(notice => \{ if \(!notice\.quiet && \(notice\.kind === 'resolved' \|\| !quickAsk\.isShowing\(notice\.sessionId\)\)\) taskNotifier\.handle\(notice\)/);
});
