// Where each bird goes in each formation beside the sign-in form. The page says "think it, get it done", and so do the
// birds: they climb together, settle into an idea, a conversation, a finished task and the Covey mark, and fly on.
// Solid shapes are formulas. Flat ones are small drawings: they are painted on a hidden canvas and the birds take places
// on the painted parts. (How it is done is from the website's flock.)
/** How a formation moves (see place() in engine.ts). */
const moves = { hold: 1, sway: 8, rise: 12 } as const;
type Move = keyof typeof moves;
type Point = [number, number, number];
type Random = () => number;
type Solid = { move: Move; size: number; light: number; point: (random: Random) => Point };
type Flat = { move?: Move; /** World height of the 100-unit drawing. */ height: number; width?: number; paint: (pen: Pen) => void };

const TAU = Math.PI * 2;
const solids = {
  /** Fills the tall panel from below to above; the climbing and winding is in the engine. */
  rise: { move: 'rise', size: .25, light: 1.05, point: r => {
    // One bird in eight flies on its own, further out.
    if (r() < .12) { const d = 5 + 8 * r(), t = r() * TAU; return [d * Math.cos(t), (r() - .5) * 32, d * Math.sin(t) - 2]; }
    const band = Math.floor(r() * 3), t = band * TAU / 3 + (r() + r() - 1) * .62, d = 2.5 + (r() + r() - 1) * 1.5;
    return [d * Math.cos(t), (r() - .5) * 32, d * Math.sin(t)];
  } },
  /** The Covey mark: a disc with three waves left empty. One bird in five stays outside. */
  mark: { move: 'hold', size: .19, light: .8, point: r => {
    if (r() < .2) return around(r);
    const z = (r() - .5) * .8;
    for (;;) {
      const d = 45 * Math.sqrt(r()), t = r() * TAU, x = d * Math.cos(t), y = d * Math.sin(t), u = .883 * x + .469 * y;
      const v = .469 * x - .883 * y + .168 * u - 4.02 * Math.sin(.108 * u) + 1;
      if (Math.min(Math.abs(v), Math.abs(v - 22), Math.abs(v + 22)) > 4.2) return [x * .108, y * .108, z];
    }
  } },
} satisfies Record<string, Solid>;
/** Birds beside a shape, spread over the tall panel. */
function around(r: Random): Point { const d = 7 + 8 * r(), t = r() * TAU; return [d * Math.cos(t) * .8, d * Math.sin(t) * 1.05, (r() - .5) * 12]; }

class Pen {
  readonly ctx: CanvasRenderingContext2D;
  constructor(ctx: CanvasRenderingContext2D) { this.ctx = ctx; ctx.lineCap = ctx.lineJoin = 'round'; ctx.fillStyle = ctx.strokeStyle = '#fff'; }
  line(width: number, path: string) { this.ctx.lineWidth = width; this.ctx.stroke(new Path2D(path)); return this; }
  fill(path: string) { this.ctx.fill(new Path2D(path)); return this; }
  dot(x: number, y: number, r: number) { this.ctx.beginPath(); this.ctx.arc(x, y, r, 0, TAU); this.ctx.fill(); return this; }
  circle(x: number, y: number, r: number, width: number) { this.ctx.lineWidth = width; this.ctx.beginPath(); this.ctx.arc(x, y, r, 0, TAU); this.ctx.stroke(); return this; }
  box(x: number, y: number, w: number, h: number, r: number, width = 0) { this.ctx.beginPath(); this.ctx.roundRect(x, y, w, h, r); if (width) { this.ctx.lineWidth = width; this.ctx.stroke(); } else this.ctx.fill(); return this; }
  cut(paint: (pen: Pen) => void) { this.ctx.globalCompositeOperation = 'destination-out'; paint(this); this.ctx.globalCompositeOperation = 'source-over'; return this; }
}
const flats = {
  /** Think it. */
  idea: { height: 11.6, width: 84, paint: p => { p.line(6.5, 'M28 62C16 53 11 43 11 33A31 31 0 0 1 73 33C73 43 68 53 56 62Z').line(5.5, 'M29 74H55M33 85H51').line(4.5, 'M31 36 42 46 53 36M42 46V60'); } },
  /** Talk it through. */
  talk: { height: 10.2, width: 118, paint: p => { p.line(6, 'M23 8H95A15 15 0 0 1 110 23V59A15 15 0 0 1 95 74H52L30 92V74H23A15 15 0 0 1 8 59V23A15 15 0 0 1 23 8Z').dot(37, 41, 6).dot(59, 41, 6).dot(81, 41, 6); } },
  /** Get it done. */
  done: { height: 10.8, paint: p => { p.circle(50, 50, 42, 6.5).line(10, 'M31 51 45 65 70 37'); } },
} satisfies Record<string, Flat>;

export type Formation = keyof typeof solids | keyof typeof flats;
const formations = [...Object.keys(solids), ...Object.keys(flats)] as Formation[];
export type Places = { points: Float32Array; move: number; size: number; light: number };

function flat({ height, width = 100, paint }: Flat, count: number, random: Random): { points: Float32Array; light: number } {
  const canvas = document.createElement('canvas'), fine = 4; canvas.width = width * fine; canvas.height = 100 * fine;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!; ctx.scale(fine, fine); paint(new Pen(ctx));
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), painted: number[] = [];
  for (let i = 0; i < data.length / 4; i++) if (data[i * 4 + 3] > 120) painted.push(i);
  const unit = height / canvas.height, points = new Float32Array(count * 3);
  for (let n = 0; n < count; n++) {
    if (random() < .16) { points.set(around(random), n * 3); continue; }
    const at = painted[Math.floor(random() * painted.length)];
    points.set([(at % canvas.width + random() - canvas.width / 2) * unit, (canvas.height / 2 - Math.floor(at / canvas.width) - random()) * unit, (random() - .5) * .9], n * 3);
  }
  // The smaller the painted area, the more birds overlap.
  return { points, light: Math.max(.26, Math.min(.72, painted.length * unit * unit * .036)) };
}
export function build(name: Formation, count: number): Places {
  let state = 20261223 + formations.indexOf(name) * 7919;
  const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  if (name in flats) { const shape = (flats as Record<string, Flat>)[name]; return { ...flat(shape, count, random), move: moves[shape.move ?? 'sway'], size: .175 }; }
  const { move, size, light, point } = (solids as Record<string, Solid>)[name], points = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) points.set(point(random), i * 3);
  return { points, move: moves[move], size, light };
}
