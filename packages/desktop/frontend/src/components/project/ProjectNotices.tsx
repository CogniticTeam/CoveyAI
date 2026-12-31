import { CirclePause, FileDiff, Hand, Hourglass, MessageCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { ChangesDialog } from './ChangesDialog';
import { useProjectScope } from './ProjectScope';
import { threadAsks, threadStatus } from './ThreadStatus';
import { projectApi, type Project, type ProjectThread } from '@/api/projects';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { attempt } from '@/lib/projectError';
import { maskTitle } from '@/lib/secretScope';
import { formatMoment } from '@/pages/schedule/schedule-time';

function Row({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
	return (
		<li className="flex min-h-9 items-center gap-2 rounded-lg ps-2 pe-1 text-[13px]">
			<span className="shrink-0 text-muted-foreground [&>svg]:size-3.5" aria-hidden>{icon}</span>
			<span className="min-w-0 flex-1 truncate">{children}</span>
			{action}
		</li>
	);
}
const Strip = ({ children }: { children: ReactNode }) =>
	<ul data-testid="project-notices" className="mb-2 flex max-h-48 flex-col overflow-y-auto rounded-2xl border border-border bg-card p-1">{children}</ul>;

const named = (thread: { title: string }) => `\u2068${maskTitle(thread.title)}\u2069`;

function PausedRow({ project, refresh }: { project: Project; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	return project.paused && project.paused.reason !== 'user' ? (
		<Row icon={<CirclePause />} action={<Button size="xs" data-testid="project-continue" onClick={() => void attempt(() => projectApi.resume(project.id)).then(refresh)}>{t('projects.actions.continue')}</Button>}>
			{project.paused.back_at && project.continue_after_reset ? t('projects.paused.quotaBack', { time: formatMoment(project.paused.back_at) }) : t(`projects.paused.${project.paused.reason}`)}
		</Row>
	) : null;
}

/** Above the composer of the project's chat: what only the person can settle. */
export function ProjectNotices({ project, refresh }: { project: Project; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const scope = useProjectScope();
	const waiting = project.threads.filter((thread) => thread.group === 'needs_you' && (thread.asks || thread.state === 'failed'));
	// The person's own pause takes the composer's place (PausedComposer).
	if ((!project.paused || project.paused.reason === 'user') && !waiting.length && !project.rounds_used_up) return null;
	return (
		<Strip>
			<PausedRow project={project} refresh={refresh} />
			{project.rounds_used_up && !project.paused && <Row icon={<MessageCircle />}>{t('projects.roundsUsedUp')}</Row>}
			{waiting.map((thread) => (
				<Row key={thread.id} icon={<Hand />} action={<Button size="xs" variant="secondary" onClick={() => scope?.openThread(thread.id)}>{t('projects.actions.open')}</Button>}>
					<span className="font-medium">{maskTitle(thread.title)}</span>
					<span className="text-muted-foreground"> · {threadStatus(thread, t)}{thread.asks && <> · {maskTitle(threadAsks(thread, t))}</>}</span>
				</Row>
			))}
		</Strip>
	);
}

/** Above the composer of one thread: its changes that wait for a decision, and what holds it up. */
export function ThreadNotices({ project, thread, refresh }: { project: Project; thread: ProjectThread; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const changes = !thread.running && thread.changes?.files ? thread.changes : null;
	const cut = !project.paused && !thread.running && thread.state === 'paused';
	const queued = !project.paused && !thread.running && thread.state === 'queued';
	if ((!project.paused || project.paused.reason === 'user') && !changes && !thread.occupied_by && !cut && !queued) return null;
	return (
		<Strip>
			<PausedRow project={project} refresh={refresh} />
			{queued && !thread.occupied_by && <Row icon={<Hourglass />}>{threadStatus(thread, t)}</Row>}
			{thread.occupied_by && <Row icon={<Hourglass />}>{t('projects.waitsFor', { name: named(thread.occupied_by) })}</Row>}
			{cut && <Row icon={<CirclePause />} action={<Button size="xs" onClick={() => void attempt(() => projectApi.continueThread(project.id, thread.id)).then(refresh)}>{t('projects.actions.continue')}</Button>}>{threadStatus(thread, t)}</Row>}
			{changes && <Row icon={<FileDiff />} action={<Button size="xs" data-testid="open-thread-changes" onClick={() => setOpen(true)}>{t('projects.actions.review')}</Button>}>
				{t('projects.changesWaiting', { count: changes.files })}
			</Row>}
			{open && <ChangesDialog project={project} thread={thread} onClose={() => setOpen(false)} refresh={refresh} />}
		</Strip>
	);
}

/** Takes the composer's place while the person has paused or archived the project. */
export function PausedComposer({ project, refresh }: { project: Project; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const archived = !!project.archived_at;
	return (
		<div data-testid={archived ? 'project-archived' : 'project-paused'} className="flex min-h-[52px] flex-wrap items-center gap-x-4 gap-y-2 rounded-[24px] border border-border bg-card py-2 ps-5 pe-2.5">
			<p role="status" className="min-w-40 flex-1 text-sm text-muted-foreground">{t(archived ? 'projects.archived' : 'projects.paused.user')}</p>
			<Button size="sm" className="shrink-0 rounded-full px-4" data-testid="project-continue" onClick={() => void attempt(() => (archived ? projectApi.update(project.id, { archived: false }) : projectApi.resume(project.id))).then(refresh)}>{t(archived ? 'projects.actions.unarchive' : 'projects.actions.resume')}</Button>
		</div>
	);
}
