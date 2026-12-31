// Marks the word that is being said, in the reply as it is shown. The page itself is not changed: the browser paints a
// highlight over ranges of its text.
import type { Word } from '@/api/voice';

const NAME = 'covey-spoken';
type Registry = { set(name: string, value: unknown): void; delete(name: string): void };
const registry = () => (globalThis.CSS as unknown as { highlights?: Registry } | undefined)?.highlights;
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export class SpokenWords {
	private text = '';
	/** Where each letter of `text` is on the page. */
	private places: { node: Text; at: number }[] = [];
	private found: { word: Word; range: Range | null }[] = [];
	private cursor = 0;
	private shown = -1;
	private root: HTMLElement;

	constructor(root: HTMLElement) {
		this.root = root;
		this.scan();
	}
	/** Read again when the reply has grown. */
	scan() {
		this.text = ''; this.places = [];
		const walker = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT, { acceptNode: node => (node.parentElement?.closest('pre,button,[aria-hidden="true"],.message-actions,script,style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
			for (let at = 0; at < node.data.length; at++) if (letters(node.data[at])) { this.text += node.data[at].toLowerCase()[0]; this.places.push({ node, at }); }
		}
	}
	/** Finds new words behind the ones already found. One that is not there, such as a number read out, gets no mark. */
	match(words: Word[]) {
		for (const word of words) {
			const known = this.found[word.index];
			if (known) { known.word = word; continue; }
			const wanted = letters(word.word), at = wanted ? this.text.indexOf(wanted, this.cursor) : -1;
			let range: Range | null = null;
			// Far away means another place with the same word.
			if (at >= 0 && at - this.cursor < 80) {
				const from = this.places[at], to = this.places[at + wanted.length - 1];
				range = document.createRange();
				try { range.setStart(from.node, from.at); range.setEnd(to.node, to.at + 1); this.cursor = at + wanted.length; } catch { range = null; }
			}
			this.found[word.index] = { word, range };
		}
	}
	show(time: number) {
		const at = this.found.findIndex(item => item && item.word.start <= time && time < item.word.end), marks = registry();
		if (at === this.shown || !marks) return;
		this.shown = at;
		const range = this.found[at]?.range, Mark = (globalThis as unknown as { Highlight?: new (range: Range) => unknown }).Highlight;
		if (range && Mark) marks.set(NAME, new Mark(range)); else if (at >= 0) marks.delete(NAME);
	}
	clear() { registry()?.delete(NAME); }
}
