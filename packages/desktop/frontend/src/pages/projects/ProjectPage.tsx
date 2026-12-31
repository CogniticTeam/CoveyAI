import { ArrowLeft, BookOpen, Ellipsis, ListTodo, Maximize2, Minimize2, PanelRight, PanelsTopLeft, Pencil, Plus, Settings, Trash2, Waypoints } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { ProjectContextList } from './ProjectMaterials';
import { ProjectSettingsDialog } from './ProjectSettings';
import { ProjectViewPane } from './ProjectViewPane';
import { SETTINGS_SECTIONS, type SettingsSection } from './settings-sections';
import { ApiError } from '@/api/client';
import { projectApi, type Project, type ProjectThread, type ProjectView } from '@/api/projects';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { RenameSessionDialog } from '@/components/dialog/RenameSessionDialog';
import { WindowDragRegion } from '@/components/layout/WindowDragRegion';
import { DeleteProjectDialog } from '@/components/project/DeleteProjectDialog';
import { ProjectIcon } from '@/components/project/ProjectIcon';
import { ProjectMenu } from '@/components/project/ProjectMenu';
import { PausedComposer, ProjectNotices } from '@/components/project/ProjectNotices';
import { ProjectScope } from '@/components/project/ProjectScope';
import { ThreadList, ThreadMenu } from '@/components/project/ThreadList';
import { StatusDot, ThreadStatus } from '@/components/project/ThreadStatus';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { AudioProvider } from '@/context/AudioContext';
import { useProject } from '@/hooks/useProjects';
import { useReportVisibleSession } from '@/hooks/useTaskNotifications';
import { useTranslation } from '@/i18n/useI18n';
import { queueBrowserPanel } from '@/lib/browserStart';
import { ConversationScope } from '@/lib/conversationScope';
import { insertChatText } from '@/lib/insertChatText';
import { OPEN_PANEL_EVENT, type PanelOpenDetail } from '@/lib/openPanel';
import { attempt } from '@/lib/projectError';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';
import { ChatViewport } from '@/pages/chat/ChatViewport';

const OPEN_KEY = 'covey:project-overview', WIDTH_KEY = 'covey:project-overview-width';
/** Below this the overview covers the conversation instead of standing beside it. */
const NARROW = 800, MIN_PANE = 340, MIN_CHAT = 400;

/** The overview beside the conversation: open and as wide as it was left. */
function usePane() {
	const root = useRef<HTMLDivElement>(null);
	const [total, setTotal] = useState(0);
	const [wide, setWide] = useState(() => localStorage.getItem(OPEN_KEY) !== 'closed'), [over, setOver] = useState(false);
	const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 420);
	useLayoutEffect(() => {
		const element = root.current;
		if (!element) return undefined;
		setTotal(element.clientWidth);
		const watch = new ResizeObserver(() => setTotal(element.clientWidth));
		watch.observe(element);
		return () => watch.disconnect();
	}, []);
	const narrow = total > 0 && total < NARROW;
	const setOpen = useCallback((open: boolean) => {
		setOver(open);
		if (!narrow) { setWide(open); localStorage.setItem(OPEN_KEY, open ? 'open' : 'closed'); }
	}, [narrow]);
	const limit = (value: number) => Math.round(Math.max(MIN_PANE, Math.min(value, total - MIN_CHAT)));
	const resize = (value: number) => { const next = limit(value); setWidth(next); localStorage.setItem(WIDTH_KEY, String(next)); };
	return { root, narrow, open: total > 0 && (narrow ? over : wide), setOpen, width: limit(width), resize };
}

function ResizeEdge({ width, resize }: { width: number; resize: (width: number) => void }) {
	const { t } = useTranslation();
	const start = useRef<{ x: number; width: number } | null>(null);
	const sign = () => (document.documentElement.dir === 'rtl' ? -1 : 1);
	const down = (event: PointerEvent<HTMLDivElement>) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); start.current = { x: event.clientX, width }; };
	const move = (event: PointerEvent) => { if (start.current) resize(start.current.width + (start.current.x - event.clientX) * sign()); };
	const key = (event: KeyboardEvent) => { const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key]; if (step) { event.preventDefault(); resize(width + step * sign()); } };
	return <div role="separator" aria-orientation="vertical" aria-label={t('projects.overview')} aria-valuenow={width} tabIndex={0} onPointerDown={down} onPointerMove={move} onPointerUp={() => { start.current = null; }} onPointerCancel={() => { start.current = null; }} onKeyDown={key}
		className="absolute inset-y-0 -start-1 z-10 w-2 cursor-col-resize outline-none after:absolute after:inset-y-0 after:start-1 after:w-px focus-visible:after:bg-ring hover:after:bg-foreground/20" />;
}

