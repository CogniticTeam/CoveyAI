// Where every picture of the image page stands: large ones two columns wide among small ones, with no ragged gaps.
// Positions come from the pictures' own proportions, so nothing moves when a file arrives, and only what is near the
// window has to be drawn.

export type CollageInput = { /** Height ÷ width. */ ratio: number; /** Should stand out when there is room for it. */ large?: boolean };
export type CollageItem = { x: number; y: number; width: number; height: number; column: number; span: 1 | 2 };
export type CollageLayout = { columns: number; columnWidth: number; items: CollageItem[]; height: number };

export const COLLAGE_GAP = 12;
const COLUMN_TARGET = 212;
/** A picture may lose this share of its height or width at most, half of it on either side, to close a gap. */
export const MAX_TRIM = 0.1;
/** Only the last few pictures of a column give way, so what is on screen does not move when more are loaded below. */
const GIVING_WAY = 4;
/** A landscape picture in one narrow column would be a strip. */
const LANDSCAPE = 0.7, TALL = 1.6;

export function columnCount(width: number, gap = COLLAGE_GAP) {
	// Three at least where they fit: large and small need room beside each other.
	// On very wide windows the pictures grow instead of getting more.
	return Math.min(7, Math.max(width >= 440 ? 3 : 2, Math.round((width + gap) / (COLUMN_TARGET + gap))));
}

type Placed = CollageItem & { index: number };
type Column = { bottom: number; /** Pictures since the last wide one, which may still change their height a little. */ free: Placed[] };
type Skyline = { columns: Column[]; owed: boolean; side: number };
type Grid = { count: number; columnWidth: number; gap: number };

const heightOf = (column: Column) => column.free.reduce((sum, item) => sum + item.height, 0);

/** Makes the free pictures of a column a little longer or shorter so that it ends at `bottom`. */
function stretch(column: Column, bottom: number, gap: number) {
	const height = heightOf(column), by = bottom - column.bottom;
	if (!height || !by) return;
	let top = column.free[0].y;
	for (const item of column.free) { item.y = top; item.height *= 1 + by / height; top += item.height + gap; }
	column.bottom = top;
}

/** Brings two columns to one height, the shorter one growing and the longer one shrinking. */
function level(a: Column, b: Column, gap: number): boolean {
	const [short, long] = a.bottom <= b.bottom ? [a, b] : [b, a], apart = long.bottom - short.bottom;
	const more = heightOf(short) * MAX_TRIM, less = heightOf(long) * MAX_TRIM;
	if (apart > more + less) return false;
	if (apart > 0) {
		const line = short.bottom + apart * more / (more + less);
		stretch(short, line, gap);
		stretch(long, line, gap);
	}
	return true;
}

const wantsRoom = (picture: CollageInput) => !!picture.large || clampRatio(picture.ratio) <= LANDSCAPE;

/** Places one picture under those already there. */
function put(picture: CollageInput, index: number, large: boolean, sky: Skyline, { count, columnWidth, gap }: Grid): Placed {
	const { columns } = sky, ratio = clampRatio(picture.ratio), wide = columnWidth * 2 + gap, x = (column: number) => column * (columnWidth + gap);
	if ((large || sky.owed) && ratio < TALL && (ratio <= LANDSCAPE || count > 2)) {
		// The pair that stands highest; equal ones take turns between the left and the right half.
		const pairs = columns.slice(1).map((_, left) => ({ left, top: Math.max(columns[left].bottom, columns[left + 1].bottom) }))
			.sort((a, b) => Math.abs(a.top - b.top) > 1 ? a.top - b.top : sky.side ? b.left - a.left : a.left - b.left);
		const lowest = Math.min(...columns.map(column => column.bottom));
		for (const { left, top } of pairs) {
			// Never far below the shortest column: the order one reads in should stay close to the real one.
			if (top - lowest > wide) break;
			if (!level(columns[left], columns[left + 1], gap)) continue;
			const item: Placed = { index, x: x(left), y: columns[left].bottom, width: wide, height: wide * ratio, column: left, span: 2 };
			for (const column of [columns[left], columns[left + 1]]) { column.bottom = item.y + item.height + gap; column.free = []; }
			sky.owed = false;
			sky.side = 1 - sky.side;
			return item;
		}
		sky.owed = true;
	}
	let column = 0;
	for (let other = 1; other < count; other++) if (columns[other].bottom < columns[column].bottom - 0.5) column = other;
	const target = columns[column], item: Placed = { index, x: x(column), y: target.bottom, width: columnWidth, height: columnWidth * ratio, column, span: 1 };
	target.bottom += item.height + gap;
	target.free.push(item);
	if (target.free.length > GIVING_WAY) target.free.shift();
	return item;
}

