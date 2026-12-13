import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTaskNotifier, taskNotificationOptions, taskNotificationCopy, taskSoundEvent, windowsBuild,
  windowsUrgentToastXml, TASK_NOTIFICATION_GROUP,
} from '../task-notifications.js';

class FakeNotification {
  static instances = [];
  static supported = true;
  static isSupported() { return FakeNotification.supported; }
  constructor(options) { this.options = options; this.handlers = {}; this.shown = false; this.closed = false; FakeNotification.instances.push(this); }
  on(name, fn) { (this.handlers[name] ||= []).push(fn); return this; }
  emit(name, ...args) { for (const fn of this.handlers[name] || []) fn({}, ...args); }
  show() { this.shown = true; }
  close() { this.closed = true; this.emit('close'); }
}

function fakeWindow({ focused = true, visible = true, minimized = false } = {}) {
  return { focused, visible, minimized, isDestroyed: () => false, isFocused() { return this.focused; }, isVisible() { return this.visible; }, isMinimized() { return this.minimized; } };
}

function setup({ platform = 'darwin', osRelease = '25.0.0', window = fakeWindow({ focused: false }), uiAvailable = true } = {}) {
  FakeNotification.instances = [];
  FakeNotification.supported = true;
  const opened = [], sounds = [];
  const notifier = createTaskNotifier({
    Notification: FakeNotification, platform, osRelease,
    getWindow: () => window,
    openTask: target => opened.push(target),
    playSound: sound => { sounds.push(sound); return uiAvailable; },
    log: { warn() {} },
  });
  notifier.setLanguage('zh');
  return { notifier, opened, sounds, window, shown: () => FakeNotification.instances };
}

const completed = { sessionId: 's1', agentId: 'a1', kind: 'completed', key: 'end:r1', reason: 'completed' };
const failed = { sessionId: 's1', agentId: 'a1', kind: 'failed', key: 'end:r2', reason: 'error' };
const approval = { sessionId: 's1', agentId: 'a1', kind: 'needs_action', action: 'approval', key: 'confirm:r3:t1' };
const question = { sessionId: 's2', agentId: 'a1', kind: 'needs_action', action: 'question', key: 'question:q1' };

test('三种事件各有中英文标题和文案，提问与批准分开', () => {
  assert.deepEqual(taskNotificationCopy(completed, 'zh'), { title: '任务已完成', body: 'Covey 完成了一个任务，点击查看结果。' });
  assert.equal(taskNotificationCopy(failed, 'zh').title, '任务失败');
  assert.equal(taskNotificationCopy({ ...failed, reason: 'exceed_max_iters' }, 'zh').title, '任务未完成');
  assert.equal(taskNotificationCopy(approval, 'zh').title, '需要你批准');
  assert.equal(taskNotificationCopy(question, 'zh').title, '需要你回答');
  assert.equal(taskNotificationCopy(completed, 'en-US').title, 'Task complete');
  assert.equal(taskNotificationCopy(failed, 'en-GB').title, 'Task failed');
  assert.equal(taskNotificationCopy(approval, 'en').title, 'Approval needed');
  assert.equal(taskNotificationCopy(question, 'en').title, 'Covey has a question');
  assert.equal(taskNotificationCopy(completed, 'zh-TW').title, '任務已完成');
  assert.equal(taskNotificationCopy(completed, 'zh-HK').body, 'Covey 完成了一個任務，點擊查看結果。');
  assert.equal(taskNotificationCopy({ kind: 'resolved' }, 'zh'), null);
});

test('提示音事件：完成=回复完成，失败=出错，需要处理=需要你处理', () => {
  assert.equal(taskSoundEvent('completed'), 'reply_done');
  assert.equal(taskSoundEvent('failed'), 'error');
  assert.equal(taskSoundEvent('needs_action'), 'need_confirm');
});

test('Windows 10 2004+ 用 urgent 场景的 toast，并转义文案', () => {
  assert.equal(windowsBuild('10.0.22631'), 22631);
  assert.equal(windowsBuild('6.3.9600'), 0);
  const options = taskNotificationOptions(approval, { language: 'zh', platform: 'win32', osRelease: '10.0.22631', silent: true, sessionId: 's1' });
  assert.match(options.toastXml, /^<toast scenario="urgent"/);
  assert.match(options.toastXml, /<audio silent="true"\/>/);
  assert.match(options.toastXml, /<text>需要你批准<\/text>/);
  assert.equal(options.urgency, undefined);
  assert.equal(options.id, 'covey-task-s1');
  assert.equal(options.groupId, TASK_NOTIFICATION_GROUP);
  assert.equal(windowsUrgentToastXml({ title: 'a<b', body: 'x & "y"', silent: false }).includes('a&lt;b</text><text>x &amp; &quot;y&quot;'), true);
  assert.ok(!windowsUrgentToastXml({ title: 't', body: 'b', silent: false }).includes('<audio'), '界面不在时保留系统声音');
});

