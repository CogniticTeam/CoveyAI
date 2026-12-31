import { useSyncExternalStore } from 'react';

import { saveUpdateDraft } from '@/lib/uiCheckpoint';
import type { DownloadProgress } from '@/lib/updateDownload';

/** A newer version, as the main process reports it (packages/desktop/update-controller.js). It never blocks anything. */
export type AppUpdate = DownloadProgress & {
	version: string;
	status: 'available' | 'downloading' | 'ready' | 'installing' | 'error';
	percent: number;
};
export type RunningWork = { tasks: number; commands: boolean };
type InstallResult = { status: 'installing' | 'unavailable' } | ({ status: 'busy' } & RunningWork) | null;
type Bridge = {
	getUpdateState?: () => AppUpdate | null;
	onUpdateState?: (cb: (value: AppUpdate | null) => void) => () => void;
	updateAction?: (action: string) => Promise<unknown>;
};
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;

let current: AppUpdate | null = null;
let connected = false;
const listeners = new Set<() => void>();

/** One subscription for the whole page: the sidebar, the settings and the restart all read the same state. */
function connect() {
	if (connected) return;
	connected = true;
	bridge()?.onUpdateState?.(next => {
		current = next;
		// The composer goes away with the app: keep its text for the next start.
		if (next?.status === 'installing') saveUpdateDraft();
		for (const listener of listeners) listener();
	});
	try { current = bridge()?.getUpdateState?.() ?? null; }
	catch { current = null; }
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
function snapshot() {
	connect();
	return current;
}

export const useAppUpdate = () => useSyncExternalStore(subscribe, snapshot);

const act = (action: string) => bridge()?.updateAction?.(action) ?? Promise.resolve(null);
export const downloadUpdate = () => void act('download');
export const openUpdateWebsite = () => void act('website');
export const runningWork = async () => (await act('running-work')) as RunningWork | null;
export const installUpdate = async (anyway = false) => (await act(anyway ? 'install-anyway' : 'install')) as InstallResult;
