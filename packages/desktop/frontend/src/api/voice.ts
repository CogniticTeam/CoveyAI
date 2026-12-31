// Breeze voices, which read replies aloud and nothing else: /tochat/voice/v1.
import i18n from '@/i18n';
import { getToken } from '@/utils/authStore';
import { cloudFetch } from '@/utils/modelSync';

const ROOT = '/tochat/voice/v1';

export type Voice = { id: string; name: string; gender: string | null };
export type VoiceCapabilities = {
	enabled: boolean;
	allowed?: boolean;
	/** All voices there are. Their names are the same in every language. */
	voices?: Voice[];
};
export type SpeechRequest = { voiceId: string; text: string; speed?: number };
export type Word = { index: number; word: string; start: number; end: number };

/** `code` decides what the page does; `message` is the service's own sentence, in Chinese or English. */
export class VoiceServiceError extends Error {
	readonly code: string;
	readonly status: number;
	constructor(code: string, status = 0, message = '') {
		super(message);
		this.code = code;
		this.status = status;
	}
}

type Options = RequestInit & { timeout?: number };
/** `timeout` limits the wait for the answer to begin; a long reply goes on being spoken after that. */
async function send(path: string, { timeout = 30_000, signal, ...init }: Options = {}): Promise<Response> {
	const token = getToken(), late = new AbortController(), timer = setTimeout(() => late.abort(), timeout);
	let response: Response;
	try {
		response = await cloudFetch(ROOT + path, {
			...init,
			headers: { 'accept-language': /^(?:en|zh)/.test(i18n.language) ? i18n.language : 'en-US', ...init.headers },
			signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal,
		});
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new VoiceServiceError('network');
	} finally { clearTimeout(timer); }
	// An answer for the account that was signed in before must not reach the next one.
	if (token !== getToken()) throw new DOMException('Account changed', 'AbortError');
	if (response.ok) return response;
	const body = await response.json().catch(() => null) as { code?: string; detail?: string } | null;
	throw new VoiceServiceError(body?.code ?? 'internal_error', response.status, body?.detail ?? '');
}
async function read<T>(path: string, options?: Options): Promise<T> {
	const response = await send(path, options);
	try { return await response.json() as T; }
	catch (error) {
		if (options?.signal?.aborted) throw error;
		throw new VoiceServiceError('network');
	}
}

export const voiceApi = {
	capabilities: async (signal?: AbortSignal): Promise<VoiceCapabilities> => {
		try { return await read<VoiceCapabilities>('/capabilities', { signal }); }
		catch (error) {
			// A service from before this feature.
			if (error instanceof VoiceServiceError && (error.status === 404 || error.status === 405)) return { enabled: false };
			throw error;
		}
	},
	sample: (id: string, signal?: AbortSignal) => send(`/voices/${encodeURIComponent(id)}/sample`, { signal }).then(response => response.blob()),
	timed: (request: SpeechRequest, signal?: AbortSignal) => send('/speech/timed', { method: 'POST', body: JSON.stringify(request), signal, timeout: 90_000 }),
};
