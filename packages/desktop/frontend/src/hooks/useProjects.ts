import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { projectApi, type Project } from '../api/projects';
import { offers } from '../lib/runtime';

/** Threads start, ask and end on their own, so what is shown is read again while it is on screen. */
const PAGE_REFRESH_MS = 2500;
const LIST_REFRESH_MS = 10_000;

export function useProjects({ live = false } = {}) {
	const { data, isPending, error, refetch } = useQuery({
		queryKey: ['projects'], queryFn: () => projectApi.list().then((res) => res.projects), enabled: offers('programs'),
		refetchInterval: live ? PAGE_REFRESH_MS : LIST_REFRESH_MS,
	});
	return { projects: data ?? [], loading: isPending, failed: !!error && !data, refetch };
}

export function useProject(id: string | null) {
	const client = useQueryClient();
	const { data, isPending, error, refetch } = useQuery({
		queryKey: ['project', id], queryFn: () => projectApi.get(id!), enabled: !!id, refetchInterval: PAGE_REFRESH_MS, retry: 1,
	});
	/** Shows the answer of a change at once and refreshes the list beside it. */
	const show = useCallback((project: Project) => {
		client.setQueryData(['project', project.id], project);
		void client.invalidateQueries({ queryKey: ['projects'] });
	}, [client]);
	const refresh = useCallback(() => Promise.all([client.invalidateQueries({ queryKey: ['project', id] }), client.invalidateQueries({ queryKey: ['projects'] })]), [client, id]);
	return { project: data ?? null, loading: !!id && isPending, failed: !!error && !data, error: error as Error | null, refetch, show, refresh };
}
