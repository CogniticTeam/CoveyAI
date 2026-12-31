// Translation sheets: every text of Desktop and the web chat that a new language needs, one numbered line per text.
//
//   node scripts/i18n/sheets.mjs export <folder>             writes source-1.tsv, source-2.tsv, …
//   node scripts/i18n/sheets.mjs import <folder> [language]  reads <folder>/<language>/*.tsv, checks it, writes the app's files
//   node scripts/i18n/sheets.mjs check                       checks the files in the repository
//
// A source line is   number <tab> key <tab> English [<tab> Chinese, for short texts]
// a translated one   number <tab> translation
// and a text with a number in it (marked # after its number) has one line per plural form: 12.one, 12.few, 12.other.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileTexts } from './native-source.mjs';
import { NATIVE_LANGUAGES } from '../../packages/desktop/native-i18n.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const locales = join(root, 'packages/desktop/frontend/src/i18n/locales');
const native = join(root, 'packages/desktop/native-texts');
const web = join(root, 'website/tochat/src/locales');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const LANGUAGES = NATIVE_LANGUAGES.filter(language => !/^(?:en|zh)/.test(language));

const flatten = (value, path = [], out = new Map()) => {
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) flatten(item, [...path, key], out);
  else out.set(path.join('\u001f'), value);
  return out;
};
/** Puts a flat list of paths back into objects; `shape` says where the arrays are. */
function nest(entries, shape) {
  const out = Array.isArray(shape) ? [] : {};
  for (const [path, value] of entries) {
    const parts = path.split('\u001f');
    let at = out, like = shape;
    for (const [index, part] of parts.entries()) {
      if (index === parts.length - 1) { at[part] = value; break; }
      like = like?.[part];
      at = at[part] ??= Array.isArray(like) ? [] : {};
    }
  }
  return out;
}

/** Plural forms a language needs. */
export const pluralForms = language => new Intl.PluralRules(language).resolvedOptions().pluralCategories;
/** "many" of these languages is for whole millions only, where the other form is right as well. */
const FEW_MILLIONS = new Set(['es', 'fr']);
const wanted = language => pluralForms(language).filter(form => !(form === 'many' && FEW_MILLIONS.has(language)));

