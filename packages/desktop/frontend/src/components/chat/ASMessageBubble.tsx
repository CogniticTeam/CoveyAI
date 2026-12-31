import { ReplyFinishedReason } from '@agentscope-ai/agentscope/event';
import type {
	ContentBlock,
	DataBlock,
	Msg,
	TextBlock,
	ThinkingBlock,
	ToolCallBlock,
	ToolResultBlock,
} from '@agentscope-ai/agentscope/message';
import { motion } from 'framer-motion';
import {
	Check,
	ChevronDown,
	ChevronRight,
	CirclePlay,
	Copy,
	FileText,
	FileVideo2,
	ImageOff,
	Telescope,
	TriangleAlert,
} from 'lucide-react';
import { Sparkles } from 'lucide-react';
import * as mime from 'mime-types';
import { createContext, lazy, memo, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { MemoryNote } from './MemoryNote';
import type { MessageAction } from './MessageBranchActions';
import { ReportActions } from './research/ReportActions';
import { ResearchPanel } from './research/ResearchPanel';
import { SecretRevealButton, SecretText } from './SecretReveal';
import { renderToolItems } from './tool-renderers';
import {
	collectChangedFiles,
	getResultDiffStats,
	ToolStateIcon,
} from './tool-renderers/_shared';
import { ChangedFilesCard } from './tool-renderers/ChangedFilesCard';
import { ToolLiveContext, ToolReplyRunningContext } from './tool-renderers/live';
import { skillNameOf, skillShortName } from './tool-renderers/SkillRenderer';
import {
	filePathOf,
	KindIcon,
	LineStats,
	mcpNameParts,
	serverLabel,
	toolKind,
	toolStatus,
	type ToolKind,
} from './tool-renderers/ToolCallDisplay';
import { resultMedia, ToolResultMedia } from './tool-renderers/ToolResultMedia';
import type { TFunction, ToolCallWithResult } from './tool-renderers/types';
import type { SkillView } from '@/api';
import { ImageAttachmentTile, imageBlockSrc } from '@/components/chat/ImageAttachmentTile';
import { LivePreviewCard } from '@/components/chat/LivePreviewCard';
import { LiveReadingStop, ReplyActionBar, type ReplyDelete } from '@/components/chat/ReplyActions';
import {WebPreviewCard} from '@/components/chat/WebPreviewCard';
import { InkText } from '@/components/markdown/InkText';
import { useReplyOpening } from '@/components/markdown/useReplyFade';
import { OfficeFileCard } from '@/components/office/OfficeFileCard';
import { OpenedThreads, ProjectMessage, projectMessage } from '@/components/project/ProjectMessage';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
	Attachment,
	AttachmentContent,
	AttachmentDescription,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
} from '@/components/ui/attachment.tsx';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx';
import { Badge } from '@/components/ui/badge';
import { Bubble, BubbleContent } from '@/components/ui/bubble.tsx';
import { Button } from '@/components/ui/button';
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from '@/components/ui/collapsible.tsx';
import { Marker, MarkerContent } from '@/components/ui/marker';
import { Message, MessageFooter, MessageContent } from '@/components/ui/message';
import { useAudioBlock, useReplayController } from '@/context/AudioContext';
import type { RunStatus, SteerBlock } from '@/hooks/useMessages';
import i18n from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { attachmentSummary, type AttachmentBlock } from '@/lib/chatFileAttachments';
import { canPreview, messagePreviews, NONE as NO_PREVIEWS } from '@/lib/livePreview';
import { memoryChanges } from '@/lib/memoryChanges';
import { attachmentRuns, mergeToolRounds, orderedUserContent } from '@/lib/messageOrder';
import { collectOfficeFiles } from '@/lib/officeFiles';
import { plainError } from '@/lib/plainError';
import { canResearch, isResearchQuestion, reportTitle } from '@/lib/research';
import { isMaskedUrl, SecretScopeContext, useMaskedCalls, useMaskedText, useSecretScope } from '@/lib/secretScope';
import { cn } from '@/lib/utils';
import { copyToClipboard, formatTime } from '@/utils/common';
import 'streamdown/styles.css';

// Streamdown 连同代码高亮、数学与 Mermaid 插件体积很大。空会话没有任何
// Markdown 要渲染，不该因此延后首个输入框；真正收到文本/思考块时再下载。
const Markdown = lazy(async () => ({
	default: (await import('@/components/markdown')).Markdown,
}));

function MarkdownFallback({ children, className }: { children: string; className?: string }) {
	return <div dir="auto" className={cn('whitespace-pre-wrap break-words', className)}>{children}</div>;
}

/** 这条回复是否还在生成。旧记录里的块可能没有 finished_at，不能只看它来判断文字还会不会增长。 */
const GeneratingContext = createContext(false);

/** 链接里的密钥被遮住时，按显示的地址打开会去错地方：先提示，不打开。 */
const linkSafety = {
	enabled: true,
	onLinkCheck: (url: string) => {
		if (!isMaskedUrl(url)) return false;
		toast(i18n.t('secretMask.linkHidden'));
		return new Promise<boolean>(() => {});
	},
};

/** 消息正文与思考的唯一入口：先遮盖疑似密钥再交给 Markdown，流式输出也不会先闪出明文。 */
function LazyMarkdown({ children, block, ...props }: React.ComponentProps<typeof Markdown> & { block: { id?: string; created_at?: string } }) {
	const { revealed, settled } = useContext(SecretScopeContext);
	const generating = useContext(GeneratingContext);
	const text = useMaskedText(typeof children === 'string' ? children : '', generating && !!props.isAnimating);
	const opening = useReplyOpening(block.id, block.created_at, generating && !!props.isAnimating);
	return (
		<Suspense fallback={<MarkdownFallback className={props.className}>{text}</MarkdownFallback>}>
			{/* 切换显示时整段换新，不留上一份文字，也不重播流动效果。 */}
			<Markdown key={settled ? String(revealed) : undefined} linkSafety={linkSafety} opening={opening && !settled} {...props}>{text}</Markdown>
		</Suspense>
	);
}

function sendMotionEnabled(): boolean {
	if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
	try { return window.localStorage.getItem('tora.motion.mode') !== 'off'; }
	catch { return true; }
}

/**
 * A run of *consecutive* tool calls (of any name) collapsed into a single
 * container, each call paired to its result. The one aggregated summary/fold
 * renders here; every call inside is dispatched to its dedicated per-tool
 * renderer via `renderToolCall`.
 */
interface ToolCallGroupBlock {
	type: 'tool_call_group';
	calls: ToolCallWithResult[];
	created_at?: string;
	finished_at?: string;
}

type ExtendedContentBlock = ContentBlock | ToolCallGroupBlock;

/**
 * Pair every tool_call with its tool_result (by id) and collect *consecutive*
 * tool calls into a single `tool_call_group`, regardless of tool name — so a
 * run like `[Read, Read, Edit, some_mcp_tool]` becomes one collapsible
 * container. Non-tool blocks (text, thinking, data, ...) break the run and
 * pass through unchanged at their original position.
 *
 * Results may arrive after their calls — concurrent tool use lays content out
 * as `[call_A, call_B, result_A, result_B]` — so calls are paired by id in a
 * first pass before the run is assembled.
 */
