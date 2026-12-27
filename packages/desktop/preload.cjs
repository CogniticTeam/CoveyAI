// 预加载桥：向渲染层暴露窗口状态（是否最大化），用于 Covey 标题动态让位红绿灯。
// sandbox 模式下 preload 仅可使用 electron 白名单模块（contextBridge/ipcRenderer）。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 隔离世界和页面共享同一 origin 的 localStorage。先完成连接初始化，
// 再运行页面模块，避免第一次挂载请求错误端口以及启动后整页 reload。
if (process.isMainFrame && window.location.protocol === 'http:' && window.location.hostname === '127.0.0.1') {
	localStorage.setItem('server_url', window.location.origin);
	localStorage.setItem('username', 'tora');
}

contextBridge.exposeInMainWorld('toraWindow', {
	platform: process.platform,
	hasNativeTitlebar: process.platform !== 'darwin',
	// 这个版本的本地服务支持深度研究，并能把报告存成 Word。界面可以单独更新，旧版应用没有这一项就不显示入口。
	deepResearch: true,
	// Electron 根据操作系统与应用语言设置解析的区域（如 zh-CN / en-US）。
	getSystemLocale: () => ipcRenderer.sendSync('app:get-system-locale'),
	// 付款页：在独立窗口或系统浏览器中打开；确认到账后收起并回到 Covey。
	payment: {
		open: (url) => ipcRenderer.invoke('payment:open', url),
		openInBrowser: (url) => ipcRenderer.invoke('payment:browser', url),
		finish: () => ipcRenderer.invoke('payment:finish'),
	},
	quitApp: () => ipcRenderer.send('app:quit'),
	// 同步查询当前是否最大化
	isMaximized: () => ipcRenderer.sendSync('win:is-maximized'),
	isFullScreen: () => ipcRenderer.sendSync('win:is-fullscreen'),
	// 订阅最大化状态变化（含全屏进入/退出）
	onMaximizeChange: (cb) => {
		const handler = (_event, value) => cb(value);
		ipcRenderer.on('win:maximized-changed', handler);
		return () => ipcRenderer.removeListener('win:maximized-changed', handler);
	},
	// 弹出系统文件夹选择对话框（macOS NSOpenPanel / Windows IFileOpenDialog）。
	// 返回用户选中的绝对路径；用户取消返回 null。浏览器环境无此 API，需调用方判空。
	openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),
	// 拖入或选择的文件在本机的绝对路径（Electron 32 起 File.path 已移除）；粘贴的截图没有路径，返回空串。
	getPathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
	// 上报当前实际深浅，同步窗口原生背景（加载页/首帧前那块底色）。
	reportTheme: (isDark) => ipcRenderer.send('win:set-background', Boolean(isDark)),
	// 更新检查由主进程完成：macOS / Windows 均使用 electron-updater 后台下载。
	// 渲染层无权访问更新源或直接执行安装。
	checkForUpdates: () => ipcRenderer.invoke('updates:check'),
	checkUIUpdates: () => ipcRenderer.invoke('ui-updates:check'),
	getUIUpdateState: () => ipcRenderer.sendSync('ui-updates:state'),
	onPrepareUIUpdate: cb => {
		const handler = (_event,nonce) => {
			Promise.resolve().then(()=>cb(nonce)).then(ready=>ipcRenderer.invoke('ui-updates:prepared',nonce,ready===true)).catch(()=>ipcRenderer.invoke('ui-updates:prepared',nonce,false));
		};
		ipcRenderer.on('ui-updates:prepare',handler);return ()=>ipcRenderer.removeListener('ui-updates:prepare',handler);
	},
	onResumeUIUpdate: cb => {
		const handler=(_event,nonce)=>cb(nonce);ipcRenderer.on('ui-updates:resume',handler);return ()=>ipcRenderer.removeListener('ui-updates:resume',handler);
	},
	uiUpdateReady: (version,nonce) => ipcRenderer.invoke('ui-updates:ready',version,nonce),
	uiUpdateFailed: version => ipcRenderer.invoke('ui-updates:failed',version),
	getAppVersion: () => ipcRenderer.sendSync('app:get-version'),
	getReleaseNotes: (version) => ipcRenderer.invoke('updates:release-notes', version),
	getInstalledReleaseNotes: () => ipcRenderer.invoke('updates:installed-notes'),
	acknowledgeReleaseNotes: (version) => ipcRenderer.invoke('updates:acknowledge-notes', version),
	openReleaseNotes: (version) => ipcRenderer.invoke('updates:open-release', version),
	getRequiredUpdate: () => ipcRenderer.sendSync('updates:state'),
	onRequiredUpdate: (cb) => {
		const handler = (_event, state) => cb(state);
		ipcRenderer.on('updates:required', handler);
		return () => ipcRenderer.removeListener('updates:required', handler);
	},
	updateAction: (action) => ipcRenderer.invoke('updates:action', action),
	getAccountService: () => ipcRenderer.sendSync('account:service'),
	refreshAccount: () => ipcRenderer.invoke('account:refresh'),
	reportLanguage: (language) => ipcRenderer.send('app:language', language),
	// Covey / Corvo 模式：原生菜单据此显示或隐藏「打开浏览器」。
	reportWorkspaceMode: (mode) => ipcRenderer.send('app:workspace-mode', mode),
	// 账户消息的系统通知：渲染层给出消息标题和正文，由主进程清理、截断后显示。
	notifyNewMessage: (message) => ipcRenderer.invoke('notifications:new-message', message && {
		title: String(message.title ?? '').slice(0, 200), body: String(message.body ?? '').slice(0, 4000),
	}),
	testMessageNotification: () => ipcRenderer.invoke('notifications:test'),
	onOpenMessagesFromNotification: (cb) => {
		const handler = () => cb();
		ipcRenderer.on('notifications:open-messages', handler);
		return () => ipcRenderer.removeListener('notifications:open-messages', handler);
	},
	// 任务通知：标题和正文由主进程从会话内容生成，渲染层只报开关和当前会话。
	setTaskNotificationsEnabled: (enabled) => ipcRenderer.send('notifications:task-prefs', { enabled: enabled !== false }),
	// 细分设置：{ enabled, kinds: { completed, failed, needs_action }, quietHours: { enabled, start, end, allowNeedsAction } }。
	setTaskNotificationPreferences: (prefs) => ipcRenderer.send('notifications:task-prefs', {
		enabled: prefs?.enabled !== false,
		kinds: prefs?.kinds && typeof prefs.kinds === 'object' ? { ...prefs.kinds } : undefined,
		quietHours: prefs?.quietHours && typeof prefs.quietHours === 'object' ? { ...prefs.quietHours } : undefined,
	}),
	reportVisibleSession: (sessionId) => ipcRenderer.send('notifications:visible-session', typeof sessionId === 'string' ? sessionId : null),
	takePendingTaskOpen: () => ipcRenderer.sendSync('notifications:take-pending-task'),
	onOpenTaskFromNotification: (cb) => {
		const handler = (_event, target) => cb(target);
		ipcRenderer.on('notifications:open-task', handler);
		return () => ipcRenderer.removeListener('notifications:open-task', handler);
	},
	// 系统权限：状态、请求、打开系统设置。只传权限 id。
	listPermissions: () => ipcRenderer.invoke('permissions:list'),
	requestPermission: (id) => ipcRenderer.invoke('permissions:request', String(id)),
	openPermissionSettings: (id) => ipcRenderer.invoke('permissions:open-settings', String(id)),
	// 随时唤起：全局快捷键与菜单栏 / 托盘图标的设置。返回 { settings, shortcutStatus, trayActive, platform, rejected? }。
	getQuickAccess: () => ipcRenderer.invoke('quick-access:get'),
	setQuickAccess: (patch) => ipcRenderer.invoke('quick-access:set', patch),
	// 电源：运行时禁止睡眠 / 合盖后继续。返回 { settings, platform, lidSupported, working, blocking, lid, onBattery }。
	getComputerOverlay: () => ipcRenderer.invoke('computer-overlay:get'),
	// 电脑控制的系统权限：状态（含正在等权限的对话）、打开引导、稍后再说。
	openComputerPermissionGuide: () => ipcRenderer.invoke('permission-guide:open'),
	getComputerAccess: (check) => ipcRenderer.invoke('computer-access:get', check === true),
	restartComputerAccess: () => ipcRenderer.invoke('computer-access:restart'),
	postponeComputerAccess: () => ipcRenderer.invoke('computer-access:postpone'),
	onComputerAccess: (cb) => {
		const handler = (_event, state) => cb(state);
		ipcRenderer.on('computer-access:state', handler);
		return () => ipcRenderer.removeListener('computer-access:state', handler);
	},
	setComputerOverlay: (patch) => ipcRenderer.invoke('computer-overlay:set', { enabled: patch?.enabled === true }),
	getPower: () => ipcRenderer.invoke('power:get'),
	setPower: (patch) => ipcRenderer.invoke('power:set', {
		...(typeof patch?.preventSleep === 'boolean' ? { preventSleep: patch.preventSleep } : {}),
		...(typeof patch?.lidClosed === 'boolean' ? { lidClosed: patch.lidClosed } : {}),
	}),
	restoreSystemSleep: () => ipcRenderer.invoke('power:restore-sleep'),
	onPowerChange: (cb) => {
		const handler = (_event, state) => cb(state);
		ipcRenderer.on('power:changed', handler);
		return () => ipcRenderer.removeListener('power:changed', handler);
	},
	// 导出单个对话（Markdown 或 PDF）：主进程弹保存框，返回 { status, name? }。
	exportConversation: (payload) => ipcRenderer.invoke('conversation:export', payload),
	// 对话里生成的 Office 文件：open / reveal / save-as，路径由主进程再次核对。
	officeFile: (action, path) => ipcRenderer.invoke('office-file:act', String(action), String(path)),
	onNotificationSound: (cb) => {
		const handler = (_event, sound) => cb(sound);
		ipcRenderer.on('notifications:play-sound', handler);
		return () => ipcRenderer.removeListener('notifications:play-sound', handler);
	},
	onMenuCommand: (cb) => {
		const handler = (_event, action) => cb(action);
		ipcRenderer.on('app:menu-command', handler);
		return () => ipcRenderer.removeListener('app:menu-command', handler);
	},
	// System passkey sheet over this window (macOS release builds). null when unavailable.
	passkeyNative: ipcRenderer.sendSync('passkey:native-available') ? {
		run: (purpose, options) => ipcRenderer.invoke('passkey:native', purpose, options),
	} : null,
	// covey://passkey?flow=…&code=… from the browser passkey page.
	onPasskeyReturn: (cb) => {
		const handler = (_event, link) => cb(link);
		ipcRenderer.on('passkey:return', handler);
		const pending = ipcRenderer.sendSync('passkey:take-pending');
		if (pending) queueMicrotask(() => cb(pending));
		return () => ipcRenderer.removeListener('passkey:return', handler);
	},
});

