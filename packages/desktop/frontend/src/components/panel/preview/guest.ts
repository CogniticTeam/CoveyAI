import { PREVIEW_PARTITION } from '@/lib/livePreview';

/** The parts of Electron's <webview> used here; it has no DOM types. */
interface WebviewElement extends HTMLElement {
	executeJavaScript(code: string): Promise<unknown>;
	setZoomFactor(factor: number): void;
	getWebContentsId(): number;
}

export interface GuestEvents {
	/** The document is parsed. */
	onReady: () => void;
	/** An uncaught error in the page, or something it could not load. */
	onProblem: (kind: 'script' | 'resource', text: string) => void;
	/** Its process ended. */
	onGone: () => void;
	onFailed: () => void;
}

const RESOURCE = /Content Security Policy|ERR_[A-Z_]+|Failed to load|Failed to fetch dynamically/i;

/** One version of a page in its own isolated <webview>. Invisible until `show`; removing it ends its process. */
export class Guest {
	readonly el: WebviewElement;
	private ready = false;
	private zoom = 1;

	constructor(host: HTMLElement, src: string, events: GuestEvents) {
		const el = document.createElement('webview') as WebviewElement;
		this.el = el;
		el.setAttribute('partition', PREVIEW_PARTITION);
		// Without this a link that opens a new window is dropped silently; the main process refuses it and reports the address.
		el.setAttribute('allowpopups', '');
		el.className = 'absolute inset-0 h-full w-full';
		el.style.cssText = 'opacity:0;pointer-events:none;background:#fff';
		el.addEventListener('dom-ready', () => { this.ready = true; this.applyZoom(); events.onReady(); });
		el.addEventListener('console-message', event => {
			const { level, message } = event as Event & { level: number | string; message: string };
			if (level !== 3 && level !== 'error') return;
			if (/^Uncaught/.test(message) && !RESOURCE.test(message)) events.onProblem('script', message.replace(/^Uncaught (?:\(in promise\) )?/, ''));
			else if (RESOURCE.test(message)) events.onProblem('resource', message);
		});
		el.addEventListener('render-process-gone', () => events.onGone());
		el.addEventListener('did-fail-load', event => {
			const { isMainFrame, errorCode } = event as Event & { isMainFrame: boolean; errorCode: number };
			// -3: replaced by a newer load.
			if (isMainFrame && errorCode !== -3) events.onFailed();
		});
		el.setAttribute('src', src);
		host.append(el);
	}

	/** The id the main process uses in its notices. */
	get id() {
		try { return this.ready ? this.el.getWebContentsId() : 0; } catch { return 0; }
	}

	show() {
		this.el.style.opacity = '1';
		this.el.style.pointerEvents = '';
	}

	run(code: string): Promise<unknown> {
		return this.ready ? this.el.executeJavaScript(code).catch(() => undefined) : Promise.resolve(undefined);
	}

	setZoom(zoom: number) {
		this.zoom = zoom;
		this.applyZoom();
	}

	private applyZoom() {
		if (!this.ready) return;
		try { this.el.setZoomFactor(this.zoom); } catch { /* The page is going away. */ }
	}

	remove() { this.el.remove(); }
}
