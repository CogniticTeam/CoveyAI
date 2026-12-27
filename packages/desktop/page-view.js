// Draws a page for the PageView tool without showing it.
//
// The page is code the model wrote, so it is treated like the live preview: its own empty in-memory session, no
// preload, no Node, no permissions, downloads or new windows. It may load from its own address and from public https
// hosts. Every other address on this computer or the local network is refused, above all the app's own service.
import { previewRequestAllowed } from './live-preview.js';

const LOAD_MS = 15_000, SETTLE_MS = 600, RUN_MS = 5_000, MAX_ERRORS = 60;
const within = (promise, ms, text) => { let timer; return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(text)), ms); })]).finally(() => clearTimeout(timer)); };
const pause = ms => new Promise(done => setTimeout(done, ms));

/** What a page at `origin` may load. */
export function pageRequestAllowed(raw, origin, type) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.origin === origin || url.protocol === 'ws:' && `http://${url.host}` === origin) return true; // ws: hot reload of a dev server
  return previewRequestAllowed(raw, type);
}

export function createPageRenderer({ BrowserWindow, session, partition = 'covey-page-view' }) {
  let turn = Promise.resolve(), count = 0;

  async function render({ url, width, height, run, signal }) {
    const origin = new URL(url).origin, errors = [], note = text => { if (errors.length < MAX_ERRORS) errors.push(text); };
    const own = session.fromPartition(`${partition}-${++count}`); // no "persist:", so it is gone afterwards
    own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    own.setPermissionCheckHandler(() => false);
    own.on('will-download', event => event.preventDefault());
    own.webRequest.onBeforeRequest((details, answer) => {
      const allowed = pageRequestAllowed(details.url, origin, details.resourceType);
      if (!allowed) note(`不允许加载：${details.url.slice(0, 200)}`);
      answer({ cancel: !allowed });
    });
    own.webRequest.onCompleted(details => { if (details.statusCode >= 400 && !/favicon\.ico$/.test(details.url)) note(`${details.statusCode} ${details.url.slice(0, 200)}`); });
    const page = new BrowserWindow({ show: false, width, height, useContentSize: true, frame: false, focusable: false, skipTaskbar: true,
      webPreferences: { offscreen: true, session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false, safeDialogs: true, disableDialogs: true } });
    const { webContents } = page;
    const stop = () => { if (!page.isDestroyed()) page.destroy(); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      webContents.setAudioMuted(true);
      webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      webContents.on('will-navigate', event => { if (new URL(event.url).origin !== origin) event.preventDefault(); });
      webContents.on('console-message', event => { if (event.level === 'error') note(`${event.message}${event.lineNumber ? `（第 ${event.lineNumber} 行）` : ''}`); });
      webContents.on('render-process-gone', (_event, details) => note(`页面崩溃：${details.reason}`));
      await within(webContents.loadURL(url), LOAD_MS, '页面 15 秒内没有加载完');
      await pause(SETTLE_MS);
      let value;
      if (run?.trim()) {
        // Reported to the model like any other error of the page.
        try { value = await within(webContents.executeJavaScript(`(async()=>{${run}\n})().then(v=>v===undefined?undefined:typeof v==='string'?v:JSON.stringify(v))`, true), RUN_MS, '脚本 5 秒内没有结束'); }
        catch (error) { note(`脚本出错：${error.message}`); }
        await pause(SETTLE_MS / 2);
      }
      const size = await within(webContents.executeJavaScript('({w:Math.max(document.documentElement.scrollWidth,document.body?.scrollWidth??0),h:document.documentElement.scrollHeight,t:document.title})'), RUN_MS, '页面没有响应');
      const picture = await within(webContents.capturePage(), RUN_MS, '没有得到截图');
      // Retina screens draw twice the size; the model reads the ordinary size as well.
      const image = picture.isEmpty() ? null : picture.resize({ width }).toJPEG(80);
      return { title: size.t, errors, contentWidth: size.w, contentHeight: size.h, value, ...(image?.length ? { image: { media_type: 'image/jpeg', data_url: `data:image/jpeg;base64,${image.toString('base64')}` } } : {}) };
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
      void own.clearStorageData().catch(() => {});
    }
  }

  // One at a time: a page can be heavy, and nobody is waiting for several.
  return request => { const next = turn.then(() => { if (request.signal?.aborted) throw new Error('已中止'); return render(request); }); turn = next.catch(() => {}); return next; };
}
