// 提醒细分：免打扰时段（含跨午夜）、每种通知开关，以及主进程按设置过滤系统通知。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQuietTime, parseClock, passesQuietHours, sanitizeNotificationKinds, sanitizeQuietHours, shouldShowTaskNotification } from '../notification-policy.js';
import { createTaskNotifier } from '../task-notifications.js';

const at = (h, m = 0) => new Date(2026, 11, 13, h, m);

test('时间格式和默认值（旧数据缺省 = 全开、没有免打扰）', () => {
	assert.equal(parseClock('00:00'), 0);
	assert.equal(parseClock('23:59'), 1439);
	for (const bad of ['24:00', '7:30', '12:60', '', null, 900]) assert.equal(parseClock(bad), null);
	assert.deepEqual(sanitizeQuietHours(null), { enabled: false, start: '22:00', end: '08:00', allowNeedsAction: true });
	assert.deepEqual(sanitizeQuietHours({ enabled: true, start: '25:00', end: '06:15', allowNeedsAction: 'x' }), { enabled: true, start: '22:00', end: '06:15', allowNeedsAction: true });
	assert.deepEqual(sanitizeNotificationKinds({ completed: false, bogus: false }), { completed: false, failed: true, needs_action: true });
});

test('免打扰：同一天内、跨午夜、边界、开始等于结束', () => {
	const day = { enabled: true, start: '12:00', end: '14:00' };
	assert.equal(isQuietTime(at(11, 59), day), false);
	assert.equal(isQuietTime(at(12, 0), day), true, '开始时刻包含在内');
	assert.equal(isQuietTime(at(14, 0), day), false, '结束时刻不包含');
	const night = { enabled: true, start: '22:00', end: '08:00' };
	assert.equal(isQuietTime(at(23, 0), night), true);
	assert.equal(isQuietTime(at(0, 0), night), true);
	assert.equal(isQuietTime(at(7, 59), night), true);
	assert.equal(isQuietTime(at(8, 0), night), false);
	assert.equal(isQuietTime(at(21, 59), night), false);
	assert.equal(isQuietTime(at(23, 0), { ...night, enabled: false }), false);
	assert.equal(isQuietTime(at(23, 0), { enabled: true, start: '09:00', end: '09:00' }), false);
});

test('免打扰时可保留“需要处理”；每种通知可单独关闭', () => {
	const quiet = { enabled: true, start: '22:00', end: '08:00', allowNeedsAction: true };
	assert.equal(passesQuietHours('completed', quiet, at(23)), false);
	assert.equal(passesQuietHours('needs_action', quiet, at(23)), true);
	assert.equal(passesQuietHours('need_confirm', quiet, at(23)), true, '提示音事件名也认');
	assert.equal(passesQuietHours('needs_action', { ...quiet, allowNeedsAction: false }, at(23)), false);
	assert.equal(shouldShowTaskNotification('failed', { kinds: { failed: false } }, at(12)), false);
	assert.equal(shouldShowTaskNotification('completed', {}, at(12)), true);
	assert.equal(shouldShowTaskNotification('completed', { quietHours: quiet }, at(23)), false);
});

test('主进程：关掉的通知种类和免打扰时段不弹通知，但仍请界面按它的设置响提示音', () => {
	const shown = [];
	const sounds = [];
	class FakeNotification {
		static isSupported() { return true; }
		constructor(options) { this.options = options; shown.push(this); }
		on() {} show() {} close() {}
	}
	let clock = at(12);
	const notifier = createTaskNotifier({ Notification: FakeNotification, getWindow: () => null, openTask() {}, playSound: event => { sounds.push(event); return true; }, platform: 'darwin', now: () => clock });
	notifier.setPreferences({ kinds: { completed: false }, quietHours: { enabled: true, start: '22:00', end: '08:00', allowNeedsAction: true } });
	assert.equal(notifier.handle({ sessionId: 's1', kind: 'completed', key: 'r1' }).status, 'filtered');
	assert.deepEqual(sounds, ['reply_done']);
	assert.equal(notifier.handle({ sessionId: 's1', kind: 'failed', key: 'r2' }).status, 'shown');
	clock = at(23, 30);
	assert.equal(notifier.handle({ sessionId: 's2', kind: 'failed', key: 'r3' }).status, 'filtered');
	assert.equal(notifier.handle({ sessionId: 's3', kind: 'needs_action', action: 'approval', key: 'r4' }).status, 'shown');
	assert.equal(shown.length, 2);
	// 旧界面只报 enabled：不会把细分设置清掉之外的东西带进来。
	notifier.setPreferences(null);
	assert.equal(notifier.handle({ sessionId: 's4', kind: 'completed', key: 'r5' }).status, 'shown');
});
