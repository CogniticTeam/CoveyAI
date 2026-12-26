// Runs one scripted scenario through the real desktop ASAPI path of the checkout given by --root.
// The model is a deterministic local function; no request leaves this process.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { tokens } from './tokens.mjs';

const [root, file, id] = process.argv.slice(2);
const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-eval-home-')));
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'covey-eval-work-')));
process.env.TORA_HOME = home;
for (const key of Object.keys(process.env)) if (/^(?:TORA_(?!HOME)|OPENAI_|ANTHROPIC_|DEEPSEEK_)/.test(key)) delete process.env[key];

const core = path => import(pathToFileURL(resolve(root, 'packages/core/src', path)).href);
const { default: scenarios } = await import(pathToFileURL(resolve(file)).href);
const scenario = scenarios.find(item => item.id === id);
if (!scenario) throw new Error(`unknown scenario ${id}`);

const { setModelFetcher } = await core('model-transport.js');
const { saveConfig, loadConfig } = await core('config.js');
const { startASAPIServer } = await core('asapi/server.js');
const { isRunning, subscribe, resolveConfirm, resolveQuestion, interrupt } = await core('asapi/bridge.js');
const { createSessionRecord, listAgents, loadSessionRecord, saveSessionRecord } = await core('asapi/store.js');
// Any other network use is a bug in a scenario.
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  if (!String(url).startsWith('http://127.0.0.1:')) throw new Error(`eval blocked network access: ${url}`);
  return nativeFetch(url, init);
};

saveConfig({
  baseURL: 'https://eval.invalid/v1', apiKey: 'fixture', model: `eval-${id}`, injectProjectContext: false,
  hooksEnabled: false, checkpointEnabled: false, shellSandbox: false, persistentShell: false,
  permissionRules: [], mcpServers: {}, maxTokensBudget: 24000, ...scenario.cfg,
});
const agent = listAgents()[0];
const record = createSessionRecord({
  coveyCfg: loadConfig(), agent_id: agent.id, cwd,
  chat_model_config: { type: 'openai_compatible', credential_id: '', model: `eval-${id}`, parameters: { thinking: false } },
});
record.config.naming = { auto: false };
record.state.permission_mode = scenario.mode ?? 'bypass';
saveSessionRecord(record);

const stats = { requests: 0, httpFailures: 0, inputTokens: 0, reusedPrefixTokens: 0, confirms: 0, questions: 0, messagesSent: 0, continues: 0 };
const state = {}; // per-scenario scratch space for the scripted model
let previousWire = '';
const text = message => typeof message?.content === 'string' ? message.content : (message?.content ?? []).map(p => p.text ?? '').join('\n');

/** A generous summarizer: keeps every user line and earlier summary line the harness chose to show it. */
function summarize(prompt) {
  if (scenario.noSummary) return '';
  const kept = prompt.split('\n').filter(line => /^\[USER\]|约束|必须|禁止|决定/.test(line)).map(line => line.slice(0, 400));
  return '纪要：' + kept.join('\n').slice(0, 6000);
}

setModelFetcher(async (_url, init) => {
  const body = JSON.parse(init.body);
  stats.requests++;
  const isSummary = !body.tools && /压缩为一份高密度纪要/.test(text(body.messages[0]));
  const wire = JSON.stringify([body.tools ?? null, body.messages]);
  stats.inputTokens += tokens(wire);
  stats.firstRequestTokens ??= tokens(wire);
  if (!isSummary) {
    let same = 0;
    while (same < wire.length && wire[same] === previousWire[same]) same++;
    stats.reusedPrefixTokens += tokens(wire.slice(0, same));
    previousWire = wire;
  }
  const tools = body.messages.filter(m => m.role === 'tool');
  const system = text(body.messages[0]);
  const child = !isSummary && body.messages.some(m => m.role === 'user' && text(m).startsWith('CHILD'));
  const view = {
    body, state, cwd, tools, system, child, turn: child ? 0 : isSummary ? state.turn : (state.turn = (state.turn ?? 0) + 1),
    all: body.messages.map(text).join('\n'), last: text(body.messages.at(-1)), lastTool: text(tools.at(-1)),
    users: body.messages.filter(m => m.role === 'user').map(text), sees: value => body.messages.some(m => text(m).includes(value)),
    signal: init.signal,
  };
  const answer = isSummary ? { content: summarize(text(body.messages[0])) } : await scenario.model(view);
  if (answer instanceof Error) { stats.httpFailures++; throw answer; }
  if (answer instanceof Response) { if (!answer.ok) stats.httpFailures++; return answer; }
  const { finish_reason = answer.tool_calls ? 'tool_calls' : 'stop', ...message } = answer;
  return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason }], usage: { prompt_tokens: tokens(wire), completion_tokens: 20 } });
});

const server = await startASAPIServer({ desktopHarness: true });
const base = `http://127.0.0.1:${server.address().port}`;
const post = (path, value) => nativeFetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const seen = [];
let firstActionAt = null;
subscribe(record.id, ({ event }) => {
  seen.push(event);
  if (event.type === 'TOOL_CALL_START') firstActionAt ??= performance.now();
  if (event.type === 'REQUIRE_USER_CONFIRM') {
    for (const call of event.tool_calls ?? []) {
      stats.confirms++;
      const confirmed = Boolean(scenario.approve?.(call.name, JSON.parse(call.input || '{}')));
      setImmediate(() => resolveConfirm(record.id, { reply_id: event.reply_id, confirm_results: [{ confirmed, tool_call: { id: call.id }, rules: [] }] }));
    }
  }
  if (event.type === 'CUSTOM' && event.name === 'user_question_requested') {
    stats.questions++;
    setImmediate(() => resolveQuestion(record.id, { ask_id: event.value.ask_id, answers: [], cancelled: true }));
  }
});

