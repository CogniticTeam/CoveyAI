/**
 * Empty-chat welcome lines. Each new conversation picks one at random from the
 * time-of-day salutation, the lines for that part of the day and the general
 * lines, never the same one twice in a row. The pick is stored as an id so a
 * language switch translates the same line instead of drawing a new one.
 */

export type DaySlot = 'morning' | 'afternoon' | 'evening' | 'night';

/** The salutation ("Good morning, name") stays the most common single pick. */
export const SALUTATION_ID = 'salutation';
const SALUTATION_SHARE = 0.25;
export const LAST_GREETING_KEY = 'covey_last_greeting';

export const SLOT_LINE_KEYS: Record<DaySlot, string> = {
	morning: 'chat.greetingMorningLines',
	afternoon: 'chat.greetingAfternoonLines',
	evening: 'chat.greetingEveningLines',
	night: 'chat.greetingNightLines',
};
export const GENERAL_LINE_KEY = 'chat.greetingLines';

export function daySlot(hour: number): DaySlot {
	if (hour >= 5 && hour < 12) return 'morning';
	if (hour >= 12 && hour < 18) return 'afternoon';
	if (hour >= 18 && hour < 23) return 'evening';
	return 'night';
}

/** Ids of every line this part of the day may show: `salutation`, `general.N`, `<slot>.N`. */
export function greetingIds(slot: DaySlot, generalCount: number, slotCount: number): string[] {
	return [
		SALUTATION_ID,
		...Array.from({ length: slotCount }, (_, index) => `${slot}.${index}`),
		...Array.from({ length: generalCount }, (_, index) => `general.${index}`),
	];
}

/** A random id that differs from `last` whenever there is any other choice. */
export function pickGreetingId(ids: string[], last: string | null, random: () => number = Math.random): string {
	const salutationAllowed = ids.includes(SALUTATION_ID) && last !== SALUTATION_ID;
	const lines = ids.filter(id => id !== SALUTATION_ID && id !== last);
	if (salutationAllowed && (lines.length === 0 || random() < SALUTATION_SHARE)) return SALUTATION_ID;
	if (lines.length === 0) return ids[0] ?? SALUTATION_ID;
	return lines[Math.min(lines.length - 1, Math.floor(random() * lines.length))];
}

/** The text of a picked id, or null when the id no longer exists (falls back to the salutation). */
export function greetingText(id: string, general: string[], slotLines: Partial<Record<DaySlot, string[]>>): string | null {
	const [group, rawIndex] = id.split('.');
	const index = Number(rawIndex);
	if (!Number.isInteger(index)) return null;
	const list = group === 'general' ? general : slotLines[group as DaySlot];
	const text = list?.[index];
	return typeof text === 'string' && text.trim() ? text : null;
}

export function readLastGreeting(): string | null {
	try { return localStorage.getItem(LAST_GREETING_KEY); } catch { return null; }
}

export function rememberGreeting(id: string) {
	try { localStorage.setItem(LAST_GREETING_KEY, id); } catch { /* private mode: rotation still avoids nothing worse than a repeat */ }
}
