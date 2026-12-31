/** One catalog for the picker, Settings, system-locale detection and tests. */
export const LANGUAGE_OPTIONS = [
	{ value: 'en-GB', key: 'enGB', nativeName: 'English (UK)', englishName: 'English (United Kingdom)', chineseName: '英语（英国）', aliases: 'en-gb en-uk british uk 英國' },
	{ value: 'en-US', key: 'enUS', nativeName: 'English (US)', englishName: 'English (United States)', chineseName: '英语（美国）', aliases: 'en en-us american usa 美國' },
	{ value: 'zh', key: 'zh', nativeName: '简体中文', englishName: 'Simplified Chinese', chineseName: '简体中文', aliases: 'zh-cn zh-hans' },
	{ value: 'zh-HK', key: 'zhHK', nativeName: '繁體中文（中國香港）', englishName: 'Traditional Chinese (Hong Kong, China)', chineseName: '繁体中文（中国香港）', aliases: 'zh-hk zh-mo zh-hant-hk 香港 hong kong' },
	{ value: 'zh-TW', key: 'zhTW', nativeName: '繁體中文（中國台灣）', englishName: 'Traditional Chinese (Taiwan, China)', chineseName: '繁体中文（中国台湾）', aliases: 'zh-tw zh-hant zh-hant-tw 台湾 台灣 taiwan' },
	{ value: 'ar', key: 'ar', nativeName: 'العربية', englishName: 'Arabic', chineseName: '阿拉伯文', aliases: 'arabic 阿拉伯语 阿拉伯語' },
	{ value: 'es', key: 'es', nativeName: 'Español', englishName: 'Spanish', chineseName: '西班牙文', aliases: 'espanol castellano' },
	{ value: 'fr', key: 'fr', nativeName: 'Français', englishName: 'French', chineseName: '法语', aliases: 'francais 法文 法語' },
	{ value: 'ru', key: 'ru', nativeName: 'Русский', englishName: 'Russian', chineseName: '俄文', aliases: '俄语 俄語' },
] as const;

export type AppLanguage = (typeof LANGUAGE_OPTIONS)[number]['value'];
export const SUPPORTED_LANGUAGES: AppLanguage[] = LANGUAGE_OPTIONS.map((option) => option.value);

export function normalizeLanguage(value: string | null | undefined): AppLanguage | null {
	if (!value) return null;
	const normalized = value.trim().replaceAll('_', '-').toLowerCase();
	if (/^en-(?:gb|uk)(?:-|$)/.test(normalized)) return 'en-GB';
	// Keep old unqualified English preferences on the existing US copy.
	if (/^en(?:-|$)/.test(normalized)) return 'en-US';
	if (/^(?:lzh|zh-(?:classical|wenyan))(?:-|$)/.test(normalized)) return 'zh';
	if (/^zh(?:-(?:hans|hant))?-(?:hk|mo)(?:-|$)/.test(normalized)) return 'zh-HK';
	// Legacy unqualified Traditional Chinese used the Taiwan vocabulary.
	if (/^zh(?:-hant|-tw)(?:-|$)/.test(normalized)) return 'zh-TW';
	if (/^zh(?:-|$)/.test(normalized)) return 'zh';
	// The retired catgirl style was saved as "ja-neko"; it never was a choice of Japanese.
	if (/-neko$/.test(normalized)) return null;
	const base = normalized.split('-')[0];
	return SUPPORTED_LANGUAGES.find((language) => language === base) ?? null;
}

/** Arabic is written from right to left, and the whole interface is mirrored with it. */
export const isRightToLeft = (language: string | null | undefined): boolean => normalizeLanguage(language) === 'ar';

/** Languages the account service can translate a message into (auth-worker message-translation.js). */
const MESSAGE_LANGUAGES = new Set(['en', 'zh', 'zh-Hant', 'ja', 'ko', 'fr', 'de', 'it', 'es', 'pt', 'ru', 'hi']);

/**
 * Account messages use the older API's language codes, independently of UI regions. Null: the service has no such
 * translation. `offered` is what the service itself lists with the messages; older releases of it do not.
 */
export function messageTranslationLanguage(value: string | null | undefined, offered?: readonly string[]): string | null {
	const language = normalizeLanguage(value);
	if (!language) return null;
	if (language.startsWith('en-')) return 'en';
	if (language === 'zh-HK' || language === 'zh-TW') return 'zh-Hant';
	return MESSAGE_LANGUAGES.has(language) || offered?.includes(language) ? language : null;
}

const formats = new Map<string, string>();

/**
 * The locale for `Intl`: dates, numbers and units follow the interface language. A language `Intl` does not know
 * would silently take the system's formats (Chinese dates inside an Abkhaz interface), so it borrows named ones.
 * Digits are 0–9 in every language.
 */
export function formatLocale(language: string): string {
	const known = formats.get(language);
	if (known) return known;
	const own = normalizeLanguage(language) ?? 'en-US';
	const supports = (locale: string) => { try { return Intl.DateTimeFormat.supportedLocalesOf(locale).length > 0; } catch { return false; } };
	const locale = supports(own) ? own : 'en-US';
	const result = /^(?:en|zh)/.test(locale) ? locale : `${locale}-u-nu-latn`;
	formats.set(language, result);
	return result;
}
