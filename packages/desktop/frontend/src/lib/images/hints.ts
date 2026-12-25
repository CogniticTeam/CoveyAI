import { useEffect, useRef, useState } from 'react';

const PAUSE = 4000, FADE = 250;

/** A round of all lines in a new order that does not start with the line shown last. */
export function shuffledRound(count: number, last: number | null, random = Math.random): number[] {
	const round = Array.from({ length: count }, (_, index) => index);
	for (let index = count - 1; index > 0; index--) {
		const other = Math.floor(random() * (index + 1));
		[round[index], round[other]] = [round[other], round[index]];
	}
	if (count > 1 && round[0] === last) [round[0], round[count - 1]] = [round[count - 1], round[0]];
	return round;
}

/** Things to draw, one after another, while the field is empty and nobody is using it. The same lines as on iOS. */
export function useImageHint(lines: readonly string[], changing: boolean, animated: boolean) {
	const [current, setCurrent] = useState(() => Math.floor(Math.random() * Math.max(1, lines.length)));
	const [visible, setVisible] = useState(true);
	const upcoming = useRef<number[]>([]), shown = useRef(current);
	const count = lines.length;
	useEffect(() => {
		if (!changing || count < 2) { setVisible(true); return; }
		let fade: ReturnType<typeof setTimeout> | undefined;
		const next = () => {
			if (!upcoming.current.length) upcoming.current = shuffledRound(count, shown.current);
			const line = upcoming.current.shift()!;
			shown.current = line;
			setCurrent(line);
			setVisible(true);
		};
		const timer = setInterval(() => {
			if (document.hidden) return;
			if (!animated) { next(); return; }
			setVisible(false);
			fade = setTimeout(next, FADE);
		}, PAUSE);
		return () => { clearInterval(timer); clearTimeout(fade); };
	}, [animated, changing, count]);
	return { text: lines[current] ?? lines[0] ?? '', visible };
}
