// 电脑控制权限引导小窗：摆放、一步一项、自动进入下一步、各种状态的说明、只拖助手。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GUIDE_WIDTH, createPermissionGuide, placeBeside, settingsWindow, stepView } from '../computer-permission-guide.js';
import { fillText, guideStrings, loctableKeys, readSettingsPanes } from '../computer-permission-text.js';

const HELPER_PATH = '/Applications/Covey.app/Contents/Helpers/Covey Computer Use.app';
const CLASSIC = { mode: 'classic', accessibility: '辅助功能', screen: '录屏与系统录音', master: '' };
const OVERRIDE = { mode: 'override', accessibility: 'System & App Protection Override', screen: '录屏与系统录音', master: 'Control Your Entire Mac and All Apps' };
const wait = ms => new Promise(r => setTimeout(r, ms));

test('摆放：系统设置右边放得下放右边，否则左边，再不行右下角；没有系统设置时右上角', () => {
  const area = { x: 0, y: 25, width: 1800, height: 1100 };
  const size = { width: GUIDE_WIDTH, height: 330 };
  assert.deepEqual(placeBeside({ x: 300, y: 100, w: 700, h: 600 }, size, area), { x: 1012, y: 100 });
  assert.deepEqual(placeBeside({ x: 1000, y: 100, w: 700, h: 600 }, size, area), { x: 1000 - 12 - size.width, y: 100 });
  assert.deepEqual(placeBeside({ x: 200, y: 900, w: 1500, h: 600 }, size, area), { x: 1800 - size.width - 12, y: 25 + 1100 - size.height - 12 });
  assert.deepEqual(placeBeside(null, size, area), { x: 1800 - size.width - 24, y: 25 + 24 });
  assert.ok(placeBeside({ x: 300, y: 1000, w: 700, h: 600 }, size, area).y + size.height <= 25 + 1100, '不超出工作区底部');
});

test('从窗口表里找系统设置窗口', () => {
  const table = { windows: [
    { bundle: 'com.apple.systempreferences', layer: 25, w: 30, h: 20, x: 0, y: 0 },
    { bundle: 'com.apple.Safari', layer: 0, w: 900, h: 700, x: 0, y: 0 },
    { bundle: 'com.apple.systempreferences', layer: 0, w: 715, h: 640, x: 400, y: 120 },
  ] };
  assert.deepEqual(settingsWindow(table), table.windows[2]);
  assert.equal(settingsWindow(null), null);
});

test('文案：三种语言的键完全一致，占位都能填上', () => {
  const shape = v => (typeof v === 'string' ? 's' : Array.isArray(v) ? v.map(shape) : Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k])])));
  const zh = shape(guideStrings('zh'));
  for (const lang of ['zh-TW', 'zh-HK', 'zh-Hant', 'en-US', 'en-GB', 'fr']) assert.deepEqual(shape(guideStrings(lang)), zh, lang);
  assert.equal(guideStrings('zh-HK'), guideStrings('zh-TW'));
  assert.notEqual(guideStrings('fr').title, guideStrings('en').title);
  assert.equal(guideStrings('pl'), guideStrings('en'));
  for (const lang of ['zh', 'zh-TW', 'en']) {
    const all = JSON.stringify(fillText(guideStrings(lang), { app: 'A', pane: 'P', master: 'M' }));
    assert.ok(!/\{\w+\}/.test(all), `${lang} 还有没填的占位`);
  }
});

test('系统设置的页名用系统语言读，读不到按版本号和写好的名字', () => {
  const table = { 'en.ACCESSIBILITY': 'Accessibility', 'zh_CN.ACCESSIBILITY': '辅助功能', 'zh_CN.SCREENANDAUDIOCAPTURE': '录屏与系统录音' };
  const run = (_cmd, args) => { const v = table[args[1]]; if (!v) throw new Error('missing key'); return `${v}\n`; };
  assert.deepEqual(readSettingsPanes({ run, systemLanguage: 'zh-Hans-CN', systemVersion: '26.1' }), { mode: 'classic', accessibility: '辅助功能', screen: '录屏与系统录音', master: '' });
  table['en.ACCESSIBILITY'] = 'System & App Protection Override';
  table['zh_CN.ACCESSIBILITY'] = 'System & App Protection Override';
  table['zh_CN.ACCESSIBILITY_DESTINATIONS_GLOBAL_SWITCH'] = 'Control Your Entire Mac and All Apps';
  assert.deepEqual(readSettingsPanes({ run, systemLanguage: 'zh-Hans-CN' }), OVERRIDE);
  const fail = () => { throw new Error('no plutil'); };
  assert.equal(readSettingsPanes({ run: fail, systemVersion: '27.3.0' }).mode, 'override');
  assert.equal(readSettingsPanes({ run: fail, systemVersion: '28.0' }).mode, 'override');
  assert.equal(readSettingsPanes({ run: fail, systemVersion: '27.2' }).mode, 'classic');
  assert.deepEqual(readSettingsPanes({ run: fail, systemVersion: '15.6', systemLanguage: 'zh-Hant-TW' }), { mode: 'classic', accessibility: '輔助使用', screen: '螢幕與系統錄音', master: '' });
  assert.deepEqual(loctableKeys('zh-Hant-HK'), ['zh_HK', 'zh_TW', 'en']);
  assert.deepEqual(loctableKeys('zh-Hans-HK'), ['zh_CN', 'en']);
  assert.deepEqual(loctableKeys('ja-JP'), ['ja_JP', 'ja', 'en']);
});

