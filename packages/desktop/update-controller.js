// 桌面端更新流程：检查 → 侧边栏出现下载按钮 → 用户点击后后台下载 → 用户点击后重启安装。
//
// 只管「什么时候检查、处于哪一步」；更新源、签名校验和版本比较仍由 electron-updater 负责。
// 所有外部能力都由 main.js 注入，便于测试。
//
// 规则：
//  - 从 1.2.1 起不再强制更新：任何一步都不拦截使用，也不自动下载、不自动重启。
//    （更早的版本自带强制更新页，规则在它们自己的代码里，不受这里影响。）
//  - 切回窗口时检查，最多每 10 分钟一次；上次没查成（离线、服务出错）时缩短到 1 分钟。
//  - 检查失败不打扰用户，按 1 / 5 / 15 / 30 分钟安静重试。
//  - 点过下载的版本会被记住：下载途中或下载完后退出 Covey，下次启动接着完成，不用再点一次。
//  - 重启前如有任务或命令在运行，先返回 busy，由界面向用户确认。

const MINUTE = 60_000;
export const FOCUS_INTERVAL_MS = 10 * MINUTE;
export const FOCUS_RETRY_MS = MINUTE;
export const UPDATE_INTERVAL_MS = 6 * 60 * MINUTE;
export const RETRY_DELAYS_MS = Object.freeze([MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
/** 下载自动重来的上限：安装包有问题时不反复下载几百 MB。手动重试不受限制。 */
export const MAX_AUTO_DOWNLOAD_FAILURES = 3;
/** 系统一直没有完成安装准备时，恢复正常使用并允许重试。 */
export const INSTALL_TIMEOUT_MS = 3 * MINUTE;

const SETTLED = ['downloading', 'ready', 'installing'];
const NO_PROGRESS = { percent: 0, bytesPerSecond: null, totalBytes: null, transferredBytes: null, progressAt: null };

export function createUpdateController({
  platform,
  currentVersion,
  /** electron-updater 的 autoUpdater；此平台不支持应用内更新时为 null。 */
  updater = null,
  /** 应用内检查失败时直接读更新源（macOS）：{ status: 'available', version } 等。 */
  checkFallback = null,
  /** 重启会中断的工作：{ tasks: 数量, commands: 是否有命令在运行 }。 */
  runningWork = () => ({ tasks: 0, commands: false }),
  /** 用户点过下载的版本，跨启动保存。 */
  readRequested = () => null,
  writeRequested = () => {},
  /** 状态变化；null 表示没有可用更新。 */
  onState = () => {},
  /** 用户确认重启后、安装开始前：停下任务，不再接新任务。 */
  prepareInstall = async () => {},
  /** 安装没有成功：恢复正常使用。 */
  installFailed = () => {},
  loadNotes = () => {},
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  warn = (...args) => console.warn(...args),
}) {
  let state = null;
  let pending = null;
  let lastCheckAt = -Infinity;
  let lastCheckFailed = false;
  let failedChecks = 0;
  let failedDownloads = 0;
  let retryTimer = null;
  let installTimer = null;
  let attached = false;

  const settled = () => state !== null && SETTLED.includes(state.status);
  const summary = () => ({ status: state.status, version: state.version });

  function publish(next) {
    state = next && { platform, ...NO_PROGRESS, ...next };
    onState(state);
  }

  function later(callback, delay) {
    const timer = setTimer(callback, delay);
    timer?.unref?.();
    return timer;
  }

  function scheduleRetry(attempt, action) {
    if (retryTimer) clearTimer(retryTimer);
    retryTimer = later(() => { retryTimer = null; void action(); }, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1]);
  }

  function cancelRetry() {
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }
  }

  function clear() {
    failedDownloads = 0;
    if (state) publish(null);
  }

  /** 下载或安装失败。同一次失败会同时触发 error 事件和 Promise 拒绝，只算一次。 */
  function failed(error) {
    if (state?.status !== 'downloading' && state?.status !== 'installing') return;
    warn('[updater] Update failed:', error?.message || error);
    const installing = state.status === 'installing';
    if (installTimer) { clearTimer(installTimer); installTimer = null; }
    publish({ version: state.version, status: 'error' });
    if (installing) { installFailed(); return; }
    failedDownloads += 1;
    if (failedDownloads < MAX_AUTO_DOWNLOAD_FAILURES) scheduleRetry(failedDownloads, () => startDownload());
  }

  function attach() {
    if (attached || !updater) return;
    attached = true;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    // 检查失败由 check() 处理；这里只关心已经开始的下载和安装。
    updater.on('error', failed);
    updater.on('download-progress', progress => {
      if (state?.status !== 'downloading') return;
      publish({
        version: state.version, status: 'downloading',
        // 100% 留给校验完成后的 ready。
        percent: Math.min(99, Math.max(0, Math.floor(progress.percent) || 0)),
        bytesPerSecond: progress.bytesPerSecond, totalBytes: progress.total,
        transferredBytes: progress.transferred, progressAt: now(),
      });
    });
    updater.on('update-downloaded', info => {
      if (state?.status !== 'downloading') return;
      failedDownloads = 0;
      publish({ version: info.version, status: 'ready', percent: 100 });
    });
  }

  /** 新版本号；没有新版时为 null，查不成时抛错。 */
  async function findUpdate() {
    attach();
    const result = await updater.checkForUpdates();
    return result?.isUpdateAvailable ? result.updateInfo : null;
  }

  async function runCheck() {
    if (!updater) return { status: 'unavailable' };
    lastCheckAt = now();
    let info = null, error = null, viaFallback = false;
    try { info = await findUpdate(); }
    catch (cause) {
      error = cause;
      warn('[updater] Check failed:', cause?.message || cause);
      if (checkFallback) {
        try {
          const fallback = await checkFallback();
          if (fallback?.status === 'available') { info = fallback; viaFallback = true; }
        } catch (fallbackCause) { warn('[updater] Fallback check failed:', fallbackCause?.message || fallbackCause); }
      }
    }
    lastCheckFailed = error !== null;
    // 检查期间用户可能已经点了下载。
    if (settled()) return summary();
    if (lastCheckFailed) scheduleRetry(failedChecks += 1, autoCheck);
    else failedChecks = 0;
    if (!info) {
      // 没查成时保留已经发现的版本。
      if (error) return { status: 'error', message: error instanceof Error ? error.message : String(error) };
      clear();
      return { status: 'up-to-date', currentVersion: currentVersion() };
    }
    // 同一版本下载失败后，重试入口一直留着。
    if (state?.status !== 'error' || state.version !== info.version) {
      failedDownloads = 0;
      if (state?.version !== info.version || state.status !== 'available') publish({ version: info.version, status: 'available' });
      loadNotes(info);
      if (!viaFallback && readRequested() === info.version) void startDownload(info);
    }
    return summary();
  }

  /** 完整检查一次；同时只进行一次，已在下载或等待重启时直接返回当前状态。 */
  function check() {
    if (settled()) return Promise.resolve(summary());
    if (!pending) {
      cancelRetry();
      pending = runCheck().finally(() => { pending = null; });
    }
    return pending;
  }

  function autoCheck() { return settled() ? Promise.resolve(null) : check(); }

  /** 下载前总是重新读一次更新源，保证拿到的是当前发布的版本和校验值。 */
  async function startDownload(found = null) {
    if (!updater || !state || settled()) return;
    cancelRetry();
    publish({ version: state.version, status: 'downloading' });
    try {
      let info = found;
      if (!info) {
        if (pending) await pending.catch(() => {});
        info = await findUpdate();
        lastCheckAt = now();
        lastCheckFailed = false;
        failedChecks = 0;
        cancelRetry();
      }
      // 查询期间已经失败（错误事件）时，由那次失败负责重试。
      if (state?.status !== 'downloading') return;
      if (!info) { clear(); return; }
      if (state.version !== info.version) { publish({ version: info.version, status: 'downloading' }); loadNotes(info); }
      writeRequested(info.version);
      await updater.downloadUpdate();
    } catch (error) { failed(error); }
  }

  return {
    check,
    getState: () => state,
    /** 侧边栏的「下载」和「重试」。 */
    download() {
      failedDownloads = 0;
      return startDownload();
    },
    /** 窗口回到前台。 */
    focused() {
      const interval = lastCheckFailed ? FOCUS_RETRY_MS : FOCUS_INTERVAL_MS;
      return now() - lastCheckAt >= interval ? autoCheck() : Promise.resolve(null);
    },
    /** 定期检查。 */
    tick: autoCheck,
    /** 重启并安装。有工作在运行且用户没有确认时什么都不做，返回 { status: 'busy', tasks, commands }。 */
    async install({ force = false } = {}) {
      if (state?.status !== 'ready' || !updater) return { status: 'unavailable' };
      const work = runningWork();
      if (!force && (work.tasks > 0 || work.commands)) return { status: 'busy', ...work };
      publish({ version: state.version, status: 'installing', percent: 100 });
      installTimer = later(() => { installTimer = null; failed(Error('The system did not start the installation')); }, INSTALL_TIMEOUT_MS);
      try {
        await prepareInstall();
        updater.quitAndInstall(false, true);
      } catch (error) { failed(error); }
      return { status: 'installing' };
    },
  };
}
