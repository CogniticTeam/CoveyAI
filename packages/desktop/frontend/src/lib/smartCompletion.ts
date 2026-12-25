// The one user-facing switch for smart completion (inline text completion and
// next-message suggestions). Everything else — prediction, trigger delay, Tab
// hints, which model answers — is decided inside the composer, not in Settings.
import { useEffect, useState } from 'react';

export const SMART_COMPLETION_KEY = 'covey.smartCompletion';
export const SMART_COMPLETION_EVENT = 'covey:smart-completion-changed';
export const SMART_COMPLETION_DEFAULT = true;

export function isSmartCompletionEnabled(): boolean {
	try {
		const value = localStorage.getItem(SMART_COMPLETION_KEY);
		if (value === '1') return true;
		if (value === '0') return false;
	} catch { /* storage unavailable: fall back to the default */ }
	return SMART_COMPLETION_DEFAULT;
}

export function setSmartCompletionEnabled(enabled: boolean): void {
	try { localStorage.setItem(SMART_COMPLETION_KEY, enabled ? '1' : '0'); } catch { /* ignore */ }
	window.dispatchEvent(new CustomEvent<boolean>(SMART_COMPLETION_EVENT, { detail: enabled }));
}

/** Live value of the switch; follows changes from Settings and from other windows. */
export function useSmartCompletion(): [boolean, (enabled: boolean) => void] {
	const [enabled, setEnabled] = useState(isSmartCompletionEnabled);
	useEffect(() => {
		const refresh = () => setEnabled(isSmartCompletionEnabled());
		const onStorage = (event: StorageEvent) => { if (event.key === SMART_COMPLETION_KEY) refresh(); };
		window.addEventListener(SMART_COMPLETION_EVENT, refresh);
		window.addEventListener('storage', onStorage);
		return () => { window.removeEventListener(SMART_COMPLETION_EVENT, refresh); window.removeEventListener('storage', onStorage); };
	}, []);
	return [enabled, setSmartCompletionEnabled];
}
