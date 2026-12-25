// 无头 UI 测试：设置 → 关于 → 开源许可。列表来自这次构建生成的 licenses/third-party.json。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('licenses');
try {
	const catalog = await (await fetch(`${h.base}/licenses/third-party.json`)).json();
	for (const { locale, theme, lang, title } of [
		{ locale: 'zh', theme: 'light', title: '开源许可' },
		{ locale: 'zh', theme: 'dark', lang: 'zh-TW', title: '開源授權' },
		{ locale: 'en', theme: 'dark', title: 'Open-source licenses' },
	]) {
		const { page, errors } = await h.openPage({ locale, theme, bridge: () => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; } }), storage: lang ? { tora_language_preference: lang } : {}, viewport: { width: 1280, height: 860 } });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		await page.locator('[data-settings-nav=about]').click();
		const tag = `${lang ?? locale}-${theme}`;
		assert.match(await page.locator('[data-settings-page=about]').innerText(), new RegExp(title));
		await h.shot(page.locator('[data-settings-panel]'), `about-${tag}.png`);

		await page.getByTestId('open-licenses').click();
		const dialog = page.getByTestId('licenses-dialog');
		const rows = dialog.locator('button[aria-expanded]');
		await rows.first().waitFor();
		assert.equal(await rows.count(), catalog.components.length, '列表数量与清单一致');
		assert.match(await rows.first().innerText(), /^Covey/);
		await h.shot(dialog, `licenses-${tag}.png`);

		await dialog.locator('input').fill('AgentScope web');
		assert.equal(await rows.count(), 1);
		await rows.first().click();
		assert.match(await dialog.locator('pre').innerText(), /CogniticTeam has modified it since[\s\S]*Apache License[\s\S]*Copyright 2024 Alibaba/);
		await h.shot(dialog, `licenses-open-${tag}.png`);
		await dialog.locator('input').fill('FFmpeg');
		await rows.first().click();
		assert.match(await dialog.locator('pre').innerText(), /can be replaced[\s\S]*GNU LESSER GENERAL PUBLIC LICENSE/);
		await dialog.locator('input').fill('zzzz');
		assert.equal(await rows.count(), 0);

		// Esc 只关这一层，设置窗口还在。
		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'hidden' });
		assert.equal(await page.locator('[data-settings-panel]').isVisible(), true);
		assert.deepEqual(errors, []);
		await page.close();
	}

	// 清单读不到时说明原因并能重试。
	const { page } = await h.openPage({ locale: 'zh', theme: 'light', bridge: () => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; } }), viewport: { width: 1280, height: 860 } });
	await page.route('**/licenses/third-party.json', route => route.fulfill({ status: 404, body: '' }));
	await page.waitForFunction(() => typeof window.__menu === 'function');
	await page.evaluate(() => window.__menu('settings'));
	await page.locator('[data-settings-nav=about]').click();
	await page.getByTestId('open-licenses').click();
	const dialog = page.getByTestId('licenses-dialog');
	await dialog.getByRole('alert').waitFor();
	await page.unroute('**/licenses/third-party.json');
	await dialog.getByRole('button', { name: '重试' }).click();
	await dialog.locator('button[aria-expanded]').first().waitFor();
	console.log(`Licenses dialog verified: ${catalog.components.length} components.`);
} finally {
	await h.close();
}
