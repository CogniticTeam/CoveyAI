import { getShownText, parseInput } from './_shared';
import { DetailCard } from './ToolCallDisplay';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';

/** Looking at, waiting for or stopping a command that runs in the background. */
export const BackgroundCommandRenderer: ToolRenderer = {
	renderHeader: (pair, t) => {
		const action = String(parseInput(pair.call.input).action ?? 'read');
		return <span className="min-w-0 truncate transition-colors group-hover:text-foreground">{t(`tool.display.background.${['stop', 'list'].includes(action) ? action : 'read'}`)}</span>;
	},
	renderBody: (pair, t) => {
		const text = getShownText(pair).trim();
		return text ? (
			<DetailCard title={<span>{t('tool.names.BackgroundCommand')}</span>}>
				<pre className="max-h-72 overflow-auto overscroll-contain px-3 py-2 font-code leading-5 break-words whitespace-pre-wrap text-muted-foreground"><ToolText text={text} /></pre>
			</DetailCard>
		) : null;
	},
};
