import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { hasModelSubscription } from '../../../../core/src/model-access.js';
import { QUOTA_CHANGED, SUBSCRIPTION_CHANGED, announceAccountChange } from '@/lib/accountSync';
import type { AgentQuota } from '@/lib/tochatModels';
import { getToken } from '@/utils/authStore';
import { cloudFetch } from '@/utils/modelSync';

type QuotaWindow = AgentQuota['windows'][number] & {
	limitCredits?: number;
	availableCredits?: number;
};

export interface QuotaOverview extends Omit<AgentQuota, 'windows'> {
	workAllowed: boolean;
	windows: QuotaWindow[];
	availableCards: number;
	cards: { id: string; expires_at: number; status: 'available' | 'expired' | 'used' }[];
	history: { id: string; card_id: string | null; created_at: number }[];
}

export class QuotaRequestError extends Error {
	readonly code?: string;

	constructor(code?: string) {
		super('Covey account quota request failed');
		this.code = code;
	}
}

let currentSession = { version: 0, token: null as string | null };

function readSession() {
	const token = getToken();
	if (token !== currentSession.token) currentSession = { version: currentSession.version + 1, token };
	return currentSession;
}

function subscribeSession(listener: () => void) {
	window.addEventListener('tora-auth-changed', listener);
	window.addEventListener('storage', listener);
	return () => {
		window.removeEventListener('tora-auth-changed', listener);
		window.removeEventListener('storage', listener);
	};
}

/** Changes whenever another account signs in; put `version` in a query key to keep accounts apart. */
export const useAccountSession = () => useSyncExternalStore(subscribeSession, readSession);

async function requestQuota<T>(session: ReturnType<typeof readSession>, path: string, init: RequestInit = {}): Promise<T> {
	if (!session.token || session !== readSession()) throw new QuotaRequestError();
	const timeout = AbortSignal.timeout(15000);
	const response = await cloudFetch(path, {
		...init,
		signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
	});
	const data = await response.json();
	if (session !== readSession()) throw new QuotaRequestError();
	if (!response.ok) throw new QuotaRequestError(data?.code);
	return data;
}

/**
 * The account's plan, allowances and reset cards. Account events and window focus refresh every reader.
 * An open page also polls; a reader that is always on screen starts with `live: false` and only polls
 * after `setLive(true)`.
 */
export function useAccountQuota(options: { live?: boolean } = {}) {
	const [live, setLive] = useState(options.live ?? true);
	const session = useAccountSession();
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['account-quota', session.version],
		enabled: !!session.token,
		refetchOnWindowFocus: true,
		// Opening the quota or plan pages always reads the service, never a copy from before a purchase.
		refetchOnMount: 'always',
		refetchInterval: live ? 30000 : false,
		staleTime: 10000,
		queryFn: async ({ signal }) => {
			const data = await requestQuota<QuotaOverview>(session, '/quota/overview', { signal });
			if (!Array.isArray(data?.windows) || !Array.isArray(data.cards) || !Array.isArray(data.history)) {
				throw new QuotaRequestError();
			}
			const workAllowed = data.workAllowed ?? hasModelSubscription('deepseek-flash', data.subscription, 'pro');
			return workAllowed
				? { ...data, workAllowed }
				: { ...data, workAllowed, windows: [], remainingPercent: 0, canUseAgent: false };
		},
	});

	useEffect(() => {
		const refresh = () => void client.invalidateQueries({ queryKey: ['account-quota', session.version] });
		window.addEventListener(SUBSCRIPTION_CHANGED, refresh);
		window.addEventListener(QUOTA_CHANGED, refresh);
		return () => {
			window.removeEventListener(SUBSCRIPTION_CHANGED, refresh);
			window.removeEventListener(QUOTA_CHANGED, refresh);
		};
	}, [client, session.version]);

	const resetWithCard = async (cardId: string) => {
		await requestQuota(session, '/quota/cards/use', { method: 'POST', body: JSON.stringify({ cardId }) });
		announceAccountChange('quota');
		await query.refetch({ cancelRefetch: false });
	};

	return { ...query, signedIn: !!session.token, accountVersion: session.version, resetWithCard, setLive };
}
