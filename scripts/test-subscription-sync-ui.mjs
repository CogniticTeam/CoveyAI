// Simulates "a plan bought / Credits spent on iOS" and checks Desktop shows it without a manual
// refresh: first over the account events socket, then with the socket down (fallbacks).
// Runs outside the sandbox (local ports, Chrome). Set TORA_UI_TEST_BUILD to a built dist to test it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [
  process.env.TORA_CHROME_PATH,
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(path => path && existsSync(path));
if (!chrome) throw Error('Chrome is required for the subscription sync fixture');
const build = process.env.TORA_UI_TEST_BUILD;
const home = mkdtempSync(join(tmpdir(), 'tora-subscription-sync-ui-'));
process.env.TORA_HOME = home;

// The account as the service sees it; the "iPhone" below changes it.
let planId = null;
let expiresAt = null;
let remaining = 100;
let realtime = true;
const limits = { pro: { fiveHour: 200, week: 900 }, max5: { week: 5500 } };
const hits = { me: 0, overview: 0, tochat: 0 };

const quota = () => {
  const windows = limits[planId];
  return {
    enabled: true, catalogRevision: 1, chatUnlimited: true,
    models: [{
      id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', context: 1048576, maxOutput: 16384,
      modes: ['chat', 'work', 'tocode'], input_modalities: ['text'], efforts: ['low', 'high', 'max'],
      enabled: true, allowed: true, workAllowed: !!windows, minimumWorkPlan: 'pro',
    }],
    remainingPercent: windows ? remaining : 0, canUseAgent: !!windows && remaining > 0, workAllowed: !!windows,
    subscription: planId ? { planId, name: planId, expiresAt, source: 'app-store' } : null,
    windows: windows ? Object.entries(windows).map(([key, limitCredits]) => ({
      key, limitCredits, remainingPercent: remaining, availableCredits: Math.round(limitCredits * remaining / 100), resetAt: null,
    })) : [],
    availableCards: 0, cards: [], history: [], serverTime: Date.now(),
  };
};

// A minimal account events socket: server → client text frames only.
const sockets = new Set();
const frame = text => {
  const payload = Buffer.from(text);
  assert.ok(payload.length < 126);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
};
const push = type => { for (const socket of sockets) socket.write(frame(JSON.stringify({ type }))); };

const cloud = createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  const json = (value, status = 200) => {
    res.writeHead(status, {
      'content-type': 'application/json', 'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS',
    });
    res.end(JSON.stringify(value));
  };
  if (req.method === 'OPTIONS') return json({});
  const path = url.pathname;
  if (path === '/account/passkeys') return json({ passkeys: [] });
  if (path === '/auth/me') {
    hits.me++;
    return json({ id: 21, username: 'sync-fixture', email: 'sync@fixture.invalid',
      subscription: planId ? { planId, source: 'app-store', expiresAt } : null });
  }
  if (path === '/models') return json({ models: [] });
  if (path === '/quota/overview' || path === '/tochat/quota') {
    assert.equal(req.headers.authorization, 'Bearer sync-fixture-token');
    hits[path === '/quota/overview' ? 'overview' : 'tochat']++;
    return json(quota());
  }
  if (path === '/account/messages') return json({ messages: [], unread: 0 });
  if (path === '/account/events-ticket') return realtime ? json({ ticket: 'fixture-ticket' }) : json({}, 503);
  json({});
});
cloud.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/account/events') || !realtime) return socket.destroy();
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.write(frame(JSON.stringify({ type: 'ready' })));
  sockets.add(socket);
  socket.on('data', () => {});
  socket.on('error', () => {});
  socket.on('close', () => sockets.delete(socket));
});

