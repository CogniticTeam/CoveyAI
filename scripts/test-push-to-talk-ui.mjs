// 无头 UI 测试：按住快捷键说话（按下录音、松开转写进输入框）和设置 → 通用 → 按住说话。
// 麦克风用振荡器替身，转写用替身；真实麦克风和 DeepSeek 转写只能手动试。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => () => {
	const voice = {
		status: async () => ({ installed: true }),
		transcribe: async (samples) => { window.__transcribed = (window.__transcribed ?? 0) + 1; window.__samples = samples.length; return '你好 Covey'; },
	};
	Object.defineProperty(window, 'toraVoice', { configurable: true, get: () => voice, set: () => {} });
	navigator.mediaDevices.getUserMedia = async () => {
		const ctx = new AudioContext();
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		gain.gain.value = 0.5;
		const dest = ctx.createMediaStreamDestination();
		osc.connect(gain).connect(dest);
		osc.start();
		return dest.stream;
	};
	return {
		platform: '__PLATFORM__',
		onMenuCommand: cb => { window.__menu = cb; return () => {}; },
		getQuickAccess: async () => ({ settings: { shortcutEnabled: true, shortcut: 'CommandOrControl+Shift+Space', trayEnabled: true }, shortcutStatus: 'ok', trayActive: true, platform: '__PLATFORM__', defaults: { shortcutEnabled: true, shortcut: 'CommandOrControl+Shift+Space', trayEnabled: true } }),
		setQuickAccess: async () => null,
	};
};
const withPlatform = platform => ({ toString: () => bridge().toString().replaceAll('__PLATFORM__', platform) });

async function hold(page, keys, ms) {
	for (const key of keys) await page.keyboard.down(key);
	await page.locator('[data-voice-phase="recording"]').waitFor({ state: 'attached', timeout: 5000 });
	await page.waitForTimeout(ms);
	for (const key of [...keys].reverse()) await page.keyboard.up(key);
}

const h = await startHarness('push-to-talk');
try {
	for (const { locale, theme, platform } of [{ locale: 'zh', theme: 'light', platform: 'darwin' }, { locale: 'en', theme: 'dark', platform: 'win32' }]) {
		const zh = locale === 'zh';
		const { page, errors } = await h.openPage({ locale, theme, bridge: withPlatform(platform) });
		// 输入框要先选一个模型才显示。
		await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [{ id: 'ptt-model', provider: 'custom', label: 'PTT', model: 'ptt-model', baseURL: 'http://ptt-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }] }) }));
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.locator('#tour-llm-select').first().click();
		await page.locator('[data-slot="popover-content"]').getByRole('button', { name: 'ptt-model', exact: true }).click();
		await page.locator('[data-slot="popover-content"]').waitFor({ state: 'hidden' });
		const input = page.locator('#tour-chat-textarea').first();
		await input.waitFor({ state: 'visible' });
		await input.click();

		// 默认快捷键：macOS ⌥Space，其他 Ctrl+Alt+Space；按住 2.5 秒（超过静音自动停止的 2 秒也不会提前结束）。
		const keys = platform === 'darwin' ? ['Alt', 'Space'] : ['Control', 'Alt', 'Space'];
		const mic = page.locator('[data-voice-phase]').first();
		assert.match(await mic.getAttribute('aria-label'), platform === 'darwin' ? /⌥Space/ : /Ctrl\+Alt\+Space/);
		await hold(page, keys, 2500);
		await page.locator('[data-voice-phase="idle"]').waitFor({ state: 'attached', timeout: 5000 });
		await page.waitForFunction(() => window.__transcribed === 1);
		assert.equal(await input.inputValue(), '你好 Covey', 'transcript goes into the composer and the key itself types nothing');
		assert.ok(await page.evaluate(() => window.__samples) > 16000 * 2, 'recording lasted as long as the key was held');

		// 轻点（短于 0.3 秒）不转写。
		for (const key of keys) await page.keyboard.down(key);
		for (const key of [...keys].reverse()) await page.keyboard.up(key);
		await page.waitForTimeout(500);
		assert.equal(await page.evaluate(() => window.__transcribed), 1);

		// 设置：冲突提示，再改成 F8。
		await page.evaluate(() => window.__menu('settings'));
		const section = page.locator('[data-push-to-talk-section]');
		await section.waitFor({ state: 'visible' });
		await section.scrollIntoViewIfNeeded();
		const recorder = page.getByTestId('push-to-talk-recorder');
		const problem = page.getByTestId('push-to-talk-problem');
		await recorder.click();
		await page.keyboard.press(platform === 'darwin' ? 'Meta+KeyK' : 'Control+KeyK');
		await problem.waitFor({ state: 'visible' });
		assert.match(await problem.textContent(), zh ? /已是 Covey 的快捷键/ : /already a Covey shortcut/);
		await recorder.click();
		await page.keyboard.press(platform === 'darwin' ? 'Meta+Shift+Space' : 'Control+Shift+Space');
		assert.match(await problem.textContent(), zh ? /随时唤起/ : /open Covey/);
		await recorder.click();
		await page.keyboard.press('KeyV');
		assert.match(await problem.textContent(), zh ? /需要一个 Shift 以外的修饰键/ : /add a modifier other than Shift/, 'a bare letter is not accepted');
		await recorder.click();
		await page.keyboard.press('F8');
		await page.waitForFunction(() => JSON.parse(localStorage.getItem('covey:push-to-talk:v1') ?? '{}').shortcut === 'F8');
		assert.equal(await problem.count(), 0);
		await page.waitForTimeout(250);
		await h.shot(section, `push-to-talk-${locale}-${theme}.png`);
		await section.getByRole('button', { name: zh ? '恢复默认' : 'Restore default' }).waitFor({ state: 'visible' });
		await page.keyboard.press('Escape');
		await section.waitFor({ state: 'hidden' });

		// 新快捷键生效，旧的不再录音。
		await input.fill('');
		await input.click();
		await hold(page, ['F8'], 600);
		await page.waitForFunction(() => window.__transcribed === 2);
		await page.keyboard.down('Alt'); await page.keyboard.down('Space'); await page.keyboard.up('Space'); await page.keyboard.up('Alt');
		await page.waitForTimeout(300);
		assert.equal(await page.locator('[data-voice-phase="recording"]').count(), 0);
		await page.waitForTimeout(300);
		assert.equal(await page.evaluate(() => window.__transcribed), 2);

		// 关掉开关后按键不再录音。
		await page.evaluate(() => localStorage.setItem('covey:push-to-talk:v1', JSON.stringify({ enabled: false, shortcut: 'F8' })));
		await page.evaluate(() => window.dispatchEvent(new Event('covey:push-to-talk-changed')));
		await page.waitForFunction(() => !document.querySelector('[data-voice-phase]')?.getAttribute('aria-label')?.includes('F8'));
		await page.keyboard.down('F8'); await page.waitForTimeout(400); await page.keyboard.up('F8');
		assert.equal(await page.locator('[data-voice-phase="recording"]').count(), 0);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('push-to-talk UI: ok');
} finally {
	await h.close();
}
