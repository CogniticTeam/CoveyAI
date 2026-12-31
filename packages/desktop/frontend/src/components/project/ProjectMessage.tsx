import type { Msg } from '@agentscope-ai/agentscope/message';
import { ChevronDown, Waypoints } from 'lucide-react';
import { useState } from 'react';

import { useProjectScope } from './ProjectScope';
import { StatusDot, threadAsks, ThreadStatus } from './ThreadStatus';
import { SecretText } from '@/components/chat/SecretReveal';
import type { ToolCallWithResult } from '@/components/chat/tool-renderers/types';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

interface FromProject { from: 'coordinator' | 'threads'; events?: { thread_id?: string; from?: string; title: string; kind: string }[] }
/** Set on messages in the person's place that somebody else wrote: the coordinator's task, or news of threads. */
export const projectMessage = (message: Msg): FromProject | null => {
	const value = message.role === 'user' ? (message.metadata as { project?: FromProject } | undefined)?.project : undefined;
	return value?.from === 'coordinator' || value?.from === 'threads' ? value : null;
};

/** A thread as it stands in the conversation: a card that opens it. */
function ThreadCard({ id, title }: { id: string; title: string }) {
	const { t } = useTranslation();
	const scope = useProjectScope(), thread = scope?.project.threads.find((item) => item.id === id);
	const shown = maskTitle(thread?.title ?? title);
	if (!scope || !thread) return <div className="w-full max-w-md rounded-xl border border-border px-3.5 py-2.5 text-[13px] text-muted-foreground"><span className="block truncate">{shown}</span></div>;
	const detail = threadAsks(thread, t) || (thread.running ? '' : thread.summary);
	return (
		<button type="button" data-testid="project-thread-link" onClick={() => scope.openThread(id)}
			className="block w-full max-w-md rounded-xl border border-border bg-card px-3.5 py-2.5 text-start transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring">
			<span className="flex min-w-0 items-center gap-2"><StatusDot thread={thread} /><span className="min-w-0 flex-1 truncate text-sm font-medium">{shown}</span><ThreadStatus thread={thread} className="max-w-[45%] shrink-0" /></span>
			{detail && <span className="mt-0.5 block truncate ps-4 text-xs leading-5 text-muted-foreground">{maskTitle(detail)}</span>}
		</button>
	);
}

/** Threads a reply of the coordinator has opened. */
export function OpenedThreads({ calls }: { calls: ToolCallWithResult[] }) {
	const { t } = useTranslation();
	const opened = calls.flatMap(({ call, result }) => {
		const thread = call.name === 'StartThread' && result?.state === 'success' ? (result.metadata as { project_thread?: { id?: string; title?: string } } | undefined)?.project_thread : null;
		return thread?.id ? [{ id: thread.id, title: thread.title ?? '' }] : [];
	});
	return opened.length ? <ul aria-label={t('projects.threads')} className="mt-2 flex w-full flex-col gap-1.5">{opened.map(({ id, title }) => <li key={id}><ThreadCard id={id} title={title} /></li>)}</ul> : null;
}

/** What stands in the conversation instead of words the person never wrote. */
export function ProjectMessage({ message, about }: { message: Msg; about: FromProject }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const scope = useProjectScope();
	if (about.from === 'threads') {
		// One quiet line: the coordinator's words below carry the news.
		return (
			<p data-testid="project-news" className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-5 text-muted-foreground">
				{(about.events ?? []).map((event, index) => {
					const thread = scope?.project.threads.find((item) => item.id === event.thread_id);
					return <span key={event.thread_id ?? index} className="inline-flex max-w-full items-center gap-1">
						{thread ? <button type="button" onClick={() => scope?.openThread(thread.id)} className="truncate font-medium text-foreground/80 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">{maskTitle(thread.title)}</button> : <span className="truncate">{maskTitle(event.title)}</span>}
						<span className="shrink-0">{t(`projects.news.${event.from ? 'message' : event.kind === 'finished' ? 'finished' : 'failed'}`)}</span>
					</span>;
				})}
			</p>
		);
	}
	const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n').trim(), long = text.length > 420 || text.split('\n').length > 8;
	return (
		<div data-testid="project-task" className="my-1 w-full rounded-xl border border-border px-3.5 py-3">
			<span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Waypoints className="size-3.5" aria-hidden />{t('projects.fromCoordinator')}</span>
			<div dir="auto" className={cn('mt-1.5 text-sm leading-6 break-words whitespace-pre-wrap', long && !open && 'line-clamp-6')}><SecretText text={text} /></div>
			{long && <button type="button" aria-expanded={open} onClick={() => setOpen((shown) => !shown)} className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
				<ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />{t(open ? 'projects.less' : 'projects.more')}
			</button>}
		</div>
	);
}
