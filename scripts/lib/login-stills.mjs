// Settled pictures of every sign-in screen. Desktop and the web chat share the screen, so one walk covers both and the
// two sets can be compared picture by picture.
// Usage: node scripts/lib/login-stills.mjs desktop|web <dist> <output folder>
//   THEME=light,dark  LANG_LIST=zh,zh-TW,en  SIZE=1440x900,960x600,393x852  ONLY=entry,password  SCALE=1
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, openDesktop, openWeb, wait } from './login-ui.mjs';

const [, , target, dist, out] = process.argv, list = (name, fallback) => (process.env[name] || fallback).split(',');
mkdirSync(out, { recursive: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const flow = 'a'.repeat(64), started = provider => ({ id: flow, secret: 'b'.repeat(64), provider });
const back = async ({ page }) => page.locator('.tora-auth-back').click();
const submit = async ({ page }) => page.locator('.tora-auth-primary').last().click();
const type = async ({ page }, value) => page.locator('input:not(.sr-only):not([type=file])').first().fill(value);
const at = ({ page }, step) => page.locator(`[data-auth-step=${step}]`).waitFor();
const signIn = async (s, value = 'mia@example.com') => { await type(s, value); await submit(s); };
const profile = async s => { await s.page.locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG }); await s.page.locator('.tora-auth-avatar img').waitFor(); };
const provider = (name, answer) => async s => {
	s.api.next['/auth/web/finish'] = answer;
	if (target === 'desktop') await s.page.locator('.tora-auth-secondary', { hasText: name }).click();
};
const returned = answer => ({ web: { hash: `#signin?flow=${flow}&code=ABCD-EFGH`, started: started('google') }, go: provider('Google', answer) });

/** Every screen: how to open the page and what to do there. */
const screens = {
	entry: { go: async () => {} },
	used: { last: 'email', go: async () => {} },
	busy: { go: async s => { s.api.next['/auth/check'] = { delay: 20000 }; await signIn(s); await s.page.locator('.tora-auth-cancel').waitFor(); } },
	offline: { go: async s => { s.api.next['/auth/check'] = { offline: true }; await signIn(s); await s.page.locator('.tora-auth-error').waitFor(); } },
	password: { go: async s => { await signIn(s); await at(s, 'password'); } },
	'wrong-password': { go: async s => { await signIn(s); await at(s, 'password'); s.api.next['/auth/login'] = { status: 401, json: {} }; await signIn(s, 'fixture-password'); await s.page.locator('.tora-auth-error').waitFor(); } },
	'reset-email': { go: async s => { await signIn(s, 'mia'); await at(s, 'password'); await s.page.locator('.tora-auth-forgot').click(); await at(s, 'resetEmail'); } },
	reset: { go: async s => { await signIn(s); await at(s, 'password'); await s.page.locator('.tora-auth-forgot').click(); await at(s, 'code'); await signIn(s, '123456'); await at(s, 'resetPassword'); await signIn(s, 'short'); await s.page.locator('.tora-auth-error').waitFor(); } },
	'reset-done': { go: async s => { await screens.reset.go(s); await signIn(s, 'long-password'); await s.page.locator('.tora-auth-notice').waitFor(); } },
	'wrong-code': { go: async s => { await signIn(s); await at(s, 'password'); await s.page.locator('[data-auth-step=password] .tora-auth-secondary').click(); await at(s, 'code'); s.api.next['/auth/email-login'] = { status: 400, json: { code: 'invalid_code' } }; await signIn(s, '123456'); await s.page.locator('.tora-auth-error').waitFor(); } },
	'sign-up': { go: async s => { await signIn(s, 'new@example.com'); await at(s, 'signupPassword'); await signIn(s, 'long-password'); await at(s, 'code'); await profile(s); } },
	qr: { phone: false, go: async s => { await s.page.locator('.tora-auth-more .tora-auth-secondary').last().click(); await s.page.locator('output').waitFor(); } },
	passkey: { go: async s => { await s.page.locator('.tora-auth-more .tora-auth-secondary').filter({ hasText: /通行|Passkey/ }).click(); await at(s, 'browser'); } },
	provider: { desktop: true, go: async s => { await s.page.locator('.tora-auth-secondary').first().click(); await at(s, 'browser'); } },
	'provider-code': { desktop: true, go: async s => { s.api.provider = 'awaiting_code'; await s.page.locator('.tora-auth-secondary').first().click(); await s.page.locator('.tora-auth-return-code').waitFor(); } },
	profile: { ...returned({ status: 202, json: { registration_token: 'c'.repeat(64) } }), wait: 'profile' },
	canceled: { ...returned({ status: 409, json: { code: 'signin_canceled' } }), wait: 'error' },
	banned: { ...returned({ status: 403, json: { code: 'account_unavailable' } }), wait: 'error' },
	'not-set-up': { providers: { github: true }, go: async s => { await s.page.locator('.tora-auth-secondary', { hasText: 'Google' }).waitFor({ state: 'detached' }); } },
	qq: { phone: false, go: async s => { await s.page.locator('.tora-auth-secondary', { hasText: 'QQ' }).click(); await s.page.locator('output').waitFor(); } },
};

const browser = await launch();
const wanted = list('ONLY', Object.keys(screens).join(','));
for (const theme of list('THEME', 'light')) for (const lang of list('LANG_LIST', 'zh')) for (const size of list('SIZE', '1440x900')) for (const name of wanted) {
	const screen = screens[name], [width, height] = size.split('x').map(Number);
	if (screen.desktop && target !== 'desktop' || screen.phone === false && width < 500) continue;
	const { accountApi } = await import('./login-ui.mjs'), api = accountApi();
	if (screen.providers) api.providers = screen.providers;
	if (target === 'web' && screen.web) await screen.go({ api });
	const s = await (target === 'web' ? openWeb : openDesktop)(browser, { dist, theme, lang, api, viewport: { width, height }, phone: target === 'web' && width < 500, scale: Number(process.env.SCALE || 1), ...(target === 'web' ? screen.web : {}) });
	try {
		await s.page.locator('.tora-auth-form').waitFor();
		if (screen.last) { await s.page.evaluate(value => localStorage.setItem('covey-last-sign-in', value), screen.last); await s.page.reload(); await s.page.locator('.tora-auth-form').waitFor(); }
		if (target === 'desktop' || !screen.web) await screen.go(s);
		if (screen.wait) await s.page.locator(screen.wait === 'error' ? '.tora-auth-error' : `[data-auth-step=${screen.wait}]`).waitFor();
		await wait(700);
		await s.page.screenshot({ path: join(out, `${name}-${theme}-${lang}-${size}.png`), animations: 'disabled' });
		if (s.errors.length) console.log(name, 'page errors:', s.errors.slice(0, 2));
	} catch (error) { console.log('MISSED', name, theme, lang, size, String(error.message).split('\n')[0]); await s.page.screenshot({ path: join(out, `missed-${name}.png`) }).catch(() => {}); }
	await s.close();
}
await Promise.race([browser.close(), wait(2000)]);
process.exit(0);
