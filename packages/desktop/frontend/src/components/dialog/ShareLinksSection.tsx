/** Settings → Data: the account's live share links, each openable, copyable and revocable. */
import { Copy, ExternalLink, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Row } from './settings/shared';
import { Button } from '@/components/ui/button';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { listShareLinks, revokeShareLink, type ShareLink } from '@/lib/shareLinks';

export function ShareLinksSection() {
	const { t, i18n } = useTranslation();
	const [links, setLinks] = useState<ShareLink[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		try { setLinks(await listShareLinks()); setError(null); }
		catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); setLinks([]); }
	}, []);
	useEffect(() => { void load(); }, [load]);

	const revoke = async (id: string) => {
		setBusy(id);
		try { await revokeShareLink(id); setConfirm(null); await load(); toast.success(t('shareLinks.revoked')); }
		catch (failure) { toast.error(failure instanceof Error ? failure.message : String(failure)); }
		finally { setBusy(null); }
	};
	const date = (at: number) => new Intl.DateTimeFormat(formatLocale(i18n.language), { dateStyle: 'medium' }).format(at);

	return (
		<section data-testid="share-links" className="border-t border-border">
			<Row title={t('shareLinks.listTitle')} description={error ? <span role="alert" className="text-destructive">{error}</span> : undefined}>
				{links === null ? <Loader2 className="size-4 animate-spin text-muted-foreground" />
					: !error && links.length === 0 ? <span className="text-[13px] text-muted-foreground">{t('shareLinks.empty')}</span> : null}
			</Row>
			{!!links?.length && <div className="border-t border-border">
				{links.map((link) => (
					<div key={link.id} className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0">
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm">{maskTitle(link.title)}</div>
							<div className="text-xs text-muted-foreground">{t('shareLinks.meta', { date: date(link.created_at), count: link.message_count, views: link.views ?? 0 })}</div>
						</div>
						<Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('shareLinks.copy')}
							onClick={() => { void navigator.clipboard.writeText(link.url); toast.success(t('shareLinks.copied')); }}><Copy className="size-3.5" /></Button>
						<Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('shareLinks.open')}
							onClick={() => window.open(link.url, '_blank', 'noopener')}><ExternalLink className="size-3.5" /></Button>
						{confirm === link.id ? (
							<Button type="button" size="sm" variant="destructive" className="h-7 px-2 text-xs" disabled={busy === link.id} onClick={() => void revoke(link.id)}>
								{busy === link.id && <Loader2 className="size-3 animate-spin" />}{t('shareLinks.confirmRevoke')}
							</Button>
						) : (
							<Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive" onClick={() => setConfirm(link.id)}>
								{t('shareLinks.revoke')}
							</Button>
						)}
					</div>
				))}
			</div>}
		</section>
	);
}
