import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { agentApi } from '../api';

/** Read-only agent list (the built-in Covey agent and internal team workers). */
export function useAgents() {
	const queryClient = useQueryClient();
	const { data, isPending, error, refetch: runRefetch } = useQuery({
		queryKey: ['agents'],
		queryFn: () => agentApi.list().then((res) => res.agents),
	});
	const agents = data ?? [];
	const refetch = useCallback(async () => {
		const result = await runRefetch();
		return result.data ?? [];
	}, [runRefetch]);
	const refresh = useCallback(
		() => queryClient.invalidateQueries({ queryKey: ['agents'] }),
		[queryClient],
	);

	return { agents, loading: isPending, error: error as Error | null, refetch, refresh };
}
