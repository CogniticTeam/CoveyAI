// 电源设置：持久化、任务开始 / 结束 / 等待处理时阻止与释放睡眠、macOS 合盖助手
// （Electron 和系统命令都用替身，不弹窗口、不改系统设置）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createPowerManager, DEFAULT_POWER, lidHelperScript, lidLaunchAppleScript, lidMarkerPath, lidStatePath,
  parseSleepDisabled, powerStorePath, sanitizePowerSettings,
} from '../power.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 5; i += 1) await tick(); };

function fakeBlocker() {
  let next = 1;
  const active = new Set();
  const log = [];
  return {
    active, log,
    start(type) { const id = next++; active.add(id); log.push(['start', type]); return id; },
    stop(id) { active.delete(id); log.push(['stop', id]); },
    isStarted: id => active.has(id),
  };
}

function setup({ platform = 'darwin', sleepDisabled = false, osascript = { code: 0, stdout: '', stderr: '' }, battery = false } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'covey-power-'));
  const blocker = fakeBlocker();
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, args]);
    if (file === '/usr/bin/pmset') return { code: 0, stdout: `System-wide power settings:\n SleepDisabled\t\t${sleepDisabled ? 1 : 0}\n`, stderr: '' };
    if (file === '/usr/bin/osascript') return typeof osascript === 'function' ? osascript(args) : osascript;
    return { code: 1, stdout: '', stderr: '' };
  };
  const make = () => createPowerManager({ powerSaveBlocker: blocker, platform, userData, pid: 4242, run, onBattery: () => battery });
  return { userData, blocker, calls, make, manager: make(), cleanup: () => rmSync(userData, { recursive: true, force: true }) };
}
const osaCalls = calls => calls.filter(([file]) => file === '/usr/bin/osascript');
const lidState = userData => (existsSync(lidStatePath(userData)) ? readFileSync(lidStatePath(userData), 'utf8') : null);

test('默认都关闭，非法值回落默认', () => {
  assert.deepEqual(DEFAULT_POWER, { preventSleep: false, lidClosed: false });
  assert.deepEqual(sanitizePowerSettings({ preventSleep: 'yes', lidClosed: 1 }), DEFAULT_POWER);
  assert.deepEqual(sanitizePowerSettings({ preventSleep: true }), { preventSleep: true, lidClosed: false });
});

test('开关状态写入 power.json，重启后读回', () => {
  const env = setup();
  try {
    assert.deepEqual(env.manager.state().settings, DEFAULT_POWER);
    env.manager.update({ preventSleep: true, lidClosed: true, junk: 1 });
    assert.deepEqual(JSON.parse(readFileSync(powerStorePath(env.userData), 'utf8')), { preventSleep: true, lidClosed: true });
    assert.deepEqual(env.make().state().settings, { preventSleep: true, lidClosed: true });
    env.manager.update({ lidClosed: false });
    assert.deepEqual(env.make().state().settings, { preventSleep: true, lidClosed: false });
  } finally { env.cleanup(); }
});

test('关闭时任务运行也不阻止睡眠', () => {
  const env = setup({ platform: 'win32' });
  try {
    env.manager.setActiveRuns(['chat:a']);
    assert.equal(env.blocker.active.size, 0);
    assert.equal(env.manager.state().blocking, false);
  } finally { env.cleanup(); }
});

test('任务开始时阻止睡眠，全部结束后释放', () => {
  const env = setup({ platform: 'win32' });
  try {
    env.manager.update({ preventSleep: true });
    assert.equal(env.blocker.active.size, 0, '没有任务时不阻止');
    env.manager.setActiveRuns(['chat:a']);
    assert.deepEqual(env.blocker.log[0], ['start', 'prevent-app-suspension']);
    assert.equal(env.manager.state().blocking, true);
    env.manager.setActiveRuns(['chat:a', 'chat:b']);
    assert.equal(env.blocker.log.filter(([kind]) => kind === 'start').length, 1, '多个任务只开一个阻止');
    env.manager.setActiveRuns(['chat:b']);
    assert.equal(env.blocker.active.size, 1);
    env.manager.setActiveRuns([]);
    assert.equal(env.blocker.active.size, 0);
    assert.equal(env.manager.state().blocking, false);
  } finally { env.cleanup(); }
});

