import { Calendar, List, Plus } from 'lucide-react';
import * as React from 'react';
import { useNavigate } from 'react-router-dom';

import { CalendarTabPage, type ScheduleEvent } from './calendar-tab-page';
import { ScheduleDetailDrawer } from './schedule-detail-drawer';
import { ScheduleFormDialog } from './schedule-form-dialog';
import { ScheduleList } from './schedule-list';
import { isOver, toDateText } from './schedule-time';
import type { ScheduleRecord } from '@/api';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useScheduleCalendar, useSchedules } from '@/hooks/useSchedules';
import { currentFormat } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { IN_BROWSER } from '@/lib/runtime';

function ScheduleCalendar({ schedules, onOpen }: { schedules: ScheduleRecord[]; onOpen: (schedule: ScheduleRecord) => void }) {
	const [month, setMonth] = React.useState(() => new Date());
	const items = useScheduleCalendar(month.getFullYear(), month.getMonth());
	const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
	const events: ScheduleEvent[] = items.flatMap(({ schedule_id: id, at, run }) => {
		const schedule = byId.get(id), date = new Date(at);
		return schedule ? [{
			id: `${id}:${run?.id ?? at}`, scheduleId: id, title: schedule.data.name, date: toDateText(date), done: !!run,
			time: date.toLocaleTimeString(currentFormat(), { hour: '2-digit', minute: '2-digit' }),
		}] : [];
	});
	const open = (event: ScheduleEvent) => {
		const schedule = byId.get(event.scheduleId);
		if (schedule) onOpen(schedule);
	};
	return <CalendarTabPage events={events} onEventClick={open} currentDate={month} onMonthChange={setMonth} />;
}

export function SchedulePage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { schedules, loading, failed, refetch, create, update, remove, run } = useSchedules();
	const [view, setView] = React.useState<'list' | 'calendar'>('list');
	const [openId, setOpenId] = React.useState<string | null>(null);
	const [form, setForm] = React.useState<{ open: boolean; schedule: ScheduleRecord | null }>({ open: false, schedule: null });
	const [deleting, setDeleting] = React.useState<ScheduleRecord | null>(null);

	const edit = (schedule: ScheduleRecord) => { setOpenId(null); setForm({ open: true, schedule }); };
	const actions = {
		onOpen: (schedule: ScheduleRecord) => setOpenId(schedule.id),
		onEdit: edit,
		// Failures are said by the API client.
		onRun: (schedule: ScheduleRecord) => void run(schedule.id).catch(() => {}),
		onToggle: (schedule: ScheduleRecord, enabled: boolean) => {
			// What is over needs a new time before it can go on.
			if (enabled && isOver(schedule.data)) edit(schedule);
			else void update(schedule.id, { enabled }).catch(() => {});
		},
		onDelete: setDeleting,
	};
	const addButton = <Button size="sm" onClick={() => setForm({ open: true, schedule: null })} data-testid="new-schedule"><Plus />{t('schedule.createSchedule.title')}</Button>;

	return (
		<div className="flex size-full p-2">
			<main className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card shadow-panel">
				<div data-window-drag-region className="app-drag flex items-start justify-between gap-3 px-6 pt-5 pb-4">
					<div className="app-drag min-w-0">
						<h1 className="covey-page-title">{t('schedule.title')}</h1>
						<div className="covey-page-subtitle mt-0.5">{t(IN_BROWSER ? 'schedule.subtitleWeb' : 'schedule.subtitle')}</div>
					</div>
					{schedules.length > 0 && (
						<div className="flex shrink-0 items-center gap-2">
							<Tabs value={view} onValueChange={(value) => setView(value as 'list' | 'calendar')}>
								<TabsList>
									<TabsTrigger value="list"><List className="size-4" />{t('schedule.list')}</TabsTrigger>
									<TabsTrigger value="calendar"><Calendar className="size-4" />{t('schedule.calendar')}</TabsTrigger>
								</TabsList>
							</Tabs>
							{addButton}
						</div>
					)}
				</div>
				<Separator />

				{loading ? (
					<div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-6" aria-busy><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
				) : failed || schedules.length === 0 ? (
					<Empty className="flex-1">
						<EmptyHeader>
							<EmptyMedia variant="icon"><Calendar /></EmptyMedia>
							<EmptyTitle>{t(failed ? 'common.error' : 'schedule.noSchedules')}</EmptyTitle>
							{!failed && <EmptyDescription>{t('schedule.noSchedulesDescription')}</EmptyDescription>}
						</EmptyHeader>
						<EmptyContent>{failed ? <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('review.retry')}</Button> : addButton}</EmptyContent>
					</Empty>
				) : view === 'calendar' ? (
					<div className="min-h-0 flex-1"><ScheduleCalendar schedules={schedules} onOpen={actions.onOpen} /></div>
				) : (
					<div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
						<div className="mx-auto w-full max-w-3xl">
							<ScheduleList schedules={schedules} {...actions} />
							<div className="mt-4 px-3 text-xs leading-5 text-muted-foreground">
								{!IN_BROWSER && <p>{t('schedule.whenOpen')}</p>}
								<p>{t('schedule.whenMissed')}</p>
							</div>
						</div>
					</div>
				)}
			</main>

			<ScheduleDetailDrawer schedule={schedules.find((schedule) => schedule.id === openId) ?? null} onClose={() => setOpenId(null)}
				onOpenChat={(agentId, sessionId) => navigate(`/chat/${agentId}/${sessionId}`)} onEdit={edit} onRun={actions.onRun} onDelete={setDeleting} />
			<ScheduleFormDialog open={form.open} schedule={form.schedule} onOpenChange={(open) => setForm((prev) => ({ ...prev, open }))} onCreate={create} onUpdate={update} />
			<DeleteDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}
				title={t('common.deleteTitle', { entity: t('schedule.deleteSchedule.entity'), name: deleting?.data.name })}
				description={t('schedule.deleteNote')} confirmLabel={t('common.delete')}
				onConfirm={async () => { if (deleting) await remove(deleting.id); setOpenId(null); }} />
		</div>
	);
}
