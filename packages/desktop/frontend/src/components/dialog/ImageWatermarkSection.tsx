/**
 * Settings → Permissions & privacy: "AI 生成水印管理", as on iOS. Whether pictures saved or copied keep their readable
 * mark; inside Covey they always do. Nothing is shown until the service offers the choice.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';

import { Group, Row } from './settings/shared';
import { ImageServiceError, imagesApi, type ImageWatermark } from '@/api/images';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useImageWatermark, watermarkKey } from '@/hooks/useImages';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

export function ImageWatermarkSection() {
	const { t } = useTranslation();
	const client = useQueryClient(), { data, isError, isFetching, refetch } = useImageWatermark();
	/** The text being agreed to, kept as it was when shown. */
	const [notice, setNotice] = useState<ImageWatermark['notice'] | null>(null);
	const [busy, setBusy] = useState(false);
	/** Said where the change was made: a toast would lie under the settings window, out of reach. */
	const [failure, setFailure] = useState<string | null>(null);
	if (!data) return null;

	const apply = async (agreed: ImageWatermark['notice'] | null) => {
		setBusy(true);
		setFailure(null);
		try {
			await imagesApi.setWatermark(agreed);
			setNotice(null);
			// The switch follows only what the service answers.
			await client.invalidateQueries({ queryKey: watermarkKey });
		} catch (error) {
			if (error instanceof ImageServiceError && error.code === 'watermark_confirmation_required') {
				// The text was replaced while it was on screen; the new one has to be read and agreed to.
				const fresh = await refetch();
				if (fresh.data) setNotice(fresh.data.notice); else setFailure(t('images.watermark.readFailed'));
				return;
			}
			if (error instanceof DOMException && error.name === 'AbortError') return;
			setFailure(error instanceof ImageServiceError && !error.isConnection && error.message || t('images.watermark.changeFailed'));
		} finally { setBusy(false); }
	};

	const problem = failure && !notice ? { text: failure, retry: () => void apply(null) }
		: isError && !isFetching ? { text: t('images.watermark.readFailed'), retry: () => void refetch() } : null;
	return (
		<Group title={t('images.watermark.title')} data-testid="image-watermark">
			<div className="flex items-center gap-4 border-b border-border py-3">
				<Sample marked={data.visible} />
				<p className="min-w-0 text-[13px] leading-5 text-muted-foreground" aria-live="polite">{t(data.visible ? 'images.watermark.on' : 'images.watermark.off')}</p>
			</div>
			<Row title={t('images.watermark.switch')} description={problem
				? <span role="alert"><span className="text-destructive">{problem.text}</span> <button type="button" className="rounded-sm text-foreground underline underline-offset-3" onClick={problem.retry}>{t('images.job.retry')}</button></span>
				: t('images.watermark.note')}>
				{busy && !notice && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t('common.loading')} />}
				<Switch checked={data.visible} disabled={busy} aria-label={t('images.watermark.switch')} onCheckedChange={on => { if (on) void apply(null); else { setFailure(null); setNotice(data.notice); } }} />
			</Row>
			{notice && (
				<Dialog open onOpenChange={open => { if (!open && !busy) { setNotice(null); setFailure(null); } }}>
					<DialogContent className="sm:max-w-md" showCloseButton={false} data-testid="image-watermark-notice">
						<DialogHeader>
							<DialogTitle className="leading-6">{notice.title}</DialogTitle>
							{/* The service's text word for word: it records which version, in which language, was agreed to. */}
							<DialogDescription className="max-h-[50vh] overflow-y-auto leading-6 whitespace-pre-line">{notice.body}</DialogDescription>
						</DialogHeader>
						{failure && <p role="alert" className="text-[13px] leading-5 text-destructive">{failure}</p>}
						<DialogFooter>
							<Button variant="ghost" disabled={busy} onClick={() => { setNotice(null); setFailure(null); }}>{t('common.cancel')}</Button>
							<Button disabled={busy} onClick={() => void apply(notice)}>{busy && <Loader2 className="animate-spin" />}{t('images.watermark.confirm')}</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</Group>
	);
}

/** A drawn picture with the mark in its corner, where the real one is. */
function Sample({ marked }: { marked: boolean }) {
	const { t } = useTranslation();
	return (
		<div aria-hidden className="relative h-[78px] w-[118px] shrink-0 overflow-hidden rounded-[12px] border border-border bg-muted text-foreground">
			<svg viewBox="0 0 200 132" className="absolute inset-0 size-full" preserveAspectRatio="none">
				<circle cx="142" cy="41" r="13" fill="currentColor" opacity=".1" />
				<path d="M0 94C40 40 70 65 110 90S170 73 200 86V132H0Z" fill="currentColor" opacity=".08" />
				<path d="M200 109C160 75 130 90 90 106S30 96 0 103V132H200Z" fill="currentColor" opacity=".14" />
			</svg>
			<span className={cn('absolute right-1.5 bottom-1.5 rounded-[4px] bg-black/65 px-1.5 py-0.5 text-[9px] leading-3 font-semibold text-white transition-opacity duration-300 motion-reduce:transition-none', !marked && 'opacity-0')}>{t('images.aiGenerated')}</span>
		</div>
	);
}
