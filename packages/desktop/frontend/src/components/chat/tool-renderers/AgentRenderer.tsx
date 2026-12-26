import { parseInput } from './_shared';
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
