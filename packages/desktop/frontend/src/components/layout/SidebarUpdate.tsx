/**
 * A newer version, directly above the account row: download, progress, restart. Nothing here interrupts work,
 * and nothing downloads or restarts before it is clicked.
 */
import { Download, ExternalLink, Loader2, RotateCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { SidebarMenuButton } from '@/components/ui/sidebar';
import { useRestartToUpdate } from '@/components/updates/RestartToUpdate';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { downloadUpdate, openUpdateWebsite, useAppUpdate, type AppUpdate } from '@/lib/appUpdate';
import { formatBytes, formatDownloadSpeed } from '@/lib/updateDownload';
import { cn } from '@/lib/utils';

const LABEL: Record<AppUpdate['status'], string> = {
	available: 'appUpdate.download',
	downloading: 'appUpdate.downloading',
	ready: 'appUpdate.restart',
	installing: 'appUpdate.installing',
	error: 'appUpdate.retry',
};

export function SidebarUpdate() {
	const { t, i18n } = useTranslation();
	const update = useAppUpdate();
	const { restart, dialog } = useRestartToUpdate();
	if (!update) return null;

	const { status, version } = update;
	const language = formatLocale(i18n.language);
	const waiting = status === 'downloading' || status === 'installing';
	const Icon = waiting ? Loader2 : status === 'available' ? Download : RotateCw;
	const percent = new Intl.NumberFormat(language, { style: 'percent' }).format(update.percent / 100);
	const done = formatBytes(update.transferredBytes, language), total = formatBytes(update.totalBytes, language);
	const detail = status === 'downloading' && done && total
		? `${done} / ${total} · ${formatDownloadSpeed(update.bytesPerSecond ?? null, language)}`
		: `Covey ${version}`;

	return (
		<div data-testid="sidebar-update" data-status={status} className="animate-in fade-in-0 slide-in-from-bottom-1 duration-200 motion-reduce:animate-none">
			<div className="flex items-center gap-0.5">
				{/* One button through every step, so the keyboard focus stays where it is. */}
				<SidebarMenuButton
					aria-disabled={waiting || undefined}
					title={detail}
					onClick={() => { if (status === 'ready') restart(); else if (!waiting) downloadUpdate(); }}
					className={cn('h-9 min-w-0 flex-1 rounded-lg px-2 text-[13px] hover:bg-(--row-hover)',
						waiting && 'cursor-default hover:bg-transparent aria-disabled:pointer-events-auto aria-disabled:opacity-100',
						status === 'ready' && 'bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground active:bg-primary/90 active:text-primary-foreground')}
				>
					<Icon aria-hidden className={cn('size-4 shrink-0', waiting && 'animate-spin text-muted-foreground motion-reduce:animate-none', status === 'available' && 'text-primary', status === 'error' && 'text-destructive')} />
					<span className="min-w-0 flex-1 truncate" role="status">{t(LABEL[status])}</span>
					{status === 'downloading'
						? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{percent}</span>
						: (status === 'available' || status === 'ready') && <bdi dir="ltr" className={cn('shrink-0 text-xs tabular-nums', status === 'ready' ? 'opacity-80' : 'text-muted-foreground')}>{version}</bdi>}
				</SidebarMenuButton>
				{status === 'error' && (
					<Button variant="ghost" size="icon" className="size-9 shrink-0 text-muted-foreground" aria-label={t('appUpdate.website')} title={t('appUpdate.website')} onClick={openUpdateWebsite}>
						<ExternalLink className="size-4" />
					</Button>
				)}
			</div>
			{status === 'downloading' && <div className="px-2 pb-1.5"><Progress value={update.percent} aria-label={t('appUpdate.downloading')} /></div>}
			{dialog}
		</div>
	);
}
