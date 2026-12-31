import { Archive, ArchiveRestore, CirclePause, MessageSquarePlus, Play, Settings, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { DeleteProjectDialog } from './DeleteProjectDialog';
import { projectApi, type ProjectSummary } from '@/api/projects';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n/useI18n';
import { attempt } from '@/lib/projectError';

/** Everything that can be done with a project, the same in the sidebar, the list and on its page. */
export function ProjectMenu({ project, refresh, children }: { project: ProjectSummary; refresh: () => Promise<unknown>; children: ReactNode }) {
	const { t } = useTranslation();
	const navigate = useNavigate(), { pathname } = useLocation(), path = `/projects/${project.id}`;
	const [deleting, setDeleting] = useState(false);
	const act = (work: () => Promise<unknown>) => void attempt(work).then(refresh);
	return <>
		<DropdownMenu>
			<DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-auto">
				<DropdownMenuItem onSelect={() => navigate(`${path}?settings=general`)}><Settings />{t('projects.edit')}</DropdownMenuItem>
				{!project.archived_at && <>
					{project.paused ? <DropdownMenuItem onSelect={() => act(() => projectApi.resume(project.id))}><Play />{t('projects.actions.resumeAll')}</DropdownMenuItem>
						: <DropdownMenuItem onSelect={() => act(() => projectApi.pause(project.id))}><CirclePause />{t('projects.actions.pause')}</DropdownMenuItem>}
					<DropdownMenuItem disabled={project.chat.running} onSelect={() => act(() => projectApi.newChat(project.id))}><MessageSquarePlus />{t('projects.actions.newChat')}</DropdownMenuItem>
				</>}
				<DropdownMenuItem onSelect={() => act(() => projectApi.update(project.id, { archived: !project.archived_at }))}>{project.archived_at ? <ArchiveRestore /> : <Archive />}{t(project.archived_at ? 'projects.actions.unarchive' : 'projects.actions.archive')}</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}><Trash2 />{t('projects.actions.delete')}</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
		<DeleteProjectDialog project={project} open={deleting} onOpenChange={setDeleting} onDeleted={() => { if (pathname === path) navigate('/projects', { replace: true }); void refresh(); }} />
	</>;
}
