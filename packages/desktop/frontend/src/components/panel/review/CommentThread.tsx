import { Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { SecretText } from '@/components/chat/SecretReveal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n/useI18n';
import { reviewComments, type ReviewComment } from '@/lib/review/comments';

function CommentEditor({ session, comment, onClose }: { session: string; comment: ReviewComment; onClose?: () => void }) {
	const { t } = useTranslation();
	const field = useRef<HTMLTextAreaElement>(null);
	const draft = comment.draft ?? '';
	useEffect(() => {
		const element = field.current;
		// Opened by a click in the panel, not brought back with it: then the person may be typing elsewhere.
		if (!element?.closest('[data-review]')?.contains(document.activeElement)) return;
		element.focus({ preventScroll: true });
		element.setSelectionRange(element.value.length, element.value.length);
	}, []);
	const save = () => { reviewComments.save(session, comment.id); onClose?.(); };
	const cancel = () => { reviewComments.cancel(session, comment.id); onClose?.(); };
	return (
		<div className="flex flex-col gap-2">
			<Textarea
				ref={field}
				value={draft}
				aria-label={t('review.comment.label')}
				placeholder={t('review.comment.placeholder')}
				className="max-h-48 min-h-14 resize-none px-2.5 py-1.5 text-[13px] leading-5 md:text-[13px]"
				onChange={event => reviewComments.type(session, comment.id, event.target.value)}
				onKeyDown={event => {
					event.stopPropagation();
					// 输入法选词时的回车和 Esc 归输入法。
					if (event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (draft.trim()) save(); }
					else if (event.key === 'Escape') { event.preventDefault(); cancel(); }
				}}
			/>
			<div className="flex justify-end gap-1.5">
				<Button variant="ghost" size="xs" onClick={cancel}>{t('common.cancel')}</Button>
				<Button size="xs" disabled={!draft.trim()} onClick={save}>{t(comment.body ? 'common.save' : 'review.comment.add')}</Button>
			</div>
		</div>
	);
}

/** One comment: its text with edit and delete, or the editor while it is being written. */
export function CommentItem({ session, comment, onClose }: { session: string; comment: ReviewComment; onClose?: () => void }) {
	const { t } = useTranslation();
	if (comment.draft !== undefined) return <CommentEditor session={session} comment={comment} onClose={onClose} />;
	return (
		<div className="flex items-start gap-1">
			<p className="min-w-0 flex-1 py-0.5 text-[13px] leading-5 break-words whitespace-pre-wrap select-text"><SecretText text={comment.body} /></p>
			<Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('review.comment.edit')} title={t('review.comment.edit')} onClick={() => reviewComments.edit(session, comment.id)}><Pencil /></Button>
			<Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('review.comment.delete')} title={t('review.comment.delete')} onClick={() => reviewComments.remove(session, comment.id)}><Trash2 /></Button>
		</div>
	);
}
