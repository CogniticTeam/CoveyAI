// Runs pages and charts written by the model, beside the conversation.
//
// The code is not trusted. It runs in its own <webview>: a separate process with no preload, no Node and an
// in-memory session of its own, so it never sees the account, the app's local API, saved sign-ins or files.
// Content is served over covey-preview://, which exists only in that session. The address of each version is
// random, so versions cannot read each other's storage either.
import { randomBytes } from 'node:crypto';

export const PREVIEW_SCHEME = 'covey-preview';
export const PREVIEW_PARTITION = 'covey-live-preview';
const MAX_CHARS = 4 * 1024 * 1024;
const MAX_VERSIONS = 40;

/** Public libraries that generated pages load most (Chart.js, ECharts, Tailwind, D3, web fonts). Nothing else may run or be fetched. */
export const PREVIEW_LIBRARIES = [
  'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'esm.sh', 'cdn.tailwindcss.com', 'cdn.plot.ly',
  'd3js.org', 'code.jquery.com', 'fonts.googleapis.com', 'fonts.gstatic.com',
];
const LIBRARIES = PREVIEW_LIBRARIES.map(host => `https://${host}`).join(' ');

export function previewPolicy(scripts) {
  return [
    "default-src 'none'",
    `script-src ${scripts ? `'self' 'unsafe-inline' 'unsafe-eval' blob: ${LIBRARIES}` : "'none'"}`,
    `style-src 'self' 'unsafe-inline' ${LIBRARIES}`,
    `font-src 'self' data: ${LIBRARIES}`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    `connect-src ${scripts ? `'self' data: blob: ${LIBRARIES}` : "'none'"}`,
    `worker-src ${scripts ? "'self' blob:" : "'none'"}`,
    "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'", "webrtc 'block'",
  ].join('; ');
}

/** A name or address that leads to this computer or the local network. */
function privateHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.') || /\.(localhost|local|internal|lan|home|arpa|test)$/.test(host);
}

/** Second check behind the page's policy: what may leave the preview session at all. */
export function previewRequestAllowed(raw, type) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol === `${PREVIEW_SCHEME}:` || url.protocol === 'data:' || url.protocol === 'blob:' || raw === 'about:blank') return true;
  if (url.protocol !== 'https:' || url.port || url.username || privateHost(url.hostname)) return false;
  if (type === 'mainFrame' || type === 'subFrame' || type === 'webSocket' || type === 'ping') return false;
  return PREVIEW_LIBRARIES.includes(url.hostname) || type === 'image' || type === 'media';
}

/** For will-attach-webview: true when this <webview> is a preview, which is then locked down or refused. */
export function preparePreviewWebview(event, webPreferences, params) {
  const preview = params.partition === PREVIEW_PARTITION;
  if (!preview) return false;
  delete webPreferences.preload;
  delete webPreferences.enableBlinkFeatures;
  Object.assign(webPreferences, {
    nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
    contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
    webviewTag: false, plugins: false, devTools: false, navigateOnDragDrop: false, safeDialogs: true, spellcheck: false,
  });
  if (!String(params.src || '').startsWith(`${PREVIEW_SCHEME}://`)) event.preventDefault();
  return true;
}

/**
 * @param {object} options
 * @param {() => Electron.Session} options.getSession  the preview's own session; read once, after the app is ready
 * @param {(origin: string) => boolean} options.isSiteServer  whether an origin is a running preview file server
 * @param {(notice: object) => void} options.notify  tells the window about a link or a download the page asked for
 */
export function createLivePreview({ getSession, isSiteServer, notify, fetchSite = fetch }) {
  const versions = new Map();
  let session = null;

  const headers = (type, scripts) => ({
    'content-type': type, 'content-security-policy': previewPolicy(scripts),
    'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-dns-prefetch-control': 'off',
  });
  const missing = () => new Response('Not found', { status: 404, headers: headers('text/plain; charset=utf-8', false) });

  async function serve(request) {
    const url = new URL(request.url), version = versions.get(url.hostname);
    if (!version || (request.method !== 'GET' && request.method !== 'HEAD')) return missing();
    if (version.html !== undefined) return url.pathname === '/' ? new Response(version.html, { headers: headers('text/html; charset=utf-8', version.scripts) }) : missing();
    // Files of a site the reply wrote. The server only hands out web files from that site's folder (core/src/web-preview.js).
    if (!isSiteServer(version.site)) return missing();
    try {
      const response = await fetchSite(version.site + url.pathname, { method: request.method, redirect: 'error' });
      if (!response.ok) return missing();
      return new Response(response.body, { headers: headers(response.headers.get('content-type') || 'application/octet-stream', true) });
    } catch { return missing(); }
  }

  function start() {
    if (session) return;
    session = getSession();
    session.protocol.handle(PREVIEW_SCHEME, serve);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    session.setDevicePermissionHandler(() => false);
    session.setDisplayMediaRequestHandler?.(null);
    session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !previewRequestAllowed(details.url, details.resourceType) }));
    session.on('will-download', (event, _item, contents) => { event.preventDefault(); notify({ type: 'download', id: contents?.id ?? 0 }); });
  }

  function add(version) {
    start();
    const host = `p${randomBytes(12).toString('hex')}`;
    versions.set(host, version);
    while (versions.size > MAX_VERSIONS) versions.delete(versions.keys().next().value);
    return host;
  }

  return {
    /** `{html, scripts}` for code from a reply, `{url}` for a site's file server. Returns the address to load, or null. */
    prepare(input) {
      if (typeof input?.html === 'string') {
        return input.html.length > MAX_CHARS ? null : `${PREVIEW_SCHEME}://${add({ html: input.html, scripts: input.scripts === true })}/`;
      }
      let url;
      try { url = new URL(String(input?.url)); } catch { return null; }
      return isSiteServer(url.origin) ? `${PREVIEW_SCHEME}://${add({ site: url.origin })}${url.pathname}` : null;
    },

    /** Takes over a new <webview>'s contents when they belong to a preview. */
    adopt(contents) {
      if (!session || contents.session !== session) return false;
      const inside = raw => { try { const to = new URL(raw), at = new URL(contents.getURL()); return to.protocol === `${PREVIEW_SCHEME}:` && to.host === at.host; } catch { return false; } };
      const link = url => { if (/^https?:\/\//i.test(url)) notify({ type: 'link', id: contents.id, url: url.slice(0, 2000) }); };
      const stay = details => { if (!inside(details.url)) { details.preventDefault(); link(details.url); } };
      contents.on('will-frame-navigate', stay);
      contents.on('will-redirect', stay);
      contents.setWindowOpenHandler(({ url }) => { link(url); return { action: 'deny' }; });
      // A page may not keep its preview from being replaced.
      contents.on('will-prevent-unload', event => event.preventDefault());
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      return true;
    },
  };
}
