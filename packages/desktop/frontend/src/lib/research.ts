import type { ContentBlock, Msg, ToolCallBlock, ToolResultBlock } from '@agentscope-ai/agentscope/message';

/**
 * Deep research as the conversation shows it. The local service does the work
 * (packages/core/src/research); everything here is read back from the reply's
 * own tool calls, so a reopened conversation shows the same as a running one.
 */

/** Only an app whose local service knows deep research offers it; the interface can be newer than the app. */
export const canResearch = () => (window as unknown as { toraWindow?: { deepResearch?: boolean } }).toraWindow?.deepResearch === true;

export const isResearchQuestion = (message: Msg | undefined) => message?.role === 'user' && message.metadata?.research === true;

export interface ResearchSource { n: number; url: string; title: string; site: string }
export interface ResearchQuestion { text: string; status: 'open' | 'done' | 'unresolved'; findings: string }
export interface ResearchActivity { id: string; kind: 'search' | 'read'; text: string }
export interface ResearchView {
	questions: ResearchQuestion[];
	sources: ResearchSource[];
	searches: number;
	/** Pages that could not be read. */
	unreadable: number;
	/** What is being looked at right now. */
	active: ResearchActivity[];
	/** Why the last search failed, when nothing came of the search. */
	searchError?: string;
}

const input = (block: ToolCallBlock): Record<string, unknown> => {
	try {
		const value: unknown = JSON.parse(block.input || '{}');
		return value && typeof value === 'object' ? value as Record<string, unknown> : {};
	} catch { return {}; }
};
const words = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

function sourceOf(result: ToolResultBlock | undefined): ResearchSource | null {
	const saved = result?.metadata?.research_source as Partial<ResearchSource> | undefined;
	if (!saved || typeof saved.n !== 'number' || !/^https?:\/\//i.test(words(saved.url))) return null;
	const url = words(saved.url);
	return { n: saved.n, url, title: words(saved.title) || hostOf(url), site: words(saved.site) || hostOf(url) };
}

export function researchView(content: readonly ContentBlock[], running: boolean): ResearchView {
	const results = new Map<string, ToolResultBlock>();
	for (const block of content) if (block.type === 'tool_result') results.set(block.id, block);
	let questions: ResearchQuestion[] = [];
	const sources = new Map<number, ResearchSource>();
	const active: ResearchActivity[] = [];
	let searches = 0, unreadable = 0, searchError: string | undefined;
	for (const block of content) {
		if (block.type !== 'tool_call') continue;
		const result = results.get(block.id), args = input(block);
		const waiting = !result || result.state === 'running';
		if (block.name === 'ResearchPlan') {
			const list = Array.isArray(args.questions) ? args.questions.map(words).filter(Boolean) : [];
			if (list.length && result?.state !== 'error') questions = list.slice(0, 8).map(text => questions.find(old => old.text === text) ?? { text, status: 'open', findings: '' });
		} else if (block.name === 'ResearchNote') {
			const at = Number(args.question) - 1;
			if (questions[at] && result?.state !== 'error') questions = questions.with(at, { ...questions[at], status: args.status === 'unresolved' ? 'unresolved' : 'done', findings: words(args.findings) });
		} else if (block.name === 'WebSearch') {
			if (waiting) { if (running) active.push({ id: block.id, kind: 'search', text: words(args.query) }); }
			else if (result.state === 'success') { searches += 1; searchError = undefined; }
			else if (result.state === 'error') searchError = words((result.metadata?.web_search as { error?: unknown } | undefined)?.error) || undefined;
		} else if (block.name === 'WebFetch') {
			const source = sourceOf(result);
			if (source) sources.set(source.n, source);
			else if (waiting) { if (running) active.push({ id: block.id, kind: 'read', text: hostOf(words(args.url)) }); }
			else if (result.state === 'error' && !['research-limit', 'unknown-address'].includes(words((result.metadata?.failure as { kind?: unknown } | undefined)?.kind))) unreadable += 1;
		}
	}
	return { questions, sources: [...sources.values()].sort((a, b) => a.n - b.n), searches, unreadable, active, searchError };
}

/** Notes name their sources as [3]; only numbers of pages that were read become links. */
export function linkSources(text: string, sources: readonly ResearchSource[]): string {
	return text.replace(/\[(\d{1,3})\](?!\()/g, (_all, number: string) => {
		const source = sources.find(item => item.n === Number(number));
		return source ? `[[${number}]](${source.url.replace(/[\s()<>]/g, char => encodeURIComponent(char).replace('(', '%28').replace(')', '%29'))})` : '';
	});
}

/** The report's own title, for the name of a saved file. */
export const reportTitle = (text: string) => /^#\s+(.+)$/m.exec(text)?.[1].replace(/[*_`]/g, '').trim() ?? '';
