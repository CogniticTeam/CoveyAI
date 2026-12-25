// The real desktop app: its own window can use the local API; a web page, a page in the built-in browser's
// session and another local program cannot. Isolated data folder, invisible window.
// Usage: node scripts/test-local-access-electron.mjs   (needs packages/desktop/frontend/dist)
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = mkdtempSync(join(tmpdir(), 'covey-local-access-'));
const hook = join(home, 'invisible.cjs'), marker = join(home, 'ran');
writeFileSync(hook, `const { app } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.show = window.showInactive; });
app.dock?.hide?.();`);
const env = { ...process.env, TORA_HOME: join(home, 'tora') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
	executablePath: require('electron'), env, timeout: 60000,
	args: ['-r', hook, fileURLToPath(new URL('../packages/desktop', import.meta.url)), `--user-data-dir=${join(home, 'user-data')}`, '--use-mock-keychain'],
});
let evil;
try {
	let page;
	for (let i = 0; i < 120 && !page; i += 1) {
		page = app.windows().find(item => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url()));
		if (!page) await new Promise(resolve => setTimeout(resolve, 250));
	}
	assert.ok(page, 'the app window opened');
	await page.waitForLoadState('load');
	const base = new URL(page.url()).origin;
	const own = await page.evaluate(async () => (await Promise.all(['/agent/', '/sessions/?agent_id=x', '/permission/rules'].map(path => fetch(path)))).map(response => response.status));
	assert.ok(own.every(status => status !== 403), 'the app window can use its own API: ' + own);
	await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30000 });

	assert.equal((await fetch(base + '/agent/')).status, 403, 'another program on this computer');

	// A web page with a sandboxed frame, which sends "Origin: null", opened in the app's own session.
	const attack = `const post = (path, data) => fetch(${JSON.stringify(base)} + path, { method: 'POST', body: JSON.stringify(data) });
		(async () => { let result; try {
		// Reading is enough to prove access; opening a terminal also needs a signed-in account.
		const rules = await fetch(${JSON.stringify(base)} + '/permission/rules'); await rules.json(); result = 'status read ' + rules.status;
		const made = await post('/terminal/create', { cwd: ${JSON.stringify(home)} }); const { id } = await made.json();
		if (id) await post('/terminal/' + id + '/write', { data: 'touch ${marker}\\n' }); result += ', terminal ' + made.status; } catch (error) { result ||= 'blocked'; }
		top.postMessage(result, '*'); })();`;
	evil = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><script>addEventListener('message', event => { document.title = event.data; })</script><iframe sandbox="allow-scripts" srcdoc="${('<script>' + attack + '</script>').replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`); });
	await new Promise(resolve => evil.listen(0, '127.0.0.1', resolve));
	const outcome = await app.evaluate(async ({ BrowserWindow }, { evilUrl, base }) => {
		const host = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith(base));
		const other = new BrowserWindow({ show: false, webPreferences: { session: host.webContents.session } });
		await other.loadURL(evilUrl);
		for (let i = 0; i < 40 && !/^(status|blocked)/.test(other.webContents.getTitle()); i += 1) await new Promise(resolve => setTimeout(resolve, 100));
		const title = other.webContents.getTitle();
		await other.loadURL(base + '/index.html');
		const samePage = await other.webContents.executeJavaScript("fetch('/agent/').then(response => response.status)");
		other.destroy();
		return { title, samePage };
	}, { evilUrl: `http://127.0.0.1:${evil.address().port}/`, base });
	assert.equal(outcome.title, 'blocked', 'a sandboxed web page can neither call the API nor read an answer');
	assert.equal(outcome.samePage, 403, 'the app page opened in the built-in browser has no access');
	await new Promise(resolve => setTimeout(resolve, 1000));
	assert.equal(existsSync(marker), false, 'no command ran');
	console.log('local access: ok', outcome);
} finally {
	evil?.close();
	await app.close().catch(() => {});
	rmSync(home, { recursive: true, force: true });
}
