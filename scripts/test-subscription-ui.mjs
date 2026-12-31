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
let afdianOffers = null; // null: the service has no Afdian part yet
let afdianOrder = null;
let afdianReachable = true;
const afdianRequests = [];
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
  if (path.startsWith('/billing/afdian/')) {
    assert.equal(req.headers.authorization, 'Bearer subscription-fixture-token');
    if (!afdianOffers) return json({ detail: 'Not Found' }, 404);
    if (path === '/billing/afdian/plans') return json(afdianOffers);
    let body = '';
    for await (const part of req) body += part;
    afdianRequests.push([path, body && JSON.parse(body)]);
    if (path === '/billing/afdian/checkout') return json({ id: 'cva' + '0'.repeat(32), planId: 'pro', url: 'https://afdian.com/order/create?custom_order_id=fixture' });
    if (path === '/billing/afdian/claim') return JSON.parse(body).orderNo === '202612270000000000000001' ? json({ order: afdianOrder }) : json({ code: 'not_found' }, 404);
    return afdianReachable ? json({ checked: true, order: afdianOrder }) : json({ checked: false, order: null });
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
    window.paymentCalls = [];
    window.toraWindow = {
      payment: { open: async url => { window.paymentCalls.push(['open', url]); return true; }, openInBrowser: async url => { window.paymentCalls.push(['browser', url]); return true; }, finish: async () => { window.paymentCalls.push(['finish']); return 'closed'; } },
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
  // Prices stand still until it is known whether Afdian is offered as well.
  await chatPlus.getByText('$8', { exact: true }).waitFor();
  assert.match(await chatPlus.innerText(), /\$8\b/);
  assert.match(await chatPlus.innerText(), /\$79.99/);
  assert.match(await chatPlus.innerText(), /额度为 Free 的 5 倍/);
  assert.match(await chatPlus.innerText(), /1M 上下文[\s\S]*每条 20 个附件，单个 30 MB[\s\S]*记忆不限条数/);
  assert.match(await freePlan.innerText(), /128K 上下文[\s\S]*每条 5 个附件，单个 10 MB[\s\S]*记忆不限条数/);
  await page.getByTestId('subscription-status').getByText('未订阅').waitFor();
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

  // Afdian: hidden while the service does not offer it, then one button per plan that can be bought.
  assert.equal(await plans.getByText('爱发电').count(), 0);
  const offer = (id, name, price, blocked = null) => ({ id, name, price, blocked });
  afdianOffers = { enabled: true, appStore: null, plans: [offer('plus', 'Chat+', '70.00'), offer('pro', 'Pro', '140.00'), offer('max5', 'Max', '700.00'), offer('max20', 'Max+', '1400.00'), offer('ultra', 'Ultra', '3500.00')] };
  await page.evaluate(() => { window.opened = []; window.open = url => { window.opened.push(url); return null; }; });
  const shot = async name => { if (process.env.TORA_SCREENSHOT_DIR) { await page.waitForTimeout(350); await page.screenshot({ path: `${process.env.TORA_SCREENSHOT_DIR}/${name}.png` }); } };
  const reopen = async () => { await page.locator('[data-settings-nav=quota]').click(); await panel.waitFor(); await page.locator('[data-settings-nav=subscription]').click(); await plans.waitFor(); };
  await page.reload();
  await page.getByTestId('account-menu-trigger').click();
  await page.getByTestId('open-quota').click();
  await page.evaluate(() => { window.opened = []; window.open = url => { window.opened.push(url); return null; }; });
  await page.locator('[data-settings-nav=subscription]').click();
  await proPlan.getByRole('button', { name: '通过爱发电购买 Pro，每月 140 元' }).waitFor();
  assert.equal(await plans.getByRole('button', { name: /通过爱发电购买/ }).count(), 5);
  // The large price is the one the button charges; the App Store price stands under it.
  assert.match(await proPlan.innerText(), /¥140\n?\/月[\s\S]*App Store \$19\.99\/月/);
  assert.equal(await freePlan.getByRole('button').count(), 0);
  await shot('afdian-plans');
  await proPlan.getByRole('button', { name: /通过爱发电购买/ }).click();
  const payment = page.getByTestId('afdian-payment');
  await payment.getByText('等待付款').waitFor();
  // In Covey's own payment window, not in the browser. Nothing closes it before the service has confirmed the order.
  assert.deepEqual(await page.evaluate(() => [window.paymentCalls, window.opened]), [[['open', 'https://afdian.com/order/create?custom_order_id=fixture']], []]);
  assert.deepEqual(afdianRequests.find(([path]) => path.endsWith('/checkout'))[1], { planId: 'pro', price: '140.00' });
  await payment.getByRole('button', { name: '检查支付状态' }).click();
  await payment.getByText('还没有收到付款。').waitFor();
  await shot('afdian-waiting');
  // Closed too early: the page still knows the payment, also after a restart.
  await page.keyboard.press('Escape');
  await payment.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByTestId('account-menu-trigger').click();
  await page.getByTestId('open-quota').click();
  await page.locator('[data-settings-nav=subscription]').click();
  await shot('afdian-check-status');
  await plans.getByRole('button', { name: '检查支付状态' }).click();
  await payment.getByText('等待付款').waitFor();
  afdianReachable = false;
  await payment.getByText('暂时无法核对付款，正在重试。已付款不会丢失。').waitFor();
  afdianReachable = true;
  afdianOrder = { orderNo: '202612270000000000000001', state: 'active', planId: 'pro', plan: 'Pro', months: 1, startsAt: Date.now() - 1000, expiresAt: Date.now() + 30 * 864e5 };
  planId = 'pro';
  assert.equal(await page.evaluate(() => window.paymentCalls.some(([name]) => name === 'finish')), false);
  await payment.getByText('Pro 已开通').waitFor();
  await page.waitForFunction(() => window.paymentCalls.filter(([name]) => name === 'finish').length === 1);
  assert.equal(await payment.getByText('付款页可能还开着').count(), 0);
  await payment.getByText(/有效期至 \d{4}年/).waitFor();
  await shot('afdian-active');
  await payment.getByRole('button', { name: '完成' }).click();
  await proPlan.getByText('当前套餐').waitFor();
  await proPlan.getByRole('button', { name: '续费 Pro，每月 140 元，通过爱发电付款' }).waitFor();
  assert.equal(await plans.getByRole('button', { name: '检查支付状态' }).count(), 0);

  await plans.getByRole('button', { name: '输入订单号' }).click();
  const claim = page.getByTestId('afdian-claim');
  await claim.getByLabel('爱发电订单号').fill('123');
  await claim.getByRole('button', { name: '核对' }).click();
  await claim.getByRole('alert').getByText(/没有找到这笔已付款的订单/).waitFor();
  await shot('afdian-claim-error');
  afdianOrder = { ...afdianOrder, state: 'review', expiresAt: undefined, startsAt: undefined };
  await claim.getByLabel('爱发电订单号').fill('202612270000000000000001');
  await claim.getByRole('button', { name: '核对' }).click();
  await claim.getByText('付款已收到，正在核对').waitFor();
  await shot('afdian-review');
  await claim.getByRole('button', { name: '完成' }).click();

  // English and Traditional Chinese, light: the longest labels must fit their buttons.
  for (const [language, scheme] of [['en', 'light'], ['zh-TW', 'light'], ['zh', 'dark']]) {
    await context.addInitScript(value => localStorage.setItem('tora_language_preference', value), language);
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await page.getByTestId('account-menu-trigger').click();
    await page.getByTestId('open-quota').click();
    await page.locator('[data-settings-nav=subscription]').click();
    await plan('Ultra').getByRole('button').waitFor();
    for (const button of await plans.getByRole('button').all()) assert.ok(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1), language + ': ' + await button.innerText());
    if (language !== 'zh') await shot('afdian-plans-' + language);
  }
  assert.doesNotMatch(await plans.innerText(), /Credits/);
  // An App Store subscription: a notice instead of every buy button. Not in use: how to get the money back.
  const offered = afdianOffers.plans;
  for (const [inactive, text, name] of [[false, '您已在 App Store 上订阅，请前往 App Store 管理您的订阅。在此期间，请不要前往爱发电购买。', 'app-store'], [true, /App Store 的 Pro 订阅暂未生效。请在 iPhone .*申请退款/, 'app-store-unused']]) {
    afdianOffers = { enabled: true, appStore: { planId: 'pro', plan: 'Pro', expiresAt: Date.now() + 20 * 864e5, inactive }, plans: offered.map(plan => ({ ...plan, blocked: 'app_store' })) };
    await page.reload();
    await page.getByTestId('account-menu-trigger').click();
    await page.getByTestId('open-quota').click();
    await page.locator('[data-settings-nav=subscription]').click();
    await page.getByTestId('app-store-subscription').getByText(text).waitFor();
    assert.equal(await plans.getByRole('button', { name: /爱发电|续费/ }).count(), 0);
    await shot('afdian-' + name);
  }
  planId = null; afdianOffers = null;
  await reopen();
  await page.locator('[data-settings-nav=quota]').click();
  await panel.getByRole('button', { name: '刷新额度' }).click();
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
