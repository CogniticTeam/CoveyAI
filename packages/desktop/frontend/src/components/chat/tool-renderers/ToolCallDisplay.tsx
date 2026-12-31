import type { ToolResultBlock } from '@agentscope-ai/agentscope/message';
import {
	AppWindow,
	Bot,
	Brain,
	Check,
	Command,
	Copy,
	FileSearch,
	FileText,
	GitBranch,
	GitMerge,
	Globe,
	Images,
	ListTodo,
	LoaderCircle,
	MousePointer2,
	Pencil,
	Search,
	Sparkles,
	SquareTerminal,
	Waypoints,
	Wrench,
	X,
	type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { appliedChanges, getResultDiff, getResultDiffStats, getResultText, getShownText, parseInput } from './_shared';
import { DiffPreview } from './DiffPreview';
import { ToolText } from './ToolText';
import type { TFunction, ToolCallWithResult } from './types';
import i18n from '@/i18n';
import { isMaskedUrl, useMaskedText } from '@/lib/secretScope';
import { useSubagentStatus } from '@/lib/subagentStatus';
import { getToolDisplayName } from '@/lib/toolDisplayName';
import { runsInBackground } from '@/lib/toolOutput';
import { cn } from '@/lib/utils';
import { formatNumber } from '@/utils/common.ts';

/**
 * 工具调用的展示层：把一次调用归到一种「动作」（运行命令、搜索网页、编辑文件……），
 * 给出图标、按状态变化的动作文案和展开后的详情卡片。只读工具调用数据，不改结构，
 * 旧聊天记录里的调用（缺字段、半截 JSON、没有结果）也能落到通用展示。
 */

export type ToolKind =
	| 'shell'
	| 'webSearch'
	| 'imageSearch'
	| 'webFetch'
	| 'write'
	| 'edit'
	| 'read'
	| 'image'
	| 'search'
	| 'mcp'
	| 'skill'
	| 'todo'
	| 'computer'
	| 'browser'
	| 'memory'
	| 'git'
	| 'office'
	| 'agent'
	| 'changes'
	| 'thread'
	| 'other';

export type ToolStatus = 'running' | 'asking' | 'success' | 'error' | 'interrupted' | 'denied';

const TODO_TOOLS = new Set(['TaskGet', 'TaskUpdate', 'TaskList', 'TaskCreate', 'TodoWrite', 'ResearchPlan', 'ResearchNote']);
const MEMORY_TOOLS = new Set(['MemorySave', 'MemorySearch', 'MemoryList', 'MemoryForget']);

export function hasImageResult(result?: ToolResultBlock): boolean {
	if (!result || typeof result.output === 'string' || !Array.isArray(result.output)) return false;
	return result.output.some((block) => block.type === 'data' && block.source?.media_type?.startsWith('image/'));
}

export function toolKind(pair: ToolCallWithResult): ToolKind {
	const name = pair.call.name;
	if (name === 'Bash') return 'shell';
	if (name === 'WebSearch') return ['images', 'by_image'].includes(String(parseInput(pair.call.input).type)) ? 'imageSearch' : 'webSearch';
	if (name === 'WebFetch') return 'webFetch';
	if (name === 'Write') return 'write';
	if (name === 'Edit' || name === 'EditLines') return 'edit';
	if (name === 'Read') return hasImageResult(pair.result) ? 'image' : 'read';
	if (name === 'Grep' || name === 'Glob' || name === 'Search' || name === 'RepoMap' || name === 'Lsp') return 'search';
	if (name.startsWith('mcp__')) return 'mcp';
	if (name === 'Skill') return 'skill';
	if (TODO_TOOLS.has(name)) return 'todo';
	if (name === 'Computer') return 'computer';
	if (name === 'Browser' || name === 'WebPreview' || name === 'PageView') return 'browser';
	if (MEMORY_TOOLS.has(name)) return 'memory';
	if (name === 'Word' || name === 'Excel' || name === 'PowerPoint') return 'office';
	if (name === 'Git' || name === 'Checkpoint') return 'git';
	if (name === 'Subagent') return 'agent';
	if (name === 'ApplyChanges' || name === 'DeliverChanges') return 'changes';
	if (name === 'StartThread' || name === 'ThreadControl') return 'thread';
	if (name === 'ProjectMemory') return 'memory';
	if (name === 'ProjectFiles') return 'read';
	return 'other';
}

const KIND_ICONS: Record<ToolKind, LucideIcon> = {
	shell: SquareTerminal,
	webSearch: Search,
	imageSearch: Images,
	webFetch: Globe,
	write: Pencil,
	edit: Pencil,
	read: FileText,
	image: Images,
	search: FileSearch,
	mcp: Command,
	skill: Sparkles,
	todo: ListTodo,
	computer: MousePointer2,
	browser: AppWindow,
	memory: Brain,
	git: GitBranch,
	office: FileText,
	agent: Bot,
	changes: GitMerge,
	thread: Waypoints,
	other: Wrench,
};

export function KindIcon({ kind, status, className }: { kind: ToolKind; status?: ToolStatus; className?: string }) {
	if (status === 'running') {
		return <LoaderCircle className={cn('size-3.5 shrink-0 animate-spin', className)} aria-hidden="true" />;
	}
	const Icon = KIND_ICONS[kind];
	return <Icon className={cn('size-3.5 shrink-0', className)} aria-hidden="true" />;
}

/** 一次调用当前的状态；没有结果的历史调用视为已中断，而不是一直转圈。 */
export function toolStatus(pair: ToolCallWithResult, settled = false): ToolStatus {
	if (pair.call.state === 'asking') return 'asking';
	const state = pair.result?.state;
	if (!pair.result || state === 'running') return settled ? 'interrupted' : 'running';
	if (state === 'error') return 'error';
	if (state === 'denied') return 'denied';
	if (state === 'interrupted') return 'interrupted';
	if (pair.call.name === 'Bash' && (shellExitCode(getResultText(pair.result)) ?? 0) !== 0) return 'error';
	return 'success';
}

/** 行尾的状态说明：成功不额外占位，其余状态明确写出来。 */
export function StatusNote({ status, t }: { status: ToolStatus; t: TFunction }) {
	if (status === 'success' || status === 'running') return null;
	const tone = status === 'error'
		? 'text-red-600 dark:text-red-400'
		: status === 'asking'
			? 'text-amber-600 dark:text-amber-400'
			: 'text-muted-foreground';
	const label = status === 'asking' ? t('tool.awaitingConfirm') : t(`tool.display.status.${status}`);
	return <span className={cn('shrink-0 text-xs', tone)} data-tool-status={status}>{label}</span>;
}

function inputOf(pair: ToolCallWithResult) {
	return parseInput(pair.call.input);
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value : undefined;
}

export function filePathOf(pair: ToolCallWithResult): string | undefined {
	const input = inputOf(pair);
	return str(input.file_path) ?? str(input.path);
}

function baseName(path: string): string {
	const parts = path.split(/[/\\]+/).filter(Boolean);
	return parts.at(-1) ?? path;
}

/** 新建文件的 diff 以 /dev/null 为旧文件。 */
function isCreation(pair: ToolCallWithResult): boolean {
	const diff = pair.result ? getResultDiff(pair.result) : undefined;
	return !!diff && /^--- \/dev\/null$/m.test(diff);
}

export function shellExitCode(text: string): number | undefined {
	const match = /^exit_code: (-?\d+)\n?/m.exec(text);
	return match ? Number(match[1]) : undefined;
}

function shellOutput(text: string): string {
	return text.replace(/^exit_code: -?\d+\n?/m, '').replace(/\s+$/, '');
}

/** `mcp__github__search_repositories` → { server: 'github', tool: 'Search repositories' }。 */
export function mcpNameParts(name: string): { server: string; tool: string } {
	const rest = name.replace(/^mcp__/, '');
	const sep = rest.indexOf('__');
	const server = sep >= 0 ? rest.slice(0, sep) : rest;
	const raw = sep >= 0 ? rest.slice(sep + 2) : '';
	const words = raw.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
	const tool = words ? words[0].toUpperCase() + words.slice(1) : server;
	return { server, tool };
}

export function serverLabel(server: string): string {
	const known: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab', notion: 'Notion', slack: 'Slack', figma: 'Figma', linear: 'Linear' };
	const key = server.toLowerCase();
	return known[key] ?? (server ? server[0].toUpperCase() + server.slice(1) : server);
}

function hostOf(url: string): string | undefined {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return undefined;
	}
}

