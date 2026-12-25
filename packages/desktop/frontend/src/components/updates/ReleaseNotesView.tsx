import { Markdown } from '@/components/markdown';
import { useTranslation } from '@/i18n/useI18n';
import { localizeReleaseNotes, releaseNotesBridge, type ReleaseNotes } from '@/lib/releaseNotes';

export default function ReleaseNotesView({ notes, onRetry, heading, maxHeight = 'max-h-[42dvh]' }: {
	notes: ReleaseNotes; onRetry?: () => void; heading?: string; maxHeight?: string;
}) {
	const { t, i18n } = useTranslation();
	const language = i18n.resolvedLanguage || i18n.language;
	const body = notes.status === 'ready' ? localizeReleaseNotes(notes.notes, language) : '';
	return <section className="space-y-3" data-release-notes-version={notes.version} aria-label={t('releaseNotes.forVersion', { version: notes.version })}>
		<h2 className="text-sm font-medium">{heading ?? t('releaseNotes.forVersion', { version: notes.version })}</h2>
		<div data-release-notes-body className={`app-no-drag ${maxHeight} overflow-y-auto overscroll-contain rounded-xl bg-muted/40 p-4 text-sm leading-6 [overflow-wrap:anywhere] [&_li]:my-1 [&_li_p]:my-0 [&_li]:pl-1 [&_li::marker]:text-muted-foreground [&_ul]:my-0 [&_ul]:list-disc [&_ul]:pl-5 [&_p:not(:first-child)]:mt-3 [&_p]:text-muted-foreground`}>
			{notes.status === 'loading' && <p role="status">{t('releaseNotes.loading')}</p>}
			{notes.status === 'error' && <p role="status">{t('releaseNotes.error')}</p>}
			{(notes.status === 'empty' || (notes.status === 'ready' && !body)) && <p>{t('releaseNotes.empty')}</p>}
			{notes.status === 'ready' && body && <Markdown mode="static" dir="auto" plugins={{}} skipHtml components={{ img: ({ alt }) => <span>{alt}</span> }}>{body}</Markdown>}
		</div>
		<div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
			{notes.status === 'error' && onRetry && <button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={onRetry}>{t('releaseNotes.retry')}</button>}
			<button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={() => void releaseNotesBridge()?.openReleaseNotes?.(notes.version)}>{t('releaseNotes.open')}</button>
		</div>
	</section>;
}
