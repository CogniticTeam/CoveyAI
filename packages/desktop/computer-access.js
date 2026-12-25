// 电脑控制的系统权限状态（主进程）：「Covey Computer Use」开了哪几项、缺的那项卡在哪里、
// 哪个任务正等着。引导小窗、对话里的权限卡、设置和首次引导都从这里读同一份状态。
//
// 只读状态、向系统申请、打开设置页；开关始终由用户自己在系统设置里打开。
//
// 每一步的 state：
//   granted      已开启
//   missing      还没开启（macOS 不区分「没问过」和「拒绝了」）
//   waiting      已经带用户到系统设置，正在等他打开
//   revoked      以前开过，现在没了（用户关掉，或更新后系统不再认）
//   wrongApp     开关开给了 Covey，没有开给 Covey Computer Use
//   restarting   系统里已打开，助手正在重启让它生效
//   restart      重启几次仍不生效，请用户手动重启助手
//   unavailable  检测失败：助手启动不了，读不到状态
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const HELPER_APP = 'Covey Computer Use';
export const ACCESS_STEPS = Object.freeze(['accessibility', 'screen']);
const POLL_MS = 1000;
const FRESH_CHECK_MS = 3000;
const FRESH_SLOW_MS = 10000;
const FRESH_FAST_WINDOW_MS = 2 * 60 * 1000;
const MAX_RESTARTS = 2;
const FORCE_GAP_MS = 1000;
const OPENED_MS = 3 * 60 * 1000;
const MAX_FAILURES = 3;
const WAIT_LIMIT_MS = 10 * 60 * 1000;

/** 上次见过的授权（只有两个布尔值），用来认出「以前开过、现在没了」。 */
export function createGrantStore(file) {
  const read = () => {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'));
      return { accessibility: v?.accessibility === true, screen: v?.screen === true };
    } catch { return { accessibility: false, screen: false }; }
  };
  return {
    read,
    write(value) {
      try { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); }
      catch { /* 记不下来只影响「被关闭」这句提示 */ }
    },
  };
}

/**
 * @param {object} deps
 * @param {() => object|null} deps.helper        助手客户端（core/tools/computer-helper.js）
 * @param {(id: string) => Promise<object|null>} deps.request  permissions.request：向系统申请并打开对应设置页
 * @param {(id: string) => boolean} [deps.ownAccess]  Covey 本体有没有这项权限（用来认出开错程序）
 * @param {boolean} [deps.packaged]
 * @param {{ read(): object, write(v: object): void }} [deps.grants]
 * @param {() => object} [deps.panes]  这台 Mac 的系统设置里各页的名字（见 computer-permission-text.js）
 */
