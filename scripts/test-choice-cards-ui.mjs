// 无头 UI 测试：权限确认卡与问题卡（同一外观：编号选项 + 「或自行撰写回复」）。
// - 数字键直接作答，Enter 直接发送，没有第二页补充信息；
// - 权限卡没有任何动画；写回复再发送 = 拒绝并附带这段话；在主输入框里按数字不会误选；
// - 问题卡：数字键作答、写回复 Enter 发送、跳过；
// 用模拟的 SSE 事件流和拦截的 /chat/ 请求，不执行任何工具。需在沙箱外运行（本地端口）。
// TORA_SCREENSHOT_DIR=... 时保存截图（深浅色、长文字、窄窗口、简繁英）。
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('choice-cards');
const { E, askingToolCall } = await import('../packages/core/src/asapi/protocol.js');

const LONG = '这个仓库里有两套构建脚本：根目录的 npm run build 会同时构建 Desktop 前端和 core，而 packages/desktop/frontend 里的 npm run build 只构建前端。你希望我在合并到稳定分支之前跑哪一套？如果选择全部，会多花大约三分钟，但能发现 core 侧的类型问题。';

let seq = 0;
async function openWithStream(agentId, sessionId, events, { locale = 'zh', theme = 'light', viewport, storage } = {}) {
	const { page, errors } = await h.openPage({ locale, theme, viewport, storage });
	const body = events.map(event => `id: cards:${++seq}\ndata: ${JSON.stringify(event)}\n\n`).join('');
	let served = false;
	await page.route(/\/sessions\/[^/]+\/stream/, async route => {
		if (served) { await new Promise(resolve => setTimeout(resolve, 5000)); return route.abort().catch(() => {}); }
		served = true;
		await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `: connected\n\n: stream-status ${JSON.stringify({ mode: 'initial', streamId: 'cards' })}\n\n${body}` });
	});
	const posts = [];
	await page.route(url => url.pathname === '/chat/', async route => {
		if (route.request().method() !== 'POST') return route.continue();
		posts.push(JSON.parse(route.request().postData() || '{}'));
		await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', session_id: sessionId }) });
	});
	await page.goto(`${h.base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-textarea').waitFor();
	return { page, errors, posts };
}

const confirmEvents = (sessionId, { command = 'rm -rf build && npm run build', rules = true } = {}) => {
	const replyId = `reply-${++seq}`;
	const callId = `call-${seq}`;
	const args = { command, description: '清理并重新构建' };
	return [
		E.replyStart(sessionId, replyId),
		E.toolCallStart(replyId, callId, 'Bash'),
		E.toolCallDelta(replyId, callId, JSON.stringify(args)),
		E.toolCallEnd(replyId, callId),
		E.requireUserConfirm(replyId, [askingToolCall({ id: callId, name: 'Bash', args, suggestedRules: rules ? [{ tool_name: 'Bash', rule_content: 'npm run build', behavior: 'allow' }] : [] })]),
	];
};

const questionEvents = (sessionId, question = '先跑哪一套构建？', options) => {
	const replyId = `reply-${++seq}`;
	return [
		E.replyStart(sessionId, replyId),
		E.custom('user_question_requested', {
			ask_id: `ask-${seq}`,
			reply_id: replyId,
			questions: [{
				question,
				header: '构建',
				multiSelect: false,
				options: options ?? [
					{ label: '只构建前端', description: '最快，约 40 秒' },
					{ label: '全部构建', description: '包含 core，约 3 分钟' },
					{ label: '先不构建', description: '' },
				],
			}],
		}),
	];
};

const waitPost = async (posts, n = 1) => {
	for (let i = 0; i < 50 && posts.length < n; i++) await new Promise(resolve => setTimeout(resolve, 50));
	return posts[n - 1];
};

try {
	const agent = await h.agent();

	// ---------- 权限确认卡 ----------
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '权限卡-数字1' });
		const { page, errors, posts } = await openWithStream(agent.id, sid, confirmEvents(sid));
		const card = page.locator('[data-confirm-card]');
		await card.waitFor();
		// 没有任何动画：卡片及其父级上没有正在跑的动画，选项也没有过渡。
		const motion = await card.evaluate(el => {
			const running = document.getAnimations().filter(a => { const t = a.effect?.target; return t && (t === el || t.contains?.(el) || el.contains(t)); }).length;
			let node = el, transformed = false;
			while (node && node !== document.body) { const s = getComputedStyle(node); if (s.transform !== 'none' || Number(s.opacity) < 1) transformed = true; node = node.parentElement; }
			const durations = [...el.querySelectorAll('button, [data-choice-option] > span')].map(n => { const s = getComputedStyle(n); return s.transitionProperty === 'none' || s.transitionDuration.split(',').every(d => parseFloat(d) === 0) ? '0s' : `${s.transitionProperty} ${s.transitionDuration}`; });
			return { running, transformed, durations: [...new Set(durations)], ink: el.querySelectorAll('[data-reply-fade]').length };
		});
		assert.deepEqual(motion, { running: 0, transformed: false, durations: ['0s'], ink: 0 }, '权限卡不应有任何动画');
		assert.equal(await card.locator('[data-choice-option]').count(), 3);
		const text = await card.innerText();
		assert.ok(text.includes('rm -rf build && npm run build'), '命令应完整显示');
		assert.ok(text.includes('仅允许一次') && text.includes('拒绝'), text);
		assert.equal(await card.locator('[data-choice-send]').isDisabled(), true, '未写回复时发送按钮置灰');
		// 焦点在主输入框里按 1：只是输入文字，不会误选
		await page.locator('#tour-chat-textarea').click();
		await page.keyboard.press('1');
		await new Promise(resolve => setTimeout(resolve, 200));
		assert.equal(posts.length, 0, '主输入框里按数字不应作答');
		await page.locator('#tour-chat-textarea').fill('');
		// 卡片上按 1 = 仅允许一次
		await card.click({ position: { x: 30, y: 20 } });
		await page.keyboard.press('1');
		const p = await waitPost(posts);
		assert.equal(p.input.type, 'USER_CONFIRM_RESULT');
		assert.equal(p.input.confirm_results[0].confirmed, true);
		assert.equal(p.input.confirm_results[0].rules, null);
		assert.equal(p.input.confirm_results[0].feedback, undefined);
		assert.deepEqual(errors, []);
		await page.close();
	}
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '权限卡-数字2' });
		const { page, errors, posts } = await openWithStream(agent.id, sid, confirmEvents(sid));
		await page.locator('[data-confirm-card]').waitFor();
		await page.keyboard.press('2');
		const p = await waitPost(posts);
		assert.equal(p.input.confirm_results[0].confirmed, true);
		assert.equal(p.input.confirm_results[0].rules.length, 1, '2 = 允许并记住规则');
		assert.deepEqual(errors, []);
		await page.close();
	}
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '权限卡-回复' });
		const { page, errors, posts } = await openWithStream(agent.id, sid, confirmEvents(sid));
		const card = page.locator('[data-confirm-card]');
		await card.waitFor();
		await card.locator('[data-choice-reply]').fill('先别删 build，只跑 npm run build');
		await h.shot(page, 'confirm-reply-zh-light.png');
		await card.locator('[data-choice-reply]').press('Enter');
		const p = await waitPost(posts);
		assert.equal(p.input.confirm_results[0].confirmed, false, '写回复发送 = 拒绝');
		assert.equal(p.input.confirm_results[0].feedback, '先别删 build，只跑 npm run build');
		assert.equal(posts.length, 1);
		assert.deepEqual(errors, []);
		await page.close();
	}
	{
		// Esc = 拒绝
		const sid = await h.seedSession({ agentId: agent.id, name: '权限卡-Esc' });
		const { page, posts } = await openWithStream(agent.id, sid, confirmEvents(sid, { rules: false }));
		const card = page.locator('[data-confirm-card]');
		await card.waitFor();
		assert.equal(await card.locator('[data-choice-option]').count(), 2);
		await page.keyboard.press('Escape');
		const p = await waitPost(posts);
		assert.equal(p.input.confirm_results[0].confirmed, false);
		await page.close();
	}

	// ---------- 问题卡 ----------
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '问题卡-数字' });
		const { page, errors, posts } = await openWithStream(agent.id, sid, questionEvents(sid));
		const card = page.locator('[data-question-card]');
		await card.waitFor();
		const text = await card.innerText();
		assert.ok(text.includes('问题') && text.includes('先跑哪一套构建？') && text.includes('跳过') && text.includes('发送'), text);
		assert.equal(await page.locator('text=是否有更多的补充信息').count(), 0, '不应再有补充信息页');
		await page.keyboard.press('2');
		const p = await waitPost(posts);
		assert.equal(p.input.type, 'USER_QUESTION_ANSWER');
		assert.deepEqual(p.input.answers, [{ selected: ['全部构建'] }]);
		assert.equal(p.input.cancelled, false);
		assert.deepEqual(errors, []);
		await page.close();
	}
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '问题卡-回复' });
		const { page, posts } = await openWithStream(agent.id, sid, questionEvents(sid));
		const card = page.locator('[data-question-card]');
		await card.waitFor();
		await card.locator('[data-choice-reply]').fill('只构建 core');
		await card.locator('[data-choice-reply]').press('Enter');
		const p = await waitPost(posts);
		assert.deepEqual(p.input.answers, [{ selected: [], other: '只构建 core' }], 'Enter 直接发送自行撰写的回复');
		await page.close();
	}
	{
		const sid = await h.seedSession({ agentId: agent.id, name: '问题卡-跳过' });
		const { page, posts } = await openWithStream(agent.id, sid, questionEvents(sid));
		const card = page.locator('[data-question-card]');
		await card.waitFor();
		await card.locator('[data-choice-skip]').click();
		const p = await waitPost(posts);
		assert.deepEqual(p.input.answers, [{ selected: [] }]);
		assert.equal(p.input.cancelled, false);
		await page.close();
	}

	// ---------- 截图：深浅色、长文字、窄窗口、简繁英 ----------
	const variants = [
		{ name: 'zh-light', locale: 'zh', theme: 'light' },
		{ name: 'zh-dark', locale: 'zh', theme: 'dark' },
		{ name: 'en-dark', locale: 'en', theme: 'dark' },
		{ name: 'zhTW-light', locale: 'zh', theme: 'light', storage: { tora_language_preference: 'zh-TW' } },
		{ name: 'narrow-dark', locale: 'zh', theme: 'dark', viewport: { width: 560, height: 820 } },
	];
	for (const v of variants) {
		for (const kind of ['confirm', 'question']) {
			const sid = await h.seedSession({ agentId: agent.id, name: `截图-${kind}-${v.name}` });
			const events = kind === 'confirm'
				? confirmEvents(sid, { command: v.name.startsWith('narrow') ? 'git clean -fdx && rm -rf node_modules packages/*/node_modules && npm ci && npm run build --workspaces --if-present' : 'rm -rf build && npm run build' })
				: questionEvents(sid, v.name.startsWith('narrow') || v.name === 'zh-dark' ? LONG : '先跑哪一套构建？');
			const { page, errors } = await openWithStream(agent.id, sid, events, v);
			const card = page.locator(kind === 'confirm' ? '[data-confirm-card]' : '[data-question-card]');
			await card.waitFor();
			await page.waitForTimeout(300);
			await card.locator('[data-choice-option="1"]').hover();
			const box = await card.boundingBox();
			assert.ok(box.width <= (v.viewport?.width ?? 1280), '卡片不应超出窗口');
			await h.shot(page, `${kind}-${v.name}.png`);
			assert.deepEqual(errors, []);
			await page.close();
		}
	}
	console.log('choice cards UI: ok');
} finally {
	await h.close();
}