function groupToolCalls(content: ContentBlock[]): ExtendedContentBlock[] {
	// Pass 1: pair calls ↔ results by id; remember non-tool blocks in order.
	const callMap = new Map<string, ToolCallWithResult>();
	const orphanResults: ToolResultBlock[] = [];
	const ordering: Array<{ type: 'tool'; id: string } | { type: 'other'; block: ContentBlock }> =
		[];

	for (const block of content) {
		if (block.type === 'tool_call') {
			callMap.set(block.id, { call: block });
			ordering.push({ type: 'tool', id: block.id });
		} else if (block.type === 'tool_result') {
			const matching = callMap.get(block.id);
			if (matching) matching.result = block;
			else orphanResults.push(block);
		} else {
			ordering.push({ type: 'other', block });
		}
	}

	// Pass 2: walk the ordering, accumulating consecutive calls into one group.
	const result: ExtendedContentBlock[] = [];
	let current: ToolCallWithResult[] = [];
	const flush = () => {
		if (current.length === 0) return;
		result.push({ type: 'tool_call_group', calls: current });
		current = [];
	};

	for (const item of ordering) {
		if (item.type === 'other') {
			flush();
			result.push(item.block);
		} else {
			const entry = callMap.get(item.id);
			if (entry) current.push(entry);
		}
	}
	flush();

	// Orphan results (no matching call) — surface each as its own group.
	for (const block of orphanResults) {
		result.push({
			type: 'tool_call_group',
			calls: [
				{
					call: {
						type: 'tool_call',
						id: block.id,
						name: block.name,
						input: '',
						state: 'finished' as const,
						created_at: block.created_at,
						finished_at: block.finished_at,
					},
					result: block,
				},
			],
		});
	}

	return result;
}

const AUDIO_WAVE_LINES: Array<{ x: number; y1: number; y2: number }> = [
	{ x: 2, y1: 10, y2: 13 },
	{ x: 6, y1: 6, y2: 17 },
	{ x: 10, y1: 3, y2: 21 },
	{ x: 14, y1: 8, y2: 15 },
	{ x: 18, y1: 5, y2: 18 },
	{ x: 22, y1: 10, y2: 13 },
];

function AudioWave({ isPlaying = true, className }: { isPlaying?: boolean; className?: string }) {
	return (
		<>
			{isPlaying && (
				<style>{`
					@keyframes audioWave {
						0%, 100% { transform: scaleY(1); }
						50%      { transform: scaleY(0.3); }
					}
				`}</style>
			)}
			<svg
				xmlns="http://www.w3.org/2000/svg"
				width="24"
				height="24"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth={2}
				strokeLinecap="round"
				strokeLinejoin="round"
				className={className}
			>
				{AUDIO_WAVE_LINES.map(({ x, y1, y2 }, i) => (
					<line
						key={x}
						x1={x}
						x2={x}
						y1={y1}
						y2={y2}
						style={{
							transformOrigin: `${x}px 12px`,
							animation: isPlaying
								? `audioWave 0.8s ease-in-out ${i * 0.12}s infinite`
								: 'none',
						}}
					/>
				))}
			</svg>
		</>
	);
}

/**
 * Inline audio control rendered *inside* the time/usage Badge so the play
 * icon visually merges into the same chip rather than floating as its own
 * pill.
 */
function AudioInlineControl({ block }: { block: DataBlock }) {
	const { t } = useTranslation();
	const audioState = useAudioBlock(block.id);
	const replayController = useReplayController();
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const [isPlaying, setIsPlaying] = useState(false);

	const isStreaming = audioState?.status === 'streaming';

	// Don't build the giant base64 data URL while bytes are still streaming —
	// it would re-allocate on every DATA_BLOCK_DELTA. Live playback during
	// that window is handled by the manager's WavStreamPlayer; we only need
	// `src` for replay after the stream ends (or for historical messages).
	let src: string | null = null;
	if (!isStreaming) {
		if (audioState?.url) {
			src = audioState.url;
		} else if (block.source.type === 'url') {
			src = block.source.url;
		} else if (block.source.type === 'base64' && block.source.data) {
			src = `data:${block.source.media_type};base64,${block.source.data}`;
		}
	}

	// Reset the hidden <audio> when the source URL changes (e.g. streaming
	// just transitioned to a Blob URL). Without an explicit load() some
	// browsers keep the previous (or empty) source bound to the element.
	useEffect(() => {
		const el = audioRef.current;
		if (!el || !src) return;
		setIsPlaying(false);
		el.load();
	}, [src]);

	// Pause when a newer reply interrupts this block's playback.
	const interruptCount = audioState?.interruptCount ?? 0;
	useEffect(() => {
		if (interruptCount === 0) return;
		const el = audioRef.current;
		if (el && !el.paused) {
			el.pause();
		}
	}, [interruptCount]);

	if (isStreaming) {
		return <AudioWave isPlaying className="ms-1" />;
	}

	if (!src) return null;

	const toggle = async () => {
		const el = audioRef.current;
		if (!el) return;
		if (el.paused) {
			replayController?.play(el);
			try {
				await el.play();
			} catch (err) {
				console.error('Audio playback failed', err);
			}
		} else {
			el.pause();
			replayController?.stop();
		}
	};

	return (
		<>
			<button
				type="button"
				onClick={toggle}
				aria-label={
					isPlaying ? t('messageBubble.pauseAudio') : t('messageBubble.playAudio')
				}
				className="ms-1 inline-flex cursor-pointer items-center transition-opacity hover:opacity-70"
			>
				{isPlaying ? (
					<AudioWave isPlaying className="size-3" />
				) : (
					<CirclePlay className="size-3" />
				)}
			</button>
			<audio
				ref={audioRef}
				src={src}
				preload="auto"
				onPlay={() => setIsPlaying(true)}
				onPause={() => setIsPlaying(false)}
				onEnded={() => setIsPlaying(false)}
			/>
		</>
	);
}

/**
 * Copies the message's text to the clipboard, flipping to a check mark
 * for a moment so the click has visible feedback. The surrounding action bar reveals it on hover or keyboard focus.
 */
function CopyButton({ text: source }: { text: string }) {
	const { t } = useTranslation();
	// 默认复制遮盖后的内容，点了「显示密钥」才复制原文。
	const text = useMaskedText(source);
	const [copySequence, flashCopied] = useState(0);
	useEffect(() => {
		if (!copySequence) return;
		const timer = window.setTimeout(() => flashCopied(0), 1600);
		return () => window.clearTimeout(timer);
	}, [copySequence]);

	const handleCopy = async () => {
		if (await copyToClipboard(text)) flashCopied(value => value + 1);
	};

	return (
		<Button
			variant="ghost"
			size="icon-xs"
			className="text-muted-foreground"
			tooltip={t('messageBubble.copy')}
			aria-label={t('messageBubble.copy')}
			onClick={handleCopy}
		>
			{copySequence ? <Check key={copySequence} className="motion-safe:animate-[tora-copy-confirm_180ms_ease-out_both]" /> : <Copy />}
		</Button>
	);
}

