import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadTs } from './lib/load-ts.mjs';

const require = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = require('typescript');

// ---- Browser stand-ins: just enough of Web Audio to see what was played ----

const store = new Map();
const played = [];
let clock = 0;

class FakeParam {
	constructor(v) { this.value = v; }
	cancelScheduledValues() {}
	setValueAtTime(v) { this.value = v; }
	linearRampToValueAtTime(v) { this.value = v; }
}
class FakeNode { connect() {} disconnect() {} }
class FakeContext {
	state = 'running';
	currentTime = 0;
	destination = new FakeNode();
	createGain() { const n = new FakeNode(); n.gain = new FakeParam(1); return n; }
	createBufferSource() {
		const ctx = this;
		const src = new FakeNode();
		src.start = () => { src.entry = { url: src.buffer.url, gain: src.gain(), stopped: false }; played.push(src.entry); };
		src.stop = () => { src.entry.stopped = true; };
		src.connect = (g) => { src.gain = () => g.gain.value; };
		void ctx;
		return src;
	}
	decodeAudioData(data) { return Promise.resolve({ duration: 0.55, url: data.url }); }
	resume() { return Promise.resolve(); }
}

globalThis.window = globalThis;
globalThis.AudioContext = FakeContext;
globalThis.localStorage = {
	getItem: (k) => store.get(k) ?? null,
	setItem: (k, v) => store.set(k, String(v)),
};
globalThis.fetch = async (url) => ({ ok: true, arrayBuffer: async () => ({ url }) });
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true });

const mod = await loadTs('packages/desktop/frontend/src/lib/sound.ts');
const { playNotificationSound, previewSound, loadSoundSettings, saveSoundSettings } = mod;

const settle = () => new Promise((r) => setTimeout(r, 5));
function reset(settings) {
	store.clear();
	if (settings) saveSoundSettings({ ...loadSoundSettings(), ...settings });
	played.length = 0;
	clock += 60_000; // past any sound still "playing" and past the debounce
	Date.now = () => clock;
}

test('默认设置：开启、音量 60%、内置「叮」', () => {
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
	reset({ kind: 'crisp', volume: 0.5 });
	playNotificationSound('reply_done');
	await settle();
	assert.equal(played.length, 1);
	assert.equal(played[0].url, '/sounds/crisp-reply_done.ogg');
	assert.equal(played[0].gain, 0.5);
});

test('总开关关闭、对应事件关闭、或音量为 0 时都不出声', async () => {
	for (const s of [{ enabled: false }, { replyDone: false }, { volume: 0 }]) {
		reset(s);
		playNotificationSound('reply_done');
		await settle();
		assert.equal(played.length, 0, JSON.stringify(s));
	}
});

test('同一时刻只响一个：低优先级让路，高优先级淡出接管', async () => {
	reset();
	playNotificationSound('need_confirm');
	await settle();
	playNotificationSound('reply_done');
	await settle();
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-need_confirm.ogg'], '回复完成不能叠在需要确认上');

	reset();
	playNotificationSound('reply_done');
	await settle();
	playNotificationSound('need_confirm');
	await settle();
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-reply_done.ogg', '/sounds/ding-need_confirm.ogg']);
	assert.equal(played[0].stopped, true, '被接管的音要停掉');
});

test('出错提示音只受总开关控制，且能接管回复完成', async () => {
	reset({ replyDone: false });
	playNotificationSound('error');
	await settle();
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-error.ogg']);

	reset();
	playNotificationSound('reply_done');
	await settle();
	playNotificationSound('error');
	await settle();
	assert.deepEqual(played.map((p) => p.url), ['/sounds/ding-reply_done.ogg', '/sounds/ding-error.ogg']);

	reset({ enabled: false });
	playNotificationSound('error');
	await settle();
	assert.equal(played.length, 0);
});

test('回复失败收尾响「出错」，正常收尾响「回复完成」', () => {
	const hook = readFileSync(new URL('../packages/desktop/frontend/src/hooks/useMessages.ts', import.meta.url), 'utf8');
	assert.match(hook, /reason === 'error' \|\| reason === 'exceed_max_iters' \? 'error' : 'reply_done'/);
	assert.equal((hook.match(/playNotificationSound\('error'\)/g) ?? []).length, 2, '发送失败的两处都要响出错音');
});

test('前一个音结束后，下一个音正常响', async () => {
	reset();
	playNotificationSound('need_confirm');
	await settle();
	clock += 600;
	playNotificationSound('reply_done');
	await settle();
	assert.equal(played.length, 2);
});

test('同一事件 1.5 秒内只响一次（SSE 重放不连击）', async () => {
	reset();
	playNotificationSound('reply_done');
	await settle();
	clock += 1000;
	playNotificationSound('reply_done');
	await settle();
	assert.equal(played.length, 1);
});

test('试听绕过开关，并打断正在响的音', async () => {
	reset({ replyDone: false, kind: 'soft' });
	playNotificationSound('need_confirm');
	await settle();
	previewSound();
	await settle();
	assert.deepEqual(played.map((p) => p.url), ['/sounds/soft-need_confirm.ogg', '/sounds/soft-reply_done.ogg']);
	assert.equal(played[0].stopped, true);
});

test('每种音色的每个提示都有体积很小的音频文件', () => {
	for (const kind of ['ding', 'crisp', 'soft']) {
		for (const event of ['reply_done', 'need_confirm', 'error', 'send']) {
			const file = new URL(`../packages/desktop/frontend/public/sounds/${kind}-${event}.ogg`, import.meta.url);
			assert.ok(existsSync(file), `${kind}-${event}.ogg 不存在`);
			assert.ok(statSync(file).size < 16 * 1024, `${kind}-${event}.ogg 太大`);
			assert.equal(readFileSync(file).subarray(0, 4).toString('latin1'), 'OggS');
		}
	}
});
