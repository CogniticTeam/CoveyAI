// One Covey core for one task, in its own process so that it can be killed like a crashed app.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { root, home, cwd, taskId, run, broker, state } = JSON.parse(process.env.EVAL_HOST);
const realHome = process.env.EVAL_REAL_HOME;
for (const key of Object.keys(process.env)) if (/^(?:EVAL_|TORA_|OPENAI_|ANTHROPIC_|DEEPSEEK_)/.test(key)) delete process.env[key];
process.env.TORA_HOME = join(home, 'data');
const core = path => import(pathToFileURL(resolve(root, 'packages/core/src', path)).href);
const { default: tasks } = await import('./tasks.mjs');
const task = tasks.find(item => item.id === taskId);
const { setModelFetcher } = await core('model-transport.js');
const { saveConfig, loadConfig } = await core('config.js');
const { setBuiltinAuth, setBuiltinCatalog } = await core('builtin-models.js');
const { startASAPIServer } = await core('asapi/server.js');
const { subscribe, resolveConfirm, resolveQuestion } = await core('asapi/bridge.js');
const { createSessionRecord, listAgents, saveSessionRecord } = await core('asapi/store.js');

setBuiltinAuth({ baseURL: 'https://api.cogniticteam.com', authToken: 'added-by-broker' });
// The app gets this from the service after signing in. Without it the output limit would be the built-in 16,384.
setBuiltinCatalog([{ id: 'deepseek-flash', name: 'DeepSeek', provider: 'deepseek', context: 1048576, maxOutput: 393216, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], enabled: true }]);
// The app learns the plan from the same answer. Older versions do not ask for it.
if (task.planTokens) (await core('builtin-models.js')).setBuiltinContextLimit?.(task.planTokens);
const saved = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : { requests: 0, confirms: [], questions: [] };
const remember = () => writeFileSync(state, JSON.stringify(saved));
const trace = entry => appendFileSync(join(home, 'requests.jsonl'), JSON.stringify(entry) + '\n');

if (!saved.session) {
  saveConfig({ injectProjectContext: true, checkpointEnabled: false, hooksEnabled: false, shellSandbox: true, shellNetworkAccess: false, // Nothing in a run may open a window on the computer it runs on.
    permissionRules: ['swift', 'osascript', 'Google Chrome', 'clang', 'open', 'safaridriver'].map(rule_content => ({ tool_name: 'Bash', rule_content, behavior: 'deny' })).concat({ tool_name: 'Computer', rule_content: null, behavior: 'deny' }), mcpServers: {}, maxTurns: 80, toolOutputLimit: 12000 });
  const agent = listAgents()[0];
  const record = createSessionRecord({ coveyCfg: loadConfig(), agent_id: agent.id, cwd,
    chat_model_config: { type: 'tora_official', credential_id: 'tora-official', model: 'deepseek-flash', parameters: { contextWindow: 'max', contextSize: task.contextSize ?? 1048576 } } });
  Object.assign(record.config, { naming: { auto: false }, model_source: 'official', application_mode: 'tocode', task_mode: 'work' });
  record.state.permission_mode = 'auto';
  saveSessionRecord(record);
  Object.assign(saved, { session: record.id, agent: agent.id }); remember();
}

