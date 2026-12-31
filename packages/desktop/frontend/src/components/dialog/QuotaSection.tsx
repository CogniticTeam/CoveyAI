import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { ResetCardDialog, type ResetCardFeedback } from './ResetCardDialog';
import { Disclosure, Group, PageHeader, Row } from './settings/shared';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { type QuotaOverview, useAccountQuota } from '@/hooks/useAccountQuota';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { subscriptionName } from '@/lib/coveySubscriptions';
import type { BuiltinQuota, CoveyAllowance } from '@/lib/tochatModels';
import { fetchBuiltinQuota } from '@/utils/modelSync';

/** One allowance: its name, what is left in percent, a bar, and when it returns. The amounts are never shown. */
function AllowanceRow({ id, label, remainingPercent, returns, formatNumber }: { id: string; label: string; remainingPercent: number; returns?: string | null; formatNumber: (value: number) => string }) {
	const { t } = useTranslation();
	return (
		<div data-settings-row className="border-b border-border py-3 last:border-b-0">
			<div className="flex items-baseline justify-between gap-3 text-sm">
				<span id={id}>{label}</span>
				<span className="tabular-nums">{t('quotaSettings.remainingPercent', { value: formatNumber(Math.floor(remainingPercent)) })}</span>
			</div>
			<progress aria-labelledby={id} value={remainingPercent} max={100} className="mt-2 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary" />
			{returns && <p className="mt-1.5 text-xs leading-[18px] text-muted-foreground">{returns}</p>}
		</div>
	);
}

/** Covey 模式月额度（服务端 /tochat/quota 的 covey 字段）。与模型列表共用 builtin-quota 缓存。 */
function CoveyAllowanceSection({ covey, formatDate, formatNumber }: { covey: Extract<CoveyAllowance, { source: 'monthly' }>; formatDate: (value: Date) => string; formatNumber: (value: number) => string }) {
	const { t } = useTranslation();
	return (
		<Group data-testid="quota-covey">
			<AllowanceRow id="quota-covey" label={t('workspaceMode.quotaTitle')} remainingPercent={covey.remainingPercent}
				returns={`${t('workspaceMode.quotaResets', { time: formatDate(new Date(covey.resetsAt)) })} · ${t('workspaceMode.quotaChatFree')}`} formatNumber={formatNumber} />
		</Group>
	);
}

function ResetCards({ quota, ready, formatDate, reset, reload }: {
	quota: QuotaOverview;
	ready: boolean;
	formatDate: (value: number) => string;
	reset: (cardId: string) => Promise<void>;
	reload: () => void;
}) {
	const { t } = useTranslation();
	const [selection, setSelection] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<ResetCardFeedback>();
	const cards = quota.cards.filter(card => card.status === 'available');

	// Nothing to use and nothing used: most accounts never get a card, so the group stays away.
	if (!cards.length && !quota.history.length && !feedback) return null;
	return (
		<>
			<Group title={t('quotaSettings.resetCards')}>
				{feedback && <p role={feedback.error ? 'alert' : 'status'} className={`border-b border-border py-2.5 text-[13px] ${feedback.error ? 'text-destructive' : 'text-muted-foreground'}`}>{t(feedback.key)}</p>}
				{cards.map(card => (
					<Row key={card.id} title={t('quotaSettings.cardExpires', { time: formatDate(card.expires_at) })}>
						<Button size="sm" variant="outline" disabled={!ready || selection !== null} onClick={() => {
							setFeedback(undefined);
							setSelection(card.id);
						}}>{t('quotaSettings.use')}</Button>
					</Row>
				))}
				{quota.history.length > 0 && <Disclosure title={t('quotaSettings.history')}>
					<ul className="max-h-48 space-y-2 overflow-y-auto text-[13px] text-muted-foreground">
						{quota.history.map(entry => (
							<li className="flex flex-wrap items-center justify-between gap-2" key={entry.id}>
								<span>{t(entry.card_id ? 'quotaSettings.cardResetRecord' : 'quotaSettings.adminResetRecord')}</span>
								<time dateTime={new Date(entry.created_at).toISOString()}>{formatDate(entry.created_at)}</time>
							</li>
						))}
					</ul>
				</Disclosure>}
			</Group>
			<ResetCardDialog cardId={selection} ready={ready} reset={reset} onClose={() => setSelection(null)}
				onResult={result => { setFeedback(result); if (result.error) reload(); }} />
		</>
	);
}