test('老 Windows 退回 critical + 不自动消失；Linux 用 critical；macOS 不加平台不支持的字段', () => {
  const old = taskNotificationOptions(completed, { language: 'en', platform: 'win32', osRelease: '10.0.18363', silent: true, sessionId: 's1' });
  assert.equal(old.toastXml, undefined);
  assert.equal(old.urgency, 'critical');
  assert.equal(old.timeoutType, 'never');
  const linux = taskNotificationOptions(completed, { language: 'en', platform: 'linux', osRelease: '6.8.0', silent: true, sessionId: 's1' });
  assert.equal(linux.urgency, 'critical');
  const mac = taskNotificationOptions(completed, { language: 'en', platform: 'darwin', osRelease: '25.0.0', silent: true, sessionId: 's1' });
  assert.deepEqual(Object.keys(mac).sort(), ['body', 'groupId', 'id', 'silent', 'title']);
  assert.equal(mac.silent, true);
});

test('后台任务：弹通知、静音系统声，由界面播 Covey 提示音；点击回到对应任务', () => {
  const { notifier, opened, sounds, shown } = setup();
  const result = notifier.handle(completed);
  assert.equal(result.status, 'shown');
  assert.equal(shown().length, 1);
  assert.equal(shown()[0].shown, true);
  assert.equal(shown()[0].options.silent, true);
  assert.deepEqual(sounds, ['reply_done']);
  shown()[0].emit('click');
  assert.deepEqual(opened, [{ sessionId: 's1', agentId: 'a1' }]);
});

test('界面不在（没有窗口）时系统通知自带声音，不会无声', () => {
  const { notifier, shown } = setup({ window: null, uiAvailable: false });
  notifier.handle(failed);
  assert.equal(shown()[0].options.silent, false);
});

test('同一事件只弹一次（SSE 重放、重复推送）', () => {
  const { notifier, shown, sounds } = setup();
  assert.equal(notifier.handle(approval).status, 'shown');
  assert.equal(notifier.handle({ ...approval }).status, 'duplicate');
  assert.equal(shown().length, 1);
  assert.equal(sounds.length, 1);
});

test('应用在前台且正显示该任务时不弹；看别的任务或窗口在后台时照常弹', () => {
  const window = fakeWindow({ focused: true });
  const { notifier, shown } = setup({ window });
  notifier.setVisibleSession('s1');
  assert.equal(notifier.handle(completed).status, 'suppressed');
  assert.equal(notifier.handle(question).status, 'shown', '另一个任务要回答，照样提醒');
  window.focused = false;
  assert.equal(notifier.handle(failed).status, 'shown', '窗口在后台时，正显示的任务也要提醒');
  window.focused = true; window.minimized = true;
  assert.equal(notifier.handle({ ...approval, key: 'confirm:r9' }).status, 'shown', '最小化不算正在看');
  assert.equal(shown().length, 3);
});

test('正显示的任务在后台完成时由界面自己的事件流响一次，不重复请求播放', () => {
  const { notifier, sounds, shown } = setup({ window: fakeWindow({ focused: false }) });
  notifier.setVisibleSession('s1');
  notifier.handle(completed);
  assert.deepEqual(sounds, []);
  assert.equal(shown()[0].options.silent, true);
});

test('总开关关闭时不发，也不请求提示音；打开后新事件恢复', () => {
  const { notifier, shown, sounds } = setup();
  notifier.handle(approval);
  notifier.setEnabled(false);
  assert.equal(shown()[0].closed, true, '关闭开关收起已有通知');
  assert.equal(notifier.handle(completed).status, 'disabled');
  assert.equal(shown().length, 1);
  assert.deepEqual(sounds, ['need_confirm']);
  notifier.setEnabled(true);
  assert.equal(notifier.handle(question).status, 'shown');
});

test('同一任务的新通知替换旧通知；作答后收起“需要处理”通知', () => {
  const { notifier, shown } = setup();
  notifier.handle(approval);
  notifier.handle({ sessionId: 's1', kind: 'resolved', key: 'confirm-result:r3' });
  assert.equal(shown()[0].closed, true);
  notifier.handle({ ...approval, key: 'confirm:r4:t2' });
  notifier.handle(completed);
  assert.equal(shown()[1].closed, true, '完成通知替换掉之前的批准请求');
  assert.equal(shown()[2].closed, false);
  notifier.handle({ sessionId: 's1', kind: 'resolved', key: 'user_question_answered' });
  assert.equal(shown()[2].closed, false, '已处理只收起需要处理类通知，不收完成通知');
});

test('打开任务且窗口在前台时收起它的通知', () => {
  const window = fakeWindow({ focused: false });
  const { notifier, shown } = setup({ window });
  notifier.handle(question);
  window.focused = true;
  notifier.setVisibleSession('s2');
  assert.equal(shown()[0].closed, true);
});

test('系统不支持通知时安全返回', () => {
  const { notifier } = setup();
  FakeNotification.supported = false;
  assert.equal(notifier.handle(completed).status, 'unsupported');
});
