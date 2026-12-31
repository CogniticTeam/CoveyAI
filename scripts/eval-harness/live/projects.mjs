// Projects with the real official model: a coordinator, threads side by side, changes back into the folder, a crash in between.
//   node broker.mjs 8791 6000000 used.json 3 1     sign in on its page; the last number is the limit in dollars
//   node projects.mjs [--broker http://127.0.0.1:8791] [--out report.json]
//   node projects.mjs --fake                       the same run with a scripted model, free
// The app runs in a process of its own, so that it can be killed like a crashed one.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url), core = path => import(new URL('../../../packages/core/src/' + path, import.meta.url));
const sleep = ms => new Promise(done => setTimeout(done, ms));

if (process.env.PROJECTS_HOST) await host(JSON.parse(process.env.PROJECTS_HOST)); else await drive();

async function host({ home, broker, realHome }) {
  for (const key of Object.keys(process.env)) if (/^(?:PROJECTS_|TORA_|OPENAI_|ANTHROPIC_|DEEPSEEK_)/.test(key)) delete process.env[key];
  process.env.TORA_HOME = join(home, 'data');
  const { setModelFetcher } = await core('model-transport.js'), { saveConfig } = await core('config.js');
  const { setBuiltinAuth, setBuiltinCatalog } = await core('builtin-models.js'), { startASAPIServer } = await core('asapi/server.js');
  setBuiltinAuth({ baseURL: 'https://api.cogniticteam.com', authToken: 'added-by-broker' });
  setBuiltinCatalog([{ id: 'deepseek-flash', name: 'DeepSeek', provider: 'deepseek', context: 1048576, maxOutput: 393216, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], enabled: true }]);
  // Nothing in a run may open a window or use the computer it runs on.
  const never = ['swift', 'osascript', 'Google Chrome', 'clang', 'open', 'safaridriver'].map(rule_content => ({ tool_name: 'Bash', rule_content, behavior: 'deny' })).concat({ tool_name: 'Computer', rule_content: null, behavior: 'deny' });
  saveConfig({ injectProjectContext: true, checkpointEnabled: false, hooksEnabled: false, shellSandbox: true, shellNetworkAccess: false, permissionRules: never, mcpServers: {}, maxTurns: 60, toolOutputLimit: 12000 });
  setModelFetcher(async (_url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (!body?.messages) return new Response('', { status: 404 }); // the abuse check and the like
    const text = JSON.stringify(body).replaceAll(realHome, '/Users/tester'), at = Date.now();
    const headers = Object.fromEntries(Object.entries(init.headers).filter(([name]) => name.startsWith('x-t') || name === 'content-type'));
    const response = await fetch(broker + '/v1/chat/completions', { method: 'POST', headers: { ...headers, 'x-eval-run': 'projects' }, body: text, signal: init.signal });
    appendFileSync(join(home, 'requests.jsonl'), JSON.stringify({ at, status: response.status, ms: Date.now() - at, messages: body.messages.length }) + '\n');
    return response;
  });
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => { if (!/^http:\/\/127\.0\.0\.1:/.test(String(url))) throw new Error('blocked network access'); return nativeFetch(url, init); };
  const server = await startASAPIServer({ port: 0, desktopHarness: true });
  process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n');
}

