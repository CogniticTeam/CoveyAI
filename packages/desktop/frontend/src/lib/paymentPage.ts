// Where the payment page opens. Desktop shows it in a window of its own, which it can close after the payment. The web
// version replaces this file: a browser only lets a click open a tab, so there the tab has to exist before the service
// has answered.

export type PaymentPage = {
	/** False when no page came up: the reader has to open it with a click of their own. */
	open: (url: string) => boolean;
	/** There is nothing to pay. */
	cancel: () => void;
};
/** `closed`: the page is gone. `left`: it may still be open, and only the reader can close it. `none`: there was none. */
export type PaymentEnd = 'closed' | 'left' | 'none';

type Bridge = { open: (url: string) => Promise<boolean>; openInBrowser: (url: string) => Promise<boolean>; finish: () => Promise<PaymentEnd> };
// The interface can be newer than the app around it; without the bridge the system browser does it, as before.
const bridge = () => (window as unknown as { toraWindow?: { payment?: Bridge } }).toraWindow?.payment;
const inBrowser = (url: string) => { window.open(url, '_blank', 'noopener'); };

let ending: Promise<PaymentEnd> = Promise.resolve('none');
let left = false;

/** Called while the click is still being handled, before the address is known. */
export const preparePaymentPage = (): PaymentPage => ({ open: url => { showPaymentPage(url); return true; }, cancel: () => {} });

/** Opens a known address straight from a click. */
export function showPaymentPage(url: string) {
	const app = bridge();
	ending = Promise.resolve('none');
	left = !app;
	if (!app) return inBrowser(url);
	void app.open(url).catch(() => false).then(opened => { if (!opened) { left = true; inBrowser(url); } });
}

/** For a page that gives trouble in Covey's window. Null where the page is in a browser anyway. */
export const showPaymentInBrowser: ((url: string) => void) | null = url => {
	ending = Promise.resolve('none');
	left = false;
	void (bridge()?.openInBrowser(url) ?? Promise.resolve(false)).catch(() => false).then(opened => { if (!opened) { left = true; inBrowser(url); } });
};

/** The service has confirmed the payment: closes the page and comes back. Asking again gives the same answer. */
export function finishPaymentPage(): Promise<PaymentEnd> {
	const before = ending;
	return ending = before.then(async end => {
		if (end !== 'none') return end;
		if (left) { left = false; return 'left'; }
		return await bridge()?.finish().catch((): PaymentEnd => 'left') ?? 'none';
	});
}

/** Where the open payment of this account is remembered. */
export const pendingPaymentKey = () => 'covey.afdian.pending';