test('每种状态都有说明和下一步', () => {
  const progress = { opened: false, stuck: false, settingsFailed: false };
  const view = (state, { panes = CLASSIC, id = 'accessibility', ...p } = {}) => {
    const vars = { app: 'Covey Computer Use', pane: panes[id], master: panes.master };
    return stepView({ step: { id, state }, panes, progress: { ...progress, ...p }, text: fillText(guideStrings('zh'), vars) });
  };
  assert.deepEqual(view('missing').how, ['在「辅助功能」中打开 Covey Computer Use。']);
  assert.equal(view('missing').drag, true);
  assert.equal(view('missing').primary.label, '打开系统设置');
  assert.equal(view('missing', { opened: true }).note, '开启后自动继续');
  assert.equal(view('missing', { stuck: true }).help, true);
  assert.match(view('revoked').note, /已被关闭/);
  assert.match(view('wrongApp', { opened: true }).note, /Covey Computer Use/);
  assert.equal(view('restarting').primary, null);
  assert.equal(view('restart').primary.action, 'restart');
  assert.equal(view('unavailable').primary.label, '重试');
  assert.match(view('missing', { settingsFailed: true }).note, /隐私与安全性/);
  const add = view('missing', { panes: OVERRIDE });
  assert.equal(add.drag, false, '新版的这一页拖不进去');
  assert.equal(add.how.length, 2);
  assert.match(add.how[1], /Control Your Entire Mac and All Apps/);
  assert.equal(add.primary.label, '拷贝路径并打开设置');
  assert.equal(view('missing', { panes: OVERRIDE, id: 'screen' }).drag, true);
});

