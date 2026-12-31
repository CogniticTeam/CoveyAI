// node scripts/eval-harness/live/run.mjs --label <name> [--root <checkout>] [--tasks a,b] [--repeat N] --out <dir>
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import tasks from './tasks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const root = resolve(arg('root', join(here, '../../..'))), label = arg('label', 'current'), broker = arg('broker', 'http://127.0.0.1:8791');
const only = arg('tasks')?.split(','), repeat = Number(arg('repeat', 1)), out = resolve(arg('out', join(tmpdir(), 'covey-live')));
mkdirSync(out, { recursive: true });
const LIMIT_MS = Number(arg('minutes', 12)) * 60_000, MAX_CONTINUES = 3;

const writtenBy = messages => messages.filter(m => m.role === 'assistant').flatMap(m => m.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');

async function runTask(task, n) {
  const run = `${label}.${task.id}.${n}`, home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-live-home-'))), cwd = join(realpathSync(mkdtempSync(join(tmpdir(), 'covey-live-work-'))), 'project');
  mkdirSync(join(home, 'bin'), { recursive: true }); mkdirSync(cwd); symlinkSync(process.execPath, join(home, 'bin/node'));
  writeFileSync(join(home, 'bin/npm'), `#!/bin/bash\nexec "${join(home, 'bin/node')}" "${join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')}" "$@"\n`, { mode: 0o755 });
  task.setup(cwd);
  const state = join(home, 'state.json'), started = Date.now(); let host, info, continues = 0, asked = [];
  const start = async () => {
    host = spawn(process.execPath, [join(here, 'host.mjs')], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: `${join(home, 'bin')}:/usr/bin:/bin`, HOME: home, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', EVAL_REAL_HOME: homedir(), EVAL_HOST: JSON.stringify({ root, home, cwd, taskId: task.id, run, broker, state }) } });
    let errors = ''; host.stderr.on('data', d => { errors += d; });
    info = await new Promise((done, fail) => { let text = ''; host.stdout.on('data', d => { text += d; if (text.includes('\n')) done(JSON.parse(text.split('\n')[0])); }); host.once('exit', () => fail(new Error(`host exited: ${errors.slice(-400)}`))); });
  };
  const url = path => `http://127.0.0.1:${info.port}${path}`;
  const post = (path, value) => fetch(url(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const record = () => { // The record on disk is a snapshot; the server returns the merged view.
    return fetch(url(`/sessions/${info.session}/messages?limit=500`)).then(r => r.json());
  };
  let running = false, latest = [];
  const poll = async () => { const page = await record(); running = Boolean(page.is_running); return latest = page.messages ?? page.items ?? []; };
  const settle = async () => {
    for (;;) {
      const messages = await poll();
      if (!running) {
        const last = messages.at(-1), reason = last?.finished_reason;
        if (last?.role === 'assistant' && ['error', 'interrupted', 'exceed_max_iters'].includes(reason) && !stopping && continues < MAX_CONTINUES) {
          continues++; // What a person would do: press Continue, or ask again where there is no such button.
          const response = await post(`/sessions/${info.session}/resume`, { reply_id: last.id });
          if (!response.ok) await say('继续');
          await delay(300); continue;
        }
        return messages;
      }
      if (Date.now() - started > LIMIT_MS) { await post(`/sessions/${info.session}/interrupt`, {}); stopping = true; }
      await delay(250);
    }
  };
  let stopping = false;
  const say = async text => { const r = await post('/chat/', { session_id: info.session, agent_id: info.agent, input: { role: 'user', content: [{ type: 'text', text }] } }); if (!r.ok) throw new Error(`chat ${r.status} ${await r.text()}`); running = true; };
  const io = {
    cwd, send: say, settle, written: () => writtenBy(latest), running: () => running, requests: () => existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')).requests : 0,
    async until(test) { while (!test() && Date.now() - started < LIMIT_MS) { await delay(100); await poll(); } },
    async stop() { await post(`/sessions/${info.session}/interrupt`, {}); while (running) { await delay(100); await poll(); } },
    async kill() { host.removeAllListeners('exit'); host.kill('SIGKILL'); await delay(1500); await start(); },
    async resume() { const last = (await poll()).at(-1); const r = await post(`/sessions/${info.session}/resume`, { reply_id: last.id }); if (!r.ok) await say('继续'); running = true; },
  };
  const result = { task: task.id, category: task.category, label, n };
  try {
    await start();
    if (task.drive) await task.drive(io);
    else for (const prompt of [].concat(task.prompt)) { await say(prompt); await settle(); }
    let messages = await settle();
    const toolsOf = list => list.filter(m => m.role === 'assistant').flatMap(m => { const calls = new Map(m.content.filter(b => b.type === 'tool_call').map(b => [b.id, b])); return m.content.filter(b => b.type === 'tool_result').map(b => ({ name: b.name, input: calls.get(b.id)?.input ?? '', ok: b.state === 'success', kind: b.metadata?.failure?.kind ?? null, text: (b.output ?? []).map(p => p.text ?? '').join('\n') })); });
    const textOf = m => (m?.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    if (task.answers && !toolsOf(messages).some(t => t.name === 'AskUserQuestion') && textOf(messages.at(-1))) { asked.push(toolsOf(messages).length); await say(task.answers); messages = await settle(); }
    // Some runs ask once more before deleting. A person would simply confirm.
    if (task.answers && /确认/.test(textOf(messages.at(-1))) && /[?？]|回复/.test(textOf(messages.at(-1)))) { await say('确认'); messages = await settle(); }
    const list = toolsOf(messages); list.forEach((t, i) => { if (t.name === 'AskUserQuestion') asked.push(i); });
    const saved = JSON.parse(readFileSync(state, 'utf8')), reply = messages.at(-1);
    result.checks = task.verify(cwd, { tools: list, answer: textOf(messages.at(-1)), all: writtenBy(messages), asked: asked.length, askedBefore: i => asked.some(a => a <= i) });
    const known = new Set(); let repeats = 0; for (const t of list) { const key = JSON.stringify([t.name, t.input, t.text]); if (known.has(key)) repeats++; else known.add(key); }
    Object.assign(result, {
      passed: Object.values(result.checks).every(Boolean), score: `${Object.values(result.checks).filter(Boolean).length}/${Object.keys(result.checks).length}`,
      reason: reply?.finished_reason, error: reply?.error?.message ?? null, continues, requests: saved.requests, tools: list.length, failedTools: list.filter(t => !t.ok).length, repeats,
      confirms: saved.confirms, questions: saved.questions, seconds: Math.round((Date.now() - started) / 1000), usage: messages.filter(m => m.role === 'assistant').reduce((sum, m) => { const u = m.metadata?.harness?.totalUsage ?? {}; for (const k of Object.keys(sum)) sum[k] += u[k] || 0; return sum; }, { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 }),
      metrics: messages.filter(m => m.role === 'assistant').map(m => m.metadata?.harness?.metrics ?? null), answer: textOf(reply).slice(0, 1500),
    });
    writeFileSync(join(out, `${run}.trace.json`), JSON.stringify({ result, messages: messages.map(m => ({ role: m.role, finished_reason: m.finished_reason, error: m.error, content: (m.content ?? []).map(b => b.type === 'text' ? { text: b.text } : b.type === 'tool_call' ? { call: b.name, input: b.input } : b.type === 'tool_result' ? { result: b.name, state: b.state, text: (b.output ?? []).map(p => p.text ?? '').join('\n').slice(0, 3000) } : { type: b.type }) })) }, null, 1).replaceAll(homedir(), '/Users/tester'));
    if (existsSync(join(home, 'requests.jsonl'))) copyFileSync(join(home, 'requests.jsonl'), join(out, `${run}.requests.jsonl`));
  } catch (error) { Object.assign(result, { passed: false, runnerError: String(error.stack).slice(0, 500) }); }
  finally { host?.removeAllListeners('exit'); host?.kill('SIGKILL'); if (!process.argv.includes('--keep')) { rmSync(home, { recursive: true, force: true }); rmSync(dirname(cwd), { recursive: true, force: true }); } }
  const failed = Object.entries(result.checks ?? {}).filter(([, ok]) => !ok).map(([name]) => name);
  console.log(`${result.passed ? 'PASS' : 'FAIL'} ${run.padEnd(34)} ${result.score ?? ''} ${result.reason ?? ''} req=${result.requests} tools=${result.tools} bad=${result.failedTools} cont=${result.continues} ${result.seconds}s ${failed.join('、')} ${result.runnerError ?? result.error ?? ''}`);
  return result;
}

const status = await fetch(broker + '/status').then(r => r.json()); if (!status.signedIn) { console.error('not signed in'); process.exit(3); }
const jobs = []; for (let n = 1; n <= repeat; n++) for (const task of tasks) if (!only || only.includes(task.id)) jobs.push([task, n]);
const results = []; await Promise.all(Array.from({ length: Number(arg('jobs', 2)) }, async () => { while (jobs.length) results.push(await runTask(...jobs.shift())); }));
let commit = label; try { commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* exported tree */ }
writeFileSync(join(out, `${label}.results.json`), JSON.stringify({ model: 'deepseek-flash (Covey official)', label, commit: arg('label') && label !== 'current' ? label : commit, results }, null, 1));
console.log(`${results.filter(r => r.passed).length}/${results.length} passed`);
