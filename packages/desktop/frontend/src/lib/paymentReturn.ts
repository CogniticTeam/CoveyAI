import { SUBSCRIPTION_CHANGED } from '@/lib/accountSync';
import { afdian, type AfdianOrder } from '@/lib/afdian';
import { finishPaymentPage } from '@/lib/paymentPage';

/** Afdian has the money. What became of the order is another matter, and Covey is the place that says so. */
export const isPaid = (order: AfdianOrder | null | undefined) => !!order && order.state !== 'revoked';

let stop = () => {};
/**
 * Closes the payment page after the payment also when nobody waits for it in Covey any more. The service announces a
 * new plan, so nothing has to be asked again and again.
 */
export function followPayment(id: string) {
	stop();
	const check = async () => {
		const order = await afdian.status(id).then(answer => answer.order, () => null);
		if (!isPaid(order)) return;
		end();
		await finishPaymentPage();
	};
	const changed = () => void check();
	const end = () => window.removeEventListener(SUBSCRIPTION_CHANGED, changed);
	window.addEventListener(SUBSCRIPTION_CHANGED, changed);
	stop = end;
}
