// 真实的 Covey（main.js + core + 界面）里，任务通知显示的是内容：完成、批准命令、提问、出错、没有文字。
// 模型是本机假服务，数据目录隔离，使用模拟钥匙串，窗口不显示；默认只记录通知，不弹到用户面前。
// 用法：node scripts/test-notification-content-electron.mjs（需要先构建前端）
//      COVEY_REAL_NOTIFICATION=1 时把第一条通知真正交给系统，停 8 秒，供截图。
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const root = fileURLToPath(new URL('..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'covey-notification-'));
const real = process.env.COVEY_REAL_NOTIFICATION === '1';

const say = content => ({ content });
const use = (name, args) => ({ tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const SCRIPT = {
	周末行程: () => say('好的！\n\n## 建议\n**周六**上午逛植物园，下午去[河边步道](https://example.com/walk)骑车。周日适合在家休息。\n\n```txt\n不该出现\n```\n'),
	发布脚本: () => use('Bash', { command: 'DEPLOY_TOKEN=abc123 npm run build' }),
	报告语言: () => use('AskUserQuestion', { questions: [{ question: '报告要用哪种语言？', header: '语言', options: [{ label: '中文', description: '' }, { label: '英文', description: '' }] }] }),
	网络故障: () => null,
};
const model = createServer(async (req, res) => {
	let raw = ''; for await (const chunk of req) raw += chunk;
	const prompt = raw ? JSON.stringify(JSON.parse(raw).messages ?? '') : '';
	const topic = Object.keys(SCRIPT).find(key => prompt.includes(key));
	// 取标题的请求不带工具：回一个标题。
	if (raw && !JSON.parse(raw).tools?.length) {
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		return res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${topic}安排` }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
	}
	const delta = topic && SCRIPT[topic]();
	if (!delta) { res.writeHead(429, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"quota_exceeded","code":"x"}}'); }
	await new Promise(done => setTimeout(done, 1200)); // 标题先取好
	res.writeHead(200, { 'content-type': 'text/event-stream' });
	res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] })}\n\n`);
	res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(done => model.listen(0, '127.0.0.1', done));
const modelOrigin = `http://127.0.0.1:${model.address().port}`;

// cogniticteam.com 的请求转到这里：启动时要查地区，发消息要先登录。
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=cogniticteam.com', '-keyout', join(home, 'key.pem'), '-out', join(home, 'cert.pem')], { stdio: 'ignore' });
const cloud = createSecureServer({ key: readFileSync(join(home, 'key.pem')), cert: readFileSync(join(home, 'cert.pem')) }, (req, res) => {
	const body = { '/geo': { country: 'SG' }, '/auth/me': { id: 'fixture', email: 'fixture@example.test', username: 'Fixture' } }[new URL(req.url, 'https://x').pathname];
	res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
	res.end(JSON.stringify(body ?? {}));
});
await new Promise(done => cloud.listen(0, '127.0.0.1', done));

const resources = join(home, 'resources');
mkdirSync(join(resources, 'desktop/frontend'), { recursive: true });
symlinkSync(join(root, 'packages/core'), join(resources, 'core'));
symlinkSync(join(root, 'packages/desktop/frontend/dist'), join(resources, 'desktop/frontend/dist'));
writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: https://cogniticteam.com/downloads/\nupdaterCacheDirName: covey-notification-test\n');
const work = join(home, 'work'); mkdirSync(work);
mkdirSync(join(home, 'tora'));
writeFileSync(join(home, 'tora/config.json'), JSON.stringify({ modelList: [{ id: 'fixture', label: 'Fixture', model: 'fixture-model', provider: 'custom', baseURL: `${modelOrigin}/v1`, apiKey: 'fixture-key-123456', enabled: true }] }));
const env = { ...process.env, TORA_HOME: join(home, 'tora'), COVEY_TEST_RESOURCES: resources, COVEY_TEST_PORT: String(20000 + process.pid % 20000) };
for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[key];
const hook = join(home, 'hook.cjs');
// 沿用隔离启动的钩子，但假模型要能连上本机。
writeFileSync(hook, `const real = globalThis.fetch;\nrequire(${JSON.stringify(join(root, 'scripts/lib/update-electron-hook.cjs'))});\nglobalThis.fetch = (url, init) => String(url?.url ?? url).startsWith('http://127.0.0.1') ? real(url, init) : Promise.reject(new TypeError('network disabled in this test'));\n`);
const app = await _electron.launch({ executablePath: require('electron'), env, timeout: 60_000, args: [
	'-r', hook, join(root, 'packages/desktop'), `--user-data-dir=${join(home, 'user-data')}`, '--use-mock-keychain', '--no-proxy-server',
	'--ignore-certificate-errors', `--host-resolver-rules=MAP * 127.0.0.1:${cloud.address().port}, EXCLUDE 127.0.0.1`,
] });
const output = [];
app.process().stdout.on('data', chunk => output.push(String(chunk)));
app.process().stderr.on('data', chunk => output.push(String(chunk)));
try {
	let page;
	for (let i = 0; i < 200 && !page; i += 1) {
		page = app.windows().find(p => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
		if (!page) await new Promise(done => setTimeout(done, 100));
	}
	assert.ok(page, '应用窗口没有打开');
	await page.waitForFunction(() => !!window.toraWindow);
	await app.evaluate(({ Notification }, showReal) => {
		globalThis.__shown = [];
		const show = Notification.prototype.show;
		Notification.prototype.show = function () {
			globalThis.__shown.push({ title: this.title, body: this.body });
			if (showReal && globalThis.__shown.length === 1) { this.on('show', () => { globalThis.__realShown = 'shown'; }); this.on('failed', (_e, error) => { globalThis.__realShown = String(error); }); show.call(this); }
		};
	}, real);
	await page.evaluate(async () => {
		window.toraWindow.reportLanguage('zh');
		await window.toraAuth.setToken('fixture-login-token');
		await window.toraAuth.setEmail('fixture@example.test');
		await window.toraWindow.refreshAccount?.();
	});
	const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
		const response = await fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
		return { status: response.status, data: await response.json().catch(() => null) };
	}, [method, path, body]);
	const shown = () => app.evaluate(() => globalThis.__shown);
	const agents = await api('GET', '/agent/');
	const agentId = agents.data?.agents?.[0]?.id;
	assert.ok(agentId, `取不到 agent：${JSON.stringify(agents).slice(0, 300)}`);
	const ask = async (text, count) => {
		const made = await api('POST', '/sessions/', { agent_id: agentId, cwd: work, model_source: 'custom', title_language: 'zh', chat_model_config: { type: 'openai_compatible', credential_id: '', model: 'fixture-model', parameters: { thinking: false } } });
		const id = made.data?.session_id ?? made.data?.session?.id ?? made.data?.id;
		assert.ok(id, JSON.stringify(made).slice(0, 300));
		const sent = await api('POST', '/chat/', { agent_id: agentId, session_id: id, input: { role: 'user', name: 'user', content: [{ type: 'text', text }] } });
		assert.equal(sent.status, 200, JSON.stringify(sent));
		for (let i = 0; i < 300; i += 1) { if ((await shown()).length >= count) return; await new Promise(done => setTimeout(done, 100)); }
		const messages = await api('GET', `/sessions/${id}/messages?agent_id=${agentId}`);
		throw new Error(`没有等到第 ${count} 条通知：${JSON.stringify(messages).slice(0, 1500)}`);
	};
	await ask('帮我想想周末行程怎么安排，时间比较宽松，想多在户外走走', 1);
	if (real) { console.log('READY'); await new Promise(done => setTimeout(done, 8000)); console.log('系统通知：', await app.evaluate(() => globalThis.__realShown)); }
	await ask('看看发布脚本为什么失败', 2);
	await ask('报告语言还没定，先问我', 3);
	await ask('网络故障时会怎样', 4);
	const notices = await shown();
	console.table(notices);
	assert.deepEqual(notices[0], { title: '周末行程安排', body: '周六上午逛植物园，下午去河边步道骑车。周日适合在家休息。' });
	assert.match(notices[1].body, /^需要你批准：运行 DEPLOY_TOKEN=•••• npm run build$/);
	assert.equal(notices[2].body, '报告要用哪种语言？');
	assert.equal(notices[3].body, '出错了：请求太频繁或额度不足，请稍后再试');
	const log = output.join('');
	for (const secret of ['植物园', 'abc123', '哪种语言']) assert.ok(!log.includes(secret), `日志里出现了通知内容：${secret}`);
	console.log('通过：四种通知都显示具体内容，日志里没有内容。');
} catch (error) {
	console.error(output.join('').split('\n').filter(line => !line.includes('certificate')).slice(-25).join('\n'));
	throw error;
} finally {
	await app.close().catch(() => {});
	model.close();
	cloud.close();
	rmSync(home, { recursive: true, force: true });
}