/**
 * 子条目的动作文案：动词随状态变（正在运行 / 已运行），宾语是命令、文件名、搜索词。
 * 返回 `undefined` 表示交给该工具原有的 renderHeader。
 */
export function describeAction(pair: ToolCallWithResult, kind: ToolKind, status: ToolStatus, t: TFunction): ReactNode | undefined {
	const running = status === 'running' || status === 'asking';
	const verb = (key: string) => t(`tool.display.verbs.${key}.${running ? 'running' : 'done'}`);
	const input = inputOf(pair);
	const subject = (text: string | undefined, mono = false) =>
		text ? <span className={cn('min-w-0 truncate transition-colors group-hover:text-foreground', mono && 'font-code text-[0.92em]')} title={text}><ToolText text={text} /></span> : null;
	const lead = (text: string) => <span className="shrink-0 transition-colors group-hover:text-foreground">{text}</span>;

	switch (kind) {
		case 'shell': {
			const command = str(input.command);
			return <>{lead(verb('shell'))}{subject(command?.replace(/\s+/g, ' '))}</>;
		}
		case 'imageSearch':
		case 'webSearch': {
			const label = verb(input.type === 'by_image' ? 'searchByImage' : kind);
			// 中文全角冒号自带留白，不再叠加行内间距。
			return <>{lead(label)}<span className={cn('flex min-w-0', label.endsWith('：') && '-ms-2')}>{subject(str(input.query))}</span></>;
		}
		case 'webFetch': {
			const url = str(input.url);
			return <>{lead(verb('webFetch'))}{subject(url ? hostOf(url) ?? url : undefined)}</>;
		}
		case 'write':
		case 'edit': {
			const path = filePathOf(pair);
			const key = kind === 'edit' ? 'edit' : isCreation(pair) ? 'create' : 'write';
			const stats = getResultDiffStats(pair.result);
			return <>
				{lead(verb(key))}
				{path && <span className="min-w-0 truncate underline decoration-border decoration-dotted underline-offset-4 transition-colors group-hover:text-foreground" title={path}>{baseName(path)}</span>}
				{stats && (stats.insertions > 0 || stats.deletions > 0) && <LineStats insertions={stats.insertions} deletions={stats.deletions} />}
			</>;
		}
		case 'office': {
			const file = pair.result?.metadata?.office_file as { name?: unknown } | undefined;
			const name = str(file?.name) ?? str(input.path);
			const key = input.action === 'read' ? 'read' : input.action === 'edit' ? 'edit' : 'create';
			return <>{lead(verb(key))}{subject(name ? baseName(name) : undefined)}</>;
		}
		case 'image': {
			const path = filePathOf(pair);
			return <>{lead(verb('image'))}{subject(path ? baseName(path) : undefined)}</>;
		}
		case 'read': {
			const path = filePathOf(pair);
			return <>{lead(verb('read'))}{subject(path ? baseName(path) : undefined)}</>;
		}
		case 'todo':
			return pair.call.name === 'ResearchPlan' ? lead(t('research.tool.plan')) : pair.call.name === 'ResearchNote' ? lead(t('research.tool.note')) : undefined;
		case 'agent':
			return <SubagentHeader pair={pair} running={running} t={t} />;
		case 'changes': {
			const changes = appliedChanges(pair.result);
			if (!changes.length) return lead(verb('changes'));
			const total = (key: 'added' | 'removed') => changes.reduce((sum, change) => sum + change[key], 0);
			return <>
				{lead(verb('changes'))}
				{subject(changes.length === 1 ? baseName(changes[0].path) : t('tool.display.changedFiles', { count: changes.length }))}
				<LineStats insertions={total('added')} deletions={total('removed')} />
			</>;
		}
		case 'mcp': {
			const { server, tool } = mcpNameParts(pair.call.name);
			return <>
				<span className="min-w-0 truncate transition-colors group-hover:text-foreground">{tool}</span>
				<span className="shrink-0 text-xs text-muted-foreground/80">{serverLabel(server)}</span>
			</>;
		}
		default:
			return undefined;
	}
}