test('任务停下来等你处理时释放，处理后重新阻止', () => {
  const env = setup({ platform: 'linux' });
  try {
    env.manager.update({ preventSleep: true });
    env.manager.setActiveRuns(['chat:a']);
    env.manager.attention({ sessionId: 'a', kind: 'needs_action', action: 'approval' });
    assert.equal(env.blocker.active.size, 0);
    env.manager.attention({ sessionId: 'a', kind: 'resolved' });
    assert.equal(env.blocker.active.size, 1);
    // 另一个会话还在跑：等处理的那个不影响。
    env.manager.setActiveRuns(['chat:a', 'chat:b']);
    env.manager.attention({ sessionId: 'a', kind: 'needs_action', action: 'question' });
    assert.equal(env.blocker.active.size, 1);
    env.manager.setActiveRuns(['chat:a']);
    assert.equal(env.blocker.active.size, 0);
    env.manager.setActiveRuns([]);
    env.manager.setActiveRuns(['chat:a']);
    assert.equal(env.blocker.active.size, 1, '新一轮运行不再沿用上次的等待状态');
  } finally { env.cleanup(); }
});

test('运行中关掉开关立即释放；退出时释放', () => {
  const env = setup({ platform: 'win32' });
  try {
    env.manager.update({ preventSleep: true });
    env.manager.setActiveRuns(['chat:a']);
    env.manager.update({ preventSleep: false });
    assert.equal(env.blocker.active.size, 0);
    env.manager.update({ preventSleep: true });
    assert.equal(env.blocker.active.size, 1);
    env.manager.stop();
    assert.equal(env.blocker.active.size, 0);
    env.manager.setActiveRuns(['chat:b']);
    assert.equal(env.blocker.active.size, 0, '退出后不再阻止');
  } finally { env.cleanup(); }
});

test('Windows / Linux 不提供合盖选项，也不运行任何系统命令', async () => {
  for (const platform of ['win32', 'linux']) {
    const env = setup({ platform });
    try {
      env.manager.update({ preventSleep: true, lidClosed: true });
      env.manager.setActiveRuns(['chat:a']);
      await settle();
      assert.equal(env.manager.state().lidSupported, false);
      assert.equal(env.manager.state().lid, 'off');
      assert.equal(env.calls.length, 0);
    } finally { env.cleanup(); }
  }
});

test('macOS 合盖：有任务时才请求授权，之后按任务切换，退出时让助手收尾', async () => {
  const env = setup();
  try {
    env.manager.update({ preventSleep: true, lidClosed: true });
    await settle();
    assert.equal(env.manager.state().lid, 'waiting');
    assert.equal(osaCalls(env.calls).length, 0, '没有任务时不弹授权');
    env.manager.setActiveRuns(['chat:a']);
    await settle();
    assert.equal(osaCalls(env.calls).length, 1);
    const script = osaCalls(env.calls)[0][1][1];
    assert.match(script, /with administrator privileges/);
    assert.match(script, /disablesleep/);
    assert.equal(env.manager.state().lid, 'ready');
    assert.equal(lidState(env.userData), '1');
    assert.ok(existsSync(lidMarkerPath(env.userData)));
    env.manager.setActiveRuns([]);
    assert.equal(lidState(env.userData), '0');
    env.manager.setActiveRuns(['chat:b']);
    await settle();
    assert.equal(lidState(env.userData), '1');
    assert.equal(osaCalls(env.calls).length, 1, '同一次运行只授权一次');
    env.manager.update({ lidClosed: false });
    assert.equal(lidState(env.userData), '0');
    assert.equal(env.manager.state().lid, 'off');
    env.manager.update({ lidClosed: true });
    assert.equal(lidState(env.userData), '1');
    assert.equal(osaCalls(env.calls).length, 1, '重新打开不用再授权');
    env.manager.stop();
    assert.equal(lidState(env.userData), 'exit');
    assert.equal(existsSync(lidMarkerPath(env.userData)), false);
  } finally { env.cleanup(); }
});

