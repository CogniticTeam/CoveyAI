import { ChevronRight, Pencil, Play, Trash2 } from 'lucide-react';

import type { ScheduleActions } from './schedule-list';
import { RunStatus, ScheduleStatus } from './schedule-status';
import { describeScheduleTime, formatMoment, isScheduleRunning } from './schedule-time';
import type { ScheduleRecord, ScheduleRun } from '@/api';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { useScheduleRuns } from '@/hooks/useSchedules';
import { useTranslation } from '@/i18n/useI18n';
import { plainError } from '@/lib/plainError';
import { isBuiltinCredential, officialModelName } from '@/lib/tochatModels';
import { cn } from '@/lib/utils';

function RunRow({ run, onOpen }: { run: ScheduleRun; onOpen: (sessionId: string) => void }) {
	const { t } = useTranslation();
	const { session_id: sessionId, status = 'completed' } = run;
	const note = run.trigger === 'manual' ? t('schedule.trigger.manual') : run.trigger === 'late' ? t('schedule.trigger.late') : '';
	return (
		<li>
			<button type="button" disabled={!sessionId} onClick={() => sessionId && onOpen(sessionId)} data-testid="schedule-run"
				className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring', sessionId && 'transition-colors hover:bg-muted')}>
				<span className="min-w-0 flex-1">
					<span className="block truncate text-[13px]">
						{formatMoment(status === 'missed' && run.scheduled_for ? run.scheduled_for : run.at)}
						{note && <span className="text-muted-foreground"> · {note}</span>}
					</span>
					{status === 'failed' && run.error && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{plainError(run.error, 'model')}</span>}
				</span>
				<RunStatus status={status} className="shrink-0" />
				<ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground', !sessionId && 'invisible')} />
			</button>
		</li>
	);
}

interface Props extends Omit<ScheduleActions, 'onOpen' | 'onToggle'> {
	schedule: ScheduleRecord | null;
	onClose: () => void;
	onOpenChat: (agentId: string, sessionId: string) => void;
}

export function ScheduleDetailDrawer({ schedule, onClose, onOpenChat, onEdit, onRun, onDelete }: Props) {
	const { t } = useTranslation();
	const { runs, loading } = useScheduleRuns(schedule?.id ?? null);
	if (!schedule) return null;

	const { data } = schedule, model = data.chat_model_config;
	const facts = [
		[t('schedule.triggerTime'), describeScheduleTime(data, t)],
		...(model ? [[t('common.model'), isBuiltinCredential(model.credential_id) ? officialModelName(model.model) ?? model.model : model.model]] : []),
		...(data.brief ? [] : [[t('schedule.permissionMode'), t(`permission-mode.${data.permission_mode}`)]]),
	];
	return (
		<Drawer open onOpenChange={(open) => !open && onClose()} direction="right">
			<DrawerContent className="ms-auto h-full max-h-full min-w-[28rem] border-none">
				<DrawerHeader>
					<DrawerTitle className="truncate">{data.name}</DrawerTitle>
					<DrawerDescription asChild><div className="flex h-5 items-center gap-3 text-xs">
						{schedule.next_run_at && !schedule.waiting && <span>{t('schedule.nextRun', { time: formatMoment(schedule.next_run_at) })}</span>}
						<ScheduleStatus schedule={schedule} /></div></DrawerDescription>
				</DrawerHeader>
				<div className="flex min-h-0 flex-1 flex-col gap-5 px-4 pb-4">
					<div className="flex gap-2">
						<Button size="sm" disabled={isScheduleRunning(schedule)} onClick={() => onRun(schedule)}><Play />{t('schedule.runNow')}</Button>
						<Button size="sm" variant="outline" onClick={() => onEdit(schedule)}><Pencil />{t('common.edit')}</Button>
						<Button size="icon-sm" variant="ghost" className="ms-auto" aria-label={t('common.delete')} tooltip={t('common.delete')} onClick={() => onDelete(schedule)}><Trash2 /></Button>
					</div>
					<p className="max-h-40 shrink-0 overflow-y-auto text-[13px] leading-5 whitespace-pre-wrap select-text">{data.brief ? data.brief.topics.join('\n') : data.description}</p>
					<dl className="grid shrink-0 grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[13px]">
						{facts.map(([label, value]) => (
							<div key={label} className="contents">
								<dt className="text-muted-foreground">{label}</dt>
								<dd className="text-end">{value}</dd>
							</div>
						))}
					</dl>
					<section className="flex min-h-0 flex-1 flex-col gap-1">
						<h3 className="text-sm font-medium">{t('schedule.executionHistory')}</h3>
						{!loading && runs.length === 0 && <p className="py-2 text-[13px] text-muted-foreground">{t('schedule.noRuns')}</p>}
						<ul className="-mx-2.5 min-h-0 flex-1 overflow-y-auto">
							{runs.map((run) => <RunRow key={run.id ?? run.at} run={run} onOpen={(sessionId) => onOpenChat(schedule.agent_id, sessionId)} />)}
						</ul>
					</section>
				</div>
			</DrawerContent>
		</Drawer>
	);
}
