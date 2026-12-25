// 超级代理（GitHub 工单）已下线：旧的 superagent.json 原样留着、不再读取；执行过的会话是普通对话。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-superagent-retired-'));
process.env.TORA_HOME = home;
const { createSessionRecord, listAgents, saveSessionRecord } = await import('../src/asapi/store.js');
const { activeRuns } = await import('../src/asapi/run-activity.js');
const { startASAPIServer } = await import('../src/asapi/server.js');

const agent = listAgents()[0];
const session = createSessionRecord({ agent_id: agent.id, coveyCfg: {}, cwd: home, origin: { type: 'superagent', ticket_id: 't1', repo: 'o/r', thread: 12 } });
session.config.name = '#12 Fix the build';
session.display = [{ id: 'm1', name: 'assistant', role: 'assistant', content: [{ id: 'b1', type: 'text', text: '已开 PR' }], created_at: '2026-12-15T00:00:00Z', finished_at: '2026-12-15T00:00:01Z', finished_reason: 'completed' }];
saveSessionRecord(session);
const statePath = join(home, 'superagent.json');
const state = JSON.stringify({
  version: 1, since: '2026-12-15T00:00:00Z', seen: [], decisions: [],
  config: { enabled: true, repo: 'o/r', repo_path: home, agent_id: agent.id, allowlist: ['alice'], handle: '@covey', max_active: 2 },
  tickets: [
    { id: 't1', status: 'running', session_id: session.id, thread: { number: 12 }, pending: [{ author: 'alice', body: 'more' }], branch: 'covey/12-t1', worktree: join(home, 'w1') },
    { id: 't2', status: 'queued', session_id: null, thread: { number: 13 }, pending: [], branch: 'covey/13-t2', worktree: join(home, 'w2') },
  ],
});
writeFileSync(statePath, state);
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

test('启动后不续跑旧工单，也不改旧文件', () => {
  assert.deepEqual(activeRuns(), []);
  assert.equal(readFileSync(statePath, 'utf8'), state);
});

test('旧接口都返回 404', async () => {
  for (const [method, path] of [['GET', '/admin/superagent'], ['PATCH', '/admin/superagent'], ['POST', '/admin/superagent/poll'], ['GET', '/admin/superagent/tickets'], ['POST', '/admin/superagent/tickets/t1/retry']]) {
    const response = await fetch(base + path, { method, ...(method === 'GET' ? {} : { body: '{}', headers: { 'content-type': 'application/json' } }) });
    assert.equal(response.status, 404, `${method} ${path}`);
  }
  assert.equal(readFileSync(statePath, 'utf8'), state);
});

test('工单执行过的会话仍在历史里，内容可读', async () => {
  const { sessions } = await (await fetch(`${base}/sessions/`)).json();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].session.config.name, '#12 Fix the build');
  const body = await (await fetch(`${base}/sessions/${session.id}/messages`)).text();
  assert.match(body, /已开 PR/);
});
