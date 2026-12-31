// The picture above the words: one flock of dots that is always the same dots. From page to page they fly from one shape into
// the next. ios/Covey/ReminderDots.swift draws the same shapes; change both.
export type DotShape = 'wave' | 'globe' | 'apart' | 'closed' | 'pause' | 'face' | 'done';
export const DOTS = 260;
export const FLIGHT = 1.5;
type Dot = { x: number; y: number; size: number; ink: number };
const TAU = Math.PI * 2, GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** The same for every start, so that a dot keeps its way. */
const chance = (i: number, salt: number) => { const v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453; return v - Math.floor(v); };
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Where dot `i` is in a shape at `t` seconds. Both axes run from -1 to 1. */
export function place(shape: DotShape, i: number, t: number): Dot {
	const n = DOTS, u = i / (n - 1);
	switch (shape) {
		case 'wave': {
			const row = i % 5, x = -1.25 + 2.5 * Math.floor(i / 5) / (n / 5 - 1);
			const y = (row - 2) * .13 + Math.sin(x * 2.7 + t * .8 + row * .42) * .24 * Math.cos(x * .9);
			return { x, y, size: 1.15 + .5 * Math.sin(x * 2 + t * .6 + row), ink: (1 - Math.abs(x) / 1.3) * (.95 - Math.abs(row - 2) * .22) };
		}
		case 'globe': {
			const y = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - y * y), a = i * GOLDEN + t * .28;
			const px = Math.cos(a) * r, pz = Math.sin(a) * r, tilt = .36;
			const z = pz * Math.cos(tilt) + y * Math.sin(tilt);
			return { x: px * .84, y: (y * Math.cos(tilt) - pz * Math.sin(tilt)) * .84, size: .8 + 1.35 * (z + 1) / 2, ink: .12 + .85 * clamp((z + .5) / 1.5) };
		}
		case 'apart': {
			// Two places, and a way between them that breaks off in the middle.
			if (i % 5 < 3) {
				const j = Math.floor(i / 5) * 3 + i % 5, left = j % 2 === 0, k = Math.floor(j / 2), inner = k < 26;
				const a = TAU * (inner ? k / 26 : (k - 26) / 52) + t * (left ? .2 : -.2), ring = inner ? .15 : .29;
				return { x: (left ? -.76 : .76) + Math.cos(a) * ring, y: .16 + Math.sin(a) * ring, size: 1.35, ink: left ? .42 : .95 };
			}
			const way = (chance(i, 1) + t * .06) % 1, a = Math.PI * (1 - way);
			return { x: Math.cos(a) * .76, y: -.08 - Math.sin(a) * .5, size: 1.2, ink: .8 * clamp((Math.abs(way - .5) - .07) * 6) * clamp(way * 9) * clamp((1 - way) * 9) };
		}
		case 'closed': {
			const breath = 1 + Math.sin(t * 1.1) * .012;
			if (i < 191) { const a = TAU * (Math.floor(i / 3) + (i % 3) / 2) / 64 + t * .1, r = (.72 + (i % 3) * .055) * breath; return { x: Math.cos(a) * r, y: Math.sin(a) * r, size: 1.35, ink: .9 - (i % 3) * .2 }; }
			const k = i - 191, across = 23;
			return { x: (Math.floor(k / 3) / (across - 1) - .5) * .8, y: (k % 3 - 1) * .062, size: 1.4, ink: .95 };
		}
		case 'pause': {
			const left = i % 2 === 0, k = Math.floor(i / 2), column = k % 5, row = Math.floor(k / 5) / 25;
			const edge = Math.abs(column - 2) === 2 ? .92 : 1;
			return { x: (left ? -.31 : .31) + (column - 2) * .066, y: (row - .5) * 1.36 * edge, size: 1.35 + .25 * Math.sin(t * 1.4 - row * 4), ink: .55 + .4 * (.5 + .5 * Math.sin(t * 1.4 - row * 4)) };
		}
		case 'face': {
			// The corners of a viewfinder and the outline of nobody in particular.
			if (i < 96) {
				const corner = i % 4, k = Math.floor(i / 4) / 23, right = corner % 2 ? 1 : -1, low = corner > 1 ? 1 : -1;
				const along = k < .5 ? [.78 - .3 * (1 - k * 2), .86] : [.78, .86 - .3 * (k * 2 - 1)];
				return { x: along[0] * right, y: along[1] * low, size: 1.4, ink: .95 };
			}
			const k = (i - 96) / (n - 96), a = TAU * k * 2 + t * .12, inner = i % 2 ? .055 : 0;
			return { x: Math.cos(a) * (.42 - inner), y: Math.sin(a) * (.56 - inner) - .02, size: 1.2, ink: .38 + .34 * (.5 + .5 * Math.sin(a * 2 - t * 1.6)) };
		}
		case 'done': {
			const width = (i % 4 - 1.5) * .05, k = u * 1.5;
			const [x, y] = k < .5 ? [-.56 + k * .72, .02 + k * .8] : [-.2 + (k - .5) * .82, .42 - (k - .5) * .9];
			return { x: x + width * .7, y: y + (k < .5 ? -width : width) * .7, size: 1.45, ink: .95 };
		}
	}
}

const ease = (k: number) => k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;

/** Dots on their way from where they were to a shape. Changing the shape in flight goes on from where they are. */
export class Flight {
	private from: Dot[] | null = null;
	private began = 0;
	private at: Dot[] = [];
	private shape: DotShape;
	constructor(shape: DotShape) { this.shape = shape; }
	go(shape: DotShape, now: number) {
		if (shape === this.shape) return;
		this.from = this.at.length ? this.at : null;
		this.shape = shape; this.began = now;
	}
	/** `now` in seconds. Still pictures pass `settled`. */
	dots(now: number, settled = false): Dot[] {
		const since = now - this.began, from = settled ? null : this.from;
		if (from && since > FLIGHT + .5) this.from = null;
		return this.at = Array.from({ length: DOTS }, (_, i) => {
			const to = place(this.shape, i, settled ? 0 : now), a = from?.[i];
			if (!a) return to;
			const k = ease(clamp((since - chance(i, 2) * .5) / FLIGHT)), lift = Math.sin(Math.PI * k), turn = (chance(i, 3) - .5) * 2;
			const dx = to.x - a.x, dy = to.y - a.y;
			return { x: a.x + dx * k - dy * lift * .28 * turn, y: a.y + dy * k + dx * lift * .28 * turn - lift * .1, size: a.size + (to.size - a.size) * k, ink: a.ink + (to.ink - a.ink) * k };
		});
	}
}
