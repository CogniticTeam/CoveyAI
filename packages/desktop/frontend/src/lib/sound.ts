// 提示音引擎。
//
// - 内置音效是仓库里的小体积 Ogg Opus（public/sounds），由
//   scripts/sounds/generate.mjs 用正弦泛音 + 包络 + 小房间混响离线合成：
//   原创、可开源，改参数后重跑脚本即可。三种「音效」是三种音色（叮 = 玻璃、
//   清脆 = 木质、柔和 = 毛毡），每种都有同一套提示：回复完成、需要你处理、
//   出错、发送，靠音高和节奏区分。
// - 自定义音效存 IndexedDB（Blob）。音频文件对 localStorage 的 5MB 配额
//   太大，IndexedDB 配额宽裕，且不需要动主进程。
// - 开关/音量/音效种类等配置存 localStorage 的 ``tora_sound``（应用内
//   轻量配置的同款惯例），读取失败一律回默认值。
// - ``playNotificationSound`` 是触发点用的入口，内置同事件 1.5s 防抖 ——
//   SSE 重连回放可能重投同一事件，别响成连击；且同一时刻只响一个音。

/** error 在任务失败时响（界面事件流和系统通知共用）；send 在消息发出后响（默认关闭）。 */
export type SoundEvent = 'reply_done' | 'need_confirm' | 'error' | 'send';

export type SoundKind = 'ding' | 'crisp' | 'soft' | 'custom';

export const SOUND_KINDS: SoundKind[] = ['ding', 'crisp', 'soft', 'custom'];

export interface SoundSettings {
	/** 总开关：关掉后所有提示音都不响（旧版本就有，含义不变）。 */
	enabled: boolean;
	replyDone: boolean;
	needConfirm: boolean;
	/** 出错（旧版本跟随总开关，所以默认开）。 */
	error: boolean;
	/** 发送（旧版本没有这个提示音，所以默认关）。 */
	send: boolean;
	kind: SoundKind;
	volume: number;
}

import { passesQuietHours } from '../../../notification-policy.js';
import { loadQuietHours, NOTIFICATION_SETTINGS_EVENT } from '@/lib/systemNotifications';

const STORAGE_KEY = 'tora_sound';

const DEFAULTS: SoundSettings = {
	enabled: true,
	replyDone: true,
	needConfirm: true,
	error: true,
	send: false,
	kind: 'ding',
	volume: 0.6,
};

export function loadSoundSettings(): SoundSettings {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return { ...DEFAULTS };
		const p = JSON.parse(raw) as Partial<SoundSettings>;
		return {
			enabled: p.enabled !== false,
			replyDone: p.replyDone !== false,
			needConfirm: p.needConfirm !== false,
			error: p.error !== false,
			send: p.send === true,
			kind: SOUND_KINDS.includes(p.kind as SoundKind) ? (p.kind as SoundKind) : DEFAULTS.kind,
			volume: typeof p.volume === 'number' ? Math.min(1, Math.max(0, p.volume)) : DEFAULTS.volume,
		};
	} catch {
		return { ...DEFAULTS };
	}
}

export function saveSoundSettings(next: SoundSettings): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
		window.dispatchEvent(new Event(NOTIFICATION_SETTINGS_EVENT));
	} catch {
		// 配额/隐私模式等异常：提示音属于体验项，静默失败即可。
	}
}

// ---- 自定义音效（IndexedDB）----

export interface CustomSoundRecord {
	name: string;
	type: string;
	blob: Blob;
}

const DB_NAME = 'tora-sounds';
const DB_STORE = 'files';
const DB_KEY = 'custom';

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => {
			req.result.createObjectStore(DB_STORE);
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
	});
}

export async function saveCustomSound(file: File): Promise<void> {
	const db = await openDb();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction(DB_STORE, 'readwrite');
		tx.objectStore(DB_STORE).put({ name: file.name, type: file.type, blob: file }, DB_KEY);
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'));
	});
	db.close();
}

export async function clearCustomSound(): Promise<void> {
	const db = await openDb();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction(DB_STORE, 'readwrite');
		tx.objectStore(DB_STORE).delete(DB_KEY);
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error ?? new Error('indexedDB delete failed'));
	});
	db.close();
}

export async function getCustomSound(): Promise<CustomSoundRecord | null> {
	try {
		const db = await openDb();
		const rec = await new Promise<CustomSoundRecord | undefined>((resolve, reject) => {
			const tx = db.transaction(DB_STORE, 'readonly');
			const req = tx.objectStore(DB_STORE).get(DB_KEY);
			req.onsuccess = () => resolve(req.result as CustomSoundRecord | undefined);
			req.onerror = () => reject(req.error ?? new Error('indexedDB read failed'));
		});
		db.close();
		return rec ?? null;
	} catch {
		return null;
	}
}

// ---- 播放 ----
//
// 内置音效是 public/sounds/<kind>-<event>.ogg，由
// scripts/sounds/generate.mjs 离线合成（同一音色家族、同一调式、响度对齐）。
// 解码后的 AudioBuffer 按 URL 缓存，第二次起不再走网络和解码。

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
	if (!audioCtx) {
		const Ctor =
			window.AudioContext ??
			(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
		audioCtx = new Ctor();
	}
	return audioCtx;
}

export function builtinSoundUrl(kind: Exclude<SoundKind, 'custom'>, event: SoundEvent): string {
	return `${import.meta.env.BASE_URL}sounds/${kind}-${event}.ogg`;
}