if (process.isMainFrame) {
	const request = (action, ...args) => ipcRenderer.invoke('desktop-plugins:request', action, ...args);
	contextBridge.exposeInMainWorld('toraPlugins', {
		list: () => request('list'),
		contributions: () => request('contributions'),
		preview: input => request('preview', input),
		previewDirectory: expectedId => request('previewDirectory', expectedId),
		indexes: () => request('indexes'),
		addIndex: url => request('addIndex', url),
		catalog: url => request('catalog', url),
		removeIndex: url => request('removeIndex', url),
		connectGithub: token => request('connectGithub', token),
		disconnectGithub: () => request('disconnectGithub'),
		install: reviewId => request('install', reviewId),
		setEnabled: (id, revision, enabled) => request('enable', id, revision, enabled),
		remove: (id, revision) => request('remove', id, revision),
	});
}

// 凭证安全存储桥：token/email/username 用 safeStorage 加密存主进程，
// 替代明文 localStorage。get 同步（与 localStorage.getItem 同步语义，减少前端改动），
// set/del 异步。浏览器环境（无 toraAuth）时前端 fallback 到 localStorage。
contextBridge.exposeInMainWorld('toraAuth', {
	getToken: () => ipcRenderer.sendSync('auth:get-token'),
	getEmail: () => ipcRenderer.sendSync('auth:get-email'),
	getUsername: () => ipcRenderer.sendSync('auth:get-username'),
	// Begin/cancel are synchronous fences; profile persistence remains a single async IPC.
	beginProfileCommit: (id, initialToken) => ipcRenderer.sendSync('auth:begin-profile', id, initialToken),
	cancelProfileCommit: (id, fence) => ipcRenderer.sendSync('auth:cancel-profile', id, fence),
	commitProfile: (id, fence, profile) => ipcRenderer.invoke('auth:commit-profile', id, fence, profile),
	setToken: (v) => ipcRenderer.invoke('auth:set-token', v),
	setEmail: (v) => ipcRenderer.invoke('auth:set-email', v),
	setUsername: (v) => ipcRenderer.invoke('auth:set-username', v),
	delToken: () => ipcRenderer.invoke('auth:del-token'),
	delEmail: () => ipcRenderer.invoke('auth:del-email'),
	delUsername: () => ipcRenderer.invoke('auth:del-username'),
});

