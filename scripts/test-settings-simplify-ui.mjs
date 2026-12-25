// 无头 UI 测试：精简后的设置窗口（12-21）。
// - 导航分类与旧板块名（quota / usage / memory / data / developer）的兼容跳转
// - 「智能补全」只有一个开关，默认开，修改即时写入 covey.smartCompletion
// - 旧版本留下的偏好原样保留（提示音、免打扰、对话宽度、防睡眠、运行参数）
// - 依赖项随开关隐藏、专业参数默认折叠
// - 每页截图：简中/繁中/英文 × 浅色/深色，另有窄窗口
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => ({
	onMenuCommand: cb => { window.__menu = cb; return () => {}; },
	setTaskNotificationsEnabled: () => {},
	setTaskNotificationPreferences: () => {},
	getPower: async () => ({ settings: { preventSleep: false, lidClosed: true }, platform: 'darwin', lidSupported: true, working: 0, blocking: false, lid: 'off', onBattery: false }),
	setPower: async patch => ({ settings: { preventSleep: !!patch.preventSleep, lidClosed: true }, platform: 'darwin', lidSupported: true, working: 0, blocking: false, lid: 'off', onBattery: false }),
	getComputerOverlay: async () => ({ settings: { enabled: true }, shortcut: '⌃⌥⌘.', platform: 'darwin' }),
	setComputerOverlay: async patch => ({ settings: patch, shortcut: '⌃⌥⌘.', platform: 'darwin' }),
});

// 旧版本（精简前）写下的偏好：都必须原样保留。
const legacy = {
	tora_sound: JSON.stringify({ enabled: true, replyDone: false, needConfirm: true, kind: 'soft', volume: 0.25 }),
	'covey:quiet-hours:v1': JSON.stringify({ enabled: true, start: '23:00', end: '07:30', allowNeedsAction: false }),
	'tora.chat.width': 'wide',
};

