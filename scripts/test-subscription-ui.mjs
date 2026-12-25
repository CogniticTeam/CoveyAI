// Isolated browser fixture for Desktop quotas, reset cards and App Store plans.
import assert from 'node:assert/strict';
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
if (!chrome) throw Error('Chrome is required for the subscription UI fixture');
const build = process.env.TORA_UI_TEST_BUILD;
const home = mkdtempSync(join(tmpdir(), 'tora-subscription-ui-'));
process.env.TORA_HOME = home;

let planId = null;
let desktopSubscription = null;
let remaining = 77;
let cardUsed = false;
let activeWork = true;
let overviewUnavailable = false;
const billingWrites = [];
const resetAttempts = [];
const cardID = 'f'.repeat(32);
const windowLimits = { free: { fiveHour: 100, week: 400 }, plus: { fiveHour: 500, week: 2000 }, pro: { fiveHour: 1200, week: 4000 }, max5: { fiveHour: 6000, week: 20000 } };

const quota = () => {
  const limits = windowLimits[planId || 'free'];
  return {
    enabled: true, catalogRevision: 1, chatUnlimited: false, sharedPool: true,
    models: [{
      id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', context: 1048576, maxOutput: 16384,
      modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], efforts: ['low', 'high', 'max'],
      enabled: true, allowed: true, workAllowed: !!limits, minimumWorkPlan: 'pro',
    }],
    remainingPercent: limits ? remaining : 0,
    canUseAgent: !!limits && remaining > 0,
    workAllowed: !!limits,
    subscription: planId ? { planId, name: planId, expiresAt: '2099-01-01T00:00:00Z' } : null,
    windows: limits ? Object.entries(limits).map(([key, limitCredits]) => ({
      key, limitCredits, remainingPercent: remaining, availableCredits: Math.round(limitCredits * remaining / 100),
      resetAt: '2099-01-01T00:00:00Z',
    })) : [],
    availableCards: cardUsed ? 0 : 1,
    cards: [{ id: cardID, expires_at: 4070908800000, status: cardUsed ? 'used' : 'available' }],
    history: cardUsed ? [{ id: 'fixture-reset', card_id: cardID, created_at: Date.now() }] : [],
    serverTime: Date.now(),
  };
};

const cloud = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  const json = (value, status = 200) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    });
    res.end(JSON.stringify(value));
  };
  if (req.method === 'OPTIONS') return json({});
  // The account page lists passkeys; the service always answers with an array.
  if (path === '/account/passkeys') return json({ passkeys: [] });
  if (path === '/auth/me') return json({
    id: 11, username: 'subscription-fixture', email: 'subscription@fixture.invalid',
    subscription: desktopSubscription,
  });
  if (path === '/models') return json({ models: [] });
  if (path === '/tochat/quota' || path === '/quota/overview') {
    assert.equal(req.headers.authorization, 'Bearer subscription-fixture-token');
    return overviewUnavailable && path === '/quota/overview'
      ? json({ detail: 'Fixture quota error' }, 503)
      : json(quota());
  }
  if (path === '/quota/cards/use' && req.method === 'POST') {
    assert.equal(req.headers.authorization, 'Bearer subscription-fixture-token');
    let body = '';
    for await (const part of req) body += part;
    resetAttempts.push(JSON.parse(body).cardId);
    if (activeWork) return json({ code: 'busy' }, 400);
    assert.equal(cardUsed, false);
    cardUsed = true;
    remaining = 100;
    return json({ ok: true });
  }
  if (path === '/account/messages') return json({ messages: [], unread: 0 });
  if (path === '/account/events-ticket') {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end('{}');
  }
  if (path.startsWith('/billing/') && req.method !== 'GET') billingWrites.push(path);
  json({});
});

