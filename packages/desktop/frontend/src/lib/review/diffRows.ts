/** Turns one file's hunks into rows, and finds the row a comment belongs to after the file has changed. */

export interface DiffRow {
	kind: 'hunk' | 'same' | 'add' | 'del';
	/** The line without its diff marker; for a hunk, the code Git names after the second `@@`. */
	text: string;
	/** Line numbers, 1-based. An added line has no old one, a removed line has no new one. */
	old?: number;
	new?: number;
	/** Hunks only: unchanged lines left out above it. */
	skipped?: number;
	/** Line of the patch this row came from. */
	at: number;
}

/** Which version of the file a line number counts in: removed lines only exist in the old one. */
export type DiffSide = 'new' | 'old';

export interface LineAnchor {
	path: string;
	side: DiffSide;
	line: number;
	text: string;
	/** Neighbouring lines of the same version, nearest first. */
	before: string[];
	after: string[];
}

const CONTEXT = 3;

export function parsePatch(patch: string): DiffRow[] {
	const rows: DiffRow[] = [];
	if (!patch) return rows;
	let oldLine = 0, newLine = 0;
	patch.split('\n').forEach((line, at) => {
		const marker = line[0];
		if (marker === '@') {
			const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
			if (!match) return;
			// A side without lines names the line before it, so its first number is one too low.
			const nextOld = Number(match[1]) + (match[2] === '0' ? 1 : 0);
			const nextNew = Number(match[3]) + (match[4] === '0' ? 1 : 0);
			rows.push({ kind: 'hunk', text: match[5].trim(), skipped: Math.max(0, nextNew - Math.max(newLine, 1)), at });
			oldLine = nextOld;
			newLine = nextNew;
			return;
		}
		if (!rows.length || marker === '\\') return;
		const text = line.slice(1).replace(/\r$/, '');
		if (marker === '+') rows.push({ kind: 'add', text, new: newLine++, at });
		else if (marker === '-') rows.push({ kind: 'del', text, old: oldLine++, at });
		else rows.push({ kind: 'same', text, old: oldLine++, new: newLine++, at });
	});
	return rows;
}

const numberOn = (row: DiffRow | undefined, side: DiffSide) => (side === 'old' ? row?.old : row?.new);

/** Up to three lines next to `index` in the same version of the file, nearest first. */
function neighbours(rows: DiffRow[], index: number, side: DiffSide, step: 1 | -1): string[] {
	const found: string[] = [];
	let expected = (numberOn(rows[index], side) ?? 0) + step;
	for (let i = index + step; i >= 0 && i < rows.length && found.length < CONTEXT; i += step) {
		const line = numberOn(rows[i], side);
		if (line === undefined) {
			if (rows[i].kind === 'hunk') break;
			continue;
		}
		if (line !== expected) break;
		found.push(rows[i].text);
		expected += step;
	}
	return found;
}

export function anchorAt(rows: DiffRow[], index: number, path: string): LineAnchor {
	const row = rows[index];
	const side: DiffSide = row.kind === 'del' ? 'old' : 'new';
	return {
		path, side, line: numberOn(row, side)!, text: row.text,
		before: neighbours(rows, index, side, -1),
		after: neighbours(rows, index, side, 1),
	};
}

const agreeing = (a: string[], b: string[]) => a.reduce((sum, text, i) => sum + Number(b[i] === text), 0);

/**
 * The row an anchor points at now, or -1 when its line is gone or was rewritten.
 *
 * The line itself must be the same. Where it sits is judged by its neighbours, so a `}` is not taken for
 * another `}`; a line that occurs once and says something is accepted even when everything around it changed.
 */
export function locateAnchor(rows: DiffRow[], anchor: LineAnchor): number {
	const known = anchor.before.length + anchor.after.length;
	let best = -1, bestScore = -1, bestDistance = Infinity, matches = 0;
	for (let i = 0; i < rows.length; i += 1) {
		const row = rows[i];
		if (row.text !== anchor.text || row.kind === 'hunk' || (row.kind === 'del') !== (anchor.side === 'old')) continue;
		matches += 1;
		const score = agreeing(anchor.before, neighbours(rows, i, anchor.side, -1)) + agreeing(anchor.after, neighbours(rows, i, anchor.side, 1));
		const distance = Math.abs(numberOn(row, anchor.side)! - anchor.line);
		if (score > bestScore || (score === bestScore && distance < bestDistance)) {
			best = i;
			bestScore = score;
			bestDistance = distance;
		}
	}
	if (best < 0) return -1;
	const surrounded = known === 0 ? bestDistance === 0 : bestScore >= Math.max(1, known / 3);
	return surrounded || (matches === 1 && anchor.text.trim().length > 3) ? best : -1;
}

/** Columns the longest row needs. Han, kana and full-width characters take two. */
export function widestRow(rows: DiffRow[], limit: number): number {
	let widest = 0;
	for (const { text } of rows) {
		let columns = 0;
		for (let i = 0; i < text.length && columns < limit; i += 1) {
			const code = text.charCodeAt(i);
			columns += code === 9 ? 4 : code >= 0x2e80 ? 2 : 1;
		}
		if (columns > widest) widest = columns;
	}
	return widest;
}

export function splitPath(path: string) {
	const cut = path.lastIndexOf('/');
	return { name: path.slice(cut + 1) || path, dir: cut > 0 ? path.slice(0, cut) : '' };
}

export interface RecordedFile {
	path: string;
	patch: string;
	added: number;
	removed: number;
	created: boolean;
}

/** Splits the diffs a reply recorded, several files after another, into one entry per file. */
export function splitRecorded(diff: string): RecordedFile[] {
	return diff.split(/^(?=--- )/m).flatMap(part => {
		const names = /^--- (.*)\n\+\+\+ (.*)$/m.exec(part);
		const start = part.search(/^@@ /m);
		if (!names || start < 0) return [];
		const patch = part.slice(start).trimEnd();
		const created = names[1] === '/dev/null';
		const path = names[2] === '/dev/null' ? names[1].replace(/^a\//, '') : names[2].replace(/^b\//, '');
		const rows = parsePatch(patch);
		return [{ path, patch, created, added: rows.filter(row => row.kind === 'add').length, removed: rows.filter(row => row.kind === 'del').length }];
	});
}
