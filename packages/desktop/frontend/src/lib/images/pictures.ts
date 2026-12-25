// Pictures of the account as object URLs. A tile asks for its file while it is on screen; files that scroll past before
// their turn are never requested, and the last ones shown stay in memory so scrolling back is instant.
import { useCallback, useEffect, useState } from 'react';

import { forgetPicture, onImageAccountChange, readPicture, writePicture } from './localData';
import { ImageServiceError, imagesApi, type ImageVariant } from '@/api/images';

type Entry = {
	name: string;
	id: string;
	variant: ImageVariant;
	users: Set<() => void>;
	url: string | null;
	error: ImageServiceError | null;
	loading: AbortController | null;
};
const PARALLEL = 6;
const KEEP_UNUSED = 120;
const entries = new Map<string, Entry>();
const waiting: Entry[] = [];
let running = 0;

const nameOf = (id: string, variant: ImageVariant) => `${id}/${variant}`;
const tell = (entry: Entry) => entry.users.forEach(listener => listener());

function drop(entry: Entry) {
	entry.loading?.abort();
	if (entry.url) URL.revokeObjectURL(entry.url);
	entries.delete(entry.name);
}

function trim() {
	let unused = 0;
	for (const entry of [...entries.values()].reverse()) {
		if (entry.users.size) continue;
		// Originals are large: they go as soon as the viewer closes.
		if (entry.variant === 'original' || !entry.url || ++unused > KEEP_UNUSED) drop(entry);
	}
}

async function load(entry: Entry) {
	const controller = new AbortController();
	entry.loading = controller;
	try {
		const kept = entry.variant === 'original' ? null : await readPicture(entry.name);
		const blob = kept ?? await imagesApi.content(entry.id, entry.variant, controller.signal);
		if (controller.signal.aborted) return;
		entry.url = URL.createObjectURL(blob);
		if (!kept && entry.variant !== 'original') void writePicture(entry.name, blob);
	} catch (error) {
		if (controller.signal.aborted) return;
		entry.error = error instanceof ImageServiceError ? error : new ImageServiceError('network');
	} finally {
		if (entry.loading === controller) entry.loading = null;
	}
	tell(entry);
}

function pump() {
	while (running < PARALLEL && waiting.length) {
		const entry = waiting.shift()!;
		if (!entry.users.size || entry.url || entry.loading || entries.get(entry.name) !== entry) continue;
		running++;
		void load(entry).finally(() => { running--; pump(); });
	}
}

function request(entry: Entry) {
	entry.error = null;
	if (!entry.url && !entry.loading && !waiting.includes(entry)) waiting.push(entry);
	pump();
}

function acquire(id: string, variant: ImageVariant, listener: () => void) {
	const name = nameOf(id, variant);
	const entry = entries.get(name) ?? { name, id, variant, users: new Set<() => void>(), url: null, error: null, loading: null };
	// Most recently used last.
	entries.delete(name);
	entries.set(name, entry);
	entry.users.add(listener);
	if (!entry.url) request(entry);
	return () => {
		entry.users.delete(listener);
		if (entry.users.size) return;
		if (entry.loading) drop(entry);
		trim();
	};
}

onImageAccountChange(() => { waiting.length = 0; [...entries.values()].forEach(drop); });

export function forgetImage(id: string) {
	for (const variant of ['thumb', 'preview', 'original'] as const) {
		const entry = entries.get(nameOf(id, variant));
		if (entry && !entry.users.size) drop(entry);
	}
	void forgetPicture(id);
}

/** The picture as a URL for <img>, or null while it loads. `id` null asks for nothing. */
export function usePicture(id: string | null, variant: ImageVariant) {
	const name = id ? nameOf(id, variant) : '';
	const [, redraw] = useState(0);
	useEffect(() => (id ? acquire(id, variant, () => redraw(value => value + 1)) : undefined), [id, variant]);
	const entry = entries.get(name);
	const retry = useCallback(() => {
		const failed = entries.get(name);
		if (!failed) return;
		request(failed);
		tell(failed);
	}, [name]);
	return { url: entry?.url ?? null, error: entry?.error ?? null, retry };
}
