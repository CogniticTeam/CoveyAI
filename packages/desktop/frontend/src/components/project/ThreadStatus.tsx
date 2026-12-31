import { CircleAlert, CircleCheck, CircleDashed, CircleX, FileDiff, LoaderCircle, type LucideIcon } from 'lucide-react';

import type { ProjectThread } from '@/api/projects';
import type { TFunction } from '@/components/chat/tool-renderers/types';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { getToolDisplayName } from '@/lib/toolDisplayName';
import { cn } from '@/lib/utils';

/** What a thread is doing, in a word or two; the dot beside it says how much it concerns the person. */
export function threadStatus(thread: ProjectThread, t: TFunction): string {
	const say = (key: string, options?: Record<string, unknown>) => t(`projects.state.${key}`, options);
	if (thread.asks) return say(thread.asks.action === 'question' ? 'question' : 'approval');
	if (thread.running) return thread.step ? maskTitle(thread.step.text) : say('running');
	if (thread.done_at) return say('done');
	switch (thread.state) {
		case 'running': return say('preparing');
		case 'queued': return say(`waiting.${thread.waiting ?? 'slot'}`);
		case 'paused': return say(thread.error?.kind === 'offline' ? 'offline' : thread.error?.kind === 'quota' ? 'quota' : 'paused');
		case 'failed': return say(thread.error?.kind === 'steps' ? 'steps' : 'failed');
		case 'stopped': return say('stopped');
		default: return thread.changes?.files ? say('changes', { count: thread.changes.files }) : say('ready');
	}
}

/** What a waiting thread asks: the action and what it concerns, or the question. */
export const threadAsks = (thread: ProjectThread, t: TFunction) => thread.asks ? [thread.asks.tool && getToolDisplayName(thread.asks.tool, t), thread.asks.detail].filter(Boolean).join(' ') : '';

/** The state as a shape, for the list. */
export function StatusIcon({ thread, className }: { thread: ProjectThread; className?: string }) {
	const failed = thread.state === 'failed' && !thread.done_at;
	const [Icon, tone] = failed ? [CircleX, 'text-destructive'] as const : {
		needs_you: [CircleAlert, 'text-amber-500'], review: [FileDiff, 'text-emerald-600 dark:text-emerald-400'], working: [thread.running ? LoaderCircle : CircleDashed, thread.running ? 'text-primary motion-safe:animate-spin' : 'text-primary'],
		idle: [CircleDashed, thread.unread ? 'text-primary' : 'text-muted-foreground'], done: [CircleCheck, 'text-muted-foreground'],
	}[thread.group] as [LucideIcon, string];
	return <Icon aria-hidden data-status-icon={thread.group} className={cn('size-4 shrink-0', tone, className)} />;
}

export function StatusDot({ thread, className }: { thread: ProjectThread; className?: string }) {
	const tone = thread.state === 'failed' && !thread.done_at ? 'bg-destructive' : {
		needs_you: 'bg-amber-500', review: 'bg-emerald-500', working: 'bg-primary motion-safe:animate-pulse', idle: thread.unread ? 'bg-primary' : 'bg-muted-foreground/40', done: 'bg-muted-foreground/40',
	}[thread.group];
	return <span aria-hidden data-status-dot={thread.group} className={cn('size-2 shrink-0 rounded-full', tone, className)} />;
}

export function ThreadStatus({ thread, className }: { thread: ProjectThread; className?: string }) {
	const { t } = useTranslation();
	return <span className={cn('min-w-0 truncate text-xs text-muted-foreground', thread.group === 'needs_you' && 'text-amber-700 dark:text-amber-400', className)}>{threadStatus(thread, t)}</span>;
}