test('macOS 合盖：用户取消授权后本次不再追问，重新打开开关再问', async () => {
  const env = setup({ osascript: { code: 1, stdout: '', stderr: 'execution error: User canceled. (-128)' } });
  try {
    env.manager.update({ preventSleep: true, lidClosed: true });
    env.manager.setActiveRuns(['chat:a']);
    await settle();
    assert.equal(env.manager.state().lid, 'denied');
    assert.equal(lidState(env.userData), '0');
    env.manager.setActiveRuns([]);
    env.manager.setActiveRuns(['chat:b']);
    await settle();
    assert.equal(osaCalls(env.calls).length, 1);
    assert.equal(env.blocker.active.size, 1, '没授权时普通防睡眠照常工作');
    env.manager.update({ lidClosed: false });
    env.manager.update({ lidClosed: true });
    await settle();
    assert.equal(osaCalls(env.calls).length, 2);
  } finally { env.cleanup(); }
});

test('macOS 合盖：系统本来就关了睡眠时什么都不改', async () => {
  const env = setup({ sleepDisabled: true });
  try {
    env.manager.update({ preventSleep: true, lidClosed: true });
    env.manager.setActiveRuns(['chat:a']);
    await settle();
    assert.equal(env.manager.state().lid, 'system');
    assert.equal(osaCalls(env.calls).length, 0);
    assert.equal(existsSync(lidMarkerPath(env.userData)), false);
  } finally { env.cleanup(); }
});

test('合盖需要先打开防睡眠', async () => {
  const env = setup();
  try {
    env.manager.update({ lidClosed: true });
    env.manager.setActiveRuns(['chat:a']);
    await settle();
    assert.equal(env.calls.length, 0);
    assert.equal(env.manager.state().lid, 'off');
  } finally { env.cleanup(); }
});

test('启动时发现上次残留：SleepDisabled 仍是 1 才提示恢复', async () => {
  const leftover = setup({ sleepDisabled: true, osascript: { code: 0, stdout: '', stderr: '' } });
  const clean = setup({ sleepDisabled: false });
  try {
    writeFileSync(lidMarkerPath(leftover.userData), '{}');
    await leftover.manager.checkLeftover();
    assert.equal(leftover.manager.state().lid, 'leftover');
    const restored = await leftover.manager.restoreLeftover();
    assert.match(osaCalls(leftover.calls)[0][1][1], /pmset -a disablesleep 0/);
    assert.equal(restored.lid, 'off');
    assert.equal(existsSync(lidMarkerPath(leftover.userData)), false);

    writeFileSync(lidMarkerPath(clean.userData), '{}');
    await clean.manager.checkLeftover();
    assert.equal(clean.manager.state().lid, 'off');
    assert.equal(existsSync(lidMarkerPath(clean.userData)), false, '已经恢复的直接清掉标记');
  } finally { leftover.cleanup(); clean.cleanup(); }
});

test('parseSleepDisabled', () => {
  assert.equal(parseSleepDisabled(' SleepDisabled\t\t1\n'), true);
  assert.equal(parseSleepDisabled(' SleepDisabled\t\t0\n'), false);
  assert.equal(parseSleepDisabled('nothing'), null);
});

test('AppleScript 转义：路径里的引号和反斜杠不会提前结束字符串', () => {
  const script = lidHelperScript({ parentPid: 99, statePath: `/Users/a b/it's "x"\\y/state` });
  const apple = lidLaunchAppleScript({ script, tag: 'covey-lid-1', prompt: 'say "hi"' });
  const body = /^do shell script "((?:[^"\\]|\\.)*)" with prompt "((?:[^"\\]|\\.)*)" with administrator privileges$/.exec(apple);
  assert.ok(body, apple);
  const command = body[1].replace(/\\(.)/g, '$1');
  assert.ok(command.startsWith("/bin/sh -c '"));
  assert.ok(command.endsWith("'covey-lid-1' >/dev/null 2>&1 &"));
  assert.throws(() => lidHelperScript({ parentPid: 1, statePath: '/x' }));
});

// 真跑一遍 root 助手脚本（用假的 pmset / ioreg，以普通用户身份），确认收尾行为。
function fakeBin(dir, { sleepDisabled = 0, power = 'AC Power', clamshell = 'No' }) {
  const log = join(dir, 'pmset.log');
  const write = (name, body) => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file; };
  writeFileSync(join(dir, 'power'), power);
  writeFileSync(join(dir, 'clamshell'), clamshell);
  const pmset = write('pmset', [
    `if [ "$1" = -g ] && [ "$2" = ps ]; then echo "Now drawing from '$(cat ${dir}/power)'"; exit 0; fi`,
    `if [ "$1" = -g ]; then printf ' SleepDisabled\\t\\t${sleepDisabled}\\n'; exit 0; fi`,
    `echo "$*" >> ${log}`,
  ].join('\n'));
  const ioreg = write('ioreg', `echo '  "AppleClamshellState" = '"$(cat ${dir}/clamshell)"`);
  return { bin: { pmset, ioreg, sleep: '/bin/sleep' }, log: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []) };
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await wait(50); }
  return false;
}

