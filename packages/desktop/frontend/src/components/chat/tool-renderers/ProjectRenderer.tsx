import { getShownText, parseInput } from './_shared';
import { DetailCard } from './ToolCallDisplay';
import { ToolText } from './ToolText';
import type { ToolRenderer } from './types';

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const Words = ({ title, children }: { title: string; children: string }) => (
	<DetailCard title={<span className="truncate">{title}</span>}>
		<div dir="auto" className="max-h-72 overflow-auto overscroll-contain px-3 py-2 leading-5 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"><ToolText text={children} /></div>
	</DetailCard>
);
const Head = ({ children, about }: { children: string; about?: string }) =>
	<span className="min-w-0 truncate transition-colors group-hover:text-foreground">{children}{about && <> <span className="text-foreground/80"><ToolText text={about} /></span></>}</span>;

/** The coordinator opens a thread: its name, and the task it was given. */
export const StartThreadRenderer: ToolRenderer = {
	renderHeader: (pair, t) => <Head about={text(parseInput(pair.call.input).title)}>{t('projects.tool.start')}</Head>,
	renderBody: (pair, t) => {
		const brief = text(parseInput(pair.call.input).brief).trim();
		return pair.result?.state === 'error' ? <Words title={t('tool.names.StartThread')}>{getShownText(pair)}</Words> : brief ? <Words title={t('projects.fromCoordinator')}>{brief}</Words> : null;
	},
};

export const ThreadControlRenderer: ToolRenderer = {
	renderHeader: (pair, t) => {
		const action = text(parseInput(pair.call.input).action);
		return <Head>{t(`projects.tool.${['read', 'message', 'stop', 'done'].includes(action) ? action : 'list'}`)}</Head>;
	},
	renderBody: (pair, t) => {
		const input = parseInput(pair.call.input), shown = (text(input.action) === 'message' ? text(input.message) : getShownText(pair)).trim();
		return shown ? <Words title={t('tool.names.ThreadControl')}>{shown}</Words> : null;
	},
};

/** Shared memory and shared files. */
export const ProjectDataRenderer: ToolRenderer = {
	renderHeader: (pair, t) => {
		const input = parseInput(pair.call.input), action = text(input.action);
		return <Head about={text(input.name)}>{pair.call.name === 'ProjectMemory'
			? t(`projects.tool.${action === 'list' ? 'memoryRead' : 'memoryChanged'}`) : t(`projects.tool.${['save', 'add'].includes(action) ? 'fileSaved' : 'fileRead'}`)}</Head>;
	},
	renderBody: (pair, t) => {
		const input = parseInput(pair.call.input), shown = (pair.result?.state === 'error' ? '' : text(input.content)).trim() || getShownText(pair).trim();
		return shown ? <Words title={t(`tool.names.${pair.call.name}`)}>{shown}</Words> : null;
	},
};
