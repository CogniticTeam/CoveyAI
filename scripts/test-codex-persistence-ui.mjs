// A ChatGPT-plan model that was added and picked must still be there after a restart and after the
// Covey session ends and the same account signs in again. Real frontend + isolated ASAPI; the
// desktop shell's account hooks run as in main.js; OAuth and cloud services are fixtures.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const home = mkdtempSync(join(tmpdir(), 'covey-codex-persist-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const codex = await import('../packages/core/src/codex-auth.js');
const { codexOwnerFor, createCodexAccountLink } = await import('../packages/desktop/codex-account.js');
const output = resolve(process.env.TORA_TEST_OUTPUT || 'output/codex-persistence-qa');
const ORIGIN = 'https://api.cogniticteam.com';
const jwt = value => `header.${Buffer.from(JSON.stringify(value)).toString('base64url')}.signature`;
// Stands in for Electron safeStorage: the file on disk never holds plaintext tokens.
const storage = { encrypt: text => Buffer.from(text).toString('base64'), decrypt: text => Buffer.from(text, 'base64').toString() };
const ownerCache = join(home, 'auth-store-codex-owner.json');

function cloudResponse(path) {
  if (path === '/auth/me') return { id: 4242, email: 'person@example.com', username: 'persist-ui' };
  if (path === '/models') return { models: [] };
  if (path === '/plans') return { plans: [] };
  if (path === '/tochat/quota') return { enabled: false, models: [] };
  if (path === '/account/messages') return { messages: [], unread: 0 };
  if (path === '/account/events-ticket') return { ticket: 'fixture' };
  return {};
}
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => String(url).startsWith(ORIGIN + '/') ? Promise.resolve(Response.json(cloudResponse(new URL(url).pathname))) : realFetch(url, init);
setModelFetcher(async url => {
  if (url.endsWith('/usercode')) return Response.json({ device_auth_id: 'private-device', user_code: 'TEST-CODE', interval: 1, expires_in: 900 });
  if (url.endsWith('/deviceauth/token')) return Response.json({ authorization_code: 'code', code_verifier: 'verifier' });
  if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'private-oauth-access', refresh_token: 'private-oauth-refresh', expires_in: 3600, id_token: jwt({ email: 'fixture@example.com', sub: 'fixture-user', 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } }) });
  if (url.includes('/codex/models')) return Response.json({ models: [{ slug: 'fixture-codex', display_name: 'Fixture Codex', context_window: 200000 }] });
  throw Error(`Unexpected model request: ${url}`);
});

/** One desktop launch: process memory is fresh, the auth store and ~/.tora files are not. */
function launchShell(token) {
  codex.setCodexStorage(storage);
  codex.setCodexOwner(undefined);
  const link = createCodexAccountLink({
    setOwner: value => codex.setCodexOwner(value),
    readCache: () => existsSync(ownerCache) ? JSON.parse(readFileSync(ownerCache, 'utf8')) : null,
    writeCache: value => writeFileSync(ownerCache, JSON.stringify(value)),
  });
  link.tokenChanged(token);
  return link;
}
const verify = (link, token) => link.verified(token, codexOwnerFor(ORIGIN, cloudResponse('/auth/me').id));

let server, browser, storageState;
const executablePath = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
assert.ok(executablePath, 'Set TORA_CHROME_PATH to a Chrome/Chromium binary');
mkdirSync(output, { recursive: true });

