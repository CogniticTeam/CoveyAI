/**
 * Hold-to-talk: hold a key combination in the Covey window to record, release
 * to transcribe into the composer. Electron's globalShortcut reports no key
 * release, so this works while a Covey window has focus (not system-wide).
 * The setting is per device, kept in localStorage.
 */
import { useEffect, useState } from 'react';

import { acceleratorFromEvent } from './quickAccess';

export type PushToTalkSettings = { enabled: boolean; shortcut: string };
export type PushToTalkProblem = 'invalid' | 'system' | 'app' | 'quickOpen';

const STORAGE_KEY = 'covey:push-to-talk:v1';
const CHANGED = 'covey:push-to-talk-changed';

/** ⌥Space on macOS; Ctrl+Alt+Space elsewhere (Alt+Space opens the window menu on Windows). */
export function defaultShortcut(platform: string): string {
	return platform === 'darwin' ? 'Alt+Space' : 'CommandOrControl+Alt+Space';
}

export function readPushToTalk(platform: string): PushToTalkSettings {
	const fallback = { enabled: true, shortcut: defaultShortcut(platform) };
	try {
		const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
		if (!raw || typeof raw !== 'object') return fallback;
		return {
			enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
			shortcut: typeof raw.shortcut === 'string' && !pushToTalkProblem(raw.shortcut, platform) ? raw.shortcut : fallback.shortcut,
		};
	} catch {
		return fallback;
	}
}

export function writePushToTalk(next: PushToTalkSettings) {
	localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
	window.dispatchEvent(new Event(CHANGED));
}

export function usePushToTalk(platform: string): PushToTalkSettings {
	const [settings, setSettings] = useState(() => readPushToTalk(platform));
	useEffect(() => {
		const sync = () => setSettings(readPushToTalk(platform));
		window.addEventListener(CHANGED, sync);
		window.addEventListener('storage', sync);
		return () => { window.removeEventListener(CHANGED, sync); window.removeEventListener('storage', sync); };
	}, [platform]);
	return settings;
}

/** Combinations Covey itself already answers to (menus and in-window shortcuts). */
const APP_SHORTCUTS = [
	'CommandOrControl+,', 'CommandOrControl+N', 'CommandOrControl+K', 'CommandOrControl+F', 'CommandOrControl+G',
	'CommandOrControl+Shift+G', 'CommandOrControl+B', 'CommandOrControl+Shift+M', 'CommandOrControl+Shift+B',
	'CommandOrControl+C', 'CommandOrControl+V', 'CommandOrControl+X', 'CommandOrControl+Z', 'CommandOrControl+Shift+Z',
	'CommandOrControl+A', 'CommandOrControl+Enter', 'Shift+Enter', 'CommandOrControl+Q', 'CommandOrControl+W',
	'CommandOrControl+R', 'CommandOrControl+Shift+R', 'CommandOrControl+H', 'CommandOrControl+M', 'CommandOrControl+Y',
];
/** Combinations the system keeps for itself, so the window never sees them (or should not). */
const SYSTEM_MAC = ['CommandOrControl+Space', 'Control+Space', 'Control+Alt+Space', 'CommandOrControl+Tab', 'CommandOrControl+Alt+Escape', 'CommandOrControl+Shift+3', 'CommandOrControl+Shift+4', 'CommandOrControl+Shift+5'];
const SYSTEM_PC = ['Alt+Space', 'Alt+Tab', 'Alt+F4', 'CommandOrControl+Alt+Delete', 'CommandOrControl+Shift+Escape', 'Super+Space', 'Super+Tab', 'Super+L', 'Super+D', 'Super+E', 'CommandOrControl+Escape'];

/**
 * Why `shortcut` cannot be the hold-to-talk key, or null when it can. Typing
 * keys need a modifier other than Shift (so ordinary typing never records);
 * a function key may stand alone.
 */
export function pushToTalkProblem(shortcut: string, platform: string, quickOpen?: string | null, quickAsk?: string | null): PushToTalkProblem | null {
	const parts = shortcut.split('+').filter(Boolean);
	const key = parts.at(-1);
	if (!key) return 'invalid';
	const modifiers = parts.slice(0, -1);
	const functionKey = /^F\d+$/.test(key);
	if (!functionKey && (modifiers.length === 0 || modifiers.every(part => part === 'Shift'))) return 'invalid';
	if ((platform === 'darwin' ? SYSTEM_MAC : SYSTEM_PC).includes(shortcut)) return 'system';
	if (APP_SHORTCUTS.includes(shortcut) || shortcut === quickAsk) return 'app';
	if (quickOpen && quickOpen === shortcut) return 'quickOpen';
	return null;
}

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** True when this key press is exactly the hold-to-talk combination. */
export function matchesPushToTalk(event: KeyLike, shortcut: string, platform: string): boolean {
	return acceleratorFromEvent(event, platform) === shortcut;
}

const MODIFIER_CODES: Record<string, string[]> = {
	CommandOrControl: ['MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight'],
	Control: ['ControlLeft', 'ControlRight'],
	Super: ['MetaLeft', 'MetaRight'],
	Alt: ['AltLeft', 'AltRight'],
	Shift: ['ShiftLeft', 'ShiftRight'],
};

/** True when releasing this key ends the hold: the main key or any modifier of the combination. */
export function releasesPushToTalk(event: Pick<KeyboardEvent, 'code'>, shortcut: string, platform: string): boolean {
	const parts = shortcut.split('+');
	const key = parts.at(-1)!;
	const probe = { code: event.code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
	if (acceleratorFromEvent(probe, platform)?.split('+').at(-1) === key) return true;
	return parts.slice(0, -1).some(part => (MODIFIER_CODES[part] ?? []).includes(event.code));
}
