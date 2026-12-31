// Reading replies aloud. Covey's own voice (the account's speech service, the same one as iOS) is the usual one; a Breeze
// voice is used when the person chose one. Only one thing is read at a time.
import { agreedTo, readingSettings } from './local';
import { LivePlayer } from './sound';
import { speak } from './speak';
import { SpokenWords } from './words';
import { MASK, maskSecrets } from '../../../../../core/src/secret-text.js';
import { VoiceServiceError, type Word } from '@/api/voice';
import { cloudFetch } from '@/utils/modelSync';

type Playback = { id: string; state: 'loading' | 'playing' } | null;
let playback: Playback = null;
let stopCurrent: (() => void) | null = null;
const listeners = new Set<() => void>();
const setPlayback = (next: Playback) => { if (playback?.id === next?.id && playback?.state === next?.state) return; playback = next; listeners.forEach(listener => listener()); };
export const subscribePlayback = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const currentPlayback = () => playback;

export function stopReadAloud() {
	const stop = stopCurrent;
	stopCurrent = null;
	stop?.();
	setPlayback(null);
}

/** Markdown read literally sounds wrong ("asterisk asterisk"); keep the words only. */
function speakable(markdown: string): string {
	return markdown
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]*)`/g, '$1')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
		.replace(/[*_~|]+/g, '')
		.replace(/\n{2,}/g, '\n')
		.trim();
}
/** What may be said aloud: words only, and never a secret, whatever the message currently shows. */
const plain = (markdown: string) => speakable(maskSecrets(markdown, { mask: () => MASK }).replaceAll(MASK, ' '));

function speakWithSystemVoice(id: string, text: string) {
	if (!('speechSynthesis' in window)) throw new Error('speech unavailable');
	const utterance = new SpeechSynthesisUtterance(text);
	utterance.lang = /[一-鿿]/.test(text) ? 'zh-CN' : document.documentElement.lang || 'en-US';
	utterance.onend = utterance.onerror = () => { if (playback?.id === id) { stopCurrent = null; setPlayback(null); } };
	stopCurrent = () => window.speechSynthesis.cancel();
	window.speechSynthesis.cancel();
	window.speechSynthesis.speak(utterance);
	setPlayback({ id, state: 'playing' });
}

async function readWithCovey(id: string, text: string) {
	const controller = new AbortController();
	stopCurrent = () => controller.abort();
	setPlayback({ id, state: 'loading' });
	try {
		const response = await cloudFetch('/tochat/audio/speech', { method: 'POST', body: JSON.stringify({ text }), signal: controller.signal });
		if (!response.ok) throw new Error(`speech ${response.status}`);
		const url = URL.createObjectURL(await response.blob());
		if (controller.signal.aborted) { URL.revokeObjectURL(url); return; }
		const audio = new Audio(url);
		const finish = () => { URL.revokeObjectURL(url); if (playback?.id === id) { stopCurrent = null; setPlayback(null); } };
		audio.onended = finish;
		audio.onerror = finish;
		stopCurrent = () => { audio.pause(); URL.revokeObjectURL(url); };
		await audio.play();
		setPlayback({ id, state: 'playing' });
	} catch (error) {
		if (controller.signal.aborted) return;
		// The account voice is optional; the system voice keeps the button useful offline.
		try { speakWithSystemVoice(id, text); }
		catch { setPlayback(null); throw error; }
	}
}

/** One reply read with a Breeze voice. Text can be added while it is being spoken. */
class Reader {
	private controller = new AbortController();
	private player = new LivePlayer();
	private queue: string[] = [];
	private ended = false;
	private wake: (() => void) | null = null;
	private marks: SpokenWords | null = null;
	private frame = 0;
	readonly spoken: Promise<void>;
	heard = false;
	private id: string;

	constructor(id: string, root: HTMLElement | null) {
		this.id = id;
		if (root) this.marks = new SpokenWords(root);
		this.spoken = this.run();
	}
	add(text: string) { if (text.trim()) { this.queue.push(text); this.wake?.(); } }
	end() { this.ended = true; this.wake?.(); }
	stop() {
		this.controller.abort(new DOMException('Stopped', 'AbortError'));
		this.wake?.();
		this.player.stop();
		cancelAnimationFrame(this.frame);
		this.marks?.clear();
	}
	private follow = () => {
		this.marks?.show(this.player.time);
		this.frame = requestAnimationFrame(this.follow);
	};
	private async run() {
		const { signal } = this.controller, { voice, speed } = readingSettings();
		let offset = 0, index = 0;
		if (this.marks) this.frame = requestAnimationFrame(this.follow);
		try {
			for (;;) {
				if (signal.aborted) return;
				const text = this.queue.splice(0).join('');
				if (!text) {
					if (this.ended) break;
					await new Promise<void>(done => { this.wake = done; });
					this.wake = null;
					continue;
				}
				let length = 0, most = 0;
				this.marks?.scan();
				await speak({ voiceId: voice!.id, text, speed }, {
					signal,
					audio: samples => { this.heard = true; length += samples.byteLength / 48_000; this.player.push(samples); if (playback?.id === this.id) setPlayback({ id: this.id, state: 'playing' }); },
					words: (words: Word[]) => { most = words.length; this.marks?.match(words.map(word => ({ ...word, index: word.index + index, start: word.start + offset, end: word.end + offset }))); },
				});
				offset += length; index += most;
			}
			await this.player.drain();
		} finally {
			this.player.stop();
			cancelAnimationFrame(this.frame);
			this.marks?.clear();
		}
	}
}
/** Whether replies are read with a Breeze voice. */
export const readsWithBreeze = () => !!readingSettings().voice && agreedTo('breeze');

function begin(id: string, root: HTMLElement | null): Reader {
	stopReadAloud();
	const reader = new Reader(id, root);
	stopCurrent = () => reader.stop();
	setPlayback({ id, state: 'loading' });
	return reader;
}
const over = (id: string) => { if (playback?.id === id) { stopCurrent = null; setPlayback(null); } };

/** `onFallback` runs when the chosen voice could not be used and Covey's own voice reads instead. */
export async function startReadAloud(id: string, markdown: string, root: HTMLElement | null, onFallback: (error: VoiceServiceError) => void) {
	stopReadAloud();
	const text = [...plain(markdown)].slice(0, 10_000).join('');
	if (!text) return;
	if (!readsWithBreeze()) { await readWithCovey(id, text); return; }
	const reader = begin(id, root);
	reader.add(text);
	reader.end();
	try { await reader.spoken; over(id); }
	catch (error) {
		if (playback?.id !== id || error instanceof DOMException) return;
		over(id);
		// What was heard already is not started again from the top.
		if (reader.heard) throw error;
		onFallback(error instanceof VoiceServiceError ? error : new VoiceServiceError('internal_error'));
		await readWithCovey(id, text);
	}
}

/** The part of a growing reply that will not change any more: whole sentences outside an unfinished code block. */
export function settled(markdown: string): number {
	let limit = markdown.length;
	const fences = [...markdown.matchAll(/^\s{0,3}```/gm)];
	if (fences.length % 2) limit = fences.at(-1)!.index;
	let end = 0;
	for (const match of markdown.slice(0, limit).matchAll(/[。！？!?…]["'”’」』）)]*|\.(?=\s)|\n/g)) end = match.index + match[0].length;
	return end;
}

/** Reads a reply while it is being written. */
export class LiveReading {
	private reader: Reader | null = null;
	private done = 0;
	private id: string;
	private root: () => HTMLElement | null;
	private onError: (error: unknown) => void;
	private stopped = false;

	constructor(id: string, root: () => HTMLElement | null, onError: (error: unknown) => void) { this.id = id; this.root = root; this.onError = onError; }
	/** `finished` once the whole reply is there. */
	update(markdown: string, finished: boolean) {
		if (this.stopped) return;
		const end = finished ? markdown.length : settled(markdown);
		// The first piece is worth a request of its own; later ones are gathered while the one before is spoken.
		if (end - this.done >= (this.reader ? 60 : 12) || finished && end > this.done) {
			const text = plain(markdown.slice(this.done, end));
			this.done = end;
			if (text) { this.reader ??= this.start(); this.reader.add(text + '\n'); }
		}
		if (finished) { this.reader?.end(); this.stopped = true; }
	}
	private start(): Reader {
		const reader = begin(this.id, this.root());
		void reader.spoken.then(() => over(this.id), error => {
			this.stopped = true;
			if (playback?.id !== this.id || error instanceof DOMException) return;
			over(this.id);
			this.onError(error);
		});
		return reader;
	}
	/** The person pressed stop, or left the chat. */
	cancel() { this.stopped = true; if (this.reader && playback?.id === this.id) stopReadAloud(); }
	get active() { return !!this.reader && playback?.id === this.id; }
}
