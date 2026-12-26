// node --test scripts/test-update-controller.mjs — 桌面端更新流程（检查时机、去重、强制更新、任务保护）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BUSY_RECHECK_MS, TERMINAL_WAIT_MS, createUpdateController, FOCUS_INTERVAL_MS, FOCUS_RETRY_MS, IDLE_SETTLE_MS, MAX_AUTO_DOWNLOAD_FAILURES, RETRY_DELAYS_MS } from '../packages/desktop/update-controller.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture({ feed = 'none', policy = { status: 'current' }, fallback, updater: withUpdater = true } = {}) {
  let clock = 1_000_000, seq = 0;
  const timers = new Map(), blocked = [], states = [];
  const f = { feed, policy, busy: false, checks: 0, policyChecks: 0, downloads: 0, installs: 0, blocked, states, timers };
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      f.checks += 1;
      await flush();
      if (f.feed === 'offline') {
        const error = Error('net::ERR_INTERNET_DISCONNECTED');
        updater.emit('error', error); // electron-updater 会同时发事件并拒绝 Promise
        throw error;
      }
      if (f.feed === 'none') return { isUpdateAvailable: false, updateInfo: { version: '1.1.7' } };
      const info = { version: f.feed };
      updater.emit('update-available', info);
      f.downloads += 1;
      const downloadPromise = new Promise((resolve, reject) => {
        f.finish = () => { updater.emit('update-downloaded', info); resolve(); };
        f.fail = () => { const error = Error('sha512 checksum mismatch'); updater.emit('error', error); reject(error); };
      });
      return { isUpdateAvailable: true, updateInfo: info, downloadPromise };
    },
    quitAndInstall() { f.installs += 1; },
  });
  f.updater = updater;
  f.controller = createUpdateController({
    platform: 'darwin', currentVersion: () => '1.1.7', downloadUrl: 'https://cogniticteam.com/', updater: withUpdater ? updater : null,
    checkPolicy: async () => { f.policyChecks += 1; return f.policy; },
    checkFallback: fallback ?? null, isBusy: () => f.busy, isTerminalBusy: () => Boolean(f.terminal),
    onState: state => states.push(state), setBlocked: value => blocked.push(value),
    loadNotes: info => f.controller.setNotes(info.version, { version: info.version }),
    now: () => clock, warn() {},
    setTimer: (callback, delay) => { timers.set(++seq, { callback, at: clock + delay }); return seq; },
    clearTimer: id => timers.delete(id),
  });
  f.advance = async ms => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); clock = next[1].at; next[1].callback();
      await flush(); await flush(); await flush();
    }
    clock = end;
  };
  return f;
}

test('no new version: quiet, and focus checks run at most every 10 minutes', async () => {
  const f = fixture();
  assert.deepEqual(await f.controller.check(), { status: 'up-to-date', currentVersion: '1.1.7' });
  for (let i = 0; i < 50; i += 1) { await f.controller.focused(); await f.advance(1_000); }
  assert.equal(f.checks, 1, 'switching back and forth does not check again');
  await f.advance(FOCUS_INTERVAL_MS);
  await Promise.all([f.controller.focused(), f.controller.focused(), f.controller.focused()]);
  assert.equal(f.checks, 2);
  assert.equal(f.policyChecks, 2);
  assert.deepEqual([f.states, f.blocked, f.timers.size], [[], [], 0]);
});

test('new version on focus: downloads once in the app, then installs', async () => {
  const f = fixture();
  await f.controller.check();
  f.feed = '1.1.8';
  await f.advance(FOCUS_INTERVAL_MS);
  const [a, b] = await Promise.all([f.controller.focused(), f.controller.check()]);
  assert.equal(a, b, 'one shared check');
  assert.deepEqual(a, { status: 'downloading', version: '1.1.8' });
  assert.equal(f.controller.getState().status, 'downloading');
  assert.deepEqual(f.controller.getState().releaseNotes, { version: '1.1.8' });
  assert.deepEqual(f.blocked, [true]);
  await f.advance(6 * FOCUS_INTERVAL_MS);
  await f.controller.focused(); await f.controller.tick(); await f.controller.check();
  assert.equal(f.downloads, 1, 'no second download while one is running');
  f.controller.install();
  assert.equal(f.installs, 0, 'nothing to install yet');
  f.finish(); await flush();
  assert.equal(f.controller.getState().status, 'ready');
  await f.advance(6 * FOCUS_INTERVAL_MS); await f.controller.focused();
  assert.equal(f.downloads, 1, 'no second download once ready');
  f.controller.install();
  assert.equal(f.installs, 1);
});

