import { CircleAlert, CircleCheck, CirclePause, CircleSlash, Clock, Hand, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';

import { isOver } from './schedule-time';
import type { ScheduleRecord, ScheduleRunStatus } from '@/api';
import { Spinner } from '@/components/ui/spinner';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

const RUN_STATUS: Record<ScheduleRunStatus, { label: string; tone: string; icon: ReactNode }> = {
	running: { label: 'common.running', tone: '', icon: <Spinner /> },
	needs_action: { label: 'schedule.status.needsAction', tone: 'text-orange-600 dark:text-orange-400', icon: <Hand /> },
	completed: { label: 'common.completed', tone: '', icon: <CircleCheck /> },
	failed: { label: 'common.failed', tone: 'text-destructive', icon: <CircleAlert /> },
	stopped: { label: 'chat.replyStopped', tone: '', icon: <CirclePause /> },
	interrupted: { label: 'schedule.status.interrupted', tone: 'text-destructive', icon: <CircleAlert /> },
	missed: { label: 'schedule.status.missed', tone: 'text-orange-600 dark:text-orange-400', icon: <CircleSlash /> },
};

function Status({ icon, tone, className, children }: { icon: ReactNode; tone?: string; className?: string; children: ReactNode }) {
	return (
		<span className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground [&>svg]:size-3.5 [&>svg]:shrink-0', tone, className)}>
			{icon}
			<span className="truncate">{children}</span>
		</span>
	);
}

/** How one run ended, or that it is still going. */
export function RunStatus({ status, className }: { status: ScheduleRunStatus; className?: string }) {
	const { t } = useTranslation();
	const { label, tone, icon } = RUN_STATUS[status];
	return <Status icon={icon} tone={tone} className={className}>{t(label)}</Status>;
}

/** What the task is doing now, when that is more than waiting for its next time. */
export function ScheduleStatus({ schedule }: { schedule: ScheduleRecord }) {
	const { t } = useTranslation();
	const { data, last_run: last, waiting } = schedule, status = last?.status;
	if (status === 'running' || status === 'needs_action') return <RunStatus status={status} />;
	if (waiting === 'busy') return <Status icon={<Clock />}>{t('schedule.status.waitingBusy')}</Status>;
	if (waiting === 'offline') return <Status icon={<WifiOff />}>{t('schedule.status.waitingOffline')}</Status>;
	if (!data.enabled && !isOver(data)) return <Status icon={<CirclePause />}>{t('schedule.status.paused')}</Status>;
	if (status && status !== 'completed' && status !== 'stopped') return <RunStatus status={status} />;
	if (data.enabled) return null;
	return data.once_at && status ? <RunStatus status={status} /> : <Status icon={<CircleCheck />}>{t('schedule.status.ended')}</Status>;
}
