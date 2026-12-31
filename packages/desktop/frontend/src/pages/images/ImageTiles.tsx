import { Download, ImageOff, Pencil, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { ImageFlock } from './ImageFlock';
import type { ImageTemplate, RemoteImage } from '@/api/images';
import { Button } from '@/components/ui/button';
import { SkeletonBeam } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n/useI18n';
import { clampRatio } from '@/lib/images/collage';
import type { TrackedJob } from '@/lib/images/jobs';
import { usePicture } from '@/lib/images/pictures';
import { jobPercent, lastPercent, workStart } from '@/lib/images/progress';
import { SERVICE_LANGUAGES, serviceMessage } from '@/lib/serviceError';
import { cn } from '@/lib/utils';

const FRAME = 'image-frame group/tile relative size-full overflow-hidden rounded-[14px] bg-muted';
/** The flock flies on the page itself, as on iOS. */
const WAITING = 'bg-transparent after:hidden';
const COVER = 'absolute inset-0 block size-full cursor-pointer rounded-[14px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--foreground),inset_0_0_0_4px_var(--background)] focus-visible:outline-none';

/** When a job that ended on screen began, so its flock flies on until the picture is there. */
export type Arrival = { since: number; start: number | null };

/**
 * How far along a picture is thought to be. An estimate from the time such pictures take, not the service's word,
 * which the hint says. Readers of the screen hear it in steps of ten, not every change.
 */
function Percent({ value, label, className }: { value: number; label: string; className?: string }) {
	const { t } = useTranslation();
	const step = value >= 100 ? 100 : Math.floor(value / 10) * 10;
	return (
		<span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={step} aria-valuetext={t('images.job.about', { percent: step })} title={t('images.job.estimated')} data-percent={value}
			className={cn('absolute bottom-3 start-3 rounded-[10px] border border-border bg-card px-2.5 py-1 text-[13px] leading-5 font-medium text-muted-foreground tabular-nums select-none', className)}>
			<span aria-hidden>{value}%</span>
		</span>
	);
}

/** The estimate for a running job, read again a few times a second and drawn again only when the number changes. */
function useJobPercent(job: TrackedJob['job'], holds: boolean) {
	const [value, setValue] = useState(() => (holds ? lastPercent(job.id) : jobPercent(job)));
	const latest = useRef(job);
	useEffect(() => { latest.current = job; });
	useEffect(() => {
		if (holds) return;
		const read = () => setValue(jobPercent(latest.current));
		read();
		const timer = setInterval(read, 200);
		return () => clearInterval(timer);
	}, [holds, job.id, job.state]);
	return value;
}

/** Proportions of a template that has no picture to show. */
export const TEXT_CARD = 0.78;

/** Written by us only where the picture does not show the mark itself. */
export function AiMark() {
	const { t } = useTranslation();
	return <span className="pointer-events-none absolute end-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] leading-4 font-medium text-white">{t('images.aiGenerated')}</span>;
}

function useAfterPause(wanted: boolean) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		if (!wanted) return;
		const timer = setTimeout(() => setReady(true), 220);
		return () => clearTimeout(timer);
	}, [wanted]);
	return wanted && ready;
}

/** A picture that fades in once, over whatever stood in its place. */
function Artwork({ src, arrives, onShown }: { src: string; /** Out of focus to sharp, as it grows out of the dots. */ arrives?: boolean; onShown?: () => void }) {
	const [shown, setShown] = useState(false);
	return (
		<img src={src} alt="" decoding="async" draggable={false} onLoad={() => { setShown(true); onShown?.(); }}
			className={cn('absolute inset-0 size-full object-cover object-right-bottom', arrives ? shown ? 'image-arrives' : 'opacity-0' : ['transition-opacity duration-300 motion-reduce:transition-none', shown ? 'opacity-100' : 'opacity-0'])} />
	);
}

