import { Folder, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { projectBasename } from '@/lib/projectNaming';

export function FolderList({ folders, missing = [], onRemove }: { folders: string[]; missing?: string[]; onRemove: (path: string) => void }) {
	const { t } = useTranslation();
	return (
		<ul className="flex flex-col gap-0.5">
			{folders.map((path) => (
				<li key={path} className="group/row flex min-h-9 items-center gap-2.5 rounded-lg py-1 ps-2.5 pe-1 text-sm transition-colors hover:bg-accent/60">
					<Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
					<span className="min-w-0 flex-1">
						<span className="block truncate">{projectBasename(path)}</span>
						{missing.includes(path) ? <span className="block truncate text-xs text-destructive">{t('projects.errors.folder_missing')}</span> : <bdi dir="ltr" className="block truncate text-xs text-muted-foreground" title={path}>{path}</bdi>}
					</span>
					<Button type="button" variant="ghost" size="icon-xs" aria-label={t('projects.removeFolder')} tooltip={t('projects.removeFolder')} onClick={() => onRemove(path)} className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"><X /></Button>
				</li>
			))}
		</ul>
	);
}
