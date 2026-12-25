// 无头 UI 测试：需要确认的工具调用。确认卡一出现，工具名和参数就完整显示（确认卡没有任何动画，
// 不走流动效果），工具行同时标出“等待确认”，不必等到确认之后。用模拟的 SSE 事件流，不执行任何工具。
// 需在沙箱外运行（本地端口）。
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

// startHarness sets TORA_HOME; core reads it at import time, so import core only after it.
const h = await startHarness('tool-confirm-flow');
const { E, askingToolCall } = await import('../packages/core/src/asapi/protocol.js');
try {
	const agent = await h.agent();
	const sessionId = await h.seedSession({ agentId: agent.id, name: '确认流动' });
	for (const locale of ['zh', 'en']) {
		const { page, errors } = await h.openPage({ locale });
		const replyId = `reply-confirm-${locale}`;
		const callId = `call-confirm-${locale}`;
		const args = { command: 'echo flow-confirm-probe && ls docs', description: locale === 'zh' ? '列出文档目录' : 'List the docs folder' };
		const body = [
			[1, E.replyStart(sessionId, replyId)],
			[2, E.toolCallStart(replyId, callId, 'Bash')],
			[3, E.toolCallDelta(replyId, callId, JSON.stringify(args))],
			[4, E.toolCallEnd(replyId, callId)],
			[5, E.requireUserConfirm(replyId, [askingToolCall({ id: callId, name: 'Bash', args })])],
		].map(([seq, event]) => `id: confirm-stream:${seq}\ndata: ${JSON.stringify(event)}\n\n`).join('');
		let served = false;
		let release;
		const ready = new Promise(resolve => { release = resolve; });
		await page.route(/\/sessions\/[^/]+\/stream/, async route => {
			if (served) { await new Promise(resolve => setTimeout(resolve, 5000)); return route.abort().catch(() => {}); }
			served = true;
			await ready;
			await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `: connected\n\n: stream-status ${JSON.stringify({ mode: 'initial', streamId: 'confirm-stream' })}\n\n${body}` });
		});
		await page.goto(`${h.base}/chat/${agent.id}/${sessionId}`, { waitUntil: 'domcontentloaded' });
		await page.locator('#tour-chat-textarea').waitFor();
		// 逐帧观察：确认卡出现后多少帧内出现流动尾迹，工具行是否标出等待确认。
		const watch = page.evaluate(() => new Promise(resolve => {
			const seen = { cardFrame: -1, cardInkFrame: -1, awaitingFrame: -1, frames: 0 };
			const tick = () => {
				seen.frames++;
				const card = document.querySelector('[data-confirm-card]');
				if (card && seen.cardFrame < 0) seen.cardFrame = seen.frames;
				if (card?.querySelector('[data-reply-fade]') && seen.cardInkFrame < 0) seen.cardInkFrame = seen.frames;
				if (document.querySelector('[data-tool-awaiting]') && seen.awaitingFrame < 0) seen.awaitingFrame = seen.frames;
				if (seen.frames > 400 || (card && seen.awaitingFrame > 0 && seen.frames - seen.cardFrame > 30)) resolve(seen);
				else requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		}));
		release();
		const seen = await watch;
		await h.shot(page, `tool-confirm-${locale}.png`);
		assert.ok(seen.cardFrame > 0, `应出现确认卡：${JSON.stringify(seen)}`);
		assert.equal(seen.cardInkFrame, -1, `确认卡不应有流动动画：${JSON.stringify(seen)}`);
		assert.ok(seen.awaitingFrame > 0, `工具行应标出等待确认：${JSON.stringify(seen)}`);
		// 流动结束后工具行标题与命令都应完全显示，不能一直停在淡入里等确认。
		assert.equal(await page.locator('[data-tool-call-group] [data-reply-fade]').count(), 0, '等待确认期间工具行不应一直在淡入');
		const cardText = await page.evaluate(() => document.body.innerText);
		assert.ok(cardText.includes('echo flow-confirm-probe'), '流动结束后命令应完整显示');
		assert.ok(cardText.includes(locale === 'zh' ? '等待确认' : 'Waiting for approval'));
		assert.deepEqual(errors, []);
		console.log(locale, JSON.stringify(seen));
		await page.close();
	}
	console.log('tool confirm flow UI: ok');
} finally {
	await h.close();
}