test('offline: nothing shown, retries back off, focus retries after a minute', async () => {
  const f = fixture({ feed: 'offline', policy: { status: 'unknown' } });
  assert.equal((await f.controller.check()).status, 'error');
  assert.deepEqual([f.states, f.blocked], [[], []]);
  await f.controller.focused();
  assert.equal(f.checks, 1);
  await f.advance(RETRY_DELAYS_MS[0]);
  assert.equal(f.checks, 2, 'first retry after a minute');
  await f.advance(RETRY_DELAYS_MS[1] - 1);
  assert.equal(f.checks, 2, 'second one waits longer');
  await f.controller.focused();
  assert.equal(f.checks, 3, 'coming back retries sooner');
  assert.ok(FOCUS_RETRY_MS < RETRY_DELAYS_MS[1]);
  assert.equal(f.timers.size, 1, 'one retry timer, never several');
  await f.advance(24 * 60 * 60_000);
  assert.ok(f.checks < 60, `about every 30 minutes, got ${f.checks}`);
  f.feed = '1.1.8';
  await f.advance(RETRY_DELAYS_MS.at(-1));
  assert.equal(f.controller.getState().status, 'downloading', 'back online: found without any action');
  assert.deepEqual(f.states.filter(state => state?.status === 'error'), []);
});

test('failed download: error page, limited automatic retries, manual retry always works', async () => {
  const f = fixture({ feed: '1.1.8' });
  await f.controller.check();
  for (let i = 0; i < MAX_AUTO_DOWNLOAD_FAILURES; i += 1) {
    assert.equal(f.downloads, i + 1);
    f.fail(); await flush();
    assert.equal(f.controller.getState().status, 'error');
    await f.advance(RETRY_DELAYS_MS[i]);
  }
  await f.advance(5 * 60 * 60_000); await f.controller.focused();
  assert.equal(f.downloads, MAX_AUTO_DOWNLOAD_FAILURES, 'a broken package is not downloaded forever');
  await f.controller.retry();
  assert.equal(f.controller.getState().status, 'downloading');
  f.finish(); await flush();
  assert.equal(f.controller.getState().status, 'ready');
});

test('error page stays when the retry finds no network, and clears when the version was withdrawn', async () => {
  const f = fixture({ feed: '1.1.8' });
  await f.controller.check(); f.fail(); await flush();
  f.feed = 'offline'; await f.controller.retry();
  assert.equal(f.controller.getState().status, 'error');
  f.feed = 'none'; await f.controller.retry();
  assert.equal(f.controller.getState(), null);
  assert.deepEqual(f.blocked, [true, false]);
});

test('server switch on: still updates in the app; the website is the last resort', async () => {
  const required = { status: 'required', version: '1.1.8', message: '请更新' };
  const inApp = fixture({ feed: '1.1.8', policy: required });
  await inApp.controller.check();
  assert.equal(inApp.controller.getState().status, 'downloading');
  assert.ok(!inApp.states.some(state => state.status === 'manual'));

  const noFeed = fixture({ feed: 'none', policy: required });
  assert.equal((await noFeed.controller.check()).status, 'available');
  assert.deepEqual([noFeed.controller.getState().status, noFeed.controller.getState().message], ['manual', '请更新']);
  noFeed.policy = { status: 'unknown' };
  await noFeed.advance(FOCUS_INTERVAL_MS); await noFeed.controller.focused();
  assert.equal(noFeed.controller.getState().status, 'manual', 'an unreachable rule does not lift it');
  noFeed.feed = '1.1.8';
  await noFeed.advance(FOCUS_INTERVAL_MS); await noFeed.controller.focused();
  assert.equal(noFeed.controller.getState().status, 'downloading', 'the feed caught up: back to in-app');
  assert.equal(noFeed.controller.getState().message, null);

  const off = fixture({ feed: 'none', policy: required });
  await off.controller.check(); off.policy = { status: 'current' };
  await off.advance(FOCUS_INTERVAL_MS); await off.controller.focused();
  assert.equal(off.controller.getState(), null, 'switch turned off');

  const broken = fixture({ feed: 'offline', policy: required });
  await broken.controller.check();
  assert.equal(broken.controller.getState().status, 'manual', 'feed unreachable');
  broken.feed = '1.1.8'; await broken.advance(RETRY_DELAYS_MS[0]);
  assert.equal(broken.controller.getState().status, 'downloading', 'retried by itself');

  const unsupported = fixture({ policy: required, updater: false });
  await unsupported.controller.check();
  assert.equal(unsupported.controller.getState().status, 'manual');
});

