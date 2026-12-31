import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n/useI18n';
import { installUpdate, runningWork, type RunningWork } from '@/lib/appUpdate';
import { currentRoute } from '@/lib/runtime';
import { temporaryChatIn } from '@/lib/temporaryChat';
import { hasUnsavableDraft } from '@/lib/uiCheckpoint';

type Loss = 'tasks' | 'commands' | 'attachments' | 'temporary';

function losses(work: RunningWork | null): Loss[] {
	const found: Loss[] = [];
	if (work && work.tasks > 0) found.push('tasks');
	if (work?.commands) found.push('commands');
	if (hasUnsavableDraft()) found.push('attachments');
	if (temporaryChatIn(currentRoute().pathname)) found.push('temporary');
	return found;
}

/** Restarting to update: at once when nothing is lost, otherwise after saying what is. */
export function useRestartToUpdate() {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	// Kept while the dialog fades out.
	const [lost, setLost] = useState<Loss[]>([]);

	async function restart() {
		const ask = (found: Loss[]) => { setLost(found); setOpen(true); };
		const found = losses(await runningWork());
		if (found.length) { ask(found); return; }
		const result = await installUpdate();
		// A task started in between.
		if (result?.status === 'busy') ask(losses(result));
	}

	const dialog = (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogContent data-testid="restart-to-update" showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{t('appUpdate.confirmTitle')}</DialogTitle>
					<DialogDescription asChild>
						<div className="space-y-1 leading-6">{lost.map(item => <p key={item}>{t(`appUpdate.lose.${item}`)}</p>)}</div>
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => setOpen(false)}>{t('appUpdate.later')}</Button>
					<Button onClick={() => { setOpen(false); void installUpdate(true); }}>{t('appUpdate.restart')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
	return { restart: () => void restart(), dialog };
}
