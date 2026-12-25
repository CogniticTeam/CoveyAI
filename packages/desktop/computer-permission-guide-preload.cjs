// 电脑控制权限引导小窗的预加载：只暴露收状态、几个固定按钮、内容高度和拖图标。
const { contextBridge, ipcRenderer } = require('electron');

const ACTIONS = new Set(['open-settings', 'restart', 'copy-path', 'reveal', 'later', 'close']);

contextBridge.exposeInMainWorld('coveyGuide', {
	onState: (cb) => {
		const handler = (_event, state) => cb(state);
		ipcRenderer.on('permission-guide:state', handler);
		return () => ipcRenderer.removeListener('permission-guide:state', handler);
	},
	act: (type) => (ACTIONS.has(type) ? ipcRenderer.invoke('permission-guide:act', { type }) : Promise.resolve(null)),
	resize: (height) => ipcRenderer.send('permission-guide:size', Number(height)),
	startDrag: () => ipcRenderer.send('permission-guide:drag'),
});
