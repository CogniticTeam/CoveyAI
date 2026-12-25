// Pictures being made. The service owns the state: this file only follows it, so leaving the page, losing the
// connection or starting on another device never stops or restarts anything.
import type { InfiniteData } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { createEventParser, reconnectDelay } from './events';
import { onImageAccountChange, writeSaved } from './localData';
import { jobEnded } from './progress';
import { imagesApi, ImageServiceError, isFinished, type ImageJob, type ImagePage, type RemoteImage } from '@/api/images';
import { announceAccountChange } from '@/lib/accountSync';
import { queryClient } from '@/lib/query-client';

export const IMAGES_CHANGED = 'covey-images-changed';
export const libraryKey = ['images', 'library'] as const;

export type TrackedJob = { job: ImageJob; /** The last state is real but may be old. */ reconnecting: boolean };

const SILENCE = 45_000;
let tracked: readonly TrackedJob[] = [];
const following = new Map<string, AbortController>();
const listeners = new Set<() => void>();
const finishedListeners = new Set<(job: ImageJob) => void>();
/** Dismissed or finished here, so a late list of active jobs does not bring them back. */
const settled = new Set<string>();

let movedAt = -Infinity;
/** A job or its picture has just changed what stands on the page. */
export const movedRecently = () => performance.now() - movedAt < 700;

function publish(next: readonly TrackedJob[]) {
	movedAt = performance.now();
	tracked = next;
	listeners.forEach(listener => listener());
}

function patch(id: string, change: Partial<TrackedJob>) {
	publish(tracked.map(entry => (entry.job.id === id ? { ...entry, ...change } : entry)));
}

/** Puts new pictures at the front of the loaded library. */
export function addToLibrary(images: RemoteImage[]) {
	movedAt = performance.now();
	queryClient.setQueriesData<InfiniteData<ImagePage, string | null>>({ queryKey: libraryKey }, data => {
		if (!data?.pages.length) return data;
		const known = new Set(data.pages.flatMap(page => page.images.map(image => image.id)));
		const fresh = images.filter(image => !known.has(image.id));
		if (!fresh.length) return data;
		const [first, ...rest] = data.pages;
		return { ...data, pages: [{ ...first, images: [...fresh, ...first.images] }, ...rest] };
	});
}

export function removeFromLibrary(id: string) {
	queryClient.setQueriesData<InfiniteData<ImagePage, string | null>>({ queryKey: libraryKey }, data => data && ({
		...data, pages: data.pages.map(page => ({ ...page, images: page.images.filter(image => image.id !== id) })),
	}));
}

let refreshing: Promise<void> | null = null, refreshAgain = false;
/**
 * Brings the loaded library up to date with one request, however far it was scrolled: the first page is read again and
 * what follows it stays. Calls while one runs are answered by a single further read.
 */
export function refreshLibrary(): Promise<void> {
	if (refreshing) { refreshAgain = true; return refreshing; }
	const read = async () => {
		const first = await imagesApi.library(null);
		queryClient.setQueriesData<InfiniteData<ImagePage, string | null>>({ queryKey: libraryKey }, data => {
			if (!data) return data;
			const last = first.images.at(-1), shown = new Set(first.images.map(image => image.id));
			// Newer than the end of the first page but not on it: deleted.
			const rest = last && first.nextCursor ? data.pages.flatMap(page => page.images).filter(image => !shown.has(image.id) && image.createdAt <= last.createdAt) : [];
			return rest.length
				? { pages: [first, { images: rest, nextCursor: data.pages.at(-1)!.nextCursor }], pageParams: [null, first.nextCursor] }
				: { pages: [first], pageParams: [null] };
		});
		writeSaved('library', first);
	};
	refreshing = read().finally(() => {
		refreshing = null;
		if (refreshAgain) { refreshAgain = false; void refreshLibrary().catch(() => { /* The next event reads again. */ }); }
	});
	return refreshing;
}