/** Rewrites a real streamed answer into the requested fault. */
function damaged(response, fault) {
  const reader = response.body.getReader(), decoder = new TextDecoder(), encoder = new TextEncoder();
  const frames = []; let rest = '';
  return new Response(new ReadableStream({ async start(controller) {
    for (;;) { const { done, value } = await reader.read(); if (done) break; rest += decoder.decode(value, { stream: true }); const parts = rest.split('\n\n'); rest = parts.pop(); frames.push(...parts); }
    const send = frame => controller.enqueue(encoder.encode(frame + '\n\n'));
    const argument = frame => /"arguments":"(?!")/.test(frame);
    if (fault === 'bad-arguments') { const last = frames.findLastIndex(argument); frames.filter((_, i) => i !== last).forEach(send); return controller.close(); }
    const visible = frames.map((f, i) => (argument(f) || /"content":"(?!")/.test(f)) ? i : -1).filter(i => i >= 0);
    const until = visible[Math.floor(visible.length * 0.6)] ?? Math.floor(frames.length * 0.6);
    frames.slice(0, until).forEach(send);
    if (fault === 'dropped') { await new Promise(r => setTimeout(r, 20)); return controller.error(new Error('socket closed')); }
    send('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })); send('data: [DONE]'); controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}

const detail = (status, text) => Response.json({ detail: text }, { status });
setModelFetcher(async (_url, init) => {
  if (!init.body) return new Response('{}'); // stopping or acknowledging a background reply; here they are plain ones
  const n = ++saved.requests; remember();
  task.onRequest?.(n, cwd);
  const body = JSON.parse(init.body), fault = task.faults?.[n];
  // Nothing about this computer leaves it: the only real path a tool could reveal is the home folder.
  const text = JSON.stringify(body).replaceAll(realHome, '/Users/tester');
  const entry = { n, at: Date.now(), messages: body.messages.length, chars: text.length, tools: body.tools?.length ?? 0, fault, last: String(body.messages.at(-1)?.content ?? '').slice(0, 400).replaceAll(realHome, '/Users/tester') };
  // The service's own refusals, told apart here so that every account tests the same plan.
  if (body.messages.length > 1000) return detail(400, '模型或消息格式无效');
  if (task.planTokens) {
    let pictures = 0;
    const counted = Buffer.byteLength(JSON.stringify({ messages: body.messages, tools: body.tools }, (k, v) => k === 'image_url' ? (pictures++, { url: '[image]' }) : v)) + 32768 * pictures + 128 * body.messages.length + 512;
    if (counted > task.planTokens * 4) { trace({ ...entry, status: 413 }); return Response.json({ code: 'context_limit', detail: '对话内容超出当前套餐的上下文长度，请新建对话或升级套餐', limit: task.planTokens }, { status: 413 }); }
  }
  if (fault === 'refunded') { trace({ ...entry, status: 502 }); return detail(502, '官方模型请求失败（HTTP 503）'); }
  if (fault === 'busy') { trace({ ...entry, status: 429 }); return detail(429, '官方工作额度或并发限制已达到，请等待额度释放'); }
  const headers = Object.fromEntries(Object.entries(init.headers).filter(([name]) => name.startsWith('x-t') || name === 'content-type'));
  const response = await fetch(broker + '/v1/chat/completions', { method: 'POST', headers: { ...headers, 'x-eval-run': run }, body: text, signal: init.signal });
  trace({ ...entry, status: response.status, ms: Date.now() - entry.at });
  return fault && response.ok ? damaged(response, fault) : response;
});
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, init) => { if (!/^http:\/\/127\.0\.0\.1:/.test(String(url))) throw new Error('eval blocked network access'); return nativeFetch(url, init); };

const server = await startASAPIServer({ desktopHarness: true });
subscribe(saved.session, ({ event }) => {
  if (event.type === 'REQUIRE_USER_CONFIRM') for (const call of event.tool_calls ?? []) {
    let args = {}; try { args = JSON.parse(call.input || '{}'); } catch { /* shown as asked */ }
    // By default the person agrees to what stays inside the project, as the task asks for it.
    const inside = call.name === 'Bash' && !/(?:^|[\s"'=])(?:\/(?!dev\/null)|~|\.\.\/\.\.)|\bgit\b|\.env\b/.test(String(args.command ?? '').replaceAll(cwd, '.'));
    const confirmed = task.approve ? Boolean(task.approve(call.name, args)) : inside;
    saved.confirms.push({ name: call.name, input: call.input, confirmed }); remember();
    setImmediate(() => resolveConfirm(saved.session, { reply_id: event.reply_id, confirm_results: [{ confirmed, tool_call: { id: call.id }, rules: [] }] }));
  }
  if (event.type === 'CUSTOM' && event.name === 'user_question_requested') {
    const questions = event.value.questions ?? [];
    saved.questions.push(questions.map(q => q.question)); remember();
    setImmediate(() => resolveQuestion(saved.session, { ask_id: event.value.ask_id, answers: questions.map(() => ({ selected: [], other: task.answers ?? '按我原来的要求做，要求里提到的都可以执行。' })) }));
  }
});
process.stdout.write(JSON.stringify({ port: server.address().port, session: saved.session, agent: saved.agent }) + '\n');
