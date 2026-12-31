import { Images, Search, WifiOff, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { IDEA_PICTURES } from './ideaPictures';
import { ImageCollage, type CollageTile } from './ImageCollage';
import { ImageComposer, planName, type DraftPicture, type ImageOptions } from './ImageComposer';
import { ConsentDialog, DeleteImageDialog, ReportImageDialog, StopDialog } from './ImageDialogs';
import { JobTile, PictureTile, TemplateTile, TEXT_CARD, type Arrival } from './ImageTiles';
import { ImageUsage } from './ImageUsage';
import { PictureViewer, TemplateViewer } from './ImageViewer';
import { ImageServiceError, imagesApi, newRequestKey, type ImageJob, type ImageJobRequest, type ImageModel, type ImageTemplate, type RemoteImage } from '@/api/images';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useImageLibrary, useImageService, useImageTemplates, useImageWatermark, useOnline } from '@/hooks/useImages';
import { useTranslation } from '@/i18n/useI18n';
import { backwardKey, forwardKey } from '@/lib/direction';
import { matchesSearch, ratioOf, standsOut } from '@/lib/images/collage';
import { missingConsent, saveConsent, type ImageRecipient } from '@/lib/images/consent';
import { discoverIdeas } from '@/lib/images/ideas';
import { cancelJob, dismissJob, onJobFinished, removeFromLibrary, trackJob, useTrackedJobs, type TrackedJob } from '@/lib/images/jobs';
import { onImageAccountChange, readSaved, writeSaved } from '@/lib/images/localData';
import { forgetImage } from '@/lib/images/pictures';
import { openSettings } from '@/lib/openSettings';
import { cn } from '@/lib/utils';
import './images.css';

const MINE = 'mine', DISCOVER = 'discover';
const COMPOSER_ROOM = 132;
const DEFAULT_OPTIONS: ImageOptions = { model: null, aspect: 'auto', resolution: null };

type PageTile = CollageTile & (
	| { kind: 'job'; entry: TrackedJob }
	| { kind: 'image'; image: RemoteImage }
	| { kind: 'template'; template: ImageTemplate }
);
type Notice = { text: string; action?: 'upgrade' };

/** What was being written stays while other pages are open. */
let draft = { prompt: '', pictures: [] as DraftPicture[], tab: DISCOVER };
const clearDraft = () => {
	draft.pictures.forEach(picture => { if (picture.preview) URL.revokeObjectURL(picture.preview); });
	draft = { prompt: '', pictures: [], tab: DISCOVER };
};
onImageAccountChange(clearDraft);

/** Sample proportions once a sample has loaded, so the next visit starts in place. */
const sampleRatios = new Map<string, number>();

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A lost connection says nothing about the request, so it is sent again with the same key: still one picture. */
async function createJob(request: ImageJobRequest, key: string): Promise<ImageJob> {
	for (let attempt = 0; ; attempt++) {
		try { return await imagesApi.create(request, key); }
		catch (error) {
			if (!(error instanceof ImageServiceError) || !error.isConnection || attempt >= 2 || !navigator.onLine) throw error;
			await wait(1000 * 2 ** attempt);
		}
	}
}

