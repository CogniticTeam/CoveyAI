/** The New Year in the app: a row in the sidebar while it is near, and one quiet full-window moment. See lib/newYear.ts. */
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { YearMark } from './YearMark';
import type { SessionView } from '@/api';
import { CoveyMark } from '@/components/brand/CoveyMark';
import { SidebarMenuButton, useSidebar } from '@/components/ui/sidebar';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { countdownText, newYearAt, onRemembered, pageIsCalm, remember, remembered, REPLAY, replayNewYear, useNewYear } from '@/lib/newYear';
import { IN_BROWSER } from '@/lib/runtime';
import { getUsername } from '@/utils/authStore';
import './new-year.css';

const useRemembered = (name: 'seen' | 'hidden') => useSyncExternalStore(onRemembered, () => remembered(name));

export function SidebarNewYear() {
	const { t } = useTranslation(), { phase, left } = useNewYear(), hidden = useRemembered('hidden');
	if (hidden || (phase !== 'countdown' && phase !== 'greeting')) return null;
	const counting = phase === 'countdown';
	return (
		<div data-testid="sidebar-new-year" data-phase={phase} className="group/new-year relative">
			<SidebarMenuButton onClick={counting ? undefined : replayNewYear} aria-disabled={counting || undefined}
				className="h-9 rounded-lg px-2 text-[13px] pointer-coarse:pe-8 hover:bg-(--row-hover) aria-disabled:pointer-events-auto aria-disabled:cursor-default aria-disabled:opacity-100 aria-disabled:hover:bg-transparent">
				<CoveyMark size={16} />
				<span className="min-w-0 flex-1 truncate">{t(counting ? 'newYear.until' : 'newYear.greeting')}</span>
				{counting && <bdi dir="ltr" role="timer" aria-live="off" className="shrink-0 text-xs text-muted-foreground tabular-nums group-has-focus-visible/new-year:opacity-0 group-hover/new-year:opacity-0 pointer-coarse:opacity-100">{countdownText(left)}</bdi>}
			</SidebarMenuButton>
			<button type="button" aria-label={t('newYear.hide')} title={t('newYear.hide')} onClick={() => remember('hidden')}
				className="absolute end-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/new-year:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:opacity-100">
				<X className="size-3.5" aria-hidden />
			</button>
		</div>
	);
}

/** Under the greeting of an empty chat, where the sidebar with its row is out of sight. */
export function NewYearNote() {
	const { t } = useTranslation(), { phase, left } = useNewYear(), hidden = useRemembered('hidden'), { isMobile, open } = useSidebar();
	if (phase !== 'countdown' || hidden || !IN_BROWSER || (open && !isMobile)) return null;
	return <p data-testid="new-year-note" className="flex gap-2 text-[13px] leading-5 text-muted-foreground"><span>{t('newYear.until')}</span><bdi dir="ltr" role="timer" aria-live="off" className="tabular-nums">{countdownText(left)}</bdi></p>;
}

/** The last seconds are shown large. Then the greeting stays this long, and counts as seen after a moment. */
const LAST = 10, STAYS_MS = 11_000, SEEN_MS = 2500, QUIET_MS = 10_000, LOOK_MS = 1000, LEAVE_MS = 320;

export function NewYearMoment() {
	const { phase, left } = useNewYear(), near = phase === 'greeting' || (phase === 'countdown' && left <= LAST + 5);
	const [replay, setReplay] = useState(0);
	useEffect(() => {
		const again = () => setReplay(value => value + 1);
		window.addEventListener(REPLAY, again);
		return () => window.removeEventListener(REPLAY, again);
	}, []);
	return near ? <Moment phase={phase} left={left} replay={replay} /> : null;
}

