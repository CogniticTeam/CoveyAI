// 对话文件夹：新建、重命名、移入/移出、删除文件夹不删对话、不改最近活动时间、旧数据兼容。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-session-folders-'));
process.env.TORA_HOME = home;
const store = await import('../src/asapi/store.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = 'http://127.0.0.1:' + server.address().port;
after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); rmSync(home, { recursive: true, force: true }); });
const call = async (path, method = 'GET', body) => {
	const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
	return { status: res.status, body: await res.json() };
};

test('没有文件夹数据时列表为空（旧数据兼容）', async () => {
	assert.equal(existsSync(join(home, 'asapi', 'session-folders.json')), false);
	assert.deepEqual((await call('/session-folders')).body, { folders: [] });
});

test('新建、重名、空名、超长、重命名', async () => {
	const work = await call('/session-folders', 'POST', { name: '  工作   项目 ' });
	assert.equal(work.status, 200);
	assert.equal(work.body.name, '工作 项目');
	assert.match(work.body.id, /^fld_/);
	assert.equal((await call('/session-folders', 'POST', { name: '工作 项目' })).status, 409);
	assert.equal((await call('/session-folders', 'POST', { name: '   ' })).status, 400);
	assert.equal((await call('/session-folders', 'POST', { name: '长'.repeat(41) })).status, 400);
	const personal = (await call('/session-folders', 'POST', { name: 'Personal' })).body;
	assert.equal((await call('/session-folders/' + personal.id, 'PATCH', { name: 'ＷＯＲＫ 项目' })).status, 200, '名字不同就能改');
	assert.equal((await call('/session-folders/' + personal.id, 'PATCH', { name: '工作 项目' })).status, 409);
	assert.equal((await call('/session-folders/nope', 'PATCH', { name: 'x' })).status, 404);
	const renamed = await call('/session-folders/' + personal.id, 'PATCH', { name: '个人' });
	assert.equal(renamed.body.name, '个人');
	assert.deepEqual((await call('/session-folders')).body.folders.map(f => f.name), ['工作 项目', '个人']);
});

test('移入、移出文件夹不改最近活动；删除文件夹保留对话；与置顶互不影响', async () => {
	const agent = (await call('/agent/')).body.agents[0];
	const [folder] = (await call('/session-folders')).body.folders;
	const made = (await call('/sessions/', 'POST', { agent_id: agent.id })).body;
	const id = made.session_id;
	const path = `/sessions/${id}?agent_id=${agent.id}`;
	const before = store.loadSessionRecord(id).updated_at;
	await new Promise(resolve => setTimeout(resolve, 15));

	assert.equal((await call(path, 'PATCH', { folder_id: 'fld_missing' })).status, 400);
	assert.equal((await call(path, 'PATCH', { folder_id: 42 })).status, 400);
	const moved = await call(path, 'PATCH', { folder_id: folder.id, pinned: true });
	assert.equal(moved.status, 200);
	assert.equal(moved.body.config.folder_id, folder.id);
	assert.ok(moved.body.config.pinned_at);
	assert.equal(moved.body.updated_at, before, '归类不算活动');
	const listed = (await call('/sessions/?agent_id=' + agent.id)).body.sessions.find(view => view.session.id === id);
	assert.equal(listed.session.config.folder_id, folder.id);

	const out = await call(path, 'PATCH', { folder_id: null });
	assert.equal('folder_id' in out.body.config, false);
	assert.ok(out.body.config.pinned_at, '移出文件夹不影响置顶');
	await call(path, 'PATCH', { folder_id: folder.id });

	const removed = await call('/session-folders/' + folder.id, 'DELETE');
	assert.deepEqual(removed.body, { status: 'ok', cleared: 1 });
	const record = store.loadSessionRecord(id);
	assert.ok(record, '对话还在');
	assert.equal('folder_id' in record.config, false);
	assert.equal(record.updated_at, before);
	assert.equal((await call('/session-folders/' + folder.id, 'DELETE')).status, 404);
	assert.deepEqual((await call('/session-folders')).body.folders.map(f => f.name), ['个人']);
});
