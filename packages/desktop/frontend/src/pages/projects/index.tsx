import { ChevronDown, Ellipsis, Plus, Waypoints } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ProjectFormDialog } from './ProjectForm';
import type { ProjectSummary } from '@/api/projects';
import { ProjectIcon } from '@/components/project/ProjectIcon';
import { ProjectMenu } from '@/components/project/ProjectMenu';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjects } from '@/hooks/useProjects';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';
import { formatMoment } from '@/pages/schedule/schedule-time';

function ProjectRow({ project, refresh }: { project: ProjectSummary; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { working, review } = project.counts;
	return (
		<li className="group/row relative flex items-start gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-accent/60" data-testid="project-row">
			<ProjectIcon icon={project.icon} className="mt-0.5 text-muted-foreground" />
			<button type="button" onClick={() => navigate(`/projects/${project.id}`)} className="min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-ring">
				<span className="block truncate text-sm font-medium">{maskTitle(project.name)}</span>
				{project.goal && <span className="mt-0.5 block truncate text-xs leading-5 text-muted-foreground">{maskTitle(project.goal)}</span>}
				<span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 text-xs leading-5 text-muted-foreground">
					{!project.archived_at && <>
						{project.attention > 0 && <span className="text-amber-700 dark:text-amber-400">{t('projects.count.needsYou', { count: project.attention })}</span>}
						{project.paused && !project.attention && <span>{t(`projects.paused.${project.paused.reason}`)}</span>}
						{working > 0 && <span>{t('projects.count.working', { count: working })}</span>}
						{review > 0 && <span>{t('projects.count.review', { count: review })}</span>}
					</>}
					<span>{formatMoment(project.updated_at)}</span>
				</span>
			</button>
			<ProjectMenu project={project} refresh={refresh}><Button variant="ghost" size="icon-sm" aria-label={t('nav.more')} className="relative z-10 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"><Ellipsis /></Button></ProjectMenu>
		</li>
	);
}

export function ProjectsPage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { projects, loading, failed, refetch } = useProjects({ live: true });
	const [creating, setCreating] = useState(false), [showArchived, setShowArchived] = useState(false);
	const current = projects.filter((project) => !project.archived_at), archived = projects.filter((project) => project.archived_at);
	const addButton = <Button size="sm" onClick={() => setCreating(true)} data-testid="new-project"><Plus />{t('projects.create')}</Button>;
	return (
		<div className="flex size-full p-2">
			<main className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card shadow-panel">
				<div data-window-drag-region className="app-drag flex items-start justify-between gap-3 px-6 pt-5 pb-4">
					<div className="app-drag min-w-0">
						<h1 className="covey-page-title">{t('projects.title')}</h1>
						<div className="covey-page-subtitle mt-0.5">{t('projects.subtitle')}</div>
					</div>
					{projects.length > 0 && addButton}
				</div>
				<Separator />
				{loading ? (
					<div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-6" aria-busy><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
				) : failed || !projects.length ? (
					<Empty className="flex-1">
						<EmptyHeader>
							<EmptyMedia variant="icon"><Waypoints /></EmptyMedia>
							<EmptyTitle>{t(failed ? 'common.error' : 'projects.empty')}</EmptyTitle>
							{!failed && <EmptyDescription>{t('projects.emptyHint')}</EmptyDescription>}
						</EmptyHeader>
						<EmptyContent>{failed ? <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('review.retry')}</Button> : addButton}</EmptyContent>
					</Empty>
				) : (
					<div className="min-h-0 flex-1 overflow-y-auto px-6 py-4"><div className="mx-auto w-full max-w-3xl">
						<ul className="flex flex-col gap-0.5">{current.map((project) => <ProjectRow key={project.id} project={project} refresh={refetch} />)}</ul>
						{archived.length > 0 && <section className={current.length ? 'mt-6' : undefined}>
							<h2><button type="button" data-testid="archived-projects" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)} className="flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
								{t('projects.archivedGroup')}<span className="font-normal tabular-nums">· {archived.length}</span><ChevronDown aria-hidden className={cn('size-3.5 transition-transform duration-200', !showArchived && '-rotate-90 rtl:rotate-90')} />
							</button></h2>
							{showArchived && <ul className="mt-1 flex flex-col gap-0.5">{archived.map((project) => <ProjectRow key={project.id} project={project} refresh={refetch} />)}</ul>}
						</section>}
					</div></div>
				)}
			</main>
			<ProjectFormDialog open={creating} onOpenChange={setCreating} onCreated={(project) => { void refetch(); navigate(`/projects/${project.id}`); }} />
		</div>
	);
}
