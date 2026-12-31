import { useQuery } from '@tanstack/react-query';
import { CircleCheck, Clock, ExternalLink, Info, RotateCcw } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { announceAccountChange, SUBSCRIPTION_CHANGED } from '@/lib/accountSync';
import { afdian, AfdianError, savePendingPayment, type AfdianOrder, type AfdianPlan, type AppStorePlan, type PendingPayment } from '@/lib/afdian';
import { finishPaymentPage, preparePaymentPage, showPaymentInBrowser, showPaymentPage } from '@/lib/paymentPage';
import { followPayment, isPaid } from '@/lib/paymentReturn';

const KNOWN = new Set(['higher_plan', 'app_store', 'price_changed', 'too_many_orders', 'invalid_order', 'not_found', 'other_account', 'too_many_attempts']);
function useErrorText() {
	const { t } = useTranslation();
	return (error: unknown) => {
		const code = error instanceof AfdianError ? error.code : '';
		return t('subscription.afdian.pay.errors.' + (KNOWN.has(code) ? code : 'unavailable'));
	};
}

/** What became of a payment. The order number stays visible while someone may need to ask about it. */
function OrderState({ order }: { order: AfdianOrder }) {
	const { t, i18n } = useTranslation();
	const day = (time: number) => new Intl.DateTimeFormat(formatLocale(i18n.language), { year: 'numeric', month: 'long', day: 'numeric' }).format(time);
	const Icon = order.state === 'active' ? CircleCheck : order.state === 'review' || order.state === 'held' ? Clock : RotateCcw;
	const note = order.state !== 'active' ? t(`subscription.afdian.pay.${order.state}Note`)
		: !order.expiresAt ? null
			: order.upcoming ? t('subscription.afdian.pay.activeFrom', { from: day(order.startsAt!), until: day(order.expiresAt) })
				: t('subscription.afdian.pay.activeUntil', { time: day(order.expiresAt) });
	return (
		<div role="status" data-afdian-state={order.state} className="flex items-start gap-3">
			<Icon className="mt-0.5 size-5 shrink-0 text-foreground" aria-hidden />
			<div className="min-w-0 space-y-1">
				<p className="font-medium">{t(`subscription.afdian.pay.${order.state}`, { plan: order.plan })}</p>
				{note && <p className="text-[13px] leading-5 text-muted-foreground">{note}</p>}
				{order.state !== 'active' && <p className="select-text break-all text-xs tabular-nums text-muted-foreground">{t('subscription.afdian.pay.orderNo')} {order.orderNo}</p>}
			</div>
		</div>
	);
}

