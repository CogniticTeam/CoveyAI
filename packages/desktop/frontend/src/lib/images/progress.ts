// How far along a picture is, in percent. The models report nothing while they work (no stream, no partial picture),
// so this is an estimate from how long pictures of the same kind took: it only rises, it slows down towards the end,
// and it stays below 100 until the picture is really there. Nothing here may be shown as the service's own progress.
// ios/Covey/Services/ImageProgress.swift has the same numbers: change both together.
import type { ImageJob } from '@/api/images';

/**
 * Seconds from the start of the work to the picture, where this device has not seen one yet.
 * Measured 2026-12-24 with the real models: Flash at 2K took 10–24 s (median 13) plus about 4 s to fetch the result;
 * Pro took 15 s at 1K and 27 s at 1.5K (once each). The rest is in proportion.
 */
const USUAL: Record<string, [small: number, middle: number, large: number]> = { flash: [12, 15, 18], pro: [20, 32, 42] };
const KEPT = 7, STORE = 'covey.images.durations.v1';

type Timed = Pick<ImageJob, 'model' | 'kind' | 'expectedSize'>;

/** Pictures that take alike: the same model, about the same size, made or changed. */
export function progressClass(job: Timed): string {
	const pixels = job.expectedSize ? job.expectedSize.width * job.expectedSize.height : 0;
	return `${job.model}|${!pixels ? 'auto' : pixels < 1.6e6 ? 'small' : pixels < 3e6 ? 'middle' : 'large'}|${job.kind}`;
}

function usual(job: Timed): number {
	const [small, middle, large] = USUAL[/pro/i.test(job.model) ? 'pro' : /flash/i.test(job.model) ? 'flash' : ''] ?? [16, 22, 28];
	const size = progressClass(job).split('|')[1];
	return size === 'small' ? small : size === 'large' ? large : middle;
}

function read(): Record<string, number[]> {
	try { const kept = JSON.parse(localStorage.getItem(STORE) ?? '{}'); return kept && typeof kept === 'object' ? kept : {}; } catch { return {}; }
}

/** Seconds a picture like this one is expected to take: what this device saw, held to the usual time while it saw little. */
export function expectedSeconds(job: Timed, kept: Record<string, number[]> = read()): number {
	const seen = (Array.isArray(kept[progressClass(job)]) ? kept[progressClass(job)] : []).filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
	if (!seen.length) return usual(job);
	const median = seen.length % 2 ? seen[(seen.length - 1) / 2] : (seen[seen.length / 2 - 1] + seen[seen.length / 2]) / 2;
	const trust = Math.min(1, seen.length / 3);
	return Math.max(5, Math.min(180, usual(job) + (median - usual(job)) * trust));
}

/** Remembers how long a finished picture took, for the next one of its kind. */
export function recordDuration(job: Timed, seconds: number) {
	if (!(seconds >= 2 && seconds <= 600)) return;
	try {
		const kept = read(), key = progressClass(job);
		kept[key] = [...(Array.isArray(kept[key]) ? kept[key] : []), Math.round(seconds * 10) / 10].slice(-KEPT);
		localStorage.setItem(STORE, JSON.stringify(kept));
	} catch { /* The usual times stay in use. */ }
}

/** 0–99 after `elapsed` of `expected` seconds: 66 at half the time, 89 when it is up, then ever slower towards 99. */
export function estimatePercent(elapsed: number, expected: number): number {
	if (!(elapsed > 0) || !(expected > 0)) return 0;
	return Math.min(99, Math.floor(99.5 * (1 - Math.exp(-2.2 * elapsed / expected))));
}

/** When the work on a job began, in the service's time; null while it waits its turn. */
export function workStart(job: Pick<ImageJob, 'state' | 'timings'>): number | null {
	return job.state === 'preparing' || job.state === 'queued' ? null : job.timings.startedAt ?? job.timings.createdAt;
}

type Followed = { shown: number; expected: number; /** Seen before its work began. */ waited: boolean; /** This device's clock when the work began. */ began: number | null };
const followed = new Map<string, Followed>();

/**
 * The number to show for a job now. It never goes back: not when the connection is lost and found, not when the
 * service's clock and this one disagree, not when the page is left and opened again.
 */
export function jobPercent(job: ImageJob, now = Date.now()): number {
	let entry = followed.get(job.id);
	if (!entry) {
		if (followed.size > 200) followed.clear();
		followed.set(job.id, entry = { shown: 0, expected: expectedSeconds(job), waited: false, began: null });
	}
	const start = workStart(job);
	if (start === null) { entry.waited = true; return entry.shown; }
	// A job seen from its beginning is timed by this clock alone. One found already running (after a restart, or
	// started elsewhere) has the service's start to go by, so it goes on where it was.
	entry.began ??= entry.waited || Math.abs(now - start) < 5000 ? now : Math.min(now, start);
	entry.shown = Math.max(entry.shown, estimatePercent((now - entry.began) / 1000, entry.expected));
	return entry.shown;
}

/** The last number shown for a job, for the moment its picture takes its place. */
export const lastPercent = (jobId: string | null | undefined) => (jobId && followed.get(jobId)?.shown) || 0;

/** Called when a job ends: a finished one teaches the next estimate. */
export function jobEnded(job: ImageJob, now = Date.now()) {
	const entry = followed.get(job.id);
	if (job.state !== 'completed') { followed.delete(job.id); return; }
	const { startedAt, finishedAt } = job.timings;
	// The service's own two times are free of this device's clock. Without them, what was watched here counts, if it was watched from the start.
	if (startedAt && finishedAt && finishedAt > startedAt) recordDuration(job, (finishedAt - startedAt) / 1000);
	else if (entry?.began) recordDuration(job, (now - entry.began) / 1000);
}
