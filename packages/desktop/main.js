import {createSystemFontService} from './system-fonts.js';
import {createUIUpdater} from './ui-updates.js';
import {createUIUpdateController} from './ui-update-controller.js';
// Covey 桌面版主进程：启动本地 ASAPI 服务（agentscope 前端协议），加载构建好的前端
// 渲染层无任何 Node 集成（contextIsolation 默认开启）；前端通过 127.0.0.1 HTTP/SSE 通信，
// 与浏览器打开完全同构。preload 在页面脚本执行前预置本地服务连接，首屏只加载一次。
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell, systemPreferences, Tray } from 'electron';
import electronUpdater from 'electron-updater';
import { randomBytes } from 'node:crypto';
import { join, dirname, basename, resolve } from 'node:path';
import { homedir, release as osRelease } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, lstatSync } from 'node:fs';
import { optimizePrompt } from './prompt-optimizer.js';
import { isAppUrl, normalizeExternalHttpUrl } from './navigation-security.js';
import { attachLocalAccess } from './local-access.js';
import { createRequestSigner } from './request-signer.js';
import { applicationMenuTemplate } from './application-menu.js';
import { normalizeNativeLanguage, nativeText, systemLanguage } from './native-i18n.js';
import { createAccountMessageNotification } from './message-notifications.js';
import { createPermissionService, loadPermissionAddon, PERMISSION_IDS } from './permissions.js';
import { createTaskNotifier } from './task-notifications.js';
import { createConversationExporter } from './conversation-export.js';
import { createOfficeFiles } from './office-files.js';
import { createPageRenderer } from './page-view.js';
import { createLivePreview, preparePreviewWebview, PREVIEW_PARTITION, PREVIEW_SCHEME } from './live-preview.js';
import { createQuickAccess, quickAccessStorePath } from './quick-access.js';
import { createQuickAsk } from './quick-ask.js';
import { createQuickAskContext } from './quick-ask-context.js';
import { createPowerManager } from './power.js';
import { createComputerOverlay } from './computer-overlay.js';
import { createComputerAccess, createGrantStore } from './computer-access.js';
import { createHelperApp, helperBuildId } from './computer-helper-app.js';
import { createPermissionGuide } from './computer-permission-guide.js';
import { readSettingsPanes } from './computer-permission-text.js';
import { execFile, execFileSync } from 'node:child_process';
import { applyDisplayIdentity, desktopStorageName } from './brand-compat.js';
import { createPaymentWindow } from './payment-window.js';
import { createWindowIpc } from './window-ipc.js';
import { codexOwnerFor, createCodexAccountLink } from './codex-account.js';
import { createReleaseNotesService, releasePage, releaseVersion } from './release-notes.js';

import { approveCoveyRegion, DEFAULT_TORA_SERVICE, detectCoveyCountry, TORA_REGIONS } from './regional-service.js';
import { createRegionAccess, REGION_ACCESS_PATH, REGION_CHECK_MS } from './region-access.js';
import { UPDATE_INTERVAL_MS, createUpdateController } from './update-controller.js';
import { PASSKEY_SCHEME, parsePasskeyLink, passkeyLinkFromArgv } from './passkey-link.js';
import { nativePasskeysAvailable, runNativePasskey } from './native-passkeys.js';

app.setName(desktopStorageName(app.getPath('appData')));
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 从源码运行时说明原因，否则 npm start 会无声退出，看起来像打不开。
  if (!app.isPackaged) console.log('[covey] Covey 已在运行，已打开它的窗口。要载入最新代码，请先按 Cmd/Ctrl+Q 退出 Covey，再运行 npm start。');
  app.exit(0);
}
applyDisplayIdentity(app);

// covey://passkey links come back from the browser passkey page (see passkey-link.js).
// In development the protocol is registered to this Electron binary plus the app path.
if (gotLock) {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(PASSKEY_SCHEME, process.execPath, [resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient(PASSKEY_SCHEME);
  app.on('open-url', (event, url) => {
    if (!url.toLowerCase().startsWith(`${PASSKEY_SCHEME}:`)) return;
    event.preventDefault();
    deliverPasskeyLink(parsePasskeyLink(url));
  });
}

const regionalCache = join(app.getPath('userData'), 'regional-service.json');
let storageEdition = null;
try {
  const { edition } = JSON.parse(readFileSync(regionalCache, 'utf8'));
  if (['china', 'global'].includes(edition)) storageEdition = edition;
} catch { /* Use the existing default storage location. */ }

function systemLocale() { return systemLanguage(app.getPreferredSystemLanguages?.(), app.getLocale()); }

async function confirmRegionalStartup() {
  const consentPath = join(app.getPath('userData'), 'region-consent-v1.json');
  let state = {};
  try { state = { ...JSON.parse(readFileSync(consentPath, 'utf8')) }; } catch { /* First launch. */ }
  const t = english => nativeText(systemLocale(), english);
  const agreements = [t('Agree and continue'), t('Disagree and quit')];
  const pages = {
    cloudflareNotice: {
      message: t('Covey is using Cloudflare'),
      detail: t('Under the laws and regulations of your current region, we cannot offer Covey there. To improve your connection, Covey will switch to a Cloudflare edge node that connects to our database. This does not mean Covey officially supports your region.'),
      buttons: [t('Next and remind me every time'), t('Next and don’t remind me again')],
      cancelId: 0,
    },
    globalTransfer: {
      message: t('Covey Global Cross-Border Data Transfer Agreement'),
      detail: t('We detected that you are accessing Covey from outside Singapore. Cognitic stores your data on its servers in Singapore. You must agree to continue using Covey, or quit the app.')
        + '\n\n' + t('This agreement doesn’t cover mainland China, where Covey isn’t available.'),
      buttons: agreements,
    },
    unverified: {
      message: t('Unable to verify the network region'),
      detail: t('Check your network connection and try again.'),
      buttons: [t('Retry'), t('Quit Covey')],
    },
  };
  return approveCoveyRegion({
    detect: () => detectCoveyCountry((url, options) => net.fetch(url, options)),
    closed: async () => {
      try {
        const response = await net.fetch(TORA_REGIONS.china + REGION_ACCESS_PATH, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000) });
        return response.ok && (await response.json()).restricted === true;
      } catch { return false; }
    },
    state,
    save: next => {
      try {
        mkdirSync(dirname(consentPath), { recursive: true });
        const staging = consentPath + '.' + process.pid + '.tmp';
        writeFileSync(staging, JSON.stringify(next), { mode: 0o600 });
        renameSync(staging, consentPath);
      } catch (error) { console.warn('[region] Could not save the local choice:', error.code); }
    },
    prompt: async page => (await dialog.showMessageBox({
      title: 'Covey', type: 'none', noLink: true, defaultId: 0, cancelId: 1, ...pages[page],
    })).response,
  });
}

// A different network route still uses the previously selected local profile.
if (storageEdition) {
  const coreHome = process.env.TORA_HOME || join(homedir(), '.tora');
  process.env.TORA_HOME = join(coreHome, 'editions', storageEdition);
}


const __dirname = dirname(fileURLToPath(import.meta.url));

// 使用 Chromium 原生的刷新率同步和后台调度，支持高刷屏，同时避免无上限渲染耗电。

// 打包后的 core 被放入 resources/core；开发态仍直接加载工作区的 packages/core。
// 这样安装包不会依赖 app.asar 外的相对路径，且本地 `electron .` 调试保持不变。
const coreRoot = app.isPackaged ? join(process.resourcesPath, 'core') : join(__dirname, '..', 'core');
const { autoUpdater } = electronUpdater;
let coveyService;
let desktopStarted = false;
let startASAPIServer, setDesktopAccessBlocked, acquireUIUpdateLock;
let desktopPlugins, desktopMcpWorkshop, desktopAccessBlockReason, DesktopPluginError;
let clearBrowserDriver, setBrowserDriver, setCodexOwner, codexAccount;
let voiceStatus, transcribeSamples;

let win = null;
// A link that arrives before the window has loaded waits here for the renderer to ask.
let pendingPasskeyLink = null;
function deliverPasskeyLink(link) {
  if (!link) return;
  if (win && !win.isDestroyed()) {
    win.isMinimized() ? win.restore() : win.show();
    win.focus();
    if (!win.webContents.isLoading()) { win.webContents.send('passkey:return', link); return; }
  }
  pendingPasskeyLink = link;
}
let serverUrl = '';
// 本地接口的访问凭证：每次启动新生成，只留在主进程内存里，只加到自家窗口的请求上（见 local-access.js）。
const localAccessToken = randomBytes(32).toString('hex');
// 登录后把会话绑定到本机密钥，之后给发往账号服务的请求签名（见 request-signer.js）。
let requestSigner = null;
const signedFetch = next => (url, init) => requestSigner ? requestSigner.wrap(next)(url, init) : next(url, init);
let localServer = null;
let windowCreation = null;
let notificationLanguage = 'zh';
// What the interface runs in, once it has said so. The account service writes its emails in it.
let interfaceLanguage = null;
let uiUpdater=null,uiController=null,uiInitialization=null,uiTimersStarted=false;
const bundledUI=join(app.isPackaged?process.resourcesPath:join(__dirname,'..'),'desktop','frontend','dist');
const UI_UPDATE_FEED='https://cogniticteam.com/tora-updates/ui/stable.json';
async function initializeUIUpdates(){
 if(!app.isPackaged&&process.env.TORA_HOT_UI_DEV!=='1')return;
 if(!uiInitialization)uiInitialization=(async()=>{
  try{
   const html=readFileSync(join(bundledUI,'index.html'),'utf8'),build=Number(/name="tora-ui-build" content="(\d+)"/.exec(html)?.[1]||0);
   uiUpdater=createUIUpdater({directory:join(app.getPath('userData'),'ui-updates'),publicKey:readFileSync(join(__dirname,'assets','hot-ui-public-key.pem'),'utf8'),shellVersion:app.getVersion(),bundledDirectory:bundledUI,bundledBuild:build,feed:UI_UPDATE_FEED,fetcher:(url,init)=>net.fetch(url,{...init,credentials:'omit',bypassCustomProtocolHandlers:true})});
   await uiUpdater.initialize();uiController=createUIUpdateController({updater:uiUpdater,getWindow:()=>win,acquireLock:acquireUIUpdateLock});
  }catch(error){uiUpdater=null;console.warn('[ui-update] Initialization failed; using bundled UI:',error.message);}
 })();
 await uiInitialization;
}
async function checkUIUpdates(){
 await initializeUIUpdates();if(!uiUpdater)return {status:'disabled'};
 try{const state=await uiUpdater.check();uiController.request();return state;}
 catch(error){console.warn('[ui-update]',error.message);return {...uiUpdater.info(),status:'error'};}
}
function scheduleUIUpdates(){
 if(!uiUpdater||uiTimersStarted)return;uiTimersStarted=true;
 void checkUIUpdates();setInterval(()=>void checkUIUpdates(),6*60*60*1000).unref();
 setInterval(()=>uiController?.request(),30000).unref();
}
ipcMain.on('ui-updates:state',event=>{event.returnValue=isMainWindowSender(event)?uiController?.state()||null:null;});
ipcMain.handle('ui-updates:check',event=>isMainWindowSender(event)?checkUIUpdates():{status:'denied'});
ipcMain.handle('ui-updates:prepared',(event,nonce,ready)=>isMainWindowSender(event)?uiController?.prepared(nonce,ready===true):false);
ipcMain.handle('ui-updates:ready',async(event,version,nonce)=>{
  if(!isMainWindowSender(event))return false;
  const ready=await uiController?.ready(version,nonce);if(ready){quickAsk.dispose();console.info('[ui-update] Activated',version);}return ready;
});
ipcMain.handle('ui-updates:failed',(event,version)=>isMainWindowSender(event)?uiController?.failed(version):false);
const activeMessageNotifications = new Set();

