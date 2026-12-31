import type { DataBlock, ToolResultBlock } from '@agentscope-ai/agentscope/message';
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';

import { useTranslation } from '@/i18n/useI18n';
import { backwardKey } from '@/lib/direction';

/** A picture an image search found, with the page it is on. */
export type WebImage = DataBlock & { web: { url: string; thumbnail: string; title: string; page: string; site: string } };

const text = (value: unknown) => typeof value === 'string' ? value : '';

export function webImages(result: ToolResultBlock): WebImage[] {
	const details = result.metadata?.web_search as { images?: unknown } | undefined;
	if (!Array.isArray(details?.images)) return [];
	return details.images.flatMap((row: Record<string, unknown> | null, index) => {
		const web = { url: text(row?.url), thumbnail: text(row?.thumbnail), title: text(row?.title), page: text(row?.page), site: text(row?.site) };
		if (![web.url, web.thumbnail].every((url) => url.startsWith('https://')) || !/^https?:\/\//.test(web.page)) return [];
		return [{ type: 'data', id: `${result.id}-web-${index}`, name: web.title, source: { type: 'url', url: web.url, media_type: 'image/jpeg' }, web } as unknown as WebImage];
	});
}

/** Search links to pictures expire after a week. The page they came from stays reachable. */
function Expired({ label }: { label: string }) {
	return (
		<span className="flex h-28 w-36 flex-col items-center justify-center gap-1.5 px-3 text-center text-xs text-muted-foreground" data-web-image-expired>
			<ImageOff className="size-4" aria-hidden="true" />{label}
		</span>
	);
}

function LargeImage({ image, onError }: { image: WebImage; onError: () => void }) {
	const [small, setSmall] = useState(false);
	return <img src={small ? image.web.thumbnail : image.web.url} alt={image.web.title}
		onError={() => small ? onError() : setSmall(true)}
		className="max-h-[calc(100vh-9rem)] max-w-full rounded-lg object-contain shadow-2xl" />;
}

const roundButton = 'flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';

/** Pictures an image search found: click for the large one, the caption opens the page. */
export function WebImageGallery({ images }: { images: WebImage[] }) {
	const { t } = useTranslation();
	const [current, setCurrent] = useState<number | null>(null);
	const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
	const markBroken = (id: string) => setBroken((known) => new Set(known).add(id));
	const shown = current === null ? undefined : images[current];
	const move = (step: number) => setCurrent((index) => index === null ? index : (index + step + images.length) % images.length);
	return (
		<div className="mt-1.5 mb-1 flex flex-wrap items-start gap-2 ps-0.5" data-testid="web-image-gallery">
			{images.map((image, index) => (
				<figure key={image.id} className="flex w-min min-w-24 flex-col gap-1">
					<button type="button" disabled={broken.has(image.id)} onClick={() => setCurrent(index)} aria-label={t('tool.media.enlarge', { name: image.web.title })}
						className="group/media block overflow-hidden rounded-lg border border-border bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
						{broken.has(image.id) ? <Expired label={t('tool.webSearch.imageExpired')} /> : (
							<img src={image.web.thumbnail} alt={image.web.title} loading="lazy" draggable={false} referrerPolicy="no-referrer" onError={() => markBroken(image.id)}
								className="block h-28 w-auto min-w-24 max-w-52 object-cover transition-opacity group-hover/media:opacity-90" />
						)}
					</button>
					<figcaption className="min-w-0">
						<a href={image.web.page} target="_blank" rel="noreferrer noopener" title={`${image.web.title}\n${image.web.page}`}
							className="block truncate text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
							{image.web.site}
						</a>
					</figcaption>
				</figure>
			))}
			<DialogPrimitive.Root open={!!shown} onOpenChange={(open) => { if (!open) setCurrent(null); }}>
				<DialogPrimitive.Portal>
					<DialogPrimitive.Overlay className="app-no-drag fixed inset-0 z-50 bg-black/80 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
					<DialogPrimitive.Content aria-describedby={undefined}
						className="app-no-drag fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 px-16 py-10 outline-none"
						onClick={(event) => { if (event.target === event.currentTarget) setCurrent(null); }}
						onKeyDown={(event) => {
							if (images.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
							event.preventDefault();
							move(event.key === backwardKey() ? -1 : 1);
						}}>
						{shown && <>
							<DialogPrimitive.Title className="sr-only">{shown.web.title}</DialogPrimitive.Title>
							{broken.has(shown.id)
								? <div className="rounded-lg bg-background"><Expired label={t('tool.webSearch.imageExpired')} /></div>
								: <LargeImage key={shown.id} image={shown} onError={() => markBroken(shown.id)} />}
							<div className="flex max-w-full items-center gap-3 text-sm text-white">
								<span className="min-w-0 truncate" title={shown.web.title}>{shown.web.title}</span>
								<a href={shown.web.page} target="_blank" rel="noreferrer noopener"
									className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs transition-colors hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
									<ExternalLink className="size-3.5" aria-hidden="true" />{t('tool.webSearch.openPage')}
								</a>
							</div>
							{images.length > 1 && <>
								<button type="button" onClick={() => move(-1)} aria-label={t('tool.webSearch.previousImage')} className={`${roundButton} absolute top-1/2 start-4 -translate-y-1/2`}><ChevronLeft className="size-4" /></button>
								<button type="button" onClick={() => move(1)} aria-label={t('tool.webSearch.nextImage')} className={`${roundButton} absolute top-1/2 end-4 -translate-y-1/2`}><ChevronRight className="size-4" /></button>
							</>}
						</>}
						<DialogPrimitive.Close className={`${roundButton} absolute top-4 end-4`} aria-label={t('common.close')}><X className="size-4" /></DialogPrimitive.Close>
					</DialogPrimitive.Content>
				</DialogPrimitive.Portal>
			</DialogPrimitive.Root>
		</div>
	);
}