/** Takes a snapshot from the service. Older ones than the one shown are dropped. */
function receive(job: ImageJob) {
	const current = tracked.find(entry => entry.job.id === job.id);
	if (current && job.seq < current.job.seq) return;
	if (!isFinished(job)) {
		if (settled.has(job.id)) return;
		publish(current ? tracked.map(entry => (entry === current ? { job, reconnecting: false } : entry)) : [{ job, reconnecting: false }, ...tracked]);
		return;
	}
	if (settled.has(job.id)) return;
	settled.add(job.id);
	jobEnded(job);
	if (job.state === 'completed') addToLibrary(job.images);
	// A failure stays on the page with its reason until it is dealt with.
	publish(job.state === 'failed'
		? current ? tracked.map(entry => (entry === current ? { job, reconnecting: false } : entry)) : [{ job, reconnecting: false }, ...tracked]
		: tracked.filter(entry => entry.job.id !== job.id));
	if (job.allowance !== 'none') announceAccountChange('quota');
	finishedListeners.forEach(listener => listener(job));
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
	const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); window.removeEventListener('online', done); resolve(); };
	const timer = setTimeout(done, ms);
	signal.addEventListener('abort', done);
	window.addEventListener('online', done);
});

/** Reads the stream until the job ends (true) or the connection does (false). */
async function readStream(id: string, stop: AbortSignal): Promise<boolean> {
	const quiet = new AbortController();
	let timer = setTimeout(() => quiet.abort(), SILENCE), ended = false;
	try {
		const response = await imagesApi.events(id, AbortSignal.any([stop, quiet.signal]));
		const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
		const parse = createEventParser((_event, data) => {
			let job: ImageJob;
			try { job = JSON.parse(data) as ImageJob; } catch { return; }
			if (job?.id !== id || !job.state) return;
			receive(job);
			ended ||= isFinished(job);
		});
		for (;;) {
			const { done, value } = await reader.read();
			if (done || ended) break;
			clearTimeout(timer);
			timer = setTimeout(() => quiet.abort(), SILENCE);
			parse(value);
			if (ended) { void reader.cancel().catch(() => {}); break; }
		}
	} finally { clearTimeout(timer); }
	return ended;
}

async function followJob(id: string, stop: AbortSignal) {
	let failures = 0;
	while (!stop.aborted) {
		try {
			// After three broken streams, plain reads: some networks do not carry streams at all.
			if (failures < 3) { if (await readStream(id, stop)) return; }
			else { const job = await imagesApi.job(id, stop); receive(job); if (isFinished(job)) return; }
			if (failures < 3) failures++;
		} catch (error) {
			if (stop.aborted) return;
			if (error instanceof ImageServiceError && (error.status === 404 || error.status === 401 || error.status === 403)) {
				publish(tracked.filter(entry => entry.job.id !== id));
				return;
			}
			failures++;
			patch(id, { reconnecting: true });
		}
		await pause(failures < 3 ? reconnectDelay(failures - 1) : 3000, stop);
	}
}

/** Shows a job and follows it to its end. */
export function trackJob(job: ImageJob) {
	receive(job);
	if (isFinished(job) || settled.has(job.id) || following.has(job.id)) return;
	const controller = new AbortController();
	following.set(job.id, controller);
	void followJob(job.id, controller.signal).finally(() => { if (following.get(job.id) === controller) following.delete(job.id); });
}

/** Picks up jobs started before, or on another device. */
export async function resumeJobs(signal?: AbortSignal) {
	const jobs = await imagesApi.activeJobs(signal);
	[...jobs].reverse().forEach(trackJob);
}

export async function cancelJob(id: string) { receive(await imagesApi.cancel(id)); }

export function dismissJob(id: string) {
	settled.add(id);
	publish(tracked.filter(entry => entry.job.id !== id));
}

export function onJobFinished(listener: (job: ImageJob) => void) {
	finishedListeners.add(listener);
	return () => { finishedListeners.delete(listener); };
}

onImageAccountChange(() => {
	following.forEach(controller => controller.abort());
	following.clear();
	settled.clear();
	publish([]);
	queryClient.removeQueries({ queryKey: ['images'] });
});

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTrackedJobs = () => useSyncExternalStore(subscribe, () => tracked);
