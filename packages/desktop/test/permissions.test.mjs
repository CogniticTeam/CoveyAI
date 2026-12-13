// 系统权限服务：状态归一、能否主动请求、拒绝后不重复弹窗、只打开固定的设置页。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createPermissionService, normalizeStatus } from '../permissions.js';

function fakeMac({ notif = 'not-determined', mic = 'not-determined', ax = false, screen = 'not-determined', screenAllowed = false, notifError = null, packaged = true, micReply = null } = {}) {
  const calls = [];
  const state = { notif, mic, ax, screen, screenAllowed, notifError };
  const native = {
    notificationStatus: async () => state.notif,
    requestNotifications: async () => { calls.push('notif-prompt'); if (state.notifError) return { status: state.notif, error: state.notifError }; state.notif = 'granted'; return { status: state.notif, error: null }; },
    screenCaptureAllowed: () => state.screenAllowed,
    requestScreenCapture: () => { calls.push('screen-prompt'); return false; },
  };
  const systemPreferences = {
    getMediaAccessStatus: kind => (kind === 'microphone' ? state.mic : state.screen),
    askForMediaAccess: () => { calls.push('mic-prompt'); if (micReply) return micReply; state.mic = 'granted'; return Promise.resolve(true); },
    isTrustedAccessibilityClient: prompt => { calls.push(`ax(${prompt})`); return state.ax; },
  };
  const opened = [];
  const service = createPermissionService({
    platform: 'darwin', systemPreferences, native, bundleId: 'com.cocode.desktop', packaged, requestTimeoutMs: 50,
    openExternal: async url => { opened.push(url); }, log: { warn() {} },
  });
  return { service, calls, opened, state };
}

test('状态归一：只认已知状态，provisional 视为已允许', () => {
  assert.equal(normalizeStatus('granted'), 'granted');
  assert.equal(normalizeStatus('provisional'), 'granted');
  assert.equal(normalizeStatus('denied'), 'denied');
  assert.equal(normalizeStatus('weird'), 'unknown');
  assert.equal(normalizeStatus(undefined), 'unknown');
});

test('macOS 列出四项，通知和麦克风可弹窗请求，辅助功能和屏幕录制只能去设置', async () => {
  const { service } = fakeMac();
  const items = await service.list();
  assert.deepEqual(items.map(i => [i.id, i.kind, i.onboarding, i.canRequest]), [
    ['notifications', 'prompt', true, true],
    ['microphone', 'prompt', true, true],
    ['accessibility', 'settings', false, false],
    ['screen', 'settings', false, false],
  ]);
});

test('请求通知和麦克风会弹系统窗并返回新状态', async () => {
  const { service, calls } = fakeMac();
  assert.equal((await service.request('notifications')).status, 'granted');
  assert.equal((await service.request('microphone')).status, 'granted');
  assert.deepEqual(calls, ['notif-prompt', 'mic-prompt']);
});

test('已拒绝的不会再弹窗，而是打开对应的系统设置页', async () => {
  const { service, calls, opened } = fakeMac({ notif: 'denied', mic: 'denied' });
  const items = await service.list();
  assert.equal(items.find(i => i.id === 'notifications').canRequest, false);
  assert.equal((await service.request('notifications')).status, 'denied');
  assert.equal((await service.request('microphone')).status, 'denied');
  assert.deepEqual(calls.filter(c => c !== 'ax(false)'), []);
  assert.deepEqual(opened, [
    'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.cocode.desktop',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  ]);
});

test('已允许的什么都不做', async () => {
  const { service, calls, opened } = fakeMac({ notif: 'granted', ax: true });
  assert.equal((await service.request('notifications')).status, 'granted');
  assert.equal((await service.request('accessibility')).status, 'granted');
  assert.deepEqual(calls.filter(c => c !== 'ax(false)'), []);
  assert.deepEqual(opened, []);
});

test('辅助功能和屏幕录制：触发系统提示并打开设置页', async () => {
  const { service, calls, opened } = fakeMac();
  assert.equal((await service.request('accessibility')).status, 'denied');
  assert.equal((await service.request('screen')).status, 'not-determined');
  assert.ok(calls.includes('ax(true)'));
  assert.ok(calls.includes('screen-prompt'));
  assert.deepEqual(opened, [
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  ]);
});

test('没有原生插件时通知状态为 unknown，不报错', async () => {
  const service = createPermissionService({
    platform: 'darwin', native: null, openExternal: async () => {}, log: { warn() {} },
    systemPreferences: { getMediaAccessStatus: () => 'granted', isTrustedAccessibilityClient: () => true },
  });
  const items = await service.list();
  assert.equal(items[0].status, 'unknown');
  assert.equal(items[0].canRequest, false);
});