const copy = (sky: Skyline): Skyline => ({ ...sky, columns: sky.columns.map(column => ({ bottom: column.bottom, free: column.free.map(item => ({ ...item })) })) });

/** Where all columns can end together, and the largest share a picture has to give for it. */
function commonLine(columns: Column[], trim: number): { line: number; share: number } | null {
	const reach = columns.map(column => ({ bottom: column.bottom, height: heightOf(column) }));
	const low = Math.max(...reach.map(({ bottom, height }) => bottom - height * trim)), high = Math.min(...reach.map(({ bottom, height }) => bottom + height * trim));
	if (low > high + 0.5) return null;
	const middle = reach.reduce((sum, column) => sum + column.bottom, 0) / reach.length, line = Math.min(high, Math.max(low, middle));
	return { line, share: Math.max(...reach.map(({ bottom, height }) => (height ? Math.abs(line - bottom) / height : 0))) };
}

/** Arrangements of the end that are followed at the same time, and how far a picture may come before its turn. */
const KEPT = 60, AHEAD = 5;
/** What arrangements may cost, as shares of trimming: large pictures among small ones are the point of the page. */
const COST = { ahead: 0.004, turned: 0.03, lost: 0.06, row: 0.06 };

type Attempt = { sky: Skyline; /** Placed in this attempt, with those above that may still give way. */ items: Placed[]; left: number[]; changes: number };

/**
 * Arranges the pictures from `from` on so that the page ends on one straight line: a few may swap places or sizes, and
 * closing rows of equal height may follow. Of all arrangements tried, the one that trims and changes least is kept.
 * The same pictures always end up in the same places. `faithful` says how much staying close to the usual arrangement
 * counts while searching.
 */
