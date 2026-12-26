// 无头 Chrome：更新页在使用过程中出现时——
// - 没发出的文字在更新页收起、以及重启安装之后都还在；发出或清空后不再恢复；
// - 任务运行期间检查更新：「关于」页说明会在任务完成后提示（简中 / 繁中 / 英文，浅色 / 深色）。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => ({
	getRequiredUpdate: () => null,
	onRequiredUpdate: cb => { window.__update = cb; return () => {}; },
	onMenuCommand: cb => { window.__menu = cb; return () => {}; },
	checkForUpdates: async () => ({ status: 'downloading', version: '1.1.8', deferred: true }),
});
const downloading = { version: '1.1.8', platform: 'darwin', status: 'downloading', percent: 12, bytesPerSecond: 4e6, totalBytes: 2e8, transferredBytes: 24e6, releaseNotes: null };
const draft = '这段话还没有发出去\n第二行';

const h = await startHarness('update-interrupt');
try {
	{
		// 输入框要先选一个模型才显示。
		const model = { id: 'draft-model', provider: 'custom', label: 'Draft', model: 'draft-model', baseURL: 'http://draft-model.invalid/v1', apiKey: 'test', enabled: true, vision: null };
		const { page, errors } = await h.openPage({ bridge });
		await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [model] }) }));
		await page.reload({ waitUntil: 'domcontentloaded' });
		const composer = page.locator('#tour-chat-textarea');
		await page.locator('#tour-llm-select').first().click();
		await page.locator('[data-slot="popover-content"]').getByRole('button', { name: 'draft-model', exact: true }).click();
		await page.locator('[data-slot="popover-content"]').waitFor({ state: 'hidden' });
		await composer.fill(draft);
		await h.shot(page, 'draft-before.png');
		await page.evaluate(state => { window.__update(state); window.__update({ ...state, percent: 40 }); }, downloading);
		await page.locator('[data-required-update=downloading]').waitFor();
		assert.equal(await composer.count(), 0);
		await h.shot(page, 'draft-update-page.png');
		// 更新被撤回：回到原来的界面。
		await page.evaluate(() => window.__update(null));
		await composer.waitFor();
		assert.equal(await composer.inputValue(), draft);
		// 重启安装：新的进程没有 sessionStorage。
		await page.evaluate(state => window.__update(state), downloading);
		await page.locator('[data-required-update]').waitFor();
		await page.evaluate(() => sessionStorage.clear());
		await page.goto(h.base + '/', { waitUntil: 'domcontentloaded' });
		await composer.waitFor();
		assert.equal(await composer.inputValue(), draft);
		await h.shot(page, 'draft-after-restart.png');
		// 清空（发送也会清空）后不再恢复。
		await composer.fill('');
		await page.waitForFunction(() => !localStorage.getItem('covey:update-draft:v1'));
		await page.reload({ waitUntil: 'domcontentloaded' });
		await composer.waitFor();
		assert.equal(await composer.inputValue(), '');
		assert.deepEqual(errors, []);
		await page.close();
		console.log('ok draft');
	}
	const texts = { zh: '等任务、终端命令和输入停下后会提示更新', 'zh-TW': '等工作、終端機指令和輸入停下後會提示更新', en: 'You can update when you are not in the middle of something' };
	for (const [lang, theme] of [['zh', 'light'], ['zh', 'dark'], ['zh-TW', 'light'], ['en', 'dark']]) {
		const { page, errors } = await h.openPage({ locale: lang === 'en' ? 'en' : 'zh', theme, bridge, storage: { tora_language_preference: lang } });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		await page.locator('[data-settings-nav=about]').click();
		const about = page.locator('[data-settings-page=about]');
		await about.getByRole('button', { name: /检查更新|檢查更新|Check for updates/ }).click();
		await about.getByText(texts[lang]).waitFor();
		await page.waitForTimeout(300);
		await h.shot(page, `deferred-${lang}-${theme}.png`);
		assert.deepEqual(errors, []);
		await page.close();
		console.log('ok deferred', lang, theme);
	}
} finally {
	await h.close();
}