const h = await startHarness('settings-simplify');
try {
	// 旧的运行参数（不在任何档位上）：精简后仍保留，档位显示「自定义」。
	await fetch(h.base + '/admin/runtime', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ maxTokensBudget: 31000, toolOutputLimit: 7000, maxTurns: 55 }) });

	const cases = [
		{ locale: 'zh', theme: 'light' },
		{ locale: 'zh', theme: 'dark', lang: 'zh-TW' },
		{ locale: 'en', theme: 'dark' },
		{ locale: 'en', theme: 'light', narrow: true },
	];
	for (const { locale, theme, lang, narrow } of cases) {
		const zh = locale === 'zh';
		const storage = { ...legacy, ...(lang ? { tora_language_preference: lang } : {}) };
		const viewport = narrow ? { width: 860, height: 700 } : { width: 1280, height: 860 };
		const { page, errors } = await h.openPage({ locale, theme, bridge, storage, viewport });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		const panel = page.locator('[data-settings-panel]');
		await panel.waitFor({ state: 'visible' });
		const tag = `${lang ?? locale}-${theme}${narrow ? '-narrow' : ''}`;

		// 导航：精简后的分类（集成只在有插件桥时出现）。
		const nav = await panel.locator('[data-settings-nav]').evaluateAll(items => items.map(item => item.dataset.settingsNav));
		assert.deepEqual(nav, ['account', 'subscription', 'quota', 'general', 'appearance', 'model', 'personalization', 'privacy', 'advanced', 'about']);

		// 通用：智能补全默认开，切换即时写入。
		const general = page.locator('[data-settings-page=general]');
		await general.waitFor({ state: 'visible' });
		const smart = page.getByTestId('smart-completion');
		assert.equal(await smart.getAttribute('aria-checked'), 'true', '智能补全默认开');
		await smart.click();
		assert.equal(await page.evaluate(() => localStorage.getItem('covey.smartCompletion')), '0');
		await smart.click();
		assert.equal(await page.evaluate(() => localStorage.getItem('covey.smartCompletion')), '1');
		assert.match(await general.innerText(), zh ? (lang ? /輸入時提供文字補全和下一則訊息建議/ : /输入时提供文字补全和下一条消息建议/) : /Suggests completions/);

		// 防睡眠关：合盖选项隐藏，已存的 lidClosed 不被改写。
		assert.equal(await page.getByTestId('power-lid').count(), 0);
		// 提醒细节默认折叠；展开后旧的提示音与免打扰设置原样显示。
		const details = page.getByTestId('alert-details');
		assert.equal(await details.getAttribute('data-open'), 'false');
		assert.equal(await page.locator('[data-notification-preferences]').count(), 0);
		await h.shot(panel, `settings-general-${tag}.png`);
		await details.getByRole('button').first().click();
		assert.match(await details.innerText(), zh ? /水滴[\s\S]*25%/ : /Droplet[\s\S]*25%/, '保留旧音效与音量');
		const quiet = page.getByTestId('quiet-hours');
		assert.deepEqual(await quiet.locator('input[type=time]').evaluateAll(inputs => inputs.map(input => input.value)), ['23:00', '07:30'], '保留旧免打扰时段');
		const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tora_sound')));
		assert.equal(stored.kind, 'soft');
		assert.equal(stored.volume, 0.25);
		assert.equal(stored.replyDone, false);
		await general.evaluate(el => el.closest('.overflow-y-auto').scrollTo(0, 0));
		await h.shot(panel, `settings-general-open-${tag}.png`);

		// 关掉两个总开关：依赖它们的提醒细节一起隐藏，偏好保留。
		const soundSwitch = page.getByRole('switch', { name: zh ? '提示音' : 'Notification sound', exact: true });
		const notifySwitch = page.getByRole('switch', { name: zh ? (lang ? '任務系統通知' : '任务系统通知') : 'Task notifications', exact: true });
		if (await notifySwitch.count()) {
			await soundSwitch.click();
			await notifySwitch.click();
			assert.equal(await page.getByTestId('alert-details').count(), 0, '两个总开关都关时隐藏提醒细节');
			assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('tora_sound')))).kind, 'soft');
			await soundSwitch.click();
			await notifySwitch.click();
		}

		// 外观：旧的对话宽度保留。
		await panel.locator('[data-settings-nav=appearance]').click();
		await page.locator('[data-settings-page=appearance]').waitFor({ state: 'visible' });
		assert.equal(await page.evaluate(() => localStorage.getItem('tora.chat.width')), 'wide');
		await h.shot(panel, `settings-appearance-${tag}.png`);

		// 高级：旧运行参数保留，档位显示自定义；参数与开发者选项默认折叠。
		await panel.locator('[data-settings-nav=advanced]').click();
		const advanced = page.locator('[data-settings-page=advanced]');
		await advanced.waitFor({ state: 'visible' });
		await page.getByTestId('runtime-params').waitFor({ state: 'visible' });
		assert.equal(await advanced.locator('[aria-pressed=true]').count(), 0, '旧参数不落在任何档位');
		assert.equal(await advanced.locator('input[type=number]').count(), 0, '参数默认折叠');
		await h.shot(panel, `settings-advanced-${tag}.png`);
		await page.getByTestId('runtime-params').getByRole('button').first().click();
		assert.deepEqual(await advanced.locator('input[type=number]').evaluateAll(inputs => inputs.map(input => Number(input.value))), [31000, 7000, 55]);
		await page.getByTestId('developer-options').getByRole('button').first().click();
		await h.shot(panel, `settings-advanced-open-${tag}.png`);

		// 任何设置页都不显示 Credits 数字；已移除的选项不再出现。
		assert.doesNotMatch(await advanced.innerText(), /代码索引|程式碼索引|Code index|变更感知|變更感知|Change-aware/);

		// 其余页面截图。
		for (const key of ['account', 'subscription', 'quota', 'model', 'personalization', 'privacy', 'about']) {
			await panel.locator(`[data-settings-nav=${key}]`).click();
			await page.locator(`[data-settings-page=${key}]`).waitFor({ state: 'visible' });
			await page.waitForTimeout(400);
			assert.doesNotMatch(await page.locator(`[data-settings-page=${key}]`).innerText(), /Credits/, `${key} 页不显示 Credits`);
			await h.shot(panel, `settings-${key}-${tag}.png`);
		}

		// 搜索能找到被合并进页面的单项设置。
		await panel.getByRole('textbox').first().fill(zh ? (lang ? '勿擾' : '免打扰') : 'Quiet');
		assert.deepEqual(await panel.locator('[data-settings-nav]').evaluateAll(items => items.map(item => item.dataset.settingsNav)), ['general']);
		await panel.getByRole('textbox').first().fill('');

		await page.keyboard.press('Escape');
		await panel.waitFor({ state: 'detached' });

		// 旧板块名仍能打开合并后的页面。
		for (const [legacyName, section] of [['quota', 'quota'], ['subscription', 'subscription'], ['usage', 'quota'], ['memory', 'personalization'], ['data', 'privacy'], ['developer', 'advanced'], ['nope', 'general']]) {
			await page.evaluate(detail => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail })), legacyName);
			await page.locator(`[data-settings-page=${section}]`).waitFor({ state: 'visible' });
			if (legacyName === 'usage') assert.equal(await page.getByTestId('usage-details').getAttribute('data-open'), 'true');
			await page.keyboard.press('Escape');
			await panel.waitFor({ state: 'detached' });
		}

		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('settings simplify UI: ok');
} finally {
	await h.close();
}
