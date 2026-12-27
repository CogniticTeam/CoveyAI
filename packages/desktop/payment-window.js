// The payment page of Afdian in a window of its own, so Covey can close it once the service has confirmed the order.
//
// The page belongs to someone else. It runs without a preload and without Node, in a session of its own that shares
// nothing with the account, and stays on Afdian and the services one signs in or pays with there. The title always
// says whose page it is. Whether something was paid is never read from it: only Covey's service knows.
export const PAYMENT_PARTITION = 'persist:covey-payment';
const HOSTS = ['afdian.com', 'ifdian.net', 'alipay.com', 'tenpay.com', 'weixin.qq.com', 'graph.qq.com', 'ptlogin2.qq.com'];

function secureUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null;
  } catch { return null; }
}
/** The only page this window starts with: an order that Covey's service prepared. */
export function isCheckoutUrl(raw) {
  const url = secureUrl(raw);
  return !!url && url.hostname === 'afdian.com' && url.pathname === '/order/create' && /^cva[0-9a-f]{32}$/.test(url.searchParams.get('custom_order_id') || '');
}
export function isPaymentPage(raw) {
  const url = secureUrl(raw);
  return !!url && HOSTS.some(host => url.hostname === host || url.hostname.endsWith('.' + host));
}

/**
 * @param {object} options
 * @param {typeof Electron.BrowserWindow} options.BrowserWindow
 * @param {() => Electron.BrowserWindow | null} options.getParent
 * @param {(url: string) => Promise<boolean>} options.openExternal
 * @param {() => void} options.showCovey  brings the main window to the front, over other apps
 */
export function createPaymentWindow({ BrowserWindow, getParent, openExternal, showCovey }) {
  let page = null, inBrowser = false;
  const gone = () => !page || page.isDestroyed();
  const discard = () => { if (!gone()) page.destroy(); page = null; };

  async function browser(url) {
    if (!isCheckoutUrl(url)) return false;
    discard();
    inBrowser = await openExternal(url);
    return inBrowser;
  }

  function open(url) {
    if (!isCheckoutUrl(url)) return false;
    inBrowser = false;
    if (gone()) {
      const created = page = new BrowserWindow({
        width: 1080, height: 800, minWidth: 480, minHeight: 560, title: 'afdian.com', parent: getParent() ?? undefined,
        autoHideMenuBar: true, fullscreenable: false, backgroundColor: '#ffffff',
        webPreferences: {
          partition: PAYMENT_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
          webviewTag: false, devTools: false, navigateOnDragDrop: false, safeDialogs: true, spellcheck: false,
        },
      });
      const { webContents } = created, { session } = webContents;
      session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      session.setPermissionCheckHandler(() => false);
      if (!session.listenerCount('will-download')) session.on('will-download', event => event.preventDefault());
      const stay = event => {
        if (!event.isMainFrame || isPaymentPage(event.url)) return;
        event.preventDefault();
        void openExternal(event.url);
      };
      webContents.on('will-navigate', stay);
      webContents.on('will-redirect', stay);
      webContents.setWindowOpenHandler(({ url: target }) => {
        // Paying may ask for another window; terms and help are for the browser.
        if (isPaymentPage(target) && !/(^|\.)(afdian\.com|ifdian\.net)$/.test(new URL(target).hostname)) void webContents.loadURL(target).catch(() => {});
        else void openExternal(target);
        return { action: 'deny' };
      });
      created.on('page-title-updated', event => event.preventDefault());
      webContents.on('did-navigate', (_event, address) => { try { created.setTitle(new URL(address).hostname); } catch { /* keeps the last address */ } });
      // Nothing to see here: the browser may do better, and shows its own reason if not.
      webContents.on('did-fail-load', (_event, code, _text, address, mainFrame) => { if (mainFrame && code !== -3 && page === created) void browser(isCheckoutUrl(address) ? address : url); });
      webContents.on('render-process-gone', () => { if (page === created) discard(); });
      created.on('closed', () => { if (page === created) page = null; });
    }
    page.webContents.loadURL(url).catch(() => { /* did-fail-load answers */ });
    page.show();
    return true;
  }

  /** Only after the service confirmed the order. 'left': a page in the browser, which nobody but the person can close. */
  function finish() {
    if (inBrowser) {
      inBrowser = false;
      showCovey();
      return 'left';
    }
    if (gone()) return 'none';
    const front = page.isFocused(), parent = getParent();
    discard();
    // Someone who is busy in another app is not pulled back.
    if (front) parent?.focus();
    return 'closed';
  }
  return { open, browser, finish };
}