/** 分工和名字；进行中时接着显示它此刻在做什么。 */
function SubagentHeader({ pair, running, t }: { pair: ToolCallWithResult; running: boolean; t: TFunction }) {
	const input = parseInput(pair.call.input);
	const status = useSubagentStatus(pair.call.id);
	const role = str(input.role), name = str(input.name);
	return <>
		<span className="shrink-0 transition-colors group-hover:text-foreground">{t(role ? `tool.display.role.${role}` : 'tool.names.Subagent', { defaultValue: t('tool.names.Subagent') })}</span>
		{name && <span className="min-w-0 shrink truncate transition-colors group-hover:text-foreground" title={name}><ToolText text={name} /></span>}
		{running && status && (
			<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/80" data-subagent-step>
				{getToolDisplayName(status.tool, t)}{status.target && <> <ToolText text={status.target} /></>}
			</span>
		)}
	</>;
}

export function ChangesBody({ pair }: { pair: ToolCallWithResult }) {
	return <div className="flex flex-col gap-1.5">
		{appliedChanges(pair.result).map((change) => (
			<DetailCard key={change.path} title={<><span className="truncate" title={change.path}>{change.path}</span><LineStats insertions={change.added} deletions={change.removed} /></>}>
				{change.diff && <div className="px-2 py-1.5"><MaskedDiff diff={change.diff} /></div>}
			</DetailCard>
		))}
	</div>;
}

