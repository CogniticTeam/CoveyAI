/**
 * Formulas in Markdown, by the same rules as iOS (ios/Covey/Services/MathMarkup.swift): `\( \)` and `$ $` within text,
 * `\[ \]` and `$$ $$` also on lines of their own. A single dollar sign only opens a formula when what it encloses can be
 * one, so prices stay prices; code is never looked into. The renderer knows `$$` alone, so the others are rewritten to it.
 */

/** Longer than this between two delimiters is not a formula but a delimiter that was never closed. */
const LIMIT = 8000;

interface Span { start: number; end: number; mark: number; double?: boolean; bracket?: boolean }
/** whole: an unclosed delimiter is text. line: `\[` and `$$` may close on a later line. open: more text may follow. */
type Extent = 'whole' | 'line' | 'open';

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isWord = (c: string | undefined) => !!c && /[0-9A-Za-z]/.test(c);
const blank = (text: string) => !/[^ \t\n\r]/.test(text);
const onlyPunctuation = (text: string) => /^[,.;:!?，。；：、！？]*$/.test(text);
const FENCE = /^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})/;
const isFence = (line: string) => FENCE.test(line);
const BARE_MARK = /^\s*(?:[-*+]|#+|\d+[.)])\s*$/;

function closer(text: string, from: number, kind: '$' | ']' | ')'): number {
	for (let i = from; i + 1 < text.length;) {
		if (text[i] === '\\') {
			if (kind !== '$' && text[i + 1] === kind) return i;
			i += 2;
		} else if (kind === '$' && text[i] === '$' && text[i + 1] === '$') return i;
		else i += 1;
	}
	return -1;
}

/** `\[1\]` and `\[注\]` are brackets that were escaped, not formulas. */
const canBeFormula = (text: string, bracket: boolean) => !blank(text) && (!bracket || /[^\s0-9,\-\u0080-\uffff]/.test(text));

const PROSE_COMMAND = /\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathit|operatorname|mbox|ce|pu)(?![A-Za-z])/y;
const EAST_ASIAN = /[\u2E80-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;

/** Whether what follows a single dollar sign can be a formula, and not a price or a sentence between two prices. */
function readsAsFormula(text: string): boolean {
	let prose = 0, spaced = true;
	for (let i = 0; i < text.length;) {
		if (text[i] === '\\') {
			PROSE_COMMAND.lastIndex = i;
			const words = PROSE_COMMAND.exec(text);
			let end = i + 1;
			while (/[A-Za-z]/.test(text[end] ?? '')) end += 1;
			i = Math.max(end, i + 2);
			spaced = false;
			if (words && text[i] === '{') {
				for (let depth = 0; i < text.length;) {
					if (text[i] === '{') depth += 1; else if (text[i] === '}') depth -= 1;
					i += 1;
					if (depth === 0) break;
				}
			}
			continue;
		}
		const character = String.fromCodePoint(text.codePointAt(i)!);
		if (EAST_ASIAN.test(character)) return false;
		if (/[A-Za-z]/.test(character)) {
			let end = i;
			while (/[A-Za-z]/.test(text[end] ?? '')) end += 1;
			if (spaced && end - i >= 2) prose += 1;
			i = end; spaced = false;
			continue;
		}
		spaced = character === ' ';
		i += character.length;
	}
	return prose < (/^[0-9]/.test(text) ? 1 : 3);
}

function scan(text: string, extent: Extent): { spans: Span[]; pending: number } {
	const open = extent === 'open', count = text.length, spans: Span[] = [];
	let pending = -1;
	const wait = (at: number) => (pending < 0 ? at : pending);
	for (let i = 0; i < count;) {
		const c = text[i], next = text[i + 1];
		if (c === '`') {
			let run = i;
			while (text[run] === '`') run += 1;
			const close = new RegExp(`(?<!\`)\`{${run - i}}(?!\`)`, 'g');
			close.lastIndex = run;
			const end = close.exec(text);
			// Code that is still being typed hides everything after it.
			if (!end && open) return { spans, pending };
			i = end ? close.lastIndex : run;
		} else if (c === ']' && next === '(') {
			// The address of a link.
			let j = i + 2;
			while (j < count && text[j] !== ')' && text[j] !== ' ' && text[j] !== '\n') j += 1;
			i = text[j] === ')' ? j : i + 1;
		} else if (c === '\\') {
			if (next === undefined) { if (open) pending = wait(i); i += 1; continue; }
			if (next !== '(' && next !== '[') { i += 2; continue; }
			const bracket = next === '[', end = closer(text, i + 2, bracket ? ']' : ')');
			if (end >= 0 && end - i < LIMIT) {
				if (canBeFormula(text.slice(i + 2, end), bracket)) spans.push({ start: i, end: end + 2, mark: 2, bracket });
				i = end + 2;
			} else {
				if ((open || (bracket && extent === 'line')) && count - i < LIMIT) return { spans, pending: wait(i) };
				i += 2;
			}
		} else if (c === '$' && next === '$') {
			const end = closer(text, i + 2, '$');
			if (end >= 0 && end - i < LIMIT) {
				if (!blank(text.slice(i + 2, end))) spans.push({ start: i, end: end + 2, mark: 2, double: true });
				i = end + 2;
			} else {
				if (extent !== 'whole' && count - i < LIMIT) return { spans, pending: wait(i) };
				i += 2;
			}
		} else if (c === '$') {
			if (next === undefined) { if (open) pending = wait(i); i += 1; continue; }
			let j = i + 1;
			while (j < count && text[j] !== '$' && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
			j = Math.min(j, count);
			const inner = text.slice(i + 1, j);
			if (!isWord(text[i - 1]) && inner && !isSpace(inner[0])) {
				if (text[j] === '$') {
					if (text[j + 1] !== '$' && !isSpace(inner.at(-1)!) && !isWord(text[j + 1]) && readsAsFormula(inner)) {
						// The next character decides whether this one closes: "$5/$10".
						if (open && j + 1 === count) return { spans, pending: wait(i) };
						spans.push({ start: i, end: j + 1, mark: 1 });
						i = j + 1;
						continue;
					}
				} else if (open && j === count && inner.length < 240 && readsAsFormula(inner)) return { spans, pending: wait(i) };
			}
			i += 1;
		} else i += 1;
	}
	return { spans, pending };
}

const mayContain = (text: string) => text.includes('$') || text.includes('\\(') || text.includes('\\[');

/** Formulas within running text. `\[ \]` that cannot stand apart is still set large. */
function inline(text: string, table = false): string {
	if (!mayContain(text)) return text;
	let result = '', end = 0;
	// `$$` that closes nothing would open a formula to the end of the text.
	const plain = (part: string) => part.replace(/`+[^`]*`+|\\.|\$\$/gs, found => (found === '$$' ? '\\$\\$' : found));
	for (const span of scan(text, 'whole').spans) {
		let latex = text.slice(span.start + span.mark, span.end - span.mark);
		// A bar would end the cell.
		if (table) latex = latex.replace(/\\\|/g, '\\Vert ').replace(/\|/g, '\\vert ');
		result += `${plain(text.slice(end, span.start))}$$${span.bracket ? '\\displaystyle ' : ''}${latex.trim()}$$`;
		end = span.end;
	}
	return result + plain(text.slice(end));
}

interface Block { before: string; latex?: string; after: string; following: number }

/** A formula that starts on lines[at] and stands apart. Without `latex`, `before` is the whole line, made of several. */
function blockAt(lines: string[], at: number): Block | null {
	const line = lines[at];
	if (!line.includes('$$') && !line.includes('\\[')) return null;
	const { spans, pending } = scan(line, 'line');
	const trimmed = line.trimStart(), quote = trimmed.startsWith('>'), heading = trimmed.startsWith('#');
	const span = spans.find(item => item.double || item.bracket);
	const finished = (before: string, latex: string, after: string, following: number): Block => {
		if (!after || !onlyPunctuation(after)) return { before, latex, after, following };
		// A full stop or comma after the formula belongs to it; alone on the next line it would look lost.
		const ascii = [...after].map(c => ({ '，': ',', '。': '.', '；': ';', '：': ':', '、': ',' })[c] ?? c).join('');
		return { before, latex: `${latex}\\text{${ascii}}`, after: '', following };
	};
	if (span && (pending < 0 || span.start < pending)) {
		const before = line.slice(0, span.start), after = line.slice(span.end).trim();
		if (quote || heading || BARE_MARK.test(before) || !(span.bracket || (blank(before) && onlyPunctuation(after)))) return null;
		return finished(before, line.slice(span.start + 2, span.end - 2), after, 0);
	}
	if (pending < 0 || (line[pending + 1] !== '$' && line[pending + 1] !== '[')) return null;
	const before = line.slice(0, pending), bracket = line[pending] === '\\';
	const latex = [line.slice(pending + 2)];
	let length = latex[0].length;
	for (let next = at + 1; next < lines.length; next += 1) {
		const rest = quote ? lines[next].replace(/^ *> ?/, '') : lines[next];
		if (isFence(lines[next])) return null;
		const end = closer(rest, 0, bracket ? ']' : '$');
		if (end < 0) {
			length += rest.length;
			if (length > LIMIT) return null;
			latex.push(rest);
			continue;
		}
		latex.push(rest.slice(0, end));
		if (latex.every(blank)) return null;
		const after = rest.slice(end + 2).trim(), following = next - at;
		if (quote || heading || BARE_MARK.test(before)) {
			return { before: `${before}${bracket ? '\\[' : '$$'}${latex.join(' ')}${bracket ? '\\]' : '$$'}${after}`, after: '', following };
		}
		return finished(before, latex.join('\n'), after, following);
	}
	return null;
}

const LIST_ITEM = /^(\s*(?:(?:[-*+]|\d+[.)])[ \t]+)+)/;
/** Where text that belongs with this line starts. */
const indentOf = (line: string) => ' '.repeat((LIST_ITEM.exec(line) ?? /^(\s*)/.exec(line)!)[1].replace(/\t/g, '    ').length);

/** Markdown in which every formula is written the way the renderer reads it. */
export function normalizeMath(text: string): string {
	if (!mayContain(text)) return text;
	const lines = text.split('\n'), result: string[] = [];
	let paragraph: string[] = [], list = false;
	// `\( \)` may run over a line break, so a paragraph is read as one.
	const flush = () => { if (paragraph.length) result.push(inline(paragraph.join('\n'))); paragraph = []; };
	for (let at = 0; at < lines.length; at += 1) {
		const line = lines[at], fence = FENCE.exec(line)?.[1];
		if (fence) {
			flush();
			result.push(line);
			const close = new RegExp(`^[ \\t]*(?:>[ \\t]?)*[ \\t]*\\${fence[0]}{${fence.length},}[ \\t]*$`);
			while (at + 1 < lines.length) { at += 1; result.push(lines[at]); if (close.test(lines[at])) break; }
			continue;
		}
		if (blank(line)) { flush(); result.push(line); continue; }
		if (LIST_ITEM.test(line)) list = true; else if (!/^\s/.test(line)) list = false;
		// Indented code.
		if (!list && !paragraph.length && /^(?: {4}|\t)/.test(line)) { result.push(line); continue; }
		if (line.trimStart().startsWith('|')) { flush(); result.push(inline(line, true)); continue; }
		const block = blockAt(lines, at);
		if (!block) { paragraph.push(line); continue; }
		at += block.following;
		if (block.latex === undefined) { paragraph.push(block.before); continue; }
		const indent = indentOf(line);
		if (!blank(block.before)) paragraph.push(block.before);
		flush();
		result.push(`${indent}$$`, ...block.latex.split('\n').filter(part => !blank(part)).map(part => indent + part.trim()), `${indent}$$`);
		// What follows on the same line may hold another formula.
		if (block.after) { lines[at] = indent + block.after; at -= 1; }
	}
	flush();
	return result.join('\n');
}

/** Where a formula begins that is still being written at the end; -1 when there is none. It is held back until complete, so its source never shows. */
export function pendingMath(text: string): number {
	if (!text.includes('$') && !text.includes('\\')) return -1;
	const lines = text.split('\n'), starts: number[] = [];
	let offset = 0;
	for (const line of lines) { starts.push(offset); offset += line.length + 1; }
	let paragraph = 0, fence: RegExp | null = null;
	for (let at = 0; at < lines.length; at += 1) {
		const line = lines[at];
		if (fence) { if (fence.test(line)) fence = null; paragraph = at + 1; continue; }
		const mark = FENCE.exec(line)?.[1];
		if (mark) { fence = new RegExp(`^[ \\t]*(?:>[ \\t]?)*[ \\t]*\\${mark[0]}{${mark.length},}[ \\t]*$`); paragraph = at + 1; continue; }
		if (blank(line)) { paragraph = at + 1; continue; }
		if (line.trimStart().startsWith('|') || !(line.includes('$') || line.includes('\\'))) continue;
		const last = at === lines.length - 1, { spans, pending } = scan(line, last ? 'open' : 'line');
		// A comma or full stop that comes next belongs to the formula, so it waits for one more character.
		const final = spans.at(-1);
		if (last && final && (final.bracket || final.double) && final.end === line.length) return starts[at] + final.start;
		if (pending < 0 || (line[pending + 1] !== '$' && line[pending + 1] !== '[')) continue;
		const kind = line[pending] === '\\' ? ']' : '$';
		let length = line.length - pending, next = at + 1, closed = false;
		for (; next < lines.length && !isFence(lines[next]) && length <= LIMIT; next += 1) {
			const end = closer(lines[next], 0, kind);
			if (end >= 0) {
				if (next === lines.length - 1 && end + 2 === lines[next].length) return starts[at] + pending;
				closed = true;
				break;
			}
			length += lines[next].length + 1;
		}
		if (closed) { at = next; paragraph = at + 1; continue; }
		if (next === lines.length && length <= LIMIT) return starts[at] + pending;
	}
	if (fence || paragraph >= lines.length || lines.at(-1)!.trimStart().startsWith('|')) return -1;
	const { pending } = scan(text.slice(starts[paragraph]), 'open');
	return pending < 0 ? -1 : starts[paragraph] + pending;
}

/** The part of a text still being written that can be shown. */
export function withoutPendingMath(text: string): string {
	const at = pendingMath(text);
	return at < 0 ? text : text.slice(0, at);
}
