// Background generation for the official models (the service's /tochat/v1/tasks).
//
// The request is the one /chat/completions takes. The service writes the reply to the end whether or not this
// connection lasts, and numbers every piece, so a reply survives a lost network, a closed lid or a sleeping computer:
// reading goes on from the piece after the last one seen. Only stopping (the caller's signal) ends the work at the
// provider. The caller gets an ordinary streaming Response and needs to know none of this.
//
// A service without background generation answers 404; the plain request is made instead and remembered for a while.
// Tools run on this computer, so a reply that asks for a tool still waits for the app; what continues without it is
// the model's own writing.

import { noteModelActivity } from './model-transport.js';

const open = new Map();           // task id → stop()
const without = new Map();        // base URL → time until which the plain endpoint is used
const RETRY_PLAIN_MS = 10 * 60e3, MAX_FAILURES = 130;
// An open connection carries a ping every 15 seconds. One without any is dead, whatever the network says, and reading
// goes on over a new one. The first answer may take as long as the service waits for the provider: five minutes.
const QUIET_MS = 60e3, FIRST_ANSWER_MS = 5.5 * 60e3, ANSWER_MS = 30e3;

/** Ends one connection, and only that, when nothing has come over it for `ms`. Sleep of the computer is not silence. */
function connectionWatch(signal, tick = 5000) {
  const own = new AbortController();
  let quiet = 0, limit = Infinity, last = Date.now();
  const timer = setInterval(() => {
    const at = Date.now(); quiet += Math.min(Math.max(0, at - last), 2 * tick); last = at;
    if (quiet >= limit) own.abort(new Error('connection silent'));
  }, Math.min(tick, 5000));
  timer.unref?.();
  return {
    signal: signal ? AbortSignal.any([signal, own.signal]) : own.signal,
    allow(ms) { limit = ms; quiet = 0; }, touch() { quiet = 0; }, end() { clearInterval(timer); },
  };
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); };
  signal?.addEventListener('abort', stop, { once: true });
});

/** The pieces of one connection: `piece(seq, data)` for every `data:` line, and the task's last word when it ends. */
async function read(response, piece, { signal, alive }) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', seq = null, name = '', data = null;
  const cut = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cut, { once: true });
  if (signal.aborted) cut();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
      alive(/^(?:: ping|id:)/m.test(buffer));
      if (buffer.length > 8 * 1024 * 1024) throw new Error('模型服务返回了无效的流式或 JSON 响应');
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1);
        if (line.startsWith('id:')) seq = Number(line.slice(3).trim());
        else if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data = line.slice(line.startsWith('data: ') ? 6 : 5);
        if (line) continue;
        if (name === 'done') { let state = ''; try { state = JSON.parse(data).state; } catch { /* treated as cut */ } return { state }; }
        if (data !== null) piece(Number.isInteger(seq) ? seq : null, data);
        seq = null; name = ''; data = null;
      }
    }
  } finally { signal.removeEventListener('abort', cut); reader.cancel().catch(() => {}); }
}

/**
 * `fetcher(url, init)` is the transport; `base` ends in /tochat/v1; `init` is what the plain request would be sent with
 * and must carry x-tochat-request-id, the task's number.
 */
