import { MessageSquare } from 'lucide-react';

import type { ReviewFile } from '@/api';
import { currentFormat } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { splitPath } from '@/lib/review/diffRows';
import { cn } from '@/lib/utils';

const STATUS_TONE: Partial<Record<ReviewFile['status'], string>> = {
	added: 'text-emerald-700 dark:text-emerald-400',
	deleted: 'text-red-700 dark:text-red-400',
};

/** `+12 −3`, or what the file is when its lines cannot be counted. */
export function FileCounts({ file, className }: { file: Pick<ReviewFile, 'added' | 'removed' | 'binary' | 'too_large' | 'repository'>; className?: string }) {
	const { t } = useTranslation();
	const kind = file.repository ? 'repository' : file.binary ? 'binary' : file.too_large ? 'large' : null;
	if (kind || file.added === null || file.removed === null) return <span className={cn('shrink-0 text-xs text-muted-foreground', className)}>{t(`review.kind.${kind ?? 'large'}`)}</span>;
	if (!file.added && !file.removed) return null;
	return (
		<span className={cn('flex shrink-0 gap-1.5 text-xs tabular-nums', className)}>
			{file.added > 0 && <span className="text-emerald-700 dark:text-emerald-400">+{file.added.toLocaleString(currentFormat())}</span>}
			{file.removed > 0 && <span className="text-red-700 dark:text-red-400">−{file.removed.toLocaleString(currentFormat())}</span>}
		</span>
	);
}

export function FileStatus({ file }: { file: ReviewFile }) {
	const { t } = useTranslation();
	if (file.conflicted) return <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">{t('review.status.conflicted')}</span>;
	if (file.status === 'modified') return null;
	return <span className={cn('shrink-0 text-xs text-muted-foreground', STATUS_TONE[file.status])}>{t(`review.status.${file.status}`)}</span>;
}

/** The changed files. Rows out of sight are skipped by the browser, which keeps long lists light. */
export function ReviewFiles({ files, selected, counts, onSelect }: { files: ReviewFile[]; selected: string | null; counts: Map<string, number>; onSelect: (path: string) => void }) {
	const { t } = useTranslation();
	return (
		<ul className="flex flex-col p-1.5" data-testid="review-files" aria-label={t('review.files')}>
			{files.map(file => {
				const { name, dir } = splitPath(file.path);
				const comments = counts.get(file.path) ?? 0;
				return (
					<li key={file.path} className="[contain-intrinsic-size:auto_44px] [content-visibility:auto]">
						<button type="button" aria-current={file.path === selected || undefined} onClick={() => onSelect(file.path)} title={file.old_path ? `${file.old_path} → ${file.path}` : file.path}
							className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start outline-none hover:bg-accent focus-visible:bg-accent aria-current:bg-accent">
							<span className="min-w-0 flex-1">
								<span className={cn('block truncate text-[13px] leading-4.5', file.status === 'deleted' && 'line-through decoration-muted-foreground/60')}>{name}</span>
								{(dir || file.old_path) && <span className="block truncate text-[11px] leading-4 text-muted-foreground">{file.old_path ? t('review.renamedFrom', { path: file.old_path }) : dir}</span>}
							</span>
							{comments > 0 && <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground"><MessageSquare aria-hidden className="size-3" />{comments}<span className="sr-only">{t('review.commentsUnit')}</span></span>}
							<FileStatus file={file} />
							<FileCounts file={file} />
						</button>
					</li>
				);
			})}
		</ul>
	);
}
