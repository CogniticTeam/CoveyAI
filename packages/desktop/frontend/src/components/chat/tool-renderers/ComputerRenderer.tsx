import { parseInput } from './_shared';
import { ToolText } from './ToolText';
import type { TFunction, ToolRenderer } from './types';

type Step = Record<string, unknown> & { action?: string };

/** One short line per step, e.g. `click (120, 300)` or `type “hello”`. */
function describeStep(step: Step): string {
	const a = String(step.action ?? '');
	const n = (v: unknown) => (typeof v === 'number' ? Math.round(v) : v);
	if (['click', 'double_click', 'move'].includes(a) && step.x != null) return `${a} (${n(step.x)}, ${n(step.y)})`;
	if (a === 'drag') return `drag (${n(step.fromX)}, ${n(step.fromY)}) → (${n(step.toX)}, ${n(step.toY)})`;
	if (a === 'type' || a === 'paste') {
		const text = String(step.text ?? '').replace(/\s+/g, ' ');
		return `${a} “${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`;
	}
	if (a === 'key') return `key ${String(step.key ?? (Array.isArray(step.keys) ? step.keys.join('+') : ''))}`;
	if (a === 'scroll') return `scroll ${String(step.direction ?? 'down')}${step.x != null ? ` (${n(step.x)}, ${n(step.y)})` : ''}`;
	if (step.app) return `${a} ${String(step.app)}`;
	return a;
}

function describe(input: Step, t: TFunction): string[] {
	if (input.action === 'batch' && Array.isArray(input.actions)) {
		const steps = (input.actions as Step[]).map((s) => describeStep({ ...s, action: String(s.action ?? s.type ?? '') }));
		return [t('confirmCard.steps', { count: steps.length }), ...steps.map((s, i) => `${i + 1}. ${s}`)];
	}
	return [describeStep(input)];
}

/** Confirmation card for the Computer tool: which app Covey wants to use, then what it will do. */
export const ComputerRenderer: ToolRenderer = {
	renderConfirmBody: (call, t) => {
		const input = parseInput(call.input) as Step;
		const app = typeof input.target_app === 'string' ? input.target_app : '';
		return (
			<div className="w-full max-w-full space-y-1">
				<div className="text-secondary-foreground">
					<ToolText text={app ? t('confirmCard.useApp', { app }) : t('confirmCard.useScreen')} />
				</div>
				{describe(input, t).map((line, i) => (
					<div key={i} className="text-muted-foreground font-mono text-xs break-all">
						<ToolText text={line} />
					</div>
				))}
			</div>
		);
	},
};
