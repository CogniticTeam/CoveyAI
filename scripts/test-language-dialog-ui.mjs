// 在隔离的未登录窗口验证语言搜索，以及弹窗覆盖登录页时的稳定性。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((path) => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const zhLocale=JSON.parse(readFileSync(new URL('../packages/desktop/frontend/src/i18n/locales/zh.json',import.meta.url),'utf8'));
const enLocale=JSON.parse(readFileSync(new URL('../packages/desktop/frontend/src/i18n/locales/en.json',import.meta.url),'utf8'));
const testHome = mkdtempSync(join(tmpdir(), 'tora-language-dialog-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('tora:first-run:intro:v1', '1');
    localStorage.setItem('tora:first-run:tour:v1', '1');
    localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
    localStorage.setItem('tora_language_preference', 'zh');
    localStorage.setItem('tora.theme', 'dark');
    localStorage.removeItem('tora_auth_token');
    window.toraWindow = {
      isMaximized: () => false, onMaximizeChange: () => {},
      getSystemLocale: () => 'zh-CN', getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.tora-auth-form');
  await card.locator('[data-auth-step="entry"]').waitFor({state:'visible'});
  // v1.1.3: the login page's language control is a searchable popover (no modal dialog, no close button).
  const trigger = page.getByRole('button', { name: zhLocale.languageDialog.title, exact: true });
  const popover = page.locator('[data-slot="popover-content"]');
  const options = page.getByRole('listbox', { name: zhLocale.languageDialog.title, exact: true }).getByRole('option');
  await trigger.click();
  await popover.waitFor({ state: 'visible' });
  assert.equal(await popover.evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region')), 'no-drag', 'Portal 内容必须排除登录页的原生拖拽区域');
  await page.keyboard.press('Escape');
  await popover.waitFor({state:'hidden'});
  assert.equal(await card.locator('[data-auth-step="entry"]').isVisible(),true,'关闭后返回登录页');
  await trigger.click();
  const search = popover.getByRole('searchbox', { name: zhLocale.languageDialog.search });
  await search.waitFor({ state: 'visible' });
  await popover.evaluate(async element => {
    await document.fonts.ready;
    await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
  });
  const popoverBounds = await popover.boundingBox();
  await search.fill('traditional');
  assert.equal(await options.filter({ hasText: /繁體中文/ }).count(), 2);
  assert.equal(await options.filter({ hasText: /简体中文/ }).count(), 0);
  await search.fill('繁體');
  assert.equal(await options.filter({ hasText: /繁體中文/ }).count(), 2, '繁简中文名称都应可搜索');
  await search.fill('hong kong');
  await popover.locator('[lang="zh-TW"]').waitFor({ state: 'detached' });
  assert.equal(await options.count(), 1);
  assert.equal(await options.filter({ hasText: /繁體中文.*中國香港/ }).count(), 1);
  await search.fill('not-a-language');
  assert.equal(await popover.getByRole('status').getByText(zhLocale.languageDialog.noResults).isVisible(), true);
  const filteredBounds = await popover.boundingBox();
  assert.ok(Math.abs(filteredBounds.width - popoverBounds.width) < 1, '搜索结果变化应保持选择器宽度');
  assert.ok(Math.abs(filteredBounds.x - popoverBounds.x) < 1, '搜索结果变化不应让选择器左右移动');
  await search.fill('');
  assert.equal(await options.count(), 6, '跟随系统加五种界面语言');
  await page.screenshot({ path: join(tmpdir(), 'tora-language-search-login.png') });

  const cardBounds = await card.boundingBox();
  await page.waitForTimeout(300);
  const cardAfter = await card.boundingBox();
  assert.ok(Math.abs(cardBounds.x - cardAfter.x) < 1 && Math.abs(cardBounds.y - cardAfter.y) < 1,
    '打开语言选择后登录卡片不应移动');
  await search.fill('english');
  await options.filter({ hasText: 'English (US)' }).click();
  await popover.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('tora_language_preference')), 'en-US');
  assert.equal(await card.locator('[data-auth-step="entry"]').isVisible(), true);
  await page.setViewportSize({ width: 390, height: 760 });
  await page.getByRole('button', { name: enLocale.languageDialog.title, exact: true }).click();
  await page.getByRole('listbox', { name: enLocale.languageDialog.title, exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    '窄窗口下语言选择不能造成横向溢出');
  assert.deepEqual(errors, [], `页面脚本错误：${errors.join(' | ')}`);
  console.log('语言搜索、多语名称、无结果、选择器稳定与窄窗口布局：通过');
} finally {
  await browser.close();
  server.closeAllConnections?.();
  await Promise.race([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => setTimeout(resolve, 1000))]);
  rmSync(testHome, { recursive: true, force: true });
}