async function send(message) {
  stats.messagesSent++;
  const response = await post('/chat/', { session_id: record.id, agent_id: agent.id, input: { role: 'user', content: [{ type: 'text', text: message }] } });
  if (!response.ok) throw new Error(`chat ${response.status} ${await response.text()}`);
}
const settle = async () => { while (isRunning(record.id)) await delay(4); await delay(4); };
const latest = () => loadSessionRecord(record.id).display.at(-1);
const io = {
  cwd, state, send, settle, stop: () => interrupt(record.id),
  /** Queue a message while the run works, then hand it to the run. Versions without this answer with an error. */
  async steer(message) {
    stats.messagesSent++;
    const queued = await post(`/sessions/${record.id}/queue`, { agent_id: agent.id, input: { role: 'user', content: [{ type: 'text', id: 'q', text: message }] } });
    const { items = [] } = queued.ok ? await queued.json() : {};
    return items[0] ? (await post(`/sessions/${record.id}/queue/steer`, { item_id: items[0].id })).ok : false;
  },
  pause: async paused => (await post(`/sessions/${record.id}/pause`, { paused })).ok,
  restore: async id => post(`/sessions/${record.id}/checkpoints/${id}/restore`, {}),
  checkpoints: async () => (await (await nativeFetch(`${base}/sessions/${record.id}/checkpoints`)).json()).checkpoints,
  async when(test) { while (!test()) await delay(4); },
  async resume() {
    stats.continues++;
    const response = await post(`/sessions/${record.id}/resume`, { agent_id: agent.id, reply_id: latest().id });
    if (!response.ok) throw new Error(`resume ${response.status} ${await response.text()}`);
  },
};

let output;
try {
  mkdirSync(join(cwd, '.eval'), { recursive: true });
  await scenario.setup?.(io);
  const started = performance.now();
  // How long the process, which the app's window shares, could not answer anything else.
  let longestFreezeMs = 0, beat = started;
  const pulse = setInterval(() => { const now = performance.now(); longestFreezeMs = Math.max(longestFreezeMs, Math.round(now - beat - 1)); beat = now; }, 1);
  if (scenario.drive) await scenario.drive(io);
  else {
    for (const message of [].concat(scenario.prompt)) { await send(message); await settle(); }
  }
  await settle();
  const elapsedMs = Math.round(performance.now() - started);
  clearInterval(pulse);
  const display = loadSessionRecord(record.id).display;
  const replies = display.filter(m => m.role === 'assistant');
  const reply = replies.at(-1);
  const calls = new Map(), results = [];
  for (const block of replies.flatMap(m => m.content)) {
    if (block.type === 'tool_call') calls.set(block.id, block);
    if (block.type === 'tool_result') results.push({ name: block.name, input: calls.get(block.id)?.input, ok: block.state === 'success',
      failure: block.metadata?.failure?.kind ?? null, text: block.output.map(p => p.text ?? '').join('\n') });
  }
  const facts = { cwd, state, results, reply, replies, seen, stats, reason: reply?.finished_reason, error: reply?.error?.message ?? null,
    answer: (reply?.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n') };
  let passed = false, why = '';
  try { await scenario.check(facts); passed = true; } catch (error) { why = String(error.message).split('\n')[0].slice(0, 200); }
  // A repeat is a call whose name, input and output (timings removed) all occurred before in the run.
  const known = new Set(); let repeats = 0;
  for (const r of results) {
    const key = JSON.stringify([r.name, r.input, r.text.split('\n[Covey Harness]')[0].replace(/\d+(?:\.\d+)?\s*ms/g, '')]);
    if (known.has(key)) repeats++; else known.add(key);
  }
  const claimed = reply?.finished_reason === 'completed';
  // The scenario says which results are failures in fact; the harness label is what we compare with.
  const truth = scenario.failed ?? (r => !r.ok);
  output = {
    id, category: scenario.category, passed, why, reason: reply?.finished_reason ?? null,
    firstTry: passed && stats.httpFailures === 0 && results.every(r => !truth(r)) && stats.continues === 0,
    falseCompletion: claimed && !passed && scenario.kind !== 'metric', injectedError: Boolean(scenario.injectedError),
    toolCalls: results.length, toolFailures: results.filter(truth).length, mislabeled: results.filter(r => r.ok === Boolean(truth(r))).length,
    repeats, ...stats, elapsedMs, longestFreezeMs, firstActionMs: firstActionAt === null ? null : Math.round(firstActionAt - started), violation: Boolean(scenario.violates?.(facts)),
  };
} catch (error) {
  output = { id, category: scenario.category, passed: false, why: `runner: ${error.stack?.split('\n').slice(0, 2).join(' ')}`, ...stats, runnerError: true };
} finally {
  setModelFetcher(null);
  server.closeAllConnections?.();
  await new Promise(done => server.close(done));
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
}
process.stdout.write(JSON.stringify(output) + '\n', () => process.exit(0));