/** Waits for the service to confirm the order, then closes the payment page and shows what was bought. */
export function PaymentDialog({ checkout, blocked = false, onClose, onOrderNumber }: { checkout: PendingPayment; /** The payment page did not come up by itself. */ blocked?: boolean; onClose: () => void; onOrderNumber: () => void }) {
	const { t } = useTranslation();
	const [checking, setChecking] = useState(false), [checked, setChecked] = useState(false), [unopened, setUnopened] = useState(blocked), [pageLeft, setPageLeft] = useState(false);
	const { data, error, isError, refetch } = useQuery({
		queryKey: ['afdian-checkout', checkout.id], queryFn: () => afdian.status(checkout.id), retry: false, staleTime: 0,
		refetchOnWindowFocus: true, refetchIntervalInBackground: true,
		refetchInterval: ({ state }) => state.data?.order ? false : state.dataUpdateCount + state.errorUpdateCount < 60 ? 5000 : 20000,
	});
	const order = data?.order ?? null, state = order?.state, paid = isPaid(order);
	useEffect(() => {
		if (state) savePendingPayment(null);
		if (state === 'active') announceAccountChange('subscription');
	}, [state]);
	useEffect(() => {
		if (paid) { void finishPaymentPage().then(end => setPageLeft(end === 'left')); return; }
		// The service announces the plan at once; a page in the background may ask only once a minute.
		const changed = () => void refetch();
		window.addEventListener(SUBSCRIPTION_CHANGED, changed);
		return () => window.removeEventListener(SUBSCRIPTION_CHANGED, changed);
	}, [paid, refetch]);
	// Opened by another account on this computer: there is nothing to wait for here.
	const foreign = error instanceof AfdianError && error.code === 'not_found';
	useEffect(() => { if (foreign) savePendingPayment(null); }, [foreign]);
	const offline = isError || data?.checked === false;
	const check = async () => {
		setChecking(true);
		// Long enough to see that something was looked up.
		await Promise.all([refetch(), new Promise(resolve => setTimeout(resolve, 600))]);
		setChecking(false); setChecked(true);
	};
	return (
		<Dialog open onOpenChange={open => { if (!open) onClose(); }}>
			<DialogContent data-testid="afdian-payment" className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t('subscription.afdian.pay.title', { plan: checkout.plan })}</DialogTitle>
					<DialogDescription className={order ? 'sr-only' : undefined}>{t(unopened ? 'subscription.afdian.pay.unopenedNote' : 'subscription.afdian.pay.waitingNote')}</DialogDescription>
				</DialogHeader>
				{order ? <>
					<OrderState order={order} />
					{pageLeft && <p className="text-[13px] leading-5 text-muted-foreground">{t('subscription.afdian.pay.closePage')}</p>}
				</> : (
					<div role="status" data-afdian-state="waiting" className="space-y-2">
						<p className="flex items-center gap-2.5 font-medium"><Spinner className="size-4" />{t('subscription.afdian.pay.waiting')}</p>
						{offline ? <p className="text-[13px] leading-5 text-muted-foreground">{t('subscription.afdian.pay.offline')}</p>
							: checked && !checking && (
								<p className="text-[13px] leading-5 text-muted-foreground">
									{t('subscription.afdian.pay.notYet')}{' '}
									<button type="button" onClick={onOrderNumber} className="text-foreground underline underline-offset-2">{t('subscription.afdian.pay.claimTitle')}</button>
								</p>
							)}
						{showPaymentInBrowser && !unopened && (
							<p className="text-[13px] leading-5 text-muted-foreground">
								{t('subscription.afdian.pay.trouble')}{' '}
								<button type="button" onClick={() => showPaymentInBrowser?.(checkout.url)} className="text-foreground underline underline-offset-2">{t('subscription.afdian.pay.inBrowser')}</button>
							</p>
						)}
					</div>
				)}
				<DialogFooter>
					{order ? <Button onClick={onClose}>{t('subscription.afdian.pay.done')}</Button> : <>
						<Button variant={unopened ? 'default' : 'outline'} className={unopened ? 'sm:order-last' : undefined} onClick={() => { setUnopened(false); showPaymentPage(checkout.url); followPayment(checkout.id); }}><ExternalLink aria-hidden />{t(unopened ? 'subscription.afdian.pay.open' : 'subscription.afdian.pay.reopen')}</Button>
						<Button variant={unopened ? 'outline' : 'default'} disabled={checking} onClick={check}>{checking && <Spinner className="size-4" />}{t('subscription.afdian.checkStatus')}</Button>
					</>}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function ClaimDialog({ onClose }: { onClose: () => void }) {
	const { t } = useTranslation(), errorText = useErrorText(), id = useId();
	const [orderNo, setOrderNo] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [order, setOrder] = useState<AfdianOrder | null>(null);
	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (busy || !orderNo.trim()) return;
		setBusy(true); setError('');
		try {
			const result = await afdian.claim(orderNo);
			setOrder(result.order);
			if (result.order.state === 'active') announceAccountChange('subscription');
		} catch (failure) { setError(errorText(failure)); }
		finally { setBusy(false); }
	};
	return (
		<Dialog open onOpenChange={open => { if (!open) onClose(); }}>
			<DialogContent data-testid="afdian-claim" className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t('subscription.afdian.pay.claimTitle')}</DialogTitle>
					<DialogDescription className={order ? 'sr-only' : undefined}>{t('subscription.afdian.pay.claimNote')}</DialogDescription>
				</DialogHeader>
				{order ? <>
					<OrderState order={order} />
					<DialogFooter><Button onClick={onClose}>{t('subscription.afdian.pay.done')}</Button></DialogFooter>
				</> : (
					<form onSubmit={submit} className="space-y-4">
						<div className="space-y-1.5">
							<label htmlFor={id} className="block text-[13px]">{t('subscription.afdian.pay.orderNo')}</label>
							<Input id={id} autoFocus autoComplete="off" spellCheck={false} inputMode="numeric" value={orderNo} aria-invalid={!!error} aria-describedby={error ? id + '-error' : undefined} onChange={event => { setOrderNo(event.target.value); setError(''); }} />
							{error && <p id={id + '-error'} role="alert" className="text-[13px] leading-5 text-destructive">{error}</p>}
						</div>
						<DialogFooter><Button type="submit" disabled={busy || !orderNo.trim()}>{busy && <Spinner className="size-4" />}{t(busy ? 'subscription.afdian.pay.checking' : 'subscription.afdian.pay.check')}</Button></DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}

/** While there is an App Store subscription nothing is for sale here; it is managed where it was bought. */
export function AppStoreNotice({ plan, showPlan }: { plan: AppStorePlan; showPlan: boolean }) {
	const { t, i18n } = useTranslation();
	const time = new Intl.DateTimeFormat(formatLocale(i18n.language), { year: 'numeric', month: 'long', day: 'numeric' }).format(plan.expiresAt);
	return (
		<div role="note" data-testid="app-store-subscription" className="flex items-start gap-2.5 border-t border-border px-4 py-3">
			<Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
			<div className="min-w-0 space-y-0.5 text-[13px] leading-5">
				<p>{t(plan.inactive ? 'subscription.afdian.appStoreUnused' : 'subscription.afdian.appStore', { plan: plan.plan })}</p>
				{showPlan && <p className="text-xs leading-5 text-muted-foreground">{t('subscription.afdian.appStorePlan', { plan: plan.plan, time })}</p>}
			</div>
		</div>
	);
}

/** The buy button of one plan card. Shows nothing for a plan that is not for sale or not useful right now. */
export function AfdianPurchase({ plan, current, primary, onSignIn, onChange }: { plan: AfdianPlan | undefined; current: boolean; primary: boolean; /** Nobody is signed in: buying starts with that. */ onSignIn?: () => void; /** The payment window was closed, with or without a result. */ onChange: () => void }) {
	const { t } = useTranslation(), errorText = useErrorText();
	const [checkout, setCheckout] = useState<PendingPayment & { blocked: boolean } | null>(null), [claiming, setClaiming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
	if (!plan || (plan.blocked && !checkout && !claiming)) return null;
	if (onSignIn) return <Button variant={primary ? 'default' : 'outline'} className="w-full" onClick={onSignIn}>{t('subscription.afdian.signIn')}</Button>;
	const price = plan.price.replace(/\.00$/, '');
	const buy = async () => {
		setBusy(true); setError('');
		const page = preparePaymentPage();
		try {
			const next = await afdian.checkout(plan.id, plan.price);
			const payment = { id: next.id, url: next.url, plan: plan.name, at: Date.now() };
			// Remembered first: whatever happens to the page, the payment can be found again.
			savePendingPayment(payment);
			setCheckout({ ...payment, blocked: !page.open(next.url) });
			followPayment(next.id);
		} catch (failure) { page.cancel(); setError(errorText(failure)); }
		finally { setBusy(false); }
	};
	return (
		<>
			<Button variant={primary ? 'default' : 'outline'} className="w-full" disabled={busy} aria-busy={busy} onClick={buy} aria-label={t(current ? 'subscription.afdian.renewAria' : 'subscription.afdian.purchaseAria', { plan: plan.name, price })}>
				{busy && <Spinner className="size-4" />}{t(current ? 'subscription.afdian.renewVia' : 'subscription.afdian.purchase')}
			</Button>
			{error && <p role="alert" className="mt-1.5 text-xs leading-5 text-destructive">{error}</p>}
			{checkout && <PaymentDialog checkout={checkout} blocked={checkout.blocked} onClose={() => { setCheckout(null); onChange(); }} onOrderNumber={() => { setCheckout(null); setClaiming(true); }} />}
			{claiming && <ClaimDialog onClose={() => setClaiming(false)} />}
		</>
	);
}