export function ImagesPage() {
	const { t, i18n } = useTranslation();
	const service = useImageService(), catalog = useImageTemplates(), library = useImageLibrary(), jobs = useTrackedJobs();
	const account = useAccountQuota({ live: false });
	const online = useOnline();
	const scroller = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), picker = useRef<HTMLInputElement>(null), searchField = useRef<HTMLInputElement>(null);
	const [tab, setTab] = useState(draft.tab);
	const [query, setQuery] = useState('');
	const [prompt, setPrompt] = useState(draft.prompt);
	const [pictures, setPictures] = useState<DraftPicture[]>(draft.pictures);
	const [options, setOptions] = useState<ImageOptions>(() => ({ ...DEFAULT_OPTIONS, model: readSaved<string>('model') ?? null }));
	const [sending, setSending] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [consent, setConsent] = useState<{ recipients: ImageRecipient[]; go: () => void } | null>(null);
	const [open, setOpen] = useState<{ kind: 'image' | 'template'; id: string } | null>(null);
	const [stopping, setStopping] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [reporting, setReporting] = useState<RemoteImage | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const watermark = useImageWatermark().data;
	/** Jobs that ended while the page was open, with their start. */
	const [arrived, setArrived] = useState<ReadonlyMap<string, Arrival>>(new Map());
	const [ratios, setRatios] = useState(() => new Map(sampleRatios));
	const [dropping, setDropping] = useState(false);
	/** The role of the pictures chosen next, and the template they are for. */
	const pickFor = useRef<ImageTemplate | null>(null);
	/** A template's shape is for its own picture only; one the user picked stays. */
	const borrowedAspect = useRef(false);
	const attempt = useRef<{ content: string; key: string } | null>(null);
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
	useEffect(() => { draft = { prompt, pictures, tab }; }, [pictures, prompt, tab]);

	const models = useMemo(() => service.data?.models ?? [], [service.data]);
	const model = useMemo<ImageModel | null>(() => {
		const usable = models.filter(item => item.allowed);
		return usable.find(item => item.id === options.model) ?? usable.find(item => item.id === service.data?.defaultModel) ?? usable[0] ?? null;
	}, [models, options.model, service.data]);
	const closed = service.data?.enabled === false;
	// The model picked earlier may need a higher plan by now. Say so once, instead of only showing another name.
	const lost = models.find(item => item.id === options.model && !item.allowed);
	useEffect(() => {
		if (!lost || !model) return;
		writeSaved('model', model.id);
		setOptions(current => ({ ...current, model: model.id }));
		setNotice({ text: t('images.model.changed', { model: lost.name, plan: planName(lost.minimumPlan), now: model.name }), action: 'upgrade' });
	}, [lost, model, t]);
	const changeOptions = useCallback((change: Partial<ImageOptions>) => {
		setNotice(null);
		if (change.aspect) borrowedAspect.current = false;
		if (change.model) writeSaved('model', change.model);
		setOptions(current => ({ ...current, ...change }));
	}, []);

	// ---------------------------------------------------------------- what is shown

	const categories = useMemo(() => (catalog.data?.categories ?? []).map(item => ({ ...item, title: i18n.t(`images.ideaCategory.${item.id}`, { lng: i18n.language, defaultValue: item.title }) })), [catalog.data, i18n, i18n.language]);
	const mine = tab === MINE, category = categories.some(item => item.id === tab) ? tab : null;
	const saved = useMemo(() => library.data?.pages.flatMap(page => page.images).filter(image => !image.deleted) ?? [], [library.data]);
	const images = useMemo(() => saved.filter(image => matchesSearch(query, image.prompt)), [query, saved]);
	const ideas = useMemo(() => (catalog.data ? discoverIdeas(catalog.data, i18n.language, IDEA_PICTURES, (key, defaultValue) => i18n.t(`images.ideas.${key}`, { lng: i18n.language, defaultValue })) : []), [catalog.data, i18n, i18n.language]);
	const templates = useMemo(() => ideas.filter(item => (!category || item.category === category) && matchesSearch(query, item.title, item.prompt)), [category, ideas, query]);
	const tiles = useMemo<PageTile[]>(() => {
		if (!mine) return templates.map((template, index) => ({
			kind: 'template', key: template.id, template, large: template.ratio ? template.large : index % 5 === 0,
			ratio: template.ratio ?? (template.thumb ? ratios.get(template.thumb) ?? 4 / 3 : TEXT_CARD),
		}));
		const known = new Set(saved.map(image => image.jobId));
		// A finished picture takes over the tile of its job.
		return [
			...jobs.filter(entry => !known.has(entry.job.id) && matchesSearch(query, entry.job.prompt)).map(entry => ({
				kind: 'job' as const, key: entry.job.id, entry, large: standsOut(entry.job.id),
				ratio: entry.job.state === 'failed' ? 0.9 : entry.job.expectedSize ? entry.job.expectedSize.height / entry.job.expectedSize.width : ratioOf(entry.job.aspectRatio) ?? 1,
			})),
			...images.map(image => ({ kind: 'image' as const, key: image.jobId ?? image.id, image, large: standsOut(image.jobId ?? image.id), ratio: image.height / image.width })),
		];
	}, [images, jobs, mine, query, ratios, saved, templates]);

	const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = library;
	const nearEnd = useCallback(() => {
		if (mine && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
	}, [fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage, mine]);

	const showTab = useCallback((next: string) => {
		setTab(next);
		scroller.current?.scrollTo({ top: 0 });
	}, []);
	const setRatio = useCallback((thumb: string, ratio: number) => {
		if (Math.abs((sampleRatios.get(thumb) ?? 4 / 3) - ratio) < 0.01) return;
		sampleRatios.set(thumb, ratio);
		setRatios(new Map(sampleRatios));
	}, []);

	// ⌘F / Ctrl+F searches this page.
	useEffect(() => {
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || document.querySelector('[role="dialog"]')) return;
			event.preventDefault();
			searchField.current?.focus();
			searchField.current?.select();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	// ---------------------------------------------------------------- sending

	const explain = useCallback((error: unknown): Notice | null => {
		if (error instanceof DOMException && error.name === 'AbortError') return null;
		if (!(error instanceof ImageServiceError)) return { text: t('images.error.generic') };
		if (error.isConnection) return { text: t('images.error.connection') };
		if (error.code === 'subscription_required') return { text: error.message, action: 'upgrade' };
		return { text: error.message || t('images.error.generic') };
	}, [t]);

	/** Runs `go` once the companies that would receive the request are agreed to. */
	const { data: offered, isFetchedAfterMount, isSuccess: answered, refetch: readService } = service;
	const withConsent = useCallback(async (target: ImageModel | null | undefined, go: () => void) => {
		// A list kept from an earlier visit may miss a company the service has added since.
		let latest = offered;
		if (!isFetchedAfterMount || !answered) {
			const answer = await readService();
			if (!mounted.current) return;
			if (answer.isError || !answer.data?.enabled) { setNotice({ text: t(answer.isError ? 'images.error.connection' : 'images.service.closed') }); return; }
			latest = answer.data;
		}
		const recipients = target && latest ? missingConsent(latest.models.find(item => item.id === target.id) ?? target, latest) : [];
		if (recipients.length) setConsent({ recipients, go }); else go();
	}, [answered, isFetchedAfterMount, offered, readService, t]);

	const addFiles = useCallback((files: File[], base = false) => {
		const types = service.data?.limits?.uploadTypes ?? ['image/jpeg', 'image/png', 'image/webp'], largest = service.data?.limits?.uploadBytes ?? 20 * 1024 * 1024;
		const good = files.filter(file => types.includes(file.type) && file.size <= largest);
		setNotice(files.some(file => !types.includes(file.type)) ? { text: t('images.error.type') } : good.length < files.length ? { text: t('images.error.size') } : null);
		if (!good.length) return;
		const fresh = good.map((file, index): DraftPicture => ({ key: newRequestKey(), role: base && index === 0 ? 'base' : 'reference', file, preview: URL.createObjectURL(file) }));
		setPictures(current => {
			const kept = base ? current.filter(picture => picture.role !== 'base') : current, room = Math.max(0, (model?.capabilities.maxInputImages ?? 0) - kept.length);
			return base ? [...fresh.slice(0, room), ...kept] : [...kept, ...fresh.slice(0, room)];
		});
		field.current?.focus();
	}, [model, service.data, t]);

	const returnAspect = useCallback(() => {
		if (!borrowedAspect.current) return;
		borrowedAspect.current = false;
		setOptions(current => ({ ...current, aspect: 'auto' }));
	}, []);
	const send = useCallback(async () => {
		const text = prompt.trim();
		if (!text || !model || sending) return;
		setSending(true);
		setNotice(null);
		try {
			const ready = await Promise.all(pictures.map(async picture => (picture.imageId ? picture : { ...picture, imageId: (await imagesApi.upload(picture.file!)).id })));
			// Kept, so sending again after an error does not upload them twice.
			if (mounted.current) setPictures(current => current.map(picture => ready.find(item => item.key === picture.key) ?? picture));
			const request: ImageJobRequest = {
				model: model.id, prompt: text, inputs: ready.map(({ imageId, role }) => ({ imageId: imageId!, role })), aspectRatio: options.aspect,
				...(options.resolution ? { resolution: options.resolution } : {}),
			};
			const content = JSON.stringify(request);
			if (attempt.current?.content !== content) attempt.current = { content, key: newRequestKey() };
			const job = await createJob(request, attempt.current.key);
			attempt.current = null;
			clearDraft();
			draft.tab = MINE;
			trackJob(job);
			if (!mounted.current) return;
			setPrompt('');
			setPictures([]);
			setQuery('');
			returnAspect();
			showTab(MINE);
		} catch (error) {
			// Without an answer the key is kept: pressing send again asks for the same picture, not a second one.
			if (!(error instanceof ImageServiceError && error.isConnection)) attempt.current = null;
			if (mounted.current) setNotice(explain(error));
		} finally { if (mounted.current) setSending(false); }
	}, [explain, model, options.aspect, options.resolution, pictures, prompt, returnAspect, sending, showTab]);

	const startEdit = useCallback((image: RemoteImage) => {
		setOpen(null);
		setPictures(current => [{ key: image.id, role: 'base', imageId: image.id }, ...current.filter(picture => picture.role !== 'base' && picture.key !== image.id)]);
		setPrompt('');
		setNotice(null);
		// An edit keeps the proportions of its picture unless another shape is chosen afterwards.
		borrowedAspect.current = false;
		setOptions(current => ({ ...current, aspect: 'auto' }));
		requestAnimationFrame(() => field.current?.focus());
	}, []);
	const applyTemplate = useCallback((template: ImageTemplate) => {
		setPrompt(template.prompt);
		borrowedAspect.current = true;
		setOptions(current => ({ ...current, aspect: model?.aspectRatios.includes(template.aspectRatio) ? template.aspectRatio : 'auto' }));
		setNotice(null);
	}, [model]);
	const chooseTemplate = useCallback((template: ImageTemplate) => {
		if (template.needsPhoto) { pickFor.current = template; picker.current?.click(); return; }
		setOpen(null);
		applyTemplate(template);
		requestAnimationFrame(() => field.current?.focus());
	}, [applyTemplate]);
	const picked = (files: File[]) => {
		const template = pickFor.current;
		pickFor.current = null;
		if (!files.length) return;
		if (template) { setOpen(null); applyTemplate(template); }
		addFiles(files, !!template);
	};

	// ---------------------------------------------------------------- jobs and pictures

	useEffect(() => onJobFinished(job => {
		if (job.state === 'completed') {
			setArrived(current => new Map(current).set(job.id, { since: job.timings.createdAt, start: job.timings.startedAt ?? job.timings.createdAt }));
			// Long enough for the file to come; afterwards the tile is a picture like any other.
			setTimeout(() => { if (mounted.current) setArrived(current => { const next = new Map(current); next.delete(job.id); return next; }); }, 20_000);
		}
		if (job.state === 'cancelled') toast(t(job.allowance === 'charged' ? 'images.stop.charged' : 'images.stop.returned'));
	}), [t]);

	const run = useCallback(async (name: string, work: () => Promise<unknown>) => {
		setBusy(name);
		try { await work(); }
		catch (error) { const reason = explain(error); if (reason) toast.error(reason.text); }
		finally { if (mounted.current) setBusy(null); }
	}, [explain]);
	const stop = (entry: TrackedJob) => {
		if (entry.job.refundOnCancel) void run(`stop ${entry.job.id}`, () => cancelJob(entry.job.id)); else setStopping(entry.job.id);
	};
	const repeat = (jobId: string, modelId: string | null | undefined, after?: () => void) => void withConsent(models.find(item => item.id === modelId) ?? model, () => void run('repeat', async () => {
		const job = await imagesApi.retry(jobId, newRequestKey());
		after?.();
		trackJob(job);
		setOpen(null);
		showTab(MINE);
	}));
	const save = (image: RemoteImage) => void run('save', async () => {
		const { blob, marked } = await imagesApi.download(image.id), url = URL.createObjectURL(blob), link = document.createElement('a');
		const at = new Date(image.createdAt), two = (value: number) => String(value).padStart(2, '0');
		link.href = url;
		link.download = `Covey-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
		if (marked && watermark?.visible === false) toast(t('images.watermark.savedMarked'));
	});
	const copy = (image: RemoteImage) => void run('copy', async () => {
		// The clipboard takes PNG only.
		let stillMarked = false;
		const png = imagesApi.download(image.id).then(async ({ blob, marked }) => {
			stillMarked = marked && watermark?.visible === false;
			const bitmap = await createImageBitmap(blob), canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
			bitmap.close();
			return canvas.convertToBlob({ type: 'image/png' });
		});
		await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
		toast.success(t(stillMarked ? 'images.watermark.copiedMarked' : 'images.copied'));
	});
	const report = async (image: RemoteImage, comment: string) => {
		try { await imagesApi.report(image, comment); }
		catch (error) { const reason = explain(error); if (reason) toast.error(reason.text); return false; }
		if (mounted.current) setReporting(null);
		toast.success(t('images.report.done'));
		return true;
	};
	const remove = (id: string) => void run('delete', async () => {
		await imagesApi.remove(id);
		setOpen(null);
		removeFromLibrary(id);
		setPictures(current => current.filter(picture => picture.imageId !== id));
		forgetImage(id);
		toast(t('images.delete.done'));
	});

	// ---------------------------------------------------------------- viewer

	const openImage = open?.kind === 'image' ? images.findIndex(image => image.id === open.id) : -1;
	const openTemplate = open?.kind === 'template' ? templates.findIndex(item => item.id === open.id) : -1;
	const step = (by: 1 | -1) => {
		if (openImage >= 0) { const next = images[openImage + by]; if (next) setOpen({ kind: 'image', id: next.id }); if (openImage + by >= images.length - 4) nearEnd(); }
		else if (openTemplate >= 0) { const next = templates[openTemplate + by]; if (next) setOpen({ kind: 'template', id: next.id }); }
	};
	const closeViewer = () => {
		const main = open && scroller.current?.querySelector<HTMLElement>(`[data-tile="${CSS.escape((openImage >= 0 ? images[openImage].jobId : null) ?? open.id)}"] [data-tile-main]`);
		setOpen(null);
		requestAnimationFrame(() => main?.focus({ preventScroll: true }));
	};

	// ---------------------------------------------------------------- page

	const dragged = (event: DragEvent) => [...event.dataTransfer.items].some(item => item.kind === 'file');
	const source = mine ? library : catalog;
	const status = notice
		? <span role="alert" className="text-destructive">{notice.text}{notice.action === 'upgrade' && <> <button type="button" className="rounded-sm underline underline-offset-3" onClick={() => openSettings('subscription')}>{t('images.usage.upgrade')}</button></>}</span>
		: <ImageUsage quota={account.data} model={model} resolution={options.resolution} online={online} />;

	/** Why nothing can be made right now. The ideas and saved pictures can still be read. */
	const stopped = closed ? t('images.service.closed') : online && !service.data && service.isError ? t('images.service.unreachable') : null;

	return (
		<div className="flex size-full p-2"
			onDragOver={event => { if (!dragged(event)) return; event.preventDefault(); setDropping(true); }}
			onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false); }}
			onDrop={event => { setDropping(false); if (!dragged(event)) return; event.preventDefault(); if (!sending && model) addFiles([...event.dataTransfer.files]); }}>
			<main className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card" aria-label={t('images.title')}>
				<header data-window-drag-region className="app-drag flex items-center gap-4 px-6 pt-5 pb-4">
					<h1 className="covey-page-title shrink-0">{t('images.title')}</h1>
					<Tabs tab={category ?? (mine ? MINE : DISCOVER)} onTab={showTab} items={[{ id: MINE, title: t('images.tab.mine') }, { id: DISCOVER, title: t('images.tab.discover') }, ...categories]} />
					<label className="app-no-drag relative flex h-8 w-[clamp(140px,20vw,224px)] shrink-0 items-center">
						<Search className="pointer-events-none absolute start-2.5 size-4 text-muted-foreground" />
						<input ref={searchField} type="text" role="searchbox" value={query} data-testid="image-search" onChange={event => { setQuery(event.target.value); scroller.current?.scrollTo({ top: 0 }); }}
							onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { if (query) setQuery(''); else event.currentTarget.blur(); } }}
							placeholder={t(mine ? 'images.search.mine' : 'images.search.discover')} aria-label={t(mine ? 'images.search.mine' : 'images.search.discover')}
							className="size-full min-w-0 rounded-[10px] border border-border bg-transparent ps-8 pe-8 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-(--ring)" />
						{query && <button type="button" aria-label={t('images.search.clear')} onClick={() => { setQuery(''); searchField.current?.focus(); }} className="absolute end-1.5 grid size-5 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3.5" /></button>}
					</label>
				</header>

				<div ref={scroller} data-testid="image-scroller" className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 [scrollbar-gutter:stable]" style={{ paddingBottom: COMPOSER_ROOM }}>
					{!online && source.data && <p role="status" className="flex items-center gap-2 pb-3 text-[13px] text-muted-foreground"><WifiOff className="size-4" />{t('images.offlineSaved')}</p>}
					{stopped && <p role="status" data-testid="image-service-notice" className="flex items-center gap-3 pb-3 text-[13px] text-muted-foreground">{stopped}
						<Button variant="outline" size="sm" disabled={service.isFetching} onClick={() => void service.refetch()}>{t('images.job.retry')}</Button></p>}
					{source.isPending ? <Skeletons label={t('common.loading')} />
						: source.isError && !source.data ? <Message title={t(online ? 'images.empty.error' : 'images.empty.offline')} action={<Button variant="outline" onClick={() => void source.refetch()}>{t('images.job.retry')}</Button>} />
							: tiles.length ? (
								<ImageCollage tiles={tiles} label={t(mine ? 'images.tab.mine' : 'images.tab.discover')} scroller={scroller} bottomInset={COMPOSER_ROOM} ends={!mine || !hasNextPage} onNearEnd={nearEnd}
									renderTile={(tile, { width, tabIndex }) => tile.kind === 'template'
										? <TemplateTile template={tile.template} width={width} tabIndex={tabIndex} onOpen={() => setOpen({ kind: 'template', id: tile.template.id })} onRatio={ratio => setRatio(tile.template.thumb!, ratio)} />
										: tile.kind === 'image'
											? <PictureTile image={tile.image} width={width} tabIndex={tabIndex} arrival={arrived.get(tile.key)} onOpen={() => setOpen({ kind: 'image', id: tile.image.id })} onEdit={model?.capabilities.edit ? () => startEdit(tile.image) : undefined} onSave={() => save(tile.image)} />
											: <JobTile entry={tile.entry} tabIndex={tabIndex} busy={!!busy} stopping={busy === `stop ${tile.entry.job.id}`} onCancel={() => stop(tile.entry)} onDismiss={() => dismissJob(tile.entry.job.id)}
												onRetry={() => repeat(tile.entry.job.id, tile.entry.job.model, () => dismissJob(tile.entry.job.id))}
												onRevise={() => { setPrompt(tile.entry.job.prompt); dismissJob(tile.entry.job.id); requestAnimationFrame(() => field.current?.focus()); }} />} />
							) : query ? <Message title={hasNextPage && mine ? t('images.search.searching') : t('images.empty.search', { query })} action={<Button variant="outline" onClick={() => setQuery('')}>{t('images.search.clear')}</Button>} />
								: <Message icon title={t('images.empty.mine')} action={mine && <Button variant="outline" onClick={() => showTab(DISCOVER)}>{t('images.empty.discover')}</Button>} />}
					{!mine && templates.some(template => template.ratio) && <p className="pt-5 text-center text-xs leading-5 text-muted-foreground">{t('images.ideasNote')}</p>}
					{mine && query && !tiles.length && <SearchOn onMore={nearEnd} loading={isFetchingNextPage} />}
					{mine && isFetchNextPageError && <div className="flex justify-center pt-4"><Button variant="outline" size="sm" onClick={() => void fetchNextPage()}>{t('images.loadMore')}</Button></div>}
				</div>

				<div className="image-composer-dock pointer-events-none absolute inset-x-0 bottom-0 px-6 pt-10 pb-3">
					<ImageComposer fieldRef={field} prompt={prompt} onPrompt={value => { setNotice(null); setPrompt(value); }} pictures={pictures}
						onRemovePicture={key => setPictures(current => current.filter(picture => { if (picture.key === key && picture.preview) URL.revokeObjectURL(picture.preview); return picture.key !== key; }))}
						onFiles={addFiles} onPickFiles={() => { pickFor.current = null; picker.current?.click(); }} models={models} model={model} options={options} onOptions={changeOptions} onLocked={() => openSettings('subscription')}
						promptLimit={service.data?.limits?.promptCharacters ?? 4000} sending={sending} disabled={!model} covered={!!open || !!consent} onSend={() => void withConsent(model, () => void send())} status={status} />
				</div>
				{dropping && <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-(--ring) bg-card text-sm text-foreground">{t('images.composer.drop')}</div>}
				<input ref={picker} type="file" hidden accept="image/jpeg,image/png,image/webp" multiple data-testid="image-files" onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; picked(files); }} />
			</main>

			{openImage >= 0 && <PictureViewer image={images[openImage]} modelName={models.find(item => item.id === images[openImage].model)?.name ?? ''} busy={busy} canEdit={!!model?.capabilities.edit}
				onClose={closeViewer} onStep={step} hasPrevious={openImage > 0} hasNext={openImage < images.length - 1}
				onEdit={() => startEdit(images[openImage])} onSave={() => save(images[openImage])} onCopy={() => copy(images[openImage])}
				onCopyPrompt={() => void navigator.clipboard.writeText(images[openImage].prompt ?? '').then(() => toast.success(t('images.promptCopied')), () => toast.error(t('images.error.generic')))}
				onRepeat={images[openImage].jobId ? () => repeat(images[openImage].jobId!, images[openImage].model) : undefined} onReport={() => setReporting(images[openImage])} onDelete={() => setDeleting(images[openImage].id)} />}
			{openTemplate >= 0 && <TemplateViewer template={templates[openTemplate]} category={[categories.find(item => item.id === templates[openTemplate].category)?.title, templates[openTemplate].ratio && t('images.aiGenerated')].filter(Boolean).join(' · ')}
				onClose={closeViewer} onStep={step} hasPrevious={openTemplate > 0} hasNext={openTemplate < templates.length - 1} onUse={() => chooseTemplate(templates[openTemplate])} />}
			{consent && <ConsentDialog recipients={consent.recipients} onCancel={() => setConsent(null)} onAgree={() => { saveConsent(consent.recipients); const { go } = consent; setConsent(null); go(); }} />}
			{stopping && <StopDialog onCancel={() => setStopping(null)} onStop={() => { const id = stopping; setStopping(null); void run(`stop ${id}`, () => cancelJob(id)); }} />}
			{reporting && <ReportImageDialog onCancel={() => setReporting(null)} onReport={comment => report(reporting, comment)} />}
			{deleting && <DeleteImageDialog onCancel={() => setDeleting(null)} onDelete={() => { const id = deleting; setDeleting(null); remove(id); }} />}
			<span className="sr-only" lang={i18n.language} aria-live="polite">{query && !source.isPending ? t('images.search.count', { count: tiles.length }) : ''}</span>
		</div>
	);
}

/** Search in "Mine" covers every picture, so the pages not loaded yet are read until one matches. */
function SearchOn({ onMore, loading }: { onMore: () => void; loading: boolean }) {
	useEffect(() => { if (!loading) onMore(); }, [loading, onMore]);
	return null;
}

function Tabs({ tab, items, onTab }: { tab: string; items: { id: string; title: string }[]; onTab: (id: string) => void }) {
	const { t } = useTranslation();
	const list = useRef<HTMLDivElement>(null);
	const keyDown = (event: KeyboardEvent) => {
		const at = items.findIndex(item => item.id === tab), last = items.length - 1;
		const next = { [backwardKey()]: at ? at - 1 : last, [forwardKey()]: at < last ? at + 1 : 0, Home: 0, End: last }[event.key];
		if (next === undefined) return;
		event.preventDefault();
		onTab(items[next].id);
		list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
	};
	return (
		<div ref={list} role="tablist" aria-label={t('images.tab.label')} onKeyDown={keyDown} className="image-tabs flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
			{items.map((item, index) => (
				<span key={item.id} className="contents">
					<button type="button" role="tab" aria-selected={item.id === tab} tabIndex={item.id === tab ? 0 : -1} data-tab={item.id} onClick={() => onTab(item.id)}
						className={cn('app-no-drag h-8 shrink-0 rounded-[10px] px-3 text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ring)', item.id === tab ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-(--row-hover) hover:text-foreground')}>
						{item.title}
					</button>
					{index === 0 && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />}
				</span>
			))}
		</div>
	);
}

function Skeletons({ label }: { label: string }) {
	return (
		<SkeletonGroup label={label} data-testid="image-skeleton" className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
			{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="aspect-3/4 rounded-[14px]" />)}
		</SkeletonGroup>
	);
}

function Message({ title, action, icon = false }: { title: string; action?: ReactNode; icon?: boolean }) {
	return (
		<div className="flex min-h-[55%] flex-col items-center justify-center gap-4 text-center">
			{icon && <Images className="size-7 text-muted-foreground" strokeWidth={1.5} />}
			<p className="max-w-sm text-sm leading-6 text-muted-foreground">{title}</p>
			{action}
		</div>
	);
}
