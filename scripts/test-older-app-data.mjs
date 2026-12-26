// Conversations written by this version, then used by an older one, then by this one again: nothing may fail or get lost.
// Every step is its own process on one throwaway data folder with a stand-in model; no real data is read.
// Usage: node scripts/test-older-app-data.mjs <folder with the older packages/core>
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (process.env.STEP) await step(process.env.STEP); else drive(resolve(process.argv[2] ?? ''));

async function step(name) {
	const home = process.env.TORA_HOME, core = path => import(pathToFileURL(join(process.env.CORE, 'packages/core/src', path)).href);
	const { setModelFetcher } = await core('model-transport.js'), { startASAPIServer } = await core('asapi/server.js');
	const asked = []; let count = 0, hang = false;
	setModelFetcher(async (_url, init) => {
		const body = JSON.parse(String(init?.body ?? '{}'));
		if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }] });
		asked.push(JSON.stringify(body.messages));
		const say = value => `data: ${JSON.stringify(value)}\n\n`, head = say({ choices: [{ index: 0, delta: { content: `${name}答${++count}` } }] });
		if (hang) return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(head)); } }), { headers: { 'content-type': 'text/event-stream' } });
		return new Response(head + say({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
	});
	const server = await startASAPIServer({ port: 0, desktopHarness: true }), base = `http://127.0.0.1:${server.address().port}`;
	const call = async (method, path, body, ok = true) => {
		const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), value = await response.json();
		if (ok) assert.ok(response.ok, `${name} ${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
		return value;
	};
	const agent_id = (await call('GET', '/agent/')).agents[0].id, input = text => ({ role: 'user', content: [{ type: 'text', id: 't', text }] });
	const read = async id => { for (let i = 0; i < 300; i++) { const r = await call('GET', `/sessions/${id}/messages`); if (!r.is_running) return r.messages; await new Promise(done => setTimeout(done, 20)); } throw Error('did not finish'); };
	const say = async (id, text) => { await call('POST', '/chat/', { agent_id, session_id: id, input: input(text) }); return read(id); };
	const create = async title => { const { session_id } = await call('POST', '/sessions/', { agent_id }); await call('PATCH', `/sessions/${session_id}`, { name: title }); return session_id; };
	const queue = (id, text) => call('POST', `/sessions/${id}/queue`, { agent_id, input: input(text) });
	const words = messages => messages.map(message => message.content.filter(block => block.type === 'text').map(block => block.text).join(''));
	const state = existsSync(join(home, 'ids.json')) ? JSON.parse(readFileSync(join(home, 'ids.json'), 'utf8')) : {};
	const versions = async id => Object.values((await call('GET', `/sessions/${id}/reply-versions`)).versions);

	if (name === 'new') {
		// Two answers to the last question, the older one shown.
		state.versions = await create('多版本'); let messages = await say(state.versions, '甲问');
		await call('POST', `/sessions/${state.versions}/messages/${messages[1].id}/regenerate`, {}); messages = await read(state.versions);
		await call('POST', `/sessions/${state.versions}/reply-versions/${messages[0].id}`, { index: 0 });
		// The same again: here the older app deletes the answer, and there the question.
		for (const key of ['cut', 'gone']) { state[key] = await create(key); const m = await say(state[key], `${key}问`); await call('POST', `/sessions/${state[key]}/messages/${m[1].id}/regenerate`, {}); await read(state[key]); }
		state.source = await create('原对话'); const first = await say(state.source, '乙问'); await say(state.source, '丙问');
		state.branch = (await call('POST', `/sessions/${state.source}/messages/${first[1].id}/branch`, {})).session_id;
		state.edited = (await call('POST', `/sessions/${state.source}/messages/${first[0].id}/edit`, { text: '乙问改' })).session_id; await read(state.edited);
		// Quit while a reply runs, with messages waiting; and while an answer is asked for again.
		state.queued = await create('排队'); state.dropped = await create('旧版会删'); state.again = await create('重答时退出');
		const r = await say(state.again, '丁问'); hang = true;
		for (const id of [state.queued, state.dropped]) { await call('POST', '/chat/', { agent_id, session_id: id, input: input('戊问') }); await queue(id, `排队的话-${id}`); }
		await call('POST', `/sessions/${state.again}/messages/${r[1].id}/regenerate`, {});
		await new Promise(done => setTimeout(done, 1900)); // long enough for progress to be saved
		state.before = Object.fromEntries(await Promise.all(['versions', 'cut', 'gone', 'source', 'branch', 'edited', 'queued', 'again'].map(async key => [key, words((await call('GET', `/sessions/${state[key]}/messages`)).messages)])));
		writeFileSync(join(home, 'ids.json'), JSON.stringify(state));
		process.kill(process.pid, 'SIGKILL');
	}
	if (name === 'old') {
		const list = (await call('GET', `/sessions/?agent_id=${agent_id}`)).sessions; assert.equal(list.length, 9, 'every conversation is listed');
		for (const [key, before] of Object.entries(state.before)) assert.deepEqual(words(await read(state[key])), before, `${key} reads the same`);
		state.after = {};
		for (const key of ['versions', 'source', 'branch', 'edited', 'queued', 'again']) {
			state.after[key] = words(await say(state[key], `旧版问-${key}`)); assert.deepEqual(state.after[key].slice(0, state.before[key].length), state.before[key], `${key} goes on`);
			assert.ok(asked.at(-1).includes(`旧版问-${key}`));
			await call('PATCH', `/sessions/${state[key]}`, { name: `旧版改名-${key}` });
		}
		assert.ok(asked.some(body => body.includes('乙问改')), 'the model still knows the edited question');
		const cut = await read(state.cut), gone = await read(state.gone);
		await call('DELETE', `/sessions/${state.cut}/messages/${cut[1].id}`); await call('DELETE', `/sessions/${state.gone}/messages/${gone[0].id}`);
		await call('POST', `/sessions/${state.versions}/fork`, {}); await call('GET', `/sessions/${state.source}/export`); await call('GET', '/sessions/search?q=旧版问');
		await call('DELETE', `/sessions/${state.dropped}`);
	}
	if (name === 'back') {
		for (const key of Object.keys(state.after)) {
			const view = await call('GET', `/sessions/${state[key]}`); assert.equal(view.session.config.name, `旧版改名-${key}`);
			assert.deepEqual(words(await read(state[key])), state.after[key], `${key} kept what the older app wrote`);
		}
		const [kept] = await versions(state.versions); assert.equal(kept.items.length, 2); assert.equal(kept.active, 0); assert.ok(words(kept.items[1].messages)[0], 'the other answer is still there');
		assert.equal((await call('GET', `/sessions/${state.branch}`)).session.config.branch_from.session_id, state.source);
		assert.equal((await call('GET', `/sessions/${state.edited}`)).session.config.branch_from.kind, 'edit');
		const { items } = await call('GET', `/sessions/${state.queued}/queue`); assert.deepEqual(items.map(item => [item.content[0].text, item.held]), [[`排队的话-${state.queued}`, 'restart']]);
		// Everything new still works on them.
		await call('POST', `/sessions/${state.queued}/queue/release`, {}); await new Promise(done => setTimeout(done, 200)); assert.ok(words(await read(state.queued)).includes(items[0].content[0].text));
		const last = (await read(state.versions)).at(-1); await call('POST', `/sessions/${state.versions}/messages/${last.id}/regenerate`, {}); await read(state.versions); assert.equal((await versions(state.versions)).length, 2);
		await call('POST', `/sessions/${state.source}/messages/${(await read(state.source))[0].id}/branch`, {});
		const question = (await read(state.cut))[0], [left] = await versions(state.cut); const other = left.items.findIndex(item => item.messages);
		await call('POST', `/sessions/${state.cut}/reply-versions/${question.id}`, { index: other }); assert.equal((await read(state.cut)).length, 2, 'the other answer can be brought back');
		assert.deepEqual(await versions(state.gone), []); assert.ok(!readFileSync(join(home, 'asapi/sessions', `${state.gone}.json`), 'utf8').includes('reply_versions": {\n    "'), 'nor other answers to a question it deleted');
		const files = readdirSync(home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
		assert.deepEqual(files.filter(path => readFileSync(path).includes(`排队的话-${state.dropped}`)), [], 'a conversation the older app deleted leaves no queue behind');
		assert.deepEqual(files.filter(path => /corrupt/.test(path)), [], 'no file was set aside as damaged');
	}
	writeFileSync(join(home, 'ids.json'), JSON.stringify(state)); process.exit(0);
}

function drive(old) {
	assert.ok(existsSync(join(old, 'packages/core/src/asapi/server.js')), 'give the folder with the older packages/core');
	const home = mkdtempSync(join(tmpdir(), 'covey-older-'));
	writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'https://model.fixture.invalid/v1', apiKey: 'fixture', model: 'fixture' }));
	try {
		for (const [name, core] of [['new', here], ['old', old], ['back', here]]) {
			const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, STEP: name, CORE: core, TORA_HOME: home }, encoding: 'utf8', timeout: 60000 });
			if (!(name === 'new' ? run.signal === 'SIGKILL' && existsSync(join(home, 'ids.json')) : run.status === 0)) { console.log(run.stdout.slice(-1500), run.stderr.slice(-2500)); process.exitCode = 1; console.log(`FAILED at ${name}`); return; }
			console.log(`${name}: ok`, run.stderr.split('\n').filter(line => /corrupt|损坏|失败/.test(line)).join(' | '));
		}
	} finally { rmSync(home, { recursive: true, force: true }); }
}
