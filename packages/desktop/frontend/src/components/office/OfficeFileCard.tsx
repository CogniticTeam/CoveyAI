import { ArrowUpRight, Download, Ellipsis, Eye, FileSpreadsheet, FileText, FolderOpen, Presentation } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n/useI18n';
import { useConversationIds } from '@/lib/conversationScope';
import { canOpenOfficeFiles, fileSize, officeAction, officePlatform, type OfficeAction, type OfficeFile } from '@/lib/officeFiles';
import { downloadCoreFile } from '@/lib/runtime';
import { cn } from '@/lib/utils';

const OfficePreviewDialog = lazy(() => import('./OfficePreviewDialog').then(module => ({ default: module.OfficePreviewDialog })));
const LOOK = {
	docx: { Icon: FileText, tone: 'text-sky-700 dark:text-sky-300' },
	xlsx: { Icon: FileSpreadsheet, tone: 'text-emerald-700 dark:text-emerald-300' },
	pptx: { Icon: Presentation, tone: 'text-orange-700 dark:text-orange-300' },
} as const;

/** Word, Excel and PowerPoint files from this reply: preview, open, show in the folder, save a copy. */
export function OfficeFileCard({ files }: { files: OfficeFile[] }) {
	const { t } = useTranslation();
	const { sessionId } = useConversationIds();
	const [shown, setShown] = useState<OfficeFile | null>(null);
	const desktop = canOpenOfficeFiles();
	const act = async (action: OfficeAction, file: OfficeFile) => {
		const result = await officeAction(action, file.path);
		if (result.status === 'missing') toast.error(t('officeFile.missing'));
		else if (result.status === 'failed' || result.status === 'denied') toast.error(t(action === 'open' ? 'officeFile.openFailed' : action === 'reveal' ? 'officeFile.revealFailed' : 'officeFile.saveFailed'));
		else if (action === 'save-as' && result.status === 'ok') toast.success(t('officeFile.saved', { name: result.name }));
	};
	const download = async (file: OfficeFile) => { if (!await downloadCoreFile?.(file.path)) toast.error(t('officeFile.missing')); };
	return (
		<div data-office-files className="mt-2 w-full divide-y divide-border overflow-hidden rounded-rect border border-border bg-muted/40 text-sm">
			{files.map(file => {
				const { Icon, tone } = LOOK[file.kind];
				const facts = [t(`officeFile.kind.${file.kind}`), file.count ? t(`officeFile.count.${file.kind}`, { count: file.count }) : '', fileSize(file.bytes), file.state === 'copied' ? t('officeFile.copied') : ''].filter(Boolean);
				return (
					<div key={file.path} data-office-file={file.kind} className="flex items-center gap-3 p-3">
						<Icon className={cn('size-5 shrink-0', tone)} aria-hidden="true" />
						<div className="min-w-0 flex-1"><p className="truncate font-medium" title={file.path}>{file.name}</p><p className="truncate text-xs text-muted-foreground">{facts.join(' · ')}</p></div>
						{sessionId && <Button variant="secondary" size="sm" onClick={() => setShown(file)}><Eye className="size-4" />{t('officeFile.preview')}</Button>}
						{downloadCoreFile && <Button variant="ghost" size="sm" onClick={() => void download(file)}><Download className="size-4" />{t('officeFile.download')}</Button>}
						{desktop && <Button variant="ghost" size="sm" onClick={() => void act('open', file)}><ArrowUpRight className="size-4" />{t('officeFile.open')}</Button>}
						{desktop && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t('officeFile.more')}><Ellipsis className="size-4" /></Button></DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem onSelect={() => void act('reveal', file)}><FolderOpen />{t(officePlatform() === 'darwin' ? 'officeFile.revealMac' : 'officeFile.reveal')}</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => void act('save-as', file)}><Download />{t('officeFile.saveAs')}</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				);
			})}
			{shown && sessionId && <Suspense fallback={null}><OfficePreviewDialog file={shown} sessionId={sessionId} onOpen={() => void (downloadCoreFile ? download(shown) : act('open', shown))} onClose={() => setShown(null)} /></Suspense>}
		</div>
	);
}
