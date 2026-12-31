import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';

/** Takes the composer's place in a conversation that was closed for good (core/src/asapi/conduct.js). */
export function ConversationClosed({ onNew }: { onNew: () => void }) {
	const { t } = useTranslation();
	return (
		<div data-testid="conversation-closed" className="flex min-h-[52px] flex-wrap items-center justify-end gap-x-4 gap-y-2 rounded-[24px] border border-border bg-card py-2 pe-2.5 ps-5">
			<p role="status" className="min-w-[min(12rem,100%)] flex-1 text-sm leading-6 text-pretty text-muted-foreground [overflow-wrap:anywhere]">{t('chat.closedForAbuse')}</p>
			<Button type="button" variant="outline" size="sm" className="shrink-0 rounded-full px-4" onClick={onNew}>{t('chat.newConversation')}</Button>
		</div>
	);
}
