import type { ContentBlock } from '@agentscope-ai/agentscope/message';
import type { PermissionContext } from '@agentscope-ai/agentscope/permission';
import type { TaskContext } from '@agentscope-ai/agentscope/state';
import {
	BookText,
	Database,
	GitCompare,
	Globe,
	ChevronRight,
	CircleCheck,
	History,
	ListTodo,
	MessageCircleDashed,
	PanelRight,
	PanelsTopLeft,
	RotateCcw,
	Waypoints,
	Webhook,
	ShieldCheck,
	SquareTerminal,
	UsersRound,
	X,
} from 'lucide-react';
import { lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import type {
	ChatModelConfig,
	PermissionMode,
	SessionKnowledgeConfig,
	UpdateSessionRequest,
} from '@/api';
import { sessionApi, skillApi } from '@/api';
import { projectApi } from '@/api/projects';
import MCPSvg from '@/assets/images/mcp.svg?react';
import { ChatContent } from '@/components/chat/ChatContent.tsx';
import { MessageQueue } from '@/components/chat/MessageQueue';
import { QuestionPanel } from '@/components/chat/QuestionPanel';
import { QuietModelNotice } from '@/components/chat/QuietModelNotice';
import { RunningAgents } from '@/components/chat/RunningAgents';
import { RunningCommands } from '@/components/chat/RunningCommands';
import type { SlashItem } from '@/components/chat/SlashCommandMenu';
import { SubagentHitlCard } from '@/components/chat/SubagentHitlCard';
import { ShareLinkDialog } from '@/components/dialog/ShareLinkDialog';
import { OpenSidebar } from '@/components/layout/OpenSidebar';
import { WindowDragRegion } from '@/components/layout/WindowDragRegion';
import { PanelDock, type PanelDescriptor, type PanelKey } from '@/components/panel/PanelDock.tsx';
import { ComputerAccessCard } from '@/components/permissions/ComputerAccessCard';
import { KnowledgeBaseParametersPopover } from '@/components/popover/KnowledgeBaseParametersPopover';
import { ThreadNotices } from '@/components/project/ProjectNotices';
import { ProjectScope, threadPath, useProjectScope } from '@/components/project/ProjectScope';
import { ThreadPlan } from '@/components/project/ThreadPlan';
import { ThreadStatus } from '@/components/project/ThreadStatus';
import { LlmSelect } from '@/components/select/LlmSelect';
import { PermissionModeSelect } from '@/components/select/PermissionModeSelect.tsx';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	ResizablePanel,
	ResizablePanelGroup,
} from '@/components/ui/resizable.tsx';
import { useAgents } from '@/hooks/useAgents';
import { isChatModelAvailable, useAvailableModels } from '@/hooks/useAvailableModels';
import { useCoveyData } from '@/hooks/useCoveyData';
import { useKnowledgeBaseMiddlewareSchema } from '@/hooks/useKnowledgeBaseMiddlewareSchema';
import { useKnowledgeBases } from '@/hooks/useKnowledgeBases';
import { useMessageBranches } from '@/hooks/useMessageBranches';
import { useMessageQueue } from '@/hooks/useMessageQueue';
import { useMessages } from '@/hooks/useMessages';
import {useMotionSettings} from '@/hooks/useMotionSettings';
import { useProject } from '@/hooks/useProjects';
import { useRoleModel } from '@/hooks/useRoleModel';
import { useRunningAgents, useRunningCommands } from '@/hooks/useRunningCommands';
import { useSessions } from '@/hooks/useSessions';
import { useReportVisibleSession } from '@/hooks/useTaskNotifications';
import { useWorkspace } from '@/hooks/useWorkspace.ts';
import { useWorkspaceStatus } from '@/hooks/useWorkspaceStatus';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { BLOCKED_QUOTA_REFRESH_MS, requestQuotaRefresh } from '@/lib/accountSync';
import {takeBrowserPanel} from '@/lib/browserStart';
import { CHAT_ATTACHMENT_ACCEPT, processChatAttachment } from '@/lib/chatFileAttachments';
import { useComputerAccess } from '@/lib/computerAccess';
import { sendChatText } from '@/lib/insertChatText';
import { canPreview, conversationPreviews, NONE as NO_PREVIEWS } from '@/lib/livePreview';
import { OPEN_PANEL_EVENT, type PanelOpenDetail } from '@/lib/openPanel';
import { openSettings } from '@/lib/openSettings';
import {normalizePanelLayout,openPanelInLayout,closePanelInLayout,readPanelVisibility,rememberPanelVisibility} from '@/lib/panelTabs';
import { attempt } from '@/lib/projectError';
import { getProjectDisplayName, PROJECT_NAMES_CHANGED_EVENT } from '@/lib/projectNaming';
import { openAgeReminder, useAgeHeld, useAskRegionAfter, useRegionClosed } from '@/lib/regionAccess';
import { ReplyFeedbackScope } from '@/lib/replyFeedbackScope';
import { canResearch } from '@/lib/research';
import { offers, type ComputerFeature } from '@/lib/runtime';
import { maskTitle } from '@/lib/secretScope';
import { isTemporarySession, temporaryDraftPath } from '@/lib/temporaryChat';
import { canUseCoveyModel, canUseWorkModel, coveyMonthlyExhausted, freeAnswersReturnAt, modelAvailable, modelRequirementLabel, needsAllowance, quotaReturnsAt } from '@/lib/tochatModels';
import { isBuiltinCredential } from '@/lib/tochatModels';
import {restoreUIState,useUICheckpoint} from '@/lib/uiCheckpoint';
import { defaultPermissionFor, panelAllowedIn, sessionWorkspaceMode, setWorkspaceMode, useWorkspaceMode, type WorkspaceMode } from '@/lib/workspaceMode';
import { getToken } from '@/utils/authStore';
import { syncBuiltinModelAuth } from '@/utils/modelSync';

// 侧栏内容不属于首屏；只在用户真正打开时下载和解析对应模块。
const BrowserPanel = lazy(async () => ({ default: (await import('@/components/panel/BrowserPanel')).BrowserPanel }));
const CheckpointPanel = lazy(async () => ({ default: (await import('@/components/panel/CheckpointPanel')).CheckpointPanel }));
const DiffPanel = lazy(async () => ({ default: (await import('@/components/panel/DiffPanel')).DiffPanel }));
const KnowledgeBasePanel = lazy(async () => ({ default: (await import('@/components/panel/KnowledgeBasePanel')).KnowledgeBasePanel }));
const LivePreviewPanel = lazy(async () => ({ default: (await import('@/components/panel/LivePreviewPanel')).LivePreviewPanel }));
const McpPanel = lazy(async () => ({ default: (await import('@/components/panel/McpPanel')).McpPanel }));
const PermissionPanel = lazy(async () => ({ default: (await import('@/components/panel/PermissionPanel')).PermissionPanel }));
const SkillPanel = lazy(async () => ({ default: (await import('@/components/panel/SkillPanel')).SkillPanel }));
/** "3/7 Update the tests": how far the plan is and what is being done now. */
function planStepOf(plan: TaskContext | null): string | undefined {
	const at = plan?.tasks.findIndex(task => task.state === 'in_progress') ?? -1;
	return plan && at >= 0 && plan.tasks.length > 1 ? `${at + 1}/${plan.tasks.length} ${maskTitle(plan.tasks[at].subject)}` : undefined;
}

const TaskPanel = lazy(async () => ({ default: (await import('@/components/panel/TaskPanel')).TaskPanel }));
const TeamPanel = lazy(async () => ({ default: (await import('@/components/panel/TeamPanel')).TeamPanel }));
const TerminalPanel = lazy(async () => ({ default: (await import('@/components/panel/TerminalPanel')).TerminalPanel }));
const HooksPanel = lazy(async () => ({ default: (await import('@/components/panel/HooksPanel')).HooksPanel }));

/** Panels that need something only a computer program has. */
const PANEL_NEEDS: Record<string, ComputerFeature> = { browser: 'browser', terminal: 'terminal', hooks: 'programs', mcp: 'programs' };

