import { ReplyFinishedReason } from '@agentscope-ai/agentscope/event';
import {
	type ContentBlock,
	getContentBlocks,
	type Msg,
	type TextBlock,
	type ToolCallBlock,
} from '@agentscope-ai/agentscope/message';
import { motion, useReducedMotion } from 'framer-motion';
import {
	TriangleAlert,
} from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';


import { ConversationClosed } from './ConversationClosed';
import {DeletableMessage, type DeleteMessage} from './DeletableMessage';
import { AnswerSwitcher, BranchMarker, MessageActionButtons, MessageEditor, RegenerateDialog, type MessageAction } from './MessageBranchActions';
import {
	type SlashItem,
	commandsToSlashItems,
	fromLibrary as libraryToSlashItems,
} from './SlashCommandMenu';
import { useChatAutoScroll } from './useChatAutoScroll';
import { maskDeep } from '../../../../../core/src/secret-text.js';
import { Button } from '../ui/button';
import { skillApi, type SkillView, type SkillRecord } from '@/api';
import type { GitStatus } from '@/api';
import type { KnowledgeBaseView, Skill, UserCommand } from '@/api';
import { getDesktopPluginBridge, isDesktopPluginSkillId, useDesktopPluginContributions } from '@/api/desktopPlugins';
import { ASMessageBubble, AssistantThinkingMessage, runStage } from '@/components/chat/ASMessageBubble.tsx';
import { ConfirmCard } from '@/components/chat/ConfirmCard.tsx';
import { ContextRing } from '@/components/chat/ContextRing';
import { TextInput } from '@/components/chat/TextInput.tsx';
import { WorkspacePicker } from '@/components/dialog/WorkspacePicker';
import { NewYearNote } from '@/components/season/NewYear';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert.tsx';
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from '@/components/ui/message-scroller.tsx';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { CHAT_WIDTH_MAX, useChatWidth } from '@/hooks/useChatWidth';
import { useLiveReading } from '@/hooks/useLiveReading';
import type { MessageBranches } from '@/hooks/useMessageBranches';
import type { ReplyPhase, RunStatus } from '@/hooks/useMessages';
import { useSkills } from '@/hooks/useSkills';
import { useTranslation } from '@/i18n/useI18n';
import { daySlot, GENERAL_LINE_KEY, greetingIds, greetingText, pickGreetingId, readLastGreeting, rememberGreeting, SALUTATION_ID, SLOT_LINE_KEYS, type DaySlot } from '@/lib/greetings';
import { SEND_CHAT_TEXT_EVENT, type SendChatText } from '@/lib/insertChatText';
import { changedAfter, lastUserIndex, withViewedAnswers } from '@/lib/messageTurns';
import { isResearchQuestion } from '@/lib/research';
import { suggestTurns, type SuggestMode, type SuggestModelRef } from '@/lib/smartInput';
import {restoreUIScroll} from '@/lib/uiCheckpoint';
import { cn } from '@/lib/utils';
import { getEmail, getUsername } from '@/utils/authStore';


/**
 * Stands in for a conversation while its messages are read: a question on the
 * right, an answer's lines on the left, in the widths the real ones use.
 * Nothing is drawn for a load that ends at once.
 */
function ChatSkeleton() {
	const answer = (widths: string[]) => <div className="flex flex-col gap-3">{widths.map(width => <Skeleton key={width} className={cn('h-4', width)} />)}</div>;
	return (
		<SkeletonGroup data-testid="chat-skeleton" className="mx-auto flex min-h-0 w-full max-w-[calc(var(--chat-max)+var(--chat-gutter)*2)] flex-1 flex-col gap-7 overflow-hidden px-[var(--chat-gutter)] pt-6">
			<Skeleton className="ms-auto h-10 w-[38%] rounded-[18px]" />
			{answer(['w-[92%]', 'w-[84%]', 'w-[88%]', 'w-[46%]'])}
			<Skeleton className="ms-auto h-10 w-[24%] rounded-[18px]" />
			{answer(['w-[78%]', 'w-[90%]', 'w-[62%]'])}
		</SkeletonGroup>
	);
}


/**
 * A gap this long between two messages gets a marker stamping when the
 * conversation resumed — long enough that it *was* resumed, rather than
 * merely paused to read the last reply.
 */


/** Claude Desktop-style salutation: the part of the day, then the account name. */
function timeGreetingKey(hour: number) {
	switch (daySlot(hour)) {
		case 'morning': return 'chat.greetingMorning';
		case 'afternoon': return 'chat.greetingAfternoon';
		case 'evening': return 'chat.greetingEvening';
		default: return 'chat.greetingNight';
	}
}

function lineList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function Greeting({ text }: { text: string }) {
	return <h1
		data-chat-greeting
		className="relative mx-auto max-w-full text-[clamp(1.5rem,2.1vw,1.875rem)] font-semibold leading-[1.25] tracking-[-0.02em] text-balance text-foreground [overflow-wrap:anywhere] motion-safe:animate-fade-up"
	>
		<span>{text}</span>
	</h1>;
}

/** Text of the nearest user turn before `index`, for reply feedback context. */
function previousUserText(messages: Msg[], index: number): string {
	for (let at = index - 1; at >= 0; at -= 1) {
		const message = messages[at];
		if (message.role !== 'user') continue;
		return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
	}
	return '';
}