test('助手脚本：接电 + 有任务才关睡眠，合盖熄屏，父进程退出后恢复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'covey-lid-'));
  const parent = spawn('/bin/sleep', ['30']);
  try {
    const fake = fakeBin(dir, {});
    const state = join(dir, 'state');
    writeFileSync(state, '1');
    const helper = spawn('/bin/sh', ['-c', lidHelperScript({ parentPid: parent.pid, statePath: state, interval: 0.1, bin: fake.bin }), 'covey-lid-test']);
    assert.ok(await until(() => fake.log().includes('-a disablesleep 1')));
    writeFileSync(join(dir, 'clamshell'), 'Yes');
    assert.ok(await until(() => fake.log().includes('displaysleepnow')));
    await wait(400);
    assert.equal(fake.log().filter(line => line === 'displaysleepnow').length, 1, '合盖期间只熄屏一次');
    writeFileSync(join(dir, 'power'), 'Battery Power');
    assert.ok(await until(() => fake.log().at(-1) === '-a disablesleep 0'), '拔掉电源立即恢复睡眠');
    writeFileSync(join(dir, 'power'), 'AC Power');
    assert.ok(await until(() => fake.log().at(-1) === '-a disablesleep 1' || fake.log().at(-1) === 'displaysleepnow'));
    const exited = new Promise(resolve => helper.on('exit', resolve));
    parent.kill();
    await exited;
    assert.equal(fake.log().at(-1), '-a disablesleep 0', 'Covey 不在了就恢复');
  } finally { parent.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test('助手脚本：收到 exit 收尾；任务结束改回 0；系统本来就关了睡眠时不动', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'covey-lid-'));
  const parent = spawn('/bin/sleep', ['30']);
  try {
    const fake = fakeBin(dir, {});
    const state = join(dir, 'state');
    writeFileSync(state, '1');
    const helper = spawn('/bin/sh', ['-c', lidHelperScript({ parentPid: parent.pid, statePath: state, interval: 0.1, bin: fake.bin })]);
    assert.ok(await until(() => fake.log().includes('-a disablesleep 1')));
    writeFileSync(state, '0');
    assert.ok(await until(() => fake.log().at(-1) === '-a disablesleep 0'));
    writeFileSync(state, '1');
    assert.ok(await until(() => fake.log().at(-1) === '-a disablesleep 1'));
    const exited = new Promise(resolve => helper.on('exit', resolve));
    writeFileSync(state, 'exit');
    await exited;
    assert.equal(fake.log().at(-1), '-a disablesleep 0');

    const already = mkdtempSync(join(tmpdir(), 'covey-lid-'));
    const fake2 = fakeBin(already, { sleepDisabled: 1 });
    writeFileSync(join(already, 'state'), '1');
    const result = spawnSync('/bin/sh', ['-c', lidHelperScript({ parentPid: parent.pid, statePath: join(already, 'state'), interval: 0.1, bin: fake2.bin })], { timeout: 3000 });
    assert.equal(result.status, 0);
    assert.deepEqual(fake2.log(), []);
    rmSync(already, { recursive: true, force: true });
  } finally { parent.kill(); rmSync(dir, { recursive: true, force: true }); }
});
