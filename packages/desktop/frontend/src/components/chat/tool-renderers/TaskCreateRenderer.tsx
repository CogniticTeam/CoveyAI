import { getResultText, parseInput, toolArgClass, toolLabelClass } from './_shared';
import { ToolText } from './ToolText';
import type { ToolCallWithResult, ToolRenderer } from './types';
import { getToolDisplayName } from '@/lib/toolDisplayName';

/** A whole plan made in one call. */
function planned(pair: ToolCallWithResult): { subject: string; description?: string }[] {
	const { tasks } = parseInput(pair.call.input);
	return Array.isArray(tasks) ? tasks.filter((task): task is { subject: string; description?: string } => typeof task?.subject === 'string') : [];
}

function getTaskId(pair: ToolCallWithResult): string | null {
	const match = getResultText(pair.result).match(/^(?:已创建 #(T\d+)|Task \(id=(\d+)\))/);
	return match ? match[1] ?? match[2] : null;
}

export const TaskCreateRenderer: ToolRenderer = {
	getDisplayName: (call, t) => getToolDisplayName(call.name, t),

	// Trigger line: "Create task #{id} {subject}"
	renderHeader: (pair, t) => {
		const plan = planned(pair);
		const subject = plan.length ? plan.map(task => task.subject).join(' · ') : (parseInput(pair.call.input).subject as string) || t('tool.untitledTask');
		const taskId = plan.length ? null : getTaskId(pair);
		return (
			<>
				<span className={toolLabelClass}>{getToolDisplayName(pair.call.name, t)}</span>
				<span className={toolArgClass}>
					{taskId && <span className="text-muted-foreground font-mono">#{taskId} </span>}
					<ToolText text={subject} />
				</span>
			</>
		);
	},

	// Expanded body: the task description.
	renderBody: (pair) => {
		const plan = planned(pair);
		if (plan.length) return (
			<ol className="list-decimal space-y-0.5 rounded-sm bg-muted/40 py-2 ps-7 pe-2 text-xs text-muted-foreground">
				{plan.map((task, index) => <li key={index} className="[overflow-wrap:anywhere]"><ToolText text={task.subject} /></li>)}
			</ol>
		);
		const description = (parseInput(pair.call.input).description as string) || '';
		return description ? (
			<div className="rounded-sm bg-muted/40 p-2 text-xs text-muted-foreground break-all">
				{description}
			</div>
		) : null;
	},
};