// 内置浏览器桥：内置浏览器的 <webview> 里页面尝试弹新窗口（target="_blank"、
// window.open()）时，主进程统一拦截并把这个跳转请求转给渲染层，由前端开成新的
// 标签页。浏览器环境（非 Electron）无此桥，前端不订阅即可。
contextBridge.exposeInMainWorld('toraBrowserHost', {
	onPopup: (cb) => {
		ipcRenderer.on('browser:popup', (_event, url) => cb(url));
	},
});

// 实时预览桥：主进程登记一个版本的内容，返回只在预览专用会话里能打开的地址；
// 页面里点了外部链接或要下载文件时回传通知，由用户决定。
contextBridge.exposeInMainWorld('toraLivePreview', {
	prepare: (input) => ipcRenderer.invoke('live-preview:prepare', input),
	onNotice: (cb) => {
		const listener = (_event, notice) => cb(notice);
		ipcRenderer.on('live-preview:notice', listener);
		return () => ipcRenderer.removeListener('live-preview:notice', listener);
	},
});

// 语音识别桥（DeepSeek 云端转写，失败回退智谱）。
// 浏览器环境无此桥，前端需判 window.toraVoice 是否存在来决定语音入口是否可用。
contextBridge.exposeInMainWorld('toraVoice', {
	// 资源状态 { dir, installed, cloud } —— 云端方案 = 配好 Key 即 installed
	status: () => ipcRenderer.invoke('voice:status'),
// 转写 16kHz 单声道 Float32Array PCM → 文本
	transcribe: (samples) => ipcRenderer.invoke('voice:transcribe', samples),
});

// 提示词优化桥：主进程代理调用 DeepSeek（渲染层直连会被 CORS 拦截）。
// 浏览器环境（非 Electron）无此桥，前端据此隐藏优化按钮。
contextBridge.exposeInMainWorld('toraPromptOptimizer', {
	optimize: (text) => ipcRenderer.invoke('prompt-optimizer:run', text),
});

// System font family names only; main process validates the requesting frame.
contextBridge.exposeInMainWorld('toraFonts', {list: (refresh = false) => ipcRenderer.invoke('fonts:list', refresh === true)});