function Moment({ phase, left, replay }: { phase: string; left: number; replay: number }) {
	const [open, setOpen] = useState(false), [leaving, setLeaving] = useState(false);
	const greeting = phase === 'greeting', shownAt = useRef(0), lastInput = useRef(-QUIET_MS), skipped = useRef(false);
	const { effective } = useMotionSettings(), still = effective === 'off', client = useQueryClient();

	useEffect(() => {
		const touched = () => { lastInput.current = performance.now(); };
		const events = ['keydown', 'pointerdown', 'wheel', 'compositionupdate'] as const;
		for (const name of events) document.addEventListener(name, touched, { capture: true, passive: true });
		return () => { for (const name of events) document.removeEventListener(name, touched, true); };
	}, []);

	// Opens by itself once, and only into quiet. A disturbed page is looked at again until the greeting is over.
	useEffect(() => {
		if (open) return;
		const look = () => {
			if (greeting ? remembered('seen') : left > LAST || left < 2 || skipped.current || remembered('hidden')) return;
			if (performance.now() - lastInput.current < QUIET_MS || !pageIsCalm()) return;
			// A task in another conversation counts too.
			if (client.getQueriesData<SessionView[]>({ queryKey: ['sessions'] }).some(([, list]) => Array.isArray(list) && list.some(session => session.is_running))) return;
			setOpen(true);
		};
		const first = setTimeout(look, greeting ? LOOK_MS : 0), timer = greeting ? setInterval(look, LOOK_MS) : undefined;
		return () => { clearTimeout(first); clearInterval(timer); };
	}, [open, greeting, left, client]);
	const replayed = useRef(replay);
	useEffect(() => {
		if (replayed.current === replay) return;
		replayed.current = replay;
		setOpen(true);
	}, [replay]);

	useEffect(() => {
		if (!open) return;
		let gone: ReturnType<typeof setTimeout> | undefined;
		if (greeting) shownAt.current = performance.now();
		const close = (chosen: boolean) => {
			if (gone) return;
			if (!greeting) skipped.current = true;
			else if (chosen || performance.now() - shownAt.current >= SEEN_MS) remember('seen');
			setLeaving(true);
			gone = setTimeout(() => { setOpen(false); setLeaving(false); }, still ? 0 : LEAVE_MS);
		};
		// Typing goes on into whatever has the focus; only Escape belongs to this.
		const key = (event: KeyboardEvent) => {
			if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(event.key)) return;
			if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); }
			close(event.key === 'Escape');
		};
		const click = () => close(true);
		const seen = greeting ? setTimeout(() => remember('seen'), SEEN_MS) : undefined, end = greeting ? setTimeout(() => close(true), STAYS_MS) : undefined;
		window.addEventListener('keydown', key, true);
		window.addEventListener('covey:new-year-close', click);
		return () => { clearTimeout(seen); clearTimeout(end); if (gone) { clearTimeout(gone); setOpen(false); } setLeaving(false); window.removeEventListener('keydown', key, true); window.removeEventListener('covey:new-year-close', click); };
	}, [open, greeting, still]);

	return open ? <Scene left={greeting ? 0 : Math.max(1, left)} still={still} leaving={leaving} /> : null;
}

function Scene({ left, still, leaving }: { left: number; still: boolean; leaving: boolean }) {
	const { t, i18n } = useTranslation(), turned = left <= 0, name = getUsername()?.trim();
	const plan = useAccountQuota({ live: false }).data?.subscription as { source?: string | null; expiresAt?: string | number | null } | null | undefined;
	const until = plan?.source === 'promotion' && plan.expiresAt ? new Date(plan.expiresAt) : null;
	const gift = until && newYearAt(until.getTime()).phase === 'over' ? new Intl.DateTimeFormat(formatLocale(i18n.language), { month: 'long', day: 'numeric' }).format(until) : null;
	const close = () => window.dispatchEvent(new Event('covey:new-year-close'));
	return (
		<div data-testid="new-year" data-turned={turned || undefined} data-still={still || undefined} data-leaving={leaving || undefined} className="new-year" onClick={close}>
			<button type="button" className="new-year-close" aria-label={t('common.close')} onClick={event => { event.stopPropagation(); close(); }}><X size={18} aria-hidden="true" /></button>
			<div className="new-year-scene">
				<div dir="ltr"><YearMark left={left} still={still} /></div>
				<div className="new-year-words">
					{turned ? (
						<div role="status">
							<p className="new-year-greeting">{name ? t('newYear.greetingName', { name }) : t('newYear.greeting')}</p>
							<p className="new-year-thanks">{t('newYear.thanks')}</p>
							{gift && <p className="new-year-gift">{t('newYear.gift', { date: gift })}</p>}
						</div>
					) : <p key={left} className="new-year-seconds" aria-hidden="true">{left}</p>}
				</div>
			</div>
		</div>
	);
}
