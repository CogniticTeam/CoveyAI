import { useEffect } from 'react';

import type { ImageModel } from '@/api/images';
import type { useAccountQuota } from '@/hooks/useAccountQuota';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { requestQuotaRefresh } from '@/lib/accountSync';
import { subscriptionTiers } from '@/lib/coveySubscriptions';
import { openSettings } from '@/lib/openSettings';
import { allowanceItems, nextResetDelay, shortResetTime, tightestAllowance } from '@/lib/quotaDisplay';

const LINK = 'rounded-sm text-foreground underline decoration-border underline-offset-3 hover:decoration-current';

/** What is left of the shared allowance, and about how much of it one picture takes. Never an amount of Credits. */
export function ImageUsage({ quota, model, resolution, online }: { quota: ReturnType<typeof useAccountQuota>['data']; model: ImageModel | null; resolution: string | null; online: boolean }) {
	const { t, i18n } = useTranslation();
	const items = allowanceItems(quota), tightest = tightestAllowance(items), delay = nextResetDelay(items);
	useEffect(() => {
		if (delay === null || delay > 2 ** 31 - 3000) return;
		const timer = setTimeout(() => requestQuotaRefresh(), delay + 2000);
		return () => clearTimeout(timer);
	}, [delay]);
	if (!online) return <span role="status">{t('images.usage.offline')}</span>;
	if (!tightest) return null;
	const canUpgrade = quota?.subscription?.planId !== subscriptionTiers.at(-1)?.id;
	const upgrade = canUpgrade && <button type="button" className={LINK} onClick={() => openSettings('subscription')}>{t('images.usage.upgrade')}</button>;
	if (tightest.remainingPercent <= 0) {
		const time = shortResetTime(tightest.resetAt, formatLocale(i18n.language));
		return <span role="status" data-testid="image-usage" data-level="empty">{time ? t('images.usage.emptyUntil', { time }) : t('images.usage.empty')} {upgrade}</span>;
	}
	const size = model?.resolutions.find(item => item.id === resolution) ?? model?.resolutions.find(item => item.default) ?? model?.resolutions[0];
	const share = size?.usage?.fiveHourPercent, fiveHour = items.find(item => item.key === 'fiveHour');
	const percent = (value: number) => new Intl.NumberFormat(formatLocale(i18n.language), { maximumFractionDigits: value < 1 ? 1 : 0 }).format(value);
	const short = share && fiveHour && fiveHour.remainingPercent < share;
	return (
		<span data-testid="image-usage" data-level={short ? 'short' : 'normal'}>
			{t(`images.usage.${tightest.key === 'fiveHour' ? 'fiveHour' : 'other'}`, { percent: percent(tightest.remainingPercent) })}
			{share && tightest.key === 'fiveHour' ? t('images.usage.each', { share: percent(share) }) : null}
			{short ? <> {upgrade}</> : null}
		</span>
	);
}
