import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { layoutCollage, moveInCollage, visibleItems, type CollageInput, type MoveKey } from '@/lib/images/collage';
import { movedRecently } from '@/lib/images/jobs';

const OVERSCAN = 700;
const NEAR_END = 1200;
const MOVE_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];

export type CollageTile = CollageInput & { key: string };

/**
 * Large and small pictures, each in its own proportions. Only those near the window exist in the page, so a library of
 * thousands scrolls like one of twenty. One Tab stop: arrow keys move between pictures.
 */
export function ImageCollage<Tile extends CollageTile>({ tiles, label, scroller, bottomInset, ends, onNearEnd, renderTile }: {
	tiles: readonly Tile[];
	label: string;
	scroller: RefObject<HTMLElement | null>;
	/** Covered by the composer. */
	bottomInset: number;
	/** No more pictures follow: the last ones finish on one line. */
	ends: boolean;
	onNearEnd?: () => void;
	renderTile: (tile: Tile, options: { width: number; tabIndex: number }) => ReactNode;
}) {
	const host = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [range, setRange] = useState({ top: 0, bottom: 2000 });
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const focusNext = useRef<string | null>(null);

	useLayoutEffect(() => {
		const element = host.current;
		if (!element) return;
		setWidth(element.clientWidth);
		const observer = new ResizeObserver(() => setWidth(element.clientWidth));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const layout = useMemo(() => layoutCollage(tiles, width, { ends }), [ends, tiles, width]);

	// A picture that starts or arrives moves its neighbours gently; resizing, searching and scrolling never animate.
	// Set before the browser looks at the new places, so they are where the movement ends.
	useLayoutEffect(() => {
		const element = host.current;
		if (!element || !movedRecently()) return;
		element.dataset.moves = '';
		const timer = setTimeout(() => { delete element.dataset.moves; }, 450);
		return () => { clearTimeout(timer); delete element.dataset.moves; };
	}, [layout]);

	useEffect(() => {
		const view = scroller.current;
		if (!view) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			// Steps of 200 px: most scroll frames change nothing here and draw nothing again.
			const top = Math.floor((view.scrollTop - OVERSCAN) / 200) * 200, bottom = Math.ceil((view.scrollTop + view.clientHeight + OVERSCAN) / 200) * 200;
			setRange(current => (current.top === top && current.bottom === bottom ? current : { top, bottom }));
		};
		const schedule = () => { frame ||= requestAnimationFrame(measure); };
		measure();
		view.addEventListener('scroll', schedule, { passive: true });
		const observer = new ResizeObserver(schedule);
		observer.observe(view);
		return () => { view.removeEventListener('scroll', schedule); observer.disconnect(); cancelAnimationFrame(frame); };
	}, [scroller]);

	useEffect(() => {
		if (width && range.bottom + NEAR_END >= layout.height) onNearEnd?.();
	}, [layout.height, onNearEnd, range.bottom, width]);

	const activeIndex = Math.max(0, activeKey ? tiles.findIndex(tile => tile.key === activeKey) : 0);
	const visible = useMemo(() => {
		const indexes = visibleItems(layout, range.top, range.bottom);
		// The Tab stop always exists, also after scrolling away from it.
		return tiles.length && !indexes.includes(activeIndex) ? [...indexes, activeIndex].sort((a, b) => a - b) : indexes;
	}, [activeIndex, layout, range, tiles.length]);

	useEffect(() => {
		if (!focusNext.current) return;
		const target = host.current?.querySelector<HTMLElement>(`[data-tile="${CSS.escape(focusNext.current)}"] [data-tile-main]`);
		if (!target) return;
		focusNext.current = null;
		target.focus({ preventScroll: true });
	});

	const move = (event: KeyboardEvent) => {
		if (!MOVE_KEYS.includes(event.key) || event.metaKey || event.ctrlKey || event.altKey || !(event.target as HTMLElement).closest('[data-tile-main]')) return;
		const view = scroller.current, next = moveInCollage(layout, activeIndex, event.key as MoveKey), item = layout.items[next];
		event.preventDefault();
		if (!view || !item || next === activeIndex) return;
		const top = (host.current?.offsetTop ?? 0) + item.y, room = view.clientHeight - bottomInset;
		if (top < view.scrollTop || item.height > room) view.scrollTo({ top: top - 12 });
		else if (top + item.height > view.scrollTop + room) view.scrollTo({ top: top + item.height - room + 12 });
		focusNext.current = tiles[next].key;
		setActiveKey(tiles[next].key);
	};

	return (
		<div ref={host} role="list" aria-label={label} onKeyDown={move} className="image-collage relative w-full" style={{ height: layout.height }} data-columns={layout.columns}>
			{width > 0 && visible.map(index => {
				const tile = tiles[index], item = layout.items[index];
				return (
					<div
						key={tile.key}
						role="listitem"
						aria-setsize={tiles.length}
						aria-posinset={index + 1}
						data-tile={tile.key}
						onFocus={() => setActiveKey(tile.key)}
						className="absolute left-0 top-0"
						style={{ width: item.width, height: item.height, transform: `translate(${item.x}px, ${item.y}px)` }}
					>
						{renderTile(tile, { width: item.width, tabIndex: index === activeIndex ? 0 : -1 })}
					</div>
				);
			})}
		</div>
	);
}
