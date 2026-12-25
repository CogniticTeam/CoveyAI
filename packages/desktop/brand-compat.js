// Covey 最初叫 CoCode，后来叫 Tora。macOS 用应用名给钥匙串条目（“CoCode Safe Storage”）和
// Chromium 数据目录命名，改名会让已保存的登录解不开，所以老安装继续使用原来的内部身份。
// 这个内部名字只留在本机存储里：对外的 User-Agent 和日志文件夹一律用 Covey。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
export const DISPLAY_NAME = 'Covey';
export const LEGACY_STORAGE_IDENTITY = 'CoCode';
export function desktopStorageName(appData, exists = existsSync) {
  return exists(join(appData, LEGACY_STORAGE_IDENTITY)) ? LEGACY_STORAGE_IDENTITY : 'Tora';
}

export function brandedUserAgent(userAgent, storageName) {
  return userAgent.split(' ')
    .map(part => part.startsWith(`${storageName}/`) ? DISPLAY_NAME + part.slice(storageName.length) : part)
    .join(' ');
}

// 必须在 app ready 之前、创建任何窗口之前调用。不要改用 app.setName('Covey')：
// 那会连钥匙串条目名一起改掉，已有用户会掉登录。
export function applyDisplayIdentity(app, { platform = process.platform } = {}) {
  app.userAgentFallback = brandedUserAgent(app.userAgentFallback, app.getName());
  // Windows 和 Linux 的日志在数据目录里，不带应用名，保持原位置。
  if (platform !== 'darwin') return;
  try { app.setAppLogsPath(join(app.getPath('home'), 'Library', 'Logs', DISPLAY_NAME)); }
  catch { /* 日志文件夹建不了不影响启动 */ }
}
