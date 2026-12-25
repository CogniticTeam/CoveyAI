// Agent roles were removed as a whole. Older profiles may still hold user-created roles,
// their sessions, and team workers in agents.json: roles move to an archive file, team
// workers stay, and conversations of a removed role open under the built-in Covey agent.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-role-retirement-'));
process.env.TORA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

const asapi = join(home, 'asapi');
mkdirSync(join(asapi, 'sessions'), { recursive: true });
const data = (name, extra = {}) => ({
  name, avatar: null, personality: 'gentle', chat_model_config: null, system_prompt: `${name} instructions`,
  context_config: { trigger_ratio: 0.8, reserve_ratio: 0.2, tool_result_limit: 6000 },
  react_config: { max_iters: 40, stop_on_reject: true },
  review_config: { enabled: false, max_rounds: 1, min_tool_calls: 1, only_after_mutation: true },
  invite_config: { invitable: false, invite_description: null }, ...extra,
});
const at = '2026-12-01T00:00:00.000Z';
writeFileSync(join(asapi, 'agents.json'), JSON.stringify([
  { id: 'builtin', created_at: at, updated_at: at, user_id: 'local', editable: false, builtin: 'covey', role_version: 2, data: { ...data('Covey'), personality: '', system_prompt: '' } },
  { id: 'my-role', created_at: at, updated_at: at, user_id: 'local', editable: true, role_version: 2, data: data('Ada', { avatar: 'data:image/png;base64,AAAA' }) },
  { id: 'worker', created_at: at, updated_at: at, user_id: 'local', editable: true, role_version: 2, data: data('Researcher') },
]));
writeFileSync(join(home, 'teams.json'), JSON.stringify([{ id: 'team-1', name: 'T', leader_session_id: 's0', leader_agent_id: 'builtin', member_ids: ['worker'] }]));
writeFileSync(join(asapi, 'sessions', 'role-session.json'), JSON.stringify({
  id: 'role-session', agent_id: 'my-role', created_at: at, updated_at: at, user_id: 'local',
  config: { name: 'Old role chat', chat_model_config: null }, state: {}, display: [], internal: [],
}));

const store = await import('../src/asapi/store.js');

test('user roles are archived, team workers stay, and role fields are dropped', () => {
  const agents = store.listAgents();
  assert.deepEqual(agents.map(agent => agent.id), ['builtin', 'worker']);
  for (const agent of agents) {
    assert.equal('avatar' in agent.data, false);
    assert.equal('personality' in agent.data, false);
  }
  assert.equal(agents[1].data.system_prompt, 'Researcher instructions');
  const archive = JSON.parse(readFileSync(join(asapi, 'agents-retired-roles.json'), 'utf8'));
  assert.deepEqual(archive.map(agent => agent.id), ['my-role']);
  assert.equal(archive[0].data.personality, 'gentle', 'the archive keeps the original role untouched');
  // A second read does not archive twice.
  store.listAgents();
  assert.equal(JSON.parse(readFileSync(join(asapi, 'agents-retired-roles.json'), 'utf8')).length, 1);
});

test('conversations of a removed role open under the built-in agent', () => {
  assert.equal(store.loadSessionRecord('role-session').agent_id, 'builtin');
  assert.equal(store.getAgent('my-role').id, 'builtin');
  assert.equal(store.canonicalAgentId('my-role'), 'builtin');
  assert.equal(store.canonicalAgentId('worker'), 'worker');
  assert.equal(store.getAgent('unknown'), null);
  assert.ok(existsSync(join(asapi, 'sessions', 'role-session.json')), 'the session file is not deleted');
});

test('internal agents created now are team workers, not editable roles', () => {
  const agent = store.createAgent({ origin: 'team', name: 'Tester', personality: 'ignored', avatar: 'ignored' });
  assert.equal(agent.origin, 'team');
  assert.equal(agent.editable, false);
  assert.equal('personality' in agent.data, false);
  assert.equal('avatar' in agent.data, false);
  assert.ok(store.listAgents().some(item => item.id === agent.id), 'a team worker is not archived');
  assert.equal(typeof store.updateAgent, 'undefined');
  assert.equal(typeof store.deleteAgent, 'undefined');
});