function isMainWindowSender(event) {
  return !!win && event.sender === win.webContents
    && (!event.senderFrame || event.senderFrame === win.webContents.mainFrame);
}

async function showNativeMessageNotification(message = null) {
  const notice = createAccountMessageNotification({ Notification, window: win, message, language: notificationLanguage });
  if (!notice) return { status: 'unsupported' };
  activeMessageNotifications.add(notice);
  notice.on('click', () => activeMessageNotifications.delete(notice));
  notice.on('close', () => activeMessageNotifications.delete(notice));
  const result = await new Promise(resolve => {
    let settled = false;
    const finish = status => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ status });
    };
    const timeout = setTimeout(() => finish('unconfirmed'), 3000);
    timeout.unref?.();
    notice.once('show', () => finish('shown'));
    notice.once('failed', (_event, error) => {
      activeMessageNotifications.delete(notice);
      console.warn('[notifications] Native notification failed:', error);
      finish('failed');
    });
    try { notice.show(); }
    catch (error) {
      activeMessageNotifications.delete(notice);
      console.warn('[notifications] Native notification threw:', error);
      finish('failed');
    }
  });
  // close 在部分系统/超时场景并不保证触发；为最近通知保留引用，同时限制内存。
  if (activeMessageNotifications.size > 100) activeMessageNotifications.delete(activeMessageNotifications.values().next().value);
  return result;
}
// 任务完成 / 失败 / 需要处理的系统通知（见 task-notifications.js）。
let pendingTaskOpen = null;
function deliverTaskOpen() {
  if (!pendingTaskOpen || !win || win.isDestroyed() || win.webContents.isLoading()) return;
  win.webContents.send('notifications:open-task', pendingTaskOpen);
  pendingTaskOpen = null;
}
const taskNotifier = createTaskNotifier({
  Notification,
  platform: process.platform,
  osRelease: osRelease(),
  getWindow: () => (win && !win.isDestroyed() ? win : null),
  playSound: sound => {
    if (!win || win.isDestroyed() || win.webContents.isLoading()) return false;
    win.webContents.send('notifications:play-sound', sound);
    return true;
  },
  openTask: target => {
    pendingTaskOpen = target;
    void ensureWindow().then(() => {
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      deliverTaskOpen();
    }).catch(error => console.error('[task-notifications] open window failed:', error));
  },
});
ipcMain.on('notifications:task-prefs', (event, prefs) => {
  if (!isMainWindowSender(event)) return;
  taskNotifier.setEnabled(prefs?.enabled !== false);
  // 旧界面只报 enabled；新界面还带每种通知的开关和免打扰时段。
  if (prefs && ('kinds' in prefs || 'quietHours' in prefs)) taskNotifier.setPreferences(prefs);
});
ipcMain.on('notifications:visible-session', (event, sessionId) => {
  if (isMainWindowSender(event)) taskNotifier.setVisibleSession(typeof sessionId === 'string' ? sessionId : null);
});
// 窗口是点通知新建的：界面挂载后来取要打开的任务。
ipcMain.on('notifications:take-pending-task', event => {
  event.returnValue = isMainWindowSender(event) ? pendingTaskOpen : null;
  if (event.returnValue) pendingTaskOpen = null;
});
// 电脑控制助手「Covey Computer Use」：屏幕录制和辅助功能授给它，Covey 本体不需要这两项。
// 打包版随 Covey.app/Contents/Helpers 安装，运行的是拷到 userData 里的那份（原因见 computer-helper-app.js）。
// 开发时用 npm run build:helper:dev 构建的「Covey Computer Use Dev」：身份和正式版分开，两边的授权互不影响；
// 没有它就用 build:helper 构建的那份，再没有就退回由 Covey 自己操作。
const computerHelperApp = createHelperApp({
  source: app.isPackaged
    ? join(process.resourcesPath, '..', 'Helpers', 'Covey Computer Use.app')
    : [join(__dirname, 'native', 'build-dev', 'Covey Computer Use Dev.app'), join(__dirname, 'native', 'build', 'Covey Computer Use.app')]
      .find((path, i, all) => i === all.length - 1 || existsSync(path)),
  dir: join(app.getPath('userData'), 'computer-use'),
});
let computerHelperClient = null;
// 系统权限：首启引导和设置「权限」区域用（见 permissions.js）。渲染层只能传权限 id。
const permissions = createPermissionService({
  computerHelper: () => computerHelperClient,
  platform: process.platform,
  systemPreferences,
  openExternal: url => shell.openExternal(url),
  native: loadPermissionAddon(),
  // npm start 时系统把它当成 Electron.app；打包版才是 Covey。
  bundleId: app.isPackaged ? 'com.cocode.desktop' : 'com.github.Electron',
  packaged: app.isPackaged,
});
let permissionOnboardingResetSent = false;
const permissionId = id => (PERMISSION_IDS.includes(id) ? id : null);
ipcMain.handle('permissions:list', async event => {
  if (!isMainWindowSender(event)) return null;
  // 手动验收用：带 --covey-reset-permission-onboarding 启动时让引导重新出现一次。
  const resetOnboarding = !permissionOnboardingResetSent && process.argv.includes('--covey-reset-permission-onboarding');
  if (resetOnboarding) permissionOnboardingResetSent = true;
  return { platform: process.platform, packaged: app.isPackaged, resetOnboarding, items: await permissions.list() };
});
ipcMain.handle('permissions:request', (event, id) =>
  isMainWindowSender(event) && permissionId(id) ? permissions.request(id) : null);
ipcMain.handle('permissions:open-settings', (event, id) =>
  isMainWindowSender(event) && permissionId(id) ? permissions.openSettings(id) : false);
// 导出单个对话：渲染层准备好 Markdown / HTML，这里弹保存框并写文件（PDF 在隐藏、无脚本的窗口里打印）。
const exportConversation = createConversationExporter({
  dialog,
  BrowserWindow,
  getWindow: () => (win && !win.isDestroyed() ? win : null),
  defaultDirectory: () => app.getPath('documents'),
  // 研究报告存成 Word：只有文字和链接，不读取本机的任何文件。
  writeWord: async (markdown) => {
    const { createDocument } = await import(pathToFileURL(join(coreRoot, 'src', 'office', 'word.js')).href);
    return createDocument({ content: markdown }, { resolveImage: () => { throw new Error('报告里没有图片'); } }).buffer;
  },
});
ipcMain.handle('conversation:export', (event, payload) =>
  isMainWindowSender(event) ? exportConversation(payload) : { status: 'denied' });
// 对话里生成的 Word、Excel、PPT：打开、在访达中显示、另存为（见 office-files.js）。
const officeFile = createOfficeFiles({
  shell, dialog,
  getWindow: () => (win && !win.isDestroyed() ? win : null),
  defaultDirectory: () => app.getPath('documents'),
});
ipcMain.handle('office-file:act', (event, action, path) =>
  isMainWindowSender(event) ? officeFile(action, path) : { status: 'denied' });
