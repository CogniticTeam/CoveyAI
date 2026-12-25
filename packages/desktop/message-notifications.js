// 账户消息的系统通知：显示消息标题和开头，界面没取到消息时用通用文案。
import { messageNotificationCopy } from './notification-content.js';

export function createAccountMessageNotification({ Notification, window, message = null, language = 'zh' }) {
  if (!window || window.isDestroyed() || !Notification.isSupported()) return null;
  const notice = new Notification(messageNotificationCopy(message, language));
  notice.on('click', () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    window.webContents.send('notifications:open-messages');
  });
  return notice;
}
