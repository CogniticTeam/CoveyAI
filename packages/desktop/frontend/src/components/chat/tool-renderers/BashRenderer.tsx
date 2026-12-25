import { getResultText, parseInput, toolLabelClass } from './_shared';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';
import { getToolDisplayName } from '@/lib/toolDisplayName';

function getCommand(input: string): string {
	const { command } = parseInput(input) as { command?: string };
	return command || input;
}

export const BashRenderer: ToolRenderer = {
	getDisplayName: (call, t) => getToolDisplayName(call.name, t),

	renderConfirmBody: (call) => {
		const { command, description } = parseInput(call.input) as {
			command?: string;
			description?: string;
		};
		return (
			<div className="w-full max-w-full">
				<div className="text-secondary-foreground font-code"><ToolText text={command ?? ''} /></div>
				{description && <div className="text-muted-foreground"><ToolText text={description} /></div>}
			</div>
		);
	},

	renderHeader: (pair, t) => (
		<>
			<span className={toolLabelClass}>{getToolDisplayName(pair.call.name, t)}</span>
			{/* The command is code, so it keeps a mono font rather than the shared
			    argument style; it still brightens on hover like every other row. */}
			<span className="font-code min-w-0 truncate transition-colors group-hover:text-foreground">
				<ToolText text={getCommand(pair.call.input)} />
			</span>
		</>
	),

	renderBody: (pair, t) => {
		if (!pair.result) return null;

		const shellRes = getResultText(pair.result);
		return (
			<div className="flex flex-col bg-muted/40 rounded-sm p-2 text-xs">
				<div className="text-muted-foreground">{t('tool.input')}</div>
				<pre className="overflow-x-auto p-2 rounded bg-muted/40 ">
					<ToolText text={JSON.stringify(parseInput(pair.call.input), null, 2)} />
				</pre>
				<div className="text-muted-foreground mt-2">{t('tool.output')}</div>
				<pre className="overflow-auto p-2 rounded bg-muted/40 max-h-[200px]">
					<ToolText text={shellRes} />
				</pre>
			</div>
		);
	},
};