const NOTHING_YET: readonly ContentBlock[] = [];
/**
 * For a reply to a deep research question: the blocks of earlier replies to the same question, which a continued
 * research goes on from. Undefined for any other reply. The usual case returns one constant, so bubbles stay memoised.
 */
function researchSoFar(messages: Msg[], index: number): readonly ContentBlock[] | undefined {
	const questionAt = lastUserIndex(messages, index);
	if (!isResearchQuestion(messages[questionAt])) return undefined;
	const earlier = messages.slice(questionAt + 1, index).filter(message => message.role === 'assistant');
	return earlier.length ? earlier.flatMap(message => message.content) : NOTHING_YET;
}

interface ChatContentProps {
	onDeleteMessage?: DeleteMessage;
	/** Shares the conversation on screen, from the row under a reply. */
	onShare?: () => void;
	/** Editing, asking again and branching; left out where they are not offered. */
	branches?: MessageBranches;
	/** Mode-specific content; the default work composer layout stays unchanged. */
	greetingOverride?: string;
	/** One line under the greeting. */
	greetingNote?: string;
	showWorkspace?: boolean;
	composerVariant?: 'default' | 'capsule';
	autoFocusInput?: boolean;
	msgs: Msg[];
	/**
	 * Whether the history for the currently selected session is still on
	 * the wire. Takes precedence over {@link msgs}, which still holds the
	 * *previous* session's messages until the fetch effect clears them.
	 */
	loading?: boolean;
	/**
	 * Reply lifecycle phase from ``useMessages`` — forwarded to
	 * ``TextInput`` so the single send / stop button can pick its
	 * icon, tooltip, disabled state and click handler from one source.
	 */
	phase: ReplyPhase;
	disabled: boolean;
	sendDisabled?: boolean;
	onSend: (content: ContentBlock[], autoContext?: ContentBlock[], selectedSkills?: SlashItem[], options?: { research?: boolean }) => void | Promise<void>;
	/** Set while a new message has to wait for the running reply; see TextInputProps.onQueue. */
	onQueue?: (content: ContentBlock[], autoContext: ContentBlock[], selectedSkills: SlashItem[], options?: { research?: boolean }) => Promise<boolean>;
	/** Offers deep research in the composer; left out where it is not available. */
	research?: { note: string };
	/** The waiting messages, shown right above the composer. */
	queueSlot?: React.ReactNode;
	onUserConfirm: (
		toolCall: ToolCallBlock,
		confirm: boolean,
		replyId: string,
		rules?: ToolCallBlock['suggested_rules'],
		feedback?: string,
	) => Promise<void>;
	/** Smart input: which conversation the composer belongs to, its mode, and the conversation's model (fallback only). */
	smartScope?: string;
	smartMode?: SuggestMode;
	smartModel?: SuggestModelRef;
	className?: string;
	/** Called when the user clicks the stop button. */
	onInterrupt?: () => void;
	run?: RunStatus | null;
	/** The step of the plan under way; shown next to the running time. */
	planStep?: string;
	onPause?: (paused: boolean) => void;
	onResume?: (replyId: string) => Promise<void>;
	/**
	 * Optional content pinned at the bottom of the chat — between the
	 * message scroll area and the text input (e.g. pending subagent HITL
	 * cards on a team leader's view). Rendered below the conversation so
	 * a pending confirmation sits next to the input, where the user is
	 * looking, rather than scrolled off the top.
	 */
	footerSlot?: React.ReactNode;
	/**
	 * Set when footerSlot holds a question card (the ask id): it fades in
	 * briefly. Permission cards (first-party or subagent) appear instantly.
	 */
	footerSlotKey?: string | null;
	/** What the empty composer says; without it the usual words. */
	composerPlaceholder?: string;
	/** Stands where the composer would. */
	composerInstead?: React.ReactNode;
	composerNotice?: string;
	composerNoticeAction?: { label: string; run: () => void };
	/** Set in a conversation that takes no more messages: what is left is to read it or start a new one. */
	closed?: { onNew: () => void };
	/** @see TextInputProps.allowedInputTypes */
	allowedInputTypes: string[];
	/** @see TextInputProps.fileProcessor */
	fileProcessor: (file: File, name?: string) => Promise<ContentBlock | null>;
	/** Current working directory, relative to the workspace root. */
	cwd: string | null;
	/** 当前目录对应的项目展示名；空态欢迎语会使用它保持项目上下文。 */
	projectName?: string | null;
	/** Persists a new working directory. */
	onCwdChange: (cwd: string | null) => void | Promise<void>;
	/** Git state still feeds the agent's silent project context. */
	git?: GitStatus | null;
	/** Skills currently attached to this session's workspace, used by the "tools" context source. */
	workspaceSkills?: Skill[];
	/** Knowledge bases visible to the user; used by the "tools" context source. */
	workspaceKnowledgeBases?: KnowledgeBaseView[];
	/**
	 * The user's own slash commands (`~/.tora/commands/*.md` and
	 * `<cwd>/.tora/commands/*.md`). They appear above the skills in the
	 * `/` menu; picking one fills the composer with its body.
	 */
	userCommands?: UserCommand[];
	/**
	 * Live controls rendered in the composer footer. Owned by ChatViewport,
	 * which holds model and permission state.
	 */
	modelControl?: React.ReactNode;
	permissionControl?: React.ReactNode;
	/** Context-window usage for the ring at the end of the row under the composer. */
	contextUsage?: { used?: number | null; total?: number | null };
}

