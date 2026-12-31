import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Loader2, Undo2 } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { toast } from 'sonner';

import { projectApi, type DeliverResult, type Project, type ProjectThread, type ThreadChange } from '@/api/projects';
import { LineStats } from '@/components/chat/tool-renderers/ToolCallDisplay';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n/useI18n';
import { projectError } from '@/lib/projectError';
import { useMaskedText } from '@/lib/secretScope';

const DiffPreview = lazy(async () => ({ default: (await import('@/components/chat/tool-renderers/DiffPreview')).DiffPreview }));

function Change({ change, open: first }: { change: ThreadChange; open: boolean }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(first);
	const diff = useMaskedText(change.diff);
	return (
		<Collapsible open={open} onOpenChange={setOpen} className="border-b border-border last:border-b-0">
			<CollapsibleTrigger className="group/change flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start text-[13px] transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
				<ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/change:rotate-90 rtl:-scale-x-100" />
				<bdi dir="ltr" className="min-w-0 flex-1 truncate font-code text-xs" title={change.path}>{change.path}</bdi>
				{change.status !== 'modified' && <span className="shrink-0 text-xs text-muted-foreground">{t(`projects.change.${change.status}`)}</span>}
				{change.binary ? <span className="shrink-0 text-xs text-muted-foreground">{t('projects.change.binary')}</span> : <LineStats insertions={change.added} deletions={change.removed} className="text-xs" />}
			</CollapsibleTrigger>
			<CollapsibleContent>
				{open && change.diff && <div dir="ltr" className="max-h-96 overflow-auto overscroll-contain border-t border-border px-2 py-1.5"><Suspense fallback={<Skeleton className="h-20" />}><DiffPreview unifiedDiff={diff} /></Suspense></div>}
			</CollapsibleContent>
		</Collapsible>
	);
}

/** What a thread changed in its copy, and the person's decision about it. */
export function ChangesDialog({ project, thread, onClose, refresh }: { project: Project; thread: ProjectThread; onClose: () => void; refresh: () => Promise<unknown> }) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState<'deliver' | 'undo' | 'discard' | null>(null);
	const [sure, setSure] = useState(false);
	const [clash, setClash] = useState<DeliverResult | null>(null);
	const { data, isPending, error, refetch } = useQuery({ queryKey: ['project-changes', project.id, thread.id], queryFn: () => projectApi.changes(project.id, thread.id), gcTime: 0, retry: false });
	const changes = data?.changes ?? [];
	const act = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
		if (busy) return;
		setBusy(kind);
		try { await work(); } catch (failure) { toast.error(projectError(failure)); }
		finally { setBusy(null); await refresh(); }
	};
	const deliver = (skip: boolean) => act('deliver', async () => {
		const result = await projectApi.deliver(project.id, thread.id, skip);
		if (result.applied.length) toast.success(t('projects.delivered', { count: result.applied.length }));
		if (result.conflicts.length || result.unresolved.length) { setClash(result); await refetch(); } else onClose();
	});
	const undo = () => act('undo', async () => {
		const { restored, kept } = await projectApi.undo(project.id, thread.id);
		if (restored.length) toast.success(t('projects.undone', { count: restored.length }));
		if (kept.length) toast.warning(t('projects.undoKept', { count: kept.length }));
		await refetch();
	});
	const discard = () => act('discard', async () => { await projectApi.discard(project.id, thread.id); onClose(); });
	const clashing = [...(clash?.conflicts ?? []), ...(clash?.unresolved ?? [])];
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex max-h-[84vh] w-[760px]! max-w-[calc(100vw-2rem)]! flex-col" data-testid="thread-changes">
				<DialogHeader>
					<DialogTitle>{t('projects.actions.changes')}</DialogTitle>
					<DialogDescription className="truncate" title={data?.folder ?? undefined}>{t('projects.changesInCopy')} <bdi dir="ltr">{data?.folder ?? thread.folder}</bdi></DialogDescription>
				</DialogHeader>
				{clashing.length > 0 && (
					<div role="alert" className="rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-[13px] leading-5">
						<p className="font-medium">{t('projects.conflict.title')}</p>
						<p className="mt-0.5 text-muted-foreground">{t('projects.conflict.body')}</p>
						<ul className="mt-1.5 font-code text-xs text-muted-foreground" dir="ltr">{clashing.slice(0, 8).map((path) => <li key={path} className="truncate">{path}</li>)}</ul>
					</div>
				)}
				<div className="min-h-24 flex-1 overflow-y-auto rounded-xl border border-border">
					{isPending ? <div className="flex flex-col gap-2 p-3" aria-busy><Skeleton className="h-6" /><Skeleton className="h-6" /><Skeleton className="h-6" /></div>
						: error ? <div className="flex h-32 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"><span>{projectError(error)}</span><Button size="sm" variant="outline" onClick={() => void refetch()}>{t('review.retry')}</Button></div>
							: changes.length ? changes.map((change) => <Change key={change.path} change={change} open={changes.length === 1} />)
								: <div className="flex h-32 items-center justify-center px-6 text-center text-sm text-muted-foreground">{t(data?.can_undo ? 'projects.allDelivered' : 'projects.noChanges')}</div>}
				</div>
				<DialogFooter className="items-center">
					{data?.can_undo && <Button variant="ghost" className="sm:me-auto" disabled={!!busy || thread.running} onClick={() => void undo()}>{busy === 'undo' ? <Loader2 className="animate-spin" /> : <Undo2 className="rtl:-scale-x-100" />}{t('projects.actions.undo')}</Button>}
					{changes.length > 0 && <>
						<Button variant="ghost" className={sure ? 'text-destructive hover:text-destructive' : undefined} disabled={!!busy || thread.running} onClick={() => (sure ? void discard() : setSure(true))} onBlur={() => setSure(false)}>
							{busy === 'discard' && <Loader2 className="animate-spin" />}{t(sure ? 'projects.actions.discardSure' : 'projects.actions.discard')}
						</Button>
						<Button disabled={!!busy || thread.running || (!!clash && changes.length <= clash.conflicts.length)} onClick={() => void deliver(!!clash)}>
							{busy === 'deliver' && <Loader2 className="animate-spin" />}{t(clash ? 'projects.actions.deliverRest' : 'projects.actions.deliver')}
						</Button>
					</>}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
