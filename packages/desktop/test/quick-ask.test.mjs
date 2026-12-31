// Quick ask window and what it can add to a question, with stand-ins for Electron and the helper: no window is opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampHeight, createQuickAsk, placeOnScreen } from '../quick-ask.js';
import { createQuickAskContext, pictureSize } from '../quick-ask-context.js';

const area = { x: 100, y: 25, width: 1440, height: 875 };
const display = { id: 1, workArea: area, bounds: { x: 100, y: 0, width: 1440, height: 900 }, scaleFactor: 2 };
const wait = ms => new Promise(done => setTimeout(done, ms));

function make(options = {}) {
	const windows = [];
	class BrowserWindow {
		constructor(init) {
			this.init = init; this.shown = false; this.gone = false; this.on_ = {}; this.sent = []; this.bounds = init; windows.push(this);
			this.webContents = { id: windows.length, mainFrame: {}, on() {}, setAudioMuted: value => { this.muted = value; }, setWindowOpenHandler() {}, send: channel => this.sent.push(channel) };
		}
		on(name, cb) { this.on_[name] = cb; }
		isDestroyed() { return this.gone; } isVisible() { return this.shown; } isFocused() { return this.shown; }
		setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setBackgroundColor() {} setOpacity(value) { this.opacity = value; }
		setBounds(value) { this.bounds = value; } getBounds() { return this.bounds; }
		show() { this.shown = true; } focus() {} hide() { this.shown = false; this.on_.blur?.(); }
		async loadURL(url) { this.url = url; }
		destroy() { this.gone = true; this.shown = false; this.on_.closed?.(); }
	}
	const screen = { getDisplayNearestPoint: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => ({ x: 0, y: 0 }) };
	const quick = createQuickAsk({ BrowserWindow, screen, preloadPath: '/p', getUrl: () => 'http://127.0.0.1:1/quick-ask.html', platform: 'darwin', log: {}, ...options });
	return { quick, windows };
}

test('stays on the screen and grows downwards', () => {
	const place = placeOnScreen(area, 96);
	assert.deepEqual(place, { width: 680, height: 96, x: 480, y: 200 });
	assert.ok(place.y + clampHeight(5000, area) <= area.y + area.height);
	assert.equal(clampHeight(10, area), 96);
});

test('is made on first use, shown once drawn, put away by the shortcut or a click elsewhere, removed later', async () => {
	const { quick, windows } = make({ keepMs: 20 });
	assert.equal(windows.length, 0, 'nothing at startup');
	quick.toggle();
	assert.equal(windows[0].init.type, 'panel');
	assert.equal(windows[0].shown, false, 'not before the page has drawn itself');
	quick.pageReady();
	assert.equal(windows[0].shown, true);
	windows[0].on_.blur();
	assert.equal(windows[0].shown, false);
	assert.equal(windows[0].muted, true);
	quick.toggle();
	assert.equal(windows.length, 1, 'the same window comes back');
	quick.setConversation({ sessionId: 's', busy: true });
	assert.equal(quick.isShowing('s'), true);
	quick.toggle();
	await wait(40);
	assert.equal(windows[0].gone, false, 'not while a reply is being written');
	quick.setConversation({ sessionId: 's', busy: false });
	quick.toggle(); quick.toggle();
	await wait(40);
	assert.equal(windows[0].gone, true);
	quick.toggle();
	assert.equal(windows.length, 2);
	quick.dispose();
});

test('looking at the screen or the app underneath does not close it', async () => {
	const { quick, windows } = make();
	quick.toggle(); quick.pageReady();
	await quick.unseen(async () => assert.equal(windows[0].opacity, 0));
	assert.equal(windows[0].opacity, 1);
	await quick.away(async () => assert.equal(windows[0].shown, false));
	assert.equal(windows[0].shown, true);
	quick.dispose();
});

test('selected text and screenshots: permission first, a second look, and an honest no', async () => {
	const status = { accessibility: false, screen: false }, answers = [], calls = [];
	const helper = { refreshStatus: async () => status, call: async (op, params) => { calls.push([op, params]); return op === 'selection' ? answers.shift() : { data: 'abc' }; } };
	const access = { refresh: async () => ({ steps: [{ id: 'accessibility', state: 'missing' }, { id: 'screen', state: 'missing' }] }) };
	let away = 0;
	const window = { display: () => display, unseen: task => task(), away: task => { away += 1; return task(); } };
	const context = createQuickAskContext({ helper: () => helper, access, window, platform: 'darwin', log: {} });
	assert.deepEqual(await context.selection(), { status: 'permission' });
	assert.deepEqual(await context.screenshot(), { status: 'permission' });
	assert.equal(calls.length, 0, 'nothing is read without permission');
	status.accessibility = status.screen = true;
	answers.push({ text: '', app: 'Safari' }, { text: 'words', app: 'Safari' });
	assert.deepEqual(await context.selection(), { status: 'ok', text: 'words', app: 'Safari' });
	assert.equal(away, 1);
	answers.push({ text: '', app: 'X' }, { text: '', app: 'X' });
	assert.deepEqual(await context.selection(), { status: 'none', app: 'X' });
	assert.equal((await context.screenshot()).status, 'ok');
	assert.deepEqual(calls.at(-1)[1].rect, { x: 100, y: 0, w: 1440, h: 900 });
	assert.deepEqual(pictureSize({ width: 1440, height: 900 }, 2), { width: 2560, height: 1600 });
	assert.deepEqual(createQuickAskContext({ helper: () => null, access, window, platform: 'win32' }).offers(), { selection: false, screenshot: true });
});
