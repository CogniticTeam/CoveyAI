import { findMatchRanges } from '../../../../core/src/search-text.js';

/** One occurrence of the query inside a rendered message. */
export type FindMatch = { range: Range; messageId: string };

const SKIP = 'button, script, style, textarea, input, select, svg, [aria-hidden="true"], [data-find-skip]';

const BLOCK = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, figcaption, summary, [data-slot="bubble-content"]';

type Segment = { node: Text; start: number; length: number };

/** The segment holding offset `at` (for an end offset, the one it closes). */
function locate(segments: Segment[], at: number, isEnd: boolean): Segment | undefined {
	let low = 0;
	let high = segments.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		const segment = segments[mid];
		const from = segment.start;
		const to = segment.start + segment.length;
		if (isEnd ? at <= from : at < from) high = mid - 1;
		else if (isEnd ? at > to : at >= to) low = mid + 1;
		else return segment;
	}
	return undefined;
}

/**
 * Finds every occurrence of `terms` in the visible text of the messages
 * under `root` (elements carrying `data-message-id`), in document order.
 * Matching uses the shared search rules: case, full-width forms and runs of
 * whitespace are ignored. Text is joined across inline elements first (the
 * reply renderer wraps each character in its own span while animating), and
 * separate blocks (paragraphs, cells, list items) never join into one match.
 */
export function findInMessages(root: ParentNode, terms: readonly string[]): FindMatch[] {
	if (!terms.length) return [];
	const matches: FindMatch[] = [];
	for (const message of root.querySelectorAll<HTMLElement>('[data-message-id]')) {
		const messageId = message.dataset.messageId ?? '';
		const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT, {
			acceptNode(node) {
				const parent = node.parentElement;
				if (!parent || !node.nodeValue) return NodeFilter.FILTER_REJECT;
				if (parent.closest(SKIP)) return NodeFilter.FILTER_REJECT;
				// Collapsed sections (display: none) cannot show a highlight.
				if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility({ visibilityProperty: true })) return NodeFilter.FILTER_REJECT;
				return NodeFilter.FILTER_ACCEPT;
			},
		});
		const segments: Segment[] = [];
		let text = '';
		let lastBlock: Element | null = null;
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
			const block = node.parentElement?.closest(BLOCK) ?? null;
			if (segments.length && block !== lastBlock) text += '\n';
			lastBlock = block;
			segments.push({ node, start: text.length, length: node.data.length });
			text += node.data;
		}
		for (const [start, end] of findMatchRanges(text, terms)) {
			const first = locate(segments, start, false);
			const last = locate(segments, end, true);
			if (!first || !last) continue;
			const range = document.createRange();
			range.setStart(first.node, start - first.start);
			range.setEnd(last.node, end - last.start);
			matches.push({ range, messageId });
		}
	}
	return matches;
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

const registry = () => (globalThis as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
const HighlightClass = () => (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;

export const FIND_HIGHLIGHT = 'covey-find';
export const FIND_HIGHLIGHT_CURRENT = 'covey-find-current';

/** Paints the matches with the CSS Custom Highlight API; leaves the DOM untouched. */
export function paintMatches(matches: readonly FindMatch[], current: number) {
	const highlights = registry();
	const Ctor = HighlightClass();
	if (!highlights || !Ctor) return;
	highlights.set(FIND_HIGHLIGHT, new Ctor(...matches.filter((_, index) => index !== current).map(match => match.range)));
	const active = matches[current];
	if (active) highlights.set(FIND_HIGHLIGHT_CURRENT, new Ctor(active.range));
	else highlights.delete(FIND_HIGHLIGHT_CURRENT);
}

export function clearMatches() {
	const highlights = registry();
	highlights?.delete(FIND_HIGHLIGHT);
	highlights?.delete(FIND_HIGHLIGHT_CURRENT);
}

/** Scrolls the nearest scrollable ancestor so the match sits in the middle. */
export function revealMatch(match: FindMatch | undefined) {
	const element = match?.range.startContainer.parentElement;
	element?.scrollIntoView({ block: 'center', inline: 'nearest' });
}
