// The sign-in motion, frame by frame, on Desktop and (when built) the web chat: the card never jumps, new fields take
// typing at once, interrupted changes stay continuous, nothing is left behind, and "reduce motion" means no motion.
// Usage: node scripts/test-login-motion-ui.mjs [desktop|web]   Build first. WEB_DIST=<website>/dist/tochat adds the web.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, openDesktop, openWeb, wait } from './lib/login-ui.mjs';

const dist = fileURLToPath(new URL('../packages/desktop/frontend/dist', import.meta.url)), webDist = process.env.WEB_DIST ?? '';
const only = process.argv[2];

/** Records the card on every frame while `action` runs. */
async function film(page, selector, action, time = 700) {
	await page.evaluate(selector => {
		window.film = []; window.filming = true;
		// Read just after each frame is painted: size observers run after animation frame callbacks.
		const channel = new MessageChannel(); let now = 0;
		const frame = time => { now = time; channel.port2.postMessage(0); if (window.filming) requestAnimationFrame(frame); };
		channel.port1.onmessage = () => {
			const card = document.querySelector(selector + ':not([data-picture] *)');
			if (card) { const r = card.getBoundingClientRect(); window.film.push({ now, top: r.top, bottom: r.bottom, height: r.height, pictures: document.querySelectorAll('[data-picture]').length }); }
		};
		requestAnimationFrame(frame);
	}, selector);
	await action();
	await wait(time);
	return page.evaluate(() => { window.filming = false; return window.film; });
}
/** No edge may cover more than a small share of its whole way in one frame, allowing for the time that really passed. */
function check(frames, name, { moves = true } = {}) {
	const first = frames[0], last = frames.at(-1), span = edge => Math.max(...frames.map(f => f[edge])) - Math.min(...frames.map(f => f[edge])), way = Math.max(span('top'), span('bottom'));
	if (moves) assert.ok(way > 8, `${name}: expected the card to change (${way}px)`);
	let worst = 0;
	for (let i = 1; i < frames.length; i++) {
		const gap = Math.max(1, (frames[i].now - frames[i - 1].now) / 16.7);
		for (const edge of ['top', 'bottom']) worst = Math.max(worst, Math.abs(frames[i][edge] - frames[i - 1][edge]) / gap);
	}
	const between = frames.filter(f => Math.abs(f.height - first.height) > 1 && Math.abs(f.height - last.height) > 1).length;
	if (process.env.FRAMES) console.log(name, frames.map(f => `${(f.now - first.now).toFixed(0)}:${f.bottom.toFixed(0)}/${f.height.toFixed(0)}`).filter((v, i, a) => !i || v.split(':')[1] !== a[i - 1].split(':')[1]).join(' '));
	assert.ok(worst <= Math.max(6, way * 0.3), `${name}: jumped ${worst.toFixed(1)}px in one frame of a ${way.toFixed(0)}px change`);
	assert.equal(last.pictures, 0, `${name}: a leaving picture was left behind`);
	const gaps = frames.slice(1).map((f, i) => f.now - frames[i].now).sort((a, b) => a - b);
	console.log(`  ${name}: ${way.toFixed(0)}px, ${between} frames in between, at most ${worst.toFixed(1)}px per frame, 95% of frames within ${gaps[Math.floor(gaps.length * 0.95)].toFixed(0)}ms`);
	return { between, way };
}

/** A disabled button must fade up to its own opacity, not to full strength and then drop. */
async function fadesToRest(page, card, primary, step, web) {
	await page.locator(`${card} [data-auth-step] [type=password]`).fill('');
	await page.locator(web ? `${card} [data-auth-step] > button` : '.tora-auth-back:not([data-picture])').first().click();
	await step(web ? 'home' : 'email').waitFor(); await wait(500);
	await page.evaluate(card => { window.shades = []; const frame = () => { const b = document.querySelector(`${card} [data-auth-step=password] ${card === '.web-auth-card' ? '.btn-brand' : '.tora-auth-primary'}`); if (b) window.shades.push(Number(getComputedStyle(b).opacity)); if (window.shades.length < 45) requestAnimationFrame(frame); }; requestAnimationFrame(frame); }, card);
	await primary.click(); await step('password').waitFor(); await wait(800);
	const shades = await page.evaluate(() => window.shades), rest = shades.at(-1);
	assert.ok(rest < 0.6 && Math.max(...shades) <= rest + 0.02, `disabled button peaked at ${Math.max(...shades)}, rests at ${rest}`);
	await page.locator(`${card} [data-auth-step] [type=password]`).fill('abc123');
}

