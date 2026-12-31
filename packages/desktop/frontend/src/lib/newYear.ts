// The turn of 2026 to 2027: a countdown on 31 December and one greeting until 3 January, both by the person's own local time.
// Afterwards nothing here asks, counts or shows anything.
import { useSyncExternalStore } from 'react';

import { UI_CHECKPOINT_EVENT } from '@/lib/uiCheckpoint';
import { getEmail, getUsername } from '@/utils/authStore';
import { cloudApi } from '@/utils/modelSync';

export type NewYearPhase = 'waiting' | 'countdown' | 'greeting' | 'over';
export type NewYearState = { phase: NewYearPhase; /** Whole seconds until midnight, during the countdown. */ left: number };

/** What `now` means where the person is: every boundary is a local midnight. */
export function newYearAt(now: number): NewYearState {
	const midnight = new Date(2027, 0, 1).getTime();
	if (now < new Date(2026, 11, 31).getTime()) return { phase: 'waiting', left: 0 };
	if (now < midnight) return { phase: 'countdown', left: Math.ceil((midnight - now) / 1000) };
	return { phase: now < new Date(2027, 0, 4).getTime() ? 'greeting' : 'over', left: 0 };
}
/** 7:05:09, and 05:09 in the last hour. Read from left to right in every language. */
export function countdownText(left: number): string {
	const two = (value: number) => String(value).padStart(2, '0'), hours = Math.floor(left / 3600);
	return `${hours ? hours + ':' : ''}${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
}

// ---- The real time, and the switch. The service's answer corrects a wrong device clock; without one the device's counts. ----

const OFF = 'covey.newYear.2027.off', AGAIN = 10 * 60_000, NEAR = 1500;
let offset = 0, askedAt = 0, answered = false, off = false;
export const correctedNow = () => Date.now() + offset;

async function ask() {
	askedAt = Date.now();
	try {
		const sent = Date.now();
		const response = await fetch(`${cloudApi()}/mobile/content?platform=season`, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
		const answer = response.ok ? await response.json() as { now?: unknown; newYear2027?: unknown } : null, received = Date.now();
		if (typeof answer?.now === 'number' && Number.isFinite(answer.now)) {
			const difference = answer.now - (sent + received) / 2;
			// A clock that is right keeps its own seconds, so that both agree to the eye.
			offset = Math.abs(difference) < NEAR + (received - sent) / 2 ? 0 : difference;
		}
		if (typeof answer?.newYear2027 === 'boolean') {
			off = !answer.newYear2027;
			try { if (off) localStorage.setItem(OFF, '1'); else localStorage.removeItem(OFF); } catch { /* Asked again at the next start. */ }
		}
	} catch { /* Offline, or a service from before this. */ }
	answered = true;
	tick();
}

// ---- One clock for the page. ----

const IDLE: NewYearState = { phase: 'waiting', left: 0 };
const listeners = new Set<() => void>();
let state = IDLE, timer: ReturnType<typeof setTimeout> | undefined, started = false;
function tick() {
	clearTimeout(timer);
	const now = correctedNow(), real = newYearAt(now), next = off || !answered ? IDLE : real;
	if (next.phase !== state.phase || next.left !== state.left) { state = next; for (const listener of listeners) listener(); }
	if (real.phase === 'over') return;
	if (Date.now() - askedAt > AGAIN && document.visibilityState === 'visible') void ask();
	// Just after the second turns; outside the countdown a minute is enough, and a wake from sleep comes with a focus.
	const wait = real.phase === 'countdown' ? (new Date(2027, 0, 1).getTime() - now) % 1000
		: real.phase === 'waiting' ? new Date(2026, 11, 31).getTime() - now : 60_000;
	timer = setTimeout(tick, Math.min(wait + 5, 60_000));
}
function start() {
	if (started) return;
	started = true;
	// Long over by any clock: no request and no timer, for good.
	if (Date.now() > Date.UTC(2027, 0, 10)) return;
	try { off = localStorage.getItem(OFF) === '1'; } catch { /* Asked now. */ }
	const back = () => { if (document.visibilityState === 'visible') tick(); };
	window.addEventListener('focus', back);
	document.addEventListener('visibilitychange', back);
	window.addEventListener('online', () => void ask());
	void ask();
}
function subscribe(listener: () => void) {
	start();
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
export const useNewYear = () => useSyncExternalStore(subscribe, () => state);

// ---- Once per account on this device. ----

const key = (name: string) => `covey.newYear.2027.${name}:${getEmail() || getUsername() || ''}`;
export function remembered(name: 'seen' | 'hidden'): boolean {
	try { return localStorage.getItem(key(name)) === '1'; } catch { return false; }
}
export function remember(name: 'seen' | 'hidden') {
	try { localStorage.setItem(key(name), '1'); } catch { /* Once per start then. */ }
	window.dispatchEvent(new Event(CHANGED));
}
const CHANGED = 'covey:new-year';
export function onRemembered(listener: () => void) {
	window.addEventListener(CHANGED, listener);
	window.addEventListener('storage', listener);
	return () => { window.removeEventListener(CHANGED, listener); window.removeEventListener('storage', listener); };
}
/** From the row in the sidebar: the greeting once more. */
export const REPLAY = 'covey:new-year-replay';
export const replayNewYear = () => void window.dispatchEvent(new Event(REPLAY));

/** Whether nothing on the page would be disturbed: the window in use, no open dialog or menu, nobody working in a page or a
 *  terminal, and a composer that neither answers, records nor uploads. */
export function pageIsCalm(): boolean {
	if (document.visibilityState !== 'visible' || !document.hasFocus()) return false;
	if (document.querySelector('dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-slot="popover-content"][data-state="open"]')) return false;
	if (document.activeElement?.matches('webview,iframe,.xterm *')) return false;
	if ([...document.querySelectorAll('audio,video')].some(media => !(media as HTMLMediaElement).paused)) return false;
	let busy = false;
	window.dispatchEvent(new CustomEvent(UI_CHECKPOINT_EVENT, { detail: { save: () => {}, deny: () => { busy = true; } } }));
	return !busy;
}
