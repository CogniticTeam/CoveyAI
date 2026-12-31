import { client } from './client';
import type {
	CreateScheduleRequest,
	CreateScheduleResponse,
	ScheduleCalendarItem,
	ScheduleListResponse,
	ScheduleRecord,
	ScheduleRun,
	UpdateScheduleRequest,
} from './types';

export const scheduleApi = {
	/** Read again and again while the page is open, so a failure stays quiet. */
	list: () => client.get<ScheduleListResponse>('/schedule/', {}, { silent: true }),

	create: (body: CreateScheduleRequest) => client.post<CreateScheduleResponse>('/schedule/', body),

	update: (scheduleId: string, body: UpdateScheduleRequest) => client.patch<ScheduleRecord>(`/schedule/${scheduleId}`, body),

	delete: (scheduleId: string) => client.delete(`/schedule/${scheduleId}`),

	run: (scheduleId: string) => client.post<{ session_id: string | null }>(`/schedule/${scheduleId}/run`, {}),

	listRuns: (scheduleId: string) => client.get<{ runs: ScheduleRun[] }>(`/schedule/${scheduleId}/runs`, {}, { silent: true }),

	calendar: (from: Date, to: Date) =>
		client.get<{ items: ScheduleCalendarItem[] }>('/schedule/calendar', { from: from.toISOString(), to: to.toISOString() }, { silent: true }),
};