test('macOS fallback: the updater cannot check but the feed names a new version', async () => {
  const f = fixture({ feed: 'offline', fallback: async () => ({ status: 'available', version: '1.1.8', releaseInfo: { version: '1.1.8' } }) });
  assert.deepEqual(await f.controller.check(), { status: 'available', version: '1.1.8' });
  assert.equal(f.controller.getState().status, 'error', 'offers retry and the website');
  f.feed = '1.1.8'; await f.controller.retry();
  assert.equal(f.controller.getState().status, 'downloading');
});

test('running tasks are never interrupted: the page waits until all of them finish', async () => {
  const f = fixture({ feed: '1.1.8' });
  f.busy = true;
  assert.deepEqual(await f.controller.check(), { status: 'downloading', version: '1.1.8', deferred: true });
  f.updater.emit('download-progress', { percent: 50, bytesPerSecond: 1, total: 2, transferred: 1 });
  f.finish(); await flush();
  assert.deepEqual([f.states, f.blocked, f.controller.getState()], [[], [], null], 'downloaded in the background');
  assert.deepEqual(await f.controller.check(), { status: 'ready', version: '1.1.8', deferred: true });
  // 一个任务结束后马上又开始下一个：继续等。
  f.busy = false; f.controller.activityChanged();
  await f.advance(IDLE_SETTLE_MS - 1);
  f.busy = true; f.controller.activityChanged();
  await f.advance(IDLE_SETTLE_MS * 10);
  assert.deepEqual(f.blocked, []);
  f.busy = false; f.controller.activityChanged();
  await f.advance(IDLE_SETTLE_MS);
  assert.deepEqual(f.blocked, [true]);
  assert.equal(f.controller.getState().status, 'ready');
  assert.equal(f.states.length, 1);

  const forced = fixture({ feed: 'none', policy: { status: 'required', version: '1.1.8', message: null } });
  forced.busy = true; await forced.controller.check();
  assert.deepEqual(forced.blocked, [], 'also for the server switch');
  forced.busy = false; forced.controller.activityChanged(); await forced.advance(IDLE_SETTLE_MS);
  assert.equal(forced.controller.getState().status, 'manual');
});

test('typing and terminal commands end without an event: the page looks again by itself', async () => {
  const f = fixture({ feed: '1.1.8' });
  f.busy = true;
  await f.controller.check();
  await f.advance(BUSY_RECHECK_MS * 20);
  assert.deepEqual([f.blocked, f.states, f.timers.size], [[], [], 1], 'one timer at a time');
  f.busy = false;
  f.updater.emit('download-progress', { percent: 50, bytesPerSecond: 1, total: 2, transferred: 1 });
  assert.deepEqual(f.blocked, [], 'progress does not show it early');
  await f.advance(BUSY_RECHECK_MS + IDLE_SETTLE_MS);
  assert.deepEqual([f.blocked, f.timers.size], [[true], 0]);

  const gone = fixture({ policy: { status: 'required', version: '1.1.8', message: null } });
  gone.busy = true; await gone.controller.check();
  gone.policy = { status: 'current' }; await gone.controller.check();
  gone.busy = false; await gone.advance(BUSY_RECHECK_MS * 3);
  assert.deepEqual(gone.blocked, [], 'nothing left to show');
});

test('a command that never ends, such as a dev server, holds the page back for two hours at most', async () => {
  const f = fixture({ policy: { status: 'required', version: '1.1.8', message: null } });
  f.terminal = true;
  await f.controller.check();
  await f.advance(TERMINAL_WAIT_MS - BUSY_RECHECK_MS);
  assert.deepEqual(f.blocked, []);
  await f.advance(BUSY_RECHECK_MS * 2 + IDLE_SETTLE_MS);
  assert.deepEqual(f.blocked, [true]);

  // A withdrawn update starts the time over; tasks have no limit.
  const g = fixture({ policy: { status: 'required', version: '1.1.8', message: null } });
  g.terminal = true; await g.controller.check(); await g.advance(TERMINAL_WAIT_MS / 2);
  const required = g.policy; g.policy = { status: 'current' }; await g.controller.check();
  g.policy = required; await g.controller.check(); await g.advance(TERMINAL_WAIT_MS * 0.75);
  assert.deepEqual(g.blocked, []);
  g.busy = true; await g.advance(TERMINAL_WAIT_MS * 3);
  assert.deepEqual(g.blocked, []);
});
