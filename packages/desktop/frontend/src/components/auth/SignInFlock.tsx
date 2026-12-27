import { useEffect, useRef, useState } from 'react';

import type { Flock, Formation } from './flock/engine';
import type { Palette } from './flock/palettes';
import { motionLevel, type MotionLevel } from './signInMotion';
import { useMotionSettings } from '@/hooks/useMotionSettings';

/** What the birds do, over and over. "Think it. Get it done." is told between long flights. */
const STORY: { shape: Formation; palette: Palette; seconds: number }[] = [
	{ shape: 'rise', palette: 'blue', seconds: 7 }, { shape: 'idea', palette: 'indigo', seconds: 4.5 },
	{ shape: 'rise', palette: 'indigo', seconds: 6 }, { shape: 'talk', palette: 'blue', seconds: 4.5 },
	{ shape: 'rise', palette: 'aqua', seconds: 6 }, { shape: 'done', palette: 'aqua', seconds: 4.5 },
	{ shape: 'rise', palette: 'blue', seconds: 6 }, { shape: 'mark', palette: 'blue', seconds: 5.5 },
	{ shape: 'rise', palette: 'blue', seconds: 0 }, // The same as the first: the story begins again unnoticed.
];
const PATH = STORY.map(part => part.shape);
/** Seconds from one part to the next. */
const CHANGE = 2.4;
const LENGTH = STORY.slice(0, -1).reduce((sum, part) => sum + part.seconds + CHANGE, 0);
const PACE: Record<MotionLevel, number> = { off: 0, gentle: .75, standard: 1, fast: 1.2 };
const ZOOM = 1.12;

function poseAt(seconds: number) {
	let left = seconds % LENGTH, index = 0;
	while (left > STORY[index].seconds + CHANGE) left -= STORY[index++].seconds + CHANGE;
	const k = Math.max(0, (left - STORY[index].seconds) / CHANGE), share = k * k * (3 - 2 * k);
	return { at: index + share, path: PATH, zoom: ZOOM, colours: [STORY[index].palette, STORY[index + 1].palette, share] as [Palette, Palette, number] };
}
const isDay = () => !document.documentElement.classList.contains('dark');

/**
 * The live picture beside the form. The form never waits for it: the drawing code arrives after the page is usable and
 * fades in on a ground of the same colour. Nothing is drawn, or loaded, while the picture is not on screen. Without
 * WebGL 2 there is a still picture; with reduced motion, one drawn frame.
 */
export function SignInFlock() {
	const holder = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
	const pace = PACE[motionLevel(useMotionSettings())], wantedPace = useRef(pace), changed = useRef<() => void>(() => {});
	const [fallback, setFallback] = useState<{ night: string; day: string } | null>(null);

	useEffect(() => { wantedPace.current = pace; changed.current(); }, [pace]);

	useEffect(() => {
		const box = holder.current!, node = canvas.current!;
		let engine: Flock | null = null, loading = false, gone = false, visible = false, lost = false, weak = false;
		let request = 0, seconds = 0, before = 0, slow = 0, counted = 0;
		const still = () => weak || wantedPace.current === 0;
		const giveUp = () => {
			void Promise.all([import('@/assets/images/sign-in-flock-night.webp'), import('@/assets/images/sign-in-flock-day.webp')])
				.then(([night, day]) => { if (!gone) setFallback({ night: night.default, day: day.default }); }).catch(() => { /* the plain ground stays */ });
		};
		const loop = (now: number) => {
			request = requestAnimationFrame(loop);
			// 60 pictures a second at most, and half of that while the window is not the one in use.
			const took = now - before, wanted = document.hasFocus() ? 16 : 33;
			if (!engine || took < wanted - 2) return;
			before = now;
			seconds += Math.min(took, 50) / 1000 * wantedPace.current;
			engine.pose(poseAt(seconds)); engine.frame(now);
			// A machine that cannot keep up gets fewer and coarser birds, and in the end a still picture.
			if (took < 250 && wanted === 16) { slow += took; if (++counted === 45) { const mean = slow / counted; slow = counted = 0; if (mean > 27) { if (engine.quality > .5) engine.quality -= .15; else if (mean > 48) { weak = true; run(); } } } }
		};
		const run = () => {
			cancelAnimationFrame(request); request = 0;
			if (gone || lost || !visible || document.hidden) return;
			if (!engine) { load(); return; }
			engine.day = isDay();
			if (still()) { engine.pose({ ...poseAt(0), at: 0 }); engine.frame(performance.now(), true); return; }
			before = performance.now(); request = requestAnimationFrame(loop);
		};
		const load = () => {
			if (loading) return;
			loading = true;
			void import('./flock/engine').then(({ createFlock }) => {
				if (gone) return;
				engine = createFlock(node, 8000, false);
				if (!engine) { giveUp(); return; }
				engine.quality = .85;
				run();
			}).catch(giveUp);
		};
		const point = (event: PointerEvent) => {
			if (event.pointerType !== 'mouse') return;
			const area = box.getBoundingClientRect();
			engine?.point((event.clientX - area.left) / area.width * 2 - 1, 1 - (event.clientY - area.top) / area.height * 2);
		};
		const leave = () => engine?.point(9, 9), press = () => engine?.kick();
		const onLost = (event: Event) => { event.preventDefault(); lost = true; run(); };
		const onRestored = () => { try { engine?.restore(); lost = false; run(); } catch { giveUp(); } };
		changed.current = run;

		// Also says when the picture is dropped on a narrow window, and when it comes back.
		const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; run(); });
		const sized = new ResizeObserver(() => { if (engine && still()) run(); });
		const theme = new MutationObserver(run);
		const start = window.setTimeout(() => { seen.observe(box); sized.observe(box); }, 120);
		theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		document.addEventListener('visibilitychange', run);
		box.addEventListener('pointermove', point); box.addEventListener('pointerleave', leave); box.addEventListener('pointerdown', press);
		node.addEventListener('webglcontextlost', onLost); node.addEventListener('webglcontextrestored', onRestored);
		return () => {
			gone = true; window.clearTimeout(start); cancelAnimationFrame(request); changed.current = () => {};
			seen.disconnect(); sized.disconnect(); theme.disconnect(); document.removeEventListener('visibilitychange', run);
			box.removeEventListener('pointermove', point); box.removeEventListener('pointerleave', leave); box.removeEventListener('pointerdown', press);
			node.removeEventListener('webglcontextlost', onLost); node.removeEventListener('webglcontextrestored', onRestored);
			engine?.destroy();
		};
	}, []);

	return <div ref={holder} className="app-no-drag tora-auth-art" aria-hidden="true">
		<canvas ref={canvas} hidden={!!fallback} />
		{fallback && <><img className="dark:hidden" src={fallback.day} alt="" draggable={false} /><img className="hidden dark:block" src={fallback.night} alt="" draggable={false} /></>}
	</div>;
}
