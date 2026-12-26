import { parseInput } from './_shared';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';
import { getToolDisplayName } from '@/lib/toolDisplayName';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Approval card for Word, Excel and PowerPoint: the file and what happens to it, not the raw arguments. */
export const OfficeRenderer: ToolRenderer = {
	getDisplayName: (call, t) => {
		const action = text(parseInput(call.input).action);
		return ['create', 'read', 'edit'].includes(action) ? t(`officeFile.action.${action}`, { app: getToolDisplayName(call.name, t) }) : getToolDisplayName(call.name, t);
	},
	renderConfirmBody: (call, t) => {
		const input = parseInput(call.input);
		const edits = Array.isArray(input.edits) ? input.edits.length : 0;
		return (
			<div className="w-full max-w-full overflow-hidden break-words text-secondary-foreground">
				<ToolText text={text(input.path)} />
				{text(input.save_as) && <div><ToolText text={`→ ${text(input.save_as)}`} /></div>}
				{edits > 0 && <div className="text-muted-foreground">{t('officeFile.edits', { count: edits })}</div>}
			</div>
		);
	},
};
