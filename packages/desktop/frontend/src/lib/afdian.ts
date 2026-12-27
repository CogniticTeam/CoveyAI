// Plans bought with yuan through Afdian. The service holds the prices, ties an order to the account and
// confirms the payment; this file only asks. iOS has nothing of this: plans there are bought in the App Store.
import { pendingPaymentKey } from '@/lib/paymentPage';
import { cloudFetch } from '@/utils/modelSync';

export type AfdianPlan = { id: string; name: string; price: string; blocked: string | null };
/** A subscription bought in the App Store. `inactive`: the plan bought through Afdian comes first. */
export type AppStorePlan = { planId: string; plan: string; expiresAt: number; inactive: boolean };
export type AfdianOffers = { enabled: boolean; appStore: AppStorePlan | null; plans: AfdianPlan[] };
export type AfdianOrder = { orderNo: string; state: 'active' | 'held' | 'review' | 'revoked'; planId: string | null; plan: string | null; startsAt?: number; expiresAt?: number; upcoming?: boolean };

export class AfdianError extends Error {
	readonly code: string;
	readonly status?: number;

	constructor(code = 'unavailable', status?: number) {
		super('Afdian request failed: ' + code);
		this.code = code;
		this.status = status;
	}
}

/** A payment page that was opened and has no result yet. The service only answers the account it belongs to. */
export type PendingPayment = { id: string; url: string; plan: string; at: number };

export function readPendingPayment(): PendingPayment | null {
	try {
		const saved = JSON.parse(localStorage.getItem(pendingPaymentKey()) || 'null');
		return saved && typeof saved.id === 'string' && typeof saved.plan === 'string' && Date.now() - saved.at < 7 * 864e5 && String(saved.url).startsWith('https://afdian.com/') ? saved : null;
	} catch { return null; }
}
export function savePendingPayment(payment: PendingPayment | null) {
	try {
		if (payment) localStorage.setItem(pendingPaymentKey(), JSON.stringify(payment));
		else localStorage.removeItem(pendingPaymentKey());
	} catch { /* The open window still knows its payment. */ }
}

async function request<T>(path: string, body?: unknown): Promise<T> {
	let response: Response | undefined, data: T & { code?: string };
	try {
		response = await cloudFetch('/billing/afdian' + path, { signal: AbortSignal.timeout(20000), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
		data = await response.json();
	} catch {
		throw new AfdianError(undefined, response?.status);
	}
	if (!response.ok) throw new AfdianError(data?.code, response.status);
	return data;
}

export const afdian = {
	/** An older service without this answers 404: nothing is offered then. */
	offers: () => request<AfdianOffers>('/plans').catch((error): AfdianOffers => {
		if (error instanceof AfdianError && error.status === 404) return { enabled: false, appStore: null, plans: [] };
		throw error;
	}),
	checkout: (planId: string, price: string) => request<{ id: string; url: string }>('/checkout', { planId, price }),
	status: (id: string) => request<{ checked: boolean; order: AfdianOrder | null }>('/checkouts/' + id),
	claim: (orderNo: string) => request<{ order: AfdianOrder }>('/claim', { orderNo }),
};
