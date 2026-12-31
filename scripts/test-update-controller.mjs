// node --test scripts/test-update-controller.mjs — 桌面端更新流程：只提醒、点了才下载、点了才重启。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createUpdateController, FOCUS_INTERVAL_MS, FOCUS_RETRY_MS, INSTALL_TIMEOUT_MS, MAX_AUTO_DOWNLOAD_FAILURES, RETRY_DELAYS_MS } from '../packages/desktop/update-controller.js';

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function fixture({ feed = 'none', fallback, updater: withUpdater = true, requested = null } = {}) {
  let clock = 1_000_000, seq = 0;
  const timers = new Map(), states = [];
  const f = { feed, work: { tasks: 0, commands: false }, requested, checks: 0, downloads: 0, installs: 0, prepared: 0, released: 0, notes: [], states, timers };
  const fail = error => { updater.emit('error', error); throw error; }; // electron-updater 会同时发事件并拒绝 Promise
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      f.checks += 1;
      await new Promise(resolve => setImmediate(resolve));
      if (f.feed === 'offline') fail(Error('net::ERR_INTERNET_DISCONNECTED'));
      if (f.feed === 'none') return { isUpdateAvailable: false, updateInfo: { version: '1.2.1' } };
      f.found = { version: f.feed };
      updater.emit('update-available', f.found);
      return { isUpdateAvailable: true, updateInfo: f.found, downloadPromise: null };
    },
    downloadUpdate() {
      f.downloads += 1;
      const info = f.found;
      return new Promise((resolve, reject) => {
        f.finish = () => { updater.emit('update-downloaded', info); resolve(); };
        f.fail = () => { const error = Error('sha512 checksum mismatch'); updater.emit('error', error); reject(error); };
      });
    },
    quitAndInstall() { f.installs += 1; if (f.installError) updater.emit('error', f.installError); },
  });
  f.updater = updater;
  f.controller = createUpdateController({
    platform: 'darwin', currentVersion: () => '1.2.1', updater: withUpdater ? updater : null,
    checkFallback: fallback ?? null, runningWork: () => f.work,
    readRequested: () => f.requested, writeRequested: value => { f.requested = value; },
    onState: state => states.push(state), loadNotes: info => f.notes.push(info.version),
    prepareInstall: async () => { f.prepared += 1; }, installFailed: () => { f.released += 1; },
    now: () => clock, warn() {},
    setTimer: (callback, delay) => { timers.set(++seq, { callback, at: clock + delay }); return seq; },
    clearTimer: id => timers.delete(id),
  });
  f.status = () => f.controller.getState()?.status ?? null;
  f.advance = async ms => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); clock = next[1].at; next[1].callback();
      await flush();
    }
    clock = end;
  };
  f.ready = async () => { await f.controller.check(); void f.controller.download(); await flush(); f.finish(); await flush(); };
  return f;
}

test('no new version: quiet, and focus checks run at most every 10 minutes', async () => {
  const f = fixture();
  assert.deepEqual(await f.controller.check(), { status: 'up-to-date', currentVersion: '1.2.1' });
  for (let i = 0; i < 50; i += 1) { await f.controller.focused(); await f.advance(1_000); }
  assert.equal(f.checks, 1, 'switching back and forth does not check again');
  await f.advance(FOCUS_INTERVAL_MS);
  await Promise.all([f.controller.focused(), f.controller.focused(), f.controller.focused()]);
  assert.equal(f.checks, 2);
  assert.deepEqual([f.states, f.timers.size], [[], 0]);
});

test('a new version is only announced: no download and no restart without a click', async () => {
  const f = fixture({ feed: '1.2.2' });
  assert.deepEqual(await f.controller.check(), { status: 'available', version: '1.2.2' });
  assert.deepEqual([f.updater.autoDownload, f.updater.autoInstallOnAppQuit], [false, false]);
  for (let i = 0; i < 5; i += 1) { await f.advance(FOCUS_INTERVAL_MS); await f.controller.focused(); await f.controller.tick(); }
  assert.deepEqual([f.status(), f.downloads, f.installs, f.states.length], ['available', 0, 0, 1]);
  assert.deepEqual(f.notes.slice(0, 1), ['1.2.2']);
  // The offer follows the feed: a newer version replaces it, a withdrawn one takes it away.
  f.feed = '1.2.3'; await f.controller.check(); assert.equal(f.controller.getState().version, '1.2.3');
  f.feed = 'offline'; assert.equal((await f.controller.check()).status, 'error');
  assert.equal(f.status(), 'available', 'offline keeps what is known');
  f.feed = 'none'; await f.controller.check(); assert.equal(f.controller.getState(), null);
});

test('click, progress, ready: running tasks do not matter until the restart', async () => {
  const f = fixture({ feed: '1.2.2' });
  f.work = { tasks: 2, commands: false };
  await f.controller.check();
  void f.controller.download(); void f.controller.download();
  assert.equal(f.status(), 'downloading', 'answers the click at once');
  await flush();
  assert.equal(f.downloads, 1);
  f.updater.emit('download-progress', { percent: 45.7, bytesPerSecond: 10, total: 100, transferred: 45 });
  const { percent, bytesPerSecond, totalBytes, transferredBytes } = f.controller.getState();
  assert.deepEqual([percent, bytesPerSecond, totalBytes, transferredBytes], [45, 10, 100, 45]);
  f.updater.emit('download-progress', { percent: 100, bytesPerSecond: 10, total: 100, transferred: 100 });
  assert.equal(f.controller.getState().percent, 99, '100% only once the file is verified');
  assert.deepEqual(await f.controller.check(), { status: 'downloading', version: '1.2.2' });
  f.finish(); await flush();
  assert.deepEqual([f.status(), f.controller.getState().percent, f.controller.getState().bytesPerSecond, f.installs], ['ready', 100, null, 0]);
  await f.advance(FOCUS_INTERVAL_MS * 10); await f.controller.focused();
  assert.deepEqual([f.status(), f.installs], ['ready', 0], 'waits for the person');

  assert.deepEqual(await f.controller.install(), { status: 'busy', tasks: 2, commands: false });
  assert.deepEqual([f.status(), f.prepared, f.installs], ['ready', 0, 0], 'nothing was touched');
  assert.deepEqual(await f.controller.install({ force: true }), { status: 'installing' });
  assert.deepEqual([f.status(), f.prepared, f.installs], ['installing', 1, 1]);
  assert.equal((await f.controller.install({ force: true })).status, 'unavailable', 'once');
});

