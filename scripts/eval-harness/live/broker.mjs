// Lets the live evaluation use the official model without ever handing out the sign-in.
//
// It serves the normal Covey page on its own data folder. The person signs in there; the
// token stays in this process's memory. Evaluation runs send their model requests here and
// the token is added on the way out. Every request is counted and the budget is enforced.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.argv[2] || 8791), budget = Number(process.argv[3] || 6_000_000), log = process.argv[4], places = Number(process.argv[5] || 2);
// What it has cost at DeepSeek's peak price for Flash (cache miss 0.3, hit 0.006, output 1.2 dollars per million tokens).
const maxDollars = Number(process.argv[6] || Infinity);
const dollars = () => ((used.prompt_tokens - used.cached_tokens) * 0.3 + used.cached_tokens * 0.006 + used.completion_tokens * 1.2) / 1e6;
const home = mkdtempSync(join(tmpdir(), 'covey-live-broker-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../../../packages/core/src/asapi/server.js');
const { builtinAuth } = await import('../../../packages/core/src/builtin-models.js');
await import('../../../packages/core/src/agent.js'); // load everything now: the code may change while this runs
const app = await startASAPIServer({ desktopHarness: true, port: port + 1 });

const used = { requests: 0, prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, byRun: {} };
const save = () => { if (log) writeFileSync(log, JSON.stringify(used, null, 1)); };
// How many requests the account's plan may have open at a time.
let open = 0; const waiting = [];
const enter = () => open < places ? (open++, Promise.resolve()) : new Promise(go => waiting.push(go));
const leave = () => { const next = waiting.shift(); if (next) next(); else open--; };

const proxy = createServer(async (req, res) => {
  const { baseURL, authToken } = builtinAuth({});
  if (req.url === '/status') return res.end(JSON.stringify({ signedIn: Boolean(authToken), budget, maxDollars, dollars: dollars(), ...used }));
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end(); }
  if (!authToken) { res.statusCode = 401; return res.end('{"detail":"请先登录"}'); }
  if (used.prompt_tokens >= budget || dollars() >= maxDollars) { res.statusCode = 402; return res.end('{"detail":"评测预算已用完"}'); }
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${authToken}` };
  for (const [name, value] of Object.entries(req.headers)) if (name.startsWith('x-tora') || name.startsWith('x-tochat')) headers[name] = value;
  const abort = new AbortController(); res.on('close', () => abort.abort());
  await enter();
  try {
    used.requests++;
    const upstream = await fetch(baseURL + '/tochat/v1/chat/completions', { method: 'POST', headers, body: Buffer.concat(chunks), signal: abort.signal, redirect: 'error' });
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json', ...(upstream.headers.get('retry-after') ? { 'retry-after': upstream.headers.get('retry-after') } : {}) });
    let tail = '';
    for await (const chunk of upstream.body) { res.write(chunk); tail = (tail + Buffer.from(chunk).toString('utf8')).slice(-4000); }
    let usage = null;
    for (const line of tail.split('\n')) if (line.startsWith('data: {')) { try { usage = JSON.parse(line.slice(6)).usage ?? usage; } catch { /* cut at the start of the tail */ } }
    if (usage) {
      const u = usage, run = String(req.headers['x-eval-run'] || 'other'), mine = used.byRun[run] ??= { requests: 0, prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 };
      for (const total of [used, mine]) { total.prompt_tokens += u.prompt_tokens || 0; total.completion_tokens += u.completion_tokens || 0; total.cached_tokens += u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0; }
      mine.requests++;
    }
    res.end();
  } catch (error) { if (!res.headersSent) res.statusCode = 502; res.end(JSON.stringify({ detail: `broker: ${error.name}` })); }
  finally { leave(); save(); }
}).listen(port, '127.0.0.1', () => console.log(`page http://127.0.0.1:${app.address().port}/  broker http://127.0.0.1:${port}`));
const stop = () => { proxy.close(); app.closeAllConnections(); rmSync(home, { recursive: true, force: true }); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
