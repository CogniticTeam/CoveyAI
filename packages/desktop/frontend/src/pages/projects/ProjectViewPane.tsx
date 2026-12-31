import { PanelsTopLeft } from 'lucide-react';

import type { ProjectView } from '@/api/projects';
import { Markdown } from '@/components/markdown';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { formatMoment } from '@/pages/schedule/schedule-time';

/** A page the coordinator keeps for the person; empty until they say what should be on it. */
export function ProjectViewPane({ view, onAsk }: { view: ProjectView; onAsk: () => void }) {
	const { t } = useTranslation();
	if (!view.content) return (
		<Empty className="h-full">
			<EmptyHeader><EmptyMedia variant="icon"><PanelsTopLeft /></EmptyMedia><EmptyTitle>{t('projects.views.empty')}</EmptyTitle><EmptyDescription>{t('projects.views.emptyHint')}</EmptyDescription></EmptyHeader>
			<EmptyContent><Button size="sm" variant="secondary" data-testid="view-ask" onClick={onAsk}>{t('projects.views.ask')}</Button></EmptyContent>
		</Empty>
	);
	return (
		<article data-testid="project-view" className="mx-auto w-full max-w-3xl px-5 py-4 text-sm [&_li:has(>input[type=checkbox])]:list-none [&_ul:has(>li>input[type=checkbox])]:ps-0">
			<Markdown>{maskTitle(view.content)}</Markdown>
			<p className="mt-6 text-xs text-muted-foreground">{t('projects.views.updated', { time: formatMoment(view.updated_at) })}</p>
		</article>
	);
}
