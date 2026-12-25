/**
 * Claude-style context meter: a small ring under the composer that fills as the conversation
 * uses up the model's context window. Hovering (or keyboard focus) opens a small usage bubble after a
 * short delay; clicking pins it open or closes it, Escape closes it. Touch keeps click-only.
 */
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';

import { useTranslation } from '@/i18n/useI18n.ts';
import { cn } from '@/lib/utils';

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** Delay before a hover opens the panel, so passing over the ring does nothing. */
export const CONTEXT_RING_OPEN_DELAY = 180;
/** Delay before leaving closes it, so the pointer can travel from the ring into the panel. */
export const CONTEXT_RING_CLOSE_DELAY = 220;

function compact(tokens: number): string {
	if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
	if (tokens >= 1000) return `${Number((tokens / 1000).toFixed(1))}K`;
	return String(tokens);
}

/** The bubble's style: whole k under a million (386k), as in the reference design. */
function compactK(tokens: number): string {
	if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
	if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
	return String(tokens);
}

interface Props {
	/** Tokens the last model call carried (prompt plus reply); empty before the first reply. */
	used?: number | null;
	/** The selected model's context window, when known. */
	total?: number | null;
	className?: string;
}

type OpenMode = 'closed' | 'hover' | 'pinned';

export function ContextRing({ used, total, className }: Props) {
	const { t } = useTranslation();
	const ratio = used && total ? Math.min(1, used / total) : 0;
	const percent = Math.round(ratio * 100);
	const label = !used
		? t('chat.contextUsageEmpty')
		: total
			? t('chat.contextUsage', { used: compact(used), total: compact(total), percent })
			: t('chat.contextUsageNoLimit', { used: compact(used) });
	const tone = ratio >= 0.9 ? 'text-destructive' : ratio >= 0.75 ? 'text-amber-500' : 'text-(--toggle)';

	const [mode, setMode] = useState<OpenMode>('closed');
	const timer = useRef<number | undefined>(undefined);
	const clear = useCallback(() => window.clearTimeout(timer.current), []);
	const later = useCallback((next: OpenMode, delay: number) => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setMode(current => (current === 'pinned' ? current : next)), delay);
	}, []);
	useEffect(() => clear, [clear]);

	// Only a real hovering pointer opens on hover; touch and pen taps stay click-only.
	const hoverPointer = (event: PointerEvent) => event.pointerType === 'mouse' && window.matchMedia('(hover: hover)').matches;
	const onEnter = (event: PointerEvent) => {
		if (!hoverPointer(event)) return;
		if (mode === 'closed') later('hover', CONTEXT_RING_OPEN_DELAY);
		else clear();
	};
	const onLeave = (event: PointerEvent) => {
		if (!hoverPointer(event)) return;
		if (mode === 'hover') later('closed', CONTEXT_RING_CLOSE_DELAY);
		else clear();
	};

	return (
		<PopoverPrimitive.Root
			open={mode !== 'closed'}
			onOpenChange={open => {
				clear();
				if (!open) setMode('closed');
			}}
		>
			<PopoverPrimitive.Trigger asChild>
				<button
					type="button"
					aria-label={label}
					data-testid="context-ring"
					data-percent={percent}
					data-state-mode={mode}
					onPointerEnter={onEnter}
					onPointerLeave={onLeave}
					onClick={event => {
						// Radix would toggle; we decide: closed or hover-open → pinned, pinned → closed.
						event.preventDefault();
						clear();
						setMode(current => (current === 'pinned' ? 'closed' : 'pinned'));
					}}
					onFocus={event => {
						if (event.currentTarget.matches(':focus-visible')) setMode(current => (current === 'closed' ? 'hover' : current));
					}}
					onBlur={() => setMode(current => (current === 'hover' ? 'closed' : current))}
					className={cn(
						'inline-flex size-7 shrink-0 cursor-default items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent focus-visible:bg-accent data-[state=open]:bg-accent',
						className,
					)}
				>
					<svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
						<circle cx="8" cy="8" r={RADIUS} fill="none" stroke="currentColor" strokeOpacity={0.3} strokeWidth="2" />
						{ratio > 0 && (
							<circle
								cx="8"
								cy="8"
								r={RADIUS}
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeDasharray={`${Math.max(ratio * CIRCUMFERENCE, 1.5)} ${CIRCUMFERENCE}`}
								className={cn('motion-safe:transition-[stroke-dasharray] motion-safe:duration-500', tone)}
							/>
						)}
					</svg>
				</button>
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					side="top"
					align="center"
					sideOffset={6}
					collisionPadding={12}
					data-testid="context-ring-panel"
					// Hover and focus opens keep focus on the ring; the bubble has nothing to type into.
					onOpenAutoFocus={event => event.preventDefault()}
					onCloseAutoFocus={event => event.preventDefault()}
					onPointerEnter={event => { if (hoverPointer(event)) clear(); }}
					onPointerLeave={onLeave}
					className={cn(
						// A compact centred bubble: translucent dark grey in dark mode, its light counterpart in light mode.
						'z-50 max-w-[calc(100vw-24px)] rounded-2xl border px-4 py-2.5 text-center text-[13px] leading-[1.55] whitespace-nowrap outline-hidden backdrop-blur-md',
						'border-black/[0.08] bg-white/95 text-neutral-900 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)] dark:border-white/[0.08] dark:bg-[rgb(44_44_46/0.92)] dark:text-neutral-200 dark:shadow-[0_8px_24px_-8px_rgba(0,0,0,0.6)]',
						// Fade only, no zoom; with reduced motion the bubble simply appears and disappears.
						'duration-150 ease-[cubic-bezier(.22,1,.36,1)] motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0',
					)}
				>
					<div className="text-neutral-500 dark:text-neutral-400">{t('chat.contextPanelTitle')}</div>
					{!used ? (
						<div className="text-neutral-500 dark:text-neutral-400">{t('chat.contextUsageEmpty')}</div>
					) : total ? (
						<>
							<div className={cn('tabular-nums', ratio >= 0.75 && tone)}>{t('chat.contextPanelPercent', { percent, left: 100 - percent })}</div>
							<div className="tabular-nums">{t('chat.contextPanelTokens', { used: compactK(used), total: compactK(total) })}</div>
						</>
					) : (
						<div className="tabular-nums">{t('chat.contextPanelUsedOnly', { used: compactK(used) })}</div>
					)}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
