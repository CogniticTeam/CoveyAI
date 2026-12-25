// 提示音：调度（soundQueue）用假时钟逐毫秒验证；设置和发声（sound、soundPlayer）用假的 Web Audio。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { loadTs } from './lib/load-ts.mjs';

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ---- 调度 ----

const { createSoundQueue } = await loadTs('packages/desktop/frontend/src/lib/soundQueue.ts');

/** 假时钟 + 假播放器：log 记下几毫秒时响了什么。 */
function harness({ duration = () => 800, fail = () => false } = {}) {
	let time = 0;
	let timers = [];
	const log = [];
	const voices = [];
	const queue = createSoundQueue({
		now: () => time,
		delay(callback, ms) {
			const timer = { at: time + ms, callback };
			timers.push(timer);
			return () => { timers = timers.filter((t) => t !== timer); };
		},
		async start(event, preview) {
			if (fail(event)) throw new Error('no audio device');
			const listeners = [];
			const voice = { event, at: time, preview, stopped: false, ended: false, duration: duration(event), onEnd: (cb) => listeners.push(cb), end() { if (!voice.ended) { voice.ended = true; listeners.forEach((cb) => cb()); } }, stop() { voice.stopped = true; voice.end(); } };
			log.push(`${time} ${event}`);
			voices.push(voice);
			if (Number.isFinite(voice.duration)) timers.push({ at: time + voice.duration, callback: voice.end });
			return voice;
		},
	});
	async function advance(ms) {
		const end = time + ms;
		await settle();
		for (;;) {
			const next = timers.filter((t) => t.at <= end).sort((x, y) => x.at - y.at)[0];
			if (!next) break;
			timers = timers.filter((t) => t !== next);
			time = Math.max(time, next.at);
			next.callback();
			await settle();
		}
		time = end;
	}
	return { queue, log, voices, advance, sleep: (ms) => { time += ms; } };
}

test('多个任务同时结束只响一声，留最重要的', async () => {
	const h = harness();
	h.queue.push('reply_done');
	h.queue.push('error');
	await h.advance(50);
	h.queue.push('need_confirm');
	h.queue.push('reply_done');
	await h.advance(5_000);
	assert.deepEqual(h.log, ['120 need_confirm']);
});

test('优先级：需要处理 > 出错 > 完成 > 发送，和到达顺序无关', async () => {
	const order = ['send', 'reply_done', 'error', 'need_confirm'];
	for (let i = 0; i < order.length; i += 1) for (let j = 0; j < order.length; j += 1) {
		const h = harness();
		h.queue.push(order[i]);
		h.queue.push(order[j]);
		await h.advance(5_000);
		assert.deepEqual(h.log, [`120 ${order[Math.max(i, j)]}`]);
	}
});

test('响过后 2.5 秒内同级和低级的不再响，之后恢复', async () => {
	const h = harness();
	h.queue.push('error');
	await h.advance(1_500);
	h.queue.push('error');
	h.queue.push('reply_done');
	await h.advance(1_000);
	assert.deepEqual(h.log, ['120 error']);
	await h.advance(200);
	h.queue.push('reply_done');
	await h.advance(1_000);
	assert.deepEqual(h.log, ['120 error', '2820 reply_done']);
});

test('更重要的事件等前一声响完再响，不切断', async () => {
	const h = harness();
	h.queue.push('reply_done');
	await h.advance(300);
	h.queue.push('need_confirm');
	await h.advance(3_000);
	assert.deepEqual(h.log, ['120 reply_done', '1000 need_confirm']);
	assert.equal(h.voices[0].stopped, false);
});

test('自定义音效可能很长：重要的直接接管，同级的让它响完', async () => {
	const h = harness({ duration: (event) => (event === 'reply_done' ? Infinity : 800) });
	h.queue.push('reply_done');
	await h.advance(10_000);
	h.queue.push('reply_done');
	await h.advance(1_000);
	h.queue.push('need_confirm');
	await h.advance(1_000);
	assert.deepEqual(h.log, ['120 reply_done', '11120 need_confirm']);
	assert.equal(h.voices[0].stopped, true);
});

test('播放失败不抛错，也不挡住下一声', async () => {
	let broken = true;
	const h = harness({ fail: () => broken });
	h.queue.push('need_confirm');
	await h.advance(200);
	broken = false;
	h.queue.push('reply_done');
	await h.advance(500);
	assert.deepEqual(h.log, ['320 reply_done']);
});

test('电脑睡眠等原因迟到的提示音不补响', async () => {
	const h = harness();
	h.queue.push('reply_done');
	h.sleep(60_000);
	await h.advance(10);
	assert.deepEqual(h.log, []);
	h.queue.push('reply_done');
	await h.advance(500);
	assert.equal(h.log.length, 1);
});

