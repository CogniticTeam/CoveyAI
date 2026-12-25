// 无头 UI 测试：设置 → 外观 →“回复流动效果”开关（写入 tora.motion.stream），系统减少动态效果时置灰。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; } });
const h = await startHarness('stream-motion');
try {
	for (const { locale, name } of [{ locale: 'zh', name: '回复流动效果' }, { locale: 'en', name: 'Flowing replies' }]) {
		const { page, errors } = await h.openPage({ locale, bridge });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		await page.locator('[data-settings-nav=appearance]').click();
		const sw = page.getByRole('switch', { name, exact: true });
		await sw.waitFor({ state: 'visible' });
		assert.equal(await sw.getAttribute('aria-checked'), 'true', '默认开启');
		await sw.click();
		assert.equal(await page.evaluate(() => localStorage.getItem('tora.motion.stream')), '0');
		assert.equal(await sw.getAttribute('aria-checked'), 'false');
		await sw.click();
		assert.equal(await page.evaluate(() => localStorage.getItem('tora.motion.stream')), '1');
		await h.shot(page, `stream-motion-settings-${locale}.png`);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.waitForFunction(n => document.querySelector(`[role=switch][aria-label="${n}"]`)?.hasAttribute('disabled'), name);
		assert.equal(await sw.getAttribute('aria-checked'), 'false', '减少动态效果时显示为关闭');
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('stream motion settings UI: ok');
} finally {
	await h.close();
}