let core, browser;
try {
  await new Promise(resolve => cloud.listen(0, '127.0.0.1', resolve));
  const cloudBase = 'http://127.0.0.1:' + cloud.address().port;
  const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
  core = await startASAPIServer({ port: 0, ...(build ? { uiResources: () => ({ activeDirectory: build }) } : {}) });
  const base = 'http://127.0.0.1:' + core.address().port;
  browser = await chromium.launch({ headless: true, executablePath: chrome,
    args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await context.addInitScript(({ base, cloudBase }) => {
    for (const [key, value] of Object.entries({
      server_url: base, username: 'sync-fixture', tora_auth_token: 'sync-fixture-token',
      tora_auth_username: 'sync-fixture', tora_auth_email: 'sync@fixture.invalid',
      tora_auth_api: cloudBase, tora_language_preference: 'zh',
      'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1',
      'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }),
    })) localStorage.setItem(key, value);
    window.toraWindow = {
      isMaximized: () => false, onMaximizeChange: () => () => {}, reportLanguage: () => {},
      reportTheme: () => {}, getSystemLocale: () => 'zh-CN', getRequiredUpdate: () => null, onRequiredUpdate: () => () => {},
    };
  }, { base, cloudBase });

  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  if (build) {
    await page.route(base + '/assets/**', route => route.fulfill({ path: resolve(build, 'assets', new URL(route.request().url()).pathname.slice('/assets/'.length)) }));
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator('[data-sidebar=footer]').waitFor();
  await page.waitForFunction(() => true);
  const until = async (check, label, ms = 3000) => {
    const started = Date.now();
    await check(ms);
    const took = Date.now() - started;
    console.log(`  ${label}: ${took} ms`);
    return took;
  };
  // Socket connected before the "purchase".
  for (let i = 0; i < 50 && !sockets.size; i++) await page.waitForTimeout(100);
  assert.equal(sockets.size, 1, 'Desktop opened the account events socket');

  await page.getByTestId('account-menu-trigger').click();
  await page.getByTestId('open-quota').click();
  const panel = page.getByTestId('quota-page');
  await panel.getByText('Free', { exact: true }).waitFor();

  console.log('Over the account events socket:');
  // 1. The iPhone buys Pro: the service saves the receipt and announces it.
  planId = 'pro'; expiresAt = '2099-01-21T00:00:00.000Z';
  push('subscription-changed');
  await until(timeout => panel.getByText('Pro', { exact: true }).waitFor({ timeout }), 'plan bought on iOS shows');
  await panel.getByText('剩余 100%').first().waitFor();

  // 2. The iPhone spends Credits (metered official usage): only the quota reads run, /auth/me does not.
  const meBefore = hits.me, overviewBefore = hits.overview;
  remaining = 40;
  push('quota-changed');
  await until(timeout => panel.getByText('剩余 40%').first().waitFor({ timeout }), 'Credits spent on iOS show');
  assert.ok(hits.overview > overviewBefore);
  await page.waitForTimeout(300);
  assert.equal(hits.me, meBefore, 'a Credits event does not re-read the account');

  console.log('With the socket down:');
  realtime = false;
  for (const socket of sockets) socket.destroy();
  // 3. Credits spent while the event is missed: returning to the window re-reads them.
  remaining = 10;
  await page.waitForTimeout(3100); // past the local refresh throttle
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await until(timeout => panel.getByText('剩余 10%').first().waitFor({ timeout }), 'window focus re-reads Credits');

  // 4. Upgrade with no event and no focus: the 5-second account check notices the new plan.
  planId = 'max5'; expiresAt = '2099-02-21T00:00:00.000Z'; remaining = 100;
  await until(timeout => panel.getByText('剩余 100%').first().waitFor({ timeout }), 'plan change seen by the account check', 8000);
  await panel.getByText('Max', { exact: true }).first().waitFor();

  // 5. Reopening the quota page always reads the service.
  remaining = 50;
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await panel.waitFor({ state: 'detached' });
  await page.getByTestId('account-menu-trigger').click();
  await page.getByTestId('open-quota').click();
  await until(timeout => panel.getByText('剩余 50%').first().waitFor({ timeout }), 'reopened quota page is current');

  assert.deepEqual(errors, []);
  console.log('Desktop follows plans and Credits changed on iOS: events, focus, account check and reopen passed.');
} finally {
  for (const socket of sockets) socket.destroy();
  await browser?.close();
  const close = server => server && new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
  await Promise.all([close(core), close(cloud)]);
  rmSync(home, { recursive: true, force: true });
}
