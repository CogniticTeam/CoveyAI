// Keeps the plan and Credits shown on Desktop in step with the account service, so a plan bought
// or Credits spent on iOS show here at once. Two signals drive it:
//   - 'tora-subscription-changed': the plan or its limits may have changed (purchase, renewal,
//     expiry, refund, gift). Reloads the model list and both quota reads.
//   - 'tora-quota-changed': Credits were spent or a window was reset. Reloads only the quota reads.
// The service announces both over the account events socket; the triggers below cover a missed
// event (socket down, older server): window focus, opening the quota pages, /auth/me reporting a
// different plan, and a 10-second re-read only while the official model is blocked.

export const SUBSCRIPTION_CHANGED = 'tora-subscription-changed';
export const QUOTA_CHANGED = 'tora-quota-changed';

/** The shortest gap between two refreshes that were not announced by the service. */
export const LOCAL_REFRESH_GAP_MS = 3000;

/** How often a composer that the plan or Credits block re-reads the quota. */
export const BLOCKED_QUOTA_REFRESH_MS = 10000;

let lastLocalRefresh = 0;

/** Announce a server-confirmed change: always delivered. */
export function announceAccountChange(kind: 'subscription' | 'quota'): void {
	window.dispatchEvent(new Event(kind === 'subscription' ? SUBSCRIPTION_CHANGED : QUOTA_CHANGED));
}

/**
 * Ask for fresh quota after something that may follow a change elsewhere (window focus, opening the
 * plan pages, a blocked send). Throttled so focus bursts do not multiply requests.
 */
export function requestQuotaRefresh(now = Date.now()): boolean {
	if (now - lastLocalRefresh < LOCAL_REFRESH_GAP_MS) return false;
	lastLocalRefresh = now;
	window.dispatchEvent(new Event(QUOTA_CHANGED));
	return true;
}

export type EntitlementSnapshot = {
	accountKey: string;
	planId: string | null;
	source: string | null;
	expiresAt: string | null;
};

/**
 * Whether /auth/me reports a different entitlement for the same account than the last read.
 * The first read of an account is not a change: the quota pages load it themselves.
 */
export function entitlementChanged(previous: EntitlementSnapshot | null, next: EntitlementSnapshot | null): boolean {
	if (!previous || !next || previous.accountKey !== next.accountKey) return false;
	return previous.planId !== next.planId || previous.source !== next.source || previous.expiresAt !== next.expiresAt;
}

/** Account event types from the service that change what the quota pages show. */
export function accountEventChange(type: unknown): 'subscription' | 'quota' | null {
	if (type === 'subscription-changed') return 'subscription';
	if (type === 'quota-changed') return 'quota';
	return null;
}

/** For tests: forget the last local refresh. */
export function resetQuotaRefreshThrottle(): void {
	lastLocalRefresh = 0;
}
