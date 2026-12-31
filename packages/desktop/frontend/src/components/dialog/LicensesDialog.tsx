import { ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

type Component = { name: string; version?: string; license: string; url: string; text: number };
type Catalog = { components: Component[]; texts: string[] };

/** Every third-party component in this build with its original license. The build writes the file (scripts/third-party). */
export function LicensesDialog({ onClose }: { onClose: () => void }) {
	const { t } = useTranslation();
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [query, setQuery] = useState('');
	const [expanded, setExpanded] = useState<string | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		setFailed(false);
		fetch(`${import.meta.env.BASE_URL}licenses/third-party.json`, { signal: controller.signal })
			.then(async response => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				setCatalog(await response.json() as Catalog);
			})
			.catch(() => { if (!controller.signal.aborted) setFailed(true); });
		return () => controller.abort();
	}, [attempt]);

	const matches = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return (catalog?.components ?? []).filter(item => !needle || `${item.name} ${item.license}`.toLowerCase().includes(needle));
	}, [catalog, query]);

	return (
		<Dialog open onOpenChange={open => { if (!open) onClose(); }}>
			<DialogContent data-testid="licenses-dialog" className="flex h-[min(640px,85vh)] min-w-0 flex-col sm:max-w-2xl" onEscapeKeyDown={event => event.stopPropagation()}>
				<DialogHeader>
					<DialogTitle>{t('settings.about.licenses.title')}</DialogTitle>
					<DialogDescription>{t('settings.about.licenses.description')}</DialogDescription>
				</DialogHeader>
				<label className="flex h-8 shrink-0 items-center gap-2 rounded-lg bg-muted px-2.5 text-muted-foreground">
					<Search className="size-4 shrink-0" />
					<input
						value={query}
						onChange={event => setQuery(event.target.value)}
						placeholder={t('settings.about.licenses.search')}
						aria-label={t('settings.about.licenses.search')}
						className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
					/>
				</label>
				<div className="-mx-2 min-h-0 flex-1 overflow-y-auto">
					{!catalog && !failed && (
						<SkeletonGroup data-testid="licenses-skeleton">
							{['w-[34%]', 'w-[46%]', 'w-[28%]', 'w-[40%]', 'w-[52%]', 'w-[31%]', 'w-[44%]', 'w-[37%]'].map(width => (
								<div key={width} className="flex min-h-9 items-center gap-2 px-2 py-1.5">
									<Skeleton className="size-4 shrink-0 rounded" /><Skeleton className={`h-3.5 ${width}`} /><Skeleton className="ms-auto h-3 w-12" />
								</div>
							))}
						</SkeletonGroup>
					)}
					{failed && (
						<div role="alert" className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
							{t('settings.about.licenses.error')}
							<Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t('settings.about.licenses.retry')}</Button>
						</div>
					)}
					{catalog && matches.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">{t('settings.about.licenses.empty')}</p>}
					{matches.map(item => {
						const id = `${item.name}@${item.version ?? ''}`;
						const open = expanded === id;
						return (
							<div key={id}>
								<button
									type="button"
									aria-expanded={open}
									onClick={() => setExpanded(open ? null : id)}
									className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/70"
								>
									<ChevronRight aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-90 rtl:-rotate-90')} />
									<span className="min-w-0 flex-1 truncate">{item.name}{item.version && <span className="ms-2 text-xs text-muted-foreground">{item.version}</span>}</span>
									<span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{item.license}</span>
								</button>
								{open && (
									<div className="mb-2 ms-8 me-2 text-xs">
										<a href={item.url} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline underline-offset-2 hover:text-foreground">{t('settings.about.licenses.source')}</a>
										<pre className="select-text mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted p-3 font-code leading-5 text-muted-foreground [overflow-wrap:anywhere]">{catalog?.texts[item.text]}</pre>
									</div>
								)}
							</div>
						);
					})}
				</div>
			</DialogContent>
		</Dialog>
	);
}
