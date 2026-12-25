// Smart input: ghost-text completion and next-message prediction for the composer.
//
// The only user setting is the on/off switch in lib/smartCompletion.ts (Settings → General). Everything else is internal:
// 350 ms pause before asking, prediction right after a finished reply, Tab hint shown,
// official model first and the conversation's own custom model as fallback (core decides).
// No imports here, so the engine runs under node:test as plain transpiled TypeScript.

export const SMART_INPUT_DELAY_MS = 350;
export const SMART_INPUT_CACHE_MS = 2 * 60_000;
const CACHE_LIMIT = 100;
/** Fewer visible characters than this is not enough to guess from. */
const MIN_DRAFT_CHARS = 2;

export type SuggestMode = 'chat' | 'work' | 'code';
export interface SuggestTurn { role: 'user' | 'assistant'; text: string; tools?: string[]; status?: 'error' }
export interface SuggestModelRef { credential_id?: string; model: string; type?: string }
export interface SuggestRequest { draft: string; turns: SuggestTurn[]; mode: SuggestMode; project?: string; model?: SuggestModelRef }
/** What the composer asks for on every change. `build` runs only when a request is really sent. */
export interface SuggestInput {
	/** Conversation the composer belongs to; a change clears everything at once. */
	scope: string;
	/** Changes when the conversation gains a message, so old suggestions stop matching. */
	contextKey: string;
	draft: string;
	/** False while composing with an IME, with the caret away from the end, when off, etc. */
	eligible: boolean;
	build: () => SuggestRequest;
}
export type SuggestFetcher = (request: SuggestRequest, signal: AbortSignal) => Promise<string>;
export interface Suggestion { draft: string; text: string }

const visibleLength = (text: string) => text.replace(/\s/g, '').length;

/**
 * Debounced, cancellable suggestion source for one composer.
 * - waits `delayMs` after the last change, then asks once; a newer change aborts the older request
 * - a result for an older draft or context is dropped, never shown over newer text
 * - typing the suggestion's next characters keeps the rest without asking again
 * - the same draft in the same context is answered from a short cache (empty answers too)
 * - Esc hides the suggestion until the draft or the context changes
 */
interface EngineOptions {
	fetcher: SuggestFetcher;
	onChange: (suggestion: Suggestion | null) => void;
	delayMs?: number;
	cacheMs?: number;
	now?: () => number;
}

export class SuggestionEngine {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private controller: AbortController | null = null;
	private seq = 0;
	private current: (Suggestion & { contextKey: string }) | null = null;
	private dismissedKey: string | null = null;
	private scope: string | null = null;
	private cache = new Map<string, { text: string; at: number }>();
	private disposed = false;
	/** Requests actually sent; tests read it to prove there are no duplicates. */
	requests = 0;

	private readonly options: EngineOptions;
	constructor(options: EngineOptions) { this.options = options; }

	private now() { return this.options.now?.() ?? Date.now(); }
	private emit(next: Suggestion | null) { if (!this.disposed) this.options.onChange(next); }
	private cancel() {
		if (this.timer) { clearTimeout(this.timer); this.timer = null; }
		if (this.controller) { this.controller.abort(); this.controller = null; }
		this.seq += 1;
	}
	private show(contextKey: string, draft: string, text: string) {
		this.current = text ? { contextKey, draft, text } : null;
		this.emit(this.current ? { draft, text } : null);
	}
	private hide() {
		if (!this.current) return;
		this.current = null;
		this.emit(null);
	}

	update(input: SuggestInput) {
		if (this.disposed) return;
		if (this.scope !== input.scope) {
			this.scope = input.scope;
			this.cancel();
			this.dismissedKey = null;
			this.hide();
		}
		const key = `${input.scope}\u0000${input.contextKey}\u0000${input.draft}`;
		if (!input.eligible || (input.draft && visibleLength(input.draft) < MIN_DRAFT_CHARS)) {
			this.cancel();
			this.hide();
			return;
		}
		if (this.dismissedKey === key) return;
		this.dismissedKey = null;
		const current = this.current;
		if (current && current.contextKey === input.contextKey && current.draft === input.draft) return;
		// Typing through the suggestion: keep the part that is still ahead.
		if (current && current.contextKey === input.contextKey && input.draft.startsWith(current.draft)) {
			const full = current.draft + current.text;
			if (full.startsWith(input.draft) && full.length > input.draft.length) {
				this.cancel();
				const rest = full.slice(input.draft.length);
				this.cache.set(key, { text: rest, at: this.now() });
				this.show(input.contextKey, input.draft, rest);
				return;
			}
		}
		this.cancel();
		const cached = this.cache.get(key);
		if (cached && this.now() - cached.at < (this.options.cacheMs ?? SMART_INPUT_CACHE_MS)) {
			this.show(input.contextKey, input.draft, cached.text);
			return;
		}
		this.hide();
		const seq = this.seq;
		this.timer = setTimeout(() => {
			this.timer = null;
			if (seq !== this.seq) return;
			const controller = new AbortController();
			this.controller = controller;
			this.requests += 1;
			let request: SuggestRequest;
			try { request = input.build(); } catch { this.controller = null; return; }
			this.options.fetcher(request, controller.signal).then(text => {
				if (seq !== this.seq || controller.signal.aborted) return;
				this.controller = null;
				this.remember(key, text);
				this.show(input.contextKey, input.draft, text);
			}, () => {
				// Network errors, timeouts and unavailable models stay silent.
				if (seq === this.seq) this.controller = null;
			});
		}, this.options.delayMs ?? SMART_INPUT_DELAY_MS);
	}

	private remember(key: string, text: string) {
		this.cache.delete(key);
		this.cache.set(key, { text, at: this.now() });
		while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value as string);
	}

	/** Esc: hide this suggestion and do not ask again for the same draft. */
	dismiss(input: Pick<SuggestInput, 'scope' | 'contextKey' | 'draft'>) {
		this.cancel();
		this.dismissedKey = `${input.scope}\u0000${input.contextKey}\u0000${input.draft}`;
		this.hide();
	}

	/** Stops everything at once: the feature was turned off, the conversation changed, a message was sent. */
	clear() {
		this.cancel();
		this.hide();
	}

	dispose() {
		this.clear();
		this.disposed = true;
	}

	get busy() { return !!this.timer || !!this.controller; }
}

/** Text of a message's text blocks. */
function messageText(content: Array<{ type: string; text?: string }>): string {
	return content.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text as string).join('\n').trim();
}

/**
 * The last few turns, as plain text plus the tools the AI used, for the suggestion prompt.
 * Images, files, tool output and thinking are left out on purpose.
 */
export function suggestTurns(messages: Array<{ role: string; content: Array<{ type: string; text?: string; name?: string }>; finished_reason?: string | null }>, limit = 6): SuggestTurn[] {
	const turns: SuggestTurn[] = [];
	for (const message of messages.slice(-limit * 2)) {
		if (message.role !== 'user' && message.role !== 'assistant') continue;
		const text = messageText(message.content);
		const tools = message.role === 'assistant'
			? [...new Set(message.content.filter(block => block.type === 'tool_call' && typeof block.name === 'string').map(block => block.name as string))]
			: [];
		if (!text && !tools.length) continue;
		turns.push({
			role: message.role,
			text: text || '(只调用了工具)',
			...(tools.length ? { tools } : {}),
			...(message.role === 'assistant' && message.finished_reason === 'error' ? { status: 'error' as const } : {}),
		});
	}
	return turns.slice(-limit);
}