/** 消息的本地发送时间；可见方式由调用方决定。 */
function MessageTimestamp({ value }: { value: string }) {
	const timestamp = new Date(value);
	if (Number.isNaN(timestamp.getTime())) return null;
	const hour = String(timestamp.getHours()).padStart(2, '0');
	const minute = String(timestamp.getMinutes()).padStart(2, '0');
	return <time dateTime={value} className="tabular-nums text-[11px] font-normal">{hour}:{minute}</time>;
}

/** 首个回复内容抵达前，在 AI 正文位置展示等待状态。 */
function ThinkingStatus() {
	const { t } = useTranslation();
	return (
		<span className="inline-flex items-center gap-1.5 self-start py-2 text-sm text-muted-foreground" role="status" aria-live="polite">
			<span className="flex gap-0.5" aria-hidden>
				<span className="size-1 animate-pulse rounded-full bg-current [animation-delay:-300ms]" />
				<span className="size-1 animate-pulse rounded-full bg-current [animation-delay:-150ms]" />
				<span className="size-1 animate-pulse rounded-full bg-current" />
			</span>
			{t('chat.thinking')}
		</span>
	);
}

/** REPLY_START 尚未创建 assistant 消息时，先占据同样的回复位置。 */
export function AssistantThinkingMessage() {
	return <Message align="start" data-role="assistant"><MessageContent><ThinkingStatus /></MessageContent></Message>;
}

/**
 * The collapsible title of one round of tool calls, in the order the actions
 * first happened: "Ran 2 commands, searched the web, edited 1 file". While a
 * call is still running its action is named in the present tense at the end
 * ("…, searching the web"). Edit/Write line counts are summed for the badge.
 */
function summarizeToolGroup(calls: ToolCallWithResult[], t: TFunction, replyRunning: boolean) {
	const order: ToolKind[] = [];
	const counts = new Map<ToolKind, number>();
	const servers: string[] = [];
	const editedFiles = new Set<string>();
	let insertions = 0;
	let deletions = 0;
	let active: ToolKind | undefined;

	for (const pair of calls) {
		const kind = toolKind(pair);
		const status = toolStatus(pair, !replyRunning);
		if (status === 'running' || status === 'asking') {
			active = kind;
			continue;
		}
		if (!counts.has(kind)) order.push(kind);
		const amount = kind === 'image' ? Math.max(1, resultMedia(pair.result).length) : 1;
		counts.set(kind, (counts.get(kind) ?? 0) + amount);
		if (kind === 'mcp') {
			const label = serverLabel(mcpNameParts(pair.call.name).server);
			if (!servers.includes(label)) servers.push(label);
		}
		if (kind === 'write' || kind === 'edit') {
			editedFiles.add(filePathOf(pair) ?? pair.call.id);
			const stats = getResultDiffStats(pair.result);
			if (stats) {
				insertions += stats.insertions;
				deletions += stats.deletions;
			}
		}
	}

	const parts: string[] = [];
	let fileCounted = false;
	for (const kind of order) {
		if (kind === 'write' || kind === 'edit') {
			if (fileCounted) continue;
			fileCounted = true;
			parts.push(t('tool.display.group.edit', { count: editedFiles.size }));
		} else if (kind === 'mcp') {
			parts.push(t('tool.display.group.mcp', { servers: servers.join(t('tool.display.group.and')) }));
		} else {
			parts.push(t(`tool.display.group.${kind}`, { count: counts.get(kind) ?? 0 }));
		}
	}
	if (active) parts.push(t(`tool.display.group.active.${active}`));
	const joined = parts.length > 0
		? parts.join(t('tool.display.group.separator'))
		: t('tool.display.group.other', { count: calls.length });
	// Sentence-case only the very first letter (a no-op for Chinese).
	const title = joined.length > 0 ? joined[0].toUpperCase() + joined.slice(1) : joined;
	const leadKind = active ?? toolKind(calls[0]);
	return { title, insertions, deletions, leadKind };
}

function isAudioBlock(block: ExtendedContentBlock) {
	return block.type === 'data' && block.source.media_type.split('/')[0] === 'audio';
}

/** 最后一段工具/思考之后的正文是结语；此前的正文属于任务过程。 */
function splitAssistantContent(blocks: ExtendedContentBlock[]) {
	// AI 回复里的图片、文件保持在原来的位置（文字—图片—文字的顺序不变）；只有音频
	// 在页脚用播放控件呈现。此前所有 data 块都被拿出正文、统一放在消息最底部。
	const visible = blocks.filter((block) => !isAudioBlock(block));
	let lastProcessIndex = -1;
	for (let index = visible.length - 1; index >= 0; index -= 1) {
		// 图片和文字一样属于正文/结语，工具与思考才算任务过程。
		if (visible[index].type !== 'text' && visible[index].type !== 'data') {
			lastProcessIndex = index;
			break;
		}
	}
	// 进度文字会把连续工具分组拆开；同一轮的工具在过程末尾汇总成一行。
	// 返回了图片的那一步就地收成一行，截图不会被挪到后面的进度文字之后。
	return {
		processBlocks: mergeToolRounds<ExtendedContentBlock, ToolCallWithResult>(
			visible.slice(0, lastProcessIndex + 1),
			(block) => block.type === 'tool_call_group' ? block.calls : null,
			(pair) => resultMedia(pair.result).length > 0,
			(calls) => ({ type: 'tool_call_group', calls }),
		),
		finalBlocks: visible.slice(lastProcessIndex + 1),
	};
}

function formatProcessDuration(seconds: number, t: TFunction) {
	const whole = Math.max(0, Math.floor(seconds));
	const hours = Math.floor(whole / 3600);
	const minutes = Math.floor((whole % 3600) / 60);
	const rest = whole % 60;
	if (hours) return `${hours}${t('messageBubble.taskProcess.hour')}${minutes}${t('messageBubble.taskProcess.minute')}`.trim();
	if (minutes) return `${minutes}${t('messageBubble.taskProcess.minute')}${rest}${t('messageBubble.taskProcess.second')}`.trim();
	return `${rest}${t('messageBubble.taskProcess.second')}`.trim();
}

/** 秒表单独更新，避免长任务每秒重新渲染整段过程与 Markdown。 */
function ProcessDurationLabel({ message, finished, stage, planStep }: { message: Msg; finished: boolean; stage?: RunStage; planStep?: string }) {
	const { t } = useTranslation();
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (finished) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [finished]);

	const start = Date.parse(message.created_at);
	const end = finished ? Date.parse(message.finished_at ?? '') : now;
	const duration = Number.isFinite(start) && Number.isFinite(end)
		? formatProcessDuration((end - start) / 1000, t)
		: null;
	const title = duration
		? t(finished ? 'messageBubble.taskProcess.finished' : 'messageBubble.taskProcess.running', { duration })
		: t('messageBubble.taskProcess.title');
	return <span className="min-w-0 truncate">{title}{stage && !finished && <span data-run-stage={stage}> · {t(`messageBubble.taskProcess.stage.${stage}`)}</span>}
		{planStep && !finished && <span data-plan-step title={planStep}> · <bdi>{planStep}</bdi></span>}</span>;
}

