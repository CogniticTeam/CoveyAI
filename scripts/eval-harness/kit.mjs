import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

let serial = 0;
export const call = (name, args = {}) => ({ id: `c${++serial}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
export const use = (...tool_calls) => ({ tool_calls });
export const say = content => ({ content });
export const http = (status, message = 'temporarily unavailable', headers = {}, extra = {}) =>
  Response.json({ error: { message, ...extra } }, { status, headers });
export const network = code => Object.assign(new Error('fetch failed'), { cause: { code } });
export const write = (cwd, path, text) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
export const read = (cwd, path) => existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), 'utf8') : null;
export { assert };

/** Emits each step once, in order; a step may be a message or a function of the request view. */
export const script = (...steps) => view => {
  const step = steps[Math.min(view.turn, steps.length) - 1];
  return typeof step === 'function' ? step(view) : step;
};
export const notice = view => /\[Covey Harness\]/.test(view.lastTool) || /\[Covey Harness\]/.test(view.last);
export const FILLER = Array.from({ length: 150 }, (_, i) => `log ${i}: worker heartbeat ok, queue depth ${i % 7}, latency ${20 + i} units`).join('\n');
