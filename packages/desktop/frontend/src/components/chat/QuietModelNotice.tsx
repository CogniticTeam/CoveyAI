import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';

/** The model has sent nothing for minutes. Nothing is cut off or sent again without the person: they decide. */
export function QuietModelNotice({ onStop }: { onStop: () => void }) {
	const { t } = useTranslation();
	return (
		<section role="status" data-testid="quiet-model" className="mb-2 flex items-center gap-3 rounded-2xl border border-border bg-card py-1.5 ps-3.5 pe-1.5 text-xs leading-5 text-muted-foreground">
			<span className="min-w-0 flex-1">{t('chat.modelQuiet.text', { minutes: 3 })}</span>
			<Button type="button" variant="ghost" size="xs" className="shrink-0 text-foreground" onClick={onStop}>{t('chat.modelQuiet.stop')}</Button>
		</section>
	);
}
