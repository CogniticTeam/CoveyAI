// 电脑控制的权限状态：缺失、被关闭、开错程序、需要重启、助手没响应，以及任务停下来等权限。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createComputerAccess, createGrantStore } from '../computer-access.js';

/** system：系统里真正的开关；running：在运行的助手看到的（屏幕录制要重启才更新）。 */
function setup({ system = {}, known = {}, own = {}, packaged = true, stuck = false, ...rest } = {}) {
  const s = { system: { accessibility: false, screen: false, ...system }, own: { ...own }, clock: 1_000_000, ticks: [], restarts: 0, requests: [], saved: { ...known }, down: false };
  s.running = { ...s.system };
  const helper = {
    async refreshStatus() { if (s.down) throw new Error('start-failed'); s.running.accessibility = s.system.accessibility; return { ...s.running }; },
    async freshStatus() { if (s.down) throw new Error('timeout'); return { ...s.system }; },
    restart() { s.restarts += 1; if (!stuck) s.running = { ...s.system }; },
  };
  const access = createComputerAccess({
    helper: () => helper, packaged, ownAccess: id => !!s.own[id],
    request: async id => { s.requests.push(id); return { outcome: 'openedSettings' }; },
    grants: { read: () => s.saved, write: v => { s.saved = v; } },
    now: () => s.clock, log: { warn() {} },
    setTimer: fn => { s.ticks.push(fn); return fn; }, clearTimer: fn => { s.ticks = s.ticks.filter(f => f !== fn); },
    ...rest,
  });
  const states = async () => { s.clock += 3000; const v = await access.refresh(); return Object.fromEntries(v.steps.map(x => [x.id, x.state])); };
  return { s, access, states };
}

test('从没开过显示未开启，逐项开启后就绪；屏幕录制靠重启助手生效', async () => {
  const { s, access, states } = setup();
  assert.deepEqual(await states(), { accessibility: 'missing', screen: 'missing' });
  assert.equal(access.snapshot().current, 'accessibility');
  s.system.accessibility = true;
  assert.deepEqual(await states(), { accessibility: 'granted', screen: 'missing' });
  s.system.screen = true;
  assert.equal((await states()).screen, 'restarting', '系统里已打开，正在重启助手');
  assert.equal(s.restarts, 1);
  assert.equal((await states()).screen, 'granted');
  assert.equal(access.snapshot().ready, true);
  assert.deepEqual(s.saved, { accessibility: true, screen: true });
});

test('重启两次仍不生效：请用户手动重启；手动重启后恢复', async () => {
  const { s, access, states } = setup({ system: { accessibility: true }, stuck: true });
  await states();
  s.system.screen = true;
  assert.equal((await states()).screen, 'restarting');
  assert.equal((await states()).screen, 'restarting');
  assert.equal((await states()).screen, 'restart');
  assert.equal(s.restarts, 2, '不会无限重启');
  await access.restart();
  assert.equal(access.snapshot().steps[1].state, 'restarting');
  s.running.screen = true;
  assert.equal((await states()).screen, 'granted');
});

test('以前开过、现在没了是「被关闭」，包括应用重新打开之后', async () => {
  const { s, states } = setup({ system: { accessibility: true, screen: true } });
  await states();
  s.system.accessibility = false;
  assert.equal((await states()).accessibility, 'revoked');
  assert.equal((await setup({ known: { accessibility: true } }).states()).accessibility, 'revoked');
});

test('开给了 Covey 而不是助手：认得出来；开发运行时只认引导期间新开的', async () => {
  const a = setup();
  await a.states();
  a.s.own.accessibility = true;
  assert.equal((await a.states()).accessibility, 'wrongApp');
  a.s.system.accessibility = true;
  assert.equal((await a.states()).accessibility, 'granted');
  assert.equal((await setup({ own: { screen: true } }).states()).screen, 'wrongApp');
  assert.equal((await setup({ own: { screen: true }, packaged: false }).states()).screen, 'missing', '终端本来就有的授权不算开错');
});

test('助手启动不了：显示没有响应，恢复后自动更新，不当成被关闭', async () => {
  const { s, states } = setup({ system: { accessibility: true, screen: true }, known: { accessibility: true, screen: true } });
  s.down = true;
  assert.deepEqual(await states(), { accessibility: 'unavailable', screen: 'unavailable' });
  s.down = false;
  assert.deepEqual(await states(), { accessibility: 'granted', screen: 'granted' });
});

