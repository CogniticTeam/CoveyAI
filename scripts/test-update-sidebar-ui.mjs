// 无头 Chrome：侧边栏里的更新入口——发现新版、下载中、下载完成、重启中、失败；各语言、浅深色、从右到左。
// 主进程的更新桥用假数据代替：真实的下载和重启安装见 test-update-electron.mjs、test-signed-upgrade.mjs。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build。截图目录：TORA_SCREENSHOT_DIR。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => ({
	getAppVersion: () => '1.2.1',
	getUpdateState: () => null,
	onUpdateState: cb => { window.__update = cb; return () => {}; },
	onMenuCommand: cb => { window.__menu = cb; return () => {}; },
	checkForUpdates: async () => ({ status: 'up-to-date' }),
	updateAction: async action => {
		(window.__actions ??= []).push(action);
		if (action === 'running-work') return window.__work ?? { tasks: 0, commands: false };
		if (action.startsWith('install')) return { status: 'installing' };
		return null;
	},
});
const base = { version: '1.2.2', platform: 'darwin', percent: 0 };
const states = {
	available: { ...base, status: 'available' },
	downloading: { ...base, status: 'downloading', percent: 38, bytesPerSecond: 4_200_000, totalBytes: 214_000_000, transferredBytes: 81_300_000 },
	ready: { ...base, status: 'ready', percent: 100 },
	installing: { ...base, status: 'installing', percent: 100 },
	error: { ...base, status: 'error' },
};
const languages = ['zh', 'zh-TW', 'zh-HK', 'en', 'fr', 'ru', 'es', 'ar'];

const tooLong = [];
const h = await startHarness('update-sidebar');
const open = (language, theme) => h.openPage({ locale: language.startsWith('zh') ? 'zh' : 'en', theme, bridge, viewport: { width: 1100, height: 720 }, storage: { tora_language_preference: language } });
const row = page => page.locator('[data-testid=sidebar-update]');
const show = async (page, state) => { await page.evaluate(value => window.__update(value), state); if (state) await row(page).and(page.locator(`[data-status=${state.status}]`)).waitFor(); };
const actions = page => page.evaluate(() => window.__actions?.splice(0) ?? []);

async function look(language, theme) {
	const { page, errors } = await open(language, theme);
	await page.locator('[data-testid=account-menu-trigger]').waitFor();
	assert.equal(await row(page).count(), 0, 'no update: no row');
	for (const [name, state] of Object.entries(states)) {
		await show(page, state);
		const place = await row(page).boundingBox(), account = await page.locator('[data-testid=account-menu-trigger]').boundingBox();
		assert.ok(place.y + place.height <= account.y + 1 && account.y - place.y - place.height < 12, 'directly above the account button');
		const text = await row(page).innerText();
		assert.doesNotMatch(text, /appUpdate\./, `${language} ${name}: translated`);
		if (!await row(page).locator('[role=status]').evaluate(node => node.scrollWidth <= node.clientWidth + 1)) tooLong.push(`${language} ${name}: ${text.replace(/\s+/g, ' ')}`);
		assert.equal(await page.locator('#tour-llm-select').first().isVisible(), true, 'the app stays usable');
		await page.waitForTimeout(250);
		await h.shot(page, `sidebar-${name}-${language}-${theme}.png`, { clip: { x: language === 'ar' ? 1100 - 300 : 0, y: 560, width: 300, height: 160 } });
	}
	assert.deepEqual(errors, []);
	await page.close();
	console.log('ok look', language, theme);
}

