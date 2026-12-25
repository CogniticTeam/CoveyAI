// 无头 UI 测试：设置 → 通用 → 随时唤起（录快捷键、冲突提示、恢复默认、菜单栏 / 托盘开关）。
// 主进程用替身：Alt+Space 视为被其他应用占用。真实的全局快捷键和托盘只能手动试（见 docs/desktop-quick-access.md）。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = (platform) => () => {
	const defaults = { shortcutEnabled: true, shortcut: 'CommandOrControl+Shift+Space', trayEnabled: true };
	let settings = { ...defaults };
	const state = extra => ({ settings: { ...settings }, shortcutStatus: settings.shortcutEnabled ? 'ok' : 'off', trayActive: settings.trayEnabled, platform: '__PLATFORM__', defaults, ...extra });
	return {
		platform: '__PLATFORM__',
		onMenuCommand: cb => { window.__menu = cb; return () => {}; },
		getQuickAccess: async () => state(),
		setQuickAccess: async patch => {
			window.__coveyCalls.push(patch);
			if (patch.shortcut === 'Alt+Space') return state({ rejected: { shortcut: 'Alt+Space', status: 'conflict' } });
			settings = { ...settings, ...patch };
			return state();
		},
	};
};
const withPlatform = platform => ({ toString: () => bridge(platform).toString().replaceAll('__PLATFORM__', platform) });

const h = await startHarness('quick-access');
try {
	for (const { locale, theme, platform } of [{ locale: 'zh', theme: 'light', platform: 'darwin' }, { locale: 'en', theme: 'dark', platform: 'win32' }]) {
		const { page, errors } = await h.openPage({ locale, theme, bridge: withPlatform(platform) });
		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		const section = page.locator('[data-quick-access-section]');
		await section.waitFor({ state: 'visible' });
		await section.scrollIntoViewIfNeeded();
		const zh = locale === 'zh';
		const recorder = page.getByTestId('quick-access-recorder');
		assert.equal((await recorder.textContent()).replace(/\s/g, ''), platform === 'darwin' ? '⌘⇧Space' : 'CtrlShiftSpace');
		assert.equal(await page.locator('[data-settings-page=general]').getByText(platform === 'darwin' ? (zh ? '在菜单栏显示图标' : 'Show icon in the menu bar') : (zh ? '在系统托盘显示图标' : 'Show icon in the system tray')).count(), 1);

		// 录一个被占用的组合：提示冲突，原快捷键不变。
		await recorder.click();
		await page.keyboard.press('Alt+Space');
		await page.getByTestId('quick-access-problem').waitFor({ state: 'visible' });
		const problem = await page.getByTestId('quick-access-problem').textContent();
		assert.match(problem, zh ? /已被其他应用占用/ : /already used by another app/);
		assert.equal((await recorder.textContent()).replace(/\s/g, ''), platform === 'darwin' ? '⌘⇧Space' : 'CtrlShiftSpace');
		await page.waitForTimeout(250);
		await h.shot(section, `quick-access-conflict-${locale}-${theme}.png`);

		// 录一个可用的组合，然后恢复默认。
		await recorder.click();
		await page.keyboard.press(platform === 'darwin' ? 'Control+Alt+KeyC' : 'Control+Alt+KeyC');
		await page.waitForFunction(() => window.__coveyCalls.some(call => call.shortcut && call.shortcut !== 'Alt+Space'));
		const recorded = await page.evaluate(() => window.__coveyCalls.at(-1).shortcut);
		assert.equal(recorded, platform === 'darwin' ? 'Control+Alt+C' : 'CommandOrControl+Alt+C');
		assert.equal(await page.getByTestId('quick-access-problem').count(), 0);
		await page.waitForTimeout(250);
		await h.shot(section, `quick-access-${locale}-${theme}.png`);
		await section.getByRole('button', { name: zh ? '恢复默认' : 'Restore default' }).click();
		await page.waitForFunction(() => window.__coveyCalls.at(-1).shortcut === 'CommandOrControl+Shift+Space');

		// Esc 取消录制，不发请求。
		const calls = await page.evaluate(() => window.__coveyCalls.length);
		await recorder.click();
		await page.keyboard.press('Escape');
		assert.equal(await page.evaluate(() => window.__coveyCalls.length), calls);

		// 关掉图标。
		await page.getByRole('switch', { name: platform === 'darwin' ? (zh ? '在菜单栏显示图标' : 'Show icon in the menu bar') : (zh ? '在系统托盘显示图标' : 'Show icon in the system tray') }).click();
		await page.waitForFunction(() => window.__coveyCalls.at(-1).trayEnabled === false);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('quick access UI: ok');
} finally {
	await h.close();
}
