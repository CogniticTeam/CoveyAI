import { Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n/useI18n';
import type { ImageRecipient } from '@/lib/images/consent';
import { coveyLink } from '@/lib/remoteContentState';

function AskDialog({ title, children, cancel, confirm, destructive = false, onCancel, onConfirm }: {
	title: string; children: ReactNode; cancel: string; confirm: string; destructive?: boolean; onCancel: () => void; onConfirm: () => void;
}) {
	return (
		<Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
			<DialogContent className="max-w-sm" showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription asChild><div className="space-y-2 leading-5">{children}</div></DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="ghost" onClick={onCancel}>{cancel}</Button>
					<Button variant={destructive ? 'destructive' : 'default'} onClick={onConfirm} autoFocus={!destructive}>{confirm}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Asked before the first picture, and again when the service names a new company. */
export function ConsentDialog({ recipients, onCancel, onAgree }: { recipients: ImageRecipient[]; onCancel: () => void; onAgree: () => void }) {
	const { t } = useTranslation();
	return (
		<AskDialog title={t('images.consent.title')} cancel={t('common.cancel')} confirm={t('images.consent.agree')} onCancel={onCancel} onConfirm={onAgree}>
			{recipients.map(company => <p key={`${company.role}.${company.id}`}>{t(`images.consent.${company.role}`, { name: company.name })}</p>)}
			<p><a className="underline underline-offset-3 hover:text-foreground" href={coveyLink('privacy')} target="_blank" rel="noopener noreferrer">{t('images.consent.policy')}</a></p>
		</AskDialog>
	);
}

/** Only when stopping no longer gives the allowance back. */
export function StopDialog({ onCancel, onStop }: { onCancel: () => void; onStop: () => void }) {
	const { t } = useTranslation();
	return (
		<AskDialog title={t('images.stop.title')} cancel={t('images.stop.keep')} confirm={t('images.job.stop')} destructive onCancel={onCancel} onConfirm={onStop}>
			<p>{t('images.stop.body')}</p>
		</AskDialog>
	);
}

export function DeleteImageDialog({ onCancel, onDelete }: { onCancel: () => void; onDelete: () => void }) {
	const { t } = useTranslation();
	return (
		<AskDialog title={t('images.delete.title')} cancel={t('common.cancel')} confirm={t('common.delete')} destructive onCancel={onCancel} onConfirm={onDelete}>
			<p>{t('images.delete.body')}</p>
		</AskDialog>
	);
}

/** `onReport` says whether the report arrived; the text stays when it did not. */
export function ReportImageDialog({ onCancel, onReport }: { onCancel: () => void; onReport: (comment: string) => Promise<boolean> }) {
	const { t } = useTranslation();
	const [comment, setComment] = useState(''), [busy, setBusy] = useState(false);
	return (
		<Dialog open onOpenChange={open => { if (!open && !busy) onCancel(); }}>
			<DialogContent className="sm:max-w-md" showCloseButton={false} data-testid="image-report">
				<DialogHeader>
					<DialogTitle>{t('images.report.title')}</DialogTitle>
					<DialogDescription>{t('images.report.note')}</DialogDescription>
				</DialogHeader>
				<form id="image-report" onSubmit={event => { event.preventDefault(); if (busy) return; setBusy(true); void onReport(comment.trim()).then(sent => { if (!sent) setBusy(false); }); }}>
					<textarea value={comment} maxLength={2000} disabled={busy} autoFocus onChange={event => setComment(event.target.value)} placeholder={t('images.report.placeholder')} aria-label={t('images.report.placeholder')}
						className="min-h-28 w-full resize-none rounded-xl border border-input bg-background px-3 py-2.5 text-[13px] leading-5 outline-none placeholder:text-muted-foreground focus:border-ring" />
				</form>
				<DialogFooter>
					<Button variant="ghost" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
					<Button type="submit" form="image-report" disabled={busy}>{busy && <Loader2 className="animate-spin" />}{t('images.report.submit')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
