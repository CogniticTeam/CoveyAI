import { Ellipsis, Newspaper, Pencil, Play, Trash2 } from 'lucide-react';

import { ScheduleStatus } from './schedule-status';
import { describeScheduleTime, formatMoment, isScheduleRunning } from './schedule-time';
import type { ScheduleRecord } from '@/api';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';

export interface ScheduleActions {
	onOpen: (schedule: ScheduleRecord) => void;
	onEdit: (schedule: ScheduleRecord) => void;
	onRun: (schedule: ScheduleRecord) => void;
	onToggle: (schedule: ScheduleRecord, enabled: boolean) => void;
	onDelete: (schedule: ScheduleRecord) => void;
}

function ScheduleRow({ schedule, onOpen, onEdit, onRun, onToggle, onDelete }: ScheduleActions & { schedule: ScheduleRecord }) {
	const { t } = useTranslation();
	const { data } = schedule;
	return (
		<li className="group/row relative flex items-center gap-4 rounded-xl px-3 py-3 transition-colors hover:bg-muted/60" data-testid="schedule-row">
			<button type="button" onClick={() => onOpen(schedule)} className="min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring">
				<span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
					{data.brief && <Newspaper className="size-3.5 shrink-0 text-muted-foreground" aria-label={t('schedule.brief.kinds.brief')} />}
					<span className="truncate">{data.name}</span>
				</span>
				<span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
					<span className="truncate">{describeScheduleTime(data, t)}</span>
					{schedule.next_run_at && !schedule.waiting && <span className="truncate">{t('schedule.nextRun', { time: formatMoment(schedule.next_run_at) })}</span>}
					<ScheduleStatus schedule={schedule} />
				</span>
			</button>
			<div className="relative z-10 flex shrink-0 items-center gap-2">
				{!isScheduleRunning(schedule) && <Button variant="ghost" size="icon-sm" tooltip={t('schedule.runNow')} aria-label={t('schedule.runNow')} onClick={() => onRun(schedule)}
					className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100">
					<Play />
				</Button>}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label={t('nav.more')}><Ellipsis /></Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuItem disabled={isScheduleRunning(schedule)} onSelect={() => onRun(schedule)}><Play />{t('schedule.runNow')}</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => onEdit(schedule)}><Pencil />{t('common.edit')}</DropdownMenuItem>
						<DropdownMenuItem variant="destructive" onSelect={() => onDelete(schedule)}><Trash2 />{t('common.delete')}</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<Switch checked={data.enabled} onCheckedChange={(enabled) => onToggle(schedule, enabled)} aria-label={data.name} />
			</div>
		</li>
	);
}

export function ScheduleList({ schedules, ...actions }: ScheduleActions & { schedules: ScheduleRecord[] }) {
	return (
		<ul className="flex flex-col gap-0.5">
			{schedules.map((schedule) => <ScheduleRow key={schedule.id} schedule={schedule} {...actions} />)}
		</ul>
	);
}
