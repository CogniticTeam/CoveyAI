// What the sidebar allowance ring and its panel show. Percentages are always what is LEFT, the same
// reading as the quota page; amounts are never shown.
import type { AgentQuota, CoveyAllowance } from './tochatModels';

/** At or below this much left, an allowance is close to running out. */
export const LOW_REMAINING_PERCENT = 20;

export type AllowanceLevel = 'normal' | 'low' | 'empty';
export type AllowanceItem = { key: 'fiveHour' | 'week' | 'month' | 'covey'; remainingPercent: number; resetAt: string | null };

/** The allowances this account really has, in the order the service lists them. */
export function allowanceItems(quota?: Pick<AgentQuota, 'windows' | 'sharedPool'> | null, covey?: CoveyAllowance | null): AllowanceItem[] {
	if (!quota) return [];
	const items: AllowanceItem[] = quota.windows.map(({ key, remainingPercent, resetAt }) => ({ key, remainingPercent, resetAt }));
	// The monthly Covey allowance only exists on a service without the shared one.
	if (!quota.sharedPool && covey?.source === 'monthly') items.push({ key: 'covey', remainingPercent: covey.remainingPercent, resetAt: covey.resetsAt });
	return items;
}

/** The allowance that runs out first; the earlier one when two are equal. */
export function tightestAllowance(items: AllowanceItem[]): AllowanceItem | null {
	return items.reduce<AllowanceItem | null>((lowest, item) => (!lowest || item.remainingPercent < lowest.remainingPercent ? item : lowest), null);
}

export function allowanceLevel(remainingPercent: number): AllowanceLevel {
	if (remainingPercent <= 0) return 'empty';
	return remainingPercent <= LOW_REMAINING_PERCENT ? 'low' : 'normal';
}

/** When an allowance starts to return, as short as it can be read: today needs only the time. A moment already past says nothing. */
export function shortResetTime(resetAt: string | null, language: string, now = Date.now()): string | null {
	if (!resetAt) return null;
	const date = new Date(resetAt);
	if (!(date.getTime() > now)) return null;
	const today = date.toDateString() === new Date(now).toDateString();
	return new Intl.DateTimeFormat(language, { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }).format(date);
}

/** Milliseconds until the next allowance starts to return, or null when nothing is due. */
export function nextResetDelay(items: AllowanceItem[], now = Date.now()): number | null {
	const due = items.map(item => (item.resetAt ? new Date(item.resetAt).getTime() : NaN)).filter(time => time > now);
	return due.length ? Math.min(...due) - now : null;
}

/** Reset cards that can still be used, the one that expires first in front. */
export function usableCards<Card extends { status: string; expires_at: number }>(cards: Card[] = [], now = Date.now()): Card[] {
	return cards.filter(card => card.status === 'available' && card.expires_at > now).sort((a, b) => a.expires_at - b.expires_at);
}