async function openApp(base, token) {
  const context = await browser.newContext({ viewport: { width: 1160, height: 860 }, locale: 'zh-CN', ...(storageState ? { storageState } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(ORIGIN + '/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cloudResponse(new URL(route.request().url()).pathname)) }));
  await page.route(/^https:\/\/(?!api\.cogniticteam\.com\/)[^/]*cogniticteam\.com\//, route => route.fulfill({ status: 404, body: '' }));
  await page.routeWebSocket(/^wss:\/\/api\.cogniticteam\.com\//, socket => socket.onMessage(value => { if (value === 'ping') socket.send('pong'); }));
  await page.goto(base, { waitUntil: 'commit' });
  await page.evaluate(({ serverUrl, token }) => {
    for (const [key, value] of Object.entries({ server_url: serverUrl, username: 'persist-ui', tora_auth_token: token, tora_language_preference: 'zh', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
  }, { serverUrl: base, token });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#tour-llm-select').waitFor();
  return { context, page, errors };
}
// The desktop keeps one port (3210) so the page origin, and its saved model pick, stay the same.
let port = 0;
async function startServer() {
  server = await startASAPIServer({ port });
  port = server.address().port;
  return `http://127.0.0.1:${port}`;
}
async function stopServer() {
  server.closeAllConnections?.();
  await new Promise(done => server.close(done));
  server = null;
}
async function expectCodexKept(page, step) {
  const picker = page.locator('#tour-llm-select');
  await page.waitForFunction(() => document.querySelector('#tour-llm-select')?.textContent?.includes('fixture-codex'), null, { timeout: 15000 })
    .catch(async error => { await page.screenshot({ path: join(output, `${step}-failed.png`) }); throw error; });
  assert.ok((await picker.innerText()).includes('fixture-codex'), `${step}: the picked ChatGPT model is still selected`);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'model' })));
  await page.locator('[data-model-source="codex"]').waitFor({ timeout: 15000 });
  assert.ok((await page.locator('[data-model-source="codex"]').innerText()).includes('fixture-codex'), `${step}: the ChatGPT model is still in the model list`);
  await page.screenshot({ path: join(output, `${step}.png`) });
  await page.keyboard.press('Escape');
}

try {
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });

  // Launch 1: sign in to ChatGPT, add the model, pick it for chat.
  let link = launchShell('covey-token-1');
  verify(link, 'covey-token-1');
  let base = await startServer();
  let app = await openApp(base, 'covey-token-1');
  await app.page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'model' })));
  await app.page.getByRole('button', { name: '添加模型', exact: true }).click();
  await app.page.getByTestId('add-codex-subscription').click();
  const panel = app.page.getByTestId('codex-subscription');
  await panel.getByRole('button', { name: '使用 ChatGPT 登录' }).click();
  await panel.getByText('已连接', { exact: true }).waitFor();
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: '保存', exact: true }).click();
  await app.page.locator('[data-model-source="codex"]').waitFor();
  await app.page.keyboard.press('Escape');
  await app.page.locator('#tour-llm-select').click();
  await app.page.locator('[data-model-index]', { hasText: 'fixture-codex' }).first().click();
  await app.page.waitForFunction(() => document.querySelector('#tour-llm-select')?.textContent?.includes('fixture-codex'));
  await app.page.screenshot({ path: join(output, '1-added-and-picked.png') });
  assert.deepEqual(app.errors, []);
  storageState = await app.context.storageState();
  await app.context.close();
  await stopServer();
  assert.ok(!readFileSync(join(home, readdirCodexFile()), 'utf8').includes('private-oauth'), 'tokens are not stored in plaintext');

  // Launch 2: restart while offline for Covey; the cached account owner restores the connection.
  link = launchShell('covey-token-1');
  base = await startServer();
  app = await openApp(base, 'covey-token-1');
  await expectCodexKept(app.page, '2-after-restart');
  assert.deepEqual(app.errors, []);
  storageState = await app.context.storageState();
  await app.context.close();

  // The Covey session ends (server 401 / sign-out): the shell clears the token...
  link.tokenChanged(null);
  assert.equal(codex.codexStatus().connected, false, 'locked while signed out');
  // ...and the same account signs in again with a new token, then restarts once more.
  link.tokenChanged('covey-token-2');
  verify(link, 'covey-token-2');
  await stopServer();
  link = launchShell('covey-token-2');
  base = await startServer();
  app = await openApp(base, 'covey-token-2');
  await expectCodexKept(app.page, '3-after-session-ended-and-sign-in');
  assert.deepEqual(app.errors, []);
  await app.context.close();
  console.log('Codex persistence UI: add + pick, restart, session end + sign-in again all keep the ChatGPT model.');
  console.log(`Screenshots: ${output}`);
} finally {
  await browser?.close();
  if (server) await stopServer();
  globalThis.fetch = realFetch; setModelFetcher(null);
  rmSync(home, { recursive: true, force: true });
}

function readdirCodexFile() {
  const name = readdirSync(home).find(file => /^codex-auth-[0-9a-f]{32}\.json$/.test(file));
  assert.ok(name, 'the connection is saved for the Covey account');
  return name;
}
