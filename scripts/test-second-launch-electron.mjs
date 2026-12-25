// 关窗后应用仍在后台时，再次启动必须重新打开窗口（曾表现为 npm start 无声退出、打不开）。
// 用真实 main.js 和隔离的数据目录，不碰用户正在运行的 Covey。
// Usage: node scripts/test-second-launch-electron.mjs   (screenshot: TORA_SECOND_LAUNCH_SHOT=path.png)
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const electronBinary = require('electron');
const home = mkdtempSync(join(tmpdir(), 'covey-second-launch-'));
const args = [fileURLToPath(new URL('../packages/desktop', import.meta.url)), `--user-data-dir=${join(home, 'user-data')}`, '--use-mock-keychain'];
const env = { ...process.env, TORA_HOME: join(home, 'tora') };
delete env.ELECTRON_RUN_AS_NODE;

const app = await _electron.launch({ executablePath: electronBinary, args, env, timeout: 60000 });
const isAppPage = page => /^http:\/\/127\.0\.0\.1:\d+\//.test(page.url());
async function appWindow() {
	for (let i = 0; i < 120; i += 1) {
		const page = app.windows().find(isAppPage);
		if (page) return page;
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	throw new Error('应用窗口没有打开');
}
function launchAgain() {
	return new Promise((resolve, reject) => {
		const child = spawn(electronBinary, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
		const timer = setTimeout(() => { child.kill(); reject(new Error('第二次启动没有退出')); }, 20000);
		let output = '';
		child.stdout.on('data', chunk => { output += chunk; });
		child.on('error', reject);
		child.on('close', code => { clearTimeout(timer); resolve({ code, output }); });
	});
}
const visibleWindows = () => app.evaluate(({ BrowserWindow }) =>
	BrowserWindow.getAllWindows().filter(w => w.isVisible() && /^http:\/\/127\.0\.0\.1/.test(w.webContents.getURL())).length);
async function waitForVisible(count) {
	for (let i = 0; i < 80; i += 1) {
		if (await visibleWindows() === count) return;
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	assert.equal(await visibleWindows(), count);
}

try {
	const first = await appWindow();
	await first.waitForLoadState('load');
	await waitForVisible(1);

	// 窗口开着：再次启动只切到现有窗口，不多开。
	let second = await launchAgain();
	assert.equal(second.code, 0);
	assert.match(second.output, /Covey 已在运行/, '终端说明为什么没有启动新进程');
	await waitForVisible(1);

	if (process.platform === 'darwin') {
		await Promise.all([first.waitForEvent('close'), app.evaluate(({ BrowserWindow }) => {
			BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1/.test(w.webContents.getURL())).close();
		})]);
		await waitForVisible(0);
		second = await launchAgain();
		assert.equal(second.code, 0);
		const reopened = await appWindow();
		await reopened.waitForLoadState('load');
		await waitForVisible(1);
		await reopened.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30000 });
		if (process.env.TORA_SECOND_LAUNCH_SHOT) {
			await reopened.waitForTimeout(3000);
			await reopened.screenshot({ path: process.env.TORA_SECOND_LAUNCH_SHOT });
		}
	}
	console.log('second launch: ok');
} finally {
	await app.close().catch(() => {});
	rmSync(home, { recursive: true, force: true });
}