const placeholders = text => (String(text).match(/\{\{\s*\w+\s*\}\}|\{\w+\}|<\/?[A-Za-z][^>]*>|`[^`]+`/g) ?? []).map(item => item.replace(/\s/g, '')).sort().join(' ');

/** All texts, as [{ target, key, english, chinese, forms }]; `forms` marks a text with a number in it. */
export function texts() {
  const unused = json(new URL('./unused-keys.json', import.meta.url)), skip = key => unused.some(item => (item.endsWith('.') ? key.startsWith(item) : key === item));
  const en = json(join(locales, 'en.json')), english = flatten(en), chinese = flatten(json(join(locales, 'zh.json')));
  const list = [];
  for (const [path, text] of english) {
    const key = path.replaceAll('\u001f', '.');
    if (skip(key) || !String(text).trim()) continue;
    if (path.endsWith('_one')) continue;
    if (path.endsWith('_other')) {
      const base = path.slice(0, -6);
      list.push({ target: 'locale', path: base, key: key.slice(0, -6), english: { one: english.get(`${base}_one`) ?? text, other: text }, chinese: chinese.get(path), forms: 'suffix' });
    } else list.push({ target: 'locale', path, key, english: text, chinese: chinese.get(path), ...(/\{\{\s*count\s*\}\}/.test(text) ? { forms: 'both' } : {}) });
  }
  for (const item of copyFileTexts(root)) list.push(item);
  if (existsSync(join(web, 'web-texts.json'))) for (const [source, text] of Object.entries(json(join(web, 'web-texts.json')))) list.push({ target: 'web', path: source, key: '@web', english: text, chinese: source });
  return { list, shape: en };
}

const sameText = item => JSON.stringify([item.english, item.chinese ?? null, item.forms ? 1 : 0, /\{\w+\}/.test(JSON.stringify(item.english))]);
/** Texts with the same English and Chinese are translated once. */
export function units() {
  const { list, shape } = texts(), byText = new Map();
  for (const item of list) {
    const id = sameText(item);
    if (!byText.has(id)) byText.set(id, { items: [] });
    byText.get(id).items.push(item);
  }
  return { units: [...byText.values()].map((unit, index) => ({ number: index + 1, ...unit, ...unit.items[0] })), shape };
}

const escape = text => String(text).replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\t', '\\t');
const unescape = text => text.replace(/\\(.)/g, (_all, mark) => (mark === 'n' ? '\n' : mark === 't' ? '\t' : mark));

function exportSheets(folder, size = 9500) {
  mkdirSync(folder, { recursive: true });
  let part = 1, lines = [], length = 0;
  const flush = () => { if (lines.length) writeFileSync(join(folder, `source-${part++}.tsv`), lines.join('\n') + '\n'); lines = []; length = 0; };
  for (const { number, key, english, chinese, forms } of units().units) {
    const text = forms ? `${escape(english.one ?? english)} ‖ ${escape(english.other ?? english)}` : escape(english);
    const shown = forms && !english.other ? escape(english) : text;
    const hint = chinese && shown.length <= 26 && /[A-Za-z]/.test(shown) ? `\t${escape(chinese)}` : '';
    lines.push(`${number}${forms ? '#' : ''}\t${key}\t${shown}${hint}`);
    length += shown.length;
    if (length > size) flush();
  }
  flush();
  console.log(`${units().units.length} texts in ${part - 1} files`);
}

function readSheets(folder) {
  const found = new Map(), problems = [];
  for (const name of readdirSync(folder).filter(file => file.endsWith('.tsv')).sort()) for (const [index, line] of readFileSync(join(folder, name), 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    const match = /^(\d+)(?:\.(zero|one|two|few|many|other))?#?\t(.*)$/.exec(line);
    if (!match) { problems.push(`${name}:${index + 1} is not a translation: ${line.slice(0, 60)}`); continue; }
    const number = Number(match[1]);
    if (!found.has(number)) found.set(number, {});
    found.get(number)[match[2] ?? 'text'] = unescape(match[3].replace(/\r$/, ''));
  }
  return { found, problems };
}

function importLanguage(folder, language) {
  const { units: all, shape } = units(), { found, problems } = readSheets(join(folder, language));
  const locale = [], files = {}, webTexts = {};
  for (const unit of all) {
    const given = found.get(unit.number);
    const name = `${unit.number}${unit.forms ? '#' : ''} ${unit.key}`;
    if (!given) { problems.push(`${name}: missing`); continue; }
    const forms = unit.forms ? wanted(language) : ['text'];
    // Separators and units are joined to their neighbours: a space at an end of the English is needed here too.
    // Japanese puts none there.
    const ends = typeof unit.english === 'string' && language !== 'ja' ? [/^ /.test(unit.english), / $/.test(unit.english)] : [false, false];
    const spaced = text => (!text ? text : `${ends[0] && !/^\s/.test(text) ? ' ' : ''}${text}${ends[1] && !/\s$/.test(text) ? ' ' : ''}`);
    const read = form => spaced(given[form] ?? (unit.forms ? given.other ?? given.text : given.text ?? given.other));
    for (const form of forms) {
      const text = read(form), source = unit.forms ? unit.english[form === 'one' ? 'one' : 'other'] ?? unit.english : unit.english;
      if (!text?.trim()) { problems.push(`${name}: no ${form}`); continue; }
      if (unit.forms && given[form] === undefined && given.other === undefined) problems.push(`${name}: form ${form} missing`);
      // "1 file" may name the number in words, in English too.
      const loose = value => (form === 'one' || form === 'two' ? placeholders(value).replace(/\{\{count\}\}|\{n\}/g, '').trim() : placeholders(value));
      if (loose(text) !== loose(source)) problems.push(`${name}: placeholders "${placeholders(text)}", expected "${placeholders(source)}"`);
    }
    for (const item of unit.items) {
      if (item.target === 'web') { webTexts[item.path] = read('text'); continue; }
      if (item.target === 'locale') {
        if (!item.forms) { locale.push([item.path, read('text')]); continue; }
        const same = forms.every(form => read(form) === read('other'));
        if (item.forms === 'both') locale.push([item.path, read('other')]);
        if (item.forms === 'suffix' || !same) for (const form of pluralForms(language)) locale.push([`${item.path}_${form}`, read(form) ?? read('other')]);
        // Without plural rules of its own the browser takes the system's; whatever form it asks for is found here.
        continue;
      }
      (files[item.target] ??= []).push([item.path, item.forms ? Object.fromEntries(forms.map(form => [form, read(form)])) : read('text')]);
    }
  }
  if (problems.length) return problems;
  const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  write(join(locales, `${language}.json`), nest(locale, shape));
  mkdirSync(native, { recursive: true });
  write(join(native, `${language}.json`), Object.fromEntries(Object.entries(files).map(([section, entries]) => [section, nest(entries, section === 'permissions' ? { steps: { accessibility: { howAdd: [] } }, helpItems: [] } : {})])));
  if (Object.keys(webTexts).length) { mkdirSync(join(web, 'more'), { recursive: true }); write(join(web, 'more', `${language}.json`), webTexts); }
  return [];
}

/** Every language has every text with the same placeholders, and all its plural forms. */
export function checkLanguage(language) {
  const problems = [], { list } = texts();
  const translated = flatten(json(join(locales, `${language}.json`))), nativeFile = json(join(native, `${language}.json`));
  const webFile = existsSync(join(web, 'more', `${language}.json`)) ? json(join(web, 'more', `${language}.json`)) : null;
  const known = new Set();
  const compare = (key, text, source, form) => {
    if (typeof text !== 'string' || !text.trim()) { problems.push(`${key}: missing`); return; }
    const loose = value => (form === 'one' || form === 'two' ? placeholders(value).replace(/\{\{count\}\}|\{n\}/g, '').trim() : placeholders(value));
    if (loose(text) !== loose(source)) problems.push(`${key}: placeholders "${placeholders(text)}", expected "${placeholders(source)}"`);
    if (text.includes('\uFFFD')) problems.push(`${key}: broken character`);
  };
  for (const item of list) {
    if (item.target === 'locale') {
      if (item.forms !== 'suffix') { known.add(item.path); compare(item.key, translated.get(item.path), item.english); }
      if (item.forms) for (const form of pluralForms(language)) {
        const path = `${item.path}_${form}`; known.add(path);
        if (item.forms === 'suffix' || translated.has(path)) compare(`${item.key}_${form}`, translated.get(path), item.english[form === 'one' ? 'one' : 'other'] ?? item.english, form);
      }
      if (item.forms === 'suffix') known.add(item.path);
    } else if (item.target === 'web') { if (webFile) compare(`web ${item.path}`, webFile[item.path], item.english); }
    else {
      const value = item.path.split('\u001f').reduce((at, part) => at?.[part], nativeFile[item.target]);
      if (item.forms) for (const form of wanted(language)) compare(`${item.key} ${form}`, value?.[form], item.english[form === 'one' ? 'one' : 'other'], form);
      else compare(item.key, value, item.english);
    }
  }
  for (const path of translated.keys()) if (!known.has(path)) problems.push(`${path.replaceAll('\u001f', '.')}: not in English`);
  return problems;
}

const [command, folder, only] = process.argv.slice(2);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = false;
  const report = (language, problems) => { failed ||= problems.length > 0; console.log(problems.length ? `${language}: ${problems.length} problems\n  ${problems.slice(0, 60).join('\n  ')}` : `${language}: complete`); };
  if (command === 'export') exportSheets(folder);
  else if (command === 'import') for (const language of only ? [only] : LANGUAGES) report(language, importLanguage(folder, language));
  else if (command === 'check') for (const language of LANGUAGES) report(language, checkLanguage(language));
  else { console.error('export <folder> | import <folder> [language] | check'); failed = true; }
  process.exitCode = failed ? 1 : 0;
}
