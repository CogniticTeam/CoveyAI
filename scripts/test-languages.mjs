// The languages beside Chinese and English: every text is there with its placeholders and plural forms, the system's
// language is recognized, and menus, notifications and formats really use it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationMenuTemplate } from '../packages/desktop/application-menu.js';
import { NATIVE_LANGUAGES, nativeText, normalizeNativeLanguage, systemLanguage } from '../packages/desktop/native-i18n.js';
import { taskNotificationCopy } from '../packages/desktop/notification-content.js';
import { formatLocale, LANGUAGE_OPTIONS, normalizeLanguage } from '../packages/desktop/frontend/src/i18n/languages.ts';
import { checkLanguage, LANGUAGES } from './i18n/sheets.mjs';

test('every language is complete', () => {
  assert.equal(LANGUAGES.length, 4);
  for (const language of LANGUAGES) assert.deepEqual(checkLanguage(language), [], language);
});

test('the interface and the main process know the same languages', () => {
  assert.deepEqual([...NATIVE_LANGUAGES].sort(), LANGUAGE_OPTIONS.map(option => option.value).sort());
  for (const tag of ['no', 'nn-NO', 'tl-PH', 'in', 'pt-BR', 'pt_PT', 'de-AT', 'es-419', 'fr-CA', 'ja-JP', 'bho-IN', 'fil-PH', 'pl', 'ja-neko', 'ar-EG'])
    assert.equal(normalizeNativeLanguage(tag), normalizeLanguage(tag) ?? 'en-US', tag);
  assert.equal(normalizeLanguage('ar-SA'), 'ar');
  assert.equal(normalizeLanguage('de'), null);
  assert.equal(normalizeLanguage('pl'), null);
  assert.equal(normalizeLanguage('ja-neko'), null);
});

test('the first system language Covey speaks is used; Chinese stays as Electron reads it', () => {
  assert.equal(systemLanguage(['fr-CN', 'zh-Hans-CN'], 'zh-CN'), 'fr-CN');
  assert.equal(systemLanguage(['de-DE', 'fr-CA'], 'en-US'), 'fr-CA');
  assert.equal(systemLanguage(['zh-Hans-HK'], 'zh-CN'), 'zh-CN');
  assert.equal(systemLanguage(['pl-PL'], 'en-GB'), 'en-GB');
  assert.equal(systemLanguage(undefined, 'zh-TW'), 'zh-TW');
});

test('menus and notifications are in the language, with its plurals', () => {
  for (const language of LANGUAGES) {
    const menu = applicationMenuTemplate({ language, isMac: true, send() {}, checkUpdates() {}, openWebsite() {}, openDownloads() {}, openLogs() {}, about() {} });
    assert.equal(menu[1].label, nativeText(language, 'File'));
    const { body } = taskNotificationCopy({ kind: 'completed', content: { title: 'x', files: ['a.js', 'b.js'] } }, language);
    // Arabic has a word form of its own for two and writes no digit.
    assert.ok(body.includes('a.js') && (language === 'ar' || body.includes('2')) && !/[{}]/.test(body), `${language}: ${body}`);
  }
  const files = count => taskNotificationCopy({ kind: 'completed', content: { files: Array.from({ length: count }, (_, i) => `${i}.js`) } }, 'ru').body.split(':')[0].replace(/\d+/, '');
  assert.notEqual(files(2), files(5));
});

test('formats belong to the language or to a named neighbour, never to the system, with digits 0-9', () => {
  for (const { value } of LANGUAGE_OPTIONS) {
    const locale = formatLocale(value);
    assert.ok(Intl.DateTimeFormat.supportedLocalesOf(locale).length, value);
    assert.match(new Intl.NumberFormat(locale).format(1234567), /^[1-7.,\s’'\u00a0\u202f]+$/, value);
  }
});
