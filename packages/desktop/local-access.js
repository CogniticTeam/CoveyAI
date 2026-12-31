// Gives the main window and the quick ask window, and nothing else, access to the local API (core/src/asapi/local-access.js checks it).
//
// The built-in browser's <webview> pages can share this session, so the header is added by webContents, not by
// session or address, and a header of the same name set by any page is dropped.
export const LOCAL_ACCESS_HEADER = 'x-covey-local-access';

/** `trusts(id)` names other windows of Covey's own that may use it (quick-ask.js). `service` ({origin, headerFor}) also signs the window's requests to the account service (request-signer.js); one session has room for one listener. */
export function attachLocalAccess(contents, serverUrl, token, service = null, trusts = () => false) {
  const hostId = contents.id;
  contents.session.webRequest.onBeforeSendHeaders({ urls: [`${serverUrl}/*`, ...(service ? [`${service.origin}/*`] : [])] }, (details, callback) => {
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders).filter(([name]) => name.toLowerCase() !== LOCAL_ACCESS_HEADER));
    if ((details.webContentsId === hostId || trusts(details.webContentsId)) && !details.frame?.parent) {
      if (details.url === serverUrl || details.url.startsWith(serverUrl + '/')) requestHeaders[LOCAL_ACCESS_HEADER] = token;
      else if (service) Object.assign(requestHeaders, service.headerFor(details.method, details.url, requestHeaders));
    }
    callback({ requestHeaders });
  });
}