export function createComputerAccess({
  helper, request, app = HELPER_APP, ownAccess = () => false, packaged = false, grants = { read: () => ({}), write() {} },
  panes = () => ({ mode: 'classic' }), log = console, now = () => Date.now(),
  setTimer = setInterval, clearTimer = clearInterval, waitLimitMs = WAIT_LIMIT_MS,
}) {
  const listeners = new Set();
  const waiting = new Set();         // { sessionId, resolve }：停在这里等权限的工具调用
  const declined = new WeakSet();    // 用户在这一轮任务里选过「稍后」
  const holders = new Set();         // 需要持续查状态的人（引导小窗、等待中的任务）
  let steps = ACCESS_STEPS.map(id => ({ id, state: 'missing' }));
  let known = { ...grants.read() };
  let ownBefore = null;
  let restarts = 0;
  let lastFresh = -Infinity;
  let activeAt = now();
  let running = null;
  let again = null;                  // 正在查的时候又有人要求立刻查
  let failures = 0;
  let checked = false;
  const opened = new Map();          // 带用户去开过设置的项 → 停止等待的函数
  let timer = null;
  let lastSent = '';

  const ready = () => steps.every(s => s.state === 'granted');
  const snapshot = () => ({
    available: !!helper(),
    app,
    ready: ready(),
    steps: steps.map(s => ({ ...s })),
    current: steps.find(s => s.state !== 'granted')?.id ?? null,
    panes: panes(),
    waiting: [...waiting].map(w => w.sessionId),
  });

  function emit() {
    const value = snapshot();
    const key = JSON.stringify(value);
    if (key === lastSent) return;
    lastSent = key;
    for (const fn of listeners) { try { fn(value); } catch (error) { log.warn?.('[computer-access] listener failed:', error?.message || error); } }
  }

  const own = () => Object.fromEntries(ACCESS_STEPS.map(id => { try { return [id, !!ownAccess(id)]; } catch { return [id, false]; } }));

  async function check(force) {
    const h = helper();
    if (!h) return;
    let live = null, fresh = null;
    try { live = await h.refreshStatus(); }
    catch (error) { log.warn?.('[computer-access] helper status failed:', error?.message || error); }
    const allLive = !!live && ACCESS_STEPS.every(id => live[id]);
    // 在运行的助手一直停在它启动时的录屏状态：刚打开的看不到，刚关掉的也看不到。另起一份只读一次状态才准。
    // 都开着时只在用户回来看的时候核对；等用户开的时候持续查，等得久了就放慢。
    const every = force ? FORCE_GAP_MS : now() - activeAt < FRESH_FAST_WINDOW_MS ? FRESH_CHECK_MS : FRESH_SLOW_MS;
    if ((!allLive || force) && h.freshStatus && now() - lastFresh >= every) {
      lastFresh = now();
      try { fresh = await h.freshStatus(); }
      catch (error) { log.warn?.('[computer-access] fresh status failed:', error?.message || error); }
    }
    if (!live && !fresh) {
      // 助手正在重启或被系统设置要求退出时会短暂读不到，连续几次都不行才算检测失败。
      failures += 1;
      if (!checked || failures >= MAX_FAILURES) steps = ACCESS_STEPS.map(id => ({ id, state: 'unavailable' }));
      return;
    }
    failures = 0;
    checked = true;
    const stale = live && fresh ? ACCESS_STEPS.filter(id => fresh[id] && !live[id]) : [];
    const closed = live && fresh ? ACCESS_STEPS.filter(id => !fresh[id] && live[id]) : [];
    if (live && fresh && !stale.length) restarts = 0;
    const restarting = stale.length > 0 && restarts < MAX_RESTARTS;
    if (restarting) restarts += 1;
    if (restarting || closed.length) h.restart?.();
    const ownNow = own();
    ownBefore ??= ownNow;
    steps = ACCESS_STEPS.map(id => {
      const before = steps.find(s => s.id === id)?.state;
      if (stale.includes(id)) return { id, state: restarting ? 'restarting' : 'restart' };
      if (closed.includes(id)) return { id, state: opened.has(id) ? 'waiting' : 'revoked' };
      if (live ? live[id] : fresh[id]) return { id, state: 'granted' };
      // 两次「另起一份」之间拿不到新消息，保持刚才的判断，不来回跳。
      if (!fresh && (before === 'restarting' || before === 'restart')) return { id, state: before };
      if (ownNow[id] && !ownBefore[id]) return { id, state: 'wrongApp' };
      if (opened.has(id)) return { id, state: 'waiting' };
      if (known[id]) return { id, state: 'revoked' };
      if (ownNow[id] && packaged) return { id, state: 'wrongApp' };
      return { id, state: 'missing' };
    });
    for (const s of steps) if (s.state === 'granted') opened.get(s.id)?.();
    const learned = { ...known };
    for (const s of steps) if (s.state === 'granted') learned[s.id] = true;
    if (ACCESS_STEPS.some(id => !!learned[id] !== !!known[id])) { known = learned; grants.write(known); }
  }

  /** 查一次状态；同时来的请求共用同一次检查，要求立刻核对的排在正在进行的那次之后。 */
  function refresh({ force = false } = {}) {
    if (running && force && !running.force) {
      again ??= running.then(() => { again = null; return refresh({ force: true }); });
      return again;
    }
    if (!running) {
      running = check(force).finally(() => { running = null; });
      running.force = force;
    }
    return running.then(() => {
      emit();
      if (ready()) settle(() => true, 'granted');
      return snapshot();
    });
  }

  /** 从打开设置页起等一段时间：期间持续查，状态显示「等待开启」。 */
  function expect(id) {
    opened.get(id)?.();
    const release = hold(`opened:${id}`);
    const timer = setTimeout(() => { stop(); void refresh(); }, OPENED_MS);
    timer.unref?.();
    const stop = () => { clearTimeout(timer); release(); opened.delete(id); };
    opened.set(id, stop);
  }

  function settle(match, answer) {
    for (const w of [...waiting]) if (match(w)) w.resolve(answer);
  }

  function hold(token) {
    holders.add(token);
    activeAt = now();
    if (!timer) { timer = setTimer(() => { void refresh(); }, POLL_MS); timer?.unref?.(); }
    return () => {
      holders.delete(token);
      if (!holders.size && timer) { clearTimer(timer); timer = null; }
    };
  }

  return {
    snapshot,
    refresh,
    /** 持续查状态，返回停止函数。 */
    hold,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** 用户点了「打开系统设置」：由助手向系统申请，并打开对应那一页。返回打开成功没有。 */
    async open(id) {
      if (!ACCESS_STEPS.includes(id)) return false;
      activeAt = now();
      const result = await request(id);
      const ok = !!result && result.outcome !== 'settingsFailed' && result.outcome !== 'failed';
      if (ok) expect(id);
      await refresh();
      return ok;
    },

    /** 重启助手（权限已打开但没生效，或助手没有响应）。 */
    async restart() {
      restarts = 0;
      failures = 0;
      lastFresh = -Infinity;
      activeAt = now();
      try { helper()?.restart?.(); } catch (error) { log.warn?.('[computer-access] restart failed:', error?.message || error); }
      steps = steps.map(s => (s.state === 'granted' ? s : { ...s, state: 'restarting' }));
      emit();
    },

    /**
     * 任务要操作电脑但缺权限：等用户开好。
     * 返回 'granted' | 'later'（用户选了稍后，或一直没人理）| 'aborted'（任务被停止）。
     */
    async waitFor({ sessionId = null, signal = null } = {}, { onWaiting } = {}) {
      if (!helper()) return 'later';
      if (signal && declined.has(signal)) return 'later';
      await refresh({ force: true });
      if (ready()) return 'granted';
      if (signal?.aborted) return 'aborted';
      return new Promise(resolve => {
        const entry = { sessionId };
        const release = hold(entry);
        const limit = setTimeout(() => entry.resolve('later'), waitLimitMs);
        limit.unref?.();
        const onAbort = () => entry.resolve('aborted');
        entry.resolve = answer => {
          if (!waiting.delete(entry)) return;
          clearTimeout(limit);
          release();
          signal?.removeEventListener?.('abort', onAbort);
          if (answer === 'later' && signal) declined.add(signal);
          emit();
          resolve(answer);
        };
        waiting.add(entry);
        signal?.addEventListener?.('abort', onAbort, { once: true });
        emit();
        try { onWaiting?.(); } catch { /* 通知失败不影响等待 */ }
      });
    },

    /** 用户选「稍后」：放行等待中的任务（它会换别的办法或说明情况）。 */
    postpone() { settle(() => true, 'later'); },
  };
}
