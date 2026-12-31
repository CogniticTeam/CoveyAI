import { ChevronLeft, ChevronRight, Copy, Download, Flag, ImageOff, Loader2, Pencil, RotateCw, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import { AiMark } from './ImageTiles';
import type { ImageTemplate, RemoteImage } from '@/api/images';
import { Button } from '@/components/ui/button';
import { DialogPrimitive } from '@/components/ui/dialog';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { backwardKey, forwardKey } from '@/lib/direction';
import { usePicture } from '@/lib/images/pictures';
import { cn } from '@/lib/utils';

/** The whole window: the picture on the left, what it is and what can be done with it on the right. */
function ViewerFrame({ title, onClose, onStep, hasPrevious, hasNext, picture, children }: {
	title: string; onClose: () => void; onStep: (by: 1 | -1) => void; hasPrevious: boolean; hasNext: boolean; picture: ReactNode; children: ReactNode;
}) {
	const { t } = useTranslation();
	const keyDown = (event: KeyboardEvent) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === backwardKey() && hasPrevious) { event.preventDefault(); onStep(-1); }
		if (event.key === forwardKey() && hasNext) { event.preventDefault(); onStep(1); }
	};
	return (
		<DialogPrimitive.Root open onOpenChange={open => { if (!open) onClose(); }}>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Content aria-describedby={undefined} onKeyDown={keyDown} data-testid="image-viewer"
					className="app-no-drag fixed inset-0 z-50 flex bg-background outline-none duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 max-[860px]:flex-col">
					<DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
					<div className="relative min-h-0 min-w-0 flex-1 bg-muted">
						{picture}
						{hasPrevious && <StepButton side="left" label={t('images.viewer.previous')} onClick={() => onStep(-1)}><ChevronLeft /></StepButton>}
						{hasNext && <StepButton side="right" label={t('images.viewer.next')} onClick={() => onStep(1)}><ChevronRight /></StepButton>}
					</div>
					<aside className="relative flex w-80 shrink-0 flex-col overflow-y-auto border-s border-border bg-background p-5 pt-14 max-[860px]:max-h-[46%] max-[860px]:w-full max-[860px]:border-s-0 max-[860px]:border-t max-[860px]:pt-12">
						{children}
						<DialogPrimitive.Close asChild>
							<Button variant="ghost" size="icon" className="absolute top-3 end-3" aria-label={t('common.close')}><X /></Button>
						</DialogPrimitive.Close>
					</aside>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

function StepButton({ side, label, onClick, children }: { side: 'left' | 'right'; label: string; onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" aria-label={label} title={label} onClick={onClick}
			className={cn('absolute top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-[12px] border border-border bg-card text-foreground hover:bg-accent [&_svg]:size-5', side === 'left' ? 'start-3' : 'end-3')}>
			{children}
		</button>
	);
}

/** Fits the space; a click shows it larger around that point, and scrolling moves it. */
function Stage({ src, alt, mark }: { src: string; alt: string; mark: boolean }) {
	const { t } = useTranslation();
	const view = useRef<HTMLDivElement>(null);
	const [zoom, setZoom] = useState<{ width: number; x: number; y: number } | null>(null);
	useEffect(() => {
		if (!zoom || !view.current) return;
		const element = view.current;
		element.scrollLeft = zoom.x * element.scrollWidth - element.clientWidth / 2;
		element.scrollTop = zoom.y * element.scrollHeight - element.clientHeight / 2;
	}, [zoom]);
	const toggle = (event: MouseEvent<HTMLButtonElement>) => {
		if (zoom) { setZoom(null); return; }
		const image = event.currentTarget.querySelector('img')!, box = image.getBoundingClientRect();
		// From the keyboard there is no point: the middle.
		const pointer = event.detail > 0;
		setZoom({ width: Math.max(image.naturalWidth / window.devicePixelRatio, box.width * 2), x: pointer ? (event.clientX - box.left) / box.width : 0.5, y: pointer ? (event.clientY - box.top) / box.height : 0.5 });
	};
	return (
		<div ref={view} className={cn('absolute inset-0 overflow-auto', !zoom && 'flex items-center justify-center p-6 pt-12')}>
			<button type="button" onClick={toggle} aria-pressed={!!zoom} aria-label={t(zoom ? 'images.viewer.zoomOut' : 'images.viewer.zoomIn')}
				className={cn('relative block rounded-[12px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ring)', zoom ? 'mx-auto cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in')}
				style={zoom ? { width: zoom.width } : { height: '100%', display: 'flex', alignItems: 'center' }}>
				<img src={src} alt={alt} draggable={false} className={cn('block rounded-[12px]', zoom ? 'w-full' : 'max-h-full max-w-full object-contain')} />
				{mark && !zoom && <AiMark />}
			</button>
		</div>
	);
}

function Waiting({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
	const { t } = useTranslation();
	return (
		<div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground" role="status">
			{failed
				? <div className="flex flex-col items-center gap-3"><ImageOff className="size-6" />{t('images.viewer.failed')}<Button variant="outline" size="sm" onClick={onRetry}>{t('images.job.retry')}</Button></div>
				: <Loader2 className="size-5 animate-spin" aria-label={t('common.loading')} />}
		</div>
	);
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
	<div className="flex items-baseline justify-between gap-4"><dt className="shrink-0 text-muted-foreground">{name}</dt><dd className="min-w-0 truncate text-foreground">{children}</dd></div>
);

export function PictureViewer({ image, modelName, busy, canEdit, onClose, onStep, hasPrevious, hasNext, onEdit, onSave, onCopy, onCopyPrompt, onRepeat, onReport, onDelete }: {
	image: RemoteImage; modelName: string; busy: string | null; canEdit: boolean;
	onClose: () => void; onStep: (by: 1 | -1) => void; hasPrevious: boolean; hasNext: boolean;
	onEdit: () => void; onSave: () => void; onCopy: () => void; onCopyPrompt: () => void; onRepeat?: () => void; onReport: () => void; onDelete: () => void;
}) {
	const { t, i18n } = useTranslation();
	const preview = usePicture(image.id, 'preview'), original = usePicture(image.id, 'original'), thumb = usePicture(image.id, 'thumb');
	const src = original.url ?? preview.url ?? thumb.url;
	const created = new Intl.DateTimeFormat(formatLocale(i18n.language), { dateStyle: 'medium', timeStyle: 'short' }).format(image.createdAt);
	const prompt = image.prompt || t('images.untitled');
	return (
		<ViewerFrame title={prompt} onClose={onClose} onStep={onStep} hasPrevious={hasPrevious} hasNext={hasNext}
			picture={src ? <Stage key={image.id} src={src} alt={prompt} mark={!!image.aiGenerated && !image.visibleLabel} /> : <Waiting failed={!!preview.error && !!original.error} onRetry={() => { preview.retry(); original.retry(); }} />}>
			<p className="text-[15px] leading-6 whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere]">{prompt}</p>
			{image.prompt && <Button variant="ghost" size="sm" className="mt-2 -ms-2.5 self-start text-muted-foreground" onClick={onCopyPrompt}><Copy />{t('images.action.copyPrompt')}</Button>}
			<dl className="mt-5 space-y-2 border-t border-border pt-4 text-[13px] leading-5">
				{modelName && <Fact name={t('images.fact.model')}>{modelName}</Fact>}
				<Fact name={t('images.fact.size')}>{image.width} × {image.height}</Fact>
				<Fact name={t('images.fact.created')}>{created}</Fact>
			</dl>
			<div className="mt-auto flex flex-col gap-2 pt-6">
				<div className="flex gap-2">
					{canEdit && <Button className="flex-1" onClick={onEdit}><Pencil />{t('images.action.edit')}</Button>}
					<Button variant="secondary" className="flex-1" disabled={busy === 'save'} onClick={onSave}>{busy === 'save' ? <Loader2 className="animate-spin" /> : <Download />}{t('images.action.save')}</Button>
				</div>
				<div className="flex items-center gap-1">
					<Button variant="ghost" className="flex-1" disabled={busy === 'copy'} onClick={onCopy}>{busy === 'copy' ? <Loader2 className="animate-spin" /> : <Copy />}{t('images.action.copy')}</Button>
					{onRepeat && <Button variant="ghost" className="flex-1" disabled={busy === 'repeat'} onClick={onRepeat}>{busy === 'repeat' ? <Loader2 className="animate-spin" /> : <RotateCw />}{t('images.action.repeat')}</Button>}
					{image.aiGenerated && <Button variant="ghost" size="icon" className="text-muted-foreground" tooltip={t('images.report.title')} aria-label={t('images.report.title')} onClick={onReport}><Flag /></Button>}
					<Button variant="ghost" size="icon" className="text-destructive hover:text-destructive" tooltip={t('common.delete')} aria-label={t('images.action.delete')} onClick={onDelete}><Trash2 /></Button>
				</div>
			</div>
		</ViewerFrame>
	);
}

export function TemplateViewer({ template, category, onClose, onStep, hasPrevious, hasNext, onUse }: {
	template: ImageTemplate; category: string; onClose: () => void; onStep: (by: 1 | -1) => void; hasPrevious: boolean; hasNext: boolean; onUse: () => void;
}) {
	const { t } = useTranslation();
	const [failed, setFailed] = useState<string | null>(null);
	const picture = template.image && failed !== template.image ? template.image : null;
	return (
		<ViewerFrame title={template.title} onClose={onClose} onStep={onStep} hasPrevious={hasPrevious} hasNext={hasNext}
			picture={picture
				? <div className="contents" onErrorCapture={() => setFailed(picture)}><Stage key={template.id} src={picture} alt={template.title} mark={false} /></div>
				: <div className="absolute inset-0 grid place-items-center px-10 text-center text-[13px] text-muted-foreground">{t('images.template.noSample')}</div>}>
			<p className="text-xs leading-5 text-muted-foreground">{category}</p>
			<h2 className="covey-page-title">{template.title}</h2>
			<p className="mt-3 text-sm leading-6 text-(--text-secondary) select-text">{template.prompt}</p>
			<div className="mt-auto flex flex-col gap-2 pt-6">
				{template.needsPhoto && <p className="text-xs leading-[18px] text-muted-foreground">{t('images.template.photoNote')}</p>}
				<Button size="lg" onClick={onUse} data-testid="image-template-use">{t(template.needsPhoto ? 'images.template.choosePhoto' : 'images.template.use')}</Button>
			</div>
		</ViewerFrame>
	);
}
