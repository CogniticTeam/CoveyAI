import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPaymentWindow, isCheckoutUrl, isPaymentPage } from '../payment-window.js';

const order = 'https://afdian.com/order/create?product_type=1&plan_id=x&custom_order_id=cva' + '0'.repeat(32);

function setup({ external = true } = {}) {
	const calls = [], windows = [], session = Object.assign(new EventEmitter(), { setPermissionRequestHandler(handler) { this.ask = handler; }, setPermissionCheckHandler() {} });
	class BrowserWindow extends EventEmitter {
		constructor(options) {
			super();
			this.options = options; this.focused = true; windows.push(this);
			this.webContents = Object.assign(new EventEmitter(), { session, loaded: [], loadURL(url) { this.loaded.push(url); return Promise.resolve(); }, setWindowOpenHandler(handler) { this.popup = handler; } });
		}
		isDestroyed() { return !!this.gone; }
		isFocused() { return this.focused; }
		show() {}
		setTitle(title) { this.title = title; }
		destroy() { this.gone = true; this.emit('closed'); }
	}
	const payment = createPaymentWindow({ BrowserWindow, getParent: () => ({ focus: () => calls.push('covey') }), openExternal: async url => { calls.push(url); return external; }, showCovey: () => calls.push('front') });
	const navigate = (window, name, url, isMainFrame = true) => { const event = { url, isMainFrame, stopped: false, preventDefault() { this.stopped = true; } }; window.webContents.emit(name, event); return event.stopped; };
	return { calls, windows, session, payment, navigate };
}

test('which addresses belong to a payment', () => {
	for (const url of ['https://afdian.com/login', 'https://www.afdian.com/', 'https://excashier.alipay.com/standard/auth.htm', 'https://wx.tenpay.com/x', 'https://open.weixin.qq.com/connect/qrconnect']) assert.ok(isPaymentPage(url), url);
	for (const url of ['http://afdian.com/', 'https://afdian.com.evil.test/', 'https://evilafdian.com/', 'https://afdian.com:8443/', 'https://a:b@afdian.com/', 'https://mail.qq.com/', 'file:///etc/passwd', 'javascript:1', 'alipays://platformapi']) assert.equal(isPaymentPage(url), false, url);
	assert.ok(isCheckoutUrl(order));
	for (const url of ['https://afdian.com/', order.replace('afdian.com', 'afdian.com.evil.test'), order.replace('cva', 'x')]) assert.equal(isCheckoutUrl(url), false, url);
});

test('the window is isolated, stays on payment pages and is closed only by finish', () => {
	const { calls, windows, session, payment, navigate } = setup();
	assert.equal(payment.open('https://evil.test/'), false);
	assert.equal(windows.length, 0);
	assert.ok(payment.open(order));
	const [window] = windows, { webPreferences } = window.options;
	assert.deepEqual([webPreferences.preload, webPreferences.nodeIntegration, webPreferences.contextIsolation, webPreferences.sandbox, webPreferences.webviewTag], [undefined, false, true, true, false]);
	session.ask(null, 'media', allowed => assert.equal(allowed, false));
	assert.equal(navigate(window, 'will-redirect', 'https://excashier.alipay.com/x'), false);
	assert.equal(navigate(window, 'will-navigate', 'https://evil.test/'), true);
	assert.deepEqual(calls.splice(0), ['https://evil.test/']);
	window.webContents.emit('did-navigate', {}, 'https://excashier.alipay.com/x');
	assert.equal(window.title, 'excashier.alipay.com');
	assert.deepEqual(window.webContents.popup({ url: 'https://afdian.com/term' }), { action: 'deny' });
	assert.deepEqual(calls.splice(0), ['https://afdian.com/term']);
	payment.open(order);
	assert.equal(windows.length, 1, 'opening again uses the same window');
	assert.equal(window.isDestroyed(), false);
	assert.equal(payment.finish(), 'closed');
	assert.ok(window.isDestroyed());
	assert.deepEqual(calls, ['covey']);
	assert.equal(payment.finish(), 'none');
});

test('someone busy elsewhere is not pulled back, and a page in the browser is not said to be closed', async () => {
	const { calls, windows, payment } = setup();
	payment.open(order); windows[0].focused = false;
	assert.equal(payment.finish(), 'closed');
	assert.deepEqual(calls, []);
	await payment.browser(order);
	assert.equal(payment.finish(), 'left');
	assert.deepEqual(calls, [order, 'front']);
	payment.open(order); windows[1].destroy();
	assert.equal(payment.finish(), 'none', 'closed by the person');
});

test('a page that does not load goes on in the browser', async () => {
	const { calls, windows, payment } = setup();
	payment.open(order);
	windows[0].webContents.emit('did-fail-load', {}, -105, '', order, true);
	await new Promise(resolve => setImmediate(resolve));
	assert.ok(windows[0].isDestroyed());
	assert.deepEqual(calls, [order]);
	assert.equal(payment.finish(), 'left');
});