test('试听立刻响，打断正在响的；试听完不影响后面的提示', async () => {
	const h = harness();
	h.queue.push('need_confirm');
	await h.advance(200);
	h.queue.preview('reply_done');
	await h.advance(100);
	h.queue.push('need_confirm');
	await h.advance(800);
	h.queue.push('reply_done');
	await h.advance(500);
	assert.deepEqual(h.log, ['120 need_confirm', '200 reply_done', '1220 reply_done']);
	assert.equal(h.voices[0].stopped, true);
	assert.equal(h.voices[1].preview, true);
});

// ---- 设置和发声 ----

const store = new Map();
const played = [];
const contexts = [];
let resumeWorks = true;

class FakeParam {
	constructor(v) { this.value = v; }
	cancelScheduledValues() {}
	setValueAtTime(v) { this.value = v; }
	linearRampToValueAtTime(v) { this.value = v; }
}
class FakeNode { connect(to) { this.to = to; } disconnect() {} }
class FakeSource extends FakeNode {
	start() { if (this.buffer) { played.push({ url: this.buffer.url, gain: this.to.gain.value }); setTimeout(() => this.onended?.(), this.buffer.duration * 1000); } }
	stop() { if (!this.buffer) setTimeout(() => this.onended?.(), 1); }
}
class FakeContext {
	state = 'suspended';
	currentTime = 0;
	destination = new FakeNode();
	constructor() { contexts.push(this); }
	createGain() { const n = new FakeNode(); n.gain = new FakeParam(1); return n; }
	createBufferSource() { return new FakeSource(); }
	createConstantSource() { return new FakeSource(); }
	decodeAudioData(data) { return Promise.resolve({ duration: 0.02, url: data.url }); }
	resume() { if (!resumeWorks) return new Promise(() => {}); this.state = 'running'; return Promise.resolve(); }
	suspend() { this.state = 'suspended'; return Promise.resolve(); }
}

globalThis.window = globalThis;
globalThis.AudioContext = FakeContext;
globalThis.localStorage = {
	getItem: (k) => store.get(k) ?? null,
	setItem: (k, v) => store.set(k, String(v)),
};
let fetchOk = true;
globalThis.fetch = async (url) => ({ ok: fetchOk, status: fetchOk ? 200 : 404, arrayBuffer: async () => ({ url }) });
const realNow = performance.now.bind(performance);
let skipped = 0;
Object.defineProperty(performance, 'now', { value: () => realNow() + skipped, configurable: true });

const mod = await loadTs('packages/desktop/frontend/src/lib/sound.ts');
const { playNotificationSound, previewSound, loadSoundSettings, saveSoundSettings } = mod;

function reset(settings) {
	store.clear();
	if (settings) saveSoundSettings({ ...loadSoundSettings(), ...settings });
	played.length = 0;
	skipped += 60_000; // 越过上一条测试的去重时间
}

test('只导入不触发时，不创建 AudioContext', () => {
	assert.equal(contexts.length, 0);
});

test('默认设置：开启、音量 60%、默认音效水晶杯', () => {
	reset();
	assert.deepEqual(loadSoundSettings(), { enabled: true, replyDone: true, needConfirm: true, error: true, send: false, kind: 'ding', volume: 0.6 });
});

test('旧版本保存的设置：出错跟随总开关（开），发送默认关', () => {
	reset();
	store.set('tora_sound', JSON.stringify({ enabled: true, replyDone: false, needConfirm: true, kind: 'soft', volume: 0.3 }));
	const s = loadSoundSettings();
	assert.equal(s.replyDone, false);
	assert.equal(s.error, true);
	assert.equal(s.send, false);
	assert.equal(mod.shouldPlaySound(s, 'error'), true);
	assert.equal(mod.shouldPlaySound(s, 'send'), false);
	assert.equal(mod.shouldPlaySound(s, 'reply_done'), false);
	assert.equal(mod.shouldPlaySound({ ...s, enabled: false }, 'need_confirm'), false, '总开关仍然最优先');
});

