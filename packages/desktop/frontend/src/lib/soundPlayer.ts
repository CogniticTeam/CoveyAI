// 提示音的发声部分：Web Audio 播放内置音效，<audio> 播放自定义音效。
// 用到时才创建 AudioContext；闲置 5 秒后挂起，不一直占着音频设备。
import type { Voice } from './soundQueue';

const IDLE_SUSPEND_MS = 5_000;
/** 设备唤醒加上解码超过这么久就算了，提示音迟到不如不响。 */
const START_LIMIT_MS = 1_500;
const FADE_S = 0.01;

let context: AudioContext | null = null;
let voices = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function acquireContext(): AudioContext {
	if (idleTimer !== null) clearTimeout(idleTimer);
	idleTimer = null;
	context ??= new AudioContext();
	voices += 1;
	return context;
}

function releaseContext() {
	voices -= 1;
	if (voices > 0) return;
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (voices === 0) void context?.suspend().catch(() => undefined);
	}, IDLE_SUSPEND_MS);
}

/**
 * 定时执行，返回取消函数。窗口被完全遮住或最小化时，setTimeout 会被压到每秒一次，
 * 提示音就会迟到；音频时钟不受影响，两个谁先到用谁。顺带提前唤醒音频设备。
 */
export function soundDelay(callback: () => void, ms: number): () => void {
	let done = false;
	const run = () => {
		if (done) return;
		done = true;
		clearTimeout(timer);
		callback();
	};
	const timer = setTimeout(run, ms);
	try {
		const ctx = acquireContext();
		const clock = ctx.createConstantSource();
		clock.onended = () => {
			releaseContext();
			run();
		};
		if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
		clock.start();
		clock.stop(ctx.currentTime + ms / 1000);
	} catch {
		// 没有音频设备：只靠 setTimeout。
	}
	return () => {
		done = true;
		clearTimeout(timer);
	};
}

// 只留当前音色的几段解码数据，换音色就清掉。
const buffers = new Map<string, Promise<AudioBuffer>>();
let bufferGroup = '';

function loadBuffer(ctx: AudioContext, group: string, url: string): Promise<AudioBuffer> {
	if (group !== bufferGroup) {
		buffers.clear();
		bufferGroup = group;
	}
	let pending = buffers.get(url);
	if (!pending) {
		pending = fetch(url)
			.then((res) => {
				if (!res.ok) throw new Error(`sound ${res.status}`);
				return res.arrayBuffer();
			})
			.then((data) => ctx.decodeAudioData(data));
		// 失败不进缓存，下次还能重试。
		pending.catch(() => buffers.delete(url));
		buffers.set(url, pending);
	}
	return pending;
}

function withLimit<T>(work: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('sound start timed out')), START_LIMIT_MS);
		work.then(resolve, reject).finally(() => clearTimeout(timer));
	});
}

/** 一次性的结束回调。 */
function ending() {
	let ended = false;
	let listener: (() => void) | null = null;
	return {
		end() {
			if (ended) return false;
			ended = true;
			listener?.();
			return true;
		},
		onEnd(callback: () => void) {
			if (ended) callback();
			else listener = callback;
		},
	};
}

/** 播放一段内置音效。group 是音色名，用来管理解码缓存。 */
export async function playFile(group: string, url: string, volume: number): Promise<Voice> {
	const ctx = acquireContext();
	try {
		const [buffer] = await withLimit(
			Promise.all([loadBuffer(ctx, group, url), ctx.state === 'running' ? undefined : ctx.resume()]),
		);
		const source = ctx.createBufferSource();
		const gain = ctx.createGain();
		source.buffer = buffer;
		gain.gain.value = volume;
		source.connect(gain);
		gain.connect(ctx.destination);
		const state = ending();
		source.onended = () => {
			source.disconnect();
			gain.disconnect();
			if (state.end()) releaseContext();
		};
		source.start();
		return {
			duration: buffer.duration * 1000,
			onEnd: state.onEnd,
			stop() {
				// 10ms 淡出，不留爆音。
				const t = ctx.currentTime;
				gain.gain.cancelScheduledValues(t);
				gain.gain.setValueAtTime(gain.gain.value, t);
				gain.gain.linearRampToValueAtTime(0, t + FADE_S);
				source.stop(t + FADE_S + 0.005);
			},
		};
	} catch (error) {
		releaseContext();
		throw error;
	}
}

/** 播放用户自己的音频文件。 */
export async function playBlob(blob: Blob, volume: number): Promise<Voice> {
	const url = URL.createObjectURL(blob);
	const el = new Audio(url);
	el.volume = volume;
	const state = ending();
	const finish = () => {
		if (state.end()) URL.revokeObjectURL(url);
	};
	const stop = () => {
		el.pause();
		finish();
	};
	el.addEventListener('ended', finish);
	el.addEventListener('error', finish);
	try {
		await withLimit(el.play());
	} catch (error) {
		stop();
		throw error;
	}
	return { duration: Number.POSITIVE_INFINITY, onEnd: state.onEnd, stop };
}
