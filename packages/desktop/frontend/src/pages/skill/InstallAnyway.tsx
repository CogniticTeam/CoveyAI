import type { SkillCard } from '@/api';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Spinner } from '@/components/ui/spinner.tsx';
import { useTranslation } from '@/i18n/useI18n';

interface Props {
	hubName: string;
	card: SkillCard | null;
	busy: boolean;
	onCancel: () => void;
	onInstall: () => void;
}

/** The source flags the skill, or has not checked it: the user decides. */
export function InstallAnyway({ hubName, card, busy, onCancel, onInstall }: Props) {
	const { t } = useTranslation();
	const summary = card?.metadata?.safety_summary;
	return (
		<Dialog open={card !== null} onOpenChange={(open) => { if (!open) onCancel(); }}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="pe-6 leading-snug">{t('skill.confirm.title', { name: card?.display_name || card?.name })}</DialogTitle>
					<DialogDescription>{t(card?.metadata?.safety === 'suspicious' ? 'skill.confirm.suspicious' : 'skill.confirm.unchecked', { name: hubName })}</DialogDescription>
				</DialogHeader>
				{typeof summary === 'string' && <p lang="en" className="max-h-40 overflow-y-auto rounded-lg bg-surface-muted px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">{summary}</p>}
				<DialogFooter>
					<Button variant="outline" onClick={onCancel}>{t('common.cancel')}</Button>
					<Button disabled={busy} onClick={onInstall}>{busy && <Spinner />}{t('skill.confirm.install')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
