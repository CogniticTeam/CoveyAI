import {
	BookText,
	CalendarClock,
	Database,
	Gauge,
	Globe,
	Images,
	ChevronDown,
	Ellipsis,
	Languages,
	LogOut,
	Mail,
	Plus,
	Search,
	Settings,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';

import { useAccountPresence } from '@/components/auth/AccountPresence';
import { EditionBadge } from '@/components/auth/LoginAnimation';
import { CoveyMark } from '@/components/brand/CoveyMark';
import { NavHighlight } from '@/components/layout/NavHighlight';
import { SessionListSection } from '@/components/layout/SessionListSection';
import { SidebarQuota } from '@/components/layout/SidebarQuota';
import { SidebarUpdate } from '@/components/layout/SidebarUpdate';
import { WorkspaceModeSwitch } from '@/components/layout/WorkspaceModeSwitch';
import { ProjectsNavItem, SidebarProjects } from '@/components/project/SidebarProjects';
import { SidebarNewYear } from '@/components/season/NewYear';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarTrigger,
	useSidebar,
} from '@/components/ui/sidebar';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useAgents } from '@/hooks/useAgents';
import { useMacFullscreen } from '@/hooks/useMacFullscreen';
import { useSessions } from '@/hooks/useSessions';
import { useTaskNotifications } from '@/hooks/useTaskNotifications';
import { useTranslation } from '@/i18n/useI18n';
import { subscriptionName } from '@/lib/coveySubscriptions';
import { NAV_MORE_OPEN_KEY, readFlag, writeFlag } from '@/lib/navPrefs';
import { OPEN_SETTINGS_EVENT, type SettingsTarget } from '@/lib/openSettings';
import { IN_BROWSER, offers } from '@/lib/runtime';
import { chooseInitialWorkspaceMode, isCorvoOnlyRoute, readWorkspaceMode, sessionWorkspaceMode, setWorkspaceMode, useWorkspaceMode, type WorkspaceMode } from '@/lib/workspaceMode';
import { signOutAccount } from '@/utils/authLogout';
import { getEmail, getToken, getUsername } from '@/utils/authStore';
import { cloudFetch } from '@/utils/modelSync';
const MessagesDialog = lazy(async () => ({ default: (await import('@/components/dialog/MessagesDialog')).MessagesDialog }));
const LanguageDialog = lazy(async () => ({ default: (await import('@/components/dialog/LanguageDialog')).LanguageDialog }));
const SearchConversationsDialog = lazy(async () => ({ default: (await import('@/components/dialog/SearchConversationsDialog')).SearchConversationsDialog }));
const SessionImportDialog = lazy(async () => ({ default: (await import('@/components/dialog/SessionImportDialog')).SessionImportDialog }));

interface CoveyWindowBridge {
	platform?: string;
	hasNativeTitlebar?: boolean;
	isMaximized(): boolean;
	isFullScreen?(): boolean;
	onMaximizeChange(cb: (expanded: boolean) => void): (() => void) | void;
	onOpenMessagesFromNotification?: (cb: () => void) => () => void;
	reportWorkspaceMode?: (mode: WorkspaceMode) => void;
}

function getWindowBridge(): CoveyWindowBridge | undefined {
	return (window as unknown as { toraWindow?: CoveyWindowBridge }).toraWindow;
}

// 设置是用户触发的模态层；首屏任务页不预载它，缩短已登录用户的可交互时间。
const SettingsDialog = lazy(async () => ({
	default: (await import('@/components/dialog/SettingsDialog')).SettingsDialog,
}));

const MORE_ROUTES = ['/skill', '/knowledge'];