async function behaviour() {
	const { page, errors } = await open('zh', 'light');
	await page.locator('[data-testid=account-menu-trigger]').waitFor();
	const button = row(page).locator('button').first();
	await show(page, states.available); await button.click();
	assert.deepEqual(await actions(page), ['download']);
	await show(page, states.downloading);
	assert.match(await row(page).innerText(), /38%/);
	assert.equal(await row(page).locator('[role=progressbar]').getAttribute('aria-valuenow'), '38');
	await button.click({ force: true });
	assert.deepEqual(await actions(page), [], 'nothing to click while downloading');
	await h.shot(page, 'window-downloading.png');
	await show(page, states.error); await button.click(); await row(page).locator('button').nth(1).click();
	assert.deepEqual(await actions(page), ['download', 'website']);

	// 没有工作在进行：点一下就重启。
	await show(page, states.ready); await button.click();
	await page.waitForFunction(() => window.__actions?.includes('install'));
	assert.deepEqual(await actions(page), ['running-work', 'install']);
	// 有任务和命令在运行：先说明，取消后什么都不发生。
	await page.evaluate(() => { window.__work = { tasks: 1, commands: true }; });
	await button.click();
	const dialog = page.locator('[data-testid=restart-to-update]');
	await dialog.waitFor(); await page.waitForTimeout(300);
	assert.equal(await dialog.locator('p').count(), 2);
	await h.shot(page, 'restart-dialog.png');
	await dialog.getByRole('button').first().click(); await dialog.waitFor({ state: 'hidden' });
	assert.deepEqual(await actions(page), ['running-work']);
	await button.click(); await dialog.getByRole('button').last().click(); await dialog.waitFor({ state: 'hidden' });
	assert.deepEqual(await actions(page), ['running-work', 'install-anyway']);

	// 设置 › 关于 跟着同一个状态走。
	await page.evaluate(() => window.__menu('settings'));
	await page.locator('[data-settings-nav=about]').click();
	const about = page.locator('[data-settings-page=about]');
	for (const [name, state] of Object.entries(states)) {
		await page.evaluate(value => window.__update(value), state);
		await about.getByText('Covey 1.2.2').waitFor();
		if (name === 'downloading') await h.shot(page, 'about-downloading.png');
	}
	await page.evaluate(() => window.__update(null));
	await about.getByRole('button', { name: '检查更新' }).click();
	await about.getByText('当前已是最新版本').waitFor();
	assert.deepEqual(errors, []);
	await page.close();
	console.log('ok behaviour');
}

/** 没发出的文字在重启后还在；发出或清空后不再恢复。 */
async function draft() {
	const text = '这段话还没有发出去\n第二行';
	const model = { id: 'draft-model', provider: 'custom', label: 'Draft', model: 'draft-model', baseURL: 'http://draft-model.invalid/v1', apiKey: 'test', enabled: true, vision: null };
	const { page, errors } = await open('zh', 'light');
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [model] }) }));
	await page.reload({ waitUntil: 'domcontentloaded' });
	const composer = page.locator('#tour-chat-textarea');
	await page.locator('#tour-llm-select').first().click();
	await page.locator('[data-slot="popover-content"]').getByRole('button', { name: 'draft-model', exact: true }).click();
	await page.locator('[data-slot="popover-content"]').waitFor({ state: 'hidden' });
	await composer.fill(text);
	await show(page, states.installing);
	assert.equal(await composer.inputValue(), text);
	await page.evaluate(() => sessionStorage.clear());
	await page.goto(h.base + '/', { waitUntil: 'domcontentloaded' });
	await composer.waitFor();
	assert.equal(await composer.inputValue(), text);
	await composer.fill('');
	await page.waitForFunction(() => !localStorage.getItem('covey:update-draft:v1'));
	assert.deepEqual(errors, []);
	await page.close();
	console.log('ok draft');
}

try {
	const jobs = [behaviour, draft, ...languages.map((language, i) => () => look(language, i % 2 ? 'dark' : 'light')), () => look('zh', 'dark'), () => look('ar', 'light')];
	// Three pages at a time: about a third of the time, without crowding the machine.
	await Promise.all(Array.from({ length: 3 }, async () => { while (jobs.length) await jobs.shift()(); }));
	assert.deepEqual(tooLong, [], 'every label fits');
} finally {
	await h.close();
}
