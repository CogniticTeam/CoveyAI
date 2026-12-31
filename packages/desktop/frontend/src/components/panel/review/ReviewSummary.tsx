import { ArrowLeft } from 'lucide-react';

import { CommentItem } from './CommentThread';
import { SecretText } from '@/components/chat/SecretReveal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n/useI18n';
import { reviewComments, type ReviewComment } from '@/lib/review/comments';

interface ReviewSummaryProps {
	session: string;
	comments: ReviewComment[];
	note: string;
	/** Why the review cannot be sent right now; empty when it can. */
	blocked: string;
	/** Said where `blocked` would be when it can be sent. */
	hint: string;
	onBack: () => void;
	onOpen: (comment: ReviewComment) => void;
	onSend: () => void;
}

/** Everything about to be sent, by file, for a last look. */
export function ReviewSummary({ session, comments, note, blocked, hint, onBack, onOpen, onSend }: ReviewSummaryProps) {
	const { t } = useTranslation();
	const paths = [...new Set(comments.map(comment => comment.path))];
	const outdated = comments.filter(comment => comment.outdated).length;
	const ready = !blocked && comments.length > 0;
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="review-summary"
			onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && ready) { event.preventDefault(); onSend(); } }}>
			<div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-1.5">
				<Button variant="ghost" size="icon-sm" aria-label={t('review.back')} title={t('review.back')} onClick={onBack}><ArrowLeft /></Button>
				<h2 className="text-sm font-medium">{t('review.summary.title', { count: comments.length })}</h2>
				<Button variant="ghost" size="xs" className="ms-auto text-muted-foreground" onClick={() => { reviewComments.clear(session); onBack(); }}>{t('review.summary.clear')}</Button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
				{outdated > 0 && <p className="mb-3 text-xs leading-5 text-muted-foreground">{t('review.summary.outdated', { count: outdated })}</p>}
				{paths.map(path => (
					<section key={path} className="mb-5">
						<h3 className="mb-1.5 truncate text-xs text-muted-foreground" title={path}><bdi>{path}</bdi></h3>
						<ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
							{comments.filter(comment => comment.path === path).sort((a, b) => a.line - b.line).map(comment => (
								<li key={comment.id} className="px-2.5 py-2">
									<button type="button" disabled={comment.outdated} onClick={() => onOpen(comment)} title={comment.outdated ? undefined : t('review.summary.open')}
										className="mb-1 flex w-full min-w-0 items-center gap-2 rounded-sm text-start text-xs text-muted-foreground outline-none enabled:cursor-pointer enabled:hover:text-foreground focus-visible:text-foreground">
										<span className="shrink-0 tabular-nums">{t(comment.side === 'old' ? 'review.lineRemoved' : 'review.line', { line: comment.line })}</span>
										{comment.outdated && <span className="shrink-0 text-amber-700 dark:text-amber-400">{t('review.outdated')}</span>}
										<code className="min-w-0 truncate font-code"><SecretText text={comment.text.trim()} /></code>
									</button>
									<CommentItem session={session} comment={comment} />
								</li>
							))}
						</ul>
					</section>
				))}
				<Textarea value={note} onChange={event => reviewComments.note(session, event.target.value)} aria-label={t('review.summary.note')} placeholder={t('review.summary.note')}
					className="max-h-48 min-h-16 resize-none text-[13px] leading-5 md:text-[13px]" />
			</div>
			<div className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2">
				<p className="min-w-0 flex-1 text-xs leading-4 text-muted-foreground" role="status">{blocked || hint}</p>
				<Button size="sm" disabled={!ready} onClick={onSend}>{t('review.summary.send', { count: comments.length })}</Button>
			</div>
		</div>
	);
}
