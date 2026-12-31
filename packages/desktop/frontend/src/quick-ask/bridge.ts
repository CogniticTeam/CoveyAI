/** What the quick ask window can ask of the main process (packages/desktop/quick-ask-preload.cjs). */
export type QuickAskStatus = { status: 'ready' | 'signed-out' | 'offline' } | { status: 'blocked'; reason: string };
export type QuickAskPermission = 'accessibility' | 'screen';
export type SelectionResult = { status: 'ok'; text: string; app: string } | { status: 'none' | 'permission' | 'failed' };
export type ScreenshotResult = { status: 'ok'; data: string; mediaType: string } | { status: 'permission' | 'failed' };

export interface QuickAskBridge {
	offers: { selection: boolean; screenshot: boolean };
	ready: () => void;
	resize: (height: number) => void;
	hide: () => void;
	check: () => Promise<QuickAskStatus | null>;
	report: (value: { sessionId: string | null; busy: boolean }) => void;
	openCovey: (target?: { sessionId: string; agentId: string }) => void;
	selection: () => Promise<SelectionResult | null>;
	screenshot: () => Promise<ScreenshotResult | null>;
	openPermission: (id: QuickAskPermission) => void;
	onShown: (cb: () => void) => () => void;
	onNew: (cb: () => void) => () => void;
}

export const quickAskBridge = () => (window as unknown as { coveyQuickAsk: QuickAskBridge }).coveyQuickAsk;