// 回答里写出的网页和图表：在单独隔离的页面里运行（见 live-preview.js）。协议必须在 app ready 之前登记。
protocol.registerSchemesAsPrivileged([{ scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let isPreviewServer = () => false;
const livePreview = createLivePreview({
  getSession: () => session.fromPartition(PREVIEW_PARTITION),
  isSiteServer: origin => isPreviewServer(origin),
  notify: notice => { if (win && !win.isDestroyed()) win.webContents.send('live-preview:notice', notice); },
});
ipcMain.handle('live-preview:prepare', (event, input) => (isMainWindowSender(event) ? livePreview.prepare(input) : null));
// 爱发电付款页：单独隔离的窗口，服务器确认到账后由界面关闭（见 payment-window.js）。
const paymentWindow = createPaymentWindow({
  BrowserWindow, openExternal: openSafeExternal,
  getParent: () => (win && !win.isDestroyed() ? win : null),
  showCovey: () => showMainWindow(),
});
ipcMain.handle('payment:open', (event, url) => isMainWindowSender(event) && paymentWindow.open(String(url)));
ipcMain.handle('payment:browser', (event, url) => isMainWindowSender(event) && paymentWindow.browser(String(url)));
ipcMain.handle('payment:finish', event => (isMainWindowSender(event) ? paymentWindow.finish() : 'none'));
// 随时唤起：全局快捷键 + 菜单栏 / 托盘图标（见 quick-access.js）；快捷提问的小窗口见 quick-ask.js。
// 唤起时显示主窗口并新建对话；窗口已在前台时再按一次则收起。
function sendMenuCommandWhenReady(action) {
  if (!win || win.isDestroyed()) return;
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => win?.webContents.send('app:menu-command', action));
  else win.webContents.send('app:menu-command', action);
}
function showMainWindow(then) {
  void ensureWindow().then(() => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (process.platform === 'darwin') app.focus({ steal: true });
    then?.();
  }).catch(error => console.error('[quick-access] open window failed:', error));
}
const quickAccess = createQuickAccess({
  globalShortcut, Tray, Menu, nativeImage,
  platform: process.platform,
  assetsDir: join(__dirname, 'assets'),
  storePath: quickAccessStorePath(app.getPath('userData')),
  quit: () => app.quit(),
  onAction: action => {
    if (!desktopStarted) return;
    if (action === 'ask') { if (serverUrl) quickAsk.toggle(); else showMainWindow(); return; }
    if (action === 'toggle' && win && !win.isDestroyed() && win.isVisible() && win.isFocused() && !win.isMinimized()) {
      if (process.platform === 'darwin') app.hide();
      else if (quickAccess.keepsRunningWithoutWindows()) win.hide();
      else win.minimize();
      return;
    }
    showMainWindow(action === 'show' ? undefined : () => sendMenuCommandWhenReady('new-task'));
  },
});
// 电源：任务运行时不让系统睡眠；macOS 合盖后继续（见 power.js）。
const power = createPowerManager({
  powerSaveBlocker,
  platform: process.platform,
  userData: app.getPath('userData'),
  pid: process.pid,
  run: (file, args) => new Promise(done => execFile(file, args, { timeout: 0 }, (error, stdout, stderr) =>
    done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }))),
  onBattery: () => { try { return powerMonitor.isOnBatteryPower(); } catch { return false; } },
  onChange: state => { if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('power:changed', state); },
});
ipcMain.handle('power:get', event => (isMainWindowSender(event) ? power.state() : null));
ipcMain.handle('power:set', (event, patch) => (isMainWindowSender(event) ? power.update({
  ...(typeof patch?.preventSleep === 'boolean' ? { preventSleep: patch.preventSleep } : {}),
  ...(typeof patch?.lidClosed === 'boolean' ? { lidClosed: patch.lidClosed } : {}),
}) : null));
// 电脑控制的可视提示：虚拟光标、状态条和停止按钮（见 computer-overlay.js）。
let interruptRun = () => false;
let closeTemporarySessions = () => {};
const computerOverlay = createComputerOverlay({
  BrowserWindow, screen, globalShortcut,
  userData: app.getPath('userData'),
  preloadPath: join(__dirname, 'computer-overlay-preload.cjs'),
  htmlPath: join(__dirname, 'assets', 'computer-overlay', 'index.html'),
  getLanguage: () => notificationLanguage,
  interrupt: sessionId => interruptRun(sessionId),
});
ipcMain.handle('computer-overlay:get', event => (isMainWindowSender(event) ? computerOverlay.state() : null));
ipcMain.handle('computer-overlay:set', (event, patch) => (isMainWindowSender(event) ? computerOverlay.update({
  ...(typeof patch?.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
}) : null));
ipcMain.on('computer-overlay:interactive', (event, value) => computerOverlay.setInteractive(event.sender, value === true));
ipcMain.on('computer-overlay:stop', event => { computerOverlay.stopFrom(event.sender); });
// 电脑控制的系统权限：状态只有一份（computer-access.js），引导小窗、对话里的权限卡、设置和首次引导都读它。
const computerAccess = createComputerAccess({
  app: computerHelperApp.name,
  helper: () => computerHelperClient,
  request: id => permissions.request(id),
  // Covey 本体有没有这项权限：只用来认出「开错了程序」。两个检查都不会弹窗。
  ownAccess: id => (id === 'accessibility'
    ? systemPreferences.isTrustedAccessibilityClient(false)
    : loadPermissionAddon()?.screenCaptureAllowed?.() === true),
  packaged: app.isPackaged,
  grants: createGrantStore(join(app.getPath('userData'), 'computer-use', 'grants.json')),
  panes: (() => {
    let value;
    return () => (value ??= readSettingsPanes({
      run: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }),
      systemVersion: process.getSystemVersion?.() || '',
      systemLanguage: app.getPreferredSystemLanguages?.()[0] || app.getLocale(),
    }));
  })(),
});
const permissionGuide = createPermissionGuide({
  BrowserWindow, screen,
  // 助手用的就是 assets/icon.icns，直接读同一张 PNG；app.getFileIcon 在 macOS 27.3 上会让 Electron 崩溃。
  getAppIcon: size => {
    const icon = nativeImage.createFromPath(join(__dirname, 'assets', 'icon.png'));
    return icon.isEmpty() ? icon : icon.resize({ width: size === 'large' ? 128 : 64, quality: 'best' });
  },
  access: computerAccess,
  helper: () => computerHelperClient,
  helperAppPath: computerHelperApp.appPath,
  appName: computerHelperApp.name,
  preloadPath: join(__dirname, 'computer-permission-guide-preload.cjs'),
  htmlPath: join(__dirname, 'assets', 'computer-permission-guide', 'index.html'),
  getLanguage: () => notificationLanguage,
  isDark: () => nativeTheme.shouldUseDarkColors,
  revealInFinder: path => shell.showItemInFolder(path),
  copyText: text => clipboard.writeText(text),
});
nativeTheme.on('updated', () => permissionGuide.themeChanged());
// 快捷提问：任何应用里按快捷键出现的小窗口（见 quick-ask.js）。它和主窗口共用会话，主窗口关着也能用。
const ACCOUNT_CHECKING = '正在验证 Covey 账户';
let readIdentity = () => null;
let refreshAccount = async () => null;
const quickAsk = createQuickAsk({
  BrowserWindow, screen,
  preloadPath: join(__dirname, 'quick-ask-preload.cjs'),
  getUrl: () => `${serverUrl}/quick-ask.html`,
  getPartition: () => (storageEdition ? 'persist:tora-' + storageEdition : undefined),
  isDark: () => reportedDark ?? readCachedDark() ?? nativeTheme.shouldUseDarkColors,
  isOwnPage: url => isAppUrl(url, serverUrl),
  openExternal: openSafeExternal,
  onUnavailable: () => showMainWindow(),
});
const quickAskContext = createQuickAskContext({
  helper: () => computerHelperClient, access: computerAccess, window: quickAsk,
  getScreens: thumbnailSize => desktopCapturer.getSources({ types: ['screen'], thumbnailSize }),
});
/** 现在能不能提问。启动时断网，账户还没核对过：再核对一次，而不是直接说不能用。 */
async function quickAskStatus() {
  if (!readIdentity('token')) return { status: 'signed-out' };
  if (!desktopAccessBlockReason()) return { status: 'ready' };
  const checked = await refreshAccount();
  if (!readIdentity('token') || checked?.status === 'expired') return { status: 'signed-out' };
  const reason = desktopAccessBlockReason();
  if (!reason) return { status: 'ready' };
  return reason === ACCOUNT_CHECKING ? { status: 'offline' } : { status: 'blocked', reason };
}
ipcMain.on('quick-ask:context', event => {
  event.returnValue = quickAsk.owns(event) ? { locale: systemLocale(), service: coveyService, offers: quickAskContext.offers() } : null;
});
ipcMain.on('quick-ask:identity', (event, key) => {
  event.returnValue = quickAsk.owns(event) && ['token', 'email', 'username'].includes(key) ? readIdentity(key) : null;
});
ipcMain.on('quick-ask:ready', event => { if (quickAsk.owns(event)) quickAsk.pageReady(); });
ipcMain.on('quick-ask:resize', (event, height) => { if (quickAsk.owns(event)) quickAsk.resize(height); });
ipcMain.on('quick-ask:hide', event => { if (quickAsk.owns(event)) quickAsk.hide(); });
ipcMain.on('quick-ask:theme', (event, dark) => { if (quickAsk.owns(event)) quickAsk.themeChanged(dark === true); });
ipcMain.on('quick-ask:conversation', (event, value) => { if (quickAsk.owns(event)) quickAsk.setConversation(value); });
ipcMain.on('quick-ask:open-covey', (event, target) => {
  if (!quickAsk.owns(event)) return;
  // 对话交给主窗口后，小窗口下次从头开始。
  if (!target) { quickAsk.hide(); showMainWindow(); return; }
  quickAsk.dispose();
  pendingTaskOpen = target;
  // 新建的窗口在界面挂载后自己来取（notifications:take-pending-task）。
  const open = !!win;
  showMainWindow(() => { if (open) deliverTaskOpen(); });
});
ipcMain.on('quick-ask:permission', (event, id) => {
  if (!quickAsk.owns(event)) return;
  quickAsk.hide();
  void permissionGuide.open(id);
});
ipcMain.handle('quick-ask:check', event => (quickAsk.owns(event) ? quickAskStatus() : null));
ipcMain.handle('quick-ask:selection', event => (quickAsk.owns(event) ? quickAskContext.selection() : null));
ipcMain.handle('quick-ask:screenshot', event => (quickAsk.owns(event) ? quickAskContext.screenshot() : null));
computerAccess.subscribe(state => {
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('computer-access:state', state);
});
// 任务要操作电脑但缺权限：对话里出现权限卡，任务停在那里等；没在看这个对话时按「需要处理」发系统通知。
let accessNoticeSeq = 0;
let describeSession = () => ({});
const waitForComputerAccess = request => {
  const key = `computer-access:${++accessNoticeSeq}`;
  const notice = { sessionId: request.sessionId, agentId: null, key, content: () => describeSession(request.sessionId) };
  let noticed = false;
  return computerAccess.waitFor(request, { onWaiting: () => {
    noticed = !!request.sessionId;
    if (noticed) taskNotifier.handle({ ...notice, kind: 'needs_action', action: 'computer_access' });
  } }).finally(() => { if (noticed) taskNotifier.handle({ ...notice, kind: 'resolved' }); });
};
ipcMain.handle('permission-guide:act', (event, action) => permissionGuide.act(event.sender, action));
ipcMain.on('permission-guide:drag', event => { permissionGuide.startDrag(event.sender); });
ipcMain.on('permission-guide:size', (event, height) => { permissionGuide.resize(event.sender, height); });
ipcMain.handle('permission-guide:open', event => (isMainWindowSender(event) ? permissionGuide.open() : false));
// check：用户正在看权限状态（设置、首次引导），立刻核对一次；对话页只读已知状态，不为它启动助手。
ipcMain.handle('computer-access:get', (event, check) => {
  if (!isMainWindowSender(event) || !computerHelperClient) return null;
  return check === true ? computerAccess.refresh({ force: true }) : computerAccess.snapshot();
});
ipcMain.handle('computer-access:restart', async event => { if (isMainWindowSender(event)) { await computerAccess.restart(); await computerAccess.refresh({ force: true }); } });
ipcMain.handle('computer-access:postpone', event => { if (isMainWindowSender(event)) { computerAccess.postpone(); permissionGuide.close(); } });
ipcMain.handle('power:restore-sleep', event => (isMainWindowSender(event) ? power.restoreLeftover() : null));
ipcMain.handle('quick-access:get', event => (isMainWindowSender(event) ? quickAccess.state() : null));
ipcMain.handle('quick-access:set', (event, patch) => (isMainWindowSender(event) ? quickAccess.update(patch) : null));
const requestNativeMessageNotification = event => isMainWindowSender(event)
  ? showNativeMessageNotification() : { status: 'denied' };
