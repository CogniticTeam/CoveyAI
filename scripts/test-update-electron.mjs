// 真实的 main.js + electron-updater + 本地更新源：切回窗口时检查、应用内下载、离线、下载失败、服务器开关。
// cogniticteam.com 的所有请求都转到本机 HTTPS 服务，更新源地址与正式版完全一致；窗口始终隐藏。
// 覆盖不到：签名包的重启安装（Squirrel 要求正式签名）和 macOS 真正派发的焦点事件（这里用同名事件代替）。
// Usage: node scripts/test-update-electron.mjs（需要先构建前端）
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const root = fileURLToPath(new URL('..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'covey-update-'));
const resources = join(home, 'resources');
mkdirSync(join(resources, 'desktop', 'frontend'), { recursive: true });
symlinkSync(join(root, 'packages/core'), join(resources, 'core'));
symlinkSync(join(root, 'packages/desktop/frontend/dist'), join(resources, 'desktop/frontend/dist'));
writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: https://cogniticteam.com/downloads/\nupdaterCacheDirName: covey-update-test\n');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=cogniticteam.com', '-keyout', join(home, 'key.pem'), '-out', join(home, 'cert.pem')], { stdio: 'ignore' });

const installer = randomBytes(6_000_000);
const feed = { version: null, online: true, corrupt: false, policy: null };
const hits = { feed: 0, policy: 0, installer: 0 };
const server = createServer({ key: readFileSync(join(home, 'key.pem')), cert: readFileSync(join(home, 'cert.pem')) }, (req, res) => {
	const url = new URL(req.url, 'https://x');
	// 地区检查先于更新检查；SG 不需要任何确认弹窗。
	if (url.pathname === '/geo') { res.setHeader('content-type', 'application/json'); res.end('{"country":"SG"}'); return; }
	if (!feed.online) { hits.feed += /latest/.test(url.pathname); req.socket.destroy(); return; }
	if (/\/downloads\/latest.*\.yml$/.test(url.pathname)) {
		hits.feed += 1;
		const file = `Covey-${feed.version}-mac.zip`;
		const sha512 = createHash('sha512').update(feed.corrupt ? 'something else' : installer).digest('base64');
		res.end(`version: ${feed.version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${installer.length}\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '2026-12-23T00:00:00.000Z'\nreleaseNotes: |\n  ## 简体中文\n  - 本地测试\n  ## English\n  - Local test\n`);
	} else if (/\.(zip|exe)$/.test(url.pathname)) {
		hits.installer += 1;
		res.writeHead(200, { 'content-length': installer.length }); res.end(installer);
	} else if (url.pathname === '/mobile/app-version') {
		hits.policy += 1;
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify({ platform: 'desktop', minimumVersion: null, requireLatest: true, latestVersion: feed.policy, message: null }));
	} else { res.statusCode = 404; res.end('{}'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const current = JSON.parse(readFileSync(join(root, 'packages/desktop/package.json'), 'utf8')).version;

const env = { ...process.env, TORA_HOME: join(home, 'tora'), COVEY_TEST_RESOURCES: resources };
for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[key];
// electron-updater 的下载缓存固定在系统缓存目录；用测试专用的名字，开始和结束都清掉。
const updaterCache = process.platform === 'darwin' ? join(homedir(), 'Library/Caches/covey-update-test')
	: join(process.env.LOCALAPPDATA || join(homedir(), '.cache'), 'covey-update-test');
rmSync(updaterCache, { recursive: true, force: true });
let app;
const wait = async (check, label, timeout = 20_000) => {
	const end = Date.now() + timeout;
	for (;;) {
		const value = await check();
		if (value) return value;
		if (Date.now() > end) throw new Error(`超时：${label}`);
		await new Promise(resolve => setTimeout(resolve, 100));
	}
};
async function start(run) {
	Object.assign(hits, { feed: 0, policy: 0, installer: 0 });
	app = await _electron.launch({ executablePath: require('electron'), env, timeout: 60_000, args: [
		'-r', join(root, 'scripts/lib/update-electron-hook.cjs'), join(root, 'packages/desktop'),
		`--user-data-dir=${join(home, `data-${run}`)}`, '--ignore-certificate-errors', '--no-proxy-server', '--use-mock-keychain',
		`--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}, EXCLUDE 127.0.0.1`,
	] });
	if (process.env.DEBUG) for (const stream of ['stdout', 'stderr']) app.process()[stream].on('data', chunk => process.stderr.write(chunk));
	const page = await wait(() => app.windows().find(p => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url())), '应用窗口');
	await page.waitForFunction(() => !!window.toraWindow);
	return page;
}
const stop = () => app.close().catch(() => {});
const state = page => page.evaluate(() => window.toraWindow.getRequiredUpdate());
const waitFor = (page, status) => wait(async () => { const s = await state(page); return s?.status === status ? s : null; }, status);
const settled = count => wait(() => hits.feed >= count, `第 ${count} 次检查`).then(() => new Promise(resolve => setTimeout(resolve, 500)));
/** 切回窗口；advance 把主进程时钟拨快若干分钟。 */
const focus = (advance = 0, times = 1) => app.evaluate(({ BrowserWindow }, { advance, times }) => {
	globalThis.__skew = (globalThis.__skew || 0) + advance * 60_000;
	globalThis.__realNow ??= Date.now;
	Date.now = () => globalThis.__realNow() + globalThis.__skew;
	const window = BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1/.test(w.webContents.getURL()));
	for (let i = 0; i < times; i += 1) globalThis.__coveyApp.emit('browser-window-focus', {}, window);
	return BrowserWindow.getAllWindows().filter(w => w.isVisible()).length;
}, { advance, times });

try {
	// 1. 无新版 → 反复切换不重复检查 → 10 分钟后切回发现新版，应用内下载到就绪。
	feed.version = current;
	let page = await start('new');
	await settled(1);
	assert.equal(await state(page), null, '无新版：不显示更新页');
	assert.equal(await focus(0, 30), 0, '测试窗口保持隐藏');
	await new Promise(resolve => setTimeout(resolve, 500));
	assert.equal(hits.feed, 1, '限流：反复切换不重复检查');
	feed.version = '99.0.0';
	const setRunning = running => app.evaluate(async (_electron, { file, running }) => {
		(await globalThis.__coveyImport(file)).setRunActivity('chat:update-test', running);
	}, { file: join(root, 'packages/core/src/asapi/run-activity.js'), running });
	await setRunning(true);
	await focus(11, 5);
	await wait(() => hits.installer === 1, '任务运行期间在后台下载');
	const manual = await wait(async () => { const r = await page.evaluate(() => window.toraWindow.checkForUpdates()); return r.status === 'ready' ? r : null; }, '后台下载完成');
	assert.deepEqual(manual, { status: 'ready', version: '99.0.0', deferred: true });
	assert.equal(await state(page), null, '任务运行期间不显示更新页');
	await setRunning(false);
	const ready = await waitFor(page, 'ready');
	assert.equal(ready.version, '99.0.0');
	assert.deepEqual([hits.feed, hits.installer], [2, 1], '只检查一次、只下载一次');
	await page.locator('[data-required-update=ready]').waitFor({ state: 'attached' });
	await focus(60, 5);
	await new Promise(resolve => setTimeout(resolve, 500));
	assert.deepEqual([hits.feed, hits.installer], [2, 1], '就绪后不再检查或下载');
	console.log('ok 切回窗口发现新版，应用内下载完成');
	await stop();

	// 2. 离线启动不打扰；恢复后切回即可发现；安装包校验失败显示错误页，手动重试成功。
	Object.assign(feed, { online: false, corrupt: true });
	page = await start('offline');
	await settled(1);
	assert.equal(await state(page), null, '离线：不显示更新页');
	feed.online = true;
	await focus(2);
	await waitFor(page, 'error');
	feed.corrupt = false;
	await page.evaluate(() => { void window.toraWindow.updateAction('retry'); });
	await waitFor(page, 'ready');
	console.log('ok 离线安静重试，校验失败后可重试');
	await stop();

	// 3. 服务器开关打开：更新源有新版 → 应用内更新；没有 → 引导官网；关闭 → 收起。
	feed.policy = '99.0.0';
	page = await start('policy');
	await waitFor(page, 'ready');
	await stop();
	feed.version = current;
	page = await start('manual');
	await waitFor(page, 'manual');
	feed.policy = null;
	await focus(11);
	await wait(async () => await state(page) === null, '开关关闭后收起更新页');
	console.log('ok 服务器开关打开与关闭');
} finally {
	await stop();
	server.closeAllConnections(); server.close();
	rmSync(home, { recursive: true, force: true });
	rmSync(updaterCache, { recursive: true, force: true });
}
console.log('update electron: ok');
