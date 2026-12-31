import { ChevronDown, CircleCheck, Ellipsis, FileDiff, ListFilter, Pencil, Pin, PinOff, Play, RotateCcw, Search, Square, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ChangesDialog } from './ChangesDialog';
import { StatusIcon, threadAsks, ThreadStatus } from './ThreadStatus';
import { projectApi, type Project, type ProjectThread, type ThreadGroup } from '@/api/projects';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { RenameSessionDialog } from '@/components/dialog/RenameSessionDialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n/useI18n';
import { readFlag, writeFlag } from '@/lib/navPrefs';
import { attempt, projectError } from '@/lib/projectError';
import { shortAgo } from '@/lib/relativeTime';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

export const THREAD_GROUPS: ThreadGroup[] = ['review', 'needs_you', 'working', 'idle', 'done'];
const DONE_SHOWN = 10;

/** Everything that can be done with a thread, from its row and from its own title. */
export function ThreadMenu({ project, thread, refresh, onDeleted, className, extra }: {
	project: Project; thread: ProjectThread; refresh: () => Promise<unknown>; onDeleted?: () => void; className?: string; extra?: ReactNode;
}) {
	const { t } = useTranslation();
	const [dialog, setDialog] = useState<'rename' | 'delete' | 'changes' | null>(null);
	const act = (work: () => Promise<unknown>) => void attempt(work).then(refresh);
	const busy = thread.running || thread.state === 'running', canContinue = !busy && !thread.done_at && ['paused', 'failed', 'stopped', 'queued'].includes(thread.state);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={t('nav.more')} className={className}><Ellipsis /></Button></DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto">
					{!busy && thread.state !== 'queued' && <DropdownMenuItem onSelect={() => act(() => projectApi.updateThread(project.id, thread.id, { done: !thread.done_at }))}>
						{thread.done_at ? <RotateCcw /> : <CircleCheck />}{t(thread.done_at ? 'projects.actions.reopen' : 'projects.actions.done')}
					</DropdownMenuItem>}
					{busy && <DropdownMenuItem onSelect={() => act(() => projectApi.stopThread(project.id, thread.id))}><Square />{t('projects.actions.stop')}</DropdownMenuItem>}
					{canContinue && <DropdownMenuItem onSelect={() => act(() => projectApi.continueThread(project.id, thread.id))}><Play />{t(thread.state === 'queued' ? 'projects.actions.startNow' : 'projects.actions.continue')}</DropdownMenuItem>}
					{!busy && thread.access === 'copy' && <DropdownMenuItem onSelect={() => setDialog('changes')}><FileDiff />{t('projects.actions.changes')}</DropdownMenuItem>}
					{extra}
					<DropdownMenuItem onSelect={() => act(() => projectApi.updateThread(project.id, thread.id, { pinned: !thread.pinned_at }))}>{thread.pinned_at ? <PinOff /> : <Pin />}{t(thread.pinned_at ? 'projects.actions.unpin' : 'projects.actions.pin')}</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setDialog('rename')}><Pencil />{t('session-menu.rename')}</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}><Trash2 />{t('common.delete')}</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<RenameSessionDialog open={dialog === 'rename'} onOpenChange={(open) => !open && setDialog(null)} currentName={thread.title}
				onConfirm={async (title) => { await attempt(() => projectApi.updateThread(project.id, thread.id, { title })); await refresh(); }} />
			<DeleteDialog open={dialog === 'delete'} onOpenChange={(open) => !open && setDialog(null)}
				title={t('common.deleteTitle', { entity: t('projects.thread'), name: maskTitle(thread.title) })}
				description={t(thread.changes?.files ? 'projects.deleteThreadChanges' : 'projects.deleteThread')} confirmLabel={t('common.delete')}
				onConfirm={async () => { try { await projectApi.removeThread(project.id, thread.id); onDeleted?.(); } catch (error) { toast.error(projectError(error)); throw error; } finally { await refresh(); } }} />
			{dialog === 'changes' && <ChangesDialog project={project} thread={thread} onClose={() => setDialog(null)} refresh={refresh} />}
		</>
	);
}

