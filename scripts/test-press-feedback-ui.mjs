// 点击反馈：按下任何按钮都不缩放、不位移，只变色或变淡（无头 Chrome）。
// 1. 扫描构建产物与源码，确认没有「按下 / 悬停时改变大小或位置」的样式；
// 2. 在主要界面逐个按下每个可见控件，逐帧记录位置、大小和变换，按下前后必须完全一致；
// 3. 真正点击 Covey / Corvo 切换和开关，逐帧确认按钮本身不动；
// 4. 侧栏选中底色和开关滑块直接切换，没有滑动的中间位置；
// 5. 深色与浅色各跑一遍。TORA_THEMES=light 可只跑一种（两种可并行）。
// 需要先构建前端；在沙箱外运行（本地端口）。截图目录：TORA_SCREENSHOT_DIR。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const frontend = fileURLToPath(new URL('../packages/desktop/frontend/', import.meta.url));
const walk = dir => readdirSync(dir).flatMap(name => {
	const path = join(dir, name);
	return statSync(path).isDirectory() ? walk(path) : [path];
});

// ---- 1. 静态检查 ----
const moves = /(?:^|[;{\s])(?:transform|scale|translate|rotate|zoom)\s*:\s*(?!none|var\(--tw-(?:rotate|skew))[^;}]+/;
for (const file of walk(join(frontend, 'dist/assets')).filter(path => path.endsWith('.css'))) {
	for (const [, selector, body] of readFileSync(file, 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		if (/:active(?![\w-])/.test(selector)) assert.ok(!moves.test(body), `按下样式不能改变大小或位置：${selector} {${body}}`);
	}
}
for (const file of walk(join(frontend, 'src')).filter(path => /\.(tsx?|css)$/.test(path))) {
	const source = readFileSync(file, 'utf8');
	assert.doesNotMatch(source, /(?<![\w-])active:-?(?:scale|translate|rotate)-|whileTap|--tora-press-scale/, `${file} 仍有按下位移或缩放`);
}

// ---- 2 / 3. 真实按下 ----
const start = '2026-12-23T04:00:00.000Z', end = '2026-12-23T04:00:09.000Z';
const text = (id, value) => ({ id, type: 'text', text: value, created_at: start, finished_at: end });
const h = await startHarness('press-feedback');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
const CONTROLS = 'button, a[href], [role=button], [role=menuitem], [role=menuitemradio], [role=tab], [role=option], [role=switch], [role=radio], summary';
const bridge = () => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; }, setTaskNotificationsEnabled: () => {}, setTaskNotificationPreferences: () => {} });
const setupBridge = () => ({
	listPermissions: async () => ({ platform: 'darwin', packaged: true, items: ['notifications', 'microphone'].map(id => ({ id, kind: 'prompt', onboarding: true, status: 'not-determined', canRequest: true, canOpenSettings: true })) }),
	requestPermission: async id => ({ id, status: 'granted', outcome: 'granted' }), getComputerAccess: async () => null, onComputerAccess: () => () => {},
});

/** 给当前可见、没被挡住的控件编号，返回编号与名称。 */
const listControls = (page, scope) => page.evaluate(({ selector, scope }) => {
	document.querySelectorAll('[data-press-id]').forEach(el => el.removeAttribute('data-press-id'));
	const root = scope ? document.querySelector(scope) : document;
	const found = [];
	for (const el of root?.querySelectorAll(selector) ?? []) {
		const r = el.getBoundingClientRect();
		if (r.width < 4 || r.height < 4 || el.matches(':disabled, [aria-disabled=true]')) continue;
		const x = r.x + r.width / 2, y = r.y + r.height / 2;
		const hit = document.elementFromPoint(x, y);
		if (!hit || hit.closest(selector) !== el) continue;
		el.dataset.pressId = String(found.length);
		found.push({ id: found.length, x, y, name: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24) });
	}
	return found;
}, { selector: CONTROLS, scope });

