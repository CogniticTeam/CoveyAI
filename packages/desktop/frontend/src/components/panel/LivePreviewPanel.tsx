import { ChevronLeft, ChevronRight, Copy, Download, Ellipsis, LoaderCircle, Maximize, Minimize, Monitor, PanelsTopLeft, RotateCw, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { PanelEmpty } from './PanelEmpty';
import { PreviewStage } from './preview/PreviewStage';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n/useI18n';
import type { PreviewItem } from '@/lib/livePreview';
import { copyToClipboard } from '@/utils/common';

interface LivePreviewPanelProps {
	/** Everything the conversation can show, oldest first. */
	items: PreviewItem[];
	/** The one the user picked; null follows the newest. */
	focus: string | null;
	onFocus: (id: string | null) => void;
	sessionId: string | null;
	agentId: string | null;
}

/** The app's current look; the preview's charts follow it. */
function useDark() {
	const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
	useEffect(() => {
		const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		return () => observer.disconnect();
	}, []);
	return dark;
}

const FILE = { html: ['html', 'text/html'], svg: ['svg', 'image/svg+xml'], mermaid: ['mmd', 'text/plain'] } as const;

function save(item: PreviewItem, name: string) {
	if (item.kind === 'site') return;
	const [extension, type] = FILE[item.kind];
	const url = URL.createObjectURL(new Blob([item.code], { type }));
	const link = document.createElement('a');
	link.href = url;
	link.download = `${name.replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 60) || 'Covey'}.${extension}`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Pages and charts from the conversation, running beside it. */
export function LivePreviewPanel({ items, focus, onFocus, sessionId, agentId }: LivePreviewPanelProps) {
	const { t } = useTranslation();
	const dark = useDark();
	const [run, setRun] = useState(0);
	const [wide, setWide] = useState(false);
	const [actual, setActual] = useState(false);
	const picked = focus ? items.findIndex(item => item.id === focus) : -1;
	const at = picked >= 0 ? picked : items.length - 1;
	const item = items.at(at);

	if (!item || !sessionId || !agentId) return <PanelEmpty icon={PanelsTopLeft} title={t('livePreview.emptyTitle')} description={t('livePreview.emptyDescription')} />;

	const chart = item.kind === 'svg' || item.kind === 'mermaid';
	const name = item.title || t(`livePreview.kind.${item.kind}`);
	const go = (index: number) => onFocus(index === items.length - 1 ? null : items[index].id);
	const alternate = chart ? actual : wide;
	const sizeLabel = t(chart ? (actual ? 'livePreview.fit' : 'livePreview.actualSize') : wide ? 'livePreview.panelWidth' : 'livePreview.computerWidth');
	const SizeIcon = chart ? (actual ? Minimize : Maximize) : wide ? Smartphone : Monitor;

	// The dock pads its tools by 1rem; a page runs to the edge.
	return (
		<div data-live-preview-panel className="-m-4 flex min-h-0 flex-1 flex-col">
			<div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
				<h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={item.entry ?? name}>{name}</h2>
				{item.live && <LoaderCircle className="mr-1 size-3.5 shrink-0 animate-spin text-muted-foreground" role="img" aria-label={t('livePreview.writing')} />}
				{items.length > 1 && (
					<div className="flex shrink-0 items-center text-xs text-muted-foreground tabular-nums">
						<Button variant="ghost" size="icon-sm" disabled={at === 0} aria-label={t('livePreview.previous')} title={t('livePreview.previous')} onClick={() => go(at - 1)}><ChevronLeft /></Button>
						<span>{at + 1}/{items.length}</span>
						<Button variant="ghost" size="icon-sm" disabled={at === items.length - 1} aria-label={t('livePreview.next')} title={t('livePreview.next')} onClick={() => go(at + 1)}><ChevronRight /></Button>
					</div>
				)}
				<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={sizeLabel} title={sizeLabel} onClick={() => (chart ? setActual(!actual) : setWide(!wide))}><SizeIcon /></Button>
				<Button variant="ghost" size="icon-sm" className="text-muted-foreground" disabled={item.live} aria-label={t('livePreview.reload')} title={t('livePreview.reload')} onClick={() => setRun(run + 1)}><RotateCw /></Button>
				{item.kind !== 'site' && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t('livePreview.more')}><Ellipsis /></Button></DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem onSelect={() => void copyToClipboard(item.code).then(done => { if (done) toast.success(t('livePreview.copied')); })}><Copy />{t('livePreview.copy')}</DropdownMenuItem>
							<DropdownMenuItem disabled={item.live} onSelect={() => save(item, name)}><Download />{t('livePreview.save')}</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			<PreviewStage item={item} sessionId={sessionId} agentId={agentId} dark={dark} alternate={alternate} run={run} />
		</div>
	);
}
