import { useEffect, useSyncExternalStore } from 'react';

import { getToken } from '@/utils/authStore';
import { cloudFetch } from '@/utils/modelSync';

// Whether Covey may be used where this device is, and whether the account has to pass the age reminder. The account service
// answers by address and account; without an answer everything stays as it was, so being offline closes nothing.
//
// A region found closed while Covey is in use (an earlier answer of this run said it was open) comes with a reminder first.
// It then stays closed until Covey is opened again, as the reminder says. The reminder is kept until it was read to the end:
// it is there again after a restart, unless the device is in a supported region by then.
const EVERY = 5 * 60_000, AGAIN = 60_000, PENDING = 'covey.reminder.region';
/** `age`: the age reminder is open. `held`: the account waits for its age check, and nothing can be sent until then. */
type Access = { closed: boolean; reminder: string | null; age: boolean; held: boolean };
let access: Access = { closed: false, reminder: null, age: false, held: false };
let askedAt = 0, turn = 0, started = false, ageLater = false;
/** The account for which this run has seen an open region; undefined before that. */
let openFor: string | null | undefined;
/** The account for which the region was found closed during use. */
let heldFor: string | null | undefined;
const listeners = new Set<() => void>();

const pending = { get: () => { try { return localStorage.getItem(PENDING); } catch { return null; } }, set: (region: string | null) => { try { if (region) localStorage.setItem(PENDING, region); else localStorage.removeItem(PENDING); } catch { /* private mode: this run only */ } } };
const change = (next: Partial<Access>) => {
	if (Object.entries(next).every(([key, value]) => access[key as keyof Access] === value)) return;
	access = { ...access, ...next };
	for (const listener of listeners) listener();
};

async function ask() {
	const mine = ++turn, token = getToken();
	askedAt = Date.now();
	try {
		const response = await cloudFetch('/mobile/region-access', { signal: AbortSignal.timeout(8000) });
		const answer = response.ok ? await response.json() : null;
		if (mine !== turn || token !== getToken() || typeof answer?.restricted !== 'boolean') return;
		change({ age: answer.ageCheck === true && !ageLater, held: answer.ageHold === true });
		if (!answer.restricted) {
			if (heldFor !== undefined && heldFor === token) return;
			openFor = token; heldFor = undefined;
			pending.set(null);
			change({ closed: false, reminder: null });
			return;
		}
		if (access.closed) return;
		const region = typeof answer.region === 'string' && /^[A-Z]{2}$/.test(answer.region) ? answer.region : 'CN';
		const inUse = openFor !== undefined && openFor === token;
		if (inUse) { heldFor = token; pending.set(region); }
		change({ closed: true, reminder: inUse || pending.get() ? region : null });
	} catch { /* no answer */ }
}

function start() {
	if (started) return;
	started = true;
	void ask();
	setInterval(() => { if (document.visibilityState === 'visible') void ask(); }, EVERY);
	// Another account may be one that goes on.
	window.addEventListener('tora-auth-changed', () => { ageLater = false; void ask(); });
	window.addEventListener('online', () => void ask());
	window.addEventListener('covey-account-changed', () => void ask());
	const back = () => { if (document.visibilityState === 'visible') askRegionAgain(); };
	window.addEventListener('focus', back);
	document.addEventListener('visibilitychange', back);
}

/** After something that may have to do with it: coming back to the window, a message that failed. */
export function askRegionAgain() { if (started && Date.now() - askedAt >= AGAIN) void ask(); }
export function regionReminderRead() { pending.set(null); change({ reminder: null }); }
export function ageReminderDone(settled: boolean) { ageLater = !settled || access.held; change({ age: false }); if (settled) void ask(); }
/** From the composer of an account on hold. */
export function openAgeReminder() { ageLater = false; change({ age: true }); }

const subscribe = (listener: () => void) => { start(); listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAccess = () => useSyncExternalStore(subscribe, () => access);
export const useRegionClosed = () => useAccess().closed;
export const useAgeHeld = () => useAccess().held;
export function useAskRegionAfter(error: unknown) { useEffect(() => { if (error) askRegionAgain(); }, [error]); }
