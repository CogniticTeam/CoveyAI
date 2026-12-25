// Text matching shared by conversation search (core) and the desktop UI
// (find in conversation, result highlighting), so both agree on what matches.
//
// Rules:
// - Unicode NFKC, so full-width ＡＢＣ／１２３ and half-width katakana match
//   their usual forms; then lower case, so case never matters.
// - Any run of whitespace (spaces, tabs, new lines, ideographic space) counts
//   as one space.
// - The query is split on whitespace into terms; every term must match (AND).
//   Chinese and Japanese need no spaces: a term matches as a substring.

const SPACE = /\s/u;

function foldChar(char) {
	return char.normalize('NFKC').toLowerCase();
}

const ASCII_PLAIN = /^[\x20-\x7e]*$/;

/**
 * Normalised form used for matching. Folds one character at a time (the same
 * way normalizeWithMap does), so match positions map back to the original.
 */
export function normalizeSearchText(text) {
	const source = String(text ?? '');
	if (ASCII_PLAIN.test(source)) return source.toLowerCase().replace(/ +/g, ' ');
	let out = '';
	let lastWasSpace = false;
	for (const char of source) {
		if (SPACE.test(char)) {
			if (!lastWasSpace) out += ' ';
			lastWasSpace = true;
			continue;
		}
		lastWasSpace = false;
		out += char.charCodeAt(0) < 0x80 ? char.toLowerCase() : foldChar(char);
	}
	return out;
}

/** The query's distinct terms, normalised, longest first. */
export function searchTerms(query) {
	const terms = normalizeSearchText(query).split(' ').filter(Boolean);
	return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

/** Whether normalised text contains every term. */
export function matchesAllTerms(normalizedText, terms) {
	return terms.length > 0 && terms.every(term => normalizedText.includes(term));
}

/**
 * Normalised text plus, for each of its UTF-16 units, the index in `text`
 * where the character it came from starts and ends. Lets a match found in
 * the normalised text be highlighted in the original.
 */
export function normalizeWithMap(text) {
	const source = String(text ?? '');
	let norm = '';
	const start = [];
	const end = [];
	let index = 0;
	let lastWasSpace = false;
	for (const char of source) {
		const from = index;
		index += char.length;
		if (SPACE.test(char)) {
			if (lastWasSpace) { end[end.length - 1] = index; continue; }
			lastWasSpace = true;
			norm += ' ';
			start.push(from);
			end.push(index);
			continue;
		}
		lastWasSpace = false;
		const folded = foldChar(char);
		for (let i = 0; i < folded.length; i++) { start.push(from); end.push(index); }
		norm += folded;
	}
	return { norm, start, end };
}

/**
 * Every occurrence of every term in `text`, as [start, end) ranges of the
 * original string, sorted and merged.
 */
export function findMatchRanges(text, terms) {
	if (!text || !terms?.length) return [];
	const { norm, start, end } = normalizeWithMap(text);
	const ranges = [];
	for (const term of terms) {
		if (!term) continue;
		let at = norm.indexOf(term);
		while (at !== -1) {
			ranges.push([start[at], end[at + term.length - 1]]);
			at = norm.indexOf(term, at + term.length);
		}
	}
	ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	const merged = [];
	for (const range of ranges) {
		const last = merged[merged.length - 1];
		if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
		else merged.push([...range]);
	}
	return merged;
}

/**
 * A short excerpt around the first match, whitespace collapsed, with
 * ellipses where it was cut. Returns '' when nothing matches.
 */
export function matchSnippet(text, terms, { before = 36, length = 140 } = {}) {
	const source = String(text ?? '');
	const ranges = findMatchRanges(source, terms);
	if (!ranges.length) return '';
	const chars = [...source];
	// Work in code points so a cut never splits a surrogate pair.
	let offset = 0;
	let first = 0;
	for (let i = 0; i < chars.length; i++) {
		if (offset >= ranges[0][0]) { first = i; break; }
		offset += chars[i].length;
	}
	const from = Math.max(0, first - before);
	const to = Math.min(chars.length, from + length);
	const body = chars.slice(from, to).join('').replace(/\s+/gu, ' ').trim();
	return `${from > 0 ? '…' : ''}${body}${to < chars.length ? '…' : ''}`;
}
