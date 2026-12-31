/**
 * The allowance ring at the end of the sidebar's account row, and the panel it opens.
 * The ring shows what is LEFT of the tightest allowance, the same reading as the quota page: full means
 * untouched. Data comes from the shared account-quota query, which the account events, window focus and
 * plan changes already refresh; only an open panel polls.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { toast } from 'sonner';

import { ResetCardDialog } from '@/components/dialog/ResetCardDialog';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { requestQuotaRefresh } from '@/lib/accountSync';
import { subscriptionName } from '@/lib/coveySubscriptions';
import { allowanceItems, allowanceLevel, nextResetDelay, shortResetTime, tightestAllowance, usableCards, type AllowanceItem, type AllowanceLevel } from '@/lib/quotaDisplay';
import type { BuiltinQuota } from '@/lib/tochatModels';
import { cn } from '@/lib/utils';

const RADIUS = 7;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** The service needs a moment past the exact time to count a returned allowance. */
const RESET_GRACE_MS = 2000;
const MAX_TIMER_MS = 2 ** 31 - 1;

const TONE: Record<AllowanceLevel, string> = {
	normal: 'text-primary',
	low: 'text-amber-500',
	empty: 'text-destructive',
};
const TEXT_TONE: Record<AllowanceLevel, string> = {
	normal: 'text-foreground',
	low: 'text-amber-700 dark:text-amber-400',
	empty: 'text-destructive',
};

function subscribeOnline(listener: () => void) {
	window.addEventListener('online', listener);
	window.addEventListener('offline', listener);
	return () => {
		window.removeEventListener('online', listener);
		window.removeEventListener('offline', listener);
	};
}

function Ring({ item, dimmed }: { item: AllowanceItem | null; dimmed: boolean }) {
	const level = item ? allowanceLevel(item.remainingPercent) : null;
	const left = item ? Math.min(100, Math.max(0, item.remainingPercent)) / 100 : 0;
	return (
		<svg viewBox="0 0 18 18" className={cn('size-[18px]', dimmed && 'opacity-50')} aria-hidden>
			<circle cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" stroke="currentColor"
				strokeOpacity={level === 'empty' ? 1 : 0.28} strokeDasharray={item ? undefined : '2 2.4'} className={level === 'empty' ? TONE.empty : undefined} />
			{level && level !== 'empty' && <circle cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" stroke="currentColor" strokeLinecap={left > 0.9 ? 'butt' : 'round'}
				strokeDasharray={`${Math.max(left * CIRCUMFERENCE, 1)} ${CIRCUMFERENCE}`} transform="rotate(-90 9 9)" className={TONE[level]} />}
			{/* Used up is told by shape as well as color. */}
			{level === 'empty' && <path d="M9 5.8v3.9M9 12.1v.1" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={TONE.empty} />}
		</svg>
	);
}

