// 桌面端更新流程：检查 → 应用内下载 → 更新页 → 重启安装。
//
// 只管「什么时候检查、什么时候显示更新页」；更新源、签名校验和版本比较仍由 electron-updater
// 与 app-version-policy.js 负责。所有外部能力都由 main.js 注入，便于用本地更新源测试。
//
// 规则：
//  - 切回窗口时检查，最多每 10 分钟一次；上次没查成（离线、服务出错）时缩短到 1 分钟。
//  - 检查失败不打扰用户，按 1 / 5 / 15 / 30 分钟安静重试。
//  - 服务器要求更新时也走应用内更新；更新源没有新版或此平台不支持时才引导去官网。
//  - 有任务在运行、内置终端在执行命令或用户正在打字时只在后台下载，都停下后再显示更新页
//    （显示更新页会中止运行中的任务，也会盖住正在输入的内容）。终端命令最多等两小时，
//    否则一直开着的开发服务器会让更新永远出不来；更新页出现后命令仍在运行，退出 Covey 时才结束。

const MINUTE = 60_000;
export const FOCUS_INTERVAL_MS = 10 * MINUTE;
export const FOCUS_RETRY_MS = MINUTE;
export const UPDATE_INTERVAL_MS = 6 * 60 * MINUTE;
export const RETRY_DELAYS_MS = Object.freeze([MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
/** 同一轮里下载自动重来的上限：安装包有问题时不反复下载几百 MB。手动重试不受限制。 */
export const MAX_AUTO_DOWNLOAD_FAILURES = 3;
/** 任务结束后稍等片刻：连续任务（排队消息）之间不插进更新页。 */
export const IDLE_SETTLE_MS = 3_000;
/** 终端命令结束、停止打字没有事件通知，更新页在等时隔一会儿看一次。 */
export const BUSY_RECHECK_MS = 5_000;
export const TERMINAL_WAIT_MS = 2 * 60 * MINUTE;

const IN_PROGRESS = ['downloading', 'ready'];

export function createUpdateController({
  platform,
  currentVersion,
  downloadUrl,
  /** electron-updater 的 autoUpdater；此平台不支持应用内更新时为 null。 */
  updater = null,
  /** 服务器版本规则：{ status: 'required', version, message } | 'current' | 'unknown'。 */
  checkPolicy = async () => ({ status: 'unknown' }),
  /** 应用内检查失败时直接读更新源（macOS）：{ status: 'available', version, releaseInfo } 等。 */
  checkFallback = null,
  isBusy = () => false,
  /** 内置终端是否在执行命令；从第一次推迟算起只等 TERMINAL_WAIT_MS。 */
  isTerminalBusy = () => false,
  /** 更新页状态变化；null 表示收起更新页。 */
  onState = () => {},
  /** 更新页显示期间不允许开始新任务。 */
  setBlocked = () => {},
  loadNotes = () => {},
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  warn = (...args) => console.warn(...args),
}) {
  let state = null;
  let visible = false;
  let required = null; // 最近一次确认的服务器要求；离线时沿用。
  let pending = null;
  let lastCheckAt = -Infinity;
  let lastCheckFailed = false;
  let failedChecks = 0;
  let failedDownloads = 0;
  let retryTimer = null;
  let idleTimer = null;
  let busyTimer = null;
  let deferredAt = null;
  let attached = false;

  const later = (callback, delay) => {
    const timer = setTimer(callback, delay);
    timer?.unref?.();
    return timer;
  };

  const occupied = () => isBusy() || ((deferredAt === null || now() - deferredAt < TERMINAL_WAIT_MS) && isTerminalBusy());

  /** 现在不能打扰用户：过一会儿再看。 */
  function waitWhileBusy() {
    if (!state || visible || busyTimer) return;
    deferredAt ??= now();
    busyTimer = later(() => { busyTimer = null; activityChanged(); }, BUSY_RECHECK_MS);
  }

  function reveal() {
    if (!state || visible) return;
    if (occupied()) { waitWhileBusy(); return; }
    deferredAt = null;
    visible = true;
    setBlocked(true);
  }

  function publish(patch) {
    // 新下载、重试及终态不能沿用上一轮的速度和文件大小。
    if (patch.status && (patch.status !== 'downloading' || patch.percent === 0)) {
      patch = { bytesPerSecond: null, totalBytes: null, transferredBytes: null, progressAt: null, ...patch };
    }
    state = { ...state, ...patch };
    // 正在等用户忙完（busyTimer）或任务收尾（idleTimer）时，不因下载进度提前显示。
    if (!idleTimer && !busyTimer) reveal();
    if (visible) onState(state);
  }

  function clear() {
    failedDownloads = 0;
    if (idleTimer) { clearTimer(idleTimer); idleTimer = null; }
    if (busyTimer) { clearTimer(busyTimer); busyTimer = null; }
    deferredAt = null;
    if (!state) return;
    state = null;
    if (!visible) return;
    visible = false;
    setBlocked(false);
    onState(null);
  }

  /** 任务开始或结束时调用：推迟的更新页在空闲后显示。 */
  function activityChanged() {
    if (idleTimer) { clearTimer(idleTimer); idleTimer = null; }
    if (!state || visible) return;
    if (occupied()) { waitWhileBusy(); return; }
    if (busyTimer) { clearTimer(busyTimer); busyTimer = null; }
    idleTimer = later(() => {
      idleTimer = null;
      reveal();
      if (visible) onState(state);
    }, IDLE_SETTLE_MS);
  }

  function scheduleRetry(attempt) {
    if (retryTimer) clearTimer(retryTimer);
    retryTimer = later(() => {
      retryTimer = null;
      void autoCheck();
    }, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1]);
  }

  function downloadFailed(error) {
    // 同一次失败会同时触发 error 事件和 downloadPromise，只算一次。
    if (!state || !IN_PROGRESS.includes(state.status)) return;
    warn('[updater] Update failed:', error?.message || error);
    publish({ status: 'error' });
    failedDownloads += 1;
    if (failedDownloads < MAX_AUTO_DOWNLOAD_FAILURES) scheduleRetry(failedDownloads);
  }

  function attach() {
    if (attached || !updater) return;
    attached = true;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = false;
    // 检查失败由 check() 处理；这里只关心已经开始的下载和安装。
    updater.on('error', downloadFailed);
    updater.on('update-available', info => {
      if (state?.version !== info.version) failedDownloads = 0;
      publish({ version: info.version, status: 'downloading', percent: 0, platform, message: null, releaseNotes: null });
      loadNotes(info);
    });
    updater.on('download-progress', progress => {
      if (state?.status !== 'downloading') return;
      publish({
        status: 'downloading', percent: Math.round(progress.percent),
        bytesPerSecond: progress.bytesPerSecond, totalBytes: progress.total,
        transferredBytes: progress.transferred, progressAt: now(),
      });
    });
    updater.on('update-downloaded', info => {
      failedDownloads = 0;
      publish({ version: info.version, status: 'ready', percent: 100, platform });
      if (state.releaseNotes?.version !== info.version) loadNotes(info);
    });
  }

  /** 应用内检查。autoDownload 打开，发现新版后立即在后台下载。 */
  async function checkInApp() {
    attach();
    if (!updater) return { status: 'unavailable' };
    const result = await updater.checkForUpdates();
    if (!result?.isUpdateAvailable) return { status: 'up-to-date', currentVersion: currentVersion() };
    // checkForUpdates 启动后台下载后立即返回；订阅 Promise 防止网络错误成为未处理拒绝。
    void result.downloadPromise?.catch(downloadFailed);
    return { status: 'downloading', version: result.updateInfo?.version || '' };
  }

  async function checkInAppWithFallback() {
    try { return await checkInApp(); }
    catch (error) {
      warn('[updater] Check failed:', error?.message || error);
      if (checkFallback) {
        try {
          const fallback = await checkFallback();
          if (fallback?.status === 'available') return { ...fallback, viaFallback: true };
        } catch (fallbackError) {
          warn('[updater] Fallback check failed:', fallbackError?.message || fallbackError);
        }
      }
      return { status: 'error', message: error instanceof Error ? error.message : String(error) };
    }
  }

  async function runCheck() {
    lastCheckAt = now();
    const [policy, result] = await Promise.all([
      Promise.resolve().then(checkPolicy).catch(() => ({ status: 'unknown' })),
      checkInAppWithFallback(),
    ]);
    if (policy.status === 'required') required = { version: policy.version, message: policy.message ?? null };
    else if (policy.status === 'current') required = null;

    lastCheckFailed = result.status === 'error' || result.viaFallback === true;
    if (lastCheckFailed) scheduleRetry(failedChecks += 1);
    else failedChecks = 0;

    if (result.status === 'downloading') return withDeferral(result);
    if (result.viaFallback) {
      const { viaFallback: _viaFallback, releaseInfo, ...available } = result;
      if (state?.status !== 'error' || state.version !== available.version) {
        publish({ version: available.version, status: 'error', platform, message: null });
        loadNotes(releaseInfo);
      }
      return withDeferral(available);
    }
    // 下载已失败、这次又没查成：保留原来的错误页，里面有重试和官网入口。
    if (result.status === 'error' && state?.status === 'error') return result;
    if (required) {
      showWebsite();
      return withDeferral({ status: 'available', version: required.version, url: downloadUrl, currentVersion: currentVersion() });
    }
    if (result.status !== 'error' || state?.status === 'manual') clear();
    return result;
  }

  /** 应用内更新走不通时，引导去官网安装服务器要求的版本。 */
  function showWebsite() {
    if (state?.status === 'manual' && state.version === required.version && state.message === required.message) return;
    publish({ version: required.version, status: 'manual', platform, message: required.message, percent: 0, releaseNotes: null });
  }

  const withDeferral = result => (state && !visible ? { ...result, deferred: true } : result);

  /** 完整检查一次；同时只进行一次，已在下载或等待安装时直接返回当前状态。 */
  function check() {
    if (state && IN_PROGRESS.includes(state.status)) {
      return Promise.resolve(withDeferral({ status: state.status, version: state.version }));
    }
    if (!pending) {
      if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }
      pending = runCheck().finally(() => { pending = null; });
    }
    return pending;
  }

  function autoCheck() {
    if (state?.status === 'error' && failedDownloads >= MAX_AUTO_DOWNLOAD_FAILURES) return Promise.resolve(null);
    return check();
  }

  return {
    check,
    activityChanged,
    /** 更新页应显示的内容；任务运行期间推迟显示时为 null。 */
    getState: () => (visible ? state : null),
    /** 已发现的新版本，含尚未显示的。 */
    version: () => state?.version ?? null,
    setNotes(version, releaseNotes) {
      if (state?.version === version) publish({ releaseNotes });
    },
    /** 窗口回到前台。 */
    focused() {
      const interval = lastCheckFailed ? FOCUS_RETRY_MS : FOCUS_INTERVAL_MS;
      return now() - lastCheckAt >= interval ? autoCheck() : Promise.resolve(null);
    },
    /** 定期检查：重新给自动下载几次机会。 */
    tick() {
      if (state?.status === 'error') failedDownloads = 0;
      return autoCheck();
    },
    /** 更新页上的「重试下载」。 */
    async retry() {
      if (state?.status !== 'error' || !updater) return;
      failedDownloads = 0;
      if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }
      if (pending) await pending;
      if (state?.status !== 'error') return;
      publish({ status: 'downloading', percent: 0 });
      lastCheckAt = now();
      try {
        const result = await checkInApp();
        if (result.status === 'up-to-date') { if (required) showWebsite(); else clear(); }
      } catch (error) { downloadFailed(error); }
    },
    install() {
      if (state?.status === 'ready' && updater) updater.quitAndInstall(false, true);
    },
  };
}