test('任务停下来等：两项都开好才继续，期间持续检查，之后停止检查', async () => {
  const { s, access, states } = setup();
  let noticed = 0;
  const waiting = access.waitFor({ sessionId: 's1', signal: new AbortController().signal }, { onWaiting: () => { noticed += 1; } });
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(access.snapshot().waiting, ['s1']);
  assert.equal(noticed, 1);
  assert.equal(s.ticks.length, 1);
  s.system.accessibility = true;
  await states();
  assert.deepEqual(access.snapshot().waiting, ['s1']);
  s.system.screen = true;
  await states(); await states();
  assert.equal(await waiting, 'granted');
  assert.deepEqual(access.snapshot().waiting, []);
  assert.equal(s.ticks.length, 0);
  assert.equal(await access.waitFor({ sessionId: 's2' }), 'granted', '已就绪时不打扰');
});

test('选「稍后」后同一轮任务不再问，下一轮可以再问；停止任务立刻放行；没人理会超时', async () => {
  const { access } = setup();
  const run = new AbortController();
  const first = access.waitFor({ sessionId: 's', signal: run.signal });
  await new Promise(r => setTimeout(r, 5));
  access.postpone();
  assert.equal(await first, 'later');
  assert.equal(await access.waitFor({ sessionId: 's', signal: run.signal }), 'later');
  const next = new AbortController();
  const second = access.waitFor({ sessionId: 's', signal: next.signal });
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(access.snapshot().waiting, ['s']);
  next.abort();
  assert.equal(await second, 'aborted');
  const short = setup({ waitLimitMs: 10 });
  const keepAlive = setTimeout(() => {}, 1000);
  assert.equal(await short.access.waitFor({ sessionId: 's' }), 'later');
  clearTimeout(keepAlive);
});

test('没有助手时不可用；打开设置只认这两项', async () => {
  const access = createComputerAccess({ helper: () => null, request: async () => null });
  assert.equal(access.snapshot().available, false);
  assert.equal(await access.waitFor({}), 'later');
  const { s, access: a } = setup();
  assert.equal(await a.open('automation'), false);
  assert.equal(await a.open('screen'), true);
  assert.deepEqual(s.requests, ['screen']);
});

test('授权记录只有两个布尔值，只有本用户可读', () => {
  const dir = mkdtempSync(join(tmpdir(), 'covey-grants-'));
  try {
    const store = createGrantStore(join(dir, 'computer-use', 'grants.json'));
    assert.deepEqual(store.read(), { accessibility: false, screen: false });
    store.write({ accessibility: true, screen: false });
    assert.deepEqual(store.read(), { accessibility: true, screen: false });
    assert.equal(statSync(join(dir, 'computer-use', 'grants.json')).mode & 0o777, 0o600);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('在运行的助手看不到录屏被关掉：用户回来时另起一份核对，不再假装已开启', async () => {
  const { s, access, states } = setup({ system: { accessibility: true, screen: true } });
  await states();
  s.system.screen = false;            // s.running.screen 仍是 true，和真实的助手一样
  s.clock += 3000;
  const v = await access.refresh({ force: true });
  assert.equal(v.steps[1].state, 'revoked');
  assert.equal(v.ready, false);
  assert.equal(s.restarts, 1, '重启助手，让它也停用旧状态');
  assert.equal((await states()).screen, 'revoked');
});

test('打开过设置页显示「等待开启」，持续检查；开好后停止', async () => {
  const { s, access, states } = setup({ system: { accessibility: true } });
  await states();
  await access.open('screen');
  assert.equal(access.snapshot().steps[1].state, 'waiting');
  assert.equal(s.ticks.length, 1, '引导小窗关掉也继续查');
  s.system.screen = true;
  assert.equal((await states()).screen, 'restarting');
  assert.equal((await states()).screen, 'granted');
  assert.equal(s.ticks.length, 0);
  const failed = setup({ request: async () => ({ outcome: 'settingsFailed' }) });
  assert.equal(await failed.access.open('screen'), false);
  assert.equal(failed.access.snapshot().steps[1].state, 'missing', '没打开设置页就不算在等');
});

test('只读到一两次失败不算检测失败，连续几次才算', async () => {
  const { s, states } = setup({ system: { accessibility: true } });
  await states();
  s.down = true;
  assert.equal((await states()).screen, 'missing');
  assert.equal((await states()).screen, 'missing');
  assert.deepEqual(await states(), { accessibility: 'unavailable', screen: 'unavailable' });
});

test('正在普通检查时要求立刻核对：排在后面再查一次，不会被吞掉', async () => {
  const { s, access } = setup({ system: { accessibility: true, screen: true } });
  const plain = access.refresh();
  s.system.screen = false;
  const forced = access.refresh({ force: true });
  await plain;
  assert.equal((await forced).ready, false);
});