const ChatContentComponent: React.FC<ChatContentProps> = ({
	greetingOverride,
	greetingNote,
	showWorkspace = true,
	composerVariant = 'capsule',
	autoFocusInput = true,
	msgs: allMessages,
	onDeleteMessage,
	onShare,
	branches,
	loading = false,
	phase,
	disabled,
	sendDisabled,
	onSend,
	onQueue,
	queueSlot,
	research,
	onUserConfirm,
	smartScope = 'default',
	smartMode = 'work',
	smartModel,
	className,
	onInterrupt,
	run,
	planStep,
	onPause,
	onResume,
	footerSlot,
	footerSlotKey,
	composerPlaceholder,
	composerInstead,
	composerNotice,
	composerNoticeAction,
	closed,
	allowedInputTypes,
	fileProcessor,
	cwd,
	projectName = null,
	onCwdChange,
	git,
	modelControl,
	permissionControl,
	contextUsage,
	workspaceSkills,
	workspaceKnowledgeBases,
	userCommands,
}) => {
	useEffect(()=>restoreUIScroll(),[]);
	const { t } = useTranslation();
	// Hide retired model-switch notices without modifying saved conversation history. The answer that was never written
	// because the conversation closed is explained where the composer was.
	const msgs = useMemo(() => allMessages.filter(message => !(message.role === 'system' && message.metadata?.kind === 'model_switch')
		&& !(String(message.error?.type) === 'conversation_closed' && !message.content.length)), [allMessages]);
	const latestReply = msgs.at(-1);
	const interrupted = latestReply?.finished_reason === ReplyFinishedReason.INTERRUPTED;
	// A reply cut off by closing the app says so; one the user stopped was announced by a toast and only offers to go on.
	const cutOff = interrupted && latestReply?.metadata?.interrupted_by === 'restart';
	const limitReached = latestReply?.finished_reason === ReplyFinishedReason.EXCEED_MAX_ITERS;
	// A task stopped by an error keeps its finished steps and what was written, so it can go on from there.
	const failedMidway = latestReply?.finished_reason === ReplyFinishedReason.ERROR && String(latestReply.error?.type) !== 'blocked'
		&& (String(latestReply.error?.type) === 'silent' || latestReply.content.some(block => block.type === 'tool_result' || (block.type === 'text' && !!block.text.trim())));
	// 空态没有消息视口；进入会话后跟随新消息，手动上滑时暂停。
	const isEmpty = !loading && msgs.length === 0;
	const { viewportRef, contentRef, onScroll, onWheel, onKeyDown, onPointerDown, pause, resume: resumeAutoScroll, detached } = useChatAutoScroll(!loading && !isEmpty);

	// ─────── smart input (ghost text) ───────
	// Next-message prediction only right after a reply finishes while this
	// conversation is open, never just because an old conversation was opened.
	const [predictAfter, setPredictAfter] = useState<string | null>(null);
	const previousPhase = React.useRef(phase);
	useEffect(() => { setPredictAfter(null); }, [smartScope]);
	useEffect(() => {
		const was = previousPhase.current;
		previousPhase.current = phase;
		if (was !== 'idle' && phase === 'idle' && latestReply?.role === 'assistant' && !interrupted) setPredictAfter(latestReply.id);
		else if (phase !== 'idle') setPredictAfter(null);
	}, [phase, latestReply, interrupted]);
	const smartMessages = React.useRef(msgs);
	useLayoutEffect(() => { smartMessages.current = msgs; }, [msgs]);
	const smartContextKey = `${msgs.length}:${latestReply?.id ?? ''}:${latestReply?.finished_at ?? ''}`;
	const smartInput = useMemo(() => ({
		scope: smartScope,
		contextKey: smartContextKey,
		predict: !loading && !!predictAfter && predictAfter === latestReply?.id,
		build: (draft: string) => ({
			draft,
			// Completion needs the gist, not the keys; the conversation itself is sent as written.
			turns: maskDeep(suggestTurns(smartMessages.current)),
			mode: smartMode,
			...(projectName ? { project: projectName } : {}),
			...(smartModel?.model ? { model: smartModel } : {}),
		}),
	}), [smartScope, smartContextKey, loading, predictAfter, latestReply?.id, smartMode, projectName, smartModel]);

	// ─────── silent auto-context ───────
	// Each send attaches an "auto_context" block alongside the user's
	// content: cwd + git, the last few turns of this session, and the
	// skills / knowledge bases attached to the workspace. The block goes
	// to the backend as a separate channel — the model sees it, the
	// user's bubble does not. There is no toggle, no chip, no "skip"
	// affordance: the load is invisible by design. The one escape hatch
	// we previously exposed lived on the premise the context was shown;
	// that premise is gone.
	const toolContext = useMemo(() => {
		const lines: string[] = [];
		const enabledSkills = (workspaceSkills ?? []).map((s) => s.name).filter(Boolean);
		if (enabledSkills.length) lines.push(`- Skills: ${enabledSkills.join(', ')}`);
		const enabledKBs = (workspaceKnowledgeBases ?? []).map((k) => k.name).filter(Boolean);
		if (enabledKBs.length) lines.push(`- Knowledge bases: ${enabledKBs.join(', ')}`);
		return lines.join('\n');
	}, [workspaceSkills, workspaceKnowledgeBases]);
	const contextBlocks = useMemo<ContentBlock[]>(() => {
		// Ordinary Covey Chat already sends the role-preserving session history.
		if (!showWorkspace) return [];
		const sections: string[] = [];

		// Section 1 — workspace + git. The single most useful thing the
		// model needs to ground "the current file" / "this repo".
		{
			const lines: string[] = [];
			if (cwd) lines.push(`- CWD: ${cwd}`);
			else lines.push('- CWD: workspace root');
			if (git) {
				if (git.branch) lines.push(`- Git branch: ${git.branch}`);
				else if (git.head) lines.push(`- Git HEAD: ${git.head.slice(0, 7)}`);
				if (git.ahead || git.behind) {
					lines.push(
						`- Ahead/behind upstream: ${git.ahead ?? 0}/${git.behind ?? 0}`,
					);
				}
				if (git.staged || git.unstaged || git.untracked) {
					lines.push(
						`- Working tree: ${git.staged} staged, ${git.unstaged} unstaged, ${git.untracked} untracked`,
					);
				}
				if (git.insertions || git.deletions) {
					lines.push(`- Diff vs HEAD: +${git.insertions}/-${git.deletions}`);
				}
			}
			sections.push(lines.join('\n'));
		}

		// Section 2 — last few turns. Captured at *send* time, before any
		// compaction, so the model has a coherent snapshot even mid-summary.
		if (msgs.length > 0) {
			const tail = msgs.slice(-6);
			const fmt = tail
				.map((m) => {
					const text = m.content
						.filter((b: ContentBlock) => b.type === 'text')
						.map((b: ContentBlock & { text?: string }) => b.text ?? '')
						.join(' ')
						.trim();
					if (!text) return null;
					const label = m.role === 'user' ? 'User' : 'Assistant';
					return `${label}: ${text.length > 240 ? text.slice(0, 240) + '…' : text}`;
				})
				.filter((s): s is string => s !== null);
			if (fmt.length) sections.push(fmt.join('\n'));
		}

		// Section 3 — what tools the workspace is wired with.
		if (toolContext) sections.push(toolContext);

		// Empty when there is nothing useful to add — sending an empty
		// block would still cost a round-trip and a confusing "[Loaded
		// context]" line on the model side. Bail outright.
		if (sections.length === 0) return [];

		const text = `[Loaded context]\n${sections.join('\n\n')}`;
		return [
			{
				id: crypto.randomUUID(),
				type: 'text',
				text,
				created_at: new Date().toISOString(),
			} as TextBlock,
		];
	}, [showWorkspace, cwd, git, msgs, toolContext]);

	// ─────── Skill auto-context ───────
	// The user's installed skills are the items the slash menu offers. We
	// pull the library up here so TextInput stays focused on input, and so
	// the markdown bodies resolve at send time without prop drilling.
	const library = useSkills();
	const plugins = useDesktopPluginContributions();
	const allSkills = useMemo(() => [...library.skills, ...(plugins?.skills ?? [])], [library.skills, plugins?.skills]);
	// Commands first, then skills. They read as two kinds of thing — a
	// command fills the composer, a skill gets attached — so the order is
	// what tells the user which is which before they hover anything.
	const slashItems = useMemo<SlashItem[]>(
		() => [
			...commandsToSlashItems([...(userCommands ?? []), ...(plugins?.commands ?? [])]),
			...libraryToSlashItems(allSkills),
		],
		[userCommands, plugins?.commands, allSkills],
	);
	const skillSpecsRef = React.useRef<Map<string, Promise<SkillView>>>(new Map());
	const getSkillRecord = useCallback((id: string): Promise<SkillRecord | SkillView> => {
		const cache = skillSpecsRef.current;
		let p = cache.get(id);
		if (!p) {
			p = skillApi
				.get(id)
				.catch((e): SkillView => {
					cache.delete(id);
					console.warn('[skill] getSkillRecord failed for', id, e?.message ?? e);
					return {
						id,
						name: id,
						enabled: false,
						display_name: null,
						description: '',
						tags: [],
						author: null,
						icon_url: null,
						url: null,
						hub_id: null,
						card_id: null,
						version: null,
					};
				});
			cache.set(id, p);
		}
		return p;
	}, []);

	/**
	 * Resolve all picked skills (fetches markdown if not cached) and build a
	 * single text block to inject into the LLM-side ``internal`` channel.
	 * Returns ``[]`` when nothing is picked so the caller can skip the merge.
	 *
	 * Markdown-less skills fall back to ``description`` rather than nothing —
	 * the model still benefits from the listing copy.
	 */
	const buildSkillContext = useCallback(
		async (selection: SlashItem[] | undefined): Promise<ContentBlock[]> => {
			// Desktop plugin instructions are resolved against the active revision on the host.
			const picked = (selection ?? []).filter(item => !isDesktopPluginSkillId(item.id));
			if (picked.length === 0) return [];
			const records = await Promise.all(picked.map((p) => getSkillRecord(p.id)));
			const lines: string[] = [];
			for (let i = 0; i < picked.length; i += 1) {
				const p = picked[i];
				const r = records[i];
				const label = p.display_name || p.name;
				// ``markdown`` exists on SkillRecord (the successful ``skillApi.get``
				// path) but not on the placeholder SkillView returned on failure.
				// The optional-chain keeps the type honest and lets TS narrow.
				const md = (r as SkillRecord).markdown || '';
				lines.push(
					md.trim().length > 0
						? `### ${label}\n\n${md}`
						: `### ${label}\n\n${p.description || '(no description)'}`,
				);
			}
			return [
				{
					id: crypto.randomUUID(),
					type: 'text',
					text: `[Selected skills]\n\n${lines.join('\n\n---\n\n')}`,
					created_at: new Date().toISOString(),
				} as TextBlock,
			];
		},
		[getSkillRecord],
	);

	// 请求触发与 SSE 首个可见块之间存在短暂空窗。用 state 而非 ref 记录流已
	// 开始，既让 React 生命周期可追踪，也避免异步 render 中修改 ref 的竞态。
	const [waitingForFirstResponse, setWaitingForFirstResponse] = useState(false);

	// Wrap onSend so the silent context block (cwd/git/turns/tools) plus the
	// picked-skill specs travel together as ``auto_context`` — appended to the
	// user-visible bubble only on the model side, never in the local Msg[] that
	// drives ASMessageBubble.
	const handleSend = useCallback(
		async (blocks: ContentBlock[], pickedSkills?: SlashItem[], deepResearch = false) => {
			resumeAutoScroll();
			// 本地状态先于 SSE 生命周期：技能上下文构建、创建首个会话以及
			// 服务端接受 trigger 都可能造成短暂空窗，不能让“思考中”漏掉。
			setWaitingForFirstResponse(true);
			try {
				const skillCtx = await buildSkillContext(pickedSkills);
				const fullContext = [...contextBlocks, ...skillCtx];
				await onSend(blocks, fullContext.length > 0 ? fullContext : undefined, pickedSkills, deepResearch ? { research: true } : undefined);
			} catch (error) {
				toast.error(error instanceof Error ? error.message : t('common.error'));
			} finally {
				// Trigger failures can return to idle before React ever observes streaming.
				setWaitingForFirstResponse(false);
			}
		},
		[onSend, contextBlocks, buildSkillContext, resumeAutoScroll, t],
	);
	// A queued message leaves out what will be out of date by its turn (recent turns, git state);
	// the local service adds the working directory when it sends it.
	const handleQueue = useCallback(async (blocks: ContentBlock[], pickedSkills: SlashItem[], deepResearch = false) => {
		if (!onQueue) return false;
		const tools = toolContext ? [{ id: crypto.randomUUID(), type: 'text', text: toolContext, created_at: new Date().toISOString() } as TextBlock] : [];
		return onQueue(blocks, [...tools, ...await buildSkillContext(pickedSkills)], pickedSkills, deepResearch ? { research: true } : undefined);
	}, [onQueue, toolContext, buildSkillContext]);
	// 审阅面板把整理好的意见交给同一条发送流程；能不能发由面板那边按输入框的条件判断。
	useEffect(() => {
		const onText = (event: Event) => {
			const { detail } = event as CustomEvent<SendChatText>;
			const now = new Date().toISOString();
			const blocks = [{ id: crypto.randomUUID(), type: 'text', text: detail.text, created_at: now, finished_at: now } as TextBlock];
			if (onQueue) detail.queued = handleQueue(blocks, []);
			else void handleSend(blocks);
		};
		window.addEventListener(SEND_CHAT_TEXT_EVENT, onText);
		return () => window.removeEventListener(SEND_CHAT_TEXT_EVENT, onText);
	}, [handleSend, handleQueue, onQueue]);
	// Only a session that finished loading with nothing in it is empty.
	// Treating "no messages yet" as empty would flash the greeting over
	// every session that does have history.
	// 从用户消息发出到第一个文本块或工具调用抵达 SSE 之间，模型已有任务
	// 但还没有可渲染内容。仅看最后一条消息，避免历史里旧的 assistant 回复
	// 错误地遮住当前轮的占位提示。
	const tailMessage = msgs[msgs.length - 1];
	useLiveReading(tailMessage, phase === 'streaming');
	const hasFirstAssistantContent =
		tailMessage?.role === 'assistant' && tailMessage.content.length > 0;
	const isWaitingForFirstResponse =
		!hasFirstAssistantContent && (waitingForFirstResponse ||
		phase === 'streaming' &&
		(!tailMessage ||
			tailMessage.role !== 'assistant' ||
			tailMessage.content.length === 0));
	// REPLY_START 之前使用独立 AI 占位；之后交由本轮 assistant 气泡承接。
	const waitingAssistantMessage = isWaitingForFirstResponse && tailMessage?.role === 'assistant'
		? tailMessage : undefined;

	const toConfirmedToolCalls = useMemo(() => {
		if (msgs.length === 0) return [];

		const lastMsg = msgs[msgs.length - 1];
		return getContentBlocks(lastMsg, 'tool_call')
			.filter((tc) => tc.state === 'asking')
			.map((tc) => ({ replyId: lastMsg.id, toolCall: tc }));
	}, [msgs]);
	const accountName = getUsername() || getEmail()?.split('@')[0] || '';
	const timeGreeting = t(timeGreetingKey(new Date().getHours()));
	const salutation = accountName ? t('chat.greetingWithName', { greeting: timeGreeting, name: accountName }) : timeGreeting;
	const generalLines = lineList(t(GENERAL_LINE_KEY, { returnObjects: true }));
	const slotLines: Record<DaySlot, string[]> = {
		morning: lineList(t(SLOT_LINE_KEYS.morning, { returnObjects: true })),
		afternoon: lineList(t(SLOT_LINE_KEYS.afternoon, { returnObjects: true })),
		evening: lineList(t(SLOT_LINE_KEYS.evening, { returnObjects: true })),
		night: lineList(t(SLOT_LINE_KEYS.night, { returnObjects: true })),
	};
	// A new line each time the chat becomes empty (a new conversation), kept by id
	// so re-renders and language switches show the same line.
	const [greetingId, setGreetingId] = useState<string | null>(null);
	useLayoutEffect(() => {
		if (!isEmpty) return;
		const slot = daySlot(new Date().getHours());
		const id = pickGreetingId(greetingIds(slot, generalLines.length, slotLines[slot].length), readLastGreeting());
		rememberGreeting(id);
		setGreetingId(id);
		// Lists only change with the language; the id stays valid across it.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isEmpty]);
	const rotatingGreeting = greetingId && greetingId !== SALUTATION_ID
		? greetingText(greetingId, generalLines, slotLines) ?? salutation
		: salutation;
	const greeting = greetingOverride ?? (projectName
		? t('chat.greetingProject', { project: projectName })
		: rotatingGreeting);

	// On an empty session the prompt and the input centre together, so every box
	// down to the message list shrinks to its content instead of filling.
	const { width: chatWidth } = useChatWidth();
	const resumeButton = (replyId: string, variant: 'default' | 'outline' = 'default') => closed ? null : (
		<Button
			variant={variant}
			size={'xs'}
			data-testid="resume-task"
			disabled={disabled || sendDisabled}
			onClick={() => {
				if (onResume) {
					void onResume(replyId);
					return;
				}
				onSend([
					{
						id: crypto.randomUUID(),
						type: 'text',
						text: t(
							'chat.maxItersExceeded.continue',
						),
						created_at:
							new Date().toISOString(),
						finished_at:
							new Date().toISOString(),
					} as TextBlock,
				]);
			}}
		>
			{t('chat.maxItersExceeded.continue')}
		</Button>
	);

	// ─────── edit, ask again, branch ───────
	const [editing, setEditing] = useState<string | null>(null);
	const [confirming, setConfirming] = useState<{ id: string; elsewhere: boolean } | null>(null);
	useEffect(() => { setEditing(null); setConfirming(null); }, [smartScope]);
	const { msgs: shown, viewed } = useMemo(
		() => branches ? withViewedAnswers(msgs, branches.versions, branches.viewing) : { msgs, viewed: new Set<string>() },
		[msgs, branches],
	);
	const origin = branches?.origin;
	const originAt = origin ? shown.findIndex(message => message.id === origin.message_id) + 1 : -1;
	const cannotRun = phase !== 'idle' || disabled || !!sendDisabled || !!branches?.busy;
	const lastQuestionAt = lastUserIndex(shown, shown.length - 1);
	const closeEditor = (id: string) => {
		setEditing(null);
		// Keyboard users go on from where they were.
		requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-message-delete="${CSS.escape(id)}"] [data-message-action="edit"]`)?.focus());
	};
	const messageControls = (message: Msg, index: number) => {
		if (!branches || message.role === 'system') return { actions: [] as MessageAction[] };
		const isUser = message.role === 'user';
		const userAt = lastUserIndex(shown, index);
		const user = shown[userAt];
		const next = shown[index + 1];
		const endsTurn = !next || next.role === 'user';
		const isLastTurn = index >= lastQuestionAt;
		const running = phase !== 'idle' && index === shown.length - 1;
		const actions: MessageAction[] = [];
		if (!closed && !viewed.has(message.id) && !(running && !isUser)) {
			if (isUser && !branches.inPlaceOnly) actions.push({ key: 'edit', label: t('messageBubble.branch.edit'), disabled: cannotRun, run: () => setEditing(message.id) });
			// A question left without an answer can be answered too.
			if (user && (isUser ? !next : endsTurn) && (isLastTurn || !branches.inPlaceOnly)) actions.push({
				key: 'regenerate', disabled: cannotRun,
				label: t(isUser ? 'messageBubble.branch.answer' : isLastTurn ? 'messageBubble.branch.regenerate' : 'messageBubble.branch.regenerateElsewhere'),
				run: () => {
					if (changedAfter(shown, userAt)) setConfirming({ id: message.id, elsewhere: !isLastTurn });
					else void branches.regenerate(message.id);
				},
			});
			if (!branches.inPlaceOnly) actions.push({ key: 'branch', label: t('messageBubble.branch.branch'), disabled: branches.busy, run: () => void branches.branch(message.id) });
		}
		const versions = user && endsTurn && !running ? branches.versions[user.id] : undefined;
		const looking = user ? branches.viewing[user.id] ?? versions?.active : undefined;
		return {
			actions,
			answerSwitcher: versions && looking !== undefined ? (
				<AnswerSwitcher index={looking} total={versions.items.length} continuedFrom={looking === versions.active ? undefined : versions.active}
					disabled={branches.busy || (isLastTurn && phase !== 'idle')} onShow={to => branches.showVersion(user.id, to)} />
			) : undefined,
			editor: editing === message.id ? (
				<MessageEditor key={message.id}
					initial={message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')}
					hasAttachments={message.content.some(block => block.type === 'data')}
					changed={changedAfter(shown, index)} disabled={cannotRun}
					onCancel={() => closeEditor(message.id)}
					onSend={text => branches.edit(message.id, text)} />
			) : undefined,
		};
	};

	return (
		<div
			data-chat-empty={isEmpty}
			data-chat-width={chatWidth}
			style={{ '--chat-max': CHAT_WIDTH_MAX[chatWidth] } as React.CSSProperties}
			className={cn(
				'flex flex-col h-full w-full items-center gap-4 [container-type:inline-size] [--chat-gutter:clamp(1rem,3cqw,2rem)]',
				isEmpty && 'justify-center',
				className,
			)}
		>
			{loading ? (
				<ChatSkeleton />
			) : isEmpty ? (
				// 空态标题保持纯文字。Electron 对文字背景裁剪的兼容渲染曾将
				// 渐变标题错误绘制成整块白色矩形，因此不再依赖 background-clip。
				<div className="relative flex w-full max-w-[46rem] flex-col items-center gap-3 px-4 text-center">
					<Greeting key={greeting} text={greeting} />
					{greetingNote && <p data-testid="greeting-note" className="max-w-[34rem] text-[13px] leading-5 text-pretty text-muted-foreground motion-safe:animate-fade-up">{greetingNote}</p>}
					{!greetingNote && <NewYearNote />}
				</div>
			) : (
				<MessageScrollerProvider autoScroll={false} defaultScrollPosition={'end'}>
					<MessageScroller>
						<MessageScrollerViewport
							ref={viewportRef}
							onScroll={onScroll}
							onWheel={onWheel}
							onTouchMove={pause}
							onKeyDown={onKeyDown}
							onPointerDown={onPointerDown}
						>
							<MessageScrollerContent ref={contentRef} className="mx-auto w-full max-w-[calc(var(--chat-max)+var(--chat-gutter)*2)] pt-6 pb-2 px-[var(--chat-gutter)]">
								{shown.map((message, index) => {
									const { actions, answerSwitcher, editor } = messageControls(message, index);
									return (
										<React.Fragment key={message.id}>
										{origin && originAt === index && <BranchMarker origin={origin} />}
										<MessageScrollerItem
											messageId={message.id}
										>
											<DeletableMessage id={message.id} onDelete={onDeleteMessage} enabled={phase === 'idle' && !loading && message.role !== 'system' && !viewed.has(message.id)} hasNext={index < shown.length - 1} actions={editor ? [] : actions}>
											{(deleteAction, replyDelete) => <>
										<ASMessageBubble
											message={message}
												{...(message.role === 'user'
													? { deleteAction, extraActions: actions.length ? <MessageActionButtons actions={actions} /> : undefined }
													: { replyActions: actions, replyDelete, onShare })}
												answerSwitcher={answerSwitcher}
												editor={editor}
												errorAction={failedMidway && onResume && phase === 'idle' && message === latestReply ? resumeButton(message.id) : undefined}
												resumeAction={interrupted && !cutOff && onResume && phase === 'idle' && message === latestReply ? resumeButton(message.id, 'outline') : undefined}
												isGenerating={phase !== 'idle' && message.role === 'assistant' && index === shown.length - 1}
											stage={phase !== 'idle' && index === shown.length - 1 && message.role === 'assistant' ? runStage(run) : undefined}
											planStep={phase !== 'idle' && index === shown.length - 1 && message.role === 'assistant' ? planStep : undefined}
											skillLibrary={allSkills}
											onUserConfirm={onUserConfirm}
											showThinking={message === waitingAssistantMessage}
											showTimestamp
											question={message.role === 'assistant' ? previousUserText(shown, index) : undefined}
											research={message.role === 'assistant' ? researchSoFar(shown, index) : undefined}
										/>
									</>}
										</DeletableMessage>
										</MessageScrollerItem>
										</React.Fragment>
									);
								})}
								{origin && originAt === shown.length && <BranchMarker origin={origin} />}
								{isWaitingForFirstResponse && !waitingAssistantMessage && (
									<MessageScrollerItem messageId="pending-assistant">
										<AssistantThinkingMessage />
									</MessageScrollerItem>
								)}
								{latestReply && (limitReached || (cutOff && onResume)) && phase === 'idle' && !closed && (
										<Alert
											variant={'default'}
											className="border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-50"
										>
											<TriangleAlert />
											<AlertTitle>
												{t(cutOff ? 'chat.runInterrupted.title' : 'chat.maxItersExceeded.title')}
											</AlertTitle>
											<AlertDescription>
												{t(cutOff ? 'chat.runInterrupted.description' : 'chat.maxItersExceeded.description')}
											</AlertDescription>
											<AlertAction>
												{resumeButton(latestReply.id)}
											</AlertAction>
										</Alert>
									)}
							</MessageScrollerContent>
						</MessageScrollerViewport>
						{/* 阻止组件自带的瞬间跳转，改由 resumeAutoScroll 平滑滑到底部。按钮是否出现
						    由 useChatAutoScroll 决定（只在用户主动上滑离开底部时），组件自带的
						    “离底几像素就显示”在平滑跟随时会反复闪现，这里用 data-detached 盖住。 */}
						<MessageScrollerButton
							className="rounded-rect data-[detached=false]:pointer-events-none! data-[detached=false]:opacity-0!"
							data-detached={detached}
							aria-hidden={!detached || undefined}
							tabIndex={detached ? undefined : -1}
							onClick={event => { event.preventDefault(); resumeAutoScroll(); }}
						/>
					</MessageScroller>
				</MessageScrollerProvider>
			)}
			{branches && <RegenerateDialog open={!!confirming} elsewhere={!!confirming?.elsewhere} onClose={() => setConfirming(null)}
				onConfirm={() => { if (confirming) void branches.regenerate(confirming.id); setConfirming(null); }} />}

			{/* 输入区不随 loading 卸载：会话切换/恢复的加载窗口里，整块卸载会
			    连带拆掉 WorkspacePicker 与模型选择器——打开一半的弹层被销毁、
			    点击全部落空，用户视角就是"选不了文件夹、选不了模型、点不动"。
			    loading 只影响上方消息区（骨架屏有延迟，
			    短窗几乎无感），输入区始终可用。 */}
			{/* In a conversation the composer and the messages share the width chosen in settings; the new-chat page keeps it centered. */}
			<div className={cn('relative mx-auto w-[calc(100%-var(--chat-gutter)*2)] pb-1.5', isEmpty ? 'max-w-[46rem]' : 'max-w-(--chat-max)')}>
					{/* 权限确认卡没有任何动画：直接出现、直接消失；问题卡只做一次很短的淡入。 */}
					<div className="absolute bottom-full start-0 end-0 z-50 mx-auto mb-2 max-w-[46rem]">
						{toConfirmedToolCalls.length > 0 ? (
							<ConfirmCard
								key={`${toConfirmedToolCalls[0].replyId}:${toConfirmedToolCalls[0].toolCall.id}`}
								toolCall={toConfirmedToolCalls[0].toolCall}
								onUserConfirm={(confirm, rules, feedback) =>
									onUserConfirm(
										toConfirmedToolCalls[0].toolCall,
										confirm,
										toConfirmedToolCalls[0].replyId,
										rules,
										feedback,
									)
								}
							/>
						) : footerSlotKey ? (
							<QuestionAppear key={footerSlotKey}>{footerSlot}</QuestionAppear>
						) : (
							footerSlot
						)}
					</div>
					{/* 新聊天保留项目入口；已创建的会话直接显示输入卡片。 */}
					{queueSlot}
					{closed ? <ConversationClosed onNew={closed.onNew} /> : composerInstead ?? <TextInput
						autoFocus={autoFocusInput}
						notice={composerNotice}
						noticeAction={composerNoticeAction}
						variant={composerVariant}
						className="w-full"
						onSend={handleSend}
						onQueue={onQueue ? handleQueue : undefined}
						research={research}
						placeholder={onQueue ? t('messageQueue.placeholder') : composerPlaceholder}
						commandItems={slashItems}
						skillCatalogReady={!library.loading && !library.error && (!getDesktopPluginBridge() || plugins !== undefined)}
						disabled={disabled}
						sendDisabled={sendDisabled}
						smartInput={smartInput}
						allowedInputTypes={allowedInputTypes}
						fileProcessor={fileProcessor}
						phase={phase}
						onInterrupt={onInterrupt}
						pause={run && onPause ? { on: run.pauseRequested, set: onPause } : undefined}
						footerLeft={contextUsage ? <>{permissionControl}<ContextRing {...contextUsage} /></> : permissionControl}
						footerRight={modelControl}
						metaLeft={isEmpty && showWorkspace ? (
							<div className="composer-context flex min-w-0 items-center">
								<WorkspacePicker
									value={cwd}
									onChange={onCwdChange}
									composer
									className="max-w-full shrink-0 bg-transparent px-2 text-[13px] font-normal text-foreground hover:bg-accent"
								/>
							</div>
						) : undefined}
					/>}
				</div>
		</div>
	);
};

/** 问题卡出现时的克制淡入（120ms，上移 4px）；系统要求减少动态效果时直接出现。 */
function QuestionAppear({ children }: { children: React.ReactNode }) {
	const reduce = useReducedMotion();
	return (
		<motion.div
			initial={reduce ? false : { opacity: 0, y: 4 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.12, ease: 'easeOut' }}
		>
			{children}
		</motion.div>
	);
}

export const ChatContent = React.memo(ChatContentComponent);
