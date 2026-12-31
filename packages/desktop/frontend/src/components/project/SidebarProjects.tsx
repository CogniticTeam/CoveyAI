import { ChevronDown, Ellipsis, Waypoints } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { ProjectIcon } from './ProjectIcon';
import { ProjectMenu } from './ProjectMenu';
import { NavHighlight } from '@/components/layout/NavHighlight';
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { useProjects } from '@/hooks/useProjects';
import { useTranslation } from '@/i18n/useI18n';
import { readFlag, writeFlag } from '@/lib/navPrefs';
import { offers } from '@/lib/runtime';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

const FOLDED_KEY = 'covey.nav.projectsFolded';

/** The way to all projects, and to the first one. */
export function ProjectsNavItem() {
	const { t } = useTranslation();
	const navigate = useNavigate(), active = useLocation().pathname === '/projects';
	return (
		<SidebarMenuItem className="nav-highlight-host">
			<NavHighlight active={active} />
			<SidebarMenuButton data-testid="projects-nav" isActive={active} onClick={() => navigate('/projects')}><Waypoints /><span>{t('projects.title')}</span></SidebarMenuButton>
		</SidebarMenuItem>
	);
}

/** The person's projects by name, below the navigation. Not there, heading included, while there is none. */
export function SidebarProjects() {
	const { t } = useTranslation();
	const navigate = useNavigate(), { pathname } = useLocation();
	const { projects, refetch } = useProjects();
	const [folded, setFolded] = useState(() => readFlag(FOLDED_KEY));
	const shown = projects.filter((project) => !project.archived_at);
	if (!offers('programs') || !shown.length) return null;
	const waiting = shown.reduce((sum, project) => sum + project.attention, 0);
	return (
		<SidebarGroup data-testid="sidebar-projects" className="app-no-drag mt-1 shrink-0 px-2 py-0">
			<SidebarGroupLabel asChild>
				<button type="button" aria-expanded={!folded} onClick={() => { setFolded(!folded); writeFlag(FOLDED_KEY, !folded); }} className="w-full gap-1 hover:text-foreground">
					{t('projects.mine')}<ChevronDown aria-hidden className={cn('size-3.5! transition-transform duration-200', folded && '-rotate-90 rtl:rotate-90')} />
					{folded && waiting > 0 && <span aria-hidden className="ms-auto size-2 rounded-full bg-amber-500" />}
				</button>
			</SidebarGroupLabel>
			{!folded && <SidebarGroupContent>
				{/* Many projects scroll by themselves, so that the conversations below keep their place. */}
				<SidebarMenu className="no-scrollbar max-h-56 overflow-y-auto">
					{shown.map((project) => {
						const active = pathname === `/projects/${project.id}`;
						return (
							<SidebarMenuItem key={project.id} data-testid="sidebar-project" className="nav-highlight-host">
								<NavHighlight active={active} />
								<SidebarMenuButton isActive={active} onClick={() => navigate(`/projects/${project.id}`)}>
									<ProjectIcon icon={project.icon} /><span className="min-w-0 flex-1 truncate">{maskTitle(project.name)}</span>
									{project.attention > 0 && <span role="status" aria-label={t('projects.count.needsYou', { count: project.attention })} className="size-2 shrink-0 rounded-full bg-amber-500 transition-opacity group-focus-within/menu-item:opacity-0 group-hover/menu-item:opacity-0" />}
								</SidebarMenuButton>
								<ProjectMenu project={project} refresh={refetch}><SidebarMenuAction showOnHover aria-label={t('nav.more')}><Ellipsis /></SidebarMenuAction></ProjectMenu>
							</SidebarMenuItem>
						);
					})}
				</SidebarMenu>
			</SidebarGroupContent>}
		</SidebarGroup>
	);
}