function ThreadHeader({ project, thread, refresh, onBack, onWhole }: { project: Project; thread: ProjectThread; refresh: () => Promise<unknown>; onBack: () => void; onWhole: () => void }) {
	const { t } = useTranslation();
	return <>
		<Button variant="ghost" size="icon-sm" data-testid="thread-back" aria-label={t('projects.backToThreads')} tooltip={t('projects.backToThreads')} onClick={onBack}><ArrowLeft className="rtl:-scale-x-100" /></Button>
		<div className="flex min-w-0 flex-1 items-center gap-2" data-testid="thread-title">
			<StatusDot thread={thread} />
			<h2 className="min-w-0 truncate text-sm font-medium" title={maskTitle(thread.title)}>{maskTitle(thread.title)}</h2>
			<ThreadStatus thread={thread} className="shrink-0" />
		</div>
		<ThreadMenu project={project} thread={thread} refresh={refresh} onDeleted={onBack} extra={<DropdownMenuItem onSelect={onWhole}><Maximize2 />{t('projects.actions.wholePage')}</DropdownMenuItem>} />
	</>;
}

const TAB = 'flex h-8 max-w-44 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring';

function ViewTab({ project, view, active, onOpen, onClosed, show }: { project: Project; view: ProjectView; active: boolean; onOpen: () => void; onClosed: () => void; show: (project: Project) => void }) {
	const { t } = useTranslation();
	const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
	return (
		<span className={cn('app-no-drag flex shrink-0 items-center rounded-lg', active && 'bg-accent')}>
			<button type="button" role="tab" aria-selected={active} data-testid="view-tab" onClick={onOpen} className={cn(TAB, active ? 'pe-1 text-foreground' : 'text-muted-foreground hover:text-foreground')}><PanelsTopLeft className="size-4 shrink-0" aria-hidden /><span className="truncate">{maskTitle(view.title)}</span></button>
			{active && <DropdownMenu>
				<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className="me-1" aria-label={t('nav.more')}><Ellipsis /></Button></DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto">
					<DropdownMenuItem onSelect={() => setDialog('rename')}><Pencil />{t('session-menu.rename')}</DropdownMenuItem>
					<DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}><Trash2 />{t('common.delete')}</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>}
			<RenameSessionDialog open={dialog === 'rename'} onOpenChange={(open) => !open && setDialog(null)} currentName={view.title} onConfirm={async (title) => { const next = await attempt(() => projectApi.renameView(project.id, view.id, title)); if (next) show(next); }} />
			<DeleteDialog open={dialog === 'delete'} onOpenChange={(open) => !open && setDialog(null)} title={t('common.deleteTitle', { entity: t('projects.views.view'), name: maskTitle(view.title) })} description={t('common.deleteDescription')} confirmLabel={t('common.delete')}
				onConfirm={async () => { const next = await attempt(() => projectApi.removeView(project.id, view.id)); if (next) { onClosed(); show(next); } }} />
		</span>
	);
}