export function AppSidebar() {
	const navigate = useNavigate();
	useTaskNotifications();
	const location = useLocation();
	const newTaskActive = /^\/chat(?:\/[\w-]+)?\/?$/.test(location.pathname);
	const { t } = useTranslation();
	// 「更多」分组里的页面；当前在这些页面时分组保持展开，选中态不会藏起来。
	const moreRouteActive = MORE_ROUTES.some(route => location.pathname.startsWith(route));
	const [moreOpen, setMoreOpen] = useState(() => readFlag(NAV_MORE_OPEN_KEY) || moreRouteActive);
	useEffect(() => { if (moreRouteActive) setMoreOpen(true); }, [moreRouteActive]);
	const toggleMore = useCallback(() => {
		setMoreOpen(open => { writeFlag(NAV_MORE_OPEN_KEY, !open); return !open; });
	}, []);
	const accountMenuRef = useRef<HTMLButtonElement | null>(null);
	const quotaRingRef = useRef<HTMLButtonElement | null>(null);
	const account = useAccountQuota({ live: false });
	const [settingsOpen, setSettingsOpen] = useState(false);
	// 从额度圆环进设置时，关闭后焦点回到圆环；其余入口回到账户按钮。
	const [settingsFromRing, setSettingsFromRing] = useState(false);
	const [messagesOpen, setMessagesOpen] = useState(false);
	const [languageOpen, setLanguageOpen] = useState(false);
	const [importOpen, setImportOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const { agents } = useAgents();
	const searchAgentId = location.pathname.match(/^\/chat\/([\w-]+)/)?.[1] ?? agents[0]?.id ?? null;
	const { sessions: searchSessions, loading: searchSessionsLoading } = useSessions(searchAgentId);
	const workspaceMode = useWorkspaceMode();
	// 首次启动：已有对话的用户留在熟悉的 Corvo，新安装从 Covey 开始。
	useEffect(() => {
		if (searchAgentId && !searchSessionsLoading) chooseInitialWorkspaceMode(searchSessions.length > 0);
	}, [searchAgentId, searchSessionsLoading, searchSessions.length]);
	// 切换模式：正在看的对话属于另一个模式时，回到该模式的新对话。
	const changeWorkspaceMode = useCallback((mode: WorkspaceMode) => {
		if (mode === workspaceMode) return;
		setWorkspaceMode(mode);
		// 知识库、浏览器只属于 Corvo：在这些页面切到 Covey 时回到新对话（页面数据不动）。
		if (mode === 'covey' && isCorvoOnlyRoute(location.pathname)) { navigate('/chat?new=1'); return; }
		const match = location.pathname.match(/^\/chat\/([\w-]+)\/([\w-]+)/);
		const open = match ? searchSessions.find(view => view.session.id === match[2]) : null;
		if (match && (!open || sessionWorkspaceMode(open.session.config) !== mode)) navigate(`/chat/${match[1]}`);
	}, [workspaceMode, location.pathname, searchSessions, navigate]);
	const covey = workspaceMode === 'covey';
	// On a phone (web only) the sidebar covers the page: it closes once something was chosen.
	const { setOpenMobile } = useSidebar();
	useEffect(() => { setOpenMobile(false); }, [location.key, setOpenMobile]);
	// 其它途径（返回键、旧链接）落到 Corvo 专属页面时，Covey 模式下不显示它们。
	useEffect(() => {
		if (covey && isCorvoOnlyRoute(location.pathname)) navigate('/chat?new=1', { replace: true });
	}, [covey, location.pathname, navigate]);
	// 原生菜单（「打开浏览器」⇧⌘B）跟随模式。
	useEffect(() => { getWindowBridge()?.reportWorkspaceMode?.(workspaceMode); }, [workspaceMode]);
	const isMac = getWindowBridge()?.platform === 'darwin' || /Mac/.test(navigator.platform);
	// ⌘K / Ctrl+K opens conversation search from anywhere in the workspace.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey || !(isMac ? event.metaKey : event.ctrlKey)) return;
			event.preventDefault();
			setSearchOpen(current => !current);
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [isMac]);
	useEffect(() => getWindowBridge()?.onOpenMessagesFromNotification?.(() => setMessagesOpen(true)), []);
	const { unread } = useAccountPresence();
	const [settingsTab, setSettingsTab] = useState<SettingsTarget>('general');
	const showSettings = useCallback((tab: SettingsTarget, fromRing = false) => {
		setSettingsTab(tab);
		setSettingsFromRing(fromRing);
		setOpenMobile(false);
		setSettingsOpen(true);
	}, [setOpenMobile]);
	const handleSettingsOpenChange = useCallback((open: boolean) => {
		setSettingsOpen(open);
	}, []);
	const [accountName, setAccountName] = useState(() => getUsername() || getEmail()?.split('@')[0] || 'Covey');
	const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
	// 全局事件桥：任意页面 openSettings('model') → 此处打开设置窗口并定位板块
	useEffect(() => {
		const handler = (e: Event) => {
			const detail = (e as CustomEvent<unknown>).detail; showSettings(typeof detail === 'string' ? detail : 'general');
		};
		window.addEventListener(OPEN_SETTINGS_EVENT, handler);
		return () => window.removeEventListener(OPEN_SETTINGS_EVENT, handler);
	}, [showSettings]);

	useEffect(() => {
		let alive = true;
		const loadAccount = async () => {
			const fallbackName = getUsername() || getEmail()?.split('@')[0] || 'Covey';
			setAccountName(fallbackName);
			const token = getToken();
			if (!token) {
				setAvatarUrl(null);
				return;
			}
			try {
				const response = await cloudFetch('/auth/me');
				if (!response.ok) return;
				const body = (await response.json()) as {
					username?: string;
					email?: string;
					avatar?: string | null;
				};
				if (!alive) return;
				setAccountName(body.username || body.email?.split('@')[0] || fallbackName);
				setAvatarUrl(typeof body.avatar === 'string' && body.avatar ? body.avatar : null);
			} catch {
				// 保留本地账号信息和首字母头像作为离线兜底。
			}
		};
		const syncAccount = () => void loadAccount();
		void loadAccount();
		window.addEventListener('tora-auth-changed', syncAccount);
		return () => {
			alive = false;
			window.removeEventListener('tora-auth-changed', syncAccount);
		};
	}, []);

	// 新任务只进入草稿页，首次发送再建会话。裸 /chat 用于恢复上次会话，
	// 所以从其它页面新建时明确携带意图，避免恢复逻辑把用户送回旧会话。
	const handleNewTask = useCallback(() => {
		const agentId = location.pathname.match(/^\/chat\/([\w-]+)/)?.[1];
		navigate(agentId ? `/chat/${agentId}` : '/chat?new=1');
	}, [location.pathname, navigate]);

	// Logo 在全屏中仍显示；只有普通 macOS 窗口需要给原生按钮让位。
	const fullscreen = useMacFullscreen();
	const nativeTitlebar = getWindowBridge()?.hasNativeTitlebar === true;

	useEffect(() => {
		const bridge = (window as unknown as { toraWindow?: { onMenuCommand?: (cb: (action: string) => void) => () => void } }).toraWindow;
		return bridge?.onMenuCommand?.(action => {
			if (action === 'new-task') void handleNewTask();
			if (action === 'messages') setMessagesOpen(true);
			if (action === 'settings' || action === 'models') showSettings(action === 'models' ? 'model' : 'general');
			if (action === 'browser' && readWorkspaceMode() === 'corvo') navigate('/browser');
			if (action === 'automations') navigate('/schedule');
			if (action === 'skills') navigate('/skill');
		});
	}, [handleNewTask, navigate, showSettings]);

	return (
		// 展开态导航栏：256px (w-64，与 sidebar.tsx 的 SIDEBAR_WIDTH 一致)。
		// 原来用 w-80 (320px)，右侧面板（尤其内置浏览器）打开后主内容区被压到
		// 最小宽度 24rem + 面板列 20rem，窄窗口下几乎没有余量，故收窄 64px 让位。
		// 会话名本身是 truncate 的，且默认展开态下最多 6~8 个汉字就够分辨，
		// 收窄后仍可用。collapsible="none" 保证永不折叠。
		// 顺序：新对话、搜索、定时任务、浏览器、图像、更多（技能中心、知识库）。
		// 频道/凭证/MCP 不在导航展示，对应路由与页面仍可用。
		// 「浏览器」是全屏内置浏览器入口，复用 /browser 路由页（常驻 webview，见 BrowserPanel）。
		//
		// 拖拽区（-webkit-app-region: drag）**只**留在 SidebarHeader 的标题条上。
		// 不要把 app-drag 加到 Sidebar / SidebarContent：整条侧栏作为拖拽区时，
		// 内部再靠 app-no-drag 逐块"挖洞"在 Electron 里并不可靠（尤其
		// SidebarContent 还带 overflow-auto，Chromium 不支持滚动区当拖拽区），
		// 会表现为侧栏按钮点不动。窗口拖动有标题条 + 主内容区顶栏两处足够。
		<>
		<Sidebar collapsible={IN_BROWSER ? 'offcanvas' : 'none'} className="w-72! border-e-0 bg-sidebar">
			{!nativeTitlebar ? <SidebarHeader className="h-12 shrink-0 p-0">
				<div data-testid="sidebar-brand" className={`app-drag flex h-12 items-center gap-2 pe-3 ${getWindowBridge()?.platform === 'darwin' && !fullscreen ? 'ps-24 rtl:ps-4' : 'ps-4'}`}>
					<CoveyMark size={20} />
					<span className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">Covey</span>
					<EditionBadge />
					<WorkspaceModeSwitch className="ms-auto" value={workspaceMode} onChange={changeWorkspaceMode} />
					{IN_BROWSER && <SidebarTrigger className="-me-1 text-muted-foreground" aria-label={t('nav.hideSidebar')} />}
				</div>
			</SidebarHeader> : <SidebarHeader className="h-11 shrink-0 p-0">
				<div className="flex h-11 items-center justify-end px-3">
					<WorkspaceModeSwitch value={workspaceMode} onChange={changeWorkspaceMode} />
				</div>
			</SidebarHeader>}
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							<SidebarMenuItem key={'chat'} className="nav-highlight-host">
								<NavHighlight active={newTaskActive} />
								<SidebarMenuButton
									isActive={newTaskActive}
									data-testid="new-conversation"
									onClick={() => void handleNewTask()}
								>
									<Plus />
									<span>{t('common.new-task')}</span>
								</SidebarMenuButton>
							</SidebarMenuItem>
							<SidebarMenuItem className="nav-highlight-host">
								<NavHighlight active={false} />
								<SidebarMenuButton data-testid="open-conversation-search" className="group/search" onClick={() => setSearchOpen(true)}>
									<Search />
									<span className="flex-1">{t('conversationSearch.nav')}</span>
									<Kbd className="opacity-0 transition-opacity group-hover/search:opacity-100 group-focus-visible/search:opacity-100">{isMac ? '⌘K' : 'Ctrl K'}</Kbd>
								</SidebarMenuButton>
							</SidebarMenuItem>
							{offers('programs') && <ProjectsNavItem />}
							<SidebarMenuItem key={'schedule'} className="nav-highlight-host">
								<NavHighlight active={location.pathname.startsWith('/schedule')} />
								<SidebarMenuButton
									id="tour-schedule-nav"
									isActive={location.pathname.startsWith('/schedule')}
									onClick={() => navigate('/schedule')}
								>
									<CalendarClock />
									<span>{t('schedule.title')}</span>
								</SidebarMenuButton>
							</SidebarMenuItem>
							{!covey && offers('browser') && <SidebarMenuItem key={'browser'} className="nav-highlight-host">
								<NavHighlight active={location.pathname.startsWith('/browser')} />
								<SidebarMenuButton
									id="tour-browser-nav"
									isActive={location.pathname.startsWith('/browser')}
									onClick={() => navigate('/browser',{state:{browserReturnTo:location.pathname.startsWith('/browser')?(location.state as {browserReturnTo?:string}|null)?.browserReturnTo:location.pathname+location.search}})}
								>
									<Globe />
									<span>{t('common.browser')}</span>
								</SidebarMenuButton>
							</SidebarMenuItem>}
							{/* 固定显示：连不上或未开放时由页面内说明，入口不随网络出现或消失。 */}
							<SidebarMenuItem key={'images'} className="nav-highlight-host">
								<NavHighlight active={location.pathname.startsWith('/images')} />
								<SidebarMenuButton
									data-testid="images-nav"
									isActive={location.pathname.startsWith('/images')}
									onClick={() => navigate('/images')}
								>
									<Images />
									<span>{t('images.title')}</span>
								</SidebarMenuButton>
							</SidebarMenuItem>
							{/* Covey 模式只剩技能中心：直接放在一级导航，不再折叠进「更多」。 */}
							{covey ? <SidebarMenuItem className="nav-highlight-host">
								<NavHighlight active={location.pathname.startsWith('/skill')} />
								<SidebarMenuButton
									id="tour-skills-nav"
									isActive={location.pathname.startsWith('/skill')}
									onClick={() => navigate('/skill')}
								>
									<BookText />
									<span>{t('common.skill-hub')}</span>
								</SidebarMenuButton>
							</SidebarMenuItem> : <>
							{/* 更多：技能中心、知识库收进可展开分组。展开状态记在本机；
							    当前页面在分组内时自动展开，菜单命令（如 工具 › 技能中心）跳转后同样可见。 */}
							<SidebarMenuItem className="nav-highlight-host">
								<NavHighlight active={false} />
								<SidebarMenuButton
									data-testid="nav-more-toggle"
									aria-expanded={moreOpen}
									aria-controls="nav-more-group"
									onClick={toggleMore}
								>
									<Ellipsis />
									<span className="flex-1">{t('nav.more')}</span>
									<ChevronDown aria-hidden className="nav-more-chevron size-4 text-muted-foreground" data-open={moreOpen} />
								</SidebarMenuButton>
							</SidebarMenuItem>
							<li id="nav-more-group" className="nav-more-group" data-open={moreOpen} data-testid="nav-more-group" aria-label={t('nav.moreGroup')} inert={!moreOpen}>
								<div className="nav-more-inner">
									<SidebarMenu className="pt-1">
										<SidebarMenuItem className="nav-highlight-host">
											<NavHighlight active={location.pathname.startsWith('/skill')} />
											<SidebarMenuButton
												id="tour-skills-nav"
												isActive={location.pathname.startsWith('/skill')}
												onClick={() => navigate('/skill')}
											>
												<BookText />
												<span>{t('common.skill-hub')}</span>
											</SidebarMenuButton>
										</SidebarMenuItem>
										<SidebarMenuItem className="nav-highlight-host">
											<NavHighlight active={location.pathname.startsWith('/knowledge')} />
											<SidebarMenuButton
												data-testid="knowledge-nav"
												isActive={location.pathname.startsWith('/knowledge')}
												onClick={() => navigate('/knowledge')}
											>
												<Database />
												<span>{t('knowledgeLocal.nav')}</span>
											</SidebarMenuButton>
										</SidebarMenuItem>
									</SidebarMenu>
								</div>
							</li>
							</>}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
				{/* 历史会话：菜单项之下（Covey 定制，自聊天页侧栏迁入） */}
				<SidebarProjects />
				<SessionListSection />
			</SidebarContent>
			<SidebarFooter className="border-t border-(--sidebar-hairline) px-2 py-1.5">
				<SidebarNewYear />
				{offers('updates') && <SidebarUpdate />}
				<div className="flex items-center gap-0.5">
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<SidebarMenuButton ref={accountMenuRef} data-testid="account-menu-trigger" className="h-10 w-auto min-w-0 flex-1 rounded-lg px-2 hover:bg-(--row-hover)">
								<Avatar className="size-6 rounded-full">
									<AvatarImage src={avatarUrl ?? undefined} alt={accountName} />
									<AvatarFallback className="rounded-full bg-(--clay) text-[11px] font-medium text-white">
										{accountName.slice(0, 1).toUpperCase()}
									</AvatarFallback>
								</Avatar>
								<span className="flex min-w-0 flex-1 items-baseline gap-1 text-start text-[14px] text-foreground">
									<span className="min-w-0 truncate" title={accountName}>{accountName}</span>
									{account.data && <span data-testid="account-plan" className="shrink-0 text-xs text-muted-foreground">· {subscriptionName(account.data.subscription)}</span>}
								</span>
								<ChevronDown className="size-4 text-muted-foreground" />
							</SidebarMenuButton>
						</DropdownMenuTrigger>
						<DropdownMenuContent side="top" align="start" className="tora-account-menu w-64">
							<DropdownMenuItem onClick={() => setMessagesOpen(true)}>
								<Mail /><span className="flex-1">{t('inbox.title')}</span>
								{unread > 0 && <span className="text-xs text-muted-foreground">{unread}</span>}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => showSettings('general')}
							>
								<Settings />
								<span>{t('common.settings')}</span>
							</DropdownMenuItem>
							<DropdownMenuItem data-testid="open-quota" onSelect={() => showSettings('quota')}>
								<Gauge />
								<span>{t('quotaSettings.viewQuota')}</span>
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => setLanguageOpen(true)}>
								<Languages />
								<span>{t('settings.general.language.title')}</span>
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem data-testid="account-sign-out" onSelect={() => void signOutAccount().catch(() => toast.error(t('common.error')))}>
								<LogOut />
								<span>{t('settings.account.logout')}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					{account.signedIn && <SidebarQuota key={account.accountVersion} account={account} triggerRef={quotaRingRef} onViewAll={() => showSettings('quota', true)} />}
				</div>
			</SidebarFooter>
		</Sidebar>
			{/* key=settingsTab：同一 tab 重开时靠 open effect 复位；不同 tab 重挂载强制切换 */}
			{messagesOpen && <Suspense fallback={null}><MessagesDialog onClose={() => setMessagesOpen(false)} /></Suspense>}
			{languageOpen && <Suspense fallback={null}><LanguageDialog onClose={() => setLanguageOpen(false)} fallbackFocus={() => accountMenuRef.current} /></Suspense>}
			{searchOpen && <Suspense fallback={null}><SearchConversationsDialog open={searchOpen} onOpenChange={setSearchOpen} agentId={searchAgentId} sessions={searchSessions} /></Suspense>}
			{importOpen && <Suspense fallback={null}><SessionImportDialog onClose={() => setImportOpen(false)} /></Suspense>}
			{settingsOpen && (
				<Suspense fallback={null}>
					<SettingsDialog
						key={settingsTab}
						open={settingsOpen}
						onOpenChange={handleSettingsOpenChange}
						initialTab={settingsTab}
						returnFocusRef={settingsFromRing ? quotaRingRef : accountMenuRef}
						onImportSessions={offers('sessionImport') ? () => { handleSettingsOpenChange(false); setImportOpen(true); } : undefined}
					/>
				</Suspense>
			)}
		</>
	);
}
