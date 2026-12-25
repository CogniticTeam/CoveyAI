// 提示音：设置、自定义音效，以及界面触发提示音的唯一入口 playNotificationSound。
//
// - 什么时候响（合并、去重、优先级）在 soundQueue.ts，怎么发声在 soundPlayer.ts。
// - 内置音效是仓库里的小体积 Ogg Opus（public/sounds），由
//   scripts/sounds/generate.mjs 离线合成，原创、可重复生成。三种「音效」是三种
//   音色（ding = 水晶杯，默认；crisp = 钟琴；soft = 水滴；键名沿用旧版本存下的值），每种都有同一套提示：回复完成、
//   需要你处理、出错、发送，靠走向、节奏和音高区分。
// - 自定义音效存 IndexedDB（Blob）：音频文件对 localStorage 的 5MB 配额太大。
// - 开关、音量、音效种类存 localStorage 的 ``tora_sound``，读取失败一律回默认值。

import { passesQuietHours } from '../../../notification-policy.js';
import { playBlob, playFile, soundDelay } from '@/lib/soundPlayer';
import { createSoundQueue, type SoundEvent, type Voice } from '@/lib/soundQueue';
import { loadQuietHours, NOTIFICATION_SETTINGS_EVENT } from '@/lib/systemNotifications';

export type { SoundEvent };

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

const STORAGE_KEY = 'tora_sound';

const DEFAULT_KIND = 'ding';

const DEFAULTS: SoundSettings = {
	enabled: true,
	replyDone: true,
	needConfirm: true,
	error: true,
	send: false,
	kind: DEFAULT_KIND,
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

// ---- 触发 ----

export function builtinSoundUrl(kind: Exclude<SoundKind, 'custom'>, event: SoundEvent): string {
	return `${import.meta.env.BASE_URL}sounds/${kind}-${event}.ogg`;
}

export function soundEventEnabled(s: SoundSettings, event: SoundEvent): boolean {
	if (event === 'reply_done') return s.replyDone;
	if (event === 'need_confirm') return s.needConfirm;
	if (event === 'error') return s.error;
	return s.send;
}

/**
 * 是否应该响：总开关、这个事件的开关、音量、免打扰时段（时段内可保留“需要处理”）。
 * 免打扰时段和系统通知共用一份设置（lib/systemNotifications.ts）。
 */
export function shouldPlaySound(s: SoundSettings, event: SoundEvent, now: Date = new Date()): boolean {
	return s.enabled && s.volume > 0 && soundEventEnabled(s, event) && passesQuietHours(event, loadQuietHours(), now);
}

async function start(event: SoundEvent, preview: boolean): Promise<Voice | null> {
	const s = loadSoundSettings();
	if (preview ? s.volume <= 0 : !shouldPlaySound(s, event)) return null;
	if (s.kind === 'custom') {
		const custom = await getCustomSound();
		if (custom) return playBlob(custom.blob, s.volume);
		// 自定义文件不存在（没选成功或已被清掉）：用默认的内置音效。
	}
	const kind = s.kind === 'custom' ? DEFAULT_KIND : s.kind;
	return playFile(kind, builtinSoundUrl(kind, event), s.volume);
}

const queue = createSoundQueue({
	start,
	now: () => performance.now(),
	delay: soundDelay,
});

/** 触发点入口。关掉的事件不进队列，免得挤掉该响的；所有失败静默。 */
export function playNotificationSound(event: SoundEvent): void {
	if (shouldPlaySound(loadSoundSettings(), event)) queue.push(event);
}

/** 设置里的试听：绕过开关，按当前音效和音量立刻播放。 */
export function previewSound(event: SoundEvent = 'reply_done'): void {
	queue.preview(event);
}