export function SidebarQuota({ account, triggerRef, onViewAll }: {
	account: ReturnType<typeof useAccountQuota>;
	triggerRef: RefObject<HTMLButtonElement | null>;
	onViewAll: () => void;
}) {
	const { t, i18n } = useTranslation();
	const client = useQueryClient();
	const [open, setOpen] = useState(false);
	const [card, setCard] = useState<string | null>(null);
	const keepFocus = useRef(false);
	const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine);
	// Read-only: the model list already keeps this copy fresh while a conversation is open.
	const builtin = useQuery<BuiltinQuota>({ queryKey: ['builtin-quota'], enabled: false }).data;

	const quota = account.data;
	const items = allowanceItems(quota, builtin?.covey);
	const tightest = tightestAllowance(items);
	const level = tightest && allowanceLevel(tightest.remainingPercent);
	const number = new Intl.NumberFormat(formatLocale(i18n.language), { maximumFractionDigits: 0 });
	const nameOf = (item: AllowanceItem) => t(item.key === 'covey' ? 'workspaceMode.quotaTitle' : `subscription.${item.key}`);
	const percentOf = (item: AllowanceItem) => t('quotaSettings.remainingPercent', { value: number.format(Math.floor(item.remainingPercent)) });
	const levelText = { normal: null, low: t('quotaSettings.low'), empty: t('quotaSettings.empty') };

	// The model list noticed a change the account events missed: read the overview once.
	const builtinReading = builtin ? [builtin.subscription?.planId, ...builtin.windows.map(window => `${window.key}:${window.remainingPercent}`)].join('|') : null;
	const lastReading = useRef(builtinReading);
	useEffect(() => {
		const previous = lastReading.current;
		lastReading.current = builtinReading;
		if (previous && builtinReading && previous !== builtinReading) void client.invalidateQueries({ queryKey: ['account-quota'] }, { cancelRefetch: false });
	}, [builtinReading, client]);

	// One read when the next allowance starts to return.
	const updatedAt = account.dataUpdatedAt;
	const resetKey = items.map(item => item.resetAt).join('|');
	useEffect(() => {
		const delay = nextResetDelay(resetKey.split('|').map(resetAt => ({ key: 'week', remainingPercent: 0, resetAt: resetAt || null })));
		if (delay === null) return;
		const timer = setTimeout(() => void client.invalidateQueries({ queryKey: ['account-quota'] }), Math.min(delay + RESET_GRACE_MS, MAX_TIMER_MS));
		return () => clearTimeout(timer);
	}, [resetKey, updatedAt, client]);

	// Signing in as someone else remounts this closed: the shared reader stops polling with it.
	const { setLive } = account;
	useEffect(() => () => setLive(false), [setLive]);

	const stale = !!quota && (!online || account.isError);
	const updated = updatedAt ? new Intl.DateTimeFormat(formatLocale(i18n.language), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(updatedAt) : '';
	const notice = !online ? (quota ? t('quotaSettings.offlineStale', { time: updated }) : t('quotaSettings.offline'))
		: account.isError ? (quota ? t('quotaSettings.stale', { time: updated }) : t('quotaSettings.loadFailed'))
		: null;
	const label = tightest
		? [t('quotaSettings.ringLabel', { name: nameOf(tightest), percent: percentOf(tightest) }), level && levelText[level], stale && notice].filter(Boolean).join(t('quotaSettings.ringSeparator'))
		: `${t('quotaSettings.title')}${t('quotaSettings.ringSeparator')}${notice ?? t(account.isPending ? 'applicationModes.quotaLoading' : 'quotaSettings.emptyUsage')}`;

	const cards = usableCards(quota?.cards);
	const nextCard = cards.at(0);
	const cardReady = !!quota?.workAllowed && quota.windows.length > 0 && !stale;

	return (
		<>
			<Popover open={open} onOpenChange={next => {
				setOpen(next);
				setLive(next);
				if (next) requestQuotaRefresh();
			}}>
				<PopoverTrigger asChild>
					<button ref={triggerRef} type="button" aria-label={label} title={open ? undefined : label} data-testid="sidebar-quota"
						data-level={level ?? 'unknown'} data-percent={tightest ? Math.floor(tightest.remainingPercent) : undefined} data-stale={stale || undefined}
						className="inline-flex size-10 shrink-0 cursor-default items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-(--row-hover) focus-visible:bg-(--row-hover) focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-(--row-hover)">
						<Ring item={tightest} dimmed={stale} />
					</button>
				</PopoverTrigger>
				<PopoverContent side="top" align="end" sideOffset={8} collisionPadding={12} data-testid="sidebar-quota-panel" aria-label={t('quotaSettings.title')}
					className="w-90 max-w-[calc(100vw-24px)] gap-0 p-4"
					onCloseAutoFocus={event => { if (keepFocus.current) { event.preventDefault(); keepFocus.current = false; } }}>
					<div className="flex items-center justify-between gap-3">
						<h2 className="min-w-0 truncate text-[13px] text-muted-foreground">{t('quotaSettings.title')}{quota && ` · ${subscriptionName(quota.subscription)}`}</h2>
						<button type="button" data-testid="sidebar-quota-view-all" className="-my-1 -me-1.5 inline-flex shrink-0 cursor-default items-center gap-1 rounded-md px-1.5 py-1 text-[13px] text-foreground outline-none hover:bg-(--row-hover) focus-visible:ring-2 focus-visible:ring-ring"
							onClick={() => { keepFocus.current = true; setOpen(false); setLive(false); onViewAll(); }}>
							{t('quotaSettings.viewAll')}<ArrowRight className="size-3.5" aria-hidden />
						</button>
					</div>
					{notice && <div role="status" className="mt-3 flex items-center gap-2 rounded-lg bg-muted py-1.5 ps-3 pe-1.5 text-xs leading-[18px] text-muted-foreground">
						<span className="min-w-0 flex-1 py-0.5">{notice}</span>
						{online && <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t('quotaSettings.refresh')} title={t('quotaSettings.refresh')} disabled={account.isFetching} onClick={() => void account.refetch()}>
							<RefreshCw className={cn('size-3.5', account.isFetching && 'animate-spin')} />
						</Button>}
					</div>}
					{!quota && !notice && (
						<SkeletonGroup label={t('applicationModes.quotaLoading')} data-testid="sidebar-quota-skeleton">
							{[0, 1].map(row => (
								<div key={row} className="mt-3.5">
									<div className="flex h-5 items-center justify-between gap-2"><Skeleton className="h-3.5 w-16" /><Skeleton className="h-3.5 w-10" /></div>
									<Skeleton className="mt-1.5 h-1.5 w-full rounded-full" />
								</div>
							))}
						</SkeletonGroup>
					)}
					{quota && items.length === 0 && <p className="mt-3 text-[13px] leading-5 text-muted-foreground">{t(quota.workAllowed ? 'quotaSettings.emptyUsage' : 'subscription.workRequiresPro')}</p>}
					{nextCard && <div data-testid="sidebar-quota-card" className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2.5">
						<div className="min-w-0 text-xs leading-[18px]">
							<p className="text-[13px] text-foreground">{t('quotaSettings.resetCards')}{cards.length > 1 && ` × ${number.format(cards.length)}`}</p>
							<p className="text-muted-foreground">{t('quotaSettings.cardExpires', { time: shortResetTime(new Date(nextCard.expires_at).toISOString(), formatLocale(i18n.language)) })}</p>
						</div>
						<Button size="sm" variant="outline" disabled={!cardReady} onClick={() => { keepFocus.current = true; setOpen(false); setLive(false); setCard(nextCard.id); }}>{t('quotaSettings.use')}</Button>
					</div>}
					{items.map(item => {
						const itemLevel = allowanceLevel(item.remainingPercent);
						const returns = shortResetTime(item.resetAt, formatLocale(i18n.language));
						const id = `sidebar-quota-${item.key}`;
						return (
							<div key={item.key} data-testid={id} className="mt-3.5">
								<div className="flex flex-wrap items-baseline gap-x-2 text-[13px] leading-5">
									<span id={id} className="me-auto text-foreground">{nameOf(item)}</span>
									{returns && <span className="text-xs text-muted-foreground tabular-nums">{t('quotaSettings.returns', { time: returns })}</span>}
									<span className={cn('tabular-nums', TEXT_TONE[itemLevel])}>{itemLevel === 'empty' ? levelText.empty : percentOf(item)}</span>
								</div>
								<progress aria-labelledby={id} value={item.remainingPercent} max={100}
									className={cn('mt-1.5 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-foreground/10 [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-current', TONE[itemLevel])} />
								{itemLevel === 'low' && <p className={cn('mt-1 text-xs leading-[18px]', TEXT_TONE.low)}>{levelText.low}</p>}
							</div>
						);
					})}
				</PopoverContent>
			</Popover>
			<ResetCardDialog cardId={card} ready={cardReady} reset={account.resetWithCard}
				onClose={() => { setCard(null); triggerRef.current?.focus({ preventScroll: true }); }}
				onResult={result => {
					if (result.error) { toast.error(t(result.key)); void account.refetch(); }
					else toast.success(t(result.key));
				}} />
		</>
	);
}