test('免打扰时段（跨午夜）只放行“需要处理”，可关掉这个例外', async () => {
	reset();
	const night = new Date(2026, 11, 13, 23, 30);
	const noon = new Date(2026, 11, 13, 12, 0);
	store.set('covey:quiet-hours:v1', JSON.stringify({ enabled: true, start: '22:00', end: '07:30', allowNeedsAction: true }));
	const s = { ...loadSoundSettings(), send: true };
	assert.equal(mod.shouldPlaySound(s, 'reply_done', night), false);
	assert.equal(mod.shouldPlaySound(s, 'send', night), false);
	assert.equal(mod.shouldPlaySound(s, 'need_confirm', night), true);
	assert.equal(mod.shouldPlaySound(s, 'reply_done', noon), true);
	store.set('covey:quiet-hours:v1', JSON.stringify({ enabled: true, start: '22:00', end: '07:30', allowNeedsAction: false }));
	assert.equal(mod.shouldPlaySound(s, 'need_confirm', night), false);
	store.delete('covey:quiet-hours:v1');
});

test('每个事件播放对应音色的文件，增益就是设置里的音量', async () => {
	for (const event of ['reply_done', 'need_confirm', 'error', 'send']) {
		reset({ kind: 'crisp', volume: 0.5, send: true });
		playNotificationSound(event);
		await settle(200);
		assert.deepEqual(played, [{ url: `/sounds/crisp-${event}.ogg`, gain: 0.5 }]);
	}
	assert.equal(contexts.length, 1, '始终复用一个 AudioContext');
});

test('总开关关闭、对应事件关闭、或音量为 0 时都不出声', async () => {
	for (const s of [{ enabled: false }, { replyDone: false }, { volume: 0 }]) {
		reset(s);
		playNotificationSound('reply_done');
		await settle(200);
		assert.equal(played.length, 0, JSON.stringify(s));
	}
});

test('关掉的事件不会挤掉同时到来的、开着的事件', async () => {
	reset({ needConfirm: false });
	playNotificationSound('need_confirm');
	playNotificationSound('reply_done');
	await settle(200);
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-reply_done.ogg']);
});

test('试听绕过开关', async () => {
	reset({ enabled: false, replyDone: false, kind: 'soft' });
	previewSound();
	await settle(60);
	assert.deepEqual(played.map((p) => p.url), ['/sounds/soft-reply_done.ogg']);
});

test('选了自定义但文件不在：用默认音效', async () => {
	reset({ kind: 'custom' });
	playNotificationSound('error');
	await settle(200);
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-error.ogg']);
});

test('文件加载失败、音频设备不可用时静默，恢复后照常响', async () => {
	reset({ kind: 'crisp' });
	fetchOk = false;
	store.set('tora_sound', JSON.stringify({ kind: 'soft' }));
	playNotificationSound('need_confirm');
	await settle(200);
	assert.equal(played.length, 0);
	fetchOk = true;
	playNotificationSound('need_confirm');
	await settle(200);
	assert.equal(played.length, 1, '失败不占用去重时间，也不缓存失败');

	reset();
	contexts[0].state = 'suspended';
	resumeWorks = false;
	playNotificationSound('error');
	await settle(1_800);
	assert.equal(played.length, 0);
	resumeWorks = true;
	playNotificationSound('error');
	await settle(200);
	assert.equal(played.length, 1);
});

test('触发点：提问、批准、收尾、两处发送失败、发送；界面里没有别的播放入口', () => {
	const src = new URL('../packages/desktop/frontend/src/', import.meta.url);
	const hook = readFileSync(new URL('hooks/useMessages.ts', src), 'utf8');
	assert.match(hook, /reason === 'error' \|\| reason === 'exceed_max_iters' \? 'error' : 'reply_done'/);
	const count = (event) => hook.split(`playNotificationSound('${event}')`).length - 1;
	assert.deepEqual([count('need_confirm'), count('error'), count('send')], [2, 2, 1]);
	const users = readdirSync(src, { recursive: true })
		.filter((f) => /\.tsx?$/.test(f) && /soundPlayer|soundQueue/.test(readFileSync(new URL(f, src), 'utf8')));
	assert.deepEqual(users.filter((f) => !/lib\/sound(Player|Queue)?\.ts$/.test(f)), [], '只能经过 lib/sound.ts');
});

test('每种音色的每个提示都有体积很小的音频文件，没有多余的', () => {
	const dir = new URL('../packages/desktop/frontend/public/sounds/', import.meta.url);
	const expected = ['ding', 'crisp', 'soft'].flatMap((kind) => ['reply_done', 'need_confirm', 'error', 'send'].map((event) => `${kind}-${event}.ogg`));
	assert.deepEqual(readdirSync(dir).filter((f) => !f.startsWith('.')).sort(), expected.sort());
	for (const name of expected) {
		const file = new URL(name, dir);
		assert.ok(existsSync(file) && statSync(file).size < 24 * 1024, `${name} 太大`);
		assert.equal(readFileSync(file).subarray(0, 4).toString('latin1'), 'OggS');
	}
});
