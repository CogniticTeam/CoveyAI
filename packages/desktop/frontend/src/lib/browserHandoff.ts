/**
 * Waiting for something the user finishes in the system browser: a passkey, or Google, Apple or GitHub.
 *
 * The browser page ends by opening covey://…?flow=…&code=…, which brings Covey back with a one-time return code. The
 * session is released only with that code, so a link forwarded to someone else cannot sign their account in here. If the
 * link does not open Covey, the user types the code the page shows.
 */
import { AuthFlowError } from './authFlow';

type Link = { flow: string; code: string | null };
type Bridge = { onPasskeyReturn?: (cb: (link: Link) => void) => () => void };
export const RETURN_CODE = /^[A-HJ-NP-Z2-9]{4}-?[A-HJ-NP-Z2-9]{4}$/;
export const formatReturnCode = (value: string) => {
	const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
	return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
};
const canceled = () => new DOMException('Canceled', 'AbortError');
export const openInBrowser = (url: string) => { window.open(url, '_blank', 'noopener'); };

/** Collects the return code for one flow, from the covey:// link or from the keyboard. */
export function returnCodeInbox(flowId: string) {
	let code: string | null = null, wake: (() => void) | null = null;
	const submit = (value: string) => { const next = formatReturnCode(value); if (!RETURN_CODE.test(next)) return; code = next; wake?.(); };
	const unsubscribe = (window as unknown as { toraWindow?: Bridge }).toraWindow?.onPasskeyReturn?.(link => {
		if (link.flow !== flowId) return;
		if (link.code) submit(link.code); else wake?.();
	});
	return {
		submit,
		close: () => unsubscribe?.(),
		/**
		 * Asks every two seconds, and at once when a code arrives, until `ask` gives a result.
		 * @param ask 'pending' and 'awaiting_code' keep waiting; AuthFlowError 'wrong_code' lets the user try again.
		 */
		async wait<T>({ ask, expiresAt, expired, signal, now = false, onAwaitingCode, onCodeRejected }: {
			ask: (code: string | null) => Promise<T | 'pending' | 'awaiting_code'>; expiresAt: number; expired: string; signal: AbortSignal; now?: boolean;
			onAwaitingCode?: () => void; onCodeRejected?: () => void;
		}): Promise<T> {
			let awaiting = false;
			for (let first = true; ; first = false) {
				if (!first || (!code && !now)) await new Promise<void>((resolve, reject) => {
					const abort = () => { window.clearTimeout(timer); wake = null; reject(canceled()); };
					const done = () => { window.clearTimeout(timer); signal.removeEventListener('abort', abort); wake = null; resolve(); };
					const timer = window.setTimeout(done, 2000);
					wake = done;
					if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
				});
				if (Date.now() >= expiresAt) throw new AuthFlowError(expired);
				const sent = code;
				let result: T | 'pending' | 'awaiting_code';
				try { result = await ask(sent); }
				catch (error) {
					if (error instanceof AuthFlowError && error.code === 'network') continue;
					if (error instanceof AuthFlowError && error.code === 'wrong_code') { if (code === sent) code = null; onCodeRejected?.(); continue; }
					throw error;
				}
				if (result === 'awaiting_code') { if (!awaiting) { awaiting = true; onAwaitingCode?.(); } }
				else if (result !== 'pending') return result as T;
			}
		},
	};
}