ipcMain.handle('notifications:new-message', (event, message) => isMainWindowSender(event)
  ? showNativeMessageNotification(message) : { status: 'denied' });
ipcMain.handle('notifications:test', requestNativeMessageNotification);
const readSystemFonts = createSystemFontService();
ipcMain.handle('fonts:list', async (event, refresh) => {
  if (!isMainWindowSender(event)) return {status:'denied',families:[]};
  try { return {status:'ready',families:await readSystemFonts(refresh === true)}; }
  catch { return {status:'error',families:[]}; }
});

// preload 在页面脚本运行前同步读取 Electron 解析后的系统区域设置，供首次语言选择。
ipcMain.on('app:get-system-locale', (event) => {
  event.returnValue = systemLocale();
});
ipcMain.on('app:get-version', (event) => {
  event.returnValue = app.getVersion();
});
ipcMain.on('app:quit', () => app.quit());

// macOS 和 Windows 均由 electron-updater 下载、校验并安装；流程见 update-controller.js。
// macOS 上它读不到更新源时，再直接读一次并提供官网下载兜底。
// Installers and latest*.yml live on the official site (GitHub Releases are retired).
const UPDATE_FEED_URL = 'https://cogniticteam.com/downloads/';
const OFFICIAL_DOWNLOAD_URL = 'https://cogniticteam.com/products/tora/#download';
let updateChecksScheduled = false;
// core 的运行中任务查询；core 加载前没有任务。
let activeRunCount = () => 0;
let terminalCommandRunning = () => false;
let closeTerminals = () => {};
let backgroundRunning = () => false;
let stopBackground = () => {};
const releaseNotesService = createReleaseNotesService({
  currentVersion: () => app.getVersion(),
  readState: () => JSON.parse(readFileSync(join(app.getPath('userData'), 'release-notes-state.json'), 'utf8')),
  writeState: state => writeFileSync(join(app.getPath('userData'), 'release-notes-state.json'), JSON.stringify(state)),
  fetchRelease: url => net.fetch(url, { credentials: 'omit', bypassCustomProtocolHandlers: true,
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Covey/${app.getVersion()}` }, signal: AbortSignal.timeout(10_000) }),
});
const allowedReleaseVersion = value => {
  const version = releaseVersion(value ?? app.getVersion());
  return version && (version === app.getVersion() || version === updates.getState()?.version) ? version : null;
};
ipcMain.handle('updates:installed-notes', event => isMainWindowSender(event) && app.isPackaged ? releaseNotesService.installed() : null);
ipcMain.handle('updates:acknowledge-notes', (event, version) => isMainWindowSender(event) && releaseNotesService.acknowledge(version));
ipcMain.handle('updates:open-release', async (event, version) => {
  const allowed = allowedReleaseVersion(version);
  if (!isMainWindowSender(event) || !allowed) return false;
  const notes = await releaseNotesService.get(allowed);
  return openSafeExternal(notes?.url ?? releasePage(allowed));
});

/** 发现新版时就存下更新内容：重启后的「更新内容」离线也能显示。 */
function loadReleaseNotes(info) {
  const version = releaseVersion(info.version);
  if (!version) return;
  const immediate = releaseNotesService.prime?.(info);
  void releaseNotesService.get(version, info, { refresh: !!immediate });
}

ipcMain.on('updates:state', event => { event.returnValue = isMainWindowSender(event) ? updates.getState() : null; });
ipcMain.handle('updates:action', async (event, action) => {
  if (!isMainWindowSender(event)) return null;
  if (action === 'website') return openSafeExternal(OFFICIAL_DOWNLOAD_URL);
  if (action === 'download') return void updates.download();
  if (action === 'running-work') return runningWork();
  if (action === 'install') return updates.install();
  if (action === 'install-anyway') return updates.install({ force: true });
  return null;
});

async function openSafeExternal(rawUrl) {
  let url;
  try {
    url = normalizeExternalHttpUrl(rawUrl);
  } catch (error) {
    console.warn('[navigation] Blocked external URL:', error instanceof Error ? error.message : error);
    return false;
  }
  try {
    await shell.openExternal(url);
    return true;
  } catch (error) {
    console.warn('[navigation] Failed to open external URL:', error instanceof Error ? error.message : error);
    return false;
  }
}

function compareVersions(left, right) {
  const parts = (version) => String(version || '')
    .replace(/^v/i, '')
    .split('-', 1)[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) ? 1 : -1;
  }
  return 0;
}

/** Reads the website's update feed directly when electron-updater cannot (for example, a broken download). */
async function checkMacForUpdateFallback() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let response;
  try {
    response = await fetch(UPDATE_FEED_URL + 'latest-mac.yml', {
      headers: { 'User-Agent': `Covey/${app.getVersion()}` }, cache: 'no-store', signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) throw new Error(`更新服务返回 ${response.status}`);
  const feed = await response.text();
  const version = (/^version:\s*['"]?([^'"\s]+)/m.exec(feed)?.[1] || '').replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('更新服务返回的版本号无效');
  if (compareVersions(version, app.getVersion()) <= 0) {
    return { status: 'up-to-date', currentVersion: app.getVersion() };
  }
  return { status: 'available', version, url: OFFICIAL_DOWNLOAD_URL, currentVersion: app.getVersion(), releaseInfo: { version } };
}

/** 重启会中断的工作。 */
const runningWork = () => ({ tasks: activeRunCount(), commands: terminalCommandRunning() || backgroundRunning() });
const updateStateFile = () => join(app.getPath('userData'), 'update-state.json');
/** 重启安装前最少留出的时间：界面借此存下没发出的文字。 */
const INSTALL_PREPARE_MS = 300;
let repliesStopped = false;
// Official replies are written by the service whether or not anyone reads them. Quitting ends the ones in progress,
// as closing the connection used to: nothing goes on, or is charged, for an app that is gone.
function stopOpenReplies() {
  const stopping = repliesStopped ? null : globalThis.__coveyStopOpenReplies?.();
  return stopping ? Promise.race([stopping, new Promise(done => setTimeout(done, 1500))]) : null;
}

const updates = createUpdateController({
  platform: process.platform,
  currentVersion: () => app.getVersion(),
  updater: ['darwin', 'win32'].includes(process.platform) && app.isPackaged ? autoUpdater : null,
  checkFallback: process.platform === 'darwin' ? checkMacForUpdateFallback : null,
  runningWork,
  readRequested: () => {
    try { return releaseVersion(JSON.parse(readFileSync(updateStateFile(), 'utf8')).requested); }
    catch { return null; }
  },
  writeRequested: requested => {
    try { writeFileSync(updateStateFile(), JSON.stringify({ requested })); }
    catch (error) { console.warn('[updater] Could not remember the download:', error?.message || error); }
  },
  onState: state => { if (win && !win.isDestroyed()) win.webContents.send('updates:changed', state); },
  // 任务按「停止」处理并存盘，之后的几秒里不再接新任务。
  prepareInstall: async () => {
    setDesktopAccessBlocked?.('update', 'Covey 正在重启并更新，请稍候');
    await Promise.all([stopOpenReplies(), new Promise(done => setTimeout(done, INSTALL_PREPARE_MS))]);
  },
  installFailed: () => setDesktopAccessBlocked?.('update', ''),
  loadNotes: loadReleaseNotes,
});

async function checkForUpdates() {
  return app.isPackaged ? updates.check() : { status: 'development' };
}

function scheduleUpdateChecks() {
  if (!app.isPackaged || updateChecksScheduled) return;
  updateChecksScheduled = true;
  void updates.check();
  setInterval(() => { void updates.tick(); }, UPDATE_INTERVAL_MS).unref();
  // 原生窗口焦点事件：从其他应用切回时一定触发，渲染层的 visibilitychange 则不一定。
  app.on('browser-window-focus', (_event, focused) => { if (focused === win) void updates.focused(); });
}

ipcMain.handle('updates:check', async event => {
  if(!isMainWindowSender(event))return {status:'unavailable'};
  const ui=await checkUIUpdates(),shellResult=await checkForUpdates();
  if(['ready','applying'].includes(ui.status)&&['up-to-date','development'].includes(shellResult.status))return {status:'ui-ready'};
  return shellResult;
});

// 窗口原生背景 = 「加载页」：首帧渲染前用户看到的就是这块底色，必须跟深浅色。
// 取值与前端 index.css 的 --bg 保持一致（浅 #f7f7f7 / 深 #151515），转场无缝。
// 取值优先级（高 → 低）：
//   1. 上次会话渲染层上报的主题（userData/theme-cache.json）—— 主进程读不到
//      localStorage，但用户在应用内固定过的主题值得跨启动记住，二次启动零偏差；
//   2. 系统主题（nativeTheme）—— 首次启动 / 从未上报过时的最优猜测，与
//      index.html 内联脚本的 system 分支判断一致；
//   3. 渲染层主题就绪后上报实际深浅（win:set-background）—— 以渲染层为准，
//      并持久化进缓存供下次启动用。此后系统主题再变化沿用上报值，
//      避免把用户固定的主题冲掉。
const THEME_CACHE_FILE = () => join(app.getPath('userData'), 'theme-cache.json');
const readCachedDark = () => {
  try { return JSON.parse(readFileSync(THEME_CACHE_FILE(), 'utf8')).dark === true; }
  catch { return null; }
};
let reportedDark = null;
const winBackgroundFor = (dark) => (dark ? '#151515' : '#f7f7f7');

/** 菜单里「检查更新」的结果。没有侧边栏的页面（登录、地区说明）也能从这里更新。 */
async function showUpdateDialog(language) {
  const { status, version } = updates.getState();
  const text = (zh, en) => (language === 'zh' ? zh : nativeText(language, en)).replace('{version}', version);
  const show = options => win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
  const ask = async (message, action, detail) => {
    const { response } = await show({ type: 'info', title: 'Covey', message, detail,
      buttons: [action, text('稍后', 'Later')], defaultId: 0, cancelId: 1, noLink: true });
    return response === 0;
  };
  if (status === 'available' || status === 'error') {
    if (await ask(text('发现 Covey {version}', 'Covey {version} is available'), text('下载更新', 'Download Update'))) void updates.download();
    return;
  }
  if (status !== 'ready') {
    await show({ type: 'info', title: 'Covey', message: text('正在下载 Covey {version}', 'Downloading Covey {version}') });
    return;
  }
  const work = runningWork();
  const detail = work.tasks > 0 || work.commands ? text('仍有任务或命令在运行，重启会停止它们。', 'Tasks or commands are still running. Restarting stops them.') : undefined;
  if (await ask(text('Covey {version} 已下载', 'Covey {version} is ready to install'), text('重启并更新', 'Restart to Update'), detail)) void updates.install({ force: true });
}

/**
 * 安装自定义应用菜单，替掉 Electron 默认菜单。
 *
 * 目的：禁止 ⌘R / Ctrl+R「重新载入页面」。默认菜单的视图项里有 reload
 * （⌘R/Ctrl+R）和 forceReload（⇧⌘R/Ctrl+Shift+R），误按会把整个应用重刷，
 * 打断正在跑的任务。macOS 下菜单快捷键在原生层就被消费，渲染层或
 * before-input-event 都拦不住，只能从菜单模板上把这两个 role 去掉。
 * 其余标准快捷键（⌘Q 退出、⌘C/⌘V 剪贴板、⌘W 关窗、⌘M 最小化）全部保留。
 */
let menuLanguage = null;
let menuWorkspaceMode = 'corvo';
function installApplicationMenu(language = menuLanguage ?? systemLocale()) {
  menuLanguage = language;
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate({
    language, workspaceMode: menuWorkspaceMode, isMac: process.platform === 'darwin',
    send: action => {
      // 快捷提问在用键盘时，⌘N 在小窗口里新建；其余命令属于主窗口，先把它带出来。
      if (quickAsk.isFocused()) {
        if (action === 'new-task') quickAsk.newQuestion();
        else { quickAsk.hide(); showMainWindow(() => sendMenuCommandWhenReady(action)); }
        return;
      }
      if (win && !win.isDestroyed()) win.webContents.send('app:menu-command', action);
    },
    checkUpdates: async () => {
      const result = await checkForUpdates();
      const selected = normalizeNativeLanguage(language);
      const zh = selected === 'zh';
      if (updates.getState()) { await showUpdateDialog(selected); return; }
      await dialog.showMessageBox(win, { type: result.status === 'error' ? 'warning' : 'info', title: 'Covey',
		message: result.status === 'up-to-date' ? (zh ? '当前已是最新版本' : nativeText(selected, 'Covey is up to date'))
		  : result.status === 'development' ? (zh ? '开发版本不检查更新' : nativeText(selected, 'Updates are disabled in development'))
		  : (zh ? '暂时无法检查更新' : nativeText(selected, 'Unable to check for updates')),
      });
    },
    openWebsite: () => openSafeExternal('https://cogniticteam.com'),
    openDownloads: () => openSafeExternal(OFFICIAL_DOWNLOAD_URL),
    openLogs: () => shell.openPath(app.getPath('logs')),
    about: () => app.showAboutPanel(),
  })));
}

ipcMain.on('app:language', (_event, language) => {
  notificationLanguage = interfaceLanguage = normalizeNativeLanguage(language);
  taskNotifier.setLanguage(notificationLanguage);
  quickAccess.setLanguage(notificationLanguage);
  power.setLanguage(notificationLanguage);
  installApplicationMenu(notificationLanguage);
});
ipcMain.on('app:workspace-mode', (_event, mode) => {
  const next = mode === 'covey' ? 'covey' : 'corvo';
  if (next === menuWorkspaceMode) return;
  menuWorkspaceMode = next;
  installApplicationMenu();
});
app.setAboutPanelOptions({ applicationName: 'Covey', applicationVersion: app.getVersion() });

// 中国大陆暂停服务时，自带密钥的模型和定时任务不经过账号服务，由这里停下；查看对话不受影响（见 region-access.js）。
let regionAccess = null;
function startRegionAccess(token) {
  const access = createRegionAccess({
    origins: () => [DEFAULT_TORA_SERVICE, coveyService.origin], token, fetcher: (url, init) => net.fetch(url, init),
    onChange: restricted => setDesktopAccessBlocked('region', restricted ? notificationLanguage === 'zh' ? 'Covey 暂不向中国大陆提供服务' : nativeText(notificationLanguage, 'Covey isn’t available in mainland China') : ''),
  });
  setInterval(() => void access.check(), REGION_CHECK_MS).unref();
  app.on('browser-window-focus', () => access.focused());
  powerMonitor.on('resume', () => void access.check());
  return access;
}

async function createWindow() {
  await initializeUIUpdates();
  await uiController?.bootstrap();
  notificationLanguage = normalizeNativeLanguage(systemLocale());
  taskNotifier.setLanguage(notificationLanguage);
  installApplicationMenu(notificationLanguage);
  scheduleUpdateChecks();
  setDesktopAccessBlocked('account', ACCOUNT_CHECKING);

  // Windows：设置 AppUserModelID，否则任务栏/通知归属到 electron.exe，
  // 图标和「固定到任务栏」都不会按 Covey 处理。
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.cocode.desktop');
  }

  // macOS Dock 图标：开发模式（electron .）下 Electron 默认图标会被这个覆盖；
  // 打包后由安装器里的 icon.icns 决定，这里再设一次也无妨（所见即所得）。
  if (process.platform === 'darwin' && app.dock) {
    try { app.dock.setIcon(join(__dirname, 'assets', 'icon.png')); } catch { /* 图标缺失不阻塞启动 */ }
  }

  // 在本地端口启动 ASAPI 服务（含静态前端托管）。
  // 固定端口（默认 3210）保留按 origin 存储的主题和浏览器设置。
  // 地区同意记录由主进程存储，不依赖端口。
  // 3210 被占用（比如浏览器直连着 dev 服务）时退回随机端口，保证能启动。
  if (!localServer) {
    try {
      localServer = await startASAPIServer({ port: 3210, accessToken: localAccessToken, desktopMemory: true, desktopPlugins, desktopHarness: true, uiResources:()=>uiUpdater?.resources() });
    } catch (e) {
      if (e?.code !== 'EADDRINUSE') throw e;
      localServer = await startASAPIServer({ port: 0, accessToken: localAccessToken, desktopMemory: true, desktopPlugins, desktopHarness: true, uiResources:()=>uiUpdater?.resources() });
    }
  }
  const { port } = localServer.address();
  serverUrl = `http://127.0.0.1:${port}`;

  // 首选上次上报过的主题（用户固定的），没有缓存才跟系统。
  const initialDark = readCachedDark() ?? nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: coveyService.edition === 'china' ? 'Covey 中国版' : 'Covey',
    // Windows/Linux 任务栏与窗口图标（macOS 走下面的 app.dock.setIcon）。
    // Windows 正式格式是 .ico（多尺寸内嵌），Linux 用 PNG。
    icon: process.platform === 'win32'
      ? join(__dirname, 'assets', 'icon.ico')
      : join(__dirname, 'assets', 'icon.png'),
    backgroundColor: winBackgroundFor(initialDark),
    // macOS 普通窗口隐藏系统标题栏，原生窗口按钮留在侧栏标题区。
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 18 } }
      : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 隐藏或最小化时允许 Chromium 节流；模型生成和工具任务由主进程/core 继续运行。
      backgroundThrottling: true,
      // 禁用 DevTools：屏蔽 F12 / Cmd+Opt+I / Ctrl+Shift+I 等快捷键，
      // 同时让 webContents.openDevTools() 调用失效（发布形态要求）。
      devTools: false,
      preload: join(__dirname, 'preload.cjs'),
      ...(storageEdition ? { partition: 'persist:tora-' + storageEdition } : {}),
      // 内置浏览器（右侧「浏览器」面板）需要 <webview>。注意这**只**给宿主页面
      // 开了"能创建 webview 元素"的权限；webview 自身的能力在下面的
      // will-attach-webview 里被显式收窄（无 preload、无 Node）。
      webviewTag: true
    }
  });

  // 窗口状态桥：渲染层据此决定 Covey 标题是否给红绿灯让位
  const windowIpc = createWindowIpc(ipcMain);
  windowIpc.on('account:service', (event) => { event.returnValue = coveyService; });
  windowIpc.on('win:is-maximized', (e) => { e.returnValue = win.isMaximized(); });
  windowIpc.on('win:is-fullscreen', (e) => { e.returnValue = win.isFullScreen(); });
  const updateTitlebarState = () => {
    const fullscreen = win.isFullScreen();
    const expanded = win.isMaximized() || fullscreen;
    if (process.platform === 'darwin' && !fullscreen) {
      // 全屏时由系统接管按钮，避免重绘原生按钮造成额外标题栏占位。
      win.setWindowButtonPosition({ x: 16, y: 18 });
      win.setWindowButtonVisibility(true);
    }
    win.webContents.send('win:maximized-changed', expanded);
  };
  for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(event, updateTitlebarState);
  }
  win.webContents.on('did-finish-load', updateTitlebarState);

  // 深浅色桥：渲染层主题就绪/变化时上报实际深浅，同步窗口原生背景（加载页底色）。
  // 同时持久化进 theme-cache.json，下次启动建窗直接用它（用户固定主题零偏差）。
  // 系统主题运行时切换也跟随 —— 但渲染层已上报过（用户固定了主题）则以渲染层为准。
  windowIpc.on('win:set-background', (_e, isDark) => {
    reportedDark = Boolean(isDark);
    win?.setBackgroundColor(winBackgroundFor(reportedDark));
    try { writeFileSync(THEME_CACHE_FILE(), JSON.stringify({ dark: reportedDark })); } catch { /* 只影响下次启动的初值，失败可忽略 */ }
  });
  const updateNativeBackground = () => {
    win?.setBackgroundColor(winBackgroundFor(reportedDark ?? nativeTheme.shouldUseDarkColors));
  };
  nativeTheme.on('updated', updateNativeBackground);


  // 系统文件夹选择器（macOS NSOpenPanel / Windows IFileOpenDialog / Linux zenity）
  // 替代前端自定义目录浏览器：用户在原生对话框里选目录，无需翻页 + 上传 baseURL 后端代理
  windowIpc.handle('dialog:open-folder', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: notificationLanguage === 'zh' ? '选择文件夹' : nativeText(notificationLanguage, 'Choose a folder'),
      defaultPath: app.getPath('home'),
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return r.filePaths[0];
  });

  // ---------------------------------------------------------------- 语音识别
  // 语音转文字：DeepSeek（经 Covey 服务端），失败回退智谱 GLM-ASR；无需本地模型。
  // 双通道：用户自配 Key 时直连；无 Key 时用登录 token 走免费 Covey ASR。
  // getSecure 在下方凭证存储块定义（函数提升）。
  windowIpc.handle('voice:status', () => voiceStatus({ token: getSecure('token') }));
  windowIpc.handle('voice:transcribe', (_e, samples) => transcribeSamples(samples, { token: getSecure('token'), origin: coveyService.origin, onFallback: (error) => console.warn('[voice] DeepSeek 不可用，回退智谱：', error.message) }));

  // ---------------------------------------------------------------- 提示词优化
  // DeepSeek deepseek-flash 改写输入框草稿（Key 从环境变量 DEEPSEEK_API_KEY
  // 或 ~/.tora/.env 读取，不入库不进包；渲染层直连会被 CORS 拦截，故走主进程代理）。
  windowIpc.handle('prompt-optimizer:run', (_e, text) => optimizePrompt(text));

  // ---------------------------------------------------------------- 凭证安全存储
  // 登录令牌/邮箱/用户名用 safeStorage（macOS Keychain / Windows DPAPI /
  // Linux libsecret）加密后存到 userData 下的 JSON，替代明文 localStorage。
  // XSS 也无法读到密文。safeStorage 不可用时降级明文（dev/无密钥环环境）。
  const AUTH_FILE = join(app.getPath('userData'), storageEdition ? 'auth-storage-' + storageEdition + '.json' : 'auth-storage.json');
  const readAuthStore = () => { try { return existsSync(AUTH_FILE) ? JSON.parse(readFileSync(AUTH_FILE, 'utf8')) : {}; } catch { return {}; } };
  const writeAuthStore = (obj) => writeFileSync(AUTH_FILE, JSON.stringify(obj));
  let authCommitFence=0,activeAuthCommit=null;
  const authOperationId=id=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id);
  const authCommitSender=event=>isMainWindowSender(event)&&event.senderFrame===win.webContents.mainFrame;
  function getSecure(key) {
    const enc = readAuthStore()[key];
    if (!enc) return null;
    if (safeStorage.isEncryptionAvailable()) {
      try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
    }
    return enc; // 降级明文（无密钥环）
  }
  readIdentity = getSecure;
  function storeSecure(key, val) {
    const obj = readAuthStore();
    if (val == null) delete obj[key];
    else if (safeStorage.isEncryptionAvailable()) obj[key] = safeStorage.encryptString(val).toString('base64');
    else obj[key] = val;
    writeAuthStore(obj);
  }
  function setSecure(key, val) {
    activeAuthCommit=null;authCommitFence++;
    if (key === 'token' && val == null) desktopPlugins?.stopMcp();
    storeSecure(key, val);
    if (key === 'token') {
      // Signing out locks the ChatGPT connection for this account; it does not delete it.
      codexAccount.tokenChanged(val ?? null);
      quickAsk.dispose();
      void refreshAccountAccess();
      void regionAccess?.check();
    }
  }
  // Which Covey account a sign-in token belongs to, so a restart restores its ChatGPT
  // connection before /auth/me answers. Holds a digest of the token, never the token.
  codexAccount ??= createCodexAccountLink({
    setOwner: value => setCodexOwner(value),
    readCache: () => { const value = getSecure('codexOwner'); return value ? JSON.parse(value) : null; },
    writeCache: value => storeSecure('codexOwner', value ? JSON.stringify(value) : null),
  });
  // Without the system's encrypted storage a key on disk would protect nothing, so requests stay unsigned.
  const encrypts = safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  requestSigner ??= createRequestSigner({
    origin: coveyService.origin, fetcher: (url, init) => net.fetch(url, init),
    ...(encrypts ? { read: () => getSecure('deviceKey'), write: value => storeSecure('deviceKey', value) } : {}),
  });
  let pendingAccountCheck = null;
  function refreshAccountAccess() {
    const token = getSecure('token');
    void requestSigner.enroll(token);
    if (!token) { closeTemporarySessions(); setDesktopAccessBlocked('account', '请先登录 Covey'); return { status: 'expired' }; }
    if (pendingAccountCheck?.token === token) return pendingAccountCheck.promise;
    const promise = verifyAccountAccess(token).finally(() => {
      if (pendingAccountCheck?.promise === promise) pendingAccountCheck = null;
    });
    pendingAccountCheck = { token, promise };
    return promise;
  }
  async function verifyAccountAccess(token) {
    try {
      const response = await signedFetch((url, init) => net.fetch(url, init))(coveyService.origin + '/auth/me', {
        redirect: 'error',
        // * names no language, so the system's does not replace the chosen one.
        headers: { authorization: `Bearer ${token}`, 'accept-language': interfaceLanguage ?? '*' }, signal: AbortSignal.timeout(10000),
      });
      if (token !== getSecure('token')) return { status: 'stale' };
      if (response.status === 401 && response.headers.get('content-type')?.includes('application/json')) {
        codexAccount.unverified(token);
        setDesktopAccessBlocked('account', '登录已过期'); return { status: 'expired' };
      }
      if (!response.ok) { codexAccount.unverified(token); return { status: 'unavailable' }; }
      const account = await response.json();
      if (token !== getSecure('token')) return { status: 'stale' };
      if (typeof account?.email !== 'string') { codexAccount.unverified(token); return { status: 'unavailable' }; }
      const owner = codexOwnerFor(coveyService.origin, account.id);
      if (owner) codexAccount.verified(token, owner); else codexAccount.unverified(token);
      setDesktopAccessBlocked('account', account.banned ? account.banReason || '账户已被封禁' : '');
      return { status: account.banned ? 'banned' : 'ok' };
    } catch { codexAccount.unverified(token); return { status: 'unavailable' }; /* 断网不覆盖已确认的限制状态。 */ }
  }
  refreshAccount = refreshAccountAccess;
  windowIpc.handle('account:refresh', refreshAccountAccess);
  regionAccess ??= startRegionAccess(() => getSecure('token'));
  void regionAccess.check();
  codexAccount.tokenChanged(getSecure('token'));
  void refreshAccountAccess();
  const KEYS = ['token', 'email', 'username'];
  for (const k of KEYS) {
    // get 同步（sendSync → returnValue）：前端与 localStorage.getItem 同步语义
    windowIpc.on(`auth:get-${k}`, (e) => { e.returnValue = getSecure(k); });
    // set/del 异步（invoke）：写文件不阻塞渲染层
    windowIpc.handle(`auth:set-${k}`, (_e, v) => setSecure(k, v));
    windowIpc.handle(`auth:del-${k}`, () => setSecure(k, null));
  }

  // These new IPCs accept only the main window's main frame, never a webview/iframe.
  windowIpc.on('auth:begin-profile',(event,id,expectedToken)=>{
    // Electron sends the first assignment to returnValue immediately.
    if(!authCommitSender(event)||!authOperationId(id)||
       (expectedToken!==null&&(typeof expectedToken!=='string'||expectedToken.length>4096))||
       getSecure('token')!==expectedToken){
      event.returnValue=null;
      return;
    }
    const fence=++authCommitFence;
    activeAuthCommit={id,fence,expectedToken};
    event.returnValue=fence;
  });
  windowIpc.on('auth:cancel-profile',(event,id,fence)=>{
    if(!authCommitSender(event)||!activeAuthCommit||activeAuthCommit.id!==id||activeAuthCommit.fence!==fence){
      event.returnValue=false;
      return;
    }
    activeAuthCommit=null;
    authCommitFence++;
    event.returnValue=true;
  });
  windowIpc.handle('auth:commit-profile',(event,id,fence,profile)=>{
    if(!authCommitSender(event)||!activeAuthCommit||activeAuthCommit.id!==id||activeAuthCommit.fence!==fence||authCommitFence!==fence)return false;
    const expectedToken=activeAuthCommit.expectedToken;
    if(getSecure('token')!==expectedToken||!profile||typeof profile!=='object')return false;
    const {token,email}=profile,username=profile.username??'';
    if(typeof token!=='string'||!token||token.length>4096||typeof email!=='string'||email.length>254||typeof username!=='string'||username.length>128||(email?!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email):!username.trim()))return false;
    const record=readAuthStore(),encrypted=safeStorage.isEncryptionAvailable();
    for(const [key,value] of Object.entries({token,email,username}))record[key]=encrypted?safeStorage.encryptString(value).toString('base64'):value;
    // No await between CAS and this one complete-record write: cancellation/new login
    // is ordered before or after this persistence linearization point, never mid-profile.
    writeAuthStore(record);
    activeAuthCommit=null;authCommitFence++;
    if(token!==expectedToken){quickAsk.dispose();codexAccount.tokenChanged(token);void refreshAccountAccess();void regionAccess?.check();}
    return true;
  });

  windowIpc.handle('desktop-plugins:request', async (event, action, ...args) => {
    const token = authCommitSender(event) ? getSecure('token') : null;
    const allowed = () => token && authCommitSender(event) && isAppUrl(event.senderFrame.url, serverUrl)
      && getSecure('token') === token && !desktopAccessBlockReason();
    if (!allowed()) return { ok: false, code: 'unavailable' };
    try {
      let value;
      switch (action) {
        case 'list': value = desktopPlugins.list(); break;
        case 'contributions': value = desktopPlugins.contributions(); break;
        case 'preview': value = await desktopPlugins.preview(args[0]); break;
        case 'previewDirectory': {
          const selection = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
          if (selection.canceled || !selection.filePaths[0]) return { ok: false, code: 'cancelled' };
          if (!allowed()) return { ok: false, code: 'unavailable' };
          const directory = selection.filePaths[0];
          const manifest = join(directory, 'tora.plugin.json');
          let content;
          try {
            const stat = lstatSync(manifest);
            if (!stat.isFile() || stat.size > 256 * 1024) throw new Error();
            content = readFileSync(manifest, 'utf8');
          } catch { throw new DesktopPluginError('missingPackageManifest'); }
          value = await desktopPlugins.preview({ type: 'file', content, label: basename(directory), expectedId: args[0] });
          break;
        }
        case 'indexes': value = desktopPlugins.indexes.list(); break;
        case 'addIndex': value = await desktopPlugins.indexes.add(args[0], allowed); break;
        case 'catalog': value = await desktopPlugins.indexes.catalog(args[0]); break;
        case 'removeIndex': desktopPlugins.indexes.remove(args[0]); break;
        case 'connectGithub': {
          try { value = await desktopMcpWorkshop.connectGithub(args[0], allowed); }
          catch { throw new DesktopPluginError('githubAuthFailed'); }
          break;
        }
        case 'disconnectGithub': desktopMcpWorkshop.disconnectGithub(); break;
        case 'install': value = desktopPlugins.install(args[0]); break;
        case 'remove': desktopPlugins.remove(args[0], args[1]); break;
        case 'enable': {
          const [id, revision, enabled] = args;
          const plugin = desktopPlugins.inspect(id, revision);
          if (enabled === true && !plugin.enabled && plugin.mcpServers.length) {
            const zh = notificationLanguage === 'zh';
            const commands = plugin.mcpServers.map(server => {
              const command = JSON.stringify([server.command, ...server.args]);
              return command.length > 420 ? `${command.slice(0, 420)}…` : command;
            }).join('\n');
            const { response } = await dialog.showMessageBox(win, {
              type: 'warning', title: 'Covey',
              message: zh ? '启用包含 MCP 的插件？' : nativeText(notificationLanguage, 'Enable a plugin with MCP servers?'),
              detail: `${plugin.name}\n\n${zh
                ? '工作对话会启动插件声明的本机程序。完整命令可在插件详情查看。'
                : nativeText(notificationLanguage, 'Work conversations will launch the local programs listed in the plugin details.')}\n\n${commands}`,
              buttons: zh ? ['取消', '启用'] : [nativeText(notificationLanguage, 'Cancel'), nativeText(notificationLanguage, 'Enable')], defaultId: 0, cancelId: 0, noLink: true,
            });
            if (response !== 1) return { ok: false, code: 'cancelled' };
            if (!allowed()) return { ok: false, code: 'unavailable' };
          }
          value = desktopPlugins.setEnabled(id, revision, enabled);
          break;
        }
        default: return { ok: false, code: 'invalidRequest' };
      }
      return allowed() ? { ok: true, value } : { ok: false, code: 'unavailable' };
    } catch (error) {
      if (error instanceof DesktopPluginError) return { ok: false, code: error.code };
      return { ok: false, code: 'unexpected' };
    }
  });

  // 权限白名单：只放行麦克风/通知/全屏/指针锁/剪贴板写；其余（剪贴板读、
  // HID、USB、openExternal、摄像头等）一律拒绝，防止嵌入网页借宿主权限越权。
  // clipboard-sanitized-write 必须放行：设置了 PermissionCheckHandler 后，
  // navigator.clipboard.writeText 会走该权限检查（见 electron#31319），
  // 拒绝它会让消息气泡的「复制」按钮无声失败。只放「写」，读剪贴板
  // （clipboard-read）仍被拒，不破坏防越权初衷。
  // 旧版对非 macOS 的任意 permission 直接 callback(true)，等于裸奔。
  const ALLOWED_PERMISSIONS = new Set([
    'media',
    'notifications',
    'pointerLock',
    'fullscreen',
    'clipboard-sanitized-write',
  ]);
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' && process.platform === 'darwin') {
      systemPreferences.askForMediaAccess('microphone').then(callback);
      return;
    }
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  // 同步校验：已授权权限的运行时查询也走白名单
  win.webContents.session.setPermissionCheckHandler((_wc, permission) =>
    ALLOWED_PERMISSIONS.has(permission)
  );

  attachLocalAccess(win.webContents, serverUrl, localAccessToken, { origin: coveyService.origin, headerFor: (...args) => requestSigner?.headerFor(...args) ?? {} }, id => quickAsk.trusts(id));

  // CSP 纵深防御：connect-src 只允许同源 + auth worker 域名；object-src 禁用。
  // 即使渲染层发生 XSS，token 与数据也 fetch 不出到任意第三方域名。
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    // 只给自家 origin 注入 CSP；onHeadersReceived 覆盖所有响应，第三方文档保持原样。
    if (!serverUrl || !details.url.startsWith(serverUrl)) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; " +
          "script-src 'self'; " +
          "style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob: https:; " +
          `connect-src 'self' ${coveyService.origin} ${coveyService.origin.replace('https:', 'wss:')}; ` +
          "media-src 'self' blob:; " +
          "font-src 'self' data:; " +
          "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; " +
          "frame-src 'none';",
        ],
      },
    });
  });

  // 内置浏览器的安全收窄：<webview> 只用来显示网页，不需要任何 Node 能力。
  // 不写这一条的话，webview 会继承宿主的一些默认值，等于凭空多一个攻击面。
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (preparePreviewWebview(event, webPreferences, params)) return;
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    // 内置浏览器的 <webview> 同样禁 DevTools（右键「检查」/ inspect 属性入口）
    webPreferences.devTools = false;
    const src = params.src || '';
    if (src && src !== 'about:blank' && !/^https?:/i.test(src)) event.preventDefault();
  });

  // 不让主窗口被页面或 XSS 导航到外站；外链交给系统浏览器，内部弹窗也不新开
  // 带 Electron 能力的窗口。字符串 startsWith 会误把 127.0.0.1:3210.evil 当站内，
  // 因而必须按 URL origin 比较。
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, serverUrl)) return;
    event.preventDefault();
    void openSafeExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAppUrl(url, serverUrl)) void openSafeExternal(url);
    return { action: 'deny' };
  });

  // Register cleanup before loading: the user may close the window mid-load.
  const createdWindow = win;
  win.on('focus', () => taskNotifier.windowFocused());
  win.on('closed', () => {
    taskNotifier.setVisibleSession(null);
    // 临时对话只在打开着的窗口里存在。
    closeTemporarySessions();
    uiController?.close();
    windowIpc.dispose();
    nativeTheme.removeListener('updated', updateNativeBackground);
    win = null;
    // 没有托盘图标时，关掉主窗口就是退出；藏着的小窗口不能让 Covey 留在后台。
    if (process.platform !== 'darwin' && !quickAccess.keepsRunningWithoutWindows()) quickAsk.dispose();
    // 驱动持有 win 引用；窗口没了必须摘掉，否则工具会对着一个销毁的
    // webContents 调 executeJavaScript（报错信息还很难懂）。
    clearBrowserDriver();
    // 语音识别已改为云端 GLM-ASR（voice.js 无本地识别器），原
    // disposeVoiceRecognizer() 随 sherpa-onnx 一起移除，此处无需释放。
  });
  // preload 在 React 执行前写入当前 origin，无需整页刷新和重复初始化。
  try { await createdWindow.loadURL(serverUrl + '/'); }
  catch (error) { if (win === createdWindow) throw error; }
  if (win !== createdWindow) return;

  // 仅供本地签名构建验收：无需账户或管理消息，不会在正常启动时弹出通知。
  if (process.argv.includes('--tora-notification-self-test')) {
    void showNativeMessageNotification().then(result => console.log('[notifications] Self-test:', result.status));
  }
  attachBrowserDriver(win);
  scheduleUpdateChecks();
  scheduleUIUpdates();
}

