import type { ToolCallBlock } from '@agentscope-ai/agentscope/message';
import { useContext, type ReactNode } from 'react';

import { appliedChanges, getResultDiff, getResultText, ToolCallRow } from './_shared';
import { ApplyChangesRenderer, SubagentControlRenderer, SubagentRenderer } from './AgentRenderer';
import { BackgroundCommandRenderer } from './BackgroundCommandRenderer';
import { BashRenderer } from './BashRenderer';
import { ComputerRenderer } from './ComputerRenderer';
import {
	defaultGetDisplayName,
	defaultRenderBody,
	defaultRenderConfirmBody,
	defaultRenderHeader,
} from './DefaultRenderer';
import { EditRenderer } from './EditRenderer';
import { GlobRenderer } from './GlobRenderer';
import { GrepRenderer } from './GrepRenderer';
import { ToolReplyRunningContext } from './live';
import { OfficeRenderer } from './OfficeRenderer';
import { ProjectDataRenderer, StartThreadRenderer, ThreadControlRenderer } from './ProjectRenderer';
import { ReadRenderer } from './ReadRenderer';
import { SkillRenderer } from './SkillRenderer';
import { TaskCreateRenderer } from './TaskCreateRenderer';
import {
	ChangesBody,
	describeAction,
	FileChangeBody,
	GenericBody,
	KindIcon,
	parseWebSources,
	ShellBody,
	StatusNote,
	toolKind,
	toolStatus,
	webSearchNote,
	WebSourcesBody,
} from './ToolCallDisplay';
import { resultMedia, ToolResultMedia } from './ToolResultMedia';
import type { TFunction, ToolCallWithResult, ToolRenderer } from './types';
import { WriteRenderer } from './WriteRenderer';
import { useTranslation } from '@/i18n/useI18n';

const renderers: Record<string, ToolRenderer> = {
	Bash: BashRenderer,
	BackgroundCommand: BackgroundCommandRenderer,
	Computer: ComputerRenderer,
	Read: ReadRenderer,
	Write: WriteRenderer,
	Edit: EditRenderer,
	Glob: GlobRenderer,
	Grep: GrepRenderer,
	TaskCreate: TaskCreateRenderer,
	Skill: SkillRenderer,
	Subagent: SubagentRenderer,
	SubagentControl: SubagentControlRenderer,
	ApplyChanges: ApplyChangesRenderer,
	DeliverChanges: ApplyChangesRenderer,
	StartThread: StartThreadRenderer,
	ThreadControl: ThreadControlRenderer,
	ProjectMemory: ProjectDataRenderer,
	ProjectFiles: ProjectDataRenderer,
	Word: OfficeRenderer,
	Excel: OfficeRenderer,
	PowerPoint: OfficeRenderer,
};

function getRenderer(toolName: string): ToolRenderer {
	return renderers[toolName] ?? {};
}

export function getDisplayName(call: ToolCallBlock, t: TFunction): string {
	const r = getRenderer(call.name);
	return r.getDisplayName?.(call, t) ?? defaultGetDisplayName(call, t);
}

export function renderConfirmBody(call: ToolCallBlock, t: TFunction): ReactNode {
	const r = getRenderer(call.name);
	return r.renderConfirmBody?.(call, t) ?? defaultRenderConfirmBody(call);
}

/**
 * Render a single tool call as one collapsible row: a kind icon (a spinner
 * while it runs), the action in words ("Ran pwd", "Searched the web: …",
 * "Created a.txt +1 -0"), its status when it isn't a plain success, and a
 * chevron. Commands, web searches, file changes and MCP / unknown tools get
 * dedicated detail cards; the other tools keep their own `renderHeader` /
 * `renderBody`, falling back to the `Default*` implementations.
 */
