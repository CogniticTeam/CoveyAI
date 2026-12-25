// 无头 UI 测试（Playwright 的无头模式自带静音）：构建后的界面用真实的 Web Audio 解码并播放提示音，
// 验证合并、去重、排队、延迟、闲置后挂起，以及启动时不创建 AudioContext。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const bridge = () => {
	window.__starts = [];
	window.__contexts = [];
	const Native = window.AudioContext;
	window.AudioContext = class extends Native { constructor(...args) { super(...args); window.__contexts.push(this); } };
	const start = AudioBufferSourceNode.prototype.start;
	AudioBufferSourceNode.prototype.start = function (...args) {
		const data = this.buffer.getChannelData(0);
		let peak = 0;
		for (const v of data) peak = Math.max(peak, Math.abs(v));
		window.__starts.push({ at: performance.now(), ms: Math.round(this.buffer.duration * 1000), peak });
		return start.apply(this, args);
	};
	return { onNotificationSound: (cb) => { window.__sound = cb; return () => {}; }, setTaskNotificationsEnabled() {} };
};

const h = await startHarness('notification-sounds');
try {
	const { page, errors } = await h.openPage({ locale: 'zh', theme: 'light', bridge });
	await page.waitForFunction(() => typeof window.__sound === 'function');
	assert.equal(await page.evaluate(() => window.__contexts.length), 0, '启动时不碰音频设备');

	const fire = (events, wait) => page.evaluate(async ([list, ms]) => {
		window.__starts.length = 0;
		const t0 = performance.now();
		for (const [event, at] of list) setTimeout(() => window.__sound(event), at);
		await new Promise((r) => setTimeout(r, ms));
		return window.__starts.map((s) => ({ ...s, at: Math.round(s.at - t0) }));
	}, [events, wait]);

	const burst = await fire([['reply_done', 0], ['error', 20], ['reply_done', 40], ['need_confirm', 60]], 3_000);
	assert.equal(burst.length, 1, '同时结束只响一声');
	assert.ok(burst[0].at < 600, `首次延迟 ${burst[0].at}ms`);
	assert.ok(burst[0].peak > 0.05, '解码出的音频不是静音');

	const single = await fire([['reply_done', 0]], 2_800);
	assert.equal(single.length, 1);
	assert.ok(single[0].at < 300, `再次延迟 ${single[0].at}ms`);

	const queued = await fire([['error', 0], ['need_confirm', 400]], 3_000);
	assert.equal(queued.length, 2);
	assert.ok(queued[1].at - queued[0].at >= queued[0].ms, '第二声等第一声响完');

	await page.waitForTimeout(6_500);
	assert.deepEqual(await page.evaluate(() => window.__contexts.map((c) => c.state)), ['suspended'], '闲置后挂起，且只有一个 AudioContext');
	const wake = await fire([['reply_done', 0]], 1_500);
	assert.equal(wake.length, 1, '挂起后还能响');
	assert.deepEqual(errors, []);
	console.log(`notification sounds ok (first ${burst[0].at}ms, warm ${single[0].at}ms, after idle ${wake[0].at}ms)`);
} finally {
	await h.close();
}
