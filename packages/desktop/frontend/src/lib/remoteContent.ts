// Content that changes without a new version: GET /mobile/content of the account service.
// The last good answer is used at once at the start, a new one is read behind it, and without either the built-in texts
// stay. Only the texts in remoteContentKeys.json can be changed, as plain text with the same placeholders.
import { useSyncExternalStore } from 'react';

import KEYS from './remoteContentKeys.json';
import { NO_CONTENT, onRemoteContent, remoteContent, setRemoteContent, type Allowance, type RemoteContent } from './remoteContentState';
import i18n, { CONTENT_CHANGED } from '@/i18n';
import { cloudApi } from '@/utils/modelSync';

const SCHEMA = 1, CACHE = 'covey.content.v1.', EVERY = 10 * 60_000, AGAIN = 60_000, MAX = 400_000;
const LISTS: Record<string, string> = { 'welcome.general': 'chat.greetingLines', 'welcome.morning': 'chat.greetingMorningLines', 'welcome.afternoon': 'chat.greetingAfternoonLines', 'welcome.evening': 'chat.greetingEveningLines', 'welcome.night': 'chat.greetingNightLines' };
const allowed = new Set<string>(KEYS);

// ---- Reading an answer. Whatever is unknown or not as expected is left out; the rest counts. ----

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const pick = <T>(value: unknown, keep: (key: string, item: unknown) => item is T): Record<string, T> =>
	Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter((entry): entry is [string, T] => keep(entry[0], entry[1])));
const words = (value: unknown, limit: number): value is string => typeof value === 'string' && !!value.trim() && value.length <= limit;
const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(match => match[1]).sort().join();
function safeLink(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	try {
		const { protocol, hostname, pathname, username, port } = new URL(value);
		return protocol === 'https:' && !username && !port && (/^(?:(?:www|status)\.)?cogniticteam\.com$|^(?:www\.)?cogniticteam\.com\.cn$/.test(hostname) || hostname === 'github.com' && pathname.startsWith('/CogniticTeam/'));
	} catch { return false; }
}
export function parseContent(value: unknown): RemoteContent | null {
	if (!isObject(value) || value.schema !== SCHEMA || typeof value.language !== 'string' || !Number.isSafeInteger(value.revision)) return null;
	const plans = isObject(value.plans) ? value.plans : {};
	const isAllowance = (_: string, item: unknown): item is Allowance => isObject(item) && Object.values(item).every(amount => Number.isSafeInteger(amount) && Number(amount) > 0);
	return {
		revision: value.revision as number, language: value.language,
		texts: pick(value.texts, (key, item): item is string => allowed.has(key) && words(item, 5000) && !item.includes('$t(')),
		versions: pick(value.versions, (key, item): item is string => allowed.has(key) && typeof item === 'string' && /^[0-9a-f]{12}$/.test(item)),
		lists: pick(value.lists, (key, item): item is string[] => key in LISTS && Array.isArray(item) && item.length > 0 && item.length <= 40 && item.every(line => words(line, 200) && !line.includes('{{') && !line.includes('$t('))),
		links: pick(value.links, (_, item): item is string => safeLink(item)),
		plans: {
			names: pick(plans.names, (_, item): item is string => words(item, 60)),
			...(typeof plans.recommended === 'string' ? { recommended: plans.recommended } : {}),
			...(isObject(plans.credits) ? { credits: pick(plans.credits, isAllowance) } : {}),
		},
		models: pick(value.models, (_, item): item is string => words(item, 60)),
	};
}

// ---- Showing it. The app's own texts are kept aside, so that a change can be taken back. ----

const originals = new Map<string, { language: string; key: string; value: unknown }>();
function show(next: RemoteContent) {
	const language = i18n.language;
	for (const { language: code, key, value } of originals.values()) i18n.addResource(code, 'translation', key, value as string, { silent: true });
	originals.clear();
	const replace = (key: string, value: unknown, fits: (own: unknown) => boolean) => {
		const own = i18n.getResource(language, 'translation', key);
		if (!fits(own)) return false;
		originals.set(key, { language, key, value: own });
		i18n.addResource(language, 'translation', key, value as string, { silent: true });
		return true;
	};
	for (const [key, text] of Object.entries(next.texts)) {
		// A consent text that cannot be shown must not be the one that counts as agreed to.
		if (!replace(key, text, own => typeof own === 'string' && placeholders(own) === placeholders(text))) delete next.versions[key];
	}
	for (const [name, lines] of Object.entries(next.lists)) replace(LISTS[name], lines, Array.isArray);
	setRemoteContent(next);
	i18n.emit(CONTENT_CHANGED);
}

function saved(language: string): [RemoteContent, string] | null {
	try {
		const text = localStorage.getItem(CACHE + language) ?? '', next = text ? parseContent(JSON.parse(text)) : null;
		return next && [next, text];
	} catch { return null; }
}

let askedAt = 0, turn = 0, shownText = '', started = false;
async function refresh() {
	const mine = ++turn, language = i18n.language;
	askedAt = Date.now();
	try {
		// The browser keeps the answer and asks whether it is still the newest one. No session: it is the same for everybody.
		const response = await fetch(`${cloudApi()}/mobile/content?platform=desktop&language=${encodeURIComponent(language)}`, { credentials: 'omit', cache: 'no-cache', redirect: 'error', signal: AbortSignal.timeout(8000) });
		if (!response.ok) return;
		const text = await response.text(), next = text.length <= MAX ? parseContent(JSON.parse(text)) : null;
		if (mine !== turn || language !== i18n.language || !next || text === shownText) return;
		try { localStorage.setItem(CACHE + language, text); } catch { /* Read again at the next start. */ }
		shownText = text;
		show(next);
	} catch { /* Offline, or a service from before this: what is shown stays. */ }
}
function change() {
	const [content, text] = saved(i18n.language) ?? [structuredClone(NO_CONTENT), ''];
	shownText = text;
	show(content);
	void refresh();
}

/** Before the first page is drawn, once the language is loaded. Never waits for the network. */
export function startRemoteContent() {
	if (started) return;
	started = true;
	change();
	i18n.on('languageChanged', change);
	const back = () => { if (document.visibilityState === 'visible' && Date.now() - askedAt >= AGAIN) void refresh(); };
	window.addEventListener('focus', back);
	document.addEventListener('visibilitychange', back);
	window.addEventListener('online', () => void refresh());
	setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, EVERY);
}
export const useRemoteContent = () => useSyncExternalStore(onRemoteContent, remoteContent);
