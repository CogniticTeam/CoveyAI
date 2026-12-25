/** "Share link…" for one conversation: explains what is published, creates a read-only link, copies or revokes it. */
import { Check, Copy, Link2, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n/useI18n';
import { createShareLink, revokeShareLink, type ShareLink } from '@/lib/shareLinks';

export function ShareLinkDialog({ target, onOpenChange }: {
	target: { sessionId: string; agentId: string; title: string } | null;
	onOpenChange: (open: boolean) => void;
}) {
	const { t } = useTranslation();
	const [link, setLink] = useState<ShareLink | null>(null);
	const [busy, setBusy] = useState<'create' | 'revoke' | null>(null);
	const [copied, setCopied] = useState(false);
	useEffect(() => { setLink(null); setCopied(false); }, [target?.sessionId]);

	const create = async () => {
		if (!target) return;
		setBusy('create');
		try { setLink(await createShareLink(target)); }
		catch (error) { toast.error(t('shareLinks.createFailed', { reason: error instanceof Error ? error.message : String(error) })); }
		finally { setBusy(null); }
	};
	const copy = async () => {
		if (!link) return;
		await navigator.clipboard.writeText(link.url);
		setCopied(true);
		window.setTimeout(() => setCopied(false), 1500);
	};
	const revoke = async () => {
		if (!link) return;
		setBusy('revoke');
		try { await revokeShareLink(link.id); setLink(null); toast.success(t('shareLinks.revoked')); onOpenChange(false); }
		catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
		finally { setBusy(null); }
	};

	return (
		<Dialog open={!!target} onOpenChange={(open) => { if (!busy) onOpenChange(open); }}>
			<DialogContent className="sm:max-w-md" data-testid="share-link-dialog">
				<DialogHeader>
					<DialogTitle>{t('shareLinks.title')}</DialogTitle>
					<DialogDescription>{t('shareLinks.description')}</DialogDescription>
				</DialogHeader>
				<ul className="list-disc space-y-1 ps-5 text-xs leading-5 text-muted-foreground">
					<li>{t('shareLinks.pointSnapshot')}</li>
					<li>{t('shareLinks.pointHidden')}</li>
					<li>{t('shareLinks.pointRevoke')}</li>
				</ul>
				{link && (
					<div className="flex items-center gap-2">
						<Input readOnly value={link.url} className="font-mono text-xs" data-testid="share-link-url" onFocus={(event) => event.currentTarget.select()} />
						<Button type="button" size="icon" variant="outline" aria-label={t('shareLinks.copy')} onClick={() => void copy()}>
							{copied ? <Check className="size-4" /> : <Copy className="size-4" />}
						</Button>
					</div>
				)}
				<DialogFooter>
					{link ? (
						<>
							<Button variant="ghost" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => void revoke()} data-testid="share-link-revoke">
								{busy === 'revoke' && <Loader2 className="size-3.5 animate-spin" />}{t('shareLinks.revoke')}
							</Button>
							<Button onClick={() => onOpenChange(false)}>{t('shareLinks.done')}</Button>
						</>
					) : (
						<>
							<Button variant="outline" disabled={!!busy} onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
							<Button disabled={!!busy} onClick={() => void create()} data-testid="share-link-create">
								{busy === 'create' ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}{t('shareLinks.create')}
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
