// Background generation as the desktop core sees it: one ordinary streaming response, whatever the connection does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replyTaskFetch, stopOpenReplyTasks, forgetReplyTaskState } from '../src/reply-task-fetch.js';

const BASE = 'https://covey.test/tochat/v1';
const init = (id, signal) => ({ method: 'POST', signal, headers: { authorization: 'Bearer session', 'x-tochat-request-id': id }, body: '{}' });
const sse = (text, { open = false, fail = false } = {}) => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(text)); if (fail) controller.error(new Error('connection lost')); else if (!open) controller.close(); },
}), { headers: { 'content-type': 'text/event-stream' } });
const pieces = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `id: ${from + i}\ndata: {"n":${from + i}}\n\n`).join('');
const DONE = 'id: 6\ndata: [DONE]\n\nevent: done\ndata: {"state":"completed"}\n\n';
const wait = () => Promise.resolve();
const settle = () => new Promise(done => setTimeout(done, 20));

test('a lost connection is read on from the next piece, each piece once, and the reply is acknowledged', async () => {
  forgetReplyTaskState();
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push([options.method ?? 'GET', url.slice(BASE.length)]);
    if (options.method === 'POST' && url === BASE + '/tasks') return sse(pieces(1, 3), { fail: true });
    if (url.includes('/events?after=')) { const after = Number(url.split('=')[1]); return sse(': ping\n\n' + pieces(Math.max(1, after), 5) + DONE); }
    return new Response('{}');
  };
  const response = await replyTaskFetch(fetcher, BASE, init('task-0001'), { wait });
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const text = await response.text();
  assert.equal(text, [1, 2, 3, 4, 5].map(n => `data: {"n":${n}}\n\n`).join('') + 'data: [DONE]\n\n');
  await settle();
  assert.deepEqual(calls.at(-1), ['DELETE', '/tasks/task-0001']);
  assert.equal(calls.some(([, path]) => path.endsWith('/stop')), false);
  assert.equal(stopOpenReplyTasks(), null);
});

test('a service without background generation gets the plain request, and is not asked again for a while', async () => {
  forgetReplyTaskState();
  const calls = [];
  const fetcher = async url => { calls.push(url.slice(BASE.length)); return url.endsWith('/tasks') ? new Response('{"detail":"Not Found"}', { status: 404 }) : sse('data: {"plain":1}\n\ndata: [DONE]\n\n'); };
  assert.match(await (await replyTaskFetch(fetcher, BASE, init('task-0002'), { wait })).text(), /plain/);
  await (await replyTaskFetch(fetcher, BASE, init('task-0003'), { wait })).text();
  assert.deepEqual(calls, ['/tasks', '/chat/completions', '/chat/completions']);
});

test('a refusal goes back as the gateway wrote it', async () => {
  forgetReplyTaskState();
  const fetcher = async () => new Response('{"code":"concurrent_limit"}', { status: 429, headers: { 'content-type': 'application/json' } });
  const response = await replyTaskFetch(fetcher, BASE, init('task-0004'), { wait });
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, 'concurrent_limit');
});

test('stopping, and quitting, end the work at the service; nothing else does', async () => {
  forgetReplyTaskState();
  const calls = [], abort = new AbortController();
  const fetcher = async (url, options) => {
    calls.push([options.method ?? 'GET', url.slice(BASE.length)]);
    if (url.endsWith('/tasks')) {
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(pieces(1, 2)));
        options.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
      } }), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('{}');
  };
  const reader = (await replyTaskFetch(fetcher, BASE, init('task-0005', abort.signal), { wait })).body.getReader();
  await reader.read();
  abort.abort();
  await assert.rejects(async () => { for (;;) { const { done } = await reader.read(); if (done) break; } });
  await settle();
  assert.deepEqual(calls.at(-1), ['POST', '/tasks/task-0005/stop']);

  const second = (await replyTaskFetch(fetcher, BASE, init('task-0006'), { wait })).body.getReader();
  await second.read();
  await stopOpenReplyTasks();
  assert.deepEqual(calls.at(-1), ['POST', '/tasks/task-0006/stop']);
  assert.equal(stopOpenReplyTasks(), null);
  second.cancel().catch(() => {});
});

test('a reply cut at the service keeps what came and says so', async () => {
  forgetReplyTaskState();
  const fetcher = async url => url.endsWith('/tasks') ? sse(pieces(1, 2) + 'event: done\ndata: {"state":"interrupted"}\n\n') : new Response('{}');
  const reader = (await replyTaskFetch(fetcher, BASE, init('task-0007'), { wait })).body.getReader();
  let got = '';
  await assert.rejects(async () => { for (;;) { const { done, value } = await reader.read(); if (done) break; got += new TextDecoder().decode(value); } }, { code: 'REPLY_INTERRUPTED' });
  assert.match(got, /"n":2/);
});
