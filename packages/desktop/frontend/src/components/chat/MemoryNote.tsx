import { Brain } from 'lucide-react';

import { SecretText } from './SecretReveal';
import { useTranslation } from '@/i18n/useI18n';
import type { MemoryChange } from '@/lib/memoryChanges';
import { openSettings } from '@/lib/openSettings';

/** Under a reply that changed the memory: what was kept, and the way to see, edit or delete it. */
export function MemoryNote({ changes }: { changes: MemoryChange[] }) {
	const { t } = useTranslation();
	const title = t('tool.display.group.memory', { count: changes.length });
	const kept = changes.flatMap(change => change.content ? [change.content] : []);
	return (
		<button type="button" data-memory-note onClick={() => openSettings('memory')}
			className="mt-1 flex w-fit max-w-full items-start gap-1.5 rounded-md text-start text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground">
			<Brain className="mt-[3px] size-3.5 shrink-0" aria-hidden="true" />
			<span className="min-w-0">
				<span className="block">{title[0].toUpperCase() + title.slice(1)}</span>
				{kept.map((content, index) => <span key={index} className="line-clamp-2 break-words text-foreground/80"><SecretText text={content} /></span>)}
			</span>
		</button>
	);
}
