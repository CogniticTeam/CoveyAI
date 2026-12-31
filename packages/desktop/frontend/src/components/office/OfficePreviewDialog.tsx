import { ArrowUpRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useState } from 'react';

import { ExcelPreview } from './ExcelPreview';
import { SlidePreview } from './SlidePreview';
import { WordPreview } from './WordPreview';
import { ApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n/useI18n';
import { officePreview, type OfficeFile, type OfficePreview } from '@/lib/officeFiles';

/** Reads the saved file and shows it close to how Office will. */
export function OfficePreviewDialog({ file, sessionId, onOpen, onClose }: { file: OfficeFile; sessionId: string; onOpen: () => void; onClose: () => void }) {
	const { t } = useTranslation();
	const [data, setData] = useState<OfficePreview | null>(null);
	const [error, setError] = useState<'missing' | 'failed' | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [room, setRoom] = useState(0);
	// The dialog mounts its content after this component, so the element arrives through state.
	const [area, setArea] = useState<HTMLDivElement | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		setError(null);
		officePreview(sessionId, file.callId, controller.signal).then(setData).catch((reason: unknown) => {
			if (!controller.signal.aborted) setError(reason instanceof ApiError && reason.status === 410 ? 'missing' : 'failed');
		});
		return () => controller.abort();
	}, [sessionId, file.callId, attempt]);
	useLayoutEffect(() => {
		if (!area) return;
		const measure = () => setRoom(Math.max(240, area.clientWidth - 48));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(area);
		return () => observer.disconnect();
	}, [area]);

	return (
		<Dialog open onOpenChange={open => { if (!open) onClose(); }}>
			<DialogContent data-testid="office-preview" className="flex h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1120px,94vw)]">
				<div className="flex h-12 shrink-0 items-center gap-2 border-b border-border pe-12 ps-4">
					<DialogTitle className="min-w-0 flex-1 truncate text-sm font-medium">{file.name}</DialogTitle>
					<DialogDescription className="hidden shrink-0 text-xs md:block">{t('officeFile.approximate')}</DialogDescription>
					<Button variant="secondary" size="sm" onClick={onOpen}><ArrowUpRight className="size-4" />{t('officeFile.open')}</Button>
				</div>
				<div ref={setArea} dir="ltr" className={data?.kind === 'xlsx' ? 'min-h-0 flex-1' : 'min-h-0 flex-1 overflow-y-auto bg-muted px-6'} style={{ fontFamily: 'Arial, "Microsoft YaHei", "PingFang SC", "PingFang TC", sans-serif' }}>
					{!data && !error && <SkeletonGroup className="mx-auto flex h-full max-w-2xl flex-col gap-4 py-10"><Skeleton className="h-7 w-2/5" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-3/5" /><Skeleton className="mt-4 h-48 w-full" /></SkeletonGroup>}
					{error && (
						<div role="alert" className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
							{t(error === 'missing' ? 'officeFile.missing' : 'officeFile.previewFailed')}
							<Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t('officeFile.retry')}</Button>
						</div>
					)}
					{data?.kind === 'docx' && room > 0 && <WordPreview data={data} room={room} />}
					{data?.kind === 'pptx' && room > 0 && <SlidePreview data={data} room={room} />}
					{data?.kind === 'xlsx' && <ExcelPreview data={data} />}
					{(data?.kind === 'docx' && data.truncated) || (data?.kind === 'pptx' && data.total > data.slides.length) ? <p className="pb-6 text-center text-xs text-muted-foreground">{t('officeFile.truncated')}</p> : null}
				</div>
			</DialogContent>
		</Dialog>
	);
}
