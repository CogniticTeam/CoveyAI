import i18n, { formatLocale } from '@/i18n';

/**
 * SkillHub ships two blurbs per skill: `description` (often English) and
 * `description_zh`. Neither is guaranteed — some skills only have one, and a
 * few have the same string in both slots.
 *
 * Pick the one matching the current UI language, then fall back to whatever
 * exists so a card never renders an empty line.
 */
export function skillDescription(skill: {
	description?: string | null;
	description_zh?: string | null;
}): string {
	const en = (skill.description ?? '').trim();
	const zh = (skill.description_zh ?? '').trim();

	const lang = typeof i18n?.language === 'string' ? i18n.language : 'en';
	const prefersZh = lang.toLowerCase().startsWith('zh');

	return prefersZh ? zh || en : en || zh;
}

/** What a hub is, in the UI language. Falls back to the text the server sent for a hub we have no words for. */
export function hubDescription(hub: { hub_id: string; description: string }): string {
	return i18n.t(`skill.hub.${hub.hub_id.replace(/\W/g, '_')}`, { defaultValue: hub.description });
}

const HUB_NAMES: Record<string, string> = { 'clawhub.ai': 'ClawHub', anthropic: 'Anthropic', 'modelscope.cn': 'ModelScope', 'skillhub.cn': 'SkillHub.cn' };
/** A hub's name for display; removed hubs keep the id they were installed under. */
export const hubName = (id: string): string => HUB_NAMES[id] ?? id;

/** "2 months ago" in the UI language. Both times are epoch seconds. */
export function timeAgo(then: number, now: number): string {
	const days = (now - then) / 86400;
	const [value, unit]: [number, Intl.RelativeTimeFormatUnit] = days >= 365 ? [days / 365, 'year'] : days >= 30 ? [days / 30, 'month'] : days >= 1 ? [days, 'day'] : [days * 24, 'hour'];
	return new Intl.RelativeTimeFormat(formatLocale(i18n.language), { numeric: 'always' }).format(-Math.max(1, Math.floor(value)), unit);
}

/** 501309 → 50万 / 501K. */
export const shortCount = (value: number): string => new Intl.NumberFormat(formatLocale(i18n.language), { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** `SKILL.md` without the `---` block on top: its fields are already shown as facts. */
export const skillText = (markdown: string): string => markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');

const ERROR_KEYS: Record<string, string> = {
	hub_offline: 'offline',
	hub_timeout: 'timeout',
	hub_limited: 'limited',
	skill_blocked: 'blocked',
	not_found: 'missing',
	skill_empty: 'incomplete',
	skill_changed: 'incomplete',
	skill_too_large: 'incomplete',
};

/** The words (`skill.error.<key>`) for a failure of a hub. */
export const hubErrorKey = (code?: string): string => ERROR_KEYS[code ?? ''] ?? 'unavailable';

/**
 * Human label for a hub category id.
 *
 * Hubs publish categories as kebab-case English ids (`office-efficiency`,
 * `rag-knowledge`). Prefer a translation; when one is missing — a hub adds a
 * category we have not translated yet — fall back to title-casing the id so the
 * chip is still readable rather than showing a raw slug or an i18n key.
 */
export function categoryLabel(id: string): string {
	const key = `skill.category.${id}`;
	const translated = i18n.t(key, { defaultValue: '' });
	if (typeof translated === 'string' && translated && translated !== key) return translated;
	return id
		.replace(/[-_]+/g, ' ')
		.replace(/\b\w/g, (c) => c.toUpperCase());
}
