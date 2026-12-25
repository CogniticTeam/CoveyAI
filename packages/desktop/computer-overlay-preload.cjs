// 电脑控制覆盖层的预加载：只暴露收事件、切换鼠标穿透和「停止」三件事。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('coveyOverlay', {
	onEvent: (cb) => {
		const handler = (_event, message) => cb(message);
		ipcRenderer.on('computer-overlay:event', handler);
		return () => ipcRenderer.removeListener('computer-overlay:event', handler);
	},
	setInteractive: (value) => ipcRenderer.send('computer-overlay:interactive', value === true),
	stop: () => ipcRenderer.send('computer-overlay:stop'),
});
