import {
	BotMessageSquare,
	Cable,
	CalendarClock,
	type LucideIcon,
	Check,
	Ellipsis,
	FileDown,
	FileText,
	Folder,
	FolderInput,
	FolderMinus,
	FolderPlus,
	MessageSquareDashed,
	Pencil,
	Pin,
	PinOff,
	Trash2,
	Users,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import {sessionHistoryKind} from '../../../../../core/src/session-mode.js';
import type { SessionRecord, SessionSourceKind, SessionView } from '@/api';
import type { SessionFolder } from '@/api/sessionFolders';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { RenameSessionDialog } from '@/components/dialog/RenameSessionDialog';
import { NavHighlight } from '@/components/layout/NavHighlight';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty';
import {
	SidebarGroup,
	SidebarGroupAction,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
} from '@/components/ui/sidebar';
import { useAgents } from '@/hooks/useAgents';
import { useSessionFolders } from '@/hooks/useSessionFolders';
import { useSessions } from '@/hooks/useSessions';
import { useTranslation } from '@/i18n/useI18n.ts';
import { canExportPdf, exportConversation } from '@/lib/exportConversationAction';
import { dissolveMessage, messageMotionEnabled } from '@/lib/messageSand';
import {
	filterByFolder,
	type FolderFilter,
	folderCounts,
	folderOf,
	loadFolderFilter,
	saveFolderFilter,
	SESSION_DRAG_TYPE,
} from '@/lib/sessionFolders';
import { orderSessionsForSidebar, pinnedAt } from '@/lib/sessionPins';
import { cn } from '@/lib/utils';

// Icon per session origin, shown only when a sidebar mixes sources.
const SOURCE_ICON: Record<SessionSourceKind, LucideIcon> = {
	user: BotMessageSquare,
	schedule: CalendarClock,
	channel: Cable,
	team: Users,
};

/** Parse `/chat/:agentId/:sessionId?` out of the location. */
function parseChatPath(pathname: string): {
	agentId: string | null;
	sessionId: string | null;
} {
	const m = pathname.match(/^\/chat(?:\/([\w-]+))?(?:\/([\w-]+))?/);
	return { agentId: m?.[1] ?? null, sessionId: m?.[2] ?? null };
}

/**
 * 历史会话列表（Covey 定制）：挂在全局侧栏「Skill中心」下方。
 * 会话归属的 agent 取自当前 URL；不在 /chat 路由时回退到第一个智能体。
 *
 * 一级：会话本身。置顶的对话固定在最上方（最近置顶的在前），其余按 updated_at desc。
 */
export function SessionListSection() {
	const navigate = useNavigate();
	const location = useLocation();
	const routeBase = '/chat';
	const { t } = useTranslation();
	const { agents } = useAgents();
	const { agentId: urlAgentId, sessionId: urlSessionId } = parseChatPath(location.pathname);
	const agentId = urlAgentId ?? agents[0]?.id ?? null;
	const {
		sessions,
		refetch: refetchSessions,
		update: updateSession,
		remove: removeSession,
	} = useSessions(agentId);

	const [renameOpen, setRenameOpen] = useState(false);
	const [renameSession, setRenameSession] = useState<SessionRecord | null>(null);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [sessionToDelete, setSessionToDelete] = useState<SessionRecord | null>(null);
	const [deletingSession, setDeletingSession] = useState<{ agentId: string; view: SessionView } | null>(null);
	// 右键与「更多」按钮共用同一个菜单；记录当前打开的是哪一行。
	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	const sessionRows = useRef(new Map<string, HTMLLIElement>());
	// 文件夹：筛选（存本机）、新建/重命名对话框、删除确认、拖放高亮。
	const { folders, create: createFolder, rename: renameFolder, remove: removeFolder } = useSessionFolders();
	const [folderFilter, setFolderFilterState] = useState<FolderFilter>(loadFolderFilter);
	const setFolderFilter = (next: FolderFilter) => { setFolderFilterState(next); saveFolderFilter(next); };
	const [folderDialog, setFolderDialog] = useState<{ folder?: SessionFolder; moveSessionId?: string } | null>(null);
	const [folderToDelete, setFolderToDelete] = useState<SessionFolder | null>(null);
	const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
	const [dropTarget, setDropTarget] = useState<string | null>(null);
	const deletionController = useRef<AbortController | null>(null);
	const deletionBusy = useRef(false);
	const mounted = useRef(true);
	const latestLocation = useRef(location);
	useEffect(() => {
		latestLocation.current = location;
		deletionController.current?.abort();
	}, [location]);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; deletionController.current?.abort(); };
	}, []);
	// 删除请求会立即刷新共享列表；暂存同一个 key 的条目，直到沙化和收起结束。
	const visibleSessions = useMemo(() => deletingSession?.agentId === agentId
		&& !sessions.some(view => view.session.id === deletingSession.view.session.id)
		? [...sessions, deletingSession.view] : sessions, [sessions, deletingSession, agentId]);
	// 置顶在前，其余按 updated_at desc；服务端顺序不含置顶，所以总在这里排。
	const historyKind = 'work';
	const routeQuery = '';
	const sortedSessions = useMemo<SessionView[]>(
		() => orderSessionsForSidebar(visibleSessions.filter(view=>sessionHistoryKind(view.session.config)===historyKind)),
		[visibleSessions,historyKind],
	);

	const handleDeleteSession = async (sessionId: string) => {
		const view = sessions.find(item => item.session.id === sessionId);
		if (!agentId || !view || deletionBusy.current) return;
		deletionBusy.current = true;
		const controller = new AbortController();
		deletionController.current = controller;
		setDeletingSession({ agentId, view });
		try {
			await removeSession(sessionId, async () => {
				if (!mounted.current) return;
				setDeleteOpen(false);
				const row = sessionRows.current.get(sessionId);
				if (controller.signal.aborted || !row?.isConnected) return;
				try {
					try { await dissolveMessage(row, controller.signal); }
					catch { /* 截图失败仍可收起条目。 */ }
					if (controller.signal.aborted || !row.isConnected) return;
					const gap = row.nextElementSibling ? Number.parseFloat(getComputedStyle(row.parentElement!).rowGap) || 0 : 0;
					const animation = row.animate?.([
						{ height: `${row.getBoundingClientRect().height}px`, opacity: 0, overflow: 'hidden', marginBottom: '0px' },
						{ height: '0px', opacity: 0, overflow: 'hidden', marginBottom: `${-gap}px` },
					], { duration: messageMotionEnabled() ? 300 : 0, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' });
					if (animation) {
						const cancel = () => animation.cancel();
						controller.signal.addEventListener('abort', cancel, { once: true });
						try { await animation.finished; } catch { /* 切换页面会取消动画。 */ }
						finally { controller.signal.removeEventListener('abort', cancel); }
					}
				} catch { /* 视觉失败不能阻止已成功的删除与跳转。 */ }
			});
			// 动画期间用户可能已打开另一条对话，不能将新页面带回空白页。
			if (mounted.current && latestLocation.current.key === location.key && sessionId === urlSessionId) {
				navigate(`${routeBase}/${agentId}${routeQuery}`, { replace: true });
			}
		} catch {
			// 请求层已显示错误；保留原条目，不触发粒子或吞掉其它对话。
		} finally {
			if (mounted.current) setDeletingSession(null);
			if (deletionController.current === controller) deletionController.current = null;
			deletionBusy.current = false;
		}
	};

	const togglePinned = async (session: SessionRecord) => {
		if (!agentId) return;
		try { await updateSession(session.id, { pinned: !session.config.pinned_at }); }
		catch { /* 请求层已提示错误；列表保持原状。 */ }
	};

	const folderIds = useMemo(() => new Set(folders.map(folder => folder.id)), [folders]);
	const activeFilter: FolderFilter = folderFilter === 'all' || folderFilter === 'none' || folderIds.has(folderFilter) ? folderFilter : 'all';
	const counts = useMemo(() => folderCounts(sortedSessions, folderIds), [sortedSessions, folderIds]);
	const shownSessions = useMemo(() => filterByFolder(sortedSessions, activeFilter, folderIds), [sortedSessions, activeFilter, folderIds]);

	const moveToFolder = async (sessionId: string, folderId: string | null) => {
		if (!agentId) return;
		try { await updateSession(sessionId, { folder_id: folderId }); }
		catch { /* 请求层已提示错误；列表保持原状。 */ }
	};

	const showSourceIcons = useMemo(
		() => new Set(sortedSessions.map((v) => v.session.origin.type)).size > 1,
		[sortedSessions],
	);

	const renderSession = (view: SessionView) => {
		const session = view.session;
		const SourceIcon = SOURCE_ICON[session.origin.type] ?? BotMessageSquare;
		const active = urlSessionId === session.id;
		const deleting = deletingSession?.agentId === agentId && deletingSession.view.session.id === session.id;
		const pinned = !!pinnedAt(view);
		return (
			<SidebarMenuItem
				key={session.id}
				ref={node => { if (node) sessionRows.current.set(session.id, node); else sessionRows.current.delete(session.id); }}
				data-session-delete={session.id}
				data-pinned={pinned || undefined}
				data-folder={folderOf(view, folderIds) ?? undefined}
				aria-busy={deleting || undefined}
				className="nav-highlight-host"
				draggable={!deleting && folders.length > 0}
				onDragStart={event => {
					event.dataTransfer.setData(SESSION_DRAG_TYPE, session.id);
					event.dataTransfer.effectAllowed = 'move';
				}}
				onContextMenu={event => {
					if (deleting) return;
					event.preventDefault();
					setMenuSessionId(session.id);
				}}
			>
				<NavHighlight active={active} />
				<SidebarMenuButton
					className="text-sidebar-foreground transition-colors duration-150 disabled:opacity-100 group-has-data-[sidebar=menu-action]/menu-item:pr-16"
					isActive={active}
					disabled={deleting}
					onClick={() => navigate(`${routeBase}/${agentId}/${session.id}${routeQuery}`)}
				>
					{showSourceIcons && <SourceIcon />}
					<span className="truncate">
						{session.config.name || t('chat.newConversation')}
					</span>
				</SidebarMenuButton>
				{pinned && (
					// 低调的置顶标识：悬停或打开菜单时让位给「更多」按钮。
					<span
						data-testid="session-pin-mark"
						role="img"
						aria-label={t('conversationList.pinned')}
						title={t('conversationList.pinned')}
						className="pointer-events-none absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center text-sidebar-foreground/45 transition-opacity duration-150 group-hover/menu-item:opacity-0 group-has-focus-visible/menu-item:opacity-0 group-has-[[aria-expanded=true]]/menu-item:opacity-0"
					>
						<Pin className="size-3 rotate-45" aria-hidden />
					</span>
				)}
				<DropdownMenu
					open={menuSessionId === session.id}
					onOpenChange={open => setMenuSessionId(open ? session.id : current => current === session.id ? null : current)}
				>
					<DropdownMenuTrigger asChild disabled={deleting}>
						<SidebarMenuAction className="md:opacity-0 group-hover/menu-item:opacity-100 group-has-focus-visible/menu-item:opacity-100 aria-expanded:opacity-100 peer-data-active/menu-button:text-sidebar-accent-foreground">
							<Ellipsis />
						</SidebarMenuAction>
					</DropdownMenuTrigger>
					<DropdownMenuContent className="w-auto" side="right" align="start">
						<DropdownMenuItem onClick={() => void togglePinned(session)}>
							{pinned ? <PinOff /> : <Pin />}
							{pinned ? t('session-menu.unpin') : t('session-menu.pin')}
						</DropdownMenuItem>
						<DropdownMenuItem
							onClick={() => {
								setRenameSession(session);
								setRenameOpen(true);
							}}
						>
							<Pencil />
							{t('session-menu.rename')}
						</DropdownMenuItem>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger data-testid="session-move">
								<FolderInput />
								{t('conversationFolders.moveTo')}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="max-h-80 overflow-y-auto">
								{folders.map(folder => {
									const here = folderOf(view, folderIds) === folder.id;
									return (
										<DropdownMenuItem key={folder.id} disabled={here} onClick={() => void moveToFolder(session.id, folder.id)}>
											<Folder />
											<span className="max-w-48 truncate">{folder.name}</span>
											{here && <Check className="ml-auto" />}
										</DropdownMenuItem>
									);
								})}
								{folderOf(view, folderIds) && (
									<DropdownMenuItem onClick={() => void moveToFolder(session.id, null)}>
										<FolderMinus />
										{t('conversationFolders.removeFromFolder')}
									</DropdownMenuItem>
								)}
								{folders.length > 0 && <DropdownMenuSeparator />}
								<DropdownMenuItem onClick={() => setFolderDialog({ moveSessionId: session.id })}>
									<FolderPlus />
									{t('conversationFolders.newFolderEllipsis')}
								</DropdownMenuItem>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger data-testid="session-export">
								<FileDown />
								{t('session-menu.export')}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent>
								<DropdownMenuItem onClick={() => agentId && void exportConversation({ sessionId: session.id, agentId, title: session.config.name || t('chat.newConversation'), format: 'markdown' })}>
									<FileText />
									{t('session-menu.exportMarkdown')}
								</DropdownMenuItem>
								{canExportPdf() && (
									<DropdownMenuItem onClick={() => agentId && void exportConversation({ sessionId: session.id, agentId, title: session.config.name || t('chat.newConversation'), format: 'pdf' })}>
										<FileDown />
										{t('session-menu.exportPdf')}
									</DropdownMenuItem>
								)}
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							variant="destructive"
							disabled={!!deletingSession}
							onClick={() => {
								setSessionToDelete(session);
								setDeleteOpen(true);
							}}
						>
							<Trash2 />
							{t('session-menu.delete')}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		);
	};


	return (
		<SidebarGroup className="app-no-drag mt-1 min-h-0 flex-1 px-2 py-0">
			<SidebarGroupLabel>{t('conversationList.title')}</SidebarGroupLabel>
			<SidebarGroupAction title={t('conversationFolders.newFolder')} aria-label={t('conversationFolders.newFolder')} data-testid="new-folder" onClick={() => setFolderDialog({})}>
				<FolderPlus />
			</SidebarGroupAction>
			{folders.length > 0 && (
				<div role="toolbar" aria-label={t('conversationFolders.filter')} data-testid="folder-filter" className="flex flex-wrap gap-1 px-1 pb-2">
					{([{ id: 'all', name: t('conversationFolders.all') }, ...folders, { id: 'none', name: t('conversationFolders.unfiled') }] as Array<{ id: string; name: string }>).map(item => {
						const real = item.id !== 'all' && item.id !== 'none';
						const folder = real ? folders.find(f => f.id === item.id) : undefined;
						const count = item.id === 'all' ? sortedSessions.length : counts.get(item.id) ?? 0;
						const chip = (
							<button
								type="button"
								data-folder-chip={item.id}
								aria-pressed={activeFilter === item.id}
								onClick={() => setFolderFilter(item.id)}
								onContextMenu={event => { if (!real) return; event.preventDefault(); setFolderMenuId(item.id); }}
								onDragOver={event => {
									if (!real || !event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return;
									event.preventDefault();
									event.dataTransfer.dropEffect = 'move';
									setDropTarget(item.id);
								}}
								onDragLeave={() => setDropTarget(current => (current === item.id ? null : current))}
								onDrop={event => {
									const id = event.dataTransfer.getData(SESSION_DRAG_TYPE);
									setDropTarget(null);
									if (!real || !id) return;
									event.preventDefault();
									void moveToFolder(id, item.id);
								}}
								className={cn(
									'flex h-6 max-w-full items-center gap-1 rounded-full border px-2 text-xs transition-colors',
									activeFilter === item.id
										? 'border-transparent bg-sidebar-accent text-sidebar-accent-foreground'
										: 'border-sidebar-border text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
									dropTarget === item.id && 'border-primary bg-primary/10 text-sidebar-foreground ring-2 ring-primary/30',
								)}
							>
								{real && <Folder className="size-3 shrink-0" aria-hidden />}
								<span className="truncate">{item.name}</span>
								<span className="shrink-0 tabular-nums opacity-60">{count}</span>
							</button>
						);
						if (!folder) return <span key={item.id} className="min-w-0">{chip}</span>;
						return (
							<DropdownMenu key={item.id} open={folderMenuId === item.id} onOpenChange={open => setFolderMenuId(open ? item.id : null)}>
								<DropdownMenuTrigger asChild>
									<span className="min-w-0" onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}>{chip}</span>
								</DropdownMenuTrigger>
								<DropdownMenuContent className="w-auto" side="right" align="start">
									<DropdownMenuItem onClick={() => setFolderDialog({ folder })}>
										<Pencil />
										{t('conversationFolders.rename')}
									</DropdownMenuItem>
									<DropdownMenuItem variant="destructive" onClick={() => setFolderToDelete(folder)}>
										<Trash2 />
										{t('conversationFolders.delete')}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						);
					})}
				</div>
			)}
			<SidebarGroupContent className="flex min-h-0 flex-1 flex-col">
				<div className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
					{sortedSessions.length > 0 && shownSessions.length === 0 ? (
						<div data-testid="folder-empty" className="px-3 py-6 text-center text-[13px] leading-5 text-muted-foreground">
							<p className="font-medium text-sidebar-foreground/80">{t(activeFilter === 'none' ? 'conversationFolders.unfiledEmpty' : 'conversationFolders.empty')}</p>
							{activeFilter !== 'none' && <p className="mt-1">{t('conversationFolders.emptyHint')}</p>}
						</div>
					) : sortedSessions.length === 0 ? (
						<Empty className="border-none py-4 min-h-50">
							<EmptyHeader>
								<EmptyMedia variant="icon" className="text-primary">
									<MessageSquareDashed />
								</EmptyMedia>
								<EmptyTitle>{t('chat.session.emptyTitle')}</EmptyTitle>
								<EmptyDescription>
									{agentId
										? t('chat.session.emptyHasAgent')
										: t('chat.session.emptyNoAgent')}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : <SidebarMenu>{shownSessions.map(renderSession)}</SidebarMenu>}
				</div>
			</SidebarGroupContent>

			<RenameSessionDialog
				open={renameOpen}
				onOpenChange={setRenameOpen}
				// 未命名会话显示「新对话」而不是生硬的会话 id
				currentName={renameSession?.config.name || t('chat.newConversation')}
				onConfirm={async (name) => {
					if (!renameSession) return;
					await updateSession(renameSession.id, { name });
					await refetchSessions();
				}}
			/>
			<RenameSessionDialog
				open={!!folderDialog}
				onOpenChange={open => { if (!open) setFolderDialog(null); }}
				currentName={folderDialog?.folder?.name ?? ''}
				maxLength={40}
				texts={{
					title: t(folderDialog?.folder ? 'conversationFolders.renameTitle' : 'conversationFolders.createTitle'),
					description: t(folderDialog?.folder ? 'conversationFolders.renameDesc' : 'conversationFolders.createDesc'),
					label: t('conversationFolders.nameLabel'),
					placeholder: t('conversationFolders.namePlaceholder'),
				}}
				onConfirm={async (name) => {
					const target = folderDialog;
					if (target?.folder) { await renameFolder(target.folder.id, name); return; }
					const folder = await createFolder(name);
					if (target?.moveSessionId) await moveToFolder(target.moveSessionId, folder.id);
				}}
			/>
			<DeleteDialog
				open={!!folderToDelete}
				onOpenChange={open => { if (!open) setFolderToDelete(null); }}
				title={t('common.deleteTitle', { entity: t('conversationFolders.entity'), name: folderToDelete?.name ?? '' })}
				description={t('conversationFolders.deleteDesc')}
				confirmLabel={t('conversationFolders.delete')}
				onConfirm={async () => {
					const folder = folderToDelete;
					if (!folder) return;
					await removeFolder(folder.id);
					if (activeFilter === folder.id) setFolderFilter('all');
					setFolderToDelete(null);
				}}
			/>
			<DeleteDialog
				open={deleteOpen}
				onOpenChange={setDeleteOpen}
				title={t('common.deleteTitle', {
					entity: t('dialog-session-delete.entity'),
					// 与列表一致：未命名会话显示「新对话」，绝不把会话 id 亮给用户
					name: sessionToDelete?.config.name || t('chat.newConversation'),
				})}
				description={t('common.deleteDescription')}
				confirmLabel={t('dialog-session-delete.confirm')}
				onConfirm={async () => {
					if (sessionToDelete) await handleDeleteSession(sessionToDelete.id);
				}}
			/>
		</SidebarGroup>
	);
}
