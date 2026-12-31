/**
 * 2026 turning into 2027, with the Covey mark as its zero. The three cuts of the mark are the same wave, one step apart, so
 * they can flow: one step for every second of the countdown; at midnight they leave the disc, run over the digits and take
 * the 6 with them, while the next three arrive. Digits: Instrument Sans SemiBold (OFL). Waves: design/covey-logo-4/src/flow.mjs.
 */
import { useEffect, useId, useRef } from 'react';

const TWO = 'M3.65 91.78V79.22Q16.05 69.04 24.39 61.58Q32.72 54.12 37.68 48.36Q42.65 42.61 44.78 37.84Q46.91 33.08 46.91 28.38Q46.91 22.3 43.5 18.89Q40.09 15.49 34.05 15.49Q27.77 15.49 23.76 19.22Q19.74 22.95 18.81 29.64H2.84Q4.14 17.39 12.63 10.2Q21.12 3 34.78 3Q48.28 3 55.99 10.01Q63.69 17.03 63.69 29.43Q63.69 35.55 61.56 41.35Q59.43 47.15 54.55 53.39Q49.66 59.64 41.41 67.11Q33.16 74.59 20.88 84.12L17.11 79.3H65.31V91.78Z';
const SIX = 'M39.24 93Q22.58 93 13.52 81.75Q4.46 70.5 4.46 49.7Q4.46 35.15 8.82 24.69Q13.18 14.23 21.24 8.61Q29.31 3 40.26 3Q52.5 3 60.32 9.65Q68.15 16.3 69.89 28.01H53.92Q53.15 21.93 49.44 18.71Q45.73 15.49 40.14 15.49Q30.61 15.49 25.84 23.68Q21.08 31.86 21.08 48.73V56.64L17.64 55.54Q18.89 49.74 22.42 45.49Q25.95 41.23 31.26 38.9Q36.57 36.57 43.01 36.57Q51.45 36.57 57.79 40.07Q64.14 43.58 67.68 49.89Q71.23 56.19 71.23 64.62Q71.23 73.18 67.26 79.58Q63.28 85.99 56.11 89.49Q48.93 93 39.24 93ZM38.47 80.51Q45.36 80.51 49.86 76.38Q54.36 72.24 54.36 64.66Q54.36 56.96 49.84 52.89Q45.32 48.81 38.23 48.81Q31.18 48.81 26.37 52.78Q21.57 56.76 21.57 64.14Q21.57 69.16 23.86 72.85Q26.15 76.54 29.98 78.53Q33.81 80.51 38.47 80.51Z';
const SEVEN = 'M18.73 91.78Q20.51 71.03 28.8 51.43Q37.09 31.82 51.08 13.99L51.28 16.7H2.92V4.22H65.68V15.57Q56.92 28.18 50.66 40.54Q44.39 52.91 40.7 65.53Q37.01 78.16 35.96 91.78Z';

const ANGLE = -28 * Math.PI / 180, SIN = Math.sin(-ANGLE), COS = Math.cos(ANGLE), RISE = 12;
/** The distance between two cuts, and how many steps carry three of them from the disc past the last digit. */
const STEP = 22, STEPS = 9, TURN_MS = 3000, BEAT_MS = 620;
const at = (x: number, y: number) => `${(48 + (x - 48) * COS + (y - 48) * SIN).toFixed(2)} ${(48 - (x - 48) * SIN + (y - 48) * COS).toFixed(2)}`;
/** One cut, continued with the same wave on both sides of the disc. */
function wave(y: number): string {
	let path = '';
	for (let part = -3; part <= 3; part++) {
		const x = 124 * part, base = y - RISE * 2.4 * part;
		if (part === -3) path = `M${at(x - 14, base + RISE)}`;
		path += `C${at(x + 18, base + RISE)} ${at(x + 28, base - RISE)} ${at(x + 48, base - RISE * 0.2)}C${at(x + 68, base + RISE * 0.6)} ${at(x + 78, base - RISE * 1.4)} ${at(x + 110, base - RISE * 1.4)}`;
	}
	return path;
}
const CUTS = [27, 49, 71], LEADING = wave(CUTS[2]);
const BEHIND = `${LEADING}L${at(482, -900)}L${at(-386, -900)}Z`, AHEAD = `${LEADING}L${at(482, 1500)}L${at(-386, 1500)}Z`;
const WAVES = [-STEPS, 0].map(steps => CUTS.map(y => wave(y + steps * STEP)).join('')), BEFORE = wave(CUTS[0] - STEP);
const moved = (steps: number) => `translate(${(steps * STEP * SIN).toFixed(2)} ${(steps * STEP * COS).toFixed(2)})`;
const ease = (t: number) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const settle = (t: number) => 1 - (1 - t) ** 3;

/** `left`: the seconds still to go; 0 turns the year. */
export function YearMark({ left, still }: { left: number; still: boolean }) {
	const id = useId(), root = useRef<SVGSVGElement>(null), turned = left <= 0;
	useEffect(() => {
		const svg = root.current;
		if (!svg) return;
		const part = (name: string) => svg.querySelector(`[data-part="${name}"]`)!;
		const cuts = part('cuts'), reach = part('reach'), before = part('before'), ahead = part('ahead'), behind = part('behind');
		const draw = (steps: number, radius: number, turning: boolean) => {
			cuts.setAttribute('transform', moved(steps));
			reach.setAttribute('r', String(radius));
			before.setAttribute('visibility', turning ? 'hidden' : 'visible');
			for (const edge of [ahead, behind]) edge.setAttribute('transform', moved(turning ? steps : 0));
		};
		if (still) { draw(turned ? STEPS : 0, 45.5, turned); return; }
		let frame = 0;
		const began = performance.now();
		const run = (now: number) => {
			const t = Math.min(1, Math.max(0, now - began) / (turned ? TURN_MS : BEAT_MS));
			// The cuts reach over the digits only while they pass, and close again behind them.
			if (turned) draw(ease(t) * STEPS, 45.5 + 290 * Math.sin(Math.PI * Math.min(1, t * 1.02)) ** 0.8, true);
			else draw(t < 1 ? settle(t) : 0, 45.5, false);
			if (t < 1) frame = requestAnimationFrame(run);
		};
		run(began);
		return () => cancelAnimationFrame(frame);
	}, [left, turned, still]);
	return (
		<svg ref={root} viewBox="-68 0 308 96" className="new-year-mark" aria-hidden="true" focusable="false">
			<defs>
				<clipPath id={id + 'r'}><circle data-part="reach" cx="48" cy="48" r="45.5" /></clipPath>
				<clipPath id={id + 'a'}><path data-part="ahead" d={AHEAD} /></clipPath>
				<clipPath id={id + 'b'}><path data-part="behind" d={BEHIND} /></clipPath>
			</defs>
			<g fill="currentColor">
				<path d={TWO} transform="translate(-70)" /><circle cx="48" cy="48" r="45" /><path d={TWO} transform="translate(99)" />
				{turned
					? <><g clipPath={`url(#${id}a)`}><path d={SIX} transform="translate(167)" /></g><g clipPath={`url(#${id}b)`}><path d={SEVEN} transform="translate(168)" /></g></>
					: <path d={SIX} transform="translate(167)" />}
			</g>
			<g clipPath={`url(#${id}r)`} fill="none" strokeWidth="6" className="new-year-cuts">
				<g data-part="cuts">{WAVES.map(path => <path key={path} d={path} />)}<path data-part="before" d={BEFORE} /></g>
			</g>
		</svg>
	);
}