/** Plays coordinator and threads by the book; shows only that this script and the app fit together. */
function fakeBroker() {
  const steps = new Map(); let serial = 0;
  const jobs = {
    slug: ["src/slug.js", "export const slug = text => text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n"],
    price: ["src/price.js", "export function total(items, discount = 0) {\n  const sum = items.reduce((all, item) => all + Math.round(item.price * 100) * item.count, 0);\n  return Math.round(sum * (1 - discount)) / 100;\n}\n"],
    readme: ["README.md", "# shop-tools\n\n`slug(text)` 和 `total(items, discount)`。\n"],
    stats: ["src/stats.js", "export function median(numbers) {\n  if (!numbers.length) return null;\n  const s = [...numbers].sort((a, b) => a - b), m = s.length >> 1;\n  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;\n}\n"],
  };
  return createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks)), text = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
    const system = text(messages[0]), who = /# 你的职责/.test(system) ? 'chat' : /线程「([^」]+)」里工作/.exec(system)?.[1] ?? 'other';
    const n = (steps.get(who) ?? 0) + 1; steps.set(who, n);
    const use = (name, args) => ({ tool_calls: [{ index: 0, id: `f${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    const words = text(messages.findLast(m => m.role === 'user'));
    let delta = { content: '好的，已经完成。' };
    if (who === 'chat') {
      const want = /median/.test(words) ? ['stats'] : /slug/.test(words) && !/Thread results/.test(words) ? ['slug', 'price', 'readme'] : [];
      const next = want.filter(title => !messages.some(m => m.tool_calls?.some(c => c.function.arguments.includes(`"title":"${title}"`))))[0];
      if (next) delta = use('StartThread', { title: next, brief: `do ${next}` });
    } else if (jobs[who]) {
      await sleep(400);
      const done = messages.flatMap(m => m.tool_calls ?? []).map(c => c.function.name);
      const log = messages.filter(m => m.role === 'tool').map(text);
      if (!done.includes('Read')) delta = use('Read', { path: 'README.md' });
      else if (!done.includes('Write')) delta = use('Write', { path: jobs[who][0], content: jobs[who][1] });
      else if (!done.includes('DeliverChanges') && !/已放入/.test(log.at(-1) ?? '')) delta = use('DeliverChanges', {});
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (d, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason }], ...(finish_reason ? { usage: { prompt_tokens: 10, completion_tokens: 2 } } : {}) })}\n\n`);
    send(delta); send({}, delta.tool_calls ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n');
  });
}

async function drive() {
  const flag = name => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
  const fake = process.argv.includes('--fake'), out = flag('--out');
  let broker = flag('--broker') ?? 'http://127.0.0.1:8791', stub = null;
  if (fake) { stub = fakeBroker(); await new Promise(go => stub.listen(0, '127.0.0.1', go)); broker = `http://127.0.0.1:${stub.address().port}`; }
  else { const s = await (await fetch(broker + '/status')).json(); if (!s.signedIn) throw new Error('Sign in on the broker page first'); if (!(s.maxDollars <= 1)) throw new Error('The broker needs a limit of at most 1 dollar'); }
  const spent = async () => fake ? 0 : (await (await fetch(broker + '/status')).json()).dollars;

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-projects-live-'))), work = join(home, 'shop-tools');
  const put = (path, text) => { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); };
  put('package.json', '{"name":"shop-tools","type":"module","scripts":{"test":"node --test"}}\n');
  put('src/slug.js', "// Turns a title into an address: lower case, words joined by single hyphens, none at the ends.\nexport const slug = text => text.replace(' ', '-');\n");
  put('src/price.js', '// total(items, discount): items are { price, count }; discount is a share such as 0.1. Rounded to cents.\nexport function total() { throw new Error("not written yet"); }\n');
  put('test/slug.test.js', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slug } from '../src/slug.js';\ntest('slug', () => { assert.equal(slug('Hello  World!'), 'hello-world'); });\n");
  put('README.md', '# shop-tools\n'); put('CHANGELOG.md', '# 更新记录\n\n');

  let child, base, crashes = 0, log = '';
  const start = async () => {
    child = spawn(process.execPath, [self], { env: { ...process.env, PROJECTS_HOST: JSON.stringify({ home, broker, realHome: process.env.HOME }) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', data => { log = (log + data).slice(-6000); });
    const line = await new Promise((go, no) => { let text = ''; child.stdout.on('data', d => { text += d; const at = text.indexOf('\n'); if (at > 0) go(text.slice(0, at)); }); child.once('exit', code => no(new Error(`app ended: ${code}\n${log}`))); });
    base = `http://127.0.0.1:${JSON.parse(line).port}`;
  };
  const api = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); return { status: res.status, body: await res.json() }; };
  const record = id => JSON.parse(readFileSync(sessionFile(id), 'utf8'));
  const sessionFile = id => { const found = spawnSync('find', [join(home, 'data'), '-name', `${id}.json`], { encoding: 'utf8' }).stdout.trim().split('\n')[0]; if (!found) throw new Error('no record ' + id); return found; };

  const report = { at: new Date().toISOString(), fake, asked: [], phases: [], checks: {} };
  try {
    await start();
    const agent = (await api('GET', '/agent/')).body.agents[0];
    const model = { type: 'tora_official', credential_id: 'tora-official', model: 'deepseek-flash', parameters: { contextWindow: 'max', contextSize: 1048576 } };
    const made = await api('POST', '/projects/', { name: '店铺工具', goal: '把这个小工具库补完整', agent_id: agent.id, chat_model_config: model, model_source: 'official', folders: [work] });
    if (made.status !== 200) throw new Error('project: ' + JSON.stringify(made.body));
    const id = made.body.id, view = async () => (await api('GET', `/projects/${id}`)).body;
    const tell = text => api('POST', '/chat/', { agent_id: agent.id, session_id: made.body.chat_session_id, input: { role: 'user', content: [{ type: 'text', text }] } });
    /** The person's part: agrees to what stays in the project, as the card describes it. */
    const seen = new Set();
    const agree = async project => {
      for (const session of [project.chat_session_id, ...project.threads.map(t => t.id)]) {
        const reply = record(session).display.at(-1), calls = (Array.isArray(reply?.content) ? reply.content : []).filter(block => block.state === 'asking' && !seen.has(block.id));
        for (const call of calls) {
          seen.add(call.id);
          const command = call.name === 'Bash' ? String(JSON.parse(call.input || '{}').command ?? '') : '';
          const confirmed = ['DeliverChanges', 'Write', 'Edit'].includes(call.name) || (call.name === 'Bash' && !/(?:^|[\s"'=])(?:\/(?!dev\/null)|~)|\.\.\/\.\.|\bgit\b|curl|npm i/.test(command.replaceAll(home, '.')));
          report.asked.push({ name: call.name, input: String(call.input).slice(0, 300), confirmed });
          await api('POST', '/chat/', { agent_id: agent.id, session_id: session, input: { type: 'USER_CONFIRM_RESULT', reply_id: reply.id, confirm_results: [{ confirmed, tool_call: { id: call.id } }] } });
        }
      }
    };
    const rest = async (what, minutes, until = null) => {
      const from = Date.now(); let most = 0, calm = 0;
      for (;;) {
        const v = await view(); await agree(v);
        most = Math.max(most, v.threads.filter(t => t.running).length);
        const busy = v.chat.running || v.threads.some(t => t.running || t.state === 'queued');
        if (until?.(v)) return v;
        calm = busy || !v.threads.length ? 0 : calm + 1;
        if (!until && calm >= 6) { report.phases.push({ what, seconds: Math.round((Date.now() - from) / 1000), side_by_side: most, dollars: await spent(), threads: v.threads.map(t => ({ title: t.title, state: t.state, error: t.error, changes: t.changes?.files ?? 0 })) }); return v; }
        if (Date.now() - from > minutes * 60_000) throw new Error(`${what}: still busy after ${minutes} minutes: ${JSON.stringify(v.threads.map(t => [t.title, t.state, t.running, t.waiting]))}`);
        await sleep(500);
      }
    };
    const lastWords = () => { const texts = record(made.body.chat_session_id).display.filter(m => m.role === 'assistant').at(-1)?.content ?? []; return texts.filter(b => b.type === 'text').map(b => b.text).join('\n'); };

    await tell('这个文件夹里有三件互不相关的事，请同时开三个线程做，做好就放回文件夹：\n1. 修好 src/slug.js，要求写在注释里。\n2. 写完 src/price.js 里的 total，按注释来，金额不能有浮点误差。\n3. 在 README.md 里用中文写一节“用法”，介绍 slug 和 total，各给一个例子。\n每件事都在 CHANGELOG.md 末尾加一行说明。');
    const first = await rest('three threads', 12);
    for (const t of first.threads.filter(item => item.changes?.files)) report.phases.push({ by_person: t.title, ...(await api('POST', `/projects/${id}/threads/${t.id}/deliver`, {})).body });
    report.report_1 = lastWords();
    const grade = (name, code) => { const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import assert from 'node:assert/strict';\n${code}`], { cwd: work, encoding: 'utf8', timeout: 20_000 }); report.checks[name] = run.status === 0 || run.stderr.split('\n').find(l => /Error/.test(l)) || 'failed'; };
    report.checks.three_threads = first.threads.length === 3 || first.threads.length;
    grade('slug', "import { slug } from './src/slug.js'; assert.equal(slug('  A  b--C! '), 'a-b-c'); assert.equal(slug('one two three'), 'one-two-three');");
    grade('price', "import { total } from './src/price.js'; assert.equal(total([{price:0.1,count:3},{price:19.99,count:2}]), 40.28); assert.equal(total([{price:10,count:1}], 0.15), 8.5); assert.equal(total([]), 0);");
    const text = path => readFileSync(join(work, path), 'utf8');
    report.checks.readme = /slug/.test(text('README.md')) && /total/.test(text('README.md'));
    report.checks.no_conflict_marks = !/^(?:<{7}|={7}|>{7})/m.test(['README.md', 'CHANGELOG.md', 'src/slug.js', 'src/price.js'].map(text).join('\n'));
    if (!fake) report.checks.changelog_lines = text('CHANGELOG.md').split('\n').filter(l => l.trim() && !l.startsWith('#')).length;

    await tell('再开一个线程：新增 src/stats.js，导出 median(numbers)，空数组返回 null，不改动传入的数组，并写 test/stats.test.js，跑通测试后放回文件夹。');
    await rest('median starts', 5, v => v.threads.length > first.threads.length && v.threads.some(t => t.running && !first.threads.some(old => old.id === t.id)));
    await sleep(fake ? 300 : 6000);
    const during = await view(); child.removeAllListeners('exit'); child.kill('SIGKILL'); crashes++;
    await sleep(500); await start();
    const back = await view();
    report.crash = { running_before: during.threads.filter(t => t.running).length, paused_after: back.paused?.reason ?? null, states: back.threads.map(t => t.state) };
    if (back.paused) await api('POST', `/projects/${id}/continue`, {});
    const last = await rest('after the crash', 10);
    for (const t of last.threads.filter(item => item.changes?.files)) report.phases.push({ by_person: t.title, ...(await api('POST', `/projects/${id}/threads/${t.id}/deliver`, {})).body });
    grade('median', "import { median } from './src/stats.js'; const a = [3,1,2]; assert.equal(median(a), 2); assert.deepEqual(a, [3,1,2]); assert.equal(median([4,1,3,2]), 2.5); assert.equal(median([]), null);");
    const tests = spawnSync(process.execPath, ['--test'], { cwd: work, encoding: 'utf8', timeout: 30_000 }); report.checks.own_tests = tests.status === 0;
    report.report_2 = lastWords(); report.dollars = await spent();
    const requests = existsSync(join(home, 'requests.jsonl')) ? readFileSync(join(home, 'requests.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    report.requests = { all: requests.length, refused: requests.filter(r => r.status !== 200).map(r => r.status) };
    report.files = Object.fromEntries(['CHANGELOG.md', 'README.md', 'src/slug.js', 'src/price.js', 'src/stats.js'].filter(p => existsSync(join(work, p))).map(p => [p, text(p)]));
  } catch (error) { report.failed = String(error.stack ?? error).slice(0, 3000); report.log = log.slice(-2000); }
  finally { child?.removeAllListeners('exit'); child?.kill('SIGKILL'); stub?.close(); }
  report.crashes = crashes;
  if (out) writeFileSync(out, JSON.stringify(report, null, 1)); else console.log(JSON.stringify(report, null, 1));
  const ok = !report.failed && Object.values(report.checks).every(Boolean) && !Object.values(report.checks).some(v => typeof v === 'string');
  console.log(ok ? 'PASS' : 'LOOK', JSON.stringify(report.checks), report.failed?.split('\n')[0] ?? ''); if (ok || fake) rmSync(home, { recursive: true, force: true }); else console.log('kept', home);
  process.exit(ok ? 0 : 1);
}