async function flow(browser, kind, options = {}) {
	const web = kind !== 'desktop';
	const s = web ? await openWeb(browser, { dist: webDist, ...options }) : await openDesktop(browser, { dist, ...options }), { page, api } = s;
	const card = web ? '.web-auth-card' : '.tora-auth-form', primary = page.locator(`${card} [data-auth-step] ${web ? '.btn-brand' : '.tora-auth-primary'}`).last();
	const step = name => page.locator(`[data-auth-step=${name}]`);
	const field = page.locator(`${card} [data-auth-step] input:not([type=file])`).first();
	await step(web ? 'home' : 'entry').waitFor();
	if (!web) { await wait(700); check(await film(page, card, () => primary.click()), 'entry to email'); }
	else await wait(700);
	// Typing starts in the first moment of a new step.
	await field.fill('mia@example.com');
	const frames = await film(page, card, async () => { await primary.click(); await step('password').waitFor(); await page.locator(`${card} [data-auth-step] [type=password]`).focus(); await page.keyboard.type('abc123'); }, 600);
	const entered = check(frames, 'to password while typing', { moves: web });
	await fadesToRest(page, card, primary, step, web);
	assert.equal(await page.locator(`${card} [data-auth-step] [type=password]`).inputValue(), 'abc123', 'typed text must arrive');
	// A wrong password that answers at once, then a slow one.
	api.next['/auth/login'] = { status: 401, json: { code: 'wrong_password', detail: '账号或密码错误' } };
	check(await film(page, card, () => primary.click()), 'error, quick answer');
	api.next['/auth/login'] = { delay: 500, status: 401, json: { code: 'wrong_password', detail: '账号或密码错误' } };
	check(await film(page, card, () => primary.click(), 1200), 'error, slow answer', { moves: false });
	// Back, and forward again before it has settled, several times.
	const back = web ? page.locator(`${card} [data-auth-step] > button`).first() : page.locator('.tora-auth-back:not([data-picture])');
	check(await film(page, card, async () => { for (let i = 0; i < 4; i++) { await back.click({ force: true }); await wait(70); await primary.click({ force: true }); await step('password').waitFor(); await wait(40); } }, 800), 'back and forth quickly', { moves: false });
	assert.equal(await page.locator('[data-auth-step]').count(), 1);
	assert.equal(await page.locator('[data-gliding]').count(), 0, 'the card must be released when it has settled');
	assert.equal(await page.locator(card).evaluate(el => el.getAnimations().length), 0);
	assert.deepEqual(s.errors, []);
	await s.close();
	return entered;
}

async function still(browser, kind, options) {
	const web = kind !== 'desktop', s = web ? await openWeb(browser, { dist: webDist, ...options }) : await openDesktop(browser, { dist, ...options }), { page } = s;
	const card = web ? '.web-auth-card' : '.tora-auth-form';
	await page.locator(card).waitFor();
	await page.locator(`${card} input, ${card} .tora-auth-primary`).first().waitFor();
	if (!web) await page.locator('.tora-auth-primary').click();
	await page.locator(card + ' [data-auth-step] input').first().fill('mia@example.com');
	const frames = await film(page, card, () => page.locator(web ? `${card} .btn-brand` : '.tora-auth-primary').click(), 400);
	// Email, the short wait with its cancel button, password: each at its own size and nothing in between.
	assert.ok(new Set(frames.map(f => f.height.toFixed(0))).size <= 3, 'no size in between without motion');
	assert.ok(frames.every(f => f.pictures === 0), 'no fading pictures without motion');
	assert.deepEqual(s.errors, []);
	await s.close();
	console.log(`  ${JSON.stringify(options)}: instant`);
}

/** After signing in: which screens were really visible, and how long until the app could be used. */
async function success(browser, checkTime) {
	const s = await openDesktop(browser, { dist, refresh: [{ status: 'ok', delay: checkTime }] }), { page } = s;
	await page.locator('.tora-auth-primary').click(); await page.locator('[data-auth-step=email] input').fill('mia@example.com'); await page.locator('[data-auth-step=email] .tora-auth-primary').click();
	await page.locator('[data-auth-step=password]').waitFor(); await page.locator('[data-auth-step] [type=password]').fill('abc12345');
	await page.evaluate(() => {
		window.seen = []; const start = performance.now();
		const frame = () => {
			const picture = document.querySelector('body > [data-picture]');
			const loader = document.querySelector('.tora-auth-gate .startup-loading-surface:not([data-picture] *)'), top = picture ? Number(getComputedStyle(picture).opacity) : 0;
			window.seen.push({ at: performance.now() - start, loader: loader ? 1 - top : 0, app: !document.querySelector('#root .tora-auth-gate'), pictures: document.querySelectorAll('[data-picture]').length });
			requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	});
	await page.locator('[data-auth-step=password] .tora-auth-primary').click();
	await page.waitForFunction(() => window.seen.at(-1).app); await wait(1800);
	const seen = await page.evaluate(() => window.seen);
	const loader = Math.max(...seen.map(f => f.loader)), app = seen.find(f => f.app).at;
	assert.equal(seen.at(-1).pictures, 0, 'the last picture must go away');
	console.log(`  session check ${checkTime}ms: loading mark visible at most ${(loader * 100).toFixed(0)}%, app mounted after ${app.toFixed(0)}ms`);
	assert.ok(checkTime > 280 || loader < 0.05, 'a short session check must not flash the loading mark');
	assert.ok(app < checkTime + 1300, 'motion must not hold back the app');
	await s.close();
}

const browser = await launch();
try {
	if (only !== 'web') {
		console.log('Desktop'); await flow(browser, 'desktop');
		console.log('Desktop, small window, English, dark'); await flow(browser, 'desktop', { lang: 'en', theme: 'dark', viewport: { width: 460, height: 640 } });
		console.log('Desktop without motion'); await still(browser, 'desktop', { reduced: true }); await still(browser, 'desktop', { motion: 'off' });
		console.log('Desktop, into the app'); await success(browser, 60); await success(browser, 900);
	}
	if (only !== 'desktop' && existsSync(webDist)) {
		console.log('Web'); await flow(browser, 'web');
		console.log('Web, phone'); await flow(browser, 'web', { phone: true });
		console.log('Web without motion'); await still(browser, 'web', { reduced: true });
	}
	console.log('Sign-in motion: passed');
} finally { await browser.close(); }
