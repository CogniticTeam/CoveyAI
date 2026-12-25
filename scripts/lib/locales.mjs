// Reads a desktop UI locale the way the app resolves it at runtime (packages/desktop/frontend/src/i18n):
// en-GB stores only the keys that differ from en, and zh-HK only those that differ from zh-TW.
// en-US uses en, and zh-Hant uses zh-TW.
import { readFileSync } from 'node:fs';

const dir = new URL('../../packages/desktop/frontend/src/i18n/locales/', import.meta.url);
const FILE = { 'en-US': 'en', 'zh-Hant': 'zh-TW' };
const BASE = { 'en-GB': ['en'], 'zh-HK': ['en', 'zh', 'zh-TW'], 'zh-TW': ['en', 'zh'], zh: ['en'] };

const read = name => JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
const merge = (into, from) => {
	for (const [key, value] of Object.entries(from)) {
		into[key] = value && typeof value === 'object' && !Array.isArray(value) && into[key] && typeof into[key] === 'object' && !Array.isArray(into[key])
			? merge({ ...into[key] }, value) : value;
	}
	return into;
};

/** The complete catalog for a UI language, including keys inherited from its fallback languages. */
export function readLocale(name) {
	const file = FILE[name] ?? name;
	return [...(BASE[file] ?? []), file].reduce((catalog, part) => merge(catalog, read(part)), {});
}
