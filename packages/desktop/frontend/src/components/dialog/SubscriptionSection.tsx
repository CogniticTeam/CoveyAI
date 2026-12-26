import { AlignLeft, Brain, Check, Clock, Gauge, Paperclip, Sparkles } from 'lucide-react';

import { PageHeader, Row } from './settings/shared';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useTranslation } from '@/i18n/useI18n';
import { planAllowance, subscriptionTiers } from '@/lib/coveySubscriptions';
import { cn } from '@/lib/utils';

// Pro is the first plan with Claude Sonnet and Opus, so it is the suggested step up.
const recommendedTier = 'pro';

export function SubscriptionSection() {
	const { t, i18n } = useTranslation();
	const { data } = useAccountQuota();
	const price = (value: number) => new Intl.NumberFormat(i18n.language, {
		style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
		minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
	}).format(value);
	const number = new Intl.NumberFormat(i18n.language);
	const currentId = data ? data.subscription?.planId ?? 'free' : null;
	const currentRank = subscriptionTiers.findIndex(tier => tier.id === currentId);
	const recommendedRank = subscriptionTiers.findIndex(tier => tier.id === recommendedTier);
	const allowanceText = (id: string) => {
		const allowance = planAllowance(id);
		return allowance
			? t(allowance.atLeast ? 'subscription.allowance.atLeast' : 'subscription.allowance.times', { base: allowance.base, times: number.format(allowance.times) })
			: t('subscription.allowance.base');
	};

	return (
		<section data-testid="subscription-page">
			<PageHeader title={t('subscription.pageTitle')} />

			<ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,13rem),1fr))]" aria-label={t('subscription.plan')}>
				{subscriptionTiers.map((tier, rank) => {
					const current = tier.id === currentId;
					const recommended = !current && tier.id === recommendedTier && currentRank < recommendedRank;
					return (
						<li key={tier.id} className="flex">
							<article
								aria-labelledby={`plan-${tier.id}`}
								aria-current={current ? 'true' : undefined}
								data-plan={tier.id}
								className={cn(
									'relative flex w-full flex-col rounded-2xl border bg-card p-4 transition-colors',
									current ? 'border-primary shadow-[0_0_0_1px_var(--primary)]' : 'border-border',
									!current && rank < currentRank && 'opacity-70',
								)}
							>
								<div className="flex min-h-6 items-center justify-between gap-2">
									<h4 id={`plan-${tier.id}`} className="text-[15px] font-semibold leading-6">{tier.name}</h4>
									{current && (
										<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium leading-4 text-primary-foreground">
											<Check className="size-3" aria-hidden />{t('subscription.current')}
										</span>
									)}
									{recommended && (
										<span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium leading-4 text-muted-foreground">{t('subscription.recommended')}</span>
									)}
								</div>

								<div className="mt-2 flex items-baseline gap-1">
									<span className="text-2xl font-semibold leading-8 tracking-tight tabular-nums">{price(tier.monthlyUSD)}</span>
									{tier.monthlyUSD > 0 && <span className="text-xs text-muted-foreground">{t('subscription.perMonth')}</span>}
								</div>
								<p className="min-h-5 text-xs leading-5 text-muted-foreground tabular-nums">
									{tier.yearlyUSD ? t('subscription.orYearly', { price: price(tier.yearlyUSD) }) : null}
								</p>

								<ul className="mt-2 space-y-1.5 border-t border-border pt-3 text-xs leading-5">
									<li className="flex items-start gap-1.5" data-plan-allowance>
										<Gauge className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" aria-hidden />
										{allowanceText(tier.id)}
									</li>
									{tier.credits && !tier.credits.fiveHour && (
										<li className="flex items-start gap-1.5" data-plan-no-short-window>
											<Clock className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" aria-hidden />
											{t('subscription.allowance.noFiveHour')}
										</li>
									)}
									<li className="flex items-start gap-1.5 text-muted-foreground">
										<Sparkles className="mt-[3px] size-3.5 shrink-0" aria-hidden />
										{t(`subscription.models.${tier.id === 'free' || tier.id === 'plus' ? 'basic' : tier.id === 'pro' || tier.id === 'max5' ? 'pro' : 'all'}`)}
									</li>
								</ul>
							</article>
						</li>
					);
				})}
			</ul>

			<section aria-labelledby="subscription-included" className="settings-group mt-7">
				<h3 id="subscription-included" className="settings-group-title">{t('subscription.included.title')}</h3>
				<div className="settings-group-body py-3">
					<ul className="grid gap-x-6 gap-y-1.5 text-[13px] leading-5 sm:grid-cols-2">
						<li className="flex items-center gap-2"><AlignLeft className="size-3.5 text-muted-foreground" aria-hidden />{t('subscription.included.context')}</li>
						<li className="flex items-center gap-2"><Paperclip className="size-3.5 text-muted-foreground" aria-hidden />{t('subscription.included.attachments')}</li>
						<li className="flex items-center gap-2"><Brain className="size-3.5 text-muted-foreground" aria-hidden />{t('subscription.included.memories')}</li>
					</ul>
					<p className="mt-2 text-xs leading-5 text-muted-foreground">{t('subscription.included.free')}</p>
				</div>
				<div className="border-t border-border">
					<Row title={<h3>{t('subscription.appStoreOnly')}</h3>} description={t('subscription.appStoreNote')} />
				</div>
			</section>
		</section>
	);
}