export function PictureTile({ image, width, tabIndex, arrival, onOpen, onEdit, onSave }: {
	image: RemoteImage; width: number; tabIndex: number; /** Its job was on screen: the flock stays until the picture is there. */ arrival?: Arrival; onOpen: () => void; onEdit?: () => void; onSave: () => void;
}) {
	const { t } = useTranslation();
	const ratio = image.height / image.width;
	// Thumbnails are 384 px on the long side. On a sharp screen a tile needs more, and gets it once scrolling rests on it.
	const sharper = useAfterPause(width * Math.max(1, ratio) * window.devicePixelRatio > 440);
	const thumb = usePicture(image.id, 'thumb'), preview = usePicture(sharper ? image.id : null, 'preview');
	const failed = !thumb.url && !preview.url && thumb.error;
	const [arriving] = useState(arrival), [shown, setShown] = useState(false);
	const fades = cn('transition-opacity duration-600 ease-out motion-reduce:duration-200', shown && 'opacity-0');
	return (
		<div className={cn(FRAME, arriving && !shown && !failed && WAITING)}>
			{arriving && !failed && <ImageFlock since={arriving.since} start={arriving.start} leaving={shown} className={fades} />}
			{/* Until it is read the frame is a placeholder; a picture growing out of the flock has the flock instead. */}
			{!arriving && !shown && !failed && <SkeletonBeam />}
			{thumb.url && <Artwork src={thumb.url} arrives={!!arriving} onShown={() => setShown(true)} />}
			{/* 100 only now that the picture is drawn; until then, where the job left off. */}
			{arriving && !failed && <Percent value={shown ? 100 : Math.max(1, lastPercent(image.jobId))} label={t('images.job.generating')} className={fades} />}
			{preview.url && <Artwork src={preview.url} onShown={() => setShown(true)} />}
			<button type="button" data-tile-main tabIndex={tabIndex} onClick={failed ? thumb.retry : onOpen} className={COVER}
				aria-label={failed ? t('images.tile.retry') : t('images.tile.open', { prompt: image.prompt || t('images.untitled') })}>
				{failed && <span className="flex size-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground"><ImageOff className="size-5" />{t('images.tile.retry')}</span>}
			</button>
			{!failed && image.aiGenerated && (!image.visibleLabel || clampRatio(ratio) !== ratio) && <AiMark />}
			{!failed && (
				<div className="pointer-events-none absolute top-2 end-2 flex gap-1.5 opacity-0 transition-opacity duration-150 group-hover/tile:pointer-events-auto group-hover/tile:opacity-100 motion-reduce:transition-none">
					{onEdit && <TileAction label={t('images.action.edit')} onClick={onEdit}><Pencil /></TileAction>}
					<TileAction label={t('images.action.save')} onClick={onSave}><Download /></TileAction>
				</div>
			)}
		</div>
	);
}

/** For the pointer only: the same actions are in the viewer, which the keyboard opens. */
function TileAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" tabIndex={-1} aria-label={label} title={label} onClick={onClick}
			className="grid size-8 place-items-center rounded-[10px] bg-black/60 text-white hover:bg-black/80 [&_svg]:size-4">
			{children}
		</button>
	);
}

export function TemplateTile({ template, width, tabIndex, onOpen, onRatio }: {
	template: ImageTemplate; width: number; tabIndex: number; onOpen: () => void; onRatio: (ratio: number) => void;
}) {
	const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
	const pictured = !!template.thumb && state !== 'failed';
	return (
		<div className={FRAME}>
			{pictured && state === 'loading' && <SkeletonBeam />}
			{/* A public file with a digest in its name: no token, cached for good. */}
			{pictured && <img src={width * window.devicePixelRatio > 640 && template.image || template.thumb!} alt="" decoding="async" loading="lazy" draggable={false} referrerPolicy="no-referrer"
				onLoad={event => { const { naturalWidth, naturalHeight } = event.currentTarget; if (naturalWidth) onRatio(naturalHeight / naturalWidth); setState('shown'); }}
				onError={() => { setState('failed'); onRatio(TEXT_CARD); }}
				className={cn('absolute inset-0 size-full object-cover transition-opacity duration-300 motion-reduce:transition-none', state === 'shown' ? 'opacity-100' : 'opacity-0')} />}
			{!pictured && (
				<div aria-hidden className="absolute inset-0 flex flex-col gap-1.5 p-4 transition-colors group-hover/tile:bg-accent">
					<span className="text-[15px] leading-6 font-medium text-foreground">{template.title}</span>
					<span className="line-clamp-5 text-[13px] leading-5 text-muted-foreground">{template.prompt}</span>
				</div>
			)}
			<button type="button" data-tile-main tabIndex={tabIndex} onClick={onOpen} aria-label={template.title} className={COVER} />
			{pictured && state === 'shown' && (
				/* A label of its own, so the AI mark in the other corner is never dimmed. */
				<span aria-hidden className="pointer-events-none absolute bottom-2 start-2 max-w-[58%] truncate rounded-lg bg-black/65 px-2 py-0.5 text-[13px] leading-5 font-medium text-white opacity-0 transition-opacity duration-150 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 motion-reduce:transition-none">{template.title}</span>
			)}
		</div>
	);
}

