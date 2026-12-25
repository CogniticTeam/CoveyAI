// 无头 UI 测试：设置 → 通用 → 电源（运行时禁止睡眠、合盖后继续）。
// 主进程用替身；真实的系统断言由 packages/desktop/test/power.test.mjs 和手动 pmset -g assertions 验证。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => () => {
	let settings = { preventSleep: false, lidClosed: false };
	const platform = '__PLATFORM__';
	const state = () => ({
		settings: { ...settings }, platform, lidSupported: platform === 'darwin',
		working: 1, blocking: settings.preventSleep, onBattery: __BATTERY__,
		lid: platform !== 'darwin' || !settings.preventSleep || !settings.lidClosed ? 'off' : 'ready',
	});
	return {
		platform,
		onMenuCommand: cb => { window.__menu = cb; return () => {}; },
		getPower: async () => state(),
		onPowerChange: () => () => {},
		setPower: async patch => { window.__coveyCalls.push(patch); settings = { ...settings, ...patch }; return state(); },
	};
};
const withPlatform = (platform, battery) => ({ toString: () => bridge().toString().replaceAll('__PLATFORM__', platform).replaceAll('__BATTERY__', String(battery)) });

const h = await startHarness('power');
try {
	const cases = [
		{ locale: 'zh', theme: 'light', platform: 'darwin', battery: false },
		{ locale: 'zh-TW', theme: 'light', platform: 'darwin', battery: true },
		{ locale: 'en', theme: 'dark', platform: 'darwin', battery: false },
		{ locale: 'en', theme: 'light', platform: 'win32', battery: false },
	];
	for (const { locale, theme, platform, battery } of cases) {
		const storage = locale === 'zh-TW' ? { tora_language_preference: 'zh-TW' } : {};
		const { page, errors } = await h.openPage({ locale: locale === 'zh-TW' ? 'zh' : locale, theme, storage, bridge: withPlatform(platform, battery) });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		const section = page.locator('[data-power-section]');
		await section.waitFor({ state: 'visible' });
		await section.scrollIntoViewIfNeeded();
		const prevent = page.getByTestId('power-prevent-sleep');
		assert.equal(await prevent.getAttribute('aria-checked'), 'false', '默认关闭');
		const lid = page.getByTestId('power-lid');
		if (platform !== 'darwin') {
			assert.equal(await lid.count(), 0, 'Windows 不显示合盖选项');
		} else {
			assert.equal(await lid.count(), 0, '防睡眠关着时不显示依赖它的合盖选项');
		}
		await prevent.click();
		await page.waitForFunction(() => window.__coveyCalls.at(-1)?.preventSleep === true);
		if (platform === 'darwin') {
			await lid.waitFor({ state: 'visible' });
			await lid.click();
			await page.waitForFunction(() => window.__coveyCalls.at(-1)?.lidClosed === true);
			assert.equal(await lid.getAttribute('aria-checked'), 'true');
			const status = await page.getByTestId('power-lid-status').textContent();
			if (battery) assert.match(status, /電池/);
			else assert.match(status, locale !== 'en' ? /合上盖子，任务会继续/ : /close the lid/);
		}
		await page.waitForTimeout(250);
		await h.shot(section, `power-${platform}-${locale}-${theme}${battery ? '-battery' : ''}.png`);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('power UI: ok');
} finally {
	await h.close();
}