function Page({ project, show, refresh }: { project: Project; show: (project: Project) => void; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const navigate = useNavigate(), { root, narrow, open, setOpen, width, resize } = usePane();
	const [params, setParams] = useSearchParams();
	const [deleting, setDeleting] = useState(false), [whole, setWhole] = useState(false);
	const wanted = params.get('thread'), thread = project.threads.find((item) => item.id === wanted) ?? null;
	const view = project.views.find((item) => item.id === params.get('view')) ?? null, tab = view ? view.id : params.get('view') === 'context' ? 'context' : 'threads';
	const section = SETTINGS_SECTIONS.find((item) => item === params.get('settings')) ?? null;
	const change = useCallback((values: Record<string, string | null>, replace = false) => setParams((before) => {
		const next = new URLSearchParams(before);
		for (const [key, value] of Object.entries(values)) if (value) next.set(key, value); else next.delete(key);
		return next;
	}, { replace }), [setParams]);
	const openThread = useCallback((id: string) => { setOpen(true); change({ thread: id, view: null }); }, [change, setOpen]);
	const closeThread = useCallback(() => change({ thread: null }, true), [change]);
	const openTab = (name: string) => change({ thread: null, view: name === 'threads' ? null : name }, true);
	// Opened by a link or a notification: the pane has to be there.
	const threadId = thread?.id;
	useEffect(() => { if (threadId) setOpen(true); }, [threadId, setOpen]);
	useReportVisibleSession(open && threadId ? threadId : project.chat_session_id);

	const wholePage = useCallback((panel?: PanelOpenDetail) => {
		if (!threadId) return;
		const path = `/chat/${project.agent_id}/${threadId}`;
		if (panel) queueBrowserPanel(path, panel);
		navigate(path, { state: { wholePage: true } });
	}, [navigate, project.agent_id, threadId]);
	// The review, preview and browser panels need the whole window.
	useEffect(() => {
		const onPanel = (event: Event) => wholePage((event as CustomEvent<PanelOpenDetail>).detail);
		window.addEventListener(OPEN_PANEL_EVENT, onPanel);
		return () => window.removeEventListener(OPEN_PANEL_EVENT, onPanel);
	}, [wholePage]);

	const scope = useMemo(() => ({ project, openThread }), [project, openThread]);
	const beside = useMemo(() => (threadId ? { agentId: project.agent_id, sessionId: threadId, beside: true } : null), [project.agent_id, threadId]);
	const embedded = useMemo(() => ({ greeting: maskTitle(project.name), note: project.goal ? maskTitle(project.goal) : t('projects.chatHint') }), [project.name, project.goal, t]);
	const waiting = project.threads.some((item) => item.group === 'needs_you' || item.group === 'review');
	const covers = open && (narrow || whole); // the chat stays as it is behind it
	const closePane = () => { setOpen(false); setWhole(false); if (threadId) closeThread(); };
	const addView = async () => {
		const names = new Set(project.views.map((item) => item.title)), base = t('projects.views.view');
		let title = base;
		for (let n = 2; names.has(title); n++) title = `${base} ${n}`;
		const next = await attempt(() => projectApi.addView(project.id, title));
		if (next) { show(next); openTab(next.views.at(-1)!.id); }
	};
	const askForView = (title: string) => {
		if (covers) { setWhole(false); if (narrow) setOpen(false); }
		insertChatText(t('projects.views.request', { name: title, interpolation: { escapeValue: false } }), 'chat');
	};
	const toggle = <Button variant="ghost" size="icon-sm" data-testid="overview-toggle" className="relative" aria-label={t('projects.overview')} tooltip={t('projects.overview')} aria-pressed={open} onClick={() => (open ? closePane() : setOpen(true))}>
		<PanelRight className="rtl:-scale-x-100" />{!open && waiting && <span data-testid="overview-dot" className="absolute end-0.5 top-0.5 size-2 rounded-full bg-amber-500" />}
	</Button>;
	return (
		<ProjectScope.Provider value={scope}>
			<div ref={root} className="relative flex size-full min-w-0" data-testid="project-page" data-pane={open || undefined}>
				<div className={cn('flex min-w-0 flex-1 flex-col', covers && 'invisible', covers && !narrow && 'absolute inset-0')} data-project-chat>
					<header data-window-drag-region className="app-drag flex h-12 shrink-0 items-center gap-1 border-b border-border ps-4 pe-3">
						<ProjectIcon icon={project.icon} className="me-1.5 text-muted-foreground" />
						<h1 className="min-w-0 truncate text-sm font-medium" title={maskTitle(project.name)}>{maskTitle(project.name)}</h1>
						<ProjectMenu project={project} refresh={refresh}><Button variant="ghost" size="icon-sm" data-testid="project-menu" aria-label={t('nav.more')}><Ellipsis /></Button></ProjectMenu>
						<div className="relative min-w-4 flex-1 self-stretch"><WindowDragRegion className="absolute inset-0" /></div>
						<Button variant="ghost" size="icon-sm" data-testid="project-settings-button" aria-label={t('projects.edit')} tooltip={t('projects.edit')} onClick={() => change({ settings: 'general' })}><Settings /></Button>
						{!open && toggle}
					</header>
					<div data-conversation="chat" className="min-h-0 flex-1">
						<ChatViewport key={project.chat_session_id} agentId={project.agent_id} sessionId={project.chat_session_id} project={embedded}
							onNewConversation={() => void attempt(() => projectApi.newChat(project.id)).then((next) => { if (next) show(next); })}
							composerSlot={<ProjectNotices project={project} refresh={refresh} />}
							composerInstead={project.archived_at || project.paused?.reason === 'user' ? <PausedComposer project={project} refresh={refresh} /> : undefined} />
					</div>
				</div>
				{open && <aside data-testid="project-overview" aria-label={t('projects.overview')} style={covers ? undefined : { width }}
					className={cn('flex min-w-0 flex-col bg-card', covers ? 'relative z-20 flex-1' : 'relative shrink-0 border-s border-border', narrow && 'absolute inset-0')}>
					{!covers && <ResizeEdge width={width} resize={resize} />}
					<div data-window-drag-region className="app-drag flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
						<div role="tablist" aria-label={t('projects.overview')} className="no-scrollbar app-no-drag flex min-w-0 items-center gap-0.5 overflow-x-auto">
							{([['threads', ListTodo, t('projects.threads')], ['context', BookOpen, t('projects.context')]] as const).map(([name, Icon, label]) => <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => openTab(name)}
								className={cn(TAB, 'app-no-drag', tab === name ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}><Icon className="size-4 shrink-0" aria-hidden /><span className="truncate">{label}</span></button>)}
							{project.views.map((item) => <ViewTab key={item.id} project={project} view={item} active={tab === item.id} onOpen={() => openTab(item.id)} onClosed={() => openTab('threads')} show={show} />)}
						</div>
						<Button variant="ghost" size="icon-sm" data-testid="add-view" aria-label={t('projects.views.add')} tooltip={t('projects.views.add')} onClick={() => void addView()}><Plus /></Button>
						<div className="relative min-w-2 flex-1 self-stretch"><WindowDragRegion className="absolute inset-0" /></div>
						{!narrow && <Button variant="ghost" size="icon-sm" data-testid="overview-whole" aria-pressed={whole} aria-label={t(whole ? 'projects.shrink' : 'projects.enlarge')} tooltip={t(whole ? 'projects.shrink' : 'projects.enlarge')} onClick={() => setWhole(!whole)}>{whole ? <Minimize2 /> : <Maximize2 />}</Button>}
						{toggle}
					</div>
					{thread && beside ? <>
						<div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2"><ThreadHeader project={project} thread={thread} refresh={refresh} onBack={closeThread} onWhole={() => wholePage()} /></div>
						<ConversationScope.Provider value={beside}>
							<div data-conversation="thread" className="min-h-0 flex-1"><ChatViewport key={thread.id} agentId={project.agent_id} sessionId={thread.id} beside /></div>
						</ConversationScope.Provider>
					</> : <div className="min-h-0 flex-1 overflow-y-auto">
						{view ? <ProjectViewPane view={view} onAsk={() => askForView(view.title)} /> : tab === 'context' ? <ProjectContextList project={project} show={show} /> : project.threads.length ? <ThreadList project={project} refresh={refresh} onOpen={openThread} />
							: <Empty className="h-full"><EmptyHeader><EmptyTitle>{t('projects.noThreads')}</EmptyTitle><EmptyDescription>{t('projects.noThreadsHint')}</EmptyDescription></EmptyHeader></Empty>}
					</div>}
				</aside>}
			</div>
			<ProjectSettingsDialog project={project} section={section} show={show} onDelete={() => setDeleting(true)} onSection={(next: SettingsSection | null) => change({ settings: next }, true)} />
			<DeleteProjectDialog project={project} open={deleting} onOpenChange={setDeleting} onDeleted={() => { navigate('/projects', { replace: true }); void refresh(); }} />
		</ProjectScope.Provider>
	);
}

export function ProjectPage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { projectId = null } = useParams();
	const { project, loading, failed, error, refetch, show, refresh } = useProject(projectId);
	if (project) return <AudioProvider><Page key={project.id} project={project} show={show} refresh={refresh} /></AudioProvider>;
	if (loading) return <div className="mx-auto flex size-full max-w-3xl flex-col gap-4 px-6 pt-20" aria-busy aria-label={t('common.loading')}><Skeleton className="h-6 w-1/3" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>;
	const gone = failed && error instanceof ApiError && error.status === 404;
	return (
		<Empty className="size-full">
			<EmptyHeader><EmptyMedia variant="icon"><Waypoints /></EmptyMedia><EmptyTitle>{t(gone ? 'projects.errors.project_missing' : 'common.error')}</EmptyTitle></EmptyHeader>
			<EmptyContent>{gone ? <Button size="sm" onClick={() => navigate('/projects', { replace: true })}>{t('projects.back')}</Button> : <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('review.retry')}</Button>}</EmptyContent>
		</Empty>
	);
}
