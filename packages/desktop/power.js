// 电源：任务运行时不让系统睡眠，以及（macOS）合上盖子后任务继续。
//
// 设置存在 userData/power.json，默认都关闭。渲染层通过 power:get / power:set 读写。
//
// 1. 运行时禁止系统睡眠（所有平台）：有任务在跑（对话、定时简报，
//    见 core 的 run-activity.js）就开一个 Electron powerSaveBlocker
//    （prevent-app-suspension：macOS 上是 PreventUserIdleSystemSleep，Windows 上是
//    SetThreadExecutionState(ES_SYSTEM_REQUIRED)）。任务全部结束、或都停下来等你
//    批准 / 回答时释放；屏幕照常熄灭。
//
// 2. 合盖后继续（仅 macOS，且只在接着电源时生效）：电源断言挡不住合盖睡眠，只有
//    `pmset disablesleep 1` 能。它要管理员权限，而且会一直保留到改回去，所以：
//    - 不长期改系统设置：打开开关后，第一次有任务运行时弹一次系统管理员授权，启动一个
//      root 小助手（lidHelperScript）。助手只在「有任务在跑 + 接着电源」时设成 1，
//      其余时间都是 0；Covey 退出、崩溃（父进程不在了）或关掉开关时立刻改回 0。
//    - 合盖时顺手熄屏（pmset displaysleepnow），避免屏幕在盖子下亮着耗电发热。
//    - 用电池时合盖照常睡眠（电池合盖不散热，放包里有风险）。
//    - 用户自己本来就关了睡眠（SleepDisabled 已是 1）：助手什么都不动直接退出。
//    - 只有断电 / 内核崩溃这种助手来不及收尾的情况会残留：启动时发现标记文件还在且
//      SleepDisabled 仍是 1，设置页提示并提供一键恢复（同样要管理员授权）。
//    Windows 的合盖行为在电源计划里（powercfg LIDACTION），改它就是改用户的电源计划，
//    这里不做；Windows / Linux 只提供第 1 项。

import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { nativeTexts } from './native-i18n.js';

export const DEFAULT_POWER = Object.freeze({ preventSleep: false, lidClosed: false });

export const powerStorePath = userData => join(userData, 'power.json');
export const lidStatePath = userData => join(userData, 'power-lid-state');
export const lidMarkerPath = userData => join(userData, 'power-lid-marker.json');

export const lidSupported = platform => platform === 'darwin';

export function sanitizePowerSettings(raw) {
  const next = { ...DEFAULT_POWER };
  if (raw && typeof raw === 'object') {
    if (typeof raw.preventSleep === 'boolean') next.preventSleep = raw.preventSleep;
    if (typeof raw.lidClosed === 'boolean') next.lidClosed = raw.lidClosed;
  }
  return next;
}

