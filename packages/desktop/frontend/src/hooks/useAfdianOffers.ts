import { useQuery } from '@tanstack/react-query';

import { useAccountSession } from '@/hooks/useAccountQuota';
import { afdian, type AfdianOffers } from '@/lib/afdian';

/**
 * What this account can buy through Afdian: `offers` is null while nothing is for sale. `ready` says the plan is
 * known, cannot be read, or that there is no account and only the prices are wanted; `pending` holds until the prices are settled, so none is shown and then replaced.
 */
export function useAfdianOffers(planId: string | null, ready: boolean): { offers: AfdianOffers | null; pending: boolean; failed: boolean; retry: () => void } {
	const session = useAccountSession();
	// The plan is part of the key: what can be bought depends on it.
	const { data, isPending, isError, isPaused, refetch } = useQuery({
		queryKey: ['afdian-offers', session.version, planId], enabled: ready, queryFn: afdian.offers, staleTime: 60000, retry: false,
		// A new plan on the same account keeps the page as it is until the new answer; another account starts empty.
		placeholderData: (previous, query) => query?.queryKey[1] === session.version ? previous : undefined,
	});
	return {
		offers: data?.enabled ? data : null,
		pending: ready && isPending && !isPaused,
		failed: !data && (isError || isPaused),
		retry: () => void refetch(),
	};
}
