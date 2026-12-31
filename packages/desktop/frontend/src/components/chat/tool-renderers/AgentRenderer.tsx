import { getShownText, parseInput } from './_shared';
import { DetailCard } from './ToolCallDisplay';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** What the person sees before a sub-agent starts: its role, and the whole task it is given. */
export const SubagentRenderer: ToolRenderer = {
	renderConfirmBody: (call, t) => {
		const input = parseInput(call.input);
		const role = text(input.role);
		return (
			<div className="flex flex-col gap-1.5 text-[13px]">
				<span className="font-medium">{[role && t(`tool.display.role.${role}`, { defaultValue: role }), text(input.name)].filter(Boolean).join(' · ') || t('tool.names.Subagent')}</span>
				<span className="whitespace-pre-wrap text-muted-foreground"><ToolText text={text(input.prompt)} /></span>
			</div>
		);
	},
};

/** Waiting for a sub-agent in the background, telling it something, or stopping it. */
export const SubagentControlRenderer: ToolRenderer = {
	renderHeader: (pair, t) => {
		const action = text(parseInput(pair.call.input).action);
		return <span className="min-w-0 truncate transition-colors group-hover:text-foreground">{t(`tool.display.agentControl.${['message', 'stop', 'list'].includes(action) ? action : 'wait'}`)}</span>;
	},
	renderBody: (pair, t) => {
		const input = parseInput(pair.call.input), told = text(input.action) === 'message' ? text(input.message) : '', shown = told || getShownText(pair).trim();
		return shown ? (
			<DetailCard title={<span>{t('tool.names.SubagentControl')}</span>}>
				<div className="max-h-72 overflow-auto overscroll-contain px-3 py-2 leading-5 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"><ToolText text={shown} /></div>
			</DetailCard>
		) : null;
	},
};

/** The files a sub-agent changed, before they are written into the project. */
export const ApplyChangesRenderer: ToolRenderer = {
	renderConfirmBody: (call, t) => {
		const input = parseInput(call.input);
		const files = Array.isArray(input.files) ? input.files.map(String) : [];
		return (
			<div className="flex flex-col gap-1 text-[13px]">
				<span className="font-medium">{t('tool.display.changedFiles', { count: files.length })}</span>
				<ul className="font-code text-xs text-muted-foreground">{files.map((file) => <li key={file} className="break-all">{file}</li>)}</ul>
			</div>
		);
	},
};