interface ChatViewportProps {
	/**
	 * The agent that owns the session being viewed. May be the
	 * user-facing leader agent or — when drilled into a team member
	 * via the URL's `:memberId` slot — a worker agent.
	 */
	agentId: string | null;
	/**
	 * The session whose messages, model config, permission mode, and
	 * workspace drive every control rendered here. May be ``null`` when
	 * the chat was opened without a session; sending the first message
	 * will auto-create one and call ``onSessionCreated``.
	 */
	sessionId: string | null;
	/**
	 * Optional hook invoked when a server-side change to this session
	 * or its team arrives on the SSE stream. The outer page owns the
	 * session list that backs the sidebar, so it must be told to
	 * refetch too; passing this callback wires that signal up.
	 */
	onSessionsChanged?: () => void;
	/**
	 * Called when the user sends into a session that didn't exist yet
	 * and a brand-new one was created on the server. The outer page is
	 * expected to navigate the URL to point at the new id so a page
	 * reload lands the user back in the conversation they just started.
	 */
	onSessionCreated?: (sessionId: string) => void;
	/** On the page of a project: its chat with the coordinator. The page has its own title row and names what it is for. */
	project?: { greeting: string; note: string };
	/** Starts over where the conversation takes no more messages; without it a new chat opens. */
	onNewConversation?: () => void;
	/** Shown right above the composer. */
	composerSlot?: ReactNode;
	/** Takes the composer's place while nothing runs. */
	composerInstead?: ReactNode;
	/** A thread shown beside its project's chat: no title row and no tool panels of its own. */
	beside?: boolean;
}

/** localStorage key holding the dock layout across page navigations. */
const PANEL_LAYOUT_KEY = 'chat_panel_layout';

// Typed as a full Record so adding a PanelKey without listing it here
// is a compile error rather than a silently unrestorable panel.
const KNOWN_PANELS: Record<PanelKey, true> = {
	plan: true,
	mcp: true,
	skill: true,
	permission: true,
	knowledge: true,
	team: true,
	checkpoint: true,
	diff: true,
	preview: true,
	hooks: true,
	browser: true,
	terminal: true,
};

/** A rating is filed with the reply's text, which a temporary chat must not leave behind; an empty scope hides it. */
/** A research can take about this share of the smaller allowances; accounts without a plan have less than that in all. */
const LOW_FOR_RESEARCH = 25;
const NO_FEEDBACK = { conversationId: '', model: '' };

/**
 * Restore the persisted dock layout, dropping anything that is no
 * longer a known panel (keys get renamed/removed across releases).
 *
 * @returns The stored layout, or an empty one when absent or corrupt.
 */
function loadPanelLayout(): PanelKey[][] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(PANEL_LAYOUT_KEY) ?? '[]');
		if (!Array.isArray(parsed)) return [];
		return normalizePanelLayout(parsed);
	} catch {
		return [];
	}
}

/**
 * The right-hand main panel of the chat page — every UI element that
 * operates on a single `(agentId, sessionId)` pair lives here:
 * model selector, permission mode select, message stream, workspace
 * drawer, and the team sidebar.
 *
 * Self-contained by design. The outer page passes in the
 * `(agentId, sessionId)` it wants displayed (which may be the leader
 * session or a focused team member's session) and this component
 * does the rest — fetching the session view, syncing local UI state
 * with it, and writing changes back to the same session. Switching
 * between leader and member is just a prop change; no internal
 * branching is needed.
 *
 * @param agentId - The agent to operate on. `null` while no agent is
 *   selected yet (renders an empty / disabled state).
 * @param sessionId - The session to operate on. `null` while no
 *   session is selected yet.
 * @returns The right-side main JSX of the chat page.
 */