function ThreadRow({ project, thread, refresh, onOpen }: { project: Project; thread: ProjectThread; refresh: () => Promise<unknown>; onOpen: (id: string) => void }) {
	const { t, i18n } = useTranslation();
	const note = threadAsks(thread, t) || (thread.state === 'failed' && thread.error?.message ? projectError(new Error(thread.error.message)) : '') || (thread.running || thread.state === 'running' ? '' : thread.summary);
	const plain = thread.group === 'done' || thread.group === 'idle'; // the icon says it; the words are for the result
	return (
		<li className="group/row relative flex items-start gap-2.5 rounded-lg py-2 ps-2.5 pe-1.5 transition-colors hover:bg-accent/60" data-testid="project-thread" data-group={thread.group}>
			<StatusIcon thread={thread} className="mt-0.5" />
			<button type="button" onClick={() => onOpen(thread.id)} className="min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring">
				<span className={cn('block truncate text-sm leading-5', thread.done_at ? 'text-muted-foreground' : 'font-medium')}>{maskTitle(thread.title)}</span>
				{!thread.done_at && <span className="flex min-w-0 items-baseline gap-1.5 text-xs leading-5 text-muted-foreground">
					{plain && note ? <><span className="sr-only"><ThreadStatus thread={thread} /></span><span className="min-w-0 truncate">{maskTitle(note)}</span></> : <><ThreadStatus thread={thread} className={note ? 'max-w-[60%] shrink-0' : undefined} />{note && <span className="min-w-0 truncate">{maskTitle(note)}</span>}</>}
				</span>}
			</button>
			<span className="relative flex h-5 min-w-7 shrink-0 items-center justify-end">
				<time dateTime={thread.updated_at} className="text-xs whitespace-nowrap text-muted-foreground tabular-nums transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0">{shortAgo(thread.updated_at, i18n.language)}</time>
				<ThreadMenu project={project} thread={thread} refresh={refresh} className="absolute end-0 z-10 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100" />
			</span>
		</li>
	);
}

type Section = 'pinned' | ThreadGroup;
const SECTIONS: Section[] = ['pinned', ...THREAD_GROUPS];
const folded = (group: Section) => `covey.project.folded.${group}`;

/** The project's threads by what they need from the person, with a search and a filter by state. */
export function ThreadList({ project, refresh, onOpen }: { project: Project; refresh: () => Promise<unknown>; onOpen: (id: string) => void }) {
	const { t } = useTranslation();
	const [all, setAll] = useState(false), [query, setQuery] = useState(''), [only, setOnly] = useState<ThreadGroup[]>([]);
	const [closed, setClosed] = useState(() => new Set(SECTIONS.filter((group) => readFlag(folded(group)))));
	const wanted = query.trim().toLowerCase(), narrowed = !!wanted || only.length > 0;
	const found = project.threads.filter((thread) => (!only.length || only.includes(thread.group)) && (!wanted || `${thread.title}\n${thread.summary}`.toLowerCase().includes(wanted)))
		.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	const groups = SECTIONS.map((group) => ({ group, threads: found.filter((thread) => (thread.pinned_at ? 'pinned' : thread.group) === group) })).filter(({ threads }) => threads.length);
	const fold = (group: Section) => { const next = new Set(closed); if (!next.delete(group)) next.add(group); writeFlag(folded(group), next.has(group)); setClosed(next); };
	return (
		<div className="flex min-h-full flex-col">
			<div className="sticky top-0 z-20 flex items-center gap-1 border-b border-border bg-card px-2 py-1.5">
				<label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/70 px-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/25">
					<Search className="size-4 shrink-0" aria-hidden />
					<input type="search" data-testid="thread-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('projects.searchThreads')} aria-label={t('projects.searchThreads')} className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" />
				</label>
				<DropdownMenu>
					<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" data-testid="thread-filter" aria-label={t('projects.filter')} tooltip={t('projects.filter')} className={cn('relative', only.length > 0 && 'bg-accent text-foreground')}><ListFilter /></Button></DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-auto">
						{THREAD_GROUPS.map((group) => <DropdownMenuCheckboxItem key={group} checked={only.includes(group)} onSelect={(event) => event.preventDefault()} onCheckedChange={(on) => setOnly(on ? [...only, group] : only.filter((item) => item !== group))}>{t(`projects.groups.${group}`)}</DropdownMenuCheckboxItem>)}
						{only.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setOnly([])}>{t('projects.clearFilter')}</DropdownMenuItem></>}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<div className="flex flex-col gap-4 px-2 py-3">
				{!groups.length && <p role="status" className="px-2.5 py-6 text-center text-sm text-muted-foreground">{t('projects.nothingFound')}</p>}
				{groups.map(({ group, threads }) => {
					const open = narrowed || !closed.has(group), shown = group === 'done' && !all && !narrowed ? threads.slice(0, DONE_SHOWN) : threads;
					return (
						<section key={group} aria-label={t(`projects.groups.${group}`)}>
							<h3><button type="button" aria-expanded={open} disabled={narrowed} onClick={() => fold(group)} className="flex items-center gap-1 rounded-md px-2.5 pb-1 text-xs font-medium text-muted-foreground enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
								{t(`projects.groups.${group}`)}<span className="font-normal tabular-nums">· {threads.length}</span><ChevronDown aria-hidden className={cn('size-3.5 transition-transform duration-200', !open && '-rotate-90 rtl:rotate-90')} />
							</button></h3>
							{open && <ul className="flex flex-col">{shown.map((thread) => <ThreadRow key={thread.id} project={project} thread={thread} refresh={refresh} onOpen={onOpen} />)}</ul>}
							{open && shown.length < threads.length && <Button variant="ghost" size="xs" className="ms-1 text-muted-foreground" onClick={() => setAll(true)}>{t('projects.showAll', { count: threads.length })}</Button>}
						</section>
					);
				})}
			</div>
		</div>
	);
}
