import { readFileSync } from 'node:fs';

// Chinese and English have their texts in the two files below and in the modules that show them. Every other
// language is one file in native-texts/, read when it is first needed:
//   menu          English text -> translation (menus, dialogs, tray, regional consent)
//   overlay, permissions, power, notifications   same shape as the English texts of those modules

const translations = JSON.parse(readFileSync(new URL('./native-locales.json', import.meta.url), 'utf8'));
const regionalConsent = JSON.parse(readFileSync(new URL('./region-consent-locales.json', import.meta.url), 'utf8'));
const TRANSLATED = ['ar', 'es', 'fr', 'ru'];
export const NATIVE_LANGUAGES = ['zh', 'zh-HK', 'zh-TW', 'en-GB', 'en-US', ...TRANSLATED];
const files = new Map();

export function normalizeNativeLanguage(value = '') {
  const normalized = String(value).trim().replaceAll('_', '-').toLowerCase();
  if (/^en-(?:gb|uk)(?:-|$)/.test(normalized)) return 'en-GB';
  if (/^en(?:-|$)/.test(normalized)) return 'en-US';
  if (/^(?:lzh|zh-(?:classical|wenyan))(?:-|$)/.test(normalized)) return 'zh';
  if (/^zh(?:-(?:hans|hant))?-(?:hk|mo)(?:-|$)/.test(normalized)) return 'zh-HK';
  if (/^zh(?:-hant|-tw)(?:-|$)/.test(normalized)) return 'zh-TW';
  if (/^zh(?:-|$)/.test(normalized)) return 'zh';
  const language = normalized.split('-')[0];
  return TRANSLATED.includes(language) && !normalized.endsWith('-neko') ? language : 'en-US';
}

/**
 * The first language of the system's list that Covey speaks. Electron's own answer (app.getLocale()) only knows the
 * languages packed into the app, which are Chinese and English, so it cannot tell a German system from an English one.
 */
export function systemLanguage(preferred, own = 'en-US') {
  for (const tag of preferred ?? []) {
    if (!/^en(?:-|$)/i.test(tag) && normalizeNativeLanguage(tag) === 'en-US') continue;
    // Chinese stays as Electron reads it: "zh-Hans-HK" is Simplified Chinese, whatever its region.
    if (/^zh/i.test(tag)) return /^zh/i.test(own) ? own : /^zh-hans/i.test(tag) ? 'zh-CN' : tag;
    return tag;
  }
  return own;
}

/** One section of a language's native texts; null for Chinese and English, and when the file cannot be read. */
export function nativeTexts(language, section) {
  const locale = normalizeNativeLanguage(language);
  if (!TRANSLATED.includes(locale)) return null;
  if (!files.has(locale)) {
    let texts = null;
    try { texts = JSON.parse(readFileSync(new URL(`./native-texts/${locale}.json`, import.meta.url), 'utf8')); }
    catch (error) { console.warn('[i18n] No native texts for', locale, error.code ?? error.message); }
    files.set(locale, texts);
  }
  return files.get(locale)?.[section] ?? null;
}

export function nativeText(language, english) {
  const locale = normalizeNativeLanguage(language);
  const consentLocale = locale === 'zh-HK' ? 'zh-TW' : locale;
  return translations[locale]?.[english] || regionalConsent[consentLocale]?.[english] || nativeTexts(locale, 'menu')?.[english] || english;
}
