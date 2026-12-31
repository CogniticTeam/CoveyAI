/** The pages of a project's settings; `/projects/:id?settings=<name>` opens one. */
export const SETTINGS_SECTIONS = ['general', 'notifications', 'memory', 'environment', 'usage', 'advanced'] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number];