test('Windows 只有通知和麦克风两项，都只能去设置；Linux 不列', async () => {
  const opened = [];
  const win = createPermissionService({
    platform: 'win32', openExternal: async url => { opened.push(url); }, log: { warn() {} },
    systemPreferences: { getMediaAccessStatus: () => 'denied' },
  });
  const items = await win.list();
  assert.deepEqual(items.map(i => [i.id, i.kind, i.onboarding]), [['notifications', 'settings', false], ['microphone', 'settings', false]]);
  await win.request('microphone');
  assert.deepEqual(opened, ['ms-settings:privacy-microphone']);
  const linux = createPermissionService({ platform: 'linux', systemPreferences: {}, openExternal: async () => {} });
  assert.deepEqual(await linux.list(), []);
});

test('未知 id 不打开任何页面', async () => {
  const { service, opened } = fakeMac();
  assert.equal(await service.request('camera'), null);
  assert.equal(await service.openSettings('javascript:alert(1)'), false);
  assert.deepEqual(opened, []);
});

test('主进程只接受主窗口发来的已知权限 id；打包版带麦克风授权', () => {
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  for (const channel of ['permissions:list', 'permissions:request', 'permissions:open-settings'])
    assert.match(main, new RegExp(`ipcMain\\.handle\\('${channel}', [^]*?isMainWindowSender\\(event\\)`), channel);
  assert.match(main, /PERMISSION_IDS\.includes\(id\)/);
  for (const file of ['../assets/entitlements.mac.plist', '../assets/entitlements.mac.inherit.plist'])
    assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), /com\.apple\.security\.device\.audio-input/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription, /Covey/);
});

// 复现「允许按钮点不动」：npm start 下 Electron.app 是临时签名，macOS 对通知请求直接返回
// UNErrorDomain 1（不允许），不弹窗，状态一直是「尚未询问」。旧代码静默返回原状态，按钮看起来点不动。
test('开发运行时通知请求被系统拒绝：返回 devBuild，之后不再显示「允许」', async () => {
  const { service, calls, opened } = fakeMac({ notifError: 1, packaged: false });
  const first = await service.request('notifications');
  assert.equal(first.outcome, 'devBuild');
  assert.equal(first.status, 'not-determined');
  assert.equal(first.canRequest, false, '按钮必须换成别的操作，不能还是「允许」');
  assert.equal((await service.list())[0].canRequest, false);
  const second = await service.request('notifications');
  assert.equal(second.outcome, 'devBuild');
  assert.deepEqual(calls.filter(c => c === 'notif-prompt'), ['notif-prompt'], '不重复请求');
  assert.deepEqual(opened, []);
});

test('打包版被系统拒绝申请通知：notAllowed，之后去系统设置', async () => {
  const { service, opened } = fakeMac({ notifError: 1 });
  assert.equal((await service.request('notifications')).outcome, 'notAllowed');
  assert.equal((await service.request('notifications')).outcome, 'openedSettings');
  assert.equal(opened.length, 1);
});

test('系统没有弹窗、状态没变：noPrompt；之后按钮打开系统设置', async () => {
  const { service, opened } = fakeMac({ micReply: Promise.resolve(false) });
  const first = await service.request('microphone');
  assert.equal(first.outcome, 'noPrompt');
  assert.equal(first.canRequest, false);
  assert.equal((await service.request('microphone')).outcome, 'openedSettings');
  assert.deepEqual(opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone']);
});

test('系统一直不回应时超时返回，不会让按钮永远停在请求中', async () => {
  const { service } = fakeMac({ micReply: new Promise(() => {}) });
  assert.equal((await service.request('microphone')).outcome, 'timeout');
});

test('用户在系统弹窗里拒绝：denied；打开设置失败：settingsFailed', async () => {
  const { service, state } = fakeMac({ micReply: Promise.resolve(false).then(() => { state.mic = 'denied'; return false; }) });
  assert.equal((await service.request('microphone')).outcome, 'denied');
  const broken = createPermissionService({
    platform: 'darwin', native: null, log: { warn() {} }, openExternal: async () => { throw new Error('blocked'); },
    systemPreferences: { getMediaAccessStatus: () => 'denied', isTrustedAccessibilityClient: () => false },
  });
  assert.equal((await broken.request('accessibility')).outcome, 'settingsFailed');
});
