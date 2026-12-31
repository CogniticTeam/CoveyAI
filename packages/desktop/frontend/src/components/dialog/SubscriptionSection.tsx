import { Check } from 'lucide-react';
import { useState } from 'react';

import { AfdianPurchase, AppStoreNotice, ClaimDialog, PaymentDialog } from './AfdianPurchase';
import { Group, PageHeader, Row } from './settings/shared';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useAfdianOffers } from '@/hooks/useAfdianOffers';
import { formatLocale, isRightToLeft } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { readPendingPayment } from '@/lib/afdian';
import { planAllowance, planCredits, planTitle, subscriptionName, subscriptionTiers } from '@/lib/coveySubscriptions';
import { useRemoteContent } from '@/lib/remoteContent';
import { cn } from '@/lib/utils';

const tierRank = (id: string | null) => subscriptionTiers.findIndex(tier => tier.id === id);
const proRank = tierRank('pro');
type Tier = (typeof subscriptionTiers)[number];

/** Everything up to Pro differs in kind; the plans above it are Pro with a larger allowance. */
const mainTiers = subscriptionTiers.slice(0, proRank + 1);
const largerTiers = subscriptionTiers.slice(proRank + 1);
const modelsKey = (id: string) => id === 'free' || id === 'plus' ? 'basic' : id === 'ultra' ? 'max20' : id;