function MaskedDiff({ diff }: { diff: string }) {
	return <DiffPreview unifiedDiff={useMaskedText(diff)} />;
}

/** `+12 -3`，与截图一致的紧凑写法。 */
export function LineStats({ insertions, deletions, className }: { insertions: number; deletions: number; className?: string }) {
	return (
		<span className={cn('shrink-0 tabular-nums', className)}>
			<span className="text-emerald-600 dark:text-emerald-400">+{formatNumber(insertions)}</span>{' '}
			<span className="text-red-600 dark:text-red-400">-{formatNumber(deletions)}</span>
		</span>
	);
}

function CopyButton({ text, t }: { text: string; t: TFunction }) {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			aria-label={copied ? t('tool.display.copied') : t('tool.display.copy')}
			title={copied ? t('tool.display.copied') : t('tool.display.copy')}
			onClick={async (event) => {
				event.stopPropagation();
				try {
					await navigator.clipboard.writeText(text);
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				} catch {
					setCopied(false);
				}
			}}
			className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
		>
			{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
		</button>
	);
}

/** 详情卡片的统一外壳：细边框、浅底、圆角，与 Markdown 代码块同一档。 */
export function DetailCard({ title, actions, footer, children, className }: {
	title?: ReactNode;
	actions?: ReactNode;
	footer?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn('my-1.5 min-w-0 overflow-hidden rounded-lg border border-border bg-muted/30 text-xs text-foreground/90 dark:bg-white/[0.03]', className)} data-tool-detail>
			{(title || actions) && (
				<div className="flex min-h-8 items-center gap-2 border-b border-border/70 px-3 py-1 text-muted-foreground">
					<div className="flex min-w-0 flex-1 items-center gap-2 truncate">{title}</div>
					{actions}
				</div>
			)}
			{children}
			{footer && <div className="flex items-center justify-end gap-1 px-3 pb-2 text-muted-foreground">{footer}</div>}
		</div>
	);
}

function StatusFooter({ status, exitCode, t }: { status: ToolStatus; exitCode?: number; t: TFunction }) {
	if (status === 'running' || status === 'asking') {
		return <span className="inline-flex items-center gap-1"><LoaderCircle className="size-3 animate-spin" />{t('tool.display.status.running')}</span>;
	}
	if (status === 'success') {
		return <span className="inline-flex items-center gap-1"><Check className="size-3" />{t('tool.display.status.success')}</span>;
	}
	if (status === 'error') {
		return (
			<span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400">
				<X className="size-3" />
				{exitCode != null && exitCode > 0 ? t('tool.display.status.exitCode', { code: exitCode }) : t('tool.display.status.error')}
			</span>
		);
	}
	return <span>{t(`tool.display.status.${status}`)}</span>;
}

const scrollBox = 'max-h-72 overflow-auto overscroll-contain';

