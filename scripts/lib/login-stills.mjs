// Settled pictures of every sign-in screen, for comparing two builds pixel by pixel.
// Usage: node scripts/lib/login-stills.mjs desktop|web <dist> <output folder>
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, openDesktop, openWeb, wait } from './login-ui.mjs';

const [, , target, dist, out] = process.argv;
mkdirSync(out, { recursive: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const only = process.env.ONLY;
const browser = await launch();
const settle = async (page, name) => {
	await wait(1100);
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' });
};

async function desktop(theme, lang, viewport) {
	const tag = `${theme}-${lang}${viewport ? `-${viewport.width}x${viewport.height}` : ''}-`;
	const open = options => openDesktop(browser, { dist, theme, lang, viewport, ...options });
	const primary = page => page.locator('.tora-auth-primary').last();
	const back = async page => { await page.locator('.tora-auth-back').click(); };
	let s = await open(), { page } = s;
	await page.locator('[data-auth-step=entry]').waitFor();
	await settle(page, tag + '01-entry');
	await page.locator('.tora-auth-secondary').nth(2).click(); await settle(page, tag + '02-methods');
	await back(page);
	s.api.next['/auth/desktop-qr/start'] = { status: 500, json: {} };
	await page.locator('.tora-auth-secondary').nth(0).click(); await settle(page, tag + '03-qr-error');
	await page.locator('.tora-auth-secondary').last().click(); await page.locator('output').waitFor(); await settle(page, tag + '04-qr');
	await back(page);
	await page.locator('.tora-auth-secondary').nth(1).click(); await settle(page, tag + '05-passkey-waiting');
	s.api.passkey = 'awaiting_code'; await page.locator('.tora-auth-passkey-code').waitFor(); await settle(page, tag + '06-passkey-code');
	await page.locator('.tora-auth-form>.tora-auth-link, .tora-auth-form fieldset~.tora-auth-link').last().click();
	await page.locator('[data-auth-step=entry]').waitFor();
	await primary(page).click(); await settle(page, tag + '07-email');
	await page.locator('input').first().fill('not an address'); s.api.next['/auth/check'] = { status: 200, json: { registered: false } };
	await primary(page).click(); await page.locator('.tora-auth-error').waitFor(); await settle(page, tag + '08-email-error');
	await page.locator('input').first().fill('mia@example.com'); await primary(page).click();
	await page.locator('[data-auth-step=password]').waitFor(); await settle(page, tag + '09-password');
	await page.locator('input').first().fill('fixture-password'); s.api.next['/auth/login'] = { delay: 2500, status: 401, json: { code: 'wrong_password' } };
	await primary(page).click(); await settle(page, tag + '10-password-busy');
	await page.locator('.tora-auth-error').waitFor(); await settle(page, tag + '11-password-error');
	await page.locator('.tora-auth-forgot').click(); await page.locator('[data-auth-step=code]').waitFor();
	await page.evaluate(() => { const button = document.querySelector('.tora-auth-resend'); button.textContent = '60'; }); await settle(page, tag + '12-code');
	await s.close();
	s = await open(); page = s.page;
	await page.locator('.tora-auth-link').first().click(); await page.locator('input').first().fill('new@example.com'); await primary(page).click();
	await page.locator('[data-auth-step=signupPassword]').waitFor(); await page.locator('input').first().fill('long-password'); await settle(page, tag + '13-signup-password');
	await primary(page).click(); await page.locator('[data-auth-step=code]').waitFor();
	await page.locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
	await page.locator('.tora-auth-avatar img').waitFor();
	await page.evaluate(() => { document.querySelector('.tora-auth-resend').textContent = '60'; }); await settle(page, tag + '14-signup-code');
	await s.close();
	for (const [name, status] of [['15-offline', 'unavailable'], ['16-blocked', 'banned']]) { s = await open({ signedIn: true, refresh: [{ status }] }); await s.page.locator('[role=alert]').waitFor(); await settle(s.page, tag + name); await s.close(); }
	s = await open({ signedIn: true, refresh: [{ status: 'ok', delay: 60000 }] }); await s.page.locator('.tora-auth-gate .startup-loading-mark').waitFor(); await settle(s.page, tag + '17-checking'); await s.close();
}

async function web(theme, lang, options = {}) {
	const tag = `${theme}-${lang}${options.phone ? '-phone' : ''}${options.gate === false ? '-dialog' : ''}-`;
	const open = async extra => {
		const s = await openWeb(browser, { dist, theme, lang, ...options, ...extra });
		if (options.gate === false && !extra?.signedIn) {
			await s.page.locator('textarea').waitFor();
			if (!await s.page.locator('[data-testid=web-account-menu]').isVisible().catch(() => false)) await s.page.locator('.web-open-sidebar').click();
			await s.page.locator('[data-testid=web-account-menu]').click(); await s.page.locator('[data-testid=guest-sign-in]').click();
		}
		return s;
	};
	const card = '.web-auth-card ';
	let s = await open(), { page } = s;
	await page.locator(card + 'input').waitFor(); await settle(page, tag + '01-home');
	await page.locator(card + 'input').fill('mia@example.com'); await settle(page, tag + '02-home-filled');
	s.api.next['/auth/check'] = { status: 400, json: { detail: '邮箱格式不正确' } };
	await page.locator(card + '.btn-brand').first().click(); await page.locator(card + 'p.text-destructive').waitFor(); await settle(page, tag + '03-home-error');
	await page.locator(card + '.btn-brand').first().click(); await page.locator(card + '[type=password]').waitFor(); await settle(page, tag + '04-password');
	await page.locator(card + '[type=password]').fill('fixture-password'); s.api.next['/auth/login'] = { delay: 2500, status: 401, json: { detail: '账号或密码错误' } };
	await page.locator(card + '.btn-brand').first().click(); await settle(page, tag + '05-password-busy');
	await page.locator(card + 'p.text-destructive').waitFor(); await settle(page, tag + '06-password-error');
	await page.locator(card + 'button').first().click(); await page.locator(card + '[autocomplete=username]').fill('new@example.com'); await page.locator(card + '.btn-brand').first().click();
	await page.locator(card + 'input[type=email]').waitFor(); await settle(page, tag + '07-register');
	await s.close();
	if (options.gate === false) return;
	s = await openWeb(browser, { dist, theme, lang, ...options, signedIn: true, api: Object.assign((await import('./login-ui.mjs')).accountApi(), { next: { '/auth/me': { status: 500, json: {} } } }) });
	await s.page.locator('[role=alert]').waitFor(); await settle(s.page, tag + '08-offline'); await s.close();
}

const run = async (name, job) => { if (only && name !== only) return; try { await job(); console.log('ok', name); } catch (error) { console.log('FAILED', name, error.message.split('\n')[0]); process.exitCode = 1; } };
if (target === 'desktop') {
	for (const [theme, lang] of [['light', 'zh'], ['dark', 'zh'], ['light', 'zh-TW'], ['light', 'en'], ['dark', 'en']]) await run(`${theme} ${lang}`, () => desktop(theme, lang));
	await run('small light zh', () => desktop('light', 'zh', { width: 460, height: 640 }));
} else {
	for (const [theme, lang] of [['light', 'zh'], ['dark', 'zh'], ['light', 'zh-TW'], ['dark', 'en']]) await run(`${theme} ${lang}`, () => web(theme, lang));
	await run('phone light zh', () => web('light', 'zh', { phone: true }));
	await run('phone dark en', () => web('dark', 'en', { phone: true }));
	await run('dialog light zh', () => web('light', 'zh', { gate: false }));
	await run('dialog phone light zh', () => web('light', 'zh', { gate: false, phone: true }));
}
await Promise.race([browser.close(), wait(2000)]);
process.exit();
