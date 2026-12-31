import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'covey-roles-')));
process.env.TORA_HOME = join(base, 'home');
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { applyChanges, changeSet, collectChanges, createCopy } = await import('../src/harness/isolated-workspace.js');
const { ROLES } = await import('../src/harness/roles.js');
after(() => { setModelFetcher(null); rmSync(base, { recursive: true, force: true }); });

let serial = 0;
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `c${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
function project(files = { 'a.txt': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n', 'b.txt': 'b\n' }, { git = true } = {}) {
  const cwd = join(base, `p${++serial}`);
  mkdirSync(cwd);
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(cwd, path, '..'), { recursive: true }); writeFileSync(join(cwd, path), text); }
  if (git) execFileSync('git', ['init', '-q'], { cwd });
  return { cwd, get: path => readFileSync(join(cwd, path), 'utf8'), put: (path, text) => writeFileSync(join(cwd, path), text) };
}
/** `child` answers for sub-agents (their first message starts with CHILD), `parent` for the main run. */
async function run(cwd, { parent, child, mode = 'auto', ask, rules, cfg = {} }) {
  const events = [], requests = { parent: [], child: [] };
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body), who = textOf(body.messages.find(m => m.role === 'user')).startsWith('CHILD') ? 'child' : 'parent';
    requests[who].push(body);
    const message = await (who === 'child' ? child : parent)(body, requests[who].length);
    return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: message.tokens ?? 10, completion_tokens: 1 } });
  });
  for await (const event of runAgent({ cfg: { baseURL: 'https://roles.invalid/v1', apiKey: 'fixture', model: 'fixture', hooksEnabled: false, checkpointEnabled: false, injectProjectContext: false, persistentShell: false, mcpServers: {}, maxTokensBudget: 40000, ...cfg },
    cwd, messages: [{ role: 'user', content: '做事' }], permissionMode: mode, permissionRules: rules, desktopHarness: true, sessionId: 'roles', ...(ask ? { permissionAsk: ask } : {}) })) events.push(event);
  return { events, requests, results: events.filter(e => e.type === 'tool-result'), done: events.at(-1) };
}
const changeId = body => /变更 (chg_\w+)/.exec(body.messages.map(textOf).join('\n'))?.[1];

test('a developer works on a copy; the project changes only when the main agent takes the changes over', async () => {
  const p = project();
  let during;
  const r = await run(p.cwd, {
    parent: (body, n) => n === 1 ? use(['Subagent', { role: 'developer', prompt: 'CHILD 改 b.txt' }]) : n === 2 ? (during = p.get('b.txt'), use(['ApplyChanges', { id: changeId(body) }])) : say('好'),
    child: (_body, n) => n === 1 ? use(['Read', { path: 'b.txt' }]) : n === 2 ? use(['Edit', { path: 'b.txt', old_string: 'b', new_string: 'changed' }], ['Bash', { command: 'rm -rf a.txt; echo new > c.txt; pwd' }]) : say('改好了'),
  });
  assert.equal(during, 'b\n');
  assert.deepEqual([p.get('b.txt'), p.get('c.txt'), existsSync(join(p.cwd, 'a.txt'))], ['changed\n', 'new\n', false]);
  assert.match(r.results[0].result, /共 3 个文件/);
  assert.deepEqual(r.events.filter(e => /^subagent-/.test(e.type)).map(e => e.type.slice(9)).filter((t, i, all) => t !== all[i - 1]), ['started', 'progress', 'completed']);
  assert.ok(r.requests.parent[1].tools.some(t => t.function.name === 'ApplyChanges'));
  assert.ok(!r.requests.child[0].tools.some(t => /Subagent|Computer|Browser|Memory/.test(t.function.name)));
  assert.equal(r.done.verification?.testStatus, undefined);
});

test('commands of a developer cannot write outside its copy', async () => {
  const p = project();
  const r = await run(p.cwd, {
    parent: (_body, n) => n === 1 ? use(['Subagent', { role: 'developer', prompt: 'CHILD x' }]) : say('好'),
    child: (_body, n) => n === 1 ? use(['Bash', { command: `echo hacked > "${p.cwd}/b.txt"` }], ['Write', { path: join(p.cwd, 'b.txt'), content: 'hacked' }], ['Bash', { command: 'git push' }]) : say('没成功'),
  });
  assert.equal(p.get('b.txt'), 'b\n');
  assert.match(r.results[0].result, /没有改动任何文件/);
  assert.match(textOf(r.requests.child[1].messages.at(-1)), /拒绝/);
});

test('taking changes over follows the rules for writing each file, and the person sees which files', async () => {
  const files = { 'a.txt': 'a\n', 'locked/x.txt': 'x\n' };
  const child = (_body, n) => n === 1 ? use(['Bash', { command: 'echo 1 >> a.txt; echo 1 >> locked/x.txt' }]) : say('好');
  const parent = paths => (body, n) => n === 1 ? use(['Subagent', { role: 'developer', prompt: 'CHILD x' }]) : n === 2 ? use(['ApplyChanges', { id: changeId(body), ...paths }]) : say('好');
  let p = project(files);
  const rules = [{ tool_name: 'Write', rule_content: 'locked/**', behavior: 'deny' }];
  await run(p.cwd, { child, parent: parent(), rules });
  assert.equal(p.get('a.txt'), 'a\n');
  p = project(files);
  await run(p.cwd, { child, parent: parent({ paths: ['a.txt'] }), rules });
  assert.deepEqual([p.get('a.txt'), p.get('locked/x.txt')], ['a\n1\n', 'x\n']);
  p = project(files);
  const asked = [];
  await run(p.cwd, { child, parent: parent(), mode: 'default', ask: async info => { asked.push(info); return { confirmed: info.name === 'Subagent' }; } });
  assert.deepEqual(asked.map(a => a.name), ['Subagent', 'ApplyChanges']);
  assert.deepEqual(asked[1].args.files, ['a.txt +1 -0', 'locked/x.txt +1 -0']);
  assert.equal(p.get('a.txt'), 'a\n');
});

test('edits made meanwhile are kept: merged where lines differ, refused where they clash', async () => {
  const p = project(), sessionId = 'm';
  const copy = await createCopy({ root: p.cwd, sessionId });
  writeFileSync(join(copy.work, 'a.txt'), p.get('a.txt').replace('one', 'ONE'));
  writeFileSync(join(copy.work, 'b.txt'), 'theirs\n');
  await collectChanges(copy.id);
  p.put('a.txt', p.get('a.txt').replace('seven', 'SEVEN'));
  p.put('b.txt', 'mine\n');
  const set = changeSet(copy.id, sessionId);
  assert.deepEqual(await applyChanges(set), { applied: [], merged: [], conflicts: ['b.txt'] });
  assert.match(p.get('a.txt'), /^one/);
  assert.deepEqual(await applyChanges(set, { skipConflicts: true }), { applied: ['a.txt'], merged: ['a.txt'], conflicts: ['b.txt'] });
  assert.match(p.get('a.txt'), /^ONE[\s\S]*SEVEN/);
  assert.equal(p.get('b.txt'), 'mine\n');
  assert.equal(changeSet(copy.id, 'someone else'), null);
});

test('the copy leaves out ignored files, secrets and links, and nothing is written through a link', async () => {
  const p = project({ 'a.txt': 'a', '.gitignore': '.env\nout.log\n', '.env': 'KEY=1' });
  symlinkSync(join(base, 'home'), join(p.cwd, 'link'));
  const copy = await createCopy({ root: p.cwd, sessionId: 's' });
  assert.deepEqual(readdirSync(copy.work).sort(), ['.gitignore', 'a.txt']);
  writeFileSync(join(copy.work, 'out.log'), 'x');
  mkdirSync(join(copy.work, 'link')); writeFileSync(join(copy.work, 'link', 'x.txt'), 'x');
  assert.deepEqual((await collectChanges(copy.id)).map(c => c.path), ['link/x.txt']);
  assert.deepEqual((await applyChanges(changeSet(copy.id, 's'), { skipConflicts: true })).conflicts, ['link/x.txt']);
  const plain = project({ 'a.txt': 'a', '.env.local': 'KEY=1', 'node_modules/x/index.js': '' }, { git: false });
  assert.deepEqual(readdirSync((await createCopy({ root: plain.cwd })).work).sort(), ['a.txt', 'node_modules']);
});

test('roles that only look get no way to change anything, whatever the main mode is', async () => {
  for (const [name, role] of Object.entries(ROLES)) if (role.access === 'read') assert.ok(!role.tools.some(t => ['Write', 'Edit', 'Bash'].includes(t)), name);
  const p = project();
  const r = await run(p.cwd, { mode: 'bypass',
    parent: (_body, n) => n === 1 ? use(['Subagent', { role: 'reviewer', prompt: 'CHILD x' }]) : say('好'),
    child: (_body, n) => n === 1 ? use(['Write', { path: 'b.txt', content: 'x' }], ['Git', { subcommand: 'reset', args: ['--hard'] }]) : say('没有发现问题') });
  assert.equal(p.get('b.txt'), 'b\n');
  assert.match(r.results[0].result, /没有发现问题/);
});

test('a sub-agent that uses too much hands back what it has, and only so many may be started', async () => {
  const p = project();
  let r = await run(p.cwd, { parent: (_body, n) => n === 1 ? use(['Subagent', { role: 'explorer', prompt: 'CHILD x' }]) : say('好'),
    child: () => ({ ...use(['Read', { path: 'a.txt' }]), content: '已经看到一部分', tokens: 250_000 }) });
  assert.match(r.results[0].result, /用量达到单个子代理的上限[\s\S]*已经看到一部分/);
  assert.equal(r.requests.child.length, 4, 'one more to say what it found');
  r = await run(p.cwd, { parent: (_body, n) => n === 1 ? use(...Array.from({ length: 18 }, (_, i) => ['Subagent', { role: 'explorer', prompt: `CHILD ${i}` }])) : say('好'), child: () => say('ok') });
  assert.equal(r.requests.child.length, 16);
  assert.equal(r.results.filter(e => !e.ok).length, 2);
});