function harness({ states = { accessibility: 'missing', screen: 'missing' }, panes = CLASSIC, waiting = [], openOk = true, noHelper = false } = {}) {
  const h = { states: { ...states }, waiting, sent: [], opened: [], windows: [], revealed: [], copied: [], postponed: 0, restarted: 0, holds: 0 };
  let listener = null;
  class FakeWindow {
    constructor(opts) {
      Object.assign(this, { opts, visible: false, destroyed: false, pos: [0, 0], handlers: {} });
      this.webContents = {
        send: (_ch, payload) => h.sent.push(payload), on() {}, once: (_ev, fn) => fn(), setWindowOpenHandler() {},
        startDrag: item => { this.dragged = item; },
      };
      h.windows.push(this);
    }
    setAlwaysOnTop(flag, level) { this.top = [flag, level]; }
    setVisibleOnAllWorkspaces() {}
    on(ev, fn) { this.handlers[ev] = fn; }
    loadFile() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    close() { this.destroyed = true; this.handlers.closed?.(); }
    getPosition() { return this.pos; }
    setPosition(x, y) { this.pos = [x, y]; }
    setBounds(b) { this.bounds = b; this.pos = [b.x, b.y]; }
  }
  const snapshot = () => {
    const steps = ['accessibility', 'screen'].map(id => ({ id, state: h.states[id] }));
    return { steps, ready: steps.every(s => s.state === 'granted'), current: steps.find(s => s.state !== 'granted')?.id ?? null, panes, waiting: h.waiting };
  };
  h.set = next => { Object.assign(h.states, next); listener?.(snapshot()); };
  h.last = () => h.sent.at(-1);
  const icon = { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,AAAA' };
  h.guide = createPermissionGuide({
    BrowserWindow: FakeWindow,
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 25, width: 1800, height: 1100 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    getAppIcon: async () => icon,
    access: {
      snapshot, refresh: async () => snapshot(), subscribe: fn => { listener = fn; return () => { listener = null; }; },
      hold: () => { h.holds += 1; return () => { h.holds -= 1; }; },
      open: async id => { h.opened.push(id); return openOk; },
      restart: async () => { h.restarted += 1; }, postpone: () => { h.postponed += 1; },
    },
    helper: () => (noHelper ? null : { call: async () => ({ windows: [{ bundle: 'com.apple.systempreferences', layer: 0, x: 300, y: 100, w: 700, h: 600 }] }) }),
    helperAppPath: HELPER_PATH, preloadPath: 'p.cjs', htmlPath: 'i.html', log: { warn() {} },
    revealInFinder: p => h.revealed.push(p), copyText: p => h.copied.push(p),
    nextStepMs: 5, doneCloseMs: 15,
  });
  h.click = type => h.guide.act(h.windows[0].webContents, { type });
  return h;
}

test('打开引导：停在系统设置旁边，写明开给谁，一次只展开一项', async () => {
  const h = harness();
  assert.equal(await h.guide.open(), true);
  const win = h.windows[0];
  assert.equal(win.visible, true);
  assert.deepEqual(win.top, [true, 'floating']);
  assert.equal(win.opts.acceptFirstMouse, true);
  assert.deepEqual(win.pos, [1012, 100]);
  assert.equal(h.last().app, 'Covey Computer Use');
  assert.equal(h.last().current, 'accessibility');
  assert.deepEqual(h.opened, [], '没点按钮之前不打开系统设置');
  await h.guide.open();
  assert.equal(h.windows.length, 1, '已经打开就不再开第二个');
  assert.equal(h.holds, 1);
  h.guide.close();
  assert.equal(h.holds, 0, '关掉后不再持续检查');
});

test('开好一项：先显示已开启，再进入下一项并直接打开它的设置页；都开好后自动关闭', async () => {
  const h = harness({ waiting: ['s1'] });
  await h.guide.open();
  await h.click('open-settings');
  assert.deepEqual(h.opened, ['accessibility']);
  h.set({ accessibility: 'granted' });
  assert.equal(h.last().steps[0].state, 'granted');
  assert.equal(h.last().current, 'accessibility', '停一下，让用户看到打勾');
  await wait(20);
  assert.equal(h.last().current, 'screen');
  assert.deepEqual(h.opened, ['accessibility', 'screen']);
  h.set({ screen: 'granted' });
  assert.equal(h.last().done, true);
  assert.equal(h.last().detail, '正在继续任务');
  await wait(30);
  assert.equal(h.windows[0].destroyed, true);
});

test('用户没点过打开设置：另一处开好了只进入下一步，不替他打开设置页', async () => {
  const h = harness();
  await h.guide.open();
  h.set({ accessibility: 'granted' });
  await wait(20);
  assert.equal(h.last().current, 'screen');
  assert.deepEqual(h.opened, []);
  h.guide.close();
});

test('新版系统设置：点按钮时拷贝助手路径，再次打开不重复拷贝', async () => {
  const h = harness({ panes: OVERRIDE });
  await h.guide.open();
  assert.equal(h.last().view.primary.label, '拷贝路径并打开设置');
  await h.click('open-settings');
  await h.click('open-settings');
  assert.deepEqual(h.copied, [HELPER_PATH]);
  assert.equal(h.last().view.primary.label, '重新打开设置');
  h.guide.close();
});

test('打不开系统设置、需要重启、稍后、关闭', async () => {
  const h = harness({ openOk: false });
  await h.guide.open();
  assert.match((await h.click('open-settings')).view.note, /没能打开系统设置/);
  h.set({ accessibility: 'restart' });
  await h.click('restart');
  assert.equal(h.restarted, 1);
  await h.click('later');
  assert.equal(h.postponed, 1, '稍后会放行等待中的任务');
  assert.equal(h.windows[0].destroyed, true);
  const other = harness();
  await other.guide.open();
  await other.click('close');
  assert.equal(other.postponed, 0, '只关小窗，任务和对话里的卡片还在');
});

test('用户拖动过小窗就不再跟随；高度跟着内容，不超出屏幕', async () => {
  const h = harness();
  await h.guide.open();
  const win = h.windows[0];
  win.handlers['will-move']();
  win.pos = [50, 1000];
  await h.click('open-settings');
  assert.deepEqual(win.pos, [50, 1000]);
  h.guide.resize(win.webContents, 400);
  assert.deepEqual(win.bounds, { x: 50, y: 725, width: GUIDE_WIDTH, height: 400 });
  h.guide.resize({}, 200);
  h.guide.resize(win.webContents, NaN);
  assert.equal(win.bounds.height, 400);
  h.guide.close();
});

test('只认引导窗口发来的固定动作；拖出去的只有助手 .app；没有助手时不可用', async () => {
  const h = harness();
  await h.guide.open();
  const win = h.windows[0];
  assert.equal(await h.guide.act({}, { type: 'open-settings' }), null);
  assert.equal(await h.guide.act(win.webContents, { type: 'rm -rf' }), null);
  assert.deepEqual(h.opened, []);
  assert.equal(h.guide.startDrag({}), false);
  assert.equal(h.guide.startDrag(win.webContents), true);
  assert.equal(win.dragged.file, HELPER_PATH);
  await h.click('reveal');
  assert.deepEqual(h.revealed, [HELPER_PATH]);
  assert.equal((await h.click('copy-path')).copied, true);
  h.guide.close();
  assert.equal(await harness({ noHelper: true }).guide.open(), false);
});