export function JobTile({ entry, tabIndex, busy, stopping, onCancel, onRetry, onRevise, onDismiss }: {
	entry: TrackedJob; tabIndex: number; busy: boolean; stopping: boolean; onCancel: () => void; onRetry: () => void; onRevise: () => void; onDismiss: () => void;
}) {
	const { t } = useTranslation();
	const { job, reconnecting } = entry;
	// A job that is being stopped keeps the number it had.
	const percent = useJobPercent(job, stopping || job.state === 'failed');
	if (job.state === 'failed') return (
		<div className={cn(FRAME, 'flex flex-col p-4')} data-job-state="failed">
			<Button variant="ghost" size="icon-sm" className="absolute top-2 end-2" aria-label={t('images.job.dismiss')} onClick={onDismiss}><X /></Button>
			<p className="mt-auto text-[13px] leading-5 text-foreground" role="alert">{job.error ? serviceMessage({ code: job.error.code === 'internal_error' ? 'image_failed' : job.error.code, detail: job.error.detail, status: 500 }, SERVICE_LANGUAGES) : t('images.error.generic')}</p>
			<p className="mt-1 line-clamp-2 text-xs leading-[18px] text-muted-foreground" title={job.prompt}>{job.prompt}</p>
			<div className="mt-3 flex flex-wrap gap-2">
				{job.error?.retryable && <Button data-tile-main tabIndex={tabIndex} variant="outline" size="sm" disabled={busy} onClick={onRetry}><RotateCw />{t('images.job.retry')}</Button>}
				<Button {...(job.error?.retryable ? {} : { 'data-tile-main': true, tabIndex })} variant="outline" size="sm" onClick={onRevise}>{t('images.job.revise')}</Button>
			</div>
		</div>
	);
	// Words only for what the flock and the number cannot say, as on iOS.
	const said = stopping ? 'stopping' : reconnecting ? 'reconnecting' : job.state === 'queued' ? 'queued' : null;
	const start = workStart(job);
	return (
		<div className={cn(FRAME, WAITING)} data-job-state={job.state} title={job.prompt}>
			<ImageFlock since={job.timings.createdAt} start={start} quiet={!!said || start === null} />
			{start !== null && <Percent value={percent} label={t(`images.job.${job.kind === 'edit' ? 'editing' : 'generating'}`)} />}
			<span role="status" className={said ? 'absolute end-3 bottom-3 rounded-[10px] border border-border bg-card px-3 py-1.5 text-[13px] leading-5 font-medium text-muted-foreground' : 'sr-only'}>
				{t(`images.job.${said ?? (job.kind === 'edit' ? 'editing' : 'generating')}`)}
			</span>
			<span className="sr-only">{job.prompt}</span>
			{job.cancellable && !stopping && <Button data-tile-main tabIndex={tabIndex} variant="ghost" size="icon-sm" className="absolute top-2 end-2 bg-card text-muted-foreground" tooltip={t('images.job.stop')} aria-label={t('images.job.stop')} disabled={busy} onClick={onCancel}><X /></Button>}
		</div>
	);
}