let core, browser;
try {
  await new Promise(resolve => cloud.listen(0, '127.0.0.1', resolve));
  const cloudBase = 'http://127.0.0.1:' + cloud.address().port;
  const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
  core = await startASAPIServer({
    port: 0, ...(build ? { uiResources: () => ({ activeDirectory: build }) } : {}),
  });
  const base = 'http://127.0.0.1:' + core.address().port;
  browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
  const context = await browser.newContext({ locale: 'zh-CN', colorScheme: 'dark', viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(({ base, cloudBase }) => {
    for (const [key, value] of Object.entries({
      server_url: base, username: 'subscription-fixture', tora_auth_token: 'subscription-fixture-token',
      tora_auth_username: 'subscription-fixture', tora_auth_email: 'subscription@fixture.invalid',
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
    await page.route(base + '/assets/**', route => {
      const file = new URL(route.request().url()).pathname.slice('/assets/'.length);
      return route.fulfill({ path: resolve(build, 'assets', file) });
    });
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator('[data-sidebar=footer]').waitFor();
  await page.getByTestId('account-menu-trigger').click();
  await page.getByTestId('open-quota').click();

  const panel = page.getByTestId('quota-page');
  // Clients show what is left in percent. The Credits amounts stay on the server.
  const left = async (percent, count = 2) => {
    await page.waitForFunction(([text, count]) => [...document.querySelectorAll('[data-testid=quota-page] span')].filter(node => node.textContent === text).length === count, [`剩余 ${percent}%`, count]);
    assert.doesNotMatch(await panel.innerText(), /Credits|\d+ \/ \d+/);
  };
  await panel.getByText('Free', { exact: true }).waitFor();
  await left(77, 2);
  await panel.getByText('DeepSeek 和 Claude 共用，各设备同步').waitFor();
  assert.doesNotMatch(await panel.innerText(), /免费|不占用|不扣/);
  assert.equal(await panel.getByRole('button', { name: '使用重置卡' }).isEnabled(), true);

  await panel.getByRole('button', { name: '查看套餐' }).click();
  const plans = page.getByTestId('subscription-page');
  await plans.getByRole('heading', { name: '在 iPhone 或 iPad 上订阅' }).waitFor();
  const plan = name => plans.getByRole('article', { name, exact: true });
  const freePlan = plan('Free');
  assert.equal(await freePlan.getAttribute('aria-current'), 'true');
  await freePlan.getByText('当前套餐').waitFor();
  const chatPlus = plan('Chat+');
  const proPlan = plan('Pro');
  assert.match(await chatPlus.innerText(), /\$8\b/);
  assert.match(await chatPlus.innerText(), /\$79.99/);
  assert.match(await chatPlus.innerText(), /额度为 Free 的 5 倍/);
  assert.match(await plans.innerText(), /Chat\+ 及以上都包含/);
  assert.match(await plans.innerText(), /1M 上下文/);
  assert.match(await chatPlus.innerText(), /DeepSeek、Claude Haiku/);
  assert.match(await proPlan.innerText(), /额度为 Free 的 10 倍以上[\s\S]*Claude Sonnet、Opus/);
  assert.match(await freePlan.innerText(), /基础额度/);
  assert.doesNotMatch(await plans.innerText(), /深度思考|仅聊天|Credits/);
  if (process.env.TORA_UI_SCREENSHOT) await plans.screenshot({ path: process.env.TORA_UI_SCREENSHOT });
  assert.match(await proPlan.innerText(), /推荐/);
  const maxPlan = plan('Max');
  assert.match(await maxPlan.innerText(), /额度为 Pro 的 5 倍/);
  assert.equal(await plans.locator('[aria-current=true]').count(), 1);
  assert.equal(await plans.getByText('30 天滚动额度').count(), 0);
  assert.equal(await plans.getByRole('button', { name: '通过爱发电订阅' }).count(), 0);
  assert.match(await plan('Max+').innerText(), /额度为 Pro 的 10 倍/);
  assert.match(await plan('Ultra').innerText(), /额度为 Pro 的 25 倍/);
  await page.locator('[data-settings-nav=quota]').click();
  await panel.getByText('Free', { exact: true }).waitFor();

  const refresh = () => panel.getByRole('button', { name: '刷新额度' }).click();
  planId = 'plus';
  await refresh();
  await panel.getByText('Chat+', { exact: true }).waitFor();
  await left(77);

  planId = 'pro';
  await refresh();
  await panel.getByText('Pro', { exact: true }).waitFor();
  await left(77);
  assert.equal(await panel.getByRole('progressbar', { name: '5 小时额度' }).count(), 1);
  assert.equal(await panel.getByRole('progressbar', { name: '7 天额度' }).count(), 1);
  assert.equal(await panel.getByText('30 天滚动额度').count(), 0);
  assert.equal(await panel.getByText(/起恢复/).count(), 2);
  if (process.env.TORA_SCREENSHOT_DIR) await page.getByRole('dialog').first().screenshot({ path: `${process.env.TORA_SCREENSHOT_DIR}/quota-page-pro.png` });

  const selectCard = () => panel.getByRole('button', { name: '使用重置卡' }).click();
  const confirmation = page.getByRole('dialog', { name: '使用重置卡' });
  await selectCard();
  await confirmation.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(resetAttempts, []);

  await selectCard();
  await confirmation.getByRole('button', { name: '确认使用' }).click();
  await panel.getByRole('alert').getByText('请先结束正在运行的官方模型任务，再使用重置卡').waitFor();
  assert.equal(cardUsed, false);
  activeWork = false;
  await selectCard();
  await confirmation.getByRole('button', { name: '确认使用' }).click();
  await panel.getByText('额度已重置', { exact: true }).waitFor();
  await left(100);
  assert.deepEqual(resetAttempts, [cardID, cardID]);
  await panel.getByText('历史记录').click();
  await panel.getByText('使用了重置卡').waitFor();

  planId = 'max5';
  remaining = 34;
  await refresh();
  await left(34);
  assert.equal(await panel.getByRole('progressbar').count(), 2);
  assert.equal(await panel.getByRole('progressbar', { name: '7 天额度' }).count(), 1);

  overviewUnavailable = true;
  await refresh();
  await panel.getByText('暂时无法读取最新额度，请刷新重试。').waitFor();
  overviewUnavailable = false;
  remaining = 42;
  await refresh();
  await left(42);

  await page.getByRole('button', { name: '账号', exact: true }).click();
  await page.getByTestId('subscription-quota').getByRole('button', { name: '查看额度' }).click();
  await left(42);
  // Settings now closes from its Close button; there is no Back to Covey link.
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await panel.waitFor({ state: 'detached' });

  const receiveSubscription = async (tier, expiry) => {
    planId = tier;
    desktopSubscription = { planId: tier, source: 'app-store', expiresAt: expiry };
    await Promise.all([
      page.waitForResponse(response => response.url().includes('/auth/me?platform=desktop')),
      page.evaluate(() => window.dispatchEvent(new Event('focus'))),
    ]);
  };
  const celebrationMedia = [];
  page.on('request', request => {
    if (request.resourceType() === 'media') celebrationMedia.push(request.url());
  });
  const notice = page.getByTestId('desktop-subscription-celebration');
  await receiveSubscription('pro', '2099-01-01T00:00:00Z');
  await notice.getByText('订阅已生效').waitFor();
  await notice.getByText('Pro', {exact:true}).waitFor();
  const artwork = notice.locator('canvas');
  await page.waitForFunction(() => document.querySelector('.tora-subscription-celebration__art')?.dataset.motionPhase === 'playing');
  assert.equal(await artwork.getAttribute('data-confirmed'), null);
  const openingFrame = await artwork.evaluate(canvas => canvas.toDataURL());
  await page.waitForTimeout(1800);
  assert.equal(await artwork.getAttribute('data-motion-phase'), 'playing');
  assert.notEqual(await artwork.evaluate(canvas => canvas.toDataURL()), openingFrame);
  await page.waitForFunction(() => document.querySelector('.tora-subscription-celebration__art')?.dataset.motionPhase === 'settled',
    undefined, { timeout: 18000 });
  assert.equal(await artwork.getAttribute('data-confirmed'), 'true');
  const restingFrame = await artwork.evaluate(canvas => canvas.toDataURL());
  await page.waitForTimeout(200);
  assert.equal(await artwork.evaluate(canvas => canvas.toDataURL()), restingFrame);
  await notice.getByRole('button', {name:'关闭'}).click();
  await notice.waitFor({state:'hidden'});

  await receiveSubscription('pro', '2099-02-01T00:00:00Z');
  assert.equal(await notice.count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await receiveSubscription('max5', '2099-02-01T00:00:00Z');
  await notice.getByText('Max', {exact:true}).waitFor();
  assert.equal(await notice.getAttribute('data-motion'), 'off');
  await page.waitForFunction(() => document.querySelector('.tora-subscription-celebration__art')?.dataset.motionPhase === 'settled');
  const staticFrame = await artwork.evaluate(canvas => canvas.toDataURL());
  await page.waitForTimeout(150);
  assert.equal(await artwork.evaluate(canvas => canvas.toDataURL()), staticFrame);
  await notice.getByRole('button', {name:'查看额度'}).click();
  await panel.getByText('Max', {exact:true}).waitFor();
  await notice.waitFor({state:'hidden'});
  assert.deepEqual(celebrationMedia, []);
  assert.deepEqual(billingWrites, []);
  assert.deepEqual(errors, []);
  console.log('Avatar and settings navigation, App Store plans, live quota windows, refresh, reset cards and subscription success motion passed.');
} finally {
  await browser?.close();
  const close = server => server && new Promise(resolve => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await Promise.all([close(core), close(cloud)]);
  rmSync(home, { recursive: true, force: true });
}
