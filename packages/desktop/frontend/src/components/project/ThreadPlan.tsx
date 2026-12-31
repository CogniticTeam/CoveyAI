import type { TaskContext } from '@agentscope-ai/agentscope/state';
import { Circle, CircleCheck, CircleDashed, LoaderCircle } from 'lucide-react';

import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

/** The steps a thread has set itself, above its composer, for as long as some are left. */
export function ThreadPlan({ plan, running }: { plan: TaskContext | null; running: boolean }) {
	const { t } = useTranslation();
	const tasks = plan?.tasks ?? [];
	if (tasks.length < 2 || tasks.every((task) => task.state === 'completed')) return null;
	return (
		<ol data-testid="thread-plan" aria-label={t('projects.plan')} className="mb-2 flex max-h-44 flex-col gap-1.5 overflow-y-auto rounded-2xl border border-border bg-muted/40 px-3.5 py-3 text-[13px] leading-5">
			{tasks.map((task) => {
				const done = task.state === 'completed', now = task.state === 'in_progress';
				const Icon = done ? CircleCheck : now ? (running ? LoaderCircle : Circle) : CircleDashed;
				return <li key={task.id} aria-current={now ? 'step' : undefined} className={cn('flex items-start gap-2', done && 'text-muted-foreground line-through')}><Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', now && running && 'motion-safe:animate-spin')} /><span className="min-w-0 break-words">{maskTitle(task.subject)}</span></li>;
			})}
		</ol>
	);
}