export async function replyTaskFetch(fetcher, base, init, { wait = pause, now = Date.now, quietMs = QUIET_MS, tickMs = 5000 } = {}) {
  const headers = init.headers ?? {}, id = headers['x-tochat-request-id'], signal = init.signal;
  const plain = () => fetcher(base + '/chat/completions', init);
  if (!id || (without.get(base) ?? 0) > now()) return plain();
  const tasks = base + '/tasks', own = headers.authorization ? { authorization: headers.authorization } : {};
  const quiet = (path, method) => fetcher(tasks + '/' + id + path, { method, headers: own, signal: AbortSignal.timeout(15000) }).then(answer => answer.body?.cancel(), () => {});
  let finished = false;
  const stop = () => { if (finished) return Promise.resolve(); finished = true; open.delete(id); return quiet('/stop', 'POST'); };
  let watch = null;
  const connect = async after => {
    for (let failures = 0; ;) {
      watch?.end();
      watch = connectionWatch(signal, tickMs);
      watch.allow(after === null ? FIRST_ANSWER_MS : ANSWER_MS);
      noteModelActivity(signal);
      try {
        const answer = after === null ? await fetcher(tasks, { ...init, signal: watch.signal })
          : await fetcher(`${tasks}/${id}/events?after=${after}`, { headers: { ...own, accept: 'text/event-stream' }, signal: watch.signal });
        watch.allow(FIRST_ANSWER_MS);
        return answer;
      } catch (error) {
        watch.end();
        if (watch.signal.aborted) failures += 5; // half a minute without an answer, not a refused connection
        // Sent or not, the request has a number: asking again never writes or charges twice.
        if (signal?.aborted || ++failures > (after === null ? 4 : MAX_FAILURES)) { await stop(); throw error; }
        await wait(Math.min(5000, 400 * failures), signal).catch(() => {});
      }
    }
  };
  let response = await connect(null);
  if (response.status === 404) {
    watch.end();
    await response.body?.cancel().catch(() => {});
    without.set(base, now() + RETRY_PLAIN_MS);
    return plain();
  }
  // The gateway's own refusals (allowance, limits, sign-in) and anything that is not a stream go back as they are.
  if (!response.ok || !/text\/event-stream/i.test(response.headers.get('content-type') || '')) { watch.end(); return response; }
  open.set(id, stop);
  const encoder = new TextEncoder();
  let last = 0, ended = false, unnumbered = false;
  const body = new ReadableStream({
    start(controller) {
      (async () => {
        let failures = 0;
        try {
          for (;;) {
            let result = null;
            try {
              result = await read(response, (seq, data) => {
                // Pieces without a number: something on the way answered with the plain reply. It is passed on as it is.
                if (seq === null) unnumbered = true;
                else if (seq <= last) return;
                else { last = seq; failures = 0; }
                if (data.trim() === '[DONE]') ended = true;
                controller.enqueue(encoder.encode(`data: ${data}\n\n`));
              }, { signal: watch.signal, alive: numbered => {
                // Only the service's own stream is known to ping; anything else may be silent while the model thinks.
                if (numbered) watch.allow(quietMs); else watch.touch();
                noteModelActivity(signal);
              } });
            } catch (error) { if (signal?.aborted) throw error; }
            if (unnumbered) break;
            if (result) {
              // Stopped from another place, or cut at the provider or by a restart of the service: what came stays.
              if (result.state !== 'completed' && !ended) throw Object.assign(new Error('回答在服务器上中断了，已收到的内容已保留'), { code: 'REPLY_INTERRUPTED', state: result.state });
              break;
            }
            if (signal?.aborted) throw signal.reason ?? new Error('aborted');
            if (++failures > MAX_FAILURES) throw Object.assign(new Error('与模型服务的连接中断，请稍后继续'), { code: 'REPLY_LOST' });
            await wait(Math.min(5000, 400 * failures), signal);
            for (;;) {
              response = await connect(last);
              if (response.ok) break;
              await response.body?.cancel().catch(() => {});
              if (response.status === 404) throw Object.assign(new Error('回答在服务器上已过期或已删除'), { code: 'REPLY_INTERRUPTED' });
              if (response.status < 500 && response.status !== 429) throw new Error(`模型服务错误 ${response.status}`);
              if (++failures > MAX_FAILURES) throw Object.assign(new Error('与模型服务的连接中断，请稍后继续'), { code: 'REPLY_LOST' });
              await wait(Math.min(5000, 400 * failures), signal);
            }
          }
          // "I have it": the service deletes its copy now and not after seven days.
          finished = true; open.delete(id);
          if (!unnumbered) quiet('', 'DELETE');
          controller.close();
        } catch (error) {
          const interrupted = error?.code === 'REPLY_INTERRUPTED';
          if (!interrupted && !ended) await stop(); else { finished = true; open.delete(id); if (interrupted) quiet('', 'DELETE'); }
          // An error empties what the reader has not taken yet; what came must reach it first.
          for (let i = 0; i < 400 && !signal?.aborted && controller.desiredSize !== null && controller.desiredSize < 1; i++) await new Promise(done => setTimeout(done, 5));
          controller.error(error);
        } finally { watch.end(); }
      })();
    },
    cancel() { return ended || unnumbered ? undefined : stop(); },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Before the app quits: replies still being read are stopped, as closing the connection used to do. Null when none. */
export function stopOpenReplyTasks() {
  if (!open.size) return null;
  return Promise.all([...open.values()].map(stop => stop()));
}
// The desktop shell loads this package after it has started; it reaches the function here.
globalThis.__coveyStopOpenReplies = stopOpenReplyTasks;

/** For tests. */
export function forgetReplyTaskState() { open.clear(); without.clear(); }