/** The message format has no such block of its own, so it is told apart here. */
const steerOf = (block: ExtendedContentBlock) => ((block as { type: string }).type === 'steer' ? block as unknown as SteerBlock : null);

/** What the user added while the task ran, at the point where the task took it up. */
function SteerMessage({ block }: { block: SteerBlock }) {
	const { t } = useTranslation();
	// Passed on by the project's coordinator while the thread was at work.
	if (block.from === 'coordinator') return (
		<div className="my-1 w-full rounded-xl border border-border px-3 py-2 text-sm" data-steer-message>
			<span className="text-xs text-muted-foreground">{t('projects.fromCoordinator')}</span>
			<p dir="auto" className="mt-0.5 break-words whitespace-pre-wrap"><SecretText text={block.text} /></p>
		</div>
	);
	return (
		<div className="my-1 flex flex-col items-end gap-1.5" data-steer-message>
			{block.files.length > 0 && <AttachmentGroup className="max-w-full">{block.files.map((file) => <ASBlock block={file} key={file.id} />)}</AttachmentGroup>}
			{block.text && <Bubble variant="tinted" className="self-end"><BubbleContent dir="auto"><SecretText text={block.text} /></BubbleContent></Bubble>}
		</div>
	);
}

function ProcessSteps({ blocks, finished }: { blocks: ExtendedContentBlock[]; finished: boolean }) {
	return <ToolReplyRunningContext.Provider value={!finished}>
		{blocks.map((block, index) => steerOf(block) ? <SteerMessage key={index} block={steerOf(block)!} /> : <Bubble key={index} variant="ghost">
			<BubbleContent><ASBlock block={block} inline /></BubbleContent>
		</Bubble>)}
	</ToolReplyRunningContext.Provider>;
}

/** 一轮任务的轨迹只折叠一次，结语与改动摘要始终留在外面。 */
function AssistantTaskProcess({ message, blocks, finished, stage, planStep }: {
	message: Msg;
	blocks: ExtendedContentBlock[];
	finished: boolean;
	stage?: RunStage;
	planStep?: string;
}) {
	const [open, setOpen] = useState(() => !finished);
	const wasFinished = useRef(finished);
	useEffect(() => {
		if (!wasFinished.current && finished) setOpen(false);
		wasFinished.current = finished;
	}, [finished]);

	return <Collapsible open={open} onOpenChange={setOpen} className="mb-2 w-full" data-task-process>
		<CollapsibleTrigger asChild>
			<button type="button" className="group/process flex min-h-8 w-full items-center gap-2 text-start text-sm font-normal text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
				<ProcessDurationLabel message={message} finished={finished} stage={stage} planStep={planStep} />
				<ChevronRight className="size-4 shrink-0 transition-transform group-data-[state=open]/process:rotate-90 group-data-[state=open]/process:rtl:-rotate-90" />
			</button>
		</CollapsibleTrigger>
		<CollapsibleContent className="flex flex-col gap-1.5 pt-3" data-task-process-content>
			<ProcessSteps blocks={blocks} finished={finished} />
		</CollapsibleContent>
		{/* What the user said stays readable when the steps are folded. */}
		{!open && blocks.flatMap((block) => steerOf(block) ?? []).map((block) => <SteerMessage key={block.id} block={block} />)}
		{!open && <ToolResultMedia blocks={groupMedia(blocks.flatMap((block) => block.type === 'tool_call_group' ? block.calls : []))} />}
	</Collapsible>;
}

/**
 * Skills the reply loaded, kept outside the folded task process — like Claude,
 * the reader should see which skill shaped the answer without opening the
 * tool trace. One pill per skill: spinning while it loads, then a check.
 */
function SkillUseStrip({ calls, finished }: { calls: ToolCallWithResult[]; finished: boolean }) {
	const { t } = useTranslation();
	const seen = new Set<string>();
	const pills = calls.flatMap((pair) => {
		const name = skillNameOf(pair.call.input);
		if (!name || seen.has(name)) return [];
		seen.add(name);
		const state = pair.result?.state === 'running' || !pair.result ? (finished ? 'interrupted' : undefined) : pair.result.state;
		return [{ id: pair.call.id, name, state }];
	});
	if (!pills.length) return null;
	return (
		<div className="mb-2 flex flex-wrap gap-1.5" data-skill-use-strip>
			{pills.map(({ id, name, state }) => {
				const short = skillShortName(name);
				const label = state === undefined
					? t('tool.skill.loading', { name: short })
					: state === 'success'
						? t('tool.skill.used', { name: short })
						: state === 'error'
							? t('tool.skill.failed', { name: short })
							: t('tool.skill.stopped', { name: short });
				return (
					<span key={id} title={name} data-skill-use={name} data-state={state ?? 'running'} role="status"
						className={cn(
							'inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs',
							state === undefined ? 'border-primary/40 bg-primary/8 text-foreground' : 'bg-muted/50 text-muted-foreground',
						)}>
						<Sparkles className="size-3 shrink-0 text-primary" aria-hidden="true" />
						<span className="min-w-0 truncate">{label}</span>
						<ToolStateIcon state={state} />
					</span>
				);
			})}
		</div>
	);
}

export type RunStage = 'waiting' | 'pausing' | 'paused' | 'verifying';

/** The states worth a word; while the task simply works, the running time says enough. */
export function runStage(run: RunStatus | null | undefined): RunStage | undefined {
	if (!run) return undefined;
	if (run.state === 'waiting' || run.state === 'paused') return run.state;
	if (run.pauseRequested) return 'pausing';
	return run.state === 'verifying' ? 'verifying' : undefined;
}

interface MessageBubbleProps {
	message: Msg;
	deleteAction?: React.ReactNode;
	/** Edit, ask again and branch, next to copy. Of the user's messages only. */
	extraActions?: React.ReactNode;
	/** The same for a reply, in the menu at the end of its row. */
	replyActions?: MessageAction[];
	replyDelete?: ReplyDelete;
	/** Opens the sharing of the whole conversation. */
	onShare?: () => void;
	/** Shown at the end of the footer without hovering. */
	answerSwitcher?: React.ReactNode;
	/** Takes the place of the user's words while they are being rewritten. */
	editor?: React.ReactNode;
	/** Shown inside the error card, next to what went wrong. */
	errorAction?: React.ReactNode;
	/** Always visible below a reply the user stopped, before the actions that show on hover. */
	resumeAction?: React.ReactNode;
	/** 当前这条回复仍在生成；防止历史完成标记提前放行操作。 */
	isGenerating?: boolean;
	/** Shown next to the running time when the task is not simply working. */
	stage?: RunStage;
	/** The step of the plan under way, such as "3/7 Update the tests". */
	planStep?: string;
	/** 由消息列表统一读取，避免长对话中每个气泡各自订阅技能查询。 */
	skillLibrary: SkillView[];
	/** 首个 assistant 内容块到达前，在 AI 回复区域展示等待状态。 */
	showThinking?: boolean;
	/** 是否渲染发送时间；与操作栏一起悬停／聚焦显示。 */
	showTimestamp?: boolean;
	/** The user turn this reply answers; sent with feedback so a rating has context. */
	question?: string;
	/** Set when this reply is a deep research: what earlier replies to the same question already did. */
	research?: readonly ContentBlock[];
	onUserConfirm: (
		toolCallBlock: ToolCallBlock,
		confirm: boolean,
		replyId: string,
		rules?: ToolCallBlock['suggested_rules'],
	) => void;
}

