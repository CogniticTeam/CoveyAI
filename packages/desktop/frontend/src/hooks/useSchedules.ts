import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { scheduleApi } from '../api';
import type { CreateScheduleRequest, UpdateScheduleRequest } from '../api';

/** Runs start and end on their own, so what is shown is read again while the page is open. */
const REFRESH_MS = 5000;

/** The scheduled tasks and what can be done with them. */
export function useSchedules() {
	const queryClient = useQueryClient();
	const { data, isPending, error, refetch } = useQuery({
		queryKey: ['schedules'], queryFn: () => scheduleApi.list().then((res) => res.schedules), refetchInterval: REFRESH_MS,
	});
	const changed = useCallback(async <T,>(request: Promise<T>) => {
		try { return await request; } finally {
			await Promise.all(['schedules', 'schedule-runs', 'schedule-calendar'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
		}
	}, [queryClient]);
	const create = useCallback((body: CreateScheduleRequest) => changed(scheduleApi.create(body)), [changed]);
	const update = useCallback((id: string, body: UpdateScheduleRequest) => changed(scheduleApi.update(id, body)), [changed]);
	const remove = useCallback((id: string) => changed(scheduleApi.delete(id)), [changed]);
	const run = useCallback((id: string) => changed(scheduleApi.run(id)), [changed]);
	return { schedules: data ?? [], loading: isPending, failed: !!error && !data, refetch, create, update, remove, run };
}

export function useScheduleRuns(scheduleId: string | null) {
	const { data, isPending } = useQuery({
		queryKey: ['schedule-runs', scheduleId], queryFn: () => scheduleApi.listRuns(scheduleId!).then((res) => res.runs),
		enabled: !!scheduleId, refetchInterval: REFRESH_MS,
	});
	return { runs: data ?? [], loading: isPending };
}

/** What has run and what is still to come in one month. */
export function useScheduleCalendar(year: number, month: number) {
	const { data } = useQuery({
		queryKey: ['schedule-calendar', year, month],
		queryFn: () => scheduleApi.calendar(new Date(year, month, 1), new Date(year, month + 1, 0, 23, 59, 59)).then((res) => res.items),
		refetchInterval: 60_000,
	});
	return data ?? [];
}
