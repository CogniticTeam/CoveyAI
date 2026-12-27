/**
 * Google, Apple and GitHub in a normal browser (server: tora-provider-signin.mjs). Desktop opens the system browser and
 * waits for it; the web chat goes to the provider in this tab and continues when the tab comes back.
 */
import { AuthFlowError, authRequest } from './authFlow';
import { openInBrowser, returnCodeInbox } from './browserHandoff';
import { takeSignInReturn } from './signInReturn';

export type WebProvider = 'google' | 'apple' | 'github';
/** A session, or a proof with which a new person finishes signing up. */
export type ProviderResult = { token: string } | { registration_token: string };
export type BrowserFlow = { url: string; submitCode: (code: string) => void };
type Start = { id: string; secret: string; url: string; expiresAt: number };
type Answer = { status?: 'pending' | 'awaiting_code'; token?: string; registration_token?: string };

const STARTED = 'covey-signin-started';
export type Available = Record<WebProvider, boolean>;
const KNOWN = 'covey-sign-in-providers';
const ALL: Available = { google: true, apple: true, github: true };
let asked: Promise<Available> | null = null;

/** What the server said last time, so that the form opens with the right buttons and nothing moves. */
export function knownProviders(): Available {
	try { return { ...ALL, ...JSON.parse(localStorage.getItem(KNOWN) ?? '{}') as Partial<Available> }; } catch { return ALL; }
}
/** What the server is set up for now. A way to sign in that would lead nowhere is not shown. */
export function providersInBrowser(): Promise<Available> {
	return asked ??= authRequest<Partial<Available>>('/auth/web/providers').then(value => {
		const now: Available = { google: value.google === true, apple: value.apple === true, github: value.github === true };
		try { localStorage.setItem(KNOWN, JSON.stringify(now)); } catch { /* asked again next time */ }
		return now;
	}).catch(error => { asked = null; throw error; });
}

const start = (provider: WebProvider, client: 'desktop' | 'web', language: string, signal: AbortSignal) => authRequest<Start>('/auth/web/start', { provider, client, language }, { signal });
const cancel = (flow: Pick<Start, 'id' | 'secret'>) => { void authRequest('/auth/web/cancel', { id: flow.id, secret: flow.secret }).catch(() => {}); };
async function finish(flow: Pick<Start, 'id' | 'secret'>, code: string | null, signal: AbortSignal) {
	const answer = await authRequest<Answer>('/auth/web/finish', { id: flow.id, secret: flow.secret, ...(code ? { code } : {}) }, { signal });
	if (answer.status === 'pending' || answer.status === 'awaiting_code') return answer.status;
	if (!answer.token && !answer.registration_token) throw new AuthFlowError('request_failed');
	return answer as ProviderResult;
}

/** Desktop: resolves once the browser has finished. */
export async function signInInBrowser({ provider, language, signal, onStarted, onAwaitingCode, onCodeRejected }: {
	provider: WebProvider; language: string; signal: AbortSignal; onStarted: (flow: BrowserFlow) => void; onAwaitingCode: () => void; onCodeRejected: () => void;
}): Promise<ProviderResult> {
	const flow = await start(provider, 'desktop', language, signal), inbox = returnCodeInbox(flow.id);
	try {
		onStarted({ url: flow.url, submitCode: inbox.submit });
		openInBrowser(flow.url);
		return await inbox.wait({ ask: code => finish(flow, code, signal), expiresAt: flow.expiresAt, expired: 'signin_expired', signal, onAwaitingCode, onCodeRejected });
	} catch (error) {
		cancel(flow);
		throw error;
	} finally { inbox.close(); }
}

/** Web: leaves for the provider. The secret stays in this tab; without it the answer is worth nothing. */
export async function leaveForProvider(provider: WebProvider, language: string, signal: AbortSignal) {
	const { id, secret, url } = await start(provider, 'web', language, signal);
	sessionStorage.setItem(STARTED, JSON.stringify({ id, secret, provider }));
	window.location.assign(url);
	// The page stays as it is until the browser has left it. Coming back with the Back button shows it again.
	await new Promise<never>((_resolve, reject) => {
		window.addEventListener('pageshow', event => { if (event.persisted) reject(new DOMException('Canceled', 'AbortError')); }, { once: true });
		signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')), { once: true });
	});
}

/** Web: the sign-in this tab started and has now come back from, or null. */
export function returningSignIn(): { provider: WebProvider; finish: (signal: AbortSignal) => Promise<ProviderResult> } | null {
	const back = takeSignInReturn();
	if (!back) return null;
	let started: { id: string; secret: string; provider: WebProvider } | null = null;
	try { started = JSON.parse(sessionStorage.getItem(STARTED) ?? 'null'); sessionStorage.removeItem(STARTED); } catch { /* storage unavailable */ }
	// Not started here: an answer meant for another tab or another person.
	if (!started || started.id !== back.flow) return null;
	const flow = started;
	return {
		provider: flow.provider,
		async finish(signal) {
			const result = await finish(flow, back.code, signal);
			if (typeof result === 'string') throw new AuthFlowError('signin_failed');
			return result;
		},
	};
}