const shQuote = value => `'${String(value).replaceAll("'", `'\\''`)}'`;
const asQuote = value => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

export const DEFAULT_BIN = Object.freeze({
  pmset: '/usr/bin/pmset', ioreg: '/usr/sbin/ioreg', awk: '/usr/bin/awk', grep: '/usr/bin/grep',
  head: '/usr/bin/head', kill: '/bin/kill', sleep: '/bin/sleep',
});

/**
 * root 小助手的 sh 脚本。只读状态文件（"1" 要阻止 / "0" 不要 / "exit" 收尾），
 * 从不写用户目录。父进程（Covey 主进程）不在了就收尾。
 */
export function lidHelperScript({ parentPid, statePath, interval = 2, bin = DEFAULT_BIN }) {
  const b = Object.fromEntries(Object.entries({ ...DEFAULT_BIN, ...bin }).map(([k, v]) => [k, shQuote(v)]));
  const pid = Number(parentPid);
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('bad parent pid');
  return [
    `P=${pid}; F=${shQuote(statePath)}`,
    `orig=$(${b.pmset} -g | ${b.awk} '/SleepDisabled/{print $2}')`,
    // 用户自己关了睡眠：不碰。
    `[ "$orig" = 1 ] && exit 0`,
    `cur=0; dark=0`,
    `restore() { [ "$cur" = 1 ] && ${b.pmset} -a disablesleep 0; cur=0; }`,
    `trap 'restore; exit 0' HUP INT TERM`,
    `while ${b.kill} -0 "$P" 2>/dev/null; do`,
    `  s=0; if [ -f "$F" ] && [ ! -L "$F" ]; then s=$(${b.head} -c 8 "$F" 2>/dev/null); fi`,
    `  [ "$s" = exit ] && break`,
    `  want=0`,
    `  if [ "$s" = 1 ] && ${b.pmset} -g ps | ${b.head} -n 1 | ${b.grep} -q "AC Power"; then want=1; fi`,
    `  if [ "$want" != "$cur" ]; then ${b.pmset} -a disablesleep "$want"; cur=$want; dark=0; fi`,
    `  if [ "$cur" = 1 ]; then`,
    `    if ${b.ioreg} -r -k AppleClamshellState -d 1 | ${b.grep} -q '"AppleClamshellState" = Yes'; then`,
    `      [ "$dark" = 0 ] && ${b.pmset} displaysleepnow; dark=1`,
    `    else dark=0; fi`,
    `  fi`,
    `  ${b.sleep} ${Number(interval) || 2}`,
    `done`,
    `restore`,
  ].join('\n');
}

/** osascript 参数：管理员权限在后台启动助手，授权后立即返回（取消 = 错误 -128）。 */
export function lidLaunchAppleScript({ script, tag, prompt }) {
  const command = `/bin/sh -c ${shQuote(script)} ${shQuote(tag)} >/dev/null 2>&1 &`;
  return `do shell script ${asQuote(command)} with prompt ${asQuote(prompt)} with administrator privileges`;
}

export const restoreSleepAppleScript = prompt =>
  `do shell script ${asQuote('/usr/bin/pmset -a disablesleep 0')} with prompt ${asQuote(prompt)} with administrator privileges`;

const PROMPTS = {
  zh: { lid: 'Covey 需要管理员权限，才能在合上盖子后让正在运行的任务继续。任务结束或退出 Covey 后会自动恢复系统睡眠。', restore: 'Covey 需要管理员权限，恢复系统的合盖睡眠设置。' },
  'zh-Hant': { lid: 'Covey 需要管理員權限，才能在闔上螢幕後讓正在執行的任務繼續。任務結束或結束 Covey 後會自動恢復系統睡眠。', restore: 'Covey 需要管理員權限，恢復系統的闔上螢幕睡眠設定。' },
  en: { lid: 'Covey needs administrator permission to keep running tasks going with the lid closed. Normal sleep comes back when tasks finish or you quit Covey.', restore: 'Covey needs administrator permission to restore your Mac’s lid-closed sleep setting.' },
};
export const powerPrompts = language => (/^zh-(hk|tw|mo|hant)/i.test(language) ? PROMPTS['zh-Hant'] : /^zh/i.test(language) ? PROMPTS.zh : nativeTexts(language, 'power') ?? PROMPTS.en);

/** SleepDisabled 的当前值；读不到返回 null。 */
export function parseSleepDisabled(pmsetOutput) {
  const match = /SleepDisabled\s+(\d)/.exec(String(pmsetOutput || ''));
  return match ? match[1] === '1' : null;
}

/**
 * @param {object} deps
 * @param {{start(type:string):number, stop(id:number):void, isStarted(id:number):boolean}} deps.powerSaveBlocker
 * @param {string} deps.platform
 * @param {string} deps.userData
 * @param {number} deps.pid 主进程 pid（助手看它在不在）
 * @param {(file:string, args:string[]) => Promise<{code:number, stdout:string, stderr:string}>} deps.run 运行外部命令
 * @param {() => boolean} [deps.onBattery]
 * @param {(state:object) => void} [deps.onChange]
 */
export function createPowerManager({ powerSaveBlocker, platform, userData, pid, run, onBattery = () => false, onChange = () => {}, bin, interval }) {
  const storePath = powerStorePath(userData);
  const statePath = lidStatePath(userData);
  const markerPath = lidMarkerPath(userData);
  let settings = load();
  let language = 'en';
  let runs = new Set();
  const waiting = new Set(); // 停下来等你批准 / 回答的会话（chat:<id>）
  let blockerId = null;
  // lid: off | waiting | authorizing | ready | denied | error | system | leftover
  let lid = 'off';
  let helperTag = null;
  let stopped = false;
  let lastWant = null;

  function load() {
    try { return sanitizePowerSettings(JSON.parse(readFileSync(storePath, 'utf8'))); } catch { return { ...DEFAULT_POWER }; }
  }
  function save() {
    mkdirSync(dirname(storePath), { recursive: true });
    const tmp = `${storePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings, null, 2));
    renameSync(tmp, storePath);
  }
  function writeLidState(value) {
    if (lastWant === value) return;
    try { mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(statePath, value); lastWant = value; } catch { /* 下次再写 */ }
  }

  const working = () => [...runs].filter(id => !waiting.has(id)).length;
  const lidWanted = () => lidSupported(platform) && settings.preventSleep && settings.lidClosed;

  function state() {
    return {
      settings: { ...settings },
      platform,
      lidSupported: lidSupported(platform),
      working: working(),
      blocking: blockerId !== null && powerSaveBlocker.isStarted(blockerId),
      lid,
      onBattery: !!onBattery(),
    };
  }

  function launchHelper() {
    if (helperTag || ['authorizing', 'denied', 'error', 'system'].includes(lid)) return;
    lid = 'authorizing';
    const tag = `covey-lid-${randomBytes(6).toString('hex')}`;
    const fail = code => { lid = code; writeLidState('0'); refresh(); };
    run('/usr/bin/pmset', ['-g']).then(async current => {
      if (stopped) return;
      // 用户自己已经关了系统睡眠：本来就不会睡，什么都不用动。
      if (parseSleepDisabled(current?.stdout)) { lid = 'system'; refresh(); return; }
      writeLidState('1');
      const script = lidHelperScript({ parentPid: pid, statePath, bin, interval });
      const result = await run('/usr/bin/osascript', ['-e', lidLaunchAppleScript({ script, tag, prompt: powerPrompts(language).lid })]);
      if (stopped) return;
      if (result.code !== 0) {
        // -128 = 用户点了取消。本次运行期间不再追问，重新打开开关会再问。
        fail(/-128/.test(result.stderr || '') ? 'denied' : 'error');
        return;
      }
      helperTag = tag;
      try { writeFileSync(markerPath, JSON.stringify({ tag, pid, at: new Date().toISOString() })); } catch { /* 只影响残留提示 */ }
      lid = 'ready';
      refresh();
    }).catch(() => fail('error'));
  }

  function refresh() {
    if (stopped) return;
    const busy = working() > 0;
    const block = settings.preventSleep && busy;
    if (block && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
    if (!block && blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }

    // 助手一旦授权就留到 Covey 退出：关掉开关只是让它改回 0，再打开不用重新授权。
    if (!lidWanted()) {
      if (helperTag) writeLidState('0');
      if (lid !== 'leftover') lid = 'off';
    } else if (lid !== 'leftover') {
      if (helperTag) { writeLidState(busy ? '1' : '0'); lid = 'ready'; }
      else if (busy) launchHelper();
      else if (!['authorizing', 'denied', 'error', 'system'].includes(lid)) lid = 'waiting';
    }
    onChange(state());
  }

  /** 启动时检查上次是否残留了 disablesleep（助手没来得及收尾）。 */
  async function checkLeftover() {
    if (!lidSupported(platform) || !existsSync(markerPath)) return;
    const result = await run('/usr/bin/pmset', ['-g']).catch(() => null);
    if (result && parseSleepDisabled(result.stdout)) lid = 'leftover';
    else { try { rmSync(markerPath, { force: true }); } catch { /* ignore */ } }
    refresh();
  }

  return {
    state,
    checkLeftover,
    setLanguage(value) { language = String(value || 'en'); },
    update(patch) {
      const next = sanitizePowerSettings({ ...settings, ...(patch && typeof patch === 'object' ? patch : {}) });
      // 重新打开「合盖」时，之前点过的取消不再算数。
      if (next.lidClosed && !settings.lidClosed && ['denied', 'error', 'system'].includes(lid)) lid = 'off';
      settings = next;
      try { save(); } catch { /* 内存里照样生效 */ }
      refresh();
      return state();
    },
    /** core onRunActivity 给的运行中 id 列表。 */
    setActiveRuns(ids) {
      runs = new Set(Array.isArray(ids) ? ids.map(String) : []);
      for (const id of [...waiting]) if (!runs.has(id)) waiting.delete(id);
      refresh();
    },
    /** core onRunAttention：等你处理时不算在干活，处理完再算。 */
    attention(notice) {
      if (!notice?.sessionId) return;
      const id = `chat:${notice.sessionId}`;
      const had = waiting.has(id);
      if (notice.kind === 'needs_action') waiting.add(id); else waiting.delete(id);
      if (had !== waiting.has(id)) refresh();
    },
    /** 一键恢复残留的 disablesleep。 */
    async restoreLeftover() {
      if (lid !== 'leftover') return state();
      const result = await run('/usr/bin/osascript', ['-e', restoreSleepAppleScript(powerPrompts(language).restore)]).catch(() => ({ code: 1, stderr: '' }));
      if (result.code === 0) {
        try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
        lid = 'off';
      }
      refresh();
      return state();
    },
    /** 退出：释放阻止，让助手改回原状。 */
    stop() {
      if (blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
      if (helperTag) {
        writeLidState('exit');
        helperTag = null;
        try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
      }
      stopped = true;
    },
  };
}
