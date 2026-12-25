// 由 test-update-electron.mjs、test-storage-identity-electron.mjs 通过 `electron -r` 预加载：让真实的 main.js 按打包版的路径运行，
// 但不碰用户的系统设置，也不把窗口弹到用户面前。只用于测试，不进安装包。
const { app, dialog } = require('electron');
Object.defineProperty(app, 'isPackaged', { get: () => true });
Object.defineProperty(process, 'resourcesPath', { value: process.env.COVEY_TEST_RESOURCES });
// 测试绝不弹系统对话框。
for (const name of ['showMessageBox', 'showErrorBox', 'showOpenDialog', 'showSaveDialog']) dialog[name] = async (...args) => { console.log('[test dialog]', name, JSON.stringify(args.at(-1))?.slice(0, 200)); return { response: 1, canceled: true }; };
app.setAsDefaultProtocolClient = () => true;
// 只记录日志文件夹，不在用户的 ~/Library/Logs 里建目录。
app.setAppLogsPath = path => { globalThis.__coveyLogsPath = path; };
app.setActivationPolicy?.('accessory');
app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.setOpacity(0); setImmediate(() => { if (!window.isDestroyed()) window.hide(); }); });
// Chromium 的请求由 --host-resolver-rules 转到本地；Node 的 fetch 要单独拦。
globalThis.fetch = async () => { throw new TypeError('network disabled in this test'); };
globalThis.__coveyApp = app;
globalThis.__coveyImport = path => import(path);
// 界面偏好按端口存储，而 3210 可能被正在使用的 Covey 占着；需要跨启动保留偏好的测试用自己的固定端口。
if (process.env.COVEY_TEST_PORT) {
  const { Server } = require('node:net');
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (first, ...rest) {
    const port = Number(process.env.COVEY_TEST_PORT);
    if (first === 3210) first = port;
    else if (first?.port === 3210) first = { ...first, port };
    return listen.call(this, first, ...rest);
  };
}
