import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import './reminder.css';

import { Flight, type DotShape } from './dots';
import { motionLevel } from '@/components/auth/signInMotion';
import { Button } from '@/components/ui/button';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { useTranslation } from '@/i18n/useI18n';

const LEAVE = 240;

/** The dots. Decoration only; drawn no more than 60 times a second, and once when motion is reduced. */
function Dots({ shape, still }: { shape: DotShape; still: boolean }) {
	const canvas = useRef<HTMLCanvasElement>(null), [flight] = useState(() => new Flight(shape));
	useEffect(() => {
		const node = canvas.current, pen = node?.getContext('2d');
		if (!node || !pen) return;
		flight.go(shape, performance.now() / 1000);
		let request = 0, before = 0;
		const draw = (now: number) => {
			const side = node.clientWidth, scale = Math.min(window.devicePixelRatio || 1, 2), pixels = Math.round(side * scale);
			if (node.width !== pixels) node.width = node.height = pixels;
			pen.setTransform(scale, 0, 0, scale, 0, 0);
			pen.clearRect(0, 0, side, side);
			pen.fillStyle = getComputedStyle(node).color;
			for (const dot of flight.dots(now / 1000, still)) {
				if (dot.ink <= .01) continue;
				pen.globalAlpha = Math.min(1, dot.ink);
				pen.beginPath();
				pen.arc(side / 2 + dot.x * side * .46, side / 2 + dot.y * side * .46, Math.max(.4, dot.size * side / 270), 0, Math.PI * 2);
				pen.fill();
			}
		};
		const loop = (now: number) => { request = requestAnimationFrame(loop); if (now - before >= 15) { before = now; draw(now); } };
		if (still) draw(0); else request = requestAnimationFrame(loop);
		const again = still ? new ResizeObserver(() => draw(0)) : null, theme = still ? new MutationObserver(() => draw(0)) : null;
		again?.observe(node); theme?.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		return () => { cancelAnimationFrame(request); again?.disconnect(); theme?.disconnect(); };
	}, [flight, shape, still]);
	return <canvas ref={canvas} className="reminder-dots" aria-hidden="true" />;
}

/** The words come up one after another. Screen readers get the sentence in one piece. */
function Words({ text, language }: { text: string; language: string }) {
	const parts = useMemo(() => {
		try { return [...new Intl.Segmenter(language, { granularity: 'word' }).segment(text)].reduce<string[]>((all, { segment, isWordLike }) => { if (isWordLike || !all.length) all.push(segment); else all[all.length - 1] += segment; return all; }, []); }
		catch { return text.split(/(?<=\s)/); }
	}, [text, language]);
	const step = Math.min(34, 1100 / parts.length);
	return <p className="reminder-text" data-long={text.length > (/[\u3040-\u9fff\uac00-\ud7af]/.test(text) ? 70 : 170) || undefined}>
		<span className="sr-only">{text}</span>
		<span aria-hidden="true">{parts.map((part, index) => <span key={index} style={{ animationDelay: `${160 + index * step}ms` }}>{part}</span>)}</span>
	</p>;
}

export type ReminderPage = { id: string; shape: DotShape; text: string; extra?: ReactNode; actions?: ReactNode };

/**
 * A full-screen reminder that has to be read: no way to close it but its own buttons. `page` changes, the dots fly on.
 * The app behind stays mounted, with its draft and its running answer.
 */
export function Reminder({ page, step, steps, leaving = false }: { page: ReminderPage; step?: number; steps?: number; leaving?: boolean }) {
	const { i18n } = useTranslation(), still = motionLevel(useMotionSettings()) === 'off';
	const dialog = useRef<HTMLDialogElement>(null), first = useRef<HTMLDivElement>(null);
	const [shown, setShown] = useState(page), turning = shown.id !== page.id;
	useEffect(() => {
		if (!turning) return;
		const timer = setTimeout(() => setShown(page), LEAVE);
		return () => clearTimeout(timer);
	}, [turning, page]);
	const current = turning ? shown : page;
	useLayoutEffect(() => {
		const node = dialog.current!, back = document.activeElement as HTMLElement | null;
		const open = () => { if (!node.open) node.showModal(); };
		open();
		// Some browsers let the second Escape, or the back gesture of a phone, close a dialog whatever it says: it opens again.
		node.addEventListener('close', open);
		return () => { node.removeEventListener('close', open); node.close(); back?.focus?.({ preventScroll: true }); };
	}, []);
	useEffect(() => { first.current?.focus({ preventScroll: true }); }, [current.id]);
	return createPortal(
		<dialog ref={dialog} className="reminder" data-testid="reminder" data-page={current.id} data-still={still || undefined} data-leaving={leaving || undefined} onKeyDown={event => { if (event.key === 'Escape') event.preventDefault(); }} onCancel={event => event.preventDefault()} aria-describedby="reminder-words">
			<div className="app-drag fixed inset-x-0 top-0 h-10" aria-hidden="true" />
			<div className="reminder-page">
				<div className="reminder-scroll">
					<div className="reminder-body">
						<Dots shape={page.shape} still={still} />
						<div ref={first} key={current.id} id="reminder-words" tabIndex={-1} className="reminder-words outline-none" data-leaving={turning || undefined}>
							<Words text={current.text} language={i18n.language} />
							{current.extra}
						</div>
					</div>
				</div>
				<div className="reminder-foot">
					<div className="reminder-actions" inert={turning || leaving}>{current.actions}</div>
					<div className="reminder-steps" aria-hidden="true">{steps ? Array.from({ length: steps }, (_, index) => <i key={index} data-now={index === step || undefined} />) : null}</div>
				</div>
			</div>
		</dialog>, document.body);
}

/** Pages with nothing but "Continue". */
export function ReminderPages({ pages, last, onDone }: { pages: ReminderPage[]; last?: ReactNode; onDone: () => void }) {
	const { t } = useTranslation(), [index, setIndex] = useState(0), [leaving, setLeaving] = useState(false);
	const next = () => { if (index < pages.length - 1) setIndex(index + 1); else { setLeaving(true); setTimeout(onDone, 340); } };
	const ending = index === pages.length - 1 && last;
	return <Reminder page={{ ...pages[index], actions: ending || <Button onClick={next}>{t('authFlow.continue')}</Button> }} step={index} steps={pages.length} leaving={leaving} />;
}
