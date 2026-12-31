import { fromBase64 } from './sound';
import { voiceApi, VoiceServiceError, type SpeechRequest, type Word } from '@/api/voice';

export type Spoken = { audio: (samples: Uint8Array<ArrayBuffer>) => void; words?: (words: Word[]) => void; signal: AbortSignal };

/** Reads one text aloud as it is made. An answer that breaks off is an error, never a short success. */
export async function speak(request: SpeechRequest, { audio, words, signal }: Spoken): Promise<void> {
	const response = await voiceApi.timed(request, signal), reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
	const known = new Map<number, Word>();
	let rest = '', done = false;
	const take = (line: string) => {
		if (!line.trim()) return;
		const part = JSON.parse(line) as { audio?: string; words?: Word[]; done?: boolean };
		if (part.done) { done = true; return; }
		if (part.audio) audio(fromBase64(part.audio));
		if (!part.words?.length) return;
		// The same word can come in several parts: it lasts from the first start to the last end.
		for (const word of part.words) {
			const before = known.get(word.index);
			known.set(word.index, before ? { ...word, start: Math.min(before.start, word.start), end: Math.max(before.end, word.end) } : word);
		}
		words?.([...known.values()].sort((a, b) => a.index - b.index));
	};
	try {
		for (;;) {
			const part = await reader.read();
			if (part.done) break;
			const lines = (rest + part.value).split('\n');
			rest = lines.pop() ?? '';
			lines.forEach(take);
		}
		take(rest);
	} catch (error) {
		if (signal.aborted) throw signal.reason;
		throw error instanceof VoiceServiceError ? error : new VoiceServiceError('network');
	} finally { reader.cancel().catch(() => { /* Already closed. */ }); }
	if (!done) throw new VoiceServiceError('network');
}