export function ChatViewport({ agentId, sessionId, onSessionsChanged, onSessionCreated, project: embedded, onNewConversation, composerSlot, composerInstead, beside = false }: ChatViewportProps) {
	const { t, i18n } = useTranslation();
	const scope = useProjectScope();
	const regionClosed = useRegionClosed(), ageHeld = useAgeHeld();
	const i18nLanguage = i18n.language;
	const { sessionId: requestedSessionId } = useParams();
	const navigate = useNavigate();
	const [searchParams] = useSearchParams();
	const temporary = isTemporarySession(requestedSessionId) || (!requestedSessionId && searchParams.get('temporary') === '1');
	const bare = !!embedded || beside; // part of a project's page, which has the title row and the side pane
	useReportVisibleSession(bare ? undefined : sessionId);
	const seenThread = useRef('');
	const computerAccess = useComputerAccess();
	const { agents } = useAgents();
	const agent = agents.find(item => item.id === agentId);
	const { sessions, loading: sessionsLoading, fetching: sessionsFetching, error: sessionsError, refetch: refetchSessions, update: updateSession } = useSessions(agentId, sessionId);
	const view = sessions.find(item => item.session.id === sessionId) ?? null;
	// A thread of a project: an ordinary conversation that belongs somewhere and may wait for a folder.
	const threadOf = !embedded && view?.session.config.project?.role === 'thread' ? view.session.config.project : null;
	const { project, refresh: refreshProject } = useProject(threadOf?.id ?? null);
	const thread = project?.threads.find(item => item.id === sessionId) ?? null;
	const inProject = !!embedded || !!threadOf;
	const sessionPending = !!requestedSessionId && !sessionId && (sessionsLoading || sessionsFetching || !!sessionsError);
	const {effective,clickEnabled}=useMotionSettings();
	const [quotaLive,setQuotaLive] = useState(false);
	const { groups, loading: modelsLoading, builtinQuota, builtinUnavailable, refetch: refreshAvailableModels } = useAvailableModels(quotaLive, true);
	// 打开的对话决定模式；草稿（还没有会话）跟随侧栏当前模式。
	const workspaceMode = useWorkspaceMode();
	const coveyMode = (view ? sessionWorkspaceMode(view.session.config) : workspaceMode) === 'covey';
	const { model: selectedModel, selectModel, sessionCreated: rememberCreatedSession } = useRoleModel({
		agentId, sessionId, sessionModel: view?.session.config.chat_model_config, groups, modelsLoading,
		defaultModel: agent?.data.chat_model_config, checkpointKey: 'code-model', pending: sessionPending,
	});
	// The conversation's own model, the smart input's fallback when the official model cannot answer.
	const smartModel = useMemo(() => selectedModel ? { credential_id: selectedModel.credential_id, model: selectedModel.model, type: selectedModel.type } : undefined,
		[selectedModel?.credential_id, selectedModel?.model, selectedModel?.type]); // eslint-disable-line react-hooks/exhaustive-deps -- only these fields matter
	const modelUnavailable = !!selectedModel && !modelsLoading && !isChatModelAvailable(groups, selectedModel);
	// With models configured but none picked, ask to choose one; only an empty list asks to add one.
	const hasModels = Object.values(groups).some(items => items.some(item => item.models.length > 0));
	// The selected model's context window, from its card; older sessions never saved contextSize.
	const contextWindow = useMemo(() => {
		if (!selectedModel) return null;
		for (const items of Object.values(groups)) for (const { credential, models } of items) {
			if (credential.id !== selectedModel.credential_id) continue;
			const card = models.find(model => model.name === selectedModel.model);
			if (card?.context_size) return card.context_size;
		}
		const saved = selectedModel.parameters?.contextSize;
		return typeof saved === 'number' ? saved : null;
	}, [groups, selectedModel]);
	const builtinAccountToken = getToken();
	const builtinSelected = isBuiltinCredential(selectedModel?.credential_id);
	const modelLocked = builtinSelected && !!builtinQuota && !modelAvailable(selectedModel?.model||'',builtinQuota.models,'tocode');
	const builtinBlocked = builtinSelected && (!builtinQuota?.enabled || builtinUnavailable || !(coveyMode ? canUseCoveyModel : canUseWorkModel)(selectedModel?.model||'',builtinQuota,'tocode'));
	const quotaBackAt = builtinQuota?.sharedPool ? quotaReturnsAt(builtinQuota) : null;
	const shortTime = (time?: Date | null) => time?.toLocaleString(formatLocale(i18nLanguage), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	const quotaBackText = shortTime(quotaBackAt), freeBackText = shortTime(freeAnswersReturnAt(builtinQuota));
	const allowanceNeeded = !!builtinQuota && (!builtinQuota.canUseAgent || needsAllowance(selectedModel?.model||'',builtinQuota));
	// The service answers with this model for free now, but never with thinking.
	const answersWithoutThinking = builtinSelected && !builtinBlocked && !!builtinQuota?.usedUp;
	const usedUpText = (key: 'usedUpNoThinking' | 'usedUpSwitch') => freeBackText ? t('quotaSettings.usedUpFree', { time: freeBackText }) : quotaBackText ? t(`quotaSettings.${key}Until`, { time: quotaBackText }) : t(`quotaSettings.${key}`);
	const coveyChatOnly = coveyMode && builtinSelected && coveyMonthlyExhausted(selectedModel?.model||'',builtinQuota);
	const [selectedKnowledgeConfig, setSelectedKnowledgeConfig] =
		useState<SessionKnowledgeConfig | null>(null);
	const [selectedPermissionMode, setSelectedPermissionMode] = useState<string>(()=>restoreUIState('code-permission',defaultPermissionFor(workspaceMode)));
	const [selectedCwd, setSelectedCwd] = useState<string | null>(()=>restoreUIState('code-cwd',null));
	useUICheckpoint('code-cwd',selectedCwd);useUICheckpoint('code-permission',selectedPermissionMode);
	// 草稿的权限跟随模式：Covey 默认「自动授权」，Corvo 默认「请求批准」。只在模式切换时重置，
	// 刷新后恢复的选择保持不变。
	const draftModeRef = useRef(workspaceMode);
	useEffect(() => {
		if (draftModeRef.current === workspaceMode) return;
		draftModeRef.current = workspaceMode;
		if (!sessionId) setSelectedPermissionMode(defaultPermissionFor(workspaceMode));
	}, [workspaceMode, sessionId]);
	// 打开另一个模式的对话（搜索、通知、链接）时，侧栏切到该对话所属的模式。
	const syncedModeSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (!view || syncedModeSessionRef.current === view.session.id) return;
		syncedModeSessionRef.current = view.session.id;
		draftModeRef.current = sessionWorkspaceMode(view.session.config);
		setWorkspaceMode(sessionWorkspaceMode(view.session.config));
	}, [view]);
	const [projectNamesVersion, setProjectNamesVersion] = useState(0);
	const [credentialRefetchTrigger] = useState(0);
	const [tasksContext, setTasksContext] = useState<TaskContext | null>(null);
	// Tokens the last model call carried, for the context ring under the composer.
	const [contextTokens, setContextTokens] = useState<number | null>(null);
	const [permissionContext, setPermissionContext] = useState<PermissionContext | null>(null);
	const [configPending, setConfigPending] = useState(false);
	const configLock = useRef(false);
	const configScope = useRef(0);
	useEffect(() => {
		configScope.current += 1;
		configLock.current = false;
		setConfigPending(false);
	}, [agentId, sessionId]);
	// One tool-tab dock. Old column layouts are migrated on load.
	// Persisted so leaving and returning to /chat keeps the same panels.
	const [panelLayout, setPanelLayout] = useState<PanelKey[][]>(loadPanelLayout);
	const [dockVisible,setDockVisible] = useState(() => restoreUIState('code-dock-visible',readPanelVisibility()));
	useEffect(() => rememberPanelVisibility(dockVisible), [dockVisible]);
	useUICheckpoint('code-dock-visible',dockVisible);
	const [activePanel,setActivePanel] = useState<PanelKey | null>(() => localStorage.getItem('chat_panel_active') as PanelKey | null);
	useEffect(() => {if(activePanel)localStorage.setItem('chat_panel_active',activePanel);else localStorage.removeItem('chat_panel_active');},[activePanel]);
	const [reviewFocus, setReviewFocus] = useState<{scope: string; diff: string; files: string[]} | null>(null);
	const diffScope = `${agentId}:${sessionId}`;
	const activeFocus = reviewFocus?.scope === diffScope ? reviewFocus : null;
	const [previewFocus, setPreviewFocus] = useState<{scope: string; id: string | null} | null>(null);
	const pickPreview = useCallback((id: string | null) => setPreviewFocus({ scope: diffScope, id }), [diffScope]);
	const openPanels = useMemo(() => new Set(dockVisible ? panelLayout.flat() : []), [panelLayout,dockVisible]);

	useEffect(() => {
		localStorage.setItem(PANEL_LAYOUT_KEY, JSON.stringify(panelLayout));
	}, [panelLayout]);

	// 项目改名发生在侧栏。自定义事件让当前空会话的欢迎语无需切换页面
	// 就能更新为新名称。
	useEffect(() => {
		const refreshProjectName = () => setProjectNamesVersion((version) => version + 1);
		window.addEventListener(PROJECT_NAMES_CHANGED_EVENT, refreshProjectName);
		return () => window.removeEventListener(PROJECT_NAMES_CHANGED_EVENT, refreshProjectName);
	}, []);

	// When the viewport agent differs from the outer page's selected
	// agent (i.e. user drilled into a team member), `refetchSessions`
	// only refreshes the member's session list, so we also fire the
	// parent's refetch to keep its copy in sync.
	//
	// Surfacing the team panel here is what makes a team visible at all
	// — `TeamCreate` / `AgentCreate` / `AgentInvite` are agent tools, so
	// the user never opened a dialog that could have opened the panel.
	// `team_updated` also fires on `TeamDelete` and carries no payload,
	// hence checking the refetched list rather than opening blindly.
	const handleTeamUpdated = useCallback(async () => {
		const next = await refetchSessions();
		if (next.some((v) => v.session.id === sessionId && v.team)) {
			// `openPanelInLayout`, not `togglePanel` — the latter would
			// close a panel the user already has open.
			setDockVisible(true);
			setActivePanel('team');
			setPanelLayout((layout) => openPanelInLayout(layout, 'team'));
		}
		onSessionsChanged?.();
	}, [refetchSessions, sessionId, onSessionsChanged, setDockVisible, setActivePanel]);

	// Auto-naming replaced the session's placeholder name. The outer
	// page shares this cached list whenever both are looking at the same
	// agent; when they are not — drilled into a team member — it needs
	// its own nudge.
	const handleSessionUpdated = useCallback(async () => {
		await refetchSessions();
		onSessionsChanged?.();
	}, [refetchSessions, onSessionsChanged]);

	// 上下文自动压缩提示：后端在超出 token 预算并驱逐/摘要后广播
	// context_compacted。用一个非阻塞 toast 告知用户"较早历史已被压缩"，
	// 避免他以为信息凭空消失。连续多次压缩用同一 id 覆盖，不刷屏。
	const handleModelRetry = useCallback((delayMs: number, broken: boolean) => {
		// Short waits pass unnoticed; a long one would look like a stuck task.
		if (broken || delayMs >= 3500) toast.info(t(broken ? 'chat.modelResume' : 'chat.modelRetry', { seconds: Math.round(delayMs / 1000) }), { id: `model-retry-${sessionId ?? 'anon'}`, duration: delayMs });
	}, [sessionId, t]);

	const handleContextCompacted = useCallback(
		(info: {
			evicted: number;
			compacted: boolean;
			tokensBefore: number;
			tokensAfter: number;
			budget: number;
		}) => {
			const parts: string[] = [];
			if (info.evicted > 0)
				parts.push(t('chat.context.compact.evicted', { count: info.evicted }));
			if (info.compacted) parts.push(t('chat.context.compact.compacted'));
			toast.info(t('chat.context.compact.title'), {
				id: `ctx-compact-${sessionId ?? 'anon'}`,
				description: t('chat.context.compact.description', {
					parts: parts.join(t('tool.display.group.separator')) || t('chat.context.compact.fallback'),
					before: info.tokensBefore,
					after: info.tokensAfter,
					budget: info.budget,
				}),
				duration: 6000,
			});
		},
		[sessionId, t],
	);

	// Surface the plan panel the first time a session's tasks arrive over
	// the stream, and only then — reopening it on every update would undo
	// the user closing it. `state_updated` also fires for permission-only
	// changes and always carries `tasks_context`, hence gating on a
	// non-empty task list rather than the field being present.
	const taskPanelOpenedForRef = useRef<string | null>(null);
	const handleStateUpdated = useCallback(
		(value: Record<string, unknown>) => {
			if (typeof value.context_tokens === 'number') setContextTokens(value.context_tokens);
			if (value.tasks_context) {
				const incoming = value.tasks_context as TaskContext;
				setTasksContext(incoming);
				if (incoming.tasks.length > 0 && taskPanelOpenedForRef.current !== sessionId) {
					taskPanelOpenedForRef.current = sessionId;
					setDockVisible(true);
					setActivePanel('plan');
					setPanelLayout((layout) => openPanelInLayout(layout, 'plan'));
				}
			}
			if (value.permission_context) {
				setPermissionContext(value.permission_context as PermissionContext);
				setSelectedPermissionMode((value.permission_context as PermissionContext).mode ?? 'default');
			}
		},
		[sessionId, setDockVisible, setActivePanel],
	);

	const queue = useMessageQueue(agentId, sessionId);
	const commands = useRunningCommands(sessionId);
	const workers = useRunningAgents(sessionId);
	const {
		msgs,
		loading: messagesLoading,
		phase,
		run,
		setPaused,
		send,
		whenStarted,
		resume,
		onUserConfirm,
		onSubagentConfirm,
		subagentHitl,
		userQuestion,
		answerQuestion,
		interrupt,
		reloadHistory,
		deleteMessage,
		rerun,
		reload,
		error: sendError,
	} = useMessages(agentId, sessionId, {
		viewMode: 'tocode',
		onTeamUpdated: handleTeamUpdated,
		onStateUpdated: handleStateUpdated,
		onSessionUpdated: handleSessionUpdated,
		onQueueUpdated: queue.refresh,
		onCommandsUpdated: commands.refresh,
		onAgentsUpdated: workers.refresh,
		onContextCompacted: handleContextCompacted,
		onModelRetry: handleModelRetry,
		onSessionCreated: id => { rememberCreatedSession(id); onSessionCreated?.(id); },
		// A model picked before the session exists lives only in
		// `selectedModel` — hand it to the session auto-created on the
		// first send, so the pick survives into the conversation.
		// 工作目录与权限模式同理：无会话时先记本地，建会话时一并带上。
		beforeSend: async () => {
			if (!builtinSelected) return;
			if (!builtinAccountToken || builtinAccountToken !== getToken()) throw new Error(t('modelSection.errors.loginRequired'));
			await syncBuiltinModelAuth();
			if (builtinAccountToken !== getToken()) throw new Error(t('modelSection.errors.loginRequired'));
		},
		newSessionExtras: () => ({
			...(selectedModel ? { chat_model_config: selectedModel } : {}),
			...(selectedCwd ? { cwd: selectedCwd } : {}),
			...(selectedPermissionMode !== 'default' ? { permission_mode: selectedPermissionMode } : {}),
			...(temporary ? { temporary: true } : {}),
			...(workspaceMode === 'covey' ? { workspace_mode: 'covey' as const } : {}),
		}),
	});
	useAskRegionAfter(sendError);
	// The session's model cannot change under a running reply, so a pick made meanwhile belongs to
	// the messages queued from then on, and to the conversation once it is free.
	const [nextModels, setNextModels] = useState<Record<string, ChatModelConfig>>({});
	const nextModel = sessionId ? nextModels[sessionId] ?? null : null;
	const composerModel = nextModel ?? selectedModel;
	const queueWaiting = queue.items.some(item => !item.held);
	const { enqueue, refresh: refreshQueue } = queue;
	const handleQueue = useCallback(async (content: ContentBlock[], autoContext: ContentBlock[], skills: SlashItem[], options?: { research?: boolean }) =>
		enqueue({
			view_mode: 'tocode', content, auto_context: autoContext, chat_model_config: composerModel,
			skills: skills.map(({ id, name, display_name }) => ({ id, name, display_name })),
			// The message it was waiting for never started: keep it, but let the user decide.
			held: !(await whenStarted()),
			...(options?.research ? { research: true } : {}),
		}), [enqueue, composerModel, whenStarted]);
	useEffect(() => { if (phase === 'idle') refreshQueue(); }, [phase, refreshQueue]);
	const modelLabel = useCallback((config: ChatModelConfig) => {
		for (const items of Object.values(groups)) for (const { credential, models } of items) {
			if (credential.id === config.credential_id) {
				const label = models.find(model => model.name === config.model)?.label || config.model;
				return label.split(' / ').at(-1) || label;
			}
		}
		return config.model;
	}, [groups]);
	// Deep research runs on the allowance like any other work, only much more of it: said before it starts.
	const allowanceLow = builtinSelected && !!builtinQuota && (!builtinQuota.subscription || builtinQuota.windows.some(window => window.remainingPercent <= LOW_FOR_RESEARCH));
	const research = useMemo(() => canResearch() && !coveyChatOnly
		? { note: [t('research.note'), allowanceLow ? t('research.low') : ''].filter(Boolean).join(' ') } : undefined, [t, coveyChatOnly, allowanceLow]);
	const openSession = useCallback(async (id: string, created: boolean) => {
		// The page only opens conversations it knows, so the list has to hold a new one first.
		if (created) { await refetchSessions(); onSessionsChanged?.(); }
		navigate(`/chat/${agentId}/${id}`);
	}, [agentId, navigate, refetchSessions, onSessionsChanged]);
	const [shareTarget, setShareTarget] = useState<{ sessionId: string; agentId: string; title: string } | null>(null);
	const branchOrigin = view?.session.config.branch_from;
	// The reply under way may finish; stopping it stays possible until then.
	const closed = useMemo(() => view?.session.config.conduct?.locked_at && phase === 'idle' ? { onNew: onNewConversation ?? (() => navigate(agentId ? `/chat/${agentId}` : '/chat?new=1')) } : undefined,
		[view?.session.config.conduct?.locked_at, phase, agentId, navigate, onNewConversation]);
	// A result counts as read once it stands on screen.
	useEffect(() => {
		if (!threadOf || !thread?.unread || phase !== 'idle') return;
		const key = `${thread.id}:${thread.updated_at}`;
		if (seenThread.current === key) return;
		seenThread.current = key;
		void projectApi.seen(threadOf.id, thread.id).then(refreshProject, () => {});
	}, [threadOf, thread, phase, refreshProject]);
	useEffect(() => { if (threadOf) void refreshProject(); }, [phase, threadOf?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a reply began or ended
	const originSession = branchOrigin && sessions.find(item => item.session.id === branchOrigin.session_id);
	const branches = useMessageBranches({
		agentId, sessionId, phase, msgs, rerun, reload, openSession,
		title: view?.session.config.name || t('chat.newConversation'),
		origin: branchOrigin,
		// A copy would leave the project: a thread has one state and one copy of the folder.
		inPlaceOnly: temporary || inProject,
		originName: originSession ? originSession.session.config.name : null,
	});
	const {
		mcps,
		loading: mcpsLoading,
		addMcps,
		addMcpsFromLibrary,
		removeMcp,
		skills,
		skillsLoading,
		uploadSkill,
		addSkillsFromLibrary,
		removeSkill,
	} = useWorkspace(agentId, sessionId, { loadMcp: openPanels.has('mcp') });
	const { knowledgeBases, loading: knowledgeBasesLoading } = useKnowledgeBases();
	const { schema: kbMiddlewareSchema } = useKnowledgeBaseMiddlewareSchema(
		openPanels.has('knowledge'),
	);

	// Covey 模式没有内置浏览器和知识库面板：入口不显示，外部打开请求也忽略（布局与网页标签原样保留，回到 Corvo 照旧）。
	const panelMode: WorkspaceMode = coveyMode ? 'covey' : 'corvo';
	const panelModeRef = useRef(panelMode);
	useEffect(() => { panelModeRef.current = panelMode; }, [panelMode]);

	// 外部要求打开面板：目前是 Agent 的 Browser 工具（桌面端主进程派发事件）。
	// 用 openPanelInLayout 而不是 togglePanel —— 已经打开时不能再点一下把它关掉。
	useEffect(() => {
		if (bare) return;
		const handler = (e: Event) => {
			const detail = (e as CustomEvent<PanelOpenDetail>).detail;
			const key = typeof detail === 'string' ? detail : detail?.key;
			if (!key || !(key in KNOWN_PANELS)) return;
			if (!panelAllowedIn(panelModeRef.current, key)) return;
			if (key === 'diff') setReviewFocus(typeof detail === 'object' && detail.files?.length ? {scope:diffScope,diff:detail.diff ?? '',files:detail.files} : null);
			if (key === 'preview') pickPreview(typeof detail === 'object' ? detail.preview ?? null : null);
			setDockVisible(true);
			setActivePanel(key);
			setPanelLayout((layout) => openPanelInLayout(layout, key));
		};
		window.addEventListener(OPEN_PANEL_EVENT, handler);
		const pending=takeBrowserPanel((window.location?.pathname??'')+(window.location?.search??''));
		if(pending)handler(new CustomEvent(OPEN_PANEL_EVENT,{detail:pending==='browser'?{key:pending,exclusive:true}:pending}));
		return () => window.removeEventListener(OPEN_PANEL_EVENT, handler);
	}, [diffScope, pickPreview, bare]);

	const openToolPanel = useCallback((key: PanelKey) => {
		if(key === 'diff')setReviewFocus(null);
		setDockVisible(true);setActivePanel(key);
		setPanelLayout(layout => openPanelInLayout(layout,key));
	}, [setDockVisible, setActivePanel]);

	// Close a panel (driven by the panel's own close button).
	const closePanel = useCallback((key: PanelKey) => {
		if (key === 'diff') setReviewFocus(null);
		setPanelLayout((layout) => closePanelInLayout(layout, key));
	}, []);


	// 本地导入技能：原生文件夹对话框选目录 → 后端按路径收进技能库 →
	// 有会话时顺手装进当前工作区。纯浏览器环境（无壳层桥）由对话框侧隐藏入口。
	const handleImportLocal = useCallback(async () => {
		const bridge = (window as unknown as {
			toraWindow?: { openFolderDialog: () => Promise<string | null> };
		}).toraWindow;
		if (!bridge?.openFolderDialog) {
			throw new Error(t('common.error'));
		}
		const dir = await bridge.openFolderDialog();
		if (!dir) return; // 用户取消
		const { skill } = await skillApi.importLocal(dir);
		if (agentId && sessionId) {
			await addSkillsFromLibrary([skill.id]);
		}
	}, [t, agentId, sessionId, addSkillsFromLibrary]);

	/**
	 * Persist a knowledge-base attachment change. `null` detaches every
	 * knowledge base from this session, removing the `RAGMiddleware`.
	 *
	 * Declared above `panels` (rather than alongside the other model
	 * handlers below) because `panels` is built inside `useMemo` and
	 * references this handler eagerly — a later `const` would still be
	 * in the temporal dead zone when the memo factory runs on first
	 * render.
	 *
	 * @param config - New attachment, or `null` to detach all.
	 */
	/**
	 * Persist a session config change, applying it locally only once
	 * the server accepts it.
	 *
	 * The backend rejects config writes with 409 while a chat run holds
	 * the session, so an optimistic update would leave the control
	 * showing a value the session does not have. Waiting for the
	 * response keeps the control on its previous value with no rollback
	 * bookkeeping; `client.ts` has already surfaced the error toast by
	 * the time we land in `catch`.
	 *
	 * Declared above `panels` for the same temporal-dead-zone reason as
	 * `handleKnowledgeConfigChange` below.
	 *
	 * @param body - The PATCH body.
	 * @param apply - Mirrors the change into local state on success.
	 */
	const patchConfig = useCallback(
		async (body: UpdateSessionRequest, apply?: () => void) => {
			if (!sessionId || !agentId || configLock.current) return false;
			const scope = configScope.current;
			configLock.current = true;
			setConfigPending(true);
			try {
				await updateSession(sessionId, body);
				if (scope !== configScope.current) return false;
				apply?.();
				return true;
			} catch {
				return false;
			} finally {
				if (scope === configScope.current) {
					configLock.current = false;
					setConfigPending(false);
				}
			}
		},
		[sessionId, agentId, updateSession],
	);

	const handleKnowledgeConfigChange = useCallback(
		async (config: SessionKnowledgeConfig | null) => {
			await patchConfig({ knowledge_config: config }, () =>
				setSelectedKnowledgeConfig(config),
			);
		},
		[patchConfig],
	);

	const activeCwd = view?.session.config.cwd ?? selectedCwd ?? null;
	const activeProjectName = useMemo(
		() => getProjectDisplayName(activeCwd),
		[activeCwd, projectNamesVersion],
	);

	const { status: workspaceStatus, refetch: refetchWorkspaceStatus } = useWorkspaceStatus(
		agentId,
		sessionId,
		activeCwd,
	);

	// A finished reply is the one moment the agent may have changed the
	// working tree, and it is why nothing polls for git status. Watching
	// `phase` rather than the REPLY_END event also covers the interrupt
	// timeout, which reaches idle without one.
	useEffect(()=>setQuotaLive(phase!=='idle'),[phase]);
	// While the official model can't send (no plan yet, or Credits used up), check more often than the
	// 30-second read, so a plan bought or Credits reset on iOS unlock the composer within seconds.
	useEffect(()=>{
		if(!builtinBlocked||phase!=='idle')return;
		const timer=setInterval(()=>{if(document.visibilityState==='visible')requestQuotaRefresh();},BLOCKED_QUOTA_REFRESH_MS);
		return ()=>clearInterval(timer);
	},[builtinBlocked,phase]);
	const prevPhaseRef = useRef(phase);
	// Checkpoints / hooks move for the same reason git status
	// does: a reply just finished. One trigger drives all of them.
	const tora = useCoveyData(sessionId, {
		checkpoints: openPanels.has('checkpoint'),
		hooks: openPanels.has('hooks'),
	});
	const { refresh: refreshCovey } = tora;
	useEffect(() => {
		const wasRunning = prevPhaseRef.current !== 'idle';
		prevPhaseRef.current = phase;
		if (wasRunning && phase === 'idle') {
			if (builtinSelected) refreshAvailableModels();
			void refetchWorkspaceStatus();
			void refreshCovey();
		}
	}, [phase, refetchWorkspaceStatus, refreshCovey, builtinSelected, refreshAvailableModels]);

	// Pages and charts from this conversation. Read only while they can be seen or a reply may be writing one.
	const running = phase !== 'idle';
	const previewOpen = openPanels.has('preview');
	const previews = useMemo(() => (canPreview() && (previewOpen || running) ? conversationPreviews(msgs, running) : NO_PREVIEWS), [msgs, running, previewOpen]);
	const newestPreview = previews.at(-1);
	const newestId = newestPreview?.id;
	const previewSeen = useRef<{ scope: string; id?: string } | null>(null);
	useEffect(() => {
		if (!previewOpen) { previewSeen.current = null; return; }
		// Something new takes the place of an older version the user went back to.
		if (previewSeen.current?.scope === diffScope && previewSeen.current.id !== newestId) pickPreview(null);
		previewSeen.current = { scope: diffScope, id: newestId };
	}, [previewOpen, diffScope, newestId, pickPreview]);

	// A whole page opens by itself while it is written: once per reply, never over another panel in use or in a narrow window.
	const writingPage = running && newestPreview?.live && newestPreview.kind === 'html' && /<(?:!doctype|html)[\s>]/i.test(newestPreview.code) ? newestPreview.messageId : null;
	const previewOffered = useRef<string | null>(null);
	const dockFree = !dockVisible || activePanel === 'preview';
	useEffect(() => {
		if (!writingPage || previewOffered.current === writingPage) return;
		previewOffered.current = writingPage;
		if (previewOpen || !dockFree || window.innerWidth < 1200) return;
		pickPreview(null);
		setDockVisible(true);
		setActivePanel('preview');
		setPanelLayout(layout => openPanelInLayout(layout, 'preview'));
	}, [writingPage, previewOpen, dockFree, pickPreview]);
	const previewId = previewFocus?.scope === diffScope ? previewFocus.id : null;

	const clearReviewFocus = useCallback(() => setReviewFocus(null), []);
	// Same conditions as the composer's send button: a review goes out as an ordinary message.
	const reviewBlocked = closed ? t('chat.closedForAbuse') : phase === 'interrupting' ? t('review.waitForReply') : configPending || sessionPending || !agentId ? t('common.loading')
		: !selectedModel ? t(hasModels ? 'llm-select.chooseModel' : 'llm-select.empty.description')
			: modelUnavailable ? t('agentSection.modelUnavailable')
				: builtinBlocked ? builtinQuota?.usedUp ? usedUpText('usedUpSwitch') : t(allowanceNeeded ? 'applicationModes.limitReached' : 'applicationModes.connectError')
					: selectedModel.credential_id && modelsLoading ? t('common.loading') : '';

	// Build the panel descriptors with live data. Rebuilt on every
	// data change so the dock always renders the latest state — the
	// dock itself stays free of any data dependency.
	const panels = useMemo<Record<PanelKey, PanelDescriptor>>(
		() => ({
			plan: {
				title: t('panel.plan.title'),
				icon: <ListTodo className="size-4" />,
				content: <TaskPanel tasksContext={tasksContext} />,
			},
			mcp: {
				title: 'MCP',
				icon: <MCPSvg className="size-4" />,
				content: (
					<McpPanel
						mcps={mcps}
						loading={mcpsLoading}
						onAdd={addMcps}
						onAddFromLibrary={addMcpsFromLibrary}
						onRemove={removeMcp}
					/>
				),
			},
			skill: {
				title: t('panel.skill.title'),
				icon: <BookText className="size-4" />,
				content: (
					<SkillPanel
						skills={skills}
						loading={skillsLoading}
						onUpload={uploadSkill}
						onAddFromLibrary={addSkillsFromLibrary}
						onImportLocal={handleImportLocal}
						onRemove={removeSkill}
					/>
				),
			},
			permission: {
				tabLabel: t('panel.permission.title'),
				title: (
					<span className="flex items-center gap-x-2">
						{t('panel.permission.title')}
						{permissionContext?.mode ? (
							<Badge variant="outline" className="capitalize">
								{t('panel.permission.mode', { mode: permissionContext.mode })}
							</Badge>
						) : null}
					</span>
				),
				icon: <ShieldCheck className="size-4" />,
				content: <PermissionPanel permissionContext={permissionContext} />,
			},
			knowledge: {
				tabLabel: t('panel.knowledge.title'),
				title: (
					<span className="flex items-center gap-x-2">
						{t('panel.knowledge.title')}
						{selectedKnowledgeConfig?.knowledge_base_ids.length ? (
							<Badge variant="outline">
								{selectedKnowledgeConfig.knowledge_base_ids.length}
							</Badge>
						) : null}
					</span>
				),
				icon: <Database className="size-4" />,
				actions: (
					<KnowledgeBaseParametersPopover
						value={selectedKnowledgeConfig}
						schema={kbMiddlewareSchema}
						onChange={handleKnowledgeConfigChange}
						disabled={!sessionId}
					/>
				),
				content: (
					<KnowledgeBasePanel
						knowledgeBases={knowledgeBases}
						loading={knowledgeBasesLoading}
						value={selectedKnowledgeConfig}
						onChange={handleKnowledgeConfigChange}
						disabled={!sessionId}
					/>
				),
			},
			team: {
				tabLabel: t('common.team'),
				title: (
					<span className="flex items-center gap-x-2">
						{t('common.team')}
						{view?.team ? (
							<Badge variant="outline">{view.team.members.length}</Badge>
						) : null}
					</span>
				),
				icon: <UsersRound className="size-4" />,
				content: <TeamPanel team={view?.team ?? null} currentSessionId={sessionId} />,
			},
			// ── Covey 独有：检查点 / 变更预览 ──
			checkpoint: {
				tabLabel: t('panel.workspace.checkpoint'),
				title: (
					<span className="flex items-center gap-x-2">
						{t('panel.workspace.checkpoint')}
						{tora.checkpoints.length ? (
							<Badge variant="outline">{tora.checkpoints.length}</Badge>
						) : null}
					</span>
				),
				icon: <History className="size-4" />,
				content: (
					<CheckpointPanel
						checkpoints={tora.checkpoints}
						loading={tora.loading}
						onRestore={tora.restoreCheckpoint}
						onRefresh={tora.refresh}
					/>
				),
			},
			diff: {
				title: t('panel.workspace.diff'),
				icon: <GitCompare className="size-4" />,
				content: (
					<DiffPanel
						sessionId={sessionId}
						cwd={activeCwd}
						running={phase !== 'idle'}
						focus={activeFocus}
						onClearFocus={clearReviewFocus}
						blocked={reviewBlocked}
						onSend={sendChatText}
						sendError={sendError}
					/>
				),
			},
			preview: {
				title: t('livePreview.title'),
				icon: <PanelsTopLeft className="size-4" />,
				content: <LivePreviewPanel items={previews} focus={previewId} onFocus={pickPreview} sessionId={sessionId} agentId={agentId} />,
			},
			browser: {
				title: t('panel.workspace.browser'),
				icon: <Globe className="size-4" />,
				content: <BrowserPanel />,
			},
			terminal: {
				title: t('panel.workspace.terminal'),
				icon: <SquareTerminal className="size-4" />,
				content: (
					<TerminalPanel
						cwd={activeCwd}
					/>
				),
			},
			hooks: {
				title: t('panel.workspace.hooks'),
				icon: <Webhook className="size-4" />,
				content: (
					<HooksPanel
						hooks={tora.hooks}
						loading={tora.loading}
						onRefresh={tora.refresh}
						onTrustProjectHooks={(trust) => {
							const target = workspaceStatus?.cwd ?? view?.session.config.cwd;
							if (target) void tora.setProjectHooksTrusted(target, trust);
						}}
					/>
				),
			},
		}),
		[
			t,
			tasksContext,
			mcps,
			mcpsLoading,
			addMcps,
			addMcpsFromLibrary,
			removeMcp,
			skills,
			skillsLoading,
			uploadSkill,
			addSkillsFromLibrary,
			removeSkill,
			permissionContext,
			knowledgeBases,
			knowledgeBasesLoading,
			selectedKnowledgeConfig,
			kbMiddlewareSchema,
			handleKnowledgeConfigChange,
			sessionId,
			view,
			tora,
			phase,
			activeFocus,
			previews,
			previewId,
			pickPreview,
			agentId,
			clearReviewFocus,
			reviewBlocked,
			sendError,
			workspaceStatus?.cwd,
			activeCwd,
		],
	);

	const dockPanels = useMemo(
		() => Object.fromEntries(Object.entries(panels).filter(([key]) => (key !== 'preview' || canPreview()) && (PANEL_NEEDS[key] === undefined || offers(PANEL_NEEDS[key])) && (!coveyMode || panelAllowedIn('covey', key)))) as Partial<Record<PanelKey, PanelDescriptor>>,
		[coveyMode, panels],
	);
	const dockHasContent = coveyMode ? panelLayout.flat().some(key => panelAllowedIn('covey', key)) : panelLayout.length > 0;

	// Safety net for a `view` that never arrives. A session created from
	// the outer page reaches this list on its own, since both mount the
	// same cached query — but not when the two are looking at different
	// agents (drilled into a team member), and not for a write that
	// happened outside either. Without a `view` every effect below
	// early-returns on `!view`, leaving the model select and friends
	// pinned to whatever the previously-viewed session had configured.
	useEffect(() => {
		if (!sessionId) return;
		if (view) return;
		refetchSessions();
	}, [sessionId, view, refetchSessions]);

	// Reset local UI state when the target session changes. Otherwise
	// the model select (and disabled-state guards on `send`) would
	// show the previous session's model during the in-flight window
	// before `view` repopulates — and an immediate send would post to
	// a session whose backend config doesn't actually have that model.
	// 无会话期间暂存的 cwd 也一并清：切换目标会话后旧暂存不再有意义。
	//
	// 但「空态 → 它自己刚建的会话」这次翻转不清：暂存的模型/目录/权限
	// 正是建会话时随 newSessionExtras 带过去的值，抹掉只会让选择器在
	// view 回填前闪成空白——用户看到的就是"发完第一条消息，模型和
	// 文件夹突然选不了了"。初始值 undefined 与两态无关，挂载仍照清。
	const prevSessionIdRef = useRef<string | null | undefined>(undefined);
	useEffect(() => {
		const prev = prevSessionIdRef.current;
		prevSessionIdRef.current = sessionId;
		if (prev === undefined && !sessionId && (restoreUIState('code-model',null)||restoreUIState('code-cwd',null))) return;
		if (prev === null && sessionId !== null) return;
		setSelectedKnowledgeConfig(null);
		setSelectedCwd(null);
	}, [agentId, sessionId]);

	const selectedModelCard = useMemo(() => {
		if (!composerModel) return null;
		const items = groups[composerModel.type];
		if (!items) return null;
		for (const { credential, models } of items) {
			if (composerModel.credential_id && credential.id !== composerModel.credential_id) continue;
			const card = models.find((m) => m.name === composerModel.model);
			if (card) return card;
		}
		return null;
	}, [groups, composerModel?.type, composerModel?.credential_id, composerModel?.model]);
	// 模型卡片还没加载（或正在刷新）时按“能看图”处理，保持图片原样发送；
	// 只有确知模型不支持图片时才在本机识别图片文字。
	const acceptsImages = !selectedModelCard || (selectedModelCard.input_types ?? []).some((type) => type.startsWith('image/'));

	// Seed tasks + permission from the session snapshot ONCE per
	// session, then leave them to the CustomEvent(name="state_updated")
	// stream via `handleStateUpdated`.
	//
	// Seeding on every `view` change would be wrong: storage is only
	// written when a run ends, so mid-run the snapshot still holds the
	// run-start values. `view` gets a new identity on every
	// `refetchSessions()` — which `team_updated` triggers — and
	// re-seeding then would silently roll both panels back to where the
	// reply started. Clearing on `!view` still matters so switching
	// sessions cannot leak the previous session's tasks or rules.
	const seededSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (!view) {
			seededSessionRef.current = null;
			setTasksContext(null);
			setContextTokens(null);
			setPermissionContext(null);
			return;
		}
		if (seededSessionRef.current === view.session.id) return;
		seededSessionRef.current = view.session.id;
		const state = view.session.state as Record<string, unknown> | undefined;
		setContextTokens(typeof state?.context_tokens === 'number' ? state.context_tokens : null);
		setTasksContext((state?.tasks_context as TaskContext) ?? null);
		// Prefer the full permission context (mode + rule sets +
		// working directories). Fall back to a minimal `{ mode }` shell
		// when only the flat legacy field is present, so the panel's
		// badge reflects what the dropdown shows for old sessions.
		const seededPermission =
			(state?.permission_context as PermissionContext | undefined) ??
			(state?.permission_mode
				? ({ mode: state.permission_mode } as PermissionContext)
				: null);
		setPermissionContext(seededPermission);
	}, [view]);

	useEffect(() => {
		if (view) setSelectedKnowledgeConfig(view.session.config.knowledge_config ?? null);
	}, [view]);

	// Sync selectedPermissionMode when the session changes. Same
	// loading-window guard as above — don't reset the displayed mode
	// to "default" while the new session view is still on the wire.
	//
	// Two read paths on purpose: `permission_context.mode` is the
	// canonical field (also what `state_updated` pushes), while
	// `permission_mode` is a flat legacy field older sessions on disk
	// still carry. Reading both means a session created before the
	// context-object migration still shows its saved mode rather than
	// silently falling back to "default".
	useEffect(() => {
		if (!view) return;
		const state = view.session.state as Record<string, unknown> | undefined;
		const fromContext = (state?.permission_context as Record<string, unknown> | undefined)
			?.mode as string | undefined;
		const fromLegacy = state?.permission_mode as string | undefined;
		setSelectedPermissionMode(fromContext ?? fromLegacy ?? 'default');
	}, [sessionId, view]);

	/**
	 * Persist a model change to the session and refetch so the local
	 * view picks up the new value.
	 *
	 * A conversation that has no session yet (bare `/chat/:agent` — where
	 * the app lands on every launch, and what the first message is sent
	 * from) has nothing to PATCH. Bouncing the pick off `patchConfig` there
	 * would drop it on the floor: the button would not move and the first
	 * reply would still run on the default model. Keep it in local state
	 * instead and let `newSessionExtras` (below) hand it to the session
	 * `send` creates a moment later.
	 *
	 * @param config - New chat model config; `null` is ignored
	 *   because the primary selector does not allow clearing.
	 */
	const handleLlmChange = async (config: ChatModelConfig | null) => {
		if (!config) return;
		if (!sessionId || !agentId) {
			selectModel(config);
			return;
		}
		if (phase !== 'idle') {
			setNextModels(current => ({ ...current, [sessionId]: config }));
			return;
		}
		const saved = await patchConfig({ chat_model_config: config });
		if (!saved) return;
		selectModel(config);
		// 模型切换提示条由后端写入 display，不经事件流——立即拉一次，
		// 让提示条即时出现在本地时间线（不等下轮消息或刷新页面）。
		await reloadHistory();
	};

	const applyModel = useRef(handleLlmChange);
	useEffect(() => { applyModel.current = handleLlmChange; });
	useEffect(() => {
		if (!sessionId || !nextModel || phase !== 'idle' || queueWaiting) return;
		setNextModels(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== sessionId)));
		void applyModel.current(nextModel);
	}, [sessionId, nextModel, phase, queueWaiting]);

	/**
	 * Persist a permission-mode change.
	 *
	 * @param mode - New permission mode (e.g. `default`, `explore`).
	 */
	/**
	 * Persist a new working directory.
	 *
	 * Nothing local mirrors it — the value is read straight off the
	 * session view, which `patchConfig` refetches on success.
	 *
	 * @param next - Directory relative to the workspace root, or `null`
	 *   for the root itself.
	 */
	const handleCwdChange = async (next: string | null) => {
		// 还没有会话：先记在本地（输入框上方立即显示），建会话时带上
		if (!sessionId || !agentId) {
			setSelectedCwd(next);
			return;
		}
		// Bypasses `patchConfig`: the dialog shows the failure inline and
		// stays open on it, so the toast would be a duplicate and the
		// swallowed rejection would let the dialog close as if it worked.
		setConfigPending(true);
		try {
			await sessionApi.update(sessionId, agentId, { cwd: next }, { silent: true });
			await refetchSessions();
		} finally {
			setConfigPending(false);
		}
	};

	// Replies in a project are rated like others, but the page's address does not name the conversation.
	const feedbackScope = useMemo(() => (embedded && sessionId ? { conversationId: sessionId, model: selectedModel?.model ?? '' } : null), [embedded, sessionId, selectedModel?.model]);
	const { refresh: refreshScope } = useProject(embedded ? scope?.project.id ?? null : null);
	const sendInProject = useCallback(async (...message: Parameters<typeof send>) => { await send(...message); void refreshScope(); }, [send, refreshScope]);

	const ownScope = useMemo(() => project && { project, openThread: (id: string) => navigate(threadPath(project.id, { id })) }, [project, navigate]);

	const handlePermissionModeChange = async (mode: string) => {
		// 还没有会话：先记在本地，建会话时带上（端点支持）
		if (!sessionId || !agentId) {
			setSelectedPermissionMode(mode);
			return;
		}
		await patchConfig({ permission_mode: mode as PermissionMode }, () =>
			setSelectedPermissionMode(mode),
		);
	};

	return (
		<ProjectScope.Provider value={scope ?? ownScope}>
			<main className="flex size-full">
				<ResizablePanelGroup orientation="horizontal" className="chat-dock" data-motion={clickEnabled?effective:'off'}>
					<ResizablePanel
						className="flex flex-1 min-h-0 min-w-0"
						minSize="24rem"
					>
						<div className="flex flex-col flex-1 min-h-0 min-w-0 overflow-x-hidden bg-transparent">
						{!bare && <div data-window-drag-region className="app-drag flex h-12 shrink-0 flex-row items-center justify-between px-5">
							<div className="flex min-w-0 flex-1 flex-row items-center gap-x-1">
									<OpenSidebar />
									{/* The open session, named opposite its own
									    settings. The sidebar is the only other
									    place the name appears, and it collapses
									    on mobile — so on a narrow screen this is
									    the only thing saying which conversation
									    is on screen.

									    Withheld until the session has something
									    in it: an untouched one is still named
									    after the timestamp it was created at,
									    and a date is worse than no title at all.
									    The first reply replaces that with a real
									    one. */}
{threadOf ? (
									<span className="flex min-w-0 max-w-[70%] items-center gap-1 text-sm" data-testid="thread-title">
										<Button variant="ghost" size="sm" className="max-w-48 min-w-0 shrink text-muted-foreground" onClick={() => navigate(sessionId ? threadPath(threadOf.id, { id: sessionId }) : `/projects/${threadOf.id}`)}><Waypoints /><span className="truncate">{project ? maskTitle(project.name) : t('projects.project')}</span></Button>
										<ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60 rtl:-scale-x-100" aria-hidden />
										<span className="min-w-0 truncate px-1" title={maskTitle(thread?.title ?? view?.session.config.name ?? '')}>{maskTitle(thread?.title ?? view?.session.config.name ?? '')}</span>
										{thread && <ThreadStatus thread={thread} className="ms-1 shrink-0" />}
									</span>
								) : temporary && msgs.length > 0 ? (
									<span data-testid="temporary-chat-label" className="flex shrink-0 items-center gap-1.5 px-2 text-sm font-medium text-foreground">
										<MessageCircleDashed className="size-4" aria-hidden />
										{t('temporaryChat.title')}
									</span>
								) : msgs.length > 0 && (
									<span
										className="max-w-[40%] truncate px-2 text-sm text-muted-foreground"
										title={maskTitle(view?.session.config.name || t('chat.newConversation'))}
									>
										{maskTitle(view?.session.config.name || t('chat.newConversation'))}
									</span>
								)}
								{/* 整条顶栏可拖动，index.css 将交互控件明确排除为 no-drag。
								    空白把手保持原布局，并提供稳定的非交互命中区域。 */}
								<div className="relative flex min-w-4 flex-1 self-stretch items-center justify-center">
									<WindowDragRegion className="absolute inset-0" />
								</div>
								</div>
								{/* Never squeezed by a long session name: the
								    name truncates instead. */}
								{/* Covey 定制：右栏仅保留 计划/技能 面板开关；MCP/权限/知识库/团队已隐藏 */}
								{/* 新对话里开始或退出；已经开始的临时对话在这里结束（离开时会先确认，见 TemporaryChatGuard）。 */}
								{threadOf && thread && !thread.running && !thread.changes?.files && ['finished', 'stopped', 'failed'].includes(thread.state) && (
									<Button variant="ghost" size="sm" onClick={() => void attempt(() => projectApi.updateThread(threadOf.id, thread.id, { done: !thread.done_at })).then(refreshProject)}>
										{thread.done_at ? <RotateCcw /> : <CircleCheck />}{t(thread.done_at ? 'projects.actions.reopen' : 'projects.actions.done')}
									</Button>
								)}
								{agentId && !inProject && (temporary || (!requestedSessionId && msgs.length === 0)) && (() => {
									const label = t(!temporary ? 'temporaryChat.start' : sessionId ? 'temporaryChat.end' : 'temporaryChat.leave');
									return (
										<Button variant="ghost" size="icon-sm" data-testid="temporary-chat-toggle" tooltip={label} aria-label={label}
											onClick={() => navigate(temporary ? `/chat/${agentId}` : temporaryDraftPath(agentId))}>
											{temporary ? <X /> : <MessageCircleDashed />}
										</Button>
									);
								})()}
								<Button variant="ghost" size="icon-sm" aria-label={t('panelDock.toggle')} aria-pressed={dockVisible&&dockHasContent} onClick={() => {
									// Covey 没有浏览器：空面板时打开「计划」，其余工具从标签栏的 + 添加。
									if(!dockHasContent)openToolPanel(coveyMode||!offers('browser')?'plan':'browser');else setDockVisible(value=>!value);
								}}><PanelRight /></Button>
							</div>}
							<div className="canvas-glow flex flex-1 justify-center min-h-0 overflow-hidden relative [--chat-content-w:54rem]">
								<ReplyFeedbackScope.Provider value={temporary ? NO_FEEDBACK : feedbackScope}>
								<ChatContent
									planStep={planStepOf(tasksContext)}
									{...(temporary ? { greetingOverride: t('temporaryChat.title'), greetingNote: t('temporaryChat.note') } : {})}
									{...(embedded ? { greetingOverride: embedded.greeting, greetingNote: embedded.note } : threadOf ? { greetingOverride: maskTitle(thread?.title ?? ''), greetingNote: thread?.brief } : {})}
									showWorkspace={!inProject}
									onDeleteMessage={deleteMessage}
									onShare={agentId && sessionId && !temporary ? () => setShareTarget({ sessionId, agentId, title: view?.session.config.name || t('chat.newConversation') }) : undefined}
									branches={sessionId ? branches : undefined}
									className="w-full"
									msgs={msgs}
									// 打开指定对话而列表还在首次读取时，同样是在等这段对话：显示骨架而不是新对话的问候语。
									// 列表读取失败不算在内，否则会一直停在骨架上。
									loading={messagesLoading || (!!requestedSessionId && !sessionId && sessionsLoading)}
									// 无会话时显示本地暂存的目录（选完立即可见，建会话时带上）
									cwd={activeCwd}
									projectName={activeProjectName}
									onCwdChange={handleCwdChange}
									git={workspaceStatus?.git ?? null}
									workspaceSkills={skills}
									workspaceKnowledgeBases={coveyMode ? undefined : knowledgeBases}
									userCommands={tora.commands}
									modelControl={
										<LlmSelect
											key={`${agentId}:${sessionId ?? 'draft'}`}
											id="tour-llm-select"
											composer
											includeBuiltin
											value={composerModel}
											onChange={handleLlmChange}
											onAddCredential={() => openSettings('model')}
											refetchTrigger={credentialRefetchTrigger}
											disabled={configPending || sessionPending || !agentId || (phase !== 'idle' && !sessionId)}
										/>
									}
									contextUsage={{
										used: sessionId ? contextTokens : null,
										total: contextWindow,
									}}
									permissionControl={embedded ? undefined :
										<PermissionModeSelect
											id="tour-permission-mode"
											composer
											value={selectedPermissionMode}
											covey={coveyMode}
											learnMore
											// 无会话也允许切换：先记本地，建会话时随第一条消息带上
											disabled={configPending}
											onChange={handlePermissionModeChange}
										/>
									}
									phase={phase}
								// 只在还没选 agent 时禁用输入框；sessionId 是否
								// 存在交给 useMessages.send() 内部自动创建
								//（R3 行为），避免"没有会话就输不进字"。
								// 模型是否可用由 TextInput 内部的 send 按钮
								// 单独判定（无模型时禁发，不锁 textarea）。
								disabled={!agentId || (phase === 'idle' && (!modelLocked && builtinBlocked))}
								sendDisabled={regionClosed || ageHeld || configPending || sessionPending || (phase === 'idle' && (builtinBlocked || !selectedModel || modelUnavailable || (!!selectedModel.credential_id && modelsLoading)))}
									closed={closed}
									composerNoticeAction={!regionClosed && ageHeld ? { label: t('reminder.verify'), run: openAgeReminder } : undefined}
									composerNotice={regionClosed ? t('regionNotice.title') : ageHeld ? t('reminder.onHold') : phase === 'idle' && answersWithoutThinking && !modelUnavailable ? usedUpText('usedUpNoThinking') : phase === 'idle' && coveyChatOnly && !builtinBlocked && !modelUnavailable ? t('workspaceMode.chatOnly', { date: builtinQuota?.covey?.source === 'monthly' ? new Date(builtinQuota.covey.resetsAt).toLocaleDateString(formatLocale(i18n.language), { month: 'long', day: 'numeric' }) : '' }) : phase === 'idle' && !selectedModel ? t(hasModels ? 'llm-select.chooseModel' : 'llm-select.empty.description') : phase === 'idle' && modelUnavailable ? t('agentSection.modelUnavailable') : phase === 'idle' && builtinBlocked ? modelRequirementLabel(selectedModel?.model||'',builtinQuota?.models,t) || (builtinQuota?.usedUp ? usedUpText('usedUpSwitch') : allowanceNeeded ? quotaBackText ? t('quotaSettings.usedUp', { time: quotaBackText }) : t('applicationModes.limitReached') : t('applicationModes.connectError')) : undefined}
									onSend={embedded ? sendInProject : send}
									research={research}
									onQueue={sessionId && (phase === 'streaming' || (phase === 'idle' && (queueWaiting || !!thread?.occupied_by))) ? handleQueue : undefined}
									queueSlot={sessionId && (composerSlot || thread || workers.items.length > 0 || commands.items.length > 0 || queue.items.length > 0 || (phase === 'streaming' && run?.quiet)) ? <>
										{composerSlot}
										{beside && <ThreadPlan plan={tasksContext} running={phase === 'streaming'} />}
										{project && thread && <ThreadNotices project={project} thread={thread} refresh={refreshProject} />}
										{phase === 'streaming' && run?.quiet && <QuietModelNotice onStop={() => void interrupt()} />}
										{workers.items.length > 0 && <RunningAgents key={`agents:${sessionId}`} items={workers.items} onStop={workers.stop} />}
										{commands.items.length > 0 && <RunningCommands key={`commands:${sessionId}`} sessionId={sessionId} items={commands.items} onStop={commands.stop} />}
										{queue.items.length > 0 && <MessageQueue
											key={sessionId}
											queue={queue}
											running={phase !== 'idle'}
											canSteer={phase === 'streaming' && !!run}
											canSend={!closed && (phase !== 'idle' || !(configPending || builtinBlocked))}
											currentModel={composerModel}
											modelLabel={modelLabel}
										/>}
									</> : undefined}
									onResume={resume}
									smartScope={`${agentId ?? ''}:${sessionId ?? 'draft'}`}
									smartMode={coveyMode ? 'work' : 'code'}
									smartModel={smartModel}
									onUserConfirm={onUserConfirm}
									onInterrupt={interrupt}
									run={run}
									onPause={setPaused}
									// cwd={
									// 	{cwd: view?.session.config.cwd, git: {
									// 		branch: 'main',
									// 		deletion: 0,
									// 		addition: 0,
									// 	}}
									// }
									composerInstead={phase === 'idle' ? composerInstead : undefined}
									composerPlaceholder={beside ? t('projects.steer') : undefined}
									footerSlotKey={userQuestion ? `question:${userQuestion.ask_id}` : null}
									footerSlot={userQuestion ? (
											<QuestionPanel
												key={userQuestion.ask_id}
												entry={userQuestion}
												onSubmit={(answers, note) =>
													answerQuestion(userQuestion, { answers, note })
												}
												onCancel={() =>
													answerQuestion(userQuestion, {
														answers: [],
														cancelled: true,
													})
												}
											/>
										) : subagentHitl.length > 0 ? (
											<SubagentHitlCard
												key={`${subagentHitl[0].worker_session_id}:${subagentHitl[0].reply_id}`}
												entry={subagentHitl[0]}
												onConfirm={(toolCall, confirm, rules, feedback) =>
													onSubagentConfirm(
														subagentHitl[0],
														toolCall,
														confirm,
														rules,
														feedback,
													)
												}
											/>
										) : computerAccess && sessionId && computerAccess.waiting.includes(sessionId) ? (
											<ComputerAccessCard access={computerAccess} />
										) : null
									}
									// 所有模型都可添加附件：文件在本机提取为文字后随消息发送；
									// 支持看图的模型直接收到图片（见 lib/chatFileAttachments.ts）。
									allowedInputTypes={CHAT_ATTACHMENT_ACCEPT}
									fileProcessor={(file, name) => processChatAttachment(file, { name, acceptsImages })}
								/>
								</ReplyFeedbackScope.Provider>
								<ShareLinkDialog target={shareTarget} onOpenChange={open => { if (!open) setShareTarget(null); }} />
							</div>
						</div>
					</ResizablePanel>
					{!bare && <PanelDock layout={dockVisible?panelLayout:[]} panels={dockPanels} web={!coveyMode && offers('browser')} onClosePanel={closePanel} onOpenPanel={openToolPanel} onCloseDock={()=>setDockVisible(false)} activePanel={activePanel} onActivePanelChange={setActivePanel} />}
				</ResizablePanelGroup>
			</main>
		</ProjectScope.Provider>
	);
}
