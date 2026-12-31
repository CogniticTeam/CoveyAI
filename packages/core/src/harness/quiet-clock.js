// Notices when a model stops sending. Two kinds of silence:
//   · nothing new to read for a while: the person is told, the request goes on. Some models think for many minutes
//     without a word, so this alone never ends a reply;
//   · not a single byte for much longer: the connection is dead, or nobody is left at the other end. The request ends,
//     and what happens next is up to the person: it may have been billed, so it is never sent again by itself.
//
// Time the computer spent asleep does not count: timers stand still and then all run out at once.
import { onModelActivity } from '../model-transport.js';

export const NOTICE_MS = 3 * 60_000;
/** Covey's own service ends a reply after 5 minutes without a word from the provider, so after this nothing can follow. */
export const OFFICIAL_LIMIT_MS = 7 * 60_000;
/** Other services, including slow models on this computer, may read a long context for a long time before they begin. */
export const LIMIT_MS = 30 * 60_000;

export const silentError = minutes => Object.assign(new Error(`模型已经 ${minutes} 分钟没有发来任何内容，已停止等待。已收到的内容会保留，可以继续。`), { code: 'MODEL_SILENT' });

/**
 * Give `signal` to the request instead of the caller's own and always call `stop()`.
 * @param {(quietMs:number|null)=>void} onQuiet  how long nothing new has come; null once something does
 */
export function createQuietClock(outer, { onQuiet = () => {}, noticeMs = NOTICE_MS, limitMs = LIMIT_MS, tickMs = 5000, now = Date.now } = {}) {
  const own = new AbortController(), signal = outer ? AbortSignal.any([outer, own.signal]) : own.signal;
  let last = now(), sinceNews = 0, sinceByte = 0, told = false;
  const forget = onModelActivity(signal, news => {
    sinceByte = 0;
    if (!news) return;
    sinceNews = 0;
    if (told) { told = false; onQuiet(null); }
  });
  const timer = setInterval(() => {
    const at = now(), passed = Math.min(Math.max(0, at - last), 2 * tickMs);
    last = at; sinceNews += passed; sinceByte += passed;
    if (sinceByte >= limitMs) { clearInterval(timer); own.abort(); }
    else if (!told && sinceNews >= noticeMs) { told = true; onQuiet(sinceNews); }
  }, tickMs);
  timer.unref?.();
  return {
    signal,
    /** True when this clock, and not the person, ended the request. */
    get expired() { return own.signal.aborted && !outer?.aborted; },
    error: () => silentError(Math.round(limitMs / 60_000)),
    stop() { clearInterval(timer); forget(); if (told) { told = false; onQuiet(null); } },
  };
}