function finish(pictures: readonly CollageInput[], from: number, start: Skyline, width: number, grid: Grid, faithful: number): Placed[] | null {
	const total = pictures.length, { count, columnWidth, gap } = grid, most = Math.min(total - from, count * 3 + 4);
	const snapshot = (sky: Skyline, items: Placed[]) => {
		const next = copy(sky), now = new Map(next.columns.flatMap(column => column.free.map(item => [item.index, item])));
		return { sky: next, items: items.map(item => now.get(item.index) ?? { ...item }) };
	};
	let best: { cost: number; line: number; rows: Rows; attempt: Attempt } | null = null;
	const consider = (attempt: Attempt) => {
		const rest = attempt.left.length;
		if (rest > most) return;
		const end = commonLine(attempt.sky.columns, MAX_TRIM * 1.5), rows = end && evenRows(attempt.left.map(index => pictures[index]), width, columnWidth, gap, rest === total);
		if (!rows) return;
		// Rows only as far as they are needed: they are the plainer arrangement. Trimming beyond the usual is the last resort.
		const cost = end.share + (end.share > MAX_TRIM ? 0.2 : 0) + rows.length * COST.row + attempt.left.filter(index => wantsRoom(pictures[index])).length * COST.lost + attempt.changes + (rest === total ? 0.3 : 0);
		if (!best || cost < best.cost) best = { cost, line: end.line, rows, attempt };
	};
	const first = copy(start);
	let attempts: Attempt[] = [{ sky: first, items: first.columns.flatMap(column => column.free), left: Array.from({ length: total - from }, (_, index) => from + index), changes: 0 }];
	attempts.forEach(consider);
	const enough = () => !!best && (best as { cost: number }).cost < 0.025;
	for (let step = from; step < total && !enough(); step++) {
		const next: { attempt: Attempt; spread: number }[] = [];
		for (const attempt of attempts) for (let ahead = 0; ahead < Math.min(AHEAD, attempt.left.length); ahead++) for (const turned of [false, true]) {
			const index = attempt.left[ahead], { sky, items } = snapshot(attempt.sky, attempt.items);
			items.push(put(pictures[index], index, wantsRoom(pictures[index]) !== turned, sky, grid));
			const bottoms = sky.columns.map(column => column.bottom), changes = attempt.changes + ahead * COST.ahead + (turned ? wantsRoom(pictures[index]) ? COST.lost : COST.turned : 0);
			next.push({ attempt: { sky, items, left: attempt.left.filter(other => other !== index), changes }, spread: (Math.max(...bottoms) - Math.min(...bottoms)) / columnWidth + changes * faithful });
		}
		next.sort((a, b) => a.spread - b.spread);
		// Attempts that look the same from below are one; some uneven ones stay, because they may still come out even.
		const seen = new Set<string>(), different = next.filter(({ attempt }) => {
			const shape = attempt.sky.columns.map(column => Math.round(column.bottom / 6)).join() + '|' + attempt.left.join();
			return !seen.has(shape) && !!seen.add(shape);
		});
		const even = Math.ceil(KEPT * 0.7), every = Math.max(1, Math.floor((different.length - even) / (KEPT - even)));
		attempts = different.filter((_, index) => index < even || (index - even) % every === 0).slice(0, KEPT + 10).map(entry => entry.attempt);
		attempts.forEach(consider);
	}
	const found = best as { line: number; rows: Rows; attempt: Attempt } | null;
	if (!found) return null;
	const { line, rows, attempt } = found, { sky, items } = snapshot(attempt.sky, attempt.items);
	sky.columns.forEach(column => stretch(column, line, gap));
	const placed = new Map(items.map(item => [item.index, item]));
	let at = 0, top = line;
	for (const { size, height } of rows) {
		let left = 0;
		for (const index of attempt.left.slice(at, at + size)) {
			const own = height / clampRatio(pictures[index].ratio);
			placed.set(index, { index, x: left, y: top, width: own, height, column: Math.min(count - 1, Math.floor((left + 1) / (columnWidth + gap))), span: 1 });
			left += own + gap;
		}
		at += size;
		top += height + gap;
	}
	return [...placed.values()];
}

/** `ends`: these are all the pictures there are, so the last ones finish on one straight line. */
export function layoutCollage(pictures: readonly CollageInput[], width: number, { gap = COLLAGE_GAP, ends = false } = {}): CollageLayout {
	const count = columnCount(width, gap), columnWidth = Math.max(0, (width - gap * (count - 1)) / count), grid = { count, columnWidth, gap };
	const sky: Skyline = { columns: Array.from({ length: count }, () => ({ bottom: 0, free: [] })), owed: false, side: 0 }, placed: Placed[] = [];
	const from = ends && columnWidth ? Math.max(0, pictures.length - count * 3 - 8) : pictures.length;
	pictures.slice(0, from).forEach((picture, index) => placed.push(put(picture, index, wantsRoom(picture), sky, grid)));
	if (from < pictures.length) {
		const end = finish(pictures, from, sky, width, grid, 3) ?? finish(pictures, from, sky, width, grid, 0.3) ?? finish(pictures, from, sky, width, grid, 0);
		if (end) for (const item of end) placed[item.index] = item;
		else pictures.slice(from).forEach((picture, index) => placed.push(put(picture, from + index, wantsRoom(picture), sky, grid)));
	}
	// Whole pixels, taken from the edges so neighbours still meet.
	const items = placed.map(({ x, y, width: across, height, column, span }): CollageItem => {
		const left = Math.round(x), top = Math.round(y);
		return { x: left, y: top, width: Math.round(x + across) - left, height: Math.round(y + height) - top, column, span };
	});
	return { columns: count, columnWidth, items, height: items.reduce((most, item) => Math.max(most, item.y + item.height), 0) };
}

type Rows = { size: number; height: number }[];