/** 从现在起逐帧记录控件（含图标，正在转的加载图标除外）的几何与变换。 */
const record = (page, id) => page.evaluate(id => {
	const el = document.querySelector(`[data-press-id="${id}"]`);
	const targets = [el, ...[...el.querySelectorAll(':scope > svg')].filter(icon => !icon.getAnimations().length)];
	const geometry = () => JSON.stringify(targets.map(node => {
		const r = node.getBoundingClientRect(), s = getComputedStyle(node);
		return [r.x, r.y, r.width, r.height].map(n => Math.round(n * 100) / 100).concat(s.transform, s.scale, s.translate);
	}));
	const look = () => { const s = getComputedStyle(el); return [s.opacity, s.backgroundColor, s.color].join('|'); };
	const run = window.__press = { el, geometry, look, frames: [geometry()], before: look(), stop: false };
	const tick = () => { if (run.stop) return; run.frames.push(geometry()); requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
}, id);
const finish = page => page.evaluate(() => {
	const run = window.__press;
	run.stop = true;
	run.frames.push(run.geometry());
	return { shapes: [...new Set(run.frames)], frames: run.frames.length, changed: run.before !== run.look(), attached: run.el.isConnected };
});

/** 点击并逐帧记录选中标记的位置：只能从旧位置直接到新位置，不能有中间位置（滑动）。 */
async function jumps(page, target, marker, where) {
	await page.evaluate(marker => {
		const run = window.__slide = { seen: [], stop: false };
		const tick = () => {
			if (run.stop) return;
			const r = document.querySelector(marker)?.getBoundingClientRect();
			const at = r && [r.x, r.y, r.width, r.height].map(n => Math.round(n * 10) / 10).join(',');
			if (at && run.seen.at(-1) !== at) run.seen.push(at);
			requestAnimationFrame(tick);
		};
		tick();
	}, marker);
	await page.waitForTimeout(60);
	await target.click();
	await page.waitForTimeout(500);
	const seen = await page.evaluate(() => { window.__slide.stop = true; return window.__slide.seen; });
	assert.equal(seen.length, 2, `${where} 应从旧位置直接切到新位置，实际经过：${seen.join(' → ')}`);
}

const total = { pressed: 0, frames: 0, quiet: new Set() };
async function pressAll(page, where, scope, inMenu = false) {
	const items = await listControls(page, scope);
	assert.ok(items.length, `${where}：应能找到控件`);
	for (const item of items) {
		// 菜单类按钮按下就会打开：关掉后再继续，且不让任何按钮真正触发。
		if (!await page.evaluate(({ id, x, y }) => document.elementFromPoint(x, y)?.closest(`[data-press-id="${id}"]`) != null, item)) continue;
		await page.mouse.move(item.x, item.y);
		await page.waitForTimeout(140);
		await record(page, item.id);
		await page.mouse.down();
		await page.waitForTimeout(150);
		const result = await finish(page);
		await page.mouse.move(2, 2);
		await page.mouse.up();
		const label = `${where}「${item.name}」`;
		if (result.attached) assert.equal(result.shapes.length, 1, `${label} 按下时大小或位置变了：\n${result.shapes.slice(0, 4).join('\n')}`);
		if (!result.changed) total.quiet.add(label);
		total.pressed += 1;
		total.frames += result.frames;
		if (!inMenu && await page.locator('[data-slot=dropdown-menu-content], [data-slot=popover-content], [data-slot=select-content]').count()) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(200);
		}
	}
	return items.length;
}

/** 真正点击并继续录帧到动画结束：按钮本身全程不动。 */
async function clickStill(page, locator, where) {
	await locator.evaluate(el => { document.querySelectorAll('[data-press-id]').forEach(n => n.removeAttribute('data-press-id')); el.dataset.pressId = 'click'; });
	await locator.hover();
	await page.waitForTimeout(140);
	await record(page, 'click');
	await page.mouse.down();
	await page.waitForTimeout(80);
	await page.mouse.up();
	await page.waitForTimeout(350);
	const result = await finish(page);
	// 图标可能随状态更换，只比较控件本身（第一项）。
	const own = new Set(result.shapes.map(shape => JSON.stringify(JSON.parse(shape)[0])));
	assert.equal(own.size, 1, `${where} 点击后大小或位置变了：${[...own].slice(0, 4).join(' ')}`);
	total.frames += result.frames;
}

