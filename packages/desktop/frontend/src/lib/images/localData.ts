// What the image page keeps on this computer for the signed-in account: the last lists, so the page opens at once
// and offline, and small copies of pictures. All of it goes when the account signs out or changes.
import { getEmail, getToken, getUsername } from '@/utils/authStore';

const PREFIX = 'covey.images.';
const PICTURES = 'covey-images-v1';
/** About 60 MB of thumbnails and previews; the oldest ones go first. */
const KEEP_PICTURES = 400;

export const imageAccount = () => (getToken() ? getEmail() || getUsername() || '' : '');

export function readSaved<T>(name: string): T | undefined {
	try {
		const saved = JSON.parse(localStorage.getItem(PREFIX + name) ?? 'null') as { account: string; value: T } | null;
		return saved && saved.account && saved.account === imageAccount() ? saved.value : undefined;
	} catch { return undefined; }
}

export function writeSaved(name: string, value: unknown) {
	const account = imageAccount();
	if (!account) return;
	try { localStorage.setItem(PREFIX + name, JSON.stringify({ account, value })); } catch { /* Full or blocked: the page reads the service. */ }
}

const pictureKey = (account: string, name: string) => `/__covey-images/${encodeURIComponent(account)}/${name}`;

export async function readPicture(name: string): Promise<Blob | null> {
	const account = imageAccount();
	if (!account || typeof caches === 'undefined') return null;
	try { return await (await (await caches.open(PICTURES)).match(pictureKey(account, name)))?.blob() ?? null; } catch { return null; }
}

let sinceTrim = 0;
export async function writePicture(name: string, blob: Blob) {
	const account = imageAccount();
	if (!account || typeof caches === 'undefined') return;
	try {
		const store = await caches.open(PICTURES);
		await store.put(pictureKey(account, name), new Response(blob, { headers: { 'content-type': blob.type } }));
		// Signed out while the file was being written.
		if (imageAccount() !== account) { await caches.delete(PICTURES); return; }
		if (++sinceTrim < 40) return;
		sinceTrim = 0;
		const keys = await store.keys();
		await Promise.all(keys.slice(0, Math.max(0, keys.length - KEEP_PICTURES)).map(key => store.delete(key)));
	} catch { /* A full disk only means the picture is read again. */ }
}

export async function forgetPicture(id: string) {
	const account = imageAccount();
	if (typeof caches === 'undefined') return;
	try {
		const store = await caches.open(PICTURES);
		await Promise.all(['thumb', 'preview'].map(variant => store.delete(pictureKey(account, `${id}/${variant}`))));
	} catch { /* Nothing was kept. */ }
}

let lastAccount = typeof window === 'undefined' ? '' : imageAccount();
const accountListeners = new Set<() => void>();
/** Runs when another account signs in or this one signs out. */
export function onImageAccountChange(listener: () => void) {
	accountListeners.add(listener);
	return () => { accountListeners.delete(listener); };
}
if (typeof window !== 'undefined') window.addEventListener('tora-auth-changed', () => {
	const account = imageAccount();
	if (account && account === lastAccount) return;
	lastAccount = account;
	for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) {
		// Agreements are kept per account and hold nothing private; the rest belongs to whoever left.
		if (!key.startsWith(`${PREFIX}consent.`)) localStorage.removeItem(key);
	}
	if (typeof caches !== 'undefined') void caches.delete(PICTURES).catch(() => {});
	accountListeners.forEach(listener => listener());
});
