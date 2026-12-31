// Bridge of the quick ask window. The page shares the main window's session, so theme, language and chosen model are the
// saved ones; sign-in is read-only here, and everything the main window can do beyond asking is left out.
const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && window.location.protocol === 'http:' && window.location.hostname === '127.0.0.1') {
	localStorage.setItem('server_url', window.location.origin);
	localStorage.setItem('username', 'tora');
}

const context = ipcRenderer.sendSync('quick-ask:context') || {};
const identity = key => ipcRenderer.sendSync('quick-ask:identity', key);
const listen = channel => cb => {
	const handler = (_event, value) => cb(value);
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('toraWindow', {
	platform: process.platform,
	getSystemLocale: () => context.locale,
	getAccountService: () => context.service,
	reportTheme: dark => ipcRenderer.send('quick-ask:theme', Boolean(dark)),
});

contextBridge.exposeInMainWorld('toraAuth', {
	getToken: () => identity('token'),
	getEmail: () => identity('email'),
	getUsername: () => identity('username'),
});

contextBridge.exposeInMainWorld('coveyQuickAsk', {
	offers: { selection: context.offers?.selection === true, screenshot: context.offers?.screenshot === true },
	ready: () => ipcRenderer.send('quick-ask:ready'),
	resize: height => ipcRenderer.send('quick-ask:resize', Number(height)),
	hide: () => ipcRenderer.send('quick-ask:hide'),
	/** Whether a question can be asked now: { status: 'ready' | 'signed-out' | 'offline' | 'blocked', reason? }. */
	check: () => ipcRenderer.invoke('quick-ask:check'),
	/** The conversation on screen, so its notifications can wait while it is looked at. */
	report: value => ipcRenderer.send('quick-ask:conversation', { sessionId: value?.sessionId ?? null, busy: value?.busy === true }),
	/** Opens the main window, on this conversation if there is one. */
	openCovey: target => ipcRenderer.send('quick-ask:open-covey', target ? { sessionId: String(target.sessionId), agentId: String(target.agentId) } : null),
	selection: () => ipcRenderer.invoke('quick-ask:selection'),
	screenshot: () => ipcRenderer.invoke('quick-ask:screenshot'),
	openPermission: id => ipcRenderer.send('quick-ask:permission', String(id)),
	onShown: listen('quick-ask:shown'),
	onNew: listen('quick-ask:new'),
});