function ensureWindow() {
  if (win) return Promise.resolve();
  if (!windowCreation) windowCreation = createWindow().finally(() => { windowCreation = null; });
  return windowCreation;
}

/**
 * 把 Browser 工具接到渲染层的内置浏览器上。
 *
 * 链路是两跳：主进程 → `executeJavaScript` 调渲染层的 `window.__toraBrowser` →
 * 面板里的 `<webview>`。之所以不把浏览器做成主进程的 WebContentsView：面板是
 * HTML 布局的一部分（可拖拽、可上下堆叠），让浏览器跟着 React 树走最省事，代价
 * 是中间多一跳转发。
 *
 * 面板没打开时渲染层里没有这个桥，所以先派发事件请前端把面板打开，再轮询等它注册。
 * 这段等待必须有超时 —— 否则工具会永久挂住，而模型只会看到"卡住了"。
 */
function attachBrowserDriver(win) {
  const call = (action, params) =>
    win.webContents.executeJavaScript(
      `(window.__toraBrowser
         ? window.__toraBrowser.call(${JSON.stringify(action)}, ${JSON.stringify(params || {})})
         : Promise.reject(new Error('__NO_BRIDGE__')))`,
      true
    );

  setBrowserDriver(async (action, params) => {
    try {
      return await call(action, params);
    } catch (e) {
      if (!String(e?.message || e).includes('__NO_BRIDGE__')) throw e;
    }

    // 面板还没开：请前端把它打开
    await win.webContents.executeJavaScript(
      `window.dispatchEvent(new CustomEvent('tora:open-panel', { detail: 'browser' }));true`,
      true
    );

    const deadline = Date.now() + 8000;
    let lastErr = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
      if (win.isDestroyed()) throw new Error('窗口已关闭');
      try {
        return await call(action, params);
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`内置浏览器面板没能就绪${lastErr ? '：' + lastErr.message : ''}`);
  });
}

