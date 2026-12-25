// 升级后本机数据都在：旧版写入登录、偏好、模型配置和聊天，新版（重复启动两次）读到同样的内容，再退回旧版仍可读。
// 同时检查对外的 User-Agent 和日志文件夹叫 Covey，而钥匙串条目名和数据目录名没有变。
// 使用模拟钥匙串、隔离数据和隐藏窗口，cogniticteam.com 的请求转到本机。真实钥匙串只能用签名包验证。
// Usage: COVEY_OLD_ROOT=<旧版源码目录> node scripts/test-storage-identity-electron.mjs（需要先构建前端；不设则旧版也用当前源码）
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const root = fileURLToPath(new URL('..', import.meta.url));
const oldRoot = process.env.COVEY_OLD_ROOT ? resolve(process.env.COVEY_OLD_ROOT) : null;
const home = mkdtempSync(join(tmpdir(), 'covey-identity-'));
const TOKEN = 'fixture-login-token';
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=cogniticteam.com', '-keyout', join(home, 'key.pem'), '-out', join(home, 'cert.pem')], { stdio: 'ignore' });
const agents = [];
const server = createServer({ key: readFileSync(join(home, 'key.pem')), cert: readFileSync(join(home, 'cert.pem')) }, (req, res) => {
	const path = new URL(req.url, 'https://x').pathname;
	agents.push(req.headers['user-agent'] || '');
	res.setHeader('content-type', 'application/json');
	if (path === '/geo') return res.end('{"country":"SG"}');
	if (path === '/auth/me') return res.end(JSON.stringify({ id: 'fixture', email: 'fixture@example.test', username: 'Fixture' }));
	res.statusCode = 404; res.end('{}');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const probe = createServer().listen(0, '127.0.0.1');
await new Promise(done => probe.once('listening', done));
const uiPort = String(probe.address().port);
await new Promise(done => probe.close(done));

const data = join(home, 'user-data');
const coveyHome = join(home, 'tora');
let app;
async function start(source) {
	const resources = mkdtempSync(join(home, 'resources-'));
	mkdirSync(join(resources, 'desktop', 'frontend'), { recursive: true });
	symlinkSync(join(source, 'packages/core'), join(resources, 'core'));
	symlinkSync(join(source, 'packages/desktop/frontend/dist'), join(resources, 'desktop/frontend/dist'));
	writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: https://cogniticteam.com/downloads/\nupdaterCacheDirName: covey-identity-test\n');
	const env = { ...process.env, TORA_HOME: coveyHome, COVEY_TEST_RESOURCES: resources, COVEY_TEST_PORT: uiPort };
	for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[key];
	app = await _electron.launch({ executablePath: require('electron'), env, timeout: 60_000, args: [
		'-r', join(root, 'scripts/lib/update-electron-hook.cjs'), join(source, 'packages/desktop'),
		`--user-data-dir=${data}`, '--ignore-certificate-errors', '--no-proxy-server', '--use-mock-keychain',
		`--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}, EXCLUDE 127.0.0.1`,
	] });
	for (let i = 0; i < 200; i += 1) {
		const page = app.windows().find(p => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
		if (page) { await page.waitForFunction(() => !!window.toraAuth); return page; }
		await new Promise(done => setTimeout(done, 100));
	}
	throw new Error('应用窗口没有打开');
}
const identity = () => app.evaluate(({ app: a, session }) => ({
	name: a.getName(), userData: a.getPath('userData'), logs: globalThis.__coveyLogsPath ?? null, ua: session.defaultSession.getUserAgent(),
}));
const saved = page => page.evaluate(() => ({
	token: window.toraAuth.getToken(), email: window.toraAuth.getEmail(), preference: localStorage.getItem('tora.identity-fixture'), ua: navigator.userAgent,
}));
const files = () => ({ config: readFileSync(join(coveyHome, 'config.json'), 'utf8'), note: readFileSync(join(coveyHome, 'sessions', 'identity-fixture.json'), 'utf8') });

try {
	mkdirSync(join(coveyHome, 'sessions'), { recursive: true });
	writeFileSync(join(coveyHome, 'config.json'), JSON.stringify({ modelList: [{ model: 'fixture-model', provider: 'custom', baseURL: 'https://model.example.test/v1', apiKey: 'fixture', enabled: true }] }));
	writeFileSync(join(coveyHome, 'sessions', 'identity-fixture.json'), '{"fixture":true}');

	let page = await start(oldRoot ?? root);
	await page.evaluate(async token => {
		await window.toraAuth.setToken(token);
		await window.toraAuth.setEmail('fixture@example.test');
		localStorage.setItem('tora.identity-fixture', 'dark');
	}, TOKEN);
	const before = await identity();
	const expected = { token: TOKEN, email: 'fixture@example.test', preference: 'dark' };
	assert.ok(!readFileSync(join(data, readdirSync(data).find(name => /^auth-storage.*\.json$/.test(name))), 'utf8').includes(TOKEN), '登录令牌在磁盘上是密文');
	await app.evaluate(({ session }) => session.defaultSession.flushStorageData());
	const kept = files();
	await app.close();

	for (const run of ['升级后第一次启动', '再次启动']) {
		agents.length = 0;
		page = await start(root);
		const { ua, ...values } = await saved(page);
		assert.deepEqual(values, expected, run);
		const now = await identity();
		assert.equal(now.name, before.name, '钥匙串条目名不变');
		assert.equal(now.userData, before.userData, '数据目录不变');
		if (process.platform === 'darwin') assert.equal(now.logs, join(homedir(), 'Library', 'Logs', 'Covey'));
		for (const value of [ua, now.ua, ...agents]) assert.doesNotMatch(value, /CoCode|Tora\//);
		for (const value of [ua, now.ua]) assert.match(value, / Covey\/\d.* Chrome\/.* Electron\//);
		const current = files();
		assert.equal(current.note, kept.note);
		assert.equal(JSON.parse(current.config).modelList[0].model, 'fixture-model');
		await app.close();
		console.log(`ok ${run}：登录、偏好、模型配置、聊天文件都在（存储名 ${now.name}，对外 Covey）`);
	}

	page = await start(oldRoot ?? root);
	const { ua: oldAgent, ...values } = await saved(page);
	assert.deepEqual(values, expected, '退回旧版');
	console.log(`ok 退回旧版仍可读${oldRoot ? `（旧版 UA：${oldAgent.match(/(\S+\/\S+) Chrome/)?.[1]}）` : ''}`);
} finally {
	await app?.close().catch(() => {});
	server.close();
	rmSync(home, { recursive: true, force: true });
}