try {
	const agent = await h.agent();
	const chat = await h.seedSession({ agentId: agent.id, name: '按钮点击检查', display: [userMsg('你好', []), Object.assign(assistantMsgShell('r1'), { created_at: start, finished_at: end, finished_reason: 'completed', content: [text('t1', '这是一条用来检查按钮的回答。\n\n```js\nconsole.log(1)\n```')] })] });
	for (const theme of (process.env.TORA_THEMES || 'light,dark').split(',')) {
		const { page, errors } = await h.openPage({ theme, bridge });
		await page.route('https://api.cogniticteam.com/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [{ id: 'press-model', provider: 'custom', label: 'Press', model: 'press-model', baseURL: 'http://press-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }] }) }));
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.locator('#tour-chat-input').first().waitFor({ state: 'visible' });
		assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark');
		await page.waitForTimeout(600);
		await pressAll(page, `新对话 ${theme}`);
		await h.shot(page, `press-home-${theme}.png`);

		// 对照：人为加回旧的按下缩放，必须能被逐帧记录抓到，否则下面的「不变」没有意义。
		const probe = await page.addStyleTag({ content: 'button:active{transform:scale(.985)}' });
		await assert.rejects(clickStill(page, page.getByTestId('workspace-mode-covey'), '对照'), /大小或位置变了/);
		await probe.evaluate(el => el.remove());

		await page.getByRole('button', { name: /ui-test/ }).first().click();
		await page.locator('.tora-account-menu').waitFor({ state: 'visible' });
		await page.waitForTimeout(350);
		await pressAll(page, `账号菜单 ${theme}`, '.tora-account-menu', true);
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);

		for (const mode of ['covey', 'corvo']) await clickStill(page, page.getByTestId(`workspace-mode-${mode}`), `模式切换 ${mode}`);
		await page.locator('#tour-llm-select').first().click();
		await page.locator('[data-slot=popover-content]').getByRole('button', { name: 'press-model', exact: true }).click();
		await page.locator('[data-slot=popover-content]').waitFor({ state: 'hidden' });
		await page.locator('#tour-chat-textarea').first().fill('测试');
		await page.waitForTimeout(250);
		assert.ok(await pressAll(page, `输入框 ${theme}`, '.composer-shell'));
		const send = page.locator('#tour-send-button');
		assert.ok(await send.isEnabled(), '发送按钮应可用');
		{
			const box = await send.boundingBox();
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			await page.waitForTimeout(200);
			const clip = { x: box.x - 24, y: box.y - 24, width: box.width + 48, height: box.height + 48 };
			await h.shot(page, `press-send-hover-${theme}.png`, { clip });
			await page.mouse.down();
			await page.waitForTimeout(200);
			await h.shot(page, `press-send-down-${theme}.png`, { clip });
			await page.mouse.move(2, 2);
			await page.mouse.up();
		}

		await page.goto(`${h.base}/chat/${agent.id}/${chat}`, { waitUntil: 'domcontentloaded' });
		const reply = page.getByText('这是一条用来检查按钮的回答。').first();
		await reply.waitFor({ state: 'visible' });
		await page.waitForTimeout(600);
		await reply.hover();
		await page.waitForTimeout(250);
		await pressAll(page, `对话 ${theme}`, 'main, [data-slot=sidebar-inset]');
		await h.shot(page, `press-chat-${theme}.png`);

		const nav = name => page.locator('.nav-highlight-host > [data-sidebar=menu-button]').filter({ hasText: name }).first();
		await jumps(page, nav('定时任务'), '[data-nav-highlight]', '侧栏选中底色（对话 → 定时任务）');
		await jumps(page, nav('按钮点击检查'), '[data-nav-highlight]', '侧栏选中底色（定时任务 → 对话）');

		for (const path of ['schedule', 'skill', 'mcp', 'knowledge']) {
			await page.goto(`${h.base}/${path}`, { waitUntil: 'domcontentloaded' });
			await page.locator('.app-stage button').first().waitFor({ state: 'visible' });
			// 列表加载完按钮会换文字，那是内容变化，不是按下效果：等加载结束再按。
			await page.waitForFunction(() => !document.querySelector('.app-stage .animate-spin'), null, { timeout: 15000 });
			await page.waitForTimeout(700);
			await pressAll(page, `${path} ${theme}`, '.app-stage');
		}

		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		const panel = page.locator('[data-settings-panel]');
		await panel.waitFor({ state: 'visible' });
		for (const section of ['general', 'appearance', 'model', 'personalization', 'advanced', 'about']) {
			await panel.locator(`[data-settings-nav=${section}]`).click();
			await page.waitForTimeout(450);
			await pressAll(page, `设置 ${section} ${theme}`, section === 'general' ? '[data-settings-panel]' : `[data-settings-page=${section}]`);
			if (section === 'general') {
				await clickStill(page, page.getByTestId('smart-completion'), '开关');
				await clickStill(page, page.getByTestId('smart-completion'), '开关');
				// 对照：加回滑动过渡时必须报错。
				const slide = await page.addStyleTag({ content: '[data-slot=switch-thumb]{transition:translate .2s!important}' });
				await assert.rejects(jumps(page, page.getByTestId('smart-completion'), '[data-testid=smart-completion] [data-slot=switch-thumb]', '对照'), /实际经过/);
				await slide.evaluate(el => el.remove());
				await page.getByTestId('smart-completion').click();
				await page.waitForTimeout(200);
				for (const to of ['关', '开']) await jumps(page, page.getByTestId('smart-completion'), '[data-testid=smart-completion] [data-slot=switch-thumb]', `开关滑块（${to}）`);
				await h.shot(page, `press-settings-${theme}.png`);
			}
		}
		assert.deepEqual(errors, [], `页面脚本错误：${errors.join(' | ')}`);
		await page.close();

		// 首次使用：登录页与系统权限引导。
		const guest = await h.openPage({ theme, bridge });
		await guest.page.evaluate(() => { localStorage.removeItem('tora_auth_token'); localStorage.removeItem('username'); });
		await guest.page.reload({ waitUntil: 'domcontentloaded' });
		await guest.page.locator('.tora-auth-primary').first().waitFor({ state: 'visible' });
		await guest.page.waitForTimeout(900);
		await pressAll(guest.page, `登录 ${theme}`);
		await h.shot(guest.page, `press-login-${theme}.png`);
		await guest.page.close();
		const setup = await h.openPage({ theme, bridge: setupBridge, storage: { 'covey:permission-onboarding:v1': '' } });
		await setup.page.getByRole('dialog').first().waitFor({ state: 'visible' });
		await setup.page.waitForTimeout(700);
		await pressAll(setup.page, `首次设置 ${theme}`, '[role=dialog]');
		await h.shot(setup.page, `press-setup-${theme}.png`);
		await setup.page.close();
	}
	assert.ok(total.pressed > 60, `按下的控件太少：${total.pressed}`);
	if (total.quiet.size) console.log(`按下外观无变化的控件（${total.quiet.size}）：${[...total.quiet].join('、')}`);
	console.log(`按下 ${total.pressed} 个控件、${total.frames} 帧，大小和位置全部不变：通过`);
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
// 无头浏览器或本地服务偶尔不肯关闭：最多等 5 秒，不让已经得出结果的测试挂住。
await Promise.race([h.close(), new Promise(resolve => setTimeout(resolve, 5000))]);
process.exit();
