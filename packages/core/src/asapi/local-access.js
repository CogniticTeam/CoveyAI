// Who may talk to the local API.
//
// The API can open terminals, change permission rules and read every conversation, so "it came from this
// computer" is not enough: any web page the person opens can also send requests to 127.0.0.1. Two layers:
//
//  1. Request shape, always on. The Host must be a loopback name (stops DNS rebinding), and the request must not
//     come from a web page: `Origin: null` (sandboxed frames, data: pages), other origins and anything the browser
//     itself marks as cross-site are refused, whether or not the page could read the answer.
//  2. A per-launch access token, on in the desktop app. The main process creates it, keeps it in memory and adds
//     it only to requests of its own window. Other local pages, the built-in browser and other programs on this
//     computer do not have it. A request with an Origin must then come from the app's own page.
import { createHash, timingSafeEqual } from 'node:crypto';

export const LOCAL_ACCESS_HEADER = 'x-covey-local-access';
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const LOOPBACK_ORIGIN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

const digest = (value) => createHash('sha256').update(value).digest();
const sameSecret = (given, expected) => typeof given === 'string' && given.length > 0 && timingSafeEqual(digest(given), digest(expected));

/** Refuses requests that a web page could have sent. Returns a reason, or '' when the shape is fine. */
export function foreignRequestReason(headers) {
  if (!LOOPBACK_HOST.test(String(headers.host ?? ''))) return 'host';
  const origin = headers.origin;
  if (origin !== undefined && !LOOPBACK_ORIGIN.test(origin)) return 'origin';
  if (headers['sec-fetch-site'] === 'cross-site') return 'cross-site';
  return '';
}

/** Checks one API request. Returns a reason, or '' when it may proceed. */
export function localAccessReason(headers, accessToken) {
  const foreign = foreignRequestReason(headers);
  if (foreign || !accessToken) return foreign;
  if (headers.origin !== undefined && headers.origin.toLowerCase() !== `http://${String(headers.host).toLowerCase()}`) return 'origin';
  return sameSecret(headers[LOCAL_ACCESS_HEADER], accessToken) ? '' : 'token';
}
