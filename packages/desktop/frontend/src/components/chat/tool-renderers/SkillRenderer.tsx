import { Sparkles } from 'lucide-react';

import { getResultText, parseInput, toolArgClass, toolLabelClass } from './_shared';
import { defaultRenderBody } from './DefaultRenderer';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';

/** The skill name the model asked for, or `undefined` while the arguments still stream in. */
export function skillNameOf(input: string): string | undefined {
	const { name } = parseInput(input) as { name?: unknown };
	return typeof name === 'string' && name.trim() ? name.trim().replace(/^\//, '') : undefined;
}

/** Hub skills are namespaced (`@owner/repo/pdf`, `plugin:handoff`); people know them by the last part. */
export function skillShortName(name: string): string {
	const parts = name.split(/[/:]/).filter(Boolean);
	return parts.at(-1) ?? name;
}

/** The loaded instructions without the `<skill>` wrapper the backend adds for the model. */
function skillBody(text: string): string {
	const match = /<skill name="[^"]*">\n([\s\S]*?)\n<\/skill>/.exec(text);
	return (match ? match[1] : text).trim();
}

export const SkillRenderer: ToolRenderer = {
	getDisplayName: (call, t) => {
		const name = skillNameOf(call.input);
		return name ? t('tool.skill.used', { name: skillShortName(name) }) : t('tool.names.Skill');
	},

	renderConfirmBody: (call) => <ToolText text={skillNameOf(call.input) ?? ''} />,

	renderHeader: (pair, t) => {
		const name = skillNameOf(pair.call.input);
		return (
			<>
				<Sparkles className="size-3 shrink-0 text-primary" aria-hidden="true" />
				<span className={toolLabelClass}>{t('tool.names.Skill')}</span>
				{name && <span className={toolArgClass} data-skill-name={name}><ToolText text={skillShortName(name)} /></span>}
			</>
		);
	},

	renderBody: (pair, t) => {
		if (!pair.result || pair.result.state === 'running') return undefined;
		if (pair.result.state !== 'success') return defaultRenderBody(pair, t);
		const body = skillBody(getResultText(pair.result));
		if (!body) return null;
		return (
			<pre className="max-h-[260px] overflow-auto whitespace-pre-wrap rounded-sm bg-muted/40 p-2 text-xs" data-skill-body>
				<ToolText text={body} />
			</pre>
		);
	},
};