test('commands in the terminal also ask first; nothing running restarts at once', async () => {
  const f = fixture({ feed: '1.2.2' });
  assert.equal((await f.controller.install()).status, 'unavailable');
  await f.ready();
  f.work = { tasks: 0, commands: true };
  assert.equal((await f.controller.install()).status, 'busy');
  f.work = { tasks: 0, commands: false };
  assert.equal((await f.controller.install()).status, 'installing');
  assert.equal(f.installs, 1);
});

test('a failed download retries by itself a few times, then waits for the person', async () => {
  const f = fixture({ feed: '1.2.2' });
  await f.controller.check(); void f.controller.download(); await flush();
  for (let i = 0; i < MAX_AUTO_DOWNLOAD_FAILURES; i += 1) {
    f.fail(); await flush();
    assert.equal(f.status(), 'error');
    if (i < MAX_AUTO_DOWNLOAD_FAILURES - 1) { await f.advance(RETRY_DELAYS_MS[i]); assert.equal(f.status(), 'downloading'); }
  }
  await f.advance(24 * 60 * 60_000); await f.controller.tick();
  assert.deepEqual([f.status(), f.downloads], ['error', MAX_AUTO_DOWNLOAD_FAILURES], 'the retry stays offered');
  void f.controller.download(); await flush(); f.finish(); await flush();
  assert.equal(f.status(), 'ready');
});

test('going offline in between: the click fails, coming back works', async () => {
  const f = fixture({ feed: '1.2.2' });
  await f.controller.check();
  f.feed = 'offline'; void f.controller.download(); await flush();
  assert.deepEqual([f.status(), f.downloads], ['error', 0]);
  f.feed = '1.2.2'; await f.advance(RETRY_DELAYS_MS[0]);
  assert.deepEqual([f.status(), f.downloads], ['downloading', 1]);
});

test('offline at start: retried quietly after 1, 5, 15 and 30 minutes, and on focus after a minute', async () => {
  const f = fixture({ feed: 'offline' });
  assert.equal((await f.controller.check()).status, 'error');
  for (const [i, delay] of RETRY_DELAYS_MS.entries()) { await f.advance(delay); assert.equal(f.checks, i + 2); }
  assert.deepEqual(f.states, [], 'nothing shown');
  await f.advance(FOCUS_RETRY_MS); f.feed = '1.2.2'; await f.controller.focused();
  assert.equal(f.status(), 'available');
});

test('quitting during or after the download: the next start finishes it without another click', async () => {
  const f = fixture({ feed: '1.2.2' });
  await f.controller.check(); void f.controller.download(); await flush();
  assert.equal(f.requested, '1.2.2');
  const next = fixture({ feed: '1.2.2', requested: f.requested });
  await next.controller.check(); await flush();
  assert.deepEqual([next.status(), next.downloads], ['downloading', 1]);
  const newer = fixture({ feed: '1.2.3', requested: f.requested });
  await newer.controller.check(); await flush();
  assert.deepEqual([newer.status(), newer.downloads], ['available', 0], 'another version is asked for again');
});

test('the download takes the version published now', async () => {
  const f = fixture({ feed: '1.2.2' });
  await f.controller.check(); f.feed = '1.2.3'; void f.controller.download(); await flush();
  assert.deepEqual([f.controller.getState().version, f.requested], ['1.2.3', '1.2.3']);
  const gone = fixture({ feed: '1.2.2' });
  await gone.controller.check(); gone.feed = 'none'; void gone.controller.download(); await flush();
  assert.deepEqual([gone.controller.getState(), gone.downloads], [null, 0], 'withdrawn');
});

test('a restart that fails gives the app back and can be tried again', async () => {
  const f = fixture({ feed: '1.2.2' });
  await f.ready(); f.installError = Error('Code signature did not pass validation');
  await f.controller.install();
  assert.deepEqual([f.status(), f.released], ['error', 1]);
  assert.equal(f.timers.size, 0);
  const stuck = fixture({ feed: '1.2.2' });
  await stuck.ready(); await stuck.controller.install(); await stuck.advance(INSTALL_TIMEOUT_MS);
  assert.deepEqual([stuck.status(), stuck.released], ['error', 1]);
});

test('macOS fallback names the version when the updater cannot check; other platforms stay quiet', async () => {
  const f = fixture({ feed: 'offline', requested: '1.2.2', fallback: async () => ({ status: 'available', version: '1.2.2' }) });
  assert.deepEqual(await f.controller.check(), { status: 'available', version: '1.2.2' });
  assert.equal(f.downloads, 0);
  f.feed = '1.2.2'; void f.controller.download(); await flush();
  assert.equal(f.status(), 'downloading');
  const linux = fixture({ updater: false });
  assert.deepEqual(await linux.controller.check(), { status: 'unavailable' });
  assert.equal(linux.controller.getState(), null);
});
