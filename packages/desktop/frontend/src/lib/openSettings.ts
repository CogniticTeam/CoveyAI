// 全局打开设置窗口的桥：任意页面可调用 openSettings('model')，
// AppSidebar 监听同名 CustomEvent 后打开 SettingsDialog 并定位到指定板块。
// （设置窗口挂在 AppSidebar，跨组件不用 prop 层层传递。）

export const SETTINGS_SECTIONS = ['account', 'subscription', 'quota', 'general', 'appearance', 'model', 'personalization', 'plugins', 'privacy', 'advanced', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/**
 * Pages that were merged in the 12-21 settings simplification (subscription and
 * quota were split again on 12-22). Old links, plugins
 * and other windows still open the page that now holds the same settings.
 */
const LEGACY_SECTIONS: Record<string, { section: SettingsSection; anchor?: string }> = {
	usage: { section: 'quota', anchor: 'usage' },
	memory: { section: 'personalization' },
	data: { section: 'privacy' },
	developer: { section: 'advanced' },
	theme: { section: 'appearance' },
	permissions: { section: 'privacy' },
};

/** Section names any caller may pass, old ones included. */
export type SettingsTarget = SettingsSection | keyof typeof LEGACY_SECTIONS | (string & {});

export function resolveSettingsTarget(value: unknown): { section: SettingsSection; anchor?: string } {
	if (typeof value === 'string') {
		if (SETTINGS_SECTIONS.includes(value as SettingsSection)) return { section: value as SettingsSection };
		if (Object.hasOwn(LEGACY_SECTIONS, value)) return LEGACY_SECTIONS[value];
	}
	return { section: 'general' };
}

/** Stale plugins and older links fall back to a usable page. */
export function normalizeSettingsSection(value: unknown): SettingsSection {
	return resolveSettingsTarget(value).section;
}

export const OPEN_SETTINGS_EVENT = 'tora:open-settings';

export function openSettings(section: SettingsTarget = 'general') {
	const known = typeof section === 'string' && (SETTINGS_SECTIONS.includes(section as SettingsSection) || Object.hasOwn(LEGACY_SECTIONS, section));
	window.dispatchEvent(new CustomEvent<string>(OPEN_SETTINGS_EVENT, { detail: known ? section : 'general' }));
}