/** `onSignIn` is for a page that can be read without an account; `note` says what differs where it is shown. */
export function SubscriptionSection({ onViewQuota, onSignIn, note }: { onViewQuota?: () => void; onSignIn?: () => void; note?: string }) {
	const { t, i18n } = useTranslation();
	const account = useAccountQuota();
	// Pro is the first plan with Claude Sonnet and Opus, so it is the suggested step up unless the service names another.
	const suggested = useRemoteContent().plans.recommended;
	const recommendedTier = suggested && tierRank(suggested) > 0 ? suggested : 'pro', recommendedRank = tierRank(recommendedTier);
	const { data } = account;
	const currentId = data ? data.subscription?.planId ?? 'free' : null;
	const currentRank = tierRank(currentId);
	// Without a connection the request waits instead of failing; to the reader that is the same.
	const unread = !data && (account.isError || account.isPaused);
	const guest = !account.signedIn && !!onSignIn;
	const { offers, pending, failed, retry } = useAfdianOffers(currentId, !!data || unread || guest);
	const appStore = offers?.appStore ?? null;
	const loading = account.signedIn && !data && !unread;
	const settling = loading || pending;
	const [claiming, setClaiming] = useState(false);
	const [payment, setPayment] = useState(readPendingPayment), [checking, setChecking] = useState(false);
	const refreshPayment = () => setPayment(readPendingPayment());

	const money = (value: number, currency: 'USD' | 'CNY') => {
		const rightToLeft = isRightToLeft(i18n.language);
		const price = new Intl.NumberFormat(rightToLeft ? 'en-US' : formatLocale(i18n.language), {
			style: 'currency', currency, currencyDisplay: 'narrowSymbol',
			minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
		}).format(value);
		// Kept together from left to right inside Arabic text.
		return rightToLeft ? `\u2066${price}\u2069` : price;
	};
	const day = (time: number | string) => new Intl.DateTimeFormat(formatLocale(i18n.language), { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(time));
	const number = new Intl.NumberFormat(formatLocale(i18n.language));

	const features = (tier: Tier) => {
		const allowance = planAllowance(tier.id), credits = planCredits(tier.id);
		const list = [
			allowance
				? t(allowance.atLeast ? 'subscription.allowance.atLeast' : 'subscription.allowance.times', { base: allowance.base, times: number.format(allowance.times) })
				: t('subscription.allowance.base'),
			t(`subscription.models.${modelsKey(tier.id)}`),
		];
		if (credits && !credits.fiveHour) list.push(t('subscription.allowance.noFiveHour'));
		if (tierRank(tier.id) <= proRank) {
			const level = tier.id === 'free' ? 'free' : 'paid';
			list.push(...['context', 'attachments', 'memories'].map(key => t(`subscription.included.${level}.${key}`)));
		}
		return list;
	};

	const card = (tier: Tier) => {
		const rank = tierRank(tier.id);
		const current = tier.id === currentId;
		const recommended = !loading && tier.id === recommendedTier && currentRank < recommendedRank;
		// The large price is the one the button charges. With an App Store subscription that is the App Store's.
		const offer = offers?.plans.find(plan => plan.id === tier.id);
		const yuan = offer && !appStore ? offer : null;
		const dollars = money(tier.monthlyUSD, 'USD');
		const year = tier.yearlyUSD ? money(tier.yearlyUSD, 'USD') : null;
		const priceNote = yuan
			? t(year ? 'subscription.appStorePriceYear' : 'subscription.appStorePrice', { price: dollars, year })
			: year && t('subscription.orYearly', { price: year });
		return (
			<li key={tier.id} className="flex">
				<article
					aria-labelledby={`plan-${tier.id}`}
					aria-current={current ? 'true' : undefined}
					data-plan={tier.id}
					className={cn('flex w-full min-w-0 flex-col rounded-xl border bg-card p-4', current ? 'border-primary shadow-[0_0_0_1px_var(--primary)]' : 'border-border')}
				>
					<div className="flex min-h-6 items-center justify-between gap-2">
						<h4 id={`plan-${tier.id}`} className="text-sm font-semibold leading-6"><bdi>{planTitle(tier.id)}</bdi></h4>
						{(current || recommended) && (
							<span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4', current ? 'bg-primary text-primary-foreground' : 'bg-foreground/8 text-foreground')}>
								{t(current ? 'subscription.current' : 'subscription.recommended')}
							</span>
						)}
					</div>
					{settling ? <Skeleton className="mb-5 mt-3 h-6 w-20" /> : <>
						<p className="mt-1 flex items-baseline gap-1">
							<span className="text-2xl font-semibold leading-8 tracking-tight tabular-nums">{yuan ? money(Number(yuan.price), 'CNY') : tier.monthlyUSD === 0 && offers && !appStore ? money(0, 'CNY') : dollars}</span>
							{tier.monthlyUSD > 0 && <span className="text-xs text-muted-foreground">{t('subscription.perMonth')}</span>}
						</p>
						{/* The main row keeps the line, so its three lists start level. */}
						{(priceNote || rank <= proRank) && <p className="min-h-5 text-xs leading-5 text-muted-foreground tabular-nums @max-xl:empty:hidden">{priceNote}</p>}
					</>}
					<ul className="mt-3 grid gap-x-4 gap-y-1.5 text-xs leading-5 @max-xl:grid-cols-2">
						{features(tier).map((text, index) => (
							<li key={text} data-plan-allowance={index === 0 || undefined} className={cn('flex items-start gap-1.5', index === 0 ? 'font-medium' : 'text-muted-foreground')}>
								<Check className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" aria-hidden />
								<span className="min-w-0">{text}</span>
							</li>
						))}
					</ul>
					<div className="mt-auto pt-4 empty:hidden">
						{settling && tier.monthlyUSD > 0 && <Skeleton className="h-8 w-full rounded-lg" />}
						<AfdianPurchase plan={offer} current={current} primary={recommended} onSignIn={guest ? onSignIn : undefined} onChange={refreshPayment} />
					</div>
				</article>
			</li>
		);
	};

	const buyable = !!offers?.plans.some(plan => !plan.blocked);
	const grid = 'grid grid-cols-1 gap-3 @xl:grid-cols-3';
	const statusNote = !data ? null
		: appStore && !appStore.inactive ? t('subscription.afdian.appStorePlan', { plan: appStore.plan, time: day(appStore.expiresAt) })
			: data.subscription ? t('subscription.status.until', { time: day(data.subscription.expiresAt) })
				: t('subscription.none');

	return (
		<section data-testid="subscription-page" className="@container">
			<PageHeader title={t('subscription.pageTitle')} />

			<div data-testid="subscription-status" className="mb-6 rounded-xl bg-muted/60">
				<div className="flex min-h-16 items-center justify-between gap-4 px-4 py-3">
					{data ? <>
						<div className="min-w-0">
							<p className="text-[15px] font-semibold leading-[22px]">{subscriptionName(data.subscription)}</p>
							<p className="text-xs leading-[18px] text-muted-foreground">{statusNote}</p>
						</div>
						{onViewQuota && <Button variant="outline" size="sm" onClick={onViewQuota}>{t('quotaSettings.viewQuota')}</Button>}
					</> : unread ? <>
						<p role="alert" className="text-[13px] leading-5">{t('subscription.status.loadFailed')}</p>
						<Button variant="outline" size="sm" disabled={account.isFetching} onClick={() => { void account.refetch(); if (failed) retry(); }}>{t('subscription.status.retry')}</Button>
					</> : account.signedIn ? (
						<SkeletonGroup className="space-y-2"><Skeleton className="h-4 w-16" /><Skeleton className="h-3 w-36" /></SkeletonGroup>
					) : <>
						<p role="status" className="text-[13px] leading-5 text-muted-foreground">{t('subscription.status.signIn')}</p>
						{onSignIn && <Button variant="outline" size="sm" onClick={onSignIn}>{t('subscription.status.signInAction')}</Button>}
					</>}
				</div>
				{appStore && <AppStoreNotice plan={appStore} showPlan={appStore.inactive || !data} />}
			</div>

			<ul className={grid} aria-label={t('subscription.plan')}>{mainTiers.map(card)}</ul>

			<div className="mb-2.5 mt-6 flex flex-wrap items-baseline gap-x-2">
				<h3 id="subscription-more" className="text-[13px] font-medium leading-5">{t('subscription.more.title')}</h3>
				<p className="text-xs leading-5 text-muted-foreground">{t('subscription.more.note')}</p>
			</div>
			<ul className={grid} aria-labelledby="subscription-more">{largerTiers.map(card)}</ul>

			{(note || buyable) && <p className="mt-3 text-xs leading-5 text-muted-foreground">{note}{note && buyable && <br />}{buyable && t('subscription.afdian.note')}</p>}

			<Group className="mt-6">
				{offers && !guest && (
					<Row title={<h3>{t('subscription.afdian.haveOrder')}</h3>} description={t('subscription.afdian.haveOrderNote')}>
						{payment && <Button variant="outline" size="sm" onClick={() => setChecking(true)}>{t('subscription.afdian.checkStatus')}</Button>}
						<Button variant="outline" size="sm" onClick={() => setClaiming(true)}>{t('subscription.afdian.enterOrder')}</Button>
					</Row>
				)}
				{failed && !unread && (
					<Row role="alert" title={t('subscription.afdian.unread')} description={t('subscription.afdian.unreadNote')}>
						<Button variant="outline" size="sm" onClick={retry}>{t('subscription.status.retry')}</Button>
					</Row>
				)}
				<Row title={<h3>{t('subscription.appStoreOnly')}</h3>} description={t('subscription.appStoreNote')} />
			</Group>
			{checking && payment && <PaymentDialog checkout={payment} onClose={() => { setChecking(false); refreshPayment(); }} onOrderNumber={() => { setChecking(false); refreshPayment(); setClaiming(true); }} />}
			{claiming && <ClaimDialog onClose={() => setClaiming(false)} />}
		</section>
	);
}