// 单实例
if (gotLock) {
  app.on('second-instance', (_event, argv) => {
    deliverPasskeyLink(passkeyLinkFromArgv(argv));
    // 窗口关掉后应用仍在后台运行（macOS，或开着托盘图标时），这里要重新建窗。
    // 还在启动时不用处理：启动流程自己会打开窗口。
    if (desktopStarted) showMainWindow();
  });
  // Windows/Linux: a link can also be what started the app.
  pendingPasskeyLink = passkeyLinkFromArgv(process.argv);
  ipcMain.on('passkey:take-pending', event => {
    event.returnValue = isMainWindowSender(event) ? pendingPasskeyLink : null;
    if (event.returnValue) pendingPasskeyLink = null;
  });
  // In-app passkey sheet (macOS release builds); the renderer falls back to the browser otherwise.
  ipcMain.on('passkey:native-available', event => {
    event.returnValue = isMainWindowSender(event) && nativePasskeysAvailable(app);
  });
  let nativePasskeyBusy = false;
  ipcMain.handle('passkey:native', async (event, purpose, options) => {
    if (!isMainWindowSender(event) || !nativePasskeysAvailable(app)) return { ok: false, error: { code: 'failed', message: 'unavailable' } };
    if (nativePasskeyBusy) return { ok: false, error: { code: 'failed', message: 'busy' } };
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) return { ok: false, error: { code: 'failed', message: 'no window' } };
    nativePasskeyBusy = true;
    try { return { ok: true, response: await runNativePasskey(owner, purpose, options) }; }
    catch (error) { return { ok: false, error: { code: String(error?.code || 'failed'), message: String(error?.message || ''), nativeCode: Number(error?.nativeCode) || 0 } }; }
    finally { nativePasskeyBusy = false; }
  });

  // webview 里的页面尝试弹新窗口（target="_blank"、window.open()）。
  // 前提：前端给 <webview> 开了 allowpopups，否则请求在 guest 渲染层就被
  // Chromium 拦掉，根本到不了这里。到达后一律 deny（不真的开系统窗口），
  // 把 url 转给渲染层，由内置浏览器开成一个新的标签页。
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview' || livePreview.adopt(contents)) return;
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url) && win && !win.isDestroyed()) {
        win.webContents.send('browser:popup', url);
      }
      return { action: 'deny' };
    });
  });

  app.whenReady().then(async () => {
    coveyService = app.isPackaged || process.env.TORA_REGIONAL_ROUTING === '1'
      ? await confirmRegionalStartup()
      : { edition: null, origin: DEFAULT_TORA_SERVICE };
    if (!coveyService) { app.quit(); return; }

    const [asapi, browser, web, transport, codex, voice, pluginRuntime, mcpHttp, mcpWorkshop, computerTool, webPreview, pageView, imageFit] = await Promise.all([
      import(pathToFileURL(join(coreRoot, 'src', 'asapi', 'server.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'browser.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'web.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'model-transport.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'codex-auth.js')).href),
      import('./voice.js'),
      import(pathToFileURL(join(coreRoot, 'src', 'asapi', 'desktop-plugins.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'mcp-http.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'mcp-workshop.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'computer.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'web-preview.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'page-view.js')).href),
      import(pathToFileURL(join(coreRoot, 'src', 'tools', 'image-fit.js')).href),
    ]);
    isPreviewServer = webPreview.isPreviewServer;
    if (asapi.interruptRun) interruptRun = asapi.interruptRun;
    if (asapi.closeTemporarySessions) closeTemporarySessions = asapi.closeTemporarySessions;
    if (asapi.describeSession) describeSession = asapi.describeSession;
    computerTool.setComputerFeedback?.(computerOverlay.handle);
    if (process.platform === 'darwin' && helperBuildId(computerHelperApp.source)) {
      try {
        const { createComputerHelper } = await import(pathToFileURL(join(coreRoot, 'src', 'tools', 'computer-helper.js')).href);
        computerHelperClient = createComputerHelper({ appPath: computerHelperApp.appPath, prepare: computerHelperApp.prepare, dir: join(app.getPath('userData'), 'computer-use'), log: console });
        computerTool.setComputerHelper?.(computerHelperClient);
        computerTool.setComputerPermissionHandler?.(waitForComputerAccess);
      } catch (error) {
        console.warn('[computer-helper] not available:', error?.message || error);
      }
    }
    ({ startASAPIServer, setDesktopAccessBlocked, acquireUIUpdateLock, accessBlockReason: desktopAccessBlockReason } = asapi);
    asapi.setHost?.({ online: () => net.isOnline() }); // 没有网络时，到点的定时任务等连上再运行
    asapi.onRunAttention?.(notice => { if (!notice.quiet && (notice.kind === 'resolved' || !quickAsk.isShowing(notice.sessionId))) taskNotifier.handle(notice); power.attention(notice); });
    asapi.onRunActivity?.(ids => power.setActiveRuns(ids));
    if (asapi.activeRuns) activeRunCount = () => asapi.activeRuns().length;
    if (asapi.terminalCommandRunning) terminalCommandRunning = asapi.terminalCommandRunning;
    if (asapi.closeTerminals) closeTerminals = asapi.closeTerminals;
    if (asapi.stopAllJobs) ({ backgroundRunning, stopAllJobs: stopBackground } = asapi);
    void power.checkLeftover();
    ({ DesktopPluginError } = pluginRuntime);
    desktopPlugins = pluginRuntime.createDesktopPluginRegistry({ fetcher: (url, init) => net.fetch(url, init) });
    desktopMcpWorkshop = mcpWorkshop;
    mcpHttp.setMcpHttpFetcher((url, init) => net.fetch(url, { ...init, credentials: 'omit', bypassCustomProtocolHandlers: true }));
    ({ clearBrowserDriver, setBrowserDriver } = browser);
    ({ setCodexOwner } = codex);
    ({ voiceStatus, transcribeSamples } = voice);
    // OAuth secrets never cross the renderer bridge. Without OS encryption they stay in memory.
    if (safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text') {
      codex.setCodexStorage({
        encrypt: text => safeStorage.encryptString(text).toString('base64'),
        decrypt: text => safeStorage.decryptString(Buffer.from(text, 'base64')),
      });
    }
    // 模型生成与命名使用和登录相同的网络栈，保留流式响应及取消信号。
    // 不附带浏览器 Cookie；鉴权仅来自请求中显式设置的 API Key。
    transport.setModelFetcher(signedFetch((url, init) => net.fetch(url, {
      ...init, credentials: 'omit', bypassCustomProtocolHandlers: true,
    })));
    // core 里少数直接用 fetch 访问账号服务的地方（例如读取额度）。其他地址原样通过。
    globalThis.fetch = signedFetch(globalThis.fetch);
    // WebFetch 使用 Chromium 网络栈以继承系统代理；Node fetch 不会。WebSearch 走上面的模型请求器，带账号签名。
    // URL 与逐跳 DNS 安全校验仍由 core/src/tools/web.js 在请求前执行。
    // 不带内置浏览器的登录 Cookie，避免模型的网页读取继承用户会话。
    web.setWebFetcher((url, init) => net.fetch(url, {
      ...init, credentials: 'omit', bypassCustomProtocolHandlers: true,
    }));
    // 以图搜图：大图先缩到长边 2048 像素再上传，省流量，也避免超出服务端上限。
    web.setSearchImagePreparer(bytes => {
      const picture = nativeImage.createFromBuffer(bytes);
      const { width, height } = picture.getSize();
      const longest = Math.max(width, height);
      if (!longest || (longest <= 2048 && bytes.length <= 2 * 1024 * 1024)) return bytes;
      const scale = Math.min(1, 2048 / longest);
      return picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }).toJPEG(88);
    });
    // 模型查看自己做的网页：后台离屏绘制，不出现窗口（见 page-view.js）。
    pageView.setPageRenderer(createPageRenderer({ BrowserWindow, session }));
    imageFit.setImageResizer((bytes, side) => {
      const picture = nativeImage.createFromBuffer(bytes), { width, height } = picture.getSize();
      const scale = Math.min(1, side / Math.max(width, height, 1));
      return width ? picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }).toJPEG(80) : null;
    });
    desktopStarted = true;
    quickAccess.setLanguage(normalizeNativeLanguage(systemLocale()));
    quickAccess.start();
    return ensureWindow();
  }).catch(error => {
    console.error('[startup]', error);
    app.quit();
  });
  // 开着托盘图标时（Windows / Linux）关窗口不退出，从托盘或快捷键再打开。
  app.on('window-all-closed', () => process.platform !== 'darwin' && !quickAccess.keepsRunningWithoutWindows() && app.quit());
  app.on('before-quit', event => {
    const stopping = stopOpenReplies();
    if (!stopping) return;
    repliesStopped = true;
    event.preventDefault();
    stopping.finally(() => app.quit());
  });
  app.on('will-quit', () => { closeTerminals(); stopBackground(); quickAccess.stop(); quickAsk.dispose(); power.stop(); computerOverlay.dispose(); permissionGuide.close(); computerHelperClient?.quitIfRunning(); });
  app.on('activate', () => { if (desktopStarted && !win) void ensureWindow().catch(error => console.error('[window]', error)); });
}