const bufferCache = new Map<string, Promise<AudioBuffer>>();

function loadBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer> {
	let pending = bufferCache.get(url);
	if (!pending) {
		pending = fetch(url)
			.then((res) => {
				if (!res.ok) throw new Error(`sound ${res.status}`);
				return res.arrayBuffer();
			})
			.then((data) => ctx.decodeAudioData(data));
		// 失败不进缓存，下次还能重试（比如开发时文件还没生成）。
		pending.catch(() => bufferCache.delete(url));
		bufferCache.set(url, pending);
	}
	return pending;
}

// ---- 同一时刻只响一个 ----
//
// 正在响的音没结束前，新来的音只有优先级更高才会接管（旧音 10ms 内淡出，
// 不留爆音）；否则直接丢弃。需要你处理 > 出错 > 回复完成 > 发送。

const PRIORITY: Record<SoundEvent, number> = {
	send: 0,
	reply_done: 1,
	error: 2,
	need_confirm: 3,
};
const PREVIEW_PRIORITY = Number.POSITIVE_INFINITY;

interface Playing {
	priority: number;
	endsAt: number;
	stop: () => void;
}

let current: Playing | null = null;

function canStart(priority: number): boolean {
	if (!current || performance.now() >= current.endsAt) return true;
	if (priority <= current.priority && priority !== PREVIEW_PRIORITY) return false;
	current.stop();
	current = null;
	return true;
}

async function playBuiltin(
	kind: Exclude<SoundKind, 'custom'>,
	event: SoundEvent,
	volume: number,
	priority: number,
): Promise<void> {
	const ctx = getAudioContext();
	if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
	const buffer = await loadBuffer(ctx, builtinSoundUrl(kind, event));
	if (!canStart(priority)) return;

	const source = ctx.createBufferSource();
	const gain = ctx.createGain();
	source.buffer = buffer;
	gain.gain.value = volume;
	source.connect(gain);
	gain.connect(ctx.destination);

	const entry: Playing = {
		priority,
		endsAt: performance.now() + buffer.duration * 1000,
		stop() {
			const t = ctx.currentTime;
			gain.gain.cancelScheduledValues(t);
			gain.gain.setValueAtTime(gain.gain.value, t);
			gain.gain.linearRampToValueAtTime(0, t + 0.01);
			source.stop(t + 0.015);
		},
	};
	source.onended = () => {
		source.disconnect();
		gain.disconnect();
		if (current === entry) current = null;
	};
	current = entry;
	source.start();
}

async function playCustom(volume: number, priority: number): Promise<boolean> {
	const rec = await getCustomSound();
	if (!rec) return false;
	if (!canStart(priority)) return true;
	const url = URL.createObjectURL(rec.blob);
	const el = new Audio(url);
	el.volume = volume;
	const entry: Playing = {
		priority,
		// 时长要等元数据；在 ended 之前都算在响。
		endsAt: Number.POSITIVE_INFINITY,
		stop() {
			el.pause();
			finish();
		},
	};
	function finish() {
		URL.revokeObjectURL(url);
		if (current === entry) current = null;
	}
	el.addEventListener('ended', finish);
	el.addEventListener('error', finish);
	current = entry;
	try {
		await el.play();
	} catch (err) {
		finish();
		throw err;
	}
	return true;
}

async function play(s: SoundSettings, event: SoundEvent, priority: number): Promise<void> {
	// 音量 0 等同静音：不建节点、不占「正在响」的位置。
	if (s.volume <= 0) return;
	if (s.kind === 'custom') {
		if (await playCustom(s.volume, priority)) return;
		// 自定义文件不存在（没选成功/已被清）——回退内置「叮」。
	}
	await playBuiltin(s.kind === 'custom' ? 'ding' : s.kind, event, s.volume, priority);
}

const DEBOUNCE_MS = 1500;
const lastPlayedAt: Partial<Record<SoundEvent, number>> = {};

export function soundEventEnabled(s: SoundSettings, event: SoundEvent): boolean {
	if (event === 'reply_done') return s.replyDone;
	if (event === 'need_confirm') return s.needConfirm;
	if (event === 'error') return s.error;
	return s.send;
}

/**
 * 是否应该响：总开关、这个事件的开关、免打扰时段（时段内可保留“需要处理”）。
 * 免打扰时段和系统通知共用一份设置（lib/systemNotifications.ts）。
 */
export function shouldPlaySound(s: SoundSettings, event: SoundEvent, now: Date = new Date()): boolean {
	return s.enabled && soundEventEnabled(s, event) && passesQuietHours(event, loadQuietHours(), now);
}

/** 触发点入口：读配置、过事件开关、免打扰与防抖后播放。所有失败静默。 */
export function playNotificationSound(event: SoundEvent): void {
	const s = loadSoundSettings();
	if (!shouldPlaySound(s, event)) return;
	const now = Date.now();
	const last = lastPlayedAt[event];
	if (last !== undefined && now - last < DEBOUNCE_MS) return;
	lastPlayedAt[event] = now;
	void play(s, event, PRIORITY[event]).catch(() => undefined);
}

/** 设置里的试听：绕过开关与防抖，按当前设置直接播，并打断正在响的音。 */
export function previewSound(event: SoundEvent = 'reply_done'): void {
	void play(loadSoundSettings(), event, PREVIEW_PRIORITY).catch(() => undefined);
}
