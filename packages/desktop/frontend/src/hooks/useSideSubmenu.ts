import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type SubmenuSide = 'right' | 'left' | 'inline';
interface Point { x: number; y: number; at: number }

/** Room a submenu needs beside its menu. */
const SUBMENU_SPACE = 304;
const EDGE = 8;
/** Resting on another row this long switches away from the open submenu… */
const SWITCH_DELAY = 140;
/** …and this long when the pointer is on its way to the submenu. */
const TRAVEL_DELAY = 320;
/** How far back the pointer's direction is read. */
const TRAIL = 160;

/**
 * Whether the pointer, moving from `from` to `to`, is heading for the near edge of `box`:
 * `to` lies in the triangle between `from` and that edge's two corners.
 */
export function headingFor(from: { x: number; y: number }, to: { x: number; y: number }, box: { left: number; right: number; top: number; bottom: number }, side: SubmenuSide) {
	if (side === 'inline') return false;
	const edge = side === 'right' ? box.left : box.right;
	const total = Math.abs(edge - from.x), moved = side === 'right' ? to.x - from.x : from.x - to.x;
	if (moved <= 0 || !total) return false;
	const share = Math.min(1, moved / total);
	return to.y >= from.y + (box.top - EDGE - from.y) * share && to.y <= from.y + (box.bottom + EDGE - from.y) * share;
}

/**
 * A menu whose rows open a submenu beside them. The submenu's bottom lines up with its row, stays inside
 * the window, and stays open while the pointer crosses other rows on its way there. Without room on
 * either side it opens in place, on press only.
 */
export function useSideSubmenu<Key extends string>() {
	const [submenu, setSubmenu] = useState<Key | null>(null);
	const [side, setSide] = useState<SubmenuSide>('right');
	const menuRef = useRef<HTMLDivElement>(null);
	const submenuRef = useRef<HTMLDivElement>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const trail = useRef<Point[]>([]);
	const focusInside = useRef(false);

	const measureSide = useCallback((): SubmenuSide => {
		const box = menuRef.current?.getBoundingClientRect();
		if (!box) return 'right';
		const right = box.right + SUBMENU_SPACE <= window.innerWidth, left = box.left >= SUBMENU_SPACE;
		if (document.documentElement.dir === 'rtl') return left ? 'left' : right ? 'right' : 'inline';
		return right ? 'right' : left ? 'left' : 'inline';
	}, []);
	const keepSubmenu = useCallback(() => clearTimeout(timer.current), []);
	useEffect(() => keepSubmenu, [keepSubmenu]);

	const openSubmenu = (key: Key, focus = false) => {
		keepSubmenu();
		focusInside.current = focus;
		setSide(measureSide());
		setSubmenu(key);
	};
	const closeSubmenu = (returnFocus = false) => {
		keepSubmenu();
		if (submenu && (returnFocus || submenuRef.current?.contains(document.activeElement)))
			menuRef.current?.querySelector<HTMLElement>(`[data-submenu-row="${submenu}"]`)?.focus({ preventScroll: true });
		setSubmenu(null);
	};

	const trackPointer = (event: React.PointerEvent) => {
		const at = event.timeStamp;
		trail.current = [...trail.current.filter(point => at - point.at <= TRAIL), { x: event.clientX, y: event.clientY, at }];
	};

	/** The pointer entered a row: `key` is the submenu that row opens, null for a plain row. */
	const hoverRow = (key: Key | null, event: React.MouseEvent) => {
		if (measureSide() === 'inline') return;
		if (!submenu) { if (key) openSubmenu(key); return; }
		keepSubmenu();
		if (key === submenu) return;
		const here = { x: event.clientX, y: event.clientY };
		const from = trail.current.find(point => event.timeStamp - point.at <= TRAIL);
		const box = submenuRef.current?.getBoundingClientRect();
		const travelling = !!from && !!box && headingFor(from, here, box, side);
		const wait = (start: { x: number }) => {
			timer.current = setTimeout(() => {
				const now = trail.current.at(-1) ?? here;
				// A slow hand still on its way keeps the submenu open.
				if (travelling && (side === 'right' ? now.x - start.x : start.x - now.x) >= 3) return wait(now);
				if (key) openSubmenu(key); else closeSubmenu();
			}, travelling ? TRAVEL_DELAY : SWITCH_DELAY);
		};
		wait(here);
	};

	useLayoutEffect(() => {
		const element = submenuRef.current;
		if (!submenu || !element) return;
		const fit = () => {
			element.style.bottom = '';
			if (side === 'inline') return;
			const box = element.getBoundingClientRect();
			// Down when it would pass the top of the window, up when its row is below the bottom.
			const shift = box.top < EDGE ? EDGE - box.top : Math.min(0, window.innerHeight - EDGE - box.bottom);
			if (shift) element.style.bottom = `${-shift}px`;
		};
		fit();
		if (focusInside.current) {
			focusInside.current = false;
			(element.querySelector<HTMLElement>('[data-menu-item][aria-pressed="true"],[data-menu-item][aria-current]') ?? element.querySelector<HTMLElement>('[data-menu-item]:not(:disabled)'))?.focus({ preventScroll: true });
		}
		// The menu itself moves a frame after the window is resized.
		let frame = 0;
		const onResize = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { setSide(measureSide()); fit(); }); });
		};
		window.addEventListener('resize', onResize);
		return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', onResize); };
	}, [submenu, side, measureSide]);

	return { submenu, side, menuRef, submenuRef, openSubmenu, closeSubmenu, hoverRow, keepSubmenu, trackPointer };
}