/**
 * A message bubble component that displays a chat message.
 *
 * The assistant footer shows a 「已处理 x天x时x分xx秒」 elapsed-time label
 * (ticking once per second while the reply streams, frozen once
 * REPLY_END lands) plus the copy button — but the copy button only
 * appears *after* the reply finished (`finished_reason` or persisted
 * `finished_at` set), so a
 * half-streamed answer can't be copied in its incomplete state.
 * Audio-playback controls still render there when the message carries
 * audio blocks, and only then.
 *
 * When `content` is empty and the message is still running, the bubble
 * body is omitted entirely.
 */
function ASMessageBubbleComponent({
	message,
	deleteAction,
	extraActions,
	replyActions,
	replyDelete,
	onShare,
	answerSwitcher,
	editor,
	errorAction,
	resumeAction,
	isGenerating = false,
	stage,
	planStep,
	skillLibrary,
	showThinking = false,
	showTimestamp = false,
	question = '',
	research,
}: MessageBubbleProps) {
	const isUser = message.role === 'user';
	const { t } = useTranslation();
	const secrets = useSecretScope();
	const animateSend = isUser &&
		(message as Msg & { __sendEntrance?: boolean }).__sendEntrance === true &&
		sendMotionEnabled();

	// 系统提示条（role=system）：居中分隔线样式，
	// 不渲染成气泡。放在 hooks 之后、其余渲染之前，保证不破坏条件一致性。
	const systemText = message.role === 'system'
		? message.content
			.filter((b): b is TextBlock => b.type === 'text')
			.map((b) => b.text)
			.join('\n')
		: null;

	// Read the skill ids the user attached at send time. Resolved against
	// the live library so names match what they saw in the input — the
	// bubble can be re-rendered after a rename without a stale label.
	const selectedSkills = useMemo(() => {
		if (!isUser) return [];
		const m = (message as Msg & { metadata?: Record<string, unknown> }).metadata;
		const ids = Array.isArray(m?.selected_skill_ids) ? (m.selected_skill_ids as string[]) : null;
		if (!ids || ids.length === 0) return [];
		const byId = new Map(skillLibrary.map((s) => [s.id, s]));
		return ids
			.map((id) => byId.get(id))
			.filter((s): s is NonNullable<typeof s> => Boolean(s));
	}, [isUser, skillLibrary, message]);

	const researchContent = useMemo(() => research && !isUser ? [...research, ...message.content] : null, [research, isUser, message.content]);

	// hooks 规则：system 分支提前 return，因此上方所有 hooks（含
	// useTranslation/useMemo）必须无条件先执行完，此处返回
	// 才不会造成渲染间 hooks 数量不稳定。
	if (message.role === 'system') {
		return (
			<motion.div
				initial={{ opacity: 0, y: 4 }}
				animate={{ opacity: 1, y: 0 }}
				transition={{ duration: 0.18 }}
			>
				<Marker variant="separator" className="my-4 text-xs font-normal text-muted-foreground">
					<MarkerContent className="inline-flex items-center gap-1.5">
						<span><SecretText text={systemText ?? ''} /></span>
					</MarkerContent>
				</Marker>
			</motion.div>
		);
	}

	// Written by the project's coordinator, or news of its threads: not the person's words, so not in their bubble.
	const fromProject = projectMessage(message);
	if (fromProject) return <ProjectMessage message={message} about={fromProject} />;

	// Audio data blocks are rendered in the footer;
	// every other data block stays at its position in the message.
	const audioBlocks = message.content.filter(
		(b): b is DataBlock => b.type === 'data' && b.source.media_type.split('/')[0] === 'audio',
	);

	const blocks = groupToolCalls(message.content);
	const { processBlocks, finalBlocks } = isUser
		? { processBlocks: [], finalBlocks: [] }
		: splitAssistantContent(blocks);

	// 历史 Msg 的 finished_reason 可能为空，但 finished_at 已写入。
	// 流式消息两者都为空；统一判据同时用于改动汇总与复制按钮。
	const replyFinished = !isGenerating && Boolean(message.finished_reason || message.finished_at);
	// 回合结束后的文件改动汇总（仅成功的 Write/Edit）。
	const changedFiles =
		!isUser && replyFinished
			? collectChangedFiles(
					blocks.flatMap((b) => (b.type === 'tool_call_group' ? b.calls : [])),
				)
			: [];
	const skillCalls = isUser ? [] : blocks.flatMap((b) => (b.type === 'tool_call_group' ? b.calls : []))
		.filter((pair) => pair.call.name === 'Skill');
	const officeFiles = !isUser && replyFinished ? collectOfficeFiles(blocks.flatMap((b) => (b.type === 'tool_call_group' ? b.calls : []))) : [];
	const memories = isUser ? [] : memoryChanges(blocks.flatMap((b) => (b.type === 'tool_call_group' ? b.calls : [])));
	const webPreview = message.metadata?.web_preview as {entry?:unknown} | undefined;
	const htmlFile = changedFiles.find(file=>/\.html?$/i.test(file.path));
	// Pages and charts that run beside the conversation; anything else opens in the built-in browser.
	const previews = canPreview() ? messagePreviews(message, isGenerating) : NO_PREVIEWS;

	// What the copy button hands over — the prose of the message, without
	// the tool calls and attachments around it.
	const plainText = (isUser ? message.content : finalBlocks)
		.filter((b): b is TextBlock => b.type === 'text')
		.map((b) => b.text)
		.join('\n\n');
	// A finished task can stop on a tool call with no closing text. Its
	// progress notes are then the only prose, so copy, read-aloud and
	// feedback fall back to them instead of disappearing.
	const replyText = plainText || (isUser ? '' : processBlocks
		.filter((b): b is TextBlock => b.type === 'text')
		.map((b) => b.text)
		.join('\n\n'));
	// Any finished, non-error reply can be rated, including one that is only
	// tool output or images.
	const rateable = !isUser && replyFinished && message.finished_reason !== ReplyFinishedReason.ERROR &&
		message.content.length > 0;

	// A reply shows its time in the menu at the end of its row.
	const timestamp = showTimestamp && isUser ? (
		<span className="message-timestamp pointer-events-none" data-visibility="hover">
			<MessageTimestamp value={message.created_at} />
		</span>
	) : null;

	return (
		<SecretScopeContext.Provider value={secrets.scope}>
		<GeneratingContext.Provider value={isGenerating}>
		<motion.div
			data-send-entrance={animateSend ? 'true' : undefined}
			className={animateSend ? 'message-send-entrance' : undefined}
			initial={isUser ? false : { opacity: 0, y: 4 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
		>
			<Message align={isUser ? 'end' : 'start'} data-role={message.role} data-reply={isUser ? undefined : message.id} className="outline-none" {...secrets.areaProps}
				onPointerDown={event => {
					// Touch has no persistent hover: tapping the message reveals its metadata.
					if (event.pointerType === 'mouse' || (event.target as Element).closest('button,a,input,textarea,[role="button"]')) return;
					event.currentTarget.tabIndex = -1;
					event.currentTarget.focus({preventScroll:true});
				}}
				onBlur={event => {secrets.areaProps.onBlur(event); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.removeAttribute('tabindex');}}>
			<MessageContent>
				{!isUser && showThinking && <ThinkingStatus />}
				{/* Selected-skill chip row — mirrors what the user attached before
				    sending. Reads `metadata.selected_skill_ids` set by useMessages.send. */}
				{selectedSkills.length > 0 && (
					<div className="mb-2 flex flex-wrap justify-end gap-1.5">
						{selectedSkills.map((s) => (
							<Badge
								key={s.id}
								variant="glass"
								className="h-7 gap-1 rounded-rect ps-1 pe-3 text-[12px]"
								aria-label={t('messageBubble.skillAttached', { name: s.display_name || s.name })}
							>
								<Avatar className="size-5 rounded">
									<AvatarImage src={s.icon_url ?? undefined} alt={s.display_name || s.name} loading="lazy" />
									<AvatarFallback className="rounded text-[10px]">
										{(s.display_name || s.name).slice(0, 1).toUpperCase()}
									</AvatarFallback>
								</Avatar>
								<Sparkles className="size-3 text-primary" />
								<span className="font-medium">{s.display_name || s.name}</span>
							</Badge>
						))}
					</div>
				)}
				{isResearchQuestion(message) && (
					<span className="mb-1 flex items-center gap-1.5 self-end text-xs text-muted-foreground" data-research-question-mark>
						<Telescope className="size-3.5" aria-hidden="true" />{t('research.title')}
					</span>
				)}
				{!isUser && skillCalls.length > 0 && <SkillUseStrip calls={skillCalls} finished={replyFinished} />}
				{researchContent ? (
					<ResearchPanel
						content={researchContent}
						running={!replyFinished}
						writing={!replyFinished && reportTitle(plainText) !== ''}
						hasReport={reportTitle(plainText) !== ''}
						duration={<ProcessDurationLabel message={message} finished={replyFinished} />}
						steps={processBlocks.length > 0 ? <ProcessSteps blocks={processBlocks} finished={replyFinished} /> : undefined}
						renderText={text => <LazyMarkdown block={{}} className="text-[13px] leading-[1.65]">{text}</LazyMarkdown>}
					/>
				) : !isUser && processBlocks.length > 0 && (
					<AssistantTaskProcess message={message} blocks={processBlocks} finished={replyFinished} stage={stage} planStep={planStep} />
				)}
				{finalBlocks.map((block, index) => (
					<Bubble key={index} variant="ghost">
						<BubbleContent>
							<ASBlock block={block} inline />
						</BubbleContent>
					</Bubble>
				))}
				{researchContent && replyFinished && canResearch() && reportTitle(plainText) !== '' && <ReportActions text={plainText} />}
				{/* 用户消息：文字和附件按输入时的位置排列，相邻的附件排成一行。 */}
				{isUser && attachmentRuns(orderedUserContent(message)).map((run, index) => run.attachments ? (
					<AttachmentGroup key={index} className="max-w-full">
						{run.blocks.map((block) => <ASBlock block={block} key={block.id} />)}
					</AttachmentGroup>
				) : !editor && run.blocks.map((block) => (
					<Bubble key={index} variant="tinted">
						<BubbleContent>
							<ASBlock block={block} />
						</BubbleContent>
					</Bubble>
				)))}
				{isUser && editor}
				{!isUser && !researchContent && processBlocks.length > 0 && finalBlocks.length === 0 && replyFinished &&
					message.finished_reason !== ReplyFinishedReason.ERROR && message.finished_reason !== ReplyFinishedReason.INTERRUPTED && (
					<p className="py-2 text-sm text-muted-foreground" data-task-conclusion-missing>
						{t('messageBubble.taskProcess.noConclusion')}
					</p>
				)}
				{changedFiles.length > 0 && (
					<ChangedFilesCard
						files={changedFiles}
						verification={(message.metadata?.harness as { verification?: unknown } | undefined)?.verification}
					/>
				)}
				{!isUser && replyFinished && <OpenedThreads calls={blocks.flatMap((b) => (b.type === 'tool_call_group' ? b.calls : []))} />}
				{officeFiles.length > 0 && <OfficeFileCard files={officeFiles} />}
				{previews.length > 0 && <LivePreviewCard items={previews} />}
				{!isUser && replyFinished && (webPreview || htmlFile) && !previews.some(item => item.kind === 'site') && <WebPreviewCard replyId={message.id} entry={typeof webPreview?.entry === 'string' ? webPreview.entry : htmlFile?.path} />}
				{memories.length > 0 && <MemoryNote changes={memories} />}
				{message.finished_reason === ReplyFinishedReason.ERROR && (
					<Alert
						variant="destructive"
						className="m-2 w-[calc(100%-1rem)] border-red-200 bg-red-50 text-destructive dark:border-red-900 dark:bg-red-950 dark:text-red-50"
					>
						<TriangleAlert />
						<AlertTitle>{t(String(message.error?.type) === 'blocked' ? 'messageBubble.error.blockedTitle' : 'messageBubble.error.title')}</AlertTitle>
						<AlertDescription>
							{(() => {
								if (['content_filter', 'silent'].includes(String(message.error?.type))) return t(`messageBubble.error.${message.error?.type}`);
								const raw = message.error?.message?.trim();
								// A rule is the person's own text; everything else is worded by the core or the provider.
								if (raw) return <SecretText text={String(message.error?.type) === 'blocked' ? raw : plainError(raw, 'model')} />;
								return t(`messageBubble.error.${message.error?.type ?? 'unknown'}`, {
									defaultValue: t('messageBubble.error.unknown'),
								});
							})()}
						</AlertDescription>
						{errorAction && <AlertAction>{errorAction}</AlertAction>}
					</Alert>
				)}
				{message.role === 'user' ? !editor && (
					// 时间和操作紧贴用户气泡，统一悬停显示。
					<MessageFooter className="-mt-2 gap-1.5 py-0">
						{timestamp}
						{(plainText || deleteAction || extraActions) && (
							<span className="message-actions" data-visibility="hover" onPointerDown={event=>event.stopPropagation()}>
								{deleteAction}
								{plainText && <CopyButton text={plainText} />}
								{extraActions}
							</span>
						)}
						{answerSwitcher}
						{/* 常驻显示，放在最右，和气泡右缘对齐。 */}
						{secrets.found && <SecretRevealButton revealed={secrets.revealed} onToggle={secrets.toggle} />}
					</MessageFooter>
				) : (
					<MessageFooter className="gap-1.5 font-mono">
						{resumeAction}
						{secrets.found && <SecretRevealButton revealed={secrets.revealed} onToggle={secrets.toggle} className="-ms-2" />}
						{answerSwitcher && <span className="-ms-1.5">{answerSwitcher}</span>}
						{/* 播放控件只在消息带音频块时出现。 */}
						{audioBlocks.length > 0 && (
							<div className="flex items-center gap-1.5">
								{audioBlocks.map((block) => (
									<AudioInlineControl key={block.id} block={block} />
								))}
							</div>
						)}
						{!replyFinished && <LiveReadingStop id={message.id} />}
						{/* 流式中的半截回复不可复制；旧会话只存 finished_at 时仍要显示。 */}
						{replyFinished && (replyText || replyDelete || replyActions?.length || rateable) && (
							<ReplyActionBar messageId={message.id} text={replyText} question={question} rateable={rateable}
								time={showTimestamp ? message.created_at : undefined} actions={replyActions} remove={replyDelete} onShare={onShare} />
						)}
					</MessageFooter>
				)}
			</MessageContent>
		</Message>
		</motion.div>
		</GeneratingContext.Provider>
		</SecretScopeContext.Provider>
	);
}

/**
 * Memoised: a streaming reply publishes a new `Msg` object on every delta
 * (see ``useMessages``) while the messages around it keep their identity,
 * so only the bubble that actually changed re-renders. A message mutated
 * in place would therefore *not* repaint — new content has to arrive as a
 * new object.
 */
export const ASMessageBubble = memo(ASMessageBubbleComponent);

/** 工具调用出现不久（流式中），用来区分刚到的内容和打开历史会话时已有的内容。 */
function isRecent(createdAt: string | undefined) {
	const time = createdAt ? Date.parse(createdAt) : NaN;
	return Number.isFinite(time) && Date.now() - time < 10_000;
}

/**
 * 思考区：运行中自动展开，让流动输出看得见；结束时自动收起。
 * 用户手动开合过就以用户为准，之后不再自动改变。
 */
function useLiveOpen(running: boolean) {
	const [state, setState] = useState(() => ({ open: running, touched: false }));
	const [wasRunning, setWasRunning] = useState(running);
	if (wasRunning !== running) {
		setWasRunning(running);
		if (!state.touched) setState({ open: running, touched: false });
	}
	const setOpen = useCallback((open: boolean) => setState({ open, touched: true }), []);
	return [state.open, setOpen] as const;
}

/**
 * A thinking block with a live-ticking "thinking for Xs" header. Kept as its
 * own component so only thinking blocks pay for the per-second timer.
 */
function ThinkingBlockView({ block }: { block: ThinkingBlock }) {
	const { t } = useTranslation();
	const isRunning = !block.finished_at;

	// Tick once per second while running so the elapsed time updates live.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!isRunning) return;
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, [isRunning]);

	const startMs = new Date(block.created_at).getTime();
	const endMs = isRunning ? now : new Date(block.finished_at!).getTime();
	const elapsedSeconds = Math.max(0, (endMs - startMs) / 1000);
	const elapsedText = formatTime(elapsedSeconds);
	const [open, setOpen] = useLiveOpen(isRunning);
	return (
		<Collapsible open={open} onOpenChange={setOpen} data-thinking-block>
			<CollapsibleTrigger asChild>
				{/* shimmer 只能加在真正承载文字的元素上 —— 它会设
				    -webkit-text-fill-color: transparent 并用渐变当字色，而这个属性
				    会被子元素继承。加在外层容器上等于把整块文字变透明（容器自己没有
				    文字可画），界面看起来就是个空位。 */}
				<div className="group flex min-h-8 w-full items-center gap-2 text-start text-sm tabular-nums text-muted-foreground cursor-pointer">
					<span className={cn(isRunning && 'shimmer')}>
						{t(
							elapsedText === '0s'
								? 'messageBubble.thinking'
								: 'messageBubble.thinkingFor',
							{ duration: elapsedText },
						)}
					</span>
					<ChevronRight className="hidden group-hover:flex group-data-[state=open]:flex size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90 group-data-[state=open]:rtl:-rotate-90" />
				</div>
			</CollapsibleTrigger>
			{/* 正文直接落在对话背景上，左缘与标题对齐；靠次要字色、小一号的字和上下留白
			    与正式回答区分。标题行与工具行同高（自带 6px 余量），加上 pt-1 共 10px。思考里的标题不放大，免得比回答还醒目。 */}
			<CollapsibleContent className="pt-1 pb-2" data-thinking-content>
				<LazyMarkdown
					block={block}
					animated
					isAnimating={isRunning}
					className="text-[13px] leading-[1.65] text-muted-foreground [&>:first-child]:mt-0 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-4 [&_:is(h1,h2,h3,h4,h5,h6)]:text-[1em]"
				>
					{block.thinking}
				</LazyMarkdown>
			</CollapsibleContent>
		</Collapsible>
	);
}

/**
 * AI 回复里的内联图片。先占好一个固定比例的框再加载，图片到达和加载完成都不会把
 * 正文撑开跳动，也就不打扰自动跟随滚动；加载失败时留一个说明占位。
 */
function InlineImage({ src, alt }: { src: string; alt: string }) {
	const { t } = useTranslation();
	const [state, setState] = useState<'loading' | 'done' | 'error'>('loading');
	return (
		<figure className="my-2 w-[36rem] max-w-full shrink-0" data-inline-image={state}>
			<div className="relative flex aspect-[4/3] max-h-[24rem] w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-muted">
				{state === 'error' ? (
					<span className="flex flex-col items-center gap-1 px-4 text-center text-xs text-muted-foreground">
						<ImageOff className="size-5" />
						{t('messageBubble.imageFailed')}
					</span>
				) : (
					<img
						src={src}
						alt={alt}
						loading="lazy"
						decoding="async"
						onLoad={() => setState('done')}
						onError={() => setState('error')}
						className={cn('size-full object-contain transition-opacity duration-200', state === 'loading' ? 'opacity-0' : 'opacity-100')}
					/>
				)}
			</div>
		</figure>
	);
}

interface ASBlockProps {
	block: ExtendedContentBlock;
	/** AI 回复正文里的块：图片按原位置以内联大图显示，而不是附件缩略卡片。 */
	inline?: boolean;
}

export function ASBlock({ block, inline = false, ...props }: ASBlockProps) {
	const { t } = useTranslation();

	switch (block.type) {
		case 'text':
			return (
				<LazyMarkdown block={block} animated isAnimating={!block.finished_at} {...props}>
					{block.text}
				</LazyMarkdown>
			);
		case 'data': {
			// 本机提取为文字的附件（PDF / 表格 / Word / 截图识别）：只显示卡片，正文不在历史里。
			// 图片只显示缩略图，不显示文件名；只取了识别文字的图片没有像素，显示图片图标。
			if (block.source.media_type.startsWith('image/') && !inline) {
				return <ImageAttachmentTile src={imageBlockSrc(block.source)} />;
			}
			if ((block as AttachmentBlock).extracted) {
				return (
					<Attachment>
						<AttachmentMedia variant={'icon'}>
							<FileText />
						</AttachmentMedia>
						<AttachmentContent>
							<AttachmentTitle>{block.name}</AttachmentTitle>
							<AttachmentDescription>
								{attachmentSummary(block as AttachmentBlock, t, (mime.extension(block.source.media_type) || 'file').toUpperCase())}
							</AttachmentDescription>
						</AttachmentContent>
					</Attachment>
				);
			}
			const dataType = block.source.media_type.split('/')[0];
			if (dataType === 'audio') return null;
			const data =
				block.source.type === 'url'
					? block.source.url
					: `data:${block.source.media_type};base64,${block.source.data}`;
			switch (dataType) {
				case 'image':
					return <InlineImage src={data} alt={t('messageBubble.image')} />;
				case 'video':
					return (
						<Attachment>
							<AttachmentMedia variant={'icon'}>
								<FileVideo2 />
							</AttachmentMedia>
							<AttachmentContent>
								<AttachmentTitle>{block.name}</AttachmentTitle>
								<AttachmentDescription>
									{(
										mime.extension(block.source.media_type) || 'bin'
									).toUpperCase()}
								</AttachmentDescription>
							</AttachmentContent>
						</Attachment>
					);
				default:
					// Unknown files
					return (
						<Attachment>
							<AttachmentMedia variant={'icon'}>
								<FileText />
							</AttachmentMedia>
							<AttachmentContent>
								<AttachmentTitle>{block.name}</AttachmentTitle>
								<AttachmentDescription>
									{(
										mime.extension(block.source.media_type) || 'bin'
									).toUpperCase()}
								</AttachmentDescription>
							</AttachmentContent>
						</Attachment>
					);
			}
		}
		case 'thinking':
			return <ThinkingBlockView block={block} />;
		case 'hint': {
			// Parse source: try JSON, fall back to plain string, default to t('common.message').
			let hintLabel: string;
			let hintSublabel: string | null = null;

			if (block.source) {
				try {
					const parsed = JSON.parse(block.source) as {
						label?: string;
						sublabel?: string;
					};
					// Both halves go through the same i18n table, falling
					// back to the raw text for sources it doesn't cover.
					hintLabel = parsed.label
						? t(`messageBubble.hintSource.${parsed.label.toLowerCase()}`, {
								defaultValue: parsed.label,
							})
						: block.source;
					hintSublabel = parsed.sublabel
						? t(
								`messageBubble.hintSource.${parsed.sublabel.toLowerCase().replace(/\s+/g, '_')}`,
								{ defaultValue: parsed.sublabel },
							)
						: null;
				} catch {
					hintLabel = block.source;
				}
			} else {
				hintLabel = t('common.message');
			}
			const items: (TextBlock | DataBlock)[] =
				typeof block.hint === 'string'
					? [
							{
								type: 'text',
								id: `${block.id}-text`,
								text: block.hint,
								created_at: block.created_at,
							},
						]
					: block.hint;
			return (
				<Collapsible>
					<CollapsibleTrigger asChild>
						<div className="group w-full flex gap-2 items-center text-sm text-muted-foreground cursor-pointer hover:text-primary">
							{/* shimmer 放在持有文字的 span 上，不要放外层容器（见 ThinkingBlockView 的说明） */}
							<span className={cn(!block.finished_at && 'shimmer')}>
								{hintLabel + (hintSublabel ? ` - ${hintSublabel}` : '')}
							</span>
							<ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90 group-data-[state=open]:rtl:-rotate-90" />
						</div>
					</CollapsibleTrigger>
					<CollapsibleContent className="bg-muted p-2 rounded text-sm">
						{items.map((item, index) => (
							<ASBlock block={item} key={index} />
						))}
					</CollapsibleContent>
				</Collapsible>
			);
		}
		case 'tool_call_group': {
			return <ToolCallGroup calls={block.calls} />;
		}

		default:
			return null;
	}
}

/** Images from tool results, shown on whichever row is visible while the details stay folded. */
function groupMedia(calls: ToolCallWithResult[]) {
	return calls.flatMap((pair) => resultMedia(pair.result));
}

function ToolCallGroup({ calls: source }: { calls: ToolCallWithResult[] }) {
	const calls = useMaskedCalls(source);
	const { t } = useTranslation();
	const replyRunning = useContext(ToolReplyRunningContext);
	const states = calls.map((pair) => toolStatus(pair, !replyRunning));
	const running = states.some((state) => state === 'running');
	const awaiting = states.includes('asking');
	const failed = states.filter((state) => state === 'error').length;
	// 进行中的一轮默认展开，能看到每一步；这条回复结束时自动收起。
	// 历史记录默认折叠，打开旧会话不会铺满工具细节。
	// 刚出现的工具组（流式中）用流动动画放出标题与参数；历史记录不重播。
	const [live] = useState(() => running || isRecent(calls[0]?.call.created_at));
	const [open, setOpen] = useState(() => replyRunning && live);
	const wasRunning = useRef(replyRunning);
	useEffect(() => {
		if (wasRunning.current && !replyRunning) setOpen(false);
		wasRunning.current = replyRunning;
	}, [replyRunning]);
	const { title, insertions, deletions, leadKind } = summarizeToolGroup(calls, t, replyRunning);
	const media = open ? [] : groupMedia(calls);
	return (
				<Collapsible open={open} onOpenChange={setOpen} data-tool-call-group data-tool-count={calls.length}>
					<CollapsibleTrigger asChild>
						{/* 折叠行是运行中唯一可见的东西，所以它必须自己说明状态：
						    有工具在跑时图标转圈，失败的数量直接写出来。不要在这一行挂
						    shimmer —— 它会把整行文字刷成透明，只剩一个箭头。 */}
						<button type="button" className="group flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md text-start text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
							<KindIcon kind={leadKind} status={running ? 'running' : undefined} />
							<span className="min-w-0 truncate"><InkText text={title} reveal={live} /></span>
							{awaiting && <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400" data-tool-awaiting>{t('tool.awaitingConfirm')}</span>}
							{failed > 0 && <span className="shrink-0 text-xs text-red-600 dark:text-red-400" data-tool-failed>{t('tool.display.group.failed', { count: failed })}</span>}
							{(insertions > 0 || deletions > 0) && <LineStats insertions={insertions} deletions={deletions} className="text-xs" />}
							<ChevronDown aria-hidden="true" className="size-3.5 shrink-0 -rotate-90 rtl:rotate-90 transition-transform duration-200 group-data-[state=open]:rotate-0 group-data-[state=open]:rtl:rotate-0" />
						</button>
					</CollapsibleTrigger>
					<CollapsibleContent className="ms-[0.4375rem] mt-0.5 flex w-full min-w-0 flex-col gap-y-0.5 border-s border-border ps-4 pb-1 text-sm text-muted-foreground" data-tool-call-details>
						{/* 刚出现的工具，展开后参数与输出也用流动动画放出来。 */}
						<ToolLiveContext.Provider value={live}>
							{renderToolItems(calls)}
						</ToolLiveContext.Provider>
					</CollapsibleContent>
					{media.length > 0 && <ToolResultMedia blocks={media} />}
				</Collapsible>
	);
}
