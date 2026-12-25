import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { QuotaRequestError } from '@/hooks/useAccountQuota';
import { useTranslation } from '@/i18n/useI18n';

export type ResetCardFeedback = { key: string; error: boolean };

/** Confirms and uses one reset card. Shared by the quota page and the sidebar allowance panel. */
export function ResetCardDialog({ cardId, ready, reset, onClose, onResult }: {
	/** The card to use; null keeps the dialog closed. */
	cardId: string | null;
	ready: boolean;
	reset: (cardId: string) => Promise<void>;
	onClose: () => void;
	onResult: (result: ResetCardFeedback) => void;
}) {
	const { t } = useTranslation();
	const [pending, setPending] = useState(false);
	const inFlight = useRef(false);

	async function confirm() {
		if (!cardId || !ready || inFlight.current) return;
		inFlight.current = true;
		setPending(true);
		try {
			await reset(cardId);
			onResult({ key: 'quotaSettings.resetSuccess', error: false });
		} catch (error) {
			const code = error instanceof QuotaRequestError ? error.code : undefined;
			const key = code === 'busy' ? 'quotaSettings.busy'
				: code === 'card_unavailable' ? 'quotaSettings.cardUnavailable'
				: 'quotaSettings.resetFailed';
			onResult({ key, error: true });
		} finally {
			onClose();
			setPending(false);
			inFlight.current = false;
		}
	}

	return (
		<Dialog open={cardId !== null} onOpenChange={open => { if (!open && !pending) onClose(); }}>
			<DialogContent showCloseButton={!pending}>
				<DialogHeader>
					<DialogTitle>{t('quotaSettings.use')}</DialogTitle>
					<DialogDescription>{t('quotaSettings.resetConfirmation')}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" disabled={pending} onClick={onClose}>{t('common.cancel')}</Button>
					<Button disabled={!ready || pending} onClick={() => void confirm()}>{t('quotaSettings.confirmReset')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