/** 命令：Shell 卡片，`$ 命令`、输出，右下角是结果。 */
export function ShellBody({ pair, status, t }: { pair: ToolCallWithResult; status: ToolStatus; t: TFunction }) {
	const command = str(inputOf(pair).command) ?? pair.call.input;
	const raw = getResultText(pair.result);
	const output = shellOutput(getShownText(pair));
	// The result says that the command goes on, not how it ended.
	const inBackground = status === 'success' && runsInBackground(raw);
	return (
		<DetailCard title={<span>{t('tool.display.shell')}</span>} actions={<CopyButton text={command} t={t} />} footer={inBackground ? <span>{t('tool.display.status.background')}</span> : <StatusFooter status={status} exitCode={shellExitCode(raw)} t={t} />}>
			<div className={cn('px-3 py-2 font-code leading-5', scrollBox)}>
				<pre className="whitespace-pre-wrap break-words text-foreground"><span className="select-none text-muted-foreground">$ </span><ToolText text={command} /></pre>
				{output && <pre className="mt-2 whitespace-pre-wrap break-words text-muted-foreground" data-shell-output><ToolText text={output} /></pre>}
			</div>
		</DetailCard>
	);
}

export interface WebSource {
	title: string;
	url: string;
}

/** 解析 WebSearch 的结果文本（`1. 标题\n   https://…`）。 */
export function parseWebSources(text: string): WebSource[] {
	const out: WebSource[] = [];
	const pattern = /^\s*\d+\.\s+(.+)\n\s+(https?:\/\/\S+)/gm;
	for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
		out.push({ title: match[1].trim(), url: match[2].trim() });
	}
	return out;
}

/** What the search service reported next to its text; absent in older chats. */
export interface WebSearchDetails {
	/** Results found. */
	count?: number;
	/** Why it failed; picks the wording. */
	error?: string;
	/** Pictures found; see WebImageGallery. */
	images?: unknown;
}

const SEARCH_ERRORS = new Set(['signed-out', 'rate-limited', 'blocked', 'timeout', 'network', 'unavailable', 'no-image', 'image-invalid', 'image-too-large']);

export function webSearchDetails(pair: ToolCallWithResult): WebSearchDetails {
	const value = pair.result?.metadata?.web_search;
	return value && typeof value === 'object' ? value as WebSearchDetails : {};
}

/** The sentence shown instead of results: why the search failed, or that nothing matched. */
export function webSearchNote(pair: ToolCallWithResult, t: TFunction): string | undefined {
	const { error, count } = webSearchDetails(pair);
	if (error) return t(`tool.webSearch.errors.${SEARCH_ERRORS.has(error) ? error : 'unavailable'}`);
	return count === 0 ? t('tool.webSearch.empty') : undefined;
}

function SourceFavicon({ url }: { url: string }) {
	const [failed, setFailed] = useState(false);
	let origin: string | undefined;
	try {
		origin = new URL(url).origin;
	} catch {
		origin = undefined;
	}
	if (!origin || failed) return <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
	return (
		<img
			src={`${origin}/favicon.ico`}
			alt=""
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => setFailed(true)}
			className="size-3.5 shrink-0 rounded-sm object-contain"
		/>
	);
}

/** 网页搜索：来源站点胶囊标签。 */
export function WebSourcesBody({ sources }: { sources: WebSource[] }) {
	return (
		<div className="flex flex-wrap gap-1.5 py-1.5" data-web-sources>
			{sources.map((source, index) => (
				<a
					key={`${source.url}-${index}`}
					href={source.url}
					target="_blank"
					rel="noreferrer noopener"
					title={`${source.title}\n${source.url}`}
					onClick={(event) => {
						event.stopPropagation();
						if (!isMaskedUrl(source.url)) return;
						event.preventDefault();
						toast(i18n.t('secretMask.linkHidden'));
					}}
					className="inline-flex h-7 max-w-[15rem] items-center gap-1.5 rounded-full bg-muted/70 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring dark:bg-white/[0.06] dark:hover:bg-white/10"
				>
					<SourceFavicon url={source.url} />
					<span className="truncate">{source.title}</span>
				</a>
			))}
		</div>
	);
}