export function ToolCallItem({ pair }: { pair: ToolCallWithResult }) {
	const { t } = useTranslation();
	const replyRunning = useContext(ToolReplyRunningContext);
	const kind = toolKind(pair);
	const status = toolStatus(pair, !replyRunning);
	const r = getRenderer(pair.call.name);
	const header = describeAction(pair, kind, status, t)
		?? r.renderHeader?.(pair, t)
		?? defaultRenderHeader(pair, t);
	const media = resultMedia(pair.result);
	let body: ReactNode;
	if (kind === 'shell') body = pair.call.input ? <ShellBody pair={pair} status={status} t={t} /> : null;
	else if (kind === 'webSearch' || kind === 'imageSearch') {
		const sources = parseWebSources(getResultText(pair.result));
		const note = webSearchNote(pair, t);
		body = note ? <p className="py-1 text-xs text-muted-foreground" data-web-search-note>{note}</p>
			: sources.length ? <WebSourcesBody sources={sources} />
			// Stopped by the user: the row says so, and there is nothing more to open.
			: (pair.result && status !== 'interrupted' ? defaultRenderBody(pair, t) : null);
		// The row hides what stands under it while it is open, so the pictures move inside.
		if (media.length) body = <>{body}<ToolResultMedia blocks={media} /></>;
	} else if ((kind === 'write' || kind === 'edit') && status === 'success' && pair.result && getResultDiff(pair.result)) {
		body = <FileChangeBody pair={pair} t={t} />;
	} else if (kind === 'image') body = <ToolResultMedia blocks={media} />;
	else if (kind === 'changes' && appliedChanges(pair.result).length) body = <ChangesBody pair={pair} />;
	else if (kind === 'office') body = pair.result ? defaultRenderBody(pair, t) : null;
	else if (kind === 'mcp' || kind === 'agent' || kind === 'changes' || (kind === 'other' && !r.renderBody)) body = pair.result || status !== 'running' ? <GenericBody pair={pair} status={status} t={t} /> : null;
	else body = r.renderBody?.(pair, t) ?? defaultRenderBody(pair, t);
	return (
		<ToolCallRow
			pair={pair}
			icon={<KindIcon kind={kind} status={status} />}
			header={header}
			status={<StatusNote status={status} t={t} />}
			body={body}
			defaultOpen={kind === 'image'}
			media={kind !== 'image' && media.length ? <ToolResultMedia blocks={media} /> : undefined}
		/>
	);
}

export function renderToolCall(pair: ToolCallWithResult): ReactNode {
	return <ToolCallItem key={pair.call.id} pair={pair} />;
}

/** 连续查看的图片合成一行「已查看 N 张图像」，展开就是缩略图。 */
export function ImageViewItem({ pairs }: { pairs: ToolCallWithResult[] }) {
	const { t } = useTranslation();
	const media = pairs.flatMap((pair) => resultMedia(pair.result));
	return (
		<ToolCallRow
			pair={pairs[0]}
			icon={<KindIcon kind="image" />}
			header={<span className="min-w-0 truncate transition-colors group-hover:text-foreground">{t('tool.display.viewedImages', { count: media.length })}</span>}
			body={<ToolResultMedia blocks={media} />}
			defaultOpen
		/>
	);
}

/** 一轮工具调用里的子条目：连续的看图调用合并，其余逐条。 */
export function renderToolItems(calls: ToolCallWithResult[]): ReactNode[] {
	const items: ReactNode[] = [];
	for (let index = 0; index < calls.length; index += 1) {
		const pair = calls[index];
		if (toolKind(pair) === 'image' && toolStatus(pair) === 'success') {
			const run = [pair];
			while (index + 1 < calls.length && toolKind(calls[index + 1]) === 'image' && toolStatus(calls[index + 1]) === 'success') {
				index += 1;
				run.push(calls[index]);
			}
			if (run.length > 1) {
				items.push(<ImageViewItem key={`images-${run[0].call.id}`} pairs={run} />);
				continue;
			}
		}
		items.push(<ToolCallItem key={pair.call.id} pair={pair} />);
	}
	return items;
}
