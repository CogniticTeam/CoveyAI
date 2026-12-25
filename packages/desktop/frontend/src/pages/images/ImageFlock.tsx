import { useEffect, useRef } from 'react';

import { useMotionSettings } from '@/hooks/useMotionSettings';
import { drawDots } from '@/lib/images/dots';
import { drawFlock } from '@/lib/images/flock';
import { cn } from '@/lib/utils';

/** Birds fly faster than the old dots drifted, but 60 pictures a second are enough on any screen. */
const FRAME = 1000 / 60;
/** How long the flock takes to fly apart over an arriving picture: the time the picture takes to come into focus. */
const LEAVE = 600;

type Painter = { paint: (now: number, passed: number) => void; seen: boolean };
// One clock for every tile on the page, so ten jobs are ten draws in one frame and not ten loops.
const painters = new Set<Painter>();
let request = 0, last = 0;
function tick(now: number) {
	request = requestAnimationFrame(tick);
	const passed = now - last;
	if (passed < FRAME - 4) return;
	last = now;
	for (const painter of painters) if (painter.seen) painter.paint(now, Math.min(100, passed));
}
function schedule() {
	const wanted = !document.hidden && [...painters].some(painter => painter.seen);
	if (wanted && !request) { last = performance.now(); request = requestAnimationFrame(tick); }
	if (!wanted && request) { cancelAnimationFrame(request); request = 0; }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', schedule);

// The service's times are read against this clock once, and never ahead of it: a clock that runs behind then starts
// the show at its beginning instead of holding it there.
const origins = new Map<number, number>();
function origin(at: number) {
	let known = origins.get(at);
	if (known === undefined) { if (origins.size > 200) origins.clear(); origins.set(at, known = Math.min(Date.now(), at)); }
	return known;
}

/**
 * The flock in the place of a picture that is being made. `since` is the start of the job and `start` the start of
 * the work, so scrolling away and back, or the finished picture taking over, goes on where it was.
 */
export function ImageFlock({ since, start, quiet, leaving, className }: {
	since: number; /** Null while the job waits its turn: the birds stay scattered. */ start: number | null;
	/** Waiting, reconnecting or stopping: the flock is fainter. */ quiet?: boolean; /** The picture is there. */ leaving?: boolean; className?: string;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const moves = useMotionSettings().effective !== 'off';
	const state = useRef({ strength: quiet ? 0.45 : 1, left: 0 });
	const live = useRef({ start, quiet, leaving });
	useEffect(() => { live.current = { start, quiet, leaving }; });
	useEffect(() => {
		const element = canvas.current;
		if (!element) return;
		const began = origin(since);
		const draw = (now: number, passed: number) => {
			const { start, quiet, leaving } = live.current, memory = state.current;
			memory.strength += ((quiet ? 0.45 : 1) - memory.strength) * (passed ? 1 - Math.exp(-passed / 220) : 1);
			if (leaving && !memory.left) memory.left = now;
			const time = Math.max(0, (Date.now() - began) / 1000), worked = start === null ? 0 : Math.max(0, (Date.now() - origin(start)) / 1000);
			const drawn = drawFlock(element, {
				time, worked, dark: document.documentElement.classList.contains('dark'), strength: memory.strength,
				leaving: memory.left && moves ? Math.min(1, (now - memory.left) / LEAVE) : 0, still: !moves,
			});
			// A machine without WebGL keeps the dots it had.
			if (!drawn) drawDots(element, moves ? time : 0, moves && !quiet);
		};
		const once = () => draw(performance.now(), 0);
		const painter: Painter = { paint: draw, seen: false };
		if (moves) painters.add(painter);
		const size = new ResizeObserver(once);
		size.observe(element);
		const view = new IntersectionObserver(([entry]) => { painter.seen = entry.isIntersecting; schedule(); });
		view.observe(element);
		// A still flock has no next frame to take a new theme's color from.
		const theme = new MutationObserver(once);
		theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		once();
		return () => { painters.delete(painter); schedule(); size.disconnect(); view.disconnect(); theme.disconnect(); };
	}, [moves, since]);
	// Without motion nothing draws again by itself.
	useEffect(() => { if (!moves && canvas.current) drawFlock(canvas.current, { time: 0, worked: 0, dark: document.documentElement.classList.contains('dark'), strength: quiet ? 0.45 : 1, leaving: 0, still: true }); }, [moves, quiet]);
	return <canvas ref={canvas} aria-hidden data-flock={moves ? 'flying' : 'still'} className={cn('pointer-events-none absolute inset-0 size-full text-foreground', className)} />;
}