export function QuotaSection({ onViewPlans }: { onViewPlans: () => void }) {
	const { t, i18n } = useTranslation();
	const account = useAccountQuota();
	const quota = account.data;
	const dates = new Intl.DateTimeFormat(formatLocale(i18n.language), { dateStyle: 'medium', timeStyle: 'short' });
	const days = new Intl.DateTimeFormat(formatLocale(i18n.language), { dateStyle: 'medium' });
	const number = new Intl.NumberFormat(formatLocale(i18n.language), { maximumFractionDigits: 0 });
	const builtin = useQuery({
		queryKey: ['builtin-quota'],
		enabled: account.signedIn,
		refetchOnMount: 'always',
		queryFn: async () => {
			const response = await fetchBuiltinQuota(AbortSignal.timeout(15000));
			if (!response.ok) throw Error('Built-in models unavailable');
			return await response.json() as BuiltinQuota;
		},
	});
	const covey = builtin.data?.covey;
	const refresh = () => { void account.refetch(); void builtin.refetch(); };

	return (
		<section data-testid="quota-page">
			<PageHeader title={t('quotaSettings.title')}>
				<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t('quotaSettings.refresh')} title={t('quotaSettings.refresh')} disabled={!account.signedIn || account.isFetching} onClick={refresh}>
					<RefreshCw className={account.isFetching ? 'animate-spin' : ''} />
				</Button>
				<Button variant="outline" size="sm" onClick={onViewPlans}>{t('quotaSettings.viewPlans')}</Button>
			</PageHeader>
			{!account.signedIn && <p role="status" className="text-sm text-muted-foreground">{t('quotaSettings.signIn')}</p>}
			{account.signedIn && account.isPending && (
				// The plan row and two allowance rows, as they will stand.
				<SkeletonGroup label={t('applicationModes.quotaLoading')} data-testid="quota-skeleton">
					<Group><div className="flex min-h-11 items-center justify-between gap-6 py-2.5"><Skeleton className="h-4 w-20" /><Skeleton className="h-4 w-14" /></div></Group>
					<Group>
						<Skeleton className="mb-1 h-3.5 w-24" />
						{[0, 1].map(row => (
							<div key={row} className="border-b border-border py-3 last:border-b-0">
								<div className="flex items-center justify-between gap-3"><Skeleton className="h-4 w-16" /><Skeleton className="h-4 w-20" /></div>
								<Skeleton className="mt-2.5 h-1.5 w-full rounded-full" />
								<Skeleton className="mt-2.5 h-3 w-36" />
							</div>
						))}
					</Group>
				</SkeletonGroup>
			)}
			{account.isError && <p role="alert" className="mb-4 rounded-lg bg-muted px-3 py-2.5 text-[13px] text-foreground">{t('quotaSettings.loadFailed')}</p>}
			{quota && <>
				<Group>
					<Row title={t('quotaSettings.currentPlan')} description={quota.subscription ? t('subscription.expires', { time: days.format(new Date(quota.subscription.expiresAt)) }) : undefined}>
						<span className="text-sm font-medium">{subscriptionName(quota.subscription)}</span>
					</Row>
				</Group>
				<Group title={t(quota.sharedPool ? 'quotaSettings.sharedPool' : 'quotaSettings.usage')}>
					{quota.windows.length === 0 && <p className="py-3 text-[13px] text-muted-foreground">{t(quota.workAllowed ? 'quotaSettings.emptyUsage' : 'subscription.workRequiresPro')}</p>}
					{quota.windows.map(window => <AllowanceRow key={window.key} id={`quota-window-${window.key}`} label={t(`subscription.${window.key}`)} remainingPercent={window.remainingPercent}
						returns={window.resetAt ? t('subscription.nextRelease', { time: dates.format(new Date(window.resetAt)) }) : null} formatNumber={value => number.format(value)} />)}
					{!quota.sharedPool && <p className="py-2.5 text-xs text-muted-foreground">{t('subscription.chatFree')}</p>}
				</Group>
				{covey?.source === 'monthly' && <CoveyAllowanceSection covey={covey} formatDate={value => dates.format(value)} formatNumber={value => number.format(value)} />}
				<ResetCards
					key={account.accountVersion}
					quota={quota}
					ready={quota.workAllowed && quota.windows.length > 0 && !account.isError}
					formatDate={value => dates.format(value)}
					reset={account.resetWithCard}
					reload={refresh}
				/>
			</>}
		</section>
	);
}
