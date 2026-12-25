// 无头 UI 测试：设置 → 通用 → 按事件提醒（提示音 / 系统通知逐项开关、免打扰时段含跨午夜、旧设置兼容）。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => ({
	onMenuCommand: cb => { window.__menu = cb; return () => {}; },
	setTaskNotificationsEnabled: enabled => window.__coveyCalls.push({ enabled }),
	setTaskNotificationPreferences: prefs => window.__coveyCalls.push(JSON.parse(JSON.stringify(prefs))),
});

const h = await startHarness('alert-settings');
try {
	for (const { locale, theme } of [{ locale: 'zh', theme: 'light' }, { locale: 'en', theme: 'dark' }]) {
		const zh = locale === 'zh';
		// 旧版本留下的设置：只有 replyDone / needConfirm，没有新键。
		const { page, errors } = await h.openPage({ locale, theme, bridge, storage: { tora_sound: JSON.stringify({ enabled: true, replyDone: false, needConfirm: true, kind: 'ding', volume: 0.6 }) } });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		const startup = await page.evaluate(() => window.__coveyCalls.at(-1));
		assert.deepEqual(startup, { enabled: true, kinds: { completed: true, failed: true, needs_action: true }, quietHours: { enabled: false, start: '22:00', end: '08:00', allowNeedsAction: true } }, '启动时同步默认细分设置');
		await page.evaluate(() => window.__menu('settings'));
		// 精简后：按事件提醒、免打扰收在「提醒细节」里，默认折叠。
		await page.getByTestId('alert-details').getByRole('button').click();
		const section = page.locator('[data-notification-preferences]');
		await section.waitFor({ state: 'visible' });
		const sw = (row, column) => section.locator(`[data-alert-row="${row}"] td`).nth(column).getByRole('switch');
		assert.equal(await sw('completed', 1).getAttribute('aria-checked'), 'false', '旧设置里关掉的“完成”提示音保持关');
		assert.equal(await sw('failed', 1).getAttribute('aria-checked'), 'true', '出错默认开');
		assert.equal(await sw('send', 1).getAttribute('aria-checked'), 'false', '发送默认关');
		assert.equal(await section.locator('[data-alert-row="send"] td').nth(2).getByRole('switch').count(), 0, '发送没有系统通知');

		// 逐项开关。
		await sw('send', 1).click();
		await sw('completed', 2).click();
		await page.waitForFunction(() => window.__coveyCalls.at(-1)?.kinds?.completed === false);
		const sound = await page.evaluate(() => JSON.parse(localStorage.getItem('tora_sound')));
		assert.equal(sound.send, true);
		assert.equal(sound.replyDone, false);

		// 免打扰：跨午夜，保留“需要处理”。
		const quiet = page.getByTestId('quiet-hours');
		await quiet.getByRole('switch').first().click();
		await quiet.getByLabel(zh ? '从' : 'From').fill('23:30');
		await quiet.getByLabel(zh ? '到' : 'To').fill('07:00');
		await page.waitForFunction(() => window.__coveyCalls.at(-1)?.quietHours?.end === '07:00');
		const last = await page.evaluate(() => window.__coveyCalls.at(-1));
		assert.deepEqual(last.quietHours, { enabled: true, start: '23:30', end: '07:00', allowNeedsAction: true });
		assert.match(await quiet.textContent(), zh ? /次日/ : /next day/);

		// 改总开关后，另一张卡片里的音量等不会覆盖逐项设置。
		await page.getByRole('switch', { name: zh ? '提示音' : 'Notification sound', exact: true }).first().click();
		await page.waitForTimeout(100);
		const after = await page.evaluate(() => JSON.parse(localStorage.getItem('tora_sound')));
		assert.equal(after.enabled, false);
		assert.equal(after.send, true, '总开关不会把逐项设置写回旧值');
		assert.equal(await sw('failed', 1).isDisabled(), true, '总开关关时这一列不可改');
		await page.getByRole('switch', { name: zh ? '提示音' : 'Notification sound', exact: true }).first().click();

		await section.scrollIntoViewIfNeeded();
		await page.waitForTimeout(250);
		await h.shot(section, `alerts-${locale}-${theme}.png`);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('alert settings UI: ok');
} finally {
	await h.close();
}