/** 文件创建/编辑：文件名、+N −N、复制、绿红 diff 行。 */
export function FileChangeBody({ pair, t }: { pair: ToolCallWithResult; t: TFunction }) {
	const diff = pair.result ? getResultDiff(pair.result) : undefined;
	if (!diff) return null;
	const path = filePathOf(pair);
	const stats = getResultDiffStats(pair.result);
	const input = inputOf(pair);
	const copyText = str(input.content) ?? str(input.new_string) ?? diff;
	return (
		<DetailCard
			title={<>
				<span className="truncate" title={path}>{path ? baseName(path) : ''}</span>
				{stats && <LineStats insertions={stats.insertions} deletions={stats.deletions} />}
			</>}
			actions={<CopyButton text={copyText} t={t} />}
		>
			<div className="max-h-96 overflow-auto overscroll-contain [&_.diff-code-insert]:!bg-emerald-500/10 [&_.diff-gutter-insert]:!bg-emerald-500/15 [&_.diff-code-delete]:!bg-red-500/10 [&_.diff-gutter-delete]:!bg-red-500/15 [&_.diff-code]:!text-foreground/90 [&_.diff-gutter]:!text-muted-foreground [&_.diff-gutter-insert]:!shadow-[inset_3px_0_0_rgb(16_185_129)] [&_.diff-gutter-delete]:!shadow-[inset_3px_0_0_rgb(239_68_68)]">
				<DiffPreview unifiedDiff={diff} />
			</div>
		</DetailCard>
	);
}

type JsonToken = { text: string; kind: 'key' | 'string' | 'number' | 'literal' | 'punct' };

/** 轻量 JSON 着色：只为展示，不引入完整高亮器。 */
export function tokenizeJson(text: string): JsonToken[] {
	const tokens: JsonToken[] = [];
	const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([^"\d\-tfn]+|.)/g;
	for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
		if (match[1]) {
			tokens.push({ text: match[1], kind: match[2] ? 'key' : 'string' });
			if (match[2]) tokens.push({ text: match[2], kind: 'punct' });
		} else if (match[3]) tokens.push({ text: match[3], kind: 'number' });
		else if (match[4]) tokens.push({ text: match[4], kind: 'literal' });
		else tokens.push({ text: match[0], kind: 'punct' });
	}
	return tokens;
}

const JSON_TONES: Record<JsonToken['kind'], string> = {
	key: 'text-amber-700 dark:text-amber-300/90',
	string: 'text-emerald-700 dark:text-emerald-300/90',
	number: 'text-sky-700 dark:text-sky-300',
	literal: 'text-violet-700 dark:text-violet-300',
	punct: 'text-muted-foreground',
};

/** 输出是 JSON 时美化后返回，否则 `undefined`。 */
export function prettyJson(text: string): string | undefined {
	const trimmed = text.trim();
	if (!trimmed || !/^[[{]/.test(trimmed)) return undefined;
	try {
		return JSON.stringify(JSON.parse(trimmed), null, 2);
	} catch {
		return undefined;
	}
}

export function JsonBlock({ json, label, t }: { json: string; label?: string; t: TFunction }) {
	return (
		<DetailCard title={<span>{label ?? 'json'}</span>} actions={<CopyButton text={json} t={t} />}>
			<pre className={cn('px-3 py-2 font-code leading-5 whitespace-pre-wrap break-words', scrollBox)} data-json-block>
				{tokenizeJson(json).map((token, index) => <span key={index} className={JSON_TONES[token.kind]}>{token.text}</span>)}
			</pre>
		</DetailCard>
	);
}

export function TextBlock({ text, label, t }: { text: string; label?: string; t: TFunction }) {
	return (
		<DetailCard title={label ? <span>{label}</span> : undefined} actions={label ? <CopyButton text={text} t={t} /> : undefined}>
			<pre className={cn('px-3 py-2 font-code leading-5 whitespace-pre-wrap break-words text-muted-foreground', scrollBox)}><ToolText text={text} /></pre>
		</DetailCard>
	);
}

/** MCP 与其他没有专属卡片的工具：参数和结果，JSON 着色。 */
export function GenericBody({ pair, status, t }: { pair: ToolCallWithResult; status: ToolStatus; t: TFunction }) {
	const args = parseInput(pair.call.input);
	const hasArgs = Object.keys(args).length > 0;
	const text = getShownText(pair).trim();
	const json = prettyJson(text);
	if (!hasArgs && !text) {
		return status === 'running' ? null : <div className="py-1 text-xs text-muted-foreground">{t('tool.display.noOutput')}</div>;
	}
	return (
		<div className="flex min-w-0 flex-col">
			{hasArgs && <JsonBlock json={JSON.stringify(args, null, 2)} label={t('tool.display.arguments')} t={t} />}
			{json ? <JsonBlock json={json} t={t} /> : text ? <TextBlock text={text} label={t('tool.display.result')} t={t} /> : null}
		</div>
	);
}
