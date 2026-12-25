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

const open = new Map();           // task id → stop()
const without = new Map();        // base URL → time until which the plain endpoint is used
const RETRY_PLAIN_MS = 10 * 60e3, MAX_FAILURES = 130;

const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); };
  signal?.addEventListener('abort', stop, { once: true });
});

/** The pieces of one connection: `piece(seq, data)` for every `data:` line, and the task's last word when it ends. */
async function read(response, piece) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', seq = null, name = '', data = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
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
  } finally { reader.cancel().catch(() => {}); }
}

/**
 * `fetcher(url, init)` is the transport; `base` ends in /tochat/v1; `init` is what the plain request would be sent with
 * and must carry x-tochat-request-id, the task's number.
 */
export async function replyTaskFetch(fetcher, base, init, { wait = pause, now = Date.now } = {}) {
  const headers = init.headers ?? {}, id = headers['x-tochat-request-id'], signal = init.signal;
  const plain = () => fetcher(base + '/chat/completions', init);
  if (!id || (without.get(base) ?? 0) > now()) return plain();
  const tasks = base + '/tasks', own = headers.authorization ? { authorization: headers.authorization } : {};
  const quiet = (path, method) => fetcher(tasks + '/' + id + path, { method, headers: own, signal: AbortSignal.timeout(15000) }).then(answer => answer.body?.cancel(), () => {});
  let finished = false;
  const stop = () => { if (finished) return Promise.resolve(); finished = true; open.delete(id); return quiet('/stop', 'POST'); };
  const connect = async after => {
    for (let failures = 0; ;) {
      try {
        return after === null ? await fetcher(tasks, init)
          : await fetcher(`${tasks}/${id}/events?after=${after}`, { headers: { ...own, accept: 'text/event-stream' }, signal });
      } catch (error) {
        // Sent or not, the request has a number: asking again never writes or charges twice.
        if (signal?.aborted || ++failures > (after === null ? 4 : MAX_FAILURES)) { await stop(); throw error; }
        await wait(Math.min(5000, 400 * failures), signal).catch(() => {});
      }
    }
  };
  let response = await connect(null);
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    without.set(base, now() + RETRY_PLAIN_MS);
    return plain();
  }
  // The gateway's own refusals (allowance, limits, sign-in) and anything that is not a stream go back as they are.
  if (!response.ok || !/text\/event-stream/i.test(response.headers.get('content-type') || '')) return response;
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
              });
            } catch (error) { if (signal?.aborted) throw error; }
            if (unnumbered) break;
            if (result) {
              // Stopped from another place, or cut at the provider or by a restart of the service: what came stays.
              if (result.state !== 'completed' && !ended) throw Object.assign(new Error('回答在服务器上中断了，已收到的内容已保留'), { code: 'REPLY_INTERRUPTED' });
              break;
            }
            if (signal?.aborted) throw signal.reason ?? new Error('aborted');
            if (++failures > MAX_FAILURES) throw new Error('与模型服务的连接中断，请稍后继续');
            await wait(Math.min(5000, 400 * failures), signal);
            for (;;) {
              response = await connect(last);
              if (response.ok) break;
              await response.body?.cancel().catch(() => {});
              if (response.status === 404) throw Object.assign(new Error('回答在服务器上已过期或已删除'), { code: 'REPLY_INTERRUPTED' });
              if (response.status < 500 && response.status !== 429) throw new Error(`模型服务错误 ${response.status}`);
              if (++failures > MAX_FAILURES) throw new Error('与模型服务的连接中断，请稍后继续');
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
        }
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
