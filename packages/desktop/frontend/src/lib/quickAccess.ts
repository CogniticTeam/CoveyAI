import i18n from '@/i18n';

/**
 * Global shortcut helpers for the "open Covey from anywhere" settings:
 * turn a key press into an Electron accelerator and show one in the
 * platform's own notation. The main process validates again (quick-access.js).
 */

export type QuickAccessSettings = {
	shortcutEnabled: boolean; shortcut: string; trayEnabled: boolean;
	/** Quick ask. Missing in apps from before 1.1.14, whose interface can be newer than they are. */
	askEnabled?: boolean; askShortcut?: string;
};
export type ShortcutStatus = 'ok' | 'off' | 'conflict' | 'duplicate' | 'reserved' | 'invalid';
export type QuickAccessState = {
	settings: QuickAccessSettings;
	shortcutStatus: ShortcutStatus;
	askStatus?: ShortcutStatus;
	trayActive: boolean;
	platform: string;
	defaults: QuickAccessSettings;
	/** The change that was not made; `ask` when it was the quick ask shortcut. */
	rejected?: { shortcut: string; status: ShortcutStatus; ask?: boolean };
};

const CODE_KEYS: Record<string, string> = {
	Space: 'Space', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Enter: 'Enter',
	ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End',
	PageUp: 'PageUp', PageDown: 'PageDown', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[',
	BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
};

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/**
 * The accelerator for a key press, or null while only modifiers are held.
 * ⌘ on macOS and Ctrl elsewhere become `CommandOrControl`, so the same
 * setting means the natural thing on both systems.
 */
export function acceleratorFromEvent(event: KeyLike, platform: string): string | null {
	const code = event.code;
	const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
		: /^Digit[0-9]$/.test(code) ? code.slice(5)
		: /^F([1-9]|1[0-9]|2[0-4])$/.test(code) ? code
		: CODE_KEYS[code] ?? null;
	if (!key) return null;
	const mac = platform === 'darwin';
	const parts: string[] = [];
	if (mac ? event.metaKey : event.ctrlKey) parts.push('CommandOrControl');
	if (mac && event.ctrlKey) parts.push('Control');
	if (!mac && event.metaKey) parts.push('Super');
	if (event.altKey) parts.push('Alt');
	if (event.shiftKey) parts.push('Shift');
	return [...parts, key].join('+');
}

const MAC_SYMBOLS: Record<string, string> = { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' };
const PC_NAMES: Record<string, string> = { CommandOrControl: 'Ctrl', Command: 'Win', Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Super: 'Win' };

/** Parts to show, one per key cap: ⌘ ⇧ Space on macOS, Ctrl Shift Space elsewhere. */
export function acceleratorLabel(accelerator: string, platform: string): string[] {
	const mac = platform === 'darwin';
	return accelerator.split('+').filter(Boolean).map(part => part === 'Space' ? i18n.t('common.keySpace') : (mac ? MAC_SYMBOLS[part] : PC_NAMES[part]) ?? part);
}

/** The same in one piece, for sentences: ⌘⇧Space, Ctrl+Shift+Space. */
export const acceleratorText = (accelerator: string, platform: string) => acceleratorLabel(accelerator, platform).join(platform === 'darwin' ? '' : '+');

/** What is wrong with a shortcut, as a sentence about {{keys}}. */
export const shortcutProblemKey = (status: ShortcutStatus) => status === 'duplicate' ? 'pushToTalk.problem.app' : `quickAccess.problem.${status}`;

type QuickAccessBridge = {
	getQuickAccess?: () => Promise<QuickAccessState | null>;
	setQuickAccess?: (patch: Partial<QuickAccessSettings>) => Promise<QuickAccessState | null>;
};
export const quickAccessBridge = () => (window as unknown as { toraWindow?: QuickAccessBridge }).toraWindow;