/** Up to four rows of uncut pictures that each fill the width at one height, about as high as the pictures around them. */
function evenRows(pictures: readonly CollageInput[], width: number, columnWidth: number, gap: number, all: boolean): Rows | null {
	if (!pictures.length) return [];
	const shares = pictures.map(picture => 1 / clampRatio(picture.ratio)), sum = shares.reduce((whole, share) => whole + share, 0);
	const full = (from: number, to: number) => (width - gap * (to - from - 1)) / shares.slice(from, to).reduce((whole, share) => whole + share, 0);
	let best: { rows: Rows; off: number } | null = null;
	for (let count = 1; count <= Math.min(4, pictures.length); count++) {
		const rows: Rows = [];
		let from = 0, seen = 0;
		for (let index = 0; index < pictures.length; index++) {
			seen += shares[index];
			if (index < pictures.length - 1 && seen < sum * (rows.length + 1) / count - shares[index + 1] / 2) continue;
			rows.push({ size: index + 1 - from, height: full(from, index + 1) });
			from = index + 1;
		}
		const off = Math.max(...rows.map(row => Math.abs(Math.log(row.height / (columnWidth * 1.2)))));
		if (!best || off < best.off) best = { rows, off };
	}
	// A few pictures alone on the page cannot fill the width: side by side at one height, and the rest of the line stays free.
	if (all && full(0, pictures.length) > columnWidth * 2) return [{ size: pictures.length, height: columnWidth * 1.6 }];
	return best && best.off < Math.log(1.7) ? best.rows : null;
}

/** Very long pictures are shown in part, so one of them cannot fill the page. */
export const clampRatio = (ratio: number) => (Number.isFinite(ratio) && ratio > 0 ? Math.min(2.4, Math.max(0.4, ratio)) : 1);

/** About every fourth picture, always the same ones: a new picture at the top does not resize those below it. */
export function standsOut(key: string): boolean {
	let hash = 7;
	for (const char of key) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
	return (hash ^ hash >>> 13) % 4 === 0;
}

/** Indexes of the pictures between `top` and `bottom`. */
export function visibleItems(layout: CollageLayout, top: number, bottom: number): number[] {
	const visible: number[] = [];
	layout.items.forEach((item, index) => { if (item.y + item.height >= top && item.y <= bottom) visible.push(index); });
	return visible;
}

export type MoveKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/** The picture an arrow key leads to: the nearest one on that side that lies next to the current one. */
export function moveInCollage(layout: CollageLayout, from: number, key: MoveKey): number {
	const { items } = layout, current = items[from];
	if (!current) return 0;
	if (key === 'Home') return 0;
	if (key === 'End') return items.length - 1;
	const vertical = key === 'ArrowUp' || key === 'ArrowDown', forward = key === 'ArrowDown' || key === 'ArrowRight';
	const along = (item: CollageItem) => (vertical ? [item.y, item.y + item.height] : [item.x, item.x + item.width]);
	const across = (item: CollageItem) => (vertical ? [item.x, item.x + item.width] : [item.y, item.y + item.height]);
	const [start, end] = along(current), [low, high] = across(current);
	let best = from, score = Infinity;
	items.forEach((item, index) => {
		const [first, last] = along(item), [a, b] = across(item);
		const away = forward ? first - end : start - last, shared = Math.min(high, b) - Math.max(low, a);
		if (index === from || away < 0 || shared <= 0) return;
		const value = away * 4 + Math.abs((a + b) / 2 - (low + high) / 2);
		if (value < score) { best = index; score = value; }
	});
	return best;
}

/** "3:4" → 4/3. Anything else, "auto" included, has no proportions of its own. */
export function ratioOf(aspect: string | undefined): number | null {
	const match = /^(\d+):(\d+)$/.exec(aspect ?? '');
	return match && Number(match[1]) && Number(match[2]) ? Number(match[2]) / Number(match[1]) : null;
}

/** Search as people type it: case, full-width letters and spaces make no difference; every word has to be there. */
export function matchesSearch(query: string, ...texts: (string | null | undefined)[]): boolean {
	const plain = (text: string) => text.normalize('NFKC').toLowerCase();
	const words = plain(query).split(/\s+/).filter(Boolean), text = plain(texts.filter(Boolean).join('\n'));
	return words.every(word => text.includes(word));
}
