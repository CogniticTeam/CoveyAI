import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useMotionSettings } from '@/hooks/useMotionSettings';
import { cn } from '@/lib/utils';

/**
 * Loading placeholders with one light passing over them.
 *
 * The numbers below are shared with iOS (`ios/Covey/Skeleton.swift`): keep the
 * two in step. The light is a single band that crosses the whole window, so
 * every placeholder on screen is lit by the same pass instead of each running
 * its own. Only `transform` moves; see `.skeleton-beam` in index.css.
 */
export const SKELETON_PERIOD_MS = 2400;
/** Tangent of the band's 18° lean: lower placeholders are reached a little later. */
const LEAN = Math.tan((18 * Math.PI) / 180);
/** A placeholder that would be gone within this time is never shown. */
export const SKELETON_DELAY_MS = 150;

/** False while a group still holds its placeholders back: no band runs for a load that may end at once. */
const Lit = createContext(true);

let watchingPage = false;
/** Stops every band while the window cannot be seen. */
function watchPage() {
	if (watchingPage || typeof document === 'undefined') return;
	watchingPage = true;
	const update = () => document.documentElement.toggleAttribute('data-page-hidden', document.hidden);
	document.addEventListener('visibilitychange', update);
	update();
}

/**
 * The light alone, for a frame that already has the placeholder's shape
 * (`relative overflow-hidden` and a fill). With reduced motion there is no band
 * and the fill stays as a still placeholder.
 */
function SkeletonBeam() {
	const beam = useRef<HTMLSpanElement>(null);
	const off = useMotionSettings().effective === 'off';
	const still = !useContext(Lit) || off;
	useLayoutEffect(() => {
		const element = beam.current;
		const frame = element?.parentElement;
		if (!element || !frame) return;
		watchPage();
		const place = () => {
			const box = frame.getBoundingClientRect();
			element.style.setProperty('--skeleton-x', `${Math.round(box.left + (box.top + box.height / 2) * LEAN)}px`);
		};
		place();
		// Every band started at a different moment; this puts them on one clock.
		element.style.animationDelay = `${-Math.round(performance.now() % SKELETON_PERIOD_MS)}ms`;
		window.addEventListener('resize', place);
		return () => window.removeEventListener('resize', place);
	}, [still]);
	if (still) return null;
	return <span ref={beam} aria-hidden className="skeleton-beam" />;
}

/** One placeholder shape. Give it the size and corners of what it stands for. */
function Skeleton({ className, ...props }: ComponentProps<'div'>) {
	return (
		<div data-slot="skeleton" aria-hidden className={cn('skeleton rounded-md bg-muted', className)} {...props}>
			<SkeletonBeam />
		</div>
	);
}

/** True once `active` has lasted `delay`, so a quick load shows nothing. */
function useDelayed(active: boolean, delay = SKELETON_DELAY_MS) {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		if (!active) { setShown(false); return; }
		const timer = setTimeout(() => setShown(true), delay);
		return () => clearTimeout(timer);
	}, [active, delay]);
	return active && shown;
}

/**
 * The placeholders of one loading area. Screen readers hear "Loading" once;
 * nothing is drawn until the load has lasted long enough to be worth showing.
 */
function SkeletonGroup({ label, delay = SKELETON_DELAY_MS, className, children, ...props }: Omit<ComponentProps<'div'>, 'children'> & { label?: string; delay?: number; children: ReactNode }) {
	const { t } = useTranslation();
	const shown = useDelayed(true, delay);
	return (
		<div role="status" aria-busy aria-label={label ?? t('common.loading')} data-slot="skeleton-group" className={cn(shown ? 'animate-fade-in' : 'invisible', className)} {...props}>
			<Lit.Provider value={shown}>{children}</Lit.Provider>
		</div>
	);
}

export { Skeleton, SkeletonBeam, SkeletonGroup, useDelayed };
